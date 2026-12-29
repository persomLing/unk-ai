import type { AutomationBook, AutomationControl, AutomationFlow, AutomationRun } from '../types/domain.ts';
import { createModelGateway } from '../app/model-gateway.ts';
import { BOOK, nextTime, readBook, validateSteps } from '../utils/automation.ts';
import { checkedSignIn, sameSignIn } from '../utils/automation-signin.ts';
import { requestFlowOptimize } from '../utils/automation-ai.ts';
import type { AutomationModelCall, FlowOptimizeResult } from '../utils/automation-ai.ts';
import { getProviderConfig } from '../utils/storage.ts';
import { requestProfile } from '../utils/profiles.ts';
import { awaitWithTimeout } from '../utils/abortable.ts';
import { replay } from './automation-runner.ts';
import type { Dispatch } from './automation-runner.ts';

const ALARM = 'unk-automation';
interface Command { op: string; flow?: AutomationFlow; id?: string; revision?: number; confirmSignIn?: boolean }
function suspend(flow: AutomationFlow) {
  flow.next = 0;
  flow.verified = false;
  flow.revision++;
}

export function createDefaultAutomationModel(): AutomationModelCall {
  const gateway = createModelGateway();
  return async ({ system, user, signal, maxTokens }) => {
    const config = await getProviderConfig();
    const profile = requestProfile(config);
    if (!profile?.endpointUrl || !profile?.model) return null;
    const run = gateway.createRun({
      runId: 'automation-heal-' + crypto.randomUUID(),
      profile,
      signal,
    });
    try {
      const response = await run.request({
        requestId: 'heal-' + crypto.randomUUID(),
        purpose: 'automation-heal',
        signal,
        timeoutMs: 12000,
        maxTokens,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      });
      return typeof response === 'string' ? response : null;
    } finally {
      run.dispose();
    }
  };
}

function applyRemappedSteps(flow: AutomationFlow, remapped: ReadonlyMap<number, AutomationControl>, run: AutomationRun): boolean {
  if (!remapped.size) return false;
  const nextSteps = structuredClone(flow.steps);
  const changes: string[] = [];
  for (const [stepIndex, control] of remapped.entries()) {
    const step = nextSteps[stepIndex];
    if (!step || !('control' in step)) continue;
    const prevName = step.control.name || step.control.domId || step.control.tag;
    const nextName = control.name || control.domId || control.tag;
    step.control = control;
    changes.push(prevName && nextName && prevName !== nextName ? `「${prevName}」→「${nextName}」` : `第 ${stepIndex + 1} 步控件`);
  }
  if (!changes.length) return false;
  try {
    validateSteps(nextSteps);
    if (flow.signIn) checkedSignIn(nextSteps, flow.signIn);
  } catch {
    return false;
  }
  flow.lastAiUpdate = {
    at: Date.now(),
    summary: changes.slice(0, 2).join('、') + (changes.length > 2 ? ` 等 ${changes.length} 处` : ''),
    previousSteps: structuredClone(flow.steps),
  };
  flow.steps = nextSteps;
  flow.verified = true;
  flow.revision++;
  if (run.heals) {
    for (const heal of run.heals) {
      if (heal.kind === 'remap' && remapped.has(heal.step - 1)) heal.applied = true;
    }
  }
  return true;
}

export function createAutomationService(dispatch: Dispatch, options?: { model?: AutomationModelCall | null }) {
  const model = options?.model ?? null;
  let active: { id: string; controller: AbortController } | undefined;
  let tail = Promise.resolve();
  const bounded = <T>(promise: Promise<T>) => awaitWithTimeout(promise, { timeoutMs: 5000, message: '自动化记录读写超时，请重新查看状态。' });
  const load = async () => readBook((await bounded(chrome.storage.local.get(BOOK)))[BOOK]);
  // A timeout stops the caller, but must not let an older write land after a newer one.
  let pendingWrite: Promise<void> = Promise.resolve();
  const save = (book: AutomationBook) => {
    const write = chrome.storage.local.set({ [BOOK]: book });
    pendingWrite = write.catch(() => {});
    return bounded(write);
  };
  function serialize<T>(fn: () => Promise<T>) {
    const result = tail.then(() => bounded(pendingWrite)).then(fn);
    tail = result.then(() => {}, () => {});
    return result;
  }
  async function arm(book: AutomationBook) {
    if (active) return;
    const next = Math.min(...book.flows.filter(f => f.next > 0).map(f => f.next));
    if (Number.isFinite(next)) await bounded(chrome.alarms.create(ALARM, { when: Math.max(Date.now() + 1000, next) }));
    else await bounded(chrome.alarms.clear(ALARM));
  }
  async function execute(flow: AutomationFlow, run: AutomationRun, controller: AbortController) {
    const timer = setTimeout(() => controller.abort(new Error('已达到自动化单次 3 分钟上限。')), 180000);
    const update = (final: boolean, remapped?: ReadonlyMap<number, AutomationControl>) => serialize(async () => {
      const book = await load();
      const record = book.runs.find(r => r.id === run.id);
      const current = book.flows.find(f => f.id === flow.id);
      if (record?.status !== 'running' || !current || active?.id !== run.id) throw new Error('执行记录已失效。');
      if (final) {
        Object.assign(record, run);
        if (run.status === 'stopped') {
          if (current.next) { current.next = 0; current.revision++; }
        } else if (run.status !== 'done') suspend(current);
        else {
          const evolved = remapped?.size ? applyRemappedSteps(current, remapped, record) : false;
          if (!evolved && !current.verified) { current.verified = true; current.revision++; }
        }
      } else record.step = run.step;
      await save(book);
    });
    try {
      const outcome = await replay(flow, run, controller, dispatch, () => update(false), { model });
      await update(true, outcome.remappedSteps);
    } finally {
      clearTimeout(timer);
      if (active?.id === run.id) active = undefined;
      void request({ op: 'tick' }).catch(report);
    }
  }
  async function request(command: Command): Promise<FlowOptimizeResult | void> {
    if (command.op === 'optimize') {
      if (!command.flow?.steps?.length) throw new Error('请先录制至少一个步骤。');
      if (!model) throw new Error('未配置可用的对话模型，暂时无法 AI 优化步骤。');
      const controller = new AbortController();
      return awaitWithTimeout(requestFlowOptimize({
        name: command.flow.name,
        steps: command.flow.steps,
        signIn: command.flow.signIn,
        model,
        signal: controller.signal,
      }), { timeoutMs: 15000, message: 'AI 优化步骤超时，请稍后再试。' }).finally(() => controller.abort());
    }
    if (command.op === 'stop') {
      if (active && active.id === command.id) {
        active.controller.abort(new Error('已手动停止，已执行的操作不会撤销。'));
        return;
      }
      return serialize(async () => {
        const book = await load();
        let changed = false;
        for (const run of book.runs) {
          if (run.status !== 'running' || run.id === active?.id) continue;
          if (command.id && run.id !== command.id) continue;
          run.status = 'uncertain';
          run.message = '后台曾中断，已停止追踪。结果不明，请核对页面。';
          const flow = book.flows.find(f => f.id === run.flowId);
          if (flow) suspend(flow);
          changed = true;
        }
        if (changed) {
          await save(book);
          await arm(book).catch(() => {});
        }
      });
    }
    return serialize(async () => {
      const book = await load();
      let changed = false;
      for (const run of book.runs) {
        if (run.status !== 'running' || run.id === active?.id) continue;
        run.status = 'uncertain';
        run.message = '后台曾中断，结果不明。已暂停定时，请核对页面。';
        const flow = book.flows.find(f => f.id === run.flowId);
        if (flow) suspend(flow);
        changed = true;
      }
      if (changed) await save(book);
      if (command.op === 'delete-run') {
        const target = book.runs.find(r => r.id === command.id);
        if (!target) throw new Error('运行记录不存在或已删除。');
        if (target.status === 'running') throw new Error('请先停止正在运行的任务，再删除记录。');
        book.runs = book.runs.filter(r => r.id !== target.id);
        await save(book);
        return;
      }
      if (command.op === 'clear-runs') {
        const nextRuns = book.runs.filter(r => r.status === 'running');
        if (nextRuns.length !== book.runs.length) {
          book.runs = nextRuns;
          await save(book);
        }
        return;
      }
      const now = Date.now();
      const scheduled = command.op === 'tick';
      const current = scheduled
        ? book.flows.filter(f => f.next && f.next <= now).sort((a,b) => a.next - b.next)[0]
        : book.flows.find(f => f.id === command.id);
      if (scheduled && (active || !current)) {
        if (!active) await arm(book);
        return;
      }
      if (!scheduled && command.id && (!current || command.revision !== current.revision)) throw new Error('流程已更新，请重新打开。');
      if (current && book.runs.some(r => r.status === 'running' && r.flowId === current.id)) throw new Error('请先停止正在运行的流程。');
      if (command.op === 'save' && command.flow) {
        const { steps, schedule, signIn, aiHeal } = command.flow;
        const name = command.flow.name.trim();
        if (!name || name.length > 60 || (!current && book.flows.length >= 30)) throw new Error('请输入流程名称，最多保存 30 个流程。');
        validateSteps(steps);
        checkedSignIn(steps, signIn);
        const unchanged = sameSignIn(current?.signIn,signIn) && JSON.stringify(steps) === JSON.stringify(current?.steps);
        if (signIn && !unchanged && command.confirmSignIn !== true) throw new Error('请明确确认此流程的站内退出和 GitHub 重新登录。');
        const verified = Boolean(current?.verified && unchanged);
        if (!verified && schedule.kind !== 'manual') throw new Error('请先保存并成功试跑，再设置定时。');
        const next = nextTime(schedule, now);
        if (schedule.kind === 'once' && !next) throw new Error('请选择未来的执行时间。');
        const item: AutomationFlow = {
          id: current?.id || crypto.randomUUID(), revision: (current?.revision || 0) + 1,
          name, steps, schedule, verified, next, signIn,
          ...(aiHeal === false ? { aiHeal: false } : {}),
          ...(unchanged && current?.lastAiUpdate ? { lastAiUpdate: current.lastAiUpdate } : {}),
        };
        if (current) {
          delete current.aiHeal;
          delete current.lastAiUpdate;
          Object.assign(current, item);
        } else book.flows.unshift(item);
      } else if (current && command.op === 'revert-ai') {
        const prev = current.lastAiUpdate?.previousSteps;
        if (!prev?.length) throw new Error('没有可撤销的 AI 更新记录。');
        validateSteps(prev);
        if (current.signIn) checkedSignIn(prev, current.signIn);
        current.steps = structuredClone(prev);
        delete current.lastAiUpdate;
        current.revision++;
      } else if (current && command.op === 'delete') {
        book.flows = book.flows.filter(f => f.id !== current.id);
        book.runs = book.runs.filter(r => r.flowId !== current.id);
      } else if (current && command.op === 'pause') {
        current.next = 0;
        current.revision++;
      } else if (current && (scheduled || command.op === 'run')) {
        if (active) throw new Error('已有流程运行中，请稍后再试。');
        validateSteps(current.steps);
        if (scheduled) {
          current.next = nextTime(current.schedule, now);
          if (!current.verified || !['daily','weekdays','interval','once'].includes(current.schedule.kind)) {
            suspend(current);
            await save(book);
            await arm(book);
            return;
          }
        }
        const run: AutomationRun = { id: crypto.randomUUID(), flowId: current.id, name: current.name, scheduled, start: now,
          step: 0, status: 'running', message: '', excerpts: [] };
        book.runs = [run, ...book.runs].slice(0, 20);
        // Claim this occurrence before opening any tabs. A cold worker never replays an interrupted run.
        // If this worker disappears after claiming a one-shot alarm, there may
        // be no further wakeup. Reconcile any unfinished run at its deadline.
        await bounded(chrome.alarms.create(ALARM, { when: now + 190000 }));
        await save(book);
        const controller = new AbortController();
        active = { id: run.id, controller };
        void execute(current, run, controller).catch(report);
        return;
      } else throw new Error('未知流程或操作。');
      await save(book);
      try { await arm(book); }
      catch { throw new Error('流程记录已写入，但浏览器没有确认定时计划，请重新检查。'); }
    });
  }
  return request;
}
function report(error: unknown) { console.error('自动化调度失败', error); }

export function installAutomation(dispatch: Dispatch) {
  const request = createAutomationService(dispatch, { model: createDefaultAutomationModel() });
  const tick = () => void request({ op: 'tick' }).catch(report);
  chrome.alarms.onAlarm.addListener(alarm => { if (alarm.name === ALARM) tick(); });
  chrome.runtime.onStartup.addListener(tick);
  chrome.runtime.onInstalled.addListener(tick);
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.type !== 'UNK_AUTOMATION') return false;
    if (sender.id !== chrome.runtime.id || sender.tab || sender.url !== chrome.runtime.getURL('src/sidepanel/index.html')) {
      respond({ error: '仅允许侧栏操作自动化流程。' });
      return false;
    }
    request(message).then(
      result => respond(result ? { ok: true, result } : { ok: true }),
      error => respond({ error: error.message }),
    );
    return true;
  });
  tick();
}
