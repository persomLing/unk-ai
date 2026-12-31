import type { Conversation, RequestProfile } from '../../../types/domain.ts';
import type { SidepanelApplicationOptions } from '../../composition/application-root.ts';

type SelectionInput = Parameters<typeof normalizeConversationSelection>[0];
export type SelectionChatReference = NonNullable<ReturnType<typeof normalizeConversationSelection>>;
type SelectionChatProfile = RequestProfile & { id?: string };
type ApplicationEvent = Parameters<Parameters<ReturnType<typeof createSidepanelApplication>['subscribe']>[0]>[0];
type SelectionChatEvent = ApplicationEvent & { kind?: string; message?: string; selection?: SelectionChatReference | null };
type SelectionChatState = Omit<SidepanelApplicationOptions['state'], "config"> & {
  conversation: Conversation;
  draft: string;
  config: NonNullable<SidepanelApplicationOptions["state"]["config"]> | null;
  saveQueue: Promise<unknown>;
};
interface SelectionChatOptions {
  selection?: SelectionInput;
  getConfig?: () => SelectionChatState['config'];
  getProfile?: () => SelectionChatProfile | null;
  writeConversation?: Parameters<typeof createConversationSaver>[0]['writeConversation'];
  loadConversation?: Parameters<typeof createConversationSaver>[0]['loadConversation'];
  modelGateway?: SidepanelApplicationOptions['modelGateway'];
  recordDiagnostic?: SidepanelApplicationOptions['recordDiagnostic'];
  onSaved?: (conversationId: string, saved: Conversation) => void;
  onError?: (error: unknown, conversationId: string) => void;
  makeId?: () => string;
  now?: () => string;
  flushTimeoutMs?: number;
}

import { createSidepanelApplication } from '../../composition/application-root.ts';
import { createConversationSaver } from '../storage/conversation-save.ts';
import { commitLocalConversation, loadConversation as loadStoredConversation } from '../../../utils/conversation-store.ts';
import { awaitWithTimeout } from '../../../utils/abortable.ts';
import { normalizeConversationSelection, shouldReleaseSelection } from '../../../utils/selection.ts';
import { directImageForMessage } from '../../../utils/image-generation-command.ts';
import { safeAttachmentDataUrl } from '../../../utils/attachments.ts';
import { ATTACHMENT_LIMIT, mergeAttachments } from '../attachments/attachments-slot.ts';
import { composerFileKind, prepareComposerFile } from '../attachments/prepare-composer-file.ts';
import { MAX_VISUAL_ATTACHMENTS } from '../../../utils/context.ts';
import { createVisualPreparation } from '../visual-context/manual-visual-capture.ts';

const visionRequired = '主窗口当前模型不支持视觉，请在主窗口切换到视觉模型后再试。';

const copy = <Value>(value: Value | null | undefined): Value | null => value == null ? null : structuredClone(value);
const timestamp = () => new Date().toISOString();
const savedFields = ['syncStatus', 'syncError', 'syncDirectoryName', 'storageGeneration'] as const;

/** One floating chat owns one ordinary application, with private draft/run state.
 * The global temporary-conversation slot is deliberately not involved: the
 * first submitted turn commits through the normal outbox and history path. */
export function createSelectionChatRuntime({ selection, getConfig = () => null, getProfile = () => null,
  writeConversation = commitLocalConversation, loadConversation = loadStoredConversation,
  modelGateway, recordDiagnostic = () => {}, onSaved = () => {}, onError = () => {},
  makeId = () => crypto.randomUUID(), now = timestamp, flushTimeoutMs = 10000 }: SelectionChatOptions = {}) {
  const fixedSelection = normalizeConversationSelection(selection);
  if (!fixedSelection || fixedSelection.sourceVersion !== 1) {
    throw new TypeError('侧边提问需要有效的文章选区。');
  }
  const sourceConversationId = fixedSelection.conversationId;
  const createdAt = now();
  const state: SelectionChatState = {
    conversation: { version: 2, id: makeId(), storage: 'local', title: '新对话', createdAt, updatedAt: createdAt, messages: [] },
    ready: true, config: copy(getConfig()), attachments: [], messageQueue: [],
    selectedModelId: '', selectedEffort: 'default', disablePageContext: true,
    directModelRequest: '', draft: '', draftSource: null, pageSelection: copy(fixedSelection),
    saveQueue: Promise.resolve(), pendingPage: null, activePageSignal: null,
  };
  const listeners = new Set<(event: SelectionChatEvent) => void>();
  const lifetime = new AbortController();
  let closed = false;
  let transferring = false;
  let commandPending = false;
  let pendingSelection = copy(fixedSelection);
  let selectionRevision = 0;
  let activeCommand: { kind: "send" | "retry"; revision: number; selection: SelectionChatReference | null } | null = null;
  let fixedProfile: SelectionChatProfile | null = null;
  const emit = (event: SelectionChatEvent) => {
    if (closed) return;
    for (const listener of listeners) { try { listener(event); } catch {} }
  };
  const notifyError = (error: unknown) => {
    try { onError(error, state.conversation.id); } catch {}
    emit({ type: 'notice', kind: 'error', message: (error as Error | null)?.message || '侧边对话未能保存，请重试。' });
  };
  const saver = createConversationSaver({
    getConversation: () => state.conversation, loadConversation, writeConversation,
    getQueue: () => state.saveQueue, setQueue: queue => { state.saveQueue = queue; }, now,
    onSaved: (conversationId, saved) => {
      if (state.conversation.id === conversationId) {
        // Store normalization turns the persisted streaming snapshot into a
        // stopped one. Only save metadata may update an active in-memory run.
        for (const key of savedFields) if (Object.hasOwn(saved, key)) (state.conversation as Partial<Record<typeof savedFields[number], string>>)[key] = saved[key];
      }
      try { onSaved(conversationId, saved); } catch {}
      emit({ type: 'saved', conversationId, syncStatus: saved?.syncStatus || 'synced' });
    },
    onError: (_conversationId, error) => {
      state.conversation.syncStatus = 'error';
      state.conversation.syncError = (error as Error | null)?.message || '保存失败';
      notifyError(error);
    },
  });
  const profileFor = () => copy(fixedProfile);
  const application = createSidepanelApplication({
    state: state as SidepanelApplicationOptions["state"], conversationSaver: saver, modelGateway, recordDiagnostic, textOnly: true,
    browser: { queryActiveTab: async () => null, sendMessage: async <Result>() => ({}) as Result },
    ensureConversation: async signal => { signal?.throwIfAborted(); return state.conversation; },
    ensureConfigured: async signal => {
      signal?.throwIfAborted();
      if (fixedProfile?.endpointUrl && fixedProfile?.model) return true;
      emit({ type: 'notice', message: '请先配置模型服务，你的输入已保留。', kind: 'error' });
      return false;
    },
    saveCurrent: (options?: { required?: boolean; conversation?: Conversation }) => saver.save(options?.conversation || state.conversation, options),
    scheduleSave: () => saver.schedule(state.conversation),
    getDirectoryInfo: async () => ({ granted: false }),
    promoteTemporaryConversation: async conversation => conversation,
    readCurrentPageForRequest: async () => { throw new Error('文章选区提问不读取当前浏览器页面。'); },
    autoVisualAttachments: async () => [], activeChatProfile: () => fixedProfile ? { id: fixedProfile.model } : null,
    profileFor, conversationTitle: text => String(text || '').trim().slice(0, 34) || '选区提问',
    hasVision: () => fixedProfile?.supportsVision === true, makeId, now,
  });
  const unsubscribe = application.subscribe(event => {
    if (event.type === 'reply-ended') {
      if (activeCommand?.kind === 'send' && activeCommand.revision === selectionRevision
        && shouldReleaseSelection(activeCommand.selection, event.selectionUsed as SelectionInput)) {
        pendingSelection = null;
        selectionRevision += 1;
      }
      if (!closed) state.pageSelection = copy(pendingSelection);
    }
    emit(event as SelectionChatEvent);
  });

  function captureConfiguration() {
    state.config = copy(getConfig());
    fixedProfile = copy(getProfile());
    if (fixedProfile) {
      delete fixedProfile.imageProfile;
      fixedProfile.webSearchEnabled = false;
      fixedProfile.webFetchEnabled = false;
    }
    state.selectedModelId = fixedProfile?.model || fixedProfile?.id || '';
    state.selectedEffort = fixedProfile?.reasoningEffort || 'default';
  }
  function isBusy() {
    return transferring || commandPending || Boolean(state.preparingAttachments || state.generatingId || state.isSubmitting || state.compressing || application.runner.active());
  }
  const preparation = createVisualPreparation({
    getOwner: () => [state.conversation.id, closed],
    onBusy: busy => { state.preparingAttachments = busy; emit({ type: 'composer' }); },
  });
  function canAddImages() {
    if (closed || isBusy()) return false;
    if (getProfile()?.supportsVision) return true;
    emit({ type: 'notice', kind: 'error', message: visionRequired });
    return false;
  }
  async function addFiles(files: File[]) {
    if (!files.length || closed || isBusy()) return;
    const operation = preparation.start();
    try {
      for (const file of files) {
        operation.check();
        if (state.attachments.length >= ATTACHMENT_LIMIT) {
          emit({ type: 'notice', message: `每次追问最多添加 ${ATTACHMENT_LIMIT} 个附件。` });
          break;
        }
        try {
          const kind = composerFileKind(file);
          if (kind === 'image') {
            if (!getProfile()?.supportsVision) throw new Error(visionRequired);
            if (state.attachments.filter(item => item.type === 'image').length >= MAX_VISUAL_ATTACHMENTS) {
              emit({ type: 'notice', message: `每次追问最多添加 ${MAX_VISUAL_ATTACHMENTS} 张图片。` });
              continue;
            }
          }
          const attachment = await prepareComposerFile(file, kind, operation);
          operation.check();
          if (!attachment) continue;
          if (attachment.type === 'image') {
            if (!getProfile()?.supportsVision) throw new Error(visionRequired);
            if (!safeAttachmentDataUrl(attachment.dataUrl)) throw new Error('请选择 PNG、JPG、WebP 或 GIF 图片。');
            if (state.attachments.some(item => item.type === 'image' && item.dataUrl === attachment.dataUrl)) {
              emit({ type: 'notice', message: '这张图片已经添加。' });
              continue;
            }
            state.attachments = [...state.attachments, attachment];
          } else {
            const next = mergeAttachments(state.attachments, [attachment]);
            if (next.length === state.attachments.length) {
              emit({ type: 'notice', message: `“${attachment.name}”已经添加。` });
              continue;
            }
            state.attachments = next;
          }
          emit({ type: 'attachments' });
        } catch (error) {
          if (operation.signal.aborted) return;
          emit({ type: 'notice', kind: 'error', message: (error as Error).message || `无法读取 ${file.name}。` });
        }
      }
    } finally { operation.finish(); }
  }
  function getSelection() { return copy(pendingSelection); }
  function setSelection(value: SelectionInput) {
    const reject = (reason: string) => ({ accepted: false as const, pending: false, selection: getSelection(), reason });
    if (closed) return reject('closed');
    if (transferring) return reject('transferring');
    const next = normalizeConversationSelection(value);
    if (!next || next.sourceVersion !== 1) return reject('invalid-selection');
    if (next.conversationId !== sourceConversationId) return reject('source-mismatch');
    const pending = isBusy();
    pendingSelection = copy(next);
    selectionRevision += 1;
    if (!pending) state.pageSelection = copy(pendingSelection);
    emit({ type: 'selection-updated', selection: getSelection(), pending });
    return { accepted: true as const, pending, selection: getSelection() };
  }
  async function command(operation: () => Promise<unknown>, kind: "send" | "retry", requiresVision: boolean) {
    if (closed || isBusy()) return false;
    commandPending = true;
    const currentCommand = { kind, revision: selectionRevision, selection: getSelection() };
    activeCommand = currentCommand;
    try {
      captureConfiguration();
      if (requiresVision && !fixedProfile?.supportsVision) {
        emit({ type: 'notice', kind: 'error', message: visionRequired });
        return false;
      }
      if (kind === 'send') state.pageSelection = copy(currentCommand.selection);
      await operation();
      return !closed;
    } catch (error) {
      if (!closed && (error as Error | null)?.name !== 'AbortError') notifyError(error);
      return false;
    } finally {
      if (activeCommand === currentCommand) {
        activeCommand = null;
        commandPending = false;
        if (!closed) state.pageSelection = copy(pendingSelection);
      }
      emit({ type: 'composer' });
    }
  }
  function send(text = state.draft) {
    const submitted = String(text || '').trim();
    const hasImages = state.attachments.some(item => item.type === 'image');
    if ((!submitted && !state.attachments.length) || closed || isBusy()) return Promise.resolve(false);
    if (directImageForMessage({ content: submitted })) {
      emit({ type: 'notice', message: '请在主窗口使用生图功能。' });
      return Promise.resolve(false);
    }
    return command(() => application.conversations.sendMessage(submitted, {
      pageContextEnabled: false, agentTask: false, directModelRequest: true,
      pageTargetPromise: Promise.resolve(null),
    }), 'send', hasImages);
  }
  function retry(assistantId: string) {
    const messages = state.conversation.messages;
    const index = messages.findIndex(item => item.role === 'assistant' && item.id === assistantId);
    if (index < 0) return Promise.resolve(false);
    const question = messages.slice(0, index).findLast(item => item.role === 'user');
    return command(() => application.conversations.regenerate(assistantId), 'retry',
      Boolean(question?.attachments?.some(item => item.type === 'image')));
  }
  function stop() {
    if (closed) return false;
    if (state.preparingAttachments) { preparation.cancel(); return true; }
    state.messageQueue = [];
    const stopped = application.conversations.stopActiveReply();
    emit({ type: 'composer' });
    return stopped;
  }
  async function flush() {
    saver.flush();
    return await awaitWithTimeout(state.saveQueue, { timeoutMs: flushTimeoutMs,
      message: '等待侧边对话保存超时，已有写入仍可能完成，请重新核对。' });
  }
  function close() {
    if (closed) return;
    stop();
    closed = true;
    lifetime.abort(new DOMException('侧边对话窗口已关闭。', 'AbortError'));
    application.dispose();
    unsubscribe();
    listeners.clear();
    saver.flush();
  }
  async function takeConversation({ signal, isCurrent = () => true }: { signal?: AbortSignal; isCurrent?: () => boolean } = {}) {
    if (closed) throw new DOMException('侧边对话窗口已关闭。', 'AbortError');
    if (isBusy()) throw new Error('请等待侧边回答结束或停止后再替换当前对话。');
    if (!state.conversation.messages.some(message => message.role === 'user' && !message.optimistic)) {
      throw new Error('请先在侧边窗口发送一条消息，再替换当前对话。');
    }
    transferring = true;
    emit({ type: 'composer' });
    const transferSignal = signal ? AbortSignal.any([lifetime.signal, signal]) : lifetime.signal;
    const assertTransfer = () => {
      transferSignal.throwIfAborted();
      if (!isCurrent()) throw new DOMException('对话切换已失效，未释放侧边对话。', 'AbortError');
    };
    const deadlineAt = Date.now() + flushTimeoutMs;
    const waitForTransfer = <Value>(pending: Promise<Value>) => awaitWithTimeout(pending, {
      signal: transferSignal, timeoutMs: Math.max(1, deadlineAt - Date.now()),
      message: '保存侧边对话超时，请保留窗口并重新核对。',
    });
    try {
      // A new required save permits recovery from a prior failed queue item.
      // Commands stay frozen while this wait owns the transfer, and a close
      // cancels waiting without pretending the queued disk write was undone.
      assertTransfer();
      await waitForTransfer(saver.save(state.conversation, { required: true }));
      assertTransfer();
      saver.flush();
      await waitForTransfer(state.saveQueue);
      assertTransfer();
      application.dispose();
      unsubscribe();
      const conversation = copy(state.conversation);
      closed = true;
      listeners.clear();
      return conversation;
    } finally {
      transferring = false;
      emit({ type: 'composer' });
    }
  }
  return Object.freeze({ state, application, send, stop, retry, isBusy, getSelection, setSelection,
    canAddImages, addFiles, cancelFiles: preparation.cancel,
    close, dispose: close, flush, takeConversation,
    subscribe(listener: (event: SelectionChatEvent) => void) { if (closed) return () => {}; listeners.add(listener); return () => listeners.delete(listener); } });
}

export type SelectionChatRuntime = ReturnType<typeof createSelectionChatRuntime>;
