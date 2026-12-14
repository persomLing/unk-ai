import type { Attachment, PageCommandRequest, SelectionSource } from '../../../types/domain.ts';

type QueueCommand = PageCommandRequest & { illustration?: import('../video-notes/video-request.ts').VideoIllustrationMode };
type DraftSourceInput = Parameters<typeof normalizeDraftSource>[0];
type QueueItem = {
  content?: string;
  displayContent?: string;
  requestSource?: DraftSourceInput;
  pageCommand?: QueueCommand;
  attachments?: Attachment[];
  selection?: SelectionSource | null;
};

interface RecallState {
  messageQueue: QueueItem[];
  preparingAttachments?: boolean;
  attachments: Attachment[];
  pageSelection?: Pick<SelectionSource, 'text'> | null;
  webpageSelection?: Pick<SelectionSource, 'text'> | null;
  draft?: string;
  lastSentFingerprint?: string;
  draftSource?: ReturnType<typeof normalizeDraftSource>;
  rewoundCommand?: unknown;
  videoDraft?: import('./composer-submission.ts').VideoDraft | null;
  suppressedWebSelection?: unknown;
}

interface RecallOptions {
  state: RecallState;
  input: Pick<HTMLTextAreaElement, 'readOnly'>;
  pastedText: { getPrompt(): string; setValue(value: string): unknown; getValue(): string };
  notify(message: string): unknown;
  setPageSelection(selection: SelectionSource | null): unknown;
}

import { editableVideoDraft } from '../video-notes/video-draft-plan.ts';
import { captureVideoRequest } from '../video-notes/video-request.ts';
import { normalizeDraftSource } from '../welcome/draft-source.ts';

export function recallQueuedDraft({ state, input, pastedText, notify, setPageSelection }: RecallOptions): boolean {
  if (!state.messageQueue?.length || input.readOnly || state.preparingAttachments) return false;
  if (pastedText.getPrompt().trim() || state.attachments.length || state.pageSelection?.text || state.webpageSelection?.text) {
    notify('请先处理当前草稿，再撤回排队消息。');
    return false;
  }
  const item = state.messageQueue[0]!;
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
  state.messageQueue.shift();
  // Recalling the most recent item explicitly revokes its duplicate-click guard.
  if (!state.messageQueue.length) state.lastSentFingerprint = '';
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
