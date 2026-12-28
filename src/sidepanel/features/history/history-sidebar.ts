import type { ConversationOrganization, createConversationOrganizationStore } from '../../../utils/conversation-organization.ts';
import type { restoreTrashedConversations, trashSavedConversations } from '../../../utils/conversation-store.ts';
import type { HistoryEntry, HistoryView, ProjectedHistoryEntry } from './history-model.ts';
import type { HistoryDragKind, HistoryDragPoint } from './history-press-drag.ts';
import type { BookmarkedMessage, HistoryMessageHit } from './history-tools.ts';

type AsyncAction = () => unknown;
type FocusKey = [name: string, value: string | null];
type Focusable = HTMLElement & { disabled?: boolean };
type Group = { id: string; name: string };
type OrganizationStore = ReturnType<typeof createConversationOrganizationStore>;
type ErrorNotice = { message?: string };
type DeletionResult = Awaited<ReturnType<typeof trashSavedConversations>>;
type RestoreResult = Awaited<ReturnType<typeof restoreTrashedConversations>>;
type MenuKind = 'chat' | 'group' | 'global' | 'selection';
type Menu = { kind: MenuKind; id: string | null; page: 'main' | 'move'; focusKey?: FocusKey | null; x: number; y: number; cursor: boolean };

export function historyMenuPosition({ x, y, cursor }: Pick<Menu, 'x' | 'y' | 'cursor'>,
  box: Pick<DOMRect, 'width' | 'height'>, drawer: Pick<HTMLElement, 'clientWidth' | 'clientHeight'>) {
  const maxX = drawer.clientWidth - box.width - 8;
  const maxY = drawer.clientHeight - box.height - 8;
  const flipX = cursor && x + 3 > maxX && x - box.width >= 8;
  const flipY = cursor && y + 3 > maxY && y - box.height >= 8;
  const left = Math.max(8, Math.min(maxX, flipX ? x - box.width - 3 : x + (cursor ? 3 : 0)));
  const top = Math.max(8, Math.min(maxY, flipY ? y - box.height - 3 : y + (cursor ? 3 : 0)));
  return { left, top, offset: y > top + box.height / 2 ? '3px' : '-3px' };
}
type EditForm = { kind: HistoryDragKind; id: string | null; value: string; error: string };
type GroupDrop = { id: string; side: 'before' | 'after' };
type Drag = { kind: 'group'; id: string; target: GroupDrop | null; origin: HistoryDragPoint | null; ids?: never }
  | { kind: 'chat'; id: string; target: string | null; ids: string[]; origin?: never };
type DeleteRequest = { kind: 'group'; id: string; ids: string[] } | { kind: 'chats'; id: null; ids: string[] };
interface HistorySidebarOptions {
  drawer: HTMLElement;
  organization: OrganizationStore;
  onOpen: (id: string) => unknown;
  onNew: (groupId: string | null) => unknown;
  onRenamed: (id: string, title: string) => unknown;
  onDelete: (ids: string[]) => DeletionResult | PromiseLike<DeletionResult>;
  onRestore: (token: string) => RestoreResult | PromiseLike<RestoreResult>;
  onRefresh: AsyncAction;
  searchMessages?: (query: string, signal: AbortSignal) => Promise<HistoryMessageHit[]>;
  onLocateMessage?: (conversationId: string, messageId: string) => unknown;
  onOpenBookmark?: (item: BookmarkedMessage) => unknown;
  onRemoveBookmark?: (item: BookmarkedMessage) => unknown;
  onBusy?: (busy: boolean) => void;
  onQuery?: (query: string) => void;
  deletionBlocked?: (ids: string[]) => string;
  formatDate?: (value: string | undefined) => string;
  onError?: (error: ErrorNotice) => void;
}
interface ViewState {
  entries: HistoryEntry[]; bookmarks: BookmarkedMessage[]; bookmarksOpen: boolean; organization: ConversationOrganization | null; query: string; activeId: string | null | undefined;
  busy: boolean; working: boolean; multi: boolean; selected: Set<string>; form: EditForm | null; menu: Menu | null;
  drag: Drag | null; view: HistoryView; collapsed: Set<string>; initialized: boolean; loadError: string;
}
interface HistoryProjectionInput { entries: HistoryEntry[]; activeId?: string | null; query?: string; snapshot?: ConversationOrganization | null }

import { createHistoryList } from './history-list.ts';
import type { HistoryBlock } from './history-list.ts';
import { icon } from '../../icons.ts';
import { emptyState } from '../../../ui/empty-state.ts';
import { projectHistory, historySelection, recentHistory, toggleHistorySelection } from './history-model.ts';
import { installPressDrag } from './history-press-drag.ts';
import { createHistoryFeedback } from './history-feedback.ts';

const escape = (value: unknown): string => String(value ?? '').replace(/[&<>"']/g, char => (({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[char]!));

/** A single drawer controller. Storage, conversation switching and deletion are injected. */
export function createHistorySidebar({ drawer, organization, onOpen, onNew, onRenamed,
  onDelete, onRestore, onRefresh, searchMessages, onLocateMessage, onOpenBookmark, onRemoveBookmark, onBusy = () => {}, onQuery = () => {},
  deletionBlocked = () => '', formatDate = value => value || '', onError = () => {} }: HistorySidebarOptions) {
  const doc = drawer.ownerDocument;
  const win = doc.defaultView!;
  const list = drawer.querySelector<HTMLElement>('#history-list')!;
  const feedback = drawer.querySelector<HTMLElement>('#history-feedback')!;
  const batch = drawer.querySelector<HTMLElement>('#history-batch')!;
  const selectView = drawer.querySelector<HTMLElement>('#history-view')!;
  const input = drawer.querySelector<HTMLInputElement>('#history-search-input')!;
  const storage = drawer.querySelector<HTMLElement>('[data-storage-label]');
  const patchList = createHistoryList(list);
  const searchCollapsed = new Set<string>();
  let searchBookmarksOpen = true;
  let beforeSearch = 0;
  let opening: string | null = null;
  let savedTop: number | undefined;
  let highlight: RegExp | undefined;
  const controller = new AbortController();
  const signal = controller.signal;
  const state: ViewState = { entries: [], bookmarks: [], bookmarksOpen: false, organization: null, query: '', activeId: null, busy: false,
    working: false, multi: false, selected: new Set(), form: null, menu: null, drag: null,
    view: 'groups', collapsed: new Set(), initialized: false, loadError: '' };
  let disposed = false, expandTimer: ReturnType<typeof setTimeout> | null = null, scrollFrame: number | null = null, dragPoint: HistoryDragPoint | null = null;
  let overlay: HTMLDivElement | null = null;
  const dialog = doc.createElement('dialog');
  dialog.className = 'app-dialog ho-dialog';
  dialog.setAttribute('aria-labelledby', 'history-action-title');
  dialog.setAttribute('aria-describedby', 'history-action-description');
  doc.body.append(dialog);
  let pendingDelete: DeleteRequest | null = null;
  let feedbackMarkup = '';
  const feedbackState = createHistoryFeedback({
    now: () => win.performance.now(),
    setTimer: (callback, delay) => win.setTimeout(callback, delay),
    clearTimer: timer => win.clearTimeout(timer),
    onChange: renderFeedback,
  });
  const blocked = () => state.busy || state.working || !state.organization || disposed;
  const canReorder = () => state.view === 'groups' && !state.query.trim() && !state.multi && (state.organization?.groups.length || 0) > 1;
  const projection = () => projectHistory(state.entries, state.organization,
    { query: state.query, view: state.view, collapsed: state.collapsed, searchCollapsed });
  const groupName = (id: string) => state.organization?.groups.find(group => group.id === id)?.name || '未分组';
  function marked(value: string) {
    if (!highlight || !value) return escape(value);
    return value.split(highlight).map((part, i) => i % 2 ? `<mark>${escape(part)}</mark>` : escape(part)).join('');
  }
  const btn = (attrs: string, text = '', symbol = '', extra = '') => `<button type="button" ${attrs} class="${extra}" data-list-control>${symbol ? icon(symbol) : ''}${text}</button>`;
  const focusAttributes = ['id', 'data-open-chat', 'data-recent-chat', 'data-history-hit', 'data-collapse', 'data-collapse-bookmarks', 'data-open-bookmark', 'data-remove-bookmark', 'data-menu-id', 'data-new-in-group', 'data-select-chat', 'data-select-group', 'data-action', 'data-move-to', 'data-set-view'];
  const focusKey = (node: Element | null | undefined): FocusKey | null | undefined => node && focusAttributes.map((name): FocusKey => [name, node.getAttribute?.(name)]).find(([, value]) => value);
  function restoreFocus(key?: FocusKey | null, root = drawer) {
    const node = key && [...root.querySelectorAll<Focusable>('button,input,select')].find(node => node.getAttribute(key[0]) === key[1] && !node.disabled);
    node?.focus({ preventScroll: true });
    return node;
  }

  function announce(message: unknown, undoToken: string | null = null) { feedbackState.show(message, { undoToken }); }
  function renderFeedback(value = feedbackState.snapshot()) {
    if (disposed) return;
    const notice = value.notice;
    const focused = feedback.contains(doc.activeElement)
      ? doc.activeElement?.hasAttribute('data-undo') ? '[data-undo]' : '[data-dismiss-feedback]' : null;
    feedback.hidden = !notice;
    const markup = notice ? `<div class="ho-toast"><span>${escape(notice.message)}</span>${notice.undoToken && notice.undoToken === value.undoToken ? `<button type="button" data-undo ${blocked() || state.form ? 'disabled' : ''}>撤销删除</button>` : ''}<button type="button" data-dismiss-feedback class="ho-icon" aria-label="关闭提示" title="关闭提示">${icon('close')}</button></div>` : '';
    // Timers and hover changes never replace the list or an active name editor.
    if (markup === feedbackMarkup) return;
    feedbackMarkup = markup;
    feedback.innerHTML = markup;
    if (focused && notice) feedback.querySelector<HTMLElement>(focused)?.focus({ preventScroll: true });
  }
  function dismissFeedback() {
    const focused = feedback.contains(doc.activeElement);
    feedbackState.dismiss();
    if (focused) (drawer.querySelector<HTMLElement>('#history-manage:not(:disabled)') || drawer.querySelector<HTMLElement>('#close-history'))?.focus({ preventScroll: true });
  }
  function applyOrganization(snapshot: ConversationOrganization, forceRender = false) {
    if (disposed) return;
    if (state.organization && snapshot.revision < state.organization.revision) { if (forceRender) render(); return; }
    const content = (value: ConversationOrganization | null) => value && JSON.stringify([value.groups, value.assignments, value.titles, value.pinned]);
    const changed = content(snapshot) !== content(state.organization);
    state.organization = snapshot;
    if (!state.initialized) {
      state.view = snapshot.preferences.view;
      state.collapsed = new Set(snapshot.preferences.collapsed);
      state.initialized = true;
    }
    if (changed || forceRender) render();
  }
  let isOpen = false;
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  let searchRequest: AbortController | undefined;
  let hits: HistoryMessageHit[] = [];
  let searchStatus = '';
  function resetSearch() {
    clearTimeout(searchTimer);
    searchRequest?.abort();
    searchRequest = undefined;
    hits = [];
    searchStatus = '';
  }
  function startSearch() {
    resetSearch();
    const query = state.query.trim();
    if (!query || !searchMessages || !isOpen || disposed) return;
    const request = new AbortController();
    searchRequest = request;
    searchStatus = '正在查找消息正文…';
    searchTimer = setTimeout(async () => {
      try {
        const results = await searchMessages(query, request.signal);
        if (request.signal.aborted) return;
        hits = results;
        searchStatus = '';
      } catch {
        if (request.signal.aborted) return;
        searchStatus = '读取正文失败，请检查文件夹权限后重试。';
      }
      render();
    }, 180);
  }
  function messageResults(entries: ProjectedHistoryEntry[]) {
    if (state.multi || !state.organization) return '';
    if (searchStatus) return `<div class="ho-empty" role="status">${escape(searchStatus)}</div>`;
    if (!hits.length) return '';
    const titles = new Map(entries.map(item => [item.id, item.title]));
    return `<section class="ho-group"><header class="ho-group-head">正文匹配 · ${hits.length === 150 ? '前 150 条' : hits.length}</header>`
      + hits.map((hit, index) => {
        const title = titles.get(hit.conversationId) || hit.conversationTitle;
        const content = `<span class="ho-bookmark-copy"><span class="ho-bookmark-snippet">${marked(hit.preview)}</span><span class="ho-bookmark-meta">${marked(title)}</span></span>`;
        return `<article class="ho-row ho-bookmark-row">${btn(`data-history-hit="${index}"`, content, '', 'ho-open ho-bookmark-open')}</article>`;
      }).join('') + '</section>';
  }
  function changeQuery(value: string) {
    if (value.trim() !== state.query.trim()) {
      const query = value.trim();
      highlight = query ? new RegExp('(' + query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'gi') : undefined;
      if (!state.query.trim()) beforeSearch = list.scrollTop;
      savedTop = value.trim() ? 0 : beforeSearch;
      searchCollapsed.clear();
      searchBookmarksOpen = true;
    }
    state.query = value;
  }
  function clearQuery() {
    resetSearch();
    changeQuery('');
    drawer.querySelector<HTMLInputElement>('#history-search-input')!.value = '';
    drawer.querySelector<HTMLButtonElement>('#history-search-clear')!.hidden = true;
    onQuery('');
  }
  function remember() {
    organization.updatePreferences({ view: state.view, collapsed: [...state.collapsed] })
      .then(applyOrganization).catch(error => { if (!disposed) { announce(error.message); render(); onError(error); } });
  }
  async function run(action: AsyncAction, { allowUninitialized = false } = {}) {
    if (disposed || state.busy || state.working || (!state.organization && !allowUninitialized) || state.form) return;
    state.working = true; state.menu = null; onBusy(true); render();
    try { await action(); }
    catch (error) { if (!disposed) { announce((error as Error).message || '整理失败，请重试。'); onError(error as Parameters<typeof onError>[0]); } }
    finally { if (!disposed) { state.working = false; onBusy(false); render(); } }
  }
  function editMarkup() {
    const form = state.form!;
    return `<div class="ho-inline"><div class="ho-inline-line"><input data-name-input aria-label="${form.kind === 'group' ? '分组名称' : '对话名称'}" maxlength="${form.kind === 'group' ? 24 : 120}" value="${escape(form.value)}" aria-invalid="${Boolean(form.error)}" ${form.error ? 'aria-describedby="history-name-error"' : ''} ${state.working ? 'disabled' : ''}><button type="button" data-save-name aria-label="保存名称" ${state.working ? 'disabled' : ''}>${icon('check')}</button><button type="button" data-cancel-name aria-label="取消改名" ${state.working ? 'disabled' : ''}>${icon('close')}</button></div>${form.error ? `<div id="history-name-error" class="ho-error" role="alert">${escape(form.error)}</div>` : ''}</div>`;
  }
  function row(entry: ProjectedHistoryEntry): string {
    const editing = state.form?.kind === 'chat' && state.form.id === entry.id;
    const pinned = state.organization?.pinned?.includes(entry.id);
    const sync = entry.syncStatus === 'pending' ? ' · 待同步' : '';
    const date = formatDate(entry.updatedAt);
    const details = `${entry.title} · ${groupName(entry.group)} · ${date} · ${entry.messageCount || 0} 条消息${sync}`;
    return `<article class="ho-row ${state.activeId === entry.id ? 'is-active' : ''} ${state.selected.has(entry.id) ? 'is-selected' : ''} ${state.drag?.ids?.includes(entry.id) ? 'is-drag-source' : ''}" data-chat-id="${escape(entry.id)}" ${opening === entry.id ? 'aria-busy="true"' : ''} data-context-kind="chat" data-context-id="${escape(entry.id)}">
      ${state.multi ? `<input type="checkbox" data-select-chat="${escape(entry.id)}" aria-label="选择：${escape(entry.title)}" ${state.selected.has(entry.id) ? 'checked' : ''} ${state.working ? 'disabled' : ''}>` : ''}
      ${editing ? editMarkup() : `${btn(`data-open-chat="${escape(entry.id)}" aria-label="${escape(details)}" title="${escape(details)}"${state.activeId === entry.id ? ' aria-current="true"' : ''}`, `<span class="ho-chat-copy"><span class="ho-chat-title">${pinned ? '<span class="ho-pin">置顶</span>' : ''}${marked(entry.title)}</span><span class="ho-date">${escape(date)}${sync}</span></span>`, 'message', 'ho-open')}${!state.multi ? btn(`data-menu-kind="chat" data-menu-id="${escape(entry.id)}" aria-label="对话操作：${escape(entry.title)}" aria-haspopup="menu"`, '', 'ellipsis', 'ho-icon') : ''}`}
    </article>`;
  }
  function filteredBookmarks(): BookmarkedMessage[] {
    const query = state.query.trim().toLowerCase();
    if (!query) return state.bookmarks;
    return state.bookmarks.filter(item =>
      item.fullText.toLowerCase().includes(query)
      || item.conversationTitle.toLowerCase().includes(query));
  }
  function bookmarkRow(item: BookmarkedMessage): string {
    const roleLabel = item.role === 'user' ? '提问' : '回复';
    const tooltip = `${roleLabel} · 来自「${item.conversationTitle}」\n${item.preview}`;
    return `<article class="ho-row ho-bookmark-row" data-bookmark-key="${escape(item.key)}">
      ${btn(`data-open-bookmark="${escape(item.key)}" title="${escape(tooltip)}"`, `<span class="ho-bookmark-copy"><span class="ho-bookmark-snippet">${marked(item.preview)}</span><span class="ho-bookmark-meta"><span class="ho-bookmark-role is-${item.role}">${roleLabel}</span><span class="ho-bookmark-source">来自「${marked(item.conversationTitle)}」</span></span></span>`, '', 'ho-open ho-bookmark-open')}
      ${!state.multi && onRemoveBookmark ? btn(`data-remove-bookmark="${escape(item.key)}" aria-label="取消收藏" title="取消收藏"`, '', 'close', 'ho-icon ho-bookmark-remove') : ''}
    </article>`;
  }
  function bookmarksSection(searching: boolean, matched: BookmarkedMessage[]): HistoryBlock | null {
    if (!onOpenBookmark || (searching && !matched.length) || (state.view === 'all' && !state.bookmarks.length)) return null;
    const expanded = searching ? searchBookmarksOpen : state.bookmarksOpen;
    const count = searching ? `${matched.length}/${state.bookmarks.length}` : String(matched.length);
    const rows = expanded ? matched.map(item => ({ key: item.key, html: bookmarkRow(item) })) : [];
    if (expanded && !rows.length) rows.push({ key: 'empty', html: '<div class="ho-empty ho-bookmark-empty">暂无收藏消息，在消息“···”菜单中可收藏单条内容。</div>' });
    return { key: 'bookmarks', expanded, rows, html:
      `<section class="ho-group ho-bookmarks-group" data-system-group="bookmarks"><header class="ho-group-head ho-bookmarks-head">
        ${btn('data-collapse-bookmarks aria-expanded="false"', `<span class="ho-bookmark-group-icon" aria-hidden="true">${icon('sparkles')}</span><span class="ho-group-name">消息收藏</span><span class="ho-count">${count}</span>`, 'chevron-right', 'ho-group-toggle')}
      </header><div class="ho-group-body" data-history-rows></div></section>` };
  }
  const chatBlock = (entry: ProjectedHistoryEntry) => ({ key: 'chat:' + entry.id, html: row(entry) });

  function recentSection(entries: ProjectedHistoryEntry[]): HistoryBlock {
    const recent = recentHistory(entries);
    return { key: 'recent', html: '<section class="ho-recent" aria-label="最近更新"><h3 class="ho-heading">最近更新</h3><div data-history-rows></div></section>',
      rows: recent.map(({ id, title, updatedAt, syncStatus }) => {
        const current = state.activeId === id;
        const meta = formatDate(updatedAt) + (syncStatus === 'pending' ? ' · 待同步' : '');
        return { key: id, html: `<div class="ho-row${current ? ' is-active' : ''}" ${opening === id ? 'aria-busy="true"' : ''}>
          ${btn(`data-recent-chat="${escape(id)}" title="${escape(title)}"${current ? ' aria-current="true"' : ''}`,
            `<span class="ho-chat-copy"><span class="ho-chat-title">${escape(title)}</span><span class="ho-date">${escape(meta)}</span></span>`, 'history', 'ho-open')}
        </div>` };
      }) };
  }
  function groupSection(group: Group, entries: ProjectedHistoryEntry[], total: number, searching: boolean): HistoryBlock {
    const expanded = !(searching ? searchCollapsed : state.collapsed).has(group.id);
    const renaming = state.form?.kind === 'group' && state.form.id === group.id;
    const reorder = canReorder() && group.id !== 'none' ? ' data-reorder-group' : '';
    const count = searching ? `${entries.length}/${total}` : total;
    const id = escape(group.id), name = escape(group.name);
    const rows = expanded ? entries.map(chatBlock) : [];
    if (expanded && !entries.length && state.entries.length) rows.push({ key: 'empty', html: '<div class="ho-empty">暂无对话</div>' });
    const toggle = btn(`data-collapse="${id}" aria-expanded="false"${reorder}`,
      `<span class="ho-group-name">${name}</span><span class="ho-count">${count}</span>`, 'chevron-right', 'ho-group-toggle');
    const actions = state.multi ? '' :
      btn(`data-new-in-group="${id}" aria-label="在${name}新建对话" title="在${name}新建对话"`, '', 'plus', 'ho-icon')
      + btn(`data-menu-kind="group" data-menu-id="${id}" aria-label="分组操作：${name}" aria-haspopup="menu"`, '', 'ellipsis', 'ho-icon');
    return { key: 'group:' + group.id, expanded, rows, html:
      `<section class="ho-group" data-group-id="${id}" data-drop-group="${id}"><header class="ho-group-head" data-context-kind="group" data-context-id="${id}">
        ${state.multi ? `<input type="checkbox" data-select-group="${id}" aria-label="选择${name}中的 ${entries.length} 条对话" ${!entries.length || state.working ? 'disabled' : ''}>` : ''}
        ${renaming ? editMarkup() : toggle + actions}
      </header><div class="ho-group-body" data-history-rows></div></section>` };
  }
  function render() {
    if (disposed) return;
    const projected = projection();
    if (state.form?.id && (state.form.kind === 'chat'
      ? !projected.filtered.some(entry => entry.id === state.form!.id)
      : !projected.groups.some(group => group.id === state.form!.id) || (projected.searching && !projected.filtered.some(entry => entry.group === state.form!.id)))) {
      state.form = null;
      announce('改名目标已变化，请重新选择。');
    }
    const selection = historySelection(projected, state.selected);
    state.selected = new Set(selection.ids);
    const oldInput = doc.activeElement?.matches?.('[data-name-input]') ? doc.activeElement as HTMLInputElement : null;
    const previousFocus = list.contains(doc.activeElement) ? focusKey(doc.activeElement) : null;
    const caret: [number | null, number | null] | null = oldInput ? [oldInput.selectionStart, oldInput.selectionEnd] : null;
    const top = savedTop ?? list.scrollTop;
    savedTop = undefined;
    const blocks: HistoryBlock[] = [];
    const matched = filteredBookmarks();
    const groups = new Map<string, ProjectedHistoryEntry[]>();
    const totals = new Map<string, number>();
    if (state.loadError) blocks.push({ key: 'error', html: `<div class="ho-load-error" role="alert"><span>${escape(state.loadError)}</span><button type="button" data-retry-history ${state.working ? 'disabled' : ''}>重试</button></div>` });
    if (state.organization) {
      const bookmarks = bookmarksSection(projected.searching, matched);
      if (bookmarks) blocks.push(bookmarks);
      if (state.view === 'all') blocks.push(...projected.filtered.map(chatBlock));
      else {
        for (const entry of projected.all) totals.set(entry.group, (totals.get(entry.group) ?? 0) + 1);
        for (const entry of projected.filtered) {
          if (!groups.has(entry.group)) groups.set(entry.group, []);
          groups.get(entry.group)!.push(entry);
        }
        if (!projected.searching && !state.multi && projected.all.length && !state.form) {
          const recent = recentSection(projected.all);
          if (recent.rows?.length) blocks.push(recent);
          blocks.push({ key: 'heading', html: '<h3 class="ho-heading">我的分组</h3>' });
        }
        if (state.form?.kind === 'group' && !state.form.id) blocks.push({ key: 'new', html: `<div class="ho-group-head">${icon('folder-plus')}${editMarkup()}</div>` });
        for (const group of projected.groups) {
          const entries = groups.get(group.id) ?? [];
          if (!projected.searching || entries.length) blocks.push(groupSection(group, entries, totals.get(group.id) ?? 0, projected.searching));
        }
      }
      const results = messageResults(projected.all);
      if (results) blocks.push({ key: 'results', html: results });
      else if (!state.loadError && !state.form && !projected.filtered.length && !matched.length) {
        blocks.push({ key: 'empty', html: emptyState(projected.searching
          ? { symbol: 'search', title: '没有匹配的对话', hint: '试试更短的关键词，或清空搜索查看全部。' }
          : { symbol: 'inbox', title: '还没有历史对话', hint: '保存的对话将在这里归档，可按分组查找。' }) });
      }
    } else if (!state.loadError) blocks.push({ key: 'loading', html: '<div class="ho-empty">正在读取历史分组…</div>' });
    patchList(blocks);
    const disabled = blocked() || Boolean(state.form);
    list.querySelectorAll<HTMLButtonElement>('[data-list-control]').forEach(button => {
      if (button.disabled !== disabled) button.disabled = disabled;
    });
    list.scrollTop = top;
    selectView.querySelectorAll<HTMLButtonElement>('[data-set-view]').forEach(button => {
      const active = String(button.dataset.setView === state.view);
      if (button.getAttribute('aria-pressed') !== active) button.setAttribute('aria-pressed', active);
      button.disabled = disabled;
    });
    drawer.querySelector('#history-count')!.textContent = projected.searching ? `${projected.filtered.length}/${projected.all.length}` : String(projected.all.length);
    for (const id of ['history-new-chat', 'history-manage']) {
      const node = drawer.querySelector<HTMLButtonElement>('#' + id)!; node.hidden = state.multi;
      node.disabled = blocked() || Boolean(state.form);
    }
    const allButton = drawer.querySelector<HTMLButtonElement>('#history-select-visible')!;
    allButton.hidden = !state.multi; allButton.disabled = state.working || !projected.visible.length;
    allButton.textContent = selection.allVisible ? '取消全选' : '全选当前';
    const done = drawer.querySelector<HTMLButtonElement>('#history-selection-done')!; done.hidden = !state.multi; done.disabled = state.working;
    drawer.querySelector<HTMLInputElement>('#history-search-input')!.disabled = state.working || Boolean(state.form);
    drawer.querySelector<HTMLButtonElement>('#history-search-clear')!.disabled = state.working || Boolean(state.form);
    batch.hidden = !state.multi;
    const reason = deletionBlocked(selection.ids);
    batch.innerHTML = `<span class="ho-batch-count" role="status">已选 ${selection.ids.length} 条</span><button type="button" data-batch-move ${!selection.ids.length || blocked() ? 'disabled' : ''}>移至分组${icon('chevron-down')}</button><button type="button" data-batch-delete class="ho-danger" title="${escape(reason || '删除所选对话')}" ${!selection.ids.length || blocked() || reason ? 'disabled' : ''}>${icon('trash')}删除</button>${selection.hidden ? `<span class="ho-batch-note">其中 ${selection.hidden} 条当前未显示</span>` : ''}`;
    renderFeedback();
    list.querySelectorAll<HTMLInputElement>('[data-select-group]').forEach(node => {
      const entries = groups.get(node.dataset.selectGroup!) ?? [];
      const count = entries.filter(entry => state.selected.has(entry.id)).length;
      node.checked = count > 0 && count === entries.length;
      node.indeterminate = count > 0 && count < entries.length;
    });
    renderOverlay();
    if (caret && state.form && !state.working) { const input = list.querySelector<HTMLInputElement>('[data-name-input]'); input?.focus({ preventScroll: true }); input?.setSelectionRange(...caret); }
    else if (previousFocus && !list.contains(doc.activeElement)) restoreFocus(previousFocus);
  }
  const menuItem = (action: string, label: string, symbol: string, { extra = '', disabled = false } = {}) => `<button type="button" role="menuitem" data-action="${action}" class="${extra}"${disabled ? ' disabled' : ''}>${icon(symbol)}<span>${escape(label)}</span>${action === 'move-menu' ? `<span class="ho-menu-end">${icon('chevron-right')}</span>` : ''}</button>`;
  function groupMenu(id: string): string {
    const start = menuItem('new-in-group', '新建对话', 'edit');
    const select = menuItem('select-group', '选择组内对话', 'list-checks');
    if (id === 'none') return start + select;
    const groups = state.organization!.groups;
    const index = groups.findIndex(group => group.id === id);
    if (index < 0) return '';
    const reorder = state.query.trim() ? '' : '<hr>'
      + menuItem('move-group-up', '上移分组', 'arrow-up', { disabled: index === 0 })
      + menuItem('move-group-down', '下移分组', 'arrow-down', { disabled: index === groups.length - 1 });
    return start + menuItem('rename', '重命名', 'pencil') + select + reorder + '<hr>'
      + menuItem('delete-group', '删除分组…', 'trash', { extra: 'ho-danger' });
  }
  function renderOverlay() {
    const previousFocus = overlay?.contains(doc.activeElement) ? focusKey(doc.activeElement) : null;
    overlay?.remove(); overlay = null;
    drawer.querySelector('#history-manage')!.setAttribute('aria-expanded', String(state.menu?.kind === 'global'));
    if (!state.menu && !state.drag) return;
    overlay = doc.createElement('div'); overlay.className = 'ho-overlay-root';
    const menu = state.menu;
    if (menu) {
      let items;
      if (menu.page === 'move') {
        const ids = menu.kind === 'chat' ? [menu!.id!] : [...state.selected];
        const entries = projection().all.filter(entry => ids.includes(entry.id));
        items = `${menuItem('back-menu', '返回', 'arrow-left')}<hr><div class="ho-menu-heading">移至分组</div>${projection().groups.map(group => `<button type="button" role="menuitem" data-move-to="${escape(group.id)}" ${entries.length && entries.every(entry => entry.group === group.id) ? 'disabled' : ''}>${icon(group.id === 'none' ? 'inbox' : 'folder')}<span>${escape(group.name)}</span></button>`).join('')}`;
      } else if (menu.kind === 'global') {
        const ungrouped = projection().all.filter(entry => entry.group === 'none').length;
        items = menuItem('new-group', '新建分组', 'folder-plus') + menuItem('select-many', '选择多个', 'list-checks')
          + (ungrouped ? menuItem('organize', `整理未分组（${ungrouped}）`, 'folder-input') : '')
          + (feedbackState.snapshot().undoToken ? menuItem('undo-last-delete', '撤销上次删除', 'rewind') : '')
          + '<hr>' + menuItem('github', 'GitHub 项目主页', 'external');
      }
      else if (menu.kind === 'group') items = groupMenu(menu.id!);
      else if (menu.kind === 'selection') items = `<div class="ho-menu-heading">已选 ${state.selected.size} 条对话</div>` + menuItem('move-menu', '移动所选对话', 'folder-input') + menuItem('delete-chats', '删除所选对话…', 'trash', { extra: 'ho-danger' });
      else items = menuItem('pin', state.organization?.pinned?.includes(menu.id!) ? '取消置顶' : '置顶对话', 'arrow-up')
        + menuItem('rename', '重命名', 'pencil') + menuItem('move-menu', '移至分组', 'folder-input') + menuItem('select-many', '选择多个', 'list-checks') + '<hr>' + menuItem('delete-chats', '删除对话…', 'trash', { extra: 'ho-danger' });
      overlay.innerHTML = `<div class="ho-menu ui-popover" data-menu-glider role="menu" aria-label="${menu.kind === 'group' ? '分组操作' : '对话操作'}">${items}</div>`;
      drawer.append(overlay);
      const node = overlay.firstElementChild as HTMLElement;
      const position = historyMenuPosition(menu, node.getBoundingClientRect(), drawer);
      node.style.left = position.left + 'px';
      node.style.top = position.top + 'px';
      node.style.setProperty('--popover-offset-y', position.offset);
      restoreFocus(previousFocus, overlay);
    } else {
      const drag = state.drag!;
      const name = drag.kind === 'group' ? groupName(drag.id) : drag.ids.length > 1
        ? `${drag.ids.length} 条对话` : projection().all.find(entry => entry.id === drag.ids[0])?.title || '对话';
      overlay.innerHTML = `${drag.kind === 'chat' && state.view === 'all' ? `<div class="ho-drop-tray"><div class="ho-menu-heading">松开以移至分组</div>${projection().groups.map(group => `<div class="ho-drop-choice" data-drop-group="${escape(group.id)}">${icon(group.id === 'none' ? 'inbox' : 'folder')}${escape(group.name)}</div>`).join('')}</div>` : ''}<div class="ho-ghost" aria-hidden="true">${escape(name)}<small></small></div>`;
      drawer.append(overlay);
    }
  }
  function showMenu(kind: MenuKind, id: string | null, anchor: Element, point?: HistoryDragPoint) {
    if (blocked() || state.form || state.drag) return;
    const bounds = drawer.getBoundingClientRect(), rect = anchor.getBoundingClientRect();
    const focusTarget = anchor.matches('button,input,select') ? anchor : anchor.querySelector('[data-open-chat],[data-collapse]') || drawer.querySelector('#history-manage');
    state.menu = { kind, id, page: 'main', focusKey: focusKey(focusTarget), cursor: Boolean(point),
      x: (point?.x ?? (rect.right - 220)) - bounds.left, y: (point?.y ?? rect.bottom + 5) - bounds.top };
    renderOverlay(); overlay?.querySelector<HTMLElement>('button:not(:disabled)')?.focus();
  }
  function closeMenu(focus = false) { const key = state.menu?.focusKey; state.menu = null; renderOverlay(); if (focus) restoreFocus(key); }
  function beginName(kind: HistoryDragKind, id: string | null = null) {
    if (blocked()) return;
    const item = kind === 'group' ? state.organization!.groups.find(group => group.id === id) : projection().all.find(entry => entry.id === id);
    if (id && !item) return;
    state.menu = null; state.multi = false; state.selected.clear();
    state.form = { kind, id, value: item ? kind === 'group' ? (item as Group).name : (item as ProjectedHistoryEntry).title : '', error: '' };
    if (kind === 'group') { state.view = 'groups'; if (!id) clearQuery(); }
    render(); const input = list.querySelector<HTMLInputElement>('[data-name-input]'); input?.focus(); input?.select();
  }
  function cancelName() {
    if (!state.form || state.working) return false;
    state.form = null;
    render();
    return true;
  }
  async function saveName() {
    if (!state.form || blocked()) return;
    const form = state.form, value = form.value.trim();
    if (!value) { form.error = '名称不能为空'; render(); list.querySelector<HTMLInputElement>('[data-name-input]')?.focus(); return; }
    state.working = true; onBusy(true); render();
    try {
      const snapshot = form.kind === 'group' ? await (form.id ? organization.renameGroup(form.id, value) : organization.createGroup(value)) : await organization.renameConversation(form.id!, value);
      if (disposed) return;
      state.organization = snapshot; state.form = null;
      if (form.kind === 'chat') onRenamed(form.id!, value);
      announce(form.id ? '名称已保存' : '分组已创建');
    } catch (error) { if (!disposed) form.error = (error as Error).message; }
    finally { if (!disposed) { state.working = false; onBusy(false); render(); if (state.form) list.querySelector<HTMLInputElement>('[data-name-input]')?.focus(); } }
  }
  function selectMany(ids: readonly string[] = []) { if (blocked()) return; state.multi = true; state.menu = null; ids.forEach(id => state.selected.add(id)); render(); }
  function exitSelection() { if (state.working) return; state.multi = false; state.selected.clear(); state.menu = null; render(); }
  function move(ids: string[], group: string) { return run(async () => {
    applyOrganization(await organization.moveConversations(ids, group === 'none' ? null : group));
    if (disposed) return;
    (state.query.trim() ? searchCollapsed : state.collapsed).delete(group); state.selected.clear(); announce(`已将 ${ids.length} 条对话移至“${groupName(group)}”`); remember();
  }); }
  async function saveGroupOrder(change: () => Promise<ConversationOrganization>, restoreKey?: FocusKey | null) {
    await run(async () => {
      const snapshot = await change();
      if (disposed) return;
      applyOrganization(snapshot);
      announce('分组顺序已保存');
    });
    if (!disposed && drawer.classList.contains('open') && doc.activeElement === doc.body) {
      restoreFocus(restoreKey)?.scrollIntoView({ block: 'nearest' });
    }
  }
  function requestDelete(kind: DeleteRequest["kind"], target: string | string[]) {
    if (blocked()) return;
    const ids = kind === 'group' ? [] : [...target as string[]];
    if (ids.length > 200) { closeMenu(); announce('每次最多删除 200 条对话，请减少选择后重试。'); render(); return; }
    if (kind !== 'group' && !ids.length) return;
    const reason = deletionBlocked(ids);
    if (reason) { closeMenu(); announce(reason); render(); return; }
    const projected = projection(), visibleIds = new Set(projected.visible.map(entry => entry.id));
    pendingDelete = { kind, id: kind === 'group' ? target : null, ids } as DeleteRequest;
    closeMenu();
    const entries = projected.all.filter(entry => ids.includes(entry.id)), hidden = ids.filter(id => !visibleIds.has(id)).length;
    dialog.innerHTML = `<h2 id="history-action-title">${kind === 'group' ? `删除分组“${escape(groupName(target as string))}”？` : `删除 ${ids.length} 条对话？`}</h2><p id="history-action-description">${kind === 'group' ? `组内 ${projected.all.filter(entry => entry.group === target).length} 条对话会移至“未分组”，内容保留。` : '删除后可撤销。恢复记录保存在当前浏览器中。'}</p>${entries.length ? `<ul>${entries.slice(0, 3).map(entry => `<li>${escape(entry.title)}</li>`).join('')}${entries.length > 3 ? `<li>以及另外 ${entries.length - 3} 条</li>` : ''}</ul>` : ''}${hidden ? `<p>包含 ${hidden} 条当前未显示的对话。</p>` : ''}<div class="ho-dialog-actions"><button type="button" data-cancel-delete class="button button-secondary">取消</button><button type="button" data-confirm-delete class="button button-danger">${kind === 'group' ? '删除分组' : `删除 ${ids.length} 条`}</button></div>`;
    dialog.showModal(); dialog.querySelector<HTMLButtonElement>('[data-cancel-delete]')!.focus();
  }
  function confirmDelete() {
    if (!pendingDelete) return;
    const target = pendingDelete;
    return run(async () => {
      dialog.querySelectorAll('button').forEach(button => { button.disabled = true; });
      dialog.querySelector('[data-confirm-delete]')!.textContent = '正在删除…';
      try {
        if (target.kind === 'group') { applyOrganization(await organization.deleteGroup(target.id)); announce('分组已删除，对话已移至未分组'); state.collapsed.delete('none'); remember(); }
        else {
          const reason = deletionBlocked(target.ids); if (reason) throw new Error(reason);
          const result = await onDelete(target.ids);
          if (disposed) return;
          const removed = [...result.deletedIds, ...result.pendingIds]; removed.forEach(id => state.selected.delete(id));
          announce(`已删除 ${result.deletedIds.length} 条${result.pendingIds.length ? `，${result.pendingIds.length} 条文件删除待核验` : ''}${result.failed.length ? `；${result.failed.length} 条失败：${result.failed[0]!.message}` : ''}`, removed.length ? result.token : null);
          await onRefresh();
        }
      } finally { if (!disposed) { pendingDelete = null; dialog.close(); } }
    });
  }
  function contextFor(row: HTMLElement, point?: HistoryDragPoint) {
    if (state.multi) {
      if (row.dataset.contextKind === 'chat') state.selected.add(row.dataset.contextId!);
      else projection().filtered.filter(entry => entry.group === row.dataset.contextId).forEach(entry => state.selected.add(entry.id));
      render(); if (state.selected.size) showMenu('selection', null, drawer, point);
    } else showMenu(row.dataset.contextKind as MenuKind, row.dataset.contextId!, row, point);
  }
  function restoreDeleted() {
    const token = feedbackState.snapshot().undoToken;
    if (!token) return;
    return run(async () => {
      const result = await onRestore(token);
      if (disposed) return;
      const pending = Boolean(result.failed.length || result.pendingIds?.length);
      const syncing = result.conversations?.filter(entry => entry.syncStatus === 'pending').length || 0;
      feedbackState.resolveUndo(token, { pending });
      announce(`已恢复 ${result.restoredIds.length} 条${syncing ? `，${syncing} 条待同步到文件夹` : ''}${result.pendingIds?.length ? `；${result.pendingIds.length} 条恢复仍待核验，请稍后重试` : ''}${result.failed.length ? `；${result.failed.length} 条失败：${result.failed[0]!.message}` : ''}`, pending ? token : null);
      await onRefresh();
    });
  }
  function selectGroup(id: string) {
    clearQuery();
    state.view = 'groups';
    state.collapsed.delete(id);
    selectMany(projection().all.filter(entry => entry.group === id).map(entry => entry.id));
    const group = [...list.querySelectorAll<HTMLElement>('[data-group-id]')].find(node => node.dataset.groupId === id);
    group?.querySelector<HTMLElement>('[data-collapse]')?.focus({ preventScroll: true });
    group?.scrollIntoView({ block: 'nearest' });
  }
  function openChat(id: string) {
    if (blocked()) return;
    opening = id;
    void run(async () => {
      try { await onOpen(id); }
      finally { if (!disposed && opening === id) opening = null; }
    });
  }
  drawer.addEventListener('click', event => {
    const button = (event.target as Element).closest('button');
    if (!button || button.disabled || !drawer.contains(button)) return;
    if (button.hasAttribute('data-dismiss-feedback')) { dismissFeedback(); return; }
    if (button.hasAttribute('data-save-name')) { void saveName(); return; }
    if (button.hasAttribute('data-cancel-name')) { cancelName(); return; }
    if (button.id === 'close-history' || button.id === 'open-settings') return;
    if (button.hasAttribute('data-retry-history')) { void run(onRefresh, { allowUninitialized: true }); return; }
    if (blocked() || state.form) return;
    if (button.hasAttribute('data-set-view')) {
      const view = button.dataset.setView;
      if ((view === 'all' || view === 'groups') && view !== state.view) {
        state.view = view;
        state.menu = null;
        savedTop = 0;
        render();
        remember();
      }
      return;
    }
    if (button.id === 'history-manage') { showMenu('global', null, button); return; }
    if (button.id === 'history-new-chat') { void run(() => onNew(null)); return; }
    if (button.id === 'history-selection-done') { exitSelection(); return; }
    if (button.id === 'history-select-visible') { state.selected = toggleHistorySelection(state.selected, projection().visible.map(entry => entry.id)); render(); return; }
    if (button.hasAttribute('data-menu-kind')) { showMenu(button.dataset.menuKind as MenuKind, button.dataset.menuId!, button); return; }
    if (button.hasAttribute('data-action')) {
      const menu = state.menu; if (!menu) return;
      const action = button.dataset.action;
      if (action === 'back-menu' || action === 'move-menu') { menu.page = action === 'move-menu' ? 'move' : 'main'; renderOverlay(); overlay!.querySelector('button')?.focus(); }
      if (action === 'pin' && menu.kind === 'chat' && menu.id) {
        const id = menu.id, pinned = !state.organization?.pinned?.includes(id);
        void run(async () => {
          applyOrganization(await organization.setPinned(id, pinned));
          announce(pinned ? '对话已置顶' : '已取消置顶');
        });
      }
      if (action === 'rename') beginName(menu.kind as HistoryDragKind, menu.id);
      if (action === 'new-group') beginName('group');
      if (action === 'github') { closeMenu(true); win.open('https://github.com/persomLing/unk-ai', '_blank', 'noopener,noreferrer'); }
      if (action === 'organize') selectGroup('none');
      if (action === 'new-in-group') void run(() => onNew(menu.id === 'none' ? null : menu.id));
      if (action === 'select-many') selectMany(menu.kind === 'chat' ? [menu.id!] : []);
      if (action === 'undo-last-delete') void restoreDeleted();
      if (action === 'select-group') selectGroup(menu.id!);
      if (menu.kind === 'group' && (action === 'move-group-up' || action === 'move-group-down')) {
        void saveGroupOrder(() => organization.moveGroup(menu.id!, action === 'move-group-up' ? 'up' : 'down'), menu.focusKey);
      }
      if (action === 'delete-group') requestDelete('group', menu.id!);
      if (action === 'delete-chats') requestDelete('chats', menu.kind === 'chat' ? [menu!.id!] : [...state.selected]);
      return;
    }
    if (button.hasAttribute('data-move-to')) { const menu = state.menu; void move(menu!.kind === 'chat' ? [menu!.id!] : [...state.selected], button.dataset.moveTo!); return; }
    if (state.menu) { closeMenu(); return; }
    if (button.hasAttribute('data-new-in-group')) { void run(() => onNew(button.dataset.newInGroup === 'none' ? null : button.dataset.newInGroup!)); return; }
    if (button.hasAttribute('data-recent-chat')) { openChat(button.dataset.recentChat!); return; }
    if (button.hasAttribute('data-collapse-bookmarks')) {
      if (state.query.trim()) searchBookmarksOpen = !searchBookmarksOpen;
      else state.bookmarksOpen = !state.bookmarksOpen;
      render();
      return;
    }
    if (button.hasAttribute('data-history-hit')) {
      const hit = hits[Number(button.dataset.historyHit)];
      if (hit && !blocked()) void onLocateMessage?.(hit.conversationId, hit.messageId);
      return;
    }
    if (button.hasAttribute('data-open-bookmark')) {
      const key = button.dataset.openBookmark!;
      const item = state.bookmarks.find(entry => entry.key === key);
      if (item) void onOpenBookmark?.(item);
      return;
    }
    if (button.hasAttribute('data-remove-bookmark')) {
      const key = button.dataset.removeBookmark!;
      const item = state.bookmarks.find(entry => entry.key === key);
      if (item && onRemoveBookmark) void run(() => onRemoveBookmark(item));
      return;
    }
    if (button.hasAttribute('data-collapse')) {
      const id = button.dataset.collapse!;
      const collapsed = state.query.trim() ? searchCollapsed : state.collapsed;
      collapsed.has(id) ? collapsed.delete(id) : collapsed.add(id);
      if (!state.query.trim()) remember();
      if (event.detail === 2 && id !== 'none' && !state.multi && (event.target as Element).closest('.ho-group-name')) beginName('group', id);
      else render();
      return;
    }
    if (button.hasAttribute('data-open-chat')) { const id = button.dataset.openChat!; if (state.multi) { state.selected.has(id) ? state.selected.delete(id) : state.selected.add(id); render(); } else openChat(id); return; }
    if (button.hasAttribute('data-batch-move')) { showMenu('selection', null, button); state.menu!.page = 'move'; renderOverlay(); overlay!.querySelector('button')?.focus(); return; }
    if (button.hasAttribute('data-batch-delete')) { requestDelete('chats', [...state.selected]); return; }
    if (button.hasAttribute('data-undo')) void restoreDeleted();
  }, { signal });
  feedback.addEventListener('pointerenter', event => { if (event.pointerType !== 'touch') feedbackState.pause('hover'); }, { signal });
  feedback.addEventListener('pointerleave', () => feedbackState.pause('hover', false), { signal });
  feedback.addEventListener('focusin', () => feedbackState.pause('focus'), { signal });
  feedback.addEventListener('focusout', () => { queueMicrotask(() => {
    if (!disposed) feedbackState.pause('focus', feedback.contains(doc.activeElement));
  }); }, { signal });
  drawer.addEventListener('contextmenu', event => {
    if ((event.target as Element).closest('input,textarea,[contenteditable]')) return;
    const row = (event.target as Element).closest<HTMLElement>('[data-context-kind]'); if (!row) return;
    event.preventDefault(); contextFor(row, { x: event.clientX, y: event.clientY });
  }, { signal });
  drawer.addEventListener('input', event => { if ((event.target as Element).matches('[data-name-input]') && state.form) state.form.value = (event.target as HTMLInputElement).value; }, { signal });
  drawer.addEventListener('change', event => {
    if (state.working || state.form) return;
    const node = event.target as HTMLInputElement;
    if (node.hasAttribute('data-select-chat')) { node.checked ? state.selected.add(node.dataset.selectChat!) : state.selected.delete(node.dataset.selectChat!); render(); }
    if (node.hasAttribute('data-select-group')) { const id = node.dataset.selectGroup!; projection().filtered.filter(entry => entry.group === id).forEach(entry => node.checked ? state.selected.add(entry.id) : state.selected.delete(entry.id)); (state.query.trim() ? searchCollapsed : state.collapsed).delete(id); render(); }
  }, { signal });
  drawer.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229) return;
    const target = event.target as HTMLElement;
    if (event.key === 'Escape' && (state.drag || state.working)) {
      event.preventDefault(); event.stopPropagation();
      if (state.drag) pressDrag.cancel();
      return;
    }
    if (!state.menu && !state.form && !state.drag && !state.working && !event.ctrlKey && !event.altKey && !event.metaKey) {
      if (event.key === '/' && !target.matches('input,textarea,[contenteditable]')) {
        event.preventDefault(); input.focus(); input.select(); return;
      }
      if (event.key === 'Escape' && state.query) {
        event.preventDefault(); event.stopPropagation();
        clearQuery(); render(); input.focus(); return;
      }
      if (target.hasAttribute('data-set-view') && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
        event.preventDefault();
        const view = event.key === 'ArrowLeft' ? 'groups' : 'all';
        const next = selectView.querySelector<HTMLButtonElement>('[data-set-view="' + view + '"]');
        next?.focus(); next?.click(); return;
      }
      if (event.key === 'F2' && !state.multi) {
        const row = target.closest<HTMLElement>('[data-context-kind]');
        const id = row?.dataset.contextId;
        if (id && id !== 'none') {
          event.preventDefault();
          beginName(row?.dataset.contextKind === 'group' ? 'group' : 'chat', id); return;
        }
      }
      if (!state.multi && (target === input || target.matches('.ho-open')) &&
          (event.key === 'ArrowDown' || event.key === 'ArrowUp' || (target === input && event.key === 'Enter'))) {
        const rows = [...list.querySelectorAll<HTMLButtonElement>('.ho-open:not(:disabled)')];
        if (!rows.length) return;
        event.preventDefault();
        if (event.key === 'Enter') { rows[0]?.click(); return; }
        const index = target === input ? (event.key === 'ArrowDown' ? -1 : rows.length) : rows.indexOf(target as HTMLButtonElement);
        const next = rows[index + (event.key === 'ArrowDown' ? 1 : -1)];
        if (next) { next.focus({ preventScroll: true }); next.scrollIntoView({ block: 'nearest' }); }
        else input.focus();
        return;
      }
    }
    if (event.key === 'Escape' && (state.menu || state.form || state.multi)) {
      event.preventDefault(); event.stopPropagation();
      if (state.menu) closeMenu(true); else if (state.form) { cancelName(); } else exitSelection(); return;
    }
    if (event.key === 'Enter' && (event.target as Element).matches('[data-name-input]')) { event.preventDefault(); void saveName(); return; }
    if (state.menu && ['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
      event.preventDefault(); const nodes = [...overlay!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')], i = nodes.indexOf(doc.activeElement as HTMLButtonElement);
      nodes[event.key === 'Home' ? 0 : event.key === 'End' ? nodes.length - 1 : (i + (event.key === 'ArrowDown' ? 1 : -1) + nodes.length) % nodes.length]?.focus();
    }
    if (state.menu && event.key === 'Tab') closeMenu(true);
    if ((event.shiftKey && event.key === 'F10') || event.key === 'ContextMenu') {
      if ((event.target as Element).closest('input,textarea,[contenteditable]')) return;
      const row = (event.target as Element).closest<HTMLElement>('[data-context-kind]'); if (row) { event.preventDefault(); contextFor(row); }
    }
  }, { signal });
  dialog.addEventListener('click', event => {
    if (state.working) return;
    if ((event.target as Element).closest('[data-confirm-delete]')) void confirmDelete();
    else if (event.target === dialog || (event.target as Element).closest('[data-cancel-delete]')) { pendingDelete = null; dialog.close(); }
  }, { signal });
  dialog.addEventListener('cancel', event => { if (state.working) event.preventDefault(); else pendingDelete = null; }, { signal });
  dialog.addEventListener('keydown', event => { if (event.key === 'Escape') event.stopPropagation(); }, { signal });
  doc.addEventListener('pointerdown', event => {
    if (state.menu && !(event.target as Element | null)?.closest?.('.ho-menu,[data-menu-kind],#history-manage,#history-view')) closeMenu();
    if (state.form && !state.working && !(event.target as Element | null)?.closest?.('.ho-inline')) cancelName();
  }, { signal, capture: true });
  list.addEventListener('scroll', () => { if (state.menu) closeMenu(); }, { signal });
  win.addEventListener('resize', () => { if (state.menu) renderOverlay(); }, { signal });

  function groupDrop(point: HistoryDragPoint, target: HTMLElement | null | undefined): GroupDrop | null {
    if (!canReorder() || !target || !list.contains(target)) return null;
    const groups = state.organization!.groups;
    const index = groups.findIndex(group => group.id === state.drag!.id);
    const destination = groups.findIndex(group => group.id === target.dataset.dropGroup);
    if (index < 0 || destination < 0 || destination === index) return null;
    const header = target.firstElementChild!.getBoundingClientRect();
    const side = point.y < header.top + header.height / 2 ? 'before' : 'after';
    if ((destination === index + 1 && side === 'before') || (destination === index - 1 && side === 'after')) return null;
    return { id: target.dataset.dropGroup!, side };
  }

  function updateDrag(point: HistoryDragPoint): void {
    if (!state.drag || disposed) return;
    dragPoint = point;
    const bounds = drawer.getBoundingClientRect(), ghost = overlay?.querySelector<HTMLElement>('.ho-ghost');
    const targetNode = doc.elementFromPoint(point.x, point.y)?.closest<HTMLElement>('[data-drop-group]');
    const target = targetNode && drawer.contains(targetNode) ? targetNode.dataset.dropGroup! : null;
    let hint;
    if (state.drag.kind === 'group') {
      const origin = state.drag.origin;
      if (origin && Math.hypot(point.x - origin.x, point.y - origin.y) > 6) state.drag.origin = null;
      const drop = state.drag.origin ? null : groupDrop(point, targetNode);
      state.drag.target = drop;
      drawer.querySelectorAll<HTMLElement>('[data-group-id]').forEach(node => {
        node.classList.toggle('is-drop-before', node.dataset.groupId === drop?.id && drop!.side === 'before');
        node.classList.toggle('is-drop-after', node.dataset.groupId === drop?.id && drop!.side === 'after');
      });
      hint = drop ? `放在“${groupName(drop.id)}”${drop.side === 'before' ? '之前' : '之后'}` : '拖到另一分组，Esc 取消';
    } else {
      if (state.drag.target !== target) {
        clearTimeout(expandTimer!); state.drag.target = target;
        if (target && state.view === 'groups' && (state.query.trim() ? searchCollapsed : state.collapsed).has(target)) expandTimer = setTimeout(() => {
          if (!state.drag || state.drag.target !== target) return;
          (state.query.trim() ? searchCollapsed : state.collapsed).delete(target); render(); updateDrag(dragPoint!);
        }, 600);
      }
      drawer.querySelectorAll<HTMLElement>('[data-drop-group]').forEach(node => node.classList.toggle('is-drop', node.dataset.dropGroup === target));
      hint = target ? `松开移至“${groupName(target as string)}”` : '拖到分组，Esc 取消';
    }
    if (ghost) {
      const box = ghost.getBoundingClientRect();
      const x = Math.max(8, Math.min(point.x - bounds.left + 12, bounds.width - box.width - 8));
      const y = Math.max(8, Math.min(point.y - bounds.top + 17, bounds.height - box.height - 8));
      ghost.style.transform = `translate(${x}px, ${y}px)`;
      const caption = ghost.querySelector('small')!;
      if (caption.textContent !== hint) caption.textContent = hint;
    }
  }
  function autoScroll() {
    if (!state.drag || disposed) return;
    const bounds = list.getBoundingClientRect(), point = dragPoint;
    if (point && !state.drag.origin && state.view === 'groups' && point.x >= bounds.left && point.x <= bounds.right) {
      const delta = point.y < bounds.top + 30 ? -9 : point.y > bounds.bottom - 30 ? 9 : 0;
      if (delta) { list.scrollTop += delta; updateDrag(point); }
    }
    scrollFrame = win.requestAnimationFrame(autoScroll);
  }
  function clearDrag() {
    drawer.querySelectorAll('.is-drop, .is-drag-source, .is-drop-before, .is-drop-after').forEach(node =>
      node.classList.remove('is-drop', 'is-drag-source', 'is-drop-before', 'is-drop-after'));
    clearTimeout(expandTimer!); win.cancelAnimationFrame(scrollFrame!); scrollFrame = null; state.drag = null; dragPoint = null;
  }
  const pressDrag = installPressDrag(drawer, {
    canStart: kind => !blocked() && !state.form && !state.menu && !dialog.open && drawer.classList.contains('open') && (kind === 'chat' || canReorder()),
    start: ({ kind, id }, point) => {
      state.drag = { kind, id, target: null, ...(kind === 'group' ? { origin: point }
        : { ids: state.multi && state.selected.has(id) ? [...state.selected] : [id] }) } as Drag;
      if (kind === 'group') {
        list.querySelector(`[data-group-id="${CSS.escape(id)}"]`)?.classList.add('is-drag-source');
        renderOverlay();
      } else render();
      updateDrag(point);
      autoScroll();
    },
    move: updateDrag,
    finish: point => {
      updateDrag(point);
      const drag = state.drag;
      clearDrag();
      if (!drag?.target) { render(); return; }
      if (drag.kind === 'group') {
        const { id, target } = drag;
        void saveGroupOrder(() => organization.reorderGroup(id, target.id, target.side), ['data-collapse', id]);
      } else void move(drag.ids, drag.target);
    },
    cancel: () => { clearDrag(); render(); },
  });
  const unsubscribe = organization.subscribe(applyOrganization);
  return Object.freeze({
    update({ entries, activeId, query = '', snapshot }: HistoryProjectionInput) {
      if (disposed) return;
      if (storage && state.entries !== entries) {
        const pending = entries.filter(entry => entry.syncStatus === 'pending').length;
        storage.toggleAttribute('data-pending', pending > 0);
        storage.textContent = pending ? `${pending} 条待同步` : '本地保存';
      }
      const refresh = state.query !== query || state.entries !== entries || state.activeId !== activeId;
      state.entries = entries; state.activeId = activeId; changeQuery(query);
      if (refresh) startSearch();
      if (snapshot) { state.loadError = ''; applyOrganization(snapshot, true); } else render();
    },
    setBookmarks(items: BookmarkedMessage[]) { if (disposed) return; state.bookmarks = items; render(); },
    setLoadError(error: ErrorNotice) { if (!disposed) { state.loadError = error.message || '读取历史失败，请重试。'; render(); } },
    setBusy(value: boolean) { if (!disposed && state.busy !== Boolean(value)) { state.busy = Boolean(value); if (value) pressDrag.cancel(); render(); } },
    setOpen(open: boolean) {
      if (disposed || (open && isOpen)) return;
      isOpen = open;
      startSearch();
      if (state.query) render();
      if (!open) { pressDrag.cancel(); closeMenu(); cancelName(); feedbackState.dismiss(); feedbackState.pause('hover', false); feedbackState.pause('focus', false); }
    },
    restoreUndo(deletion?: { token?: string } | null) { if (!disposed && deletion?.token && !feedbackState.snapshot().undoToken) feedbackState.rememberUndo(deletion.token); },
    dispose() { if (disposed) return; disposed = true; resetSearch(); controller.abort(); feedbackState.dispose(); pressDrag.dispose(); clearDrag(); unsubscribe(); overlay?.remove(); dialog.remove(); },
  });
}
