import { compact } from 'lodash-es';
import { prepareImageDataUrl } from '../../../utils/attachments.ts';
import { normalizePageContext, normalizeVisualCapture } from '../../../utils/reading-context.ts';
import {
  buildVisualDecisionPrompt,
  localVisualDecision,
  needsVisualPreflight,
  parseVisualDecision,
  targetablePageFigures,
} from '../../../utils/visual-intent.ts';
import { isPageVisualKind, normalizeVisualContextSummary, PAGE_VISUAL_LIMIT } from '../../../utils/page-visual-context.ts';
import { rememberVisualEvidencePreview } from '../messages/visual-evidence-view.ts';

import type { ImageAttachment, PageContext } from '../../../types/domain.ts';
import type { VisualDecision } from '../../../types/slots.ts';

type Captures = Parameters<typeof normalizeVisualCapture>[0];
type Capture = ReturnType<typeof normalizeVisualCapture>[number];

function dataUrlOf(capture: Capture | null | undefined): string {
  return String(capture?.dataUrl || '');
}

export function visualAttachmentsFromResponse(response: Captures, page: PageContext | null | undefined, scope = 'page', figureIds: readonly string[] = []): ImageAttachment[] {
  const captures = normalizeVisualCapture(response, {
    pageTitle: page?.title,
    pageUrl: page?.url,
    scope,
    fullPage: scope === 'page',
  });
  const figures = targetablePageFigures(page);
  const stamp = Date.now();
  const seen = new Set<string>();
  return captures.flatMap((capture, index): ImageAttachment[] => {
    const kind = capture.scope || scope;
    if (!isPageVisualKind(kind) || (capture.pageUrl && page?.url && capture.pageUrl !== page.url)) return [];
    const figure = scope === 'figure' && kind === 'figure' && figureIds.includes(capture.figureId)
      ? figures.find(item => item.figureId === capture.figureId) : undefined;
    if ((scope === 'figure' || kind === 'figure') && (!figure || figure.type !== capture.figureType || seen.has(capture.figureId))) return [];
    if (figure) seen.add(figure.figureId);
    const label = capture.caption || figure?.caption || figure?.alt || figure?.title
      || (capture.pageNumber ? `PDF 第 ${capture.pageNumber} 页` : '');
    const section = capture.section.length ? capture.section : figure?.section;
    const nearby = capture.nearby || figure?.nearby;
    const evidence = normalizeVisualContextSummary({ version: 1, items: [{ ...capture, kind, label, section, nearby }] })?.items[0];
    const attachment = prepareImageDataUrl(dataUrlOf(capture), {
      name: capture.pageNumber ? `PDF-第${capture.pageNumber}页-${stamp}.jpg`
        : `${kind === 'figure' ? '页面图' : kind === 'page' ? '整页' : '视口'}-${stamp}-${index + 1}.jpg`,
      pageTitle: capture.pageTitle || page?.title,
      pageUrl: page?.url || capture.pageUrl,
      source: 'auto-visual-context',
    });
    rememberVisualEvidencePreview(evidence?.thumbnailDataUrl, attachment.dataUrl);
    return [{ ...attachment, width: capture.width, height: capture.height, caption: evidence?.label, section: evidence?.section,
      nearby: evidence?.nearby, figureId: figure?.figureId, scope: kind, fullPage: capture.fullPage,
      truncated: capture.truncated, visualEvidence: evidence }];
  }).slice(0, PAGE_VISUAL_LIMIT);
}

export function decideVisualLocally(question: string, page: PageContext | null | undefined): VisualDecision {
  return needsVisualPreflight(question, page)
    ? localVisualDecision(question, page)
    : { screenshot: false, scope: 'none', reason: '无需视觉判断' };
}

export function visualDecisionMessages(question: string, page: PageContext | null | undefined) {
  return [
    { role: 'system', content: '判断是否需要网页视觉证据，以及采用哪种读取范围。严格输出 JSON。' },
    { role: 'user', content: buildVisualDecisionPrompt(question, page) },
  ];
}

export function parseVisualResponse(payload: { choices?: { message?: { content?: string | { text?: string }[] } }[] } | null, fallback: VisualDecision | null): VisualDecision | null {
  const content = payload?.choices?.[0]?.message?.content;
  const value = Array.isArray(content)
    ? content.map((part) => part?.text || '').join('')
    : content;
  return parseVisualDecision(value, fallback);
}

export function normalizeSelectedPage(value: Parameters<typeof normalizePageContext>[0]) {
  return normalizePageContext(value);
}

export function compactVisualAttachments(values: (ImageAttachment | false | null | undefined)[]): ImageAttachment[] {
  return compact(values);
}
