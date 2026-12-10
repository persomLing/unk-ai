import type { FigureCaptureMethod, PageFigureType, PageTarget } from '../types/domain.ts';
import type { PageFigureProbe, PageFigureProbeReply, PageFigureRect, PageVisualRaster } from '../utils/page-visual-context.ts';

import { awaitWithAbort } from '../utils/abortable.ts';
import { assertPageTarget } from '../utils/page-target.ts';
import { isPageFigureId, isPageFigureType, PAGE_VISUAL_LIMIT, PAGE_VISUAL_MAX_BYTES, PAGE_VISUAL_MAX_EDGE,
  PAGE_VISUAL_TIMEOUT_MS, safePageImageSource, visualRasterBytes } from '../utils/page-visual-context.ts';
import { publicResearchUrl } from '../utils/public-research-url.ts';
import { PAGE_VISUAL_INPUT_BYTES, renderPageVisualRaster } from './page-visual-raster.ts';

export type PageVisualTarget = { tabId: number; url: string; documentId: string; title?: string };
export type PageVisualRequest = PageTarget & { captureToken?: string; figureIds?: unknown };
type CaptureScope = 'figure' | 'viewport' | 'page';
type ProbeReply = PageFigureProbeReply | { error: string };
type CaptureImage = PageVisualRaster & {
  pageUrl: string; pageTitle?: string; scope: CaptureScope; figureId?: string; figureType?: PageFigureType;
  src?: string; method?: FigureCaptureMethod; fullPage?: boolean; truncated?: boolean;
};
type PageShot = { dataUrl: string; fullPage: boolean; truncated: boolean };

interface PageVisualPorts {
  resolveTarget(request: PageTarget): Promise<PageVisualTarget>;
  verifyTarget(target: PageVisualTarget): Promise<unknown>;
  probe(target: PageVisualTarget, ids: string[], pixels: boolean): Promise<ProbeReply>;
  captureViewport(target: PageVisualTarget, signal: AbortSignal): Promise<string>;
  capturePage(target: PageVisualTarget, signal: AbortSignal): Promise<PageShot>;
  raster?: typeof renderPageVisualRaster;
  fetchImpl?: typeof fetch;
}

type RuntimeIdentity = Pick<typeof chrome.runtime, 'id' | 'getURL'>;

export function pageVisualCaller(runtime: RuntimeIdentity, sender: chrome.runtime.MessageSender): string {
  const expected = runtime.getURL('src/sidepanel/index.html');
  if (sender?.id !== runtime.id || sender.url?.split(/[?#]/, 1)[0] !== expected
    || (sender.tab && sender.tab.url?.split(/[?#]/, 1)[0] !== expected)) throw new Error('页面图片只能由扩展侧栏读取。');
  return `${runtime.id}:${sender.documentId || expected}`;
}

function captureKey(request: PageVisualRequest, caller: string): string {
  if (typeof request.captureToken !== 'string' || !/^[\w:-]{8,120}$/.test(request.captureToken)) {
    throw new Error('页面图片读取缺少任务身份。');
  }
  return `${caller}:${request.captureToken}`;
}

export function originalImageCandidates(src: unknown): string[] {
  const safe = publicResearchUrl(src);
  if (!safe) return [];
  const url = new URL(safe);
  if (url.hostname === 'pbs.twimg.com' && url.pathname.startsWith('/media/') && ['small', 'medium'].includes(url.searchParams.get('name') || '')) {
    url.searchParams.set('name', 'large');
    return [url.href, safe];
  }
  return [safe];
}

async function downloadRaster(url: string, fetchImpl: typeof fetch, signal: AbortSignal): Promise<Blob | undefined> {
  signal.throwIfAborted();
  const response = await fetchImpl(url, { signal, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
  const mime = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
  if (!response.ok || !mime || !/^image\/(?:png|jpe?g|webp|gif|avif|bmp)$/.test(mime)
    || Number(response.headers.get('content-length')) > PAGE_VISUAL_INPUT_BYTES || !response.body) {
    if (response.body) void response.body.cancel().catch(() => {});
    return;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await awaitWithAbort(reader.read(), signal);
      if (done) break;
      size += value.byteLength;
      if (size > PAGE_VISUAL_INPUT_BYTES) return;
      chunks.push(Uint8Array.from(value));
    }
    return size ? new Blob(chunks, { type: mime }) : undefined;
  } finally {
    void reader.cancel().catch(() => {});
  }
}

function sameFigure(expected: PageFigureProbe, current: PageFigureProbe | undefined): boolean {
  return current?.figureId === expected.figureId && current.figureType === expected.figureType && current.src === expected.src;
}

function viewportIntersection(rect: PageFigureRect | undefined): PageFigureRect | undefined {
  if (!rect?.viewport || ![rect.x, rect.y, rect.width, rect.height, rect.viewport.width, rect.viewport.height].every(Number.isFinite)
    || rect.width < 1 || rect.height < 1 || rect.viewport.width < 1 || rect.viewport.height < 1) return;
  const x = Math.max(0, rect.x), y = Math.max(0, rect.y);
  const width = Math.min(rect.x + rect.width, rect.viewport.width) - x;
  const height = Math.min(rect.y + rect.height, rect.viewport.height) - y;
  if (width >= 1 && height >= 1) return { ...rect, x, y, width, height };
}

function sameGeometry(first: PageFigureRect | undefined, second: PageFigureRect | undefined): boolean {
  return Boolean(first && second?.viewport && first.viewport.width === second.viewport.width && first.viewport.height === second.viewport.height
    && (['x', 'y', 'width', 'height'] as const).every(key => Math.abs(first[key] - second[key]) <= 0.5));
}

function boundedRaster(raster: PageVisualRaster): boolean {
  const bytes = visualRasterBytes(raster.dataUrl);
  return bytes > 0 && bytes <= PAGE_VISUAL_MAX_BYTES
    && [raster.width, raster.height].every(edge => Number.isInteger(edge) && edge > 0 && edge <= PAGE_VISUAL_MAX_EDGE);
}

function pageChanged(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'PAGE_CHANGED');
}

/** The caller supplies element IDs only. Every URL comes from its bound document. */
export function createPageVisualCaptureService({ resolveTarget, verifyTarget, probe, captureViewport, capturePage,
  raster = renderPageVisualRaster, fetchImpl = globalThis.fetch }: PageVisualPorts) {
  const active = new Map<string, AbortController>();
  const cancelled = new Map<string, number>();

  function cancel(request: PageVisualRequest, caller: string) {
    const key = captureKey(request, caller);
    const now = Date.now();
    for (const [token, expiry] of cancelled) if (expiry <= now) cancelled.delete(token);
    if (cancelled.size >= 64) cancelled.delete(cancelled.keys().next().value!);
    cancelled.set(key, now + PAGE_VISUAL_TIMEOUT_MS * 2);
    active.get(key)?.abort(new DOMException('页面图片读取已取消。', 'AbortError'));
    return { ok: true };
  }

  async function capture(request: PageVisualRequest, caller: string, scope: CaptureScope) {
    const key = captureKey(request, caller);
    if ((cancelled.get(key) || 0) > Date.now()) throw new DOMException('页面图片读取已取消。', 'AbortError');
    if (active.has(key) || active.size >= 8) throw new Error('页面图片读取正在运行。');
    if (!Number.isInteger(request.tabId) || request.tabId! < 0 || !request.expectedUrl || !request.documentId) {
      throw new Error('页面图片需要固定标签页、完整网址和文档身份。');
    }
    let ids: string[] = [];
    if (scope === 'figure') {
      const requested = request.figureIds;
      if (!Array.isArray(requested) || !requested.length || requested.length > PAGE_VISUAL_LIMIT || !requested.every(isPageFigureId)) {
        throw new Error('请指定 1 至 3 个有效图片标识。');
      }
      ids = [...new Set(requested)];
    }
    const controller = new AbortController();
    const signal = controller.signal;
    active.set(key, controller);
    const timer = setTimeout(() => controller.abort(new DOMException('页面图片读取超时。', 'TimeoutError')), PAGE_VISUAL_TIMEOUT_MS);
    async function wait<T>(operation: () => Promise<T>): Promise<T> {
      signal.throwIfAborted();
      const result = await awaitWithAbort(operation(), signal);
      signal.throwIfAborted();
      return result;
    }
    async function optional<T>(operation: () => Promise<T>): Promise<T | undefined> {
      try { return await wait(operation); }
      catch (error) {
        signal.throwIfAborted();
        if (pageChanged(error)) throw error;
        return undefined;
      }
    }
    try {
      const target = assertPageTarget(request, await wait(() => resolveTarget(request)));
      await wait(() => verifyTarget(target));
      const images = scope === 'figure' ? await readSelectedFigures(target) : await readOverview(target, scope);
      await wait(() => verifyTarget(target));
      return { ...target, images };
    } finally {
      clearTimeout(timer);
      active.delete(key);
      controller.abort();
    }

    async function readOverview(target: PageVisualTarget, kind: Exclude<CaptureScope, 'figure'>): Promise<CaptureImage[]> {
      const shot = kind === 'page' ? await wait(() => capturePage(target, signal))
        : { dataUrl: await wait(() => captureViewport(target, signal)), fullPage: false, truncated: false };
      const image = await wait(() => raster(shot.dataUrl, signal));
      return boundedRaster(image) ? [{ ...image, scope: kind, pageTitle: target.title, pageUrl: target.url,
        fullPage: shot.fullPage, truncated: shot.truncated }] : [];
    }

    async function readSelectedFigures(target: PageVisualTarget): Promise<CaptureImage[]> {
      async function read(selected: string[], pixels: boolean) {
        const reply = await wait(() => probe(target, selected, pixels));
        if (!reply || 'error' in reply || !Array.isArray(reply.figures)) {
          if (reply && 'error' in reply && reply.error === 'PAGE_CHANGED') assertPageTarget(target, {});
          throw new Error('当前文档无法定位页面图片。');
        }
        assertPageTarget({ expectedUrl: target.url }, { url: reply.url });
        const figures = new Map<string, PageFigureProbe>();
        for (const item of reply.figures.slice(0, PAGE_VISUAL_LIMIT)) {
          if (!item || !selected.includes(item.figureId) || !isPageFigureType(item.figureType) || figures.has(item.figureId)) continue;
          figures.set(item.figureId, { ...item, src: safePageImageSource(item.src) || undefined });
        }
        return figures;
      }
      const first = await read(ids, false);
      const remaining = new Set(first.keys());
      const output = new Map<string, CaptureImage>();
      function add(item: PageFigureProbe, image: PageVisualRaster, method: FigureCaptureMethod, src = item.src, truncated = false) {
        if (!boundedRaster(image)) return;
        output.set(item.figureId, { ...image, pageUrl: target.url, pageTitle: target.title,
          scope: 'figure', figureId: item.figureId, figureType: item.figureType, src, method, truncated });
        remaining.delete(item.figureId);
      }

      await Promise.all([...first.values()].filter(item => item.figureType === 'img').map(async item => {
        for (const url of originalImageCandidates(item.src)) {
          const attempt = AbortSignal.any([signal, AbortSignal.timeout(2200)]);
          const result = await optional(() => awaitWithAbort((async () => {
            const blob = await downloadRaster(url, fetchImpl, attempt);
            attempt.throwIfAborted();
            return blob ? raster(blob, attempt) : undefined;
          })(), attempt));
          if (result) add(item, result, 'original', url);
          if (!remaining.has(item.figureId)) break;
        }
      }));

      if (remaining.size) {
        const exported = await optional(() => read([...remaining], true));
        for (const [id, item] of exported ?? []) {
          const bytes = visualRasterBytes(item.dataUrl);
          if (!sameFigure(first.get(id)!, item) || !item.dataUrl || !bytes || bytes > PAGE_VISUAL_MAX_BYTES) continue;
          const image = await optional(() => raster(item.dataUrl!, signal));
          if (image) add(item, image, 'element');
        }
      }

      if (remaining.size) {
        const before = await read([...remaining], false);
        const candidates = [...before.values()].filter(item => sameFigure(first.get(item.figureId)!, item) && viewportIntersection(item.rect));
        if (candidates.length) {
          const shot = await optional(() => captureViewport(target, signal));
          if (shot) {
            const after = await read(candidates.map(item => item.figureId), false);
            for (const item of candidates) {
              const current = after.get(item.figureId);
              const rect = viewportIntersection(item.rect);
              if (!rect || !sameFigure(item, current) || !sameGeometry(item.rect, current?.rect)) continue;
              const image = await optional(() => raster(shot, signal, rect));
              if (image) add(item, image, 'crop', item.src, rect.width < item.rect!.width || rect.height < item.rect!.height);
            }
          }
        }
      }

      if (!output.size) return [];
      const final = await read([...output.keys()], false);
      return ids.flatMap(id => {
        const image = output.get(id);
        return image && sameFigure(first.get(id)!, final.get(id)) ? [image] : [];
      });
    }
  }

  return { capture, cancel };
}
