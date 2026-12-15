import type { Conversation, Message } from '../types/domain.ts';

export const preferenceKeys = ['modelSelection', 'activeSkill', 'fundMode', 'activePluginId'] as const;

export function preferenceSnapshot(record: Conversation): string {
  return JSON.stringify(preferenceKeys.map(key => [Object.hasOwn(record, key), record[key]]));
}

/** A storage acknowledgement can arrive after the user has edited a preference again. */
export function copyPreferences(target: Conversation, source: Conversation, unchangedSince?: Conversation) {
  for (const key of preferenceKeys) {
    if (unchangedSince && JSON.stringify(target[key]) !== JSON.stringify(unchangedSince[key])) continue;
    if (source[key] === undefined) delete target[key];
    else Object.assign(target, { [key]: source[key] });
  }
}

/** Only supplement a retained answer. A retry, rewind or deletion never gains old messages. */
export function retainReplyImages(message: Message, stored: Message | undefined): Message {
  if (!stored || message.role !== 'assistant' || stored.role !== 'assistant' || stored.id !== message.id
    || !stored.runId || stored.runId !== message.runId || stored.terminalRunId !== stored.runId
    || stored.terminalRunId !== message.terminalRunId || stored.turnId !== message.turnId
    || stored.pluginId !== message.pluginId || stored.status !== message.status || stored.content !== message.content) return message;
  const missing = stored.attachments?.filter(item => item.type === 'image'
    && !message.attachments?.some(next => next.type === 'image' && next.id === item.id));
  if (!missing?.length) return message;
  return { ...message, attachments: [...(message.attachments ?? []), ...missing],
    runRevision: Math.max(message.runRevision ?? 0, stored.runRevision ?? 0) };
}
