import { ASSISTANT_SYNC_FIELDS, BACKGROUND_REPLY_PORT } from '../../../utils/background-reply-protocol.js';
import { awaitWithTimeout } from '../../../utils/abortable.js';

const START_TIMEOUT_MS = 5000;
const SYNC_TIMEOUT_MS = 3000;

function reviveError(serialized) {
  if (!serialized) return new Error('执行失败，请重试。');
  if (serialized.name === 'AbortError') {
    return new DOMException(serialized.message || '请求已取消。', 'AbortError');
  }
  if (serialized.name === 'TimeoutError') {
    return new DOMException(serialized.message || '模型请求超时。', 'TimeoutError');
  }
  const error = new Error(serialized.message || '执行失败，请重试。');
  if (typeof serialized.code === 'string' && serialized.code) error.code = serialized.code;
  return error;
}

function terminalResultFields(assistant) {
  if (!assistant || typeof assistant !== 'object') return {};
  const result = {};
  for (const field of ASSISTANT_SYNC_FIELDS) {
    if (['status', 'turnId', 'runId', 'runRevision', 'terminalRunId', 'requestPhase', 'requestPhaseDetail', 'phaseStartedAt'].includes(field)) {
      continue;
    }
    if (Object.hasOwn(assistant, field) && assistant[field] !== undefined) {
      result[field] = structuredClone(assistant[field]);
    }
  }
  return result;
}

function applyAssistantFields(target, source) {
  if (!target || !source) return;
  for (const field of ASSISTANT_SYNC_FIELDS) {
    if (!Object.hasOwn(source, field)) continue;
    if (source[field] === undefined) delete target[field];
    else target[field] = structuredClone(source[field]);
  }
}

/**
 * Sidepanel client for SW background reply execution.
 * Handles START handshakes, live delta streaming, explicit Stop cancellation,
 * non-cancelling detach on window close, and LIST/re-attach when reopened.
 */
export function createBackgroundReplyClient({
  connect,
  now = Date.now,
  onModelEvent = () => {},
  onAutoTitleUpdated = () => {},
  onDecorated = () => {},
  onContextSummary = () => {},
  onSaved = () => {},
  onRunsChanged = () => {},
} = {}) {
  if (typeof connect !== 'function') {
    throw new TypeError('createBackgroundReplyClient requires a connect function.');
  }

  let port = null;
  let detaching = false;
  let disposed = false;
  let requestSeq = 0;

  const activeRuns = new Map();
  const recentRuns = new Map();
  const delegatedRunIds = new Set();
  const pendingStarts = new Map();
  const pendingLists = new Map();
  const attachedRuns = new Map();

  function clearPendingRequests(reason) {
    for (const [id, entry] of pendingStarts) {
      clearTimeout(entry.timer);
      entry.reject(reason);
      pendingStarts.delete(id);
    }
    for (const [id, entry] of pendingLists) {
      clearTimeout(entry.timer);
      entry.reject(reason);
      pendingLists.delete(id);
    }
  }

  function settleAttached(entry, { status, assistant, error }) {
    if (!entry || entry.settled) return;
    entry.settled = true;
    attachedRuns.delete(entry.runId);
    entry.cleanupAbort?.();
    if (status === 'completed') {
      entry.resolve(terminalResultFields(assistant));
      return;
    }
    if (status === 'cancelled') {
      entry.reject(new DOMException('请求已取消。', 'AbortError'));
      return;
    }
    entry.reject(reviveError(error || { message: assistant?.errorMessage, code: assistant?.errorCode }));
  }

  function handleMessage(message) {
    if (!message || typeof message !== 'object') return;

    if (message.type === 'snapshot') {
      activeRuns.clear();
      recentRuns.clear();
      for (const item of message.activeRuns || []) {
        if (item?.ref?.conversationId) activeRuns.set(item.ref.conversationId, item);
      }
      for (const item of message.recentRuns || []) {
        if (item?.ref?.conversationId) recentRuns.set(item.ref.conversationId, item);
      }
      const listWaiter = pendingLists.get(message.requestId);
      if (listWaiter) {
        pendingLists.delete(message.requestId);
        clearTimeout(listWaiter.timer);
        listWaiter.resolve({ activeRuns: [...activeRuns.values()], recentRuns: [...recentRuns.values()] });
      }
      onRunsChanged({ activeRuns: [...activeRuns.values()], recentRuns: [...recentRuns.values()] });
      return;
    }

    if (message.type === 'started') {
      const waiter = pendingStarts.get(message.requestId);
      if (waiter) {
        pendingStarts.delete(message.requestId);
        clearTimeout(waiter.timer);
        waiter.resolve(message.ref);
      }
      return;
    }

    if (message.type === 'start-rejected') {
      const waiter = pendingStarts.get(message.requestId);
      if (waiter) {
        pendingStarts.delete(message.requestId);
        clearTimeout(waiter.timer);
        const error = new Error(message.message || '后台任务启动被拒绝。');
        if (message.code) error.code = message.code;
        waiter.reject(error);
      }
      return;
    }

    if (message.type === 'phase') {
      const conversationId = message.ref?.conversationId;
      const cached = conversationId ? activeRuns.get(conversationId) : null;
      if (cached && cached.ref.runId === message.ref.runId) {
        cached.phase = message.phase;
        cached.phaseDetail = message.phaseDetail;
        cached.phaseStartedAt = message.phaseStartedAt;
      }
      const attached = attachedRuns.get(message.ref?.runId);
      if (attached) {
        try {
          attached.assertOwner?.();
          attached.run.phase(message.phase, message.phaseDetail);
        } catch {
          // Ignore stale UI owner updates.
        }
      }
      return;
    }

    if (message.type === 'message') {
      const conversationId = message.ref?.conversationId;
      const cached = conversationId ? activeRuns.get(conversationId) : null;
      if (cached && cached.ref.runId === message.ref.runId && cached.assistant) {
        applyAssistantFields(cached.assistant, message.patch);
      }
      const attached = attachedRuns.get(message.ref?.runId);
      if (attached) {
        try {
          attached.assertOwner?.();
          attached.run.update(message.patch);
        } catch {
          // Ignore stale UI owner updates.
        }
      }
      return;
    }

    if (message.type === 'context-summary') {
      const cached = message.conversationId ? activeRuns.get(message.conversationId) : null;
      if (cached) cached.contextSummary = message.contextSummary;
      onContextSummary({ conversationId: message.conversationId, contextSummary: message.contextSummary });
      return;
    }

    if (message.type === 'model-event') {
      onModelEvent(message.event);
      return;
    }

    if (message.type === 'terminal') {
      const conversationId = message.ref?.conversationId;
      if (conversationId) {
        if (activeRuns.get(conversationId)?.ref?.runId === message.ref.runId) {
          activeRuns.delete(conversationId);
        }
        recentRuns.set(conversationId, {
          ref: message.ref,
          status: message.status,
          assistant: message.assistant,
          ...(message.error ? { error: message.error } : {}),
          settledAt: now(),
        });
      }
      const attached = attachedRuns.get(message.ref?.runId);
      if (attached) {
        settleAttached(attached, message);
      }
      onRunsChanged({ activeRuns: [...activeRuns.values()], recentRuns: [...recentRuns.values()] });
      return;
    }

    if (message.type === 'decorated') {
      const conversationId = message.ref?.conversationId;
      const recent = conversationId ? recentRuns.get(conversationId) : null;
      if (recent && recent.ref.runId === message.ref.runId && message.assistant) {
        recent.assistant = message.assistant;
      }
      onDecorated({ ref: message.ref, assistant: message.assistant });
      return;
    }

    if (message.type === 'auto-title') {
      const recent = message.conversationId ? recentRuns.get(message.conversationId) : null;
      if (recent) {
        recent.title = message.title;
        recent.autoTitle = message.autoTitle;
      }
      onAutoTitleUpdated({ conversationId: message.conversationId, title: message.title, autoTitle: message.autoTitle });
      return;
    }

    if (message.type === 'saved') {
      onSaved({
        conversationId: message.conversationId,
        syncStatus: message.syncStatus,
        syncError: message.syncError,
        syncDirectoryName: message.syncDirectoryName,
      });
    }
  }

  function handleDisconnect() {
    port = null;
    if (detaching || disposed) return;
    clearPendingRequests(new Error('后台任务连接已中断，请重试。'));
    if (!attachedRuns.size) return;
    // Unexpected disconnect (e.g. SW idle restart): attempt one bounded sync.
    void sync({ timeoutMs: SYNC_TIMEOUT_MS }).then(() => {
      for (const entry of [...attachedRuns.values()]) {
        const active = activeRuns.get(entry.conversationId);
        if (active && active.ref.runId === entry.runId) continue;
        const recent = recentRuns.get(entry.conversationId);
        if (recent && recent.ref.runId === entry.runId) {
          settleAttached(entry, recent);
          continue;
        }
        settleAttached(entry, { status: 'failed', error: { message: '后台任务连接已中断，请重试。' } });
      }
    }).catch(() => {
      for (const entry of [...attachedRuns.values()]) {
        settleAttached(entry, { status: 'failed', error: { message: '后台任务连接已中断，请重试。' } });
      }
    });
  }

  function ensurePort() {
    if (disposed || detaching) throw new DOMException('后台客户端已关闭。', 'AbortError');
    if (port) return port;
    const next = connect({ name: BACKGROUND_REPLY_PORT });
    port = next;
    next.onMessage?.addListener?.(message => {
      if (port === next) handleMessage(message);
    });
    next.onDisconnect?.addListener?.(() => {
      if (port === next) handleDisconnect();
    });
    return next;
  }

  function sendCancel(conversationId, runId) {
    try {
      const activePort = ensurePort();
      activePort.postMessage({ type: 'CANCEL', conversationId, runId });
    } catch {
      // Best-effort cancellation.
    }
  }

  function requestList(timeoutMs = SYNC_TIMEOUT_MS) {
    if (disposed || detaching) return Promise.resolve(null);
    const requestId = `list-${++requestSeq}`;
    return new Promise((resolve, reject) => {
      let activePort;
      try {
        activePort = ensurePort();
      } catch (error) {
        reject(error);
        return;
      }
      const timer = setTimeout(() => {
        pendingLists.delete(requestId);
        reject(new DOMException('同步后台任务超时。', 'TimeoutError'));
      }, timeoutMs);
      timer.unref?.();
      pendingLists.set(requestId, { resolve, reject, timer });
      try {
        activePort.postMessage({ type: 'LIST', requestId });
      } catch (error) {
        clearTimeout(timer);
        pendingLists.delete(requestId);
        reject(error);
      }
    });
  }

  function requestStart(payload, timeoutMs = START_TIMEOUT_MS) {
    const requestId = `start-${++requestSeq}`;
    return new Promise((resolve, reject) => {
      let activePort;
      try {
        activePort = ensurePort();
      } catch (error) {
        reject(error);
        return;
      }
      const timer = setTimeout(() => {
        pendingStarts.delete(requestId);
        reject(new DOMException('启动后台任务超时，请重试。', 'TimeoutError'));
      }, timeoutMs);
      timer.unref?.();
      pendingStarts.set(requestId, { resolve, reject, timer });
      try {
        activePort.postMessage({ type: 'START', requestId, payload });
      } catch (error) {
        clearTimeout(timer);
        pendingStarts.delete(requestId);
        reject(error);
      }
    });
  }

  function sync({ timeoutMs = SYNC_TIMEOUT_MS } = {}) {
    return awaitWithTimeout(requestList(timeoutMs), {
      timeoutMs,
      message: '同步后台任务超时。',
    });
  }

  function waitForAttachedRun(run, conversationId, assertOwner, activeRunRef = null) {
    return new Promise((resolve, reject) => {
      const entry = {
        run,
        runId: run.runId,
        conversationId,
        assertOwner,
        resolve,
        reject,
        settled: false,
        cleanupAbort: null,
      };
      const onAbort = () => {
        if (detaching || disposed) return;
        sendCancel(conversationId, run.runId);
        settleAttached(entry, { status: 'cancelled' });
      };
      entry.cleanupAbort = () => run.signal.removeEventListener('abort', onAbort);
      attachedRuns.set(run.runId, entry);
      run.signal.addEventListener('abort', onAbort, { once: true });
      if (run.signal.aborted) {
        onAbort();
        return;
      }
      const recent = recentRuns.get(conversationId);
      if (recent && recent.ref.runId === (activeRunRef?.runId || run.runId)) {
        settleAttached(entry, recent);
      }
    });
  }

  function execute({
    conversation,
    assistant,
    run,
    profile,
    contextWindow,
    favicon = '',
    assertOwner = () => {},
    kind = 'chat',
    suggestionsEnabled = true,
    autoTitleEnabled = false,
    isManuallyRenamed = false,
  }) {
    delegatedRunIds.add(run.runId);
    return run.execute(async () => {
      run.assertCurrent();
      assertOwner();
      const ref = run.ref;
      if (!ref) throw new Error('后台任务缺少回合归属标识。');

      activeRuns.set(ref.conversationId, {
        ref,
        commandId: run.commandId,
        kind,
        status: run.status,
        phase: run.phaseName,
        startedAt: run.startedAt,
        deadlineAt: run.deadlineAt,
        remainingTimeoutMs: Math.max(1000, run.deadlineAt - now()),
        assistant: structuredClone(assistant),
      });
      onRunsChanged({ activeRuns: [...activeRuns.values()], recentRuns: [...recentRuns.values()] });

      const cleanConversation = structuredClone({
        ...conversation,
        messages: (conversation.messages || []).map(item => {
          const copy = structuredClone(item);
          if (copy.id === ref.userId || copy.id === ref.assistantId) delete copy.optimistic;
          return copy;
        }),
      });

      try {
        await requestStart({
          ref,
          commandId: run.commandId,
          kind,
          startedAt: run.startedAt,
          timeoutMs: Math.max(1000, run.deadlineAt - run.startedAt),
          conversation: cleanConversation,
          profile: structuredClone(profile),
          contextWindow,
          favicon,
          suggestionsEnabled: Boolean(suggestionsEnabled),
          autoTitleEnabled: Boolean(autoTitleEnabled),
          isManuallyRenamed: Boolean(isManuallyRenamed),
        });
      } catch (error) {
        if (activeRuns.get(ref.conversationId)?.ref?.runId === ref.runId) {
          activeRuns.delete(ref.conversationId);
          onRunsChanged({ activeRuns: [...activeRuns.values()], recentRuns: [...recentRuns.values()] });
        }
        throw error;
      }

      run.assertCurrent();
      assertOwner();
      return waitForAttachedRun(run, ref.conversationId, assertOwner, ref);
    });
  }

  function observe({ conversation, assistant, run, activeRun, assertOwner = () => {} }) {
    delegatedRunIds.add(run.runId);
    return run.execute(async () => {
      run.assertCurrent();
      assertOwner();
      const conversationId = activeRun?.ref?.conversationId || conversation?.id;
      return waitForAttachedRun(run, conversationId, assertOwner, activeRun?.ref);
    });
  }

  function detach() {
    detaching = true;
    clearPendingRequests(new DOMException('侧栏已关闭，后台任务继续运行。', 'AbortError'));
    for (const entry of [...attachedRuns.values()]) {
      entry.settled = true;
      entry.cleanupAbort?.();
      attachedRuns.delete(entry.runId);
      entry.resolve(undefined);
    }
    if (port) {
      const current = port;
      port = null;
      try { current.disconnect?.(); } catch {}
    }
  }

  function dispose({ preserveBackground = false } = {}) {
    if (preserveBackground) {
      disposed = true;
      detach();
      return;
    }
    disposed = true;
    for (const entry of [...attachedRuns.values()]) {
      sendCancel(entry.conversationId, entry.runId);
      settleAttached(entry, { status: 'cancelled' });
    }
    clearPendingRequests(new DOMException('后台客户端已关闭。', 'AbortError'));
    if (port) {
      const current = port;
      port = null;
      try { current.disconnect?.(); } catch {}
    }
  }

  return Object.freeze({
    sync,
    execute,
    observe,
    detach,
    dispose,
    getActiveRun: conversationId => activeRuns.get(conversationId) || null,
    getRecentRun: conversationId => recentRuns.get(conversationId) || null,
    hasActiveRun: conversationId => (conversationId ? activeRuns.has(conversationId) : activeRuns.size > 0),
    isDelegated: runId => Boolean(runId && activeRuns.size > 0 && [...activeRuns.values()].some(item => item.ref.runId === runId)),
    wasDelegated: runId => Boolean(runId && delegatedRunIds.has(runId)),
  });
}
