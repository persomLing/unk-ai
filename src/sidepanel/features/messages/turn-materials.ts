import type { Message, PageContext, PageSource } from '../../../types/domain.ts';
import { citationAnchorsForPage, pdfCitationPageCount } from '../../../utils/reading-context.ts';
import { sourceMatchesPage } from '../../../utils/turn-source.ts';
import { articleQuotes } from './article-quote-draft.ts';

export type Material = {
  label: string;
  title: string;
  detail: string;
  url?: string;
  excerpt?: string;
  text?: string;
  capturedAt?: string;
};

export function materialLink(raw: unknown) {
  if (!raw || typeof raw !== 'string') return undefined;
  try {
    const url = new URL(raw);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : undefined;
  } catch { return undefined; }
}

/** A URL alone cannot identify the capture that supplied the model's paragraph index. */
export function replyPage(question?: Message, reply?: Message, page?: PageContext | null) {
  if (reply?.role !== 'assistant' || question?.role !== 'user' || question.pageContextEnabled === false) return null;
  const source = question.pageSource || reply.pageSource;
  if (!source?.url || !page?.capturedAt || !source.capturedAt || !sourceMatchesPage(source, page)) return null;
  if ([question.pageSource, reply.pageSource].some(item => item && (
    !sourceMatchesPage(item, page) || (item.tabId != null && item.tabId !== page.tabId)
    || item.bodyStatus === 'unavailable' || item.readStatus === 'search-summary'
  ))) return null;
  if (page.bodyStatus === 'unavailable' || !page.text?.trim()) return null;
  return page;
}

export function citationContextForPage(page?: PageContext | null) {
  if (!page) return null;
  const pdf = page.structure?.pdf;
  if (pdf) {
    const pdfPages = pdfCitationPageCount(pdf);
    return pdfPages ? { pdfPages } : null;
  }
  const anchors = citationAnchorsForPage(page.anchors);
  return anchors.length ? { anchors } : null;
}

function sourceMaterial(source: PageSource, page?: PageContext | null): Material {
  const url = materialLink(source.url);
  const title = source.title || url || '未命名来源';
  const detail = source.unavailable || source.bodyStatus === 'unavailable' ? '正文不可用'
    : page ? '已提取正文'
    : source.readStatus === 'search-summary' ? '搜索摘要'
    : source.readStatus === 'body' || source.bodyStatus === 'read' ? '已读正文' : '仅保留来源信息';
  return {
    label: page ? '本轮页面' : '网页', title, url, capturedAt: source.capturedAt,
    detail: [detail, source.readError ? '补读暂不可用' : '', (page?.truncated || source.truncated) ? '已截断' : ''].filter(Boolean).join(' · '),
    text: page?.text,
  };
}

/** References point at data already in this turn. No page body is added to message storage. */
export function turnMaterials(question: Message | undefined, reply: Message, page: PageContext | null) {
  const rows: Material[] = [];
  const user = question?.role === 'user' ? question : undefined;
  const primary = user?.pageContextEnabled === false ? null : user?.pageSource || reply.pageSource;
  const sources = Array.isArray(reply.sources) ? reply.sources : [];
  if (primary?.url) {
    const copy = sources.find(source => source.url === primary.url);
    rows.push(sourceMaterial({ ...copy, ...primary }, page));
  }
  for (const source of sources) {
    if (source?.url && source.url !== primary?.url) rows.push(sourceMaterial(source));
  }
  const selected = user?.selection || reply.selectionUsed;
  const web = selected?.source === 'conversation' ? selected.webpageSelection : selected;
  if (web?.text) rows.push({ label: '网页选区', title: web.title || '选中文字', url: materialLink(web.url),
    detail: web.text.length + ' 字符', excerpt: web.text });
  if (selected?.source === 'conversation') {
    for (const quote of articleQuotes(selected)) rows.push({ label: '回答引用', title: quote.heading || quote.title || '对话原文',
      detail: quote.textTruncated ? '已截断' : '本轮引用', excerpt: quote.text });
  }
  for (const file of user?.attachments || []) {
    if (file.type === 'document') {
      const text = typeof file.text === 'string' ? file.text : '';
      rows.push({ label: '文档', title: file.name, detail: (text ? text.length + ' 字符' : '无可核对文字') + (file.truncated ? ' · 已截断' : ''), text });
    } else {
      const label = file.type === 'image' ? '图片' : file.type === 'skill' ? '技能' : '视频字幕';
      rows.push({ label, title: file.name || label, detail: file.type === 'image' && file.loadError ? '载入失败' : '随问题附带' });
    }
  }
  for (const item of reply.visualContextSummary?.items || []) {
    rows.push({ label: '视觉资料', title: item.label || '页面图片', detail: item.truncated ? '部分可见' : '已读取' });
  }
  return rows;
}

/** Materials not already represented in the reply's source list or visual evidence summary. */
export function extraTurnMaterials(question: Message | undefined, reply: Message, page: PageContext | null, baseRows?: Material[]): Material[] {
  const rows = baseRows ?? turnMaterials(question, reply, page);
  const coveredUrls = new Set(
    (Array.isArray(reply.sources) ? reply.sources : [])
      .map(source => materialLink(source?.url))
      .filter((url): url is string => Boolean(url)),
  );
  const hasVisualSummary = Boolean(reply.visualContextSummary?.items?.length);
  return rows.filter(row => {
    if (row.label === '视觉资料' && hasVisualSummary) return false;
    if ((row.label === '网页' || row.label === '本轮页面') && row.url && coveredUrls.has(row.url)) return false;
    return true;
  });
}

/** Match literal quotations only. A duplicate or a partial search could silently select the wrong document. */
export function uniquePassage(rows: Material[], quote: string) {
  if (quote.length < 12 || quote.length > 240 || !/[\p{L}]/u.test(quote)) return null;
  let budget = 500_000;
  let hit: { row: Material; excerpt: string } | null = null;
  for (const row of rows) {
    if (!row.text) continue;
    budget -= row.text.length;
    if (budget < 0) return null;
    const index = row.text.indexOf(quote);
    if (index < 0) continue;
    if (hit || row.text.indexOf(quote, index + 1) !== -1) return null;
    const start = Math.max(index - 64, 0), end = index + quote.length + 64;
    hit = { row, excerpt: (start ? '…' : '') + row.text.slice(start, end) + (end < row.text.length ? '…' : '') };
  }
  return hit;
}
