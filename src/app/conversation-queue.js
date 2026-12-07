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
} = {}) {
  if (!state) throw new TypeError('Conversation queue requires state.');
  if (typeof send !== 'function') throw new TypeError('Conversation queue requires a sender.');
  if (!Array.isArray(state.messageQueue)) state.messageQueue = [];
  let dispatch = null;
  let generation = 0;

  const notify = () => { try { onChange(); } catch {} };

  function enqueue(item) {
    state.messageQueue.push(item);
    return item;
  }

  function clear() {
    generation += 1;
    state.messageQueue = [];
  }

  function bindConversation(owner, conversationId) {
    for (const item of state.messageQueue) {
      if (item.conversationId === null && item.submissionOwner === owner) {
        item.conversationId = conversationId;
        delete item.submissionOwner;
      }
    }
  }

  function process() {
    if (isDisposed() || dispatch || isBusy()) return;
    const index = state.messageQueue.findIndex(item => !item.dispatchFailed);
    if (index < 0) return;
    const head = state.messageQueue[index];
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
    state.messageQueue.splice(index, 1);
    notify();
    void Promise.resolve().then(() => {
      if (isDisposed() || currentGeneration !== generation) return true;
      if (isBusy() || (Object.hasOwn(head, 'conversationId') && head.conversationId !== getConversationId())) {
        state.messageQueue.splice(index, 0, head);
        notify();
        return true;
      }
      let restored = false;
      return Promise.resolve(send(head.content, { ...head, fromQueue: true, onDraftRestored: () => { restored = true; } }))
        .then(accepted => accepted || restored);
    }).catch(() => false).then(accepted => {
      if (!accepted && !isDisposed() && currentGeneration === generation) {
        state.messageQueue.splice(index, 0, { ...head, dispatchFailed: true });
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
    hasConversation(conversationId) {
      return state.messageQueue.some(item => item.conversationId === conversationId);
    },
  });
}
