import { compact, uniqBy } from 'lodash-es';
import { prepareImageDataUrl } from '../../../utils/attachments.js';
import { normalizePageContext, normalizeVisualCapture } from '../../../utils/reading-context.js';
import {
  buildVisualDecisionPrompt,
  localVisualDecision,
  needsVisualPreflight,
  parseVisualDecision,
} from '../../../utils/visual-intent.js';

import type { ImageAttachment, PageContext } from '../../../types/domain.ts';
import type { VisualDecision } from '../../../types/slots.ts';

type Captures = Parameters<typeof normalizeVisualCapture>[0];
type Capture = ReturnType<typeof normalizeVisualCapture>[number];

function dataUrlOf(capture: Capture | null | undefined): string {
  return String(capture?.dataUrl || '');
}

export function visualAttachmentsFromResponse(response: Captures, page: PageContext | null | undefined, scope = 'page'): ImageAttachment[] {
  const captures = normalizeVisualCapture(response, {
    pageTitle: page?.title,
    pageUrl: page?.url,
    scope,
    fullPage: scope === 'page',
  });
  const stamp = Date.now();
  return uniqBy(captures.map((capture, index) => prepareImageDataUrl(dataUrlOf(capture), {
    name: Number.isInteger(capture?.pageNumber)
      ? `PDF-第${capture.pageNumber}页-${stamp}.jpg`
      : `${scope === 'page' ? '页面' : '画面'}-${stamp}${captures.length > 1 ? `-${index + 1}` : ''}.jpg`,
    pageTitle: capture.pageTitle || page?.title,
    pageUrl: capture.pageUrl || page?.url,
    source: 'auto-visual-context',
  })).map((attachment, index) => ({
    ...attachment,
    caption: captures[index]?.caption || attachment.caption || '',
    scope: captures[index]?.scope || scope,
    fullPage: Boolean(captures[index]?.fullPage),
  })), (item) => item.name);
}

export function decideVisualLocally(question: string, page: PageContext | null | undefined): VisualDecision {
  return needsVisualPreflight(question, page)
    ? localVisualDecision(question, page)
    : { screenshot: false, scope: 'none', reason: '无需视觉判断' };
}

export function visualDecisionMessages(question: string, page: PageContext | null | undefined) {
  return [
    { role: 'system', content: '你只负责判断是否需要查看网页截图。严格输出 JSON。' },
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
