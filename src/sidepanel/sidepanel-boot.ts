import type { Conversation, Message, ProviderConfig } from '../types/domain.ts';
import type { AccountSession, syncAccountProfile as syncProfile } from '../utils/account-auth.ts';
import type { listSavedConversations as listHistory } from '../utils/conversation-store.ts';
import type { WelcomeTopic } from './features/welcome/topic-preferences.ts';

import { awaitWithTimeout } from '../utils/abortable.ts';
import { PAGE_SELECTION_ACTION_KEY } from '../utils/selection.ts';
import { applyAppearance } from '../ui/appearance-control.ts';
import { LAST_ACTIVE_CONVERSATION_KEY, preferredStartupConversationId, startupConversationTarget } from './features/history/history-navigation.ts';
import { loadWelcomeTopics } from './features/welcome/topic-preferences.ts';

type Awaitable<Value> = Value | PromiseLike<Value>;
type ReadArea = { get(keys: string | string[]): Awaitable<Record<string, unknown>> };
type BootStorage = { local?: ReadArea; session?: ReadArea };
type BootDocument = Pick<Document, 'documentElement' | 'defaultView'>;
type HistoryEntry = Awaited<ReturnType<typeof listHistory>>[number];
type BootDirectory = { configured?: boolean; granted?: boolean };
type SyncedAccount = Awaited<ReturnType<typeof syncProfile>>['session'];

interface BootState {
  welcomeTopics: readonly WelcomeTopic[];
  welcomeTopicsChanged: boolean;
  ready: boolean;
  pageContextPreference: boolean;
  disablePageContext: boolean;
  storageInfo: BootDirectory | null;
  config: ProviderConfig | null;
  accountSession: AccountSession | null;
  conversation: Conversation | null;
  conversations: HistoryEntry[];
}

interface BootOptions {
  state: BootState;
  document?: BootDocument;
  storage?: BootStorage;
  signal: AbortSignal;
  composerPageToggle?: Pick<HTMLInputElement, 'checked'> | null;
  input: Pick<HTMLInputElement, 'placeholder'>;
  getConfigRevision: () => number;
  markSelectionReady(): void;
  initializeConversationSync(options: { pruneImages: boolean }): unknown;
  getDirectoryInfo(): Awaitable<BootDirectory>;
  getProviderConfig(): Awaitable<ProviderConfig | null>;
  getAccountSession?(): Awaitable<AccountSession | null>;
  migrateLegacyConversations(): unknown;
  renderAccountStatus?(): void;
  applyTheme(theme: unknown): void;
  loadTemporaryConversation(): Awaitable<Conversation | null>;
  loadConversation(id: string): Awaitable<Conversation | null>;
  listSavedConversations(): Awaitable<HistoryEntry[]>;
  showConversation(conversation: Conversation | null): unknown;
  settleInterruptedReply(message: Message, options: { aborted: boolean }): unknown;
  saveCurrent(): unknown;
  renderWelcomePrompts(): unknown;
  renderConversation(options?: { scroll: boolean }): unknown;
  selectionExplainAction: { receive(value: unknown): unknown; retry(): unknown };
  startSelectionSync(): unknown;
  watchSelectionInteractions(): unknown;
  refreshHistory(): unknown;
  normalizeDuplicateRetryTurns(messages: Message[]): Message[];
  scheduleSave(): unknown;
  agentSlot: { restore(): unknown };
  pruneUnusedImages?(): PromiseLike<unknown> & { catch(onRejected: () => unknown): unknown };
  normalizeProviderConfig(config: ProviderConfig | null): Pick<ProviderConfig, 'models'> | null;
  toast(message: string, kind?: string): unknown;
  syncAccountProfile(options: { signal: AbortSignal }): Awaitable<{ session?: SyncedAccount } | null>;
  application: {
    syncBackgroundRuns?(): PromiseLike<unknown> & { catch(onRejected: () => unknown): unknown };
    reconcileBackgroundRun?(conversation: Conversation | null): { ref?: { assistantId?: string } | null } | null;
    reconcileIllustrations(conversation: Conversation | null): unknown;
  };
}

async function initTheme({ storage, document, applyTheme, signal }: Pick<BootOptions, 'storage' | 'document' | 'applyTheme' | 'signal'>) {
  if (!storage?.local) return;
  try {
    const { theme = 'light', interfacePreferences } = await awaitWithTimeout(
      storage.local.get(['theme', 'interfacePreferences']), { signal, timeoutMs: 2000 },
    );
    applyTheme(theme);
    applyAppearance(document!, interfacePreferences);
  } catch (error) {
    if (signal?.aborted) throw error;
    applyTheme('light');
  }
}

export async function initializeSidepanel({
  state, document, storage, signal, composerPageToggle, input, getConfigRevision, markSelectionReady,
  initializeConversationSync, getDirectoryInfo, getProviderConfig, getAccountSession, migrateLegacyConversations,
  renderAccountStatus, applyTheme, loadTemporaryConversation, loadConversation, listSavedConversations,
  showConversation, settleInterruptedReply, saveCurrent, renderWelcomePrompts, renderConversation,
  selectionExplainAction, startSelectionSync, watchSelectionInteractions, refreshHistory, normalizeDuplicateRetryTurns,
  scheduleSave, agentSlot, pruneUnusedImages, normalizeProviderConfig, toast, syncAccountProfile, application,
}: BootOptions): Promise<void> {
  if (storage?.local && !signal.aborted) {
    void loadWelcomeTopics(storage.local, signal).then(topics => {
      if (signal.aborted || state.welcomeTopicsChanged) return;
      state.welcomeTopics = topics;
      if (state.ready) renderWelcomePrompts();
    }).catch(() => {}); // Unavailable preferences leave the default cards usable.
  }
  const deadline = Date.now() + 30000;
  const waitStartup = <Value>(pending: Value, label: string) => awaitWithTimeout(pending, {
    signal: signal, timeoutMs: Math.max(1, deadline - Date.now()), message: `${label}超时，请重新打开侧栏。`,
  });
  const clearBootRestoring = (markRestored = false) => {
    const classes = typeof document !== 'undefined' ? document.documentElement?.classList : null;
    if (classes?.contains?.('boot-restoring')) {
      classes.remove('boot-restoring');
      if (markRestored) classes.add('boot-restored');
    }
  };
  try {
    if (!storage?.session) {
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
    const revision = getConfigRevision();
    const [session, storageInfo, config, accountSession, temporary] = await Promise.all([
      waitStartup(storage.session.get(['pageSelection', PAGE_SELECTION_ACTION_KEY]), '读取选区'),
      waitStartup(getDirectoryInfo(), '读取文件夹状态'),
      waitStartup(getProviderConfig(), '读取模型配置'),
      typeof getAccountSession === 'function'
        ? waitStartup(getAccountSession(), '读取账号状态')
        : Promise.resolve(null),
      waitStartup(loadTemporaryConversation(), '读取临时会话'),
    ]);
    state.storageInfo = storageInfo;
    if (state.storageInfo.granted) await waitStartup(migrateLegacyConversations(), '兼容旧会话');
    if (revision === getConfigRevision()) state.config = config;
    if (typeof getAccountSession === 'function' && revision === getConfigRevision()) {
      state.accountSession = accountSession;
    }
    if (typeof renderAccountStatus === 'function') renderAccountStatus();
    const themePromise = initTheme({ storage, document, applyTheme, signal });
    themePromise.catch(() => {});
    let savedPreference: Parameters<typeof preferredStartupConversationId>[0] = null;
    if (storage?.local) {
      try {
        savedPreference = await awaitWithTimeout(
          storage.local.get(LAST_ACTIVE_CONVERSATION_KEY),
          { signal: signal, timeoutMs: 2000 },
        );
      } catch (error) {
        if (signal.aborted) throw error;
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
            if (signal.aborted) throw error;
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
    markSelectionReady();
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
    if (state.storageInfo?.granted && !signal.aborted && typeof pruneUnusedImages === 'function') {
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
        signal.addEventListener('abort', onStartupAbort, { once: true });
        try {
          const syncResult = await syncAccountProfile({ signal: timerController.signal });
          if (signal.aborted) return;
          if (syncResult?.session) {
            state.accountSession = syncResult.session as AccountSession;
            renderAccountStatus!();
          }
        } catch {
          // Offline or timeout preserves locally cached account profile.
        } finally {
          clearTimeout(timerId);
          signal.removeEventListener('abort', onStartupAbort);
        }
      })();
    }
  } catch (error) {
    if (signal.aborted) return;
    clearBootRestoring(false);
    toast(`初始化失败：${(error as Error).message}`, 'error');
    input.placeholder = '本地存储不可用，请检查扩展权限';
  }
}

type Disposable = { dispose(): unknown };
type TeardownTimer = ReturnType<typeof setTimeout>;
export interface SidepanelTeardown {
  latestLayoutObserver: { disconnect(): unknown };
  messagesElement?: Element | DocumentFragment | null;
  disposeChartsIn(root: Element | DocumentFragment | null): unknown;
  disposeNextExploration(): unknown;
  conversationMotion: Disposable;
  sendMotion: Disposable;
  pressGlow?: Disposable;
  magneticPull?: Disposable;
  menuGlider?: Disposable;
  segmentedIndicators?: Disposable;
  readingCompanion: Disposable;
  contextUsageRefreshTimer?: TeardownTimer | null;
  welcomeView?: Disposable;
  selectionExplainAction: Disposable;
  contextUsageTracker: Disposable;
  composerAddMenu?: Disposable | null;
  promptOptimizer?: Disposable;
  slashCommands?: Disposable;
  tabMention?: Disposable;
  multiTabCompare?: Disposable;
  fundModeUi?: Disposable;
  videoNotesEntry?: Disposable | null;
  videoFrameActions: Disposable;
  videoTimestampNavigation?: Disposable | null;
  pageCitationNavigator?: Disposable;
  skillLibraryView: Disposable;
  skillLibrary: Disposable;
  articleSelectionMenu?: Disposable;
  articleQuoteView?: Disposable;
  selectionChats?: Iterable<{ close(options: { restoreFocus: boolean }): unknown }>;
  markSelectionChatsDisposed(): void;
  selectionChatSessions?: Disposable | null;
  imagePreview: Disposable;
  textPreview: Disposable;
  pastedText: Disposable;
  sourceIcons?: Disposable;
  conversationExportMenu: Disposable;
  diagnosticExporter: Disposable;
  removeRuntimeDiagnostics(): unknown;
  flushDiagnostics(): unknown;
  enhancePageReading: Disposable;
  networkReadingClient: Disposable;
  historyNavigation?: Disposable;
  historyLayout?: Disposable;
  onboardingCard?: Disposable | null;
  accountLoginModal?: Disposable | null;
  historySidebar?: Disposable | null;
  conversationOrganization?: Disposable;
  localUserDataSync?: Disposable;
  messageCopy?: Disposable;
  conversationExport?: Disposable;
  visualPreparation?: { cancel(): unknown };
  cancelPendingWindowLoad?(): unknown;
  startupController: AbortController;
  application: { dispose(options: { preserveBackground: boolean }): unknown };
  composition: Disposable;
  selectionPoll?: ReturnType<typeof setInterval> | null;
  replyClock: { stop(): unknown };
  conversationSaver: { flush(): unknown };
  turnNavigator?: Disposable;
}

export function disposeSidepanel({
  latestLayoutObserver, messagesElement, disposeChartsIn, disposeNextExploration, conversationMotion,
  sendMotion, pressGlow, magneticPull, menuGlider, segmentedIndicators, readingCompanion, contextUsageRefreshTimer, welcomeView, selectionExplainAction,
  contextUsageTracker, composerAddMenu, promptOptimizer, slashCommands, tabMention, multiTabCompare, fundModeUi,
  videoNotesEntry, videoFrameActions, videoTimestampNavigation, pageCitationNavigator, skillLibraryView,
  skillLibrary, articleSelectionMenu, articleQuoteView, selectionChats, markSelectionChatsDisposed,
  selectionChatSessions, imagePreview, textPreview, pastedText, sourceIcons, conversationExportMenu,
  diagnosticExporter, removeRuntimeDiagnostics, flushDiagnostics, enhancePageReading, networkReadingClient,
  historyNavigation, historyLayout, onboardingCard, accountLoginModal, historySidebar,
  conversationOrganization, localUserDataSync, messageCopy, conversationExport, visualPreparation, cancelPendingWindowLoad,
  startupController, application, composition, selectionPoll, replyClock, conversationSaver,
  turnNavigator
}: SidepanelTeardown): void {
  latestLayoutObserver.disconnect();
  if (typeof messagesElement !== 'undefined') disposeChartsIn(messagesElement);
  disposeNextExploration();
  conversationMotion.dispose();
  sendMotion.dispose();
  pressGlow?.dispose();
  magneticPull?.dispose();
  menuGlider?.dispose();
  segmentedIndicators?.dispose();
  readingCompanion.dispose();
  clearTimeout(contextUsageRefreshTimer!);
  if (typeof welcomeView !== 'undefined') welcomeView.dispose();
  selectionExplainAction.dispose();
  contextUsageTracker.dispose();
  composerAddMenu?.dispose();
  promptOptimizer?.dispose();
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
    markSelectionChatsDisposed();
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
  if (typeof localUserDataSync !== 'undefined') localUserDataSync.dispose();
  if (typeof messageCopy !== 'undefined') messageCopy.dispose();
  if (typeof conversationExport !== 'undefined') conversationExport.dispose();
  if (typeof visualPreparation !== 'undefined') visualPreparation.cancel();
  if (typeof cancelPendingWindowLoad === 'function') cancelPendingWindowLoad();
  startupController.abort();
  application.dispose({ preserveBackground: true });
  void composition.dispose();
  clearInterval(selectionPoll!);
  replyClock.stop();
  conversationSaver.flush();
  if (typeof turnNavigator !== 'undefined') turnNavigator.dispose();
}
