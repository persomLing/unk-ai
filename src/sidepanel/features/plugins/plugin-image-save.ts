import type { Conversation, ImageAttachment, TurnRef } from '../../../types/domain.ts';
import type { ConversationRepository } from '../../../app/conversation-repository.ts';
import type { ConversationSaver } from '../storage/conversation-save.ts';
import type { updateConversationByStorage } from '../../../utils/conversation-store.ts';
import { awaitWithAbort } from '../../../utils/abortable.ts';

interface ImageSaveOptions {
  getConversation(): Conversation | null | undefined;
  saver: Pick<ConversationSaver, 'enqueue' | 'flush'>;
  updateConversation: typeof updateConversationByStorage;
  repository: Pick<ConversationRepository, 'get' | 'decorate'>;
  onSaved(saved: Conversation): void;
}

/** True when the latest turn in `conversation` is a completed reply owned by plugin `id`. */
export function canPluginAttachToReply(id: string, conversation: Partial<Conversation> | null | undefined): boolean {
  const messages = conversation?.messages;
  if (!Array.isArray(messages) || messages.length < 2) return false;
  const answer = messages.at(-1);
  const user = messages.at(-2);
  return Boolean(
    answer?.turnId && answer.runId && user && user.role === 'user' && user.pluginId === id
    && answer.role === 'assistant' && answer.pluginId === id && user.turnId === answer.turnId
    && answer.status === 'complete' && answer.terminalRunId === answer.runId,
  );
}

/** Capture before encoding. Apply a narrow mutation to the latest stored
 * record so that a background suggestion or title update survives. */
export function createPluginImageSaver({ getConversation, saver, updateConversation, repository, onSaved }: ImageSaveOptions) {
  return async (id: string, owner: AbortSignal, encode: () => Promise<ImageAttachment>) => {
    owner.throwIfAborted();
    const conversation = getConversation();
    const answer = conversation?.messages.at(-1);
    const user = conversation?.messages.at(-2);
    if (!conversation || !canPluginAttachToReply(id, conversation) || !answer?.turnId || !answer.runId || !user) {
      throw new Error('请先在此工作台完成一轮对话，再将图片保存到最新回答。');
    }
    const ref: TurnRef = { conversationId: conversation.id, userId: user.id, assistantId: answer.id,
      turnId: answer.turnId, runId: answer.runId };
    const { storageGeneration } = conversation;
    const { content } = answer;
    const signal = AbortSignal.any([owner, AbortSignal.timeout(30000)]);
    const changed = () => new Error('原回答或保存位置已变化，请重新核对。');
    function target(record: Conversation | null | undefined) {
      if (!record || record.id !== ref.conversationId || record.storageGeneration !== storageGeneration) return;
      const index = record.messages.findIndex(m => m.id === ref.assistantId);
      const message = record.messages[index], question = record.messages[index - 1];
      if (question?.role !== 'user' || question.id !== ref.userId || question.turnId !== ref.turnId || question.pluginId !== id
        || message?.role !== 'assistant' || message.pluginId !== id || message.turnId !== ref.turnId
        || message.runId !== ref.runId || message.terminalRunId !== ref.runId || message.status !== 'complete'
        || message.content !== content) return;
      return message;
    }
    const image = await awaitWithAbort(encode(), signal);
    signal.throwIfAborted();
    if (!target(getConversation()) || image.type !== 'image' || !image.id) throw changed();
    saver.flush();
    const pending = saver.enqueue(async () => {
      signal.throwIfAborted();
      if (!target(getConversation())) throw changed();
      const saved = await updateConversation(ref.conversationId, record => {
        signal.throwIfAborted();
        const message = target(record), visible = target(getConversation());
        if (!message || !visible) return false;
        const attachments = message.attachments || [];
        if (attachments.some(a => a.id === image.id)) return true;
        if (attachments.length >= 6) throw new Error('这条回答已附有 6 张图片，请改用下载。');
        message.attachments = [...attachments, image];
        message.runRevision = Math.max(message.runRevision || 0, visible.runRevision || 0) + 1;
        return true;
      }, { signal });
      signal.throwIfAborted();
      const persisted = target(saved), visible = target(getConversation());
      if (!saved || !persisted?.attachments?.some(a => a.id === image.id) || !visible) throw changed();
      // Keep hydrated previews. The durable copy may already point to images/.
      const attachments = [...(visible.attachments || [])];
      if (!attachments.some(a => a.id === image.id)) attachments.push(image);
      if (repository.get(ref)) repository.decorate(ref, { attachments });
      else visible.attachments = attachments;
      visible.runRevision = Math.max(visible.runRevision || 0, persisted.runRevision || 0);
      onSaved(saved);
      return saved.syncStatus;
    });
    return awaitWithAbort(pending, signal);
  };
}
