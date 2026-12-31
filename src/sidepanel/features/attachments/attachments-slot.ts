import type { Attachment } from '../../../types/domain.ts';

export type AttachmentView = Attachment & {
  ephemeralScope?: 'turn-tab-reference';
  truncated?: boolean;
  pages?: number;
};

interface AttachmentSlotOptions {
  getAttachments: () => AttachmentView[];
  setAttachments: (attachments: AttachmentView[]) => void;
  canAddImage: () => boolean;
  onChanged?: () => void;
}

import { compact, uniqBy } from 'lodash-es';
import { imageAttachmentLoadError, prepareAttachment, safeAttachmentDataUrl } from '../../../utils/attachments.ts';
import { attachmentOriginLabel } from '../../../utils/reading-context.ts';
import { sourceRangeLabel } from '../../../utils/source-document.ts';
import { $, escapeHtml, text, toast } from '../../core/dom.ts';
import { formatBytes } from '../../core/format.ts';
import { icon } from '../../icons.ts';

export const ATTACHMENT_LIMIT = 6;

export function attachmentIcon(attachment: AttachmentView | null | undefined): string {
  if (attachment?.type === 'image') return 'image';
  if (attachment?.type === 'skill') return 'sparkles';
  if (attachment?.ephemeralScope === 'turn-tab-reference') return 'globe';
  return 'file';
}

export function attachmentDetail(attachment: AttachmentView | null | undefined): string {
  if (attachment?.type === 'skill') return 'Skill · 仅用于本次提问';
  if (attachment?.type === 'image') {
    if (attachment.width && attachment.height) return `${attachment.width} × ${attachment.height}`;
    return attachment.size ? formatBytes(attachment.size) : '图片';
  }
  if (attachment?.ephemeralScope === 'turn-tab-reference') {
    return [
      '本轮网页引用',
      formatBytes(attachment?.size),
      attachment?.truncated ? '内容已截断' : '',
    ].filter(Boolean).join(' · ');
  }
  return [
    attachment?.type === 'document' ? sourceRangeLabel(attachment.sourceRange) : '',
    formatBytes(attachment?.size),
    attachment?.pages ? `${attachment.pages} 页` : '',
    attachment?.truncated ? '内容已截断' : '',
  ].filter(Boolean).join(' · ');
}

export function renderAttachmentList(attachments: AttachmentView[]): void {
  const list = $('#attachment-list') as HTMLElement | null;
  if (!list) return;
  renderAttachmentItems(list, attachments);
  const button = $('#attach-button') as HTMLButtonElement | null;
  if (button) button.disabled = false;
}

export function renderAttachmentItems(list: HTMLElement, attachments: AttachmentView[], { previewDocuments = false } = {}): void {
  list.hidden = !attachments.length;
  list.innerHTML = attachments.map((attachment) => {
    const image = attachment.type === 'image' ? safeAttachmentDataUrl(attachment.dataUrl) : '';
    const origin = attachmentOriginLabel(attachment);
    const loadError = imageAttachmentLoadError(attachment);
    const isTabRef = attachment.ephemeralScope === 'turn-tab-reference';
    const kindClass = isTabRef ? `${escapeHtml(attachment.type)} tab-ref` : escapeHtml(attachment.type);
    const iconName = attachmentIcon(attachment);
    const preview = previewDocuments && attachment.type === 'document';
    const skillPinButton = attachment.type === 'skill' && attachment.id
      ? `<button class="attachment-skill-pin" type="button" data-pin-skill-id="${escapeHtml(attachment.id)}" aria-label="将技能 ${escapeHtml(attachment.name)} 设为本对话常驻" title="设为本对话长期生效">设为常驻</button>`
      : '';
    return `<div class="attachment-item ${kindClass}${loadError ? ' attachment-unavailable' : ''}" title="${escapeHtml(loadError || attachment.name)}">
      ${preview ? `<button type="button" class="attachment-preview" data-preview-document="${escapeHtml(attachment.id)}" aria-label="预览文件 ${escapeHtml(attachment.name)}" aria-haspopup="dialog">` : ''}
      ${image ? `<img data-image-preview tabindex="0" role="button" aria-haspopup="dialog" aria-label="查看图片 ${escapeHtml(attachment.name)}" title="点击放大" src="${image}" alt="${escapeHtml(attachment.name)}" />` : `<span class="attachment-file-icon">${icon(iconName)}</span>`}
      <span class="attachment-copy"><strong>${escapeHtml(attachment.name)}</strong><small>${escapeHtml(attachmentDetail(attachment))}</small>${origin ? `<small class="attachment-origin">${escapeHtml(origin)}</small>` : ''}${loadError ? `<small class="attachment-error">${escapeHtml(loadError)}</small>` : ''}</span>
      ${preview ? '</button>' : ''}${skillPinButton}
      <button class="attachment-remove" type="button" data-attachment-id="${escapeHtml(attachment.id)}" aria-label="移除附件 ${escapeHtml(attachment.name)}">${icon('close')}</button>
    </div>`;
  }).join('');
}

export function mergeAttachments<T extends AttachmentView>(current: readonly T[], incoming: readonly T[]): T[] {
  return uniqBy([...current, ...incoming], (item) =>
    `${item.type}\u0000${item.name}\u0000${item.size}\u0000${item.type === 'document' ? sourceRangeLabel(item.sourceRange) : ''}`).slice(0, ATTACHMENT_LIMIT);
}

export function removeAttachment<T extends AttachmentView>(attachments: readonly T[], id: string): T[] {
  return attachments.filter((attachment) => attachment.id !== id);
}

export function hasImage(attachments: readonly AttachmentView[]): boolean {
  return attachments.some((attachment) => attachment.type === 'image');
}

export function hasDocument(attachments: readonly AttachmentView[]): boolean {
  return attachments.some((attachment) => attachment.type === 'document');
}

export function describeAttachmentError(error: { message?: unknown } | null | undefined): string {
  return text(error?.message) || '无法读取附件。';
}

export function createAttachmentSlot({
  getAttachments,
  setAttachments,
  canAddImage,
  onChanged,
}: AttachmentSlotOptions) {
  async function add(files: ArrayLike<File> | Iterable<File> | null | undefined, kind: string): Promise<{ added: number; errors: string[] }> {
    const selected = Array.from(files || []);
    if (!selected.length) return { added: 0, errors: [] };
    if (kind === 'image' && !canAddImage()) {
      toast('当前模型未标记视觉能力，图片无法被理解。', 'error');
      return { added: 0, errors: ['当前模型不支持视觉。'] };
    }
    const prepared: AttachmentView[] = [];
    const errors: string[] = [];
    for (const file of selected) {
      try {
        prepared.push(await prepareAttachment(file, kind));
      } catch (error) {
        errors.push(describeAttachmentError(error as Parameters<typeof describeAttachmentError>[0]));
      }
    }
    const before = getAttachments();
    const next = mergeAttachments(before, prepared);
    if (next.length === before.length && prepared.length) {
      toast('附件已经添加。');
    } else if (before.length + prepared.length > ATTACHMENT_LIMIT) {
      toast(`每条消息最多添加 ${ATTACHMENT_LIMIT} 个附件。`);
    }
    const added = Math.max(0, next.length - before.length);
    if (added) setAttachments(next);
    onChanged?.();
    for (const message of compact(errors)) toast(message, 'error');
    return { added, errors };
  }

  return { add };
}
