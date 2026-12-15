import type { PluginActiveContext, PluginEffectScope, PluginImage } from '../../../types/plugin-sdk.ts';
import { awaitWithAbort } from '../../../utils/abortable.ts';
import { imageReferenceData } from '../../../utils/image-generation-command.ts';

const MAX_BYTES = 8 * 1024 * 1024;
// One product, eight shots, four style references, a pending preview and a temporary encode/replacement.
// Reserve up to nine additional slots while validating a replacement project.
const MAX_IMAGES = 24;
const formats = ['image/png', 'image/jpeg', 'image/webp'];
type CanvasOptions = Parameters<PluginActiveContext['image']['saveCanvas']>[1];

export function rasterBlob(url: string) {
  const { mime, encoded } = imageReferenceData(url);
  return new Blob([Uint8Array.from(atob(encoded), byte => byte.charCodeAt(0))], { type: mime });
}

export function readRaster(blob: Blob, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    const abort = () => reader.abort();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('无法读取图片。'));
    reader.onabort = () => reject(signal.reason);
    reader.onloadend = () => signal.removeEventListener('abort', abort);
    reader.readAsDataURL(blob);
    signal.addEventListener('abort', abort, { once: true });
  });
}

export function encodeCanvas(canvas: HTMLCanvasElement, signal: AbortSignal, { mime = 'image/png', quality }: CanvasOptions = {}) {
  signal.throwIfAborted();
  if (!formats.includes(mime) || canvas.width * canvas.height > 16_777_216) throw new Error('画布尺寸或格式不受支持。');
  return awaitWithAbort(new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(blob => {
      if (!blob || blob.size > MAX_BYTES) reject(new Error('画布编码失败或成图超过 8 MiB。'));
      else resolve(blob);
    }, mime, quality);
  }), signal);
}

/** Object URLs belong to one activation. An ID from another panel or a prior
 * conversation cannot address any of these assets. */
export function createPluginAssets(scope: PluginEffectScope) {
  const records = new Map<string, { image: PluginImage; blob: Blob }>();
  function release(id: string) {
    const record = records.get(id);
    if (!record) return;
    records.delete(id);
    URL.revokeObjectURL(record.image.previewUrl);
  }
  scope.onDispose(() => { for (const id of records.keys()) release(id); });
  function getBlob(id: string) {
    scope.signal.throwIfAborted();
    const item = records.get(id);
    if (!item) throw new Error('图片已释放，请重新选择。');
    return item.blob;
  }
  async function put(blob: Blob, owner = scope.signal) {
    const signal = AbortSignal.any([scope.signal, owner, AbortSignal.timeout(10000)]);
    signal.throwIfAborted();
    if (!(blob instanceof Blob) || !formats.includes(blob.type) || !blob.size || blob.size > MAX_BYTES) {
      throw new Error('请选用不超过 8 MiB 的 PNG、JPEG 或 WebP 图片。');
    }
    const decoding = createImageBitmap(blob).then(bitmap => {
      const { width, height } = bitmap;
      bitmap.close();
      return { width, height };
    });
    const { width, height } = await awaitWithAbort(decoding, signal);
    signal.throwIfAborted();
    if (width * height > 24_000_000 || records.size >= MAX_IMAGES) throw new Error('图片过大或当前工作台图片过多。');
    const image = Object.freeze({ assetId: crypto.randomUUID(), previewUrl: URL.createObjectURL(blob), width, height });
    records.set(image.assetId, { image, blob });
    return image;
  }
  return { put, getBlob, release };
}
