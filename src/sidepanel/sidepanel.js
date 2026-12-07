/**
 * UNK AI side-panel entry.
 *
 * MODULE NAVIGATION
 * -----------------
 * core/dom.js
 *   DOM lookup, escaping and toast primitives.
 * core/format.js
 *   Text/time/URL formatting helpers.
 * composition/composition-root.js
 *   Wires feature slots to browser APIs. Replace implementations here.
 * features/messages/message-view.js
 *   Markdown, math, code highlighting and message markup.
 * features/models/model-switcher.js
 *   Active model resolution and model/effort dropdown rendering.
 * features/attachments/attachments-slot.js
 *   Attachment normalization, de-duplication and rendering.
 * features/page-reading/page-reader-slot.js
 *   Page extraction, deep reading, iframe aggregation and fallback.
 * features/visual-context/auto-visual-slot.js
 *   Model-guided screenshot decision and automatic visual attachment.
 * features/context/context-slot.js
 *   Context compression request, response parsing and summary metadata.
 * utils/*
 *   Framework-independent domain services (LLM, storage, page context,
 *   profiles, exporters, image cropping).
 *
 * The entry retains UI state and browser/storage adapters. Submit, queue,
 * retry and ordinary reply execution are delegated to app services.
 */

import { awaitWithAbort, awaitWithTimeout } from '../utils/abortable.js';
import { paintTheme, transitionTheme } from '../ui/theme-control.js';
import { applyAppearance } from '../ui/appearance-control.js';
import { $, toast } from './core/dom.js';
import { find, includes, map, trim } from 'lodash-es';
import { pageControlState, pageFaviconUrl, isReadablePageUrl, pageContextEnabledForNavigation } from './features/page-reading/page-control-state.js';
import { captureViewPosition, restoreViewPosition } from './features/messages/scroll-position.js';
import { createConversationMotion } from './features/messages/conversation-motion.js';
import {
  getProviderConfig,
} from '../utils/storage.js';
import {
  getAccountSession,
  hasSavedAccountSession,
  switchToAccountMode,
  syncAccountProfile,
} from '../utils/account-auth.js';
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
} from '../utils/conversation-store.js';
import {
  getDirectoryInfo,
  requestDirectoryPermission,
  restoreConversationDirectory,
} from '../utils/local-directory.js';
import {
  contextWindowFor,
  formatTokenCount,
} from '../utils/context.js';
import { estimateDraftContext, persistedProviderUsage, createContextUsageTracker } from './features/context/context-usage.js';
import { renderContextUsageView } from './features/context/context-usage-view.js';
import { normalizeProviderConfig, requestProfile } from '../utils/profiles.js';
import { exportConversationMarkdown } from '../utils/exporter.js';
import { createMessageCopy } from './features/messages/message-copy.js';
import { copyCodeBlock } from './features/messages/code-blocks.js';
import { handleMermaidAction } from './features/messages/mermaid-blocks.js';
import { handleSvgAction, isSvgAction } from './features/messages/svg-blocks.js';
import { disposeChartsIn, handleChartAction } from './features/charts/chart-blocks.js';
import { openTablePreview } from './features/messages/table-blocks.js';
import { createExportController } from './features/export/export-controller.js';
import { createConversationExportMenu } from './features/export/export-menu.js';
import { createExportDownloader } from './features/export/download-export.js';
import { recordDiagnostic, collectDiagnosticLogs, flushDiagnostics } from '../utils/diagnostic-log.js';
import { diagnosticFailure, safeDiagnostic, observeModelDiagnostic, observeConversationSaveDiagnostic, installRuntimeDiagnostics } from '../utils/diagnostic-observer.js';
import { createDiagnosticExporter } from './features/diagnostics/diagnostic-export.js';
import './features/messages/message-copy.css';
import './features/export/export-dialog.css';
import {
  prepareAttachment,
  prepareImageDataUrl,
  safeAttachmentDataUrl,
} from '../utils/attachments.js';
import { isPdfUrl, readPdfFromUrl, renderPdfPagesToImages } from '../utils/pdf-reader.js';
import { findOpenTabForSource, pageTargetFields } from '../utils/page-target.js';
import { normalizePageUrl, resolvePageSource } from './features/page-reading/page-source.js';
import { createPageCitationNavigator } from './features/page-reading/page-citation-locate.js';
import { createComposerAddMenu } from './features/composer/composer-add-menu.js';
import { createImageDraft } from './features/composer/image-draft.js';
import { createSendMotion } from './features/composer/send-motion.js';
import { createReadingCompanion } from './features/composer/reading-companion.js';
import { createSlashCommandPalette, parseSlashQuery } from './features/composer/slash-commands.js';
import './features/composer/slash-commands.css';
import { createTabMentionPalette, replaceTabMentionToken } from './features/composer/tab-mention.js';
import './features/composer/tab-mention.css';
import { createMultiTabCompare, formatMultiTabDocument } from './features/page-reading/multi-tab-compare.js';
import './features/page-reading/multi-tab-compare.css';
import { createFundModeController, FUND_WORKFLOW_ITEMS, MARKET_TEMP_PROMPT_SCENARIO } from './features/fund-mode/fund-mode-ui.js';
import './features/fund-mode/fund-mode.css';
import { imageReplyLayout } from './features/illustration/illustration-layout.js';
import { directImageForMessage, IMAGE_DRAFT_PREFIX, IMAGE_MODEL_REQUIRED, imageReferenceForGeneration } from '../utils/image-generation-command.js';
import { createVideoNotesEntry } from './features/video-notes/video-notes-entry.js';
import { VIDEO_NOTES_LABEL } from './features/video-notes/video-notes-command.js';
import { parseVideoDraftIntent } from './features/video-notes/video-draft-plan.js';
import { createVideoFrameActions, videoFrameActionsFor } from './features/video-notes/video-frame-actions.js';
import { presentVideoNotesMessage } from './features/video-notes/video-notes-presentation.js';
import { createVideoTimestampNavigation } from './features/video-notes/video-timestamp-navigation.js';
import './features/composer/composer-add-menu.css';
import { createNetworkReadingClient } from './features/page-reading/network-reading-client.js';
import { createSupplementalReader } from './features/page-reading/supplemental-reading.js';
import { parseRepositoryUrl, readRepository as repositoryReader } from '../utils/repository-reader.js';
import {
  PAGE_SELECTION_ACTION_KEY,
  normalizePageSelectionAction,
  normalizePageSelection,
  pageSelectionMatches,
  shouldReleaseSelection,
} from '../utils/selection.js';
import {
  pageSelectionBelongsToTab,
  createPageSelectionLocator,
} from './features/page-reading/page-selection-sync.js';
import {
  welcomePromptsFor,
} from './features/welcome/welcome-prompts.js';
import { createWelcomeView } from './features/welcome/welcome-view.js';
import { createOnboardingCard, shouldShowOnboarding } from './features/onboarding/onboarding-card.js';
import './features/onboarding/onboarding.css';
import { createAccountLoginModal } from '../ui/account-login-modal.js';
import '../ui/account-login-modal.css';
import { normalizeDraftSource } from './features/welcome/draft-source.js';
import { decodeWelcomeTopics, DEFAULT_WELCOME_TOPICS, loadWelcomeTopics, WELCOME_TOPICS_KEY } from './features/welcome/topic-preferences.js';
import { createAgentTurnCallbacks } from './features/agent/agent-turn-callbacks.js';
import { createConversationSaver } from './features/storage/conversation-save.js';
import { createConversationOrganizationStore } from '../utils/conversation-organization.js';
import { immediateConversationTitle } from './features/history/conversation-auto-title.js';
import { createHistorySidebar } from './features/history/history-sidebar.js';
import { createHistoryNavigation, LAST_ACTIVE_CONVERSATION_KEY, persistLastActiveConversationValue, preferredStartupConversationId, startupConversationTarget } from './features/history/history-navigation.js';
import { createHistoryLayout } from './features/history/history-layout.js';
import './features/history/history-sidebar.css';
import { cropImageDataUrl, stitchCapturedPage } from '../utils/image-crop.js';
import { stitchPlanForCaptures } from '../utils/page-capture.js';
import {
  findFigureForPick,
  normalizePageContext,
  normalizeVisualCapture,
  pageContextStats,
} from '../utils/reading-context.js';
import { icon, hydrateIcons } from './icons.js';
import { formatDate, formatTime, truncateText } from './core/format.js';
import {
  liveReplyState,
  settleInterruptedReply,
} from './features/messages/reply-state.js';
import { normalizeDuplicateRetryTurns, samePrompt } from './features/messages/retry-flow.js';
import {
  storageBadgeState,
  storageSetupState,
} from './features/storage/storage-state.js';
import { showSuggestionsFor } from './features/messages/suggestion-visibility.js';
import { watchNextExploration } from './features/messages/suggestion-preference.js';
import {
  paintConversationMessage,
  createReplyClock,
  setThinkingExpanded,
  updateStreamingMessage as updateMessageView,
} from './features/messages/message-view.js';
import { showCopied } from './features/messages/copy-feedback.js';
import { createMessageWindow, TURN_LOAD_BATCH } from './features/messages/message-window.js';
import { createTurnNavigator } from './features/messages/turn-navigator.js';
import { createImagePreview } from './features/messages/image-preview.js';
import { createTextPreview } from './features/messages/text-preview.js';
import { createPastedTextDraft } from './features/messages/pasted-text-draft.js';
import { createSourceIconFallback } from './features/messages/source-icons.js';
import { createArticleSelectionMenu } from './features/messages/article-selection-menu.js';
import { createArticleQuoteView } from './features/messages/article-quote-view.js';
import { appendArticleQuote, articleQuotes, removeArticleQuote, updateArticleQuote } from './features/messages/article-quote-draft.js';
import './features/messages/selection-chat.css';
import { createSelectionChatRuntime } from './features/messages/selection-chat-runtime.js';
import { createSelectionChatView } from './features/messages/selection-chat-view.js';
import { createSelectionChatSessions } from './features/messages/selection-chat-sessions.js';
import { createMessageRewind } from './features/messages/message-rewind.js';
import { rewoundCommandForDraft, rewoundCommandHint } from './features/messages/rewound-command.js';
import { hasVideoTranscript } from './features/video-notes/video-request.js';
import { createAgentTaskRestart, agentRestartControl } from './features/agent/agent-task-restart.js';
import { modelSelectionFor, resolveConversationModel } from './features/models/conversation-model.js';
import {
  activeModel,
  renderModelSwitcher as renderModelSwitcherView,
  toggleModelDropdown,
  selectModelOption,
} from './features/models/model-switcher.js';
import {
  ATTACHMENT_LIMIT,
  mergeAttachments,
  renderAttachmentList,
} from './features/attachments/attachments-slot.js';
import {
  notifyPageReadFailure,
  showPageReadFailure,
  showPageReading,
  showPdfReading,
} from './features/page-reading/page-reader-slot.js';
import { createSidepanelComposition } from './composition/composition-root.js';
import { createSidepanelApplication } from './composition/application-root.js';
import { createBackgroundReplyClient } from './features/background-reply/background-reply-client.js';
import { createSkillLibrary } from './features/skills/skill-library.js';
import { BUILTIN_SKILLS, isBuiltinSkillId } from './features/skills/builtin-skills.js';
import { createSkillLibraryView } from './features/skills/skill-library-view.js';
import { createSkillAttachment } from './features/skills/skill-context.js';
import { parseSkillMarkdown } from './features/skills/skill-format.js';
import {
  createConversationSkillSnapshot,
  effectiveTurnAttachments,
  normalizeConversationSkill,
  renderComposerSkillBar,
} from './features/skills/conversation-skill.js';
import { modeConflictReason } from './features/composer/mode-exclusivity.js';
import { recallQueuedDraft } from './features/composer/queue-recall.js';
import { createPageSummaryCommand } from './features/page-reading/page-summary-command.js';
import { saveConversationManually } from './features/storage/manual-conversation-save.js';
import './features/skills/skills.css';
import './features/skills/conversation-skill.css';
import { createModelGateway } from '../app/model-gateway.js';
import { capturePageTarget } from './features/page-reading/page-target-capture.js';
import { createPageReadState } from './features/page-reading/page-read-state.js';
import { createSelectionExplainAction } from './features/page-reading/selection-explain-action.js';
import { createPageQuestionChoice, needsPageQuestionChoice } from './features/page-reading/page-question-choice.js';
import { attachmentInputError, createVisualPreparation } from './features/visual-context/manual-visual-capture.js';

const input = $('#message-input');
const messagesElement = $('#messages');
const messagesWindowTop = $('#messages-window-top');
const messagesWindowBottom = $('#messages-window-bottom');
const conversationView = $('#conversation-view');
const messageWindow = createMessageWindow();
let windowLoadTimer = null;
let windowLoadBusy = '';
let windowLoadCooldownUntil = 0;
const sendButton = $('#send-message');
const stopButton = $('#stop-generation');
const sendMotion = createSendMotion({ send: sendButton, stop: stopButton });
const readingCompanion = createReadingCompanion({
  button: $('#reading-companion'), panel: $('#app'), input, view: conversationView, messages: messagesElement,
  occluders: [$('#agent-panel'), $('#queue-bar'), $('#attach-menu'), $('#context-popover')],
});
const historyDrawer = $('#history-drawer');
const conversationStage = $('#conversation-stage');
const previousChatWrap = $('#previous-chat-wrap');
const previousChatBtn = $('#previous-chat-btn');
const previousChatTip = $('#previous-chat-tip');
const turnDirectoryElement = $('#turn-directory');
const turnNavigatorElement = $('#turn-navigator');
const turnPreview = $('#turn-preview');
let historySidebar = null;
let historyMutationBusy = false;
let historySidebarBusy = false;
let historyNavigationBusy = false;
let historyRefreshVersion = 0;
let historyOrganization = null;
let deletedActiveConversationId = null;
let previousConversationSwitch = null;
let selectionChatSessions = null;
let contextUsageRefreshTimer = null;
let configRevision = 0;
let draftModelSelection = null;
let modelSelectionSave = null;
let draftConversationSkill = null;
let conversationSkillSave = null;
const conversationOrganization = createConversationOrganizationStore();
let selectionExplainActionReady = false;

const state = {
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
  activePageSignal: null,
  directModelRequest: '',
  lastSentFingerprint: '',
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

let composerAddMenu = null;
let videoNotesEntry = null;
let videoTimestampNavigation = null;

const now = () => new Date().toISOString();
const makeId = () => crypto.randomUUID();
const plainText = (value) => String(value ?? '');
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
    mode: `${Boolean(agentSlot?.isMode())}:${state.disablePageContext}`,
    source: normalizeDraftSource(state.draftSource)?.topicId || '',
    selection: JSON.stringify([state.pageSelection || null, state.webpageSelection || null]), attachments: [...state.attachments] }),
  render: value => {
    const panel = $('#composer-page-choice');
    if (!panel) return;
    panel.hidden = !value;
    if (value) $('#composer-page-choice-text').textContent = `这次需要结合“${value.title || '当前页'}”吗？`;
  },
  enablePage: () => setPageMode(true),
  submit: (text, options) => application.conversations.sendMessage(text, options),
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
    if (agentSlot?.isBusy()) throw new Error('浏览器任务仍在运行，请停止后重新选择并发送。');
    const questionByAction = {
      explain: '请结合当前网页内容，解释这段选中的内容，说明关键概念、逻辑和它与页面主题的关系。',
      translate: '请将这段选中的内容自然准确地进行中英互译（中文译为地道英文，英文或其他外语译为流畅中文），保留关键术语并简要说明难点。',
      summarize: '请提炼这段选中内容的核心要点与结论，用简洁的条理列出。',
    };
    const question = questionByAction[action?.action] || questionByAction.explain;
    syncActivePageSignal({ ...target, id: target.tabId ?? target.id });
    pageQuestionChoice.clear();
    state.pageContextPreference = true;
    state.disablePageContext = false;
    composerPageToggle.checked = true;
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

function setPageMode(enabled) {
  state.pageContextPreference = enabled;
  state.disablePageContext = !enabled || !state.activePageSignal;
  if (!enabled && agentTaskRestart.isPending()) agentTaskRestart.cancel();
  if (enabled) state.draftSource = null;
  if (state.disablePageContext && (agentSlot?.isMode() || agentSlot?.isBusy())) {
    // stop revokes the current owner synchronously; cleanup keeps its captured task.
    void agentSlot.stop('已关闭“基于当前页”，页面操作已停止。').catch(() => toast('页面操作停止失败，请检查任务状态。', 'error'));
    agentSlot.setMode(false);
  }
  if (state.disablePageContext) application.conversations.cancelPagePreparation();
  updateComposer();
  renderQueueBar();
  if (!state.disablePageContext) void processQueue();
}

function renderQueueBar() {
  const queueBar = $('#queue-bar');
  const queuePreview = $('#queue-preview');
  if (!queueBar || !queuePreview) return;
  const count = state.messageQueue?.length || 0;
  queueBar.hidden = !count;
  if (!count) return;
  const item = state.messageQueue[0];
  const image = directImageForMessage({ content: item.content, agentTask: item.agentTask });
  const content = image ? `生成图片 · ${image.prompt}` : (item.displayContent || item.content);
  const preview = content || (item.attachments?.length ? `${item.attachments.length} 个附件` : '新消息');
  const sourceHint = normalizeDraftSource(item.requestSource) ? '独立话题 · ' : '';
  const waitingForConversation = Object.hasOwn(item, 'conversationId') && item.conversationId !== state.conversation?.id;
  const waitingForPage = item.pageContextEnabled && item.readingPolicy?.scope !== 'none'
    && !item.pageCommand?.explicitTarget && state.disablePageContext;
  const waitingForModel = !image && !item.pageCommand?.rejectionReason
    && !activeModel(state.config, item.modelId ?? state.selectedModelId);
  const waiting = item.dispatchFailed ? '发送前检查失败，可撤回编辑'
    : waitingForConversation ? (item.conversationId ? '等待返回原会话' : '等待会话准备')
    : waitingForModel ? '原模型不可用，可撤回后重选' : waitingForPage ? '等待开启页面读取' : '';
  $('#queue-tag').textContent = count > 1 ? `${count} 条排队` : '排队中';
  queuePreview.textContent = sourceHint + truncateText(preview.replace(/\s+/g, ' '), 240);
  queuePreview.title = queuePreview.textContent;
  const status = $('#queue-state');
  status.textContent = waiting;
  status.hidden = !waiting;
}

function recallQueueItem() {
  if (!recallQueuedDraft({ state, input, pastedText, notify: toast, setPageSelection })) return;
  renderAttachments();
  resizeInput();
  updateComposer();
  renderQueueBar();
  input.focus();
  void processQueue();
}

async function processQueue() { return application.conversations.processQueue(); }
let selectionClearing = false;
let activeTabResolved = false;
let selectionSyncGeneration = 0;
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
  stage: conversationStage,
  view: conversationView,
  messages: messagesElement,
  rail: turnNavigatorElement,
  preview: turnPreview,
  directory: turnDirectoryElement,
  getConversation: () => state.conversation,
  openSource: url => openSourcePage({ url }),
  onNavigate: () => { state.followToPage = false; },
  ensureTurnVisible: turn => ensureMessageVisible(turn?.userId).jumped,
});

const messageCopy = createMessageCopy({ writeText: text => navigator.clipboard.writeText(text), notify: toast });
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
  submit: (goal, options) => application.conversations.sendMessage(goal, options),
  notify: toast, onPending: pending => { if (pending) pageQuestionChoice.clear(); updateComposer(); },
});
const messageRewind = createMessageRewind({
  getConversation: () => state.conversation,
  getBlockReason: () => {
    if (historyMutationBusy) return '正在整理历史对话，请稍后编辑。';
    if (!state.ready || state.preparingAttachments) return '正在准备附件或会话，请稍后回退。';
    if (state.generatingId || state.isSubmitting || state.compressing || agentSlot?.isBusy() || agentTaskRestart.isPending()) return '任务仍在运行，请先停止再回退。';
    return '';
  },
  applyDraft: draft => {
    pageQuestionChoice.clear();
    pastedText.setValue(draft.text);
    state.draft = draft.text;
    state.draftSource = draft.requestSource;
    state.rewoundCommand = draft.rewoundCommand;
    state.videoDraft = null;
    state.draftPageTarget = draft.rewoundCommand ? { ...draft.rewoundCommand.pageCommand.target } : null;
    state.attachments = draft.attachments;
    state.directModelRequest = '';
    if (draft.rewoundCommand) agentSlot?.setMode(false);
    state.lastSentFingerprint = '';
    state.lastSentAt = 0;
    renderAttachments();
    state.suppressedWebSelection = null;
    setPageSelection(draft.selection);
    resizeInput();
    input.focus();
    updateComposer();
  },
  saveConversation: conversation => saveCurrent({ required: true, conversation }),
  onChanged: () => renderConversation(),
});
const conversationExport = createExportController({ notify: toast,
  download: createExportDownloader({ download: options => chrome.downloads.download(options) }) });
const imagePreview = createImagePreview({ document, onError: toast, fallbackFocus: () => input });
const textPreview = createTextPreview({ document, onError: toast, fallbackFocus: () => input });
// Like the existing textarea, this is the current sidebar draft until explicitly
// submitted or replaced. Its hidden spans are always included in state.draft.
const pastedText = createImageDraft(createPastedTextDraft({ input, container: $('#pasted-text-list'),
  canEdit: () => !input.readOnly && !input.disabled,
  notify: message => toast(message, 'error'),
  onPreview: value => textPreview.open(value),
  onChange: value => {
    if (!String(state.draft || '').trim() && value.trim()) state.draftPageTarget = state.activePageSignal ? { ...state.activePageSignal } : null;
    state.draft = pastedText.getValue();
    state.contextUsageScope = 'preview';
    if (!value.trim()) { state.draftSource = null; state.rewoundCommand = null; }
    resizeInput();
    updateComposer();
  },
}));
const sourceIcons = createSourceIconFallback({ root: document });
let diagnosticExportBusy = false;
let diagnosticFeedbackOwner = null;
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
async function exportConversationDiagnostics(conversationId, messageId = null) {
  if (diagnosticExportBusy || !conversationId) return;
  diagnosticExportBusy = true;
  diagnosticFeedbackOwner = { conversationId, messageId };
  try { await diagnosticExporter.exportToday({ conversationId }); }
  finally { diagnosticExportBusy = false; }
}
const markdownDownloader = createExportDownloader({ download: options => chrome.downloads.download(options) });
const conversationExportMenu = createConversationExportMenu({
  button: $('#export-selected'), menu: $('#conversation-export-menu'),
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

function escapeHtml(value) {
  return plainText(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

function safeHttpUrl(value) {
  try {
    const url = new URL(value);
    return includes(['http:', 'https:'], url.protocol) ? url.href : '';
  } catch {
    return '';
  }
}

function hasVision() {
  return Boolean(activeChatProfile()?.supportsVision);
}

async function initTheme(signal) {
  if (!globalThis.chrome?.storage?.local) return;
  try {
    const { theme = 'light', interfacePreferences } = await awaitWithTimeout(
      chrome.storage.local.get(['theme', 'interfacePreferences']), { signal, timeoutMs: 2000 },
    );
    applyTheme(theme);
    applyAppearance(document, interfacePreferences);
  } catch (error) {
    if (signal?.aborted) throw error;
    applyTheme('light');
  }
}

function applyTheme(theme) {
  paintTheme(document, $('#theme-toggle'), theme);
}

async function toggleTheme() {
  const currentTheme = document.documentElement.dataset.theme || 'light';
  const nextTheme = currentTheme === 'dark' ? 'light' : 'dark';
  if (globalThis.chrome?.storage?.local) {
    await chrome.storage.local.set({ theme: nextTheme });
  }
  transitionTheme(document, $('#theme-toggle'), nextTheme);
}

function activeChatProfile() {
  return activeModel(state.config, state.selectedModelId);
}

function chatRequestProfile(modelId = state.selectedModelId, effort = state.selectedEffort, { allowDefaultModel = false } = {}) {
  return requestProfile(state.config, { modelId, effort, exactModel: !allowDefaultModel });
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
    skillName,
    skillScope,
    fundMode: Boolean(state.fundMode),
    imageMode: Boolean(typeof pastedText !== 'undefined' && pastedText?.enabled),
    agentMode: Boolean(typeof agentSlot !== 'undefined' && (agentSlot?.isMode() || agentSlot?.isBusy())),
    videoMode: Boolean(state.videoDraft),
  };
}

function composerModeBlockReason(target) {
  return modeConflictReason(target, composerModeSnapshot());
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

function rememberConversationSkill(snapshot) {
  const next = snapshot ? createConversationSkillSnapshot(snapshot) : null;
  const conversation = state.conversation;
  if (conversation) {
    if (next) conversation.activeSkill = next;
    else delete conversation.activeSkill;
    const pending = conversationSaver.save(conversation, { touch: false });
    conversationSkillSave = pending;
    void pending.then(() => { if (conversationSkillSave === pending) conversationSkillSave = null; });
  } else {
    draftConversationSkill = next;
  }
  syncConversationSkill();
  scheduleContextUsageRefresh();
}

function summarizeConversationForReturn(conversation) {
  if (!conversation?.id) return null;
  const msgs = Array.isArray(conversation.messages) ? conversation.messages : [];
  if (!msgs.length) return null;
  const firstUser = msgs.find(m => m?.role === 'user');
  const lastMsg = [...msgs].reverse().find(m => m?.content || m?.displayContent);
  const rawTitle = String(conversation.title || '').trim();
  const title = rawTitle && rawTitle !== '新对话'
    ? rawTitle
    : String(firstUser?.displayContent ?? firstUser?.content ?? '').replace(/\s+/g, ' ').trim().slice(0, 36) || '新对话';
  const rawPreview = lastMsg
    ? String(lastMsg.displayContent ?? lastMsg.content ?? '')
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/`([^`]*)`/g, '$1')
      .replace(/^#{1,6}\s+/gm, '')
      .replace(/^\s*>\s?/gm, '')
      .replace(/\|?-{3,}\|?/g, ' ')
      .replace(/[*_~|]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    : '';
  const preview = rawPreview
    ? (rawPreview.length > 72 ? `${rawPreview.slice(0, 72).trimEnd()}…` : rawPreview)
    : '已有对话内容';
  return {
    id: conversation.id,
    title,
    preview,
    turnCount: msgs.filter(m => m?.role === 'user').length,
    hasMessages: true,
    isTemporary: conversation.storage === 'temporary',
  };
}

function renderPreviousChatButton() {
  if (!previousChatWrap || !previousChatBtn || !previousChatTip) return;
  const target = previousConversationSwitch;
  const visible = Boolean(target?.id && target.hasMessages && target.id !== state.conversation?.id);
  previousChatWrap.hidden = !visible;
  if (!visible) {
    previousChatTip.hidden = true;
    return;
  }
  previousChatBtn.disabled = Boolean(state.generatingId || state.isSubmitting || state.compressing || agentSlot?.isBusy() || historyMutationBusy);
  const countText = target.turnCount > 0 ? ` · ${target.turnCount} 轮` : '';
  previousChatTip.innerHTML = `<span class="previous-chat-kicker">返回上一次对话${escapeHtml(countText)}</span><strong>${escapeHtml(target.title)}</strong><p>${escapeHtml(target.preview)}</p>`;
}

function persistLastActiveConversation(conversationId) {
  persistLastActiveConversationValue(chrome.storage?.local, conversationId);
}

function showConversation(conversation) {
  const prev = state.conversation;
  const prevHasMessages = Boolean(prev?.messages?.length);
  const nextHasMessages = Boolean(conversation?.messages?.length);
  const switchingConversation = Boolean(prev?.id && conversation?.id && prev.id !== conversation.id);
  if (switchingConversation) {
    if (prevHasMessages) {
      previousConversationSwitch = summarizeConversationForReturn(prev);
    } else if (!nextHasMessages || previousConversationSwitch?.id === conversation.id) {
      previousConversationSwitch = null;
    }
  }
  draftModelSelection = null;
  draftConversationSkill = null;
  toggleModelDropdown(false);
  state.conversation = conversation;
  state.videoDraft = null;
  if (switchingConversation && normalizeConversationSkill(conversation?.activeSkill)) {
    if (state.fundMode && typeof fundModeUi !== 'undefined') {
      fundModeUi.setActive(false, { hasMessages: nextHasMessages });
    }
    if (typeof pastedText !== 'undefined' && pastedText?.enabled) {
      pastedText.setImageMode(false);
    }
    if (typeof agentSlot !== 'undefined' && agentSlot?.isMode() && !agentSlot?.isBusy()) {
      agentSlot.setMode(false, { silent: true });
    }
  }
  state.contextUsageScope = recentContextUsage()?.source === 'provider' ? 'request' : 'preview';
  if (state.ready) persistLastActiveConversation(conversation?.id || '');
  syncConversationModel();
  syncConversationSkill();
  renderPreviousChatButton();
}

function rememberConversationModel(model, effort) {
  const selection = modelSelectionFor(model, effort);
  const conversation = state.conversation;
  if (conversation) {
    conversation.modelSelection = selection;
    const pending = conversationSaver.save(conversation, { touch: false });
    modelSelectionSave = pending;
    void pending.then(() => { if (modelSelectionSave === pending) modelSelectionSave = null; });
  } else draftModelSelection = selection;
  syncConversationModel();
  updateComposer();
  renderQueueBar();
}

function promptForConversationModel() {
  const trigger = $('#model-trigger');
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
  const chip = $('#selection-chip');
  if (state.pageSelection?.source === 'conversation' && state.pageSelection.webpageSelection) {
    const { webpageSelection: attachedWeb, ...quoteOnly } = state.pageSelection;
    state.webpageSelection = attachedWeb ? normalizePageSelection(attachedWeb) : null;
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
  $('#selection-chip-title').textContent = `网页选区${visualLabel} · ${preview.slice(0, 34)}${preview.length > 34 ? '…' : ''}`;
  $('#selection-chip-preview').textContent = webSelection.title
    ? `来自：${webSelection.title}`
    : webSelection.url || '当前网页';
  chip.title = preview;
  const locateButton = $('#locate-selection');
  if (locateButton) locateButton.title = `点击定位到页面选中内容 · ${preview}`;
}

const welcomeView = createWelcomeView($('#welcome'));
function openOptionsAt(mode = '') {
  const query = mode === 'account' ? '?mode=account#account-section' : mode === 'api' ? '?mode=api#connection-section' : '';
  if (query && chrome.runtime?.getURL && chrome.tabs?.create) {
    try {
      const url = chrome.runtime.getURL(`src/options/index.html${query}`);
      void chrome.tabs.create({ url }).catch(() => { chrome.runtime.openOptionsPage(); });
      return;
    } catch {}
  }
  chrome.runtime.openOptionsPage();
}
async function applyLoggedInSession(session, loginResult = null) {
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
      const synced = await syncAccountProfile({ signal: startupController?.signal });
      if (synced?.session) {
        state.accountSession = synced.session;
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
let welcomeTopics = DEFAULT_WELCOME_TOPICS;
let welcomeTopicsChanged = false;
function renderWelcomePrompts() {
  welcomeView.render(welcomePromptsFor(state.activePageSignal || {}, { topics: welcomeTopics }));
}

function setPageSelection(value) {
  if (selectionClearing && value && value.source !== 'conversation') return;
  let next = normalizePageSelection(value);
  if (next?.source === 'conversation') {
    const { webpageSelection: attachedWeb, ...quoteOnly } = next;
    if (attachedWeb) {
      state.webpageSelection = attachedWeb;
      state.suppressedWebSelection = null;
    } else if (state.pageSelection && state.pageSelection.source !== 'conversation') {
      state.webpageSelection = state.pageSelection;
    }
    state.pageSelection = attachedWeb ? quoteOnly : next;
    state.articleQuoteDraftOwnerId = state.conversation?.id || '';
    renderPageSelection();
    updateComposer();
    return;
  }
  const canCheckTabOwnership = typeof activeTabResolved === 'boolean' && activeTabResolved
    && typeof pageSelectionBelongsToTab === 'function';
  if (canCheckTabOwnership && next && !pageSelectionBelongsToTab(next, state.activePageSignal)) {
    next = null;
  }
  if (!next && canCheckTabOwnership && state.webpageSelection
    && !pageSelectionBelongsToTab(state.webpageSelection, state.activePageSignal)) {
    state.webpageSelection = null;
    state.suppressedWebSelection = null;
    if (state.pageSelection?.source !== 'conversation') {
      state.pageSelection = null;
      state.articleQuoteDraftOwnerId = null;
    }
    renderPageSelection();
    updateComposer();
    return;
  }
  if (!next) {
    state.suppressedWebSelection = null;
  } else if (state.suppressedWebSelection && typeof pageSelectionMatches === 'function') {
    if (pageSelectionMatches(next, state.suppressedWebSelection)) return;
    state.suppressedWebSelection = null;
  }
  if (state.pageSelection?.source === 'conversation') {
    if (JSON.stringify(next) === JSON.stringify(state.webpageSelection || null)) return;
    state.webpageSelection = next;
    renderPageSelection();
    updateComposer();
    return;
  }
  if (JSON.stringify(next) === JSON.stringify(state.pageSelection)) return;
  state.pageSelection = next;
  state.webpageSelection = next;
  state.articleQuoteDraftOwnerId = null;
  renderPageSelection();
  updateComposer();
}

function activeWebSelection() {
  if (state.pageSelection?.source === 'conversation') return state.webpageSelection || null;
  return state.pageSelection?.text ? state.pageSelection : (state.webpageSelection?.text ? state.webpageSelection : null);
}

function clearWebSelection(targetSelection = null) {
  const submittedTarget = targetSelection && typeof targetSelection === 'object' && !('preventDefault' in targetSelection)
    ? normalizePageSelection(targetSelection)
    : null;
  selectionClearing = true;
  state.webpageSelection = null;
  state.suppressedWebSelection = submittedTarget || null;
  if (state.pageSelection?.source !== 'conversation') {
    state.pageSelection = null;
    state.articleQuoteDraftOwnerId = null;
  }
  renderPageSelection();
  updateComposer();
  try {
    chrome.runtime.sendMessage({ type: 'CLEAR_PAGE_SELECTION' }).catch(() => {});
    if (Number.isInteger(submittedTarget?.tabId)) {
      chrome.tabs.sendMessage(submittedTarget.tabId, { type: 'CLEAR_PAGE_SELECTION' }).catch(() => {});
    } else {
      chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
        if (tab?.id) chrome.tabs.sendMessage(tab.id, { type: 'CLEAR_PAGE_SELECTION' }).catch(() => {});
      });
    }
  } finally {
    setTimeout(() => { selectionClearing = false; }, 700);
  }
}

function clearPageSelection() {
  const wasArticle = state.pageSelection?.source === 'conversation';
  if (wasArticle) {
    selectionClearing = true;
    state.pageSelection = state.webpageSelection || null;
    state.articleQuoteDraftOwnerId = null;
    renderPageSelection();
    updateComposer();
    selectionClearing = false;
    return;
  }
  clearWebSelection();
}

function renderAttachments() {
  renderAttachmentList(state.attachments);
  renderComposerSkill();
  $('#attach-button').disabled = state.preparingAttachments;
  scheduleContextUsageRefresh();
}

function toggleAttachMenu(open = $('#attach-menu').hidden) {
  if (open) return composerAddMenu?.open();
  composerAddMenu?.close();
}

async function addAttachments(files, kind, extra = null) {
  const selected = Array.from(files || []);
  if (!selected.length || state.generatingId || state.isSubmitting || agentSlot?.isBusy()) return 0;
  const errorForDraft = fileKind => pastedText.enabled && fileKind !== 'image' ? '生成图片只支持添加参考图。'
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
        const fileKind = kind || (file.type.startsWith('image/') ? 'image' : 'document');
        const initialError = errorForDraft(fileKind);
        if (initialError) throw new Error(initialError);
        const prepared = await operation.wait(prepareAttachment(file, fileKind));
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
        if (error.name === 'AbortError') throw error;
        toast(error.message || `无法读取 ${file.name}。`, 'error');
      }
    }
    if (added) input.focus();
    return added;
  } catch (error) { if (error.name !== 'AbortError') toast(error.message, 'error'); }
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
  let preparedCaptures = [];
  try {
    const page = normalizePageContext(state.pendingPage || state.conversation?.pageContext);
    let captures = [];
    try {
      const response = await chrome.runtime.sendMessage({
        type: 'CAPTURE_PAGE_VISUAL_CONTEXT',
        scope,
        maxImages: scope === 'page' ? 2 : 1,
        maxEdge: 1600,
      });
      if (response?.error) throw new Error(response.error);
      if (response?.chunks?.length || response?.captureChunks?.length) {
        const captureData = response.captureChunks?.length ? response.captureChunks : response.chunks;
        const dataUrls = captureData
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
      fallbackReason = error?.message || '视觉截图接口失败';
    }
    if (!captures.length && scope === 'page') {
      try {
        const result = await chrome.runtime.sendMessage({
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
        fallbackReason = error.message || '全页截图失败';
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
    const addedAttachments = [];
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
    if (!silent) toast(error.message || '页面视觉读取失败，文字阅读不受影响。', 'error');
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
async function autoVisualAttachments(question, page, signal = null, modelRun = null) {
  signal?.throwIfAborted();
  if (state.autoVisualRunning) return [];
  state.autoVisualRunning = true;
  try {
    return await awaitWithAbort(autoVisualSlot.resolve(question, page, { signal, modelRun }), signal);
  } catch {
    signal?.throwIfAborted();
    return [];
  } finally {
    state.autoVisualRunning = false;
  }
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
    toast(error.message || '无法开始选择图表。', 'error');
  }
}

async function captureFigurePick(pick) {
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
    const dataUrl = await cropImageDataUrl(shot.dataUrl, pick.rect, { viewport: pick.viewport });
    const page = normalizePageContext(state.pendingPage || state.conversation?.pageContext);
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
    });
    readingCompanion.receive(conversationId);
    renderAttachments();
    updateComposer();
    input.focus();
    toast(`已截取：${pick.label || '图表'}`);
  } catch (error) {
    toast(error.message || '图表截图失败。', 'error');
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

function currentContextUsage({ beforeAssistantId } = {}) {
  const recent = recentContextUsage();
  if (state.contextUsageScope === 'request' && recent) return recent;
  const webSel = activeWebSelection();
  const effectiveSelection = state.pageSelection?.source === 'conversation' && webSel?.text
    ? { ...state.pageSelection, webpageSelection: webSel }
    : (state.pageSelection || webSel);
  const allowConversationSkill = !pastedText.enabled && !state.fundMode
    && !(typeof agentSlot !== 'undefined' && (agentSlot?.isMode() || agentSlot?.isBusy()));
  return estimateDraftContext({ conversation: state.conversation, beforeAssistantId,
    draft: state.draft,
    attachments: effectiveTurnAttachments(state.attachments, state.conversationSkill, { allowConversationSkill }),
    selection: pastedText.enabled ? null : effectiveSelection,
    page: state.pendingPage || state.conversation?.pageContext, target: state.activePageSignal,
    pageEnabled: !pastedText.enabled && !state.disablePageContext,
    independent: Boolean(normalizeDraftSource(state.draftSource)) || Boolean(state.directModelRequest && state.directModelRequest === state.draft),
    profile: activeChatProfile() || {}, config: state.config });
}

function scheduleContextUsageRefresh() {
  clearTimeout(contextUsageRefreshTimer);
  contextUsageRefreshTimer = setTimeout(() => { contextUsageRefreshTimer = null; refreshContextUsage(); }, 180);
}

function renderStorageBadge() {
  const badge = $('#storage-badge');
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
    badge.querySelector('[data-storage-symbol]').innerHTML = icon(badgeState.icon);
  }
  const label = badge.querySelector('[data-storage-label]');
  if (label.textContent !== badgeState.label) label.textContent = badgeState.label;
  badge.title = badgeState.title;
  $('#save-conversation').hidden = !badgeState.saveVisible;
}

function setContextPanel(open) {
  state.contextClosed = !open;
  const popover = $('#context-popover');
  popover.hidden = !open;
  $('#context-meter-button').setAttribute('aria-expanded', String(open));
  if (open) renderContextUsage();
}

function renderContextUsage(options) {
  const usage = currentContextUsage(options);
  state.contextUsage = usage;
  const recent = typeof recentContextUsage === 'function' ? recentContextUsage() : contextUsageTracker.get(state.conversation);
  renderContextUsageView({ find: $, usage, hasModel: Boolean(activeChatProfile()),
    hasRequest: Boolean(recent), hasRealRequest: recent?.source === 'provider' });
  const summary = state.conversation?.contextSummary;
  const summaryRow = $('#context-summary-row');
  if (summaryRow) {
    summaryRow.hidden = !summary?.text;
    if (summary?.text) {
      $('#context-summary-time').textContent = summary.compressedAt ? formatDate(summary.compressedAt) : '';
      $('#context-summary-count').textContent = summary.originalMessageCount
        ? ` · ${summary.originalMessageCount} 条较早消息`
        : '';
      $('#context-summary-preview').textContent = summary.text;
    }
  }
  const page = normalizePageContext(state.pendingPage || state.conversation?.pageContext);
  const pageStats = pageContextStats(page);
  const pageRow = $('#context-page-row');
  if (pageRow) {
    pageRow.hidden = !page;
    if (page) {
      $('#context-page-title').textContent = page.title;
      const details = [
        pageStats.chars ? `${formatTokenCount(pageStats.chars)} 字符` : '',
        pageStats.pdfPages
          ? `${pageStats.pdfPages} 页${pageStats.pdfPagesRead && pageStats.pdfPagesRead < pageStats.pdfPages ? ` · 已读取 ${pageStats.pdfPagesRead} 页` : ''}`
          : '',
        pageStats.deepReading
          ? `深度结构已读取${pageStats.axNodes ? ` · ${pageStats.axNodes} 个语义节点` : ''}${pageStats.domNodes ? ` · ${pageStats.domNodes} 个结构节点` : ''}`
          : '',
        !pageStats.pdfPages && pageStats.outline ? `${pageStats.outline} 个章节` : '',
        pageStats.tables ? `${pageStats.tables} 个表格` : '',
        pageStats.links ? `${pageStats.links} 个链接` : '',
        pageStats.forms ? `${pageStats.forms} 个表单` : '',
        pageStats.figures ? `${pageStats.figures} 个图片/图表索引` : '',
        pageStats.truncated ? '正文已截断' : '',
      ].filter(Boolean);
      $('#context-page-detail').textContent = details.length
        ? `已读取：${details.join(' · ')}。${state.pendingPage ? '用于下一次提问。' : '已关联到本会话。'}`
        : `已读取《${page.title}》。`;
    }
  }
  if (state.contextClosed) return;
  $('#context-popover').hidden = false;
}

function refreshContextUsage(options) {
  renderContextUsage(options);
  return state.contextUsage;
}

function renderLocalPrompt() {
  const storageState = storageSetupState(state.storageInfo);
  const normalized = normalizeProviderConfig(state.config);
  const missingModel = !normalized?.models?.length;
  const onboardingVisible = syncOnboardingCard();
  const setup = $('#setup-required');
  setup.hidden = storageState.hidden && (!missingModel || onboardingVisible);
  if (setup.hidden) return;
  setup.dataset.storageAction = storageState.hidden ? 'settings' : storageState.action;
  setup.dataset.storageKind = storageState.hidden ? 'model' : storageState.kind;
  const symbol = storageState.hidden ? 'settings' : 'folder';
  if (setup.dataset.symbol !== symbol) {
    setup.dataset.symbol = symbol;
    setup.querySelector('[data-setup-symbol]').innerHTML = icon(symbol);
  }
  setup.querySelector('[data-setup-label]').textContent = storageState.hidden ? '先在设置中添加并启用一个模型' : storageState.title;
  setup.querySelector('button').textContent = storageState.action === 'reauthorize' ? '恢复权限' : '去设置';
}

const welcome = $('#welcome');
const conversationMotion = createConversationMotion({ view: conversationView, messages: messagesElement, welcome });

function imageLayoutForReply(message, previousMessage) {
  if (message?.requestPhase !== 'generating-image') return undefined;
  return imageReplyLayout(previousMessage?.role === 'user' ? directImageForMessage(previousMessage)?.prompt : '');
}

function citationContextForReply(message, previousMessage, conversation) {
  if (message?.role !== 'assistant') return null;
  const sourceUrl = (previousMessage?.role === 'user' ? previousMessage.pageSource?.url : '')
    || message.pageSource?.url
    || '';
  if (!sourceUrl) return null;
  const page = conversation?.pageContext;
  const matchesCurrentPage = Boolean(page?.url && normalizePageUrl(page.url) === normalizePageUrl(sourceUrl));
  const anchors = matchesCurrentPage && Array.isArray(page.anchors) ? page.anchors : [];
  const pdfPages = matchesCurrentPage ? (Number(page.structure?.pdf?.pageCount) || 0) : 0;
  const pdfUrl = isPdfUrl(sourceUrl) ? sourceUrl : '';
  if (!anchors.length && !pdfUrl) return { anchors: [], pdfPages: 0, pdfUrl: '', stale: true };
  return { anchors, pdfPages, pdfUrl };
}

function syncReadingCompanion(assistant = state.conversation?.messages.findLast(message => message.role === 'assistant'), terminal) {
  const run = application.runner.active();
  const user = run?.ref && state.conversation?.id === run.ref.conversationId
    ? state.conversation.messages.findLast(message => message.role === 'user' && message.id === run.ref.userId) : null;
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

function renderMessageWindowBars(snapshot, hasMessages) {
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

function applyWindowLoad(direction) {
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

function scheduleWindowLoad(direction, delayMs = 140) {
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

function ensureMessageVisible(messageId) {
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

function renderConversation({ scroll = false, skipRestore = false } = {}) {
  if (state.rewoundCommand?.conversationId !== state.conversation?.id) state.rewoundCommand = null;
  videoTimestampNavigation?.sync();
  if (typeof articleSelectionMenu !== 'undefined') articleSelectionMenu.hide();
  if (typeof selectionChatSessions !== 'undefined') selectionChatSessions?.syncConversation(state.conversation?.id);
  if (state.pageSelection?.source === 'conversation' && state.articleQuoteDraftOwnerId
    && state.articleQuoteDraftOwnerId !== state.conversation?.id) {
    state.pageSelection = state.webpageSelection || null;
    state.articleQuoteDraftOwnerId = null;
  }
  const customTitle = historyOrganization?.titles?.[state.conversation?.id];
  if (customTitle && state.conversation) state.conversation.title = customTitle;
  const conversation = state.conversation;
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
  welcomeView.setActive(!hasMessages && !state.fundMode);
  if (typeof fundModeUi !== 'undefined') fundModeUi.syncView({ hasMessages });
  const heading = $('#conversation-title');
  const title = hasMessages ? conversation.title || '新对话' : '';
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
  const existing = new Map([...messagesElement.children].map(article => [article.dataset.messageId, article]));
  let cursor = messagesElement.firstElementChild;
  for (const { index, message } of visibleItems) {
    const article = existing.get(message.id) || document.createElement('article');
    if (article !== cursor) messagesElement.insertBefore(article, cursor);
    cursor = article.nextElementSibling;
    paintConversationMessage(article, presentVideoNotesMessage(message, conversation.messages), {
      showSuggestions: showSuggestionsFor(message, latestAssistant?.id, latestMessageRole),
      frameActions: videoFrameActionsFor(message, conversation, application.videoFrameRecovery),
      allowImageReference: true,
      imageLayout: imageLayoutForReply(message, conversation.messages[index - 1]),
      hasImageModel: Boolean(requestProfile(state.config)?.imageProfile?.model),
      citationContext: citationContextForReply(message, conversation.messages[index - 1], conversation),
    });
  }
  while (cursor) {
    const discarded = cursor;
    cursor = discarded.nextElementSibling;
    disposeChartsIn(discarded);
    discarded.remove();
  }
  renderMessageWindowBars(windowSnapshot, hasMessages);
  replyClock.sync();
  renderContextChip();
  textPreview.refresh(messagesElement);
  renderModelSwitcher();
  renderAttachments();
  renderPageSelection();
  renderStorageBadge();
  renderLocalPrompt();
  if (hasMessages && !skipRestore) restoreViewPosition(conversationView, messagesElement, viewPosition, state.followToPage);
  else if (scroll || enteringWelcome) conversationView.scrollTop = 0;
  turnNavigator.sync(conversation);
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

function waitForTabComplete(tabId, deadlineAt, settleMs = 120) {
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;
    const finish = (tab) => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      setTimeout(() => {
        chrome.tabs.get(tabId).then(latest => resolve(latest || tab)).catch(() => resolve(tab || null));
      }, settleMs);
    };
    const onUpdated = (updatedId, changeInfo, tab) => {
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

async function ensureSourceTabActive({ url, tabId, timeoutMs = 8000 } = {}) {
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
      ? await new Promise((resolve) => {
          setTimeout(() => {
            chrome.tabs.get(existing.id).then(latest => resolve(latest || existing)).catch(() => resolve(existing));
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

function openSourcePage(options = {}) {
  const url = safeHttpUrl(options.url
    || state.activePageSignal?.url || state.pendingPage?.url || state.conversation?.pageContext?.url);
  if (!url) return;
  chrome.tabs.query({}).then((tabs) => {
    const target = findOpenTabForSource(tabs, url);
    if (target) {
      chrome.tabs.update(target.id, { active: true });
      if (Number.isInteger(target.windowId)) {
        chrome.windows.update(target.windowId, { focused: true });
      }
      return;
    }
    chrome.tabs.create({ url });
  });
}

function updatePageToolbar() {
  const page = normalizePageContext(state.pendingPage || state.conversation?.pageContext);
  const active = state.activePageSignal;
  const draftSource = normalizeDraftSource(state.draftSource);
  const restoredCommand = rewoundCommandForDraft(state, pastedText.getValue());
  const imageMode = pastedText.enabled;
  const pageEnabled = !state.disablePageContext && !draftSource && !imageMode;
  pageQuestionChoice.refresh();
  if (!pastedText.getValue().trim()) state.draftPageTarget = null;
  const draftPageChanged = Boolean(state.draftPageTarget && active
    && (state.draftPageTarget.url !== active.url || state.draftPageTarget.tabId !== active.tabId));
  const disabled = Boolean(state.generatingId) || state.isSubmitting || state.compressing || state.preparingAttachments
    || Boolean(agentSlot?.isBusy()) || Boolean(agentSlot?.isMode());
  const summarizeBtn = $('#summarize-page');
  if (summarizeBtn) {
    summarizeBtn.disabled = disabled || state.disablePageContext || !active;
    summarizeBtn.title = state.disablePageContext ? '请先开启输入框中的页面读取开关' : '读取并总结当前页面';
    const hint = summarizeBtn.querySelector('small');
    if (hint) hint.textContent = state.disablePageContext ? '页面读取已关闭，开启后可总结' : '快速了解内容和重点';
  }
  const latestRead = pageReadState.current();
  const activity = latestRead?.target?.conversationId === state.conversation?.id ? latestRead : null;
  const control = pageControlState({ active, page, enabled: pageEnabled, activity, draftPageChanged });
  const pageToggle = $('#composer-page-toggle');
  if (pageToggle) pageToggle.checked = pageEnabled;
  if (pageToggle) pageToggle.disabled = false;
  const pageControl = $('#composer-page-control');
  if (pageControl) pageControl.hidden = imageMode || !control.available;
  const modes = $('#composer-modes');
  if (modes) modes.hidden = !control.available || !pageEnabled;
  const agentToggle = $('#agent-toggle');
  if (agentToggle) {
    const availability = composition.status('agent');
    const agentMode = Boolean(agentSlot?.isMode());
    const agentConflict = !agentMode && typeof composerModeBlockReason === 'function' ? composerModeBlockReason('agent') : '';
    agentToggle.disabled = !state.ready || Boolean(state.generatingId) || state.isSubmitting || state.compressing
      || Boolean(agentSlot?.isBusy()) || availability.status !== 'ready' || !control.available || !pageEnabled;
    agentToggle.setAttribute('aria-pressed', String(agentMode));
    agentToggle.setAttribute('aria-disabled', String(Boolean(!agentToggle.disabled && agentConflict)));
    $('#attach-button')?.classList.toggle('is-active', agentMode);
    agentToggle.title = agentConflict || (availability.status === 'ready' ? (agentMode ? '关闭页面操作' : '页面操作')
      : availability.status === 'initializing' ? '页面操作正在初始化' : '页面操作暂不可用，请重新打开侧栏');
  }
  const iconContainer = $('#composer-page-icon');
  const favicon = control.available ? pageFaviconUrl(active) : '';
  if (iconContainer && iconContainer.dataset.favicon !== favicon) {
    iconContainer.dataset.favicon = favicon;
    iconContainer.innerHTML = icon('globe');
    if (favicon) {
      const fallback = iconContainer.firstElementChild;
      const img = document.createElement('img');
      img.className = 'page-pill-fav';
      img.alt = '';
      img.referrerPolicy = 'no-referrer';
      img.hidden = true;
      img.addEventListener('load', () => { img.hidden = false; fallback?.setAttribute('hidden', ''); });
      img.addEventListener('error', () => img.remove(), { once: true });
      img.src = favicon;
      iconContainer.append(img);
    }
  }
  const pill = $('#composer-page-pill');
  if (pill) {
    pill.title = control.title + '\n' + control.url + '\n' + control.status;
    pill.classList.toggle('is-off', !pageEnabled);
    pill.classList.toggle('is-changed', control.changed && pageEnabled);
  }
  const name = $('#composer-page-name');
  if (name) name.textContent = control.available ? control.title : '当前网页';
  const modeLabel = $('#composer-page-mode');
  if (modeLabel) modeLabel.textContent = control.label;
  const status = $('#composer-page-status');
  if (status) {
    status.hidden = !control.available || !pageEnabled || Boolean(agentSlot?.isMode());
    status.classList.toggle('sr-only', !control.showStatus);
    status.textContent = control.status;
    status.classList.toggle('is-error', pageEnabled && activity?.status === 'failed'
      && activity?.target?.url === active?.url);
    status.title = control.title + '\n' + control.url;
  }
  const modeHint = $('#composer-mode-hint');
  if (modeHint) {
    modeHint.hidden = !restoredCommand && !draftSource && !(agentSlot?.isMode() && pageEnabled && control.available);
    modeHint.textContent = restoredCommand ? rewoundCommandHint(restoredCommand, hasVideoTranscript(state.attachments)) : draftSource
      ? `独立话题 · ${draftSource.label} · 本轮不携带当前网页`
      : agentSlot?.isMode() && pageEnabled && control.available ? '页面操作已开启 · 点击 ＋ 可关闭'
        : '';
  }
  composerAddMenu?.sync();
  videoNotesEntry?.sync();
  const videoMode = Boolean(state.videoDraft);
  const videoPlan = videoMode
    ? parseVideoDraftIntent(pastedText.getPrompt(), { baseTarget: state.videoDraft.target, illustration: state.videoDraft.illustration })
    : null;
  const videoModeEl = $('#composer-video-mode');
  if (videoModeEl) {
    videoModeEl.hidden = !videoMode;
    videoModeEl.classList.toggle('is-warning', Boolean(videoPlan?.warning));
  }
  const videoScopeEl = $('#composer-video-scope');
  if (videoScopeEl) {
    videoScopeEl.textContent = videoPlan?.pillHint || '';
    videoScopeEl.title = videoPlan?.pillHint || '';
  }
  if (input && state.ready) input.placeholder = imageMode ? (state.attachments.some(item => item.type === 'image') ? '描述想怎样修改参考图…' : '描述要生成的图片…')
    : videoMode ? '留空整理当前集；例：“69-71”合并，“69-71依次总结”排队，或直接粘贴B站链接'
    : draftSource ? '编辑独立话题…（本轮不携带当前网页）'
    : restoredCommand ? '编辑原视频的笔记要求…'
    : agentSlot?.isMode() ? '描述要在当前页面完成的任务…' : !active || state.disablePageContext ? '输入问题…' : '针对当前页提问…';

}

function activePageSignal(tab) {
  if (!isReadablePageUrl(tab?.url)) return null;
  return {
    tabId: tab.id,
    windowId: tab.windowId,
    url: tab.url,
    title: String(tab.title || '').trim(),
    favIconUrl: tab.favIconUrl || '',
  };
}

function syncActivePageSignal(tab = null) {
  activeTabResolved = true;
  const next = activePageSignal(tab);
  if (state.activePageSignal?.tabId !== next?.tabId || state.activePageSignal?.url !== next?.url) visualPreparation.cancel();
  const enabled = pageContextEnabledForNavigation(state.activePageSignal, next, state.pageContextPreference);
  state.disablePageContext = !enabled;
  const toggle = $('#composer-page-toggle');
  if (toggle) toggle.checked = enabled;
  state.activePageSignal = next;
  const invalidWeb = state.webpageSelection && !pageSelectionBelongsToTab(state.webpageSelection, next);
  const invalidPage = state.pageSelection && state.pageSelection.source !== 'conversation'
    && !pageSelectionBelongsToTab(state.pageSelection, next);
  if (invalidWeb || invalidPage) {
    if (invalidWeb) state.webpageSelection = null;
    if (invalidPage) state.pageSelection = null;
    renderPageSelection();
    updateComposer();
  }
  videoTimestampNavigation?.sync();
  renderWelcomePrompts();
  return next;
}

async function resolveCurrentPageSource(explicitPageRequest = false, forceRefresh = false) {
  let tab = null;
  try {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  } catch {
    tab = null;
  }
  const active = syncActivePageSignal(tab);
  const existing = normalizePageContext(state.pendingPage || state.conversation?.pageContext);
  return resolvePageSource({
    oldUrl: state.conversation?.pageContext?.url || state.pendingPage?.url || '',
    activeUrl: active?.url || '',
    title: active?.title || existing?.title || '',
    explicitPageRequest,
    forceRefresh,
  });
}

async function readCurrentPageForRequest(request, { deep = false, lazyLoad = deep, repository = false, target = null, signal = null, timeoutMs } = {}) {
  const tab = target || await chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => tab);
  const tabId = tab?.id ?? tab?.tabId;
  if (!tabId) return null;
  const maxBudget = Math.min(50000, Math.max(3000, Math.floor(activeContextWindow() * 0.45)));
  return pageReadState.run({ ...tab, conversationId: state.conversation?.id }, signal, () => pageReaderSlot.read({ maxBudget, deep, source: repository ? 'repository' : 'page', tabId, expectedUrl: tab.url || tab.expectedUrl, documentId: tab.documentId, forceRefresh: true, lazyLoad, signal, timeoutMs, quiet: false, throwOnError: true }));
}

function adoptPageSource(page) {
  const normalized = normalizePageContext(page);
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

function readMatchesActiveSource(page, source) {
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

function updateComposer() {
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
  for (const button of messagesElement.querySelectorAll('[data-action="regenerate"], [data-action="retry"]')) {
    button.disabled = agentBusy || agentMode || historyMutationBusy || restartPending;
  }
  for (const button of messagesElement.querySelectorAll('[data-action="restart-agent"]')) {
    const control = agentRestartControl({ busy: busy || historyMutationBusy || state.preparingAttachments || !state.ready,
      pagePreference: state.pageContextPreference, independent: Boolean(normalizeDraftSource(state.draftSource)) });
    button.disabled = control.disabled;
    button.title = control.title;
  }
  const draftText = pastedText.getPrompt().trim();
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
  $('#new-chat').disabled = busy || historyMutationBusy;
  $('#history-new-chat').disabled = busy || historyMutationBusy;
  renderPreviousChatButton();
  historySidebar?.setBusy(busy || historyMutationBusy);
  $('#export-selected').disabled = !state.conversation?.id;
  conversationExportMenu.sync(state.conversation?.id);
  $('#attach-button').disabled = !state.ready || state.preparingAttachments || historyMutationBusy || restartPending;
  $('#composer-image-mode').hidden = !imageMode;
  const imageButton = $('#generate-image-button');
  imageButton.querySelector('.add-menu-description').textContent = requestProfile(state.config)?.imageProfile?.model
    ? '添加生图指令' : '需在设置中选择生图模型';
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
  for (const item of $('#attach-menu').querySelectorAll('[data-attach-kind]')) {
    item.disabled = busy || state.preparingAttachments || historyMutationBusy || (item.dataset.attachKind === 'document' && (agentMode || imageMode));
  }
  const skillsButton = $('#skills-button');
  if (skillsButton) skillsButton.disabled = !state.ready || state.preparingAttachments;
  input.readOnly = !state.ready || agentBusy || historyMutationBusy || restartPending;
  $('#composer').classList.toggle('is-generating', busy);
  updatePageToolbar();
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

  conversationView.scrollTo({ top: conversationView.scrollHeight, behavior: 'instant' });
  conversationView.dataset.scrollRestoringUntil = String(Date.now() + 100);
  conversationView.dataset.scrollRestoringTarget = String(Math.round(conversationView.scrollTop));
  state.followToPage = true;
  $('#scroll-latest').hidden = true;
}

function updateLatestVisibility() {
  const overflow = conversationView.scrollHeight - conversationView.clientHeight;
  const distance = overflow - conversationView.scrollTop;
  const hasNewer = messageWindow.current().hasNewer;
  $('#scroll-latest').hidden = (!hasNewer && (overflow <= 1 || distance < 65)) || !state.conversation?.messages.length;
}

// Render the generic welcome immediately. The chrome API fills in the active
// page during initialize; previewing the built HTML without the extension must
// still show the new prompts instead of the static fallback.
renderWelcomePrompts();

function renderHistoryList() {
  historySidebar?.update({ entries: state.conversations || [], activeId: state.conversation?.id,
    query: state.historySearchQuery, snapshot: historyOrganization });
}

async function refreshHistory() {
  const version = ++historyRefreshVersion;
  try {
  const [conversations, organization] = await awaitWithTimeout(Promise.all([
    listSavedConversations(), conversationOrganization.read(),
  ]), { timeoutMs: 15000, message: '读取历史会话超时，请重试。' });
  if (version !== historyRefreshVersion) return;
  state.conversations = conversations;
  if (!historyOrganization || organization.revision >= historyOrganization.revision) historyOrganization = organization;
  renderHistoryList();
  const title = historyOrganization.titles[state.conversation?.id];
  if (title && state.conversation.title !== title) { state.conversation.title = title; renderConversation(); }
  } catch (error) { if (version === historyRefreshVersion) historySidebar?.setLoadError(error); throw error; }
}

function setHistoryOpen(open) {
  historyLayout.setOpen(open, { keepDocked: true });
}

async function selectConversation(id) {
  if (state.generatingId || state.isSubmitting || state.compressing || agentSlot?.isBusy()) {
    toast('请先停止当前任务，再切换会话。');
    return;
  }
  application.cancelIllustrations();
  const floatingChat = typeof selectionChats === 'undefined' ? null
    : [...selectionChats].find(chat => chat.conversationId === id);
  if (floatingChat) return floatingChat.openInMain();
  return historyNavigation.run(async operation => {
    visualPreparation.cancel();
    if (modelSelectionSave) await operation.read(modelSelectionSave);
    const conversation = await operation.read(loadConversation(id));
    if (!conversation) {
      toast('会话不存在，可能已被删除。', 'error');
      await operation.read(refreshHistory());
      return;
    }
    const previous = state.conversation;
    operation.commit(() => {
      showConversation(conversation);
      agentTurnCallbacks.reconcile(conversation);
      application.repository.reconcile(conversation);
      application.reconcileIllustrations(conversation);
      application.reconcileBackgroundRun?.(conversation);
      state.pendingPage = null;
      setHistoryOpen(false);
      renderConversation({ scroll: true });
    });
    if (previous && previous.id !== conversation.id) application.onConversationLeave?.(previous);
    await operation.read(refreshHistory());
    void processQueue();
  }, { label: '读取历史会话' });
}

async function newConversation(groupId = null) {
  if (state.generatingId || state.isSubmitting || state.compressing || agentSlot?.isBusy() || historyNavigation.busy) {
    toast('请先停止当前任务，再新建会话。');
    return null;
  }
  application.cancelIllustrations();
  return historyNavigation.run(async operation => {
    visualPreparation.cancel();
    let storageInfo = await operation.read(getDirectoryInfo());
    if (!storageInfo.granted && storageInfo.configured) {
      if (await operation.read(requestDirectoryPermission())) storageInfo = await operation.read(getDirectoryInfo());
    }
    state.storageInfo = storageInfo;
    const previous = state.conversation;
    conversationSaver.flush();
    let created;
    let groupingError = null;
    await operation.read(conversationSaver.enqueue(async () => {
      operation.assertCurrent();
      const currentTemporary = previous?.storage === 'temporary' ? previous : null;
      if (currentTemporary?.messages.length) {
        const saved = await operation.persist(() => promoteTemporaryConversation(currentTemporary));
        // If a later new-draft write fails, the original record remains local.
        Object.assign(currentTemporary, { storage: saved.storage || 'local', syncStatus: saved.syncStatus,
          syncError: saved.syncError || '', syncDirectoryName: saved.syncDirectoryName || '' });
        if (saved.storageGeneration) currentTemporary.storageGeneration = saved.storageGeneration;
        if (saved.writeRevision != null) currentTemporary.writeRevision = saved.writeRevision;
        if (saved.writeTimelineRevision != null) currentTemporary.writeTimelineRevision = saved.writeTimelineRevision;
        renderStorageBadge();
        toast(saved.syncStatus === 'pending' ? '上一条对话已保存在浏览器，等待同步到文件夹。' : '上一条对话已保存到本地文件夹。');
      }
      created = await operation.persist(() => createTemporaryConversation('新对话', {
        modelSelection: resolveConversationModel(state.config),
      }));
      if (typeof groupId === 'string' && groupId !== 'none') {
        // Group metadata does not make an empty draft a saved history record.
        // The existing submission/save paths promote it when it is used.
        try {
          const snapshot = await operation.read(conversationOrganization.moveConversations([created.id], groupId));
          if (!historyOrganization || snapshot.revision >= historyOrganization.revision) historyOrganization = snapshot;
        } catch (error) {
          operation.assertCurrent();
          groupingError = error;
        }
      }
    }));
    operation.commit(() => {
      showConversation(created);
      agentTurnCallbacks.reconcile(created);
      application.repository.reconcile(created);
      application.reconcileIllustrations(created);
      state.pendingPage = null;
      state.attachments = [];
      state.followToPage = true;
      setHistoryOpen(false);
      renderConversation();
    });
    if (previous?.id && previous.id !== created?.id) application.onConversationLeave?.(previous);
    if (groupingError) toast(`新对话仍为临时会话，归组未确认：${groupingError.message}`, 'error');
    await operation.read(refreshHistory());
    input.focus();
    return created;
  }, { label: '新建对话' });
}

async function ensureConversation(signal) {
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
  showConversation(conversation);
  renderConversation();
  return conversation;
}

const conversationSaveRevisions = new WeakMap();
function projectConversationStorageStatus(conversationId, saved = {}) {
  const conversation = state.conversation;
  if (conversation?.id !== conversationId) return;
  const revision = saved.writeRevision;
  if (Number.isSafeInteger(revision)) {
    if (revision < Math.max(conversation.writeRevision || 0, conversationSaveRevisions.get(conversation) || 0)) return;
    conversationSaveRevisions.set(conversation, revision);
  }
  conversation.syncStatus = saved.syncStatus || 'synced';
  conversation.syncError = saved.syncError || '';
  conversation.syncDirectoryName = saved.syncDirectoryName || '';
  renderStorageBadge();
}

const conversationSaver = createConversationSaver({
  getConversation: () => state.conversation,
  loadConversation,
  writeConversation: saveConversationByStorage,
  getQueue: () => state.saveQueue,
  setQueue: (pending) => { state.saveQueue = pending; },
  now,
  onSaved: (conversationId, saved) => {
    observeConversationSaveDiagnostic(recordDiagnostic, conversationId, saved);
    projectConversationStorageStatus(conversationId, saved);
  },
  onError: (conversationId, error) => {
    safeDiagnostic(recordDiagnostic, { event: 'storage.failed', source: 'storage', level: 'error', context: { conversationId }, data: { stage: 'saving' }, error: diagnosticFailure(error) });
    if (state.conversation?.id === conversationId) { state.conversation.syncStatus = 'error'; state.conversation.syncError = error.message; renderStorageBadge(); }
    toast(`本地保存失败：${error.message || '请检查文件夹权限'}`, 'error');
  },
});

function updateHistoryMutationBusy() {
  historyMutationBusy = historySidebarBusy || historyNavigationBusy;
  updateComposer();
}

const historyNavigation = createHistoryNavigation({
  getCurrent: () => state.conversation,
  onBusy: busy => { historyNavigationBusy = busy; updateHistoryMutationBusy(); },
  onLateError: error => toast(error.message || '历史操作未完成，请重新核对。', 'error'),
});

function historyDeletionBlocked(ids) {
  if (typeof application !== 'undefined' && ids.some(id => application.hasActiveBackgroundRun?.(id))) {
    return '所选对话仍有后台任务正在运行，请先打开并停止后再删除。';
  }
  if (state.generatingId || state.isSubmitting || state.compressing || agentSlot?.isBusy()) return '请先停止当前任务，再删除对话。';
  if (typeof selectionChats !== 'undefined' && [...selectionChats].some(chat => ids.includes(chat.conversationId))) {
    return '请先关闭所选对话的追问窗口，再删除对话。';
  }
  if (state.messageQueue.some(item => ids.includes(item.conversationId))) return '所选对话还有排队问题，请先发送或撤回排队内容。';
  return '';
}

historySidebar = createHistorySidebar({
  drawer: historyDrawer, organization: conversationOrganization, formatDate,
  onOpen: selectConversation,
  onNew: newConversation,
  onQuery: query => { state.historySearchQuery = query; },
  onBusy: busy => { historySidebarBusy = busy; updateHistoryMutationBusy(); },
  onRenamed: (id, title) => {
    application.cancelAutoTitle?.(id);
    if (historyOrganization) historyOrganization.titles[id] = title;
    if (state.conversation?.id === id) { state.conversation.title = title; renderConversation(); }
  },
  deletionBlocked: historyDeletionBlocked,
  onRefresh: refreshHistory,
  onError: error => toast(error.message || '整理历史对话失败。', 'error'),
  onDelete: async ids => {
    ids.forEach(id => application.cancelAutoTitle?.(id));
    const original = state.conversation;
    const reason = historyDeletionBlocked(ids); if (reason) throw new Error(reason);
    conversationSaver.flush();
    await awaitWithTimeout(state.saveQueue, { timeoutMs: 10000, message: '等待会话保存超时，尚未开始删除。' });
    const currentReason = historyDeletionBlocked(ids); if (currentReason) throw new Error(currentReason);
    const result = await trashSavedConversations(ids);
    const trashedIds = [...result.deletedIds, ...result.pendingIds];
    if (previousConversationSwitch?.id && trashedIds.includes(previousConversationSwitch.id)) {
      previousConversationSwitch = null;
      renderPreviousChatButton();
    }
    if (!startupController.signal.aborted && state.conversation === original
      && trashedIds.includes(original?.id)) {
      deletedActiveConversationId = state.conversation.id;
      showConversation(null); state.pendingPage = null;
      renderConversation();
    }
    return result;
  },
  onRestore: async token => {
    const result = await restoreTrashedConversations(token);
    if (!state.conversation && result.restoredIds.includes(deletedActiveConversationId)) {
      const originalId = deletedActiveConversationId;
      try {
        await historyNavigation.run(async operation => {
          const restored = await operation.read(loadConversation(originalId));
          if (state.conversation || deletedActiveConversationId !== originalId) return;
          operation.commit(() => {
            showConversation(restored);
            if (restored) { agentTurnCallbacks.reconcile(restored); application.repository.reconcile(restored); application.reconcileIllustrations(restored); }
            deletedActiveConversationId = null;
            renderConversation();
          });
        }, { label: '打开已恢复的对话' });
      } catch (error) { toast(`对话已恢复，打开失败：${error.message}`, 'error'); }
    }
    return result;
  },
});
const historyLayout = createHistoryLayout({
  app: $('#app'), drawer: historyDrawer, backdrop: $('#drawer-backdrop'),
  trigger: $('#open-history'), closeButton: $('#close-history'), searchInput: $('#history-search-input'), window,
  workspace: [$('.app-header'), $('#conversation-stage'), $('.composer-area')],
  onOpenChange: open => historySidebar?.setOpen(open),
});
conversationOrganization.subscribe(snapshot => {
  historyOrganization = snapshot;
  const title = snapshot.titles[state.conversation?.id];
  if (title && state.conversation.title !== title) { state.conversation.title = title; renderConversation(); }
});

async function saveCurrent({ required = false, conversation = state.conversation, agentMessage = null } = {}) {
  return conversationSaver.save(conversation, { required, agentMessage });
}

function scheduleSave() {
  state.saveTimer = conversationSaver.schedule(state.conversation);
}

function conversationTitle(text, attachments = []) {
  return immediateConversationTitle(text, attachments, truncateText);
}

async function ensureConfigured(signal) {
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
  if (!normalized?.endpointUrl || !normalized?.models?.length) {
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

async function readPageAtBudget(maxBudget, { deep = false, quiet = false } = {}) {
  return pageReaderSlot.read({ maxBudget, deep, quiet });
}

async function readRepositoryAtBudget(maxBudget, { maxFiles = 24, quiet = false } = {}) {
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

async function beginAgentTurn(turn, { signal } = {}) {
  return agentTurnCallbacks.begin(turn, { signal });
}

async function updateAgentTurn(turn, { signal } = {}) {
  return agentTurnCallbacks.update(turn, { signal });
}

async function endAgentTurn(turn, { signal } = {}) {
  return agentTurnCallbacks.end(turn, { signal });
}

async function restoreAgentTurn(turn, { signal } = {}) {
  return agentTurnCallbacks.restore(turn, { signal });
}

const contextUsageTracker = createContextUsageTracker({ getActiveRun: () => application.runner.active(),
  onChange: conversationId => {
    if (state.conversation?.id !== conversationId) return;
    state.contextUsageScope = 'request';
    renderContextUsage();
  } });
const modelGateway = createModelGateway({ onEvent: event => {
  observeModelDiagnostic(recordDiagnostic, event);
  contextUsageTracker.observe(event);
} });
function projectConversationAutoTitle({ conversationId, title, autoTitle }) {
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
      contextUsageTracker.observe(event);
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
const application = createSidepanelApplication({
  state, conversationSaver, agentSlot, modelGateway, recordDiagnostic,
  backgroundReply: backgroundReplyClient,
  suggestionsEnabled: () => nextExplorationEnabled,
  autoTitleEnabled: () => true,
  loadConversation,
  writeConversation: saveConversationByStorage,
  updateConversation: updateConversationByStorage,
  isManuallyRenamed: id => Boolean(historyOrganization?.titles?.[id]),
  onAutoTitleUpdated: projectConversationAutoTitle,
  browser: {
    queryActiveTab: () => chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => tab || null),
    sendMessage: message => chrome.runtime.sendMessage(message),
    connect: options => chrome.runtime.connect(options),
  },
  ensureConversation, ensureConfigured, saveCurrent, scheduleSave, getDirectoryInfo,
  promoteTemporaryConversation: (conversation, { signal } = {}) => conversationSaver.enqueue(() => {
    signal?.throwIfAborted();
    return promoteTemporaryConversation(conversation);
  }),
  readCurrentPageForRequest, autoVisualAttachments, enhancePageReading,
  activeChatProfile, profileFor: chatRequestProfile,
  conversationTitle, hasVision, makeId, now, truncateText,
});
function applyNextExploration(enabled) {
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
  button: $('#video-notes-button'),
  modeButton: $('#video-illustration-mode'),
  getState: () => ({ ready: state.ready, pageEnabled: !state.disablePageContext && !normalizeDraftSource(state.draftSource),
    target: state.activePageSignal,
    imageGenerationAvailable: Boolean(requestProfile(state.config)?.imageProfile?.model),
    busy: Boolean(state.generatingId || state.isSubmitting || state.compressing || state.preparingAttachments
      || historyMutationBusy || agentTaskRestart.isPending() || agentSlot?.isBusy()) }),
  getModeBlockReason: () => composerModeBlockReason('video'),
  submit: (text, options) => application.conversations.sendMessage(text, options),
  onActivate: activateVideoDraft,
  closeMenu: () => composerAddMenu?.close({ restoreFocus: true }),
  leaveAgent: () => { if (agentSlot?.isMode()) agentSlot.setMode(false); },
  onNotice: (message, kind) => toast(message, kind), createId: makeId,
});
const videoFrameActions = createVideoFrameActions({
  dialog: $('#video-frame-dialog'), getConversation: () => state.conversation,
  getRecovery: application.videoFrameRecovery,
  getState: () => ({ ready: state.ready, pageEnabled: !state.disablePageContext, pagePreference: state.pageContextPreference,
    target: state.activePageSignal, supportsVision: activeChatProfile()?.supportsVision === true,
    busy: Boolean(state.generatingId || state.isSubmitting || state.compressing || state.preparingAttachments
      || historyMutationBusy || agentTaskRestart.isPending() || agentSlot?.isBusy()) }),
  submit: application.conversations.sendMessage, regenerate: application.conversations.regenerate,
  leaveAgent: () => { if (agentSlot?.isMode()) agentSlot.setMode(false); }, notify: toast, createId: makeId,
});
videoTimestampNavigation = createVideoTimestampNavigation({ root: messagesElement,
  getConversation: () => state.conversation, getPlaybackTarget: () => state.activePageSignal,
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
function applySkill(record) {
  const blocked = skillApplyBlockReason();
  if (blocked) throw new Error(blocked);
  const snapshot = createConversationSkillSnapshot(record);
  state.attachments = state.attachments.filter(item => item.type !== 'skill');
  rememberConversationSkill(snapshot);
  readingCompanion.receive(state.conversation?.id);
  renderAttachments(); updateComposer(); input.focus();
}
$('#composer-skill-bar')?.addEventListener('click', (event) => {
  const action = event.target.closest('[data-skill-bar-action]')?.dataset.skillBarAction;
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
        toast(error.message || '无法设为本对话常驻技能。', 'error');
        return;
      }
    } else if (state.conversationSkill) {
      try {
        const turnAttachment = createSkillAttachment(state.conversationSkill);
        state.attachments = [...state.attachments.filter(item => item.type !== 'skill'), turnAttachment];
        rememberConversationSkill(null);
      } catch (error) {
        toast(error.message || '无法切换为仅本轮技能。', 'error');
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
const skillLibraryView = createSkillLibraryView({
  root: $('#skills-dialog'), store: skillLibrary,
  getContextKey: () => state.conversation?.id || '',
  getApplyBlockReason: skillApplyBlockReason, onApply: applySkill,
  onNotice: (message, kind) => toast(message, kind),
});
composerAddMenu = createComposerAddMenu({
  root: $('#attach-menu'), trigger: $('#attach-button'), store: skillLibrary,
  getContextKey: () => state.conversation?.id || '',
  getSkillBlockReason: skillApplyBlockReason,
  getSelectedSkillId: () => state.attachments.find(item => item.type === 'skill')?.skill?.id || state.conversationSkill?.id || '',
  onApplySkill: applySkill, onOpenSkills: options => { void skillLibraryView.open(options); },
  onNotice: (message, kind) => toast(message, kind),
});
const selectionChats = new Set();
let selectionChatsDisposed = false;
selectionChatSessions = createSelectionChatSessions({ getConversationId: () => state.conversation?.id,
  createChat: (selection, anchorRect) => {
    const runtime = createSelectionChatRuntime({ selection, modelGateway, recordDiagnostic,
      getConfig: () => state.config,
      getProfile: chatRequestProfile,
      onSaved: () => { if (!selectionChatsDisposed) void refreshHistory().catch(() => {}); },
    });
    let chat;
    try {
      chat = createSelectionChatView({ document, runtime, selection, anchorRect, textPreview,
        getReplaceBlockReason: selectionChatReplaceBlockReason, onReplace: replaceWithSelectionChat,
        fallbackFocus: () => input, onClose: () => {
          selectionChats.delete(chat);
          selectionChatSessions.forget(chat);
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
function articleQuoteMutationBlocked() {
  return state.isSubmitting && !state.generatingId ? '正在准备发送，请稍后再修改引用注释。' : '';
}
async function replaceWithSelectionChat(runtime, { signal, isCurrent }) {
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
    application.cancelIllustrations();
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
      application.reconcileIllustrations(conversation);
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
const articleQuoteView = createArticleQuoteView({ document, root: messagesElement, host: $('#article-quote-draft'),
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
  onRemove: id => {
    const blocked = articleQuoteMutationBlocked();
    if (blocked) { toast(blocked); return; }
    const next = removeArticleQuote(state.pageSelection, id);
    if (next) setPageSelection(next); else clearPageSelection();
  },
  onClear: () => {
    const blocked = articleQuoteMutationBlocked();
    if (blocked) toast(blocked); else clearPageSelection();
  },
});
const articleSelectionMenu = createArticleSelectionMenu({ document, root: messagesElement,
  getConversation: () => state.conversation,
  getViewportRect: () => conversationView.getBoundingClientRect(),
  onQuote: (selection, _rect, comment = '') => {
    if (agentSlot?.isBusy()) { toast('请先停止页面操作，再引用回答提问。'); return false; }
    const blocked = articleQuoteMutationBlocked();
    if (blocked) throw new Error(blocked);
    if (selection.conversationId !== state.conversation?.id) throw new Error('当前对话已切换，请重新选择需要引用的内容。');
    const next = appendArticleQuote(state.pageSelection, selection, comment);
    selectionClearing = false;
    agentSlot?.setMode(false);
    pageQuestionChoice.clear();
    state.draftSource = null;
    state.rewoundCommand = null;
    setPageSelection(next);
    input.focus({ preventScroll: true });
    return true;
  },
  onAsk: (selection, anchorRect) => {
    if (selectionChatsDisposed) return;
    const result = selectionChatSessions.open(selection, anchorRect);
    if (!result.accepted) throw new Error(result.reason === 'source-mismatch'
      ? '当前对话已切换，请重新选择需要追问的内容。' : '追问窗口暂时无法接收选区，请稍后重试。');
    return true;
  },
  onError: error => toast(error.message || '无法打开选区提问，请重试。', 'error'),
});
let replyPaintPending = false;
let latestReplyPaint = null;
application.subscribe(event => {
  if (typeof selectionChats !== 'undefined') for (const chat of selectionChats) chat.sync();
  if (event.type === 'draft') { pastedText.setValue(state.draft || ''); resizeInput(); }
  else if (event.type === 'attachments') renderAttachments();
  else if (event.type === 'selection') {
    if (event.restored) state.suppressedWebSelection = null;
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
    if (state.conversation?.id !== event.conversationId) return;
    latestReplyPaint = event;
    if (replyPaintPending) return;
    replyPaintPending = true;
    requestAnimationFrame(() => {
      replyPaintPending = false;
      const pending = latestReplyPaint;
      latestReplyPaint = null;
      if (state.conversation?.id !== pending?.conversationId) return;
      const message = state.conversation.messages.find(item => item.id === pending.assistantId && item.runId === pending.runId);
      if (!message) return;
      updateStreamingMessage(message.id);
      turnNavigator.scheduleLayout();
      if (state.followToPage) refreshContextUsage({ beforeAssistantId: message.id });
    });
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
    if (state.conversation?.id === event.conversationId) {
      syncReadingCompanion(undefined, event);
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


function updateStreamingMessage(id) {
  videoTimestampNavigation?.sync();
  const messages = state.conversation?.messages || [];
  const index = messages.findIndex(item => item.id === id);
  const message = messages[index];
  const article = messagesElement.querySelector(`[data-message-id="${id}"]`);
  const latestAssistant = [...(state.conversation?.messages || [])]
    .reverse()
    .find((item) => item.role === 'assistant');
  const latestMessageRole = state.conversation?.messages.at(-1)?.role || '';
  updateMessageView({
    message: presentVideoNotesMessage(message, state.conversation?.messages),
    frameActions: videoFrameActionsFor(message, state.conversation, application.videoFrameRecovery),
    allowImageReference: true,
    article,
    messagesElement,
    conversationView,
    followToPage: state.followToPage,
    showSuggestions: showSuggestionsFor(message, latestAssistant?.id, latestMessageRole),
    imageLayout: imageLayoutForReply(message, messages[index - 1]),
    hasImageModel: Boolean(requestProfile(state.config)?.imageProfile?.model),
    citationContext: citationContextForReply(message, messages[index - 1], state.conversation),
  });
  updateLatestVisibility();
}

async function compressContext(conversation, beforeAssistantId, options) {
  return application.contextService.compress(conversation, beforeAssistantId, options);
}

async function sendMessage(text = pastedText.getValue(), options = {}) {
  const summaryDraft = pastedText.enabled && text === pastedText.getValue() ? pastedText.getPrompt() : text;
  if (!options.fromQueue && !options.requirePage && !options.pageCommand && /^\/sum$/i.test(String(summaryDraft).trim())) {
    return summarizePage({ fromSlash: true });
  }
  if (!options.fromQueue && state.fundMode && !options.agentTask && !options.pageCommand) {
    const conversation = state.conversation;
    const selectedSkillId = state.fundSkillId;
    const turnSkillId = options.fundSkillId ?? selectedSkillId ?? '';
    const configured = await fundModeUi?.ensureConfigured?.();
    if (state.conversation !== conversation || !state.fundMode) return;
    if (options.requirePage && state.disablePageContext) { toast('请先开启“基于当前页”。'); return; }
    if (!configured) {
      toast('尚未检测到可用的盈米 MCP 密钥；请在设置页「基金研究」填写个人密钥，或检查账号后台默认盈米配置。', 'error');
      return;
    }
    options = { ...options, fundMode: true, fundSkillId: turnSkillId };
    if (selectedSkillId && state.fundSkillId === selectedSkillId) fundModeUi?.setSkill?.('');
  }
  if (!options.fromQueue && !options.requirePage && state.pageSelection?.source === 'conversation') {
    const webSelection = state.webpageSelection?.text ? state.webpageSelection : null;
    if (webSelection) {
      const cloneSelection = value => (typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value)));
      options = {
        ...options,
        selection: { ...cloneSelection(state.pageSelection), webpageSelection: cloneSelection(webSelection) },
        agentTask: false,
      };
    } else {
      options = { ...options, directModelRequest: true, pageContextEnabled: false,
        agentTask: false, pageTargetPromise: Promise.resolve(null) };
    }
  }
  if (agentTaskRestart.isPending()) { toast('正在准备重新开始任务，请先停止或等待完成。'); return; }
  if (historyMutationBusy) { toast('正在整理历史对话，请稍后发送。'); return; }
  if (state.preparingAttachments) { toast('请先完成图片选择，或取消后再发送。'); return; }
  if ((options.agentTask || agentSlot?.isMode()) && (state.disablePageContext
    || normalizeDraftSource(state.draftSource) || !isReadablePageUrl(state.activePageSignal?.url))) {
    toast('请先开启“基于当前页”，再使用页面操作。');
    return;
  }
  state.draft = pastedText.getValue();
  if (!options.fromQueue && !options.pageCommand && state.videoDraft) {
    const draftVideo = state.videoDraft;
    const plan = parseVideoDraftIntent(text, { baseTarget: draftVideo.target, illustration: draftVideo.illustration });
    state.videoDraft = null;
    pastedText.setValue('');
    state.draft = '';
    state.draftSource = null;
    state.rewoundCommand = null;
    pageQuestionChoice.clear();
    resizeInput();
    updateComposer();
    if (!plan.ok) {
      return application.conversations.sendMessage(String(text ?? '').trim() || VIDEO_NOTES_LABEL, {
        pageCommand: {
          kind: 'video-notes',
          version: 1,
          ...(plan.fallbackTarget ? { target: plan.fallbackTarget } : {}),
          explicitTarget: true,
          illustration: 'off',
          rejectionReason: plan.rejectionReason,
        },
        commandId: makeId(),
        fromComposerVideoMode: true,
      });
    }
    if (plan.items[0]?.pageCommand?.illustration === 'frame') {
      toast('笔记完成后会独立取帧，你可以继续观看。', 'info');
    }
    const firstPromise = application.conversations.sendMessage(plan.items[0].text, {
      pageCommand: plan.items[0].pageCommand,
      displayContent: plan.items[0].displayContent,
      commandId: makeId(),
      fromComposerVideoMode: true,
    });
    for (const item of plan.items.slice(1)) {
      void application.conversations.sendMessage(item.text, {
        pageCommand: item.pageCommand,
        displayContent: item.displayContent,
        commandId: makeId(),
        preserveComposerDraft: true,
      });
    }
    return firstPromise;
  }
  const restoredCommand = rewoundCommandForDraft(state, text, options);
  const webSelectionForChoice = state.webpageSelection?.text ? state.webpageSelection : null;
  const choiceSelection = state.pageSelection?.source === 'conversation' && webSelectionForChoice
    ? { ...state.pageSelection, webpageSelection: webSelectionForChoice }
    : (state.pageSelection || webSelectionForChoice);
  if (state.ready && activeChatProfile() && !options.fromQueue && !options.requirePage && !Object.hasOwn(options, 'pageContextEnabled')
    && !restoredCommand && !directImageForMessage({ content: text })
    && needsPageQuestionChoice({ question: text, enabled: !state.disablePageContext,
      active: state.activePageSignal, messages: state.conversation?.messages,
      attachments: state.attachments, selection: choiceSelection,
      independent: Boolean(normalizeDraftSource(state.draftSource)) || options.directModelRequest === true
        || state.directModelRequest === String(text).trim(), agentMode: Boolean(options.agentTask || agentSlot?.isMode()) })) {
    pageQuestionChoice.offer(text, options);
    return;
  }
  pageQuestionChoice.clear();
  return application.conversations.sendMessage(text, options);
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

async function regenerate(assistantId) {
  if (agentTaskRestart.isPending()) { toast('正在准备重新开始任务，请先停止或等待完成。'); return; }
  if (historyMutationBusy) { toast('正在整理历史对话，请稍后重试。'); return; }
  return application.conversations.regenerate(assistantId);
}

async function exportChat(conversationId, { signal, isCurrent } = {}) {
  if (state.conversation?.id !== conversationId || !state.conversation?.messages.length || signal?.aborted) return;
  try {
    // Serialize synchronously before the browser save can outlive this chat.
    const { filename, content } = exportConversationMarkdown(state.conversation);
    const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
    await markdownDownloader({ blob, filename, signal });
    if (isCurrent?.()) toast('已选择导出位置，正在保存 Markdown。');
  } catch (error) {
    if (error.name !== 'AbortError' && isCurrent?.()) toast(`导出失败：${error.message || '请重试'}`, 'error');
  }
}

input.addEventListener('input', () => {
  pastedText.handleInput();
});
input.addEventListener('keydown', (event) => {
  if (slashCommands?.handleKeydown(event)) return;
  if (tabMention?.handleKeydown(event)) return;
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault();
    sendMessage();
  }
});
input.addEventListener('paste', (event) => {
  const images = Array.from(event.clipboardData?.files || []).filter((file) => file.type.startsWith('image/'));
  if (!images.length) { pastedText.handlePaste(event); return; }
  event.preventDefault();
  addAttachments(images, 'image');
});
function resizeInput() {
  const previousHeight = input.style.height;
  const pinned = !messagesElement.hidden && state.followToPage
    && conversationView.scrollHeight - conversationView.scrollTop - conversationView.clientHeight <= 1;
  input.style.height = 'auto';
  input.style.height = `${Math.min(input.scrollHeight, 150)}px`;
  if (pinned && input.style.height !== previousHeight) scrollToLatest();
}

sendButton.addEventListener('click', () => sendMessage());
stopButton.addEventListener('click', (event) => {
  // Send becomes Stop in the same position. A double-click's second click
  // still belongs to the send gesture, not a new cancellation command.
  if (event.detail > 1) return;
  if (agentTaskRestart.isPending()) agentTaskRestart.cancel();
  if (agentSlot?.isBusy()) {
    void agentSlot.stop('user');
    return;
  }
  stopActiveReply();
  updateComposer();
  renderConversation();
});
let handoffFlashTimer = null;
function activateImageDraft(reference, { prompt = '', focusComposer = false } = {}) {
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
      composerBox?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
      if (composerBox) {
        composerBox.classList.remove('is-handoff-flash');
        void composerBox.offsetWidth;
        composerBox.classList.add('is-handoff-flash');
        clearTimeout(handoffFlashTimer);
        handoffFlashTimer = setTimeout(() => composerBox.classList.remove('is-handoff-flash'), 1200);
      }
      input.focus();
      const end = input.value.length;
      input.setSelectionRange?.(end, end);
    } else {
      input.focus();
    }
  } catch (error) { toast(error.message, 'error'); }
}
function activateVideoDraft({ target, illustration = 'off' } = {}) {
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
  state.videoDraft = { target: structuredClone(target), illustration };
  pageQuestionChoice.clear();
  renderPageSelection();
  resizeInput();
  updateComposer();
  input.focus();
}
$('#generate-image-button').addEventListener('click', () => {
  toggleAttachMenu(false);
  activateImageDraft();
});
const multiTabCompare = createMultiTabCompare({
  document,
  sendMessage: message => chrome.runtime.sendMessage(message),
  notify: (msg, kind) => toast(msg, kind),
  onApply: async formatted => {
    const owner = state.conversation;
    const file = new File([formatted.text], formatted.name, { type: 'text/markdown' });
    const added = await addAttachments([file], 'document', { ephemeralScope: 'turn-tab-reference' });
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
function openMultiTabCompare() {
  if (state.generatingId || state.preparingAttachments || agentSlot?.isBusy()) return;
  const blocked = composerModeBlockReason('compare');
  if (blocked) { toast(blocked, 'info'); return; }
  void multiTabCompare.open();
}
$('#multi-tab-compare-button')?.addEventListener('click', () => {
  toggleAttachMenu(false);
  openMultiTabCompare();
});
function applyFundScenario(scenario) {
  if (!scenario) return;
  const page = state.activePageSignal;
  if (scenario.requirePage && !isReadablePageUrl(page?.url)) {
    toast('当前页面没有可读取的正文。');
    return;
  }
  if (scenario.skillId) fundModeUi?.setSkill?.(scenario.skillId);
  pastedText.setValue(scenario.prompt || '');
  state.draft = pastedText.getValue();
  if (scenario.requirePage) setPageMode(true);
  resizeInput();
  updateComposer();
  if (scenario.autoSend) {
    const pageTargetPromise = scenario.requirePage ? capturePageTarget({
      queryActiveTab: () => chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => tab),
      sendMessage: message => chrome.runtime.sendMessage(message),
      expectedTarget: page,
    }) : null;
    pageTargetPromise?.catch(() => {});
    void sendMessage(scenario.prompt, {
      ...(pageTargetPromise ? { pageTargetPromise, requirePage: true } : {}),
      ...(scenario.skillId ? { fundSkillId: scenario.skillId } : {}),
    });
  } else {
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }
}
const fundModeUi = createFundModeController({
  appShell: $('#app'),
  welcome,
  fundBar: $('#fund-mode-bar'),
  fundWelcome: $('#fund-welcome'),
  input,
  attachMenuFundBtn: $('#fund-mode-toggle'),
  fundMenuSection: $('#fund-menu-section'),
  fundSkillChip: $('#fund-skill-chip'),
  onSkillChange: (skillId) => {
    state.fundSkillId = skillId || '';
  },
  onOpenSettings: () => {
    toggleModelDropdown(false);
    const url = chrome.runtime.getURL?.('src/options/index.html#fund-section');
    if (url && chrome.tabs?.create) void chrome.tabs.create({ url });
    else chrome.runtime.openOptionsPage();
  },
  onModeChange: (active) => {
    state.fundMode = active;
    if (!active) state.fundSkillId = '';
    if (active && agentSlot?.isMode?.()) {
      agentSlot.setMode(false);
    }
    const hasMessages = Boolean(state.conversation?.messages?.length);
    welcomeView.setActive(!hasMessages && !active);
    updateComposer();
  },
  onQuickPrompt: applyFundScenario,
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
$('#fund-menu-section')?.addEventListener('click', (event) => {
  const btn = event.target.closest?.('[data-fund-workflow]');
  if (!btn) return;
  toggleAttachMenu(false);
  if (!state.fundMode || state.generatingId || state.preparingAttachments || agentSlot?.isBusy()) return;
  const id = btn.dataset.fundWorkflow;
  const scenario = id === MARKET_TEMP_PROMPT_SCENARIO.id
    ? MARKET_TEMP_PROMPT_SCENARIO
    : FUND_WORKFLOW_ITEMS.find(item => item.id === id);
  if (scenario) applyFundScenario(scenario);
});
const slashCommands = createSlashCommandPalette({
  input,
  container: $('#composer'),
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
    return [
      { id: 'fund', group: state.fundMode ? '基金研究 · 盈米 MCP' : '通用指令', command: '/fund', label: state.fundMode ? '退出基金模式' : '基金研究模式', description: state.fundMode ? '返回普通阅读与对话模式' : '开启盈米 MCP 金融基金研究工作台', icon: 'trending-up', keywords: ['jijin', 'fund', '基金', '理财', '盈米', 'mcp'] },
      ...fundOnlyCommands,
      { id: 'compare', group: '通用指令', command: '/compare', label: '引用 / 对比多页', description: '按次勾选 1–4 个标签加入本轮提问（也可直接输入 @ 引用）', icon: 'layers', keywords: ['duoye', 'duibi', 'yinyong', '多页', '对比', '引用', 'tab'] },
      { id: 'sum', group: '通用指令', command: '/sum', label: '总结当前页', description: '快速总结当前打开的网页内容', icon: 'article', keywords: ['summary', 'zongjie', '总结', '当前页'] },
      { id: 'video', group: '通用指令', command: '/video', label: '视频笔记', description: '合并≤5集、依次排队≤10集，支持贴链接', icon: 'video', disabled: Boolean($('#video-notes-button')?.disabled), keywords: ['shipin', 'bili', '视频', '笔记'] },
      { id: 'img', group: '通用指令', command: '/img', label: '生成图片', description: '进入图片生成模式', icon: 'sparkles', keywords: ['image', 'shengtu', '生图', '画图'] },
      { id: 'new', group: '通用指令', command: '/new', label: '新建对话', description: '开启一段新的空白对话', icon: 'edit', keywords: ['chat', 'xin', '新对话'] },
    ];
  },
  onExecute: item => {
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
    if (item.fundScenario) { applyFundScenario(item.fundScenario); return; }
    if (item.id === 'fund') { toggleFundMode(); return; }
    if (item.id === 'compare') { openMultiTabCompare(); return; }
    if (item.id === 'img') { activateImageDraft(); return; }
    if (item.id === 'video') { void videoNotesEntry?.activate(); return; }
    if (item.id === 'new') { $('#new-chat')?.click(); return; }
  },
});
const tabMention = createTabMentionPalette({
  input,
  container: $('#composer'),
  canOpen: () => !slashCommands.isOpen() && !state.generatingId && !state.isSubmitting && !state.preparingAttachments && !agentSlot?.isBusy() && !composerModeBlockReason('compare'),
  loadTabs: async () => {
    const response = await chrome.runtime.sendMessage({ type: 'LIST_READABLE_TABS' });
    if (response?.error) throw new Error(response.error);
    return Array.isArray(response?.tabs) ? response.tabs : [];
  },
  onSelect: async (tab, mention) => {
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
        tabs: [{ tabId: tab.id, expectedUrl: tab.url, title: tab.title }],
      });
      if (state.conversation?.id !== originConvId || state.generatingId || state.isSubmitting || agentSlot?.isBusy()) return;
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
      await addAttachments([file], 'document', { ephemeralScope: 'turn-tab-reference' });
      if (state.conversation?.id !== originConvId) return;
      updateComposer();
      if (state.attachments.length > beforeCount) {
        toast(`已引用「${shortTitle}」，仅用于本轮提问。`);
      }
    } catch (error) {
      if (state.conversation?.id !== originConvId) return;
      toast(`未能引用「${shortTitle}」：${error?.message || '读取失败'}`, 'error');
    }
  },
});
$('#clear-image-mode').addEventListener('click', () => {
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
$('#attach-menu').addEventListener('click', (event) => {
  const item = event.target.closest('[data-attach-kind]');
  if (!item || item.disabled) return;
  toggleAttachMenu(false);
  const kind = item.dataset.attachKind;
  if (kind === 'image') $('#image-input').click();
  else if (kind === 'document') $('#document-input').click();
});
$('#image-input')?.addEventListener('change', (event) => {
  addAttachments(event.target.files, 'image');
  event.target.value = '';
});
$('#document-input').addEventListener('change', (event) => {
  addAttachments(event.target.files, 'document');
  event.target.value = '';
});
$('#attachment-list').addEventListener('click', (event) => {
  const pinButton = event.target.closest('[data-pin-skill-id]');
  if (pinButton) {
    const turnSkill = state.attachments.find(
      attachment => attachment.type === 'skill' && attachment.id === pinButton.dataset.pinSkillId,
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
      toast(error.message || '无法设为本对话常驻技能。', 'error');
    }
    return;
  }
  const button = event.target.closest('[data-attachment-id]');
  if (!button) return;
  state.attachments = state.attachments.filter((attachment) => attachment.id !== button.dataset.attachmentId);
  renderAttachments();
  updateComposer();
  input.focus();
});
document.addEventListener('click', (event) => {
  if (!event.target.closest('.context-control')) setContextPanel(false);
}, true);
$('#composer').addEventListener('dragover', (event) => {
  if (!event.dataTransfer?.types.includes('Files')) return;
  event.preventDefault();
  if (!event.currentTarget.classList.contains('is-dragging') && !state.isSubmitting && !state.generatingId)
    readingCompanion.receive(state.conversation?.id);
  $('#composer').classList.add('is-dragging');
});
$('#composer').addEventListener('dragleave', (event) => {
  if (!event.currentTarget.contains(event.relatedTarget)) $('#composer').classList.remove('is-dragging');
});
$('#composer').addEventListener('drop', (event) => {
  if (!event.dataTransfer?.files.length) return;
  event.preventDefault();
  $('#composer').classList.remove('is-dragging');
  void addAttachments(event.dataTransfer.files);
});
$('#new-chat').addEventListener('click', () => {
  if (!historyMutationBusy) void newConversation().catch(error => toast(error.message || '新建对话失败。', 'error'));
});
previousChatWrap?.addEventListener('pointerenter', () => {
  if (previousConversationSwitch && !previousChatWrap.hidden) previousChatTip.hidden = false;
});
previousChatBtn?.addEventListener('focus', () => {
  if (previousConversationSwitch && !previousChatWrap.hidden) previousChatTip.hidden = false;
});
previousChatWrap?.addEventListener('pointerleave', () => { previousChatTip.hidden = true; });
previousChatBtn?.addEventListener('blur', () => { previousChatTip.hidden = true; });
previousChatBtn?.addEventListener('click', () => {
  previousChatTip.hidden = true;
  const target = previousConversationSwitch;
  if (!target?.id || !target.hasMessages || target.id === state.conversation?.id || historyMutationBusy) return;
  void selectConversation(target.id).catch(error => toast(error.message || '切换对话失败。', 'error'));
});
$('#setup-required').addEventListener('click', async (event) => {
  if (!event.target.closest('button')) return;
  const setup = $('#setup-required');
  if (setup.dataset.storageAction !== 'reauthorize') {
    chrome.runtime.openOptionsPage();
    return;
  }
  const button = event.target.closest('button');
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
$('#context-meter-button').addEventListener('click', (event) => {
  event.stopPropagation();
  setContextPanel($('#context-popover').hidden);
});
$('#context-usage-scope').addEventListener('change', event => {
  state.contextUsageScope = event.target.value === 'request' ? 'request' : 'preview';
  renderContextUsage();
});
$('#save-conversation').addEventListener('click', async () => {
  if (historyMutationBusy) { toast('正在整理历史对话，请稍后保存。'); return; }
  const conversation = state.conversation;
  try {
    const result = await saveConversationManually({ conversation, saver: conversationSaver,
      getDirectoryInfo, promote: promoteTemporaryConversation, signal: startupController.signal });
    if (!result || startupController.signal.aborted) return;
    if (result.status === 'needs-permission') {
      if (state.conversation !== conversation) return;
      if (result.configured) {
        renderLocalPrompt();
        toast('本地文件夹权限已失效，请先点击上方的“恢复权限”。', 'error');
      } else {
        toast('请先在设置中授权本地文件夹。');
        chrome.runtime.openOptionsPage();
      }
      return;
    }
    if (state.conversation === conversation) renderConversation();
    toast(result.saved.syncStatus === 'pending' ? '对话已保存到浏览器，等待同步到本地文件夹。' : '对话已保存到本地文件夹。');
    await refreshHistory();
  } catch (error) {
    if (!startupController.signal.aborted) toast(error.message || '本地保存失败，请检查文件夹权限。', 'error');
  }
});
$('#page-locate')?.addEventListener('click', openSourcePage);
$('#page-locate')?.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    openSourcePage();
  }
});
$('#chat-effort').addEventListener('change', (event) => {
  const model = activeChatProfile();
  if (model?.supportsReasoning && !event.target.disabled) rememberConversationModel(model, event.target.value);
});

$('#theme-toggle')?.addEventListener('click', toggleTheme);

$('#model-trigger')?.addEventListener('click', (event) => {
  event.stopPropagation();
  toggleModelDropdown();
});

$('#model-dropdown')?.addEventListener('click', (event) => {
  event.stopPropagation();
  if ($('#model-trigger').disabled) return;
  const modelItem = event.target.closest('[data-model-id]');
  if (modelItem) {
    const modelId = modelItem.dataset.modelId;
    const selected = selectModelOption(state.config, modelId);
    if (!selected) return;
    if (selected.id !== state.selectedModelId) rememberConversationModel(selected);
    toggleModelDropdown(false);
    return;
  }

  const effortPill = event.target.closest('[data-effort]');
  if (effortPill) {
    const model = activeChatProfile();
    if (model?.supportsReasoning) rememberConversationModel(model, effortPill.dataset.effort);
    toggleModelDropdown(false);
    return;
  }

  const settingsBtn = event.target.closest('#dropdown-open-settings');
  if (settingsBtn) {
    toggleModelDropdown(false);
    chrome.runtime.openOptionsPage();
  }
});

document.addEventListener('click', (event) => {
  if (!event.target.closest('#model-switcher')) {
    toggleModelDropdown(false);
  }
}, { capture: true });

$('#welcome')?.addEventListener('click', async (event) => {
  const chip = event.target.closest('.welcome-chip');
  if (!chip) return;
  event.preventDefault();
  event.stopPropagation();
  if (chip.dataset.action === 'summarize-page') {
    await summarizePage();
    return;
  }
  if (chip.dataset.action === 'focus-input') {
    input.focus();
    input.scrollIntoView({ block: 'nearest' });
    $('#composer').classList.add('is-attention');
    setTimeout(() => $('#composer').classList.remove('is-attention'), 900);
    return;
  }
  const topic = chip.dataset.topicId
    ? welcomePromptsFor(state.activePageSignal || {}, { topics: welcomeTopics }).topics.find(item => item.id === chip.dataset.topicId)
    : null;
  const prompt = topic?.prompt || chip.dataset.prompt;
  if (prompt) {
    pastedText.setValue(prompt);
    state.draft = prompt;
    state.draftSource = normalizeDraftSource(topic?.draftSource);
    state.rewoundCommand = null;
    if (state.draftSource) {
      agentSlot?.setMode(false);
      clearPageSelection();
    }
    state.directModelRequest = '';
    resizeInput();
    updateComposer();
    input.focus();
  }
});

$('#welcome-topics-settings')?.addEventListener('click', () => {
  if (!chrome.runtime?.getURL || !chrome.tabs?.create) return;
  void awaitWithTimeout(chrome.tabs.create({ url: `${chrome.runtime.getURL('src/options/index.html')}#topics-section` }),
    { timeoutMs: 3000, message: '打开话题设置超时。' }).catch(() => toast('无法打开话题设置，可从历史侧栏进入设置。', 'error'));
});

$('#queue-recall')?.addEventListener('click', recallQueueItem);


const composerPageToggle = $('#composer-page-toggle');
const composerPagePill = $('#composer-page-pill');
if (composerPageToggle) {
  composerPageToggle.addEventListener('change', () => {
    setPageMode(composerPageToggle.checked);
  });
}
$('#composer-page-choice')?.addEventListener('click', event => {
  const action = event.target.closest('[data-page-choice]')?.dataset.pageChoice;
  if (action === 'page' || action === 'plain') void pageQuestionChoice.choose(action === 'page');
});
// Global outside-click and ESC listeners for sources popover (auto-close)
document.addEventListener('click', (event) => {
  if (event.target.closest('.message-sources')) return;
  const openSources = document.querySelectorAll('.message-sources.is-open');
  for (const wrap of openSources) {
    const popover = wrap.querySelector('.sources-popover');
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
      const popover = wrap.querySelector('.sources-popover');
      const toggle = wrap.querySelector('[data-action="toggle-sources"]');
      if (popover) popover.hidden = true;
      if (toggle) toggle.setAttribute('aria-expanded', 'false');
      wrap.classList.remove('is-open');
    }
  }
});

$('#page-refresh')?.addEventListener('click', switchToActivePage);
$('#locate-selection')?.addEventListener('click', () => { void pageSelectionLocator.locate(activeWebSelection()); });
$('#clear-selection').addEventListener('click', () => clearWebSelection());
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

$('#open-settings').addEventListener('click', () => {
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
$('#open-history').addEventListener('click', async () => {
  setHistoryOpen(true);
  try {
    await refreshHistory();
    historySidebar.restoreUndo(await getLatestConversationDeletion());
  } catch (error) { toast(error.message || '读取历史失败，请重试。', 'error'); }
});
$('#close-history').addEventListener('click', () => historyLayout.setOpen(false));
$('#drawer-backdrop').addEventListener('click', () => historyLayout.setOpen(false));

const historySearchInput = $('#history-search-input');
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
historyDrawer.addEventListener('keydown', (event) => {
  if (event.key !== 'Tab' || historyLayout.isDocked()) return;
  const focusable = [...historyDrawer.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled)')]
    .filter(node => !node.hidden && node.getClientRects().length);
  const first = focusable[0];
  const last = focusable.at(-1);
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
});
$('#scroll-latest button').addEventListener('click', () => scrollToLatest(true));
// Disclosure transitions and composer resizing change the remaining distance without a scroll event.
const latestLayoutObserver = new ResizeObserver(updateLatestVisibility);
latestLayoutObserver.observe(messagesElement, { box: 'border-box' });
latestLayoutObserver.observe(conversationView);

conversationView.addEventListener('scroll', () => {
  const restoringUntil = Number(conversationView.dataset.scrollRestoringUntil || 0);
  const restoringTarget = Number(conversationView.dataset.scrollRestoringTarget);
  if (Date.now() < restoringUntil && Number.isFinite(restoringTarget)
    && Math.abs(conversationView.scrollTop - restoringTarget) <= 2) return;
  delete conversationView.dataset.scrollRestoringUntil;
  delete conversationView.dataset.scrollRestoringTarget;
  const snap = messageWindow.current();
  const distanceToBottom = conversationView.scrollHeight - conversationView.scrollTop - conversationView.clientHeight;
  const atBottom = !snap.hasNewer && distanceToBottom < 65;
  state.followToPage = atBottom;
  updateLatestVisibility();
  if (!windowLoadBusy && Date.now() >= windowLoadCooldownUntil && state.conversation?.messages?.length) {
    if (snap.hasOlder && conversationView.scrollTop <= 120) scheduleWindowLoad('older');
    else if (snap.hasNewer && distanceToBottom <= 120) scheduleWindowLoad('newer');
  }
});

for (const bar of [messagesWindowTop, messagesWindowBottom]) {
  bar?.addEventListener('click', (event) => {
    const action = event.target.closest('[data-window-action]')?.dataset.windowAction;
    if (action === 'load-older') applyWindowLoad('older');
    else if (action === 'load-newer') applyWindowLoad('newer');
    else if (action === 'jump-latest') scrollToLatest(true);
  });
}

conversationView.addEventListener('wheel', (event) => {
  delete conversationView.dataset.scrollRestoringUntil;
  delete conversationView.dataset.scrollRestoringTarget;
  if (event.deltaY < 0 && conversationView.scrollHeight > conversationView.clientHeight + 1) state.followToPage = false;
  updateLatestVisibility();
}, { passive: true });
conversationView.addEventListener('touchmove', () => {
  delete conversationView.dataset.scrollRestoringUntil;
  delete conversationView.dataset.scrollRestoringTarget;
  state.followToPage = false;
}, { passive: true });
conversationView.addEventListener('pointerdown', (event) => {
  delete conversationView.dataset.scrollRestoringUntil;
  delete conversationView.dataset.scrollRestoringTarget;
  const rect = conversationView.getBoundingClientRect?.();
  if (rect && event.clientX >= rect.left + conversationView.clientWidth) {
    state.followToPage = false;
  }
}, { passive: true });
conversationView.addEventListener('keydown', (event) => {
  if (['PageUp', 'ArrowUp', 'Home'].includes(event.key)) {
    delete conversationView.dataset.scrollRestoringUntil;
    delete conversationView.dataset.scrollRestoringTarget;
    state.followToPage = false;
  }
});

messagesElement.addEventListener('click', async (event) => {
  const tryNextChip = event.target.closest('.try-next-chip');
  if (tryNextChip && tryNextChip.dataset.suggestion) {
    event.preventDefault();
    if (!nextExplorationEnabled) return;
    if (historyMutationBusy) { toast('正在整理历史对话，请稍后重试。'); return; }
    if (agentSlot?.isBusy()) return;
    const sourceArticle = tryNextChip.closest('[data-message-id]');
    const sourceAssistant = find(state.conversation?.messages, (message) => message.id === sourceArticle?.dataset.messageId);
    if (!sourceAssistant || state.conversation?.messages.at(-1) !== sourceAssistant) return;
    const sourceIndex = state.conversation?.messages?.indexOf(sourceAssistant) ?? -1;
    const sourceQuestion = sourceIndex > 0 ? state.conversation.messages[sourceIndex - 1] : null;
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
  const button = event.target.closest('[data-action]');
  const agentButton = event.target.closest('[data-agent-action]');
  if (agentButton) {
    const action = agentButton.dataset.agentAction;
    if (historyMutationBusy && action !== 'stop') { toast('正在整理历史对话，请稍后继续任务。'); return; }
    const taskId = agentButton.closest('[data-agent-task]')?.dataset.agentTask;
    if (!taskId || taskId !== agentSlot.getTask()?.id) {
      toast('这不是当前浏览器任务，请使用当前任务的操作按钮。');
      return;
    }
    if (action === 'resume') await agentSlot.resume();
    if (action === 'stop') await agentSlot.stop('user');
    return;
  }
  if (!button) return;
  const messageElement = button.closest('[data-message-id]');
  if (!messageElement) return;
  const id = messageElement.dataset.messageId;
  const message = find(state.conversation?.messages, (item) => item.id === id);
  if (!message) return;
  if (button.dataset.action === 'locate-message-web-selection') {
    const webSelection = message.selection?.source === 'conversation' ? message.selection.webpageSelection : message.selection;
    if (webSelection?.text) void pageSelectionLocator.locate(webSelection, { historical: true });
    return;
  }
  if (button.dataset.action === 'locate-message-quote') {
    const targetId = message.selection?.source === 'conversation' ? message.selection.messageId : '';
    let jumped = false;
    let targetElement = targetId ? messagesElement.querySelector(`[data-message-id="${CSS.escape(targetId)}"]`) : null;
    if (!targetElement && targetId) {
      jumped = ensureMessageVisible(targetId).jumped;
      targetElement = messagesElement.querySelector(`[data-message-id="${CSS.escape(targetId)}"]`);
    }
    if (!targetElement) {
      toast('原引用回答已不在当前对话中。');
      return;
    }
    state.followToPage = false;
    updateLatestVisibility();
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    targetElement.scrollIntoView({ behavior: jumped || reduced ? 'auto' : 'smooth', block: 'center' });
    targetElement.classList.remove('is-locate-flash');
    void targetElement.offsetWidth;
    targetElement.classList.add('is-locate-flash');
    clearTimeout(targetElement._locateFlashTimer);
    targetElement._locateFlashTimer = setTimeout(() => targetElement.classList.remove('is-locate-flash'), 1450);
    return;
  }
  if (button.dataset.action === 'copy-code') {
    await copyCodeBlock(button, { writeText: text => navigator.clipboard.writeText(text), notify: toast });
    return;
  }
  if (['toggle-mermaid-source', 'copy-mermaid-source', 'expand-mermaid'].includes(button.dataset.action)) {
    await handleMermaidAction(button, { writeText: text => navigator.clipboard.writeText(text), notify: toast });
    return;
  }
  if (isSvgAction(button.dataset.action)) {
    await handleSvgAction(button, { writeText: text => navigator.clipboard.writeText(text), notify: toast });
    return;
  }
  if (['toggle-chart-source', 'copy-chart-source', 'expand-chart'].includes(button.dataset.action)) {
    await handleChartAction(button, { writeText: text => navigator.clipboard.writeText(text), notify: toast });
    return;
  }
  if (button.dataset.action === 'expand-table') {
    openTablePreview(button, { writeText: text => navigator.clipboard.writeText(text), notify: toast });
    return;
  }
  if (button.dataset.action === 'reference-image') {
    const image = message.role === 'assistant' && message.attachments?.find(item => item.id === button.dataset.imageId
      && item.type === 'image' && (item.generated || item.videoFrame));
    if (image) activateImageDraft({ id: makeId(), type: 'image', name: `参考图 · ${image.name || '对话图片'}`, dataUrl: image.dataUrl,
      width: image.width, height: image.height, source: 'conversation-image' });
    return;
  }
  if (button.dataset.action === 'handoff-image-command') {
    const prompt = button.closest('.image-command-handoff')?.dataset?.imagePrompt || '';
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
    try { await exportConversationDiagnostics(state.conversation.id, id); }
    finally { button.disabled = false; }
    return;
  }
  if (button.dataset.action === 'restart-agent') {
    await agentTaskRestart.restart(id);
    return;
  }
  if (button.dataset.action === 'toggle-error') {
    const keyboardFocus = event.detail === 0 && document.activeElement === button;
    message.errorExpanded = !message.errorExpanded;
    state.followToPage = false;
    updateStreamingMessage(message.id);
    if (keyboardFocus) messagesElement.querySelector(`[data-message-id="${CSS.escape(message.id)}"] [data-action="toggle-error"]`)?.focus({ preventScroll: true });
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
      if (isCurrent()) toast(error?.name === 'TimeoutError' ? error.message : '复制失败，请手动选择文字。', 'error');
      return;
    }
    if (!isCurrent()) return;
    showCopied(button);
    toast('提问内容已复制');
    return;
  }
  if (button.dataset.action === 'rewind') {
    const conversation = state.conversation;
    try {
      const result = await messageRewind.rewind(id);
      if (!result.ok) { if (result.message) toast(result.message); return; }
      if (result.current) toast('已回退到该提问，附件已恢复，可重新编辑');
    } catch (error) {
      if (state.conversation === conversation) toast(error.message || '草稿已恢复，但回退保存失败，请保留当前侧栏并重试保存。', 'error');
    }
    return;
  }
  if (button.dataset.action === 'toggle-sources') {
    const wrap = button.closest('.message-sources');
    const popover = wrap?.querySelector('.sources-popover');
    if (popover) {
      const isHidden = popover.hidden;
      popover.hidden = !isHidden;
      button.setAttribute('aria-expanded', String(isHidden));
      wrap.classList.toggle('is-open', isHidden);
    }
    return;
  }
  if (button.dataset.action === 'copy') {
    messageCopy.open({ button, message: presentVideoNotesMessage(message, state.conversation?.messages, { includeScope: true }), conversationId: state.conversation?.id });
    return;
  } else if (button.dataset.action.startsWith('video-frame-')) {
    await videoFrameActions.activate(id, button.dataset.action.slice('video-frame-'.length));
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
  if (area === 'local' && changes.theme) {
    applyTheme(changes.theme.newValue || 'light');
  }
  if (area === 'local' && changes.interfacePreferences) {
    applyAppearance(document, changes.interfacePreferences.newValue);
  }
  if (area === 'local' && changes[WELCOME_TOPICS_KEY]) {
    welcomeTopicsChanged = true;
    try { welcomeTopics = decodeWelcomeTopics(changes[WELCOME_TOPICS_KEY].newValue); renderWelcomePrompts(); } catch {}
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
          if (sync) { Object.assign(state.conversation, sync); renderStorageBadge(); }
          return refreshHistory();
        });
      }
    }).catch(() => {});
  }
  if (area === 'local' && changes.accountSession) {
    state.accountSession = changes.accountSession.newValue || null;
    renderAccountStatus();
  }
  if (area === 'local' && changes.providerConfig) {
    configRevision++;
    state.config = normalizeProviderConfig(changes.providerConfig.newValue);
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
    const nextSelection = changes.pageSelection.newValue;
    if (!nextSelection) {
      setPageSelection(null);
    } else if (!selectionClearing && activeTabResolved && pageSelectionBelongsToTab(nextSelection, state.activePageSignal)) {
      if (state.suppressedWebSelection && nextSelection.selectedAt
        && nextSelection.selectedAt !== state.suppressedWebSelection.selectedAt) {
        state.suppressedWebSelection = null;
      }
      setPageSelection(nextSelection);
    }
  }
  if (area === 'session' && Object.prototype.hasOwnProperty.call(changes, PAGE_SELECTION_ACTION_KEY)) {
    selectionExplainAction.receive(changes[PAGE_SELECTION_ACTION_KEY].newValue);
  }
  if (area === 'session' && Object.prototype.hasOwnProperty.call(changes, 'pageFigurePick')) {
    if (changes.pageFigurePick.newValue) {
      const pick = changes.pageFigurePick.newValue;
      chrome.storage.session.remove('pageFigurePick').catch(() => {});
      captureFigurePick(pick);
    }
  }
});
const startupController = new AbortController();
window.addEventListener('pagehide', () => {
  latestLayoutObserver.disconnect();
  if (typeof messagesElement !== 'undefined') disposeChartsIn(messagesElement);
  disposeNextExploration();
  conversationMotion.dispose();
  sendMotion.dispose();
  readingCompanion.dispose();
  clearTimeout(contextUsageRefreshTimer);
  if (typeof welcomeView !== 'undefined') welcomeView.dispose();
  selectionExplainAction.dispose();
  contextUsageTracker.dispose();
  composerAddMenu?.dispose();
  if (typeof slashCommands !== 'undefined') slashCommands.dispose();
  if (typeof tabMention !== 'undefined') tabMention.dispose();
  if (typeof multiTabCompare !== 'undefined') multiTabCompare.dispose();
  if (typeof fundModeUi !== 'undefined') fundModeUi.dispose();
  videoNotesEntry?.dispose();
  videoFrameActions.dispose();
  videoTimestampNavigation?.dispose();
  if (typeof pageCitationNavigator !== 'undefined') pageCitationNavigator.dispose();
  skillLibraryView.dispose();
  skillLibrary.dispose();
  if (typeof articleSelectionMenu !== 'undefined') articleSelectionMenu.dispose();
  if (typeof articleQuoteView !== 'undefined') articleQuoteView.dispose();
  if (typeof selectionChats !== 'undefined') {
    selectionChatsDisposed = true;
    selectionChatSessions?.dispose();
    for (const chat of [...selectionChats]) chat.close({ restoreFocus: false });
  }
  imagePreview.dispose();
  textPreview.dispose();
  pastedText.dispose();
  if (typeof sourceIcons !== 'undefined') sourceIcons.dispose();
  conversationExportMenu.dispose();
  diagnosticExporter.dispose();
  removeRuntimeDiagnostics();
  void flushDiagnostics();
  enhancePageReading.dispose();
  networkReadingClient.dispose();
  if (typeof historyNavigation !== 'undefined') historyNavigation.dispose();
  if (typeof historyLayout !== 'undefined') historyLayout.dispose();
  if (typeof onboardingCard !== 'undefined') onboardingCard?.dispose();
  if (typeof accountLoginModal !== 'undefined') accountLoginModal?.dispose();
  if (typeof historySidebar !== 'undefined') historySidebar?.dispose();
  if (typeof conversationOrganization !== 'undefined') conversationOrganization.dispose();
  if (typeof messageCopy !== 'undefined') messageCopy.dispose();
  if (typeof conversationExport !== 'undefined') conversationExport.dispose();
  if (typeof visualPreparation !== 'undefined') visualPreparation.cancel();
  if (typeof cancelPendingWindowLoad === 'function') cancelPendingWindowLoad();
  startupController.abort();
  application.dispose({ preserveBackground: true });
  void composition.dispose();
  clearInterval(state.selectionPoll);
  replyClock.stop();
  conversationSaver.flush();
  if (typeof turnNavigator !== 'undefined') turnNavigator.dispose();
});

async function initialize() {
  const deadline = Date.now() + 30000;
  const waitStartup = (pending, label) => awaitWithTimeout(pending, {
    signal: startupController.signal, timeoutMs: Math.max(1, deadline - Date.now()), message: `${label}超时，请重新打开侧栏。`,
  });
  const clearBootRestoring = (markRestored = false) => {
    const classes = typeof document !== 'undefined' ? document.documentElement?.classList : null;
    if (classes?.contains?.('boot-restoring')) {
      classes.remove('boot-restoring');
      if (markRestored) classes.add('boot-restored');
    }
  };
  try {
    if (!globalThis.chrome?.storage?.session) {
      clearBootRestoring(false);
      state.ready = true;
      renderWelcomePrompts();
      renderConversation();
      return;
    }
    // Keep the preference separate from availability; unreadable tabs cannot reset it.
    state.pageContextPreference = true;
    state.disablePageContext = true;
    if (composerPageToggle) composerPageToggle.checked = false;
    await waitStartup(initializeConversationSync({ pruneImages: false }), '初始化会话同步');
    if (typeof application?.syncBackgroundRuns === 'function') {
      await waitStartup(application.syncBackgroundRuns().catch(() => null), '同步后台任务');
    }
    const revision = configRevision;
    const [session, storageInfo, config, accountSession, temporary] = await Promise.all([
      waitStartup(chrome.storage.session.get(['pageSelection', PAGE_SELECTION_ACTION_KEY]), '读取选区'),
      waitStartup(getDirectoryInfo(), '读取文件夹状态'),
      waitStartup(getProviderConfig(), '读取模型配置'),
      typeof getAccountSession === 'function'
        ? waitStartup(getAccountSession(), '读取账号状态')
        : Promise.resolve(null),
      waitStartup(loadTemporaryConversation(), '读取临时会话'),
    ]);
    state.storageInfo = storageInfo;
    if (state.storageInfo.granted) await waitStartup(migrateLegacyConversations(), '兼容旧会话');
    if (revision === configRevision) state.config = config;
    if (typeof getAccountSession === 'function' && revision === configRevision) {
      state.accountSession = accountSession;
    }
    if (typeof renderAccountStatus === 'function') renderAccountStatus();
    const themePromise = initTheme(startupController.signal);
    themePromise.catch(() => {});
    let savedPreference = null;
    if (chrome.storage?.local) {
      try {
        savedPreference = await awaitWithTimeout(
          chrome.storage.local.get(LAST_ACTIVE_CONVERSATION_KEY),
          { signal: startupController.signal, timeoutMs: 2000 },
        );
      } catch (error) {
        if (startupController.signal.aborted) throw error;
      }
    }
    const pref = preferredStartupConversationId(savedPreference);
    let initialConversation = null;
    if (pref.hasPreference) {
      if (pref.conversationId) {
        if (temporary?.id === pref.conversationId) {
          initialConversation = temporary;
        } else {
          try {
            initialConversation = await waitStartup(loadConversation(pref.conversationId), '恢复上次会话');
          } catch (error) {
            if (startupController.signal.aborted) throw error;
          }
        }
      } else if (temporary?.messages?.length) {
        initialConversation = temporary;
      }
    } else if (temporary) {
      initialConversation = temporary;
    } else {
      const conversations = await waitStartup(listSavedConversations(), '读取会话目录');
      state.conversations = conversations;
      const decision = startupConversationTarget(savedPreference, conversations);
      if (decision.conversationId) {
        initialConversation = await waitStartup(loadConversation(decision.conversationId), '恢复会话');
      }
    }
    showConversation(initialConversation);
    const restoredBg = typeof application?.reconcileBackgroundRun === 'function'
      ? application.reconcileBackgroundRun(state.conversation) : null;
    if (state.conversation?.messages?.some((message) => message.status === 'streaming' && message.id !== restoredBg?.ref?.assistantId)) {
      state.conversation.messages.forEach((message) => {
        if (message.id !== restoredBg?.ref?.assistantId) settleInterruptedReply(message, { aborted: true });
      });
      await waitStartup(saveCurrent(), '保存恢复后的会话');
    }
    application.reconcileIllustrations(state.conversation);
    await themePromise;
    clearBootRestoring(true);
    state.ready = true;
    selectionExplainActionReady = true;
    renderWelcomePrompts();
    renderConversation({ scroll: Boolean(state.conversation?.messages?.length) });
    selectionExplainAction.receive(session?.[PAGE_SELECTION_ACTION_KEY]);
    selectionExplainAction.retry();
    startSelectionSync();
    watchSelectionInteractions();
    await waitStartup(refreshHistory(), '刷新会话目录');
    if (state.conversation?.messages) {
      const normalized = normalizeDuplicateRetryTurns(state.conversation.messages);
      if (normalized.length !== state.conversation.messages.length) { state.conversation.messages = normalized; scheduleSave(); }
    }
    await waitStartup(agentSlot.restore(), '恢复浏览器任务');
    if (state.storageInfo?.granted && !startupController.signal.aborted && typeof pruneUnusedImages === 'function') {
      void pruneUnusedImages().catch(() => {});
    }
    const normalizedCfg = normalizeProviderConfig(state.config);
    const isAccountMode = state.accountSession?.mode === 'account';
    if (state.storageInfo.configured && !state.storageInfo.granted) {
      toast('本地文件夹权限已失效，请点击上方“恢复权限”。');
    } else if (isAccountMode) {
      if (state.accountSession?.status && state.accountSession.status !== 'active') {
        toast('账号登录状态已失效，请在设置页重新登录。');
      } else if (!normalizedCfg?.models?.length) {
        toast('当前账号暂无可用模型，请联系管理员分配。');
      }
    } else if (!normalizedCfg?.models?.length) {
      toast('请先配置并启用一个模型。');
    }
    if (isAccountMode && state.accountSession?.status === 'active') {
      void (async () => {
        const timerController = new AbortController();
        const timerId = setTimeout(() => timerController.abort(), 5000);
        const onStartupAbort = () => timerController.abort();
        startupController.signal.addEventListener('abort', onStartupAbort, { once: true });
        try {
          const syncResult = await syncAccountProfile({ signal: timerController.signal });
          if (startupController.signal.aborted) return;
          if (syncResult?.session) {
            state.accountSession = syncResult.session;
            renderAccountStatus();
          }
        } catch {
          // Offline or timeout preserves locally cached account profile.
        } finally {
          clearTimeout(timerId);
          startupController.signal.removeEventListener('abort', onStartupAbort);
        }
      })();
    }
  } catch (error) {
    if (startupController.signal.aborted) return;
    clearBootRestoring(false);
    toast(`初始化失败：${error.message}`, 'error');
    input.placeholder = '本地存储不可用，请检查扩展权限';
  }
}

function startSelectionSync() {
  clearInterval(state.selectionPoll);
  const refreshTabSelection = async (tab) => {
    const generation = ++selectionSyncGeneration;
    if (!tab?.id || !/^https?:/i.test(tab.url || '')) {
      setPageSelection(null);
      return;
    }
    try {
      const result = await chrome.runtime.sendMessage({
        type: 'GET_PAGE_SELECTION',
        tabId: tab.id,
        expectedUrl: tab.url,
      });
      if (generation !== selectionSyncGeneration) return;
      if (state.activePageSignal?.tabId !== tab.id || state.activePageSignal?.url !== tab.url) return;
      if (result?.error === 'PAGE_CHANGED') {
        setPageSelection(null);
        return;
      }
      const selection = result?.selection || null;
      if (!selection || !pageSelectionBelongsToTab(selection, tab)) {
        setPageSelection(null);
        return;
      }
      setPageSelection(selection);
    } catch {
      // A transient worker restart is not proof that the selection is gone.
      // Keep the last good selection if it still belongs to the active tab.
    }
  };
  const syncCurrentTab = async () => {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      syncActivePageSignal(tab);
      updatePageToolbar();
      await refreshTabSelection(tab);
    } catch {}
  };
  chrome.tabs?.onActivated?.addListener(() => { void syncCurrentTab(); });
  chrome.tabs?.onUpdated?.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.status === 'loading') {
      pageReadState.invalidate(tabId);
      if (tabId === state.activePageSignal?.tabId) {
        pageQuestionChoice.clear();
        if (state.pageSelection && state.pageSelection.source !== 'conversation') {
          setPageSelection(null);
        }
      }
    }
    if (tabId === state.activePageSignal?.tabId && (changeInfo.url || changeInfo.status === 'loading')) visualPreparation.cancel();
    if (tab?.active && (changeInfo.url || changeInfo.title || changeInfo.favIconUrl || changeInfo.status === 'complete')) {
      syncActivePageSignal(tab);
      updatePageToolbar();
      if (changeInfo.url || changeInfo.status === 'complete') {
        void refreshTabSelection(tab);
      }
    }
  });
  window.addEventListener('focus', () => { void syncCurrentTab(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void syncCurrentTab();
  });
  void syncCurrentTab();

  state.selectionPoll = setInterval(async () => {
    if (document.visibilityState !== 'visible') return;
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      syncActivePageSignal(tab);
      updatePageToolbar();
      await refreshTabSelection(tab);
    } catch {
      // A transient worker restart is not proof that the selection is gone.
      // Keep the last good selection; the next user interaction retries.
    }
  }, 700);
}

function watchSelectionInteractions() {
  const resync = () => setTimeout(async () => {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id || !/^https?:/i.test(tab.url || '')) {
        setPageSelection(null);
        return;
      }
      const result = await chrome.runtime.sendMessage({ type: 'GET_PAGE_SELECTION', tabId: tab.id });
      setPageSelection(result?.selection || null);
    } catch {
      // Keep the last good capture if the tab is mid-navigation.
    }
  }, 140);
  document.addEventListener('pointerdown', (event) => {
    if (!event.target.closest('#composer') && !event.target.closest('#model-switcher')) resync();
  }, true);
  window.addEventListener('focus', resync, true);
}

if (chrome.storage?.local) {
  void loadWelcomeTopics(chrome.storage.local, startupController.signal).then(topics => {
    if (startupController.signal.aborted || welcomeTopicsChanged) return;
    welcomeTopics = topics;
    renderWelcomePrompts();
  }).catch(() => {});
}
initialize();
