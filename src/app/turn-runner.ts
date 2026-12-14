import type { ReplyPhase, RunStatus, TerminalRunStatus, TurnRef } from '../types/domain.ts';
import type { AssistantPatch, BeginTurnOptions, ConversationRepository } from './conversation-repository.ts';

export type TurnResult = AssistantPatch;
export type TurnMode = 'chat' | 'agent' | 'image';

type TurnEventType = 'started' | 'bound' | 'phase' | 'message' | 'terminal' | 'persistence-error' | 'commit-error';
type Timer = ReturnType<typeof setTimeout>;

export interface TurnEvent {
  type: TurnEventType;
  commandId: string;
  runId: string;
  mode: TurnMode;
  status: RunStatus;
  phase: ReplyPhase;
  seq: number;
  conversationId: string | null;
  turnId: string | null;
  assistantId: string | null;
  userId: string | null;
  startedAt: number;
  at: number;
}

interface MessageEvent extends Omit<TurnRef, 'userId'> {
  userId?: string;
  seq: number;
  patch?: AssistantPatch;
}

type TurnOperation = (run: TurnRun) => TurnResult | void | null | PromiseLike<TurnResult | void | null>;
type TurnExecution = Promise<TurnResult | void | null>;
type ErrorDetails = { name?: string; message?: string; code?: string };

export interface TurnRun {
  readonly commandId: string;
  readonly runId: string;
  readonly signal: AbortSignal;
  readonly startedAt: number;
  readonly ref: TurnRef | null;
  readonly status: RunStatus;
  readonly phaseName: ReplyPhase;
  readonly deadlineAt: number;
  assertCurrent(): void;
  bind(args: Omit<BeginTurnOptions, 'runId'>): TurnRef;
  phase(value: ReplyPhase, detail?: unknown): boolean;
  accept(event: MessageEvent | null | undefined): boolean;
  update(patch: AssistantPatch): boolean;
  complete(fields?: TurnResult): boolean;
  fail(error: unknown): boolean;
  cancel(reason?: unknown): boolean;
  execute(operation: TurnOperation): TurnExecution;
}

interface RunnerDependencies {
  repository?: Pick<ConversationRepository, 'begin' | 'update' | 'finish' | 'schedule'>;
  createId?: () => string;
  now?: () => number;
  setTimer?: (callback: () => void, delay: number) => Timer;
  clearTimer?: (timer?: Timer) => void;
  historyLimit?: number;
}

interface RunOptions {
  commandId?: string;
  mode?: TurnMode;
  timeoutMs?: number;
  runId?: string;
  startedAt?: number;
  deadlineAt?: number;
}

import { awaitWithAbort } from '../utils/abortable.ts';
import { ANSWER_TIMEOUT_MS } from './model-timeouts.ts';

const TERMINAL = new Set(['completed', 'failed', 'cancelled']);
const PHASES = new Set(['preparing', 'reading', 'reading-index', 'reading-related', 'checking-evidence', 'reading-deep', 'reading-network', 'researching', 'checking-research', 'web-research', 'saving', 'compressing', 'collecting-context', 'waiting-model', 'reasoning', 'answering', 'scanning-video', 'recognizing-video', 'generating-image']);

/** One document's turn coordinator. It owns execution, cancellation and the
 * terminal commit; storage owns durability and the UI only observes events.
 * A command id identifies delivery, not prompt text. IDs are never reused for
 * a deliberate retry. Browser Agent action leases remain background-owned.
 */
export function createTurnRunner({ repository, createId = () => crypto.randomUUID(), now = Date.now,
  setTimer = setTimeout, clearTimer = clearTimeout, historyLimit = 64 }: RunnerDependencies = {}) {
  if (!repository) throw new TypeError('TurnRunner requires a conversation repository.');
  const commands = new Map<string, TurnRun>();
  const listeners = new Set<(event: Readonly<TurnEvent>) => unknown>();
  let active: TurnRun | null = null;
  let disposed = false;
  let activeDetach: (() => void) | null = null;

  function notify(event: TurnEvent): void {
    const snapshot = Object.freeze(event);
    for (const listener of listeners) {
      try { listener(snapshot); } catch { /* A view is not an execution owner. */ }
    }
  }

  function begin({ commandId = createId(), mode = 'chat', timeoutMs = ANSWER_TIMEOUT_MS, runId = createId(), startedAt = now(), deadlineAt }: RunOptions = {}): TurnRun {
    if (disposed) throw new DOMException('本次会话运行环境已关闭。', 'AbortError');
    if (commands.has(commandId)) return commands.get(commandId)!;
    if (active) throw new Error('当前回合尚未结束，请先停止或排队。');
    const controller = new AbortController();
    const deadline = Number.isFinite(deadlineAt) ? deadlineAt! : startedAt + timeoutMs;
    const remaining = Number.isFinite(deadlineAt) ? Math.max(0, deadline - now()) : timeoutMs;
    let status: RunStatus = 'preparing', phase: ReplyPhase = 'preparing', ref: TurnRef | null = null, sequence = 0;
    let phaseStartedAt = startedAt, phaseDetail: string | undefined;
    let execution: TurnExecution | null = null, timer: Timer | null = null;
    const isOpen = () => !TERMINAL.has(status) && active === run && !controller.signal.aborted;
    const emit = (type: TurnEventType) => notify({ type, commandId, runId, mode, status, phase, seq: sequence,
      conversationId: ref?.conversationId || null, turnId: ref?.turnId || null,
      assistantId: ref?.assistantId || null, userId: ref?.userId || null, startedAt, at: now() });

    function settle(nextStatus: TerminalRunStatus, fields: TurnResult = {}): boolean {
      if (!isOpen()) return false;
      // Single synchronous commit point. Async folder sync cannot reopen it.
      status = nextStatus;
      phase = 'idle';
      clearTimer(timer!);
      const messageStatus = nextStatus === 'completed' ? 'complete' : nextStatus === 'cancelled' ? 'stopped' : 'error';
      try {
        if (ref) {
          const replyTiming = fields.replyTiming?.version === 1 && Number.isSafeInteger(fields.replyTiming.durationMs)
            ? fields.replyTiming!
            : { version: 1 as const, durationMs: Math.max(0, now() - startedAt) };
          const committed = repository!.finish(ref, { ...fields, status: messageStatus,
            replyTiming,
            reasoningStartedAt: undefined, reasoningFinishedAt: undefined });
          if (!committed) {
            status = 'cancelled';
            controller.abort(new DOMException('本轮消息已被替换。', 'AbortError'));
          } else {
            try { repository!.schedule(ref); }
            catch { emit('persistence-error'); }
          }
        }
      } catch (error) {
        status = 'failed';
        controller.abort(error);
        emit('commit-error');
      } finally {
        if (active === run) active = null;
        emit('terminal');
      }
      return true;
    }

    const run: TurnRun = Object.freeze<TurnRun>({
      commandId, runId, signal: controller.signal,
      get startedAt() { return startedAt; },
      get ref() { return ref; },
      get status() { return status; },
      get phaseName() { return phase; },
      get deadlineAt() { return deadline; },
      assertCurrent() {
        controller.signal.throwIfAborted();
        if (!isOpen()) throw new DOMException('本次执行已结束或被替换。', 'AbortError');
      },
      bind(args) {
        run.assertCurrent();
        if (ref) {
          if (args.assistant?.id !== ref.assistantId || args.conversation?.id !== ref.conversationId) {
            throw new Error('不能把执行重新绑定到另一回合。');
          }
          return ref;
        }
        ref = repository!.begin({ ...args, runId });
        repository!.update(ref, { replyTiming: { version: 1, startedAt },
          requestPhase: phase, phaseStartedAt, requestPhaseDetail: phaseDetail });
        emit('bound');
        return ref;
      },
      phase(value, detail) {
        if (!isOpen() || !PHASES.has(value)) return false;
        const changed = phase !== value;
        const nextDetail = typeof detail === 'string' ? detail.slice(0, 120) : undefined;
        if (!changed && phaseDetail === nextDetail) return true;
        phase = value;
        if (changed) phaseStartedAt = now();
        phaseDetail = nextDetail;
        status = ['waiting-model', 'reasoning', 'answering', 'generating-image'].includes(value) ? 'running' : 'preparing';
        if (ref) repository!.update(ref, { requestPhase: value, ...(changed ? { phaseStartedAt } : {}), requestPhaseDetail: phaseDetail });
        emit('phase');
        return true;
      },
      accept(event) {
        if (!isOpen() || !ref || !event || event.runId !== runId
          || event.conversationId !== ref.conversationId || event.turnId !== ref.turnId
          || event.assistantId !== ref.assistantId || !Number.isInteger(event.seq) || event.seq <= sequence) return false;
        if (!repository!.update(ref, event.patch || {})) return false;
        sequence = event.seq;
        emit('message');
        return true;
      },
      update(patch) { return ref ? run.accept({ ...ref, seq: sequence + 1, patch }) : false; },
      complete(fields = {}) {
        if (ref && !String(fields.content || '').trim()) return run.fail(new Error('模型返回了空回答，请重试。'));
        return settle('completed', fields);
      },
      fail(error) {
        if ((error as ErrorDetails | null | undefined)?.name === 'AbortError') return run.cancel(error);
        const errorCode = typeof (error as ErrorDetails | null | undefined)?.code === 'string' && /^[A-Z][A-Z0-9_]{2,79}$/.test((error as ErrorDetails).code!) ? (error as ErrorDetails).code : undefined;
        const changed = settle('failed', {
          errorMessage: (error as ErrorDetails | null | undefined)?.message || '执行失败，请重试。',
          ...(errorCode ? { errorCode } : {}),
        });
        if (changed) controller.abort(error);
        return changed;
      },
      cancel(reason: unknown = new DOMException('请求已取消。', 'AbortError')) {
        const changed = (reason as ErrorDetails | null | undefined)?.name === 'TimeoutError'
          ? settle('failed', { errorMessage: (reason as ErrorDetails).message }) : settle('cancelled');
        if (changed) controller.abort(reason);
        return changed;
      },
      execute(operation) {
        if (execution) return execution;
        if (!isOpen()) return Promise.resolve(null);
        execution = (async () => {
          try {
            const result = await awaitWithAbort(Promise.resolve().then(() => {
              run.assertCurrent();
              return operation(run);
            }), controller.signal);
            if (isOpen()) run.complete(result || {});
            return result;
          } catch (error) {
            if (isOpen()) run.fail(error);
            return null;
          } finally {
            if (isOpen()) run.fail(new Error('生成已中断，请重试。'));
          }
        })();
        return execution;
      },
    });
    const detachRun = () => {
      if (TERMINAL.has(status)) return;
      status = 'cancelled';
      phase = 'idle';
      clearTimer(timer!);
    };
    active = run;
    activeDetach = detachRun;
    commands.set(commandId, run);
    while (commands.size > historyLimit) {
      const [key, oldest] = commands.entries().next().value!;
      if (oldest === active) break;
      commands.delete(key);
    }
    timer = setTimer(() => {
      const message = '本轮执行超时，已保留生成内容，请重试。';
      if (mode === 'chat' && ['waiting-model', 'reasoning', 'answering'].includes(phase)) {
        run.fail(Object.assign(new Error(message), { name: 'TimeoutError', code: 'ERR_MODEL_TIMEOUT' }));
      } else {
        run.cancel(new DOMException(message, 'TimeoutError'));
      }
    }, remaining);
    emit('started');
    return run;
  }

  return Object.freeze({ begin, active: () => active,
    hasCommand: (commandId: string) => commands.has(commandId),
    cancel: (reason?: unknown) => active?.cancel(reason) || false,
    subscribe(listener: (event: Readonly<TurnEvent>) => unknown) { listeners.add(listener); return () => listeners.delete(listener); },
    dispose({ detach = false } = {}) {
      disposed = true;
      if (detach) {
        const detachFn = activeDetach;
        active = null;
        activeDetach = null;
        detachFn?.();
      } else {
        active?.cancel();
      }
      commands.clear();
      listeners.clear();
    },
  });
}

export type TurnRunner = ReturnType<typeof createTurnRunner>;
