import type { BackgroundActiveReply, BackgroundAssistantSnapshot, BackgroundReplyEvent, Conversation, Message, ProviderConfig, ReplyContextContract, RequestProfile } from '../../types/domain.ts';
import type { AgentSlot, ContextProviderDescriptor } from '../../types/slots.ts';
import type { loadConversation as loadStoredConversation, saveConversationByStorage, updateConversationByStorage } from '../../utils/conversation-store.ts';
import type { IllustrationPersistence } from '../features/illustration/illustration-lifecycle.ts';

type ServiceDependencies = Parameters<typeof createConversationService>[0];
type ModelGateway = ReturnType<typeof createModelGateway>;
type Runner = ReturnType<typeof createTurnRunner>;
type Run = ReturnType<Runner['begin']>;
type GenerateOptions = Parameters<ServiceDependencies['replyService']['generate']>[0];
type ProfileFor = (modelId?: string, effort?: string, options?: { allowDefaultModel?: boolean }) => RequestProfile | null | undefined;
type DiagnosticPage = NonNullable<Parameters<typeof readSourcesForPage>[0]> & { truncated?: boolean; networkReading?: { truncated?: boolean; status?: string } | null };
type RecordDiagnostic = NonNullable<Parameters<typeof createApplicationDiagnostics>[0]['record']>;
type AssistantSyncRecord = Partial<Record<keyof BackgroundAssistantSnapshot, unknown>>;
type BackgroundSnapshot = Extract<BackgroundReplyEvent, { type: 'snapshot' }>;
type BackgroundRecent = BackgroundSnapshot['recentRuns'][number];

interface BackgroundReply {
  execute(options: GenerateOptions & { contextProviders: ReplyContextContract[]; kind: 'chat' | 'image'; suggestionsEnabled: boolean; autoTitleEnabled: boolean; isManuallyRenamed: boolean; onUnacceptedStart?: (options?: { uncertain?: boolean }) => Promise<Conversation | null> | void }): Promise<unknown>;
  observe(options: { conversation: Conversation; assistant: Message; run: Run; activeRun: BackgroundActiveReply; assertOwner?: () => void }): Promise<unknown>;
  sync?(): Promise<Pick<BackgroundSnapshot, 'activeRuns' | 'recentRuns'> | null | undefined>;
  dispose?(options?: { preserveBackground?: boolean }): void;
  getActiveRun?(conversationId: string): BackgroundActiveReply | null;
  getRecentRun?(conversationId: string): BackgroundRecent | null;
  onPersisted?(listener: (ref: BackgroundRecent['ref']) => void): () => void;
  hasActiveRun?(conversationId?: string): boolean;
  isDelegated?(runId?: string): boolean;
  wasDelegated?(runId?: string): boolean;
}
interface SaveOptions {
  required?: boolean;
  message?: Message | null;
  isCurrent?: (() => boolean) | null;
  turn?: { userId: string; baseMessageIds: string[]; messageIds: string[] } | null;
  onSettled?: (saved: boolean, persisted?: Conversation) => void;
}
interface ConversationSaver {
  enqueue<T>(operation: () => T | PromiseLike<T>): Promise<T>;
  flush?(): void;
  schedule(conversation: Conversation, options?: SaveOptions): unknown;
  save(conversation: Conversation, options?: SaveOptions): Promise<Conversation | null | undefined>;
}
interface ApplicationEvent { type: string; [field: string]: unknown }
type ApplicationListener = (event: ApplicationEvent) => void;
type ApplicationState = ServiceDependencies['state'] & Parameters<typeof createContextService>[0]['state'] & { config?: Partial<ProviderConfig> | null };
type ObservedStoragePort = 'ensureConversation' | 'ensureConfigured' | 'getDirectoryInfo' | 'promoteTemporaryConversation';
type StorageObservation = (...args: never[]) => unknown;
type CaptureFrameInput = Parameters<typeof captureVideoStill>[1];
type CaptureFrameOptions = Parameters<typeof captureVideoStill>[2];
type ResearchTransport = ReturnType<typeof createPublicResearchTransport>;
type ResearchOptions = Omit<NonNullable<Parameters<typeof createResearchToolSession>[0]>, 'fallbackSearch' | 'fallbackFetch' | 'seedUrls'> & {
  fallbackSearch?: ResearchTransport['search'] | null;
  fallbackFetch?: ResearchTransport['fetch'] | null;
  seedUrls?: readonly string[];
};
type ResearchTools = (options?: ResearchOptions) => ReturnType<typeof createResearchToolSession>;
type AutoTitleUpdate = { conversationId: string; title: string; autoTitle: NonNullable<Conversation['autoTitle']> };
interface AutoTitleOptions {
  modelGateway: ModelGateway;
  getProfile: () => RequestProfile | null | undefined;
  getConversation: () => Conversation | null | undefined;
  loadConversation?: typeof loadStoredConversation | null;
  writeConversation?: typeof saveConversationByStorage | null;
  commitMetadata?: ((update: AutoTitleUpdate) => Promise<boolean>) | null;
  enqueueSave?: ConversationSaver['enqueue'] | null;
  isManuallyRenamed?: (conversationId?: string) => boolean;
  onTitleUpdated?: (event: AutoTitleUpdate) => void;
  enabled?: () => boolean;
  makeId?: () => string;
  now?: () => string;
}

export type SidepanelApplicationOptions = Omit<ServiceDependencies, 'state' | 'browser' | 'agentSlot' | 'runner' | 'repository' | 'modelGateway' | 'replyService' | 'pageCommands' | 'profileFor'> & {
  state: ApplicationState;
  conversationSaver: ConversationSaver;
  browser: ServiceDependencies['browser'] & { connect?: (options: chrome.runtime.ConnectInfo) => chrome.runtime.Port };
  agentSlot?: AgentSlot;
  modelGateway?: ModelGateway;
  contextProviders?: ContextProviderDescriptor[];
  backgroundReply?: BackgroundReply | null;
  textOnly?: boolean;
  suggestionsEnabled?: () => boolean;
  autoTitleEnabled?: () => boolean;
  loadConversation?: typeof loadStoredConversation | null;
  writeConversation?: typeof saveConversationByStorage | null;
  updateConversation?: typeof updateConversationByStorage | null;
  isManuallyRenamed?: (conversationId?: string) => boolean;
  onAutoTitleUpdated?: (event: AutoTitleUpdate) => void;
  readVideoTranscript?: (target: Parameters<typeof readTranscriptFromPort>[1], options?: Parameters<typeof readTranscriptFromPort>[2]) => ReturnType<typeof readTranscriptFromPort>;
  scanVideo?: (offer: Parameters<typeof scanVideoPage>[1], options?: Parameters<typeof scanVideoPage>[2]) => ReturnType<typeof scanVideoPage>;
  researchTools?: ResearchTools | null;
  fundTools?: typeof createFundToolSession | null;
  researchOptions?: Parameters<typeof createPublicResearchTransport>[0];
  recordDiagnostic?: RecordDiagnostic;
  nowMs?: () => number;
  makeId?: () => string;
  now?: () => string;
  profileFor: ProfileFor;
};

import { createTurnRunner } from '../../app/turn-runner.ts';
import { createConversationRepository, hasPersistedTurn } from '../../app/conversation-repository.ts';
import { createConversationService } from '../../app/conversation-service.ts';
import { createChatService } from '../../app/chat-service.ts';
import { createContextService } from '../../app/context-service.ts';
import { createContextAssembler } from '../../app/context-assembler.ts';
import { createModelGateway } from '../../app/model-gateway.ts';
import { createApplicationDiagnostics, diagnosticFailure, safeDiagnostic } from '../../utils/diagnostic-observer.ts';
import { readSourcesForPage } from '../../utils/research-context.ts';
import { createResearchToolSession } from '../features/web-research/research-tools.ts';
import { createFundToolSession } from '../features/fund-mode/fund-answer-loop.ts';
import { createPublicResearchTransport } from '../features/web-research/public-research-transport.ts';
import { createReplyContext } from '../../app/reply-context.ts';
import { createVideoNotesCommand } from '../features/video-notes/video-notes-command.ts';
import { readVideoTranscript as readTranscriptFromPort } from '../features/video-notes/video-reading-client.ts';
import { captureVideoStill, scanVideoPage } from '../features/video-notes/video-scan-client.ts';
import { createVideoIllustration } from '../features/video-notes/video-illustration.ts';
import { mergeIllustrationPatch, settleInterruptedIllustrations } from '../features/illustration/illustration-lifecycle.ts';
import { createImageReply } from '../features/illustration/image-reply.ts';
import { createConversationAutoTitle } from '../features/history/conversation-auto-title.ts';
import { directImageForMessage } from '../../utils/image-generation-command.ts';
import { ASSISTANT_SYNC_FIELDS } from '../../utils/background-reply-protocol.ts';

export function readingDiagnosticEvidence(page: DiagnosticPage | null | undefined) {
  return { hasPageContext: Boolean(page?.text?.trim()), textChars: page?.text?.length || 0,
    sourceCount: readSourcesForPage(page).length,
    truncated: Boolean(page?.truncated || page?.networkReading?.truncated || page?.structure?.research?.truncated),
    cached: page?.networkReading?.status === 'reused' };
}
/** Core application wiring. New context providers are registered here through
 * descriptors; they never need to change submit/retry or the model stream. */
export function createSidepanelApplication({ state, conversationSaver, browser, agentSlot,
  modelGateway = createModelGateway(), contextProviders = [],
  backgroundReply = null, pageReadTools,
  textOnly = false, suggestionsEnabled = () => true,
  autoTitleEnabled = () => false, loadConversation = null, writeConversation = null, updateConversation = null,
  isManuallyRenamed = () => false, onAutoTitleUpdated = () => {},
  readVideoTranscript = (target, options) => readTranscriptFromPort(browser?.connect, target, options),
  scanVideo = (offer, options) => scanVideoPage(browser?.connect, offer, options),
  researchTools = createResearchToolSession, fundTools = createFundToolSession, researchOptions = {}, recordDiagnostic = () => {}, nowMs = Date.now, ...ports }: SidepanelApplicationOptions) {
  // Config loads after this composition and may change later. ChatService
  // checks the search setting from each turn's frozen model profile.
  const publicResearch = createPublicResearchTransport(researchOptions);
  const listeners = new Set<ApplicationListener>();
  const emit = (event: ApplicationEvent): void => { for (const listener of listeners) { try { listener(event); } catch {} } };
  function persistBackgroundInterruption(conversationId: string, userId: string | undefined, message: Message, { confirmed = false } = {}): Promise<Conversation | null> {
    return conversationSaver.enqueue(() => updateConversation!(conversationId, current => {
      const target = current.messages.find(item => item.id === message.id && item.role === 'assistant'
        && item.runId === message.runId && item.turnId === message.turnId);
      if (!target || target.terminalRunId || target.status === 'complete'
        || !current.messages.some(item => item.id === userId && item.role === 'user')) return false;
      for (const field of ['content', 'reasoning'] as const) {
        if (typeof message[field] === 'string' && message[field]!.startsWith(target[field] || '')) target[field] = message[field];
      }
      for (const field of ['requestPhase', 'requestPhaseDetail', 'phaseStartedAt', 'reasoningStartedAt', 'reasoningFinishedAt',
        'errorCode', 'errorMessage', 'replyTiming'] as const) {
        if (message[field] === undefined) delete target[field];
        else (target as AssistantSyncRecord)[field] = structuredClone(message[field]);
      }
      target.status = message.status;
      // A lost connection can precede a real worker terminal for this same run.
      if (confirmed) {
        target.terminalRunId = message.runId;
        target.runRevision = Math.max(target.runRevision || 0, message.runRevision || 0);
      }
      return true;
    }, { signal: AbortSignal.timeout(10000) }));
  }
  const delegatedSaver = backgroundReply && conversationSaver ? {
    ...conversationSaver,
    schedule(conversation: Conversation, options?: SaveOptions) {
      const message = options?.message;
      if (updateConversation && message?.errorCode === 'BACKGROUND_CONNECTION_LOST' && message.status === 'error') {
        void persistBackgroundInterruption(conversation.id, options!.turn?.userId, structuredClone(message)).then(
          saved => options?.onSettled?.(Boolean(saved), saved ?? undefined),
          error => {
            options?.onSettled?.(false);
            emit({ type: 'notice', kind: 'error', conversationId: conversation.id,
              message: `后台断线状态保存失败：${error?.message || '请重新打开原对话核对。'}` });
          });
        return true;
      }
      if (backgroundReply.isDelegated?.(message?.runId)) {
        if (updateConversation && (message!.illustration || message!.videoIllustration)) {
          const decoration = structuredClone(message!);
          void conversationSaver.enqueue(() => updateConversation(conversation.id, current => {
            if (options!.isCurrent && !options!.isCurrent()) return false;
            const target = current.messages.find(item => item.id === decoration.id);
            if (target?.terminalRunId !== decoration.runId || target!.status !== 'complete' || target!.content !== decoration.content) return false;
            for (const field of ['attachments', 'illustration', 'videoIllustration'] as const) {
              if (Object.hasOwn(decoration, field)) (target as AssistantSyncRecord)[field] = decoration[field];
            }
            target!.runRevision = Math.max(target!.runRevision || 0, decoration.runRevision || 0);
            return true;
          }, { signal: AbortSignal.timeout(10000) })).then(
            saved => options?.onSettled?.(Boolean(saved), saved ?? undefined),
            () => options?.onSettled?.(false));
          return true;
        }
        const recent = backgroundReply.getRecentRun?.(conversation.id);
        if (recent?.persisted && recent.ref.runId === message?.runId && recent.ref.assistantId === message.id
          && recent.ref.turnId === message.turnId && recent.ref.userId === options?.turn?.userId) {
          options.onSettled?.(true);
        }
        return null;
      }
      return conversationSaver.schedule(conversation, options);
    },
  } : conversationSaver;
  const repository = createConversationRepository({ getConversation: () => state.conversation,
    saver: delegatedSaver, createId: ports.makeId, now: ports.now,
    onChange: event => {
      if (event.kind === 'decorate' && state.conversation?.id === event.ref.conversationId) emit({ type: 'conversation' });
    } });
  const runner = createTurnRunner({ repository, createId: ports.makeId, now: nowMs });
  const unsubscribePersistence = backgroundReply?.onPersisted?.(repository.confirmPersisted);
  const diagnostics = createApplicationDiagnostics({ record: recordDiagnostic, runner, repository });
  const observedPorts = { ...ports,
    readCurrentPageForRequest: diagnostics.wrap(ports.readCurrentPageForRequest, {
      identify: (_question, options) => ({ tabId: options?.target?.id ?? options?.target?.tabId, documentId: options?.target?.documentId }),
      describe: (_question, options) => ({ stage: options?.deep ? 'inspect' : 'read' }), summarize: readingDiagnosticEvidence })!,
    enhancePageReading: diagnostics.wrap(ports.enhancePageReading, { stage: 'inspect', summarize: readingDiagnosticEvidence,
      identify: (_question, options) => ({ tabId: options?.target?.id ?? options?.target?.tabId, documentId: options?.target?.documentId }) }) as ServiceDependencies['enhancePageReading'],
  };
  for (const name of ['ensureConversation', 'ensureConfigured', 'getDirectoryInfo', 'promoteTemporaryConversation'] as const) {
    (observedPorts as Record<ObservedStoragePort, StorageObservation | null | undefined>)[name] = diagnostics.wrap(ports[name] as StorageObservation, { event: 'storage', source: 'storage', stage: name === 'ensureConfigured' ? 'settings' : 'preparing',
      summarize: result => name === 'ensureConfigured' ? { ok: result === true }
        : name === 'getDirectoryInfo' ? { permissionGranted: (result as { granted?: boolean } | null)?.granted === true } : { ok: Boolean((result as Conversation | null)?.id) } });
  }
  const videoNotes = createVideoNotesCommand({
    readTranscript: diagnostics.wrap(readVideoTranscript, { stage: 'video-transcript',
      identify: target => ({ tabId: target?.tabId, documentId: target?.documentId }) })!,
    scanVideo, now: nowMs,
  });
  const pageCommands = Object.freeze(textOnly ? {} : { 'video-notes': videoNotes });
  const replyContext = createReplyContext(contextProviders);
  const contextAssembler = createContextAssembler({ providers: replyContext.providers });
  const contextService = createContextService({ state, modelGateway, profileFor: ports.profileFor,
    createId: ports.makeId, now: ports.now,
    save: conversation => conversationSaver.schedule(conversation),
    onEvent: event => emit(event.type === 'settled' ? { ...event, type: 'compression-settled' } : event) });
  const chatService = createChatService({ repository, runner, modelGateway, contextAssembler, now: nowMs, recordDiagnostic,
    validateMemory: ports.validateMemory,
    replyPolicyFor: textOnly ? () => ({ suggestions: false }) : videoNotes.replyPolicy,
    suggestionsEnabled,
    compress: textOnly ? undefined : contextService.compress,
    fundTools: !textOnly && fundTools ? fundTools : null,
    researchTools: !textOnly && researchTools ? options => {
      const session = researchTools({ ...options, fallbackSearch: publicResearch.search, fallbackFetch: publicResearch.fetch });
      return { ...session, execute: diagnostics.wrap(session.execute, { event: 'research', source: 'web-research', stage: 'research',
        summarize: result => ({ resultCount: result?.sources?.length || (result?.source ? 1 : 0) }) })! };
    } : null });
  const generateImage = createImageReply({ repository, getProfile: () => ports.profileFor(undefined, undefined, { allowDefaultModel: true }), makeId: ports.makeId as Parameters<typeof createImageReply>[0]['makeId'] });
  const replyService = { generate: (options: GenerateOptions) => {
    const user = repository.get(options.run.ref)?.user;
    const isImage = !textOnly && directImageForMessage(user);
    // A live page tool turn owns sidebar browser ports and the in-memory preview cache.
    if (backgroundReply && !textOnly && !options.pageTools && replyContext.canDelegate) {
      const ref = options.run.ref;
      const conversationId = ref?.conversationId;
      return backgroundReply.execute({
        ...options,
        kind: isImage ? 'image' : 'chat',
        contextProviders: replyContext.contract(user),
        suggestionsEnabled: Boolean(suggestionsEnabled()),
        autoTitleEnabled: !textOnly && Boolean(autoTitleEnabled()),
        isManuallyRenamed: Boolean(isManuallyRenamed(conversationId)),
        onUnacceptedStart: updateConversation && ref ? async ({ uncertain = false } = {}) => {
          const assistant = repository.get(ref)?.assistant;
          if (assistant?.terminalRunId !== ref.runId || !['error', 'stopped'].includes(assistant.status!)) return null;
          const snapshot = structuredClone(assistant);
          const saved = await persistBackgroundInterruption(ref.conversationId, ref.userId, snapshot, { confirmed: !uncertain });
          if (!uncertain && hasPersistedTurn(saved, ref, snapshot.runRevision || 0)) repository.confirmPersisted(ref);
          return saved;
        } : undefined,
      });
    }
    return isImage ? generateImage(options) : chatService.generate(options);
  } };
  const conversationService = createConversationService({ state, browser, agentSlot, runner, repository,
    modelGateway, replyService, readSavedConversation: loadConversation ?? undefined, ...observedPorts, pageCommands: pageCommands as ServiceDependencies['pageCommands'],
    pageReadTools: textOnly ? undefined : pageReadTools });
  conversationService.subscribe(emit);
  const getIllustrationConfig = () => ({ ...state.config,
    selectedModelId: state.selectedModelId || state.config?.selectedModelId,
    selectedEffort: state.selectedEffort || state.config?.selectedEffort });
  const pendingIllustrationWrites = new Map<string, number>();
  const illustrationWriteKey = (conversationId: string, assistantId: string) => JSON.stringify([conversationId, assistantId]);
  const persistIllustration: IllustrationPersistence | undefined = updateConversation ? ({ ref, content, runRevision, patch, isLatest }) => {
    // Put the scheduled terminal save ahead of its illustration decorations.
    conversationSaver.flush?.();
    const matches = (message: Message | null | undefined) => message?.id === ref.assistantId && message.role === 'assistant'
      && message.status === 'complete' && message.runId === ref.runId && message.terminalRunId === ref.runId
      && message.turnId === ref.turnId && message.content === content;
    const foreground = () => state.conversation?.id === ref.conversationId ? state.conversation : null;
    const key = illustrationWriteKey(ref.conversationId, ref.assistantId);
    pendingIllustrationWrites.set(key, (pendingIllustrationWrites.get(key) || 0) + 1);
    void conversationSaver.enqueue(() => updateConversation(ref.conversationId, current => {
      const visible = foreground();
      if (current.id !== ref.conversationId || (visible && !visible.messages.some(matches))) return false;
      const target = current.messages.find(message => message.id === ref.assistantId);
      if (!target || !matches(target)) return false;
      Object.assign(target, mergeIllustrationPatch(target, patch));
      target.runRevision = Math.max(target.runRevision || 0, runRevision);
      return true;
    }, { signal: AbortSignal.timeout(10000) })).then(saved => {
      const visible = saved && foreground()?.messages.find(matches);
      if (visible) repository.decorate(ref, mergeIllustrationPatch(visible, isLatest() ? patch : { attachments: patch.attachments }));
    }).catch(error => {
      safeDiagnostic(recordDiagnostic, { event: 'diagnostic.failed', source: 'storage', level: 'warn',
        context: { ...ref }, data: { stage: 'save' }, error: diagnosticFailure(error) });
      if (foreground()?.messages.some(matches)) {
        emit({ type: 'notice', kind: 'error', conversationId: ref.conversationId, message: '配图未能保存到原对话，请重新打开原对话核对。' });
      }
    }).finally(() => {
      const remaining = (pendingIllustrationWrites.get(key) || 0) - 1;
      if (remaining > 0) pendingIllustrationWrites.set(key, remaining);
      else pendingIllustrationWrites.delete(key);
    });
  } : undefined;
  const videoIllustration = createVideoIllustration({ repository, modelGateway, getConfig: getIllustrationConfig,
    captureFrame: diagnostics.wrap((input: CaptureFrameInput, options?: CaptureFrameOptions) => captureVideoStill(browser?.connect, input, options), {
      event: 'diagnostic', source: 'diagnostics', stage: 'capture',
      identify: input => ({ conversationId: input?.conversationId, turnId: input?.turnId, runId: input?.runId,
        tabId: input?.target?.tabId, documentId: input?.target?.documentId }),
      summarize: result => ({ status: result?.outcome === 'captured' ? 'success' : 'unavailable',
        blackFrame: result?.outcome === 'black-frame',
        frameCount: result?.outcome === 'captured' ? 1 : 0 }),
    })!,
    makeId: ports.makeId, now: nowMs, recordDiagnostic, persist: persistIllustration,
    isCurrent: ref => state.conversation?.id === ref.conversationId });
  const cancelIllustrations = (assistantId?: string) => videoIllustration.cancel(assistantId);
  const conversationAutoTitle = (createConversationAutoTitle as unknown as (options: AutoTitleOptions) => ReturnType<typeof createConversationAutoTitle>)({
    modelGateway,
    getProfile: () => ports.profileFor?.(undefined, undefined, { allowDefaultModel: true }),
    getConversation: () => state.conversation,
    loadConversation,
    writeConversation,
    commitMetadata: updateConversation ? async ({ conversationId, title, autoTitle }) => {
      const saved = await updateConversation(conversationId, current => {
        if (isManuallyRenamed(conversationId) || current.titleSource === 'manual'
          || (current.autoTitle?.turns || 0) >= autoTitle.turns) return false;
        current.title = title;
        current.autoTitle = autoTitle;
        return true;
      }, { signal: AbortSignal.timeout(10000) });
      return Boolean(saved);
    } : null,
    enqueueSave: conversationSaver?.enqueue ? operation => conversationSaver.enqueue(operation) : null,
    isManuallyRenamed,
    onTitleUpdated: onAutoTitleUpdated,
    enabled: () => !textOnly && Boolean(autoTitleEnabled()),
    makeId: ports.makeId,
    now: ports.now,
  });
  const conversations = Object.freeze({ ...conversationService,
    stopActiveReply() { const cancelled = cancelIllustrations(); return conversationService.stopActiveReply() || cancelled; },
  });
  runner.subscribe(event => { try { diagnostics.observe(event); } catch { /* UI remains independent of diagnostics. */ }
    const typed = { ...event, type: `run:${event.type}` };
    if (!textOnly) {
      try { videoIllustration.handle(typed); } catch { /* Optional decoration cannot affect the run. */ }
      if (!backgroundReply?.wasDelegated?.(event.runId)) {
        try { conversationAutoTitle.handleRunEvent(typed); } catch { /* Optional auto-title cannot affect the run. */ }
      }
    }
    emit(typed); });
  function syncAssistantSnapshot(target: Message | null | undefined, snapshot: BackgroundAssistantSnapshot | null | undefined): void {
    if (!target || !snapshot) return;
    for (const field of ASSISTANT_SYNC_FIELDS) {
      if (!Object.hasOwn(snapshot, field)) continue;
      if (snapshot[field] === undefined) delete target[field];
      else (target as AssistantSyncRecord)[field] = structuredClone(snapshot[field]);
    }
  }
  function reconcileBackgroundRun(conversation: Conversation | null | undefined) {
    if (!backgroundReply || !conversation?.id || !Array.isArray(conversation.messages)) return null;
    const activeRun = backgroundReply.getActiveRun?.(conversation.id);
    const activeRunId = activeRun?.ref?.runId;
    const releasedObserver = activeRunId && backgroundReply.wasDelegated?.(activeRunId) && !backgroundReply.isDelegated?.(activeRunId);
    if (activeRun && !releasedObserver && runner.active()?.ref?.runId !== activeRunId) {
      const assistant = conversation.messages.find(item => item.id === activeRun.ref.assistantId && item.role === 'assistant');
      const user = conversation.messages.find(item => item.id === activeRun.ref.userId && item.role === 'user')
        || (assistant ? conversation.messages.slice(0, conversation.messages.indexOf(assistant)).findLast(item => item.role === 'user') : null);
      if (assistant && user && (!assistant.runId || assistant.runId === activeRun.ref.runId)) {
        syncAssistantSnapshot(assistant, activeRun.assistant);
        assistant.status = 'streaming';
        if (activeRun.contextSummary) conversation.contextSummary = structuredClone(activeRun.contextSummary);
        void conversations.attachBackgroundRun({
          conversation,
          user,
          assistant,
          activeRun,
          observe: options => backgroundReply.observe({ ...options, activeRun }),
        });
        return { status: 'active', ref: activeRun.ref };
      }
    }
    const recentRun = backgroundReply.getRecentRun?.(conversation.id);
    if (recentRun?.ref?.assistantId && recentRun.assistant) {
      const assistant = conversation.messages.find(item => item.id === recentRun.ref.assistantId && item.role === 'assistant');
      const connectionLost = assistant?.errorCode === 'BACKGROUND_CONNECTION_LOST';
      if (assistant && (!assistant.runId || assistant.runId === recentRun.ref.runId) && (
        connectionLost || assistant.status === 'streaming'
        || assistant.status === 'stopped'
        || (assistant.runRevision || 0) < (recentRun.assistant.runRevision || 0)
        || assistant.terminalRunId !== recentRun.assistant.terminalRunId
        || (recentRun.assistant.suggestions?.length && !assistant.suggestions?.length)
      )) {
        const revision = assistant.runRevision || 0;
        if (connectionLost) {
          delete assistant.errorCode;
          delete assistant.errorMessage;
        }
        syncAssistantSnapshot(assistant, recentRun.assistant);
        assistant.runRevision = Math.max(revision, assistant.runRevision || 0);
        if (conversation.messages.at(-1) === assistant) {
          if (recentRun.contextSummary) conversation.contextSummary = structuredClone(recentRun.contextSummary);
          if (recentRun.title && !isManuallyRenamed(conversation.id) && conversation.titleSource !== 'manual'
            && (recentRun.autoTitle?.turns || 0) >= (conversation.autoTitle?.turns || 0)) {
            conversation.title = recentRun.title;
            if (recentRun.autoTitle) conversation.autoTitle = structuredClone(recentRun.autoTitle);
          }
        }
        return { status: 'settled', ref: recentRun.ref };
      }
    }
    return null;
  }
  return Object.freeze({ conversations, runner, repository, contextService, contextAssembler, modelGateway,
    cancelIllustrations, cancelSuggestions: chatService.cancelSuggestions, videoFrameRecovery: videoNotes.recovery,
    syncBackgroundRuns: () => (backgroundReply?.sync ? backgroundReply.sync() : Promise.resolve(null)),
    hasActiveBackgroundRun: (conversationId?: string) => Boolean(backgroundReply?.hasActiveRun?.(conversationId)),
    reconcileBackgroundRun,
    onConversationLeave: (conversation: Conversation | null) => conversationAutoTitle.onConversationLeave(conversation),
    cancelAutoTitle: (id: string) => conversationAutoTitle.cancel(id),
    reconcileIllustrations(conversation: Conversation) {
      const changed = settleInterruptedIllustrations(conversation, assistantId => videoIllustration.active(conversation.id, assistantId)
        || pendingIllustrationWrites.has(illustrationWriteKey(conversation.id, assistantId)));
      if (changed) conversationSaver.schedule(conversation);
      return changed;
    },
    subscribe(listener: ApplicationListener) { listeners.add(listener); return () => listeners.delete(listener); },
    dispose({ preserveBackground = false } = {}) {
      const activeRun = runner.active();
      const detachTurn = Boolean(preserveBackground && activeRun && backgroundReply?.isDelegated?.(activeRun.runId));
      conversations.dispose({ preserveBackground: detachTurn });
      runner.dispose({ detach: detachTurn });
      unsubscribePersistence?.();
      backgroundReply?.dispose?.({ preserveBackground });
      videoNotes.dispose(); videoIllustration.dispose(); conversationAutoTitle.dispose(); diagnostics.dispose(); chatService.dispose(); contextService.dispose(); void contextAssembler.dispose(); listeners.clear();
    },
  });
}
