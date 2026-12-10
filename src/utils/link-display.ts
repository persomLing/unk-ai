const HTTP_URL_START = /^https?:\/\/[^/?#]/i;
const PLAIN_TEXT_URL = /(?<![\w+./@-])https?:\/\/(?:\[[\da-f:.]+\])?[^\s<>"'`\[\]{}\\，。；：！？、（）【】［］《》〈〉「」『』“”‘’｜|]*/gi;
const PREVIEW_URL = /https?:\/\/(?:\[[\da-f:.]+\])?[^\s<>"')\]），。；：！？、】》“”‘’｜|]*/gi;
const PREVIEW_IMAGE_REFERENCE = /\[\s*图片\s*(?:[:：]\s*https?:\/\/(?:\[[\da-f:.]+\])?[^\s\]]*(?:\s*\])?|\])/gi;

export function formatCompactUrlLabel(rawUrl: string, maxLength = 42): string {
  const value = rawUrl.trim();
  const limit = Number.isFinite(maxLength) ? Math.max(0, Math.floor(maxLength)) : 42;
  if (!limit || !HTTP_URL_START.test(value) || /[\s\\\x00-\x1f\x7f]/.test(value)) return '';

  let url: URL;
  try { url = new URL(value); } catch { return ''; }
  const host = url.host.replace(/^www\./i, '');
  let path = url.pathname.replace(/\/+$/, '');
  try { path = decodeURI(path).replace(/[\x00-\x1f\x7f]/g, ''); } catch { /* Keep the encoded path. */ }
  const label = host + path;
  if (label.length <= limit) return label;

  const lastSegment = path.slice(path.lastIndexOf('/') + 1);
  const compactPath = `${host}/…/${lastSegment}`;
  if (lastSegment && compactPath.length <= limit) return compactPath;

  const half = Math.ceil((limit - 1) / 2);
  const startLength = path && host.length + 2 < limit ? Math.max(host.length + 1, half) : half;
  const endLength = limit - 1 - startLength;
  const start = label.slice(0, startLength).replace(/[\uD800-\uDBFF]$/, '');
  const end = label.slice(label.length - endLength).replace(/^[\uDC00-\uDFFF]/, '');
  return `${start}…${end}`;
}

export function stripInlineUrlsForPreview(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(PREVIEW_IMAGE_REFERENCE, ' ').replace(PREVIEW_URL, ' ')
    .replace(/\(\s*\)|（\s*）|\[\s*\]|【\s*】/g, ' ')
    .replace(/([·|｜/、，,；;：:])(?:\s*[·|｜/、，,；;：:])+/g, '$1')
    .replace(/^[\s·|｜/、，,；;：:]+|[\s·|｜/、，,；;：:]+$/g, '')
    .replace(/\s+([，。；：！？、,.!?;:])/g, '$1').replace(/\s+/g, ' ');
}

function withoutSentencePunctuation(candidate: string): string {
  let depth = 0;
  let end = candidate.length;
  for (let index = 0; index < end; index += 1) {
    if (candidate[index] === '(') depth += 1;
    if (candidate[index] === ')') {
      if (depth === 0) { end = index; break; }
      depth -= 1;
    }
  }
  return candidate.slice(0, end).replace(/[.,!?;:]+$/, '');
}

export function linkifyPlainTextToHtml(text: string, escapeHtmlFn: (s: string) => string): string {
  let html = '';
  let start = 0;
  for (const match of text.matchAll(PLAIN_TEXT_URL)) {
    const url = withoutSentencePunctuation(match[0]);
    const label = formatCompactUrlLabel(url);
    if (!label) continue;
    const escapedUrl = escapeHtmlFn(url);
    html += escapeHtmlFn(text.slice(start, match.index));
    html += `<a class="inline-compact-link" href="${escapedUrl}" target="_blank" rel="noopener noreferrer nofollow" title="${escapedUrl}">${escapeHtmlFn(label)}</a>`;
    start = match.index + url.length;
  }
  return html + escapeHtmlFn(text.slice(start));
}
