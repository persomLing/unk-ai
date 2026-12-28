import type { LoopBudgetPolicy, ReadOnlyToolDefinition, ToolExecutionContext, ToolExecutionOutcome } from '../types/tools.ts';
import type { DiagnosticInput } from '../utils/diagnostic-schema.ts';

import { awaitWithAbort } from '../utils/abortable.ts';
import { safeDiagnostic } from '../utils/diagnostic-observer.ts';
import { requireBoundPageTarget } from '../utils/page-target.ts';

const encoder = new TextEncoder();
const MAX_ARGUMENT_CHARS = 8192;
const TOOL_SCOPES = new Set(['page', 'repository', 'site', 'web', 'run']);

/** Only JSON evidence crosses into role:tool. Binary evidence and UI sources travel separately. */
export function toolResultJson({ ok, payload, truncated, errorCode }: ToolExecutionOutcome): string {
  return JSON.stringify({ ok, payload, truncated: truncated === true, ...(errorCode ? { errorCode } : {}) });
}

function boundResult(outcome: ToolExecutionOutcome, maxBytes: number): ToolExecutionOutcome {
  const size = (value: ToolExecutionOutcome) => encoder.encode(toolResultJson(value)).length;
  if (size(outcome) <= maxBytes) return outcome;
  const { text, entries, ...metadata } = outcome.payload;
  const result = { ...outcome, payload: metadata, truncated: true };
  if (size(result) > maxBytes) {
    const minimal = { ...result, payload: {} };
    return size(minimal) <= maxBytes ? minimal : { ...minimal, errorCode: undefined };
  }
  if (Array.isArray(entries)) {
    let low = 0;
    let high = entries.length;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (size({ ...result, payload: { ...metadata, entries: entries.slice(0, middle) } }) <= maxBytes) low = middle;
      else high = middle - 1;
    }
    const empty = { ...result, payload: { ...metadata, entries: entries.slice(0, low) } };
    return size(empty) <= maxBytes ? empty : result;
  }
  if (typeof text !== 'string') return result;

  // Search by serialized UTF-8 size, including JSON escapes and the truncation flag.
  const characters = Array.from(text);
  let low = 0;
  let high = Math.min(characters.length, maxBytes);
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    const prefix = characters.slice(0, middle).join('');
    if (size({ ...result, payload: { ...metadata, text: prefix } }) <= maxBytes) low = middle;
    else high = middle - 1;
  }
  return low ? { ...result, payload: { ...metadata, text: characters.slice(0, low).join('') } } : result;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (!value || typeof value !== 'object') return JSON.stringify(value);
  const entries = Object.entries(value).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`;
}

type ExecutorOptions = {
  tools: readonly ReadOnlyToolDefinition[];
  context: ToolExecutionContext;
  budget: Pick<LoopBudgetPolicy, 'maxToolCalls' | 'maxSearches' | 'toolTimeMs' | 'independentWeb'>;
  reservedNames?: Iterable<string>;
  recordDiagnostic?: (event: DiagnosticInput) => unknown;
  now?: () => number;
};

export function createReadOnlyToolExecutor({ tools, context, budget, reservedNames = [], recordDiagnostic, now = Date.now }: ExecutorOptions) {
  let pageTarget: ToolExecutionContext['pageTarget'];
  try {
    const bound = requireBoundPageTarget(context.pageTarget);
    if (bound.tabId >= 0) pageTarget = Object.freeze({ ...context.pageTarget });
  }
  catch { /* Run-scoped tools can run without a browser target. */ }
  const registry = new Map<string, ReadOnlyToolDefinition>();
  for (const tool of tools) {
    if (tool.access !== 'read-only' || tool.retrySafe !== true || tool.cancellation !== 'abort-signal') {
      throw new TypeError('工具必须声明只读访问、可安全重试和信号取消。');
    }
    if (!TOOL_SCOPES.has(tool.scope)) throw new TypeError('工具执行范围无效。');
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(tool.name) || registry.has(tool.name)) throw new TypeError('工具名称无效或重复。');
    if (!Number.isSafeInteger(tool.timeoutMs) || tool.timeoutMs < 1 || tool.timeoutMs > 2 ** 31 - 1
      || !Number.isSafeInteger(tool.maxResultBytes) || tool.maxResultBytes < 96) throw new TypeError('工具预算无效。');
    if (tool.requiresVision && !context.supportsVision) throw new TypeError('当前模型不支持视觉工具。');
    registry.set(tool.name, Object.freeze({ ...tool }));
  }
  function assertNoNameConflicts(names: Iterable<string>) {
    for (const name of names) {
      if (registry.has(name)) throw new TypeError(`只读工具与现有工具重名：${name}`);
    }
  }
  assertNoNameConflicts(reservedNames);

  const cache = new Map<string, Promise<ToolExecutionOutcome>>();
  let callsUsed = 0;
  let searchesUsed = 0;
  let toolMs = 0;
  let active = 0;
  let activeSince = 0;
  const searchLimit = budget.maxSearches ?? Infinity;
  const independent = (tool: ReadOnlyToolDefinition) => budget.independentWeb && tool.scope === 'web';
  const remainingCalls = () => Math.max(0, budget.maxToolCalls - callsUsed);
  const webBudget = tools.find(tool => tool.scope === 'web' && tool.webBudget)?.webBudget;
  const remainingSearches = () => webBudget?.exhausted() ? 0 : Math.max(0, searchLimit - searchesUsed);
  const remainingToolMs = (at = now()) => Math.max(0, Math.min(context.deadlineAt - at,
    budget.toolTimeMs - toolMs - (active ? Math.max(0, at - activeSince) : 0)));

  function availableMs(tool: ReadOnlyToolDefinition, at = now()) {
    if (tool.scope === 'web' && tool.webBudget?.exhausted()) return 0;
    if (tool.countsAgainstSearchBudget && !remainingSearches()) return 0;
    if (independent(tool)) return Math.max(0, context.deadlineAt - at);
    return remainingCalls() ? remainingToolMs(at) : 0;
  }

  function report(status: 'started' | 'completed' | 'failed' | 'rejected' | 'cancelled', tool?: ReadOnlyToolDefinition,
    outcome?: ToolExecutionOutcome, durationMs = 0, cached = false, reason?: string) {
    const web = tool?.scope === 'web';
    safeDiagnostic(recordDiagnostic, { event: `${web ? 'research' : 'reading'}.${status}`, source: web ? 'web-research' : 'page-reading',
      context: { runId: context.runId, tabId: pageTarget?.tabId, documentId: pageTarget?.documentId, actionId: tool?.name },
      data: { purpose: 'answer', stage: 'execute', readOnly: true, durationMs, cached, ...(outcome ? {
        ok: outcome.ok, truncated: outcome.truncated === true, imageCount: outcome.ephemeralImages?.length ?? 0,
        bytes: encoder.encode(toolResultJson(outcome)).length,
      } : {}) },
      ...(outcome?.errorCode ? { error: { code: outcome.errorCode, reason: reason ?? 'unavailable' } } : {}),
    });
  }

  function rejected(errorCode: string, reason: string, tool?: ReadOnlyToolDefinition): ToolExecutionOutcome {
    const outcome = { ok: false, payload: {}, errorCode };
    report('rejected', tool, outcome, 0, false, reason);
    return outcome;
  }

  // Prepare every call against the same source allowlist before dispatching a batch.
  function prepare(name: string, input: string): () => Promise<ToolExecutionOutcome> {
    context.signal.throwIfAborted();
    const tool = registry.get(name);
    if (!tool || tool.scope !== 'run' && tool.scope !== 'web' && !pageTarget) {
      return async () => rejected('TOOL_UNAVAILABLE', 'unavailable', tool);
    }
    let args: unknown;
    let key: string;
    try {
      if (typeof input !== 'string' || input.length > MAX_ARGUMENT_CHARS) throw new Error();
      const parsed: unknown = JSON.parse(input);
      args = tool.validateArgs(parsed);
      if (args === undefined) throw new Error();
      key = JSON.stringify([name, tool.canonicalKey?.(args) ?? canonicalJson(parsed)]);
    } catch { return async () => rejected('TOOL_INVALID_ARGUMENTS', 'invalid-data', tool); }

    return () => dispatch(tool, args, key);
  }

  async function dispatch(tool: ReadOnlyToolDefinition, args: unknown, key: string): Promise<ToolExecutionOutcome> {
    context.signal.throwIfAborted();
    const cached = cache.get(key);
    if (cached) {
      const outcome = await awaitWithAbort(cached, context.signal);
      context.signal.throwIfAborted();
      report(outcome.ok ? 'completed' : 'failed', tool, outcome, 0, true);
      return outcome;
    }
    const startedAt = now();
    const remaining = availableMs(tool, startedAt);
    if (remaining <= 0) {
      return rejected('TOOL_BUDGET_EXHAUSTED', 'overflow', tool);
    }

    const charge = !independent(tool);
    if (charge) {
      callsUsed++;
      if (active++ === 0) activeSince = startedAt;
    }
    if (tool.countsAgainstSearchBudget) searchesUsed++;
    const webEnd = tool.scope === 'web' ? tool.webBudget?.start(startedAt) : undefined;
    const timeoutMs = Math.min(tool.timeoutMs, Math.ceil(remaining), (webEnd ?? Infinity) - startedAt);
    const signal = AbortSignal.any([context.signal, AbortSignal.timeout(timeoutMs)]);
    const pending = Promise.resolve().then(async () => {
      report('started', tool);
      try {
        signal.throwIfAborted();
        const outcome = boundResult(await awaitWithAbort(tool.execute(args, {
          ...context, pageTarget, signal, deadlineAt: Math.min(context.deadlineAt, startedAt + timeoutMs),
        }), signal), tool.maxResultBytes);
        signal.throwIfAborted();
        report(outcome.ok ? 'completed' : 'failed', tool, outcome, now() - startedAt);
        return outcome;
      } catch (error) {
        const failure = error as { name?: string; code?: string } | null;
        if (context.signal.aborted || failure?.name === 'AbortError') {
          report('cancelled', tool, { ok: false, payload: {}, errorCode: 'TOOL_CANCELLED' }, now() - startedAt, false, 'aborted');
          context.signal.throwIfAborted();
          throw error;
        }
        if (failure?.code === 'PAGE_CHANGED' || ['NotAllowedError', 'SecurityError'].includes(failure?.name ?? '')
          || /PERMISSION|DENIED|FORBIDDEN|REJECTED/.test(failure?.code ?? '')) {
          const changed = failure?.code === 'PAGE_CHANGED';
          report('failed', tool, { ok: false, payload: {}, errorCode: changed ? 'PAGE_CHANGED' : 'TOOL_PERMISSION_DENIED' },
            now() - startedAt, false, changed ? 'page-changed' : 'permission-denied');
          throw error;
        }
        const timeout = signal.aborted || failure?.name === 'TimeoutError';
        const outcome = { ok: false, payload: {}, errorCode: timeout ? 'TOOL_TIMEOUT' : 'TOOL_FAILED' };
        report('failed', tool, outcome, now() - startedAt, false, timeout ? 'timeout' : 'unavailable');
        // The outer timer can fire before the session's timer at the same
        // deadline. Keep sibling evidence and finish the parent answer.
        if (timeout && webEnd !== undefined && webEnd < context.deadlineAt
          && (tool.webBudget?.exhausted() || (signal.aborted && startedAt + timeoutMs >= webEnd))) {
          return { ...outcome, payload: { notice: '联网检索已达到时限，本次未取得新资料。请明确说明证据缺口。' } };
        }
        if (tool.scope === 'web') throw error;
        return outcome;
      } finally {
        if (charge && --active === 0) toolMs += Math.max(0, now() - activeSince);
      }
    });
    cache.set(key, pending);
    return pending;
  }

  async function execute(name: string, input: string) { return prepare(name, input)(); }

  return Object.freeze({ prepare, execute, assertNoNameConflicts, availableMs, operationCount: () => cache.size, remainingCalls, remainingSearches, remainingToolMs });
}
