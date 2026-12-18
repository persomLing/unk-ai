import { icon } from '../../icons.ts';
import { markdownToPlainText } from '../messages/copy-text.ts';
import { awaitWithTimeout } from '../../../utils/abortable.ts';
import { createExportSnapshot, selectExportSnapshot, exportSelectionIssue, exportFilename, recommendExportFormat } from './export-model.ts';
import { syncSlidingIndicator } from '../../core/sliding-indicator.ts';


import type { Conversation } from '../../../types/domain.ts';
import type { ExportFormat, ExportSnapshot } from './export-model.ts';

type ExportView = 'selection' | 'preview';
interface ExportSession {
  snapshot: ExportSnapshot;
  selected: Set<string>;
  trigger?: HTMLElement | null;
  title: string;
  controller: AbortController;
  operation?: AbortController;
  includeQuestions: boolean;
  format: ExportFormat;
  formatManual: boolean;
  recommendedFormat: ExportFormat | '';
  busy: boolean;
  view: ExportView;
}
interface ExportControllerOptions {
  document?: Document;
  download?: (options: { blob: Blob; filename: string; signal?: AbortSignal }) => unknown;
  notify?: (message: string, level?: string) => void;
  loadRenderer?: () => Promise<typeof import('./export-renderer.ts')>;
}

const compact = (value: unknown) => String(value || '').replace(/\s+/g, ' ').trim();
const summary = (value: unknown, limit: number) => { const text = compact(value); return text.length > limit ? `${text.slice(0, limit)}…` : text; };
const FORMAT_LABELS = Object.freeze({ png: '长图 PNG', pdf: '文档 PDF', html: '网页 HTML' });
const FORMAT_NOTES = Object.freeze({
  png: '浅色长图版式 · 宽表自动紧凑排版，来源以摘要显示',
  pdf: 'PDF 按图片分页，来源以摘要显示；需要复制文字或查看完整链接可改用 HTML',
  html: '单文件离线网页 · 支持亮暗主题切换、ECharts 交互图表、文字复制与宽表横滑',
});

/** UI-owned export sessions are snapshots, never owners of a live chat turn. */
export function createExportController({ document = globalThis.document, download, notify = () => {},
  loadRenderer = () => import('./export-renderer.ts') }: ExportControllerOptions = {}) {
  if (!document || typeof download !== 'function') throw new TypeError('Export requires a document and download adapter.');
  const dialog = document.createElement('dialog');
  dialog.className = 'export-dialog';
  dialog.id = 'conversation-export-dialog';
  dialog.setAttribute('aria-labelledby', 'export-dialog-title');
  dialog.innerHTML = `<header class="export-dialog-header">
    <div><span class="export-eyebrow">留存 · 分享</span><h2 id="export-dialog-title">导出对话</h2></div>
    <button class="icon-button" type="button" data-export-close aria-label="关闭导出">${icon('close')}</button>
  </header>
  <div class="export-title-field">
    <label class="sr-only" for="export-title-input">导出标题（可留空）</label>
    <input id="export-title-input" class="export-conversation-title" type="text" data-export-title maxlength="200" placeholder="导出标题（留空则不显示标题）" autocomplete="off" spellcheck="false">
    <button type="button" class="export-title-clear" data-export-title-clear aria-label="清空标题" title="清空标题" hidden>${icon('close')}</button>
  </div>
  <div class="export-tabs" role="tablist" aria-label="导出步骤">
    <button type="button" id="export-select-tab" role="tab" aria-controls="export-select-panel" aria-selected="true" data-export-view="selection">1 选择内容</button>
    <button type="button" id="export-preview-tab" role="tab" aria-controls="export-preview-panel" aria-selected="false" tabindex="-1" data-export-view="preview">2 预览效果</button>
  </div>
  <div class="export-dialog-body">
    <section id="export-select-panel" role="tabpanel" aria-labelledby="export-select-tab">
      <div class="export-selection-toolbar"><label><input type="checkbox" data-export-all>全选回合</label><span data-export-count></span></div>
      <div class="export-turn-list"></div>
      <p class="export-snapshot-note">按当前内容导出；后续生成的文字不会加入本次导出。</p>
    </section>
    <section id="export-preview-panel" role="tabpanel" aria-labelledby="export-preview-tab" hidden>
      <div class="export-preview-viewport"><div class="export-preview-canvas"></div></div>
    </section>
  </div>
  <div class="export-settings">
    <label class="export-include"><input type="checkbox" data-export-questions checked>包含我的提问</label>
    <div class="export-recommend" data-export-recommend hidden>
      <span class="export-recommend-tag" data-export-rec-tag></span>
      <span class="export-recommend-reason" data-export-rec-reason></span>
      <button type="button" class="export-recommend-apply" data-export-apply-rec hidden>改用推荐</button>
    </div>
    <fieldset class="export-format"><legend class="sr-only">导出格式</legend>
      <label><input type="radio" name="export-format" value="png" checked><span>${icon('image')}<strong>长图 PNG</strong><small>适合分享</small><em class="export-rec-badge" data-rec-badge="png" hidden>推荐</em></span></label>
      <label><input type="radio" name="export-format" value="pdf"><span>${icon('file')}<strong>文档 PDF</strong><small>自动分页</small><em class="export-rec-badge" data-rec-badge="pdf" hidden>推荐</em></span></label>
      <label><input type="radio" name="export-format" value="html"><span>${icon('globe')}<strong>网页 HTML</strong><small>宽表·可选字</small><em class="export-rec-badge" data-rec-badge="html" hidden>推荐</em></span></label>
    </fieldset>
    <p class="export-format-note">${FORMAT_NOTES.png}</p>
    <p class="export-feedback" role="status" aria-live="polite" hidden></p>
  </div>
  <footer class="export-dialog-footer"><button type="button" class="button button-secondary" data-export-close>取消</button><button type="button" class="button button-primary" data-export-save>导出 PNG</button></footer>`;
  document.body.append(dialog);
  const find = <T extends HTMLElement = HTMLElement>(selector: string): T => dialog.querySelector<T>(selector)!;
  const list = find('.export-turn-list');
  const feedback = find('.export-feedback');
  const canvas = find('.export-preview-canvas');
  const all = find<HTMLInputElement>('[data-export-all]');
  const save = find<HTMLButtonElement>('[data-export-save]');
  const recBar = find('[data-export-recommend]');
  const recTag = find('[data-export-rec-tag]');
  const recReason = find('[data-export-rec-reason]');
  const recApply = find<HTMLButtonElement>('[data-export-apply-rec]');
  const titleInput = find<HTMLInputElement>('[data-export-title]');
  const titleClear = find<HTMLButtonElement>('[data-export-title-clear]');
  let current: ExportSession | null = null;
  let lastView: ExportView | null = null;
  let disposed = false;
  let previewVersion = 0;
  let observer: ResizeObserver | undefined;

  function active(session: ExportSession): boolean {
    return !disposed && current === session && dialog.open && !session.controller.signal.aborted;
  }
  function status(message = '', error = false) {
    feedback.textContent = message;
    feedback.hidden = !message;
    feedback.classList.toggle('is-error', error);
  }
  function layoutPreview() {
    const paper = canvas.firstElementChild as HTMLElement | null;
    if (!paper || find('#export-preview-panel').hidden) return;
    const width = Math.max(160, find('.export-preview-viewport').clientWidth - 24);
    const scale = Math.min(1, width / 800);
    paper.style.transform = `scale(${scale})`;
    paper.style.transformOrigin = 'top left';
    canvas.style.width = `${800 * scale}px`;
    canvas.style.height = `${paper.scrollHeight * scale}px`;
  }
  if ((document.defaultView as (Window & typeof globalThis) | null)?.ResizeObserver) {
    observer = new (document.defaultView as Window & typeof globalThis).ResizeObserver(layoutPreview);
    observer.observe(find('.export-preview-viewport'));
  }
  function refresh() {
    const session = current;
    if (!session) return;
    const issue = exportSelectionIssue(session.snapshot, session.selected, session);
    const rec = recommendExportFormat(session.snapshot, session.selected, { includeQuestions: session.includeQuestions });
    session.recommendedFormat = rec?.format || '';
    if (rec && !session.formatManual && session.format !== rec.format) {
      session.format = rec.format;
    }
    all.checked = session.selected.size === session.snapshot.turns.length && session.selected.size > 0;
    all.indeterminate = session.selected.size > 0 && !all.checked;
    find('[data-export-count]').textContent = `已选 ${session.selected.size} / ${session.snapshot.turns.length} 轮`;
    for (const input of list.querySelectorAll('input')) input.checked = session.selected.has(input.value);
    for (const input of dialog.querySelectorAll<HTMLInputElement>('input[name="export-format"]')) input.checked = input.value === session.format;
    for (const badge of dialog.querySelectorAll<HTMLElement>('[data-rec-badge]')) {
      badge.hidden = !rec || badge.dataset.recBadge !== rec.format;
    }
    if (recBar) {
      recBar.hidden = !rec;
      if (rec) {
        recTag.textContent = `推荐 ${FORMAT_LABELS[rec.format] || rec.format.toUpperCase()}`;
        recReason.textContent = rec.reason;
        recApply.hidden = session.format === rec.format;
      } else {
        recApply.hidden = true;
      }
    }
    for (const control of dialog.querySelectorAll<HTMLInputElement | HTMLButtonElement>('input, [data-export-view]')) control.disabled = session.busy;
    if (recApply) recApply.disabled = session.busy;
    if (titleClear) {
      titleClear.hidden = !session.title.length;
      titleClear.disabled = session.busy;
    }
    save.disabled = session.busy || Boolean(issue);
    save.classList?.toggle('is-exporting', Boolean(session.busy));
    save.textContent = session.busy ? '正在生成…' : `导出 ${session.format.toUpperCase()}`;
    dialog.setAttribute('aria-busy', String(session.busy));
    find('.export-format-note').textContent = FORMAT_NOTES[session.format] || FORMAT_NOTES.png;
    if (!session.busy) status(issue, Boolean(issue));
  }
  function close({ restoreFocus = true } = {}) {
    const session = current;
    if (!session) return;
    current = null;
    lastView = null;
    previewVersion++;
    session.controller.abort(new DOMException('已取消导出', 'AbortError'));
    if (dialog.open) dialog.close();
    canvas.replaceChildren();
    list.replaceChildren();
    if (restoreFocus && session.trigger?.isConnected) session.trigger.focus({ preventScroll: true });
  }
  function open(conversation: Conversation | null | undefined, trigger?: HTMLElement | null): void {
    if (disposed) return;
    close({ restoreFocus: false });
    let snapshot;
    try { snapshot = createExportSnapshot(conversation); }
    catch (error) { notify((error as Error).message, 'error'); return; }
    if (!snapshot.turns.length) { notify('当前没有可导出的问答回合。'); return; }
    const selected = new Set(snapshot.turns.map(turn => turn.id));
    const rec = recommendExportFormat(snapshot, selected, { includeQuestions: true });
    const initialFormat = rec?.format || 'png';
    current = { snapshot, selected, trigger, title: snapshot.title,
      controller: new AbortController(), includeQuestions: true, format: initialFormat,
      formatManual: false, recommendedFormat: initialFormat, busy: false, view: 'selection' };
    if (titleInput) titleInput.value = snapshot.title;
    if (titleClear) titleClear.hidden = !snapshot.title.length;
    find<HTMLInputElement>('[data-export-questions]').checked = true;
    for (const turn of snapshot.turns) {
      const label = document.createElement('label');
      label.className = 'export-turn-option';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.value = turn.id;
      checkbox.setAttribute('aria-label', `选择第 ${turn.index} 轮`);
      const copy = document.createElement('span');
      const heading = document.createElement('strong');
      heading.textContent = `${String(turn.index).padStart(2, '0')}  ${summary(turn.user.content, 100) || '附件提问'}`;
      const preview = document.createElement('small');
      preview.textContent = summary(markdownToPlainText(turn.assistant?.content.slice(0, 2000)), 140) || (turn.assistant?.status === 'error' ? '回答未完成' : '暂无回答正文');
      copy.append(heading, preview);
      label.append(checkbox, copy);
      list.append(label);
    }
    showView('selection');
    dialog.showModal();
    refresh();
    all.focus();
    dialog.ownerDocument.defaultView?.requestAnimationFrame?.(() => {
      if (!dialog.open || !current) return;
      syncSlidingIndicator(
        dialog.querySelector<HTMLElement>('.export-tabs'),
        dialog.querySelector<HTMLElement>(`[data-export-view="${current.view}"]`),
        { animate: false },
      );
    });
  }
  async function preview() {
    const session = current;
    if (!session || session.busy) return;
    const version = ++previewVersion;
    canvas.replaceChildren();
    canvas.style.height = '';
    const issue = exportSelectionIssue(session.snapshot, session.selected, session);
    if (issue) { status(issue, true); return; }
    status('正在准备预览…');
    try {
      const renderer = await awaitWithTimeout(loadRenderer(), { signal: session.controller.signal, timeoutMs: 15000, message: '预览加载超时，请重试。' });
      if (!active(session) || version !== previewVersion) return;
      const snapshot = selectExportSnapshot(session.snapshot, session.selected, { title: session.title });
      const paper = await renderer.buildExportDocument(snapshot, { document, includeQuestions: session.includeQuestions, format: session.format, signal: session.controller.signal });
      if (!active(session) || version !== previewVersion) return;
      canvas.replaceChildren(paper);
      renderer.fitExportDocument?.(paper, { format: session.format });
      layoutPreview();
      status();
      // Images and bundled math fonts can alter line heights after first layout.
      paper.addEventListener('load', layoutPreview, true);
      if (document.fonts) void awaitWithTimeout(document.fonts.ready, { signal: session.controller.signal, timeoutMs: 8000 })
        .then(() => { if (active(session) && version === previewVersion) { renderer.fitExportDocument?.(paper, { format: session.format }); layoutPreview(); } })
        .catch(() => {});
    } catch (error) {
      if (active(session) && version === previewVersion) status((error as Error).message || '预览失败，请重试。', true);
    }
  }
  function showView(view: ExportView): void {
    if (!current) return;
    current.view = view;
    for (const button of dialog.querySelectorAll<HTMLButtonElement>('[data-export-view]')) {
      const selected = button.dataset.exportView === view;
      button.setAttribute('aria-selected', String(selected));
      button.tabIndex = selected ? 0 : -1;
    }
    const animate = lastView !== null && lastView !== view;
    lastView = view;
    syncSlidingIndicator(
      dialog.querySelector<HTMLElement>('.export-tabs'),
      dialog.querySelector<HTMLElement>(`[data-export-view="${view}"]`),
      { animate },
    );
    find('#export-select-panel').hidden = view !== 'selection';
    find('#export-preview-panel').hidden = view !== 'preview';
    if (view === 'preview') void preview();
    else { previewVersion++; refresh(); }
  }
  async function saveExport() {
    const session = current;
    if (!session || session.busy || exportSelectionIssue(session.snapshot, session.selected, session)) return;
    const snapshot = selectExportSnapshot(session.snapshot, session.selected, { title: session.title });
    const format = session.format;
    const operation = new AbortController();
    session.operation = operation;
    const cancelOperation = () => operation.abort(session.controller.signal.reason);
    session.controller.signal.addEventListener('abort', cancelOperation, { once: true });
    const ownsOperation = () => active(session) && session.operation === operation && !operation.signal.aborted;
    session.busy = true;
    previewVersion++;
    refresh();
    status('正在准备导出…');
    try {
      const renderer = await awaitWithTimeout(loadRenderer(), { signal: operation.signal, timeoutMs: 15000, message: '导出组件加载超时，请重试。' });
      if (!ownsOperation()) return;
      const result = await awaitWithTimeout(renderer.renderConversationExport(snapshot, {
        format, includeQuestions: session.includeQuestions, signal: operation.signal,
        onProgress: value => {
          if (ownsOperation()) status(typeof value === 'string' ? value : value?.phase === 'rendering'
            ? `正在生成第 ${value.page} / ${value.totalPages} 页…` : value?.phase === 'encoding' ? '正在打包文件…' : '正在排版…');
        },
      }), { signal: operation.signal, timeoutMs: 90000, message: '导出超时，请减少所选回合后重试。' });
      if (!ownsOperation()) return;
      status('正在打开保存窗口…');
      await awaitWithTimeout(download!({ blob: result.blob, filename: exportFilename(snapshot, result.extension), signal: operation.signal }),
        { signal: operation.signal, timeoutMs: 60000, message: '等待保存窗口超时，请检查浏览器下载列表。' });
      if (!ownsOperation()) return;
      notify(`已交给浏览器保存 ${format.toUpperCase()}。`);
      close();
    } catch (error) {
      operation.abort(error);
      if (active(session)) {
        session.busy = false;
        refresh();
        status((error as Error).message || '导出失败，请重试。', true);
      }
    } finally {
      operation.abort();
      session.controller.signal.removeEventListener('abort', cancelOperation);
    }
  }
  function syncTitleInput(value: unknown): void {
    if (!current || current.busy) return;
    current.title = String(value ?? '');
    if (titleClear) titleClear.hidden = !current.title.length;
    if (current.view === 'preview') void preview();
  }
  function onClick(event: MouseEvent): void {
    if ((event.target as HTMLElement).closest('[data-export-close]')) close();
    else if ((event.target as HTMLElement).closest('[data-export-save]')) void saveExport();
    else if ((event.target as HTMLElement).closest('[data-export-title-clear]')) {
      if (!current || current.busy) return;
      if (titleInput) { titleInput.value = ''; titleInput.focus(); }
      syncTitleInput('');
    } else if ((event.target as HTMLElement).closest('[data-export-apply-rec]')) {
      if (current && !current.busy && current.recommendedFormat) {
        current.format = current.recommendedFormat;
        current.formatManual = false;
        refresh();
        if (current.view === 'preview') void preview();
      }
    } else {
      const tab = (event.target as HTMLElement).closest('[data-export-view]');
      if (tab && !current?.busy) showView((tab as HTMLElement).dataset.exportView as ExportView);
    }
  }
  function onInput(event: Event): void {
    if (!current || current.busy) return;
    if ((event.target as HTMLInputElement).matches('[data-export-title]')) syncTitleInput((event.target as HTMLInputElement).value);
  }
  function onChange(event: Event): void {
    if (!current || current.busy) return;
    const input = event.target as HTMLInputElement;
    if (input.matches('[data-export-title]')) {
      syncTitleInput(input.value);
      return;
    }
    if (input === all) current.selected = input.checked ? new Set(current.snapshot.turns.map(turn => turn.id)) : new Set();
    else if (input.matches('.export-turn-list input')) {
      if (input.checked) current.selected.add(input.value); else current.selected.delete(input.value);
    } else if (input.matches('[data-export-questions]')) current.includeQuestions = input.checked;
    else if (input.name === 'export-format') {
      current.format = input.value as ExportFormat;
      current.formatManual = true;
    }
    refresh();
    if (current.view === 'preview') void preview();
  }
  function onKey(event: KeyboardEvent): void {
    const tab = (event.target as HTMLElement).closest('[data-export-view]');
    if (!tab || current?.busy || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const view = event.key === 'Home' ? 'selection' : event.key === 'End' ? 'preview' : (tab as HTMLElement).dataset.exportView === 'selection' ? 'preview' : 'selection';
    showView(view);
    find(`[data-export-view="${view}"]`).focus();
  }
  const onCancel = (event: Event): void => { event.preventDefault(); close(); };
  dialog.addEventListener('click', onClick);
  dialog.addEventListener('input', onInput);
  dialog.addEventListener('change', onChange);
  dialog.addEventListener('keydown', onKey);
  dialog.addEventListener('cancel', onCancel);
  dialog.addEventListener('close', () => { if (!dialog.open && current) close(); });
  return { open, close,
    sync(conversationId: string | null | undefined) { if (current && current.snapshot.id !== conversationId) close({ restoreFocus: false }); },
    dispose() { if (disposed) return; close({ restoreFocus: false }); disposed = true; observer?.disconnect(); dialog.remove(); },
  };
}
