import type { VisualContextItem } from '../../../types/domain.ts';
import type { ImagePreviewItem } from './image-preview.ts';

import { safeAttachmentDataUrl } from '../../../utils/attachments.ts';
import { normalizeVisualContextSummary, safeHttpsImageSource } from '../../../utils/page-visual-context.ts';
import { escapeHtml } from '../../core/dom.ts';
import { icon } from '../../icons.ts';

function evidenceType(item: VisualContextItem): string {
  switch (item.kind) {
    case 'page': return item.truncated ? '部分页面截图' : '整页截图';
    case 'viewport': return '视口截图';
    case 'pdf-page': return 'PDF 页面图';
    case 'figure':
      if (item.figureType === 'canvas' || item.figureType === 'svg') return '页面图表';
      return item.method === 'crop' ? '页面图片裁剪' : '页面原图';
  }
}

export function visualEvidenceView(value: unknown): { label: string; cards: string } | null {
  const summary = normalizeVisualContextSummary(value);
  if (!summary) return null;
  const counts = new Map<string, number>();
  const cards = summary.items.map((item, index) => {
    const kind = evidenceType(item);
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
    const title = item.label || kind;
    const details = [kind, item.method === 'crop' ? '视口内元素裁剪' : '',
      item.truncated && item.kind !== 'page' ? '部分可见' : '', item.section?.join(' / '), item.nearby];
    const detail = [...new Set(details.filter(part => part && part !== title))].join(' · ');
    const meta = `<span class="source-popover-meta"><strong class="source-popover-title">${escapeHtml(title)}</strong>
      ${detail ? `<small class="source-popover-domain">${escapeHtml(detail)}</small>` : ''}</span>`;
    const media = item.thumbnailDataUrl
      ? `<img class="source-visual-thumbnail" src="${item.thumbnailDataUrl}" alt="" loading="lazy" />`
      : `<span class="source-popover-icon" aria-hidden="true">${icon('image')}</span>`;
    return item.thumbnailDataUrl || safeHttpsImageSource(item.src)
      ? `<button type="button" class="source-popover-item source-visual-item" data-action="preview-visual-evidence" data-visual-index="${index}"
          aria-haspopup="dialog" aria-label="预览${escapeHtml(title)}">${media}${meta}</button>`
      : `<div class="source-popover-item source-visual-item">${media}${meta}</div>`;
  }).join('');
  const label = [...counts].map(([kind, count]) => count === 1 && kind.includes('截图') ? kind : `${kind} ${count} 张`).join(' + ');
  return { label: `已读取${label}`, cards };
}

const MAX_FULL_PREVIEWS = 18;
const fullPreviews = new Map<string, string>();

export function rememberVisualEvidencePreview(thumbnailDataUrl: string | undefined, fullDataUrl: string | undefined): void {
  const full = safeAttachmentDataUrl(fullDataUrl);
  if (!thumbnailDataUrl || !full || full === thumbnailDataUrl) return;
  fullPreviews.delete(thumbnailDataUrl);
  fullPreviews.set(thumbnailDataUrl, full);
  if (fullPreviews.size > MAX_FULL_PREVIEWS) fullPreviews.delete(fullPreviews.keys().next().value!);
}

export function visualEvidencePreview(value: unknown, index: number): Omit<ImagePreviewItem, 'trigger'> | null {
  const item = Number.isInteger(index) && index >= 0 ? normalizeVisualContextSummary(value)?.items[index] : undefined;
  if (!item) return null;
  const name = item.label || evidenceType(item);
  const thumbnail = item.thumbnailDataUrl;
  const full = thumbnail ? fullPreviews.get(thumbnail) : undefined;
  if (full) return { src: full, name };

  const src = safeHttpsImageSource(item.src);
  const thumbnailName = `${name} · 缩略图`;
  if (src) return { src, name, ...(thumbnail ? { fallbackSrc: thumbnail, fallbackName: thumbnailName } : {}) };
  return thumbnail ? { src: thumbnail, name: thumbnailName } : null;
}
