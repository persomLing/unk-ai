import type { PageTarget } from '../types/domain.ts';

type SourceTab = { id?: number; url?: string; active?: boolean };
type PageIdentity = PageTarget & { id?: number };

function parsedUrl(value: unknown): URL | null {
  try {
    const url = new URL(String(value || ''));
    return ['http:', 'https:'].includes(url.protocol) ? url : null;
  } catch {
    return null;
  }
}

function stableUrl(value: unknown, { includeSearch = true } = {}): string {
  const url = parsedUrl(value);
  if (!url) return '';
  const pathname = url.pathname.replace(/\/+$/, '') || '/';
  return `${url.origin}${pathname}${includeSearch ? url.search : ''}`;
}

/**
 * Prefer an exact open copy (ignoring only the hash). Some readers append
 * tracking query parameters; an unambiguous same-path tab is also accepted.
 */
export function findOpenTabForSource<T extends SourceTab>(tabs: T[] | null | undefined, sourceUrl: unknown): T | null {
  const target = parsedUrl(sourceUrl);
  if (!target) return null;
  const available = (Array.isArray(tabs) ? tabs : []).filter((tab) =>
    tab && Number.isInteger(tab.id) && parsedUrl(tab.url));
  const exactUrl = stableUrl(target.href);
  const exact = available.filter((tab) => stableUrl(tab.url) === exactUrl);
  if (exact.length) {
    return exact.find((tab) => tab.active) || exact[0]!;
  }

  const originAndPath = stableUrl(target.href, { includeSearch: false });
  const samePath = available.filter((tab) =>
    stableUrl(tab.url, { includeSearch: false }) === originAndPath);
  return samePath.length === 1 ? samePath[0]! : null;
}

// Reading/capture identity is stricter than an "open source" convenience link:
// query parameters and fragments can identify a different SPA document.
export function pageTargetFields(value: PageIdentity = {}): PageTarget {
  return {
    ...(Number.isInteger(value.tabId ?? value.id) ? { tabId: value.tabId ?? value.id } : {}),
    ...(value.documentId ? { documentId: String(value.documentId) } : {}),
    ...((value.expectedUrl || value.url) ? { expectedUrl: String(value.expectedUrl || value.url) } : {}),
  };
}

/** Bind both tab and full URL before handing a submitted task to an execution owner. */
export function requireBoundPageTarget(value: PageIdentity | null | undefined) {
  const { tabId, expectedUrl, documentId } = pageTargetFields(value ?? {});
  if (tabId === undefined || !expectedUrl
    || (value?.id !== undefined && value.id !== tabId)
    || (value?.tabId !== undefined && value.tabId !== tabId)
    || (value?.url !== undefined && value.url !== expectedUrl)
    || (value?.expectedUrl !== undefined && value.expectedUrl !== expectedUrl)) {
    throw new Error('页面目标不完整或不一致，请重新选择后再试。');
  }
  return { tabId, url: expectedUrl, ...(documentId ? { documentId } : {}) };
}

export function assertPageTarget<T extends PageIdentity = PageIdentity>(expected: PageIdentity = {}, actual: T = {} as T): T {
  const target = pageTargetFields(expected);
  const observed = pageTargetFields(actual);
  const normalizedUrl = (value: string | undefined) => {
    try { return new URL(value!).href; } catch { return String(value || ''); }
  };
  const reason = target.tabId !== undefined && observed.tabId !== target.tabId ? 'tab-changed'
    : target.documentId && observed.documentId !== target.documentId ? 'document-changed'
    : target.expectedUrl && normalizedUrl(observed.expectedUrl) !== normalizedUrl(target.expectedUrl) ? 'url-changed' : '';
  if (reason) {
    throw Object.assign(new Error('页面在读取过程中发生了变化，请重新读取后再试。'), { code: 'PAGE_CHANGED', reason });
  }
  return actual;
}
