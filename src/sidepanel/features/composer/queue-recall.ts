import type { Attachment, PageCommandRequest, SelectionSource } from '../../../types/domain.ts';
import { queuePreviewIndex, releaseQueuedSendGuard } from '../../../app/conversation-queue.ts';

type QueueCommand = PageCommandRequest & { illustration?: import('../video-notes/video-request.ts').VideoIllustrationMode };
type DraftSourceInput = Parameters<typeof normalizeDraftSource>[0];
type QueueItem = {
  id?: string;
  conversationId?: string | null;
  content?: string;
  displayContent?: string;
  requestSource?: DraftSourceInput;
  pageCommand?: QueueCommand;
  attachments?: Attachment[];
  selection?: SelectionSource | null;
};

interface RecallState {
  conversation?: { id: string } | null;
  messageQueue: QueueItem[];
  preparingAttachments?: boolean;
  attachments: Attachment[];
  pageSelection?: Pick<SelectionSource, 'text'> | null;
  webpageSelection?: Pick<SelectionSource, 'text'> | null;
  draft?: string;
  lastSentFingerprint?: string;
  lastQueuedSendId?: string;
  draftSource?: ReturnType<typeof normalizeDraftSource>;
  rewoundCommand?: unknown;
  videoDraft?: import('./composer-submission.ts').VideoDraft | null;
  suppressedWebSelection?: unknown;
}

interface RecallOptions {
  item?: QueueItem;
  state: RecallState;
  input: Pick<HTMLTextAreaElement, 'readOnly'>;
  pastedText: { getPrompt(): string; setValue(value: string): unknown; getValue(): string };
  notify(message: string): unknown;
  setPageSelection(selection: SelectionSource | null): unknown;
}

import { editableVideoDraft } from '../video-notes/video-draft-plan.ts';
import { captureVideoRequest } from '../video-notes/video-request.ts';
import { normalizeDraftSource } from '../welcome/draft-source.ts';

export function recallQueuedDraft({ state, input, pastedText, notify, setPageSelection, item: selected }: RecallOptions): boolean {
  if (!state.messageQueue?.length || input.readOnly || state.preparingAttachments) return false;
  if (pastedText.getPrompt().trim() || state.attachments.length || state.pageSelection?.text || state.webpageSelection?.text) {
    notify('请先处理当前草稿，再撤回排队消息。');
    return false;
  }
  const index = selected ? state.messageQueue.indexOf(selected) : queuePreviewIndex(state.messageQueue, state.conversation?.id);
  if (index < 0) return false;
  const item = state.messageQueue[index]!;
  if (item.conversationId && item.conversationId !== state.conversation?.id) {
    notify('请返回原会话再撤回这条消息。');
    return false;
  }
  let videoDraft = null;
  if (item.pageCommand?.kind === 'video-notes') {
    try {
      const request = captureVideoRequest(item.pageCommand);
      videoDraft = editableVideoDraft({ ...item, content: item.content || '' }, request, item.attachments);
    } catch (error) {
      notify((error as Error).message);
      return false;
    }
  }
  state.messageQueue.splice(index, 1);
  if (item.id) releaseQueuedSendGuard(state, item.id);
  else if (!state.lastQueuedSendId && index === state.messageQueue.length) state.lastSentFingerprint = ''; // Legacy items without IDs.
  pastedText.setValue((videoDraft && item.displayContent) || item.content || '');
  state.draft = pastedText.getValue();
  state.draftSource = normalizeDraftSource(item.requestSource);
  state.rewoundCommand = null;
  state.videoDraft = videoDraft;
  state.attachments = item.attachments || [];
  state.suppressedWebSelection = null;
  setPageSelection(item.selection || null);
  return true;
}
