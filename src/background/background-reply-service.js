import { createTurnRunner } from '../app/turn-runner.js';
import { createConversationRepository } from '../app/conversation-repository.js';
import { createChatService } from '../app/chat-service.js';
import { createContextService } from '../app/context-service.js';
import { createContextAssembler } from '../app/context-assembler.js';
import { createModelGateway } from '../app/model-gateway.js';
import { createConversationSaver } from '../sidepanel/features/storage/conversation-save.js';
import { createSkillContextProvider } from '../sidepanel/features/skills/skill-context.js';
import { createVideoContextProvider } from '../sidepanel/features/video-notes/transcript-context.js';
import { createVideoNotesCommand } from '../sidepanel/features/video-notes/video-notes-command.js';
import { createImageReply } from '../sidepanel/features/illustration/image-reply.js';
import { createResearchToolSession } from '../sidepanel/features/web-research/research-tools.js';
import { createPublicResearchTransport } from '../sidepanel/features/web-research/public-research-transport.js';
import { createFundToolSession } from '../sidepanel/features/fund-mode/fund-answer-loop.js';
import { createConversationAutoTitle } from '../sidepanel/features/history/conversation-auto-title.js';
import { readNextExploration, NEXT_EXPLORATION_KEY } from '../sidepanel/features/messages/suggestion-preference.js';
import { McpClientError } from '../utils/mcp-http-client.js';
import { directImageForMessage } from '../utils/image-generation-command.js';
import { loadConversation as defaultLoadConversation, saveConversationByStorage as defaultSaveConversationByStorage } from '../utils/conversation-store.js';
import { executeMcpProxyRequest, abortMcpProxyRequest } from './mcp-proxy.js';
import {
  BACKGROUND_REPLY_KEEPALIVE_MS,
  BACKGROUND_REPLY_PORT,
  BACKGROUND_REPLY_RECENT_LIMIT,
  BACKGROUND_REPLY_RECENT_TTL_MS,
  isTrustedSidepanelSender,
  safeAssistantSnapshot,
} from '../utils/background-reply-protocol.js';

const CONVERSATION_ORGANIZATION_KEY = 'conversationOrganization';

/** Direct in-process MCP transport for Service Worker execution (never calls runtime.sendMessage to self). */
function createDirectMcpProxyTransport({ execute = executeMcpProxyRequest, abort = abortMcpProxyRequest, fetchImpl } = {}) {
  let seq = 0;
  return async function directMcpTransport({ url, method = 'POST', headers = {}, body = '', timeoutMs = 18000, signal } = {}) {
    if (signal?.aborted) throw new DOMException('已取消 MCP 请求。', 'AbortError');
    const requestId = `sw-mcp-${Date.now()}-${++seq}`;
    const onAbort = () => {
      try { abort(requestId); } catch {}
    };
    signal?.addEventListener?.('abort', onAbort, { once: true });
    try {
      const response = await execute({ requestId, url, method, headers, body, timeoutMs }, fetchImpl ? { fetchImpl } : {});
      if (signal?.aborted || response?.code === 'MCP_ABORTED') {
        throw new DOMException('已取消 MCP 请求。', 'AbortError');
      }
      if (!response || typeof response !== 'object') {
        throw new McpClientError('后台 MCP 代理未返回有效响应。', { code: 'MCP_NETWORK_ERROR' });
      }
      if (response.error && !response.status) {
        throw new McpClientError(response.error, {
          code: response.code || 'MCP_NETWORK_ERROR',
          retryable: response.code === 'MCP_TIMEOUT' || response.code === 'MCP_NETWORK_ERROR',
        });
      }
      return response;
    } finally {
      signal?.removeEventListener?.('abort', onAbort);
    }
  };
}

function serializeError(error) {
  if (!error) return null;
  return {
    name: String(error.name || 'Error'),
    message: String(error.message || '执行失败，请重试。'),
    ...(typeof error.code === 'string' && error.code ? { code: error.code } : {}),
  };
}

async function readSuggestionsEnabled(storage, fallback = true) {
  if (!storage?.get) return Boolean(fallback);
  try {
    const result = await storage.get(NEXT_EXPLORATION_KEY);
    if (result?.[NEXT_EXPLORATION_KEY] === undefined) return Boolean(fallback);
    return readNextExploration(result[NEXT_EXPLORATION_KEY]);
  } catch {
    return Boolean(fallback);
  }
}

async function readManuallyRenamed(storage, conversationId, fallback = false) {
  if (fallback) return true;
  if (!storage?.get || !conversationId) return false;
  try {
    const result = await storage.get(CONVERSATION_ORGANIZATION_KEY);
    return Boolean(result?.[CONVERSATION_ORGANIZATION_KEY]?.titles?.[conversationId]);
  } catch {
    return false;
  }
}

/**
 * MV3 Service Worker reply runner. Keeps direct image generation and chat/model
 * execution alive after the sidepanel window closes, persists durably, and lets
 * reopened sidepanels re-attach or reconcile settled outputs.
 */
export function createBackgroundReplyService({
  chrome = globalThis.chrome,
  fetchImpl = globalThis.fetch,
  loadConversation = defaultLoadConversation,
  writeConversation = defaultSaveConversationByStorage,
  now = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  setIntervalImpl = setInterval,
  clearIntervalImpl = clearInterval,
  makeId = () => crypto.randomUUID(),
  researchTools = createResearchToolSession,
  fundTools = null,
  createModelGatewayImpl = createModelGateway,
  mcpProxyExecute = executeMcpProxyRequest,
  mcpProxyAbort = abortMcpProxyRequest,
  keepaliveMs = BACKGROUND_REPLY_KEEPALIVE_MS,
  recentTtlMs = BACKGROUND_REPLY_RECENT_TTL_MS,
} = {}) {
  const ports = new Set();
  const activeJobs = new Map();
  const recentSettled = new Map();
  const pendingEffects = new Set();
  let keepaliveTimer = null;
  let disposed = false;

  const directMcpTransport = createDirectMcpProxyTransport({
    execute: mcpProxyExecute,
    abort: mcpProxyAbort,
    fetchImpl,
  });

  const resolvedFundTools = typeof fundTools === 'function'
    ? fundTools
    : options => createFundToolSession({
      ...options,
      storage: chrome?.storage?.local,
      transport: options?.transport || directMcpTransport,
    });

  function pruneRecent() {
    const current = now();
    for (const [conversationId, entry] of recentSettled) {
      if (current - entry.settledAt > recentTtlMs) recentSettled.delete(conversationId);
    }
    while (recentSettled.size > BACKGROUND_REPLY_RECENT_LIMIT) {
      const oldestKey = recentSettled.keys().next().value;
      if (oldestKey === undefined) break;
      recentSettled.delete(oldestKey);
    }
  }

  function syncKeepalive() {
    const needed = !disposed && (activeJobs.size > 0 || pendingEffects.size > 0);
    if (needed && keepaliveTimer === null) {
      keepaliveTimer = setIntervalImpl(() => {
        try {
          chrome?.runtime?.getPlatformInfo?.(() => {});
        } catch {
          // Keepalive ping is best-effort.
        }
      }, keepaliveMs);
      keepaliveTimer?.unref?.();
    } else if (!needed && keepaliveTimer !== null) {
      clearIntervalImpl(keepaliveTimer);
      keepaliveTimer = null;
    }
  }

  function trackEffect(promise) {
    pendingEffects.add(promise);
    syncKeepalive();
    promise.finally(() => {
      pendingEffects.delete(promise);
      syncKeepalive();
    });
    return promise;
  }

  function broadcast(message) {
    for (const port of [...ports]) {
      try {
        port.postMessage(message);
      } catch {
        ports.delete(port);
      }
    }
  }

  function sendTo(port, message) {
    try {
      port.postMessage(message);
    } catch {
      ports.delete(port);
    }
  }

  function activeSnapshotFor(job) {
    const active = job.runner.active();
    const pair = job.repository.get(job.ref);
    const assistant = safeAssistantSnapshot(pair?.assistant || job.lastAssistant);
    return {
      ref: job.ref,
      commandId: job.commandId,
      kind: job.kind,
      status: active?.status || 'running',
      phase: active?.phaseName || assistant?.requestPhase || 'waiting-model',
      phaseDetail: assistant?.requestPhaseDetail,
      phaseStartedAt: assistant?.phaseStartedAt,
      startedAt: job.startedAt,
      deadlineAt: job.deadlineAt,
      remainingTimeoutMs: Math.max(1000, job.deadlineAt - now()),
      assistant,
      ...(job.conversation?.contextSummary ? { contextSummary: structuredClone(job.conversation.contextSummary) } : {}),
    };
  }

  function listRuns() {
    pruneRecent();
    return {
      activeRuns: [...activeJobs.values()].map(activeSnapshotFor),
      recentRuns: [...recentSettled.values()].map(entry => ({
        ref: entry.ref,
        status: entry.status,
        assistant: structuredClone(entry.assistant),
        ...(entry.error ? { error: entry.error } : {}),
        ...(entry.contextSummary ? { contextSummary: structuredClone(entry.contextSummary) } : {}),
        ...(entry.title ? { title: entry.title } : {}),
        ...(entry.autoTitle ? { autoTitle: structuredClone(entry.autoTitle) } : {}),
        settledAt: entry.settledAt,
      })),
    };
  }

  async function startJob(port, message) {
    const requestId = message?.requestId;
    const payload = message?.payload;
    const ref = payload?.ref;
    const conversationId = ref?.conversationId;
    if (!ref || !conversationId || !ref.runId || !ref.assistantId || !ref.userId || !payload?.conversation || !payload?.profile) {
      sendTo(port, {
        type: 'start-rejected',
        requestId,
        code: 'INVALID_PAYLOAD',
        message: '后台执行参数不完整。',
      });
      return;
    }

    const existing = activeJobs.get(conversationId);
    if (existing) {
      if (existing.ref.runId === ref.runId) {
        sendTo(port, { type: 'started', requestId, ref: existing.ref });
      } else {
        sendTo(port, {
          type: 'start-rejected',
          requestId,
          code: 'CONVERSATION_BUSY',
          message: '该会话已有后台任务正在运行，请等待完成或先停止。',
        });
      }
      return;
    }

    const conversation = structuredClone(payload.conversation);
    const profile = structuredClone(payload.profile);
    const startedAt = Number.isFinite(payload.startedAt) ? payload.startedAt : now();
    const timeoutMs = Number.isFinite(payload.timeoutMs) && payload.timeoutMs > 0 ? payload.timeoutMs : 240000;
    const commandId = typeof payload.commandId === 'string' && payload.commandId ? payload.commandId : ref.assistantId;

    const assistantIndex = Array.isArray(conversation.messages)
      ? conversation.messages.findIndex(item => item.id === ref.assistantId && item.role === 'assistant')
      : -1;
    const userMessage = assistantIndex >= 0
      ? (conversation.messages.find(item => item.id === ref.userId && item.role === 'user')
        || conversation.messages.slice(0, assistantIndex).findLast(item => item.role === 'user'))
      : null;
    const assistantMessage = assistantIndex >= 0 ? conversation.messages[assistantIndex] : null;
    if (!userMessage || !assistantMessage) {
      sendTo(port, {
        type: 'start-rejected',
        requestId,
        code: 'INVALID_TURN',
        message: '找不到需要执行的对话回合。',
      });
      return;
    }

    // Clear optimistic flags so intermediate saves inside SW keep the live message intact.
    delete userMessage.optimistic;
    delete assistantMessage.optimistic;
    assistantMessage.status = 'streaming';

    const kind = payload.kind === 'image' || directImageForMessage(userMessage) ? 'image' : 'chat';
    let saveQueue = Promise.resolve();
    const jobSaver = createConversationSaver({
      getConversation: () => conversation,
      loadConversation,
      writeConversation,
      getQueue: () => saveQueue,
      setQueue: next => { saveQueue = next; },
      now: () => new Date(now()).toISOString(),
      setTimer,
      clearTimer,
      onSaved: (savedConvId, saved) => {
        broadcast({
          type: 'saved',
          conversationId: savedConvId,
          syncStatus: saved?.syncStatus || 'synced',
          syncError: saved?.syncError || '',
          syncDirectoryName: saved?.syncDirectoryName || '',
        });
      },
    });

    const repository = createConversationRepository({
      getConversation: () => conversation,
      saver: jobSaver,
      createId: makeId,
      now: () => new Date(now()).toISOString(),
      onChange: event => {
        if (event.kind === 'decorate') {
          const snapshot = safeAssistantSnapshot(event.assistant);
          const settled = recentSettled.get(conversationId);
          if (settled && settled.ref.runId === event.ref.runId) {
            settled.assistant = snapshot;
          }
          broadcast({ type: 'decorated', ref: event.ref, assistant: snapshot });
        }
      },
    });

    const runner = createTurnRunner({
      repository,
      createId: makeId,
      now,
      setTimer,
      clearTimer,
    });

    const modelGateway = createModelGatewayImpl({
      clock: { now, setTimeout: setTimer, clearTimeout: clearTimer },
      onEvent: event => {
        broadcast({ type: 'model-event', event });
      },
    });

    let suggestionsOn = Boolean(payload.suggestionsEnabled);
    let manuallyRenamed = Boolean(payload.isManuallyRenamed);

    const contextAssembler = createContextAssembler({
      providers: [createSkillContextProvider(), createVideoContextProvider()],
    });
    const contextState = {
      compressing: false,
      compressionController: null,
      config: { contextLength: profile.contextLength },
    };
    const contextService = createContextService({
      state: contextState,
      modelGateway,
      profileFor: () => profile,
      createId: makeId,
      now: () => new Date(now()).toISOString(),
      setTimer,
      clearTimer,
      save: target => {
        if (target?.contextSummary) {
          broadcast({
            type: 'context-summary',
            conversationId,
            contextSummary: structuredClone(target.contextSummary),
          });
        }
        return jobSaver.save(target, { required: false });
      },
    });

    const videoNotes = createVideoNotesCommand({ readTranscript: null, scanVideo: null, now });
    const publicResearch = createPublicResearchTransport({ fetchImpl });
    const chatService = createChatService({
      repository,
      runner,
      modelGateway,
      contextAssembler,
      now,
      setInterval: setIntervalImpl,
      clearInterval: clearIntervalImpl,
      replyPolicyFor: videoNotes.replyPolicy,
      suggestionsEnabled: () => suggestionsOn && !disposed,
      compress: contextService.compress,
      fundTools: resolvedFundTools,
      researchTools: researchTools ? options => researchTools({
        ...options,
        fallbackSearch: publicResearch.search,
        fallbackFetch: publicResearch.fetch,
      }) : null,
    });
    const generateImage = createImageReply({
      repository,
      getProfile: () => profile,
      makeId,
    });

    const turnMutation = {
      userId: userMessage.id,
      baseMessageIds: conversation.messages.map(item => item.id),
      messageIds: conversation.messages.map(item => item.id),
    };

    const run = runner.begin({
      commandId,
      mode: 'chat',
      runId: ref.runId,
      startedAt,
      timeoutMs,
    });
    const boundRef = run.bind({ conversation, user: userMessage, assistant: assistantMessage });
    const job = {
      ref: boundRef,
      commandId,
      kind,
      startedAt,
      deadlineAt: run.deadlineAt,
      conversation,
      repository,
      runner,
      saver: jobSaver,
      turn: turnMutation,
      lastAssistant: safeAssistantSnapshot(assistantMessage),
      lastError: null,
      disposeResources() {
        chatService.dispose();
        contextService.dispose();
        videoNotes.dispose();
        void contextAssembler.dispose();
      },
    };

    let lastBroadcasted = safeAssistantSnapshot(assistantMessage) || {};
    const buildDeltaPatch = current => {
      const patch = {};
      for (const key of Object.keys(current)) {
        if (JSON.stringify(current[key]) !== JSON.stringify(lastBroadcasted[key])) {
          patch[key] = current[key];
        }
      }
      lastBroadcasted = current;
      return patch;
    };

    const unsubscribe = runner.subscribe(event => {
      if (event.runId !== boundRef.runId) return;
      if (event.type === 'phase') {
        const pair = repository.get(boundRef);
        if (pair) job.lastAssistant = safeAssistantSnapshot(pair.assistant);
        broadcast({
          type: 'phase',
          ref: boundRef,
          phase: event.phase,
          phaseDetail: job.lastAssistant?.requestPhaseDetail,
          phaseStartedAt: job.lastAssistant?.phaseStartedAt,
        });
        return;
      }
      if (event.type === 'message') {
        const pair = repository.get(boundRef);
        if (!pair) return;
        const current = safeAssistantSnapshot(pair.assistant);
        job.lastAssistant = current;
        const patch = buildDeltaPatch(current);
        if (Object.keys(patch).length) {
          broadcast({ type: 'message', ref: boundRef, patch });
        }
        return;
      }
      if (event.type === 'terminal') {
        const pair = repository.get(boundRef);
        const finalAssistant = safeAssistantSnapshot(pair?.assistant || job.lastAssistant);
        if (finalAssistant) {
          if (event.status === 'completed') finalAssistant.status = 'complete';
          else if (event.status === 'cancelled') finalAssistant.status = 'stopped';
          else finalAssistant.status = 'error';
          job.lastAssistant = finalAssistant;
        }
        const terminalError = event.status === 'failed'
          ? (job.lastError || { name: 'Error', message: finalAssistant?.errorMessage || '执行失败，请重试。', ...(finalAssistant?.errorCode ? { code: finalAssistant.errorCode } : {}) })
          : null;

        pruneRecent();
        recentSettled.set(conversationId, {
          ref: boundRef,
          status: event.status,
          assistant: structuredClone(finalAssistant),
          ...(terminalError ? { error: terminalError } : {}),
          ...(conversation.contextSummary ? { contextSummary: structuredClone(conversation.contextSummary) } : {}),
          settledAt: now(),
        });

        activeJobs.delete(conversationId);
        syncKeepalive();
        unsubscribe();

        const settleSave = trackEffect((async () => {
          try {
            if (pair) {
              await jobSaver.save(conversation, { required: false, message: pair.assistant, turn: turnMutation });
            }
          } catch {
            // Persistence errors are surfaced via saver onError / outbox state.
          }
          broadcast({
            type: 'terminal',
            ref: boundRef,
            status: event.status,
            assistant: finalAssistant,
            ...(terminalError ? { error: terminalError } : {}),
          });
          if (event.status === 'completed' && payload.autoTitleEnabled && !disposed) {
            const autoTitle = createConversationAutoTitle({
              modelGateway,
              getProfile: () => profile,
              getConversation: () => conversation,
              loadConversation,
              writeConversation,
              enqueueSave: op => jobSaver.enqueue(op),
              isManuallyRenamed: id => Boolean(manuallyRenamed || id !== conversationId),
              onTitleUpdated: ({ conversationId: updatedId, title, autoTitle: meta }) => {
                const recent = recentSettled.get(updatedId);
                if (recent) {
                  recent.title = title;
                  recent.autoTitle = structuredClone(meta);
                }
                broadcast({ type: 'auto-title', conversationId: updatedId, title, autoTitle: meta });
              },
              enabled: () => !disposed,
              makeId,
              now: () => new Date(now()).toISOString(),
            });
            try {
              await autoTitle.maybeTitle(conversation, { trigger: 'turn-complete' });
            } finally {
              autoTitle.dispose();
            }
          }
          // Let post-turn suggestions/auto-title finish cleanly without holding SW forever.
          await saveQueue.catch(() => {});
          job.disposeResources();
        })());
        void settleSave;
      }
    });

    activeJobs.set(conversationId, job);
    syncKeepalive();
    sendTo(port, { type: 'started', requestId, ref: boundRef });

    void trackEffect((async () => {
      try {
        suggestionsOn = await readSuggestionsEnabled(chrome?.storage?.local, payload.suggestionsEnabled);
        manuallyRenamed = await readManuallyRenamed(chrome?.storage?.local, conversationId, payload.isManuallyRenamed);
        const modelRun = modelGateway.createRun({
          runId: boundRef.runId,
          profile,
          signal: run.signal,
          deadlineAt: run.deadlineAt,
          diagnosticContext: { conversationId: boundRef.conversationId, turnId: boundRef.turnId },
        });
        try {
          if (kind === 'image') {
            await generateImage({
              run,
              profile,
              modelRun,
              assertOwner: () => {
                if (disposed || activeJobs.get(conversationId) !== job) {
                  throw new DOMException('后台任务已结束。', 'AbortError');
                }
              },
            });
          } else {
            await chatService.generate({
              conversation,
              assistant: assistantMessage,
              profile,
              contextWindow: payload.contextWindow,
              run,
              modelRun,
              favicon: payload.favicon || '',
              assertOwner: () => {
                if (disposed || activeJobs.get(conversationId) !== job) {
                  throw new DOMException('后台任务已结束。', 'AbortError');
                }
              },
            });
          }
        } catch (error) {
          job.lastError = serializeError(error);
          if (runner.active() === run) run.fail(error);
        } finally {
          modelRun.dispose();
        }
      } catch (error) {
        job.lastError = serializeError(error);
        if (runner.active() === run) run.fail(error);
      }
    })());
  }

  function cancelRun(conversationId, runId = '') {
    const job = activeJobs.get(conversationId);
    if (!job) return false;
    if (runId && job.ref.runId !== runId) return false;
    return job.runner.cancel(new DOMException('请求已取消。', 'AbortError'));
  }

  function handlePort(port) {
    if (port?.name !== BACKGROUND_REPLY_PORT) return;
    if (!isTrustedSidepanelSender(chrome, port.sender)) {
      try { port.disconnect?.(); } catch {}
      return;
    }
    ports.add(port);
    port.onDisconnect?.addListener?.(() => {
      ports.delete(port);
    });
    port.onMessage?.addListener?.(message => {
      if (disposed || !message || typeof message !== 'object') return;
      if (message.type === 'LIST') {
        sendTo(port, { type: 'snapshot', requestId: message.requestId, ...listRuns() });
        return;
      }
      if (message.type === 'START') {
        void startJob(port, message);
        return;
      }
      if (message.type === 'CANCEL') {
        cancelRun(message.conversationId, message.runId);
      }
    });
  }

  chrome?.runtime?.onConnect?.addListener?.(handlePort);

  return Object.freeze({
    listRuns,
    activeRunCount: () => activeJobs.size,
    cancelRun,
    dispose() {
      disposed = true;
      chrome?.runtime?.onConnect?.removeListener?.(handlePort);
      for (const job of [...activeJobs.values()]) {
        job.runner.cancel(new DOMException('后台服务已关闭。', 'AbortError'));
        job.disposeResources();
      }
      activeJobs.clear();
      recentSettled.clear();
      pendingEffects.clear();
      syncKeepalive();
      for (const port of [...ports]) {
        try { port.disconnect?.(); } catch {}
      }
      ports.clear();
    },
  });
}
