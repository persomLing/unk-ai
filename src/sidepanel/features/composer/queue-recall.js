import { normalizeDraftSource } from '../welcome/draft-source.js';

export function recallQueuedDraft({ state, input, pastedText, notify, setPageSelection }) {
  if (!state.messageQueue?.length || input.readOnly || state.preparingAttachments) return false;
  if (pastedText.getPrompt().trim() || state.attachments.length || state.pageSelection?.text || state.webpageSelection?.text) {
    notify('请先处理当前草稿，再撤回排队消息。');
    return false;
  }
  const item = state.messageQueue.shift();
  pastedText.setValue(item.content || '');
  state.draft = pastedText.getValue();
  state.draftSource = normalizeDraftSource(item.requestSource);
  state.rewoundCommand = null;
  state.videoDraft = item.pageCommand?.kind === 'video-notes' && !item.pageCommand.rejectionReason
    ? { target: structuredClone(item.pageCommand.target), illustration: item.pageCommand.illustration || 'off' }
    : null;
  state.attachments = item.attachments || [];
  state.suppressedWebSelection = null;
  setPageSelection(item.selection || null);
  return true;
}
