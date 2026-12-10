import type { VisualContextSummary } from '../../../types/domain.ts';
import type { ImagePreviewItem } from './image-preview.ts';

import { visualEvidencePreview } from './visual-evidence-view.ts';

const MESSAGE = '[data-message-id]';
const IMAGE = 'img[data-image-preview]';
const EVIDENCE = 'button[data-action="preview-visual-evidence"]';

type GalleryContext = {
  attachmentList: HTMLElement | null;
  getVisualContextSummary: (messageId: string) => VisualContextSummary | undefined;
};

export function collectImagePreviewGallery(trigger: Element | null, { attachmentList, getVisualContextSummary }: GalleryContext) {
  if (!trigger?.isConnected) return null;
  const draft = attachmentList?.contains(trigger) ? attachmentList : null;
  if (draft?.hidden) return null;
  const message = draft ? null : trigger.closest(MESSAGE);
  const group = draft ?? message;
  if (!group) return null;

  const isEvidence = message && trigger.matches(EVIDENCE);
  const selector = isEvidence ? EVIDENCE : IMAGE;
  if (!trigger.matches(selector)) return null;
  const summary = isEvidence ? getVisualContextSummary(message.getAttribute('data-message-id') || '') : undefined;
  const items: ImagePreviewItem[] = [];
  for (const node of group.querySelectorAll<HTMLElement>(selector)) {
    if (message && node.closest(MESSAGE) !== message) continue;
    if (isEvidence) {
      const preview = visualEvidencePreview(summary, Number(node.dataset.visualIndex));
      if (preview) items.push({ ...preview, trigger: node });
    } else {
      const src = node.getAttribute('src');
      if (src) items.push({ src, name: node.getAttribute('alt') || '图片预览', trigger: node });
    }
  }
  const index = items.findIndex(item => item.trigger === trigger);
  return index < 0 ? null : { items, index };
}
