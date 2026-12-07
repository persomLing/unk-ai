import type { Conversation } from '../types/domain.js';

type ReplyPaintEvent = { type?: string; conversationId?: unknown; assistantId?: unknown; runId?: unknown };
type ReplyPaintState = { conversation: Pick<Conversation, 'id' | 'messages'> | null; followToPage: boolean };
interface ReplyPaintOptions {
  state: ReplyPaintState;
  updateStreamingMessage(id: string): unknown;
  scheduleLayout(): unknown;
  refreshContextUsage(options: { beforeAssistantId: string }): unknown;
  scheduleFrame?: (callback: FrameRequestCallback) => unknown;
}

/** Coalesce streaming updates while preserving the latest event's owning run. */
export function createReplyPaintScheduler({
  state, updateStreamingMessage, scheduleLayout, refreshContextUsage,
  scheduleFrame = callback => requestAnimationFrame(callback),
}: ReplyPaintOptions) {
  let replyPaintPending = false;
  let latestReplyPaint: ReplyPaintEvent | null = null;
  return function scheduleReplyPaint(event: ReplyPaintEvent): void {
    if (state.conversation?.id !== event.conversationId) return;
    latestReplyPaint = event;
    if (replyPaintPending) return;
    replyPaintPending = true;
    scheduleFrame(() => {
      replyPaintPending = false;
      const pending = latestReplyPaint;
      latestReplyPaint = null;
      if (state.conversation?.id !== pending?.conversationId) return;
      const message = state.conversation!.messages.find(item => item.id === pending!.assistantId && item.runId === pending!.runId);
      if (!message) return;
      updateStreamingMessage(message.id);
      scheduleLayout();
      if (state.followToPage) refreshContextUsage({ beforeAssistantId: message.id });
    });
  };
}

interface ReplyButtonOptions {
  sendButton: Pick<HTMLButtonElement, 'addEventListener'>;
  stopButton: Pick<HTMLButtonElement, 'addEventListener'>;
  sendMessage(): unknown;
  stopActiveReply(): unknown;
  updateComposer(): unknown;
  renderConversation(): unknown;
  getAgentSlot(): { isBusy(): boolean; stop(reason: 'user'): unknown } | null | undefined;
  agentTaskRestart: { isPending(): boolean; cancel(): unknown };
}

export function bindComposerReplyButtons({
  sendButton, stopButton, sendMessage, stopActiveReply, updateComposer, renderConversation, getAgentSlot, agentTaskRestart,
}: ReplyButtonOptions): void {
  sendButton.addEventListener('click', () => sendMessage());
  stopButton.addEventListener('click', (event) => {
    // Send becomes Stop in the same position. A double-click's second click
    // still belongs to the send gesture, not a new cancellation command.
    if (event.detail > 1) return;
    if (agentTaskRestart.isPending()) agentTaskRestart.cancel();
    const agentSlot = getAgentSlot();
    if (agentSlot?.isBusy()) {
      void agentSlot.stop('user');
      return;
    }
    stopActiveReply();
    updateComposer();
    renderConversation();
  });
}
