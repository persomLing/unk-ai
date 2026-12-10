export type ImagePreviewItem = { src: string; name: string; trigger?: Element | null; fallbackSrc?: string; fallbackName?: string };
type PreviewItemInput = {
  src?: unknown;
  name?: string | null;
  trigger?: Element | null;
  fallbackSrc?: unknown;
  fallbackName?: string | null;
};
type ImagePreviewGallery = { items: readonly PreviewItemInput[]; index?: number };
type PreviewOptions = {
  document?: Document;
  onError?: (message: string, tone: 'error') => void;
  fallbackFocus?: () => HTMLElement | null;
  collectGallery?: (trigger: Element | null) => ImagePreviewGallery | null;
};
type ImageInput = PreviewItemInput & Partial<ImagePreviewGallery>;
type Preview = {
  dialog: HTMLDialogElement;
  image: HTMLImageElement;
  trigger: Element | null;
  currentTrigger: Element | null;
  removers: (() => void)[];
};

import { safeAttachmentDataUrl } from '../../../utils/attachments.ts';
import { safeHttpsImageSource } from '../../../utils/page-visual-context.ts';
import { createImagePreviewViewport } from './image-preview-viewport.ts';

function normalizePreviewItem(raw: PreviewItemInput | undefined): ImagePreviewItem | null {
  const src = safeAttachmentDataUrl(raw?.src) || safeHttpsImageSource(raw?.src);
  if (!src) return null;
  const name = String(raw?.name || '图片预览');
  const fallbackSrc = safeAttachmentDataUrl(raw?.fallbackSrc);
  return { src, name, trigger: raw?.trigger ?? null,
    ...(fallbackSrc && fallbackSrc !== src ? { fallbackSrc, fallbackName: String(raw?.fallbackName || `${name} · 缩略图`) } : {}),
  };
}

function normalizeGalleryItems(items: ImagePreviewGallery['items'] | undefined, fallbackIndex = 0): { items: ImagePreviewItem[]; index: number } {
  if (!Array.isArray(items) || !items.length) return { items: [], index: 0 };
  const valid: ImagePreviewItem[] = [];
  let resolvedIndex = 0;
  for (let i = 0; i < items.length; i++) {
    const item = normalizePreviewItem(items[i]);
    if (!item) continue;
    if (i === fallbackIndex) resolvedIndex = valid.length;
    valid.push(item);
  }
  return { items: valid, index: Math.max(0, Math.min(resolvedIndex, Math.max(0, valid.length - 1))) };
}

function createChevronIcon(document: Document, direction: 'prev' | 'next'): Element | null {
  if (typeof document.createElementNS !== 'function') return null;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.85');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', direction === 'prev' ? 'm15 7-5 5 5 5' : 'm9 7 5 5-5 5');
  svg.append(path);
  return svg;
}

/** Preview pictures in a modal with optional per-item gallery navigation. */
export function createImagePreview({ document = globalThis.document, onError = () => {},
  fallbackFocus = () => null, collectGallery }: PreviewOptions = {}) {
  let conversationId: string | null = null;
  let active: Preview | null = null;
  let disposed = false;

  function close({ restoreFocus = true } = {}) {
    const preview = active;
    if (!preview) return;
    active = null;
    preview.removers.forEach(remove => remove());
    if (preview.dialog.open) preview.dialog.close();
    preview.dialog.remove();
    preview.image.removeAttribute('src');
    if (restoreFocus) {
      const target = preview.currentTrigger?.isConnected ? preview.currentTrigger
        : preview.trigger?.isConnected ? preview.trigger : fallbackFocus();
      if (target?.isConnected) (target as HTMLElement).focus({ preventScroll: true });
    }
  }

  function open({ src, name, fallbackSrc, fallbackName, trigger = document.activeElement, items: explicitItems, index: explicitIndex }: ImageInput = {}) {
    if (disposed) return false;
    const requested = normalizePreviewItem({ src, name, trigger, fallbackSrc, fallbackName });
    let gallery: { items: ImagePreviewItem[]; index: number };
    if (Array.isArray(explicitItems) && explicitItems.length) {
      gallery = normalizeGalleryItems(explicitItems, explicitIndex ?? 0);
    } else if (collectGallery && trigger) {
      const collected = collectGallery(trigger);
      gallery = collected ? normalizeGalleryItems(collected.items, collected.index ?? 0) : { items: [], index: 0 };
    } else {
      gallery = { items: [], index: 0 };
    }
    if (!gallery.items.length) {
      if (!requested) return false;
      gallery = { items: [requested], index: 0 };
    } else if (requested) {
      const matchedByTrigger = trigger ? gallery.items.findIndex(item => item.trigger === trigger) : -1;
      if (matchedByTrigger >= 0) {
        gallery.index = matchedByTrigger;
      } else if (gallery.items[gallery.index]?.src !== requested.src) {
        const matchedBySrc = gallery.items.findIndex(item => item.src === requested.src);
        if (matchedBySrc >= 0) gallery.index = matchedBySrc;
      }
    }
    const items = gallery.items;
    let currentIndex = gallery.index;
    const initial = items[currentIndex]!;
    close({ restoreFocus: false });
    const dialog = document.createElement('dialog');
    dialog.className = 'image-preview-dialog';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-label', initial.name);
    const viewport = document.createElement('div');
    viewport.className = 'image-preview-viewport';
    viewport.tabIndex = 0;
    viewport.setAttribute('role', 'region');
    viewport.setAttribute('aria-label', items.length > 1
      ? '图片查看区域，滚轮缩放，按住拖动，单击图片或按 Enter、空格、Esc 关闭；方向键移动或切换图片，PageUp、PageDown 切换图片，加减键缩放，0 复位，1 原始尺寸'
      : '图片查看区域，滚轮缩放，按住拖动，单击图片或按 Enter、空格、Esc 关闭；方向键移动，加减键缩放，0 复位，1 原始尺寸');
    const image = document.createElement('img');
    image.className = 'image-preview-image';
    image.alt = initial.name;
    image.draggable = false;
    viewport.append(image);
    dialog.append(viewport);
    let counterNode: HTMLSpanElement | null = null;
    let captionNode: HTMLSpanElement | null = null;
    let prevButton: HTMLButtonElement | null = null;
    let nextButton: HTMLButtonElement | null = null;
    let barNode: HTMLDivElement | null = null;
    if (items.length > 1) {
      prevButton = document.createElement('button');
      prevButton.type = 'button';
      prevButton.className = 'image-preview-nav image-preview-prev';
      prevButton.setAttribute('aria-label', '上一张图片');
      prevButton.setAttribute('title', '上一张 (←)');
      const prevIcon = createChevronIcon(document, 'prev');
      if (prevIcon) prevButton.append(prevIcon);
      else prevButton.textContent = '‹';
      nextButton = document.createElement('button');
      nextButton.type = 'button';
      nextButton.className = 'image-preview-nav image-preview-next';
      nextButton.setAttribute('aria-label', '下一张图片');
      nextButton.setAttribute('title', '下一张 (→)');
      const nextIcon = createChevronIcon(document, 'next');
      if (nextIcon) nextButton.append(nextIcon);
      else nextButton.textContent = '›';
      barNode = document.createElement('div');
      barNode.className = 'image-preview-bar';
      const metaNode = document.createElement('div');
      metaNode.className = 'image-preview-meta';
      metaNode.setAttribute('role', 'status');
      metaNode.setAttribute('aria-live', 'polite');
      counterNode = document.createElement('span');
      counterNode.className = 'image-preview-counter';
      counterNode.textContent = `${currentIndex + 1} / ${items.length}`;
      captionNode = document.createElement('span');
      captionNode.className = 'image-preview-caption';
      captionNode.textContent = initial.name;
      metaNode.append(counterNode, captionNode);
      barNode.append(prevButton, metaNode, nextButton);
      dialog.append(barNode);
    }
    const preview: Preview = { dialog, image, trigger, currentTrigger: initial.trigger ?? null, removers: [] };
    active = preview;
    const listen = (node: EventTarget, type: string, handler: EventListener) => {
      const guarded = (event: Event) => { if (active === preview) handler(event); };
      node.addEventListener(type, guarded);
      preview.removers.push(() => node.removeEventListener(type, guarded));
    };
    let navigation: ReturnType<typeof createImagePreviewViewport> | null = null;
    let usingFallback = false;
    const display = (imageSrc: string, imageName: string) => {
      dialog.setAttribute('aria-label', imageName);
      image.alt = imageName;
      if (captionNode) captionNode.textContent = imageName;
      image.referrerPolicy = imageSrc.startsWith('https://') ? 'no-referrer' : '';
      navigation?.reset();
      image.src = imageSrc;
      if (image.complete && image.naturalWidth > 0) navigation?.measure();
    };
    const navigate = (delta: -1 | 1): boolean => {
      if (items.length <= 1) return false;
      currentIndex = (currentIndex + delta + items.length) % items.length;
      const next = items[currentIndex]!;
      usingFallback = false;
      preview.currentTrigger = next.trigger ?? null;
      if (counterNode) counterNode.textContent = `${currentIndex + 1} / ${items.length}`;
      display(next.src, next.name);
      return true;
    };
    if (prevButton && nextButton && barNode) {
      listen(prevButton, 'click', event => { event.preventDefault(); event.stopPropagation(); navigate(-1); });
      listen(nextButton, 'click', event => { event.preventDefault(); event.stopPropagation(); navigate(1); });
      listen(barNode, 'click', event => { event.stopPropagation(); });
      listen(dialog, 'keydown', event => {
        const keyEvent = event as KeyboardEvent;
        if (keyEvent.altKey || keyEvent.ctrlKey || keyEvent.metaKey) return;
        if (keyEvent.key === 'PageUp' || (keyEvent.key === 'ArrowLeft' && keyEvent.target !== viewport)) {
          keyEvent.preventDefault();
          keyEvent.stopPropagation();
          navigate(-1);
        } else if (keyEvent.key === 'PageDown' || (keyEvent.key === 'ArrowRight' && keyEvent.target !== viewport)) {
          keyEvent.preventDefault();
          keyEvent.stopPropagation();
          navigate(1);
        }
      });
    }
    listen(dialog, 'click', event => { if (event.target === dialog) close(); });
    listen(dialog, 'cancel', event => { event.preventDefault(); close(); });
    listen(dialog, 'close', () => close());
    listen(image, 'error', () => {
      const current = items[currentIndex]!;
      if (!usingFallback && current.fallbackSrc) {
        usingFallback = true;
        display(current.fallbackSrc, current.fallbackName ?? current.name);
        return;
      }
      close();
      onError('无法预览这张图片，请重新添加原图片。', 'error');
    });
    document.body.append(dialog);
    try {
      dialog.showModal();
      navigation = createImagePreviewViewport({
        viewport,
        image,
        onClose: () => close(),
        onNavigate: items.length > 1 ? navigate : undefined,
      });
      preview.removers.push(() => navigation?.dispose());
      display(initial.src, initial.name);
      viewport.focus({ preventScroll: true });
      return true;
    } catch {
      close();
      onError('无法打开图片预览，请重试。', 'error');
      return false;
    }
  }

  function previewTarget(event: Event) {
    const target = (event.target as Element | null)?.closest?.<HTMLImageElement>('img[data-image-preview]');
    return target?.isConnected ? target : null;
  }
  function openTarget(target: HTMLImageElement) {
    return open({ src: target.getAttribute('src'), name: target.getAttribute('alt'), trigger: target });
  }
  function onClick(event: MouseEvent) {
    const target = previewTarget(event);
    if (target && openTarget(target)) event.preventDefault();
  }
  function onKeyDown(event: KeyboardEvent) {
    if (active && event.key === 'Escape') {
      event.preventDefault();
      // Other Escape listeners must not close the history drawer underneath.
      event.stopImmediatePropagation();
      close();
      return;
    }
    if (event.repeat || !['Enter', ' '].includes(event.key)) return;
    const target = previewTarget(event);
    if (target && openTarget(target)) event.preventDefault();
  }
  document.addEventListener('click', onClick);
  document.addEventListener('keydown', onKeyDown, true);
  return {
    open,
    close,
    sync(nextId?: string | null) {
      const next = nextId ?? null;
      if (conversationId !== next) close({ restoreFocus: false });
      conversationId = next;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      close({ restoreFocus: false });
      document.removeEventListener('click', onClick);
      document.removeEventListener('keydown', onKeyDown, true);
    },
  };
}
