import { compact } from 'lodash-es';
import { assertPageTarget, pageTargetFields } from '../../../utils/page-target.ts';
import { awaitWithAbort } from '../../../utils/abortable.ts';
import { createModelGateway, createModelTransport } from '../../../app/model-gateway.ts';
import { localVisualDecision, needsVisualPreflight, parseVisualDecision } from '../../../utils/visual-intent.ts';
import { selectPdfVisualPages } from '../../../utils/pdf-reader.ts';
import { visualAttachmentsFromResponse, visualDecisionMessages } from './visual-slot.ts';

import type { ImageAttachment, PageContext, ModelProfile, PageTarget, RequestProfile } from '../../../types/domain.ts';
import type { VisualDecision, VisualSlot } from '../../../types/slots.ts';
import type { ModelGateway, ModelRun } from '../../../app/model-gateway.ts';

type VisualRequest = NonNullable<Parameters<VisualSlot['resolve']>[2]>;
type Run = NonNullable<VisualRequest['modelRun']>;
type Captures = NonNullable<Parameters<typeof visualAttachmentsFromResponse>[0]>;
type CaptureReply = Captures & PageTarget & { error?: string };
interface AutoVisualOptions {
  getProfile?(): RequestProfile | ModelProfile | null | undefined;
  sendMessage(message: object): Promise<CaptureReply>;
  renderPdfPages?: ((url: string, pages: number[], options: { signal: AbortSignal }) => Promise<Captures>) | null;
  fetchImpl?: typeof fetch;
  modelGateway?: ModelGateway;
  isBusy?: () => boolean;
  generateName?: () => string;
  signal?: AbortSignal;
  onCleanup?: (cleanup: () => void) => void;
}

/** Optional visual context uses the submitting run's frozen model when supplied. */
export function createAutoVisualSlot({
  getProfile,
  sendMessage,
  renderPdfPages = null,
  fetchImpl,
  modelGateway = createModelGateway({ transport: createModelTransport({ fetchImpl }) }),
  isBusy = () => false,
  generateName = () => String(Date.now()),
  signal: lifetimeSignal,
  onCleanup,
}: AutoVisualOptions): VisualSlot & { dispose(): void } {
  lifetimeSignal?.throwIfAborted();
  const operations = new Set<AbortController>();
  let disposed = false;

  function assertActive() {
    if (disposed) throw new DOMException('视觉能力已释放。', 'AbortError');
    lifetimeSignal?.throwIfAborted();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    lifetimeSignal?.removeEventListener('abort', dispose);
    for (const controller of operations) controller.abort();
    operations.clear();
  }
  onCleanup?.(dispose);
  lifetimeSignal?.addEventListener('abort', dispose, { once: true });

  async function withRun<T>(options: VisualRequest, operation: (run: Run | undefined, signal: AbortSignal) => T): Promise<Awaited<T>> {
    assertActive();
    const controller = new AbortController();
    const parents = [...new Set([lifetimeSignal, options.signal, options.modelRun?.signal].filter(Boolean) as AbortSignal[])];
    const cancel = () => controller.abort(parents.find(parent => parent.aborted)?.reason);
    for (const parent of parents) parent.addEventListener('abort', cancel, { once: true });
    if (parents.some(parent => parent.aborted)) cancel();
    operations.add(controller);
    let ownedRun: ModelRun | undefined;
    try {
      controller.signal.throwIfAborted();
      let run = options.modelRun;
      if (!run) {
        const profile = getProfile?.();
        if (profile) run = ownedRun = modelGateway.createRun({
          runId: `visual-${generateName()}`, profile: profile as NonNullable<Parameters<ModelGateway['createRun']>[0]>['profile'], signal: controller.signal,
        });
      }
      return await operation(run, controller.signal);
    } finally {
      ownedRun?.dispose();
      for (const parent of parents) parent.removeEventListener('abort', cancel);
      operations.delete(controller);
    }
  }

  async function decideWithRun(question: string, page: PageContext | null | undefined, run: Run | undefined, signal: AbortSignal, requestId?: string): Promise<VisualDecision> {
    signal.throwIfAborted();
    const fallback = localVisualDecision(question, page);
    if (!needsVisualPreflight(question, page)) return { screenshot: false, scope: 'none', reason: '无需视觉判断' };
    if (fallback?.direct === true) return fallback;
    if (!run) return fallback;
    try {
      const text = await run.request({
        requestId: requestId || 'visual-decision', purpose: 'visual-decision',
        messages: visualDecisionMessages(question, page), signal, timeoutMs: 8000,
        maxTokens: 80, temperature: 0,
      });
      signal.throwIfAborted();
      return parseVisualDecision(text, fallback);
    } catch {
      signal.throwIfAborted();
      return fallback;
    }
  }

  function decide(question: string, page: PageContext | null | undefined, options: VisualRequest = {}): Promise<VisualDecision> {
    return withRun(options, (run, signal) => decideWithRun(question, page, run, signal, options.requestId));
  }

  function resolve(question: string, page: PageContext | null | undefined, options: VisualRequest = {}): Promise<ImageAttachment[]> {
    return withRun(options, async (run, signal) => {
      if (page?.structure?.pdf) {
        if (isBusy() || !page?.url || !run?.modelInfo.supportsVision || typeof renderPdfPages !== 'function') return [];
        const wantsPdfVisual = needsVisualPreflight(question, page)
          || /(?:第\s*\d+\s*页|p\.?\s*\d+|page\s*\d+|公式|图|表|页面|画面|chart|figure|diagram|formula)/i.test(String(question || ''));
        if (!wantsPdfVisual) return [];
        try {
          const targetPages = selectPdfVisualPages(question, page as Parameters<typeof selectPdfVisualPages>[1], { maxPages: 2 });
          if (!targetPages.length) return [];
          const response = await awaitWithAbort(renderPdfPages(page.url, targetPages, { signal }), signal);
          signal.throwIfAborted();
          return compact(visualAttachmentsFromResponse(response, page, 'pdf-page'));
        } catch (error) {
          if ((error as Error | null | undefined)?.name === 'AbortError' || signal.aborted) throw error;
          signal.throwIfAborted();
          return [];
        }
      }
      if (isBusy() || !Number.isInteger(page?.tabId) || !page?.url || !run?.modelInfo.supportsVision) return [];
      const target = pageTargetFields(page);
      const decision = await decideWithRun(question, page, run, signal, options.requestId);
      signal.throwIfAborted();
      if (!decision?.screenshot) return [];
      try {
        const scope = decision.scope === 'viewport' ? 'viewport' : 'page';
        const response = await awaitWithAbort(sendMessage({
          type: 'CAPTURE_PAGE_VISUAL_CONTEXT', ...target, scope, maxEdge: 1600, maxHeight: 12000,
        }), signal);
        signal.throwIfAborted();
        if (response?.error) return [];
        assertPageTarget(target, response);
        return compact(visualAttachmentsFromResponse(response, page, scope));
      } catch {
        signal.throwIfAborted();
        return [];
      }
    });
  }

  return Object.freeze({ decide, resolve, dispose });
}
