import type { ImageAttachment, PageContext, PageSource, PageTarget } from '../../../types/domain.ts';
import type { PageReadTools, ReadOnlyToolDefinition, ToolExecutionOutcome, ToolParameterSchema } from '../../../types/tools.ts';
import type { renderPdfPagesToImages } from '../../../utils/pdf-reader.ts';
import type { ReadableTab } from './page-control-state.ts';

import { awaitWithAbort } from '../../../utils/abortable.ts';
import { assertPageTarget, requireBoundPageTarget } from '../../../utils/page-target.ts';
import { PAGE_VISUAL_LIMIT, PAGE_VISUAL_MAX_BYTES, PAGE_VISUAL_TIMEOUT_MS, summarizeVisualContext, visualRasterBytes } from '../../../utils/page-visual-context.ts';
import { pageContextForModel } from '../../../utils/reading-context.ts';
import { parseRepositoryUrl } from '../../../utils/repository-reader.ts';
import { pageSourceFor } from '../../../utils/turn-source.ts';
import { targetablePageFigures } from '../../../utils/visual-intent.ts';
import { visualAttachmentsFromResponse } from '../visual-context/visual-slot.ts';
import { isReadablePageUrl } from './page-control-state.ts';
import { buildRepoAndSiteTools } from './repo-site-tools.ts';

type BoundTarget = Readonly<{ tabId: number; expectedUrl: string; documentId?: string }>;
type CaptureReply = NonNullable<Parameters<typeof visualAttachmentsFromResponse>[0]> & PageTarget & { error?: string; code?: string; message?: string };
type Ports = {
  queryActiveTab(): Promise<ReadableTab | null | undefined>;
  sendMessage(message: object): Promise<unknown>;
  watchTarget?(target: BoundTarget, windowId: number | undefined, onChanged: () => void): () => void;
  fetchImpl?: typeof fetch;
  renderPdfPages?: typeof renderPdfPagesToImages;
  readDeep?(options: { target: PageTarget; signal: AbortSignal; timeoutMs: number; deep: true; lazyLoad: false }): Promise<PageContext | null>;
};

const PDF_MAX_PAGES = 2;
const DEEP_TIMEOUT_MS = 20000;
const VISUAL_RESULT_BYTES = 4096;
const DEEP_RESULT_BYTES = 8192;
const TOOL_POLICY = { access: 'read-only', scope: 'page', cancellation: 'abort-signal', retrySafe: true } as const;
const EMPTY_PARAMETERS = { type: 'object', properties: {}, required: [], additionalProperties: false } as const;
const noArguments = (input: unknown) => input && typeof input === 'object' && !Array.isArray(input) && Object.keys(input).length === 0 ? true : undefined;

function numberedParameters(key: string, maximum: number, limit: number): ToolParameterSchema {
  return { type: 'object', properties: { [key]: { type: 'array', items: { type: 'integer', minimum: 1, maximum },
    minItems: 1, maxItems: limit, uniqueItems: true } }, required: [key], additionalProperties: false };
}

function validateNumbers(input: unknown, key: string, maximum: number, limit: number): number[] | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== 1 || !Object.hasOwn(input, key)) return;
  const values: unknown = (input as Record<string, unknown>)[key];
  if (!Array.isArray(values) || !values.length || values.length > limit || new Set(values).size !== values.length
    || !values.every((item): item is number => typeof item === 'number' && Number.isInteger(item) && item >= 1 && item <= maximum)) return;
  return [...values].sort((left, right) => left - right);
}

function changedPage() {
  return Object.assign(new Error('页面或活动标签页在读取过程中发生了变化，请返回原页面后重试。'), { code: 'PAGE_CHANGED' });
}

function captureError(response: CaptureReply | null | undefined): void {
  const code = response?.code || response?.error;
  if (!code) return;
  if (/^(?:PAGE_CHANGED|PAGE_NAVIGATED|DOCUMENT_CHANGED)$/.test(code)) throw changedPage();
  if (code === 'TimeoutError') throw new DOMException('读取页面视觉证据超时。', 'TimeoutError');
  if (code === 'AbortError') throw new DOMException('页面视觉读取已取消。', 'AbortError');
  if (/PERMISSION|DENIED|FORBIDDEN|REJECTED|NotAllowedError|SecurityError/i.test(code)
    || /权限|拒绝|不允许|denied|not permitted|cannot access/i.test(response?.message ?? '')) {
    throw Object.assign(new Error('浏览器未授权读取此页面。'), { code: 'PAGE_VISUAL_PERMISSION_DENIED' });
  }
  throw new Error('没有取得页面视觉证据。');
}

function rasterWithinBudget(dataUrl: unknown): boolean {
  const bytes = visualRasterBytes(dataUrl);
  return bytes > 0 && bytes <= PAGE_VISUAL_MAX_BYTES;
}

function visualOutcome(source: PageSource, attachments: ImageAttachment[], requested: number): ToolExecutionOutcome {
  const ephemeralImages = attachments.flatMap(attachment => {
    const evidence = summarizeVisualContext([attachment])?.items[0];
    return evidence && attachment.dataUrl ? [{ evidence, dataUrl: attachment.dataUrl }] : [];
  });
  return { ok: ephemeralImages.length > 0,
    payload: { url: source.url, images: ephemeralImages.map(({ evidence }) => ({ kind: evidence.kind, label: evidence.label,
      ...(evidence.figureId ? { figureId: evidence.figureId } : {}), ...(evidence.method ? { method: evidence.method } : {}),
      ...(evidence.truncated ? { truncated: true } : {}) })) },
    ephemeralImages, ...(ephemeralImages.length ? { sources: [source] } : {}),
    ...(ephemeralImages.length < requested || ephemeralImages.some(image => image.evidence.truncated) ? { truncated: true } : {}),
    ...(ephemeralImages.length ? {} : { errorCode: 'PAGE_VISUAL_UNAVAILABLE' }),
  };
}

function deepMetadata(page: PageContext) {
  const value = page.deepReading ?? page.structure?.deepReading;
  return value && typeof value === 'object' ? value as { source?: string; available?: boolean; truncated?: boolean; error?: string } : undefined;
}

/** Browser ports only accept the page staged for this turn. No model argument can select a tab, document or URL. */
export function createPageReadTools({ queryActiveTab, sendMessage, watchTarget, renderPdfPages, readDeep, fetchImpl }: Ports): PageReadTools {
  const plan: PageReadTools = ({ page, profile, allowDeepReading }) => {
    if (!isReadablePageUrl(page.url)) return null;
    let target: BoundTarget;
    try {
      const { tabId, url, documentId } = requireBoundPageTarget(page);
      if (tabId < 0) return null;
      target = Object.freeze({ tabId, expectedUrl: url, ...(documentId ? { documentId } : {}) });
    } catch { return null; }

    const remote = buildRepoAndSiteTools({ page, target, fetchImpl });
    const tools = [...remote.tools];
    const instructions = remote.instructions ? [remote.instructions] : [];
    const pdf = page.structure?.pdf;
    const canCapture = !pdf && Boolean(target.documentId) && profile.supportsVision === true;
    const figures = canCapture ? structuredClone(targetablePageFigures(page)) : [];
    const visualPage = { ...target, url: target.expectedUrl, title: page.title, text: '', figures };
    const source = pageSourceFor(page)!;

    async function activeTab(signal: AbortSignal) {
      signal.throwIfAborted();
      const tab = await awaitWithAbort(queryActiveTab(), signal);
      signal.throwIfAborted();
      assertPageTarget({ tabId: target.tabId, expectedUrl: target.expectedUrl }, tab ?? {});
      if (tab?.documentId) assertPageTarget(target, tab);
      return tab;
    }

    async function withTarget<T>(parent: AbortSignal, operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
      const active = await activeTab(parent);
      const monitor = new AbortController();
      const signal = AbortSignal.any([parent, monitor.signal]);
      const stopWatching = watchTarget?.(target, active?.windowId, () => monitor.abort(changedPage()));
      try {
        signal.throwIfAborted();
        const result = await awaitWithAbort(operation(signal), signal);
        await activeTab(signal);
        signal.throwIfAborted();
        return result;
      } finally { stopWatching?.(); }
    }

    function capture(scope: 'figure' | 'viewport', parent: AbortSignal, figureIds: string[] = []) {
      return withTarget(parent, async signal => {
        const captureToken = crypto.randomUUID();
        const cancel = () => { void Promise.resolve().then(() => sendMessage({ type: 'CANCEL_PAGE_VISUAL_CONTEXT', captureToken })).catch(() => {}); };
        signal.addEventListener('abort', cancel, { once: true });
        try {
          const response = await awaitWithAbort(sendMessage({ ...target, captureToken, scope,
            type: scope === 'figure' ? 'CAPTURE_PAGE_FIGURES' : 'CAPTURE_PAGE_VISUAL_CONTEXT',
            ...(figureIds.length ? { figureIds } : {}),
          }), signal) as CaptureReply | null;
          signal.throwIfAborted();
          captureError(response);
          assertPageTarget(target, response ?? {});
          const images = Array.isArray(response?.images) ? response.images : [];
          return { images: images.filter(item => item && typeof item === 'object'
            && item.scope === scope && rasterWithinBudget(item.dataUrl)).slice(0, scope === 'figure' ? PAGE_VISUAL_LIMIT : 1) };
        } finally { signal.removeEventListener('abort', cancel); }
      }).then(response => {
        parent.throwIfAborted();
        return visualAttachmentsFromResponse(response, visualPage, scope, figureIds);
      });
    }

    if (figures.length) {
      const readFigures: ReadOnlyToolDefinition<number[]> = { ...TOOL_POLICY, name: 'read_page_figures', requiresVision: true,
        description: '按当前页主体图索引读取一个或多个指定的图，包括视口外的图。核对图表数据、架构图或图中文字时优先使用；纯文字总结不要调用。',
        parameters: numberedParameters('figures', figures.length, PAGE_VISUAL_LIMIT), timeoutMs: PAGE_VISUAL_TIMEOUT_MS, maxResultBytes: VISUAL_RESULT_BYTES,
        validateArgs: input => validateNumbers(input, 'figures', figures.length, PAGE_VISUAL_LIMIT),
        canonicalKey: numbers => numbers.join(','),
        async execute(numbers, { signal, pageTarget }) {
          assertPageTarget(target, pageTarget);
          return visualOutcome(source, await capture('figure', signal, numbers.map(number => figures[number - 1]!.figureId)), numbers.length);
        },
      };
      tools.push(readFigures);
      instructions.push(`read_page_figures 使用从 1 开始的编号。主体图索引（编号 → figure_id）：${figures.map((figure, index) => `${index + 1} → ${figure.figureId}`).join('，')}。图注参照本轮页面资料。`);
    }
    const captureViewport = canCapture ? (signal: AbortSignal) => capture('viewport', AbortSignal.any([signal, AbortSignal.timeout(PAGE_VISUAL_TIMEOUT_MS)])) : undefined;
    if (captureViewport) {
      const viewport: ReadOnlyToolDefinition<true> = { ...TOOL_POLICY, name: 'capture_page_viewport', requiresVision: true,
        description: '读取当前可见的页面视口画面，包含可见视频帧或视觉布局。仅在需要整屏布局、视频画面或没有合适主体图索引时调用；纯文字总结不要调用。',
        parameters: EMPTY_PARAMETERS, timeoutMs: PAGE_VISUAL_TIMEOUT_MS, maxResultBytes: VISUAL_RESULT_BYTES,
        validateArgs: noArguments, canonicalKey: () => 'viewport',
        async execute(_args, { signal, pageTarget }) {
          assertPageTarget(target, pageTarget);
          return visualOutcome(source, await capture('viewport', signal), 1);
        },
      };
      tools.push(viewport);
    }

    const pageCount = pdf && typeof pdf === 'object' && 'pageCount' in pdf ? pdf.pageCount : undefined;
    if (profile.supportsVision === true && renderPdfPages && typeof pageCount === 'number' && Number.isSafeInteger(pageCount) && pageCount > 0) {
      const renderPages: ReadOnlyToolDefinition<number[]> = { ...TOOL_POLICY, name: 'render_pdf_pages', requiresVision: true,
        description: '渲染当前 PDF 指定页的图像。仅在提取文字看不清公式、表格、扫描页或图时调用。',
        parameters: numberedParameters('pages', pageCount, PDF_MAX_PAGES), timeoutMs: DEEP_TIMEOUT_MS, maxResultBytes: VISUAL_RESULT_BYTES,
        validateArgs: input => validateNumbers(input, 'pages', pageCount, PDF_MAX_PAGES),
        canonicalKey: numbers => numbers.join(','),
        async execute(pages, { signal, pageTarget }) {
          assertPageTarget(target, pageTarget);
          const rendered = await withTarget(signal, async renderSignal => {
            // Built-in PDF tabs may have no document ID. If we have one, verify it on both sides of rendering.
            const verifyDocument = async () => {
              renderSignal.throwIfAborted();
              if (!target.documentId) return;
              const reply = await awaitWithAbort(sendMessage({ type: 'CAPTURE_PAGE_TARGET', ...target }), renderSignal) as CaptureReply | null;
              captureError(reply);
              assertPageTarget(target, reply ?? {});
            };
            await verifyDocument();
            renderSignal.throwIfAborted();
            const result = await renderPdfPages(target.expectedUrl, pages, { signal: renderSignal, maxPages: PDF_MAX_PAGES,
              maxTotalBytes: PDF_MAX_PAGES * PAGE_VISUAL_MAX_BYTES, includeThumbnails: true });
            await verifyDocument();
            return result;
          });
          signal.throwIfAborted();
          const images = pages.flatMap(number => {
            const image = rendered.images.find(item => item.pageNumber === number && rasterWithinBudget(item.dataUrl));
            return image ? [{ ...image, caption: `PDF 第 ${number} 页` }] : [];
          });
          return visualOutcome(source, visualAttachmentsFromResponse({ images }, visualPage, 'pdf-page'), pages.length);
        },
      };
      tools.push(renderPages);
      instructions.push(`当前 PDF 共 ${pageCount} 页。render_pdf_pages 的页码从 1 开始，每次最多 2 页。`);
    }

    if (!pdf && !remote.tools.some(tool => tool.scope === 'repository')
      && target.documentId && readDeep && allowDeepReading && page.bodyStatus !== 'unavailable' && page.text.trim()
      && page.readingAssessment?.mode !== 'basic' && !page.readingAssessment?.attempted?.includes('deep')
      && deepMetadata(page)?.source !== 'cdp' && page.semanticTreeSource !== 'cdp-ax') {
      const readPage: ReadOnlyToolDefinition<true> = { ...TOOL_POLICY, name: 'deep_read_page',
        description: '补读当前页的可访问性树和 DOM 结构。仅在已提供正文疑似漏掉标题、动态表格或控件状态时调用；正文足够时不要调用。',
        parameters: EMPTY_PARAMETERS, timeoutMs: DEEP_TIMEOUT_MS, maxResultBytes: DEEP_RESULT_BYTES,
        validateArgs: noArguments, canonicalKey: () => 'deep',
        async execute(_args, { signal, pageTarget, deadlineAt }): Promise<ToolExecutionOutcome> {
          assertPageTarget(target, pageTarget);
          const deep = await withTarget(signal, readSignal => readDeep({ deep: true, lazyLoad: false, signal: readSignal,
            timeoutMs: Math.max(1, Math.min(DEEP_TIMEOUT_MS, deadlineAt - Date.now())), target: { ...target, url: target.expectedUrl } }));
          if (!deep) return { ok: false, payload: {}, errorCode: 'PAGE_DEEP_UNAVAILABLE' };
          assertPageTarget(target, deep);
          const metadata = deepMetadata(deep);
          if (metadata?.source !== 'cdp' || metadata.available !== true || !deep.text || deep.bodyStatus === 'unavailable') {
            if (/权限|拒绝|不允许|denied|not permitted|cannot access/i.test(metadata?.error || '')) {
              throw Object.assign(new Error('网页深度读取权限被拒绝。'), { code: 'DEEP_READING_PERMISSION_DENIED' });
            }
            return { ok: false, payload: {}, errorCode: 'PAGE_DEEP_UNAVAILABLE' };
          }
          return { ok: true, payload: { url: target.expectedUrl, text: pageContextForModel(deep) }, sources: [pageSourceFor(deep)!],
            ...(deep.truncated || metadata.truncated ? { truncated: true } : {}) };
        },
      };
      tools.push(readPage);
    }

    return tools.length ? { target, tools, instructions: instructions.join('\n'), referenceData: remote.referenceData, captureViewport } : null;
  };
  plan.supportsRepository = url => Boolean(parseRepositoryUrl(url));
  return plan;
}
