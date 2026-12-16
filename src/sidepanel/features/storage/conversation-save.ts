import type { Conversation, Message } from '../../../types/domain.ts';
import { copyPreferences, retainReplyImages } from '../../../utils/conversation-merge.ts';
import { reconcileSummary } from '../../../utils/summary-anchor.ts';

type StoredConversation = Conversation | null | undefined;
type PreferenceKey = 'modelSelection' | 'activeSkill' | 'fundMode' | 'activePluginId';
type Awaitable<T> = T | PromiseLike<T>;
type Timer = ReturnType<typeof setTimeout>;

interface TurnMutation {
  userId: string;
  baseMessageIds: readonly string[];
  messageIds: readonly string[];
}

export interface ConversationSaveOptions {
  required?: boolean;
  agentMessage?: Message | null;
  pendingAgentId?: string;
  message?: Message | null;
  isCurrent?: (() => boolean) | null;
  turn?: TurnMutation | null;
  touch?: boolean;
  onSettled?: (saved: boolean, persisted?: Conversation) => void;
}

interface SaveDependencies {
  getConversation: () => StoredConversation;
  loadConversation: (id: string) => Awaitable<StoredConversation>;
  writeConversation: (conversation: Conversation) => Awaitable<StoredConversation>;
  updateConversation?: (id: string, mutate: (current: Conversation) => boolean, options: { signal: AbortSignal }) => Awaitable<StoredConversation>;
  getQueue?: () => Promise<unknown>;
  setQueue?: (pending: Promise<unknown>) => void;
  onSaved?: (conversationId: string, saved: Conversation) => void;
  onError?: (conversationId: string, error: unknown) => void;
  now?: () => string;
  setTimer?: (callback: () => void, delay: number) => Timer;
  clearTimer?: (timer: Timer) => void;
  readTimeoutMs?: number;
}

interface ScheduledSave {
  conversation: Conversation;
  options: ConversationSaveOptions;
  merged: Settlement[];
  timer: Timer | null;
}

type Settlement = NonNullable<ConversationSaveOptions['onSettled']>;

import { awaitWithTimeout } from '../../../utils/abortable.ts';
import { stripAutoVisualFromConversation } from '../../../utils/attachments.ts';

/** Ordered saves and delayed saves with an explicit conversation owner. */
export function createConversationSaver({
  getConversation,
  loadConversation,
  writeConversation,
  updateConversation,
  getQueue,
  setQueue,
  onSaved = () => {},
  onError = () => {},
  now = () => new Date().toISOString(),
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  readTimeoutMs = 10000,
}: SaveDependencies) {
  let localQueue: Promise<unknown> = Promise.resolve();
  let scheduled: ScheduledSave | null = null;
  function settle(callback: Settlement | undefined, saved: StoredConversation): void {
    try { callback?.(Boolean(saved), saved || undefined); } catch { /* Cleanup cannot change a storage result. */ }
  }

  function enqueue<T>(operation: () => T): Promise<Awaited<T>> {
    const previous = getQueue ? getQueue() : localQueue;
    const pending = previous.catch(() => {}).then(operation);
    localQueue = pending;
    setQueue?.(pending);
    return pending as Promise<Awaited<T>>;
  }

  function takeScheduled(): ScheduledSave | null {
    const entry = scheduled;
    if (!entry) return null;
    scheduled = null;
    clearTimer(entry.timer!);
    return entry;
  }

  async function agentSnapshot(snapshot: Conversation, message: Message): Promise<Conversation> {
    // Resolve storage again inside the queue: a temporary owner may have been
    // promoted before a late task callback reaches its turn to save.
    let current = getConversation();
    const stored = current?.id === snapshot.id ? null : await awaitWithTimeout(loadConversation(snapshot.id), {
      timeoutMs: readTimeoutMs, message: '读取原任务会话超时，结果未写入其他会话。',
    });
    current = getConversation();
    const source = current?.id === snapshot.id ? current : stored;
    if (!source) throw new Error('原任务会话已不可用，结果未写入其他会话。');
    const target = structuredClone(source);
    target.messages = (target.messages || []).filter(item => !item.optimistic);
    const owned = target.messages.find(item => item.id === message.id
      && item.role === 'assistant' && item.agent?.taskId === message.agent?.taskId);
    if (!owned) throw new Error('原任务消息已不存在，结果未写入其他消息。');
    Object.assign(owned, structuredClone(message));
    if (stored?.storage === 'local') target.storage = 'local';
    target.updatedAt = snapshot.updatedAt;
    return target;
  }

  async function runSnapshot(snapshot: Conversation, message: Message, isCurrent: ConversationSaveOptions['isCurrent'], turn: TurnMutation | null): Promise<Conversation | null> {
    if (isCurrent && !isCurrent()) return null;
    let current = getConversation();
    const stored = current?.id === snapshot.id ? null : await awaitWithTimeout(loadConversation(snapshot.id), {
      timeoutMs: readTimeoutMs, message: '读取原会话超时，回答未写入其他会话。',
    });
    if (isCurrent && !isCurrent()) return null;
    current = getConversation();
    const source = current?.id === snapshot.id ? current : stored;
    if (!source) throw new Error('原会话已不可用，回答未写入其他会话。');
    const target = structuredClone(source);
    target.messages = (target.messages || []).filter(item => !item.optimistic);
    if (!target.messages.some(item => item.id === message.id) && turn) {
      // A cancelled preparation may not have persisted its optimistic pair yet.
      // Apply its append/retry structure only if the saved timeline is still the
      // exact ID sequence it started from; never recreate a changed timeline.
      if (JSON.stringify(target.messages.map(item => item.id)) !== JSON.stringify(turn.baseMessageIds)) {
        throw new Error('原会话记录已变化，未覆盖新的消息。');
      }
      const storedMessages = new Map(target.messages.map(item => [item.id, item]));
      const submittedMessages = new Map(snapshot.messages.map(item => [item.id, item]));
      if (!turn.messageIds.every(id => submittedMessages.has(id)) || !submittedMessages.has(turn.userId)) {
        throw new Error('本轮消息尚未完成准备，未提交不完整的回合。');
      }
      target.messages = turn.messageIds.map(id => structuredClone(id === turn.userId
        ? submittedMessages.get(id)! : storedMessages.get(id) || submittedMessages.get(id)!));
      reconcileSummary(target, turn.userId);
    }
    const ownedIndex = target.messages.findIndex(item => item.id === message.id && item.role === 'assistant');
    const owned = target.messages[ownedIndex];
    if (!owned) throw new Error('原回答已不存在，结果未写入其他消息。');
    // Older checkpoints can lack run metadata. Once present, a different run
    // must never be replaced, and delayed saves cannot regress its revision.
    if ((owned.runId && owned.runId !== message.runId)
      || (owned.turnId && owned.turnId !== message.turnId)) return null;
    const newer = owned.runId === message.runId && (owned.runRevision || 0) > (message.runRevision || 0);
    const terminal = owned.terminalRunId === message.runId && message.terminalRunId !== message.runId;
    if (!newer && !terminal) target.messages[ownedIndex] = structuredClone(message);
    if (stored?.storage === 'local') target.storage = 'local';
    target.updatedAt = snapshot.updatedAt;
    return target;
  }

  async function write(conversation: Conversation, options: ConversationSaveOptions, merged: Settlement[]): Promise<StoredConversation> {
    const { required = false, agentMessage = null, pendingAgentId, message = null, isCurrent = null, turn = null, touch = true } = options;
    let saved: StoredConversation;
    try {
      if (isCurrent && !isCurrent()) return null;
      if (touch) conversation.updatedAt = now();
      const snapshot = structuredClone({ ...conversation,
        messages: (conversation.messages || []).filter(message => !message.optimistic
          || (pendingAgentId && message.id === pendingAgentId && message.role === 'user' && message.agentTask)) });
      if (pendingAgentId) {
        const pending = snapshot.messages.find(item => item.id === pendingAgentId && item.agentTask && item.role === 'user');
        if (!pending) throw new Error('页面操作提问已撤回，任务未启动。');
        delete pending.optimistic;
      }
      const ownedMessage = agentMessage ? structuredClone(agentMessage) : null;
      const runMessage = message ? structuredClone(message) : null;
      const turnMutation = turn ? structuredClone(turn) : null;
      saved = await enqueue(async () => {
        const target = runMessage ? await runSnapshot(snapshot, runMessage, isCurrent, turnMutation)
          : ownedMessage ? await agentSnapshot(snapshot, ownedMessage) : snapshot;
        if (!target || (isCurrent && !isCurrent())) return null;
        if (target.storage === 'temporary' && conversation.storage === 'local') {
          target.storage = 'local';
          if (conversation.storageGeneration) target.storageGeneration = conversation.storageGeneration;
        }
        if (conversation.writeRevision! > (target.writeRevision || 0)) {
          copyPreferences(target, conversation);
          target.writeRevision = conversation.writeRevision;
          target.writeTimelineRevision = conversation.writeTimelineRevision;
        }
        const saved = await writeConversation(stripAutoVisualFromConversation(target));
        if (saved && saved.id === conversation.id && saved.storageGeneration === conversation.storageGeneration
          && (saved.writeRevision ?? 0) > (conversation.writeRevision || 0)) {
          copyPreferences(conversation, saved, target);
          const byId = new Map(saved.messages.map(item => [item.id, item]));
          for (const item of conversation.messages) {
            const merged = retainReplyImages(item, byId.get(item.id));
            if (merged !== item) Object.assign(item, merged);
          }
          conversation.writeRevision = saved.writeRevision;
          conversation.writeTimelineRevision = saved.writeTimelineRevision;
        }
        return saved;
      });
      if (saved) onSaved(snapshot.id, saved);
      return saved;
    } catch (error) {
      onError(conversation.id, error);
      if (required) throw error;
    } finally {
      // Only the returned version can confirm which turns survived a merged write.
      for (const callback of merged) settle(callback, saved);
      settle(options.onSettled, saved);
    }
  }

  async function save(conversation = getConversation(), options: ConversationSaveOptions = {}): Promise<StoredConversation> {
    if (!conversation || (options.isCurrent && !options.isCurrent())) {
      settle(options.onSettled, null);
      return conversation ? null : undefined;
    }
    const pending = scheduled?.conversation.id === conversation.id ? takeScheduled() : null;
    const merged = pending?.merged ?? [];
    if (pending?.options.onSettled) merged.push(pending.options.onSettled);
    return write(conversation, options, merged);
  }

  // A preference is independent of the visible message sequence. Never
  // acknowledge an unseen timeline or cancel a scheduled answer checkpoint.
  async function savePreference<K extends PreferenceKey>(conversation: Conversation, key: K): Promise<StoredConversation> {
    const { id, storageGeneration } = conversation;
    const value = structuredClone(conversation[key]);
    try {
      const saved = await enqueue(async () => {
        if (!updateConversation) throw new Error('当前会话不支持单独保存设置。');
        const controller = new AbortController();
        try {
          return await awaitWithTimeout(updateConversation(id, current => {
            if (current.storageGeneration !== storageGeneration || controller.signal.aborted) return false;
            if (value === undefined) delete current[key];
            else current[key] = value;
            return true;
          }, { signal: controller.signal }), { timeoutMs: readTimeoutMs, message: '保存会话设置超时，请重新核对。' });
        } finally {
          controller.abort();
        }
      });
      if (!saved) throw new Error('原会话已不可用，请重新打开后再修改设置。');
      onSaved(id, saved);
      return saved;
    } catch (error) {
      onError(id, error);
    }
  }

  function flush() {
    const entry = takeScheduled();
    if (entry) void write(entry.conversation, entry.options, entry.merged);
  }

  function schedule(conversation = getConversation(), options: ConversationSaveOptions = {}): Timer | null {
    if (!conversation) return null;
    if (options.isCurrent && !options.isCurrent()) return null;
    if (scheduled?.conversation.id === conversation.id) {
      if (scheduled.options.onSettled) scheduled.merged.push(scheduled.options.onSettled);
      scheduled.conversation = conversation;
      scheduled.options = options;
      return scheduled.timer;
    }
    // Moving to another conversation cannot silently replace its pending save.
    flush();
    const entry: ScheduledSave = { conversation, options, merged: [], timer: null };
    entry.timer = setTimer(() => {
      if (scheduled !== entry) return;
      scheduled = null;
      void write(entry.conversation, entry.options, entry.merged);
    }, 450);
    scheduled = entry;
    return entry.timer;
  }

  return Object.freeze({ save, savePreference, schedule, flush, enqueue });
}

export type ConversationSaver = ReturnType<typeof createConversationSaver>;
