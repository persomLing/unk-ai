import type { Message } from '../types/domain.ts';

// Match unsupported Bilibili video paths and short links too. Silently
// substituting the active tab would summarize a different source.
const VIDEO_LINK = /(?:https?:\/\/|(?<![\w./]))(?:(?:(?:www|m)\.)?(?:bilibili\.com\/video|youtube\.com)|youtu\.be|(?:www\.)?b23\.tv)\/[^\s)）\]】"'<>，。；！？、：,;]*/gi;

export function videoInputLinks(text: string) {
  return [...text.matchAll(VIDEO_LINK)];
}

export function withoutVideoLink(text: string, link?: RegExpMatchArray) {
  if (!link || link.index === undefined) return text.trim();
  const before = text.slice(0, link.index).trimEnd();
  const after = text.slice(link.index + link[0].length).trimStart().replace(/^[，。；！？、：]+/, '');
  return (before + ' ' + after).trim();
}

/** Keep the editable link local, including on retries of previously saved turns. */
export function modelQuestionText(message: Pick<Message, 'pageCommand'>, text: string) {
  if (message.pageCommand?.kind !== 'video-notes') return text;
  const link = videoInputLinks(text)[0];
  return link ? withoutVideoLink(text, link) || '整理当前视频的笔记' : text;
}
