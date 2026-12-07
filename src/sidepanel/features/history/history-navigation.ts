type StartupPreference = { lastActiveConversationId?: unknown };
type Timer = ReturnType<typeof setTimeout>;
interface HistoryNavigationOptions<Owner> {
  getCurrent: () => Owner;
  onBusy?: (busy: boolean) => void;
  onLateError?: (error: { name?: string; message?: string }) => void;
  timeoutMs?: number;
  setTimer?: (callback: () => void, delay: number) => Timer;
  clearTimer?: (timer?: Timer) => void;
}
interface NavigationTask<Owner> { owner: Owner; controller: AbortController; writing: boolean; timedOut: boolean }
export interface HistoryNavigationContext {
  assertCurrent(): void;
  read<T>(pending: T): Promise<Awaited<T>>;
  persist<T>(operation: () => T): Promise<Awaited<T>>;
  commit(operation: () => void): void;
}

import { awaitWithAbort } from '../../../utils/abortable.js';

export const LAST_ACTIVE_CONVERSATION_KEY = 'lastActiveConversationId';

export function persistLastActiveConversationValue(storageLocal: Pick<chrome.storage.StorageArea, "set"> | null | undefined, conversationId: unknown): void {
  if (!storageLocal?.set) return;
  const id = typeof conversationId === 'string' ? conversationId.trim() : '';
  try {
    globalThis.localStorage?.setItem(LAST_ACTIVE_CONVERSATION_KEY, id);
  } catch {
    // Synchronous boot hint is best-effort only; extension storage remains authoritative.
  }
  Promise.resolve(storageLocal.set({ [LAST_ACTIVE_CONVERSATION_KEY]: id })).catch(() => {});
}

export function preferredStartupConversationId(savedPreference: StartupPreference | null | undefined) {
  const hasPreference = Boolean(
    savedPreference && typeof savedPreference === 'object' && Object.hasOwn(savedPreference, LAST_ACTIVE_CONVERSATION_KEY),
  );
  if (!hasPreference) return { hasPreference: false, conversationId: '' };
  const conversationId = typeof savedPreference![LAST_ACTIVE_CONVERSATION_KEY] === 'string'
    ? (savedPreference![LAST_ACTIVE_CONVERSATION_KEY] as string).trim()
    : '';
  return { hasPreference: true, conversationId };
}

export function startupConversationTarget(savedPreference: StartupPreference | null | undefined, conversations: readonly { id?: string }[] = []) {
  if (!Array.isArray(conversations) || !conversations.length) {
    return { source: 'none', conversationId: '' };
  }
  const hasPreference = Boolean(
    savedPreference && typeof savedPreference === 'object' && Object.hasOwn(savedPreference, LAST_ACTIVE_CONVERSATION_KEY),
  );
  if (!hasPreference) {
    return { source: 'latest', conversationId: String(conversations[0]?.id || '').trim() };
  }
  const preferredId = typeof savedPreference![LAST_ACTIVE_CONVERSATION_KEY] === 'string'
    ? (savedPreference![LAST_ACTIVE_CONVERSATION_KEY] as string).trim()
    : '';
  if (!preferredId) {
    return { source: 'new', conversationId: '' };
  }
  return { source: 'preferred', conversationId: preferredId };
}

/** Own a history navigation until its real storage work has settled. */
export function createHistoryNavigation<Owner>({ getCurrent, onBusy = () => {}, onLateError = () => {},
  timeoutMs = 15000, setTimer = setTimeout, clearTimer = clearTimeout }: HistoryNavigationOptions<Owner>) {
  let active: NavigationTask<Owner> | null = null;
  let disposed = false;

  function run<T>(action: (context: HistoryNavigationContext) => T, { label = '整理历史对话' } = {}): Promise<Awaited<T>> {
    if (disposed) return Promise.reject(new DOMException('侧栏已关闭。', 'AbortError'));
    if (active) return Promise.reject(new Error('上一项历史操作仍在保存，请稍后重试。'));
    const task = { owner: getCurrent(), controller: new AbortController(), writing: false, timedOut: false };
    active = task;
    const assertCurrent = () => {
      task.controller.signal.throwIfAborted();
      if (disposed || active !== task || getCurrent() !== task.owner) {
        throw new DOMException('当前会话已变化，未切换到迟到的历史记录。', 'AbortError');
      }
    };
    const read = async <T>(pending: T): Promise<Awaited<T>> => {
      const result = await awaitWithAbort(pending, task.controller.signal);
      assertCurrent();
      return result;
    };
    const context = Object.freeze<HistoryNavigationContext>({
      assertCurrent,
      read,
      async persist<T>(operation: () => T): Promise<Awaited<T>> {
        assertCurrent();
        // Temporary conversation writes share one slot. An observer timeout
        // cannot release this owner while such a write may still clear it.
        task.writing = true;
        return read(operation());
      },
      commit(operation) {
        assertCurrent();
        operation();
        task.owner = getCurrent();
      },
    });
    onBusy(true);
    let timer: Timer | undefined;
    const pending = Promise.resolve().then(() => { assertCurrent(); return action(context); })
      .finally(() => {
        clearTimer(timer);
        if (active === task) { active = null; if (!disposed) onBusy(false); }
      });
    // Observe a late failure even after the caller has received its timeout.
    pending.catch(error => { if (task.timedOut && task.writing && !disposed && error?.name !== 'AbortError') onLateError(error); });
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimer(() => {
        task.timedOut = true;
        const error = new DOMException(task.writing
          ? `${label}仍在保存，完成后会自动恢复操作。请勿重复新建。`
          : `${label}超时，请重试。`, 'TimeoutError');
        if (!task.writing) task.controller.abort(error);
        reject(error);
      }, timeoutMs);
    });
    return Promise.race([pending, timeout]);
  }

  return Object.freeze({
    run,
    get busy() { return Boolean(active); },
    dispose() {
      if (disposed) return;
      disposed = true;
      active?.controller.abort(new DOMException('侧栏已关闭。', 'AbortError'));
    },
  });
}
