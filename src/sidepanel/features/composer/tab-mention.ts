export interface TabMention { start: number; end: number; query: string }
type MentionTab = { title?: string; url?: string; active?: boolean };

interface MentionPaletteOptions<T extends MentionTab> {
  input: HTMLInputElement | HTMLTextAreaElement;
  container: HTMLElement;
  loadTabs: () => Promise<T[] | null | undefined>;
  onSelect: (tab: T, mention: TabMention) => void;
  canOpen?: () => boolean;
  cacheTtlMs?: number;
}

import { icon } from '../../icons.ts';

const MENTION_TRIGGER_RE = /(?:^|[\s([{"'「【（，。！？；：])@([^\s@]*)$/;

/**
 * Parse an inline `@query` tab-mention token immediately before the caret.
 * Returns null when not at a mention boundary (e.g. inside an email address).
 */
export function parseTabMentionQuery(value: unknown, selectionStart?: number | null): TabMention | null {
  const text = String(value || '');
  const caret = Number.isInteger(selectionStart)
    ? Math.max(0, Math.min(selectionStart!, text.length))
    : text.length;
  const before = text.slice(0, caret);
  const match = before.match(MENTION_TRIGGER_RE);
  if (!match) return null;
  const rawQuery = match[1] || '';
  return {
    start: caret - rawQuery.length - 1,
    end: caret,
    query: rawQuery.toLowerCase(),
  };
}

/** Filter readable tabs by title, full URL, or scheme-less URL. */
export function filterMentionTabs<T extends MentionTab>(tabs: T[] | null | undefined, query: unknown): T[] {
  const list = Array.isArray(tabs) ? tabs : [];
  const q = String(query || '').trim().toLowerCase();
  if (!q) return list;
  return list.filter(tab => {
    const title = String(tab?.title || '').toLowerCase();
    const url = String(tab?.url || '').toLowerCase();
    const compactUrl = url.replace(/^https?:\/\//i, '');
    return title.includes(q) || url.includes(q) || compactUrl.includes(q);
  });
}

/** Replace the matched `@query` span in draft text and return the updated draft and caret offset. */
export function replaceTabMentionToken(value: unknown, mention: Pick<TabMention, 'start' | 'end'> | null | undefined, replacement: unknown = ''): { value: string; caret: number } {
  const text = String(value || '');
  if (!mention || !Number.isInteger(mention.start) || !Number.isInteger(mention.end)) {
    return { value: text, caret: text.length };
  }
  const start = Math.max(0, Math.min(mention.start, text.length));
  const end = Math.max(start, Math.min(mention.end, text.length));
  const inserted = String(replacement ?? '');
  return {
    value: text.slice(0, start) + inserted + text.slice(end),
    caret: start + inserted.length,
  };
}

function compactTabUrl(url: unknown): string {
  return String(url || '').replace(/^https?:\/\//i, '').replace(/\/$/, '');
}

/** Keyboard-navigable `@` tab-mention popover anchored to the composer. */
export function createTabMentionPalette<T extends MentionTab>({
  input,
  container,
  loadTabs,
  onSelect,
  canOpen = () => true,
  cacheTtlMs = 3000,
}: MentionPaletteOptions<T>) {
  const document = input.ownerDocument;
  const menu = document.createElement('div');
  menu.className = 'tab-mention-menu ui-popover';
  menu.setAttribute('role', 'listbox');
  menu.setAttribute('aria-label', '引用标签页');
  menu.hidden = true;
  container.append(menu);

  let visible = false;
  let loading = false;
  let loadError = '';
  let items: T[] = [];
  let cachedTabs: T[] = [];
  let lastLoadedAt = 0;
  let activeIndex = 0;
  let currentMention: TabMention | null = null;
  let openToken = 0;
  let disposed = false;

  function close() {
    openToken += 1;
    loading = false;
    loadError = '';
    currentMention = null;
    if (!visible && menu.hidden) {
      cachedTabs = [];
      lastLoadedAt = 0;
      return;
    }
    visible = false;
    items = [];
    activeIndex = 0;
    cachedTabs = [];
    lastLoadedAt = 0;
    menu.hidden = true;
    menu.replaceChildren();
  }

  function render() {
    if (disposed || !currentMention) {
      close();
      return;
    }
    menu.replaceChildren();

    const heading = document.createElement('div');
    heading.className = 'tab-mention-heading';
    heading.textContent = '引用标签页（仅本轮） · ↑↓ 选择 · Enter 确认';
    menu.append(heading);

    if (loading) {
      const stateEl = document.createElement('div');
      stateEl.className = 'tab-mention-empty';
      stateEl.textContent = '正在读取当前窗口标签页…';
      menu.append(stateEl);
      visible = true;
      menu.hidden = false;
      return;
    }

    if (loadError) {
      const stateEl = document.createElement('div');
      stateEl.className = 'tab-mention-empty is-error';
      stateEl.textContent = loadError;
      menu.append(stateEl);
      visible = true;
      menu.hidden = false;
      return;
    }

    if (!items.length) {
      const stateEl = document.createElement('div');
      stateEl.className = 'tab-mention-empty';
      stateEl.textContent = cachedTabs.length
        ? '没有匹配的标签页（仅支持 http/https 网页）'
        : '当前窗口暂无可引用的网页标签';
      menu.append(stateEl);
      visible = true;
      menu.hidden = false;
      return;
    }

    items.forEach((tab, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'tab-mention-item';
      button.setAttribute('role', 'option');
      button.setAttribute('aria-selected', String(index === activeIndex));
      button.dataset.mentionIndex = String(index);

      const iconWrap = document.createElement('span');
      iconWrap.className = 'tab-mention-icon';
      iconWrap.innerHTML = icon('globe');

      const copy = document.createElement('span');
      copy.className = 'tab-mention-copy';
      const title = document.createElement('span');
      title.className = 'tab-mention-title';
      title.textContent = String(tab.title || tab.url || '未命名标签页');
      const url = document.createElement('span');
      url.className = 'tab-mention-url';
      url.textContent = compactTabUrl(tab.url);
      copy.append(title, url);

      button.append(iconWrap, copy);
      if (tab.active) {
        const badge = document.createElement('span');
        badge.className = 'tab-mention-badge';
        badge.textContent = '当前页';
        button.append(badge);
      }
      menu.append(button);
    });

    visible = true;
    menu.hidden = false;
  }

  function updateActive(nextIndex: number): void {
    if (!items.length) return;
    activeIndex = (nextIndex + items.length) % items.length;
    for (const option of menu.querySelectorAll<HTMLButtonElement>('.tab-mention-item')) {
      const isSelected = Number(option.dataset.mentionIndex) === activeIndex;
      option.setAttribute('aria-selected', String(isSelected));
      if (isSelected) option.scrollIntoView?.({ block: 'nearest' });
    }
  }

  function select(tab: T | undefined): void {
    if (!tab || !currentMention) return;
    const mention = currentMention;
    close();
    onSelect(tab, mention);
  }

  async function ensureTabsLoaded(token: number): Promise<void> {
    loading = true;
    loadError = '';
    render();
    try {
      const loaded = await loadTabs();
      if (disposed || token !== openToken) return;
      const latest = parseTabMentionQuery(input.value, input.selectionStart);
      if (!latest || !canOpen()) {
        close();
        return;
      }
      currentMention = latest;
      cachedTabs = Array.isArray(loaded) ? loaded : [];
      lastLoadedAt = Date.now();
      loading = false;
      items = filterMentionTabs(cachedTabs, latest.query);
      activeIndex = 0;
      render();
    } catch (error) {
      if (disposed || token !== openToken) return;
      loading = false;
      lastLoadedAt = 0;
      loadError = (error as Error | null | undefined)?.message || '读取标签页列表失败';
      items = [];
      render();
    }
  }

  function sync() {
    if (disposed) return;
    const mention = parseTabMentionQuery(input.value, input.selectionStart);
    if (!mention || !canOpen()) {
      close();
      return;
    }
    currentMention = mention;
    const cacheValid = lastLoadedAt > 0 && (Date.now() - lastLoadedAt) < cacheTtlMs;
    if (!cacheValid) {
      if (!loading) {
        const token = ++openToken;
        void ensureTabsLoaded(token);
      }
      return;
    }
    loading = false;
    loadError = '';
    items = filterMentionTabs(cachedTabs, mention.query);
    activeIndex = items.length ? Math.min(activeIndex, items.length - 1) : 0;
    render();
  }

  function handleKeydown(event: KeyboardEvent): boolean {
    if (!visible) return false;
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
      return true;
    }
    if (!items.length) return false;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      updateActive(activeIndex + 1);
      return true;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      updateActive(activeIndex - 1);
      return true;
    }
    if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      select(items[activeIndex]);
      return true;
    }
    return false;
  }

  const onMenuPointerDown = (event: PointerEvent) => {
    const button = (event.target as Element).closest<HTMLButtonElement>('.tab-mention-item');
    if (!button) return;
    event.preventDefault();
    const index = Number(button.dataset.mentionIndex);
    select(items[index]);
  };
  const onMenuPointerOver = (event: PointerEvent) => {
    const button = (event.target as Element).closest<HTMLButtonElement>('.tab-mention-item');
    if (!button) return;
    const index = Number(button.dataset.mentionIndex);
    if (Number.isInteger(index) && index !== activeIndex) updateActive(index);
  };
  const onDocPointerDown = (event: PointerEvent) => {
    if (!visible) return;
    if (!menu.contains(event.target as Node | null) && event.target !== input) close();
  };

  menu.addEventListener('pointerdown', onMenuPointerDown);
  menu.addEventListener('pointerover', onMenuPointerOver);
  input.addEventListener('input', sync);
  document.addEventListener('pointerdown', onDocPointerDown);

  return {
    sync,
    close,
    handleKeydown,
    isOpen: () => visible,
    dispose() {
      disposed = true;
      close();
      menu.removeEventListener('pointerdown', onMenuPointerDown);
      menu.removeEventListener('pointerover', onMenuPointerOver);
      input.removeEventListener('input', sync);
      document.removeEventListener('pointerdown', onDocPointerDown);
      menu.remove();
    },
  };
}
