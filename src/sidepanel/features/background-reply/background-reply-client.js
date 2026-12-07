import { ASSISTANT_SYNC_FIELDS, BACKGROUND_REPLY_PORT } from '../../../utils/background-reply-protocol.js';

const START_TIMEOUT_MS = 5000;
const SYNC_TIMEOUT_MS = 3000;

function connectionLost() {
  return Object.assign(new Error('无法确认后台任务状态，已保留现有内容。请重新同步或重试。'), {
    code: 'BACKGROUND_CONNECTION_LOST',
  });
}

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
  syncTimeoutMs = SYNC_TIMEOUT_MS,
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
  let lastSnapshotSeq = 0;
  let disconnectSeq = 0;
  let reconnecting = false;

  const activeRuns = new Map();
  const recentRuns = new Map();
  const delegatedRunIds = new Set();
  const workerRunIds = new Set();
  const pendingStarts = new Map();
  const abandonedStarts = new Map();
  const pendingLists = new Map();
  const attachedRuns = new Map();

  function remember(set, runId) {
    set.add(runId);
    if (set.size > 64) set.delete(set.values().next().value);
  }

  function clearPendingRequests(reason) {
    for (const [id, entry] of pendingStarts) {
      clearTimeout(entry.timer);
      entry.reject(reason);
      pendingStarts.delete(id);
    }
    clearPendingLists(reason);
  }

  function clearPendingLists(reason) {
    for (const [id, entry] of pendingLists) {
      clearTimeout(entry.timer);
      entry.reject(reason);
      pendingLists.delete(id);
    }
  }

  function runsSnapshot() {
    return { activeRuns: [...activeRuns.values()], recentRuns: [...recentRuns.values()] };
  }

  function notifyRunsChanged() {
    try { onRunsChanged(runsSnapshot()); } catch { /* UI observers cannot release runs. */ }
  }

  function settleAttached(entry, { status, assistant, error }) {
    if (!entry || entry.settled) return;
    entry.settled = true;
    attachedRuns.delete(entry.runId);
    entry.cleanupAbort?.();
    if (assistant) entry.run.update(terminalResultFields(assistant));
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
      const listWaiter = pendingLists.get(message.requestId);
      if (!listWaiter) return;
      pendingLists.delete(message.requestId);
      clearTimeout(listWaiter.timer);
      if (listWaiter.sequence < lastSnapshotSeq) {
        listWaiter.resolve(runsSnapshot());
        return;
      }
      lastSnapshotSeq = listWaiter.sequence;
      const newerStarts = [...pendingStarts.values()].filter(entry => entry.sequence > lastSnapshotSeq)
        .map(({ ref }) => ownedRun(activeRuns, ref)).filter(Boolean);
      activeRuns.clear();
      recentRuns.clear();
      for (const item of message.activeRuns || []) {
        if (item?.ref?.conversationId) activeRuns.set(item.ref.conversationId, item);
      }
      for (const item of message.recentRuns || []) {
        if (item?.ref?.conversationId) recentRuns.set(item.ref.conversationId, item);
      }
      for (const item of newerStarts) {
        if (!activeRuns.has(item.ref.conversationId)) activeRuns.set(item.ref.conversationId, item);
      }
      listWaiter.resolve(runsSnapshot());
      notifyRunsChanged();
      return;
    }

    if (message.type === 'started') {
      abandonedStarts.delete(message.requestId);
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
        workerRunIds.delete(waiter.ref.runId);
        waiter.reject(error);
      } else {
        const abandoned = abandonedStarts.get(message.requestId);
        if (abandoned) {
          abandonedStarts.delete(message.requestId);
          workerRunIds.delete(abandoned.ref.runId);
          Promise.resolve().then(abandoned.onUnacceptedStart).catch(() => {});
        }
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
      notifyRunsChanged();
      return;
    }

    if (message.type === 'decorated') {
      const conversationId = message.ref?.conversationId;
      const recent = conversationId ? recentRuns.get(conversationId) : null;
      if (recent && recent.ref.runId === message.ref.runId && message.assistant) {
        recent.assistant ||= {};
        applyAssistantFields(recent.assistant, message.assistant);
      }
      onDecorated({ ref: message.ref, assistant: message.assistant });
      return;
    }

    if (message.type === 'auto-title') {
      const recent = message.conversationId ? recentRuns.get(message.conversationId) : null;
      if (recent && recent.ref.runId === message.ref?.runId) {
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
        writeRevision: message.writeRevision,
        writeTimelineRevision: message.writeTimelineRevision,
      });
    }
  }

  function ownedRun(runs, { conversationId, runId }) {
    const item = runs.get(conversationId);
    return item?.ref?.runId === runId ? item : null;
  }

  function recoverDisconnectedRuns({ refs, starts, attached }, synchronized) {
    if (detaching || disposed) return;
    const error = connectionLost();
    const remoteActive = ref => synchronized && ownedRun(activeRuns, ref);
    const remoteRecent = ref => ownedRun(recentRuns, ref);
    // Clear only owners seen on the closed port. A late failure can never
    // remove a newer run for the same conversation.
    for (const ref of refs.values()) {
      if (remoteActive(ref) || remoteRecent(ref)) continue;
      if (ownedRun(activeRuns, ref)) activeRuns.delete(ref.conversationId);
      workerRunIds.delete(ref.runId);
    }
    for (const [requestId, entry] of starts) {
      if (pendingStarts.get(requestId) !== entry) continue;
      const recovered = remoteActive(entry.ref) || remoteRecent(entry.ref);
      if (recovered) entry.resolve(recovered.ref);
      else entry.reject(error);
    }
    for (const entry of attached) {
      if (attachedRuns.get(entry.runId) !== entry || remoteActive(entry)) continue;
      settleAttached(entry, remoteRecent(entry) || { status: 'failed', error });
    }
    for (const [requestId, entry] of abandonedStarts) {
      if (!refs.has(entry.ref.runId)) continue;
      abandonedStarts.delete(requestId);
      if (remoteActive(entry.ref)) sendCancel(entry.ref.conversationId, entry.ref.runId);
      else if (!remoteRecent(entry.ref)) {
        Promise.resolve().then(() => entry.onUnacceptedStart?.({ uncertain: !synchronized })).catch(() => {});
      }
    }
    notifyRunsChanged();
  }

  function handleDisconnect() {
    port = null;
    if (detaching || disposed) return;
    const disconnected = ++disconnectSeq;
    clearPendingLists(connectionLost());
    if (reconnecting) return;
    const starts = [...pendingStarts.entries()];
    const attached = [...attachedRuns.values()];
    const refs = new Map([...activeRuns.values(), ...pendingStarts.values(), ...abandonedStarts.values()]
      .map(({ ref }) => [ref.runId, ref]));
    for (const entry of attached) refs.set(entry.runId, entry);
    if (!refs.size) return;
    // Reattach through one bounded LIST. Never repeat a possibly received START.
    reconnecting = true;
    void sync().then(
      () => recoverDisconnectedRuns({ refs, starts, attached }, disconnectSeq === disconnected),
      () => recoverDisconnectedRuns({ refs, starts, attached }, false),
    ).finally(() => { reconnecting = false; });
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

  function requestList(timeoutMs) {
    if (disposed || detaching) return Promise.resolve(null);
    const sequence = ++requestSeq;
    const requestId = `list-${sequence}`;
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
      pendingLists.set(requestId, { resolve, reject, timer, sequence });
      try {
        activePort.postMessage({ type: 'LIST', requestId });
      } catch (error) {
        clearTimeout(timer);
        pendingLists.delete(requestId);
        reject(error);
      }
    });
  }

  function requestStart(payload, signal, onUnacceptedStart, timeoutMs = START_TIMEOUT_MS) {
    const sequence = ++requestSeq;
    const requestId = `start-${sequence}`;
    return new Promise((resolve, reject) => {
      if (signal.aborted) { reject(signal.reason); return; }
      let activePort;
      try {
        activePort = ensurePort();
      } catch (error) {
        reject(error);
        return;
      }
      const { conversationId, runId } = payload.ref;
      const finish = callback => value => {
        clearTimeout(timer);
        pendingStarts.delete(requestId);
        signal.removeEventListener('abort', onAbort);
        callback(value);
      };
      const fail = finish(reject);
      const cancel = error => {
        if (!detaching && !disposed) {
          abandonedStarts.set(requestId, { ref: payload.ref, onUnacceptedStart });
          if (abandonedStarts.size > 64) abandonedStarts.delete(abandonedStarts.keys().next().value);
          sendCancel(conversationId, runId);
        }
        fail(error);
      };
      const onAbort = () => cancel(signal.reason);
      const timer = setTimeout(() => cancel(new DOMException('启动后台任务超时，请重试。', 'TimeoutError')), timeoutMs);
      timer.unref?.();
      pendingStarts.set(requestId, { resolve: finish(resolve), reject: fail, timer, ref: payload.ref, sequence });
      signal.addEventListener('abort', onAbort, { once: true });
      try {
        remember(workerRunIds, runId);
        activePort.postMessage({ type: 'START', requestId, payload });
      } catch (error) {
        workerRunIds.delete(runId);
        fail(error);
      }
    });
  }

  function sync({ timeoutMs = syncTimeoutMs } = {}) {
    return requestList(timeoutMs);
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
    onUnacceptedStart,
  }) {
    remember(delegatedRunIds, run.runId);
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
      notifyRunsChanged();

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
        }, run.signal, onUnacceptedStart);
      } catch (error) {
        if (activeRuns.get(ref.conversationId)?.ref?.runId === ref.runId) {
          activeRuns.delete(ref.conversationId);
          notifyRunsChanged();
        }
        throw error;
      }

      try {
        run.assertCurrent();
        assertOwner();
      } catch (error) {
        if (!detaching && !disposed) sendCancel(ref.conversationId, ref.runId);
        throw error;
      }
      return waitForAttachedRun(run, ref.conversationId, assertOwner, ref);
    });
  }

  function observe({ conversation, assistant, run, activeRun, assertOwner = () => {} }) {
    remember(delegatedRunIds, run.runId);
    remember(workerRunIds, run.runId);
    return run.execute(async () => {
      run.assertCurrent();
      assertOwner();
      const conversationId = activeRun?.ref?.conversationId || conversation?.id;
      return waitForAttachedRun(run, conversationId, assertOwner, activeRun?.ref);
    });
  }

  function detach() {
    detaching = true;
    abandonedStarts.clear();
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
    for (const { ref } of pendingStarts.values()) sendCancel(ref.conversationId, ref.runId);
    for (const entry of [...attachedRuns.values()]) {
      sendCancel(entry.conversationId, entry.runId);
      settleAttached(entry, { status: 'cancelled' });
    }
    disposed = true;
    abandonedStarts.clear();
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
    isDelegated: runId => workerRunIds.has(runId),
    wasDelegated: runId => Boolean(runId && delegatedRunIds.has(runId)),
  });
}
