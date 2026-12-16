import type { BookPart } from './book-reader.ts';
import { parseBook, unpackBook } from './book-reader.ts';
import { MAX_DOCUMENT_CHARS } from '../../../utils/source-document.ts';
import { icon } from '../../icons.ts';

export function selectBookText(parts: BookPart[], begin: number, end: number, range: string) {
  if (!Number.isInteger(begin) || !Number.isInteger(end) || begin < 0 || end >= parts.length || begin > end) {
    throw new Error('请检查起止顺序。');
  }
  let text = '';
  for (const part of parts.slice(begin, end + 1)) {
    const body = part.read(range);
    if (!body.trim()) continue;
    const section = '【' + part.name + '】\n' + body;
    const nextLength = text.length + (text ? 2 : 0) + section.length;
    if (nextLength > MAX_DOCUMENT_CHARS) throw new Error('到「' + part.name + '」超过 5 万字符，请缩小范围。');
    text += (text ? '\n\n' : '') + section;
  }
  if (!text) throw new Error('所选部分无可读文字。');
  return text;
}

export async function previewBook(file: File, kind: string, signal: AbortSignal) {
  const files = await unpackBook(file, signal);
  signal.throwIfAborted();
  const parts = parseBook(files, kind);
  if (!parts.length) throw new Error('没有可读取的可见内容。');
  const sheet = kind === 'xlsx';
  const dialog = document.createElement('dialog');
  dialog.className = 'app-dialog unk-modal book-preview-dialog';
  dialog.innerHTML = `<header class="unk-modal-header">
      <div><h2></h2><p class="unk-modal-subtitle"></p></div>
      <button type="button" class="icon-button unk-modal-close" data-modal-close aria-label="关闭弹窗">${icon('close')}</button>
    </header>
    <div class="unk-modal-body">
      <div class="book-controls-grid">
        <label class="book-control-field"><span></span><select></select></label>
        <label class="book-control-field"><span></span><select></select></label>
        <label class="book-control-field"><span>单元格范围</span><input placeholder="全部可见单元格，或 A1:D30" /></label>
      </div>
      <pre tabindex="0" aria-label="所选内容预览"></pre>
      <output class="book-char-count" aria-live="polite"></output>
    </div>
    <form method="dialog" class="unk-modal-footer">
      <button class="unk-btn-secondary" value="cancel">取消</button>
      <button class="unk-btn-primary" value="ok">添加所选内容</button>
    </form>`;

  dialog.querySelector('h2')!.textContent = file.name;
  dialog.querySelector('.unk-modal-subtitle')!.textContent = sheet
    ? '仅添加所选工作表的可见单元格。公式使用文件缓存值，日期可能为序列号。'
    : '按阅读顺序选择起止范围。仅提取文字，不含图片。';

  const [firstLabel, lastLabel, rangeLabel] = dialog.querySelectorAll<HTMLElement>('.book-control-field');
  const first = firstLabel!.querySelector('select')!;
  const last = lastLabel!.querySelector('select')!;
  const unit = kind === 'epub' ? '章节' : '页';
  firstLabel!.querySelector('span')!.textContent = sheet ? '工作表' : '起始' + unit;
  lastLabel!.querySelector('span')!.textContent = '结束' + unit;
  for (const [i, part] of parts.entries()) {
    first.add(new Option(part.name, String(i)));
    if (!sheet) last.add(new Option(part.name, String(i)));
  }
  const range = dialog.querySelector('input')!;
  const confirm = dialog.querySelector<HTMLButtonElement>('[value=ok]')!;
  lastLabel!.hidden = sheet;
  rangeLabel!.hidden = !sheet;
  last.selectedIndex = parts.length - 1;

  let text = '';
  let name = '';
  const preview = dialog.querySelector('pre')!;
  const output = dialog.querySelector('output')!;

  function render() {
    try {
      const begin = first.selectedIndex;
      const end = sheet ? begin : last.selectedIndex;
      text = selectBookText(parts, begin, end, range.value);
      const labels = sheet ? parts[begin]!.name + ' ' + range.value.trim()
        : parts[begin]!.name + (begin === end ? '' : ' 至 ' + parts[end]!.name);
      name = file.name + ' · ' + labels.trim();
      output.textContent = text.length.toLocaleString() + ' / 50,000 字符';
      preview.textContent = text;
    } catch (error) {
      output.textContent = (error as Error).message;
      text = preview.textContent = '';
    }
    preview.scrollTop = preview.scrollLeft = 0;
    confirm.disabled = !text;
  }

  dialog.oninput = render;
  dialog.addEventListener('change', render);
  dialog.querySelector('[data-modal-close]')!.addEventListener('click', () => dialog.close('cancel'));
  document.body.append(dialog);
  const events = new AbortController();
  try {
    render();
    await new Promise<void>((resolve, reject) => {
      signal.throwIfAborted();
      signal.addEventListener('abort', () => reject(signal.reason), { signal: events.signal });
      dialog.onclose = () => resolve();
      dialog.showModal();
    });
    signal.throwIfAborted();
    if (dialog.returnValue !== 'ok' || !text) return null;
    return {
      id: crypto.randomUUID(),
      type: 'document' as const,
      name,
      text,
      chars: text.length,
      size: file.size,
      mime: file.type,
      truncated: false,
    };
  } finally {
    events.abort();
    if (dialog.open) dialog.close();
    dialog.remove();
  }
}
