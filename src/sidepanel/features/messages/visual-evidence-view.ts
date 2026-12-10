import type { VisualContextItem } from '../../../types/domain.ts';

import { normalizeVisualContextSummary } from '../../../utils/page-visual-context.ts';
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
    const detail = [item.label ? kind : '', item.method === 'crop' ? '视口内元素裁剪' : '',
      item.truncated && item.kind !== 'page' ? '部分可见' : '', item.section?.join(' / '), item.nearby]
      .filter(part => part && part !== title).join(' · ');
    const meta = `<span class="source-popover-meta"><strong class="source-popover-title">${escapeHtml(title)}</strong>
      ${detail ? `<small class="source-popover-domain">${escapeHtml(detail)}</small>` : ''}</span>`;
    return item.thumbnailDataUrl
      ? `<button type="button" class="source-popover-item source-visual-item" data-action="preview-visual-evidence" data-visual-index="${index}"
          aria-haspopup="dialog" aria-label="预览${escapeHtml(title)}的缩略图">
          <img class="source-visual-thumbnail" src="${item.thumbnailDataUrl}" alt="" loading="lazy" />${meta}
        </button>`
      : `<div class="source-popover-item source-visual-item"><span class="source-popover-icon" aria-hidden="true">${icon('image')}</span>${meta}</div>`;
  }).join('');
  const label = [...counts].map(([kind, count]) => count === 1 && kind.includes('截图') ? kind : `${kind} ${count} 张`).join(' + ');
  return { label: `已读取${label}`, cards };
}

const MAX_FULL_PREVIEWS = 18;
const fullPreviews = new Map<string, string>();

export function rememberVisualEvidencePreview(thumbnailDataUrl: string | undefined, fullDataUrl: string | undefined): void {
  if (!thumbnailDataUrl || !fullDataUrl || fullDataUrl === thumbnailDataUrl) return;
  fullPreviews.delete(thumbnailDataUrl);
  fullPreviews.set(thumbnailDataUrl, fullDataUrl);
  if (fullPreviews.size > MAX_FULL_PREVIEWS) fullPreviews.delete(fullPreviews.keys().next().value!);
}

export function visualEvidencePreview(value: unknown, index: number): { src: string; name: string } | null {
  const item = Number.isInteger(index) && index >= 0 ? normalizeVisualContextSummary(value)?.items[index] : undefined;
  if (!item?.thumbnailDataUrl) return null;
  const full = fullPreviews.get(item.thumbnailDataUrl);
  return full
    ? { src: full, name: item.label || evidenceType(item) }
    : { src: item.thumbnailDataUrl, name: `${item.label || evidenceType(item)} · 缩略图` };
}
