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

  function clear() {
    generation += 1;
    state!.messageQueue = [];
  }

  function bindConversation(owner: QueueItem['submissionOwner'], conversationId: string): void {
    for (const item of state!.messageQueue) {
      if (item.conversationId === null && item.submissionOwner === owner) {
        item.conversationId = conversationId;
        delete item.submissionOwner;
      }
    }
  }

  function process() {
    if (isDisposed() || dispatch || isBusy()) return;
    const index = state!.messageQueue.findIndex(item => !item.dispatchFailed);
    if (index < 0) return;
    const head = state!.messageQueue[index]!;
    if (Object.hasOwn(head, 'conversationId') && head.conversationId !== getConversationId()) {
      notify();
      return;
    }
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
      if (isBusy() || (Object.hasOwn(head, 'conversationId') && head.conversationId !== getConversationId())) {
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
    clear,
    bindConversation,
    process,
    hasCommand(commandId: string): boolean {
      return dispatch?.commandId === commandId || state.messageQueue.some(item => item.commandId === commandId);
    },
    hasConversation(conversationId: string | undefined): boolean {
      return state.messageQueue.some(item => item.conversationId === conversationId);
    },
  });
}
