import type { Conversation, Message } from '../types/domain.ts';

type History = Pick<Conversation, 'contextSummary'> & { messages?: readonly Pick<Message, 'id' | 'role'>[] };

/** A summary is usable only inside the original prefix, before the active question. */
export function anchoredSummary(conversation: History | null | undefined, beforeAssistantId?: string | null) {
  const summary = conversation?.contextSummary;
  if (!summary?.throughMessageId || typeof summary.text !== 'string' || !summary.text.trim()) return null;
  const messages = conversation?.messages || [];
  const index = messages.findIndex(item => item.id === summary.throughMessageId);
  if (index < 0) return null;
  const end = beforeAssistantId ? messages.findIndex(item => item.id === beforeAssistantId) : -1;
  if (end >= 0 && (index >= end || (index === end - 1 && messages[index]?.role === 'user'))) return null;
  return { summary, index };
}

export function reconcileSummary(conversation: History, editedQuestionId?: string) {
  const anchor = anchoredSummary(conversation);
  if (!anchor || (editedQuestionId && anchor.summary.throughMessageId === editedQuestionId)) delete conversation.contextSummary;
}
