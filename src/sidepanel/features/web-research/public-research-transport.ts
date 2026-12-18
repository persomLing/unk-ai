type FetchOptions = { signal?: AbortSignal; deadlineAt?: number };
type SearchOptions = FetchOptions & { maxResults?: number };

import { requestPublicResearchPage } from '../../../utils/public-research-request.ts';
import { publicResearchUrl } from '../../../utils/public-research-url.ts';
import { PUBLIC_RESEARCH_TEXT_CHARS } from '../../../utils/public-research-limits.ts';
import { parseSearchResults } from './web-research.ts';

const MAX_BODY_CHARS = PUBLIC_RESEARCH_TEXT_CHARS;

function entities(value: string): string {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return value.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (whole, key: string) => {
    if (key[0] !== '#') return named[key.toLowerCase() as keyof typeof named] || whole;
    const number = key[1]!.toLowerCase() === 'x' ? parseInt(key.slice(2), 16) : parseInt(key.slice(1), 10);
    return number > 0 && number <= 0x10ffff ? String.fromCodePoint(number) : '';
  });
}

function textOf(value: string): string {
  return entities(value.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function structuredTextOf(value: string): string {
  const formatted = value
    .replace(/<h([1-6])\b[^>]*>/gi, (_match, level: string) => `\n\n${'#'.repeat(Number(level))} `)
    .replace(/<\/h[1-6]\s*>/gi, '\n\n')
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<\/li\s*>/gi, '\n')
    .replace(/<\/t[dh]\s*>\s*<t[dh]\b[^>]*>/gi, ' | ')
    .replace(/<\/?tr\b[^>]*>/gi, '\n')
    .replace(/<br\b[^>]*\/?>/gi, '\n')
    .replace(/<\/?(?:p|div|section|article|main|blockquote|pre|ul|ol|table|thead|tbody|tfoot|dl|dt|dd|hr|figure|figcaption|details|summary)\b[^>]*>/gi, '\n\n')
    .replace(/<[^>]*>/g, ' ');
  return entities(formatted)
    .replace(/\r\n?/g, '\n')
    .replace(/[^\S\n]+/g, ' ')
    .split('\n')
    .map(line => line.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function pageOf(raw: string, type: string): { title: string; content: string } {
  if (type.includes('text/plain')) return { title: '', content: raw.trim() };
  const title = textOf(raw.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1] || '').slice(0, 200);
  const inert = raw.replace(/<!--[\s\S]*?-->|<(head|script|style|nav|header|footer|form|aside|noscript|template|svg|canvas|iframe)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ');
  return { title, content: structuredTextOf(inert) };
}

/** Low-level public fallback: one model-selected query or page per call. It
 * neither chooses follow-up work nor controls the user's current browser tab. */
export function createPublicResearchTransport({ fetchImpl = globalThis.fetch } = {}) {
  if (typeof fetchImpl !== 'function') throw new TypeError('公开检索需要 fetch。');

  return Object.freeze({
    async search(query: unknown, options: SearchOptions = {}) {
      if (typeof query !== 'string' || !query.trim() || query.trim().length > 200) throw new TypeError('公开搜索查询无效。');
      const fixedQuery = query.trim();
      const response = await requestPublicResearchPage(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(fixedQuery)}`, { ...options, fetchImpl });
      options.signal?.throwIfAborted();
      const results = parseSearchResults(response.text).filter((item: { url: string }) => publicResearchUrl(item.url))
        .slice(0, Math.min(6, Math.max(1, Number(options.maxResults) || 6)));
      return { ok: true, engine: 'public-html', query: fixedQuery, results, truncated: response.truncated };
    },
    async fetch(url: unknown, options: FetchOptions = {}) {
      const response = await requestPublicResearchPage(url, { ...options, fetchImpl });
      options.signal?.throwIfAborted();
      const parsed = pageOf(response.text, response.type);
      if (parsed.content.length < 80) throw new Error('公开来源没有足够的可读取正文。');
      return { ok: true, url: response.url, requestedUrl: response.requestedUrl, title: parsed.title, content: parsed.content.slice(0, MAX_BODY_CHARS),
        truncated: response.truncated || parsed.content.length > MAX_BODY_CHARS, engine: 'public-html' };
    },
  });
}
