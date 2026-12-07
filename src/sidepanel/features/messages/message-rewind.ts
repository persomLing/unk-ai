import type { Attachment, Conversation, Message, SelectionSource } from '../../../types/domain.ts';
import type { RewoundCommand } from './rewound-command.ts';

type EditableMessage = Message & { requestSource?: Parameters<typeof normalizeDraftSource>[0] };
type EditableConversation = Omit<Conversation, 'messages'> & { messages: EditableMessage[] };
interface RewindDraft {
  text: string;
  rewoundCommand: RewoundCommand | null;
  requestSource: ReturnType<typeof normalizeDraftSource>;
  attachments: Attachment[];
  selection: SelectionSource | null;
}
interface RewindOptions {
  getConversation(): EditableConversation | null | undefined;
  getBlockReason?(): string;
  applyDraft(draft: RewindDraft): void;
  saveConversation(conversation: EditableConversation): unknown;
  onChanged?(conversation: EditableConversation): void;
  timeoutMs?: number;
}

import { awaitWithTimeout } from '../../../utils/abortable.js';
import { stripAutoVisualAttachments } from '../../../utils/attachments.js';
import { normalizeDraftSource } from '../welcome/draft-source.js';
import { captureRewoundCommand } from './rewound-command.js';

/** One edit action captures its conversation before touching the draft or save queue. */
export function createMessageRewind({ getConversation, getBlockReason = () => '', applyDraft,
  saveConversation, onChanged = () => {}, timeoutMs = 10000 }: RewindOptions) {
  let active: { conversation: EditableConversation } | null = null;

  async function rewind(messageId: string) {
    const blocked = getBlockReason();
    if (blocked) return { ok: false, message: blocked };
    if (active) return { ok: false, message: '正在保存回退，请稍后编辑。' };
    const conversation = getConversation();
    const messages = conversation?.messages;
    if (!Array.isArray(messages)) return { ok: false };
    const index = messages.findIndex(message => message?.id === messageId && message.role === 'user');
    if (index < 0) return { ok: false };
    const message = messages[index]!;
    // Clone before truncating: pixels, document text and capture origin belong
    // to the removed question and must survive as an independent editable draft.
    const draft = { text: message.displayContent || message.content || '',
      rewoundCommand: captureRewoundCommand(message, conversation!.id),
      requestSource: normalizeDraftSource(message.requestSource),
      attachments: structuredClone(stripAutoVisualAttachments(message.attachments)),
      selection: message.selection ? structuredClone(message.selection) : null };
    const retained = messages.slice(0, index);
    const ids = retained.map(message => message.id).join('\u0000');
    const operation = { conversation: conversation! };
    active = operation;
    const isCurrent = () => active === operation && getConversation() === conversation
      && conversation!.messages === retained && retained.map(message => message.id).join('\u0000') === ids;
    try {
      conversation!.messages = retained;
      applyDraft(draft);
      onChanged(conversation!);
      await awaitWithTimeout(Promise.resolve().then(() => saveConversation(conversation!)), {
        timeoutMs, message: '保存回退超时，草稿已恢复，请保留当前侧栏并核对保存状态。',
      });
      const current = isCurrent();
      if (current) onChanged(conversation!);
      return { ok: true, current };
    } finally {
      if (active === operation) active = null;
    }
  }
  return Object.freeze({ rewind });
}
