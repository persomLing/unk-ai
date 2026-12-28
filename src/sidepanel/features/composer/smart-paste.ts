import { isLongPastedText, PASTED_TEXT_CHAR_LIMIT } from '../messages/pasted-text-draft.ts';

export type PasteAction = {
  kind: 'url' | 'code' | 'text';
  label: string;
  action: string;
  replacement: string;
  selection?: [number, number];
};

function looksLikeCode(text: string) {
  return /^(?:export\s+)?(?:async\s+)?(?:function\s+[\w$]+\s*\(|(?:let|const|var)\s+[\w$]+\s*=|(?:def|class)\s+\w+.*[:{]|import\s+.*\s+from\s+|from\s+\S+\s+import\s+|(?:interface|type)\s+\w+\s*[={]|#include\s*[<"])/m.test(text)
    || /^(?:SELECT|INSERT INTO|UPDATE|DELETE FROM)\s+[\s\S]*\b(?:FROM|VALUES|WHERE|SET)\b/i.test(text)
    || /^<([a-z][\w-]*)\b[^>]*>[\s\S]*<\/\1>$/i.test(text)
    || (/[\r\n]/.test(text) && /[{;]\s*[\r\n]/.test(text) && /(?:=>|[(){}]|:\s*["'\d])/.test(text));
}

/** No URL resolution, clipboard reads or request routing. The suggestion only
 * describes a replacement for the text that was actually pasted. */
export function suggestPaste(text: string): PasteAction | null {
  if (text.length > PASTED_TEXT_CHAR_LIMIT) return null;
  const trimmed = text.trim();
  if (!trimmed || /^(?:\x60{3,}|~{3,})/.test(trimmed)) return null;
  if (/^https?:\/\//i.test(trimmed)) {
    if (/[\s<>\\]/.test(trimmed)) return null;
    let url: URL;
    try { url = new URL(trimmed); } catch { return null; }
    if (!url.hostname || url.password || url.username || /\[|\]/.test(url.hostname)) return null;
    const start = text.indexOf(trimmed) + 1;
    return { kind: 'url', label: '已粘贴网址', action: '转为 Markdown 链接',
      replacement: text.replace(trimmed, () => '[' + url.hostname + '](<' + trimmed + '>)'),
      selection: [start, start + url.hostname.length] };
  }
  if (looksLikeCode(trimmed)) {
    let size = 3;
    for (const run of text.matchAll(/\x60{3,}/g)) size = Math.max(size, run[0].length + 1);
    const fence = '\x60'.repeat(size);
    return { kind: 'code', label: '已粘贴代码', action: '包为代码块',
      replacement: fence + '\n' + text + (text.endsWith('\n') ? '' : '\n') + fence + '\n' };
  }
  if (!isLongPastedText(text)) return null;
  return { kind: 'text', label: '长文本已收起', action: '追加提炼要点',
    replacement: '请提炼以上材料的核心要点，保留关键数据和结论。' };
}

export function matchNativePaste(before: string, start: number, end: number, pasted: string, after: string) {
  return after === before.slice(0, start) + pasted + before.slice(end);
}
