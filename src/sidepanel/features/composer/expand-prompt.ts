import { beijingDate } from '../welcome/welcome-prompts.ts';

export function expandPrompt(text: string) {
  return text.replaceAll('{{北京时间}}', beijingDate(new Date()));
}
