import { decodeTemplates, TEMPLATE_KEY, writeTemplate } from './prompt-templates.ts';
import type { PromptTemplate } from './prompt-templates.ts';
import { decodeWelcomeTopics, saveWelcomeTopic, WELCOME_TOPICS_KEY } from '../sidepanel/features/welcome/topic-preferences.ts';
import type { WelcomeTopic } from '../sidepanel/features/welcome/topic-preferences.ts';

export type Entry = PromptTemplate & { topic?: WelcomeTopic };
export function joinPrompts(templates: PromptTemplate[], topics: readonly WelcomeTopic[]): Entry[] {
  return [...templates, ...topics.map(topic => ({
    id:'topic:' + topic.id, title:topic.title, subtitle:topic.subtitle, text:topic.prompt, topic,
    ...(!topic.contextual ? {independent:true as const} : {}), ...(!topic.hidden ? {home:true as const} : {}), ...(topic.menu ? {menu:true as const} : {}),
  }))];
}

export function promptEntries(data: Record<string,unknown>) {
  return joinPrompts(decodeTemplates(data[TEMPLATE_KEY]), decodeWelcomeTopics(data[WELCOME_TOPICS_KEY]));
}

export function homeTopics(items: Entry[]): WelcomeTopic[] {
  return items.filter(item => item.home).map(item => item.topic ?? {
    id:'tpl-' + item.id, title:item.title, subtitle:item.subtitle || '', prompt:item.text,
  });
}

// Keep v1 IDs, capacity and stale-write guards, including same-name records across stores.
export async function savePrompt(previous: Entry | undefined, next: PromptTemplate | null, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!previous?.topic) return writeTemplate(previous, next);
  return saveWelcomeTopic({storage:chrome.storage.local, signal, previous:previous.topic,
    next:next && {id:previous.topic.id, title:next.title, subtitle:next.subtitle || '', prompt:next.text,
      ...(next.home ? {} : {hidden:true}), ...(next.independent ? {} : {contextual:true}), ...(next.menu ? {menu:true} : {})}});
}
