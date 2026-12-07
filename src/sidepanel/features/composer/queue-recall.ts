import type { Attachment, PageCommandRequest, SelectionSource } from '../../../types/domain.ts';

type QueueCommand = PageCommandRequest & { illustration?: import('../video-notes/video-request.js').VideoIllustrationMode };
type DraftSourceInput = Parameters<typeof normalizeDraftSource>[0];
type QueueItem = {
  content?: string;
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
  draftSource?: ReturnType<typeof normalizeDraftSource>;
  rewoundCommand?: unknown;
  videoDraft?: { target: QueueCommand['target'] | null | undefined; illustration: NonNullable<QueueCommand['illustration']> } | null;
  suppressedWebSelection?: unknown;
}

interface RecallOptions {
  state: RecallState;
  input: Pick<HTMLTextAreaElement, 'readOnly'>;
  pastedText: { getPrompt(): string; setValue(value: string): unknown; getValue(): string };
  notify(message: string): unknown;
  setPageSelection(selection: SelectionSource | null): unknown;
}

import { normalizeDraftSource } from '../welcome/draft-source.js';

export function recallQueuedDraft({ state, input, pastedText, notify, setPageSelection }: RecallOptions): boolean {
  if (!state.messageQueue?.length || input.readOnly || state.preparingAttachments) return false;
  if (pastedText.getPrompt().trim() || state.attachments.length || state.pageSelection?.text || state.webpageSelection?.text) {
    notify('请先处理当前草稿，再撤回排队消息。');
    return false;
  }
  const item = state.messageQueue.shift()!;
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
