import type { AutomationControl, AutomationFlow, AutomationRun } from '../types/domain.ts';
import type { AgentMessage } from './agent-service.ts';
import type { ObservedControl } from '../utils/automation.ts';
import { matchControl, validateSteps } from '../utils/automation.ts';
import { checkedSignIn, sessionButton } from '../utils/automation-signin.ts';
import { controlFromObserved, requestStepHeal } from '../utils/automation-ai.ts';
import type { AutomationModelCall } from '../utils/automation-ai.ts';
import { assertPageTarget } from '../utils/page-target.ts';
import { getAgentSettings, getOriginGrant } from '../utils/agent-permissions.ts';
import { assessAgentAction } from '../utils/agent-safety.ts';
import { awaitWithTimeout } from '../utils/abortable.ts';

interface Reply {
  ok?: boolean; error?: string; message?: string; text?: string; truncated?: boolean;
  tabId?: number; url?: string; documentId?: string; snapshotId?: string; elements?: ObservedControl[];
  diagnostics?: { executionStatus?: string };
  alerts?: string[];
  content?: { heading?: string; text?: string };
  flags?: { captcha?: boolean; passwordField?: boolean };
  readyState?: string;
  loading?: boolean;
}
interface Page { tabId: number; taskId: string; url: string; documentId?: string; lastActionSeq?: number; ownWindow?: boolean; windowId?: number }
export type Dispatch = (message: AgentMessage) => Promise<Reply>;

function isPageBusy(obs: Reply): boolean {
  return Boolean((obs.readyState && obs.readyState !== 'complete') || obs.loading === true);
}

function safeLocation(raw?: string): string {
  if (!raw) return '未知页面';
  try {
    const parsed = new URL(raw);
    return parsed.origin + parsed.pathname;
  } catch { return '未知页面'; }
}

function safeOrigin(raw?: string): string {
  if (!raw) return '';
  try { return new URL(raw).origin; }
  catch { return ''; }
}

function isLikelyOAuthTab(
  tab: chrome.tabs.Tab,
  originTabId: number,
  originWindowId: number | undefined,
  targetOrigin: string,
  existingIds?: Set<number>,
): boolean {
  if (tab.id === undefined || tab.id === originTabId) return false;
  if (tab.openerTabId === originTabId) return true;
  if (!existingIds || existingIds.has(tab.id)) return false;
  const candidateUrl = tab.pendingUrl || tab.url || '';
  if (originWindowId !== undefined && tab.windowId === originWindowId) {
    if (!candidateUrl || candidateUrl === 'about:blank') return true;
  }
  const origin = safeOrigin(candidateUrl);
  if (!origin) return false;
  if (origin === targetOrigin) return true;
  try {
    const host = new URL(origin).hostname;
    return host === 'github.com' || host.endsWith('.github.com');
  } catch { return false; }
}

export interface ReplayOutcome {
  remappedSteps: Map<number, AutomationControl>;
}

const MAX_AI_HEALS_PER_RUN = 3;
const MAX_AI_HEALS_PER_STEP = 2;

export async function replay(flow: AutomationFlow, run: AutomationRun, controller: AbortController, dispatch: Dispatch,
  progress: () => Promise<void>, options?: { model?: AutomationModelCall | null }): Promise<ReplayOutcome> {
  const { signal } = controller;
  const model = options?.model ?? null;
  const remappedSteps = new Map<number, AutomationControl>();
  let healCount = 0;
  const pages = new Map<number, Page>();
  const retiredPages: Page[] = [];
  const oauthChildTabs = new Set<number>();
  let dedicatedWindowId: number | undefined;
  let waitingForOAuth = false;
  const takeover = ({ tabId }: chrome.tabs.OnActivatedInfo) => {
    if (!run.scheduled) return;
    if (waitingForOAuth && oauthChildTabs.has(tabId)) return;
    if ([...pages.values()].some(page => page.tabId === tabId && !page.ownWindow)) controller.abort(new Error('已切入任务页面，自动化停止。'));
  };
  const wait = async <T>(fn: () => Promise<T>, timeoutMs = 8000) => {
    signal.throwIfAborted();
    const result = await awaitWithTimeout(fn(), { signal, timeoutMs, message: '页面操作等待超时。' });
    signal.throwIfAborted();
    return result;
  };
  const sleep = () => wait(() => new Promise<void>(resolve => setTimeout(resolve, 300)));
  async function authority(url: string) {
    const settings = await wait(getAgentSettings);
    if (!settings.enabled || !await wait(() => getOriginGrant(new URL(url).origin))) throw new Error('请开启浏览器控制并检查站点授权。');
    if ((settings.maxSteps && flow.steps.length > settings.maxSteps)
      || (settings.maxMinutes && Date.now() - run.start >= settings.maxMinutes * 60000)) throw new Error('超出浏览器控制的任务预算。');
    return settings;
  }
  const sendAgent = async (page: Page, type: string, args: Partial<AgentMessage> = {}) => {
    return wait(() => dispatch({ type, taskId: page.taskId, tabId: page.tabId,
      expectedUrl: page.url, documentId: page.documentId, ...args }), 22000);
  };
  const agent = async (page: Page, type: string, args: Partial<AgentMessage> = {}) => {
    const result = await sendAgent(page, type, args);
    if (result.error || result.ok === false || (type !== 'AGENT_OBSERVE' && result.ok !== true)) {
      if (result.diagnostics?.executionStatus === 'not-started') executing = false;
      throw new Error(result.message || '无法确认页面操作结果。');
    }
    return result;
  };
  const checkTab = async (page: Page, loading = false, returning = false, childIds?: Set<number>, existingIds?: Set<number>) => {
    const until = Date.now() + (returning ? 30000 : 15000);
    let lastLocations = '';
    do {
      if (returning && childIds && typeof chrome.tabs.query === 'function') {
        const opened = await wait(() => chrome.tabs.query({}).catch(() => []));
        const targetOrigin = safeOrigin(page.url);
        for (const tab of opened) {
          if (tab.id !== undefined && isLikelyOAuthTab(tab, page.tabId, page.windowId, targetOrigin, existingIds)) {
            childIds.add(tab.id);
            oauthChildTabs.add(tab.id);
          }
        }
      }
      const candidates = returning && childIds?.size ? [page.tabId, ...childIds] : [page.tabId];
      const seen: string[] = [];
      for (const tabId of candidates) {
        const tab = await wait(() => chrome.tabs.get(tabId).catch(() => undefined));
        if (!tab) {
          if (tabId !== page.tabId) { childIds?.delete(tabId); continue; }
          throw new Error('任务标签页已关闭，请核对后再试。');
        }
        if (tabId === page.tabId && run.scheduled && tab.active && !page.ownWindow && !oauthChildTabs.has(tabId)
          && !(returning && waitingForOAuth && oauthChildTabs.size)) {
          throw new Error('运行页已被接管，请核对后再试。');
        }
        if (tabId === page.tabId && !loading && tab.pendingUrl) throw new Error('任务页面正在离开，请核对后再试。');
        if (tabId === page.tabId && !loading && tab.url !== page.url) {
          assertPageTarget({ tabId: page.tabId, url: page.url }, tab);
        }
        if (tab.url) seen.push(safeLocation(tab.url));
        if (tab.status === 'complete' && tab.url === page.url && !tab.pendingUrl) {
          assertPageTarget({ tabId, url: page.url }, tab);
          return tabId;
        }
      }
      if (seen.length) lastLocations = [...new Set(seen)].slice(0, 2).join('、');
      await sleep();
    } while (Date.now() < until);
    throw new Error(returning
      ? `未返回指定页面（当前：${lastLocations || '未知页面'}，目标：${safeLocation(page.url)}）。请查看任务标签，手动处理登录、验证码或授权，并核对返回网址。`
      : '页面仍在加载或未到达预期页面，请检查网络、登录状态或页面地址。');
  };
  let executing = false;
  if (run.scheduled) chrome.tabs.onActivated?.addListener(takeover);
  try {
    validateSteps(flow.steps);
    const plan = checkedSignIn(flow.steps,flow.signIn);
    if (!plan && flow.steps.some(step => step.kind === 'handoff')) throw new Error('请在编辑中设置 GitHub 重新登录，或从登录后页面开始。');
    let reward = false;
    for (const [index, step] of flow.steps.entries()) {
      run.step = index + 1;
      await wait(progress);
      const settings = await authority(step.url);
      if (settings.strictMode && (plan || flow.steps.some(s => 'control' in s)))
        throw new Error('严格模式需要逐步确认，无法自动操作控件。');
      if (step.kind === 'open') {
        // Inactive background tabs throttle requestAnimationFrame and pause
        // CSS/modal transitions in Chromium. Use an active tab for manual runs,
        // and share one unfocused dedicated window across pages in scheduled runs.
        let tab: chrome.tabs.Tab | undefined;
        let ownWindow = false;
        if (run.scheduled && typeof chrome.windows?.create === 'function') {
          if (dedicatedWindowId !== undefined) {
            tab = await wait(() => chrome.tabs.create({ windowId: dedicatedWindowId, active: false, url: step.url })).catch(() => undefined);
            ownWindow = Boolean(tab?.id !== undefined);
          }
          if (!tab) {
            const win = await wait(() => chrome.windows.create({ url: step.url, focused: false, type: 'normal', width: 1280, height: 860 }));
            if (win?.id !== undefined) dedicatedWindowId = win.id;
            tab = win?.tabs?.[0];
            ownWindow = Boolean(tab?.id !== undefined);
          }
        } else {
          tab = await wait(() => chrome.tabs.create({ active: !run.scheduled, url: step.url }));
        }
        if (tab?.id === undefined) throw new Error('无法新建任务标签页。');
        const windowId = tab.windowId ?? (ownWindow ? dedicatedWindowId : undefined);
        pages.set(step.page, {
          tabId: tab.id, taskId: run.id + '-' + step.page, url: step.url,
          ...(ownWindow ? { ownWindow: true } : {}),
          ...(windowId !== undefined ? { windowId } : {}),
        });
      }
      const page = pages.get(step.page)!;
      if (step.kind === 'arrive' && page.url !== step.url) {
        page.url = step.url;
        page.documentId = undefined;
      }
      await checkTab(page, step.kind === 'open' || step.kind === 'arrive');
      if (step.kind === 'open') await agent(page, 'AGENT_START');
      const loadUntil = Date.now() + 15000;
      let readyAt = 0;
      let actionUntil = 0;
      let skipStableCount = 0;
      let notStartedRetries = 0;
      let hoverAttempts = 0;
      let stepHealAttempts = 0;
      let observePageChangedRetries = 0;
      const prevStep = flow.steps[index - 1];
      const hoverTrigger = prevStep?.kind === 'click' && prevStep.page === step.page && prevStep.url === step.url
        && !prevStep.control.href ? prevStep.control : undefined;
      for (;;) {
        const observation = await sendAgent(page, 'AGENT_OBSERVE', { checkHit: true });
        if (observation.error || observation.ok === false) {
          const initialSettling = (step.kind === 'open' || step.kind === 'arrive') && !readyAt;
          if (observation.error === 'ERR_PAGE_CHANGED' && initialSettling && Date.now() < loadUntil) {
            skipStableCount = 0;
            page.documentId = undefined;
            await sleep();
            await checkTab(page, true);
            await authority(page.url);
            continue;
          }
          if (observation.error === 'ERR_PAGE_CHANGED' && !initialSettling && observePageChangedRetries < 3 && Date.now() < (actionUntil || loadUntil)) {
            observePageChangedRetries += 1;
            skipStableCount = 0;
            await sleep();
            await checkTab(page, false);
            await authority(page.url);
            continue;
          }
          throw new Error(observation.message || '无法确认页面操作结果。');
        }
        assertPageTarget(page, observation);
        if (!observation.documentId || !observation.snapshotId) throw new Error('无法确认页面身份。');
        page.documentId = observation.documentId;
        const snapshotId = observation.snapshotId;
        if (isPageBusy(observation)) {
          skipStableCount = 0;
          if (Date.now() >= loadUntil) throw new Error('页面仍在加载中，未执行操作。请稍后重试。');
          await sleep();
          await checkTab(page, step.kind === 'open' || step.kind === 'arrive');
          await authority(page.url);
          continue;
        }
        if (!readyAt) {
          readyAt = Date.now();
          actionUntil = readyAt + 8000;
        }
        if (step.kind === 'read') {
          const result = await agent(page, 'AGENT_READ_PAGE', { snapshotId, query: step.keyword });
          const text = result.text?.trim();
          if (!text || !text.includes(step.keyword)) {
            if (Date.now() >= actionUntil) throw new Error('未找到预期的正文或关键词。');
            await sleep();
            continue;
          }
          const offset = Math.max(0, text.indexOf(step.keyword) - 120);
          run.excerpts.push({ page: step.page, url: page.url, text: text.slice(offset, offset + 600),
            truncated: Boolean(result.truncated || offset || text.length > 600) });
          break;
        }
        if (!('control' in step) && step.kind !== 'handoff') break;
        const github = step.kind === 'handoff' && index === plan?.githubIndex;
        if (step.kind === 'handoff' && (!plan || (!github && index !== plan.logoutIndex)
          || observation.flags?.captcha || observation.flags?.passwordField))
          throw new Error('账号操作需要人工处理，请检查密码或验证码提示。');
        const targets = observation.elements || [];
        let target = step.kind === 'handoff' ? sessionButton(targets,github,page.url) : matchControl(step.control, targets);
        let pendingRemap: { index: number; control: AutomationControl; fromName: string; toName: string; reason: string } | null = null;
        if (!target || target.disabled || target.layout?.centerHit === false) {
          let blockedReason = '';
          if (target?.layout?.centerHit === false) {
            const label = target.name || ('control' in step ? step.control.name : step.reason) || '控件';
            blockedReason = `目标「${label}」被遮挡（上层：${target.layout.hitBlocker || '未知'}），请检查任务页。`;
          }
          // An optional popup close button can be absent when the banner didn't appear.
          // Skip it only after the page has finished loading, stayed clear for a short
          // window, and the next control on the same page is directly reachable twice in a row.
          const nextStep = flow.steps[index + 1];
          const isOptionalClose = !target && step.kind === 'click'
            && nextStep && 'control' in nextStep && nextStep.page === step.page && nextStep.url === step.url
            && (step.optional === true || /^(?:close|关闭|关闭公告|今日关闭|×)$/i.test(step.control.name));
          let nextTargetClear = false;
          if (isOptionalClose) {
            let nextTarget: ObservedControl | undefined;
            try { nextTarget = matchControl(nextStep.control, targets); } catch { nextTarget = undefined; }
            if (nextTarget && !nextTarget.disabled && nextTarget.layout?.centerHit === true) {
              nextTargetClear = true;
              if (Date.now() >= readyAt + 2500) {
                skipStableCount += 1;
                if (skipStableCount >= 2) break;
              }
            } else {
              skipStableCount = 0;
              if (nextTarget?.layout?.centerHit === false) {
                const blockedLabel = plan && index === plan.logoutIndex - 2 ? '原账号' : `下一步「${nextStep.control.name || '目标'}」`;
                blockedReason = `未找到「${step.control.name}」，且${blockedLabel}被遮挡（上层：${nextTarget.layout.hitBlocker || '未知'}）。`;
              }
            }
          } else {
            skipStableCount = 0;
          }
          if (!target && hoverTrigger && hoverAttempts < 2 && !isOptionalClose) {
            let triggerEl: ObservedControl | undefined;
            try { triggerEl = matchControl(hoverTrigger, targets); } catch { triggerEl = undefined; }
            if (triggerEl && !triggerEl.disabled && triggerEl.layout?.centerHit !== false && !triggerEl.contentEditable && triggerEl.id) {
              const settings = await authority(page.url);
              const hoverArgs = { elementId: triggerEl.id };
              const hoverRisk = assessAgentAction({ action: 'hover_element', args: hoverArgs, elements: [triggerEl], settings, currentUrl: page.url });
              if (!settings.strictMode && hoverRisk.level === 'normal' && triggerEl.risk === 'normal') {
                await checkTab(page);
                const useCdp = hoverAttempts === 1;
                hoverAttempts += 1;
                const hoverSeq = Math.max(run.step, (page.lastActionSeq || 0) + 1);
                page.lastActionSeq = hoverSeq;
                const hoverId = page.taskId + ':' + hoverSeq;
                const hoverRes = await sendAgent(page, 'AGENT_ACT', {
                  action: 'hover_element', args: hoverArgs, snapshotId, actionId: hoverId, actionSequence: hoverSeq,
                  ...(useCdp ? { cdpHover: true } : {}),
                });
                if (!hoverRes.error && hoverRes.ok === true) {
                  actionUntil = Math.max(actionUntil, Date.now() + 1500);
                  await wait(() => new Promise<void>(resolve => setTimeout(resolve, 450)));
                  await checkTab(page);
                  await authority(page.url);
                  continue;
                }
              }
            }
          }
          if (!target && 'control' in step && step.control.name) {
            const near = targets.find(el => el.frameId === 0 && (el.name || '') === step.control.name);
            if (near) {
              const actual = `${near.tag || 'el'}[type=${near.type || ''}${near.domId ? ',id' : ''}]`;
              const expected = `${step.control.tag}[type=${step.control.type}${step.control.domId ? ',id' : ''}]`;
              blockedReason = `找到同名控件「${step.control.name}」但属性不匹配（页面：${actual}，录制：${expected}）。`;
            } else if (blockedReason && /^(?:close|关闭|关闭公告|今日关闭|×)$/i.test(step.control.name)) {
              const closeNames = [...new Set(targets
                .filter(el => el.frameId === 0 && el.name && /关闭|close|^×$/i.test(el.name))
                .map(el => el.name!.slice(0, 20)))].slice(0, 4);
              blockedReason += closeNames.length
                ? ` 可见关闭控件：${closeNames.join('、')}。`
                : ` 共观察到 ${targets.length} 个控件，未见关闭按钮。`;
            }
          }
          if (Date.now() >= actionUntil) {
            const healSettings = await authority(page.url);
            const canAttemptHeal = flow.aiHeal !== false && Boolean(model) && 'control' in step
              && !(plan && index === plan.logoutIndex - 1)
              && !healSettings.strictMode && healCount < MAX_AI_HEALS_PER_RUN && stepHealAttempts < MAX_AI_HEALS_PER_STEP;
            if (canAttemptHeal && 'control' in step) {
              let canSkipOptional = step.kind === 'click' && (step.optional === true || nextTargetClear);
              if (!canSkipOptional && step.kind === 'click' && nextStep && 'control' in nextStep
                && nextStep.page === step.page && nextStep.url === step.url) {
                try {
                  const nextEl = matchControl(nextStep.control, targets);
                  canSkipOptional = Boolean(nextEl && !nextEl.disabled && nextEl.layout?.centerHit === true);
                } catch { canSkipOptional = false; }
              }
              const decision = await wait(() => requestStepHeal({
                step, stepIndex: index, totalSteps: flow.steps.length, nextStep,
                pageUrl: page.url, failureReason: blockedReason || '未找到可用控件',
                targets, alerts: observation.alerts, pageContent: observation.content,
                settings: healSettings, canSkipOptional, model: model!, signal,
              }), 12000).catch(() => ({ action: 'abort' as const, reason: '' }));
              if (decision.action === 'already_done') {
                healCount += 1;
                stepHealAttempts += 1;
                (run.heals ??= []).push({
                  step: index + 1, kind: 'already_done',
                  fromName: step.control.name, toName: decision.evidence, reason: decision.reason,
                });
                break;
              } else if (decision.action === 'dismiss_blocker' && decision.element.id) {
                const blockerArgs = { elementId: decision.element.id };
                const blockerRisk = assessAgentAction({ action: 'click_element', args: blockerArgs, elements: [decision.element], settings: healSettings, currentUrl: page.url });
                if (blockerRisk.level === 'normal' && decision.element.risk === 'normal') {
                  healCount += 1;
                  stepHealAttempts += 1;
                  await checkTab(page);
                  const blockerSeq = Math.max(run.step, (page.lastActionSeq || 0) + 1);
                  page.lastActionSeq = blockerSeq;
                  const blockerId = page.taskId + ':' + blockerSeq;
                  executing = true;
                  const blockerRes = await sendAgent(page, 'AGENT_ACT', {
                    action: 'click_element', args: blockerArgs, snapshotId, actionId: blockerId, actionSequence: blockerSeq,
                  });
                  if (blockerRes.error || blockerRes.ok !== true) {
                    if (blockerRes.diagnostics?.executionStatus === 'not-started') executing = false;
                    throw new Error(blockerRes.message || blockedReason || 'AI 尝试关闭遮挡弹窗失败。');
                  }
                  executing = false;
                  (run.heals ??= []).push({
                    step: index + 1, kind: 'dismiss_blocker',
                    toName: decision.element.name || decision.element.domId || '关闭按钮',
                    reason: decision.reason,
                  });
                  await wait(() => new Promise<void>(resolve => setTimeout(resolve, 450)));
                  actionUntil = Date.now() + 4000;
                  await checkTab(page);
                  await authority(page.url);
                  continue;
                }
              } else if (decision.action === 'skip_optional' && canSkipOptional) {
                healCount += 1;
                stepHealAttempts += 1;
                (run.heals ??= []).push({
                  step: index + 1, kind: 'skip_optional',
                  fromName: step.control.name, reason: decision.reason,
                });
                break;
              } else if (decision.action === 'remap') {
                healCount += 1;
                stepHealAttempts += 1;
                target = decision.element;
                pendingRemap = {
                  index,
                  control: controlFromObserved(decision.element),
                  fromName: step.control.name || step.control.domId,
                  toName: decision.element.name || decision.element.domId || decision.element.tag || '控件',
                  reason: decision.reason,
                };
              } else if (decision.reason) {
                throw new Error((blockedReason || '未找到可用控件，请重新示范。') + ' AI 诊断：' + decision.reason);
              }
            }
            if (!pendingRemap || !target) throw new Error(blockedReason || '未找到可用控件，请重新示范。');
          } else {
            await sleep();
            await checkTab(page);
            await authority(page.url);
            continue;
          }
        }
        skipStableCount = 0;
        const action = { search: 'type_text', select: 'select_option', click: 'click_element', handoff:'click_element' }[step.kind];
        const args = { elementId: target.id, ...(step.kind === 'search' ? { text: step.value, submit: false }
          : step.kind === 'select' ? { value: step.value } : {}) };
        const settings = await authority(page.url);
        const risk = assessAgentAction({ action, args, elements: [target], settings, currentUrl: page.url });
        const approvedContinue = github && plan && !settings.strictMode && risk.level === 'confirm' && target.risk === 'confirm';
        if (settings.strictMode || (!approvedContinue && (risk.level !== 'normal' || target.risk !== 'normal')) || target.contentEditable || !target.id)
          throw new Error(risk.reason || '目标需要人工确认。');
        await checkTab(page);
        const actionSequence = Math.max(run.step, (page.lastActionSeq || 0) + 1);
        page.lastActionSeq = actionSequence;
        executing = true;
        const actionId = page.taskId + ':' + actionSequence;
        const originTabId = page.tabId;
        const originWindowId = page.windowId;
        const spawned = new Set<number>();
        const existingTabIds = new Set<number>();
        if (github && plan && typeof chrome.tabs.query === 'function') {
          const currentTabs = await wait(() => chrome.tabs.query({}).catch(() => []));
          for (const item of currentTabs) if (item.id !== undefined) existingTabIds.add(item.id);
        }
        const onCreated = (tab: chrome.tabs.Tab) => {
          if (tab.id !== undefined && plan && isLikelyOAuthTab(tab, originTabId, originWindowId, plan.origin, github ? existingTabIds : undefined)) {
            spawned.add(tab.id);
            oauthChildTabs.add(tab.id);
          }
        };
        if (github && plan) {
          waitingForOAuth = true;
          chrome.tabs.onCreated?.addListener(onCreated);
        }
        try {
          const actResult = await sendAgent(page, 'AGENT_ACT', { action, args, snapshotId, actionId, actionSequence,
            ...(approvedContinue ? { approval: { confirmed:true, actionId }, cdpClick: true } : {}) });
          if (actResult.error || actResult.ok === false || actResult.ok !== true) {
            if (actResult.diagnostics?.executionStatus === 'not-started') {
              executing = false;
              if ((actResult.error === 'ERR_ELEMENT_OCCLUDED' || actResult.error === 'ERR_ELEMENT_MOVED')
                && notStartedRetries < 6 && Date.now() < actionUntil) {
                notStartedRetries += 1;
                await sleep();
                await checkTab(page);
                await authority(page.url);
                continue;
              }
            }
            throw new Error(actResult.message || '无法确认页面操作结果。');
          }
          if (step.kind === 'handoff' && plan) {
            // No script, scan or action on intermediate OAuth pages. Bind a new
            // document only once the original tab or its spawned OAuth tab has
            // reached the approved full URL.
            page.url = github ? plan.returnUrl : plan.loginUrl;
            page.documentId = undefined;
            const landedTabId = await checkTab(page, true, github, github ? spawned : undefined, github ? existingTabIds : undefined);
            if (github && landedTabId !== page.tabId) {
              retiredPages.push({ ...page, url: plan.loginUrl });
              const landedTab = await wait(() => chrome.tabs.get(landedTabId).catch(() => undefined));
              page.tabId = landedTabId;
              page.windowId = landedTab?.windowId;
              page.ownWindow = Boolean(dedicatedWindowId !== undefined && landedTab?.windowId === dedicatedWindowId);
              page.taskId = run.id + '-' + step.page + '-r';
              page.lastActionSeq = 0;
              await agent(page, 'AGENT_START');
            }
            if (github) {
              const loadReturnUntil = Date.now() + 15000;
              let returnReadyAt = 0;
              let deadline = 0;
              let alertDeadline = 0;
              for (;;) {
                await authority(page.url);
                await checkTab(page);
                const back = await agent(page,'AGENT_OBSERVE', { checkHit: true });
                assertPageTarget(page,back);
                if (!back.documentId || back.flags?.passwordField || back.flags?.captcha)
                  throw new Error('返回页面仍需验证，请手动核对。');
                page.documentId = back.documentId;
                reward ||= Boolean(back.alerts?.some(text => /^(?:签到成功|签到奖励已发放|已领取签到奖励)(?:[，。！!\s]|$)/.test(text.trim())
                  && !/失败|未成功|未发放|未领取|尚未/.test(text)));
                if (isPageBusy(back)) {
                  if (Date.now() >= loadReturnUntil) throw new Error('返回页面仍在加载中，请稍后核对当前账号。');
                  await sleep();
                  continue;
                }
                if (!returnReadyAt) {
                  returnReadyAt = Date.now();
                  deadline = returnReadyAt + 10000;
                  alertDeadline = returnReadyAt + 1400;
                }
                const account = matchControl(plan.account,back.elements || []);
                if (account && !account.disabled && account.layout?.visible !== false && (reward || Date.now() >= alertDeadline)) break;
                if (Date.now() >= deadline) throw new Error('登录返回后未找到原账号，请核对当前账号。');
                await sleep();
              }
            }
          }
        } finally {
          if (github && plan) {
            waitingForOAuth = false;
            chrome.tabs.onCreated?.removeListener(onCreated);
          }
        }
        executing = false;
        if (pendingRemap) {
          remappedSteps.set(pendingRemap.index, pendingRemap.control);
          (run.heals ??= []).push({
            step: index + 1,
            kind: 'remap',
            fromName: pendingRemap.fromName,
            toName: pendingRemap.toName,
            reason: pendingRemap.reason,
          });
        }
        break;
      }
    }
    for (const page of pages.values()) {
      await authority(page.url);
      await checkTab(page);
      assertPageTarget(page, await agent(page, 'AGENT_OBSERVE'));
    }
    signal.throwIfAborted();
    run.status = 'done';
    const heals = run.heals || [];
    const onlyAlreadyDone = heals.length > 0 && heals.every(item => item.kind === 'already_done');
    const healNote = onlyAlreadyDone
      ? `（AI 识别已完成：${heals.map(item => item.toName).filter(Boolean).slice(0, 2).join('、') || '目标状态已满足'}）`
      : heals.length ? `（AI 自动纠错 ${heals.length} 处）` : '';
    run.message = (plan ? '已重新登录并核对原账号。' + (reward ? '页面提示签到成功。' : '') : '已执行 ' + run.step + ' 步') + healNote;
  } catch (error) {
    run.status = executing ? 'uncertain' : signal.aborted ? 'stopped' : 'failed';
    run.message = (executing ? '动作结果不明，请人工核对。' : '') + (error as Error).message.slice(0, 180);
  } finally {
    const release = async (page: Page) => {
      await awaitWithTimeout(dispatch({ type: 'AGENT_CANCEL', tabId: page.tabId, taskId: page.taskId }), { timeoutMs: 3000 }).catch(() => {});
      if (signal.aborted || run.status !== 'done') return;
      try {
        const tab = await wait(() => chrome.tabs.get(page.tabId));
        if ((tab.active && !page.ownWindow) || tab.pinned || tab.pendingUrl || tab.url !== page.url) return;
        const [doc] = await wait(() => chrome.scripting.executeScript({ target: { tabId: page.tabId }, func: () => location.href }));
        if (doc?.documentId === page.documentId && doc?.result === page.url) await wait(() => chrome.tabs.remove(page.tabId));
      } catch { /* Leave a changed or inaccessible tab alone. */ }
    };
    const releaseRetired = async (page: Page) => {
      await awaitWithTimeout(dispatch({ type: 'AGENT_CANCEL', tabId: page.tabId, taskId: page.taskId }), { timeoutMs: 3000 }).catch(() => {});
      if (signal.aborted || run.status !== 'done') return;
      try {
        const tab = await wait(() => chrome.tabs.get(page.tabId));
        if ((tab.active && !page.ownWindow) || tab.pinned || tab.pendingUrl) return;
        const tabOrigin = safeOrigin(tab.url);
        const pageOrigin = safeOrigin(page.url);
        if (tabOrigin && pageOrigin && tabOrigin === pageOrigin) {
          await wait(() => chrome.tabs.remove(page.tabId));
        }
      } catch { /* Leave a changed or inaccessible tab alone. */ }
    };
    try {
      await Promise.all([...pages.values()].map(release));
      await Promise.all(retiredPages.map(releaseRetired));
    }
    finally { chrome.tabs.onActivated?.removeListener(takeover); }
  }
  return { remappedSteps };
}
