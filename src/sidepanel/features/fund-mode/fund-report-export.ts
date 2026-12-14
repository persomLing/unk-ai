import { awaitWithTimeout } from '../../../utils/abortable.ts';
import { createFundReportSnapshot, exportFilename } from '../export/export-model.ts';

import type { Conversation } from '../../../types/domain.ts';

type ReportFormat = 'html' | 'print';
type ReportExportOptions = {
  download(request: { blob: Blob; filename: string }): Promise<unknown>;
  openPrintView(): Window | null;
  notify(message: string, kind: 'info' | 'error'): void;
};

function populatePrintView(view: Window, html: string) {
  const doc = view.document;
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  doc.documentElement.lang = parsed.documentElement.lang;
  doc.documentElement.dataset.theme = 'light';
  doc.head.replaceChildren(...[...parsed.head.childNodes].map(node => doc.importNode(node, true)));
  doc.body.replaceChildren(...[...parsed.body.childNodes].map(node => doc.importNode(node, true)));
}

export function createFundReportExporter({ download, openPrintView, notify }: ReportExportOptions) {
  let busy = false;
  return async (conversation: Conversation, messageId: string, format: ReportFormat): Promise<void> => {
    if (busy) { notify('正在导出基金研报，请稍候。', 'info'); return; }
    busy = true;
    let view: Window | null = null;
    let printDocument: Document | null = null;
    const operation = new AbortController();
    const cancelForPageHide = () => operation.abort(new DOMException('打印窗口已关闭。', 'AbortError'));
    try {
      const snapshot = createFundReportSnapshot(conversation, messageId);
      if (format === 'print') {
        view = openPrintView();
        if (!view) throw new Error('浏览器拦截了打印窗口，请允许弹出窗口后重试。');
        view.opener = null;
        printDocument = view.document;
        view.addEventListener('pagehide', cancelForPageHide, { once: true });
        printDocument.title = '基金研报 · 打印';
        printDocument.body.textContent = '正在准备研报…';
      }
      const { buildFundReportHtml } = await awaitWithTimeout(import('../export/export-renderer.ts'), {
        signal: operation.signal,
        timeoutMs: 15_000,
        message: '加载研报导出组件超时，请重试。',
      });
      if (view?.closed || (view && view.document !== printDocument)) return;
      const html = await awaitWithTimeout(buildFundReportHtml(snapshot, { signal: operation.signal }), {
        signal: operation.signal,
        timeoutMs: 20_000,
        message: '研报排版超时，请重试。',
      });
      if (view?.closed || (view && view.document !== printDocument)) return;
      if (view && printDocument) {
        populatePrintView(view, html);
        try {
          await awaitWithTimeout(printDocument.fonts.ready, { timeoutMs: 3000 });
        } catch { /* The print view can use the fallback fonts. */ }
        if (view.closed || view.document !== printDocument) return;
        view.focus();
        view.print();
      } else {
        await download({ blob: new Blob([html], { type: 'text/html;charset=utf-8' }), filename: exportFilename(snapshot, 'html') });
        notify('基金研报 HTML 已交给浏览器下载。', 'info');
      }
    } catch (error) {
      try { if (view && !view.closed && view.document === printDocument) view.close(); } catch { /* The tab may have navigated. */ }
      if (!operation.signal.aborted) notify((error as Error | null)?.message || '基金研报导出失败。', 'error');
    } finally {
      operation.abort();
      try { view?.removeEventListener('pagehide', cancelForPageHide); } catch { /* The tab may have navigated. */ }
      busy = false;
    }
  };
}
