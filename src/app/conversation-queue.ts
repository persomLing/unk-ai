import type { ConversationState, QueueItem, SubmissionOptions } from './conversation-service.ts';
import { directImageForMessage } from '../utils/image-generation-command.ts';
import { permitsSiteReading, readingPolicyForTurn } from '../utils/reading-plan.ts';

type QueueGuard = Pick<ConversationState, 'lastQueuedSendId' | 'lastSentFingerprint'>;
type QueueState = Pick<ConversationState, 'conversation' | 'messageQueue'> & QueueGuard & {
  queueReviewOwner?: symbol;
};

interface QueueOptions {
  state?: QueueState;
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

// List position can change during review. Only the owner of the last click
// can release its guard, including when the same text occurs more than once.
export function releaseQueuedSendGuard(state: QueueGuard, id: string) {
  if (state.lastQueuedSendId !== id) return;
  state.lastQueuedSendId = '';
  state.lastSentFingerprint = '';
}

/** A review owns only the pending list. Never reinsert a retired prompt or
 * recreate a submission from the visible description of a page command. */
export function beginQueueReview(state: QueueState) {
  const token = Symbol();
  state.queueReviewOwner = token;
  const removed = new Set<QueueItem>();
  const live = (item: QueueItem) => state.queueReviewOwner === token && state.messageQueue.includes(item);
  function neighbor(item: QueueItem, direction: -1 | 1) {
    if (!live(item) || removed.has(item)) return;
    const list = state.messageQueue;
    for (let i = list.indexOf(item) + direction; i >= 0 && i < list.length; i += direction) {
      const next = list[i]!;
      if (removed.has(next) || next.conversationId !== item.conversationId) continue;
      if (item.conversationId === null && (!item.submissionOwner || item.submissionOwner !== next.submissionOwner)) continue;
      return next;
    }
  }
  function editable(item: QueueItem) {
    return live(item) && !removed.has(item) && !item.pageCommand && !item.agentTask && !directImageForMessage(item)
      && (!item.displayContent || item.content === item.displayContent);
  }
  return {
    neighbor, editable,
    cancelled: (item: QueueItem) => removed.has(item),
    move(item: QueueItem, direction: -1 | 1) {
      const other = neighbor(item, direction);
      if (!other) return false;
      const list = state.messageQueue;
      const index = list.indexOf(item);
      list[list.indexOf(other)] = item;
      list[index] = other;
      return true;
    },
    edit(item: QueueItem, text: string) {
      const content = text.trim();
      if (!editable(item) || !content || directImageForMessage({ content }) || /^\/sum$/i.test(content)) return false;
      // Dispatch reuses the captured policy. Re-evaluate the edited wording
      // against its own materials without consulting the newly active tab.
      const original = item.readingPolicy;
      if (content !== item.content && item.pageContextEnabled && original && original.scope !== 'none') {
        const next = readingPolicyForTurn({ question: content, selection: item.selection, attachments: item.attachments });
        if (permitsSiteReading(next) && !permitsSiteReading(original)) return false;
        if (original.reason === 'explicit-local') next.reason = original.reason;
        item.readingPolicy = next;
      }
      if (content !== item.content) releaseQueuedSendGuard(state, item.id);
      item.content = item.displayContent = content;
      return true;
    },
    cancel(item: QueueItem) {
      if (!live(item) || removed.has(item)) return false;
      removed.add(item);
      return true;
    },
    undo(item: QueueItem) { return live(item) && removed.delete(item); },
    finish() {
      if (state.queueReviewOwner !== token) return;
      delete state.queueReviewOwner;
      if (removed.size) {
        for (const item of removed) if (state.messageQueue.includes(item)) releaseQueuedSendGuard(state, item.id);
        state.messageQueue = state.messageQueue.filter(item => !removed.has(item));
      }
      removed.clear();
    },
  };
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
      if (state!.lastQueuedSendId && ids.has(state!.lastQueuedSendId)) releaseQueuedSendGuard(state!, state!.lastQueuedSendId);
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
    if (isDisposed() || dispatch || isBusy() || state!.queueReviewOwner) return;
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
      if (isBusy() || state!.queueReviewOwner || head.pausedByRetry || !belongsTo(head, getConversationId())) {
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
    // The guarded item may be between dequeue and its send microtask.
    ownsLastClick() {
      const id = state.lastQueuedSendId;
      if (!id) return true;
      const item = dispatch?.id === id ? dispatch : state.messageQueue.find(entry => entry.id === id);
      return Boolean(item && (item.conversationId === null ? !getConversationId() : belongsTo(item, getConversationId())));
    },
    hasCommand(commandId: string): boolean {
      return dispatch?.commandId === commandId || state.messageQueue.some(item => item.commandId === commandId);
    },
    hasConversation(conversationId: string | undefined): boolean {
      return state.messageQueue.some(item => item.conversationId === conversationId);
    },
  });
}
