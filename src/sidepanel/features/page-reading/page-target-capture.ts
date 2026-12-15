import type { PageTarget } from '../../../types/domain.ts';
import type { ReadableTab } from './page-control-state.ts';

type CapturedIdentity = PageTarget & { error?: string; message?: string; code?: string };
export interface CapturePageTargetOptions<T extends ReadableTab = ReadableTab> {
  queryActiveTab(): PromiseLike<T | null | undefined> | T | null | undefined;
  sendMessage(message: object): Promise<unknown>;
  bindDocument?: boolean;
  signal?: AbortSignal;
  expectedTarget?: PageTarget | null;
}

import { awaitWithTimeout } from '../../../utils/abortable.ts';
import { assertPageTarget, pageTargetFields } from '../../../utils/page-target.ts';
import { isPdfUrl } from '../../../utils/pdf-reader.ts';

/** Capture identity before configuration/storage waits; this reads no page body. */
export async function capturePageTarget<T extends ReadableTab = ReadableTab>({ queryActiveTab, sendMessage, bindDocument = true, signal, expectedTarget }: CapturePageTargetOptions<T> = {} as CapturePageTargetOptions<T>): Promise<T | null> {
  return awaitWithTimeout((async () => {
    const tab = await queryActiveTab();
    signal?.throwIfAborted();
    if (expectedTarget) assertPageTarget({ tabId: expectedTarget.tabId, url: expectedTarget.url }, { ...tab, tabId: tab?.id });
    if (!tab?.id || !/^https?:/i.test(tab.url || '') || !bindDocument || isPdfUrl(tab.url)) {
      if (expectedTarget?.documentId) throw Object.assign(new Error('无法确认原页面文档身份，请重新选择。'), { code: 'PAGE_CHANGED' });
      return tab || null;
    }
    // A first click binds the latest document in this unchanged tab + URL.
    // Passing an older remembered document ID here would reject ordinary SPA
    // document replacement before the user has actually selected a read.
    const identity = await sendMessage({ type: 'CAPTURE_PAGE_TARGET', tabId: tab.id, expectedUrl: tab.url,
      ...(expectedTarget?.documentId ? { documentId: expectedTarget.documentId } : {}) }) as CapturedIdentity | null | undefined;
    signal?.throwIfAborted();
    if (identity?.error) throw Object.assign(new Error(identity.message || identity.error), { code: identity.code || identity.error });
    if (!identity?.documentId) throw new Error('无法确认当前页面，请重试。');
    assertPageTarget({ tabId: tab.id, url: tab.url, ...pageTargetFields(expectedTarget!) }, identity);
    return { ...tab, documentId: identity.documentId };
  })(), { signal, timeoutMs: 5000, message: '确认当前页面超时，请重试。' });
}
