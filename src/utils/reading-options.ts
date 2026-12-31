import type { Message } from '../types/domain.ts';
import { modelQuestionText } from './video-source-text.ts';

export type ReadingMode = 'basic' | 'auto' | 'deep';
type ReadingOptions = { version: 1; mode: ReadingMode; allowNetwork: boolean }
  | { version: 2; mode: ReadingMode; allowNetwork: boolean; networkPolicy: 'page-turn' | 'disabled' };
type ReadingOptionInput = { version?: number; mode?: ReadingMode; allowNetwork?: boolean; networkPolicy?: string };

/** Per-turn capabilities. Missing historical records deliberately stay basic. */
export function normalizeReadingOptions(value: ReadingOptionInput | null | undefined, fallback: ReadingMode = 'basic'): ReadingOptions {
  if (value?.version === 2) {
    const allowed = value.networkPolicy === 'page-turn' && value.allowNetwork === true;
    return { version: 2, mode: ['basic', 'auto', 'deep'].includes(value.mode!) ? value.mode! : fallback,
      allowNetwork: allowed, networkPolicy: allowed ? 'page-turn' : 'disabled' };
  }
  const mode = value?.version === 1 && ['basic', 'auto', 'deep'].includes(value.mode!) ? value.mode! : fallback;
  return { version: 1, mode, allowNetwork: value?.version === 1 && value.allowNetwork === true };
}

export function captureReadingHistory(messages: (Pick<Message, 'id' | 'role' | 'displayContent' | 'content' | 'pageCommand' | 'agentTask' | 'pageContextEnabled' | 'pageSource' | 'status'> & { mode?: string })[] = []) {
  return messages.slice(-12).filter(message => ['user', 'assistant'].includes(message?.role)).map(message => ({
    id: message.id, role: message.role, content: modelQuestionText(message, message.displayContent || message.content || '').slice(0, 2000),
    mode: message.mode, agentTask: message.agentTask === true, pageContextEnabled: message.pageContextEnabled,
    ...(message.pageSource ? { pageSource: { ...message.pageSource } } : {}),
    ...(message.status ? { status: message.status } : {}),
  }));
}

export function readingOptionsAtSubmission(_state: unknown, options: { readingOptions?: ReadingOptionInput; deep?: boolean }, enabled: boolean): ReadingOptions {
  if (!enabled) return normalizeReadingOptions(null);
  if (options.readingOptions) return normalizeReadingOptions(options.readingOptions);
  return normalizeReadingOptions({ version: 2,
    mode: options.deep === true ? 'deep' : 'auto',
    allowNetwork: true, networkPolicy: 'page-turn',
  }, 'auto');
}
