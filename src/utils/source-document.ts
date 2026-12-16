import type { SourceRange } from '../types/domain.ts';
import { awaitWithTimeout } from './abortable.ts';

export const MAX_DOCUMENT_CHARS = 50_000;
export const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024;
const formats = new Set(('ts tsx mts cts js jsx mjs cjs py pyi java kt kts go rs c cpp cc cxx h hpp cs php rb sh bash zsh ps1 sql '
  + 'css scss less vue svelte toml ini conf cfg graphql gql proto tex r swift dart json jsonc yaml yml xml').split(' '));

export function isSourceDocument(name: string) {
  return /^(dockerfile|makefile)$/i.test(name) || (name.includes('.') && formats.has(name.split('.').pop()!.toLowerCase()));
}

export async function readSourceDocument(file: File, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (file.size > MAX_DOCUMENT_BYTES) throw new Error('文档不能超过 5 MB。');
  const bytes = await awaitWithTimeout(file.arrayBuffer(), { signal, message: '读取源码超时，请重试。' });
  signal?.throwIfAborted();
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw new Error('无法解码源码，请另存为 UTF-8 纯文本后重试。'); }
  if (text.includes('\0')) throw new Error('文件包含二进制内容，请选择 UTF-8 纯文本。');
  if (!text.trim()) throw new Error('这个文件没有可读取的文字。');

  // Keep original CRLF, indentation and blank lines. Index before applying the selection budget.
  const starts = new Uint32Array(text.length + 1);
  let lines = 1, defaultEnd = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '\r' && text[i] !== '\n') continue;
    if (text[i] === '\r' && text[i + 1] === '\n') i++;
    if (i + 1 <= MAX_DOCUMENT_CHARS) defaultEnd = lines;
    if (i + 1 < text.length) starts[lines++] = i + 1;
  }
  if (text.length <= MAX_DOCUMENT_CHARS) defaultEnd = lines;
  function select(start: number, end: number) {
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start || end > lines) {
      throw new Error('请输入有效的起止行号，范围为 1 至 ' + lines + '。');
    }
    const from = starts[start - 1]!, to = end === lines ? text.length : starts[end]!;
    if (to - from > MAX_DOCUMENT_CHARS) throw new Error('所选内容超过 5 万字符，请缩小行范围。');
    const selected = text.slice(from, to);
    if (!selected.trim()) throw new Error('所选行只有空白，请调整范围。');
    const sourceRange: SourceRange = { version: 1, start, end, lines };
    return { id: crypto.randomUUID(), type: 'document' as const, name: file.name, size: file.size,
      mime: file.type || 'text/plain', sourceRange, text: selected, chars: selected.length, truncated: false };
  }
  return { name: file.name, lines, defaultEnd: defaultEnd || 1, select };
}

export function sourceRangeLabel(range?: SourceRange): string {
  if (range?.version !== 1 || ![range.start, range.end, range.lines].every(Number.isSafeInteger)
    || range.start < 1 || range.end < range.start || range.end > range.lines) return '';
  return '第 ' + range.start + '–' + range.end + ' 行 / 共 ' + range.lines + ' 行';
}
