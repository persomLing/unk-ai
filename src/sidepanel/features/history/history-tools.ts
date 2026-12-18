import type { Conversation, Message } from '../../../types/domain.ts';
import { stripAutoVisualFromConversation } from '../../../utils/attachments.ts';
import { anchoredSummary } from '../../../utils/summary-anchor.ts';
import { awaitWithTimeout } from '../../../utils/abortable.ts';
import { withPreferenceLock } from '../../../utils/preference-lock.ts';
import { listHistoryRecords } from '../../../utils/conversation-store.ts';
import { messageSearchText } from '../messages/conversation-find.ts';
import { presentVideoNotesMessage } from '../video-notes/video-notes-presentation.ts';
import { icon } from '../../icons.ts';

export function forkConversation(source: Conversation, id: string) {
  const index = source.messages.findIndex(m => m.id === id);
  const point = source.messages[index];
  if (!point || point.optimistic || point.status === 'streaming') throw new Error('请等待本轮结束。');
  // A user message becomes the editable draft in the new branch. Keeping it in
  // history as well would send the same question twice when that draft is sent.
  const messages = source.messages.slice(0, index + (point.role === 'assistant' ? 1 : 0));
  const now = new Date().toISOString();
  const branch = stripAutoVisualFromConversation<Conversation>({
    version: 2,
    id: crypto.randomUUID(),
    storage: 'local',
    title: (source.title || '新对话').slice(0, 105) + ' · 分支',
    createdAt: now,
    updatedAt: now,
    messages,
    ...(source.modelSelection ? { modelSelection: source.modelSelection } : {}),
    ...(source.activeSkill ? { activeSkill: source.activeSkill } : {}),
    ...(source.fundMode ? { fundMode: true } : {}),
  });
  const anchor = anchoredSummary(source);
  if (anchor && anchor.index < messages.length) branch.contextSummary = structuredClone(anchor.summary);
  for (const m of branch.messages) {
    if (m.attachments?.some(item => item.type === 'image' && !item.dataUrl)) {
      throw new Error('存在缺失图片，请先恢复原目录。');
    }
    delete m.pluginData;
    if (m.agent) {
      m.content = messageSearchText(m, source.messages) || '历史页面任务';
      delete m.agent;
    }
  }
  return { branch, draft: point.role === 'user' ? point.displayContent ?? point.content ?? '' : '' };
}

export function localDialog(title: string, markup: string, { footer = true }: { footer?: boolean } = {}) {
  const dialog = document.createElement('dialog');
  dialog.className = 'app-dialog unk-modal local-dialog';
  const closeLabel = footer ? '关闭弹窗' : '关闭';
  dialog.innerHTML = `<header class="unk-modal-header"><h2></h2><button type="button" class="icon-button unk-modal-close" data-modal-close aria-label="${closeLabel}">${icon('close')}</button></header>`
    + `<div class="unk-modal-body">${markup}</div>`
    + (footer ? '<form method="dialog" class="unk-modal-footer"><button class="unk-btn-secondary">关闭</button></form>' : '');
  dialog.querySelector('h2')!.textContent = title;
  dialog.querySelector<HTMLButtonElement>('[data-modal-close]')?.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

export interface HistoryMessageHit {
  conversationId: string;
  conversationTitle: string;
  messageId: string;
  preview: string;
}

interface HistorySearchOptions {
  current: () => Conversation | null | undefined;
  list?: () => Promise<Conversation[]>;
  signal?: AbortSignal;
}

export async function searchHistoryMessages(query: string, {
  current, list = listHistoryRecords, signal,
}: HistorySearchOptions): Promise<HistoryMessageHit[]> {
  signal?.throwIfAborted();
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const entries = await awaitWithTimeout(list(), { ...(signal ? { signal } : {}), timeoutMs: 10000 });
  signal?.throwIfAborted();
  const records = new Map(entries.map(item => [item.id, item]));
  const active = current();
  if (active?.id && active.storage !== 'temporary') records.set(active.id, active);
  const hits: HistoryMessageHit[] = [];
  let slice = performance.now();
  for (const conversation of [...records.values()].sort((a, b) =>
    String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))) {
    if (conversation.storage === 'temporary') continue;
    for (const message of [...conversation.messages].reverse()) {
      if (performance.now() - slice > 10) {
        await new Promise(resolve => setTimeout(resolve, 0));
        signal?.throwIfAborted();
        slice = performance.now();
      }
      if (!message.id || message.optimistic) continue;
      const text = messageSearchText(message, conversation.messages);
      const index = text.toLowerCase().indexOf(needle);
      if (index < 0) continue;
      const start = Math.max(0, index - 40);
      hits.push({
        conversationId: conversation.id, messageId: message.id,
        conversationTitle: conversation.title || '未命名会话',
        preview: (start ? '…' : '') + text.slice(start, start + 120).replace(/\s+/g, ' ').trim()
          + (text.length > start + 120 ? '…' : ''),
      });
      if (hits.length === 150) return hits;
    }
  }
  return hits;
}

export const BOOKMARKS_STORAGE_KEY = 'messageBookmarks';

export interface BookmarkedMessage {
  key: string;
  conversationId: string;
  messageId: string;
  role: 'user' | 'assistant';
  preview: string;
  fullText: string;
  copyText: string;
  message: Message;
  hasAttachments: boolean;
  attachmentCount: number;
  conversationTitle: string;
  createdAt: string;
}

export interface BookmarkPreviewActions {
  onCopy: (text: string) => void | Promise<void>;
  onLocate: (conversationId: string, messageId: string) => void | Promise<void>;
  onRemove: (item: BookmarkedMessage) => void | Promise<void>;
  renderMessage?: (container: HTMLElement, item: BookmarkedMessage) => (() => void) | void | Promise<(() => void) | void>;
  formatDate?: (value?: string) => string;
}

function bookmarkSnippet(rawText: string): string {
  return rawText
    .replace(/<svg\b[\s\S]*?(?:<\/svg>|$)/gi, ' [图示] ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

function bookmarkPair(value: string): [string, string] {
  let pair: unknown;
  try { pair = JSON.parse(value); } catch { throw new Error('收藏记录异常。'); }
  if (!Array.isArray(pair) || pair.length !== 2 || pair.some(item => typeof item !== 'string')) throw new Error('收藏记录异常。');
  return [pair[0], pair[1]];
}
function bookmarks(value: unknown) {
  if (value === undefined) return new Set<string>();
  const v = value as { version: number; ids: unknown };
  if (v?.version !== 1 || !Array.isArray(v.ids) || !v.ids.every(id => typeof id === 'string')) throw new Error('收藏记录异常。');
  for (const item of v.ids) bookmarkPair(item);
  return new Set<string>(v.ids);
}
const mark = (conversation: string, message: string) => JSON.stringify([conversation, message]);
export function bookmarkConversationIds(ids: ReadonlySet<string>) {
  return new Set([...ids].map(bookmarkPair).map(([conversation]) => conversation));
}
export async function isBookmarked(c: Conversation, m: Message): Promise<boolean> {
  try {
    const ids = bookmarks((await chrome.storage.local.get(BOOKMARKS_STORAGE_KEY))[BOOKMARKS_STORAGE_KEY]);
    return ids.has(mark(c.id, m.id));
  } catch {
    return false;
  }
}
export async function toggleBookmark(c: Conversation, m: Message) {
  return withPreferenceLock(BOOKMARKS_STORAGE_KEY, async signal => {
    const ids = bookmarks((await chrome.storage.local.get(BOOKMARKS_STORAGE_KEY))[BOOKMARKS_STORAGE_KEY]);
    signal.throwIfAborted();
    const key = mark(c.id, m.id);
    const remove = ids.delete(key);
    if (!remove) ids.add(key);
    await chrome.storage.local.set({ [BOOKMARKS_STORAGE_KEY]: { version: 1, ids: [...ids] } });
    return remove ? '已取消收藏' : '已收藏';
  });
}

export async function removeBookmark(conversationId: string, messageId: string): Promise<boolean> {
  return withPreferenceLock(BOOKMARKS_STORAGE_KEY, async signal => {
    const ids = bookmarks((await chrome.storage.local.get(BOOKMARKS_STORAGE_KEY))[BOOKMARKS_STORAGE_KEY]);
    signal.throwIfAborted();
    const removed = ids.delete(mark(conversationId, messageId));
    if (removed) await chrome.storage.local.set({ [BOOKMARKS_STORAGE_KEY]: { version: 1, ids: [...ids] } });
    return removed;
  });
}

export async function loadBookmarkedMessages(
  current: () => Conversation | null | undefined,
  signal?: AbortSignal,
): Promise<BookmarkedMessage[]> {
  const wait = <T>(value: Promise<T>) => awaitWithTimeout(value, { ...(signal ? { signal } : {}), timeoutMs: 10000 });
  const data = await wait(chrome.storage.local.get([BOOKMARKS_STORAGE_KEY, 'conversationOrganization']));
  signal?.throwIfAborted();
  const ids = bookmarks(data[BOOKMARKS_STORAGE_KEY]);
  if (!ids.size) return [];

  const entries = await wait(listHistoryRecords());
  signal?.throwIfAborted();
  const records = new Map<string, Conversation>(entries.map(item => [item.id, item]));
  const active = current();
  if (active?.id) records.set(active.id, active);

  const titles = (data.conversationOrganization as { titles?: Record<string, string> } | undefined)?.titles;
  const items: BookmarkedMessage[] = [];
  for (const key of [...ids].reverse()) {
    signal?.throwIfAborted();
    const [conversationId, messageId] = bookmarkPair(key);
    const conversation = records.get(conversationId);
    if (!conversation) continue;
    const message = conversation.messages.find(entry => entry.id === messageId);
    if (!message) continue;
    const presented = message.role === 'assistant' ? presentVideoNotesMessage(message, conversation.messages) : message;
    const rawText = messageSearchText(message, conversation.messages);
    const attachmentCount = presented.attachments?.length || 0;
    const fullText = rawText || (attachmentCount ? '附件消息' : '无文字内容');
    const copyText = presented.role === 'assistant'
      ? (presented.content || fullText)
      : (presented.displayContent ?? presented.content ?? fullText);
    const preview = bookmarkSnippet(fullText);
    items.push({
      key,
      conversationId,
      messageId,
      role: message.role === 'user' ? 'user' : 'assistant',
      preview,
      fullText,
      copyText,
      message: presented,
      hasAttachments: attachmentCount > 0,
      attachmentCount,
      conversationTitle: titles?.[conversationId] || conversation.title || '新对话',
      createdAt: message.createdAt || conversation.updatedAt || '',
    });
  }
  return items;
}

export function openBookmarkPreview(item: BookmarkedMessage, actions: BookmarkPreviewActions) {
  const dialog = localDialog(
    item.role === 'user' ? '收藏的提问' : '收藏的回复',
    `<div class="bookmark-preview-meta">
       <span class="bookmark-preview-role is-${item.role}"></span>
       <span class="bookmark-preview-source"></span>
       <span class="bookmark-preview-time" hidden></span>
       <span class="bookmark-preview-badge" hidden></span>
     </div>
     <div class="bookmark-preview-content"></div>
     <div class="unk-modal-footer unk-modal-footer-split">
       <button type="button" class="unk-btn-danger" data-unstar>取消收藏</button>
       <div class="unk-modal-footer-group">
         <button type="button" class="unk-btn-secondary" data-locate>查看原对话</button>
         <button type="button" class="unk-btn-primary" data-copy>复制内容</button>
       </div>
     </div>`,
    { footer: false },
  );
  dialog.classList.add('bookmark-preview-dialog');

  dialog.querySelector<HTMLElement>('.bookmark-preview-role')!.textContent = item.role === 'user' ? '提问' : '回复';
  dialog.querySelector<HTMLElement>('.bookmark-preview-source')!.textContent = `来自「${item.conversationTitle}」`;
  const formattedTime = actions.formatDate ? actions.formatDate(item.createdAt) : item.createdAt;
  const timeEl = dialog.querySelector<HTMLElement>('.bookmark-preview-time')!;
  if (formattedTime) {
    timeEl.hidden = false;
    timeEl.textContent = formattedTime;
  }
  const badgeEl = dialog.querySelector<HTMLElement>('.bookmark-preview-badge')!;
  if (item.hasAttachments) {
    badgeEl.hidden = false;
    badgeEl.textContent = `含 ${item.attachmentCount} 个附件`;
  }

  const contentNode = dialog.querySelector<HTMLElement>('.bookmark-preview-content')!;
  let closed = false;
  let cleanup: (() => void) | null = null;
  dialog.addEventListener('close', () => {
    closed = true;
    cleanup?.();
    cleanup = null;
  }, { once: true });
  if (actions.renderMessage) {
    void Promise.resolve(actions.renderMessage(contentNode, item)).then(dispose => {
      if (typeof dispose !== 'function') return;
      if (closed) dispose();
      else cleanup = dispose;
    }).catch(() => {
      if (!closed && !contentNode.childElementCount) contentNode.textContent = item.fullText;
    });
  } else {
    contentNode.textContent = item.fullText;
  }

  dialog.querySelector<HTMLButtonElement>('[data-unstar]')!.addEventListener('click', () => {
    dialog.close();
    void actions.onRemove(item);
  });
  dialog.querySelector<HTMLButtonElement>('[data-locate]')!.addEventListener('click', () => {
    dialog.close();
    void actions.onLocate(item.conversationId, item.messageId);
  });
  dialog.querySelector<HTMLButtonElement>('[data-copy]')!.addEventListener('click', () => {
    void actions.onCopy(item.copyText);
  });
  return dialog;
}
