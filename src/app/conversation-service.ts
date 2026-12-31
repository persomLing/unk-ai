import { awaitWithTimeout } from '../utils/abortable.ts';
import { finalizePendingTurn, pageSourceFor } from '../utils/turn-source.ts';
import { messageWithSelection, pageSelectionMatches } from '../utils/selection.ts';
import { captureSelectionVisuals, retainedSelectionVisuals } from '../sidepanel/features/visual-context/selection-visual-context.ts';
import { readingPolicyForTurn } from '../utils/reading-plan.ts';
import { parseRepositoryUrl } from '../utils/repository-reader.ts';
import { normalizePageUrl } from '../sidepanel/features/page-reading/page-source.ts';
import { isReadablePageUrl } from '../sidepanel/features/page-reading/page-control-state.ts';
import { preparePageReading } from '../sidepanel/features/page-reading/site-research-slot.ts';
import { capturePageTarget } from '../sidepanel/features/page-reading/page-target-capture.ts';
import { isDuplicateSend, messagesForRetry, sendFingerprint, stoppedReplyForPrompt } from './turn-input.ts';
import { settleInterruptedReply } from '../sidepanel/features/messages/reply-state.ts';
import { contextWindowFor } from '../utils/context.ts';
import { normalizeDraftSource } from '../sidepanel/features/welcome/draft-source.ts';
import { normalizeAgentReferenceImages, assertAgentReferenceTarget, assertAgentVision } from '../utils/agent-reference-images.ts';
import { assertPageTarget, requireBoundPageTarget } from '../utils/page-target.ts';
import { captureReadingHistory, normalizeReadingOptions, readingOptionsAtSubmission } from '../utils/reading-options.ts';
import { assertImageAttachmentsAvailable, isAutoVisualAttachment, stripAutoVisualFromMessage } from '../utils/attachments.ts';
import { selectedSkill } from '../sidepanel/features/skills/skill-context.ts';
import { isTurnScopedTabReference } from '../utils/tab-reference.ts';
import { pluginForMessage, pluginSnapshot } from '../sidepanel/features/plugins/plugin-context.ts';
import type { PluginSnapshot } from '../types/domain.ts';
import { effectiveTurnAttachments } from '../sidepanel/features/skills/conversation-skill.ts';
import { selectedVideoTranscript } from '../sidepanel/features/video-notes/video-request.ts';
import { rewoundCommandForDraft } from '../sidepanel/features/messages/rewound-command.ts';
import { assertImageCommand, directImageForMessage, IMAGE_TURN_TIMEOUT_MS } from '../utils/image-generation-command.ts';
import { FUND_TURN_TIMEOUT_MS } from '../sidepanel/features/fund-mode/fund-answer-loop.ts';
import { createRetryPagePreparation } from './retry-page-preparation.ts';
import { captureComposerDraft, consumeComposerDraft } from './submission-snapshot.ts';
import { createConversationQueue } from './conversation-queue.ts';
import { ANSWER_TIMEOUT_MS } from './model-timeouts.ts';
import { needsVisualPreflight, shouldAutoCaptureViewport } from '../utils/visual-intent.ts';
import { summarizeVisualContext } from '../utils/page-visual-context.ts';


import type { Attachment, BackgroundActiveReply, Conversation, ImageAttachment, Message, PageCommandRequest, PageContext, PageSource, PageTarget, ReplyPhase, RequestProfile, TurnRef } from '../types/domain.ts';
import type { AgentSlot, PageCommandDescriptor } from '../types/slots.ts';
import type { PageReadToolPlan, PageReadTools } from '../types/tools.ts';
import type { ReadingPolicy } from '../utils/reading-plan.ts';
import type { ReferenceImageInput } from '../utils/agent-reference-images.ts';
import type { Selection } from '../utils/selection.ts';
import type { ConversationRepository } from './conversation-repository.ts';
import type { ModelGateway, ModelRun } from './model-gateway.ts';
import type { TurnRunner, TurnRun } from './turn-runner.ts';

type Awaitable<T> = T | Promise<T>;
type Tab = PageTarget & { id?: number; title?: string; favIconUrl?: string; windowId?: number };
type ReadingOptions = ReturnType<typeof readingOptionsAtSubmission>;
type ReadingHistory = ReturnType<typeof captureReadingHistory>;
type DraftSource = ReturnType<typeof normalizeDraftSource>;
type RetryAction = NonNullable<Message['preparationAction']>;
type CommandRequest = Omit<PageCommandRequest, 'target'> & { frameFallback?: boolean; target?: Tab };
type Command = PageCommandDescriptor<CommandRequest>;
type CommandResult = Awaited<ReturnType<Command['prepare']>>;
type Controller = { signal?: AbortSignal; abort(reason?: unknown): unknown };
type ReplyOwner = TurnRun & { controller?: Controller };
type PageSelection = Exclude<Selection, { source: 'conversation' }>;
type ConversationSelection = Extract<Selection, { source: 'conversation' }>;
type StoredDraftCommand = { version: number; conversationId: string; pageCommand: CommandRequest };
type ConversationSkill = NonNullable<Conversation['activeSkill']>;
type StorageInfo = { granted?: boolean; name?: string };

export interface SubmissionOptions {
  queuedDestination?: string;
  queuedImageId?: string;
  pageSummary?: true;
  plugin?: PluginSnapshot;
  agentTask?: boolean;
  attachments?: Attachment[];
  commandId?: string;
  deep?: boolean;
  directModelRequest?: boolean;
  displayContent?: string;
  effort?: string;
  fromComposerVideoMode?: boolean;
  fromQueue?: boolean;
  fundMode?: boolean;
  fundSkillId?: string;
  id?: string;
  modelId?: string;
  onDraftConsumed?: () => void;
  onDraftRestored?: () => void;
  prepareFund?: (signal: AbortSignal) => Promise<void>;
  onFundConsumed?: () => void;
  onFundRestored?: () => void;
  pageCommand?: CommandRequest;
  pageContextEnabled?: boolean;
  pageTargetPromise?: Promise<Tab | null>;
  preserveComposerDraft?: boolean;
  readingHistory?: ReadingHistory;
  readingOptions?: ReadingOptions;
  readingPolicy?: ReadingPolicy;
  replaceActiveReply?: boolean;
  requestSource?: DraftSource;
  requirePage?: boolean;
  selection?: Selection | null;
}

export interface QueueItem extends SubmissionOptions {
  id: string;
  content: string;
  conversationId?: string | null;
  submissionOwner?: TurnRun | null;
  createdAt?: string;
  dispatchFailed?: boolean;
  pausedByRetry?: boolean;
  researchEnabled?: boolean;
}

export interface ConversationState {
  activeAssistantId?: string | null;
  activePageSignal?: Tab | null;
  attachments: Attachment[];
  compressing?: boolean;
  compressionController?: Controller | null;
  config?: { contextLength?: unknown } | null;
  controller?: Controller | null;
  conversation?: Conversation | null;
  conversationSkill?: ConversationSkill | null;
  directModelRequest?: string;
  disablePageContext?: boolean;
  draft?: string;
  draftRevision?: number;
  draftSource?: DraftSource;
  fundMode?: boolean;
  fundSkillId?: string;
  generatingId?: string | null;
  isSubmitting?: boolean;
  lastSentAt?: number;
  lastSentFingerprint?: string;
  lastQueuedSendId?: string;
  messageQueue: QueueItem[];
  pageContextPreference?: boolean;
  pageSelection?: Selection | null;
  pendingPage?: PageContext | null;
  preparingAttachments?: boolean;
  ready?: boolean;
  replyOwner?: ReplyOwner | null;
  rewoundCommand?: StoredDraftCommand | null;
  selectedEffort?: string;
  selectedModelId?: string;
  sendInFlight?: boolean;
  storageInfo?: StorageInfo | null;
  submissionController?: Controller | null;
  submissionOwner?: TurnRun | null;
  suppressedWebSelection?: PageSelection | null;
  webpageSelection?: PageSelection | null;
}

type ReadingCall = { target?: Tab | null; repository?: boolean; deep?: boolean; signal?: AbortSignal; timeoutMs?: number };
type SupplementalReading = ReadingOptions & {
  page: PageContext;
  target: Tab;
  cacheScope: { conversationId?: string };
  history: ReadingHistory;
  modelRun: ModelRun;
  signal?: AbortSignal;
  onPhase(phase: ReplyPhase): void;
};
type ReplyInput = { conversation: Conversation; assistant: Message; run: TurnRun; assertOwner(): void };
type Observer = (input: ReplyInput) => Awaitable<unknown>;
type ServiceListener = (event: { type: string } & Record<string, unknown>) => void;

export interface ConversationDependencies {
  state: ConversationState;
  browser: { queryActiveTab(): Promise<Tab | null>; sendMessage<T = unknown>(message: object): Promise<T> };
  runner: TurnRunner;
  repository: ConversationRepository;
  modelGateway: ModelGateway;
  replyService: { generate(input: ReplyInput & { profile: RequestProfile; modelRun: ModelRun; contextWindow: number; favicon: string;
    pageTools?: PageReadToolPlan | null }): Promise<unknown> };
  agentSlot?: AgentSlot;
  pageCommands?: Record<string, Command>;
  ensureConversation(signal?: AbortSignal): Awaitable<Conversation | null | undefined>;
  ensureConfigured(signal?: AbortSignal): Awaitable<boolean>;
  saveCurrent(options?: { required?: boolean; conversation?: Conversation; pendingAgentId?: string }): Awaitable<unknown>;
  readSavedConversation?(id: string): Awaitable<Conversation | null>;
  scheduleSave(): void;
  getDirectoryInfo(): Awaitable<StorageInfo>;
  promoteTemporaryConversation(conversation: Conversation, options?: { signal?: AbortSignal }): Awaitable<Conversation | null>;
  readCurrentPageForRequest(question: string, options?: ReadingCall): Awaitable<PageContext | null>;
  enhancePageReading?(question: string, options: SupplementalReading): Awaitable<PageContext>;
  pageReadTools?: PageReadTools;
  autoVisualAttachments(question: string, page: PageContext, signal?: AbortSignal, modelRun?: ModelRun): Awaitable<ImageAttachment[]>;
  activeChatProfile(): { id?: string } | null | undefined;
  validateMemory?(attachments: Attachment[], conversationId: string | undefined, signal: AbortSignal): Promise<void>;
  profileFor(modelId?: string, effort?: string, options?: { allowDefaultModel?: boolean }): RequestProfile | null | undefined;
  conversationTitle(text: string, attachments: Attachment[]): string;
  hasVision(): boolean;
  makeId?: () => string;
  now?: () => string;
  truncateText?: (text: unknown, limit?: number) => string;
  waitWithTimeout?: typeof awaitWithTimeout;
  retryTarget?(question: Message, signal?: AbortSignal): Awaitable<Tab | null>;
  refreshRetry?(conversation: Conversation, question: Message, assistant: Message, signal?: AbortSignal, target?: Tab | null): Awaitable<void>;
}

/** Application command service. The state object is a compatibility projection
 * consumed by the existing presenters; browser/storage are injected ports.
 * There is no DOM or model transport in this module. */
const boundTurnAttachments = (items: Attachment[]): Attachment[] => {
  const list = Array.isArray(items) ? items : [];
  return [
    ...list.filter(item => item?.type !== 'skill').slice(0, 6),
    ...list.filter(item => item?.type === 'skill').slice(0, 1),
  ];
};

export function createConversationService(deps: ConversationDependencies) {
  // Credentials stay in the execution owner. Queue snapshots carry only an
  // opaque identity and must be retracted when any destination changes.
  const destinations = new Map<string, string>();
  function destination(profile: RequestProfile | null | undefined, image: boolean) {
    if (!profile) return '';
    const target = image ? profile.imageProfile : undefined;
    const signature = JSON.stringify([target?.endpointUrl ?? profile.endpointUrl,
      target?.remoteModel || target?.model || profile.remoteModel || profile.model,
      target?.apiKey ?? profile.apiKey, profile.providerScope,
      ...(image ? [] : (profile.auxiliary || []).map(item => [item.id, item.remote, item.endpointUrl, item.apiKey, item.purposes]))]);
    const existing = destinations.get(signature);
    if (existing) return existing;
    const identity = crypto.randomUUID();
    destinations.set(signature, identity);
    if (destinations.size > 128) destinations.delete(destinations.keys().next().value!);
    return identity;
  }
  const { state, browser, runner, repository, modelGateway, replyService,
    ensureConversation, ensureConfigured, saveCurrent, scheduleSave,
    getDirectoryInfo, promoteTemporaryConversation, readCurrentPageForRequest,
    autoVisualAttachments, activeChatProfile, profileFor,
    conversationTitle, hasVision, makeId = () => crypto.randomUUID(),
    now = () => new Date().toISOString(), truncateText = text => String(text).slice(0, 34),
    waitWithTimeout = awaitWithTimeout } = deps;
  const agentSlot = deps.agentSlot;
  const pageCommands = deps.pageCommands || {};
  const listeners = new Set<ServiceListener>();
  let disposed = false;
  const profiles = new Map<string, RequestProfile>(), connections = new Map<string, ModelRun>();
  const pagePreparations = new WeakSet<TurnRun>();
  let preparingResend: { owner: TurnRun; conversation: Conversation; fingerprint: string } | undefined;
  const plainText = (value: unknown): string => String(value ?? '');
  const find = <T>(values: T[] | undefined, predicate: (value: T) => boolean): T | undefined => values?.find(predicate);
  const emit = (type: string, data: Record<string, unknown> = {}): void => { for (const listener of listeners) { try { listener({ type, ...data }); } catch {} } };
  const draft = { get value() { return state.draft || ''; }, set value(value) { state.draft = value; } };
  const resizeInput = () => emit('draft');
  const renderAttachments = () => emit('attachments');
  const renderPageSelection = () => emit('selection');
  const updateComposer = () => emit('composer');
  const renderQueueBar = () => emit('queue');
  const renderConversation = (options?: { scroll?: boolean }): void => emit('conversation', options);
  const renderContextChip = () => emit('context');
  const toast = (message: string, kind?: string) => emit('notice', { message, kind });
  const requireModel = () => {
    toast('请先为当前对话选择模型，草稿已保留。');
    emit('model-required');
  };
  const needsAutoVisual = (questionText: string, visualPage: PageContext | null | undefined) => Boolean(
    visualPage?.readingAssessment?.visualRecommended === true
    || shouldAutoCaptureViewport(questionText, visualPage)
    || Boolean(visualPage?.structure?.pdf && /(?:第\s*\d+\s*页|p\.?\s*\d+|page\s*\d+|公式|图|表|画面|chart|figure|diagram|formula)/i.test(questionText))
    || needsVisualPreflight(questionText, visualPage),
  );
  const releaseRunAutoVisual = (userMessage: Message | null, ref: TurnRef | null, attachedIds: Set<string>) => {
    if (!attachedIds?.size) return;
    stripAutoVisualFromMessage(userMessage, attachedIds);
    const live = ref ? repository.get(ref)?.user : null;
    if (live && live !== userMessage) stripAutoVisualFromMessage(live, attachedIds);
  };
  function publishVisualContext(run: TurnRun, user: Message | null) {
    if (!run.ref || !user?.includeVisual) return;
    const summary = summarizeVisualContext(user.attachments);
    if (summary) repository.update(run.ref, { visualContextSummary: summary });
  }
  function planPageTools(page: PageContext | null | undefined, run: TurnRun, allowDeepReading: boolean) {
    const profile = profiles.get(run.runId);
    return page && profile ? deps.pageReadTools?.({ page, profile, allowDeepReading }) ?? null : null;
  }
  function usesRepositoryTools(url: string | undefined, run: TurnRun) {
    const profile = profiles.get(run.runId);
    return Boolean(profile && deps.pageReadTools?.supportsRepository?.(url, profile));
  }
  async function prepareAutoVisual(question: string, page: PageContext, run: TurnRun, pageTools: PageReadToolPlan | null) {
    const directCapture = shouldAutoCaptureViewport(question, page) ? pageTools?.captureViewport : undefined;
    if (!directCapture && pageTools) return [];
    // The routing model and capture have independent limits. Bound the whole
    // optional preparation too, including the separate PDF rendering path.
    const timeoutMs = 20000;
    const signal = AbortSignal.any([run.signal, AbortSignal.timeout(timeoutMs)]);
    try {
      const pending = directCapture ? directCapture(signal) : autoVisualAttachments(question, page, signal, modelFor(run));
      return await waitWithTimeout(pending, { signal, timeoutMs });
    } catch (error) {
      run.signal.throwIfAborted();
      const failure = error as { name?: string; code?: string } | null;
      if (directCapture && (failure?.name === 'AbortError' || failure?.code === 'PAGE_CHANGED' || failure?.code === 'PAGE_VISUAL_PERMISSION_DENIED')) throw error;
      return [];
    }
  }
  const extractWebSelection = (value: Selection | null | undefined): PageSelection | null => (value?.source === 'conversation' ? (value.webpageSelection || null) : (value?.text ? value : null));
  const setPageSelection = (value: Selection | null, meta: { restored?: boolean } = {}) => {
    if (value?.source === 'conversation') {
      if (Object.hasOwn(value, 'webpageSelection')) {
        const { webpageSelection: attachedWeb, ...quoteOnly } = value;
        state.pageSelection = quoteOnly;
        state.webpageSelection = attachedWeb || null;
      } else {
        state.pageSelection = value;
      }
    } else {
      state.pageSelection = value;
      state.webpageSelection = value || null;
    }
    emit('selection', meta);
  };
  const setAssistantPhase = (assistant: Message | null | undefined, phase: ReplyPhase) => {
    if (!assistant) return;
    const run = runner.active();
    if (run?.ref?.assistantId === assistant.id) run.phase(phase);
    else { assistant.requestPhase = phase; assistant.phaseStartedAt = Date.now(); }
    emit('progress', { assistantId: assistant.id });
  };
  function modelFor(run: TurnRun): ModelRun {
    if (!connections.has(run.runId)) connections.set(run.runId, modelGateway.createRun({ runId: run.runId,
      profile: profiles.get(run.runId)!, signal: run.signal, deadlineAt: run.deadlineAt,
      diagnosticContext:{conversationId:run.ref?.conversationId,turnId:run.ref?.turnId} }));
    return connections.get(run.runId)!;
  }
  function disposeModel(run: TurnRun) { connections.get(run.runId)?.dispose(); connections.delete(run.runId); profiles.delete(run.runId); }
  function commandModel(run: TurnRun, profile: RequestProfile | null | undefined, assertCurrent: () => void) {
    return () => {
      assertCurrent();
      profiles.set(run.runId, profile!);
      return modelFor(run);
    };
  }
  const retryPagePreparation = createRetryPagePreparation({
    state,
    browser,
    readCurrentPageForRequest,
    enhancePageReading: deps.enhancePageReading,
    modelFor,
    usesRepositoryTools,
    setAssistantPhase,
    getConversation: () => state.conversation,
    retryTarget: deps.retryTarget,
    refreshRetry: deps.refreshRetry,
    waitWithTimeout,
  });
  const conversationQueue = createConversationQueue({
    state,
    isDisposed: () => disposed,
    isBusy: () => Boolean(!state.ready || state.preparingAttachments || state.generatingId || state.isSubmitting || state.compressing || agentSlot?.isBusy()),
    isPageDisabled: item => item.pageContextEnabled && item.readingPolicy?.scope !== 'none'
      && !item.pageCommand?.explicitTarget && state.disablePageContext,
    isModelUnavailable: item => !directImageForMessage(item)
      && !item.pageCommand?.rejectionReason
      && !profileFor(item.modelId ?? state.selectedModelId, item.effort ?? state.selectedEffort),
    getConversationId: () => state.conversation?.id,
    send: (content, options) => sendMessage(content, options),
    onChange: renderQueueBar,
  });
  async function generateReply(assistant: Message, run: TurnRun, pageTools?: PageReadToolPlan | null): Promise<unknown> {
    run.assertCurrent();
    const turn = repository.get(run.ref)!;
    if (turn.user.attachments?.some(item => item.type === 'document' && item.memoryRef)) {
      if (!deps.validateMemory) throw new Error('当前环境无法核对记忆，请移除引用。');
      await waitWithTimeout(deps.validateMemory(turn.user.attachments, turn.conversation.id, run.signal), {
        signal: run.signal, timeoutMs: 5000, message: '核对记忆超时，尚未请求模型。',
      });
      run.assertCurrent();
    }
    state.controller = { signal: run.signal, abort: (reason?: unknown) => run.cancel(reason) };
    state.replyOwner = run;
    state.generatingId = run.ref!.conversationId;
    state.activeAssistantId = assistant.id;
    updateComposer();
    emit('reply-started', { assistantId: assistant.id });
    try {
      const profile = profiles.get(run.runId);
      return await replyService.generate({ conversation: repository.get(run.ref)!.conversation, assistant, run,
        profile: profile!, modelRun: modelFor(run), contextWindow: contextWindowFor(profile, state.config), pageTools,
        assertOwner: () => {
          if (disposed || state.replyOwner !== run || state.conversation?.id !== run.ref!.conversationId) {
            throw new DOMException('本轮所属会话已切换或执行已被替换。', 'AbortError');
          }
        },
        favicon: state.activePageSignal?.favIconUrl || '' });
    } finally {
      if (state.replyOwner === run) {
        state.controller = null; state.replyOwner = null; state.generatingId = null; state.activeAssistantId = null;
        emit('reply-ended', { assistantId: assistant.id, selectionUsed: assistant.selectionUsed });
        updateComposer();
      }
    }
  }
  async function attachBackgroundRun({ conversation, user, assistant, activeRun, observe }: { conversation: Conversation; user: Message; assistant: Message; activeRun: BackgroundActiveReply; observe: Observer }): Promise<unknown> {
    if (disposed || typeof observe !== 'function') return null;
    if (runner.active()?.ref?.runId === activeRun?.ref?.runId) return null;
    const run = runner.begin({
      commandId: activeRun.commandId || assistant.id,
      mode: 'chat',
      runId: activeRun.ref.runId,
      startedAt: activeRun.startedAt,
      deadlineAt: activeRun.deadlineAt,
      timeoutMs: Math.max(1000, activeRun.remainingTimeoutMs || ANSWER_TIMEOUT_MS),
    });
    run.bind({ conversation, user, assistant });
    if (activeRun.phase) run.phase(activeRun.phase, activeRun.phaseDetail);
    state.controller = { signal: run.signal, abort: (reason?: unknown) => run.cancel(reason) };
    state.replyOwner = run;
    state.generatingId = run.ref!.conversationId;
    state.activeAssistantId = assistant.id;
    updateComposer();
    emit('reply-started', { assistantId: assistant.id });
    try {
      return await observe({
        conversation,
        assistant,
        run,
        assertOwner: () => {
          if (disposed || state.replyOwner !== run || state.conversation?.id !== run.ref!.conversationId) {
            throw new DOMException('本轮所属会话已切换或执行已被替换。', 'AbortError');
          }
        },
      });
    } finally {
      if (state.replyOwner === run) {
        state.controller = null; state.replyOwner = null; state.generatingId = null; state.activeAssistantId = null;
        emit('reply-ended', { assistantId: assistant.id, selectionUsed: assistant.selectionUsed });
        updateComposer();
        processQueue();
      }
    }
  }
  async function processQueue() {
    conversationQueue.process();
  }
  function recordSend(fingerprint: string, queuedId = '') {
    state.lastSentFingerprint = fingerprint;
    state.lastSentAt = Date.now();
    state.lastQueuedSendId = queuedId;
  }
  async function sendMessage(text = draft.value, options: SubmissionOptions = {}): Promise<boolean | void> {
    if (disposed) return;
    const deliveryId = options.commandId || options.id;
    if (deliveryId && (runner.hasCommand(deliveryId) || (!options.fromQueue && conversationQueue.hasCommand(deliveryId)))) return true;
    const submittedConversation = state.conversation;
    const submittedText = plainText(text).trim();
    let command: Command | null = null, commandRequest: CommandRequest | null = null, commandResult: CommandResult | null = null, commandProfile: RequestProfile | null | undefined = null;
    let restoredCommand: StoredDraftCommand | null;
    try { restoredCommand = rewoundCommandForDraft(state, submittedText, options); }
    catch (error) { toast((error as Error).message, 'error'); return; }
    const requestedCommand = options.pageCommand || restoredCommand?.pageCommand;
    const modelId = options.modelId ?? state.selectedModelId;
    const effort = options.effort ?? state.selectedEffort;
    const imageCommand = !requestedCommand && directImageForMessage({ content: submittedText });
    let imageProfile: RequestProfile | null | undefined;
    if (imageCommand) {
      try {
        if (options.agentTask ?? agentSlot?.isMode()) throw new Error('请先退出页面操作，再使用聊天生图。');
        imageProfile = structuredClone(profileFor(modelId, effort, { allowDefaultModel: true }));
        assertImageCommand(imageCommand, options.fromQueue ? options.attachments || [] : state.attachments, imageProfile);
        if(options.queuedImageId && options.queuedImageId!==imageProfile?.imageProfile?.model)
          throw new Error('生图模型已变化，请撤回排队项并核对服务商。');
      } catch (error) {
        toast((error as Error).message, 'error');
        return;
      }
    }
    if (requestedCommand) {
      try {
        command = Object.hasOwn(pageCommands, requestedCommand.kind) ? pageCommands[requestedCommand.kind]! : null;
        if (!command) throw new Error('这个页面命令尚不可用，请重新打开侧栏。');
        commandRequest = command.capture(requestedCommand);
        commandProfile = structuredClone(profileFor(modelId, effort));
        command.validateSubmission?.(commandRequest, { restored: Boolean(restoredCommand),
          attachments: options.fromQueue ? options.attachments || [] : state.attachments,
          profile: commandProfile });
      } catch (error) { toast((error as Error).message, 'error'); return; }
      if (state.disablePageContext && !commandRequest.explicitTarget && !commandRequest.rejectionReason
        && (!restoredCommand || command.needsRead({ attachments: state.attachments }))) {
        toast('请先选中原视频页面并开启页面读取，再使用视频笔记。'); return;
      }
      if (agentSlot?.isBusy()) {
        toast('请等待当前任务完成或停止后，再整理视频笔记。'); return;
      }
    }
    // Menu commands preserve concurrent drafts; a restored command belongs to
    // the question being edited and consumes that draft through the same run.
    const preserveDraft = Boolean((command && !restoredCommand && !options.fromComposerVideoMode) || options.preserveComposerDraft === true);
    let content = command?.promptFor?.(submittedText, commandRequest!) || command?.prompt || submittedText;
    const displayContent = options.displayContent || (command ? submittedText || command.label : content);
    const requestSource = command || options.requirePage ? null : normalizeDraftSource(options.fromQueue || Object.hasOwn(options, 'requestSource')
      ? options.requestSource : state.draftSource);
    const independent = requestSource?.scope === 'independent';
    const directModelRequest = !command && !options.requirePage && (independent || (options.directModelRequest ?? (state.directModelRequest === content)));
    const agentTask = !command && !independent && Boolean(options.agentTask ?? agentSlot?.isMode());
    const fundMode = !agentTask && !command && !imageCommand && Boolean(options.fundMode ?? state.fundMode);
    const fundSkillId = fundMode ? String(options.fundSkillId ?? state.fundSkillId ?? '').trim() : '';
    let attachments = preserveDraft
      ? []
      : structuredClone(
        options.fromQueue
          ? options.attachments || []
          : effectiveTurnAttachments(state.attachments, state.conversationSkill, {
            allowConversationSkill: !command && !imageCommand && !agentTask && !fundMode,
          }),
      );
    let plugin: PluginSnapshot | undefined;
    if (options.plugin !== undefined) {
      try {
        if (agentTask || command || imageCommand || fundMode || attachments.some(item => item.type === 'video-transcript')) {
          throw new Error('请先退出插件工作台，再使用其他专属模式。');
        }
        plugin = pluginSnapshot(options.plugin);
        if (plugin.compatibility?.multiTabCompare !== true && attachments.some(isTurnScopedTabReference)) {
          throw new Error('该工作台未启用多标签引用，请退出工作台或移除标签页资料。');
        }
        if (attachments.some(item => item.type === 'skill') && plugin.compatibility?.skills !== true) {
          throw new Error('当前工作台未声明支持 Skill，请先退出工作台或移除本轮 Skill。');
        }
      } catch (error) { toast((error as Error).message, 'error'); return; }
    }
    const pluginFields = plugin ? { pluginId: plugin.id, pluginData: { [plugin.id]: plugin } } : {};
    const hasMemory = attachments.some(item => item.type === 'document' && item.memoryRef);
    if (hasMemory && (command || imageCommand || agentTask || plugin)) {
      toast('记忆仅适用于普通问答，请移除引用后再切换任务。', 'error');
      return;
    }
    const capturedSelection = command || independent || imageCommand ? null
      : Object.hasOwn(options, 'selection') ? options.selection : options.fromQueue ? options.selection : (state.pageSelection || state.webpageSelection || null);
    const selection = capturedSelection ? structuredClone(capturedSelection) : null;
    const capturedDraft = captureComposerDraft(state, capturedSelection, options, preserveDraft);
    const consumeDraft = () => {
      if (consumeComposerDraft(state, capturedDraft, options.onDraftConsumed)) renderPageSelection();
      if (fundMode && capturedDraft) options.onFundConsumed?.();
    };
    const pageContextEnabled = !command && !imageCommand && !agentTask && (options.pageContextEnabled ?? !state.disablePageContext) && !directModelRequest;
    if (options.requirePage && !pageContextEnabled) { toast('请先开启“基于当前页”。'); return; }
    let readingPolicy = (!independent && options.readingPolicy && structuredClone(options.readingPolicy)) || readingPolicyForTurn({ question: submittedText, pageContextEnabled,
      directModelRequest, selection, attachments, mode: agentTask ? 'agent' : 'chat', pageTitle: state.activePageSignal?.title });
    const readingOptions = readingOptionsAtSubmission(state, options, pageContextEnabled && readingPolicy.scope !== 'none');
    const readingHistory = options.fromQueue && options.readingHistory
      ? captureReadingHistory(options.readingHistory) : captureReadingHistory(state.conversation?.messages);
    const researchEnabled = false; // Legacy field; new turns use the versioned reading policy.
    const replaceActiveReply = !preserveDraft && !options.fromQueue && options.replaceActiveReply === true;

    if (!content && !attachments.length && !selection?.text) return;
    if (!state.ready || state.preparingAttachments) return;
    const submittedProfile = imageProfile || commandProfile || profileFor(modelId, effort);
    if (!command && !imageCommand && !submittedProfile) { requireModel(); return; }
    const submittedDestination = destination(submittedProfile, Boolean(imageCommand));
    if (options.queuedDestination && options.queuedDestination !== submittedDestination) {
      toast('排队期间模型服务已变化，请撤回后重新选择。', 'error');
      return;
    }
    try {
      assertImageAttachmentsAvailable(attachments);
      selectedSkill(attachments, { agentTask });
      selectedVideoTranscript(attachments, { agentTask });
    }
    catch (error) { toast((error as Error).message, 'error'); return; }
    // Capture the target at the click/queue event, before configuration or storage awaits.
    const needTarget = agentTask || pageContextEnabled || Boolean(extractWebSelection(selection)?.url);
    const pageTargetPromise = command || independent || imageCommand || !needTarget ? Promise.resolve(null) : options.pageTargetPromise || capturePageTarget({
      queryActiveTab: () => browser.queryActiveTab(),
      sendMessage: message => browser.sendMessage(message),
      bindDocument: agentTask || (pageContextEnabled && readingPolicy.scope !== 'none'),
    });
    // A queued snapshot can fail before its turn; retain that failure without an unhandled rejection.
    pageTargetPromise.catch(() => {});


    if (agentSlot?.isBusy()) {
      toast('浏览器任务仍在运行，请先停止或接管后再发送。', 'error');
      return;
    }

    const inputContext = {
      pageSource: pageContextEnabled ? pageSourceFor(state.activePageSignal) : null,
      pageContextEnabled, researchEnabled, readingPolicy, readingOptions, agentTask, selection, attachments,
      fundMode, fundSkillId, pageCommand: commandRequest, requestSource, ...pluginFields,
    };
    const fingerprint = sendFingerprint({ text: submittedText, ...inputContext, modelId, effort });
    // Preflight can outlast the click guard, and an edited draft can enter the queue meanwhile.
    if (!options.fromQueue && !replaceActiveReply && preparingResend
      && preparingResend.owner === state.submissionOwner && preparingResend.conversation === state.conversation
      && preparingResend.fingerprint === fingerprint) return;
    const stoppedReply = !command && !options.fromQueue && !replaceActiveReply && !state.isSubmitting && !state.generatingId && !state.compressing
      ? stoppedReplyForPrompt(state.conversation?.messages, submittedText, inputContext) : null;
    if (stoppedReply) {
      await retryReply(stoppedReply.id, { commandId: deliveryId, prepareFund: options.prepareFund,
        resend: { fingerprint, consume() {
          consumeDraft();
          renderAttachments();
          resizeInput();
        } },
      });
      return;
    }

    if (!options.fromQueue && !replaceActiveReply && isDuplicateSend({
      fingerprint,
      lastFingerprint: state.lastSentFingerprint,
      lastSentAt: state.lastSentAt,
    }) && conversationQueue.ownsLastClick()) return;

    // A replacement owns a fresh submission lifecycle. Discard stale queued prompts
    // and invalidate the previous sender before starting this replacement.
    if (replaceActiveReply) {
      const clearReplacedPrompts = submittedConversation && conversationQueue.prepareClear(submittedConversation.id);
      stopActiveReply();
      clearReplacedPrompts?.();
      state.submissionOwner = null;
      state.isSubmitting = false;
      state.sendInFlight = false;
      renderQueueBar();
    }

    if (state.generatingId || state.isSubmitting || state.compressing) {
      const queueItem: QueueItem = {
        queuedDestination: submittedDestination,
        ...(imageCommand?{queuedImageId:imageProfile?.imageProfile?.model}:{}),
        id: makeId(),
        commandId: deliveryId || makeId(),
        modelId, effort,
        conversationId: state.conversation?.id || null,
        submissionOwner: state.conversation ? null : state.submissionOwner,
        content: command ? submittedText : content,
        displayContent,
        ...(command ? {
          pageCommand: structuredClone(commandRequest!),
          fromComposerVideoMode: Boolean(options.fromComposerVideoMode),
        } : {}),
        attachments,
        selection,
        requestSource,
        directModelRequest,
        pageContextEnabled,
        requirePage: options.requirePage === true,
        researchEnabled,
        readingPolicy,
        readingOptions,
        readingHistory,
        agentTask,
        fundMode,
        fundSkillId,
        ...(plugin ? { plugin } : {}),
        ...(fundMode && options.prepareFund ? { prepareFund: options.prepareFund } : {}),
        pageTargetPromise,
        preserveComposerDraft: options.preserveComposerDraft === true,
        deep: options.deep === true,
        createdAt: now(),
      };
      conversationQueue.enqueue(queueItem);
      recordSend(fingerprint, queueItem.id);
      consumeDraft();
      resizeInput();
      renderAttachments();
      renderPageSelection();
      updateComposer();
      renderQueueBar();
      return;
    }

    const submissionOwner = runner.begin({ commandId: deliveryId || makeId(), mode: agentTask ? 'agent' : 'chat',
      ...(command ? { timeoutMs: command.executionTimeoutMs } : imageCommand ? { timeoutMs: IMAGE_TURN_TIMEOUT_MS } : fundMode ? { timeoutMs: FUND_TURN_TIMEOUT_MS } : {}) });
    if (['completed', 'failed', 'cancelled'].includes(submissionOwner.status)) return true;
    const submissionController = { signal: submissionOwner.signal, abort: (reason?: unknown) => submissionOwner.cancel(reason) };
    state.submissionController = submissionController;
    state.submissionOwner = submissionOwner;
    if (command || (!agentTask && pageContextEnabled && readingPolicy.scope !== 'none')) pagePreparations.add(submissionOwner);
    // Dispatch is not a new click. Keep a later queued click guarded while
    // this older item is running, even if review changed their positions.
    if (!options.fromQueue || !state.lastQueuedSendId || state.lastQueuedSendId === options.id) {
      recordSend(fingerprint);
    }
    const releaseSendLocks = () => {
      state.sendInFlight = false;
      if (!state.lastQueuedSendId) state.lastSentFingerprint = '';
    };
    state.sendInFlight = true;
    state.isSubmitting = true;
    let earlyConversation: Conversation | null | undefined = null;
    let earlyUserMessage: Message | null = null;
    let earlyAssistantMessage: Message | null = null;
    const attachedAutoVisualIds = new Set<string>();
    const ownsConversation = () => {
      if (submittedConversation && state.conversation !== submittedConversation) return false;
      if (earlyConversation) return state.conversation?.id === earlyConversation.id;
      return state.conversation === submittedConversation;
    };
    const assertSubmission = () => {
      submissionOwner.assertCurrent();
      if (disposed || state.submissionOwner !== submissionOwner || !ownsConversation()) {
        throw new DOMException('本次发送已取消', 'AbortError');
      }
    };
    const waitForPreparation = <T>(pending: Awaitable<T>, message?: string, timeoutMs?: number) => waitWithTimeout(pending, {
      signal: submissionController.signal, message, ...(timeoutMs ? { timeoutMs } : {}),
    });
    const restoreDraft = (restoreOptions: { restoreSelection?: boolean } = {}) => {
      const { restoreSelection = true } = restoreOptions;
      if (earlyConversation && earlyUserMessage && earlyAssistantMessage) {
        earlyConversation.messages = earlyConversation.messages.filter(
          (message) => message.id !== earlyUserMessage!.id && message.id !== earlyAssistantMessage!.id,
        );
        renderConversation();
      }
      if (preserveDraft) { updateComposer(); return; }
      const hasNewDraft = Boolean(draft.value.trim());
      const videoDraft = options.fromComposerVideoMode && capturedDraft;
      if (videoDraft && (hasNewDraft || videoDraft.revision !== (state.draftRevision ?? 0)
        || (videoDraft.conversation && videoDraft.conversation !== state.conversation))) return;
      const restoredText = videoDraft ? videoDraft.value : command ? submittedText || command.label : content;
      draft.value = hasNewDraft ? draft.value + '\n\n' + restoredText : restoredText;
      // Do not transfer a failed submission's scope onto text drafted later.
      if (!hasNewDraft) {
        state.draftSource = normalizeDraftSource(requestSource);
        state.rewoundCommand = restoredCommand ? structuredClone(restoredCommand) : null;
        if (fundMode) options.onFundRestored?.();
      }
      state.draft = draft.value;
      const persistentSkillId = state.conversationSkill?.id ? `skill:${state.conversationSkill.id}` : '';
      state.attachments = [...state.attachments, ...attachments.filter(item =>
        !isAutoVisualAttachment(item)
        && !(persistentSkillId && item.type === 'skill' && item.id === persistentSkillId)
        && !state.attachments.some(existing => existing.id === item.id))];
      if (restoreSelection && selection) {
        const selectionWeb = extractWebSelection(selection);
        if (selectionWeb && state.suppressedWebSelection && pageSelectionMatches(selectionWeb, state.suppressedWebSelection)) {
          state.suppressedWebSelection = null;
        } else if (selectionWeb) {
          state.suppressedWebSelection = null;
        }
        if (selection.source === 'conversation') {
          if (!state.pageSelection || state.pageSelection.source !== 'conversation') {
            setPageSelection(selection, { restored: true });
          }
        } else if (!state.pageSelection) {
          setPageSelection(selection, { restored: true });
        } else if (state.pageSelection.source === 'conversation' && !state.webpageSelection) {
          state.webpageSelection = selection;
          emit('selection', { restored: true });
        }
      }
      renderAttachments();
      resizeInput();
      updateComposer();
      options.onDraftRestored?.();
    };
    consumeDraft();
    resizeInput();
    renderAttachments();
    updateComposer();

    try {
      if (hasMemory) {
        if (!deps.validateMemory) throw new Error('当前环境无法核对记忆，请移除引用。');
        await waitForPreparation(deps.validateMemory(attachments, submittedConversation?.id, submissionController.signal), '核对记忆超时，请重试。', 5000);
        assertSubmission();
      }
      if (fundMode && options.prepareFund) {
        assertSubmission();
        await waitForPreparation(options.prepareFund(submissionController.signal), '读取基金配置超时，请重试。', 9000);
        assertSubmission();
        if (pageContextEnabled && state.disablePageContext) throw new Error('页面读取已关闭，请确认后重新发送。');
      }
      const intendedTab = command
        ? (commandRequest!.rejectionReason || commandRequest!.explicitTarget || commandRequest!.target?.documentId)
          ? (commandRequest!.target || null)
          : await waitForPreparation(capturePageTarget({
            queryActiveTab: async () => ({ ...commandRequest!.target, id: commandRequest!.target!.tabId }),
            sendMessage: message => browser.sendMessage(message), signal: submissionController.signal,
          }), '确认原视频页面超时，请重试。')
        : pageContextEnabled || agentTask ? await waitForPreparation(pageTargetPromise, '获取当前页面超时，请重试。') : null;
      assertSubmission();
      if (command) commandRequest = command.capture({ ...commandRequest, ...(intendedTab ? { target: intendedTab } : {}) });
      earlyConversation = await waitForPreparation(ensureConversation(submissionController.signal), '准备会话超时，输入已保留，请重试。');
      assertSubmission();
      // Queueing is also possible while the first conversation is being created.
      // Bind only prompts captured by this submission; never adopt another queue.
      if (earlyConversation) {
        conversationQueue.settleCreation(submissionOwner, earlyConversation.id);
      }
      const turnAttachments = boundTurnAttachments(attachments);
      if (earlyConversation && content && !agentTask) {
        earlyUserMessage = {
          ...pluginFields,
          id: makeId(),
          role: 'user',
          content: messageWithSelection(content, selection),
          displayContent,
          ...(command ? { pageCommand: structuredClone(commandRequest!) } : {}),
          ...(fundMode ? { fundMode: true, ...(fundSkillId ? { fundSkillId } : {}) } : {}),
          pageContextEnabled: pageContextEnabled && readingPolicy.scope !== 'none',
          researchEnabled,
          readingPolicy,
          readingOptions,
          ...(requestSource ? { requestSource } : {}),
          agentTask,
          pageSource: pageContextEnabled && readingPolicy.scope !== 'none' && intendedTab?.url ? { ...pageSourceFor({ ...intendedTab, tabId: intendedTab.id }) as PageSource, unavailable: true } : null,
          selection: selection || null,
          status: 'complete',
          createdAt: now(),
          ...(turnAttachments.length ? { attachments: turnAttachments } : {}),
          optimistic: true,
        };
        earlyAssistantMessage = {
          ...(plugin ? { pluginId: plugin.id } : {}),
          id: makeId(),
          role: 'assistant',
          content: '',
          status: 'streaming',
          createdAt: now(),
          model: modelId ?? activeChatProfile()?.id ?? '',
          modelId: modelId ?? activeChatProfile()?.id ?? '',
          reasoningEffort: effort,
          optimistic: true,
          ...(fundMode ? { fundMode: true, ...(fundSkillId ? { fundSkillId } : {}) } : {}),
          ...command?.assistantFields,
        };
        earlyConversation.messages.push(earlyUserMessage, earlyAssistantMessage);
        submissionOwner.bind({ conversation: earlyConversation, user: earlyUserMessage, assistant: earlyAssistantMessage });
        if (!earlyConversation.title || earlyConversation.title === '新对话') {
          earlyConversation.title = conversationTitle(command ? displayContent : content, attachments);
        }
        renderConversation({ scroll: true });
        setAssistantPhase(earlyAssistantMessage, 'preparing');
        // Do not persist the optimistic streaming bubble; storage normalization
        // would turn it into a stopped message before the request starts.
      }
      if (command) {
        setAssistantPhase(earlyAssistantMessage, 'reading');
        commandResult = await waitForPreparation(command.prepare(commandRequest!, {
          attachments,
          run: submissionOwner, allowPageRead: () => !state.disablePageContext, profile: commandProfile,
          getModelRun: commandModel(submissionOwner, commandProfile, assertSubmission),
        }), command.preparationMessage?.(commandRequest!) || '读取视频字幕超时，请重试。',
          command.preparationTimeoutFor?.(commandRequest!) ?? command.preparationTimeoutMs ?? 21000);
        assertSubmission();
        commandRequest = commandResult.request;
        attachments = structuredClone(commandResult.attachments);
        const accepted = repository.get(submissionOwner.ref);
        if (accepted) { accepted.user.pageCommand = structuredClone(commandRequest); accepted.user.attachments = structuredClone(attachments); }
        pagePreparations.delete(submissionOwner);
      }
      if (!commandResult?.reply) {
        const configured = await waitForPreparation(ensureConfigured(submissionController.signal), '读取模型配置超时，请重试。');
        assertSubmission();
        if (!configured) {
          if (command) throw new Error('字幕已读取，请在设置中添加模型后重试。');
          restoreDraft();
          return;
        }
        const available = imageProfile || profileFor(modelId, effort);
        if (available && !command && destination(available, Boolean(imageCommand)) !== submittedDestination) {
          restoreDraft();
          toast('准备期间模型服务已变更，请重新核对。', 'error');
          return;
        }
        if (!available || (command && !commandProfile)) {
          if (command) throw new Error('字幕已保留，请为当前对话选择模型后重试。');
          restoreDraft();
          requireModel();
          return;
        }
        profiles.set(submissionOwner.runId, structuredClone(command ? commandProfile! : available));
      }
      assertSubmission();
      const webSelection = selection?.source === 'conversation' ? (selection.webpageSelection || null) : selection;
      const savedSelectedImages = !agentTask ? retainedSelectionVisuals(webSelection, attachments) : [];
      if (!agentTask && webSelection?.visuals?.length && (!pageContextEnabled || readingPolicy.scope === 'none')) {
        throw new Error('选区包含图片，请开启“基于当前页”后重新发送。');
      }
      if (!agentTask && webSelection?.visuals?.length && !profiles.get(submissionOwner.runId)?.supportsVision) {
        throw new Error('选区包含图片，请选择支持视觉的模型后重新发送。');
      }
      if (!agentTask && webSelection?.visuals?.length) assertPageTarget(webSelection, intendedTab || {});
      if (agentTask) {
        if (!content) { restoreDraft(); toast('请描述要根据图片完成的页面操作。', 'error'); return; }
        const target = { ...intendedTab, ...requireBoundPageTarget(intendedTab) };
        const referenceImages = normalizeAgentReferenceImages(attachments as ReferenceImageInput[]);
        const profile = profiles.get(submissionOwner.runId);
        assertAgentVision(referenceImages, profile);
        assertAgentReferenceTarget(referenceImages, target);
        const conversation = await waitForPreparation(ensureConversation(submissionController.signal));
        assertSubmission();
        if (!conversation) {
          restoreDraft();
          return;
        }
        const userMessage: Message = {
          id: makeId(),
          role: 'user',
          content,
          displayContent,
          // If the panel disappears during the required write, a later reload
          // must not show this as a task that was successfully launched.
          optimistic: true,
          status: 'stopped',
          errorMessage: '页面操作尚未启动。',
          createdAt: now(),
          agentTask: true,
          readingPolicy,
          pageContextEnabled: false,
          pageSource: pageSourceFor(target),
          ...(referenceImages.length ? { attachments: referenceImages, includeVisual: true } : {}),
        };
        const previousTitle = conversation.title;
        conversation.messages.push(userMessage);
        earlyUserMessage = userMessage;
        if (conversation.messages.length === 1) conversation.title = truncateText(content, 34) || '浏览器任务';
        const proposedTitle = conversation.title;
        const withdraw = () => {
          const index = conversation.messages.indexOf(userMessage);
          if (index < 0) return;
          conversation.messages.splice(index, 1);
          if (!conversation.messages.length && conversation.title === proposedTitle) conversation.title = previousTitle;
          earlyUserMessage = null;
          if (ownsConversation()) renderConversation();
        };
        state.pendingPage = null;
        renderConversation({ scroll: true });
        try {
          assertSubmission();
          const saved = await waitForPreparation(saveCurrent({ required: true, conversation, pendingAgentId: userMessage.id }),
            '保存消息超时，任务未启动，请核对原会话的保存状态。');
          if (saved === null) throw new Error('提问未保存，页面操作未启动。');
        } catch (error) {
          const name = (error as Error)?.name;
          if (name !== 'TimeoutError' && name !== 'AbortError') {
            withdraw();
          } else if (conversation.messages.includes(userMessage)) {
            delete userMessage.optimistic;
            userMessage.status = name === 'TimeoutError' ? 'error' : 'stopped';
            userMessage.errorMessage = '页面操作未启动，请核对原会话的保存状态。';
            if (ownsConversation()) renderConversation();
            // Timing out only stops the wait. An absent record does not rule
            // out a late write, so only a positive read can resolve it.
            if (name === 'TimeoutError' && deps.readSavedConversation && !submissionController.signal.aborted) {
              const stored = await waitForPreparation(Promise.resolve().then(() => deps.readSavedConversation!(conversation.id)),
                '核对会话保存状态超时。', 1500).catch(() => null);
              if (stored?.id === conversation.id && stored.storageGeneration === conversation.storageGeneration
                && stored.messages.some(item => item.id === userMessage.id && item.role === 'user' && item.agentTask)
                && state.submissionOwner === submissionOwner && !submissionController.signal.aborted
                && conversation.messages.includes(userMessage)) {
                userMessage.status = 'stopped';
                userMessage.errorMessage = '提问已保存，页面操作未启动。';
                if (ownsConversation()) renderConversation();
                throw new Error(userMessage.errorMessage);
              }
            }
          }
          throw error;
        }
        delete userMessage.optimistic;
        assertSubmission();
        if (!conversation.messages.includes(userMessage)) throw new Error('页面操作提问已撤回，任务未启动。');
        userMessage.status = 'complete';
        delete userMessage.errorMessage;
        const started = await agentSlot!.start(content, { target, referenceImages, profile });
        assertSubmission();
        if (started) {
          updateComposer();
          return true;
        }
        const userIndex = conversation.messages.findIndex(message => message.id === userMessage.id);
        const hasTaskReply = userIndex >= 0 && conversation.messages.slice(userIndex + 1).some(message => message.agent);
        if (!hasTaskReply) {
          withdraw();
          restoreDraft();
        }
        renderConversation();
        scheduleSave();
        return hasTaskReply;
      }
      if (webSelection?.url && !savedSelectedImages.length && webSelection.captureSource !== 'context-menu') {
        try {
          const tab = await waitForPreparation(pageTargetPromise, '获取选区页面超时，请重试。');
          if (tab?.id && /^https?:/i.test(tab.url || '')) {
            const result = await waitForPreparation(browser.sendMessage<{ selection?: PageSelection }>({ type: 'GET_PAGE_SELECTION', tabId: tab.id,
              expectedUrl: tab.url, ...(tab.documentId ? { documentId: tab.documentId } : {}) }), '核对网页选区超时，请重试。');
            assertSubmission();
            const liveText = String(result?.selection?.text || '');
            if (liveText && (liveText !== webSelection.text || (webSelection.visuals?.length && !pageSelectionMatches(webSelection, result.selection)))) {
              state.suppressedWebSelection = null;
              if (selection!.source === 'conversation') {
                (selection as ConversationSelection).webpageSelection = result.selection;
                state.webpageSelection = result.selection;
                setPageSelection({ ...selection as ConversationSelection, webpageSelection: result.selection });
              } else {
                setPageSelection(result.selection!);
              }
              toast('网页选区已变化，请确认后重新发送。');
              restoreDraft({ restoreSelection: false });
              return;
            }
            if (!liveText) {
              state.suppressedWebSelection = null;
              if (selection!.source === 'conversation') {
                delete (selection as ConversationSelection).webpageSelection;
                state.webpageSelection = null;
                setPageSelection(selection);
              } else {
                setPageSelection(null);
              }
              toast('网页中的选中文字已取消。');
              restoreDraft({ restoreSelection: false });
              return;
            }
          }
        } catch (error) {
          if ((error as Error).name === 'AbortError' || (error as Error).name === 'TimeoutError') throw error;
          if (webSelection?.visuals?.length) throw error;
          // Privileged pages may block script execution; keep the captured text.
        }
      }
      if (!preserveDraft && (!pageContextEnabled || readingPolicy.scope === 'none')) state.pendingPage = null;
      let requestPage: PageContext | null = null;
      let allowDeepReading = readingOptions.mode !== 'basic';
      if (pageContextEnabled && readingPolicy.scope !== 'none') {
        const target = intendedTab;
        assertSubmission();
        if (target?.id && isReadablePageUrl(target.url)) {
          if (webSelection?.url && normalizePageUrl(webSelection.url) !== normalizePageUrl(target.url)) throw new Error('选中文字来自另一页面，请重新选择后发送。');
          const repositoryScope = readingPolicy.reason !== 'explicit-local';
          const repositoryTools = repositoryScope && usesRepositoryTools(target.url, submissionOwner);
          const repositoryQuestion = repositoryScope && Boolean(parseRepositoryUrl(target.url) && /源码|代码仓库|仓库结构|source code|repository/i.test(content));
          const repository = repositoryQuestion && !repositoryTools;
          allowDeepReading &&= !repositoryQuestion;
          setAssistantPhase(earlyAssistantMessage, 'reading');
          if (repositoryQuestion || repositoryTools) readingPolicy = { ...readingPolicy, scope: 'page' };
          requestPage = await preparePageReading(content, {
            target, readingPolicy, signal: submissionController.signal,
            readPage: ({ target: readTarget, signal, timeoutMs }) => readCurrentPageForRequest(content, {
              target: readTarget, repository, deep: !deps.enhancePageReading && options.deep === true, signal, timeoutMs,
            }),
            sendMessage: message => browser.sendMessage(message),
            onPhase: phase => { if (!submissionController.signal.aborted) setAssistantPhase(earlyAssistantMessage, phase); },
          });
          assertSubmission();
          if (!requestPage || normalizePageUrl(requestPage.url) !== normalizePageUrl(target.url)) throw new Error('未能读取本轮页面，请重试或关闭页面开关后发送。');
          if (deps.enhancePageReading && !repositoryQuestion) {
            const supplementalTarget = { ...target, documentId: requestPage.documentId || target.documentId };
            requestPage = await waitForPreparation(deps.enhancePageReading(content, {
              page: requestPage, target: supplementalTarget,
              cacheScope: { conversationId: earlyConversation?.id },
              ...readingOptions, history: readingHistory, modelRun: modelFor(submissionOwner),
              signal: submissionController.signal,
              onPhase: phase => { assertSubmission(); setAssistantPhase(earlyAssistantMessage, phase); },
            }), '补充页面资料超时，请重试。', 25000);
            assertSubmission();
            assertPageTarget(supplementalTarget, requestPage);
          }
          readingPolicy = requestPage.readingPolicy || readingPolicy;
          state.pendingPage = requestPage;
        } else if (options.requirePage || readingPolicy.requireCurrentPage) {
          throw new Error('当前页面没有可读取的正文，请切换到网页后重试。');
        }
      }
      const visualPage = requestPage;
      const pageTools = planPageTools(requestPage, submissionOwner, allowDeepReading);
      if (webSelection?.visuals?.length && !savedSelectedImages.length) {
        setAssistantPhase(earlyAssistantMessage, 'reading');
        const selectedImages = await captureSelectionVisuals({ selection: webSelection,
          target: requestPage || intendedTab, profile: profiles.get(submissionOwner.runId), attachments,
          sendMessage: message => browser.sendMessage(message), signal: submissionController.signal });
        assertSubmission();
        attachments = [...attachments, ...selectedImages];
        // Keep accepted pixels on this turn even if later storage preparation
        // fails or is stopped; retry must not recapture a changed page image.
        const preparedTurn = repository.get(submissionOwner.ref);
        if (preparedTurn) {
          preparedTurn.user.attachments = structuredClone(attachments);
          preparedTurn.user.includeVisual = true;
        }
        if (webSelection.visualsTruncated) toast(`选区共有 ${webSelection.visualCount} 张图片，本轮读取前 ${webSelection.visuals.length} 张。`);
      }
      const mentionsVisual = needsAutoVisual(content, visualPage);
      if (mentionsVisual && content && visualPage && !attachments.some((attachment) => attachment.type === 'image')) {
        const automatic = await prepareAutoVisual(content, visualPage, submissionOwner, pageTools);
        assertSubmission();
        if (automatic.length) {
          for (const item of automatic) {
            if (isAutoVisualAttachment(item) && item.id) attachedAutoVisualIds.add(item.id);
          }
          attachments = [...attachments, ...automatic];
          const pendingPage = state.pendingPage;
          if (pendingPage) pendingPage.visualCapturedAt = now();
        }
      }
      // Keep the page switch able to cancel turns that can still make a live read.
      if (!pageTools) pagePreparations.delete(submissionOwner);
      // Capture before ensureConversation(): creating a new conversation clears pendingPage.
      const pendingPage = state.pendingPage;
      const conversation = await waitForPreparation(ensureConversation(submissionController.signal));
      assertSubmission();
      if (!conversation) {
        restoreDraft();
        return;
      }
      const firstMessage = conversation.messages.length === 0;
      const alreadyDisplayed = Boolean(earlyUserMessage);
      if (requestPage) conversation.pageContext = requestPage;
      if (!preserveDraft) state.pendingPage = null;
      renderContextChip();
      setAssistantPhase(earlyAssistantMessage, 'saving');
      const storage = await waitForPreparation(getDirectoryInfo(), '获取保存位置超时，请重试。');
      assertSubmission();
      if (storage.granted && !conversation.storage) conversation.storage = 'temporary';
      if (conversation.storage !== 'local' && storage.granted) {
        const promoted = await waitForPreparation(promoteTemporaryConversation(conversation, { signal: submissionController.signal }),
          '保存会话超时，尚未请求模型，请重试。');
        assertSubmission();
        Object.assign(conversation, promoted);
        earlyUserMessage = conversation.messages.find(message => message.id === earlyUserMessage?.id) || null;
        earlyAssistantMessage = conversation.messages.find(message => message.id === earlyAssistantMessage?.id) || null;
        state.storageInfo = storage;
      }
      const selectionForMessage = selection || null;
      const messageText = messageWithSelection(content, selectionForMessage);
      const turnSource = pageSourceFor(requestPage);
      const includeVisual = attachments.some((attachment) => attachment.type === 'image')
        && (webSelection?.visuals?.length || attachedAutoVisualIds.size
          ? profiles.get(submissionOwner.runId)?.supportsVision === true : hasVision());
      if (earlyAssistantMessage) earlyAssistantMessage.selectionUsed = selectionForMessage;
      if (earlyUserMessage && conversation.messages.includes(earlyUserMessage)) {
        earlyUserMessage.pageSource = turnSource;
        earlyUserMessage.pageContextEnabled = pageContextEnabled && Boolean(requestPage);
        earlyUserMessage.researchEnabled = researchEnabled;
        earlyUserMessage.readingPolicy = readingPolicy;
        earlyUserMessage.readingOptions = readingOptions;
        if (requestSource) earlyUserMessage.requestSource = requestSource;
        earlyUserMessage.content = messageText;
        earlyUserMessage.displayContent = displayContent;
        if (command) earlyUserMessage.pageCommand = structuredClone(commandRequest!);
        earlyUserMessage.selection = selectionForMessage;
        earlyUserMessage.includeVisual = includeVisual;
        earlyUserMessage.attachments = boundTurnAttachments(attachments);
      } else {
        const finalAttachments = boundTurnAttachments(attachments);
        earlyUserMessage = {
            ...pluginFields,
            id: makeId(),
            role: 'user',
            content: messageText,
            pageSource: turnSource,
            pageContextEnabled: pageContextEnabled && Boolean(requestPage),
            researchEnabled,
            readingPolicy,
            readingOptions,
            ...(requestSource ? { requestSource } : {}),
            agentTask,
            displayContent,
            ...(command ? { pageCommand: structuredClone(commandRequest!) } : {}),
            ...(fundMode ? { fundMode: true, ...(fundSkillId ? { fundSkillId } : {}) } : {}),
            selection: selectionForMessage,
            status: 'complete',
            createdAt: now(),
            ...(includeVisual ? { includeVisual: true } : {}),
            ...(finalAttachments.length ? { attachments: finalAttachments } : {}),
          };
        earlyAssistantMessage = { id: makeId(), role: 'assistant', content: '', status: 'streaming', createdAt: now(), model: modelId ?? activeChatProfile()?.id ?? '', modelId: modelId ?? activeChatProfile()?.id ?? '', reasoningEffort: effort, selectionUsed: selectionForMessage, ...(fundMode ? { fundMode: true, ...(fundSkillId ? { fundSkillId } : {}) } : {}) };
        if (plugin) earlyAssistantMessage.pluginId = plugin.id;
        Object.assign(earlyAssistantMessage, command?.assistantFields);
        conversation.messages.push(earlyUserMessage, earlyAssistantMessage);
        submissionOwner.bind({ conversation, user: earlyUserMessage, assistant: earlyAssistantMessage });
      }
      if (firstMessage) conversation.title = conversationTitle(displayContent || command?.label || content || selectionForMessage?.text || '', attachments);
      // The composer already consumed this turn before preparation. It may
      // now contain attachments and a selection for a different question.
      if (earlyUserMessage && earlyAssistantMessage) finalizePendingTurn(conversation, earlyUserMessage.id, earlyAssistantMessage.id);
      publishVisualContext(submissionOwner, earlyUserMessage);
      renderConversation({ scroll: !alreadyDisplayed });
      setAssistantPhase(conversation.messages.at(-1), 'saving');
      await waitForPreparation((submissionOwner.ref ? repository.save(submissionOwner.ref, { required: true }) : saveCurrent({ required: true })), '保存消息超时，尚未请求模型，请重试。');
      assertSubmission();
      if (selectionForMessage) {
        emit('selection-submitted', { selection: structuredClone(selectionForMessage) });
      }
      if (commandResult?.reply) { submissionOwner.complete(commandResult.reply); renderConversation(); }
      else await generateReply(earlyAssistantMessage!, submissionOwner, pageTools);
      return true;
    } catch (error) {
      const cancelled = (error as Error).name === 'AbortError' || submissionController.signal.aborted;
      submissionOwner.fail(cancelled ? new DOMException('请求已取消。', 'AbortError') : error);
      const target = earlyConversation || state.conversation;
      const pending = repository.get(submissionOwner.ref);
      if (pending) {
        if (state.conversation?.id === target!.id) { renderConversation(); scheduleSave(); }
      } else if (!disposed && state.submissionOwner === submissionOwner && ownsConversation() && !earlyUserMessage) {
        restoreDraft();
      }
      if (!cancelled) toast('发送失败：' + ((error as Error).message || '未知错误'), 'error');
      return Boolean(pending || (agentTask && earlyUserMessage && state.conversation?.messages.includes(earlyUserMessage)));
    } finally {
      // A failed or cancelled first creation has no ID to bind. Keep its
      // prompts available for recall without blocking future submissions.
      if (!submittedConversation) conversationQueue.settleCreation(submissionOwner, null);
      releaseRunAutoVisual(earlyUserMessage, submissionOwner.ref, attachedAutoVisualIds);
      pagePreparations.delete(submissionOwner);
      if (!['completed', 'failed', 'cancelled'].includes(submissionOwner.status)) {
        if (agentTask) submissionOwner.complete(); else submissionOwner.cancel();
      }
      disposeModel(submissionOwner);
      if (state.submissionOwner === submissionOwner) {
        state.submissionController = null;
        state.submissionOwner = null;
        state.isSubmitting = false;
        releaseSendLocks();
        updateComposer();
        processQueue();
      }
    }
  }

  function stopActiveReply() {
    runner.cancel();
    const owner = state.replyOwner;
    const controller = state.controller;
    state.submissionController?.abort();
    state.compressionController?.abort();
    owner?.controller?.abort();
    for (const message of state.conversation?.messages || []) {
      if (!message.agent) settleInterruptedReply(message, { aborted: true });
    }
    state.replyOwner = null;
    state.controller = null;
    state.generatingId = null;
    state.activeAssistantId = null;
    controller?.abort();
    return Boolean(owner || controller);
  }

  function cancelPagePreparation() {
    const owner = state.submissionOwner;
    if (!owner || owner.signal.aborted || !pagePreparations.has(owner)) return false;
    stopActiveReply();
    return true;
  }

  function regenerate(assistantId: string, options: { preparationAction?: RetryAction; commandId?: string; prepareFund?: SubmissionOptions['prepareFund'] } = {}) {
    return retryReply(assistantId, options);
  }

  async function retryReply(assistantId: string, { preparationAction, commandId, prepareFund, resend }: {
    preparationAction?: RetryAction; commandId?: string; prepareFund?: SubmissionOptions['prepareFund'];
    resend?: { fingerprint: string; consume(): void };
  } = {}): Promise<void> {
    if (disposed || (commandId && runner.hasCommand(commandId))) return;
    if (agentSlot?.isBusy()) return;
    const conversation = state.conversation;
    if (!conversation?.messages.some((message) => message.id === assistantId && message.role === 'assistant')) return;
    if (conversation.messages.find(message => message.id === assistantId)?.agent) return;
    const retryIndex = conversation.messages.findIndex(message => message.id === assistantId);
    const originalQuestion = conversation.messages.slice(0, retryIndex).findLast(message => message.role === 'user');
    // A branch retains the historical card owner but omits private workbench data.
    // Validate before cancelling a live run, clearing the queue or truncating history.
    if (originalQuestion?.pluginId) {
      try { pluginForMessage(originalQuestion); }
      catch { toast('这条回答缺少有效的工作台快照，已保留原记录。请重新选择工作台并提问。', 'error'); return; }
    }
    const modelId = state.selectedModelId, effort = state.selectedEffort;
    const imageCommand = directImageForMessage(originalQuestion);
    let imageProfile: RequestProfile | null | undefined;
    let command: Command | null = null, commandRequest: CommandRequest | null = null, commandProfile: RequestProfile | null | undefined = null, commandAttachments: Attachment[] = [];
    if (originalQuestion?.pageCommand) {
      try {
        command = Object.hasOwn(pageCommands, originalQuestion.pageCommand.kind) ? pageCommands[originalQuestion.pageCommand.kind]! : null;
        if (!command) throw new Error('本轮页面命令尚不可用，不能改用普通提问重试。');
        // Refuse unknown versions before replacing any existing answer, and
        // capture a private copy before the retry's first asynchronous wait.
        commandProfile = structuredClone(profileFor(modelId, effort));
        const snapshot = command.captureRetry(originalQuestion, { conversationId: conversation.id, preparationAction,
          profile: commandProfile, assistant: conversation.messages[retryIndex] });
        commandRequest = snapshot.request;
        commandAttachments = snapshot.attachments;
        preparationAction = snapshot.preparationAction;
      } catch (error) { toast((error as Error).message, 'error'); return; }
      if ((commandAttachments.length || commandRequest.frameFallback) && !commandProfile) { requireModel(); return; }
    } else if (imageCommand) {
      try {
        imageProfile = structuredClone(profileFor(modelId, effort, { allowDefaultModel: true }));
        assertImageCommand(imageCommand, originalQuestion!.attachments || [], imageProfile);
        const previous=conversation.messages[retryIndex]?.modelId;
        if(previous && previous!==modelId && previous!==imageProfile?.imageProfile?.model)
          throw new Error('原生图模型已变化，请确认后重新发起生图。');
      } catch (error) { toast((error as Error).message, 'error'); return; }
    } else if (!profileFor(modelId, effort)) { requireModel(); return; }
    const retryDestination = destination(imageProfile || commandProfile || profileFor(modelId, effort), Boolean(imageCommand));
    const clearReplacedPrompts = conversationQueue.prepareClear(conversation.id);
    stopActiveReply();
    const fundMode = Boolean(originalQuestion?.fundMode);
    const submissionOwner = runner.begin({ commandId: commandId || makeId(), mode: 'chat',
      ...(command ? { timeoutMs: command.executionTimeoutMs } : imageCommand ? { timeoutMs: IMAGE_TURN_TIMEOUT_MS } : fundMode ? { timeoutMs: FUND_TURN_TIMEOUT_MS } : {}) });
    const submissionController = { signal: submissionOwner.signal, abort: (reason?: unknown) => submissionOwner.cancel(reason) };
    state.submissionOwner = submissionOwner;
    state.submissionController = submissionController;
    state.isSubmitting = true;
    state.sendInFlight = true;
    if (resend) {
      preparingResend = { owner: submissionOwner, conversation, fingerprint: resend.fingerprint };
    }
    renderQueueBar();
    updateComposer();
    const commandNeedsRead = command?.needsRead({ attachments: commandAttachments, preparationAction });
    let commandResult: CommandResult | null = null;
    // Freeze verified evidence before any configuration, browser or storage wait.
    const retainedPage = commandRequest || imageCommand ? null : retryPagePreparation.retainedPageForRetry(conversation, originalQuestion);
    if (commandNeedsRead) pagePreparations.add(submissionOwner);
    if (!commandRequest && !imageCommand && originalQuestion
      && retryPagePreparation.needsPagePreparation(originalQuestion, retainedPage)) pagePreparations.add(submissionOwner);
    const readingHistory = captureReadingHistory(conversation.messages.slice(0, Math.max(0, conversation.messages.indexOf(originalQuestion!))));
    const retryTargetPromise = commandRequest || imageCommand ? Promise.resolve({ target: null, page: null }) : originalQuestion
      ? retryPagePreparation.prepareRetryContext({ ...originalQuestion }, retainedPage, submissionController.signal).then(context => {
        if (context.page) pagePreparations.delete(submissionOwner);
        return context;
      })
      : Promise.reject(new Error('找不到这条回答对应的提问，无法重新生成。'));
    retryTargetPromise.catch(() => {});
    let next: Message | null = null;
    let retryUserMessage: Message | null = null;
    let pageTools: PageReadToolPlan | null = null;
    const attachedAutoVisualIds = new Set<string>();
    const assertCurrent = () => {
      submissionOwner.assertCurrent();
      if (state.submissionOwner !== submissionOwner || state.conversation !== conversation) {
        throw new DOMException('本次重试已取消', 'AbortError');
      }
    };
    // File writes may safely finish in the storage queue after cancellation;
    // their completion must not retain the UI lock or launch a late request.
    const waitForCurrent = <T>(pending: Awaitable<T>): Promise<T> => new Promise((resolve, reject) => {
      const signal = submissionController.signal;
      let settled = false;
      const finish = <V>(callback: (value: V) => void, value: V): void => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', cancel);
        callback(value);
      };
      const cancel = () => finish(reject, new DOMException('本次重试已取消', 'AbortError'));
      signal.addEventListener('abort', cancel, { once: true });
      Promise.resolve(pending).then((value) => finish(resolve, value), (error) => finish(reject, error));
      if (signal.aborted) cancel();
    });
    try {
      const originalAttachments = originalQuestion?.attachments || [];
      if (originalAttachments.some(item => item.type === 'document' && item.memoryRef)) {
        if (!deps.validateMemory) throw new Error('当前环境无法核对记忆，请回退并移除引用。');
        await waitWithTimeout(deps.validateMemory(originalAttachments, conversation.id, submissionController.signal), {
          signal: submissionController.signal, timeoutMs: 5000, message: '核对记忆超时，保留原回答。',
        });
        assertCurrent();
      }
      if (!command) {
        if (fundMode && prepareFund) {
          await waitWithTimeout(prepareFund(submissionController.signal), {
            signal: submissionController.signal, timeoutMs: 9000, message: '读取基金配置超时，请重试。',
          });
          assertCurrent();
        }
        const configured = await waitWithTimeout(ensureConfigured(submissionController.signal), { signal: submissionController.signal, message: '读取模型配置超时，请重试。' });
        assertCurrent();
        if (!configured) return;
        const profile = imageProfile || profileFor(modelId, effort);
        if (!profile) { requireModel(); return; }
        if (destination(profile, Boolean(imageCommand)) !== retryDestination) throw new Error('重试期间模型服务已变化，保留原回答。');
        profiles.set(submissionOwner.runId, structuredClone(profile));
      }
      if (originalAttachments.some(item => item.type === 'document' && item.memoryRef)) {
        await waitWithTimeout(deps.validateMemory!(originalAttachments, conversation.id, submissionController.signal), {
          signal: submissionController.signal, timeoutMs: 5000, message: '核对记忆超时，保留原回答。',
        });
        assertCurrent();
      }
      const messages = conversation.messages;
      const assistant = find(messages, (message) => message.id === assistantId);
      if (!assistant || assistant.role !== 'assistant') return;
      const replacement: Message = { id: makeId(), role: 'assistant', content: '', status: 'streaming', requestPhase: 'preparing', createdAt: now(), model: modelId ?? activeChatProfile()?.id ?? '', modelId: modelId ?? activeChatProfile()?.id ?? '', reasoningEffort: effort };
      Object.assign(replacement, command?.assistantFields);
      const replacementMessages = messagesForRetry(messages, assistantId, replacement);
      if (!replacementMessages) throw new Error('找不到这条回答对应的提问，无法重新生成。');
      const question = replacementMessages.findLast((message) => message.role === 'user');
      if (!question) throw new Error('找不到这条回答对应的提问，无法重新生成。');
      if (question.pluginId) replacement.pluginId = question.pluginId;
      const { target, page: retainedReading } = await waitForCurrent(retryTargetPromise);
      assertCurrent();
      const retryWebSelection = question.selection?.source === 'conversation' ? (question.selection.webpageSelection || null) : question.selection;
      if (!imageCommand && retryWebSelection?.visuals?.length) assertPageTarget(retryWebSelection, retainedReading || target || {});
      const ref = repository.retry({ conversation, assistantId, runId: submissionOwner.runId, assistant: replacement });
      const retained = repository.get(ref)!;
      next = retained.assistant;
      retryUserMessage = retained.user;
      if (!target && !retainedReading) retained.user.pageContextEnabled = false;
      submissionOwner.bind({ conversation, user: retained.user, assistant: next });
      clearReplacedPrompts();
      // Leave editable input intact until preflight succeeds and the old answer is replaced.
      if (resend) {
        // Preflight may have admitted a newer queued click in the meantime.
        if (!state.lastQueuedSendId) recordSend(resend.fingerprint);
        preparingResend = undefined;
        resend.consume();
      }
      renderConversation({ scroll: true });
      setAssistantPhase(next, 'preparing');
      if (command) {
        setAssistantPhase(next, commandNeedsRead ? 'reading' : 'preparing');
        commandResult = await waitWithTimeout(command.prepare(commandRequest!, {
          attachments: commandAttachments, run: submissionOwner, preparationAction, profile: commandProfile,
          allowPageRead: () => preparationAction === 'continue' ? state.pageContextPreference !== false : !state.disablePageContext,
          getModelRun: commandModel(submissionOwner, commandProfile, assertCurrent),
        }), { signal: submissionController.signal, timeoutMs: command.preparationTimeoutFor?.(commandRequest!) ?? command.preparationTimeoutMs ?? 21000,
          message: command.preparationMessage?.(commandRequest!) || '读取原视频字幕超时，请重试。' });
        assertCurrent();
        retained.user.pageCommand = structuredClone(commandResult.request);
        retained.user.attachments = structuredClone(commandResult.attachments);
        pagePreparations.delete(submissionOwner);
        if (!commandResult.reply) {
          const configured = await waitWithTimeout(ensureConfigured(submissionController.signal), {
            signal: submissionController.signal, message: '读取模型配置超时，请重试。',
          });
          assertCurrent();
          if (!configured) throw new Error('字幕已保留，请在设置中添加模型后重试。');
          if (!commandProfile || !profileFor(modelId, effort)) throw new Error('字幕已保留，请为当前对话选择模型后重试。');
          profiles.set(submissionOwner.runId, commandProfile);
        }
      } else if (retainedReading) {
        pagePreparations.delete(submissionOwner);
        conversation.pageContext = retainedReading;
        state.pendingPage = null;
        toast('本次重试使用本轮已读的原页面资料，未重新读取当前页面。');
      } else if (!imageCommand) {
        await waitForCurrent(retryPagePreparation.refreshPageForRetry(conversation, retained.user, next,
          submissionController.signal, target, submissionOwner, readingHistory));
        assertCurrent();
        const retryVisualPage = conversation.pageContext;
        const retryContent = retained.user.displayContent || retained.user.content || '';
        const retryAttachments = retained.user.attachments || [];
        if (target && retained.user.pageContextEnabled) {
          const allowDeepReading = normalizeReadingOptions(retained.user.readingOptions).mode !== 'basic'
            && !(parseRepositoryUrl(target.url) && /源码|代码仓库|仓库结构|source code|repository/i.test(retryContent));
          pageTools = planPageTools(retryVisualPage, submissionOwner, allowDeepReading);
        }
        if (target && (pageTools || !retained.user.researchEnabled) && needsAutoVisual(retryContent, retryVisualPage)
          && retryContent && retryVisualPage && !retryAttachments.some(item => item.type === 'image')
          && typeof autoVisualAttachments === 'function') {
          const automatic = await prepareAutoVisual(retryContent, retryVisualPage, submissionOwner, pageTools);
          assertCurrent();
          if (automatic.length) {
            for (const item of automatic) {
              if (isAutoVisualAttachment(item) && item.id) attachedAutoVisualIds.add(item.id);
            }
            retained.user.attachments = boundTurnAttachments([...retryAttachments, ...automatic]);
            retained.user.includeVisual = profiles.get(submissionOwner.runId)?.supportsVision === true;
            if (conversation.pageContext) conversation.pageContext.visualCapturedAt = now();
          }
        }
      }
      assertCurrent();
      if (!imageCommand && retained.user.selection?.visuals?.length) {
        const fixedProfile = profiles.get(submissionOwner.runId);
        if (!fixedProfile?.supportsVision) throw new Error('选区包含图片，请选择支持视觉的模型后重试。');
        const existing = retained.user.attachments || [];
        assertImageAttachmentsAvailable(existing);
        const captured = retainedSelectionVisuals(retained.user.selection, existing);
        if (!captured.length) {
          const images = await captureSelectionVisuals({ selection: retained.user.selection, target,
            profile: fixedProfile, attachments: existing, signal: submissionController.signal,
            sendMessage: message => browser.sendMessage(message) });
          assertCurrent();
          retained.user.attachments = [...existing, ...images];
        }
        retained.user.includeVisual = true;
      }
      if (!pageTools) pagePreparations.delete(submissionOwner);
      publishVisualContext(submissionOwner, retained.user);
      setAssistantPhase(next, 'saving');
      await waitWithTimeout((submissionOwner.ref ? repository.save(submissionOwner.ref, { required: true }) : saveCurrent({ required: true })), { signal: submissionController.signal, message: '保存消息超时，尚未请求模型，请重试。' });
      assertCurrent();
      if (!conversation.messages.includes(next)) return;
      if (retained?.user?.selection) {
        emit('selection-submitted', { selection: structuredClone(retained.user.selection) });
      }
      if (commandResult?.reply) { submissionOwner.complete(commandResult.reply); renderConversation(); }
      else await waitForCurrent(generateReply(next, submissionOwner, pageTools));
    } catch (error) {
      const cancelled = submissionController.signal.aborted || (error as Error).name === 'AbortError';
      submissionOwner.fail(cancelled ? new DOMException('请求已取消。', 'AbortError') : error);
      if (next && conversation.messages.includes(next)) {
        if (state.conversation === conversation) {
          renderConversation();
          scheduleSave();
        }
      }
      if (!cancelled) toast((error as Error).message || '重新生成失败。', 'error');
    } finally {
      if (preparingResend?.owner === submissionOwner) preparingResend = undefined;
      releaseRunAutoVisual(retryUserMessage, submissionOwner.ref, attachedAutoVisualIds);
      pagePreparations.delete(submissionOwner);
      if (!['completed', 'failed', 'cancelled'].includes(submissionOwner.status)) submissionOwner.cancel();
      disposeModel(submissionOwner);
      if (state.submissionOwner === submissionOwner) {
        state.submissionOwner = null;
        state.submissionController = null;
        state.isSubmitting = false;
        state.sendInFlight = false;
        if (resend && !state.lastQueuedSendId && state.lastSentFingerprint === resend.fingerprint) state.lastSentFingerprint = '';
        const interrupted = !next || submissionOwner.status === 'cancelled';
        if (interrupted) conversationQueue.holdForRecall(conversation.id);
        updateComposer();
        if (!interrupted) processQueue();
      }
    }
  }


  return Object.freeze({ sendMessage, regenerate, attachBackgroundRun, stopActiveReply, cancelPagePreparation, processQueue,
    validateRetryPageTarget: retryPagePreparation.validateRetryPageTarget,
    refreshPageForRetry: retryPagePreparation.refreshPageForRetry,
    subscribe(listener: ServiceListener) { listeners.add(listener); return () => listeners.delete(listener); },
    dispose({ preserveBackground = false } = {}) {
      disposed = true;
      if (!preserveBackground) runner.cancel();
      for (const connection of connections.values()) connection.dispose();
      connections.clear(); profiles.clear(); destinations.clear(); listeners.clear();
    } });
}
