import type { Conversation, PageContext, PageSource } from '../../../types/domain.ts';
import type { ReadableTab } from './page-control-state.ts';

type Anchor = NonNullable<PageContext['anchors']>[number];
type CitationOptions = { anchors?: Anchor[]; pdfPages?: number; pdfUrl?: string; stale?: boolean; exportMode?: boolean };
type CitationKind = { kind: 'pdf' | 'anchor'; number: number; anchor?: Anchor | null; stale?: boolean; exportMode?: boolean };
export type SwitchSourceTab = (target: { url: string; tabId?: number }) => Promise<{ tab?: ReadableTab | null; opened?: boolean; sameOriginalTab?: boolean } | null>;
export type LocateResponse = { ok?: boolean; reason?: string; message?: string };
type CitationNavigatorOptions = {
  root?: HTMLElement | null; getConversation?(): Conversation | null | undefined;
  queryActiveTab(): Promise<ReadableTab | null | undefined>; sendMessage(message: object): Promise<unknown>;
  updateTab(id: number, options: { url: string }): Promise<unknown>; reloadTab?: ((id: number) => Promise<unknown>) | null;
  openOrFocusTab?: SwitchSourceTab | null; getAccentRgb?: (() => unknown) | null; onNotice?: (message: string, kind?: string) => void; timeoutMs?: number;
};

import { normalizePageUrl } from './page-source.ts';
import { awaitWithTimeout } from '../../../utils/abortable.ts';

const CITATION_TOKEN_RE = /\[\[(?:p(\d+)|pdf:p(\d+)|(?:user-)?source-\d+)\]\]/g;
const SKIP_ANCESTOR_SELECTOR = 'code, pre, a, button, .math-block, .katex, script, style';

/**
 * Remove inline webpage/PDF citation markers from plain-text outputs (copy/clipboard).
 */
export function stripPageCitationTokens(text: unknown, { keepPdfLabel = false } = {}) {
  return String(text || '')
    .replace(/ ?\[\[p\d+\]\]/g, '')
    .replace(/ ?\[\[(?:user-)?source-\d+\]\]/g, '')
    .replace(/ ?\[\[pdf:p(\d+)\]\]/g, (_, page) => (keepPdfLabel ? ` (第 ${page} 页)` : ''));
}

function createCitationNode(doc: Document, { kind, number, anchor = null, stale = false, exportMode = false }: CitationKind): HTMLElement {
  if (exportMode) {
    const span = doc.createElement('span');
    span.className = 'page-citation-static';
    span.textContent = kind === 'pdf' ? `[第 ${number} 页]` : `[§${number}]`;
    return span;
  }
  if (stale) {
    const span = doc.createElement('span');
    span.className = 'page-citation-chip is-stale';
    span.dataset.pageCitationDecoration = 'true';
    span.title = '该回答来自较早页面，原段落定位已不可用';
    span.setAttribute('aria-label', `原文第 ${number} 节（原页面定位已不可用）`);
    span.textContent = `原文 §${number}`;
    return span;
  }
  const button = doc.createElement('button');
  button.type = 'button';
  button.className = kind === 'pdf' ? 'page-citation-chip is-pdf' : 'page-citation-chip';
  button.dataset.pageCitation = kind;
  button.dataset.pageCitationDecoration = 'true';
  if (kind === 'pdf') {
    button.dataset.pdfPage = String(number);
    button.title = `点击跳转到 PDF 第 ${number} 页`;
    button.setAttribute('aria-label', button.title);
    button.textContent = `第 ${number} 页`;
  } else {
    button.dataset.anchorId = anchor!.id;
    button.dataset.anchorSnippet = anchor!.text;
    button.dataset.anchorTag = anchor!.tag || '';
    const preview = anchor!.text.slice(0, 60);
    button.title = `点击定位网页原文 · ${preview}`;
    button.setAttribute('aria-label', button.title);
    button.textContent = `原文 §${number}`;
  }
  return button;
}

/**
 * Pure presentation projection: replaces verified `[[pN]]` and `[[pdf:pN]]` tokens
 * inside rendered assistant fragments with interactive locate chips or static labels.
 */
export function decoratePageCitations(container: Element | DocumentFragment | null | undefined, {
  anchors = [],
  pdfPages = 0,
  pdfUrl = '',
  stale = false,
  exportMode = false,
}: CitationOptions = {}): void {
  const doc = container?.ownerDocument;
  if (!container || !doc) return;

  const anchorMap = new Map<string, Anchor>();
  for (const item of Array.isArray(anchors) ? anchors : []) {
    if (item?.id && item?.text) anchorMap.set(item.id, item);
  }
  const maxPdfPages = Number(pdfPages) > 0 ? Number(pdfPages) : (pdfUrl ? 300 : 0);

  const NodeFilterApi = (doc.defaultView as Window & typeof globalThis | null)?.NodeFilter || globalThis.NodeFilter;
  const walker = doc.createTreeWalker(container, NodeFilterApi.SHOW_TEXT);
  const targets: Text[] = [];
  let current;
  while ((current = walker.nextNode())) {
    const value = current.nodeValue || '';
    if (!value.includes('[[')) continue;
    const parent = current.parentElement || current.parentNode;
    if ((parent as Element | null)?.closest?.(SKIP_ANCESTOR_SELECTOR)) continue;
    CITATION_TOKEN_RE.lastIndex = 0;
    if (CITATION_TOKEN_RE.test(value)) targets.push(current as Text);
  }

  for (const textNode of targets) {
    const raw = textNode.nodeValue || '';
    CITATION_TOKEN_RE.lastIndex = 0;
    let lastIndex = 0;
    let match;
    const fragment = doc.createDocumentFragment();
    let pendingText = '';
    const flushText = () => {
      if (pendingText) {
        fragment.appendChild(doc.createTextNode(pendingText));
        pendingText = '';
      }
    };
    while ((match = CITATION_TOKEN_RE.exec(raw))) {
      pendingText += raw.slice(lastIndex, match.index);
      const anchorNum = match[1];
      const pdfNum = match[2];
      if (anchorNum) {
        flushText();
        const anchor = anchorMap.get(`p${anchorNum}`);
        if (anchor) {
          fragment.appendChild(createCitationNode(doc, {
            kind: 'anchor',
            number: Number(anchorNum),
            anchor,
            exportMode,
          }));
        } else if (stale || exportMode) {
          fragment.appendChild(createCitationNode(doc, {
            kind: 'anchor',
            number: Number(anchorNum),
            stale: true,
            exportMode,
          }));
        }
      } else if (pdfNum) {
        flushText();
        const pageNum = Number(pdfNum);
        if (Number.isSafeInteger(pageNum) && pageNum >= 1 && (exportMode || pageNum <= maxPdfPages)) {
          fragment.appendChild(createCitationNode(doc, {
            kind: 'pdf',
            number: pageNum,
            exportMode,
          }));
        }
      } else {
        const nextChar = raw.slice(match.index + match[0].length);
        if (pendingText.endsWith(' ') && (!nextChar || /^(?:[。，、；：！？.,;:!?\s]|$)/.test(nextChar))) {
          pendingText = pendingText.slice(0, -1);
        }
      }
      lastIndex = match.index + match[0].length;
    }
    pendingText += raw.slice(lastIndex);
    flushText();
    textNode.replaceWith(fragment);
  }
}

function sourceForAssistantMessage(conversation: Conversation | null | undefined, messageId: string): PageSource | null {
  const messages = Array.isArray(conversation?.messages) ? conversation.messages : [];
  const index = messages.findIndex(item => item?.id === messageId);
  if (index > 0) {
    for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
      const candidate = messages[cursor];
      if (candidate?.role === 'user') {
        if (candidate.pageSource?.url) return candidate.pageSource;
        break;
      }
    }
  }
  const source = messages[index]?.pageSource;
  if (source?.url) return source;
  return null;
}

/**
 * Handles delegated clicks on `原文 §N` and `第 N 页` citation chips inside replies.
 */
export function createPageCitationNavigator({
  root,
  getConversation,
  queryActiveTab,
  sendMessage,
  updateTab,
  reloadTab = null,
  openOrFocusTab = null,
  getAccentRgb = null,
  onNotice = () => {},
  timeoutMs = 5000,
}: CitationNavigatorOptions = {} as CitationNavigatorOptions) {
  let inFlight = false;
  let disposed = false;

  async function handleClick(event: Event): Promise<void> {
    if (disposed) return;
    const button = (event.target as Element | null)?.closest?.<HTMLButtonElement>('button[data-page-citation]');
    if (!button || !root?.contains?.(button) || button.dataset.action === 'review-citation') return;
    event.preventDefault();
    await locate(button);
  }

  async function locate(button: HTMLButtonElement): Promise<void> {
    if (inFlight || disposed || !root?.contains(button)) return;

    const kind = button.dataset.pageCitation;
    const messageId = button.closest<HTMLElement>('[data-message-id]')?.dataset?.messageId || '';
    const conversation = getConversation?.();
    const ownerId = conversation?.id;
    const available = (source: PageSource | null) => source?.url && !source.unavailable
      && source.bodyStatus !== 'unavailable' && source.readStatus !== 'search-summary';
    const bound = sourceForAssistantMessage(conversation, messageId);
    if (!bound || !available(bound)) {
      onNotice('当前回答未绑定可定位的来源页面。');
      return;
    }
    const { url: expectedUrl, tabId, documentId, capturedAt } = bound;

    const current = () => {
      const owner = getConversation?.();
      const now = sourceForAssistantMessage(owner, messageId);
      return !disposed && root?.contains(button) && owner?.id === ownerId && now?.url === expectedUrl
        && available(now) && now.tabId === tabId && now.documentId === documentId && now.capturedAt === capturedAt;
    };
    const bounded = <T>(promise: Promise<T>) => awaitWithTimeout(promise, { timeoutMs, message: '定位原文超时，请检查原页面。' });
    inFlight = true;
    try {
      let tab = await bounded(queryActiveTab());
      if (!current()) return;
      const matchesUrl = Boolean(tab?.id && normalizePageUrl(tab.url) === normalizePageUrl(expectedUrl));
      const matchesTabId = !Number.isInteger(tabId) || tab?.id === tabId;
      let sameOriginalTab = matchesUrl && matchesTabId;
      let opened = false;
      if (!sameOriginalTab) {
        if (typeof openOrFocusTab === 'function') {
          const switched = await bounded(openOrFocusTab({ url: expectedUrl, tabId }));
          if (!current()) return;
          const nextTab = switched?.tab || null;
          if (!nextTab?.id || normalizePageUrl(nextTab.url) !== normalizePageUrl(expectedUrl)) {
            onNotice('无法切换到原来源标签页，请手动打开原页面后再试。');
            return;
          }
          tab = nextTab;
          opened = Boolean(switched!.opened);
          sameOriginalTab = Boolean(switched!.sameOriginalTab);
        } else {
          if (!matchesUrl) {
            onNotice('当前标签页已切换，请先返回原页面后再点击定位。');
          } else {
            onNotice('原来源标签页已关闭或切换，请返回原标签页后再点击定位。');
          }
          return;
        }
      }
      if (kind === 'pdf') {
        const pageNum = Number(button.dataset.pdfPage);
        if (!Number.isInteger(pageNum) || pageNum < 1) return;
        const currentBase = String(tab!.url || '').replace(/#.*$/, '');
        const baseUrl = String(tab!.url || expectedUrl).replace(/#.*$/, '');
        await bounded(updateTab(tab!.id!, { url: `${baseUrl}#page=${pageNum}` }));
        if (current() && currentBase === baseUrl && typeof reloadTab === 'function') {
          await bounded(reloadTab(tab!.id!));
        }
        return;
      }
      if (kind === 'anchor') {
        const accentRgb = typeof getAccentRgb === 'function' ? getAccentRgb() : '';
        const result = await awaitWithTimeout(
          sendMessage({
            type: 'LOCATE_PAGE_ANCHOR',
            tabId: tab!.id,
            expectedUrl: tab!.url,
            ...(sameOriginalTab && documentId ? { documentId } : {}),
            ...(typeof accentRgb === 'string' && accentRgb ? { accentRgb } : {}),
            anchorId: button.dataset.anchorId || '',
            snippet: button.dataset.anchorSnippet || '',
            tag: button.dataset.anchorTag || '',
          }),
          { timeoutMs, message: '定位网页原文超时，请重试。' },
        ) as LocateResponse | null | undefined;
        if (current() && result?.ok !== true) {
          if (opened && result?.reason === 'NOT_FOUND') {
            onNotice('已打开原页面，动态内容加载后可再次点击定位。');
            return;
          }
          onNotice(
            result?.message || '未能在当前页面找到对应原文段落。',
            result?.reason === 'PAGE_CHANGED' ? 'info' : 'error',
          );
        }
      }
    } catch (error) {
      if (current()) onNotice((error as Error)?.message || '定位原文失败，请重试。', 'error');
    } finally {
      inFlight = false;
    }
  }

  root?.addEventListener?.('click', handleClick);

  return Object.freeze({
    locate,
    dispose() {
      disposed = true;
      root?.removeEventListener?.('click', handleClick);
    },
  });
}
