import { normalizePageUrl } from './page-source.js';
import { awaitWithTimeout } from '../../../utils/abortable.js';

/**
 * Determine whether a captured webpage selection still belongs to the given active tab.
 *
 * @param {object|null|undefined} selection
 * @param {object|null|undefined} tab
 * @returns {boolean}
 */
export function pageSelectionBelongsToTab(selection, tab) {
  if (!selection || selection.source === 'conversation') return false;
  const tabId = tab?.id ?? tab?.tabId;
  const tabUrl = tab?.url;
  if (!Number.isInteger(tabId) || !/^https?:/i.test(tabUrl || '')) return false;
  if (Number.isInteger(selection.tabId) && selection.tabId !== tabId) return false;
  if (selection.documentId && tab?.documentId && selection.documentId !== tab.documentId) return false;
  const selUrl = normalizePageUrl(selection.url);
  const activeUrl = normalizePageUrl(tabUrl);
  return Boolean(selUrl && activeUrl && selUrl === activeUrl);
}

/**
 * Create a bounded click-to-locate controller for the active webpage selection chip.
 */
export function createPageSelectionLocator({
  queryActiveTab,
  sendMessage,
  onSyncSelection = () => {},
  onNotify = () => {},
  timeoutMs = 5000,
} = {}) {
  let inFlight = false;

  return Object.freeze({
    isLocating() {
      return inFlight;
    },
    async locate(selection) {
      if (inFlight) return { ok: false, reason: 'BUSY' };
      if (!selection || selection.source === 'conversation' || !selection.text) {
        return { ok: false, reason: 'EMPTY' };
      }
      inFlight = true;
      try {
        const tab = await queryActiveTab();
        if (!pageSelectionBelongsToTab(selection, tab)) {
          onSyncSelection(null);
          onNotify('当前页面已变化，已清除旧选区。');
          return { ok: false, reason: 'PAGE_CHANGED' };
        }
        const tabId = tab?.id ?? tab?.tabId;
        const result = await awaitWithTimeout(
          sendMessage({
            type: 'LOCATE_PAGE_SELECTION',
            tabId,
            expectedUrl: tab.url,
            ...(selection.documentId ? { documentId: selection.documentId } : {}),
            selection,
          }),
          { timeoutMs, message: '定位网页选区超时，请重试。' },
        );
        if (result?.ok === true) {
          return { ok: true, selection: result.selection || selection };
        }
        if (result?.reason === 'EMPTY') {
          onSyncSelection(null);
          onNotify('页面中的选中内容已取消。');
          return { ok: false, reason: 'EMPTY' };
        }
        if (result?.reason === 'CHANGED') {
          const next = pageSelectionBelongsToTab(result.selection, tab) ? result.selection : null;
          onSyncSelection(next);
          onNotify('页面选区已变化，已同步最新选区。');
          return { ok: false, reason: 'CHANGED', selection: next };
        }
        if (result?.reason === 'PAGE_CHANGED') {
          onSyncSelection(null);
          onNotify('当前页面已变化，已清除旧选区。');
          return { ok: false, reason: 'PAGE_CHANGED' };
        }
        const message = result?.message || '无法定位当前选区，该内容可能已离开页面。';
        onNotify(message, 'error');
        return { ok: false, reason: result?.reason || 'UNAVAILABLE', message };
      } catch (error) {
        const message = error?.message || '无法定位当前选区，该内容可能已离开页面。';
        onNotify(message, 'error');
        return {
          ok: false,
          reason: error?.name === 'TimeoutError' ? 'TIMEOUT' : 'ERROR',
          message,
        };
      } finally {
        inFlight = false;
      }
    },
  });
}
