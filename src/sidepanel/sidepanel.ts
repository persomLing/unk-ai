import { createRequestedPageReader } from './features/page-reading/requested-page-reader.ts';
import { createPageReadTools } from './features/page-reading/page-read-tools.ts';
import type { Attachment, Conversation, ImageAttachment, ProviderConfig, TurnRef } from '../types/domain.ts';
import type { ConversationState, SubmissionOptions } from '../app/conversation-service.ts';
import type { ModelEvent } from '../app/model-gateway.ts';
import type { AccountSession } from '../utils/account-auth.ts';
import type { Selection } from '../utils/selection.ts';
import type { PreviousConversation } from './features/history/previous-conversation.ts';
import type { WelcomeTopic } from './features/welcome/topic-preferences.ts';
import type { VideoDraft } from './features/composer/composer-submission.ts';
import type { VideoTarget } from './features/video-notes/video-request.ts';

import type { OptionsNavigationTarget } from './features/storage/options-target.ts';
import { openOptionsTarget, setupBannerTarget } from './features/storage/options-target.ts';
import { initializeSidepanel, disposeSidepanel } from './sidepanel-boot.ts';
import { createReplyPaintScheduler, bindComposerReplyButtons } from './sidepanel-events.ts';
import { createComposerSubmission } from './features/composer/composer-submission.ts';
import { createPromptOptimizer } from './features/composer/prompt-optimizer.ts';
import { ownsComposerAsyncScope } from './features/composer/composer-async-scope.ts';
import { createPageControls } from './features/page-reading/page-controls.ts';
import { createPageSelectionControls } from './features/page-reading/page-selection-controls.ts';
import { createArticleSelectionEntry, articleQuoteMutationBlocked as quoteMutationBlocked } from './features/messages/article-selection-entry.ts';
import { createContextPanel } from './features/context/context-panel.ts';
import { createAutoVisualAttachments } from './features/visual-context/auto-visual-attachments.ts';
import { createComposerDraftChange } from './features/composer/composer-draft-change.ts';
import { createConversationDrafts } from './features/composer/conversation-drafts.ts';
import { createComposerView } from './features/composer/composer-view.ts';
import { createDraftActions } from './features/composer/draft-actions.ts';
import { queuePreviewIndex } from '../app/conversation-queue.ts';
import { createQueueReview } from './features/composer/queue-review.ts';
import { renderQueueBar as renderComposerQueuePreview } from './features/composer/queue-preview.ts';
import { createHistoryEntry, createNewConversationAction } from './features/history/history-entry.ts';
import { createHistoryMessageActions } from './features/history/history-message-actions.ts';
import { createPreviousConversationView } from './features/history/previous-conversation.ts';
import { createWelcomeAction } from './features/welcome/welcome-actions.ts';
/**
 * UNK AI side-panel entry.
 *
 * MODULE NAVIGATION
 * -----------------
 * core/dom.ts
 *   DOM lookup, escaping and toast primitives.
 * core/format.ts
 *   Text/time/URL formatting helpers.
 * composition/composition-root.ts
 *   Wires feature slots to browser APIs. Replace implementations here.
 * features/messages/message-view.ts
 *   Markdown, math, code highlighting and message markup.
 * features/models/model-switcher.ts
 *   Active model resolution and model/effort dropdown rendering.
 * features/attachments/attachments-slot.ts
 *   Attachment normalization, de-duplication and rendering.
 * features/page-reading/page-reader-slot.ts
 *   Page extraction, deep reading, iframe aggregation and fallback.
 * features/visual-context/auto-visual-slot.ts
 *   Model-guided screenshot decision and automatic visual attachment.
 * features/context/context-slot.ts
 *   Context compression request, response parsing and summary metadata.
 * utils/*
 *   Framework-independent domain services (LLM, storage, page context,
 *   profiles, exporters, image cropping).
 *
 * The entry retains UI state and browser/storage adapters. Submit, queue,
 * retry and ordinary reply execution are delegated to app services.
 */

import { awaitWithAbort, awaitWithTimeout } from '../utils/abortable.ts';
import { paintTheme, transitionTheme } from '../ui/theme-control.ts';
import { applyAppearance } from '../ui/appearance-control.ts';
import { $, toast } from './core/dom.ts';
import { find, includes, map, trim } from 'lodash-es';
import { pageControlState, pageFaviconUrl, isReadablePageUrl, pageContextEnabledForNavigation } from './features/page-reading/page-control-state.ts';
import { captureViewPosition, restoreViewPosition } from './features/messages/scroll-position.ts';
import { createReplyScrollFollow } from './features/messages/reply-scroll-follow.ts';
import { createReadingDialog, createReadingPosition } from './features/messages/reading-position.ts';
import { citationContextForPage, replyPage } from './features/messages/turn-materials.ts';
import { openTurnMaterials, syncTurnMaterials } from './features/messages/turn-materials-view.ts';
import './features/messages/turn-materials.css';
import './features/messages/reading-position.css';
import { createConversationMotion } from './features/messages/conversation-motion.ts';
import {
  getProviderConfig,
} from '../utils/storage.ts';
import {
  getAccountSession,
  hasSavedAccountSession,
  switchToAccountMode,
  syncAccountProfile,
} from '../utils/account-auth.ts';
import {
  createTemporaryConversation,
  initializeConversationSync,
  retryPendingConversationWrites,
  pruneUnusedImages,
  trashSavedConversations,
  restoreTrashedConversations,
  getLatestConversationDeletion,
  listSavedConversations,
  loadConversation,
  loadTemporaryConversation,
  migrateLegacyConversations,
  promoteTemporaryConversation,
  saveConversationByStorage,
  updateConversationByStorage,
} from '../utils/conversation-store.ts';
import {
  getDirectoryInfo,
  withOrganizationDirectory,
  withUserDataDirectory,
  requestDirectoryPermission,
  restoreConversationDirectory,
} from '../utils/local-directory.ts';
import { installLocalUserDataWatcher } from '../utils/local-user-data-sync.ts';
import {
  contextWindowFor,
  formatTokenCount,
} from '../utils/context.ts';
import { estimateDraftContext, persistedProviderUsage, createContextUsageTracker } from './features/context/context-usage.ts';
import { renderContextUsageView } from './features/context/context-usage-view.ts';
import { normalizeProviderConfig, providerConfigUsable, requestProfile } from '../utils/profiles.ts';
import { exportConversationMarkdown } from '../utils/exporter.ts';
import { createMessageCopy } from './features/messages/message-copy.ts';
import { copyCodeBlock } from './features/messages/code-blocks.ts';
import { handleMermaidAction } from './features/messages/mermaid-blocks.ts';
import { handleSvgAction, isSvgAction } from './features/messages/svg-blocks.ts';
import { disposeChartsIn, handleChartAction } from './features/charts/chart-blocks.ts';
import { openTablePreview } from './features/messages/table-blocks.ts';
import { createExportController } from './features/export/export-controller.ts';
import { createConversationExportMenu } from './features/export/export-menu.ts';
import { createExportDownloader } from './features/export/download-export.ts';
import { recordDiagnostic, collectDiagnosticLogs, flushDiagnostics } from '../utils/diagnostic-log.ts';
import { diagnosticFailure, safeDiagnostic, observeModelDiagnostic, observeConversationSaveDiagnostic, installRuntimeDiagnostics } from '../utils/diagnostic-observer.ts';
import { createDiagnosticExporter } from './features/diagnostics/diagnostic-export.ts';
import './features/messages/message-copy.css';
import './features/export/export-dialog.css';
import {
  prepareImageDataUrl,
  safeAttachmentDataUrl,
} from '../utils/attachments.ts';
import { readPdfFromUrl, renderPdfPagesToImages } from '../utils/pdf-reader.ts';
import { isTurnScopedTabReference } from '../utils/tab-reference.ts';
import { composerFileKind, prepareComposerFile } from './features/attachments/prepare-composer-file.ts';
import { findOpenTabForSource, pageTargetFields } from '../utils/page-target.ts';
import { normalizePageUrl, resolvePageSource } from './features/page-reading/page-source.ts';
import { createPageCitationNavigator } from './features/page-reading/page-citation-locate.ts';
import { createComposerAddMenu } from './features/composer/composer-add-menu.ts';
import { createImageDraft } from './features/composer/image-draft.ts';
import { createSendMotion } from './features/composer/send-motion.ts';
import { allowsMotion } from './core/motion.ts';
import { attachPressGlow } from './core/press-glow.ts';
import { attachControlFeedback } from '../ui/control-feedback.ts';
import { attachMagneticPull } from './core/magnetic-pull.ts';
import { attachMenuGlider } from './core/menu-glider.ts';
import { attachSegmentedIndicators } from './core/sliding-indicator.ts';
import { createReadingCompanion } from './features/composer/reading-companion.ts';
import { createSlashCommandPalette, parseSlashQuery } from './features/composer/slash-commands.ts';
import './features/composer/slash-commands.css';
import { createTabMentionPalette, replaceTabMentionToken } from './features/composer/tab-mention.ts';
import './features/composer/tab-mention.css';
import { createMultiTabCompare, formatMultiTabDocument } from './features/page-reading/multi-tab-compare.ts';
import './features/page-reading/multi-tab-compare.css';
import { createFundModeController, FUND_WORKFLOW_ITEMS, MARKET_TEMP_PROMPT_SCENARIO } from './features/fund-mode/fund-mode-ui.ts';
import { appendFundBasketCodes } from './features/fund-mode/fund-compare-basket.ts';
import { createFundReportExporter } from './features/fund-mode/fund-report-export.ts';
import './features/fund-mode/fund-mode.css';
import { imageReplyLayout, isAnswerIllustration } from './features/illustration/illustration-layout.ts';
import { directImageForMessage, IMAGE_DRAFT_PREFIX, IMAGE_MODEL_REQUIRED, imageReferenceForGeneration } from '../utils/image-generation-command.ts';
import { createVideoNotesEntry } from './features/video-notes/video-notes-entry.ts';
import { VIDEO_NOTES_LABEL } from './features/video-notes/video-notes-command.ts';
import { parseVideoDraftIntent } from './features/video-notes/video-draft-plan.ts';
import { createVideoFrameActions, videoFrameActionsFor } from './features/video-notes/video-frame-actions.ts';
import { presentVideoNotesMessage } from './features/video-notes/video-notes-presentation.ts';
import { createVideoTimestampNavigation } from './features/video-notes/video-timestamp-navigation.ts';
import './features/composer/composer-add-menu.css';
import { createNetworkReadingClient } from './features/page-reading/network-reading-client.ts';
import { createSupplementalReader } from './features/page-reading/supplemental-reading.ts';
import { parseRepositoryUrl, readRepository as repositoryReader } from '../utils/repository-reader.ts';
import {
  PAGE_SELECTION_ACTION_KEY,
  normalizePageSelectionAction,
  normalizePageSelection,
  pageSelectionMatches,
  shouldReleaseSelection,
} from '../utils/selection.ts';
import {
  pageSelectionBelongsToTab,
  createPageSelectionLocator,
} from './features/page-reading/page-selection-sync.ts';
import {
  welcomePromptsFor,
} from './features/welcome/welcome-prompts.ts';
import { createWelcomeView } from './features/welcome/welcome-view.ts';
import { createOnboardingCard, shouldShowOnboarding } from './features/onboarding/onboarding-card.ts';
import './features/onboarding/onboarding.css';
import { createAccountLoginModal } from '../ui/account-login-modal.ts';
import '../ui/account-login-modal.css';
import { normalizeDraftSource, requireIndependentDraftSource } from './features/welcome/draft-source.ts';
import { decodeWelcomeTopics, DEFAULT_WELCOME_TOPICS, WELCOME_TOPICS_KEY } from './features/welcome/topic-preferences.ts';
import { createAgentTurnCallbacks } from './features/agent/agent-turn-callbacks.ts';
import { createConversationSaver } from './features/storage/conversation-save.ts';
import { createConversationOrganizationStore } from '../utils/conversation-organization.ts';
import { immediateConversationTitle } from './features/history/conversation-auto-title.ts';
import { createHistorySidebar } from './features/history/history-sidebar.ts';
import { createHistoryNavigation, LAST_ACTIVE_CONVERSATION_KEY, persistLastActiveConversationValue } from './features/history/history-navigation.ts';
import { createHistoryLayout } from './features/history/history-layout.ts';
import './features/history/history-sidebar.css';
import { cropImageDataUrl, stitchCapturedPage } from '../utils/image-crop.ts';
import { stitchPlanForCaptures } from '../utils/page-capture.ts';
import {
  findFigureForPick,
  normalizePageContext,
  normalizeVisualCapture,
  pageContextStats,
} from '../utils/reading-context.ts';
import { icon, hydrateIcons } from './icons.ts';
import { formatDate, formatTime, truncateText } from './core/format.ts';
import {
  liveReplyState,
  settleInterruptedReply,
} from './features/messages/reply-state.ts';
import { normalizeDuplicateRetryTurns, samePrompt } from './features/messages/retry-flow.ts';
import {
  storageBadgeState,
  storageSetupState,
} from './features/storage/storage-state.ts';
import { showSuggestionsFor } from './features/messages/suggestion-visibility.ts';
import { watchNextExploration } from './features/messages/suggestion-preference.ts';
import {
  paintConversationMessage,
  createReplyClock,
  setThinkingExpanded,
  updateStreamingMessage as updateMessageView,
} from './features/messages/message-view.ts';
import { createReplyTextBuffer } from './features/messages/reply-text-buffer.ts';
import { showCopied } from './features/messages/copy-feedback.ts';
import { pluginReplyId } from './features/plugins/plugin-message-blocks.ts';
import { createMessageWindow, TURN_LOAD_BATCH } from './features/messages/message-window.ts';
import { createTurnNavigator } from './features/messages/turn-navigator.ts';
import { createImagePreview } from './features/messages/image-preview.ts';
import { collectImagePreviewGallery } from './features/messages/image-preview-gallery.ts';
import { visualEvidencePreview } from './features/messages/visual-evidence-view.ts';
import { createConversationFind } from './features/messages/conversation-find.ts';
import {
  BOOKMARKS_STORAGE_KEY,
  forkConversation,
  searchHistoryMessages,
  loadBookmarkedMessages,
  openBookmarkPreview,
  removeBookmark,
  type BookmarkedMessage,
} from './features/history/history-tools.ts';
import { createMessageTools } from './features/history/message-tools.ts';
import { validateMemory } from '../utils/user-memory.ts';
import { decodeTemplates, TEMPLATE_KEY } from '../utils/prompt-templates.ts';
import { saveLocalConversation } from '../utils/conversation-store.ts';
import { promptEntries, homeTopics, joinPrompts } from '../utils/prompt-library.ts';
import { extractSource, reuseHint, suggestionKey } from './features/composer/prompt-author.ts';
import type { createTemplateLibrary } from './features/composer/template-library.ts';
import { expandPrompt } from './features/composer/expand-prompt.ts';
import { createDeferredView } from './core/deferred-view.ts';
import { insertPrompt } from './features/composer/insert-prompt.ts';
import { createTextPreview } from './features/messages/text-preview.ts';
import { createPastedTextDraft } from './features/messages/pasted-text-draft.ts';
import { createSourceIconFallback } from './features/messages/source-icons.ts';
import { createArticleSelectionMenu } from './features/messages/article-selection-menu.ts';
import { createArticleQuoteView } from './features/messages/article-quote-view.ts';
import { articleQuotes, removeArticleQuote, updateArticleQuote } from './features/messages/article-quote-draft.ts';
import './features/messages/selection-chat.css';
import { createSelectionChatRuntime } from './features/messages/selection-chat-runtime.ts';
import { createSelectionChatView } from './features/messages/selection-chat-view.ts';
import { createSelectionChatSessions } from './features/messages/selection-chat-sessions.ts';
import { createMessageRewind } from './features/messages/message-rewind.ts';
import { rewoundCommandForDraft, rewoundCommandHint } from './features/messages/rewound-command.ts';
import { hasVideoTranscript } from './features/video-notes/video-request.ts';
import { createAgentTaskRestart, agentRestartControl } from './features/agent/agent-task-restart.ts';
import { modelSelectionFor, resolveConversationModel } from './features/models/conversation-model.ts';
import {
  activeModel,
  renderModelSwitcher as renderModelSwitcherView,
  toggleModelDropdown,
  selectModelOption,
} from './features/models/model-switcher.ts';
import {
  ATTACHMENT_LIMIT,
  mergeAttachments,
  renderAttachmentList,
} from './features/attachments/attachments-slot.ts';
import {
  notifyPageReadFailure,
  showPageReadFailure,
  showPageReading,
  showPdfReading,
} from './features/page-reading/page-reading-feedback.ts';
import { createSidepanelComposition } from './composition/composition-root.ts';
import { createSidepanelApplication } from './composition/application-root.ts';
import { createBackgroundReplyClient } from './features/background-reply/background-reply-client.ts';
import { createSkillLibrary } from './features/skills/skill-library.ts';
import { BUILTIN_SKILLS, isBuiltinSkillId } from './features/skills/builtin-skills.ts';
import type { createSkillLibraryView } from './features/skills/skill-library-view.ts';
import { resolveBundledSkillManual } from './features/skills/skill-vite-manuals.ts';
import { createLocalManualStore } from './core/local-manual-store.ts';
import './core/manual-preview.css';
import { createSkillAttachment } from './features/skills/skill-context.ts';
import { parseSkillMarkdown } from './features/skills/skill-format.ts';
import {
  createConversationSkillSnapshot,
  effectiveTurnAttachments,
  normalizeConversationSkill,
  renderComposerSkillBar,
} from './features/skills/conversation-skill.ts';
import { modeConflictReason } from './features/composer/mode-exclusivity.ts';
import {
  createPluginStore,
  createPluginSourceDirectory,
  createPluginRuntimeDirectory,
  loadRuntimePluginEntries,
  mergePluginEntries,
  createDefaultPluginRegistryClient,
  checkAvailablePluginUpdates,
  createPluginPanel,
  createPluginImageSaver,
  pluginEntries,
} from './features/plugins/plugin-workbench.ts';
import type { createPluginLibraryView } from './features/plugins/plugin-library-view.ts';
import { withPluginSnapshot } from './features/plugins/plugin-submission.ts';
import { getFundSkill } from './features/fund-mode/fund-skills.ts';
import { recallQueuedDraft } from './features/composer/queue-recall.ts';
import { createPageSummaryCommand } from './features/page-reading/page-summary-command.ts';
import { saveConversationManually } from './features/storage/manual-conversation-save.ts';
import './features/skills/skills.css';
import './features/skills/conversation-skill.css';
import './features/plugins/plugin-update-guide.css';
import { createModelGateway } from '../app/model-gateway.ts';
import { capturePageTarget } from './features/page-reading/page-target-capture.ts';
import { createPageReadState } from './features/page-reading/page-read-state.ts';
import { createSelectionExplainAction } from './features/page-reading/selection-explain-action.ts';
import { createPageQuestionChoice, needsPageQuestionChoice } from './features/page-reading/page-question-choice.ts';
import { attachmentInputError, createVisualPreparation } from './features/visual-context/manual-visual-capture.ts';

type Timer = ReturnType<typeof setTimeout>;
type SidepanelTab = NonNullable<ConversationState['activePageSignal']> & Pick<Partial<chrome.tabs.Tab>, 'status' | 'pendingUrl'>;
type SidepanelDirectory = Awaited<ReturnType<typeof getDirectoryInfo>>;
type SidepanelSelection = NonNullable<ConversationState['webpageSelection']>;
type SelectionChatView = ReturnType<typeof createSelectionChatView>;
type ConversationSave = ReturnType<ReturnType<typeof createConversationSaver>['save']>;
type ConfiguredState = Required<Omit<ConversationState, 'replyOwner' | 'config' | 'storageInfo'>>;
interface SidepanelState extends ConfiguredState {
  welcomeTopics: readonly WelcomeTopic[];
  welcomeTopicsChanged: boolean;
  config: ProviderConfig | null;
  storageInfo: SidepanelDirectory | null;
  accountSession: AccountSession | null;
  compressionController: AbortController | null;
  conversations: Awaited<ReturnType<typeof listSavedConversations>>;
  saveQueue: Promise<unknown>;
  followToPage: boolean;
  saveTimer: Timer | null;
  videoDraft: VideoDraft | null;
  autoVisualRunning: boolean;
  contextClosed: boolean;
  contextUsage: ReturnType<Parameters<typeof createContextPanel>[0]['currentContextUsage']> | null;
  contextUsageScope: 'preview' | 'request';
  restoredWebSelection: boolean;
  selectionPoll: Timer | null;
  historySearchQuery: string;
  draftPageTarget: SidepanelTab | null;
  readingPage: boolean;
  articleQuoteDraftOwnerId?: string | null;
}

const input = $<HTMLTextAreaElement>('#message-input')!;
const messagesElement = $('#messages')!;
const messagesWindowTop = $('#messages-window-top');
const messagesWindowBottom = $('#messages-window-bottom');
const conversationView = $('#conversation-view')!;
const messageWindow = createMessageWindow();
let windowLoadTimer: Timer | null = null;
let windowLoadBusy = '';
let windowLoadCooldownUntil = 0;
const sendButton = $<HTMLButtonElement>('#send-message')!;
const stopButton = $<HTMLButtonElement>('#stop-generation')!;
const optimizePromptButton = $<HTMLButtonElement>('#optimize-prompt-button')!;
const undoOptimizePromptButton = $<HTMLButtonElement>('#undo-optimize-prompt-button')!;
const composerOptimizeStatus = $('#composer-optimize-status');
const composerOptimizeLabel = $('#composer-optimize-label');
const cancelOptimizePromptButton = $<HTMLButtonElement>('#cancel-optimize-prompt-button');
let promptOptimizing = false;
const controlFeedback = attachControlFeedback();
const sendMotion = createSendMotion({ send: sendButton, stop: stopButton });
const pressGlow = attachPressGlow();
const magneticPull = attachMagneticPull();
const menuGlider = attachMenuGlider();
const segmentedIndicators = attachSegmentedIndicators();
const readingCompanion = createReadingCompanion({
  button: $<HTMLButtonElement>('#reading-companion')!, panel: $('#app')!, input, view: conversationView, messages: messagesElement,
  occluders: [$('#agent-panel')!, $('#queue-bar')!, $('#attach-menu')!, $('#context-popover')!],
});
const historyDrawer = $('#history-drawer');
const conversationStage = $('#conversation-stage');
const previousChatWrap = $('#previous-chat-wrap');
const previousChatBtn = $<HTMLButtonElement>('#previous-chat-btn')!;
const previousChatTip = $('#previous-chat-tip');
const turnDirectoryElement = $('#turn-directory');
const turnNavigatorElement = $('#turn-navigator');
const turnPreview = $('#turn-preview');
let historySidebar: ReturnType<typeof createHistorySidebar> | null = null;
let historyMutationBusy = false;
let historySidebarBusy = false;
let historyNavigationBusy = false;
let historyRefreshVersion = 0;
let historyOrganization: Awaited<ReturnType<typeof conversationOrganization.read>> | null = null;
let deletedActiveConversationId: string | null = null;
let previousConversationSwitch: PreviousConversation | null = null;
const selectionChats = new Set<SelectionChatView>();
let selectionChatSessions: ReturnType<typeof createSelectionChatSessions<SelectionChatView>> | null = null;
let contextUsageRefreshTimer: Timer | null = null;
let configRevision = 0;
let draftModelSelection: Conversation['modelSelection'] | null = null;
let modelSelectionSave: ConversationSave | null = null;
let draftConversationSkill: NonNullable<Conversation['activeSkill']> | null = null;
let conversationSkillSave: ConversationSave | null = null;
let conversationFundModeSave: ConversationSave | null = null;
let pluginPreferenceSave: ConversationSave | null = null;
let pluginPanel: ReturnType<typeof createPluginPanel> | undefined;
let pluginLibraryView: ReturnType<typeof createDeferredView<Parameters<ReturnType<typeof createPluginLibraryView>['open']>>> | undefined;
const conversationOrganization = createConversationOrganizationStore({
  withFileStore: withOrganizationDirectory,
});
const localUserDataSync = installLocalUserDataWatcher({
  fileStore: withUserDataDirectory,
});
let selectionExplainActionReady = false;

const state: SidepanelState = {
  welcomeTopics: DEFAULT_WELCOME_TOPICS,
  welcomeTopicsChanged: false,
  conversation: null,
  conversations: [],
  config: null,
  accountSession: null,
  fundMode: false,
  fundSkillId: '',
  selectedModelId: '',
  selectedEffort: 'default',
  controller: null,
  generatingId: null,
  activeAssistantId: null,
  saveQueue: Promise.resolve(),
  pendingPage: null,
  followToPage: true,
  saveTimer: null,
  draft: '',
  draftRevision: 0,
  draftSource: null,
  rewoundCommand: null,
  videoDraft: null,
  attachments: [],
  conversationSkill: null,
  preparingAttachments: false,
  autoVisualRunning: false,
  storageInfo: null,
  compressing: false,
  contextClosed: true,
  contextUsage: null,
  contextUsageScope: 'preview',
  pageSelection: null,
  webpageSelection: null,
  suppressedWebSelection: null,
  restoredWebSelection: false,
  activePageSignal: null,
  directModelRequest: '',
  lastSentFingerprint: '',
  lastQueuedSendId: '',
  lastSentAt: 0,
  selectionPoll: null,
  ready: false,
  messageQueue: [],
  isSubmitting: false,
  sendInFlight: false,
  submissionOwner: null,
  historySearchQuery: '',
  pageContextPreference: true,
  disablePageContext: true,
  draftPageTarget: null,
  readingPage: false,
  submissionController: null,
  compressionController: null,
};

let composerAddMenu: ReturnType<typeof createComposerAddMenu> | null = null;
let fundVerificationDraft: { conversation: typeof state.conversation; target: SidepanelTab } | null = null;
let promptOptimizer: ReturnType<typeof createPromptOptimizer> | undefined;
let videoNotesEntry: ReturnType<typeof createVideoNotesEntry> | null = null;
let videoTimestampNavigation: ReturnType<typeof createVideoTimestampNavigation> | null = null;

const now = () => new Date().toISOString();
const makeId = () => crypto.randomUUID();
const plainText = (value: unknown) => String(value ?? '');
const visualPreparation = createVisualPreparation({
  getOwner: () => [state.conversation, state.submissionOwner, state.generatingId, agentSlot?.getTask()?.id,
    state.activePageSignal?.tabId, state.activePageSignal?.url],
  onBusy: (busy) => { state.preparingAttachments = busy; renderAttachments(); updateComposer(); },
});

const pageReadState = createPageReadState({ onChange: activity => {
  state.readingPage = activity?.status === 'reading';
  syncReadingCompanion();
  updatePageToolbar();
} });

const pageQuestionChoice = createPageQuestionChoice({
  snapshot: () => ({ conversation: state.conversation, draft: pastedText.getValue(),
    tabId: state.activePageSignal?.tabId, url: state.activePageSignal?.url, title: state.activePageSignal?.title,
    mode: `${Boolean(agentSlot?.isMode())}:${state.disablePageContext}:${pluginPanel?.current()?.id ?? ''}`,
    source: normalizeDraftSource(state.draftSource)?.topicId || '',
    selection: JSON.stringify([state.pageSelection || null, state.webpageSelection || null]), attachments: [...state.attachments] }),
  render: value => {
    const panel = $('#composer-page-choice');
    if (!panel) return;
    panel.hidden = !value;
    if (value) $('#composer-page-choice-text')!.textContent = `这次需要结合“${value.title || '当前页'}”吗？`;
  },
  enablePage: () => setPageMode(true),
  submit: submitConversationMessage,
});

const selectionExplainAction = typeof createSelectionExplainAction === 'function'
  ? createSelectionExplainAction({
  storage: chrome.storage.session,
  isReady: () => selectionExplainActionReady,
  getTab: tabId => chrome.tabs.get(tabId),
  captureTarget: async (action, tab) => {
    return capturePageTarget({ queryActiveTab: async () => tab,
      sendMessage: message => chrome.runtime.sendMessage(message), expectedTarget: action });
  },
  send: async ({ action, selection, target }) => {
    if(action.action==='template'){
      const owner=state.conversation;
      const library=await awaitWithTimeout(chrome.storage.local.get([TEMPLATE_KEY,WELCOME_TOPICS_KEY]),{timeoutMs:3000});
      const item=promptEntries(library).find(t=>t.menu&&t.id===action.templateId);
      if(!item || owner!==state.conversation || historyToolsBusy() || pastedText.getValue() || state.attachments.length
        || agentSlot?.isMode() || pluginPanel?.current() || state.videoDraft || pastedText.enabled)
        throw new Error('模板不可用或有未处理草稿，请回到空白输入框重试。');
      const text='网页选区（仅供参考） '+target.url+'\n'+selection.text;
      state.attachments.push({type:'document',id:makeId(),templateSource:target,name:'原网页选区 · '+selection.text.slice(0,20),text,size:new Blob([text]).size});
      pastedText.setValue(expandPrompt(item.text),{detectImageMode:false});
      pastedText.handleInput();renderAttachments();input.focus();
      toast('已插入模板和原选区，本轮不会自动读取其他页面。');
      return;
    }
    if (agentSlot?.isBusy()) throw new Error('浏览器任务仍在运行，请停止后重新选择并发送。');
    const questionByAction: Record<string, string> = {
      explain: '请结合当前网页内容，解释这段选中的内容，说明关键概念、逻辑和它与页面主题的关系。',
      translate: '请将这段选中的内容自然准确地进行中英互译（中文译为地道英文，英文或其他外语译为流畅中文），保留关键术语并简要说明难点。',
      summarize: '请提炼这段选中内容的核心要点与结论，用简洁的条理列出。',
    };
    const question = questionByAction[action?.action!] || questionByAction.explain!;
    syncActivePageSignal({ ...target, id: target.tabId ?? (target as SidepanelTab).id });
    pageQuestionChoice.clear();
    state.pageContextPreference = true;
    state.disablePageContext = false;
    composerPageToggle!.checked = true;
    setPageSelection(selection);
    updateComposer();
    renderQueueBar();
    await sendMessage(question, {
      id: action.requestId,
      commandId: action.requestId,
      fromQueue: true,
      preserveComposerDraft: true,
      attachments: [],
      selection,
      pageContextEnabled: true,
      requirePage: true,
      directModelRequest: false,
      agentTask: false,
      pageTargetPromise: Promise.resolve(target),
    });
  },
  notify: toast,
  })
  : { receive() {}, retry() {}, dispose() {} };

function setPageMode(enabled: boolean) { return pageControls.setPageMode(enabled); }

let queueReview: ReturnType<typeof createQueueReview> | undefined;
function renderQueueBar() {
  renderComposerQueuePreview({ state, $, activeModel, truncateText });
  queueReview?.sync();
}

function recallQueueItem(item = state.messageQueue[queuePreviewIndex(state.messageQueue, state.conversation?.id)],
  notify: (message: string) => void = toast) {
  if (!item || !state.messageQueue.includes(item)) return false;
  const activePlugin = pluginPanel?.current();
  const queuedSkillCompatible = Boolean(activePlugin && item?.plugin?.id === activePlugin.id
    && activePlugin.compatibility?.skills === true && item.plugin.compatibility?.skills === true);
  if (activePlugin && item && (item.pageCommand || (item.attachments?.some(a => a.type === 'skill') && !queuedSkillCompatible)
    || directImageForMessage(item))) { notify('请先退出工作台再撤回其他模式的提问。'); return false; }
  if (!recallQueuedDraft({ state, item, input, pastedText, notify, setPageSelection: value => setPageSelection(value, { restored: true }) })) return false;
  renderAttachments();
  resizeInput();
  updateComposer();
  renderQueueBar();
  input.focus();
  void processQueue();
  return true;
}

async function processQueue() { return application.conversations.processQueue(); }
let selectionClearing = false;
let activeTabResolved = false;
function currentThemeAccentRgb() {
  try {
    const raw = getComputedStyle(document.documentElement).getPropertyValue('--teal').trim();
    if (!raw) return '';
    if (raw.startsWith('#')) {
      const hex = raw.slice(1);
      if (hex.length === 3) {
        return [...hex].map(ch => Number.parseInt(ch + ch, 16)).join(',');
      }
      if (hex.length === 6) {
        return [0, 2, 4].map(i => Number.parseInt(hex.slice(i, i + 2), 16)).join(',');
      }
    }
    const rgb = /^rgba?\(\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})/i.exec(raw);
    return rgb ? `${rgb[1]},${rgb[2]},${rgb[3]}` : '';
  } catch {
    return '';
  }
}

const pageSelectionLocator = createPageSelectionLocator({
  queryActiveTab: () => chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => tab),
  sendMessage: message => chrome.runtime.sendMessage(message),
  openOrFocusTab: ensureSourceTabActive,
  getAccentRgb: currentThemeAccentRgb,
  onSyncSelection: value => setPageSelection(value),
  onNotify: (message, kind) => toast(message, kind),
});
const turnNavigator = createTurnNavigator({
  stage: conversationStage!,
  view: conversationView,
  messages: messagesElement,
  rail: turnNavigatorElement!,
  preview: turnPreview!,
  directory: turnDirectoryElement,
  getConversation: () => state.conversation,
  openSource: url => openSourcePage({ url }),
  beforeNavigate: () => readingPosition.remember(),
  onNavigate: turn => readingPosition.arrived(messagesElement.querySelector(`:scope > [data-message-id="${CSS.escape(turn.userId)}"]`)),
  ensureTurnVisible: turn => ensureMessageVisible(turn?.userId).jumped,
});

function announceCopy(message: string) { $('#copy-status')!.textContent = message; }
const messageCopy = createMessageCopy({ writeText: text => navigator.clipboard.writeText(text), notify: toast, announce: announceCopy });
const agentTaskRestart = createAgentTaskRestart({
  getConversation: () => state.conversation,
  getBlockReason: () => {
    if (historyMutationBusy) return '正在整理历史对话，请稍后重新开始任务。';
    if (!state.ready || state.preparingAttachments) return '正在准备附件或会话，请稍后重新开始任务。';
    if (state.generatingId || state.isSubmitting || state.compressing || agentSlot?.isBusy()) return '任务仍在运行，请先停止再重新开始。';
    if (!state.pageContextPreference || normalizeDraftSource(state.draftSource)) return '请先开启“基于当前页”，再重新开始页面操作。';
    return '';
  },
  queryActiveTab: () => chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => tab),
  getTab: id => chrome.tabs.get(id),
  activateTab: id => chrome.tabs.update(id, { active: true }),
  captureTarget: signal => capturePageTarget({
    queryActiveTab: () => chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => tab),
    sendMessage: message => chrome.runtime.sendMessage(message), signal,
  }),
  onTarget: tab => { syncActivePageSignal(tab); updateComposer(); },
  setMode: enabled => agentSlot.setMode(enabled),
  // Only this validated restart enters the existing service while its local
  // preparation guard blocks user sends and retries.
  submit: submitConversationMessage,
  notify: toast, onPending: pending => { if (pending) pageQuestionChoice.clear(); updateComposer(); },
});
const messageRewind = createMessageRewind({
  getConversation: () => state.conversation,
  getConversationSkillId: () => state.conversationSkill?.id,
  getBlockReason: message => {
    if (historyMutationBusy) return '正在整理历史对话，请稍后编辑。';
    if (!state.ready || state.preparingAttachments) return '正在准备附件或会话，请稍后回退。';
    if (state.generatingId || state.isSubmitting || state.compressing || agentSlot?.isBusy() || agentTaskRestart.isPending()) return '任务仍在运行，请先停止再回退。';
    if (message?.pageCommand?.kind === 'video-notes') return composerModeBlockReason('video');
    if (pluginPanel?.current() && directImageForMessage(message)) return composerModeBlockReason('image');
    const activePlugin = pluginPanel?.current();
    if (activePlugin && message?.attachments?.some(a => a.type === 'skill')) {
      const frozenCompatibility = message.pluginId
        ? (message.pluginData?.[message.pluginId] as { compatibility?: { skills?: unknown } } | undefined)?.compatibility
        : undefined;
      if (message.pluginId !== activePlugin.id || activePlugin.compatibility?.skills !== true || frozenCompatibility?.skills !== true) {
        return '该回合的工作台未声明支持 Skill，请退出工作台后再编辑。';
      }
    }
    return '';
  },
  applyDraft: draft => {
    pageQuestionChoice.clear();
    pastedText.setValue(draft.text, { detectImageMode: !draft.videoDraft && !draft.rewoundCommand, replaceAll: true });
    state.draft = draft.text;
    state.draftSource = draft.requestSource;
    state.rewoundCommand = draft.rewoundCommand;
    state.videoDraft = draft.videoDraft;
    state.draftPageTarget = draft.rewoundCommand?.pageCommand.target ? { ...draft.rewoundCommand.pageCommand.target } : null;
    state.attachments = draft.attachments;
    state.directModelRequest = '';
    state.lastSentFingerprint = '';
    state.lastQueuedSendId = '';
    state.lastSentAt = 0;
    renderAttachments();
    state.suppressedWebSelection = null;
    setPageSelection(draft.selection, { restored: true });
    resizeInput();
    input.focus();
    updateComposer();
  },
  saveConversation: conversation => saveCurrent({ required: true, conversation }),
  onChanged: () => renderConversation(),
});
const conversationExport = createExportController({ notify: toast,
  download: createExportDownloader({ download: options => chrome.downloads.download(options) }) });
const imagePreview = createImagePreview({ document, onError: toast, fallbackFocus: () => input,
  collectGallery: trigger => collectImagePreviewGallery(trigger, {
    attachmentList: trigger?.closest<HTMLElement>('.selection-chat-images') ?? $('#attachment-list'),
    getVisualContextSummary: id => state.conversation?.messages.find(message => message.id === id)?.visualContextSummary,
  }),
});
const conversationFind = createConversationFind({
  view: conversationView, messages: messagesElement, getConversation: () => state.conversation,
  getFollow: () => state.followToPage, setFollow: value => { state.followToPage = value; },
  reveal: id => { cancelPendingWindowLoad(); ensureMessageVisible(id); },
});
const textPreview = createTextPreview({ document, onError: toast, fallbackFocus: () => input });
// The application always receives one complete draft, including folded spans.
const pastedText: ReturnType<typeof createImageDraft<ReturnType<typeof createPastedTextDraft>>> = createImageDraft(createPastedTextDraft({ input, container: $('#pasted-text-list')!,
  canEdit: () => !input.readOnly && !input.disabled,
  notify: message => toast(message, 'error'),
  onPreview: value => textPreview.open(value),
  onFold: (id, text) => draftActions.onFold(id, text),
  beforeRemove: saved => {
    const { draftSource, rewoundCommand, draftPageTarget } = state;
    return () => draftActions.undoText(saved, '已移除长文本', () => {
      Object.assign(state, { draftSource, rewoundCommand, draftPageTarget });
      updateComposer();
    });
  },
  onChange: createComposerDraftChange({ state, getDraft: () => pastedText.getValue(), resizeInput, updateComposer }),
}));
const composerView = createComposerView({
  root: $('#composer')!, input, resizeInput,
  closeMenus() { slashCommands.close(); tabMention.close(); composerAddMenu?.close(); },
});
const draftActions = createDraftActions({
  input, bar: $('#draft-action')!, editor: pastedText,
  scope: () => JSON.stringify([state.conversation?.id, state.draftRevision, state.videoDraft != null, pastedText.enabled,
    state.fundMode, state.fundSkillId, agentSlot?.isMode(), pluginPanel?.interactionToken(), state.attachments.map(a => a.id)]),
  allowSuggestions: () => !input.readOnly && !input.disabled && !state.videoDraft && !pastedText.enabled
    && !state.rewoundCommand && !agentSlot?.isMode(),
});
const resumeDraft = $<HTMLButtonElement>('#resume-draft')!;
const clearDraftButton = $<HTMLButtonElement>('#clear-draft')!;
let draftClearRevision = 0;
const conversationDrafts = createConversationDrafts({
  state, editor: pastedText, input, resizeInput,
  getVerificationTarget: () => fundVerificationDraft?.conversation === state.conversation ? fundVerificationDraft?.target ?? null : null,
  getFundWorkflow: () => fundModeUi.getWorkflowId(),
  restoreFundSkill(id, target, workflow) {
    if (state.fundMode && (state.fundSkillId !== id || fundModeUi.getWorkflowId() !== workflow)) fundModeUi.setSkill(id, workflow);
    fundVerificationDraft = state.fundMode && target ? { conversation: state.conversation, target } : null;
  },
});
function refreshDraftView() {
  renderAttachments();
  renderPageSelection();
  updateComposer();
  input.focus({ preventScroll: true });
}
resumeDraft.addEventListener('click', () => {
  if (input.readOnly || state.preparingAttachments || agentSlot?.isMode() || pluginPanel?.current() || !conversationDrafts.resume()) return;
  refreshDraftView();
});
function draftLocked() {
  return input.readOnly || input.disabled || state.preparingAttachments;
}
clearDraftButton.addEventListener('click', () => {
  if (draftLocked() || clearDraftButton.hidden) return;
  const agent = agentSlot?.isMode();
  const target = state.activePageSignal;
  const skillId = state.conversationSkill?.id;
  if (agent && !agentSlot.setMode(false, { silent: true })) return toast('请先结束页面操作，再清空输入框。');
  draftClearRevision++;
  pageQuestionChoice.clear();
  draftActions.clear();
  slashCommands.close();
  tabMention.close();
  composerAddMenu?.close();
  const cleared = conversationDrafts.clear();
  refreshDraftView();
  draftActions.undoRemoval('已清空输入框', () => {
    if (agent && !agentSlot.setMode(true, { silent: true })) return;
    if (cleared.restore()) refreshDraftView();
  }, () => !draftLocked() && cleared.valid() && skillId === state.conversationSkill?.id
    && (!agent || (!state.disablePageContext && target?.tabId === state.activePageSignal?.tabId
      && target?.url === state.activePageSignal?.url && target?.documentId === state.activePageSignal?.documentId)));
});
const sourceIcons = createSourceIconFallback({ root: document });
let diagnosticExportBusy = false;
let diagnosticFeedbackOwner: { conversationId: string; messageId: string | null } | null = null;
const diagnosticExporter = createDiagnosticExporter({ collect: collectDiagnosticLogs,
  download: createExportDownloader({ download: options => chrome.downloads.download(options) }),
  notify: (text, kind) => {
    const owner = diagnosticFeedbackOwner;
    const feedback = owner?.messageId && owner.conversationId === state.conversation?.id
      ? messagesElement.querySelector(`[data-message-id="${CSS.escape(owner.messageId)}"] .message-diagnostic-feedback`) : null;
    if (feedback) feedback.textContent = text;
    else toast(text, kind);
  },
});
async function exportConversationDiagnostics(conversationId: string, messageId: string | null = null) {
  if (diagnosticExportBusy || !conversationId) return;
  diagnosticExportBusy = true;
  diagnosticFeedbackOwner = { conversationId, messageId };
  try { await diagnosticExporter.exportToday({ conversationId }); }
  finally { diagnosticExportBusy = false; }
}
const markdownDownloader = createExportDownloader({ download: options => chrome.downloads.download(options) });
const exportFundReport = createFundReportExporter({
  download: markdownDownloader,
  openPrintView: () => window.open('about:blank', '_blank'),
  notify: toast,
});
const conversationExportMenu = createConversationExportMenu({
  button: $<HTMLButtonElement>('#export-selected')!, menu: $('#conversation-export-menu')!,
  getState: () => ({ conversationId: state.conversation?.id, diagnosticBusy: diagnosticExportBusy,
    markdownBlocked: Boolean(state.generatingId || agentSlot?.isBusy() || state.isSubmitting
      || state.compressing || agentTaskRestart.isPending()),
    hasTurns: state.conversation?.messages.some(message => message.role === 'user') }),
  beforeOpen: () => messageCopy.close(), notify: toast,
  onSelect: (kind, conversationId, trigger, operation) => kind === 'markdown'
    ? exportChat(conversationId, operation)
    : kind === 'diagnostics'
    ? exportConversationDiagnostics(conversationId)
    : conversationExport.open(state.conversation, trigger),
});
const removeRuntimeDiagnostics = installRuntimeDiagnostics(window, recordDiagnostic);
void flushDiagnostics();

hydrateIcons();

function escapeHtml(value: unknown) {
  return plainText(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]!);
}

function safeHttpUrl(value: string | URL | undefined) {
  try {
    const url = new URL(value!);
    return includes(['http:', 'https:'], url.protocol) ? url.href : '';
  } catch {
    return '';
  }
}

function hasVision() {
  return Boolean(activeChatProfile()?.supportsVision);
}

function applyTheme(theme: unknown) {
  paintTheme(document, $<HTMLButtonElement>('#theme-toggle'), theme);
}

async function toggleTheme() {
  if (welcomeView.togglePixelTheme()) return;
  const currentTheme = document.documentElement.dataset.theme || 'light';
  const nextTheme = currentTheme === 'dark' ? 'light' : 'dark';
  transitionTheme(document, $<HTMLButtonElement>('#theme-toggle'), nextTheme);
  if (globalThis.chrome?.storage?.local) {
    await chrome.storage.local.set({ theme: nextTheme });
  }
}

function activeChatProfile() {
  return activeModel(state.config, state.selectedModelId);
}

function chatRequestProfile(modelId = state.selectedModelId, effort = state.selectedEffort, { allowDefaultModel = false } = {}) {
  const profile = requestProfile(state.config, { modelId, effort, exactModel: !allowDefaultModel });
  if (profile) profile.providerScope = state.accountSession?.mode === 'account' ? 'account' : 'local';
  return profile;
}

function syncConversationModel() {
  const selection = resolveConversationModel(state.config, state.conversation, draftModelSelection);
  state.selectedModelId = selection.modelId;
  state.selectedEffort = selection.effort;
}

function activeSkillBarState() {
  if (state.attachments.some(item => item.type === 'skill')) {
    return { mode: 'turn', activeSkill: null };
  }
  if (state.conversationSkill) {
    return { mode: 'conversation', activeSkill: state.conversationSkill };
  }
  return { mode: '', activeSkill: null };
}

function composerModeSnapshot() {
  const turnSkill = state.attachments.find(item => item.type === 'skill');
  const skillName = turnSkill?.skill?.name || state.conversationSkill?.name || '';
  const skillScope = turnSkill ? 'turn' : state.conversationSkill ? 'conversation' : '';
  return {
    hasTabReferences: state.attachments.some(isTurnScopedTabReference),
    pluginName: pluginPanel?.current()?.name,
    pluginCompatibility: pluginPanel?.current()?.compatibility,
    skillName,
    skillScope,
    fundMode: Boolean(state.fundMode),
    imageMode: Boolean(typeof pastedText !== 'undefined' && pastedText?.enabled),
    agentMode: Boolean(typeof agentSlot !== 'undefined' && (agentSlot?.isMode() || agentSlot?.isBusy())),
    videoMode: Boolean(state.videoDraft || (state.rewoundCommand?.pageCommand.kind === 'video-notes'
      && state.rewoundCommand.conversationId === state.conversation?.id)),
  };
}

function composerModeBlockReason(target: Parameters<typeof modeConflictReason>[0], targetPluginCompatibility?: Parameters<typeof modeConflictReason>[2]) {
  return modeConflictReason(target, composerModeSnapshot(), targetPluginCompatibility);
}

function captureComposerAsyncScope() {
  return { conversationId: state.conversation?.id, pluginToken: pluginPanel?.interactionToken() ?? '', clearRevision: draftClearRevision };
}

function ownsComposerAsyncScopeNow(owner: ReturnType<typeof captureComposerAsyncScope>) {
  return ownsComposerAsyncScope(owner, captureComposerAsyncScope());
}

function renderComposerSkill() {
  const bar = $('#composer-skill-bar');
  if (!bar) return;
  const { mode, activeSkill } = activeSkillBarState();
  renderComposerSkillBar({ root: bar, activeSkill, mode });
}

function syncConversationSkill() {
  state.conversationSkill = state.conversation
    ? normalizeConversationSkill(state.conversation.activeSkill)
    : draftConversationSkill;
  renderComposerSkill();
  if (typeof composerAddMenu !== 'undefined') composerAddMenu?.sync?.();
}

function rememberConversationSkill(snapshot: Parameters<typeof createConversationSkillSnapshot>[0]) {
  const next = snapshot ? createConversationSkillSnapshot(snapshot) : null;
  const conversation = state.conversation;
  if (conversation) {
    if (next) conversation.activeSkill = next;
    else delete conversation.activeSkill;
    const pending = conversationSaver.savePreference(conversation, 'activeSkill');
    conversationSkillSave = pending;
    void pending.then(() => { if (conversationSkillSave === pending) conversationSkillSave = null; });
  } else {
    draftConversationSkill = next;
  }
  syncConversationSkill();
  scheduleContextUsageRefresh();
}

function rememberConversationFundMode(active: boolean) {
  const conversation = state.conversation;
  if (!conversation?.messages?.length) return;
  if (conversation.fundMode === active) return;
  conversation.fundMode = active;
  const pending = conversationSaver.savePreference(conversation, 'fundMode');
  conversationFundModeSave = pending;
  void pending.then(() => { if (conversationFundModeSave === pending) conversationFundModeSave = null; });
}

function persistLastActiveConversation(conversationId: string | null) {
  persistLastActiveConversationValue(chrome.storage?.local, conversationId);
}

const { showConversation: displayConversation, renderPreviousChatButton } = createPreviousConversationView({
  state, previousChatWrap, previousChatBtn, previousChatTip,
  getPreviousConversation: () => previousConversationSwitch,
  setPreviousConversation: value => { previousConversationSwitch = value; },
  clearDraftOverrides() {
    draftModelSelection = null;
    draftConversationSkill = null;
    promptOptimizer?.reset();
  },
  isHistoryBusy: () => historyMutationBusy,
  getAgentSlot: () => agentSlot,
  getFundModeUi: () => fundModeUi,
  getPastedText: () => pastedText,
  toggleModelDropdown, persistLastActiveConversation, recentContextUsage, syncConversationModel, syncConversationSkill,
});

function showConversation(conversation: Conversation | null | undefined) {
  const switched = state.ready && state.conversation?.id !== conversation?.id;
  if (switched) {
    pageQuestionChoice.clear();
    slashCommands.close();
    tabMention.close();
    draftActions.clear();
    composerView.reset();
    conversationDrafts.leave();
    if (agentSlot.isMode() && !agentSlot.isBusy()) agentSlot.setMode(false, { silent: true });
  }
  displayConversation(conversation);
  if (switched) conversationDrafts.enter();
  renderQueueBar();
  void pluginPanel?.showConversation(conversation);
}

function rememberConversationModel(model: Parameters<typeof modelSelectionFor>[0], effort?: string) {
  const selection = modelSelectionFor(model, effort);
  const conversation = state.conversation;
  if (conversation) {
    conversation.modelSelection = selection;
    const pending = conversationSaver.savePreference(conversation, 'modelSelection');
    modelSelectionSave = pending;
    void pending.then(() => { if (modelSelectionSave === pending) modelSelectionSave = null; });
  } else draftModelSelection = selection;
  syncConversationModel();
  updateComposer();
  renderQueueBar();
}

function promptForConversationModel() {
  const trigger = $<HTMLButtonElement>('#model-trigger');
  if (!trigger?.disabled && !historyMutationBusy) {
    toggleModelDropdown(true);
    trigger?.focus({ preventScroll: true });
  }
}

function renderModelSwitcher() {
  return renderModelSwitcherView({
    config: state.config,
    selectedModelId: state.selectedModelId,
    selectedEffort: state.selectedEffort,
    generating: Boolean(state.generatingId || state.isSubmitting || state.compressing || historyMutationBusy || agentSlot?.isBusy()),
    onClose: () => toggleModelDropdown(false),
  });
}

function renderContextChip() {
  const chip = $('#context-chip');
  if (chip) chip.hidden = true;
}

function renderPageSelection() {
  const chip = $('#selection-chip')!;
  if (state.pageSelection?.source === 'conversation' && state.pageSelection.webpageSelection) {
    const { webpageSelection: attachedWeb, ...quoteOnly } = state.pageSelection;
    state.webpageSelection = attachedWeb ? normalizePageSelection(attachedWeb) as SidepanelSelection | null : null;
    state.pageSelection = quoteOnly;
  }
  const selection = state.pageSelection;
  if (selection?.source === 'conversation' && !state.articleQuoteDraftOwnerId) state.articleQuoteDraftOwnerId = state.conversation?.id || '';
  if (selection?.source !== 'conversation') state.articleQuoteDraftOwnerId = null;
  if (typeof articleQuoteView !== 'undefined') articleQuoteView.sync();
  const webSelection = selection?.source === 'conversation'
    ? (state.webpageSelection || null)
    : (selection?.text ? selection : (state.webpageSelection?.text ? state.webpageSelection : null));
  chip.hidden = pastedText.enabled || !webSelection?.text;
  if (!webSelection?.text) return;
  const preview = trim(webSelection.text.replace(/\s+/g, ' '));
  const visualLabel = webSelection.visuals?.length ? ` · 含 ${webSelection.visualCount || webSelection.visuals.length} 张图片` : '';
  $('#selection-chip-title')!.textContent = `网页选区${visualLabel} · ${preview.slice(0, 34)}${preview.length > 34 ? '…' : ''}`;
  $('#selection-chip-preview')!.textContent = webSelection.title
    ? `来自：${webSelection.title}`
    : webSelection.url || '当前网页';
  chip.title = preview;
  const locateButton = $('#locate-selection');
  if (locateButton) locateButton.title = `点击定位到页面选中内容 · ${preview}`;
}

const welcomeView = createWelcomeView($('#welcome')!);
function openOptionsAt(mode: OptionsNavigationTarget = '') {
  void openOptionsTarget(mode);
}
async function applyLoggedInSession(session: AccountSession | null, loginResult: { profile?: { models?: readonly unknown[] } } | null = null) {
  state.accountSession = session;
  const latestConfig = await getProviderConfig();
  if (latestConfig) {
    configRevision++;
    state.config = normalizeProviderConfig(latestConfig);
    syncConversationModel();
    updatePageToolbar();
    updateComposer();
  }
  renderAccountStatus();
  renderLocalPrompt();
  const count = Array.isArray(loginResult?.profile?.models) ? loginResult.profile.models.length : (state.config?.models?.length || 0);
  if (loginResult) {
    toast(`已登录并同步 ${count} 个可用模型。`);
  } else {
    toast(`已切回账号模式（${count} 个可用模型）。`);
  }
}

const accountLoginModal = createAccountLoginModal({
  onSuccess: applyLoggedInSession,
});

const onboardingCard = createOnboardingCard({
  host: $('#welcome-onboarding'),
  onOpenOptions: (mode) => openOptionsAt(mode),
  onRequestLogin: () => accountLoginModal.open(),
  onResumeAccount: async () => {
    const resumed = await switchToAccountMode();
    if (!resumed?.ok) {
      accountLoginModal.open();
      return;
    }
    await applyLoggedInSession(resumed.session);
    try {
      const synced = await syncAccountProfile({ signal: startupController?.signal }) as Awaited<ReturnType<typeof syncAccountProfile>> & { changed?: boolean; providerConfig?: ProviderConfig };
      if (synced?.session) {
        state.accountSession = synced.session as AccountSession;
        if (synced.changed && synced.providerConfig) {
          configRevision++;
          state.config = normalizeProviderConfig(synced.providerConfig);
          syncConversationModel();
          updatePageToolbar();
          updateComposer();
        }
        renderAccountStatus();
      }
    } catch {}
  },
});
function syncOnboardingCard() {
  if (typeof onboardingCard === 'undefined') return false;
  return onboardingCard.sync({
    config: state.config,
    accountSession: state.accountSession,
    hasConversation: Boolean(state.conversation?.messages?.length),
  });
}
let cachedTemplates = decodeTemplates(undefined);
function libraryTopics(){return homeTopics(joinPrompts(cachedTemplates,state.welcomeTopics))}
function renderWelcomePrompts() {
  welcomeView.render(welcomePromptsFor(state.activePageSignal || {}, { topics: libraryTopics() }));
}

function setPageSelection(
  value: Parameters<ReturnType<typeof createPageSelectionControls>['setPageSelection']>[0],
  options?: Parameters<ReturnType<typeof createPageSelectionControls>['setPageSelection']>[1],
) { return pageSelectionControls.setPageSelection(value, options); }

function activeWebSelection() { return pageSelectionControls.activeWebSelection(); }

function clearWebSelection(targetSelection: SidepanelSelection | null = null) { return pageSelectionControls.clearWebSelection(targetSelection); }

function clearPageSelection() { return pageSelectionControls.clearPageSelection(); }

function renderAttachments() {
  renderAttachmentList(state.attachments);
  renderComposerSkill();
  $<HTMLButtonElement>('#attach-button')!.disabled = state.preparingAttachments;
  scheduleContextUsageRefresh();
}

function toggleAttachMenu(open = $('#attach-menu')!.hidden) {
  if (open) return composerAddMenu?.open();
  composerAddMenu?.close();
}

async function addAttachments(files: Iterable<File> | ArrayLike<File> | null | undefined, kind?: string | null, extra: Partial<Attachment> | null = null,
  isScopeCurrent?: () => boolean) {
  const selected = Array.from(files || []);
  if (!selected.length || state.generatingId || state.isSubmitting || agentSlot?.isBusy()) return 0;
  const errorForDraft = (fileKind: string) => pastedText.enabled && fileKind !== 'image' ? '生成图片只支持添加参考图。'
    : attachmentInputError(fileKind, { agentMode: agentSlot?.isMode(), supportsVision: pastedText.enabled || hasVision() });
  const error = kind && errorForDraft(kind);
  if (error) { toast(error, 'error'); return 0; }
  const operation = visualPreparation.start();
  const conversationId = state.conversation?.id;
  toggleAttachMenu(false);
  let added = 0;
  try {
    for (const file of selected) {
      try {
        const fileKind = kind || composerFileKind(file);
        const initialError = errorForDraft(fileKind);
        if (initialError) throw new Error(initialError);
        const prepared = await prepareComposerFile(file, fileKind, operation, isScopeCurrent);
        operation.check();
        if (!prepared) continue;
        if (isScopeCurrent && !isScopeCurrent()) return added;
        if (extra && typeof extra === 'object') Object.assign(prepared, extra);
        const currentError = errorForDraft(fileKind);
        if (currentError) throw new Error(currentError);
        if (pastedText.enabled) imageReferenceForGeneration([...state.attachments, prepared]);
        const limit = pastedText.enabled ? 1 : agentSlot?.isMode() ? 3 : ATTACHMENT_LIMIT;
        if (state.attachments.length >= limit) { toast(`每条消息最多添加 ${limit} 个附件。`); break; }
        const next = mergeAttachments(state.attachments, [prepared]);
        if (next.length === state.attachments.length) { toast(`“${prepared.name}”已经添加。`); continue; }
        operation.check();
        state.attachments.push(prepared);
        if (!added) readingCompanion.receive(conversationId);
        added += 1;
      } catch (error) {
        if ((error as Error).name === 'AbortError') throw error;
        toast((error as Error).message || `无法读取 ${file.name}。`, 'error');
      }
    }
    if (added) input.focus();
    return added;
  } catch (error) { if ((error as Error).name !== 'AbortError') toast((error as Error).message, 'error'); }
  finally { operation.finish(); void processQueue(); }
  return 0;
}

async function captureVisiblePage() {
  if (!hasVision()) {
    toggleAttachMenu(false);
    return;
  }
  if (state.generatingId || state.preparingAttachments) return;
  toggleAttachMenu(false);
  await captureVisualContext({ scope: 'viewport' });
}

type CapturePageResponse = NonNullable<Parameters<typeof normalizeVisualCapture>[0]> & {
  error?: string; title?: string; url?: string; truncated?: boolean;
  captureChunks?: (NonNullable<Parameters<typeof stitchPlanForCaptures>[1]>[number] & { dataUrl?: string })[];
  chunks?: (NonNullable<Parameters<typeof stitchPlanForCaptures>[1]>[number] & { dataUrl?: string })[];
  plan?: NonNullable<Parameters<typeof stitchPlanForCaptures>[0]> & { truncated?: boolean };
};

async function captureVisualContext({
  scope = 'viewport',
  silent = false,
  returnCaptures = false,
  commit = true,
} = {}) {
  if (!hasVision()) {
    if (!silent) toast('当前模型未标记视觉能力。请切换到视觉模型后读取页面画面。', 'error');
    return returnCaptures ? [] : undefined;
  }
  if (state.generatingId || state.preparingAttachments) return returnCaptures ? [] : undefined;
  if (state.attachments.length >= 6) {
    if (!silent) toast('每条消息最多添加 6 个附件。');
    return returnCaptures ? [] : undefined;
  }
  const conversationId = state.conversation?.id;
  state.preparingAttachments = true;
  renderAttachments();
  updatePageToolbar();
  state.preparingAttachments = !silent;
  let fallbackReason = '';
  let preparedCaptures: ImageAttachment[] = [];
  try {
    const page = normalizePageContext(state.pendingPage || state.conversation?.pageContext);
    let captures: Array<Partial<ReturnType<typeof normalizeVisualCapture>[number]> & { dataUrl: string }> = [];
    try {
      const response: CapturePageResponse = await chrome.runtime.sendMessage({
        type: 'CAPTURE_PAGE_VISUAL_CONTEXT',
        scope,
        maxImages: scope === 'page' ? 2 : 1,
        maxEdge: 1600,
      });
      if (response?.error) throw new Error(response.error);
      if (response?.chunks?.length || response?.captureChunks?.length) {
        const captureData = response.captureChunks?.length ? response.captureChunks : response.chunks;
        const dataUrls = captureData!
          .map((chunk) => safeAttachmentDataUrl(String(chunk?.dataUrl || '')))
          .filter(Boolean);
        const plan = stitchPlanForCaptures(response.plan, response.chunks || captureData);
        if (plan && dataUrls.length) {
          const dataUrl = await stitchCapturedPage(plan, dataUrls, {
            maxBytes: 2 * 1024 * 1024,
            quality: 0.8,
          });
          captures = normalizeVisualCapture({ dataUrl, scope: 'page', fullPage: true }, {
            pageTitle: response.title || page?.title,
            pageUrl: response.url || page?.url,
            scope: 'page',
            fullPage: true,
          });
          if (response.plan?.truncated || response.truncated) {
            fallbackReason = '页面较长，视觉上下文已截断';
          }
        }
      } else {
        captures = normalizeVisualCapture(response, {
          pageTitle: page?.title,
          pageUrl: page?.url,
          scope,
          fullPage: scope === 'page',
        });
      }
    } catch (error) {
      fallbackReason = (error as Error | null | undefined)?.message || '视觉截图接口失败';
    }
    if (!captures.length && scope === 'page') {
      try {
        const result: CapturePageResponse = await chrome.runtime.sendMessage({
          type: 'CAPTURE_FULL_PAGE',
          options: { maxBytes: 2 * 1024 * 1024, maxWidth: 1600, maxHeight: 12000, maxChunks: 12 },
        });
        if (result?.error) throw new Error(result.error);
        const captureData = result?.captureChunks?.length ? result.captureChunks : (result?.chunks || []);
        const chunks = captureData.slice(0, 12)
          .map((chunk) => safeAttachmentDataUrl(String(chunk?.dataUrl || '')))
          .filter(Boolean);
        const plan = stitchPlanForCaptures(result?.plan, result?.chunks || captureData);
        if (plan && chunks.length) {
          const stitchPlan = {
            ...plan,
            chunks: plan.chunks.slice(0, chunks.length),
          };
          const dataUrl = await stitchCapturedPage(stitchPlan, chunks, {
            maxBytes: 2 * 1024 * 1024,
            quality: 0.8,
          });
          captures = normalizeVisualCapture({ dataUrl, scope: 'page' }, {
            pageTitle: result.title || page?.title,
            pageUrl: result.url || page?.url,
            scope: 'page',
            fullPage: true,
          });
        }
      } catch (error) {
        fallbackReason = (error as Error).message || '全页截图失败';
      }
    }
    if (!captures.length) {
      const response = await chrome.runtime.sendMessage({ type: 'CAPTURE_ACTIVE_TAB' });
      if (response?.error) throw new Error(response.error);
      const dataUrl = safeAttachmentDataUrl(String(response?.dataUrl || ''));
      if (!dataUrl) throw new Error('截图格式不受支持。');
      captures = [{
        dataUrl,
        pageTitle: page?.title || '',
        pageUrl: page?.url || '',
        scope: 'viewport',
        fullPage: false,
      }];
      fallbackReason ||= '当前仅能截取可见画面';
    }
    const available = Math.max(0, 6 - state.attachments.length);
    const addedAttachments: ImageAttachment[] = [];
    for (const capture of captures.slice(0, available)) {
      const prepared = prepareImageDataUrl(capture.dataUrl, {
        name: `${capture.scope === 'figure' ? '图表' : '页面'}视觉-${formatTime(now()).replace(':', '')}.jpg`,
        pageTitle: capture.pageTitle || page?.title || '',
        pageUrl: capture.pageUrl || page?.url || '',
        source: 'page-visual-context',
      });
      const added = {
        ...prepared,
        figureId: capture.figureId || '',
        caption: capture.caption || '',
        section: capture.section || [],
        nearby: capture.nearby || '',
        scope: capture.scope || scope,
        fullPage: Boolean(capture.fullPage),
      };
      addedAttachments.push(added);
    }
    preparedCaptures = addedAttachments;
    if (commit && addedAttachments.length) {
      state.attachments.push(...addedAttachments);
      readingCompanion.receive(conversationId);
    }
    renderAttachments();
    updateComposer();
    input.focus();
    const added = Math.min(available, captures.length);
  if (!silent && commit) {
      toast(added
        ? `已添加 ${added} 张页面画面${fallbackReason ? `（${fallbackReason}）` : '，将随下一条提问发送'}。`
        : '没有可添加的页面画面。');
    }
    return returnCaptures ? preparedCaptures : undefined;
  } catch (error) {
    if (!silent) toast((error as Error).message || '页面视觉读取失败，文字阅读不受影响。', 'error');
    return returnCaptures ? [] : undefined;
  } finally {
    state.preparingAttachments = false;
    renderAttachments();
    updateComposer();
    updatePageToolbar();
  }
}

/**
 * Ask the selected model whether this turn needs visual evidence. The local
 * preflight keeps ordinary text-only questions from paying for an extra call.
 * Any routing or capture error degrades silently to the existing text path.
 */
type PanelConversation = import('../types/domain.ts').Conversation;
type PanelPage = import('../types/domain.ts').PageContext;
type PanelMessage = import('../types/domain.ts').Message;
type PanelImage = import('../types/domain.ts').ImageAttachment;
type PanelAttachment = import('../types/domain.ts').Attachment;
type PanelReadableTab = import('./features/page-reading/page-control-state.ts').ReadableTab;
type PanelVisualRun = NonNullable<NonNullable<Parameters<import('../types/slots.ts').VisualSlot['resolve']>[2]>['modelRun']>;
type PanelPageInput = Parameters<typeof normalizePageContext>[0];
type PanelFigurePick = NonNullable<Parameters<typeof findFigureForPick>[1]> & import('../types/domain.ts').PageTarget & {
  rect?: Parameters<typeof cropImageDataUrl>[1];
  viewport?: NonNullable<Parameters<typeof cropImageDataUrl>[2]>['viewport'];
};
type PanelContextOptions = { beforeAssistantId?: string };
type PanelCompanionSnapshot = Parameters<typeof readingCompanion.project>[0];
type PanelWindowDirection = 'older' | 'newer';
type PanelSourceTabOptions = { url?: string; tabId?: number; timeoutMs?: number };
type PanelSourceTab = { tab: chrome.tabs.Tab; opened: boolean; sameOriginalTab: boolean };
type PanelSaveStatus = Partial<Pick<PanelConversation, 'writeRevision' | 'syncStatus' | 'syncError' | 'syncDirectoryName'>>;
type PanelSaveOptions = { required?: boolean; conversation?: PanelConversation | null; agentMessage?: PanelMessage | null; pendingAgentId?: string };

async function autoVisualAttachments(question: string, page: PanelPage | null | undefined, signal: AbortSignal | null = null, modelRun: PanelVisualRun | null = null): Promise<PanelImage[]> {
  return resolveAutoVisualAttachments(question, page, signal, modelRun);
}

async function captureSelectedFigure() {
  if (!hasVision()) {
    toggleAttachMenu(false);
    toast('当前模型不支持视觉，无法截取图表。请先切换到标记了“视觉”的模型。', 'error');
    return;
  }
  if (state.generatingId || state.preparingAttachments) return;
  toggleAttachMenu(false);
  try {
    const started = await chrome.runtime.sendMessage({ type: 'START_FIGURE_PICKER' });
    if (started?.error) throw new Error(started.error);
    toast('在网页中点击一张图表或图片即可截取，按 Esc 取消。');
  } catch (error) {
    toast((error as Error).message || '无法开始选择图表。', 'error');
  }
}

async function captureFigurePick(pick: PanelFigurePick | null | undefined) {
  if (!pick?.rect || state.generatingId || state.preparingAttachments) return;
  if (!hasVision()) {
    toast('当前模型不支持视觉，已取消图表截图。', 'error');
    return;
  }
  const conversationId = state.conversation?.id;
  state.preparingAttachments = true;
  renderAttachments();
  try {
    const shot = await chrome.runtime.sendMessage({ type: 'CAPTURE_ACTIVE_TAB', tabId: pick.tabId, expectedUrl: pick.url, documentId: pick.documentId });
    if (shot?.error) throw new Error(shot.error);
    const dataUrl = await cropImageDataUrl((shot as { dataUrl: string }).dataUrl, pick.rect, { viewport: pick.viewport });
    const page = normalizePageContext((state.pendingPage || state.conversation?.pageContext) as PanelPageInput);
    const matched = findFigureForPick(page, pick);
    const prepared = prepareImageDataUrl(dataUrl, {
      name: `图表截图-${formatTime(now()).replace(':', '')}.jpg`,
      pageTitle: pick.title || '',
      pageUrl: pick.url || '',
    });
    if (state.attachments.length >= 6) throw new Error('每条消息最多添加 6 个附件。');
    state.attachments.push({
      ...prepared,
      label: pick.label || '',
      figureId: matched?.id || pick.figureId || '',
      caption: matched?.caption || pick.caption || pick.label || '',
      section: matched?.section || [],
      nearby: matched?.nearby || '',
      scope: 'figure',
    } as PanelImage & { label: string });
    readingCompanion.receive(conversationId);
    renderAttachments();
    updateComposer();
    input.focus();
    toast(`已截取：${pick.label || '图表'}`);
  } catch (error) {
    toast((error as Error).message || '图表截图失败。', 'error');
  } finally {
    state.preparingAttachments = false;
    renderAttachments();
    updateComposer();
  }
}

function activeContextWindow() {
  return contextWindowFor(activeChatProfile(), state.config);
}

function recentContextUsage() {
  return contextUsageTracker.get(state.conversation)
    || persistedProviderUsage(state.conversation, activeChatProfile() || {}, state.config);
}

function currentContextUsage({ beforeAssistantId }: PanelContextOptions = {}) {
  const recent = recentContextUsage();
  if (state.contextUsageScope === 'request' && recent) return recent;
  const webSel = activeWebSelection();
  const effectiveSelection = state.pageSelection?.source === 'conversation' && webSel?.text
    ? { ...state.pageSelection, webpageSelection: webSel }
    : (state.pageSelection || webSel);
  const allowConversationSkill = !pastedText.enabled && !state.fundMode
    && !(typeof agentSlot !== 'undefined' && (agentSlot?.isMode() || agentSlot?.isBusy()));
  return estimateDraftContext({ conversation: state.conversation!, beforeAssistantId,
    draft: state.draft,
    attachments: effectiveTurnAttachments(state.attachments, state.conversationSkill, { allowConversationSkill }),
    selection: pastedText.enabled ? null : effectiveSelection,
    page: (state.pendingPage || state.conversation?.pageContext) as NonNullable<Parameters<typeof estimateDraftContext>[0]>['page'], target: state.activePageSignal,
    pageEnabled: !pastedText.enabled && !state.disablePageContext,
    independent: Boolean(normalizeDraftSource(state.draftSource)) || Boolean(state.directModelRequest && state.directModelRequest === state.draft),
    profile: activeChatProfile() || {}, config: state.config });
}

function scheduleContextUsageRefresh() {
  clearTimeout(contextUsageRefreshTimer!);
  contextUsageRefreshTimer = setTimeout(() => { contextUsageRefreshTimer = null; refreshContextUsage(); }, 180);
}

function renderStorageBadge() {
  const badge = $('#storage-badge')!;
  const temporary = state.conversation?.storage !== 'local';
  const badgeState = storageBadgeState(state.storageInfo, {
    temporary,
    conversationName: state.conversation?.messages?.length ? 'conversation' : '',
    syncStatus: state.conversation?.syncStatus,
    syncError: state.conversation?.syncError,
    directoryName: state.conversation?.syncDirectoryName,
  });
  badge.classList.toggle('local', !temporary);
  badge.classList.toggle('is-pending', state.conversation?.syncStatus === 'pending');
  badge.classList.toggle('is-error', state.conversation?.syncStatus === 'error');
  if (badge.dataset.symbol !== badgeState.icon) {
    badge.dataset.symbol = badgeState.icon;
    badge.querySelector('[data-storage-symbol]')!.innerHTML = icon(badgeState.icon);
  }
  const label = badge.querySelector('[data-storage-label]')!;
  if (label.textContent !== badgeState.label) label.textContent = badgeState.label;
  badge.title = badgeState.title;
  $('#save-conversation')!.hidden = !badgeState.saveVisible;
}

function setContextPanel(open: boolean) { return contextPanel.setContextPanel(open); }

function renderContextUsage(options?: PanelContextOptions) { return contextPanel.renderContextUsage(options); }

function refreshContextUsage(options?: PanelContextOptions) {
  renderContextUsage(options);
  return state.contextUsage;
}

function renderLocalPrompt() {
  const storageState = storageSetupState(state.storageInfo);
  const normalized = normalizeProviderConfig(state.config);
  const missingModel = !providerConfigUsable(normalized);
  const onboardingVisible = syncOnboardingCard();
  const setup = $('#setup-required')!;
  setup.hidden = (storageState.hidden && (!missingModel || onboardingVisible)) as boolean;
  if (setup.hidden) return;
  setup.dataset.storageAction = storageState.hidden ? 'settings' : storageState.action;
  setup.dataset.storageKind = storageState.hidden ? 'model' : storageState.kind;
  const symbol = storageState.hidden ? 'settings' : 'folder';
  if (setup.dataset.symbol !== symbol) {
    setup.dataset.symbol = symbol;
    setup.querySelector('[data-setup-symbol]')!.innerHTML = icon(symbol);
  }
  setup.querySelector('[data-setup-label]')!.textContent = storageState.hidden ? '先在设置中添加并启用一个模型' : storageState.title;
  setup.querySelector('button')!.textContent = storageState.action === 'reauthorize' ? '恢复权限' : '去设置';
}

const welcome = $('#welcome')!;
const conversationMotion = createConversationMotion({ view: conversationView, messages: messagesElement, welcome });
const readingDialog = createReadingDialog($<HTMLDialogElement>('#reading-dialog')!);
const readingPosition = createReadingPosition({
  view: conversationView, messages: messagesElement, back: $('#return-reading')!,
  latest: $('#scroll-latest')!,
  getConversation: () => state.conversation,
  pause: () => {
    cancelPendingWindowLoad();
    replyScroll.cancel();
    state.followToPage = false;
  },
  ensureVisible: id => ensureMessageVisible(id).found,
});
const replyScroll = createReplyScrollFollow({
  view: conversationView,
  getFollow: () => state.followToPage,
  setFollow: value => { state.followToPage = value; },
  canFollow: () => !messageWindow.current().hasNewer,
  onPosition: updateLatestVisibility,
  onUserScroll: distanceToBottom => {
    if (windowLoadBusy || Date.now() < windowLoadCooldownUntil || !state.conversation?.messages.length) return;
    const snapshot = messageWindow.current();
    if (snapshot.hasOlder && conversationView.scrollTop <= 120) scheduleWindowLoad('older');
    else if (snapshot.hasNewer && distanceToBottom <= 120) scheduleWindowLoad('newer');
  },
});
const replyText = createReplyTextBuffer({
  view: window,
  getConversation: () => state.conversation,
  isVisible: () => document.visibilityState !== 'hidden',
  paint: id => {
    updateStreamingMessage(id);
    turnNavigator.scheduleLayout();
  },
});
let renderedConversation: PanelConversation | null | undefined;

function replyBottomFollow(message: PanelMessage | undefined, wasStreaming: boolean) {
  if (replyScroll.isMoving() || (message?.content && !message.agent && (message.status === 'streaming' || wasStreaming))) {
    return replyScroll.follow;
  }
}

function imageLayoutForReply(message: PanelMessage | null | undefined, previousMessage?: PanelMessage | null) {
  if (message?.requestPhase !== 'generating-image') return undefined;
  return imageReplyLayout(previousMessage?.role === 'user' ? directImageForMessage(previousMessage)?.prompt : '');
}

function syncReplyReading(article: HTMLElement, conversation: PanelConversation, index: number) {
  const message = conversation.messages[index];
  if (message?.role !== 'assistant' || message.status === 'streaming') return;
  syncTurnMaterials(article, conversation.messages[index - 1], message, conversation.pageContext);
}

function syncReadingCompanion(assistant: PanelMessage | null | undefined = state.conversation?.messages.findLast((message: PanelMessage) => message.role === 'assistant'), terminal?: PanelCompanionSnapshot['terminal']) {
  const run = application.runner.active();
  const user = run?.ref && state.conversation?.id === run.ref.conversationId
    ? state.conversation!.messages.findLast((message: PanelMessage) => message.role === 'user' && message.id === run.ref!.userId) : null;
  readingCompanion.project({ conversationId: state.conversation?.id, assistant, user,
    run, pageRead: pageReadState.current(), terminal });
}

function cancelPendingWindowLoad() {
  if (windowLoadTimer !== null) {
    clearTimeout(windowLoadTimer);
    windowLoadTimer = null;
  }
  windowLoadBusy = '';
}

function renderMessageWindowBars(snapshot: ReturnType<typeof messageWindow.current>, hasMessages: boolean) {
  if (!messagesWindowTop || !messagesWindowBottom) return;
  if (!hasMessages) {
    messagesWindowTop.hidden = true;
    messagesWindowTop.replaceChildren();
    messagesWindowBottom.hidden = true;
    messagesWindowBottom.replaceChildren();
    return;
  }
  messagesWindowTop.hidden = !snapshot.hasOlder;
  if (!snapshot.hasOlder) {
    messagesWindowTop.replaceChildren();
  } else if (windowLoadBusy === 'older') {
    messagesWindowTop.innerHTML = '<button class="message-window-btn" type="button" disabled><span class="message-window-spinner" aria-hidden="true"></span><span>正在加载更早对话…</span></button>';
  } else {
    const batch = Math.min(TURN_LOAD_BATCH, snapshot.olderCount);
    messagesWindowTop.innerHTML = `<button class="message-window-btn" type="button" data-window-action="load-older">前面还有 ${snapshot.olderCount} 轮对话 · 加载更早 ${batch} 轮</button>`;
  }

  messagesWindowBottom.hidden = !snapshot.hasNewer;
  if (!snapshot.hasNewer) {
    messagesWindowBottom.replaceChildren();
  } else {
    const batch = Math.min(TURN_LOAD_BATCH, snapshot.newerCount);
    const newerLabel = windowLoadBusy === 'newer'
      ? '<span class="message-window-spinner" aria-hidden="true"></span><span>正在加载后续对话…</span>'
      : `后面还有 ${snapshot.newerCount} 轮对话 · 加载后续 ${batch} 轮`;
    messagesWindowBottom.innerHTML = `<button class="message-window-btn" type="button" data-window-action="load-newer"${windowLoadBusy === 'newer' ? ' disabled' : ''}>${newerLabel}</button><button class="message-window-btn is-primary" type="button" data-window-action="jump-latest">回到最新对话</button>`;
  }
}

function applyWindowLoad(direction: PanelWindowDirection) {
  cancelPendingWindowLoad();
  const conversation = state.conversation;
  if (!conversation?.messages?.length) return false;
  const result = direction === 'older'
    ? messageWindow.loadOlder(conversation)
    : messageWindow.loadNewer(conversation);
  if (!result.changed) {
    renderMessageWindowBars(result.snapshot, true);
    return false;
  }
  state.followToPage = false;
  windowLoadCooldownUntil = Date.now() + 260;
  renderConversation();
  return true;
}

function scheduleWindowLoad(direction: PanelWindowDirection, delayMs = 140) {
  if (windowLoadBusy === direction || !state.conversation?.messages?.length) return;
  cancelPendingWindowLoad();
  const ownerId = state.conversation.id;
  windowLoadBusy = direction;
  renderMessageWindowBars(messageWindow.current(), true);
  windowLoadTimer = setTimeout(() => {
    windowLoadTimer = null;
    if (state.conversation?.id !== ownerId) {
      windowLoadBusy = '';
      return;
    }
    applyWindowLoad(direction);
  }, delayMs);
}

function ensureMessageVisible(messageId: string | null | undefined) {
  if (!messageId || !state.conversation?.messages?.length) return { found: false, jumped: false };
  const result = messageWindow.focusMessage(state.conversation, messageId);
  if (!result.found) return { found: false, jumped: false };
  if (!result.changed) return { found: true, jumped: false };
  cancelPendingWindowLoad();
  state.followToPage = false;
  windowLoadCooldownUntil = Date.now() + 350;
  renderConversation({ skipRestore: true });
  conversationView.scrollTop = 0;
  conversationView.dataset.scrollRestoringUntil = String(Date.now() + 180);
  conversationView.dataset.scrollRestoringTarget = '0';
  return { found: true, jumped: true };
}

let reuseCandidate:PanelMessage|undefined;
let suggestReuse=false;
function paintReuseHint(article:HTMLElement,c:Conversation,m:PanelMessage){
  const old=article.querySelector('.pl-suggestion');
  if(!suggestReuse||m!==reuseCandidate||m!==c.messages.at(-1)){old?.remove();return}
  if(old){
    if(article.lastElementChild!==old)article.append(old);
    return;
  }
  const question=c.messages.at(-2);
  if(!question||question.role!=='user'||question.pluginId||question.agentTask||question.pageCommand||m.agent||m.pluginId||m.status!=='complete')return;
  const hint=reuseHint(question.displayContent??question.content);
  if(!hint)return;
  const row=document.createElement('div');row.className='pl-suggestion';
  row.textContent='下次也这样做？';
  const open=document.createElement('button'),skip=document.createElement('button');
  open.type=skip.type='button';open.textContent='提炼为'+hint;skip.textContent='不用了';
  skip.onclick=()=>{reuseCandidate=undefined;row.remove()};
  open.onclick=()=>{extractPrompt(c,m,hint==='技能'?'skill':'prompt');skip.click()};
  row.append(open,skip);article.append(row);
}
function renderConversation({ scroll = false, skipRestore = false } = {}) {
  const conversation: PanelConversation | null | undefined = state.conversation;
  const switched = renderedConversation?.id !== conversation?.id;
  const streaming = messagesElement.querySelector<HTMLElement>(':scope > [data-response-status="streaming"]');
  if (switched) {
    readingDialog.close();
    readingPosition.reset();
    replyScroll.reset();
    const outgoingId = streaming?.dataset.messageId;
    if (outgoingId && renderedConversation) updateStreamingMessage(outgoingId, renderedConversation, true);
    replyText.reset();
  }
  if (scroll || skipRestore) replyScroll.cancel();
  renderedConversation = conversation;
  if (state.rewoundCommand?.conversationId !== state.conversation?.id) state.rewoundCommand = null;
  videoTimestampNavigation?.sync();
  if (typeof articleSelectionMenu !== 'undefined') articleSelectionMenu.hide();
  if (typeof selectionChatSessions !== 'undefined') selectionChatSessions?.syncConversation(state.conversation?.id);
  if (state.pageSelection?.source === 'conversation' && state.articleQuoteDraftOwnerId
    && state.articleQuoteDraftOwnerId !== state.conversation?.id) {
    state.pageSelection = state.webpageSelection || null;
    state.articleQuoteDraftOwnerId = null;
  }
  const customTitle = historyOrganization?.titles?.[state.conversation?.id!];
  if (customTitle && state.conversation) state.conversation.title = customTitle;
  messageCopy.close();
  conversationExport.sync(conversation?.id);
  conversationExportMenu.sync(conversation?.id);
  imagePreview.sync(conversation?.id);
  textPreview.sync(conversation?.id);
  const viewPosition = captureViewPosition(conversationView, messagesElement);
  const motion = conversationMotion.begin(conversation);
  if (motion.scene === 'history') cancelPendingWindowLoad();
  if (scroll) {
    cancelPendingWindowLoad();
    messageWindow.snapToLatest(conversation);
  }
  const hasMessages = Boolean(conversation?.messages.length);
  const enteringWelcome = !hasMessages && !messagesElement.hidden;
  welcome.hidden = hasMessages;
  messagesElement.hidden = !hasMessages;
  welcomeView.setActive(!hasMessages && !state.fundMode && !pluginPanel?.current());
  if (typeof fundModeUi !== 'undefined') fundModeUi.syncView({ hasMessages });
  const heading = $('#conversation-title')!;
  const title = hasMessages ? conversation!.title || '新对话' : '';
  heading.hidden = !hasMessages;
  heading.textContent = title;
  heading.title = title;
  document.title = title ? `${title} - UNK AI` : 'UNK AI - 阅读与对话';
  const latestAssistant = [...(conversation?.messages || [])]
    .reverse()
    .find((message) => message.role === 'assistant');
  const latestMessageRole = conversation?.messages.at(-1)?.role || '';
  syncReadingCompanion(latestAssistant);
  const { snapshot: windowSnapshot, items: visibleItems } = messageWindow.sliceMessages(conversation);
  if (motion.scene === 'history') {
    disposeChartsIn(messagesElement);
    messagesElement.replaceChildren();
  }
  const existing = new Map([...messagesElement.children].map(article => [(article as HTMLElement).dataset.messageId, article as HTMLElement]));
  let cursor = messagesElement.firstElementChild;
  for (const { index, message } of visibleItems) {
    const article = existing.get(message.id) || document.createElement('article');
    if (article !== cursor) messagesElement.insertBefore(article, cursor);
    cursor = article.nextElementSibling;
    const presented = presentVideoNotesMessage(message, conversation!.messages);
    paintConversationMessage(article, presented, {
      bodyContent: replyText.display(conversation!.id, presented, switched),
      allowEdit: message === conversation?.messages.at(-1) && conversation.messages[index - 1]?.role === 'user',
      showSuggestions: showSuggestionsFor(message, latestAssistant?.id, latestMessageRole),
      frameActions: videoFrameActionsFor(message, conversation, application.videoFrameRecovery)!,
      allowImageReference: true,
      imageLayout: imageLayoutForReply(message, conversation!.messages[index - 1]),
      hasImageModel: Boolean(requestProfile(state.config)?.imageProfile?.model),
      citationContext: citationContextForPage(replyPage(conversation!.messages[index - 1], message, conversation!.pageContext)),
      pluginReplyId: pluginReplyId(conversation, index),
    });
    if (message.role === 'assistant') {
      syncReplyReading(article, conversation!, index);
      paintReuseHint(article,conversation!,message);
    }
  }
  while (cursor) {
    const discarded = cursor;
    cursor = discarded.nextElementSibling;
    disposeChartsIn(discarded);
    discarded.remove();
  }
  pluginPanel?.syncMessages();
  renderMessageWindowBars(windowSnapshot, hasMessages);
  replyClock.sync();
  renderContextChip();
  textPreview.refresh(messagesElement);
  renderModelSwitcher();
  renderAttachments();
  renderPageSelection();
  renderStorageBadge();
  renderLocalPrompt();
  if (hasMessages && !skipRestore) {
    const followBottom = !switched && !scroll ? replyBottomFollow(latestAssistant, Boolean(streaming)) : undefined;
    restoreViewPosition(conversationView, messagesElement, viewPosition, state.followToPage, followBottom);
  }
  else if (scroll || enteringWelcome) conversationView.scrollTop = 0;
  turnNavigator.sync(conversation);
  conversationFind.sync();
  getDirectoryInfo().then((info) => {
    state.storageInfo = info;
    renderStorageBadge();
    renderLocalPrompt();
  }).catch(() => {});
  renderContextUsage();
  updatePageToolbar();
  updateComposer();
  if (scroll && hasMessages) scrollToLatest(true);
  updateLatestVisibility();
  if (conversationMotion.finish(motion)) {
    sendMotion.accepted();
    readingCompanion.accepted();
  }
}

function waitForTabComplete(tabId: number, deadlineAt: number, settleMs = 120): Promise<chrome.tabs.Tab | null> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (tab: chrome.tabs.Tab | null) => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      setTimeout(() => {
        chrome.tabs.get(tabId).then(latest => resolve(latest || tab)).catch(() => resolve(tab || null));
      }, settleMs);
    };
    const onUpdated = (updatedId: number, changeInfo: chrome.tabs.OnUpdatedInfo, tab: chrome.tabs.Tab) => {
      if (updatedId === tabId && changeInfo?.status === 'complete') finish(tab);
    };
    chrome.tabs.onUpdated.addListener(onUpdated);
    timer = setTimeout(() => finish(null), Math.max(200, deadlineAt - Date.now()));
    chrome.tabs.get(tabId)
      .then((tab) => {
        if (!tab || tab.status === 'complete') finish(tab);
      })
      .catch(() => finish(null));
  });
}

async function ensureSourceTabActive({ url, tabId, timeoutMs = 8000 }: PanelSourceTabOptions = {}): Promise<PanelSourceTab | null> {
  const targetUrl = safeHttpUrl(url);
  if (!targetUrl) return null;
  const targetNorm = normalizePageUrl(targetUrl);
  const deadlineAt = Date.now() + timeoutMs;
  const tabs = await chrome.tabs.query({});
  const exact = Number.isInteger(tabId)
    ? tabs.find(item => item?.id === tabId && normalizePageUrl(item.url) === targetNorm)
    : null;
  const existing = exact || findOpenTabForSource(tabs, targetUrl);
  if (existing?.id) {
    await chrome.tabs.update(existing.id, { active: true });
    if (Number.isInteger(existing.windowId)) {
      await chrome.windows.update(existing.windowId, { focused: true }).catch(() => {});
    }
    const readyTab = existing.status === 'complete'
      ? await new Promise<chrome.tabs.Tab>((resolve) => {
          setTimeout(() => {
            chrome.tabs.get(existing.id!).then(latest => resolve(latest || existing)).catch(() => resolve(existing));
          }, 80);
        })
      : await waitForTabComplete(existing.id, deadlineAt, 120);
    return {
      tab: readyTab || existing,
      opened: false,
      sameOriginalTab: Number.isInteger(tabId) ? existing.id === tabId : true,
    };
  }
  const created = await chrome.tabs.create({ url: targetUrl, active: true });
  if (Number.isInteger(created?.windowId)) {
    await chrome.windows.update(created.windowId, { focused: true }).catch(() => {});
  }
  if (!created?.id) return null;
  const readyTab = await waitForTabComplete(created.id, deadlineAt, 180);
  return {
    tab: readyTab || created,
    opened: true,
    sameOriginalTab: false,
  };
}

function openSourcePage(options: Pick<PanelSourceTabOptions, 'url'> = {}) {
  const url = safeHttpUrl(options.url
    || state.activePageSignal?.url || state.pendingPage?.url || state.conversation?.pageContext?.url);
  if (!url) return;
  chrome.tabs.query({}).then((tabs) => {
    const target = findOpenTabForSource(tabs, url);
    if (target) {
      chrome.tabs.update(target.id!, { active: true });
      if (Number.isInteger(target.windowId)) {
        chrome.windows.update(target.windowId, { focused: true });
      }
      return;
    }
    chrome.tabs.create({ url });
  });
}

let syncFundPageHint: (() => void) | undefined;

function updatePageToolbar() {
  const control = pageControls.updatePageToolbar();
  syncFundPageHint?.();
  return control;
}

function syncActivePageSignal(tab: PanelReadableTab | null | undefined = null): PanelReadableTab | null {
  const target = pageControls.syncActivePageSignal(tab);
  syncFundPageHint?.();
  return target;
}

async function resolveCurrentPageSource(explicitPageRequest = false, forceRefresh = false) {
  let tab: chrome.tabs.Tab | null | undefined = null;
  try {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  } catch {
    tab = null;
  }
  const active = syncActivePageSignal(tab);
  const existing = normalizePageContext((state.pendingPage || state.conversation?.pageContext) as PanelPageInput);
  return resolvePageSource({
    oldUrl: state.conversation?.pageContext?.url || state.pendingPage?.url || '',
    activeUrl: active?.url || '',
    title: active?.title || existing?.title || '',
    explicitPageRequest,
    forceRefresh,
  });
}

function adoptPageSource(page: PanelPage | PanelPageInput) {
  const normalized = normalizePageContext(page as PanelPageInput);
  if (!normalized) return false;
  if (state.conversation) {
    state.conversation.pageContext = normalized;
  }
  state.pendingPage = null;
  renderContextChip();
  updatePageToolbar();
  refreshContextUsage();
  return true;
}

function readMatchesActiveSource(page: Pick<PanelPage, 'url'> | null | undefined, source: Pick<ReturnType<typeof resolvePageSource>, 'activeUrl'>) {
  const pageUrl = normalizePageUrl(page?.url);
  if (!pageUrl || !source.activeUrl) return false;
  if (pageUrl === source.activeUrl) return true;
  const parsedPage = parseRepositoryUrl(pageUrl);
  const parsedActive = parseRepositoryUrl(source.activeUrl);
  return Boolean(parsedPage && parsedActive
    && parsedPage.provider === parsedActive.provider
    && parsedPage.owner === parsedActive.owner
    && parsedPage.repo === parsedActive.repo);
}

function currentTabUrl() {
  return state.activePageSignal?.url || '';
}

function activePageTitle() {
  return state.activePageSignal?.title || '';
}

function syncComposerReadOnly(optimizing: boolean) {
  const wasOptimizing = promptOptimizing;
  promptOptimizing = optimizing;
  input.readOnly = optimizing || !state.ready || Boolean(agentSlot?.isBusy()) || historyMutationBusy || agentTaskRestart.isPending();
  input.setAttribute('aria-busy', String(optimizing));
  $('#composer')?.classList.toggle('is-optimizing', optimizing);
  if (optimizing) sendButton.disabled = true;
  else if (wasOptimizing) queueMicrotask(() => updateComposer());
}

function updateComposer() {
  $('#preparing-attachments')!.hidden = !state.preparingAttachments;
  renderComposerSkill();
  scheduleContextUsageRefresh();
  const generating = Boolean(state.generatingId);
  const agentMode = Boolean(agentSlot?.isMode());
  const agentBusy = Boolean(agentSlot?.isBusy());
  const restartPending = agentTaskRestart.isPending();
  const busy = generating || agentBusy || state.isSubmitting || state.compressing || restartPending;
  const activeAssistant = find(
    state.conversation?.messages,
    (message) => message.id === state.activeAssistantId,
  );
  const hasLiveRequest = liveReplyState({
    generatingId: state.generatingId,
    conversationId: state.conversation?.id,
    assistant: activeAssistant,
    signal: state.controller?.signal,
  });
  const scrollLatest = $('#scroll-latest');
  if (scrollLatest) {
    scrollLatest.classList.toggle('is-streaming', busy);
  }
  // Regenerate/retry remains available while a reply streams so it can replace a stale turn.
  for (const button of messagesElement.querySelectorAll<HTMLButtonElement>('[data-action="regenerate"], [data-action="retry"]')) {
    button.disabled = agentBusy || agentMode || historyMutationBusy || restartPending;
  }
  for (const button of messagesElement.querySelectorAll<HTMLButtonElement>('[data-action="restart-agent"]')) {
    const control = agentRestartControl({ busy: busy || historyMutationBusy || state.preparingAttachments || !state.ready,
      pagePreference: state.pageContextPreference, independent: Boolean(normalizeDraftSource(state.draftSource)) });
    button.disabled = control.disabled;
    button.title = control.title;
  }
  const draftText = pastedText.getPrompt().trim();
  if (!draftText || fundVerificationDraft?.conversation !== state.conversation) fundVerificationDraft = null;
  const imageMode = pastedText.enabled;
  const videoMode = Boolean(state.videoDraft);
  const hasDraft = Boolean(draftText || videoMode || (!imageMode && (state.attachments.length || state.pageSelection?.text || activeWebSelection()?.text)));
  const canQueue = busy && !agentBusy && !agentMode && !restartPending;
  sendButton.hidden = busy && (!canQueue || !hasDraft);
  sendButton.title = canQueue ? '加入队列' : imageMode ? '生成图片' : videoMode ? '整理视频笔记' : '发送消息';
  sendButton.setAttribute('aria-label', sendButton.title);
  stopButton.hidden = !busy;
  sendButton.disabled = (agentMode ? !draftText : !hasDraft)
    || !state.ready || state.preparingAttachments || historyMutationBusy || (busy && !canQueue);
  sendMotion.sync(busy);
  renderModelSwitcher();
  $<HTMLButtonElement>('#new-chat')!.disabled = busy || historyMutationBusy;
  $<HTMLButtonElement>('#history-new-chat')!.disabled = busy || historyMutationBusy;
  renderPreviousChatButton();
  historySidebar?.setBusy(busy || historyMutationBusy);
  $<HTMLButtonElement>('#export-selected')!.disabled = !state.conversation?.id;
  conversationExportMenu.sync(state.conversation?.id);
  $<HTMLButtonElement>('#attach-button')!.disabled = !state.ready || state.preparingAttachments || historyMutationBusy || restartPending;
  $('#composer-image-mode')!.hidden = !imageMode;
  const imageButton = $('#generate-image-button')!;
  imageButton.querySelector('.add-menu-description')!.textContent = requestProfile(state.config)?.imageProfile?.model
    ? '添加生图指令' : '需先配置生图模型';
  const imageConflict = !imageMode ? composerModeBlockReason('image') : '';
  imageButton.setAttribute('aria-disabled', String(Boolean(imageConflict)));
  imageButton.title = imageConflict || '';
  const fundButton = $('#fund-mode-toggle');
  if (fundButton) {
    const fundConflict = !state.fundMode ? composerModeBlockReason('fund') : '';
    fundButton.setAttribute('aria-disabled', String(Boolean(fundConflict)));
    fundButton.title = fundConflict || '盈米 MCP 专业基金数据';
  }
  const compareButton = $('#multi-tab-compare-button');
  if (compareButton) {
    const compareConflict = composerModeBlockReason('compare');
    compareButton.setAttribute('aria-disabled', String(Boolean(compareConflict)));
    compareButton.title = compareConflict || '';
  }
  if (imageMode) input.setAttribute('aria-describedby', 'composer-image-scope');
  else if (videoMode) input.setAttribute('aria-describedby', 'composer-video-scope');
  else input.removeAttribute('aria-describedby');
  for (const item of $('#attach-menu')!.querySelectorAll<HTMLButtonElement>('[data-attach-kind]')) {
    const kind = item.dataset.attachKind;
    item.disabled = busy || state.preparingAttachments || historyMutationBusy || (kind === 'document' && (agentMode || imageMode));
    if (kind === 'file') {
      const desc = item.querySelector('.add-menu-tile-desc, .add-menu-description');
      if (desc) desc.textContent = (agentMode || imageMode) ? '仅支持图片 · 可粘贴' : '图片 · 文档 · 源码';
    }
  }
  const skillsButton = $<HTMLButtonElement>('#skills-button');
  if (skillsButton) skillsButton.disabled = !state.ready || state.preparingAttachments;
  const pluginsButton = $<HTMLButtonElement>('#plugins-button');
  if (pluginsButton) pluginsButton.disabled = !state.ready || state.preparingAttachments;
  if (promptOptimizer) promptOptimizer.sync();
  else syncComposerReadOnly(false);
  const pages = state.attachments.filter(item => 'ephemeralScope' in item && item.ephemeralScope === 'turn-tab-reference').length;
  const quote = state.pageSelection?.source === 'conversation' ? state.pageSelection : null;
  composerView.sync({ files: state.attachments.length - pages, pages, selection: !imageMode && Boolean(activeWebSelection()?.text),
    quotes: quote?.sourceVersion === 2 ? quote.annotations.length : Number(Boolean(quote)), texts: pastedText.foldedCount() }, pastedText.getPrompt().length);
  draftActions.sync();
  clearDraftButton.hidden = !agentMode && !conversationDrafts.hasContent();
  clearDraftButton.disabled = draftLocked();
  resumeDraft.hidden = !conversationDrafts.canResume() || agentMode || Boolean(pluginPanel?.current());
  resumeDraft.disabled = input.readOnly || state.preparingAttachments;
  $('#composer')!.classList.toggle('is-generating', busy);
  updatePageToolbar();
  pluginPanel?.notifyChatState();
}

function scrollToLatest(force = false) {
  if (!force && !state.followToPage) return;
  if (messageWindow.current().hasNewer) {
    cancelPendingWindowLoad();
    messageWindow.snapToLatest(state.conversation);
    state.followToPage = true;
    renderConversation({ scroll: true });
    return;
  }

  replyScroll.jump();
  $('#scroll-latest')!.hidden = true;
}

function updateLatestVisibility() {
  const overflow = conversationView.scrollHeight - conversationView.clientHeight;
  const distance = overflow - conversationView.scrollTop;
  const { hasNewer } = messageWindow.current();
  const away = overflow > 1 && distance >= 65;
  readingPosition.update(hasNewer || (!state.followToPage && away));
  $('#scroll-latest')!.hidden = (!hasNewer && (!away || (state.followToPage && replyScroll.isMoving())))
    || !state.conversation?.messages.length;
}

// Render the generic welcome immediately. The chrome API fills in the active
// page during initialize; previewing the built HTML without the extension must
// still show the new prompts instead of the static fallback.
renderWelcomePrompts();

function renderHistoryList() {
  historySidebar?.update({ entries: state.conversations || [], activeId: state.conversation?.id,
    query: state.historySearchQuery, snapshot: historyOrganization });
}

let bookmarkRefreshVersion = 0;
async function refreshBookmarks() {
  const version = ++bookmarkRefreshVersion;
  try {
    const items = await loadBookmarkedMessages(() => state.conversation);
    if (version !== bookmarkRefreshVersion) return;
    historySidebar?.setBookmarks(items);
  } catch {
    if (version === bookmarkRefreshVersion) historySidebar?.setBookmarks([]);
  }
}

async function refreshHistory() {
  const version = ++historyRefreshVersion;
  try {
  const [conversations, organization] = await awaitWithTimeout(Promise.all([
    listSavedConversations(), conversationOrganization.read(), localUserDataSync.sync().catch(() => null),
  ]), { timeoutMs: 15000, message: '读取历史会话超时，请重试。' });
  if (version !== historyRefreshVersion) return;
  state.conversations = conversations;
  if (!historyOrganization || organization.revision >= historyOrganization.revision) historyOrganization = organization;
  renderHistoryList();
  void refreshBookmarks();
  const title = historyOrganization!.titles[state.conversation?.id!];
  if (title && state.conversation!.title !== title) { state.conversation!.title = title; renderConversation(); }
  } catch (error) { if (version === historyRefreshVersion) historySidebar?.setLoadError(error as { message?: string }); throw error; }
}

function setHistoryOpen(open: boolean) {
  historyLayout.setOpen(open, { keepDocked: true });
}

async function ensureConversation(signal?: AbortSignal | null): Promise<PanelConversation> {
  signal?.throwIfAborted();
  const choice = draftModelSelection || modelSelectionFor(activeChatProfile(), state.selectedEffort);
  const current = state.conversation;
  if (current) {
    if (!current.messages.length && !Object.hasOwn(current, 'modelSelection') && choice.modelId) {
      current.modelSelection = choice;
    }
    if (!current.messages.length && !Object.hasOwn(current, 'activeSkill') && draftConversationSkill) {
      current.activeSkill = structuredClone(draftConversationSkill);
    }
    return current;
  }
  const storageInfo = await getDirectoryInfo();
  signal?.throwIfAborted();
  const conversation = await createTemporaryConversation('新对话', {
    modelSelection: choice,
    ...(draftConversationSkill ? { activeSkill: draftConversationSkill } : {}),
  });
  signal?.throwIfAborted();
  state.storageInfo = storageInfo;
  displayConversation(conversation);
  void pluginPanel?.showConversation(conversation, true);
  renderConversation();
  return conversation;
}

const conversationSaveRevisions = new WeakMap<PanelConversation, number>();
function projectConversationStorageStatus(conversationId: string, saved: PanelSaveStatus = {}) {
  const conversation = state.conversation;
  if (conversation?.id !== conversationId) return;
  const revision = saved.writeRevision;
  if (Number.isSafeInteger(revision)) {
    if (revision! < Math.max(conversation!.writeRevision || 0, conversationSaveRevisions.get(conversation!) || 0)) return;
    conversationSaveRevisions.set(conversation!, revision!);
  }
  conversation!.syncStatus = saved.syncStatus || 'synced';
  conversation!.syncError = saved.syncError || '';
  conversation!.syncDirectoryName = saved.syncDirectoryName || '';
  renderStorageBadge();
}

const conversationSaver = createConversationSaver({
  getConversation: () => state.conversation,
  loadConversation,
  writeConversation: saveConversationByStorage,
  updateConversation: updateConversationByStorage,
  getQueue: () => state.saveQueue,
  setQueue: (pending) => { state.saveQueue = pending; },
  now,
  onSaved: (conversationId, saved) => {
    observeConversationSaveDiagnostic(recordDiagnostic, conversationId, saved);
    projectConversationStorageStatus(conversationId, saved);
  },
  onError: (conversationId, error) => {
    safeDiagnostic(recordDiagnostic, { event: 'storage.failed', source: 'storage', level: 'error', context: { conversationId }, data: { stage: 'saving' }, error: diagnosticFailure(error as Parameters<typeof diagnosticFailure>[0]) });
    if (state.conversation?.id === conversationId) { state.conversation.syncStatus = 'error'; state.conversation.syncError = (error as Error).message; renderStorageBadge(); }
    toast(`本地保存失败：${(error as Error).message || '请检查文件夹权限'}`, 'error');
  },
});

function updateHistoryMutationBusy() {
  historyMutationBusy = historySidebarBusy || historyNavigationBusy;
  updateComposer();
  for (const chat of selectionChats) if (chat.isHostVisible()) chat.sync();
}

const historyNavigation = createHistoryNavigation({
  getCurrent: () => state.conversation,
  onBusy: busy => { historyNavigationBusy = busy; updateHistoryMutationBusy(); },
  onLateError: error => toast((error as Error).message || '历史操作未完成，请重新核对。', 'error'),
});

const { selectConversation, newConversation, historyDeletionBlocked } = createHistoryEntry({
  state, historyNavigation, conversationSaver,
  getApplication: () => application,
  getAgentSlot: () => agentSlot,
  getAgentTurnCallbacks: () => agentTurnCallbacks,
  getSelectionChats: () => selectionChats,
  getModelSelectionSave: () => {
    const pending = [modelSelectionSave, conversationSkillSave, conversationFundModeSave, pluginPreferenceSave].filter(Boolean);
    return pending.length ? Promise.all(pending) : null;
  },
  getHistoryOrganization: () => historyOrganization,
  setHistoryOrganization: snapshot => { historyOrganization = snapshot; },
  getDirectoryInfo, requestDirectoryPermission, loadConversation, createTemporaryConversation,
  promoteTemporaryConversation, resolveConversationModel: resolveConversationModel as (config: Parameters<typeof resolveConversationModel>[0]) => ReturnType<typeof resolveConversationModel>, conversationOrganization, visualPreparation, input,
  showConversation, renderConversation, renderStorageBadge, refreshHistory, setHistoryOpen, processQueue, toast,
});

async function locateConversationMessage(cid: string, mid: string) {
  try {
    if (cid !== state.conversation?.id) await selectConversation(cid);
    if (state.conversation?.id !== cid) return;
    setHistoryOpen(false);
    state.followToPage = false;
    if (!ensureMessageVisible(mid).found) return toast('原消息已变化，请重新查看。');
    const article = messagesElement.querySelector<HTMLElement>(`article[data-message-id="${CSS.escape(mid)}"]`);
    article?.scrollIntoView({ block: 'center' });
    article?.classList.add('is-locate-flash');
    setTimeout(() => article?.classList.remove('is-locate-flash'), 1800);
  } catch (e) {
    toast((e as Error).message, 'error');
  }
}

async function renderBookmarkedMessage(container: HTMLElement, item: BookmarkedMessage) {
  let targetMessage = item.message;
  const activeConversation = state.conversation?.id === item.conversationId ? state.conversation : null;
  if (activeConversation) {
    const live = activeConversation.messages.find(entry => entry.id === item.messageId);
    if (live) targetMessage = live.role === 'assistant' ? presentVideoNotesMessage(live, activeConversation.messages) : live;
  } else if (targetMessage.attachments?.some(entry => entry.type === 'image' && !entry.dataUrl)) {
    const loaded = await loadConversation(item.conversationId).catch(() => null);
    const hydrated = loaded?.messages.find(entry => entry.id === item.messageId);
    if (hydrated && loaded) {
      targetMessage = hydrated.role === 'assistant' ? presentVideoNotesMessage(hydrated, loaded.messages) : hydrated;
    }
  }
  if (!container.isConnected) return;

  const wrapper = document.createElement('div');
  wrapper.className = 'messages bookmark-preview-messages';
  const article = document.createElement('article');
  wrapper.append(article);
  container.replaceChildren(wrapper);

  paintConversationMessage(article, targetMessage, {
    showSuggestions: false,
    allowImageReference: false,
    hasImageModel: false,
  });

  const handleInteraction = async (event: MouseEvent) => {
    const target = event.target as Element | null;
    const button = target?.closest<HTMLButtonElement>('button[data-action]');
    if (!button || !wrapper.contains(button)) return;
    const action = button.dataset.action || '';
    if (action === 'copy-code') {
      await copyCodeBlock(button, { writeText: text => navigator.clipboard.writeText(text), notify: toast });
      return;
    }
    if (['toggle-mermaid-source', 'copy-mermaid-source', 'expand-mermaid'].includes(action)) {
      await handleMermaidAction(button, { writeText: text => navigator.clipboard.writeText(text), notify: toast });
      return;
    }
    if (isSvgAction(action)) {
      await handleSvgAction(button, { writeText: text => navigator.clipboard.writeText(text), notify: toast });
      return;
    }
    if (['toggle-chart-source', 'copy-chart-source', 'expand-chart'].includes(action)) {
      await handleChartAction(button, { writeText: text => navigator.clipboard.writeText(text), notify: toast });
      return;
    }
    if (action === 'expand-table') {
      openTablePreview(button, { writeText: text => navigator.clipboard.writeText(text), notify: toast });
      return;
    }
    if (action === 'toggle-thinking') {
      setThinkingExpanded(button, button.getAttribute('aria-expanded') !== 'true');
      return;
    }
    if (action === 'toggle-sources') {
      const wrap = button.closest('.message-sources');
      const popover = wrap?.querySelector<HTMLElement>('.sources-popover');
      if (popover) {
        const open = Boolean(popover.hidden);
        popover.hidden = !open;
        button.setAttribute('aria-expanded', String(open));
        wrap!.classList.toggle('is-open', open);
      }
    }
  };
  wrapper.addEventListener('click', event => { void handleInteraction(event); });
  return () => { disposeChartsIn(wrapper); };
}

historySidebar = createHistorySidebar({
  drawer: historyDrawer!, organization: conversationOrganization, formatDate: formatDate as (value?: string) => string,
  onOpen: selectConversation,
  searchMessages: (query, signal) => searchHistoryMessages(query, { current: () => state.conversation, signal }),
  onLocateMessage: locateConversationMessage,
  onNew: newConversation,
  onOpenBookmark(item: BookmarkedMessage) {
    openBookmarkPreview(item, {
      formatDate: value => (value ? formatDate(value) : ''),
      renderMessage: renderBookmarkedMessage,
      onCopy: async text => {
        await navigator.clipboard.writeText(text);
        toast('已复制收藏内容');
      },
      onLocate: locateConversationMessage,
      onRemove: async target => {
        await removeBookmark(target.conversationId, target.messageId);
        toast('已取消收藏');
        await refreshBookmarks();
      },
    });
  },
  onRemoveBookmark: async item => {
    await removeBookmark(item.conversationId, item.messageId);
    toast('已取消收藏');
    await refreshBookmarks();
  },
  onQuery: query => { state.historySearchQuery = query; },
  onBusy: busy => { historySidebarBusy = busy; updateHistoryMutationBusy(); },
  onRenamed: (id, title) => {
    application.cancelAutoTitle?.(id);
    if (historyOrganization) historyOrganization.titles[id] = title;
    if (state.conversation?.id === id) { state.conversation.title = title; renderConversation(); }
  },
  deletionBlocked: historyDeletionBlocked,
  onRefresh: refreshHistory,
  onError: error => toast((error as Error).message || '整理历史对话失败。', 'error'),
  onDelete: async ids => {
    ids.forEach(id => application.cancelAutoTitle?.(id));
    const original = state.conversation;
    const reason = historyDeletionBlocked(ids); if (reason) throw new Error(reason);
    conversationSaver.flush();
    await awaitWithTimeout(state.saveQueue, { timeoutMs: 10000, message: '等待会话保存超时，尚未开始删除。' });
    const currentReason = historyDeletionBlocked(ids); if (currentReason) throw new Error(currentReason);
    const result = await trashSavedConversations(ids);
    const trashedIds = [...result.deletedIds, ...result.pendingIds];
    for (const chat of [...selectionChats]) {
      if (trashedIds.includes(chat.originConversationId) && !chat.isBusy()) chat.close({ restoreFocus: false });
    }
    if (previousConversationSwitch?.id && trashedIds.includes(previousConversationSwitch.id)) {
      previousConversationSwitch = null;
      renderPreviousChatButton();
    }
    if (!startupController.signal.aborted && state.conversation === original
      && trashedIds.includes(original?.id!)) {
      deletedActiveConversationId = state.conversation!.id;
      showConversation(null); state.pendingPage = null;
      renderConversation();
    }
    return result;
  },
  onRestore: async token => {
    const result = await restoreTrashedConversations(token);
    if (!state.conversation && result.restoredIds.includes(deletedActiveConversationId!)) {
      const originalId = deletedActiveConversationId;
      try {
        await historyNavigation.run(async operation => {
          const restored = await operation.read(loadConversation(originalId!));
          if (state.conversation || deletedActiveConversationId !== originalId) return;
          operation.commit(() => {
            showConversation(restored!);
            if (restored) { agentTurnCallbacks.reconcile(restored); application.repository.reconcile(restored); application.reconcileIllustrations(restored); }
            deletedActiveConversationId = null;
            renderConversation();
          });
        }, { label: '打开已恢复的对话' });
      } catch (error) { toast(`对话已恢复，打开失败：${(error as Error).message}`, 'error'); }
    }
    return result;
  },
});
function historyToolsBusy() {
  return Boolean(!state.ready || historyMutationBusy || state.generatingId || state.compressing || state.isSubmitting
    || state.preparingAttachments || agentSlot?.isBusy() || state.messageQueue.length);
}
const currentGroup = () => historyOrganization?.assignments[state.conversation?.id || ''];
function extractPrompt(c:Conversation,m:PanelMessage,target:'prompt'|'skill'='prompt'){
  if(c!==state.conversation)return;
  const source=extractSource(c,m);
  if(!source){toast('没有可提炼的正文。','info');return}
  if(target==='skill')void skillLibraryView.open({aiSource:source});
  else templates.open(false,source);
}
const messageTools = createMessageTools({
  onExtract:extractPrompt,
  current: () => state.conversation, group: currentGroup, blocked: historyToolsBusy, notify: toast,
  onBookmarkChanged: () => { void refreshBookmarks(); },
  save: async conversation => {
    refreshContextUsage();
    await awaitWithTimeout(saveCurrent({conversation,required:true}),{timeoutMs:15000});
    if(state.conversation===conversation)refreshContextUsage();
  },
  attach: item => {
    if(state.attachments.length>=ATTACHMENT_LIMIT || agentSlot?.isMode() || pastedText.enabled || pluginPanel?.current()
      || state.videoDraft || state.preparingAttachments) return toast('请在普通对话中预留附件位置。');
    state.attachments.push(item);
    renderAttachments();updateComposer();
  },
  fork: async (conversation,message) => {
    if(historyToolsBusy() || state.attachments.length || pastedText.getValue() || state.videoDraft || state.pageSelection)
      throw new Error('请先处理草稿、选区或正在运行的任务。');
    const group=currentGroup();
    await historyNavigation.run(async operation=>{
      if(!(await operation.read(getDirectoryInfo())).granted)throw new Error('请先在设置中授权会话文件夹。');
      const {branch,draft}=forkConversation(conversation,message.id);
      const saved=await operation.persist(()=>saveLocalConversation(branch,{timeoutMs:8000}));
      if(group) {
        try {await operation.persist(()=>conversationOrganization.moveConversations([saved.id],group));}
        catch {operation.assertCurrent();toast('分支已创建，未能加入原分组。');}
      }
      operation.commit(()=>{
        if(pastedText.getValue() || state.attachments.length) {toast('分支已创建，请从历史打开。');return;}
        application.onConversationLeave?.(conversation);
        state.pendingPage=null;
        showConversation(saved);
        pastedText.setValue(draft,{detectImageMode:false});
        pastedText.handleInput();
        renderConversation({scroll:true});
        if(saved.syncStatus==='pending') toast('分支已写入浏览器，文件夹待同步。');
        input.focus();
      });
      await operation.read(refreshHistory());
    },{label:'创建分支'});
  },
});
$('#open-memories')!.addEventListener('click',messageTools.reference);
$('#edit-summary')!.addEventListener('click',messageTools.editSummary);
const historyLayout = createHistoryLayout({
  app: $('#app')!, drawer: historyDrawer!, backdrop: $('#drawer-backdrop')!,
  trigger: $('#open-history')!, closeButton: $('#close-history')!, searchInput: $<HTMLInputElement>('#history-search-input')!, window,
  workspace: [$('.app-header')!, $('#conversation-stage')!, $('.composer-area')!],
  onOpenChange: open => {
    historySidebar?.setOpen(open);
    if (open) void refreshBookmarks();
  },
});
conversationOrganization.subscribe(snapshot => {
  historyOrganization = snapshot;
  const title = snapshot.titles[state.conversation?.id!];
  if (title && state.conversation!.title !== title) { state.conversation!.title = title; renderConversation(); }
});

async function saveCurrent({ required = false, conversation = state.conversation, agentMessage = null, pendingAgentId }: PanelSaveOptions = {}) {
  return conversationSaver.save(conversation, { required, agentMessage, pendingAgentId });
}

function scheduleSave() {
  state.saveTimer = conversationSaver.schedule(state.conversation);
}

function conversationTitle(text: unknown, attachments: readonly PanelAttachment[] = []) {
  return immediateConversationTitle(text, attachments, truncateText);
}

async function ensureConfigured(signal?: AbortSignal | null): Promise<boolean> {
  const revision = configRevision;
  const [config, accountSession] = await Promise.all([getProviderConfig(), getAccountSession()]);
  signal?.throwIfAborted();
  const storageInfo = await getDirectoryInfo();
  signal?.throwIfAborted();
  state.accountSession = accountSession;
  renderAccountStatus();
  if (revision === configRevision) {
    state.config = config;
    syncConversationModel();
  }
  state.storageInfo = storageInfo;

  if (state.accountSession?.mode === 'account' && state.accountSession.status !== 'active') {
    state.draft = pastedText.getValue();
    toast(state.accountSession.status === 'disabled' ? '当前账号已被管理员停用，请重新登录或切换自配模式。' : '账号登录已失效，请重新登录。');
    chrome.runtime.openOptionsPage();
    return false;
  }

  const normalized = normalizeProviderConfig(state.config);
  if (!providerConfigUsable(normalized)) {
    state.draft = pastedText.getValue();
    toast(state.accountSession?.mode === 'account' ? '当前账号尚未同步到可用模型，请检查或同步配置。' : '请先配置模型服务，你的输入已保留。');
    chrome.runtime.openOptionsPage();
    return false;
  }
  return true;
}

async function readPage({ deep = false, quiet = false } = {}) {
  return readPageAtBudget(60000, { deep, quiet });
}

async function readPageAtBudget(maxBudget: number, { deep = false, quiet = false } = {}) {
  return pageReaderSlot.read({ maxBudget, deep, quiet });
}

async function readRepositoryAtBudget(maxBudget: number, { maxFiles = 24, quiet = false } = {}) {
  return pageReaderSlot.read({
    source: 'repository',
    maxBudget,
    maxFiles,
    deep: false,
    quiet,
  });
}

const agentTurnCallbacks = createAgentTurnCallbacks({
  getConversation: () => state.conversation,
  ensureConversation,
  save: (conversation, message) => { void saveCurrent({ conversation, agentMessage: message }); },
  render: renderConversation,
  getProfile: activeChatProfile,
  getEffort: () => state.selectedEffort,
  createId: makeId,
  titleFor: (text) => truncateText(text, 34),
  now,
});

async function beginAgentTurn(turn: Parameters<typeof agentTurnCallbacks.begin>[0], { signal }: { signal?: AbortSignal } = {}) {
  return agentTurnCallbacks.begin(turn, { signal });
}

async function updateAgentTurn(turn: Parameters<typeof agentTurnCallbacks.update>[0], { signal }: { signal?: AbortSignal } = {}) {
  return agentTurnCallbacks.update(turn, { signal });
}

async function endAgentTurn(turn: Parameters<typeof agentTurnCallbacks.end>[0], { signal }: { signal?: AbortSignal } = {}) {
  return agentTurnCallbacks.end(turn, { signal });
}

async function restoreAgentTurn(turn: Parameters<typeof agentTurnCallbacks.restore>[0], { signal }: { signal?: AbortSignal } = {}) {
  return agentTurnCallbacks.restore(turn, { signal });
}

const contextUsageTracker = createContextUsageTracker({ getActiveRun: () => application.runner.active(),
  onChange: conversationId => {
    if (state.conversation?.id !== conversationId) return;
    state.contextUsageScope = 'request';
    renderContextUsage();
  } });
import { recordUsage } from '../utils/usage-ledger.ts';
const modelGateway = createModelGateway({ onAccount:recordUsage, onEvent: event => {
  observeModelDiagnostic(recordDiagnostic, event);
  contextUsageTracker.observe(event);
} });
function projectConversationAutoTitle({ conversationId, title, autoTitle }: { conversationId: string; title: string; autoTitle: NonNullable<Conversation['autoTitle']> }) {
  if (historyOrganization?.titles?.[conversationId]) return;
  const conversation = state.conversation;
  if (conversation?.id === conversationId) {
    const currentTurns = conversation.autoTitle?.turns || 0;
    const incomingTurns = autoTitle?.turns || 0;
    if (incomingTurns > currentTurns || (incomingTurns === currentTurns
      && String(autoTitle?.updatedAt || '') >= String(conversation.autoTitle?.updatedAt || ''))) {
      conversation.title = title;
      conversation.autoTitle = autoTitle;
      renderConversation();
    }
  }
  void refreshHistory().catch(() => {});
}

const backgroundReplyClient = typeof chrome !== 'undefined' && chrome.runtime?.connect
  ? createBackgroundReplyClient({
    connect: options => chrome.runtime.connect(options),
    onModelEvent: event => {
      observeModelDiagnostic(recordDiagnostic, event);
      contextUsageTracker.observe(event as ModelEvent);
    },
    onDecorated: ({ ref, assistant }) => {
      if (!ref || !assistant || state.conversation?.id !== ref.conversationId) return;
      const target = state.conversation.messages.find(item => item.id === ref.assistantId && item.role === 'assistant');
      if (!target || target.runId !== ref.runId || target.turnId !== ref.turnId) return;
      if (Array.isArray(assistant.suggestions)) target.suggestions = structuredClone(assistant.suggestions);
      if (assistant.illustration) target.illustration = structuredClone(assistant.illustration);
      if (assistant.videoIllustration) target.videoIllustration = structuredClone(assistant.videoIllustration);
      if (Array.isArray(assistant.attachments)) target.attachments = structuredClone(assistant.attachments);
      target.runRevision = Math.max(target.runRevision || 0, assistant.runRevision || 0);
      renderConversation();
    },
    onContextSummary: ({ conversationId, contextSummary }) => {
      if (state.conversation?.id === conversationId && contextSummary) {
        state.conversation.contextSummary = structuredClone(contextSummary);
        refreshContextUsage();
      }
    },
    onAutoTitleUpdated: projectConversationAutoTitle,
    onRunsChanged: ({ recentRuns }) => {
      const conversation = state.conversation;
      const settled = recentRuns.find(item => item.ref?.conversationId === conversation?.id);
      if (!settled || !conversation?.messages.some(message => message.id === settled.ref.assistantId
        && message.runId === settled.ref.runId && message.errorCode === 'BACKGROUND_CONNECTION_LOST')) return;
      if (application.reconcileBackgroundRun(conversation)?.status === 'settled') renderConversation();
    },
    onSaved: ({ conversationId, ...saved }) => {
      projectConversationStorageStatus(conversationId, saved);
      void refreshHistory().catch(() => {});
    },
  })
  : null;
const composition = createSidepanelComposition({
  reading: {
  sendMessage: (message) => chrome.runtime.sendMessage(message),
  queryActiveTab: () => chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => tab),
  sendTabMessage: (tabId, message) => chrome.tabs.sendMessage(tabId, message),
  readPdf: (url, options) => readPdfFromUrl(url, options),
  readRepository: (url, options) => repositoryReader(url, options),
  getNow: now,
  ui: {
    begin: (deep, quiet) => showPageReading(deep, quiet),
    beginPdf: (quiet) => showPdfReading(quiet),
    fail: (quiet) => showPageReadFailure(quiet),
    notify: notifyPageReadFailure,
    end: (quiet) => { if (!quiet) updatePageToolbar(); },
  },
  },
  visual: {
    modelGateway,
    recordDiagnostic,
    getProfile: activeChatProfile,
    sendMessage: (message) => chrome.runtime.sendMessage(message),
    renderPdfPages: (url, pages, options) => renderPdfPagesToImages(url, pages, options),
    isBusy: () => state.preparingAttachments || Boolean(state.generatingId),
  },
  agent: {
    modelGateway,
    recordDiagnostic,
    getDiagnosticContext: taskId => agentTurnCallbacks.getDiagnosticContext(taskId),
    getPageModeEnabled: () => !state.disablePageContext && !normalizeDraftSource(state.draftSource)
      && isReadablePageUrl(state.activePageSignal?.url),
    getModeBlockReason: () => composerModeBlockReason('agent'),
    sendMessage: (message) => chrome.runtime.sendMessage(message),
    queryActiveTab: () => chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => tab),
    getProfile: chatRequestProfile,
    focusInput: () => input.focus(),
    restoreTurn: restoreAgentTurn,
    beginTurn: beginAgentTurn,
    updateTurn: updateAgentTurn,
    endTurn: endAgentTurn,
    onStateChange: () => {
      if (agentSlot?.isMode()) { state.draftSource = null; state.rewoundCommand = null; state.videoDraft = null; }
      updateComposer();
      updatePageToolbar();
      if (!agentSlot?.isBusy() && !state.generatingId && !state.isSubmitting) {
        processQueue();
      }
    },
  },
});
const pageReaderSlot = composition.reading;
const readCurrentPageForRequest = createRequestedPageReader({
  queryActiveTab: () => chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => tab),
  getConversationId: () => state.conversation?.id, activeContextWindow, pageReadState, pageReaderSlot,
});
const autoVisualSlot = composition.visual;
const agentSlot = composition.agent;
const networkReadingClient = createNetworkReadingClient({
  connect: options => chrome.runtime.connect(options),
  sendMessage: message => chrome.runtime.sendMessage(message),
});
const enhancePageReading = createSupplementalReader({
  readDeep: options => readCurrentPageForRequest('', options), networkClient: networkReadingClient,
  getNetworkGrant: (target, options) => networkReadingClient.validateGrant(target, options),
});
void composition.ready.then(() => updateComposer());

let nextExplorationEnabled = false;
const resolveAutoVisualAttachments = createAutoVisualAttachments(state, autoVisualSlot);
const contextPanel = createContextPanel({
  state, find: $, currentContextUsage, recentContextUsage, activeChatProfile, formatDate,
  manual: {
    contextWindow: activeContextWindow,
    blockReason: () => {
      if (!state.ready || state.isSubmitting || state.generatingId || state.compressing || state.preparingAttachments
        || state.sendInFlight || historyMutationBusy || agentSlot?.isBusy() || agentTaskRestart.isPending()) return '请等待当前任务结束。';
      if (state.accountSession?.mode === 'account' && state.accountSession.status !== 'active') return '请先恢复账号登录。';
      if (!chatRequestProfile()?.endpointUrl) return '请先选择可用的对话模型。';
      return '';
    },
    run: conversation => {
      const profile = chatRequestProfile();
      if (!profile) return;
      void application.contextService.compress(conversation, null, {
        manual: true, profile, contextWindow: activeContextWindow(), page: null,
        isCurrent: () => state.conversation === conversation && !startupController.signal.aborted,
      });
    },
  },
});
const pageControls = createPageControls({
  state, input, document, find: $, pastedText, getAgentSlot: () => agentSlot,
  agentTaskRestart, composition, composerModeBlockReason,
  conversations: { cancelPagePreparation: () => application.conversations.cancelPagePreparation() },
  pageQuestionChoice, pageReadState, visualPreparation,
  getComposerAddMenu: () => composerAddMenu,
  getVideoNotesEntry: () => videoNotesEntry,
  getVideoTimestampNavigation: () => videoTimestampNavigation,
  markActiveTabResolved: () => { activeTabResolved = true; },
  updateComposer, renderQueueBar, processQueue, renderPageSelection, renderWelcomePrompts, toast, icon,
});
const pageSelectionControls = createPageSelectionControls({
  state, document, window, browser: chrome,
  isClearing: () => selectionClearing,
  setClearing: value => { selectionClearing = value; },
  hasActiveTab: () => activeTabResolved,
  renderPageSelection, updateComposer, syncActivePageSignal, updatePageToolbar,
  pageReadState, pageQuestionChoice, visualPreparation,
});
promptOptimizer = createPromptOptimizer({
  modelGateway,
  getProfile: chatRequestProfile,
  getConversationId: () => state.conversation?.id,
  getBlockReason: () => {
    if (!state.ready || input.disabled) return '输入框尚未就绪';
    if (state.compressing) return '正在整理会话上下文';
    if (state.preparingAttachments) return '正在准备附件';
    if (agentSlot?.isBusy() || agentTaskRestart.isPending()) return '页面操作任务正在运行';
    if (pluginPanel?.current()?.compatibility?.promptOptimize === false) return '当前工作台未启用提示词优化';
    if (state.generatingId) return '正在生成回复';
    if (state.isSubmitting || state.sendInFlight) return '正在发送消息';
    if (historyMutationBusy) return '正在处理历史对话';
    if (state.accountSession?.mode === 'account' && state.accountSession.status !== 'active') return '请先恢复账号登录';
    return '';
  },
  getContext: () => {
    const page = state.activePageSignal;
    const includePage = !state.disablePageContext && !normalizeDraftSource(state.draftSource)
      && (!state.directModelRequest || state.directModelRequest !== state.draft) && isReadablePageUrl(page?.url);
    const selection = includePage ? activeWebSelection() : null;
    const workbench = pluginPanel?.current();
    return { ...composerModeSnapshot(), videoDraft: state.videoDraft,
      ...(workbench?.compatibility?.promptOptimize !== false && workbench ? { workbench: { id: workbench.id,
        name: workbench.name, description: workbench.description } } : {}),
      fundScenario: state.fundMode ? getFundSkill(state.fundSkillId)?.name : undefined,
      page: includePage ? page : null,
      selection: selection && pageSelectionBelongsToTab(selection, page) ? selection : null,
      attachments: state.attachments, messages: state.conversation?.messages };
  },
  getDraft: pastedText.getEditableDraft,
  setDraft(nextText, anchors) {
    pastedText.setValue(nextText, { detectImageMode: false, anchors });
    pastedText.handleInput();
    if (allowsMotion(input)) {
      input.animate(
        [{ opacity: 0.6, transform: 'translateY(2px)' }, { opacity: 1, transform: 'translateY(0)' }],
        { duration: 160, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' },
      );
    }
  },
  notify: toast,
  onStateChange({ running, canUndo, undoDisabled, disabled, title, modeLabel }) {
    optimizePromptButton.classList.toggle('is-optimizing', running);
    optimizePromptButton.disabled = disabled;
    optimizePromptButton.title = title;
    optimizePromptButton.setAttribute('aria-label', title);
    undoOptimizePromptButton.hidden = !canUndo;
    undoOptimizePromptButton.disabled = undoDisabled || running;
    if (composerOptimizeStatus) composerOptimizeStatus.hidden = !running;
    if (composerOptimizeLabel && modeLabel) composerOptimizeLabel.textContent = modeLabel;
    syncComposerReadOnly(running);
  },
});
const composerSubmission = createComposerSubmission({
  state, pastedText, summarizePage: options => summarizePage(options), getFundModeUi: () => fundModeUi,
  getAgentSlot: () => agentSlot, agentTaskRestart, historyMutationBusy: () => historyMutationBusy, toast,
  pageQuestionChoice, activeChatProfile, resizeInput, updateComposer, makeId,
  conversations: {
    sendMessage: submitConversationMessage,
    regenerate: assistantId => application.conversations.regenerate(assistantId),
  },
});

const conversationBrowser = {
  queryActiveTab: () => chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => tab || null),
  sendMessage: <T = unknown>(message: object): Promise<T> => chrome.runtime.sendMessage(message),
  connect: (options: chrome.runtime.ConnectInfo) => chrome.runtime.connect(options),
};
const pageReadTools = createPageReadTools({ ...conversationBrowser,
  renderPdfPages: renderPdfPagesToImages,
  readDeep: options => readCurrentPageForRequest('', options),
  watchTarget(target, windowId, onChanged) {
    const onActivated = (info: chrome.tabs.OnActivatedInfo) => {
      if (info.windowId === windowId && info.tabId !== target.tabId) onChanged();
    };
    const onUpdated = (tabId: number, change: chrome.tabs.OnUpdatedInfo) => {
      if (tabId === target.tabId && (change.status === 'loading' || (change.url && change.url !== target.expectedUrl))) onChanged();
    };
    const onRemoved = (tabId: number) => { if (tabId === target.tabId) onChanged(); };
    const onReplaced = (_newId: number, oldId: number) => onRemoved(oldId);
    chrome.tabs.onActivated.addListener(onActivated);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
    chrome.tabs.onReplaced.addListener(onReplaced);
    return () => {
      chrome.tabs.onActivated.removeListener(onActivated);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      chrome.tabs.onReplaced.removeListener(onReplaced);
    };
  },
});
const application = createSidepanelApplication({
  state, conversationSaver, agentSlot, modelGateway, recordDiagnostic,
  backgroundReply: backgroundReplyClient, pageReadTools,
  suggestionsEnabled: () => nextExplorationEnabled,
  autoTitleEnabled: () => true,
  loadConversation,
  writeConversation: saveConversationByStorage,
  updateConversation: updateConversationByStorage,
  isManuallyRenamed: id => Boolean(historyOrganization?.titles?.[id!]),
  onAutoTitleUpdated: projectConversationAutoTitle,
  browser: conversationBrowser,
  ensureConversation, ensureConfigured, saveCurrent, scheduleSave, getDirectoryInfo,
  promoteTemporaryConversation: (conversation, { signal } = {}) => conversationSaver.enqueue(() => {
    signal?.throwIfAborted();
    return promoteTemporaryConversation(conversation);
  }),
  readCurrentPageForRequest, autoVisualAttachments, enhancePageReading,
  activeChatProfile, profileFor: chatRequestProfile, validateMemory,
  conversationTitle, hasVision, makeId, now, truncateText,
});
function applyNextExploration(enabled: boolean) {
  nextExplorationEnabled = enabled;
  messagesElement.dataset.nextExploration = enabled ? 'on' : 'off';
  if (!enabled) application.cancelSuggestions();
}
const disposeNextExploration = chrome.storage?.local && chrome.storage?.onChanged
  ? watchNextExploration({ storage: chrome.storage.local, changes: chrome.storage.onChanged,
    onChange: applyNextExploration, onError: () => applyNextExploration(false) }) : () => {};
const replyClock = createReplyClock({ root: messagesElement, getConversation: () => state.conversation,
  getRun: application.runner.active });
const skillLibrary = createSkillLibrary({ storage: chrome.storage.local, locks: navigator.locks, builtins: BUILTIN_SKILLS });
videoNotesEntry = createVideoNotesEntry({
  button: $<HTMLButtonElement>('#video-notes-button')!,
  modeButton: $('#video-illustration-mode'),
  getState: () => ({ ready: state.ready, pageEnabled: !state.disablePageContext && !normalizeDraftSource(state.draftSource),
    target: state.activePageSignal,
    imageGenerationAvailable: Boolean(requestProfile(state.config)?.imageProfile?.model),
    busy: Boolean(state.generatingId || state.isSubmitting || state.compressing || state.preparingAttachments
      || historyMutationBusy || agentTaskRestart.isPending() || agentSlot?.isBusy()) }),
  getModeBlockReason: () => composerModeBlockReason('video'),
  submit: submitConversationMessage,
  onActivate: activateVideoDraft,
  closeMenu: () => composerAddMenu?.close({ restoreFocus: true }),
  leaveAgent: () => { if (agentSlot?.isMode()) agentSlot.setMode(false); },
  onNotice: (message, kind) => toast(message, kind), createId: makeId,
});
const videoFrameActions = createVideoFrameActions({
  dialog: $<HTMLDialogElement>('#video-frame-dialog')!, getConversation: () => state.conversation,
  getRecovery: application.videoFrameRecovery,
  queryActiveTarget: () => chrome.tabs.query({ active: true, currentWindow: true })
    .then(([tab]) => tab ? { tabId: tab.id, url: tab.url } : null),
  getState: () => ({ ready: state.ready, pageEnabled: !state.disablePageContext, pagePreference: state.pageContextPreference,
    target: state.activePageSignal, supportsVision: activeChatProfile()?.supportsVision === true,
    busy: Boolean(state.generatingId || state.isSubmitting || state.compressing || state.preparingAttachments
      || historyMutationBusy || agentTaskRestart.isPending() || agentSlot?.isBusy()) }),
  regenerate: application.conversations.regenerate,
  leaveAgent: () => { if (agentSlot?.isMode()) agentSlot.setMode(false); }, notify: toast,
});
videoTimestampNavigation = createVideoTimestampNavigation({ root: messagesElement,
  getConversation: () => state.conversation, getPlaybackTarget: () => state.activePageSignal as VideoTarget | null,
  connect: options => chrome.runtime.connect(options),
  onNotice: (message, kind) => toast(message, kind),
});
const pageCitationNavigator = createPageCitationNavigator({
  root: messagesElement,
  getConversation: () => state.conversation,
  queryActiveTab: () => chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => tab),
  sendMessage: message => chrome.runtime.sendMessage(message),
  updateTab: (tabId, props) => chrome.tabs.update(tabId, props),
  reloadTab: tabId => chrome.tabs.reload(tabId),
  openOrFocusTab: ensureSourceTabActive,
  getAccentRgb: currentThemeAccentRgb,
  onNotice: (message, kind) => toast(message, kind),
});
function skillApplyBlockReason() {
  if (!state.ready || state.preparingAttachments || historyMutationBusy || state.compressing || agentTaskRestart.isPending()) return '请等待当前准备完成后选择技能。';
  const modeBlocked = composerModeBlockReason('skill');
  if (modeBlocked) return modeBlocked;
  if (state.attachments.filter(item => item.type !== 'skill').length >= 6) return '每次最多 6 个附件，请先移除一个。';
  return '';
}
function applySkill(record: Parameters<typeof createSkillAttachment>[0]) {
  const blocked = skillApplyBlockReason();
  if (blocked) throw new Error(blocked);
  const snapshot = createConversationSkillSnapshot(record);
  state.attachments = state.attachments.filter(item => item.type !== 'skill');
  rememberConversationSkill(snapshot);
  readingCompanion.receive(state.conversation?.id);
  renderAttachments(); updateComposer(); input.focus();
}
$('#composer-skill-bar')?.addEventListener('click', (event) => {
  const action = (event.target as HTMLElement).closest<HTMLElement>('[data-skill-bar-action]')?.dataset.skillBarAction;
  if (!action) return;
  if (action === 'clear') {
    state.attachments = state.attachments.filter(item => item.type !== 'skill');
    rememberConversationSkill(null);
    renderAttachments(); updateComposer(); input.focus();
    return;
  }
  if (action === 'toggle-scope') {
    if (state.attachments.some(item => item.type === 'skill')) {
      const turnSkill = state.attachments.find(item => item.type === 'skill');
      if (!turnSkill?.skill) return;
      try {
        const snapshot = createConversationSkillSnapshot({
          id: turnSkill.skill.id,
          raw: turnSkill.skill.raw,
          sourceFileName: turnSkill.skill.sourceFileName,
          importedAt: turnSkill.skill.importedAt,
          builtin: isBuiltinSkillId(turnSkill.skill.id),
        });
        state.attachments = state.attachments.filter(item => item.type !== 'skill');
        rememberConversationSkill(snapshot);
      } catch (error) {
        toast((error as Error).message || '无法设为本对话常驻技能。', 'error');
        return;
      }
    } else if (state.conversationSkill) {
      try {
        const turnAttachment = createSkillAttachment(state.conversationSkill);
        state.attachments = [...state.attachments.filter(item => item.type !== 'skill'), turnAttachment];
        rememberConversationSkill(null);
      } catch (error) {
        toast((error as Error).message || '无法切换为仅本轮技能。', 'error');
        return;
      }
    }
    renderAttachments(); updateComposer(); input.focus();
    return;
  }
  if (action === 'inspect') {
    const activeId = activeSkillBarState().activeSkill?.id;
    void skillLibraryView.open(activeId ? { recordId: activeId } : {});
  }
});
const localManualStore = createLocalManualStore();
// Only the latest pending dialog open may claim the side panel.
let dialogOpenRevision = 0;
function claimDialogOpen() {
  const revision = ++dialogOpenRevision;
  return () => revision === dialogOpenRevision;
}
const skillLibraryView = createDeferredView<Parameters<ReturnType<typeof createSkillLibraryView>['open']>>({
  claim: claimDialogOpen,
  scope: () => state.conversation?.id || '',
  onError: error => toast((error as Error)?.message || '功能加载失败，请重试。', 'error'),
  async load() {
    const { createSkillLibraryView } = await import('./features/skills/skill-library-view.ts');
    return () => createSkillLibraryView({
      root: $<HTMLDialogElement>('#skills-dialog')!, store: skillLibrary,
      getContextKey: () => state.conversation?.id || '',
      getApplyBlockReason: skillApplyBlockReason, onApply: applySkill,
      resolveBundledManual: resolveBundledSkillManual,
      manualStore: localManualStore,
      gateway: modelGateway,
      profile: () => state.accountSession?.mode === 'account' && state.accountSession.status !== 'active' ? null : chatRequestProfile(),
      getOwner: () => state.accountSession?.mode === 'account'
        ? (state.accountSession.status === 'active' ? state.accountSession.user?.username || 'account' : '')
        : 'local',
      onNotice: (message, kind) => toast(message, kind),
    });
  },
});
let cachedSkills: import('./features/skills/skill-library.ts').SkillRecord[] = [];
const unsubscribeSlashSkills = skillLibrary.subscribe?.(snapshot => { cachedSkills = structuredClone(snapshot.records); });
void skillLibrary.list().then(snapshot => { cachedSkills = structuredClone(snapshot.records); }).catch(() => {});
window.addEventListener('pagehide', () => unsubscribeSlashSkills?.(), { once: true });
composerAddMenu = createComposerAddMenu({
  root: $('#attach-menu')!, trigger: $<HTMLButtonElement>('#attach-button')!, store: skillLibrary,
  getContextKey: () => state.conversation?.id || '',
  getSkillBlockReason: skillApplyBlockReason,
  getSelectedSkillId: () => state.attachments.find(item => item.type === 'skill')?.skill?.id || state.conversationSkill?.id || '',
  onApplySkill: applySkill, onOpenSkills: options => { void skillLibraryView.open(options); },
  onOpenPlugins: () => { void pluginLibraryView?.open(); },
  onOpenPluginUpdate: () => openOptionsAt('plugins-discover'),
  onTogglePlugin: id => { void pluginPanel?.toggle(id); },
  onNotice: (message, kind) => toast(message, kind),
});
function openAutomationDialog() {
  void import('./features/automation/automation-view.ts').then(view => view.openAutomation())
    .catch(error => toast(error.message || '无法打开自动化。', 'error'));
}
document.getElementById('open-automation')?.addEventListener('click', openAutomationDialog);
let selectionChatsDisposed = false;
selectionChatSessions = createSelectionChatSessions({ getConversationId: () => state.conversation?.id,
  createChat: (selection, anchorRect) => {
    const runtime = createSelectionChatRuntime({ selection, modelGateway, recordDiagnostic,
      getConfig: () => state.config,
      getProfile: chatRequestProfile,
      onSaved: () => { if (!selectionChatsDisposed) void refreshHistory().catch(() => {}); },
    });
    let chat: SelectionChatView;
    try {
      chat = createSelectionChatView({ document, runtime, selection, anchorRect, textPreview,
        getReplaceBlockReason: selectionChatReplaceBlockReason, onReplace: replaceWithSelectionChat,
        onHostBlocked: message => toast(message),
        fallbackFocus: () => input, onClose: () => {
          selectionChats.delete(chat);
          selectionChatSessions!.forget(chat);
        } });
    } catch (error) {
      Promise.resolve(runtime.close()).catch(() => {});
      throw error;
    }
    selectionChats.add(chat);
    return chat;
  },
});
function selectionChatReplaceBlockReason() {
  return !state.ready || state.generatingId || state.isSubmitting || state.compressing
    || agentSlot?.isBusy() || agentTaskRestart.isPending() || historyNavigation.busy
    ? '请先完成或停止主聊天区的任务，再替换当前对话。' : '';
}
function articleQuoteMutationBlocked() { return quoteMutationBlocked(state); }
async function replaceWithSelectionChat(runtime: ReturnType<typeof createSelectionChatRuntime>, { signal, isCurrent }: { signal: AbortSignal; isCurrent: () => boolean }) {
  const blocked = selectionChatReplaceBlockReason();
  if (blocked) throw new Error(blocked);
  return historyNavigation.run(async operation => {
    const check = () => {
      signal.throwIfAborted();
      operation.assertCurrent();
      if (!isCurrent()) throw new DOMException('追问窗口已关闭，未切换对话。', 'AbortError');
    };
    check();
    visualPreparation.cancel();
    conversationSaver.flush();
    if (state.conversation?.messages.length) await operation.read(saveCurrent({ required: true }));
    check();
    const conversation = await operation.read(runtime.takeConversation({ signal, isCurrent: () => { check(); return true; } }));
    check();
    const previous = state.conversation;
    operation.commit(() => {
      showConversation(conversation);
      agentTurnCallbacks.reconcile(conversation);
      application.repository.reconcile(conversation);
      application.reconcileIllustrations(conversation!);
      application.reconcileBackgroundRun?.(conversation);
      state.pendingPage = null;
      state.pageSelection = state.webpageSelection || null;
      state.draftSource = null;
      setHistoryOpen(false);
      renderConversation({ scroll: true });
      refreshContextUsage();
    });
    if (previous && previous.id !== conversation?.id) application.onConversationLeave?.(previous);
    void refreshHistory().catch(() => {});
    input.focus({ preventScroll: true });
    return true;
  }, { label: '打开单独追问对话' });
}
const articleQuoteView = createArticleQuoteView({ document, root: messagesElement, host: $('#article-quote-draft')!,
  getConversation: () => state.conversation, getSelection: () => state.pageSelection,
  scrollContainer: conversationView,
  getViewportRect: () => conversationView.getBoundingClientRect(),
  onLocateUnavailable: () => toast('当前对话中无法定位这段原文，引用内容仍已保留。'),
  focusInput: () => input.focus({ preventScroll: true }),
  onEdit: quote => {
    const blocked = articleQuoteMutationBlocked();
    if (blocked) { toast(blocked); return; }
    const ownerId = state.conversation?.id;
    let sourceRect = articleQuoteView.anchorRect(quote.id) || articleQuoteView.locate(quote.id);
    if (!sourceRect && quote.messageId) {
      ensureMessageVisible(quote.messageId);
      sourceRect = articleQuoteView.anchorRect(quote.id) || articleQuoteView.locate(quote.id);
    }
    const bounds = conversationView.getBoundingClientRect();
    const rect = sourceRect || { left: bounds.left + 16, right: bounds.right - 16,
      top: bounds.top + 16, bottom: bounds.top + 16, width: Math.max(0, bounds.width - 32), height: 0 };
    articleSelectionMenu.openQuote(quote, rect, {
      comment: quote.comment, title: '修改引用注释', ownerConversationId: ownerId,
      getAnchorRect: sourceRect ? () => articleQuoteView.anchorRect(quote.id) : undefined,
      sourceUnavailable: !sourceRect,
      isCurrent: () => state.conversation?.id === ownerId && articleQuotes(state.pageSelection).some(item => item.id === quote.id),
      onConfirm: comment => {
        if (state.conversation?.id !== ownerId) return false;
        const blocked = articleQuoteMutationBlocked();
        if (blocked) throw new Error(blocked);
        setPageSelection(updateArticleQuote(state.pageSelection, quote.id, comment));
        input.focus({ preventScroll: true });
        return true;
      },
    });
  },
  onRemove: id => removeDraftQuotes(id),
  onClear: () => removeDraftQuotes(),
});
function removeDraftQuotes(id?: string) {
  const blocked = articleQuoteMutationBlocked();
  if (blocked) { toast(blocked); return; }
  const previous = state.pageSelection;
  if (previous?.source !== 'conversation') return;
  const next = id ? removeArticleQuote(previous, id) : null;
  if (next) setPageSelection(next); else clearPageSelection();
  const after = state.pageSelection;
  draftActions.undoRemoval(id ? '已移除引用' : '已清空引用', () => setPageSelection(previous),
    () => state.pageSelection === after && !articleQuoteMutationBlocked());
}
const articleSelectionMenu = createArticleSelectionEntry({
  state, document, root: messagesElement, getViewportRect: () => conversationView.getBoundingClientRect(),
  getAgentSlot: () => agentSlot, setSelectionClearing: value => { selectionClearing = value; },
  pageQuestionChoice, setPageSelection, focusInput: () => input.focus({ preventScroll: true }),
  selectionChatsDisposed: () => selectionChatsDisposed,
  openChat: (selection, anchorRect) => selectionChatSessions!.open(selection, anchorRect),
  toast,
});
const scheduleReplyPaint = createReplyPaintScheduler({
  state, updateStreamingMessage, scheduleLayout: () => turnNavigator.scheduleLayout(), refreshContextUsage,
});
type SidepanelApplicationEvent = Parameters<Parameters<typeof application.subscribe>[0]>[0] & Partial<TurnRef> & {
  selection?: Selection | null; selectionUsed?: Selection | null;
  message?: string; kind?: string; scroll?: boolean; status?: string; restored?: boolean;
};
application.subscribe((event: SidepanelApplicationEvent) => {
  if (typeof selectionChats !== 'undefined') for (const chat of selectionChats) chat.sync();
  if (event.type === 'draft') { draftActions.clear(); pastedText.setValue(state.draft || ''); resizeInput(); promptOptimizer?.sync(); }
  else if (event.type === 'attachments') renderAttachments();
  else if (event.type === 'selection') {
    if (event.restored) {
      state.suppressedWebSelection = null;
      state.restoredWebSelection = Boolean(activeWebSelection()?.text);
    } else if (!activeWebSelection()?.text) {
      state.restoredWebSelection = false;
    }
    renderPageSelection();
    updateComposer();
  }
  else if (event.type === 'selection-submitted') {
    const usedWebSelection = event.selection?.source === 'conversation'
      ? event.selection.webpageSelection
      : event.selection;
    if (usedWebSelection?.text) {
      const currentWebSelection = activeWebSelection();
      if (!currentWebSelection || shouldReleaseSelection(currentWebSelection, usedWebSelection)) {
        clearWebSelection(usedWebSelection);
      }
    }
  }
  else if (event.type === 'composer') updateComposer();
  else if (event.type === 'queue') renderQueueBar();
  else if (event.type === 'context') { renderContextChip(); refreshContextUsage(); }
  else if (event.type === 'notice') toast(event.message, event.kind);
  else if (event.type === 'model-required') promptForConversationModel();
  else if (event.type === 'conversation') renderConversation({ scroll: event.scroll });
  else if (event.type === 'run:started' || (event.type === 'run:terminal' && !event.conversationId)) syncReadingCompanion();
  else if (event.type === 'run:bound' && event.conversationId === state.conversation?.id) syncReadingCompanion();
  else if (event.type === 'progress' || event.type === 'run:phase') {
    if (event.type === 'run:phase' && state.conversation?.id !== event.conversationId) return;
    const assistant = state.conversation?.messages.find(message => message.id === event.assistantId
      && (event.type === 'progress' || message.runId === event.runId));
    if (assistant) {
      if (event.type === 'run:phase') syncReadingCompanion();
      updateStreamingMessage(assistant.id);
    }
  } else if (event.type === 'run:message') {
    scheduleReplyPaint(event);
  } else if (event.type === 'reply-started') scrollToLatest(false);
  else if (event.type === 'reply-ended') {
    const usedWebSelection = event.selectionUsed?.source === 'conversation'
      ? event.selectionUsed.webpageSelection
      : event.selectionUsed;
    const currentWebSelection = activeWebSelection();
    if (usedWebSelection && currentWebSelection && shouldReleaseSelection(currentWebSelection, usedWebSelection)) {
      clearWebSelection(usedWebSelection);
    }
    renderConversation(); refreshContextUsage(); void refreshHistory().catch(() => {});
  } else if (event.type === 'run:terminal') {
    videoFrameActions.onTerminal(event);
    if (state.conversation?.id === event.conversationId) {
      const last=state.conversation?.messages.at(-1);
      if(last?.role==='assistant' && last.status==='complete' && last.runId===event.runId && event.status==='completed')reuseCandidate=last;
      syncReadingCompanion(undefined, event as SidepanelApplicationEvent & { status: string });
      renderConversation(); refreshContextUsage();
    }
  } else if (event.type === 'run:persistence-error') {
    toast('回答已生成，但保存调度失败，请保留当前会话并重试保存。', 'error');
  } else if (event.type === 'run:commit-error') {
    toast('本轮结果写入失败，请检查会话后重试。', 'error');
  } else if (event.type === 'compression-settled') {
    renderContextUsage(); updateComposer(); void processQueue();
  }
});


function updateStreamingMessage(id: string, conversation = state.conversation, immediate = false) {
  if (!conversation) return;
  const current = conversation === state.conversation;
  if (current) videoTimestampNavigation?.sync();
  const messages = conversation.messages;
  const index = messages.findIndex(item => item.id === id);
  const message = messages[index];
  const article = messagesElement.querySelector<HTMLElement>(`[data-message-id="${id}"]`);
  if (!message || !article) {
    if (current && messageWindow.current().hasNewer) updateLatestVisibility();
    return;
  }
  const latestAssistant = messages.findLast(item => item.role === 'assistant');
  const latestMessageRole = messages.at(-1)?.role || '';
  const presented = presentVideoNotesMessage(message, messages);
  updateMessageView({
    message: presented,
    bodyContent: replyText.display(conversation.id, presented, immediate),
    allowEdit: message === messages.at(-1) && messages[index - 1]?.role === 'user',
    frameActions: videoFrameActionsFor(message, conversation, application.videoFrameRecovery),
    allowImageReference: true,
    article,
    messagesElement,
    conversationView,
    followToPage: current && state.followToPage,
    followBottom: current ? replyBottomFollow(message, article.dataset.responseStatus === 'streaming') : undefined,
    showSuggestions: showSuggestionsFor(message, latestAssistant?.id, latestMessageRole),
    imageLayout: imageLayoutForReply(message, messages[index - 1]),
    hasImageModel: Boolean(requestProfile(state.config)?.imageProfile?.model),
    citationContext: citationContextForPage(replyPage(messages[index - 1], message, conversation.pageContext)),
    afterPaint: element => syncReplyReading(element, conversation, index),
    pluginReplyId: pluginReplyId(conversation, index),
  });
  if (current) {
    if (message.status !== 'streaming') pluginPanel?.syncMessages();
    updateLatestVisibility();
  }
}

function submitConversationMessage(text: string, options: SubmissionOptions) {
  try { options = withPluginSnapshot(options, () => pluginPanel?.snapshot()); }
  catch (error) { toast((error as Error).message, 'error'); return Promise.resolve(false); }
  promptOptimizer?.reset();
  return application.conversations.sendMessage(text, options);
}

async function sendMessage(text = pastedText.getValue(), options: SubmissionOptions = {}) {
  if(!options.fromQueue && state.attachments.some(item=>item.type==='document'&&item.templateSource)){
    if(agentSlot?.isMode()||state.videoDraft||pluginPanel?.current()||/^\/sum$/i.test(text.trim()))return toast('请移除原网页选区后再切换任务。');
    options={...options,directModelRequest:true,pageContextEnabled:false,agentTask:false,selection:null};
  }
  promptOptimizer?.reset();
  if (state.fundMode && fundVerificationDraft?.conversation === state.conversation && text.trim() && text === pastedText.getValue()
    && !options.fromQueue && !options.pageCommand && !options.agentTask && !options.requirePage && !Object.hasOwn(options, 'pageContextEnabled')) {
    if (state.disablePageContext) { toast('请先开启“基于当前页”。'); return; }
    const pageTargetPromise = capturePageTarget({
      queryActiveTab: () => chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => tab),
      sendMessage: message => chrome.runtime.sendMessage(message),
      expectedTarget: fundVerificationDraft.target,
    });
    pageTargetPromise.catch(() => {});
    options = { ...options, pageTargetPromise, requirePage: true };
  }
  return composerSubmission.sendMessage(text, options);
}

function stopActiveReply() { return application.conversations.stopActiveReply(); }

const summarizePage = createPageSummaryCommand({ state, getDraft: () => pastedText.getValue(), send: sendMessage,
  consumeSlash: () => {
    if (parseSlashQuery(input.value.trim()) === null) return;
    input.value = '';
    pastedText.handleInput();
    if (typeof slashCommands !== 'undefined') slashCommands.close();
  },
  notify: toast, modeBlockReason: composerModeBlockReason, isAgentBusy: () => agentSlot?.isBusy() });

async function switchToActivePage() {
  if (state.generatingId || state.isSubmitting || state.compressing || agentSlot?.isBusy() || !state.ready) return;
  let tab = null;
  try {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  } catch {
    tab = null;
  }
  syncActivePageSignal(tab);
  const previous = normalizePageContext(state.pendingPage || state.conversation?.pageContext);
  const source = await resolveCurrentPageSource(true, true);
  if (source.action !== 'read-active') {
    toast('浏览器当前没有可读取的网页。');
    return;
  }
  const page = await readCurrentPageForRequest('', { deep: true, target: tab });
  if (!page || !readMatchesActiveSource(page, source)) {
    toast('没有读取到浏览器当前页面的正文。', 'error');
    return;
  }
  adoptPageSource(page);
  if (previous && normalizePageUrl(previous.url) !== normalizePageUrl(page.url)) {
    toast(`页面来源已切换：${page.title || page.url}`);
  } else {
    toast('已读取当前页面。');
  }
}

const { handleAgentAction, rewind: rewindMessage, regenerate, restartAgent } = createHistoryMessageActions({
  getConversation: () => state.conversation,
  isHistoryBusy: () => historyMutationBusy,
  agentSlot, agentTaskRestart, messageRewind,
  regenerateReply: assistantId => application.conversations.regenerate(assistantId),
  toast,
});

async function exportChat(conversationId: string, { signal, isCurrent }: { signal?: AbortSignal; isCurrent?: () => boolean } = {}) {
  if (state.conversation?.id !== conversationId || !state.conversation?.messages.length || signal?.aborted) return;
  try {
    // Serialize synchronously before the browser save can outlive this chat.
    const { filename, content } = exportConversationMarkdown(state.conversation);
    const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
    await markdownDownloader({ blob, filename, signal });
    if (isCurrent?.()) toast('已选择导出位置，正在保存 Markdown。');
  } catch (error) {
    if ((error as Error).name !== 'AbortError' && isCurrent?.()) toast(`导出失败：${(error as Error).message || '请重试'}`, 'error');
  }
}

input.addEventListener('input', draftActions.handleInput);
input.addEventListener('keydown', (event) => {
  if (composerView.editing) return;
  if (promptOptimizing) {
    if (event.key === 'Escape') {
      event.preventDefault();
      void promptOptimizer?.toggle();
    } else if (!event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
    }
    return;
  }
  if (slashCommands?.handleKeydown(event)) return;
  if (tabMention?.handleKeydown(event)) return;
  if (event.key === 'Escape' && !event.isComposing && draftActions.dismiss()) {
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault();
    sendMessage();
  }
});
input.addEventListener('paste', (event) => {
  if (promptOptimizing) {
    event.preventDefault();
    return;
  }
  const images = Array.from(event.clipboardData?.files || []).filter((file) => file.type.startsWith('image/'));
  if (!images.length) { draftActions.paste(event); return; }
  event.preventDefault();
  addAttachments(images, 'image');
});
function resizeInput() {
  if (composerView.editing) return;
  const previousHeight = input.style.height;
  const pinned = !messagesElement.hidden && state.followToPage
    && conversationView.scrollHeight - conversationView.scrollTop - conversationView.clientHeight <= 1;
  input.style.height = 'auto';
  const height = input.scrollHeight;
  input.style.height = `${Math.min(height, 150)}px`;
  composerView.measure(height);
  if (pinned && input.style.height !== previousHeight) scrollToLatest();
}

bindComposerReplyButtons({
  sendButton, stopButton, sendMessage, stopActiveReply, updateComposer, renderConversation,
  getAgentSlot: () => agentSlot, agentTaskRestart,
});
optimizePromptButton.addEventListener('click', () => { void promptOptimizer?.toggle(); });
cancelOptimizePromptButton?.addEventListener('click', () => { if (promptOptimizing) void promptOptimizer?.toggle(); });
undoOptimizePromptButton.addEventListener('click', () => {
  if (promptOptimizer?.undo()) input.focus({ preventScroll: true });
});
let handoffFlashTimer: ReturnType<typeof setTimeout> | null = null;
function activateImageDraft(reference?: import('../types/domain.ts').ImageAttachment | null, { prompt = '', focusComposer = false } = {}) {
  if (!state.ready || input.readOnly || state.preparingAttachments) return;
  if (!pastedText.enabled) {
    const blocked = composerModeBlockReason('image');
    if (blocked) { toast(blocked, 'info'); return; }
  }
  try {
    if (!requestProfile(state.config)?.imageProfile?.model) throw new Error(IMAGE_MODEL_REQUIRED);
    if (reference && !state.attachments.some(item => item.type === 'image' && item.dataUrl === reference.dataUrl)) {
      imageReferenceForGeneration([...state.attachments, reference]);
      state.attachments = [...state.attachments, reference];
      readingCompanion.receive(state.conversation?.id);
    }
    const cleanPrompt = String(prompt || '').trim();
    if (cleanPrompt) {
      pastedText.setValue(IMAGE_DRAFT_PREFIX + cleanPrompt);
    } else {
      pastedText.setImageMode(true);
    }
    state.draft = pastedText.getValue();
    state.draftSource = null;
    state.rewoundCommand = null;
    state.videoDraft = null;
    state.directModelRequest = '';
    state.contextUsageScope = 'preview';
    pageQuestionChoice.clear();
    renderPageSelection();
    renderAttachments();
    resizeInput();
    updateComposer();
    if (focusComposer) {
      const composerBox = $('#composer');
        composerBox?.scrollIntoView?.({ behavior: allowsMotion(composerBox) ? 'smooth' : 'auto', block: 'nearest' });
      if (composerBox) {
        composerBox.classList.add('is-handoff-flash');
        clearTimeout(handoffFlashTimer!);
        handoffFlashTimer = setTimeout(() => composerBox.classList.remove('is-handoff-flash'), 1200);
      }
      input.focus();
      const end = input.value.length;
      input.setSelectionRange?.(end, end);
    } else {
      input.focus();
    }
  } catch (error) { toast((error as Error).message, 'error'); }
}
function activateVideoDraft({ target, illustration = 'off' }: Partial<import('./features/composer/composer-submission.ts').VideoDraft> = {}) {
  if (!state.ready || input.readOnly || state.preparingAttachments) return;
  if (!state.videoDraft) {
    const blocked = composerModeBlockReason('video');
    if (blocked) { toast(blocked, 'info'); return; }
  }
  if (pastedText.enabled) pastedText.setImageMode(false);
  if (agentSlot?.isMode()) agentSlot.setMode(false);
  state.draft = pastedText.getValue();
  state.draftSource = null;
  state.rewoundCommand = null;
  state.directModelRequest = '';
  state.videoDraft = { target: structuredClone(target!), illustration };
  pageQuestionChoice.clear();
  renderPageSelection();
  resizeInput();
  updateComposer();
  input.focus();
}
$('#generate-image-button')!.addEventListener('click', () => {
  toggleAttachMenu(false);
  activateImageDraft();
});
const multiTabCompare = createMultiTabCompare({
  document,
  sendMessage: message => chrome.runtime.sendMessage(message),
  notify: (msg: string, kind?: string) => toast(msg, kind),
  onApply: async formatted => {
    const ownerScope = compareOwnerScope;
    if (!ownerScope || !ownsComposerAsyncScopeNow(ownerScope)) return;
    const owner = state.conversation;
    const file = new File([formatted.text], formatted.name, { type: 'text/markdown' });
    const added = await addAttachments([file], 'document', { ephemeralScope: 'turn-tab-reference' },
      () => ownsComposerAsyncScopeNow(ownerScope));
    if (!added || state.conversation !== owner) return;
    if (formatted.prompt && !pastedText.getValue().trim()) {
      pastedText.setValue(formatted.prompt);
      state.draft = pastedText.getValue();
      resizeInput();
    }
    updateComposer();
    input.focus();
  },
});
let compareOwnerScope: ReturnType<typeof captureComposerAsyncScope> | null = null;
function openMultiTabCompare() {
  if (state.generatingId || state.preparingAttachments || agentSlot?.isBusy()) return;
  const blocked = composerModeBlockReason('compare');
  if (blocked) { toast(blocked, 'info'); return; }
  compareOwnerScope = captureComposerAsyncScope();
  void multiTabCompare.open();
}
$('#multi-tab-compare-button')?.addEventListener('click', () => {
  toggleAttachMenu(false);
  openMultiTabCompare();
});
type ComposerFundPrompt = Parameters<ReturnType<typeof createFundModeController>['fillQuickDraft']>[0];

function focusFundDraft() {
  state.draft = pastedText.getValue();
  resizeInput();
  updateComposer();
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}

function applyFundScenario(scenario: ComposerFundPrompt | null | undefined) {
  if (!scenario) return;
  const page = state.activePageSignal;
  if (scenario.requirePage && !isReadablePageUrl(page?.url)) {
    toast('当前页面没有可读取的正文。');
    return;
  }
  if (!state.fundMode) {
    if (!state.ready || state.generatingId || state.isSubmitting || state.preparingAttachments || agentSlot?.isBusy()) {
      toast('输入区正在准备或处理消息，请稍后再试。', 'info');
      return;
    }
    const blocked = composerModeBlockReason('fund');
    if (blocked) { toast(blocked, 'info'); return; }
    fundModeUi.setActive(true, { hasMessages: Boolean(state.conversation?.messages.length), autoSyncMarket: false });
  }
  fundModeUi.setSkill(scenario.skillId, scenario.id);
  fundVerificationDraft = scenario.requirePage && page ? { conversation: state.conversation, target: { ...page } } : null;
  if (fundVerificationDraft) state.draftSource = null;
  pastedText.setValue(scenario.prompt);
  focusFundDraft();
}
const fundModeUi = createFundModeController({
  appShell: $('#app'),
  welcome,
  fundBar: $('#fund-mode-bar'),
  fundWelcome: $('#fund-welcome'),
  getConversationId: () => state.conversation?.id ?? '',
  readDraft: () => pastedText.getPrompt(),
  input,
  attachMenuFundBtn: $('#fund-mode-toggle'),
  fundSkillChip: $('#fund-skill-chip'),
  pageHint: $('#fund-page-hint'),
  onSkillChange: (skillId) => {
    fundVerificationDraft = null;
    state.fundSkillId = skillId || '';
  },
  onInsertBasketCodes: (codes) => {
    if (!state.fundMode || input.readOnly || input.disabled) return false;
    const next = appendFundBasketCodes(input.value, codes, pastedText.getPrompt());
    if (next !== input.value) pastedText.setValue(next, { detectImageMode: false });
    focusFundDraft();
  },
  onOpenSettings: () => {
    toggleModelDropdown(false);
    const url = chrome.runtime.getURL?.('src/options/index.html#fund-section');
    if (url && chrome.tabs?.create) void chrome.tabs.create({ url });
    else chrome.runtime.openOptionsPage();
  },
  onModeChange: (active, { persist = true } = {}) => {
    state.fundMode = active;
    if (!active) {
      state.fundSkillId = '';
      fundVerificationDraft = null;
    }
    if (active && agentSlot?.isMode?.()) {
      agentSlot.setMode(false);
    }
    if (persist) rememberConversationFundMode(active);
    const hasMessages = Boolean(state.conversation?.messages?.length);
    welcomeView.setActive(!hasMessages && !active);
    updateComposer();
  },
  onQuickPrompt: applyFundScenario,
});
syncFundPageHint = () => fundModeUi.syncPageHint({
  pageEnabled: !state.disablePageContext && !normalizeDraftSource(state.draftSource),
  target: state.activePageSignal,
});
document.addEventListener('click', (event) => {
  const chip = (event.target as Element | null)?.closest?.<HTMLButtonElement>('button.fund-code-chip[data-fund-code]');
  if (chip?.dataset.fundCode && chip.closest('[data-fund-mode="true"]')) {
    fundModeUi.openFundCodeMenu(chip, chip.dataset.fundCode);
  }
});
function toggleFundMode() {
  if (state.generatingId || state.preparingAttachments || agentSlot?.isBusy()) return;
  if (!state.fundMode) {
    const blocked = composerModeBlockReason('fund');
    if (blocked) { toast(blocked, 'info'); return; }
  }
  const hasMessages = Boolean(state.conversation?.messages?.length);
  fundModeUi.toggle({ hasMessages });
}
$('#fund-mode-toggle')?.addEventListener('click', () => {
  toggleAttachMenu(false);
  toggleFundMode();
});
let templatesChanged=false, suggestionChanged=false;
void chrome.storage.local.get([TEMPLATE_KEY,suggestionKey]).then(data=>{
  if(!suggestionChanged)suggestReuse=data[suggestionKey]!==false;
  if(!templatesChanged){cachedTemplates=decodeTemplates(data[TEMPLATE_KEY]);renderWelcomePrompts()}
}).catch(()=>{});
chrome.storage.onChanged.addListener((changes,area)=>{
  if(area!=='local')return;
  if(changes[suggestionKey]){
    suggestionChanged=true;suggestReuse=changes[suggestionKey].newValue!==false;
    if(!suggestReuse){reuseCandidate=undefined;messagesElement.querySelector('.pl-suggestion')?.remove()}
  }
  if(changes[TEMPLATE_KEY]){
    templatesChanged=true;
    try{cachedTemplates=decodeTemplates(changes[TEMPLATE_KEY].newValue);renderWelcomePrompts()}catch{}
  }
});

function setIndependentPrompt(source?:{topicId:string; label:string}){
  if(!source)return;
  state.draftSource=requireIndependentDraftSource(source);
  state.rewoundCommand=null;
  agentSlot?.setMode(false);
  clearPageSelection();
}
const templates = createDeferredView<Parameters<ReturnType<typeof createTemplateLibrary>['open']>>({
  claim: claimDialogOpen,
  scope: () => JSON.stringify([state.conversation?.id, state.draftRevision, input.value, input.selectionEnd]),
  onError: error => toast((error as Error)?.message || '功能加载失败，请重试。', 'error'),
  async load() {
    const { createTemplateLibrary } = await import('./features/composer/template-library.ts');
    return () => createTemplateLibrary({
      gateway:modelGateway,
      profile:()=>state.accountSession?.mode==='account'&&state.accountSession.status!=='active'?null:chatRequestProfile(),
      input, owner: () => state.conversation, draft: pastedText.getEditableDraft, total: () => pastedText.getPrompt().length,
      apply: ({ text, anchors, cursor },source) => {
        setIndependentPrompt(source);
        pastedText.setValue(text, { detectImageMode: false, anchors });
        input.setSelectionRange(cursor, cursor);
        pastedText.handleInput();
        slashCommands.close();
      },
    });
  },
});
window.addEventListener('pagehide', templates.dispose, { once: true });
$('#open-templates')!.addEventListener('click', () => templates.open());
const slashCommands = createSlashCommandPalette({
  input,
  container: $('#composer')!,
  getCommands: () => {
    const fundOnlyCommands = state.fundMode
      ? [MARKET_TEMP_PROMPT_SCENARIO, ...FUND_WORKFLOW_ITEMS].map(scenario => ({
        id: `fund:${scenario.id}`,
        group: '基金研究 · 盈米 MCP',
        command: scenario.command,
        label: scenario.title,
        description: scenario.menuDesc || scenario.description,
        tip: scenario.tip || '',
        example: scenario.example || '',
        icon: scenario.icon,
        keywords: scenario.keywords,
        fundScenario: scenario,
      }))
      : [];
    const selectedSkillId = state.attachments.find(item => item.type === 'skill')?.skill?.id || state.conversationSkill?.id || '';
    return [
      { id: 'sum', group: '常用指令', command: '/sum', label: '总结当前页', description: '快速总结当前打开的网页内容', icon: 'article', keywords: ['summary', 'zongjie', '总结', '当前页'] },
      {
        id: 'prompt-menu',
        group: '常用指令',
        command: '/提示词',
        label: '提示词',
        description: '展开选择具体提示词',
        icon: 'pencil',
        keywords: ['prompt', 'template', 'tpl', 'muban', 'tishici', '提示词', '模板'],
        getChildren: () => [
          ...joinPrompts(cachedTemplates, state.welcomeTopics).map(item => ({
            id: `tpl:${item.id}`,
            command: item.title,
            label: item.title,
            description: item.subtitle || item.text.replace(/\s+/g, ' ').slice(0, 48),
            icon: 'message',
            templateText: item.text,
            independentSource: item.independent
              ? { topicId: item.topic?.id || 'tpl-' + item.id, label: item.title }
              : undefined,
          })),
          {
            id: 'template',
            command: '管理提示词',
            label: '管理提示词',
            description: '打开提示词库，新建、编辑或 AI 创建',
            icon: 'pencil',
          },
        ],
      },
      {
        id: 'skill-menu',
        group: '常用指令',
        command: '/技能',
        label: '技能',
        description: '展开选用常用技能指南',
        icon: 'sparkles',
        keywords: ['skill', 'jineng', '技能', '指南', '专注学习'],
        getChildren: () => [
          ...cachedSkills.map(record => {
            const parsed = parseSkillMarkdown(record.raw, { fileName: record.sourceFileName });
            const supported = parsed.compatibility.status === 'compatible';
            const active = selectedSkillId === record.id;
            return {
              id: `skill:${record.id}`,
              command: parsed.name,
              label: parsed.name,
              description: active ? `已选用 · ${parsed.description}` : supported ? parsed.description : '需适配 · 查看原因',
              icon: 'sparkles',
              skillRecord: record,
            };
          }),
          {
            id: 'skills-manage',
            command: '管理技能',
            label: '管理技能',
            description: '打开技能库，导入或 AI 创建技能',
            icon: 'pencil',
          },
        ],
      },
      { id: 'img', group: '专属模式', command: '/img', label: '生成图片', description: '进入图片生成模式', icon: 'sparkles', keywords: ['image', 'shengtu', '生图', '画图'] },
      { id: 'video', group: '专属模式', command: '/video', label: '视频笔记', description: 'YouTube 与 B 站视频笔记、截帧配图和画面识别', icon: 'video', disabled: Boolean($<HTMLButtonElement>('#video-notes-button')?.disabled), keywords: ['shipin', 'bili', 'youtube', '视频', '笔记'] },
      { id: 'compare', group: '专属模式', command: '/compare', label: '多页对比', description: '勾选 1–4 个标签页联合阅读与对比', icon: 'layers', keywords: ['duoye', 'duibi', 'yinyong', '多页', '对比', '引用', 'tab'] },
      { id: 'auto', group: '专属模式', command: '/auto', label: '自动化', description: '示范页面操作并设置本机定时任务', icon: 'network', keywords: ['auto', 'automation', 'zidonghua', '自动化', '定时', '教我操作'] },
      { id: 'fund', group: state.fundMode ? '基金研究 · 盈米 MCP' : '专属模式', command: '/fund', label: state.fundMode ? '退出基金模式' : '基金研究模式', description: state.fundMode ? '返回普通阅读与对话模式' : '开启盈米 MCP 金融基金研究工作台', icon: 'trending-up', keywords: ['jijin', 'fund', '基金', '理财', '盈米', 'mcp'] },
      ...fundOnlyCommands,
      ...(pluginPanel?.commands() ?? []),
    ];
  },
  onExecute: item => {
    if (item.id === 'template') { templates.open(true); return; }
    if (item.id === 'skills-manage') {
      pastedText.setValue('');
      state.draft = '';
      resizeInput();
      updateComposer();
      void skillLibraryView.open();
      return;
    }
    const { skillRecord } = item as { skillRecord?: import('./features/skills/skill-library.ts').SkillRecord };
    if (skillRecord) {
      pastedText.setValue('');
      state.draft = '';
      resizeInput();
      updateComposer();
      const parsed = parseSkillMarkdown(skillRecord.raw, { fileName: skillRecord.sourceFileName });
      if (parsed.compatibility.status !== 'compatible') {
        void skillLibraryView.open({ recordId: skillRecord.id });
        return;
      }
      const blocked = skillApplyBlockReason();
      if (blocked) { toast(blocked, 'info'); return; }
      try { applySkill(structuredClone(skillRecord)); }
      catch (error) { toast((error as Error).message || '无法选用此技能。', 'error'); }
      return;
    }
    const { templateText, independentSource } = item as { templateText?: string; independentSource?: Parameters<typeof setIndependentPrompt>[0] };
    if (templateText !== undefined) {
      try {
        const applied = insertPrompt(pastedText.getEditableDraft(), input.selectionEnd, expandPrompt(templateText), true, pastedText.getPrompt().length);
        setIndependentPrompt(independentSource);
        pastedText.setValue(applied.text, { detectImageMode: false, anchors: applied.anchors });
        input.setSelectionRange(applied.cursor, applied.cursor);
        pastedText.handleInput();
        slashCommands.close();
        resizeInput();
        updateComposer();
      } catch (err) {
        toast((err as Error).message, 'error');
      }
      return;
    }
    if (item.id === 'sum') { void summarizePage({ fromSlash: true }); return; }
    const slashConflictTarget = item.id === 'fund' && !state.fundMode ? 'fund'
      : item.id === 'compare' ? 'compare'
        : item.id === 'img' && !pastedText.enabled ? 'image'
          : item.id === 'video' && !state.videoDraft ? 'video'
            : '';
    const slashBlocked = slashConflictTarget ? composerModeBlockReason(slashConflictTarget) : '';
    if (slashBlocked) {
      pastedText.setValue(pastedText.enabled ? IMAGE_DRAFT_PREFIX : '');
      state.draft = pastedText.getValue();
      resizeInput();
      updateComposer();
      toast(slashBlocked, 'info');
      return;
    }
    pastedText.setValue('');
    state.draft = '';
    resizeInput();
    updateComposer();
    const fundScenario = (item as { fundScenario?: typeof FUND_WORKFLOW_ITEMS[number] }).fundScenario;
    if (item.id.startsWith('plugin:')) { void pluginPanel?.toggle(item.id.slice(7)); return; }
    if (fundScenario) { fundModeUi.fillQuickDraft(fundScenario); return; }
    if (item.id === 'fund') { toggleFundMode(); return; }
    if (item.id === 'compare') { openMultiTabCompare(); return; }
    if (item.id === 'auto') { openAutomationDialog(); return; }
    if (item.id === 'img') { activateImageDraft(); return; }
    if (item.id === 'video') { void videoNotesEntry?.activate(); return; }
  },
});
const tabMention = createTabMentionPalette({
  input,
  container: $('#composer')!,
  canOpen: () => !composerView.editing && !slashCommands.isOpen() && !state.generatingId && !state.isSubmitting && !state.preparingAttachments && !agentSlot?.isBusy() && !composerModeBlockReason('compare'),
  loadTabs: async () => {
    const response = await chrome.runtime.sendMessage({ type: 'LIST_READABLE_TABS' });
    if (response?.error) throw new Error(response.error);
    return Array.isArray(response?.tabs) ? response.tabs : [];
  },
  onSelect: async (tab, mention) => {
    const ownerScope = captureComposerAsyncScope();
    const isOwnerCurrent = () => ownsComposerAsyncScopeNow(ownerScope) && !composerModeBlockReason('compare');
    const shortTitle = String(tab?.title || tab?.url || '标签页').trim().slice(0, 28) || '标签页';
    const insertion = `「${shortTitle}」 `;
    const replaced = replaceTabMentionToken(input.value, mention, insertion);
    if (typeof input.setRangeText === 'function') {
      input.setRangeText(insertion, mention.start, mention.end, 'end');
    } else {
      input.value = replaced.value;
      input.setSelectionRange?.(replaced.caret, replaced.caret);
    }
    pastedText.handleInput();
    input.focus();

    const originConvId = state.conversation?.id;
    try {
      const response = await chrome.runtime.sendMessage({
        type: 'EXTRACT_MULTIPLE_TABS',
        tabs: [{ tabId: (tab as chrome.tabs.Tab).id, expectedUrl: tab.url, title: tab.title }],
      });
      if (!isOwnerCurrent() || state.conversation?.id !== originConvId || state.generatingId || state.isSubmitting || agentSlot?.isBusy()) return;
      if (response?.error) {
        toast(`未能引用「${shortTitle}」：${response.error}`, 'error');
        return;
      }
      const results = Array.isArray(response?.pages) ? response.pages : [];
      const formatted = formatMultiTabDocument(results);
      if (!formatted) {
        const reason = results[0]?.error || '未读取到可用正文';
        toast(`未能引用「${shortTitle}」：${reason}`, 'error');
        return;
      }
      const beforeCount = state.attachments.length;
      const file = new File([formatted.text], formatted.name, { type: 'text/markdown' });
      await addAttachments([file], 'document', { ephemeralScope: 'turn-tab-reference' }, isOwnerCurrent);
      if (!isOwnerCurrent() || state.conversation?.id !== originConvId) return;
      updateComposer();
      if (state.attachments.length > beforeCount) {
        toast(`已引用「${shortTitle}」，仅用于本轮提问。`);
      }
    } catch (error) {
      if (state.conversation?.id !== originConvId) return;
      toast(`未能引用「${shortTitle}」：${(error as Error | null | undefined)?.message || '读取失败'}`, 'error');
    }
  },
});
$('#clear-image-mode')!.addEventListener('click', () => {
  pastedText.setImageMode(false);
  state.draft = pastedText.getValue();
  renderPageSelection();
  updateComposer();
  input.focus();
});
$('#clear-video-mode')?.addEventListener('click', () => {
  state.videoDraft = null;
  updateComposer();
  input.focus();
});
$('#clear-agent-mode')?.addEventListener('click', () => {
  if (!agentSlot?.setMode(false)) return;
  input.focus();
});
$('#attach-menu')!.addEventListener('click', (event) => {
  const item = (event.target as Element).closest<HTMLButtonElement>('[data-attach-kind]');
  if (!item || item.disabled) return;
  toggleAttachMenu(false);
  const kind = item.dataset.attachKind;
  if (kind === 'image' || (kind === 'file' && (pastedText.enabled || agentSlot?.isMode()))) $('#image-input')!.click();
  else if (kind === 'document' || kind === 'file') $('#document-input')!.click();
});
$('#image-input')?.addEventListener('change', (event) => {
  addAttachments((event.target as HTMLInputElement).files, 'image');
  (event.target as HTMLInputElement).value = '';
});
$('#document-input')!.addEventListener('change', (event) => {
  addAttachments((event.target as HTMLInputElement).files);
  (event.target as HTMLInputElement).value = '';
});
$('#attachment-list')!.addEventListener('click', (event) => {
  const pinButton = (event.target as Element).closest<HTMLElement>('[data-pin-skill-id]');
  if (pinButton) {
    const turnSkill = state.attachments.find(
      (attachment): attachment is Extract<Attachment, { type: 'skill' }> => attachment.type === 'skill' && attachment.id === pinButton.dataset.pinSkillId,
    );
    if (!turnSkill?.skill) return;
    try {
      const snapshot = createConversationSkillSnapshot({
        id: turnSkill.skill.id,
        raw: turnSkill.skill.raw,
        sourceFileName: turnSkill.skill.sourceFileName,
        importedAt: turnSkill.skill.importedAt,
        builtin: isBuiltinSkillId(turnSkill.skill.id),
      });
      state.attachments = state.attachments.filter(attachment => attachment.type !== 'skill');
      rememberConversationSkill(snapshot);
      renderAttachments(); updateComposer(); input.focus();
    } catch (error) {
      toast((error as Error).message || '无法设为本对话常驻技能。', 'error');
    }
    return;
  }
  const button = (event.target as Element).closest<HTMLElement>('[data-attachment-id]');
  if (!button) return;
  const previous = state.attachments;
  const removed = previous.find(item => item.id === button.dataset.attachmentId);
  if (!removed) return;
  const remaining = state.attachments = previous.filter(item => item !== removed);
  renderAttachments();
  updateComposer();
  draftActions.undoRemoval('已移除材料', () => {
    state.attachments = previous;
    renderAttachments();
    updateComposer();
  }, () => state.attachments === remaining && !state.preparingAttachments && !state.isSubmitting
    && (removed.type !== 'skill' || !state.conversationSkill && !composerModeBlockReason('skill')));
  input.focus();
});
document.addEventListener('click', (event) => {
  if (!(event.target as Element).closest('.context-control')) setContextPanel(false);
}, true);
$('#composer')!.addEventListener('dragover', (event) => {
  if (!event.dataTransfer?.types.includes('Files')) return;
  event.preventDefault();
  if (!(event.currentTarget as HTMLElement).classList.contains('is-dragging') && !state.isSubmitting && !state.generatingId)
    readingCompanion.receive(state.conversation?.id);
  $('#composer')!.classList.add('is-dragging');
});
$('#composer')!.addEventListener('dragleave', (event) => {
  if (!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null)) $('#composer')!.classList.remove('is-dragging');
});
$('#composer')!.addEventListener('drop', (event) => {
  if (!event.dataTransfer?.files.length) return;
  event.preventDefault();
  $('#composer')!.classList.remove('is-dragging');
  void addAttachments(event.dataTransfer.files);
});
$('#new-chat')!.addEventListener('click', createNewConversationAction({
  isHistoryBusy: () => historyMutationBusy, newConversation, toast,
}));
previousChatWrap?.addEventListener('pointerenter', () => {
  if (previousConversationSwitch && !previousChatWrap!.hidden) previousChatTip!.hidden = false;
});
previousChatBtn?.addEventListener('focus', () => {
  if (previousConversationSwitch && !previousChatWrap!.hidden) previousChatTip!.hidden = false;
});
previousChatWrap?.addEventListener('pointerleave', () => { previousChatTip!.hidden = true; });
previousChatBtn?.addEventListener('blur', () => { previousChatTip!.hidden = true; });
previousChatBtn?.addEventListener('click', () => {
  previousChatTip!.hidden = true;
  const target = previousConversationSwitch;
  if (!target?.id || !target.hasMessages || target.id === state.conversation?.id || historyMutationBusy) return;
  void selectConversation(target.id).catch(error => toast((error as Error).message || '切换对话失败。', 'error'));
});
$('#setup-required')!.addEventListener('click', async (event) => {
  if (!(event.target as Element).closest('button')) return;
  const setup = $('#setup-required')!;
  if (setup.dataset.storageAction !== 'reauthorize') {
    openOptionsAt(setupBannerTarget(setup.dataset.storageKind));
    return;
  }
  const button = (event.target as Element).closest('button')!;
  button.disabled = true;
  button.textContent = '授权中…';
  try {
    const restored = await restoreConversationDirectory();
    state.storageInfo = await getDirectoryInfo();
    if (!restored || !state.storageInfo.granted) {
      toast('没有获得本地文件夹权限，请稍后重试，或去设置重新选择文件夹。', 'error');
      return;
    }
    renderStorageBadge();
    renderLocalPrompt();
    try {
      await migrateLegacyConversations();
    } catch {
      // History refresh still works even if legacy migration is unavailable.
    }
    await refreshHistory();
    renderConversation();
    toast(`已恢复“${state.storageInfo.name || '本地文件夹'}”的读写权限。`);
  } finally {
    button.disabled = false;
    if (!state.storageInfo?.granted) {
      renderLocalPrompt();
    }
  }
});
$('#context-meter-button')!.addEventListener('click', (event) => {
  event.stopPropagation();
  setContextPanel($('#context-popover')!.hidden as boolean);
});
$('#context-usage-scope')!.addEventListener('change', event => {
  state.contextUsageScope = (event.target as HTMLSelectElement).value === 'request' ? 'request' : 'preview';
  renderContextUsage();
});
$('#save-conversation')!.addEventListener('click', async () => {
  if (historyMutationBusy) { toast('正在整理历史对话，请稍后保存。'); return; }
  const conversation = state.conversation;
  try {
    const result = await saveConversationManually({ conversation, saver: conversationSaver,
      getDirectoryInfo, promote: promoteTemporaryConversation as Parameters<typeof saveConversationManually>[0]['promote'], signal: startupController.signal });
    if (!result || startupController.signal.aborted) return;
    if (result.status === 'needs-permission') {
      if (state.conversation !== conversation) return;
      if (result.configured) {
        renderLocalPrompt();
        toast('本地文件夹权限已失效，请先点击上方的“恢复权限”。', 'error');
      } else {
        toast('请先在设置中授权本地文件夹。');
        openOptionsAt('storage');
      }
      return;
    }
    if (state.conversation === conversation) renderConversation();
    toast(result.saved.syncStatus === 'pending' ? '对话已保存到浏览器，等待同步到本地文件夹。' : '对话已保存到本地文件夹。');
    await refreshHistory();
  } catch (error) {
    if (!startupController.signal.aborted) toast((error as Error).message || '本地保存失败，请检查文件夹权限。', 'error');
  }
});
$('#page-locate')?.addEventListener('click', openSourcePage as EventListener);
$('#page-locate')?.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    openSourcePage();
  }
});
$('#chat-effort')!.addEventListener('change', (event) => {
  const model = activeChatProfile();
  if (model?.supportsReasoning && !(event.target as HTMLSelectElement).disabled) rememberConversationModel(model, (event.target as HTMLSelectElement).value);
});

$('#theme-toggle')?.addEventListener('click', toggleTheme);

let effortCloseTimer: ReturnType<typeof setTimeout> | null = null;
const clearEffortCloseTimer = () => {
  if (effortCloseTimer) {
    clearTimeout(effortCloseTimer);
    effortCloseTimer = null;
  }
};

$('#model-trigger')?.addEventListener('click', (event) => {
  event.stopPropagation();
  clearEffortCloseTimer();
  toggleModelDropdown();
});

$('#model-dropdown')?.addEventListener('click', (event) => {
  event.stopPropagation();
  if ($<HTMLButtonElement>('#model-trigger')!.disabled) return;
  const modelItem = (event.target as Element).closest<HTMLElement>('[data-model-id]');
  if (modelItem) {
    clearEffortCloseTimer();
    const modelId = modelItem.dataset.modelId;
    const selected = selectModelOption(state.config, modelId);
    if (!selected) return;
    if (selected.id !== state.selectedModelId) rememberConversationModel(selected);
    toggleModelDropdown(false);
    return;
  }

  const effortPill = (event.target as Element).closest<HTMLElement>('[data-effort]');
  if (effortPill) {
    clearEffortCloseTimer();
    const model = activeChatProfile();
    if (model?.supportsReasoning) rememberConversationModel(model, effortPill.dataset.effort!);
    if (!$('#model-dropdown')?.hidden && allowsMotion(effortPill)) {
      effortCloseTimer = setTimeout(() => {
        effortCloseTimer = null;
        toggleModelDropdown(false);
      }, 150);
    } else {
      toggleModelDropdown(false);
    }
    return;
  }

  const settingsBtn = (event.target as Element).closest('#dropdown-open-settings');
  if (settingsBtn) {
    clearEffortCloseTimer();
    toggleModelDropdown(false);
    chrome.runtime.openOptionsPage();
  }
});

document.addEventListener('click', (event) => {
  if (!(event.target as Element).closest('#model-switcher')) {
    clearEffortCloseTimer();
    toggleModelDropdown(false);
  }
}, { capture: true });

$('#welcome')?.addEventListener('click', createWelcomeAction({
  state, input, pastedText, summarizePage, getComposer: () => $('#composer'),
  getWelcomeTopics: libraryTopics, getAgentSlot: () => agentSlot,
  clearPageSelection, resizeInput, updateComposer,
}));

$('#welcome-topics-settings')?.addEventListener('click',()=>templates.open());

queueReview = createQueueReview({
  state, openButton: $<HTMLButtonElement>('#queue-open')!, dialog: $<HTMLDialogElement>('#queue-review')!,
  modelName: id => activeModel(state.config, id)?.name,
  conversationName: id => state.conversations.find(item => item.id === id)?.title,
  recall: recallQueueItem,
  resume() { renderQueueBar(); void processQueue(); },
});
$('#queue-recall')?.addEventListener('click', () => recallQueueItem());


const composerPageToggle = $<HTMLInputElement>('#composer-page-toggle');
const composerPagePill = $<HTMLButtonElement>('#composer-page-pill');
if (composerPageToggle) {
  composerPageToggle.addEventListener('change', () => {
    setPageMode(composerPageToggle.checked);
  });
}
$('#composer-page-choice')?.addEventListener('click', event => {
  const action = (event.target as Element).closest<HTMLElement>('[data-page-choice]')?.dataset.pageChoice;
  if (action === 'page' || action === 'plain') void pageQuestionChoice.choose(action === 'page');
});
// Global outside-click and ESC listeners for sources popover (auto-close)
document.addEventListener('click', (event) => {
  if ((event.target as Element).closest('.message-sources')) return;
  const openSources = document.querySelectorAll('.message-sources.is-open');
  for (const wrap of openSources) {
    const popover = wrap.querySelector<HTMLElement>('.sources-popover');
    const toggle = wrap.querySelector('[data-action="toggle-sources"]');
    if (popover) popover.hidden = true;
    if (toggle) toggle.setAttribute('aria-expanded', 'false');
    wrap.classList.remove('is-open');
  }
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    const openSources = document.querySelectorAll('.message-sources.is-open');
    for (const wrap of openSources) {
      const popover = wrap.querySelector<HTMLElement>('.sources-popover');
      const toggle = wrap.querySelector('[data-action="toggle-sources"]');
      if (popover) popover.hidden = true;
      if (toggle) toggle.setAttribute('aria-expanded', 'false');
      wrap.classList.remove('is-open');
    }
  }
});

$('#page-refresh')?.addEventListener('click', switchToActivePage);
$('#locate-selection')?.addEventListener('click', () => { void pageSelectionLocator.locate(activeWebSelection()); });
$('#clear-selection')!.addEventListener('click', () => clearWebSelection());
function renderAccountStatus() {
  const session = state.accountSession;
  const drawerBtn = $('#drawer-account-btn');
  const drawerLabel = drawerBtn?.querySelector('[data-drawer-account-label]');
  const authBanner = $('#account-auth-banner');
  const authText = authBanner?.querySelector('[data-account-banner-text]');

  if (drawerBtn && drawerLabel) {
    if (session?.mode === 'account') {
      const display = session.user?.displayName || session.user?.username || '已登录';
      drawerLabel.textContent = display;
      drawerBtn.dataset.status = session.status || 'active';
      drawerBtn.title = `账号模式：${display}（点击前往账号与接入设置）`;
    } else if (hasSavedAccountSession(session)) {
      drawerLabel.textContent = 'API 接入';
      drawerBtn.dataset.status = 'local';
      drawerBtn.title = '当前为 API 接入模式（已保留登录账号，点击切换或管理）';
    } else {
      drawerLabel.textContent = '账号登录';
      drawerBtn.dataset.status = 'local';
      drawerBtn.title = '点击登录 UNK AI 账号';
    }
  }

  if (authBanner && authText) {
    const needsRelogin = session?.mode === 'account' && (session.status === 'expired' || session.status === 'disabled');
    authBanner.hidden = !needsRelogin;
    if (needsRelogin) {
      authText.textContent = session.status === 'disabled'
        ? '当前账号已被管理员停用，请重新登录或切回自定义模式。'
        : '账号登录已失效，请重新登录以继续使用。';
    }
  }
  syncOnboardingCard();
}

$('#open-settings')!.addEventListener('click', () => {
  toggleModelDropdown(false);
  openOptionsAt();
});
$('#drawer-account-btn')?.addEventListener('click', () => {
  toggleModelDropdown(false);
  if (state.accountSession?.mode === 'account' || hasSavedAccountSession(state.accountSession)) {
    openOptionsAt('account');
    return;
  }
  historyLayout.setOpen(false);
  accountLoginModal.open();
});
$('#account-relogin-btn')?.addEventListener('click', () => {
  const reason = state.accountSession?.status === 'disabled'
    ? '当前账号已被管理员停用，请重新登录其他账号或联系管理员。'
    : '账号登录已失效，请重新输入账号密码登录。';
  accountLoginModal.open({
    initialUsername: state.accountSession?.user?.username || '',
    initialServerUrl: state.accountSession?.serverUrl || '',
    reason,
  });
});
$('#open-history')!.addEventListener('click', async () => {
  setHistoryOpen(true);
  try {
    await refreshHistory();
    historySidebar.restoreUndo(await getLatestConversationDeletion());
  } catch (error) { toast((error as Error).message || '读取历史失败，请重试。', 'error'); }
});
$('#close-history')!.addEventListener('click', () => historyLayout.setOpen(false));
$('#drawer-backdrop')!.addEventListener('click', () => historyLayout.setOpen(false));

const historySearchInput = $<HTMLInputElement>('#history-search-input');
const historySearchClear = $('#history-search-clear');
if (historySearchInput) {
  historySearchInput.addEventListener('input', () => {
    state.historySearchQuery = historySearchInput.value;
    if (historySearchClear) historySearchClear.hidden = !historySearchInput.value;
    renderHistoryList();
  });
}
if (historySearchClear && historySearchInput) {
  historySearchClear.addEventListener('click', () => {
    historySearchInput.value = '';
    state.historySearchQuery = '';
    historySearchClear.hidden = true;
    historySearchInput.focus();
    renderHistoryList();
  });
}
historyDrawer!.addEventListener('keydown', (event) => {
  if (event.key !== 'Tab' || historyLayout.isDocked()) return;
  const focusable = [...historyDrawer!.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled)')]
    .filter(node => !node.hidden && node.getClientRects().length);
  const first = focusable[0];
  const last = focusable.at(-1);
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last!.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first!.focus();
  }
});
$('#scroll-latest button')!.addEventListener('click', () => scrollToLatest(true));
// Disclosure transitions and composer resizing change the remaining distance without a scroll event.
const latestLayoutObserver = new ResizeObserver(() => {
  if (state.followToPage && messagesElement.querySelector(':scope > [data-response-status="streaming"] > [data-message-content]:not(:empty)')) {
    replyScroll.follow();
  }
  updateLatestVisibility();
});
latestLayoutObserver.observe(messagesElement, { box: 'border-box' });
latestLayoutObserver.observe(conversationView);

for (const bar of [messagesWindowTop, messagesWindowBottom]) {
  bar?.addEventListener('click', (event) => {
    const action = (event.target as Element).closest<HTMLElement>('[data-window-action]')?.dataset.windowAction;
    if (action === 'load-older') applyWindowLoad('older');
    else if (action === 'load-newer') applyWindowLoad('newer');
    else if (action === 'jump-latest') scrollToLatest(true);
  });
}

messagesElement.addEventListener('click', async (event) => {
  const tryNextChip = (event.target as Element).closest<HTMLElement>('.try-next-chip');
  if (tryNextChip && tryNextChip.dataset.suggestion) {
    event.preventDefault();
    if (!nextExplorationEnabled) return;
    if (historyMutationBusy) { toast('正在整理历史对话，请稍后重试。'); return; }
    if (agentSlot?.isBusy()) return;
    const sourceArticle = tryNextChip.closest<HTMLElement>('[data-message-id]');
    const sourceAssistant = find(state.conversation?.messages, (message) => message.id === sourceArticle?.dataset.messageId);
    if (!sourceAssistant || state.conversation?.messages.at(-1) !== sourceAssistant) return;
    const sourceIndex = state.conversation?.messages?.indexOf(sourceAssistant) ?? -1;
    const sourceQuestion = sourceIndex > 0 ? state.conversation!.messages[sourceIndex - 1] : null;
    if (sourceAssistant && sourceQuestion?.role === 'user' && samePrompt(tryNextChip.dataset.suggestion, sourceQuestion.displayContent || sourceQuestion.content || '')) {
      await regenerate(sourceAssistant.id);
      return;
    }
    pastedText.setValue(tryNextChip.dataset.suggestion);
    state.draftSource = null;
    state.rewoundCommand = null;
    resizeInput();
    if (sourceAssistant.videoNotesOutcome === 'notes') {
      setPageSelection(null);
      await sendMessage(undefined, { pageContextEnabled: false, agentTask: false, replaceActiveReply: true });
    } else await sendMessage(undefined, { replaceActiveReply: true });
    return;
  }
  const button = (event.target as Element).closest<HTMLButtonElement>('[data-action]');
  const agentButton = (event.target as Element).closest<HTMLElement>('[data-agent-action]');
  if (agentButton) {
    await handleAgentAction(agentButton);
    return;
  }
  if (!button) return;
  const messageElement = button.closest<HTMLElement>('[data-message-id]');
  if (!messageElement) return;
  const id = messageElement.dataset.messageId!;
  const message = find(state.conversation?.messages, (item) => item.id === id) as import('./features/messages/message-view.ts').RenderedMessage | undefined;
  if (!message) return;
  if (button.dataset.action === 'turn-materials' || button.dataset.action === 'review-citation') {
    openTurnMaterials(messageElement, button, {
      owner: () => state.conversation,
      quote: articleSelectionMenu.quote,
      locate: target => { void pageCitationNavigator.locate(target); },
      open: readingDialog.open,
      close: readingDialog.close,
      focusInput: () => input.focus({ preventScroll: true }),
      notice: text => toast(text, 'info'),
    });
    return;
  }
  if (button.dataset.action === 'locate-message-web-selection') {
    const webSelection = message.selection?.source === 'conversation' ? message.selection.webpageSelection : message.selection;
    if (webSelection?.text) void pageSelectionLocator.locate(webSelection, { historical: true });
    return;
  }
  if (button.dataset.action === 'locate-message-quote') {
    const targetId = message.selection?.source === 'conversation' ? message.selection.messageId : '';
    let jumped = false;
    let targetElement = targetId ? messagesElement.querySelector<HTMLElement & { _locateFlashTimer?: ReturnType<typeof setTimeout> }>(`[data-message-id="${CSS.escape(targetId)}"]`) : null;
    if (!targetElement && targetId) {
      jumped = ensureMessageVisible(targetId).jumped;
      targetElement = messagesElement.querySelector<HTMLElement & { _locateFlashTimer?: ReturnType<typeof setTimeout> }>(`[data-message-id="${CSS.escape(targetId)}"]`);
    }
    if (!targetElement) {
      toast('原引用回答已不在当前对话中。');
      return;
    }
    state.followToPage = false;
    updateLatestVisibility();
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    targetElement.scrollIntoView({ behavior: jumped || reduced ? 'auto' : 'smooth', block: 'center' });
    targetElement.classList.add('is-locate-flash');
    clearTimeout(targetElement._locateFlashTimer);
    targetElement._locateFlashTimer = setTimeout(() => targetElement!.classList.remove('is-locate-flash'), 1450);
    return;
  }
  if (button.dataset.action === 'copy-code') {
    await copyCodeBlock(button, { writeText: text => navigator.clipboard.writeText(text), notify: toast });
    return;
  }
  if (['toggle-mermaid-source', 'copy-mermaid-source', 'expand-mermaid'].includes(button.dataset.action!)) {
    await handleMermaidAction(button, { writeText: text => navigator.clipboard.writeText(text), notify: toast });
    return;
  }
  if (isSvgAction(button.dataset.action)) {
    await handleSvgAction(button, { writeText: text => navigator.clipboard.writeText(text), notify: toast });
    return;
  }
  if (['toggle-chart-source', 'copy-chart-source', 'expand-chart'].includes(button.dataset.action!)) {
    await handleChartAction(button, { writeText: text => navigator.clipboard.writeText(text), notify: toast });
    return;
  }
  if (button.dataset.action === 'expand-table') {
    openTablePreview(button, { writeText: text => navigator.clipboard.writeText(text), notify: toast });
    return;
  }
  if (button.dataset.action === 'reference-image') {
    const image = message.role === 'assistant' && message.attachments?.find((item): item is ImageAttachment =>
      item.id === button.dataset.imageId && isAnswerIllustration(item));
    if (image) activateImageDraft({ id: makeId(), type: 'image', name: `参考图 · ${image.name || '对话图片'}`, dataUrl: image.dataUrl,
      width: image.width, height: image.height, source: 'conversation-image' });
    return;
  }
  if (button.dataset.action === 'handoff-image-command') {
    const prompt = button.closest<HTMLElement>('.image-command-handoff')?.dataset?.imagePrompt || '';
    activateImageDraft(null, { prompt, focusComposer: true });
    return;
  }
  if (button.dataset.action === 'cancel-illustration') {
    application.cancelIllustrations(id);
    return;
  }
  if (button.dataset.action === 'export-diagnostics') {
    if (diagnosticExportBusy) return;
    button.disabled = true;
    try { await exportConversationDiagnostics(state.conversation!.id, id); }
    finally { button.disabled = false; }
    return;
  }
  if (button.dataset.action === 'export-fund-report-html' || button.dataset.action === 'print-fund-report') {
    const current = state.conversation;
    if (!current || message.role !== 'assistant' || !message.fundMode) return;
    button.closest<HTMLElement>('.fund-report-export-options:popover-open')?.hidePopover();
    button.disabled = true;
    try { await exportFundReport(current, id, button.dataset.action === 'print-fund-report' ? 'print' : 'html'); }
    finally { button.disabled = false; }
    return;
  }
  if (button.dataset.action === 'restart-agent') {
    await restartAgent(id);
    return;
  }
  if (button.dataset.action === 'toggle-error') {
    const keyboardFocus = event.detail === 0 && document.activeElement === button;
    message.errorExpanded = !message.errorExpanded;
    state.followToPage = false;
    updateStreamingMessage(message.id);
    if (keyboardFocus) messagesElement.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(message.id)}"] [data-action="toggle-error"]`)?.focus({ preventScroll: true });
    updateLatestVisibility();
    return;
  }
  if (button.dataset.action === 'toggle-thinking') {
    const willOpen = button.getAttribute('aria-expanded') !== 'true';
    message.userToggledThinking = true;
    message.thinkingExpanded = willOpen;
    if (willOpen) state.followToPage = false;
    setThinkingExpanded(button, willOpen);
    return;
  }
  if (button.dataset.action === 'copy-user') {
    const textToCopy = message.displayContent || message.content || '';
    const isCurrent = () => messagesElement.contains(button);
    try {
      await awaitWithTimeout(navigator.clipboard.writeText(textToCopy), { timeoutMs: 3000, message: '复制等待超时，请检查剪贴板。' });
    } catch (error) {
      if (isCurrent()) toast((error as Error | null | undefined)?.name === 'TimeoutError' ? (error as Error).message : '复制失败，请手动选择文字。', 'error');
      return;
    }
    if (!isCurrent()) return;
    showCopied(button);
    announceCopy('提问内容已复制');
    return;
  }
  if (button.dataset.action === 'message-tools' && state.conversation) {
    messageTools.open(state.conversation, message, button);
    return;
  }
  if (button.dataset.action === 'edit-failed-question') {
    const messages = state.conversation?.messages;
    const question = messages?.at(-2);
    if (message !== messages?.at(-1) || question?.role !== 'user' || message.agent
      || !['stopped', 'error'].includes(message.status || '')) return;
    if (pastedText.getPrompt() || state.attachments.length || state.pageSelection || state.videoDraft) {
      toast('输入框已有草稿或材料，请先处理后再回退修改。', 'info');
      return;
    }
    await rewindMessage(question.id);
    return;
  }
  if (button.dataset.action === 'rewind') {
    await rewindMessage(id);
    return;
  }
  if (button.dataset.action === 'toggle-sources') {
    const wrap = button.closest('.message-sources');
    const popover = wrap?.querySelector<HTMLElement>('.sources-popover');
    if (popover) {
      const isHidden = popover.hidden;
      popover.hidden = !isHidden;
      button.setAttribute('aria-expanded', String(isHidden));
      wrap!.classList.toggle('is-open', isHidden as boolean);
    }
    return;
  }
  if (button.dataset.action === 'preview-visual-evidence') {
    const preview = visualEvidencePreview(message.visualContextSummary, Number(button.dataset.visualIndex));
    if (preview) imagePreview.open({ ...preview, trigger: button });
    return;
  }
  if (button.dataset.action === 'copy') {
    messageCopy.open({ button, message: presentVideoNotesMessage(message, state.conversation?.messages, { includeScope: true }), conversationId: state.conversation?.id });
    return;
  } else if (button.dataset.action!.startsWith('video-frame-')) {
    await videoFrameActions.activate(id, button.dataset.action!.slice('video-frame-'.length) as Parameters<typeof videoFrameActions.activate>[1]);
  } else if (button.dataset.action === 'regenerate' || button.dataset.action === 'retry') {
    await regenerate(id);
  }
});

for (const dialog of document.querySelectorAll('dialog')) {
  if (dialog.classList.contains('ho-dialog')) continue;
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
}
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    toggleModelDropdown(false);
    if (historyLayout.isOpen() && !historyLayout.isDocked()) historyLayout.setOpen(false);
  }
});
chrome.storage?.onChanged?.addListener((changes, area) => {
  if (area === 'local' && changes.theme && document.documentElement.dataset.seasonal !== 'pixel-day') {
    applyTheme(changes.theme.newValue || 'light');
  }
  if (area === 'local' && Object.prototype.hasOwnProperty.call(changes, BOOKMARKS_STORAGE_KEY)) {
    void refreshBookmarks();
  }
  if (area === 'local' && changes.interfacePreferences) {
    const applied = applyAppearance(document, changes.interfacePreferences.newValue);
    if (!applied.showContextMeter) setContextPanel(false);
  }
  if (area === 'local' && changes[WELCOME_TOPICS_KEY] && !startupController.signal.aborted) {
    state.welcomeTopicsChanged = true;
    try { state.welcomeTopics = decodeWelcomeTopics(changes[WELCOME_TOPICS_KEY].newValue); renderWelcomePrompts(); } catch {}
  }
  if (area === 'local' && changes.storageDirectoryMeta) {
    getDirectoryInfo().then((info) => {
      const wasGranted = Boolean(state.storageInfo?.granted);
      state.storageInfo = info;
      renderStorageBadge();
      renderLocalPrompt();
      if (info.granted) {
        void retryPendingConversationWrites().then((result) => {
          const sync = result.conversations.find(item => item.id === state.conversation?.id);
          if (sync) { Object.assign(state.conversation!, sync); renderStorageBadge(); }
          return refreshHistory();
        });
      }
    }).catch(() => {});
  }
  if (area === 'local' && changes.accountSession) {
    state.accountSession = changes.accountSession.newValue as Awaited<ReturnType<typeof getAccountSession>> || null;
    renderAccountStatus();
    promptOptimizer?.sync();
  }
  if (area === 'local' && changes.providerConfig) {
    configRevision++;
    state.config = normalizeProviderConfig(changes.providerConfig.newValue as Parameters<typeof normalizeProviderConfig>[0]);
    syncConversationModel();
    updatePageToolbar();
    updateComposer();
    renderLocalPrompt();
    state.contextUsage = null;
    refreshContextUsage();
    renderQueueBar();
    if (state.ready) void processQueue();
  }
  if (area === 'session' && Object.prototype.hasOwnProperty.call(changes, 'pageSelection')) {
    const nextSelection = changes.pageSelection!.newValue as import('../types/domain.ts').SelectionSource | null | undefined;
    if (!nextSelection) {
      setPageSelection(null, { fromSync: true });
    } else if (!selectionClearing && activeTabResolved && pageSelectionBelongsToTab(nextSelection, state.activePageSignal)) {
      if (state.suppressedWebSelection && nextSelection.selectedAt
        && nextSelection.selectedAt !== state.suppressedWebSelection.selectedAt) {
        state.suppressedWebSelection = null;
      }
      setPageSelection(nextSelection, { fromSync: true });
    }
  }
  if (area === 'session' && Object.prototype.hasOwnProperty.call(changes, PAGE_SELECTION_ACTION_KEY)) {
    selectionExplainAction.receive(changes[PAGE_SELECTION_ACTION_KEY]!.newValue as Parameters<typeof selectionExplainAction.receive>[0]);
  }
  if (area === 'session' && Object.prototype.hasOwnProperty.call(changes, 'pageFigurePick')) {
    if (changes.pageFigurePick!.newValue) {
      const pick = changes.pageFigurePick!.newValue;
      chrome.storage.session.remove('pageFigurePick').catch(() => {});
      captureFigurePick(pick);
    }
  }
});
const startupController = new AbortController();
{
  const hostVersion = chrome.runtime?.getManifest?.().version;
  const allPluginEntries = mergePluginEntries(pluginEntries, await loadRuntimePluginEntries({ hostVersion }));
  const pluginStore = createPluginStore(chrome.storage.local, navigator.locks);
  const pluginSourceDirectory = createPluginSourceDirectory();
  const pluginRuntimeDirectory = createPluginRuntimeDirectory();
  const pluginRegistry = createDefaultPluginRegistryClient();
  pluginPanel = createPluginPanel({
    messages: messagesElement,
    entries: allPluginEntries, changes: chrome.storage.onChanged,
    getConversation: () => state.conversation,
    remember(conversation) {
      const pending = conversationSaver.savePreference(conversation, 'activePluginId');
      pluginPreferenceSave = pending;
      void pending.then(() => { if (pluginPreferenceSave === pending) pluginPreferenceSave = null; });
    },
    conflict: manifest => composerModeBlockReason('plugin', manifest?.compatibility),
    canEnter: () => Boolean(state.ready && !state.preparingAttachments && !historyMutationBusy && !agentTaskRestart.isPending()
      && !state.isSubmitting && !promptOptimizing),
    onChange() {
      if (!state.ready) return;
      multiTabCompare.close();
      tabMention.close();
      promptOptimizer?.sync();
      welcomeView.setActive(!state.conversation?.messages.length && !state.fundMode && !pluginPanel?.current());
      if (slashCommands.isOpen()) slashCommands.sync();
      pageQuestionChoice.refresh();
      composerAddMenu?.sync();
      updateComposer();
    },
    ports: {
      diagnostic: recordDiagnostic,
      shell: $('#app')!, input, store: pluginStore, modelGateway,
      profileFor: image => state.accountSession?.mode === 'account' && state.accountSession.status !== 'active'
        ? null : chatRequestProfile(undefined, undefined, { allowDefaultModel: Boolean(image) }),
      pageEnabled: () => !state.disablePageContext && !normalizeDraftSource(state.draftSource),
      // A workbench click is the binding point. Capture the current document
      // after the background tab lookup instead of rejecting an unchanged tab
      // against a possibly older SPA document remembered by the sidebar.
      connectPageControl: () => chrome.runtime.connect({ name: 'unk-plugin-page-control' }),
      captureTarget: signal => capturePageTarget({ ...conversationBrowser, signal }),
      sendPageMessage: conversationBrowser.sendMessage,
      readPage: (target, deep, signal) => readCurrentPageForRequest('', { target, deep, signal }),
      download: markdownDownloader,
      saveImage: createPluginImageSaver({ getConversation: () => state.conversation, saver: conversationSaver,
        updateConversation: updateConversationByStorage, repository: application.repository,
        onSaved(saved) { projectConversationStorageStatus(saved.id, saved); renderConversation(); } }),
      prefill(text) {
        if (input.readOnly || !state.ready || pastedText.getValue().trim()) throw new Error('请先处理输入框中的草稿。');
        if (!text.trim() || text.length > 12000 || directImageForMessage({ content: text })) throw new Error('工作台草稿无效。');
        pastedText.setValue(text);
        state.draft = pastedText.getValue();
        state.draftRevision++;
        state.draftSource = null;
        state.directModelRequest = '';
        state.draftPageTarget = state.activePageSignal ? { ...state.activePageSignal } : null;
        pageQuestionChoice.clear();
        resizeInput(); updateComposer(); input.focus();
      },
      async submit(text) {
        if (!state.ready || input.readOnly || !text.trim() || text.length > 12000 || directImageForMessage({ content: text })) {
          throw new Error('暂时无法提交工作台提问。');
        }
        await sendMessage(text, { preserveComposerDraft: true, selection: null, pageContextEnabled: false, requestSource: null });
      },
      notify: message => toast(message, 'info'),
      openLightbox: ({ items, index }) => { imagePreview.open({ items, index }); },
      openSettings: () => openOptionsAt('plugins'),
      isBusy: () => Boolean(state.generatingId || state.isSubmitting || state.preparingAttachments
        || state.compressing || agentSlot?.isBusy() || agentTaskRestart.isPending() || application.runner.active()),
    },
  });
  void checkAvailablePluginUpdates({
    entries: allPluginEntries,
    registry: pluginRegistry,
    hostVersion,
    storage: chrome.storage.local,
    signal: startupController.signal,
  }).then(updates => {
    if (!startupController.signal.aborted && updates.size) {
      pluginPanel?.setAvailableUpdates(updates);
    }
  }).catch(() => {});
  pluginLibraryView = createDeferredView<Parameters<ReturnType<typeof createPluginLibraryView>['open']>>({
    claim: claimDialogOpen,
    scope: () => state.conversation?.id || '',
    onError: error => toast((error as Error)?.message || '功能加载失败，请重试。', 'error'),
    async load() {
      const [{ createPluginLibraryView }, { detectBuiltExtensionUpdate }] = await Promise.all([
        import('./features/plugins/plugin-library-view.ts'),
        import('./features/plugins/plugin-build-check.ts'),
      ]);
      const loadedSidepanelModule = document.querySelector('script[type="module"][src]')?.getAttribute('src') ?? null;
      return () => createPluginLibraryView({
        root: $<HTMLDialogElement>('#plugins-dialog')!,
        entries: allPluginEntries,
        store: pluginStore,
        sourceDir: pluginSourceDirectory,
        runtimeDir: pluginRuntimeDirectory,
        registry: pluginRegistry,
        hostVersion,
        manualStore: localManualStore,
        panel: pluginPanel,
        refreshEntries: async () => mergePluginEntries(pluginEntries, await loadRuntimePluginEntries({ hostVersion })),
        checkBuiltUpdate: signal => detectBuiltExtensionUpdate({ page: 'sidepanel', loadedModule: loadedSidepanelModule, signal }),
        onTogglePlugin: id => { void pluginPanel?.toggle(id); },
        onReloadExtension: () => { chrome.runtime?.reload?.(); },
        onNotice: (message, kind) => toast(message, kind),
      });
    },
  });
  window.addEventListener('pagehide', () => { pluginLibraryView?.dispose(); void pluginPanel?.dispose(); }, { once: true });
}
window.addEventListener('pagehide', () => {
  clearEffortCloseTimer();
  replyText.reset();
  replyScroll.dispose();
  readingPosition.dispose();
  readingDialog.dispose();
  composerView.dispose();
  queueReview?.dispose();
  draftActions.dispose();
  controlFeedback.dispose();
  conversationDrafts.dispose();
  disposeSidepanel({
  latestLayoutObserver, messagesElement, disposeChartsIn, disposeNextExploration, conversationMotion,
  sendMotion, pressGlow, magneticPull, menuGlider, segmentedIndicators, readingCompanion, contextUsageRefreshTimer, welcomeView, selectionExplainAction,
  contextUsageTracker, composerAddMenu, promptOptimizer, slashCommands, tabMention, multiTabCompare, fundModeUi,
  videoNotesEntry, videoFrameActions, videoTimestampNavigation, pageCitationNavigator, skillLibraryView,
  skillLibrary, articleSelectionMenu, articleQuoteView, selectionChats, markSelectionChatsDisposed: () => { selectionChatsDisposed = true; },
  selectionChatSessions, imagePreview, textPreview, pastedText, sourceIcons, conversationExportMenu,
  diagnosticExporter, removeRuntimeDiagnostics, flushDiagnostics, enhancePageReading, networkReadingClient,
  historyNavigation, historyLayout, onboardingCard, accountLoginModal, historySidebar,
  conversationOrganization, localUserDataSync, messageCopy, conversationExport, visualPreparation, cancelPendingWindowLoad,
  startupController, application, composition, selectionPoll: state.selectionPoll, replyClock, conversationSaver,
  turnNavigator,
});
});

function initialize() {
  return initializeSidepanel({
    state, document, storage: globalThis.chrome?.storage, signal: startupController.signal, composerPageToggle, input,
    getConfigRevision: () => configRevision, markSelectionReady: () => { selectionExplainActionReady = true; },
    initializeConversationSync, getDirectoryInfo, getProviderConfig, getAccountSession, migrateLegacyConversations,
    renderAccountStatus, applyTheme, loadTemporaryConversation, loadConversation, listSavedConversations,
    showConversation, settleInterruptedReply, saveCurrent, renderWelcomePrompts, renderConversation,
    selectionExplainAction, startSelectionSync: pageSelectionControls.startSelectionSync,
    watchSelectionInteractions: pageSelectionControls.watchSelectionInteractions, refreshHistory, normalizeDuplicateRetryTurns,
    scheduleSave, agentSlot, pruneUnusedImages, normalizeProviderConfig, toast, syncAccountProfile, application,
  });
}
initialize();
