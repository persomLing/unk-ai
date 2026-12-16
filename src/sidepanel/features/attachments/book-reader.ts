import { Unzip, UnzipInflate } from 'fflate';
import { awaitWithTimeout } from '../../../utils/abortable.ts';
import { MAX_DOCUMENT_BYTES, MAX_DOCUMENT_CHARS } from '../../../utils/source-document.ts';

export type BookPart = { name: string; read(range: string): string };
const MAX_COLUMNS = 16_384;
const MAX_PART_BYTES = 8 * 1024 * 1024;
const MAX_TEXT_BYTES = 24 * 1024 * 1024;

function address(cell: string) {
  const match = /^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(cell.toUpperCase());
  const x = [...(match?.[1] || '')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
  const y = Number(match?.[2]);
  if (!match || x > MAX_COLUMNS || y > 1_048_576) throw new Error('请输入单元格或矩形区域，例如 A1:D30。');
  return { x, y };
}

export function areaFilter(range: string) {
  if (!range.trim()) return () => true;
  const [start, end = start, ...extra] = range.split(':');
  const from = address(start!.trim()), to = address(end!.trim());
  if (extra.length || from.x > to.x || from.y > to.y) throw new Error('区域起止位置无效。');
  return (cell: string) => {
    const { x, y } = address(cell);
    return x >= from.x && y >= from.y && x <= to.x && y <= to.y;
  };
}

// A partial download can include a complete first worksheet. Do not offer it as a complete book.
function entryCount(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let end = bytes.length - 22; end >= Math.max(0, bytes.length - 65_557); end--) {
    if (view.getUint32(end, true) !== 0x06054b50 || end + 22 + view.getUint16(end + 20, true) !== bytes.length) continue;
    const directory = view.getUint32(end + 16, true);
    if (directory + view.getUint32(end + 12, true) !== end || directory + 4 > end
      || view.getUint32(directory, true) !== 0x02014b50) break;
    return view.getUint16(end + 10, true);
  }
  throw new Error('文档压缩包损坏或不完整，请检查文件。');
}

export async function unpackBook(file: File, signal: AbortSignal) {
  signal.throwIfAborted();
  if (file.size > MAX_DOCUMENT_BYTES) throw new Error('文件不能超过 5 MB。');
  const bytes = new Uint8Array(await awaitWithTimeout(file.arrayBuffer(), { signal, message: '读取文档超时，请重试。' }));
  signal.throwIfAborted();
  const count = entryCount(bytes);
  const files = new Map<string, string>();
  const seen = new Set<string>();
  let total = 0, pending = 0;
  const unzip = new Unzip(entry => {
    const name = entry.name;
    if (seen.has(name) || seen.size >= 1500 || /(^|\/)\.\.(\/|$)|^\/|\\/.test(name)) throw new Error('压缩包目录异常或文件过多。');
    seen.add(name);
    if (!/\.(xml|rels|opf|x?html?|ncx)$/i.test(name)) return;
    let size = 0, text = '';
    const decoder = new TextDecoder('utf-8', { fatal: true });
    pending++;
    entry.ondata = (error, data, final) => {
      if (error) {
        // UnzipInflate also forwards errors thrown by this callback.
        if (typeof error.code !== 'number') throw error;
        throw new Error('无法解压文档，请检查文件是否损坏或加密。');
      }
      size += data.length;
      total += data.length;
      if (size > MAX_PART_BYTES || total > MAX_TEXT_BYTES) throw new Error('文档解压内容过大，请拆分文件。');
      try { text += decoder.decode(data, { stream: !final }); }
      catch { throw new Error('文档内容无法按 UTF-8 解码，请另存文件后重试。'); }
      if (final) {
        files.set(name, text);
        pending--;
      }
    };
    entry.start();
  });
  unzip.register(UnzipInflate);
  for (let offset = 0; offset < bytes.length; offset += 4096) {
    if (offset % 131072 === 0) await new Promise(resolve => setTimeout(resolve, 0));
    signal.throwIfAborted();
    unzip.push(bytes.subarray(offset, offset + 4096), offset + 4096 >= bytes.length);
  }
  if (seen.size !== count || pending || !files.size) throw new Error('压缩包损坏或缺少文档正文。');
  return files;
}

const nodes = (root: Document | Element, name: string) => Array.from(root.getElementsByTagNameNS('*', name));
const attr = (el: Element, name: string) => el.getAttribute(name) || '';
const rel = (el: Element) => attr(el, 'r:id') || Array.from(el.attributes).find(a => a.localName === 'id' && a.prefix)?.value || '';
const hidden = (el: Element) => ['1', 'true'].includes(attr(el, 'hidden').toLowerCase());

function path(base: string, relative: string) {
  if (!relative) throw new Error('文档缺少正文链接。');
  const url = new URL(relative, 'https://book.invalid/' + base);
  if (url.origin !== 'https://book.invalid') throw new Error('不支持外部文档引用。');
  return decodeURIComponent(url.pathname.slice(1));
}

function cellText(el: Element) {
  // Rich-text runs contain visible text as well as phonetic guides (rPh).
  return nodes(el, 't').filter(t => t.parentElement?.localName !== 'rPh').map(t => t.textContent).join('');
}

function readSheet(doc: Document, strings: string[], include: (cell: string) => boolean) {
  const hiddenColumns = new Uint8Array(MAX_COLUMNS + 1);
  for (const col of nodes(doc, 'col').filter(hidden)) {
    const min = Number(attr(col, 'min')), max = Number(attr(col, 'max'));
    if (!Number.isInteger(min) || !Number.isInteger(max) || min < 1 || max < min || max > MAX_COLUMNS) {
      throw new Error('工作表隐藏列范围无效。');
    }
    hiddenColumns.fill(1, min, max + 1);
  }
  const lines: string[] = [];
  let length = 0;
  for (const row of nodes(doc, 'row')) {
    if (hidden(row)) continue;
    for (const cell of nodes(row, 'c')) {
      const id = attr(cell, 'r');
      if (!include(id) || hiddenColumns[address(id).x]) continue;
      const type = attr(cell, 't');
      let value = nodes(cell, 'v')[0]?.textContent;
      if (type === 's' && value) {
        const index = Number(value);
        if (!Number.isInteger(index) || strings[index] === undefined) throw new Error(id + ' 引用的共享文本缺失。');
        value = strings[index];
      } else if (type === 'inlineStr') value = cellText(cell);
      if (nodes(cell, 'f').length) value = '[公式缓存] ' + (value || '无缓存');
      if (!value) continue;
      const line = id + '  ' + value;
      length += line.length + (lines.length ? 1 : 0);
      if (length > MAX_DOCUMENT_CHARS) throw new Error('超过 5 万字符，请缩小区域。首个超限单元格 ' + id);
      lines.push(line);
    }
  }
  return lines.join('\n');
}

function chapterText(doc: Document) {
  const body = nodes(doc, 'body')[0];
  if (!body || body.hasAttribute('hidden') || attr(body, 'aria-hidden') === 'true') return '';
  for (const el of body.querySelectorAll('script,style,noscript,nav,template,iframe,object,embed,[hidden],[aria-hidden="true" i]')) el.remove();
  for (const el of body.querySelectorAll('blockquote,div,h1,h2,h3,h4,h5,h6,li,p,pre,section,td,th,tr')) {
    el.before('\n\n');
    el.append('\n\n');
  }
  for (const el of body.querySelectorAll('br')) el.replaceWith('\n');
  return (body.textContent || '').replace(/[ \t]*\r?\n[ \t]*/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function parseBook(files: Map<string, string>, kind: string): BookPart[] {
  function xml(key: string) {
    const raw = files.get(key);
    if (!raw || /<!ENTITY/i.test(raw)) throw new Error('缺失或不支持的文档部分：' + key);
    const doc = new DOMParser().parseFromString(raw, 'application/xml');
    if (nodes(doc, 'parsererror').length) throw new Error('文档结构损坏：' + key);
    return doc;
  }
  function relationships(base: string) {
    const key = base.replace(/([^/]+)$/, '_rels/$1.rels');
    return new Map(nodes(xml(key), 'Relationship').filter(e => attr(e, 'TargetMode') !== 'External')
      .map(e => [attr(e, 'Id'), path(base, attr(e, 'Target'))]));
  }
  if (kind === 'xlsx') {
    const base = 'xl/workbook.xml', links = relationships(base);
    const strings = files.has('xl/sharedStrings.xml') ? nodes(xml('xl/sharedStrings.xml'), 'si').map(cellText) : [];
    return nodes(xml(base), 'sheet').filter(s => !attr(s, 'state') || attr(s, 'state') === 'visible').map(sheet => ({
      name: attr(sheet, 'name'),
      read(range) {
        const include = areaFilter(range);
        return readSheet(xml(links.get(rel(sheet)) || ''), strings, include);
      },
    }));
  }
  if (kind === 'pptx') {
    const base = 'ppt/presentation.xml', links = relationships(base);
    // PowerPoint also includes section membership lists with numeric slide IDs but no relationship.
    return nodes(xml(base), 'sldId').filter(slide => rel(slide)).flatMap((slide, i) => {
      const name = '第 ' + (i + 1) + ' 页';
      try {
        const doc = xml(links.get(rel(slide)) || '');
        if (['0', 'false'].includes(attr(doc.documentElement, 'show').toLowerCase())) return [];
        const text = nodes(doc, 'p').map(p => nodes(p, 't').map(t => t.textContent).join('')).filter(Boolean).join('\n');
        return [{ name, read: () => text }];
      } catch (error) {
        // Let the user select a different page when an individual slide cannot be opened.
        return [{ name, read: (): string => { throw new Error(name + ' 无法读取。' + (error as Error).message); } }];
      }
    });
  }
  if (kind !== 'epub') throw new Error('不支持的文档格式。');
  const root = nodes(xml('META-INF/container.xml'), 'rootfile')[0];
  if (!root) throw new Error('EPUB 缺少目录。');
  const base = attr(root, 'full-path'), opf = xml(base);
  const links = new Map(nodes(opf, 'item').map(e => [attr(e, 'id'), attr(e, 'href')]));
  return nodes(opf, 'itemref').filter(e => attr(e, 'linear') !== 'no').map((ref, i) => {
    const key = path(base, links.get(attr(ref, 'idref')) || '');
    return { name: '第 ' + (i + 1) + ' 节 · ' + key.split('/').pop(), read: () => chapterText(xml(key)) };
  });
}
