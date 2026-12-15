import DOMPurify from 'dompurify';
import { renderMarkdown } from '../../utils/markdown.ts';

export const MAX_MANUAL_BYTES = 262144;

export const MANUAL_SANITIZE_CONFIG = {
  ALLOWED_TAGS: [
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'p', 'br', 'hr', 'ul', 'ol', 'li', 'blockquote', 'pre', 'code',
    'strong', 'em', 's', 'del', 'a',
    'table', 'thead', 'tbody', 'tr', 'th', 'td',
    'details', 'summary', 'div', 'span',
  ] as string[],
  ALLOWED_ATTR: ['href', 'title', 'class', 'open', 'tabindex'] as string[],
  ALLOW_ARIA_ATTR: true,
  ALLOW_DATA_ATTR: false,
  ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|#)/i,
};

const utf8Encoder = new TextEncoder();

/** Validate a relative local Markdown path such as `MANUAL.md` or `docs/guide.md`. */
export function isValidRelativeManualPath(value: unknown): value is string {
  if (typeof value !== 'string' || !value || value.length > 120) return false;
  if (/[\u0000-\u001f\u007f]/.test(value) || value.includes('\\') || value.startsWith('/') || value.includes(':')) {
    return false;
  }
  if (!/\.(?:md|markdown)$/i.test(value)) return false;
  const segments = value.split('/');
  return segments.every(segment => Boolean(segment) && segment !== '.' && segment !== '..'
    && !segment.startsWith('.') && /^[A-Za-z0-9._-]+$/.test(segment));
}

/** Validate and normalize bounded UTF-8 Markdown text without control characters. */
export function normalizeManualText(raw: unknown): string {
  if (typeof raw !== 'string') throw new Error('操作手册必须是 Markdown 文本。');
  if (utf8Encoder.encode(raw).byteLength > MAX_MANUAL_BYTES) {
    throw new Error(`操作手册不能超过 ${Math.round(MAX_MANUAL_BYTES / 1024)} KiB。`);
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(raw)) {
    throw new Error('操作手册包含非文本控制字符。');
  }
  return raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

/** Format scalar version metadata into a compact `v...` pill label. */
export function formatVersionBadge(raw: unknown): string {
  if (typeof raw !== 'string' && typeof raw !== 'number') return '';
  const text = String(raw).trim();
  if (!text || text.length > 32 || /[\r\n]/.test(text)) return '';
  return /^[vV]/.test(text) ? `v${text.slice(1)}` : `v${text}`;
}

function findClosingBackticks(line: string, from: number, count: number): number {
  let i = from;
  while (i < line.length) {
    if (line[i] === '`') {
      let run = 0;
      while (i + run < line.length && line[i + run] === '`') run++;
      if (run === count) return i + run;
      i += run;
      continue;
    }
    i++;
  }
  return -1;
}

/** Strip HTML comments outside Markdown code blocks/spans for clean human preview without altering raw source. */
export function stripManualHtmlComments(markdown: string): string {
  const lines = markdown.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let fence: { char: '`' | '~'; len: number } | null = null;
  let inComment = false;

  for (const line of lines) {
    if (!inComment && fence) {
      out.push(line);
      const closeMatch = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (closeMatch && closeMatch[1]![0] === fence.char && closeMatch[1]!.length >= fence.len) {
        fence = null;
      }
      continue;
    }

    if (!inComment) {
      const openFence = /^ {0,3}(`{3,})[^`]*$/.exec(line) ?? /^ {0,3}(~{3,}).*$/.exec(line);
      if (openFence) {
        const marker = openFence[1]!;
        fence = { char: marker[0] as '`' | '~', len: marker.length };
        out.push(line);
        continue;
      }
    }

    let i = 0;
    let cleaned = '';
    let removedOnLine = false;

    while (i < line.length) {
      if (inComment) {
        removedOnLine = true;
        const closeIndex = line.indexOf('-->', i);
        if (closeIndex === -1) {
          i = line.length;
          break;
        }
        inComment = false;
        i = closeIndex + 3;
        continue;
      }

      if (line[i] === '`') {
        let count = 0;
        while (i + count < line.length && line[i + count] === '`') count++;
        const closeEnd = findClosingBackticks(line, i + count, count);
        if (closeEnd !== -1) {
          cleaned += line.slice(i, closeEnd);
          i = closeEnd;
        } else {
          cleaned += line.slice(i, i + count);
          i += count;
        }
        continue;
      }

      if (line.startsWith('<!--', i)) {
        inComment = true;
        removedOnLine = true;
        i += 4;
        continue;
      }

      cleaned += line[i]!;
      i++;
    }

    if (removedOnLine && !cleaned.trim()) continue;
    out.push(cleaned);
  }

  while (out.length > 0 && out[0] === '') out.shift();
  return out.join('\n');
}

/** Render local Markdown into a container using safe static sanitization and zero media tags. */
export function renderManualMarkdown(container: HTMLElement, markdown: unknown): void {
  const normalized = normalizeManualText(markdown);
  const visible = stripManualHtmlComments(normalized);
  const doc = container.ownerDocument;
  if (!visible.trim()) {
    const empty = doc.createElement('p');
    empty.className = 'manual-preview-empty';
    empty.textContent = '操作手册内容为空。';
    container.replaceChildren(empty);
    return;
  }

  const probe = typeof doc?.createElement === 'function' ? doc.createElement('template') : null;
  const canUseRealDom = Boolean(DOMPurify?.isSupported && probe && 'content' in probe);
  if (!canUseRealDom) {
    container.replaceChildren();
    container.textContent = visible;
    return;
  }

  const html = renderMarkdown(visible);
  const fragment = DOMPurify.sanitize(html, { ...MANUAL_SANITIZE_CONFIG, RETURN_DOM_FRAGMENT: true });
  for (const anchor of fragment.querySelectorAll('a')) {
    const href = anchor.getAttribute('href') || '';
    if (/^https?:/i.test(href)) {
      anchor.setAttribute('target', '_blank');
      anchor.setAttribute('rel', 'noopener noreferrer');
    } else if (!/^(?:mailto:|#)/i.test(href)) {
      anchor.removeAttribute('href');
    }
  }
  container.replaceChildren(fragment);
}
