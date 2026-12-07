import { awaitWithTimeout } from '../../../utils/abortable.ts';

interface DownloadRequest { blob: Blob; filename: string; signal?: AbortSignal }
interface DownloadOptions<T> {
  download?: (options: { url: string; filename: string; saveAs: true }) => T;
  urls?: Pick<typeof URL, 'createObjectURL' | 'revokeObjectURL'>;
  delay?: typeof setTimeout;
}

/** Download is distinct from conversation persistence. A started browser save
 * cannot be undone by cancelling the local wait. */
export function createExportDownloader<T>({ download, urls = globalThis.URL, delay = setTimeout }: DownloadOptions<T> = {}) {
  return async ({ blob, filename, signal }: DownloadRequest): Promise<Awaited<T>> => {
    if (signal?.aborted) throw signal.reason;
    const url = urls.createObjectURL(blob);
    try {
      return await awaitWithTimeout(download!({ url, filename, saveAs: true }), {
        signal, timeoutMs: 60000, message: '等待保存窗口超时，请检查浏览器下载列表。',
      });
    } finally {
      // Keep an already-issued download usable while its save dialog is open.
      delay(() => urls.revokeObjectURL(url), 120000);
    }
  };
}
