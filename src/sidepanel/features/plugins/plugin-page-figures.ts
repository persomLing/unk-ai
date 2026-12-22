import type { PageTarget } from '../../../types/domain.ts';
import type { PluginActiveContext, PluginEffectScope, PluginPermission, PluginReadableTab } from '../../../types/plugin-sdk.ts';
import type { PluginPorts } from './plugin-host-context.ts';
import { awaitWithAbort } from '../../../utils/abortable.ts';
import { assertPageTarget, requireBoundPageTarget } from '../../../utils/page-target.ts';
import { PAGE_VISUAL_MAX_BYTES, visualRasterBytes } from '../../../utils/page-visual-context.ts';
import { targetablePageFigures } from '../../../utils/visual-intent.ts';
import { encodeCanvas, rasterBlob } from './plugin-assets.ts';
import type { createPluginAssets } from './plugin-assets.ts';

type Target = { tabId: number; url: string; documentId: string };
type PagePort = Omit<PluginActiveContext['page'], 'readCurrentPage'>;
type Reply = PageTarget & { error?: string; code?: string; figures?: unknown[]; tabs?: unknown[];
  images?: { scope?: string; figureId?: string; dataUrl?: string; pageUrl?: string; method?: string; truncated?: boolean }[] };
type Figure = { target: Target; figureId: string; tabKey?: string };
const changed = () => Object.assign(new Error('网页或图片列表已变化，请重新选图。'), { code: 'PAGE_CHANGED' });

/** Only the host can resolve a key back to its exact tab, document and figure. */
export function createPluginPageFigures(ports: Pick<PluginPorts, 'sendPageMessage' | 'captureTarget' | 'pageEnabled'>,
  scope: PluginEffectScope, check: (permission: PluginPermission) => void, assets: ReturnType<typeof createPluginAssets>): PagePort & { captureBoundRegion(target: Target, region: { x: number; y: number; w: number; h: number; viewportWidth: number; viewportHeight: number }, verify: () => Promise<void>, signal?: AbortSignal): Promise<Awaited<ReturnType<PagePort['captureViewport']>>> } {
  const tabs = new Map<string, { tabId: number; url: string; documentId?: string }>();
  const figures = new Map<string, Figure>();
  const listings = new Map<string, symbol>();
  let tabVersion = 0;
  scope.onDispose(() => { tabs.clear(); figures.clear(); listings.clear(); });
  function operation(external: AbortSignal | undefined, other: boolean, ms: number) {
    const signal = AbortSignal.any([scope.signal, AbortSignal.timeout(ms), ...(external ? [external] : [])]);
    function guard() {
      signal.throwIfAborted();
      check('page-read');
      if (other) check('tab-read');
      if (!ports.pageEnabled()) throw new Error('请先开启“基于当前页”。');
    }
    guard();
    async function send(message: object) {
      guard();
      const result = await awaitWithAbort(ports.sendPageMessage(message), signal) as Reply | undefined;
      guard();
      if (result?.error === 'PAGE_CHANGED' || result?.code === 'PAGE_CHANGED') throw changed();
      if (!result || result.error) throw new Error('页面读取失败，请核对网页权限和页面状态。');
      return result;
    }
    async function bind(tabKey?: string): Promise<Target> {
      guard();
      const tab = tabKey === undefined ? undefined : tabs.get(tabKey);
      if (tabKey !== undefined && !tab) throw changed();
      const actual = tab ? await send({ type: 'CAPTURE_PAGE_TARGET', tabId: tab.tabId, expectedUrl: tab.url, documentId: tab.documentId })
        : await awaitWithAbort(ports.captureTarget(signal), signal);
      guard();
      const target = requireBoundPageTarget(actual);
      if (!target.documentId || !/^https?:/i.test(target.url) || target.tabId < 0) throw changed();
      if (tab && tabKey !== undefined) {
        if (tabs.get(tabKey) !== tab) throw changed();
        assertPageTarget(tab, target);
        tab.documentId = target.documentId;
      }
      return { ...target, documentId: target.documentId };
    }
    return { signal, guard, send, bind };
  }
  async function captureBoundImage(
    target: Target,
    verify: () => Promise<void>,
    { signal, send, guard }: Pick<ReturnType<typeof operation>, 'signal' | 'send' | 'guard'>,
    { type, expectedScope, figureId, errorMessage }: {
      type: string; expectedScope: 'figure' | 'viewport'; figureId?: string; errorMessage: string;
    },
    crop?: (blob: Blob, signal: AbortSignal) => Promise<Blob>,
  ) {
    await verify();
    const captureToken = crypto.randomUUID();
    const cancel = () => { void ports.sendPageMessage({ type: 'CANCEL_PAGE_VISUAL_CONTEXT', captureToken }).catch(() => {}); };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      const reply = await send({ type, captureToken, scope: expectedScope, tabId: target.tabId,
        expectedUrl: target.url, documentId: target.documentId, ...(figureId ? { figureIds: [figureId] } : {}) });
      assertPageTarget(target, reply);
      const image = Array.isArray(reply.images) && reply.images.length === 1 ? reply.images[0] : undefined;
      const bytes = visualRasterBytes(image?.dataUrl);
      if (image?.scope !== expectedScope || (figureId && image.figureId !== figureId)
        || image.pageUrl !== target.url || !image.dataUrl || !bytes || bytes > PAGE_VISUAL_MAX_BYTES) {
        throw new Error(errorMessage);
      }
      await verify();
      guard();
      const blob = rasterBlob(image.dataUrl);
      const result = await assets.put(crop ? await crop(blob, signal) : blob, signal);
      try { await verify(); guard(); return result; }
      catch (error) { assets.release(result.assetId); throw error; }
    } finally { signal.removeEventListener('abort', cancel); }
  }
  return {
    async listReadableTabs(external) {
      const { send, guard } = operation(external, true, 5000);
      const version = ++tabVersion;
      for (const key of tabs.keys()) listings.delete(key);
      tabs.clear();
      for (const [key, item] of figures) if (item.tabKey) figures.delete(key);
      const reply = await send({ type: 'LIST_READABLE_TABS' });
      guard();
      if (version !== tabVersion) throw changed();
      if (!Array.isArray(reply.tabs)) throw new Error('没有取得可用的标签页列表。');
      const result: PluginReadableTab[] = [];
      for (const value of reply.tabs.slice(0, 50)) {
        const tab = value as { id?: number; title?: string; url?: string; documentId?: string } | null;
        if (!tab || typeof tab.id !== 'number' || !Number.isInteger(tab.id) || tab.id < 0 || typeof tab.url !== 'string'
          || !/^https?:/i.test(tab.url) || !URL.canParse(tab.url)) continue;
        const key = crypto.randomUUID();
        tabs.set(key, { tabId: tab.id, url: tab.url, documentId: tab.documentId });
        result.push({ key, title: String(tab.title || '').slice(0, 120), origin: new URL(tab.url).origin });
      }
      return result;
    },
    async listFigures({ tabKey, signal: external } = {}) {
      const { send, bind, guard } = operation(external, tabKey !== undefined, 20000);
      if (tabKey !== undefined && !tabs.has(tabKey)) throw changed();
      const version = Symbol();
      listings.set(tabKey ?? '', version);
      for (const [key, item] of figures) if (item.tabKey === tabKey) figures.delete(key);
      const target = await bind(tabKey);
      if (listings.get(tabKey ?? '') !== version) throw changed();
      const page = await send({ type: 'EXTRACT_PAGE', tabId: target.tabId, expectedUrl: target.url, documentId: target.documentId,
        maxBudget: 4000, includeStructure: true, includeLinks: false, lazyLoad: false, options: { includeStructure: true, includeLinks: false, limits: { figures: 32 } } });
      assertPageTarget(target, page);
      assertPageTarget(target, await bind(tabKey));
      guard();
      if (listings.get(tabKey ?? '') !== version) throw changed();
      return targetablePageFigures(page).map((item, i) => {
        const key = crypto.randomUUID();
        figures.set(key, { target, tabKey, figureId: item.figureId });
        const name = String(item.caption || item.alt || item.title || item.type).replace(/\s+/g, ' ').slice(0, 80);
        return { key, label: `图 ${i + 1} · ${name}` };
      });
    },
    async captureFigure(key, external) {
      const entry = figures.get(key);
      const op = operation(external, !!entry?.tabKey, 20000);
      if (!entry) throw changed();
      const { target, tabKey, figureId } = entry;
      return captureBoundImage(target, async () => {
        assertPageTarget(target, await op.bind(tabKey));
        if (entry !== figures.get(key)) throw changed();
        op.guard();
      }, op, {
        type: 'CAPTURE_PAGE_FIGURES',
        expectedScope: 'figure',
        figureId,
        errorMessage: '未取得选中的主体图，请重新选择或上传实拍图。',
      });
    },
    async captureBoundRegion(target, region, verify, external) {
      const op = operation(external, false, 20000);
      return captureBoundImage(target, verify, op, {
        type: 'CAPTURE_PAGE_VISUAL_CONTEXT',
        expectedScope: 'viewport',
        errorMessage: '未取得已绑定页面的截图。',
      }, async (blob, signal) => {
        const bitmap = await awaitWithAbort(createImageBitmap(blob).then(image => {
          if (signal.aborted) image.close();
          signal.throwIfAborted();
          return image;
        }), signal);
        try {
          const sx = bitmap.width / region.viewportWidth;
          const sy = bitmap.height / region.viewportHeight;
          if (Math.abs(sx - sy) > 0.04) throw changed();
          const left = Math.ceil(Math.max(0, region.x) * sx);
          const top = Math.ceil(Math.max(0, region.y) * sy);
          const right = Math.floor(Math.min(region.viewportWidth, region.x + region.w) * sx);
          const bottom = Math.floor(Math.min(region.viewportHeight, region.y + region.h) * sy);
          if (right <= left || bottom <= top) throw changed();
          const canvas = document.createElement('canvas');
          canvas.width = right - left;
          canvas.height = bottom - top;
          const ctx = canvas.getContext('2d');
          if (!ctx) throw changed();
          ctx.drawImage(bitmap, left, top, canvas.width, canvas.height, 0, 0, canvas.width, canvas.height);
          return encodeCanvas(canvas, signal, { mime: 'image/jpeg', quality: 0.88 });
        } finally { bitmap.close(); }
      });
    },
    async captureViewport(external) {
      const op = operation(external, false, 20000);
      const target = await op.bind();
      return captureBoundImage(target, async () => {
        assertPageTarget(target, await op.bind());
        op.guard();
      }, op, {
        type: 'CAPTURE_PAGE_VISUAL_CONTEXT',
        expectedScope: 'viewport',
        errorMessage: '未取得当前视口截图，请重试。',
      });
    },
  };
}
