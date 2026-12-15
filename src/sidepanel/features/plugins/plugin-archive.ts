import type { PluginActiveContext } from '../../../types/plugin-sdk.ts';
import { awaitWithAbort } from '../../../utils/abortable.ts';

export const MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024;

/** Only local, flat files or one named folder. Reserve room for the ZIP directory. */
export const createPluginZip: PluginActiveContext['archive']['createZip'] = async (entries, parent) => {
  const signal = AbortSignal.any([...(parent ? [parent] : []), AbortSignal.timeout(15000)]);
  signal.throwIfAborted();
  if (!Array.isArray(entries) || !entries.length || entries.length > 32) throw new Error('交付包需要 1–32 个文件。');
  const names = new Set<string>();
  let bytes = 0;
  const files = entries.map(({ path, blob }) => {
    if (typeof path !== 'string' || !/^(?:[a-z0-9][a-z0-9_-]{0,47}\/)?[a-z0-9][a-z0-9_-]{0,79}\.(?:png|jpe?g|webp|txt|md|json|csv)$/i.test(path)
      || names.has(path.toLowerCase()) || !(blob instanceof Blob) || !blob.size) throw new Error('交付文件无效或重名。');
    names.add(path.toLowerCase());
    bytes += blob.size;
    if (bytes > MAX_DOWNLOAD_BYTES - 16384) throw new Error('交付包超过 20 MiB，请减少分镜或降低图片尺寸。');
    return { path, blob };
  });
  const { zipSync } = await awaitWithAbort(import('fflate'), signal);
  const data: Record<string, Uint8Array> = Object.create(null);
  for (const { path, blob } of files) {
    signal.throwIfAborted();
    data[path] = new Uint8Array(await awaitWithAbort(blob.arrayBuffer(), signal));
  }
  signal.throwIfAborted();
  // Already-compressed raster images dominate the package. Store without recompression.
  const zip = zipSync(data, { level: 0 });
  if (zip.byteLength > MAX_DOWNLOAD_BYTES) throw new Error('交付包超过 20 MiB。');
  return new Blob([new Uint8Array(zip)], { type: 'application/zip' });
};
