type PreviewOptions = { document?: Document; onError?: (message: string, tone: 'error') => void; fallbackFocus?: () => HTMLElement | null };
type ImageInput = { src?: unknown; name?: string | null; trigger?: Element | null };
type Preview = { dialog: HTMLDialogElement; image: HTMLImageElement; trigger: Element | null; removers: (() => void)[] };

import { safeAttachmentDataUrl } from '../../../utils/attachments.js';
import { createImagePreviewViewport } from './image-preview-viewport.js';

/** View existing attachment pixels without changing the conversation or its source. */
export function createImagePreview({ document = globalThis.document, onError = () => {},
  fallbackFocus = () => null }: PreviewOptions = {}) {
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
      const target = preview.trigger?.isConnected ? preview.trigger : fallbackFocus();
      if (target?.isConnected) (target as HTMLElement).focus({ preventScroll: true });
    }
  }

  function open({ src, name = '图片预览', trigger = document.activeElement }: ImageInput = {}) {
    const source = safeAttachmentDataUrl(src);
    if (disposed || !source) return false;
    close({ restoreFocus: false });
    const dialog = document.createElement('dialog');
    dialog.className = 'image-preview-dialog';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    const imageName = String(name || '图片预览');
    dialog.setAttribute('aria-label', imageName);
    const viewport = document.createElement('div');
    viewport.className = 'image-preview-viewport';
    viewport.tabIndex = 0;
    viewport.setAttribute('role', 'region');
    viewport.setAttribute('aria-label', '图片查看区域，滚轮缩放，按住拖动，单击图片或按 Enter、空格、Esc 关闭；方向键移动，加减键缩放，0 复位，1 原始尺寸');
    const image = document.createElement('img');
    image.className = 'image-preview-image';
    image.alt = imageName;
    image.draggable = false;
    viewport.append(image);
    dialog.append(viewport);
    const preview: Preview = { dialog, image, trigger, removers: [] };
    active = preview;
    const listen = (node: EventTarget, type: string, handler: EventListener) => {
      const guarded = (event: Event) => { if (active === preview) handler(event); };
      node.addEventListener(type, guarded);
      preview.removers.push(() => node.removeEventListener(type, guarded));
    };
    listen(dialog, 'click', event => { if (event.target === dialog) close(); });
    listen(dialog, 'cancel', event => { event.preventDefault(); close(); });
    listen(dialog, 'close', () => close());
    listen(image, 'error', () => {
      close();
      onError('无法预览这张图片，请重新添加原图片。', 'error');
    });
    image.src = source;
    document.body.append(dialog);
    try {
      dialog.showModal();
      const navigation = createImagePreviewViewport({ viewport, image, onClose: () => close() });
      preview.removers.push(() => navigation.dispose());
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
