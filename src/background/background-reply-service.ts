import type { ConversationRepository } from '../app/conversation-repository.ts';
import type { ModelGateway } from '../app/model-gateway.ts';
import type { TurnRunner } from '../app/turn-runner.ts';
import type { McpProxyResponse } from './mcp-proxy.ts';
import type {
  BackgroundActiveReply, BackgroundAssistantSnapshot, BackgroundReplyEvent, BackgroundReplyRequest,
  Conversation, Message, RequestProfile, RunStatus, TerminalRunStatus, TurnRef,
} from '../types/domain.ts';

type Timer = ReturnType<typeof setTimeout>;
type Port = chrome.runtime.Port;
type StorageReader = Pick<chrome.storage.StorageArea, 'get'>;
type StartMessage = Extract<BackgroundReplyRequest, { type: 'START' }>;
type SnapshotEvent = Extract<BackgroundReplyEvent, { type: 'snapshot' }>;
type RecentReply = SnapshotEvent['recentRuns'][number];
type ActiveReply = Omit<BackgroundActiveReply, 'status'> & { status: RunStatus };
type WorkerEvent = Exclude<BackgroundReplyEvent, { type: 'snapshot' }> | Omit<SnapshotEvent, 'activeRuns'> & { activeRuns: ActiveReply[] };
type MutateConversation = (conversation: Conversation) => unknown;
type StoredConversation = Conversation | null | undefined;
type AssistantFields = Record<string, unknown>;
type SerializedError = { name: string; message: string; code?: string };
type ErrorInput = Partial<Record<keyof SerializedError, unknown>>;
type FundTools = typeof createFundToolSession;
type AutoTitleOptions = {
  modelGateway: ModelGateway;
  getProfile: () => RequestProfile;
  commitMetadata: (input: { title: string; autoTitle: NonNullable<Conversation['autoTitle']> }) => Promise<boolean>;
  now: () => string;
  isManuallyRenamed: (id: string) => boolean;
  onTitleUpdated: (event: { conversationId: string; title: string; autoTitle: NonNullable<Conversation['autoTitle']> }) => void;
  enabled: () => boolean;
  makeId: () => string;
};
type ResearchTools = typeof createResearchToolSession;

interface DirectTransportOptions {
  execute?: typeof executeMcpProxyRequest;
  abort?: typeof abortMcpProxyRequest;
  fetchImpl?: typeof fetch;
}

interface DirectRequest {
  url?: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

interface ReplyServiceOptions {
  chrome?: typeof globalThis.chrome;
  fetchImpl?: typeof fetch;
  loadConversation?: (id: string) => Promise<StoredConversation>;
  writeConversation?: ((conversation: Conversation) => Promise<StoredConversation>) | null;
  updateConversation?: (id: string, mutate: MutateConversation, options?: { signal?: AbortSignal }) => Promise<StoredConversation>;
  now?: () => number;
  setTimer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
  setIntervalImpl?: typeof setInterval;
  clearIntervalImpl?: typeof clearInterval;
  makeId?: () => string;
  researchTools?: ResearchTools | null;
  fundTools?: FundTools | null;
  createModelGatewayImpl?: typeof createModelGateway;
  mcpProxyExecute?: typeof executeMcpProxyRequest;
  mcpProxyAbort?: typeof abortMcpProxyRequest;
  keepaliveMs?: number;
  recentTtlMs?: number;
}

interface ReplyJob {
  ref: TurnRef;
  commandId: string;
  kind: 'chat' | 'image';
  startedAt: number;
  deadlineAt: number;
  conversation: Conversation;
  repository: ConversationRepository;
  runner: TurnRunner;
  lastAssistant: BackgroundAssistantSnapshot | null;
  lastError: SerializedError | null;
  disposeResources(): void;
}

import { createTurnRunner } from '../app/turn-runner.ts';
import { createConversationRepository, hasPersistedTurn } from '../app/conversation-repository.ts';
import { createChatService } from '../app/chat-service.ts';
import { createContextService } from '../app/context-service.ts';
import { createContextAssembler } from '../app/context-assembler.ts';
import { createModelGateway } from '../app/model-gateway.ts';
import { ANSWER_TIMEOUT_MS } from '../app/model-timeouts.ts';
import { createReplyContext } from '../app/reply-context.ts';
import { createVideoNotesCommand } from '../sidepanel/features/video-notes/video-notes-command.ts';
import { createImageReply } from '../sidepanel/features/illustration/image-reply.ts';
import { createResearchToolSession } from '../sidepanel/features/web-research/research-tools.ts';
import { createPublicResearchTransport } from '../sidepanel/features/web-research/public-research-transport.ts';
import { createFundToolSession } from '../sidepanel/features/fund-mode/fund-answer-loop.ts';
import { createConversationAutoTitle } from '../sidepanel/features/history/conversation-auto-title.ts';
import { readNextExploration, NEXT_EXPLORATION_KEY } from '../sidepanel/features/messages/suggestion-preference.ts';
import { McpClientError } from '../utils/mcp-http-client.ts';
import { directImageForMessage } from '../utils/image-generation-command.ts';
import { loadConversation as defaultLoadConversation, updateConversationByStorage } from '../utils/conversation-store.ts';
import { awaitWithTimeout } from '../utils/abortable.ts';
import { validateMemory } from '../utils/user-memory.ts';
import { executeMcpProxyRequest, abortMcpProxyRequest } from './mcp-proxy.ts';
import {
  BACKGROUND_REPLY_KEEPALIVE_MS,
  BACKGROUND_REPLY_PORT,
  BACKGROUND_REPLY_RECENT_LIMIT,
  BACKGROUND_REPLY_RECENT_TTL_MS,
  isTrustedSidepanelSender,
  safeAssistantSnapshot,
} from '../utils/background-reply-protocol.ts';

const CONVERSATION_ORGANIZATION_KEY = 'conversationOrganization';

/** Direct in-process MCP transport for Service Worker execution (never calls runtime.sendMessage to self). */
function createDirectMcpProxyTransport({ execute = executeMcpProxyRequest, abort = abortMcpProxyRequest, fetchImpl }: DirectTransportOptions = {}) {
  let seq = 0;
  return async function directMcpTransport({ url, method = 'POST', headers = {}, body = '', timeoutMs = 18000, signal }: DirectRequest = {}) {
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
      return (response as McpProxyResponse) as Extract<McpProxyResponse, { status: number }>;
    } finally {
      signal?.removeEventListener?.('abort', onAbort);
    }
  };
}

function serializeError(error: ErrorInput | null | undefined): SerializedError | null {
  if (!error) return null;
  return {
    name: String(error.name || 'Error'),
    message: String(error.message || '执行失败，请重试。'),
    ...(typeof error.code === 'string' && error.code ? { code: error.code } : {}),
  };
}

async function readSuggestionsEnabled(storage: StorageReader | undefined, fallback = true): Promise<boolean> {
  if (!storage?.get) return Boolean(fallback);
  try {
    const result = await awaitWithTimeout(storage.get(NEXT_EXPLORATION_KEY), { timeoutMs: 3000 });
    if (result?.[NEXT_EXPLORATION_KEY] === undefined) return Boolean(fallback);
    return readNextExploration(result[NEXT_EXPLORATION_KEY]);
  } catch {
    return Boolean(fallback);
  }
}

async function readManuallyRenamed(storage: StorageReader | undefined, conversationId: string, fallback = false): Promise<boolean> {
  if (fallback) return true;
  if (!storage?.get || !conversationId) return false;
  try {
    const result = await awaitWithTimeout(storage.get(CONVERSATION_ORGANIZATION_KEY), { timeoutMs: 3000 });
    return Boolean((result?.[CONVERSATION_ORGANIZATION_KEY] as { titles?: Record<string, unknown> } | undefined)?.titles?.[conversationId]);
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
  writeConversation = null,
  updateConversation = writeConversation ? async (id: string, mutate: MutateConversation, { signal }: { signal?: AbortSignal } = {}) => {
    const latest = await loadConversation(id);
    signal?.throwIfAborted();
    return latest && mutate(latest) ? writeConversation(latest) : null;
  } : updateConversationByStorage,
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
}: ReplyServiceOptions = {}) {
  const ports = new Set<Port>();
  const activeJobs = new Map<string, ReplyJob>();
  const recentSettled = new Map<string, RecentReply>();
  const cancelledStarts = new Map<string, number>();
  const pendingEffects = new Set<Promise<unknown>>();
  const resourceJobs = new Set<ReplyJob>();
  let keepaliveTimer: ReturnType<typeof setInterval> | null = null;
  let disposed = false;

  const directMcpTransport = createDirectMcpProxyTransport({
    execute: mcpProxyExecute,
    abort: mcpProxyAbort,
    fetchImpl,
  });

  const resolvedFundTools: FundTools = typeof fundTools === 'function'
    ? fundTools
    : options => createFundToolSession({
      ...options,
      storage: chrome?.storage?.local,
      transport: options?.transport || directMcpTransport,
    });

  function pruneRecent() {
    const current = now();
    for (const [key, stoppedAt] of cancelledStarts) {
      if (current - stoppedAt > recentTtlMs) cancelledStarts.delete(key);
    }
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
      (keepaliveTimer as unknown as { unref?(): void } | null)?.unref?.();
    } else if (!needed && keepaliveTimer !== null) {
      clearIntervalImpl(keepaliveTimer);
      keepaliveTimer = null;
    }
  }

  function trackEffect<T>(promise: Promise<T>): Promise<T> {
    pendingEffects.add(promise);
    syncKeepalive();
    const release = () => {
      pendingEffects.delete(promise);
      syncKeepalive();
    };
    promise.then(release, release);
    return promise;
  }

  function broadcast(message: WorkerEvent): void {
    for (const port of [...ports]) {
      try {
        port.postMessage(message);
      } catch {
        ports.delete(port);
      }
    }
  }

  function sendTo(port: Port, message: WorkerEvent): void {
    try {
      port.postMessage(message);
    } catch {
      ports.delete(port);
    }
  }

  function activeSnapshotFor(job: ReplyJob): ActiveReply {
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
        persisted: entry.persisted,
        assistant: structuredClone(entry.assistant),
        ...(entry.error ? { error: entry.error } : {}),
        ...(entry.contextSummary ? { contextSummary: structuredClone(entry.contextSummary) } : {}),
        ...(entry.title ? { title: entry.title } : {}),
        ...(entry.autoTitle ? { autoTitle: structuredClone(entry.autoTitle) } : {}),
        settledAt: entry.settledAt,
      })),
    };
  }

  async function startJob(port: Port, message: StartMessage): Promise<void> {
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
    pruneRecent();
    const settled = recentSettled.get(conversationId);
    if (settled?.ref?.runId === ref.runId) {
      sendTo(port, { type: 'started', requestId, ref: settled.ref });
      sendTo(port, { type: 'terminal', ...settled });
      return;
    }
    if (cancelledStarts.has(JSON.stringify([conversationId, ref.runId]))) {
      sendTo(port, { type: 'start-rejected', requestId, code: 'START_CANCELLED', message: '后台任务启动已取消。' });
      return;
    }

    const conversation = structuredClone(payload.conversation);
    const profile = structuredClone(payload.profile);
    const startedAt = Number.isFinite(payload.startedAt) ? payload.startedAt! : now();
    const timeoutMs = Number.isFinite(payload.timeoutMs) && payload.timeoutMs! > 0 ? payload.timeoutMs! : ANSWER_TIMEOUT_MS;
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

    const replyContext = createReplyContext();
    // Legacy clients had built-ins only. New clients send the complete policy,
    // which must agree with this worker's own snapshot before it accepts a job.
    if (payload.contextProviders !== undefined && !replyContext.matches(payload.contextProviders, userMessage)) {
      sendTo(port, { type: 'start-rejected', requestId, code: 'CONTEXT_MISMATCH',
        message: '后台上下文能力与当前侧栏不一致，请重新打开侧栏后再试。' });
      return;
    }

    // Clear optimistic flags so intermediate saves inside SW keep the live message intact.
    delete userMessage.optimistic;
    delete assistantMessage.optimistic;
    assistantMessage.status = 'streaming';

    const kind = payload.kind === 'image' || directImageForMessage(userMessage) ? 'image' : 'chat';
    let checkpointTimer: Timer | null = null;
    const saver = {
      schedule(_conversation: Conversation, { message: assistant }: { message?: Message } = {}) {
        if (assistant?.status !== 'streaming' || checkpointTimer !== null) return;
        checkpointTimer = setTimer(() => {
          checkpointTimer = null;
          const latest = repository.get(boundRef)?.assistant;
          if (latest?.status === 'streaming' && !disposed) void trackEffect(persistAssistant(structuredClone(latest)));
        }, 450);
      },
    };
    const repository = createConversationRepository({
      getConversation: () => conversation,
      saver,
      createId: makeId,
      now: () => new Date(now()).toISOString(),
    });

    const runner = createTurnRunner({
      repository,
      createId: makeId,
      now,
      setTimer,
      clearTimer,
    });

    const modelGateway = createModelGatewayImpl({
      onAccount: recordUsage,
      clock: { now, setTimeout: setTimer, clearTimeout: clearTimer },
      onEvent: event => {
        broadcast({ type: 'model-event', event });
      },
    });

    let suggestionsOn = Boolean(payload.suggestionsEnabled);
    let manuallyRenamed = Boolean(payload.isManuallyRenamed);
    let suggestionTask: Promise<void> | undefined;
    let generationWork: Promise<void> | undefined;
    let autoTitle: ReturnType<typeof createConversationAutoTitle> | undefined;
    const effectsController = new AbortController();
    let mutationQueue: Promise<unknown> = Promise.resolve();
    function saveMutation(mutate: MutateConversation): Promise<StoredConversation> {
      const pending = mutationQueue.then(() => performMutation(mutate));
      mutationQueue = pending.catch(() => {});
      return pending;
    }

    async function performMutation(mutate: MutateConversation): Promise<StoredConversation> {
      const signal = effectsController.signal;
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(10000)]);
      try {
        deadline.throwIfAborted();
        const saved = await awaitWithTimeout(updateConversation(conversationId, mutate, { signal: deadline }), {
          signal: deadline, timeoutMs: 10000, message: '保存后台对话超时。',
        });
        if (saved) {
          broadcast({ type: 'saved', conversationId, syncStatus: saved.syncStatus || 'synced',
            syncError: saved.syncError || '', syncDirectoryName: saved.syncDirectoryName || '',
            writeRevision: saved.writeRevision, writeTimelineRevision: saved.writeTimelineRevision });
        }
        return saved;
      } catch (error) {
        if (!signal.aborted) {
          broadcast({ type: 'saved', conversationId, syncStatus: 'error', syncError: (error as Error).message });
        }
        return null;
      }
    }

    const contextAssembler = createContextAssembler({ providers: replyContext.providers });
    const contextState = {
      compressing: false,
      compressionController: null as AbortController | null,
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
        // The summary is saved together with the terminal response below.
      },
    });

    const videoNotes = createVideoNotesCommand({ readTranscript: null, scanVideo: null, now });
    const publicResearch = createPublicResearchTransport({ fetchImpl });
    const chatService = createChatService({
      validateMemory: (attachments, id, signal) => validateMemory(attachments, id, signal, chrome.storage.local),
      repository,
      runner,
      modelGateway,
      contextAssembler,
      now,
      setInterval: setIntervalImpl,
      clearInterval: clearIntervalImpl,
      replyPolicyFor: videoNotes.replyPolicy,
      suggestionsEnabled: () => suggestionsOn && !disposed,
      onSuggestionTask: task => { suggestionTask = task; },
      compress: contextService.compress,
      fundTools: resolvedFundTools,
      researchTools: researchTools ? options => (researchTools as unknown as (input: Omit<NonNullable<Parameters<ResearchTools>[0]>, "fallbackSearch" | "fallbackFetch"> & {
        fallbackSearch: typeof publicResearch.search;
        fallbackFetch: typeof publicResearch.fetch;
      }) => ReturnType<ResearchTools>)({
        ...options,
        fallbackSearch: publicResearch.search,
        fallbackFetch: publicResearch.fetch,
      }) : null,
    });
    const generateImage = (createImageReply as (options: {
      repository: ConversationRepository;
      getProfile: () => RequestProfile;
      makeId: () => string;
    }) => ReturnType<typeof createImageReply>)({
      repository,
      getProfile: () => profile,
      makeId,
    });

    const originalMessageIds = conversation.messages.map(item => item.id);
    const sameTimeline = (latest: Conversation) => latest.messages.length === originalMessageIds.length
      && latest.messages.every((item, index) => item.id === originalMessageIds[index]);
    function persistAssistant(assistant: Message): Promise<StoredConversation> {
      return saveMutation(latest => {
        const index = latest.messages.findIndex(item => item.id === boundRef.assistantId && item.runId === boundRef.runId);
        if (index < 0 || !latest.messages.some(item => item.id === boundRef.userId)) return false;
        const previous = latest.messages[index]!;
        if (previous.terminalRunId === boundRef.runId) return false;
        if (assistant.status === 'streaming' && (previous.runRevision || 0) > assistant.runRevision!) return false;
        latest.messages[index] = assistant;
        if (sameTimeline(latest) && conversation.contextSummary) latest.contextSummary = structuredClone(conversation.contextSummary);
        latest.updatedAt = new Date(now()).toISOString();
        return true;
      });
    }

    const run = runner.begin({
      commandId,
      mode: 'chat',
      runId: ref.runId,
      startedAt,
      timeoutMs,
      deadlineAt: startedAt + timeoutMs,
    });
    const boundRef = run.bind({ conversation, user: userMessage, assistant: assistantMessage });
    const job: ReplyJob = {
      ref: boundRef,
      commandId,
      kind,
      startedAt,
      deadlineAt: run.deadlineAt,
      conversation,
      repository,
      runner,
      lastAssistant: safeAssistantSnapshot(assistantMessage),
      lastError: null,
      disposeResources() {
        if (!resourceJobs.delete(job)) return;
        if (checkpointTimer !== null) clearTimer(checkpointTimer);
        effectsController.abort();
        autoTitle?.dispose();
        chatService.dispose();
        contextService.dispose();
        videoNotes.dispose();
        void contextAssembler.dispose();
      },
    };
    resourceJobs.add(job);

    let lastBroadcasted: BackgroundAssistantSnapshot = safeAssistantSnapshot(assistantMessage) || {};
    const buildDeltaPatch = (current: BackgroundAssistantSnapshot): BackgroundAssistantSnapshot => {
      const patch: BackgroundAssistantSnapshot = {};
      for (const key of Object.keys(current)) {
        if (JSON.stringify((current as AssistantFields)[key]) !== JSON.stringify((lastBroadcasted as AssistantFields)[key])) {
          (patch as AssistantFields)[key] = (current as AssistantFields)[key];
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
        const patch = buildDeltaPatch(current!);
        if (Object.keys(patch).length) {
          broadcast({ type: 'message', ref: boundRef, patch });
        }
        return;
      }
      if (event.type === 'terminal') {
        if (checkpointTimer !== null) clearTimer(checkpointTimer);
        checkpointTimer = null;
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

        unsubscribe();
        void trackEffect((async () => {
          const saved = pair && await persistAssistant(structuredClone(pair.assistant));
          if (disposed) return;
          const persisted = hasPersistedTurn(saved, boundRef, finalAssistant?.runRevision || 0);
          const recent: RecentReply = {
            ref: boundRef, status: event.status as TerminalRunStatus, assistant: structuredClone(finalAssistant), persisted,
            ...(terminalError ? { error: terminalError } : {}),
            ...(conversation.contextSummary ? { contextSummary: structuredClone(conversation.contextSummary) } : {}),
            settledAt: now(),
          };
          pruneRecent();
          recentSettled.set(conversationId, recent);
          if (activeJobs.get(conversationId) === job) activeJobs.delete(conversationId);
          broadcast({
            type: 'terminal',
            ref: boundRef,
            status: event.status as TerminalRunStatus,
            persisted,
            assistant: finalAssistant,
            ...(terminalError ? { error: terminalError } : {}),
          });
          if (event.status !== 'completed') return;

          async function saveSuggestions() {
            await generationWork;
            await suggestionTask;
            const decorated = safeAssistantSnapshot(repository.get(boundRef)?.assistant);
            if (disposed || !decorated?.suggestions?.length) return;
            suggestionsOn = await readSuggestionsEnabled(chrome?.storage?.local, suggestionsOn);
            if (!suggestionsOn || disposed) return;
            const saved = await saveMutation(latest => {
              const target = latest.messages.find(item => item.id === boundRef.assistantId);
              if (target?.terminalRunId !== boundRef.runId || target?.status !== 'complete' || target.content !== decorated.content) return false;
              target.suggestions = structuredClone(decorated.suggestions);
              target.runRevision = Math.max(target.runRevision || 0, decorated.runRevision || 0);
              return true;
            });
            if (!saved || disposed) return;
            const patch = { suggestions: decorated.suggestions, runRevision: decorated.runRevision };
            Object.assign(recent.assistant!, patch);
            broadcast({ type: 'decorated', ref: boundRef, assistant: patch });
          }

          async function nameConversation() {
            if (!payload.autoTitleEnabled || disposed) return;
            autoTitle = (createConversationAutoTitle as unknown as (options: AutoTitleOptions) => ReturnType<typeof createConversationAutoTitle>)({
              modelGateway,
              getProfile: () => profile,
              commitMetadata: async ({ title, autoTitle: meta }: { title: string; autoTitle: NonNullable<Conversation['autoTitle']> }) => {
                manuallyRenamed = await readManuallyRenamed(chrome?.storage?.local, conversationId, manuallyRenamed);
                if (manuallyRenamed || disposed) return false;
                return Boolean(await saveMutation(latest => {
                  if (!sameTimeline(latest) || latest.titleSource === 'manual' || (latest.autoTitle?.turns || 0) >= meta.turns) return false;
                  latest.title = title;
                  latest.autoTitle = meta;
                  return true;
                }));
              },
              isManuallyRenamed: (id: string) => Boolean(manuallyRenamed || id !== conversationId),
              onTitleUpdated: ({ conversationId: updatedId, title, autoTitle: meta }: { conversationId: string; title: string; autoTitle: NonNullable<Conversation['autoTitle']> }) => {
                recent.title = title;
                recent.autoTitle = structuredClone(meta);
                broadcast({ type: 'auto-title', ref: boundRef, conversationId: updatedId, title, autoTitle: meta });
              },
              enabled: () => !disposed,
              makeId,
              now: () => new Date(now()).toISOString(),
            });
            await autoTitle.maybeTitle(conversation, { trigger: 'turn-complete' });
          }
          await Promise.allSettled([saveSuggestions(), nameConversation()]);
        })().finally(job.disposeResources));
      }
    });

    activeJobs.set(conversationId, job);
    syncKeepalive();
    sendTo(port, { type: 'started', requestId, ref: boundRef });

    generationWork = trackEffect((async () => {
      try {
        suggestionsOn = await readSuggestionsEnabled(chrome?.storage?.local, payload.suggestionsEnabled);
        manuallyRenamed = await readManuallyRenamed(chrome?.storage?.local, conversationId, payload.isManuallyRenamed);
        run.assertCurrent();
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
              contextWindow: payload.contextWindow!,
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
          job.lastError = serializeError(error as Parameters<typeof serializeError>[0]);
          if (runner.active() === run) run.fail(error);
        } finally {
          modelRun.dispose();
        }
      } catch (error) {
        job.lastError = serializeError(error as Parameters<typeof serializeError>[0]);
        if (runner.active() === run) run.fail(error);
      }
    })());
  }

  function cancelRun(conversationId: string, runId = ''): boolean {
    const job = activeJobs.get(conversationId);
    if (!job) return false;
    if (runId && job.ref.runId !== runId) return false;
    return job.runner.cancel(new DOMException('请求已取消。', 'AbortError'));
  }

  function handlePort(port: Port): void {
    if (port?.name !== BACKGROUND_REPLY_PORT) return;
    if (!isTrustedSidepanelSender(chrome, port.sender)) {
      try { port.disconnect?.(); } catch {}
      return;
    }
    ports.add(port);
    port.onDisconnect?.addListener?.(() => {
      ports.delete(port);
    });
    port.onMessage?.addListener?.((message: BackgroundReplyRequest) => {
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
        const { conversationId, runId } = message;
        if (!conversationId || !runId || cancelRun(conversationId, runId)) return;
        pruneRecent();
        cancelledStarts.set(JSON.stringify([conversationId, runId]), now());
        if (cancelledStarts.size > BACKGROUND_REPLY_RECENT_LIMIT * 4) cancelledStarts.delete(cancelledStarts.keys().next().value!);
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
      for (const job of [...activeJobs.values()]) job.runner.cancel(new DOMException('后台服务已关闭。', 'AbortError'));
      for (const job of [...resourceJobs]) job.disposeResources();
      activeJobs.clear();
      recentSettled.clear();
      cancelledStarts.clear();
      pendingEffects.clear();
      syncKeepalive();
      for (const port of [...ports]) {
        try { port.disconnect?.(); } catch {}
      }
      ports.clear();
    },
  });
}
import { recordUsage } from '../utils/usage-ledger.ts';
