import type { ConversationState, QueueItem, SubmissionOptions } from './conversation-service.ts';

interface QueueOptions {
  state?: Pick<ConversationState, 'conversation' | 'messageQueue'>;
  isDisposed?: () => boolean;
  isBusy?: () => boolean;
  isPageDisabled?: (item: QueueItem) => boolean | undefined;
  isModelUnavailable?: (item: QueueItem) => boolean;
  getConversationId?: () => string | undefined;
  send?: (content: string, options: SubmissionOptions) => boolean | void | Promise<boolean | void>;
  onChange?: () => void;
}

type QueueScope = Pick<QueueItem, 'conversationId'>;

function belongsTo(item: QueueScope, conversationId: string | undefined) {
  // Only legacy items omit the field. A null ID is still waiting for its owner.
  return !Object.hasOwn(item, 'conversationId') || item.conversationId === conversationId;
}

/** The preview, plugin checks and recall must all address the same draft. */
export function queuePreviewIndex(items: readonly QueueScope[], conversationId?: string) {
  const index = items.findIndex(item => belongsTo(item, conversationId));
  return index < 0 ? 0 : index;
}

/** Queue state for submissions that belong to a specific conversation. */
export function createConversationQueue({
  state,
  isDisposed = () => false,
  isBusy = () => false,
  isPageDisabled = () => false,
  isModelUnavailable = () => false,
  getConversationId = () => state?.conversation?.id,
  send,
  onChange = () => {},
}: QueueOptions = {}) {
  if (!state) throw new TypeError('Conversation queue requires state.');
  if (typeof send !== 'function') throw new TypeError('Conversation queue requires a sender.');
  if (!Array.isArray(state.messageQueue)) state.messageQueue = [];
  let dispatch: QueueItem | null = null;
  let generation = 0;

  const notify = () => { try { onChange(); } catch {} };

  function enqueue(item: QueueItem): QueueItem {
    state!.messageQueue.push(item);
    return item;
  }

  // A retry can wait for preflight while new prompts are enqueued. Only retire
  // the original IDs, including a prompt between dequeue and its send microtask.
  function prepareClear(conversationId: string) {
    const ids = new Set(state!.messageQueue.filter(item => item.conversationId === conversationId).map(item => item.id));
    if (dispatch?.conversationId === conversationId) ids.add(dispatch.id);
    const matches = (item: QueueItem) => item.conversationId === conversationId && ids.has(item.id);
    return () => {
      if (!ids.size) return;
      if (dispatch && matches(dispatch)) generation += 1;
      state!.messageQueue = state!.messageQueue.filter(item => !matches(item));
      notify();
    };
  }

  function settleCreation(owner: NonNullable<QueueItem['submissionOwner']>, conversationId: string | null): void {
    let changed = false;
    for (const item of state!.messageQueue) {
      if (item.conversationId !== null || item.submissionOwner !== owner) continue;
      if (conversationId === null) item.dispatchFailed = true;
      else item.conversationId = conversationId;
      delete item.submissionOwner;
      changed = true;
    }
    if (changed) notify();
  }

  // A later queue wake-up (e.g. a model change) must not send drafts left
  // behind by an interrupted retry. Future submissions remain independent.
  function holdForRecall(conversationId: string) {
    if (isDisposed()) return;
    const hold = (item: QueueItem) => {
      if (!item.dispatchFailed && belongsTo(item, conversationId)) item.pausedByRetry = true;
    };
    state!.messageQueue.forEach(hold);
    if (dispatch) hold(dispatch);
    notify();
  }

  function process() {
    if (isDisposed() || dispatch || isBusy()) return;
    const conversationId = getConversationId();
    const index = state!.messageQueue.findIndex(item =>
      !item.dispatchFailed && !item.pausedByRetry && belongsTo(item, conversationId));
    if (index < 0) {
      if (state!.messageQueue.length) notify();
      return;
    }
    // Keep FIFO within this conversation even when its first item must wait.
    const head = state!.messageQueue[index]!;
    if (isPageDisabled(head) || isModelUnavailable(head)) {
      notify();
      return;
    }
    const currentGeneration = generation;
    dispatch = head;
    state!.messageQueue.splice(index, 1);
    notify();
    void Promise.resolve().then(() => {
      if (isDisposed() || currentGeneration !== generation) return true;
      if (isBusy() || head.pausedByRetry || !belongsTo(head, getConversationId())) {
        state!.messageQueue.splice(index, 0, head);
        notify();
        return true;
      }
      let restored = false;
      return Promise.resolve(send!(head.content, { ...head, fromQueue: true, onDraftRestored: () => { restored = true; } }))
        .then(accepted => accepted || restored);
    }).catch(() => false).then(accepted => {
      if (!accepted && !isDisposed() && currentGeneration === generation) {
        state!.messageQueue.splice(index, 0, { ...head, dispatchFailed: true });
        notify();
      }
      dispatch = null;
      process();
    });
  }

  return Object.freeze({
    enqueue,
    prepareClear,
    settleCreation,
    holdForRecall,
    process,
    hasCommand(commandId: string): boolean {
      return dispatch?.commandId === commandId || state.messageQueue.some(item => item.commandId === commandId);
    },
    hasConversation(conversationId: string | undefined): boolean {
      return state.messageQueue.some(item => item.conversationId === conversationId);
    },
  });
}
