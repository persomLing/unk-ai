import type { Attachment, Conversation, Message, SelectionSource } from '../../../types/domain.ts';
import type { VideoDraft } from '../composer/composer-submission.ts';
import type { RewoundCommand } from './rewound-command.ts';

type EditableMessage = Message & { requestSource?: Parameters<typeof normalizeDraftSource>[0] };
type EditableConversation = Omit<Conversation, 'messages'> & { messages: EditableMessage[] };
interface RewindDraft {
  text: string;
  videoDraft: VideoDraft | null;
  rewoundCommand: RewoundCommand | null;
  requestSource: ReturnType<typeof normalizeDraftSource>;
  attachments: Attachment[];
  selection: SelectionSource | null;
}
interface RewindOptions {
  getConversation(): EditableConversation | null | undefined;
  getConversationSkillId?(): string | undefined;
  getBlockReason?(message?: EditableMessage): string;
  applyDraft(draft: RewindDraft): void;
  saveConversation(conversation: EditableConversation): unknown;
  onChanged?(conversation: EditableConversation): void;
  timeoutMs?: number;
}

import { awaitWithTimeout } from '../../../utils/abortable.ts';
import { stripAutoVisualAttachments } from '../../../utils/attachments.ts';
import { VIDEO_FRAME_LABEL, VIDEO_NOTES_LABEL } from '../video-notes/video-notes-command.ts';
import { isSplitVideoQueueItem } from '../video-notes/video-draft-plan.ts';
import { hasVideoTranscript } from '../video-notes/video-request.ts';
import { normalizeDraftSource } from '../welcome/draft-source.ts';
import { captureRewoundCommand } from './rewound-command.ts';

/** One edit action captures its conversation before touching the draft or save queue. */
export function createMessageRewind({ getConversation, getConversationSkillId, getBlockReason = () => '', applyDraft,
  saveConversation, onChanged = () => {}, timeoutMs = 10000 }: RewindOptions) {
  let active: { conversation: EditableConversation } | null = null;

  async function rewind(messageId: string) {
    const conversation = getConversation();
    const messages = conversation?.messages;
    const index = Array.isArray(messages) ? messages.findIndex(message => message?.id === messageId && message.role === 'user') : -1;
    const message = index < 0 ? undefined : messages?.[index];
    const blocked = getBlockReason(message);
    if (blocked) return { ok: false, message: blocked };
    if (active) return { ok: false, message: '正在保存回退，请稍后编辑。' };
    if (!conversation || !messages || !message) return { ok: false };
    // Clone before truncating: pixels, document text and capture origin belong
    // to the removed question and must survive as an independent editable draft.
    const conversationSkillId = getConversationSkillId?.();
    const restoredAttachments = stripAutoVisualAttachments(message.attachments);
    const attachments = structuredClone(conversationSkillId
      ? restoredAttachments.filter(item => item.type !== 'skill' || item.skill?.id !== conversationSkillId)
      : restoredAttachments);
    const rewoundCommand = captureRewoundCommand(message, conversation.id);
    const request = rewoundCommand?.pageCommand;
    const videoDraft: VideoDraft | null = request?.target && !request.rejectionReason && !hasVideoTranscript(attachments)
      ? { target: structuredClone(request.target), illustration: request.illustration,
        ...(request.explicitTarget ? { explicitTarget: true } : {}),
        ...(isSplitVideoQueueItem(message, request) ? { splitQueueItem: true } : {}) } : null;
    const text = message.displayContent || message.content || '';
    const isDefaultVideoLabel = text.trim() === VIDEO_NOTES_LABEL || text.trim() === VIDEO_FRAME_LABEL;
    const draft: RewindDraft = { text: videoDraft && isDefaultVideoLabel ? '' : text,
      videoDraft,
      rewoundCommand: videoDraft ? null : rewoundCommand,
      requestSource: normalizeDraftSource(message.requestSource),
      attachments,
      selection: message.selection ? structuredClone(message.selection) : null };
    const retained = messages.slice(0, index);
    const ids = retained.map(message => message.id).join('\u0000');
    const operation = { conversation };
    active = operation;
    const isCurrent = () => active === operation && getConversation() === conversation
      && conversation.messages === retained && retained.map(message => message.id).join('\u0000') === ids;
    try {
      conversation.messages = retained;
      applyDraft(draft);
      onChanged(conversation);
      await awaitWithTimeout(Promise.resolve().then(() => saveConversation(conversation)), {
        timeoutMs, message: '保存回退超时，草稿已恢复，请保留当前侧栏并核对保存状态。',
      });
      const current = isCurrent();
      if (current) onChanged(conversation);
      return { ok: true, current };
    } finally {
      if (active === operation) active = null;
    }
  }
  return Object.freeze({ rewind });
}
