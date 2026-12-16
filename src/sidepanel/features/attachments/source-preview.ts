import type { readSourceDocument } from '../../../utils/source-document.ts';

type Source = Awaited<ReturnType<typeof readSourceDocument>>;
type Selection = ReturnType<Source['select']>;

export function previewSource(source: Source, signal: AbortSignal): Promise<Selection | null> {
  signal.throwIfAborted();
  const dialog = document.querySelector<HTMLDialogElement>('#source-preview')!;
  const start = dialog.querySelector<HTMLInputElement>('[name="start"]')!;
  const end = dialog.querySelector<HTMLInputElement>('[name="end"]')!;
  const preview = dialog.querySelector('pre')!;
  const status = dialog.querySelector('output')!;
  const add = dialog.querySelector<HTMLButtonElement>('[value="add"]')!;
  const title = dialog.querySelector('strong')!;
  title.textContent = source.name + ' · 共 ' + source.lines + ' 行';
  start.max = end.max = String(source.lines);
  start.value = '1';
  end.value = String(source.defaultEnd);
  dialog.returnValue = '';
  const events = new AbortController();
  let selected: Selection | null = null;
  function render() {
    try {
      selected = source.select(start.valueAsNumber, end.valueAsNumber);
      const partial = selected.sourceRange.start !== 1 || selected.sourceRange.end !== source.lines;
      status.textContent = (partial ? '仅添加选中行' : '添加全文') + ' · ' + selected.chars.toLocaleString() + ' / 50,000 字符';
      const rows = selected.text.split(/\r\n?|\n/);
      if (!rows.at(-1)) rows.pop();
      const width = end.value.length;
      preview.textContent = rows.map((text, i) => String(start.valueAsNumber + i).padStart(width) + ' │ ' + text).join('\n');
    } catch (error) {
      selected = null;
      preview.textContent = '';
      status.textContent = (error as Error).message;
    }
    preview.scrollTop = preview.scrollLeft = 0;
    add.disabled = !selected;
  }
  return new Promise((resolve, reject) => {
    const finish = (error?: unknown) => {
      events.abort();
      if (dialog.open) dialog.close();
      preview.textContent = title.textContent = status.textContent = '';
      if (error) reject(error);
      else resolve(dialog.returnValue === 'add' ? selected : null);
    };
    signal.addEventListener('abort', () => finish(signal.reason), { signal: events.signal });
    dialog.addEventListener('input', render, { signal: events.signal });
    dialog.addEventListener('close', () => finish(), { signal: events.signal });
    try { render(); dialog.showModal(); }
    catch (error) { finish(error); }
  });
}
