import type { Conversation, PageContext, ProviderConfig } from '../../../types/domain.ts';
import type { createConversationSaver } from '../storage/conversation-save.ts';
import type { createHistoryNavigation } from './history-navigation.ts';
import type { ConversationOrganization } from '../../../utils/conversation-organization.ts';
import type { resolveConversationModel as resolveModel } from '../models/conversation-model.ts';

type Navigation = Pick<ReturnType<typeof createHistoryNavigation>, 'run' | 'busy'>;
type ConversationSaver = Pick<ReturnType<typeof createConversationSaver>, 'flush' | 'enqueue'>;
type Awaitable<T> = T | PromiseLike<T>;
type BasicAgent = { isBusy(): boolean };
type NavigationApplication = {
  cancelIllustrations(): unknown;
  repository: { reconcile(conversation: Conversation): unknown };
  reconcileIllustrations(conversation: Conversation): unknown;
  reconcileBackgroundRun?(conversation: Conversation): unknown;
  hasActiveBackgroundRun?(id: string): boolean;
  onConversationLeave?(conversation: Conversation): unknown;
};
type NavigationState<Storage> = {
  conversation?: Conversation | null;
  config?: Partial<ProviderConfig> | null;
  generatingId?: string | null;
  isSubmitting?: boolean;
  compressing?: boolean;
  storageInfo?: Storage | null;
  pendingPage?: PageContext | null;
  attachments?: Conversation['messages'][number]['attachments'];
  followToPage?: boolean;
  messageQueue: readonly { conversationId?: string | null }[];
};
type DirectoryInfo = { granted?: boolean; configured?: boolean };
type FollowUpWindow = {
  conversationId: string;
  originConversationId?: string;
  isBusy?(): boolean;
  openInMain(): Promise<boolean>;
};

interface HistoryEntryOptions<Storage extends DirectoryInfo> {
  state: NavigationState<Storage>;
  historyNavigation: Navigation;
  conversationSaver: ConversationSaver;
  getApplication(): NavigationApplication;
  getAgentSlot(): BasicAgent | null | undefined;
  getAgentTurnCallbacks(): { reconcile(conversation: Conversation): unknown };
  getSelectionChats(): Iterable<FollowUpWindow> | undefined;
  getModelSelectionSave(): Promise<unknown> | null;
  getHistoryOrganization(): ConversationOrganization | null;
  setHistoryOrganization(snapshot: ConversationOrganization): void;
  getDirectoryInfo(): Awaitable<Storage>;
  requestDirectoryPermission(): Awaitable<boolean>;
  loadConversation(id: string): Awaitable<Conversation | null | undefined>;
  createTemporaryConversation(title: string, options: Pick<Conversation, 'modelSelection'>): Awaitable<Conversation>;
  promoteTemporaryConversation(conversation: Conversation): Awaitable<Partial<Conversation> | null>;
  resolveConversationModel(config: Partial<ProviderConfig> | null | undefined): ReturnType<typeof resolveModel>;
  conversationOrganization: { moveConversations(ids: string[], group: string): Awaitable<ConversationOrganization> };
  visualPreparation: { cancel(): void };
  input: Pick<HTMLElement, 'focus'>;
  showConversation(conversation: Conversation | null): void;
  renderConversation(options?: { scroll?: boolean }): void;
  renderStorageBadge(): void;
  refreshHistory(): Awaitable<unknown>;
  setHistoryOpen(open: boolean): void;
  processQueue(): unknown;
  toast(message: string, level?: 'error'): void;
}

export function createHistoryEntry<Storage extends DirectoryInfo>({
  state, historyNavigation, conversationSaver, getApplication, getAgentSlot, getAgentTurnCallbacks, getSelectionChats,
  getModelSelectionSave, getHistoryOrganization, setHistoryOrganization, getDirectoryInfo, requestDirectoryPermission,
  loadConversation, createTemporaryConversation, promoteTemporaryConversation, resolveConversationModel,
  conversationOrganization, visualPreparation, input, showConversation, renderConversation, renderStorageBadge,
  refreshHistory, setHistoryOpen, processQueue, toast,
}: HistoryEntryOptions<Storage>) {
  async function selectConversation(id: string) {
    if (state.generatingId || state.isSubmitting || state.compressing || getAgentSlot()?.isBusy()) {
      toast('请先停止当前任务，再切换会话。');
      return;
    }
    const application = getApplication();
    application.cancelIllustrations();
    const selectionChats = getSelectionChats();
    const floatingChat = typeof selectionChats === 'undefined' ? null
      : [...selectionChats].find(chat => chat.conversationId === id);
    if (floatingChat) return floatingChat.openInMain();
    return historyNavigation.run(async operation => {
      visualPreparation.cancel();
      const modelSelectionSave = getModelSelectionSave();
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
        getAgentTurnCallbacks().reconcile(conversation);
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

  async function newConversation(groupId: string | null = null) {
    if (state.generatingId || state.isSubmitting || state.compressing || getAgentSlot()?.isBusy() || historyNavigation.busy) {
      toast('请先停止当前任务，再新建会话。');
      return null;
    }
    const application = getApplication();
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
      let created: Conversation | undefined;
      let groupingError: Error | null = null;
      await operation.read(conversationSaver.enqueue(async () => {
        operation.assertCurrent();
        const currentTemporary = previous?.storage === 'temporary' ? previous : null;
        if (currentTemporary?.messages.length) {
          const saved = await operation.persist(() => promoteTemporaryConversation(currentTemporary));
          // If a later new-draft write fails, the original record remains local.
          Object.assign(currentTemporary, { storage: saved!.storage || 'local', syncStatus: saved!.syncStatus,
            syncError: saved!.syncError || '', syncDirectoryName: saved!.syncDirectoryName || '' });
          if (saved!.storageGeneration) currentTemporary.storageGeneration = saved!.storageGeneration;
          if (saved!.writeRevision != null) currentTemporary.writeRevision = saved!.writeRevision;
          if (saved!.writeTimelineRevision != null) currentTemporary.writeTimelineRevision = saved!.writeTimelineRevision;
          renderStorageBadge();
          toast(saved!.syncStatus === 'pending' ? '上一条对话已保存在浏览器，等待同步到文件夹。' : '上一条对话已保存到本地文件夹。');
        }
        created = await operation.persist(() => createTemporaryConversation('新对话', {
          modelSelection: resolveConversationModel(state.config),
        }));
        if (typeof groupId === 'string' && groupId !== 'none') {
          // Group metadata does not make an empty draft a saved history record.
          // The existing submission/save paths promote it when it is used.
          try {
            const snapshot = await operation.read(conversationOrganization.moveConversations([created!.id], groupId));
            const historyOrganization = getHistoryOrganization();
            if (!historyOrganization || snapshot.revision >= historyOrganization.revision) setHistoryOrganization(snapshot);
          } catch (error) {
            operation.assertCurrent();
            groupingError = error as Error;
          }
        }
      }));
      operation.commit(() => {
        showConversation(created!);
        getAgentTurnCallbacks().reconcile(created!);
        application.repository.reconcile(created!);
        application.reconcileIllustrations(created!);
        state.pendingPage = null;
        state.attachments = [];
        state.followToPage = true;
        setHistoryOpen(false);
        renderConversation();
      });
      if (previous?.id && previous.id !== created?.id) application.onConversationLeave?.(previous);
      if (groupingError) toast(`新对话仍为临时会话，归组未确认：${(groupingError as Error).message}`, 'error');
      await operation.read(refreshHistory());
      input.focus();
      return created;
    }, { label: '新建对话' });
  }

  function historyDeletionBlocked(ids: readonly string[]) {
    const application = getApplication();
    if (typeof application !== 'undefined' && ids.some(id => application.hasActiveBackgroundRun?.(id))) {
      return '所选对话仍有后台任务正在运行，请先打开并停止后再删除。';
    }
    if (state.generatingId || state.isSubmitting || state.compressing || getAgentSlot()?.isBusy()) return '请先停止当前任务，再删除对话。';
    const selectionChats = [...(getSelectionChats() ?? [])];
    if (selectionChats.some(chat => ids.includes(chat.conversationId))) {
      return '请先关闭所选对话的追问窗口，再删除对话。';
    }
    if (selectionChats.some(chat => chat.originConversationId && ids.includes(chat.originConversationId) && chat.isBusy?.())) {
      return '所选主对话还有单独追问正在运行，请先切回原对话并停止追问，再删除。';
    }
    if (state.messageQueue.some(item => ids.includes(item.conversationId!))) return '所选对话还有排队问题，请先发送或撤回排队内容。';
    return '';
  }

  return { selectConversation, newConversation, historyDeletionBlocked };
}

interface NewConversationActionOptions {
  isHistoryBusy(): boolean;
  newConversation(): Promise<unknown>;
  toast(message: string, level: 'error'): void;
}

export function createNewConversationAction({ isHistoryBusy, newConversation, toast }: NewConversationActionOptions) {
  return () => {
    if (!isHistoryBusy()) void newConversation().catch(error => toast(error.message || '新建对话失败。', 'error'));
  };
}
