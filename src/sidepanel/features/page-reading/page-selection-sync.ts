import type { SelectionSource } from '../../../types/domain.ts';
import type { ReadableTab } from './page-control-state.ts';
import type { LocateResponse, SwitchSourceTab } from './page-citation-locate.ts';

type SelectionReply = LocateResponse & { selection?: SelectionSource | null };
type LocationOptions = {
  queryActiveTab(): Promise<ReadableTab | null | undefined>; sendMessage(message: object): Promise<unknown>;
  openOrFocusTab?: SwitchSourceTab | null; getAccentRgb?: (() => unknown) | null; onSyncSelection?: (selection: SelectionSource | null | undefined) => void;
  onNotify?: (message: string, kind?: string) => void; timeoutMs?: number;
};

import { normalizePageUrl } from './page-source.js';
import { awaitWithTimeout } from '../../../utils/abortable.js';

/**
 * Determine whether a captured webpage selection still belongs to the given active tab.
 *
 * @param {object|null|undefined} selection
 * @param {object|null|undefined} tab
 * @returns {boolean}
 */
export function pageSelectionBelongsToTab(selection: SelectionSource | null | undefined, tab: ReadableTab | null | undefined): boolean {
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

function historicalSelectionMatchesTab(selection: SelectionSource | null | undefined, tab: ReadableTab | null | undefined): boolean {
  if (!selection || selection.source === 'conversation' || !selection.text) return false;
  const tabId = tab?.id ?? tab?.tabId;
  const tabUrl = tab?.url;
  if (!Number.isInteger(tabId) || !/^https?:/i.test(tabUrl || '')) return false;
  if (Number.isInteger(selection.tabId) && selection.tabId !== tabId) return false;
  const selUrl = normalizePageUrl(selection.url);
  const activeUrl = normalizePageUrl(tabUrl);
  return Boolean(selUrl && activeUrl && selUrl === activeUrl);
}

/**
 * Create a bounded click-to-locate controller for the active webpage selection chip
 * and historical webpage selection cards in user messages.
 */
export function createPageSelectionLocator({
  queryActiveTab,
  sendMessage,
  openOrFocusTab = null,
  getAccentRgb = null,
  onSyncSelection = () => {},
  onNotify = () => {},
  timeoutMs = 5000,
}: LocationOptions = {} as LocationOptions) {
  let inFlight = false;
  const accentPayload = () => {
    const rgb = typeof getAccentRgb === 'function' ? getAccentRgb() : '';
    return typeof rgb === 'string' && rgb ? { accentRgb: rgb } : {};
  };

  async function locateHistorical(selection: SelectionSource) {
    let tab = await queryActiveTab();
    let opened = false;
    let sameOriginalTab = historicalSelectionMatchesTab(selection, tab);
    if (!sameOriginalTab) {
      if (typeof openOrFocusTab === 'function' && selection.url) {
        const switched = await openOrFocusTab({ url: selection.url, tabId: selection.tabId });
        const nextTab = switched?.tab || null;
        if (nextTab && normalizePageUrl(nextTab.url) === normalizePageUrl(selection.url)) {
          tab = nextTab;
          opened = Boolean(switched!.opened);
          sameOriginalTab = Boolean(switched!.sameOriginalTab);
        } else {
          onNotify('无法切换到原网页标签页，请手动打开原页面后再试。');
          return { ok: false, reason: 'PAGE_CHANGED' };
        }
      } else {
        onNotify('当前页面与原选区不一致，请先切换回原页面后再点击定位。');
        return { ok: false, reason: 'PAGE_CHANGED' };
      }
    }
    const tabId = tab?.id ?? tab?.tabId;
    const targetFor = (includeDoc: boolean) => ({
      tabId,
      expectedUrl: tab!.url,
      ...(includeDoc && sameOriginalTab && selection.documentId ? { documentId: selection.documentId } : {}),
      ...accentPayload(),
    });

    let result: SelectionReply | null | undefined = null;
    if (!opened) {
      result = await awaitWithTimeout(
        sendMessage({
          type: 'LOCATE_PAGE_SELECTION',
          ...targetFor(true),
          selection,
        }),
        { timeoutMs, message: '定位网页选区超时，请重试。' },
      ) as SelectionReply | null | undefined;
      if (result?.ok === true) {
        return { ok: true, method: 'selection', selection: result.selection || selection };
      }
    }

    if (opened || ['EMPTY', 'CHANGED', 'UNAVAILABLE', 'PAGE_CHANGED'].includes(result?.reason!)) {
      const snippet = String(selection.text || '').replace(/\s+/g, ' ').trim().slice(0, 240);
      if (snippet) {
        const anchorResult = await awaitWithTimeout(
          sendMessage({
            type: 'LOCATE_PAGE_ANCHOR',
            ...targetFor(result?.reason !== 'PAGE_CHANGED'),
            anchorId: '',
            snippet,
            tag: '',
          }),
          { timeoutMs, message: '定位网页原文超时，请重试。' },
        ) as SelectionReply | null | undefined;
        if (anchorResult?.ok === true) {
          return { ok: true, method: 'anchor', selection };
        }
        if (opened && anchorResult?.reason === 'NOT_FOUND') {
          onNotify('已打开原页面，动态内容加载后可再次点击定位。');
          return { ok: false, reason: 'NOT_FOUND', opened: true };
        }
        if (anchorResult?.reason === 'PAGE_CHANGED') {
          onNotify('当前页面已变化，请先返回原页面后再点击定位。');
          return { ok: false, reason: 'PAGE_CHANGED' };
        }
        const anchorMessage = anchorResult?.message || '未在当前页面找到对应选区原文，页面内容可能已变化。';
        onNotify(anchorMessage, 'error');
        return { ok: false, reason: anchorResult?.reason || 'NOT_FOUND', message: anchorMessage };
      }
    }

    if (result?.reason === 'PAGE_CHANGED') {
      onNotify('当前页面已变化，请先返回原页面后再点击定位。');
      return { ok: false, reason: 'PAGE_CHANGED' };
    }
    const message = result?.message || '无法定位该选区原文，页面内容可能已变化。';
    onNotify(message, 'error');
    return { ok: false, reason: result?.reason || 'UNAVAILABLE', message };
  }

  return Object.freeze({
    isLocating() {
      return inFlight;
    },
    async locate(selection: SelectionSource | null | undefined, { historical = false } = {}) {
      if (inFlight) return { ok: false, reason: 'BUSY' };
      if (!selection || selection.source === 'conversation' || !selection.text) {
        return { ok: false, reason: 'EMPTY' };
      }
      inFlight = true;
      try {
        if (historical) {
          return await locateHistorical(selection);
        }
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
            expectedUrl: tab!.url,
            ...(selection.documentId ? { documentId: selection.documentId } : {}),
            ...accentPayload(),
            selection,
          }),
          { timeoutMs, message: '定位网页选区超时，请重试。' },
        ) as SelectionReply | null | undefined;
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
        const message = (error as Error)?.message || '无法定位当前选区，该内容可能已离开页面。';
        onNotify(message, 'error');
        return {
          ok: false,
          reason: (error as Error)?.name === 'TimeoutError' ? 'TIMEOUT' : 'ERROR',
          message,
        };
      } finally {
        inFlight = false;
      }
    },
  });
}
