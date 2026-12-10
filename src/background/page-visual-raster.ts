import type { PageFigureRect, PageVisualRaster } from '../utils/page-visual-context.ts';

import { PAGE_VISUAL_MAX_BYTES, PAGE_VISUAL_MAX_EDGE, VISUAL_THUMB_MAX_EDGE, VISUAL_THUMB_MAX_LENGTH, visualRasterBytes } from '../utils/page-visual-context.ts';

export const PAGE_VISUAL_INPUT_BYTES = 10 * 1024 * 1024;

function rasterBlob(dataUrl: string): Blob {
  const bytes = visualRasterBytes(dataUrl);
  if (!bytes || bytes > PAGE_VISUAL_INPUT_BYTES) throw new Error('图片像素无效或超过读取上限。');
  const comma = dataUrl.indexOf(',');
  return new Blob([Uint8Array.from(atob(dataUrl.slice(comma + 1)), byte => byte.charCodeAt(0))],
    { type: dataUrl.slice(5, dataUrl.indexOf(';')) });
}

async function dataUrlFor(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 16384) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
  }
  return `data:${blob.type};base64,${btoa(binary)}`;
}

function scaledCanvas(width: number, height: number, maxEdge: number, alpha: boolean) {
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
  const context = canvas.getContext('2d', { alpha });
  if (!context) throw new Error('无法创建图片画布。');
  if (!alpha) { context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height); }
  return { canvas, context };
}

async function thumbnailFor(canvas: OffscreenCanvas, signal: AbortSignal): Promise<string | undefined> {
  const thumbnail = scaledCanvas(canvas.width, canvas.height, VISUAL_THUMB_MAX_EDGE, false);
  thumbnail.context.drawImage(canvas, 0, 0, thumbnail.canvas.width, thumbnail.canvas.height);
  for (const quality of [0.82, 0.68, 0.5, 0.34]) {
    signal.throwIfAborted();
    const blob = await thumbnail.canvas.convertToBlob({ type: 'image/jpeg', quality });
    if (Math.ceil(blob.size / 3) * 4 + 'data:image/jpeg;base64,'.length <= VISUAL_THUMB_MAX_LENGTH) return dataUrlFor(blob);
  }
}

export async function renderPageVisualRaster(source: Blob | string, signal: AbortSignal, rect?: PageFigureRect): Promise<PageVisualRaster> {
  signal.throwIfAborted();
  const blob = typeof source === 'string' ? rasterBlob(source) : source;
  if (!blob.size || blob.size > PAGE_VISUAL_INPUT_BYTES) throw new Error('图片超过读取上限。');
  const bitmap = await createImageBitmap(blob);
  try {
    signal.throwIfAborted();
    if (!bitmap.width || !bitmap.height || bitmap.width * bitmap.height > 64_000_000) throw new Error('原图片尺寸过大。');
    const sx = rect ? bitmap.width / rect.viewport.width : 1;
    const sy = rect ? bitmap.height / rect.viewport.height : 1;
    const width = rect ? rect.width * sx : bitmap.width;
    const height = rect ? rect.height * sy : bitmap.height;
    const preserveAlpha = !rect && /image\/(?:png|gif|webp|avif)/i.test(blob.type);
    const { canvas, context } = scaledCanvas(width, height, PAGE_VISUAL_MAX_EDGE, preserveAlpha);
    context.drawImage(bitmap, (rect?.x ?? 0) * sx, (rect?.y ?? 0) * sy, width, height, 0, 0, canvas.width, canvas.height);
    let encoded = preserveAlpha ? await canvas.convertToBlob({ type: 'image/png' }) : null;
    if (!encoded?.size || encoded.size > PAGE_VISUAL_MAX_BYTES) {
      if (preserveAlpha) {
        context.globalCompositeOperation = 'destination-over';
        context.fillStyle = '#fff';
        context.fillRect(0, 0, canvas.width, canvas.height);
      }
      for (const quality of [0.88, 0.72, 0.55, 0.38]) {
        signal.throwIfAborted();
        encoded = await canvas.convertToBlob({ type: 'image/jpeg', quality });
        if (encoded.size && encoded.size <= PAGE_VISUAL_MAX_BYTES) break;
      }
    }
    if (!encoded?.size || encoded.size > PAGE_VISUAL_MAX_BYTES) throw new Error('压缩后的页面图片超过上限。');
    const dataUrl = await dataUrlFor(encoded);
    const thumbnailDataUrl = await thumbnailFor(canvas, signal).catch(() => undefined);
    signal.throwIfAborted();
    return { dataUrl, width: canvas.width, height: canvas.height, thumbnailDataUrl };
  } finally { bitmap.close(); }
}
