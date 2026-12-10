import { assertPageTarget, pageTargetFields } from '../../../utils/page-target.ts';
import { awaitWithAbort } from '../../../utils/abortable.ts';
import { diagnosticFailure, safeDiagnostic } from '../../../utils/diagnostic-observer.ts';
import { createModelGateway, createModelTransport } from '../../../app/model-gateway.ts';
import { hasAutoViewportVisualSignal, localVisualDecision, needsVisualPreflight, parseVisualDecision, targetablePageFigures } from '../../../utils/visual-intent.ts';
import { PAGE_VISUAL_LIMIT, PAGE_VISUAL_TIMEOUT_MS } from '../../../utils/page-visual-context.ts';
import { selectPdfVisualPages } from '../../../utils/pdf-reader.ts';
import { visualAttachmentsFromResponse, visualDecisionMessages } from './visual-slot.ts';

import type { ImageAttachment, PageContext, ModelProfile, PageTarget, RequestProfile } from '../../../types/domain.ts';
import type { VisualDecision, VisualSlot } from '../../../types/slots.ts';
import type { ModelGateway, ModelRun } from '../../../app/model-gateway.ts';
import type { DiagnosticInput } from '../../../utils/diagnostic-schema.ts';

type DiagnosticRecorder = (event: DiagnosticInput) => unknown;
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
  recordDiagnostic?: DiagnosticRecorder | null;
  isBusy?: () => boolean;
  generateName?: () => string;
  signal?: AbortSignal;
  onCleanup?: (cleanup: () => void) => void;
}

function visualScopeStage(scope: 'figure' | 'viewport' | 'page' | 'both' | 'none'): string {
  if (scope === 'figure') return 'element';
  if (scope === 'viewport') return 'region';
  if (scope === 'page') return 'read';
  if (scope === 'both') return 'observe';
  return 'decision';
}

/** Optional visual context uses the submitting run's frozen model when supplied. */
export function createAutoVisualSlot({
  getProfile,
  sendMessage,
  renderPdfPages = null,
  fetchImpl,
  modelGateway = createModelGateway({ transport: createModelTransport({ fetchImpl }) }),
  recordDiagnostic = null,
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
    if (!needsVisualPreflight(question, page)) return { screenshot: false, scope: 'none', reason: '无需视觉判断' };
    const fallback = localVisualDecision(question, page);
    if (run?.modelInfo.supportsVision !== true) return fallback;
    const figureCount = targetablePageFigures(page).length;
    if (figureCount === 0 && (fallback.direct === true || !hasAutoViewportVisualSignal(page))) return fallback;
    try {
      const text = await run.request({
        requestId: requestId || 'visual-decision', purpose: 'visual-decision',
        messages: visualDecisionMessages(question, page), signal, timeoutMs: 8000,
        maxTokens: 120, temperature: 0,
      });
      signal.throwIfAborted();
      return parseVisualDecision(text, fallback, figureCount);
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
        if (isBusy() || !page?.url || run?.modelInfo.supportsVision !== true || typeof renderPdfPages !== 'function') return [];
        const wantsPdfVisual = needsVisualPreflight(question, page)
          || /(?:第\s*\d+\s*页|p\.?\s*\d+|page\s*\d+|公式|图|表|页面|画面|chart|figure|diagram|formula)/i.test(String(question || ''));
        if (!wantsPdfVisual) return [];
        try {
          const targetPages = selectPdfVisualPages(question, page as Parameters<typeof selectPdfVisualPages>[1], { maxPages: 2 });
          if (!targetPages.length) return [];
          const response = await awaitWithAbort(renderPdfPages(page.url, targetPages, { signal }), signal);
          signal.throwIfAborted();
          return visualAttachmentsFromResponse(response, page, 'pdf-page');
        } catch (error) {
          if ((error as Error | null | undefined)?.name === 'AbortError' || signal.aborted) throw error;
          signal.throwIfAborted();
          return [];
        }
      }
      if (isBusy() || !Number.isInteger(page?.tabId) || !page?.url || !page.documentId || run?.modelInfo.supportsVision !== true) return [];
      const target = pageTargetFields(page);
      const diagnosticContext = {
        ...(run?.runId ? { runId: run.runId } : {}),
        ...(Number.isInteger(page?.tabId) ? { tabId: page.tabId } : {}),
        ...(page?.documentId ? { documentId: page.documentId } : {}),
      };
      const candidates = targetablePageFigures(page);
      const decision = await decideWithRun(question, page, run, signal, options.requestId);
      signal.throwIfAborted();
      safeDiagnostic(recordDiagnostic, {
        event: 'reading.decision',
        source: 'page-reading',
        context: diagnosticContext,
        data: {
          purpose: 'visual-decision',
          stage: visualScopeStage(decision.scope),
          ok: decision.screenshot,
          status: decision.screenshot ? 'ok' : 'unavailable',
          elementCount: candidates.length,
          count: decision.screenshot ? (decision.figures?.length ?? 0) : 0,
        },
      });
      if (!decision?.screenshot) return [];
      const deadline = Date.now() + PAGE_VISUAL_TIMEOUT_MS;
      async function capture(scope: 'figure' | 'page' | 'viewport', figureIds: string[] = []) {
        signal.throwIfAborted();
        const available = deadline - Date.now();
        if (available <= 0) return [];
        const startedAt = Date.now();
        const captureToken = crypto.randomUUID();
        const timeout = Math.min(available, scope === 'viewport' ? PAGE_VISUAL_TIMEOUT_MS : PAGE_VISUAL_TIMEOUT_MS - 2000);
        const controller = new AbortController();
        const waitSignal = AbortSignal.any([signal, controller.signal]);
        const timer = setTimeout(() => controller.abort(), timeout);
        try {
          const response = await awaitWithAbort(sendMessage({
            type: scope === 'figure' ? 'CAPTURE_PAGE_FIGURES' : 'CAPTURE_PAGE_VISUAL_CONTEXT',
            ...target, scope, captureToken, ...(figureIds.length ? { figureIds } : {}),
          }), waitSignal);
          waitSignal.throwIfAborted();
          if (response?.error === 'PAGE_CHANGED' || response?.error === 'PAGE_NAVIGATED') assertPageTarget(target, {});
          if (!response || response.error) {
            safeDiagnostic(recordDiagnostic, {
              event: 'reading.failed',
              source: 'page-reading',
              level: 'warn',
              context: diagnosticContext,
              data: {
                purpose: 'auto-visual',
                stage: visualScopeStage(scope),
                durationMs: Date.now() - startedAt,
                elementCount: figureIds.length,
                imageCount: 0,
                ok: false,
                ...(typeof response?.error === 'string' ? { errorCode: response.error } : {}),
              },
              error: { code: typeof response?.error === 'string' ? response.error : 'VISUAL_CAPTURE_FAILED', reason: 'unavailable' },
            });
            return [];
          }
          assertPageTarget(target, response);
          const attachments = visualAttachmentsFromResponse(response, page, scope, figureIds);
          safeDiagnostic(recordDiagnostic, {
            event: 'reading.completed',
            source: 'page-reading',
            context: diagnosticContext,
            data: {
              purpose: 'auto-visual',
              stage: visualScopeStage(scope),
              durationMs: Date.now() - startedAt,
              elementCount: figureIds.length,
              imageCount: attachments.length,
              ok: attachments.length > 0,
            },
          });
          return attachments;
        } catch (error) {
          signal.throwIfAborted();
          safeDiagnostic(recordDiagnostic, {
            event: 'reading.failed',
            source: 'page-reading',
            level: 'warn',
            context: diagnosticContext,
            data: {
              purpose: 'auto-visual',
              stage: visualScopeStage(scope),
              durationMs: Date.now() - startedAt,
              elementCount: figureIds.length,
              imageCount: 0,
              ok: false,
            },
            error: diagnosticFailure(error as Parameters<typeof diagnosticFailure>[0]),
          });
          if (error && typeof error === 'object' && 'code' in error && error.code === 'PAGE_CHANGED') throw error;
          return [];
        } finally {
          clearTimeout(timer);
          if (waitSignal.aborted) {
            void Promise.resolve().then(() => sendMessage({ type: 'CANCEL_PAGE_VISUAL_CONTEXT', captureToken })).catch(() => {});
          }
        }
      }

      try {
        if (decision.scope === 'viewport') return (await capture('viewport')).slice(0, 1);
        if (decision.scope === 'page') {
          const images = await capture('page');
          return (images.length ? images : await capture('viewport')).slice(0, 1);
        }
        const preferred = localVisualDecision(question, page);
        const numbers = decision.figures ?? (preferred.screenshot ? preferred.figures : undefined) ?? [1];
        const figureLimit = decision.scope === 'both' ? PAGE_VISUAL_LIMIT - 1 : PAGE_VISUAL_LIMIT;
        const ids = numbers.slice(0, figureLimit).flatMap(index => candidates[index - 1]?.figureId ?? []);
        const images = ids.length ? await capture('figure', ids) : [];
        if (decision.scope === 'figure' && images.length) return images;
        const viewport = await capture('viewport');
        return [...images.slice(0, figureLimit), ...viewport.slice(0, 1)];
      } catch {
        signal.throwIfAborted();
        return [];
      }
    });
  }

  return Object.freeze({ decide, resolve, dispose });
}
