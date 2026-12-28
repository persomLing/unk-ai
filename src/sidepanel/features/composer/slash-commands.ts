export interface SlashCommand {
  id?: string;
  command: string;
  label?: string;
  description?: string;
  group?: string;
  icon?: string;
  keywords?: readonly string[];
  disabled?: boolean;
  example?: string;
  tip?: string;
  getChildren?: () => SlashCommand[];
  emptyText?: string;
}

interface SlashPaletteOptions<T extends SlashCommand> {
  input: HTMLInputElement | HTMLTextAreaElement;
  container: HTMLElement;
  getCommands: () => T[] | null | undefined;
  onExecute: (command: T) => void;
}

import { icon } from '../../icons.ts';

/** Parse a leading single-line `/query` from composer text. Returns null when not in slash mode. */
export function parseSlashQuery(value: unknown): string | null {
  const text = String(value || '');
  if (!text.startsWith('/') || text.includes('\n') || text.includes(' ')) return null;
  return text.slice(1).trim().toLowerCase();
}

export function filterSlashCommands<T extends SlashCommand>(commands: T[], query: unknown): T[] {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return commands;
  return commands.filter(item => {
    const haystack = [item.command, item.label, item.description, ...(item.keywords || [])]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return haystack.includes(q);
  });
}

/** Keyboard-navigable slash command palette anchored to the composer. */
export function createSlashCommandPalette<T extends SlashCommand>({ input, container, getCommands, onExecute }: SlashPaletteOptions<T>) {
  const document = input.ownerDocument;
  const menu = document.createElement('div');
  menu.className = 'slash-command-menu ui-popover';
  menu.setAttribute('role', 'listbox');
  menu.setAttribute('aria-label', '快捷指令');
  menu.hidden = true;
  container.append(menu);

  let visible = false;
  let items: T[] = [];
  let activeIndex = 0;
  let disposed = false;
  let expandedParent: T | null = null;
  let expandedParentKey = '';

  function itemKey(item: T | null | undefined): string {
    if (!item) return '';
    return item.id || item.command;
  }

  function close() {
    if (!visible && menu.hidden && !expandedParent) return;
    visible = false;
    items = [];
    activeIndex = 0;
    expandedParent = null;
    expandedParentKey = '';
    delete menu.dataset.submenu;
    menu.hidden = true;
    menu.replaceChildren();
  }

  function render() {
    menu.replaceChildren();
    if (!items.length && !expandedParent) {
      close();
      return;
    }
    if (expandedParent) {
      menu.dataset.submenu = itemKey(expandedParent);
      const subhead = document.createElement('div');
      subhead.className = 'slash-menu-subhead';
      const back = document.createElement('button');
      back.type = 'button';
      back.className = 'slash-menu-back';
      back.dataset.slashBack = 'true';
      back.textContent = '‹ 返回';
      back.setAttribute('aria-label', '返回上一级指令');
      const title = document.createElement('span');
      title.className = 'slash-menu-subhead-title';
      title.textContent = `${expandedParent.label || expandedParent.command} · ↑↓ 选择 · Enter 确认 · Esc 返回`;
      subhead.append(back, title);
      menu.append(subhead);
    } else {
      delete menu.dataset.submenu;
      const heading = document.createElement('div');
      heading.className = 'slash-menu-heading';
      heading.textContent = '快捷指令 · ↑↓ 选择 · Enter 确认';
      menu.append(heading);
    }

    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'slash-menu-empty';
      empty.textContent = expandedParent?.emptyText || '暂无可选项';
      menu.append(empty);
      visible = true;
      menu.hidden = false;
      return;
    }

    const hasGroups = new Set(items.map(item => item.group || '')).size > 1;
    let lastGroup: string | null = null;
    items.forEach((item, index) => {
      const groupName = item.group || '';
      if (hasGroups && groupName && groupName !== lastGroup) {
        lastGroup = groupName;
        const groupLabel = document.createElement('div');
        groupLabel.className = 'slash-menu-group';
        groupLabel.setAttribute('role', 'presentation');
        groupLabel.textContent = groupName;
        menu.append(groupLabel);
      }
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'slash-menu-item';
      button.setAttribute('role', 'option');
      button.setAttribute('aria-selected', String(index === activeIndex));
      button.dataset.slashIndex = String(index);
      if (item.id) button.dataset.slashId = item.id;
      if (item.tip) button.dataset.fundTip = item.tip;
      if (item.example) button.dataset.fundExample = item.example;
      if (item.disabled) button.disabled = true;
      if (!expandedParent && typeof item.getChildren === 'function') {
        button.setAttribute('aria-expanded', 'false');
      }
      button.innerHTML = `<span class="slash-menu-icon">${icon(item.icon || 'sparkles')}</span>
        <span class="slash-menu-cmd"></span>
        <span class="slash-menu-desc"></span>`;
      button.querySelector('.slash-menu-cmd')!.textContent = item.command;
      button.querySelector('.slash-menu-desc')!.textContent = item.description || item.label || '';
      if (!expandedParent && typeof item.getChildren === 'function') {
        const chevron = document.createElement('span');
        chevron.className = 'slash-menu-chevron';
        chevron.setAttribute('aria-hidden', 'true');
        chevron.textContent = '›';
        button.append(chevron);
      }
      menu.append(button);
    });
    visible = true;
    menu.hidden = false;
  }

  function updateActive(nextIndex: number): void {
    if (!items.length) return;
    activeIndex = (nextIndex + items.length) % items.length;
    for (const option of menu.querySelectorAll<HTMLButtonElement>('.slash-menu-item')) {
      const isSelected = Number(option.dataset.slashIndex) === activeIndex;
      option.setAttribute('aria-selected', String(isSelected));
      if (isSelected) option.scrollIntoView?.({ block: 'nearest' });
    }
  }

  function expand(parent: T): void {
    if (parent.disabled || typeof parent.getChildren !== 'function') return;
    expandedParent = parent;
    expandedParentKey = itemKey(parent);
    items = (parent.getChildren() as T[] | undefined) || [];
    activeIndex = 0;
    render();
  }

  function collapse(): void {
    const restoreKey = expandedParentKey;
    expandedParent = null;
    expandedParentKey = '';
    const query = parseSlashQuery(input.value);
    if (query === null) {
      close();
      return;
    }
    const all = getCommands() || [];
    const matched = filterSlashCommands(all, query);
    if (!matched.length) {
      close();
      return;
    }
    items = matched;
    const restored = restoreKey ? items.findIndex(item => itemKey(item) === restoreKey) : -1;
    activeIndex = restored >= 0 ? restored : 0;
    render();
  }

  function execute(item: T | undefined): void {
    if (!item || item.disabled) return;
    if (!expandedParent && typeof item.getChildren === 'function') {
      expand(item);
      return;
    }
    close();
    onExecute(item);
  }

  function sync() {
    if (disposed) return;
    if (input.closest?.('dialog[open]')) { close(); return; }
    expandedParent = null;
    expandedParentKey = '';
    const query = parseSlashQuery(input.value);
    if (query === null) { close(); return; }
    const all = getCommands() || [];
    const matched = filterSlashCommands(all, query);
    if (!matched.length) { close(); return; }
    items = matched;
    activeIndex = Math.min(activeIndex, items.length - 1);
    render();
  }

  function handleKeydown(event: KeyboardEvent): boolean {
    if (!visible || (!items.length && !expandedParent)) return false;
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
    if (event.key === 'ArrowRight' && !expandedParent && typeof items[activeIndex]?.getChildren === 'function' && !items[activeIndex]?.disabled) {
      event.preventDefault();
      expand(items[activeIndex]!);
      return true;
    }
    if (event.key === 'ArrowLeft' && expandedParent) {
      event.preventDefault();
      collapse();
      return true;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      if (expandedParent) collapse();
      else close();
      return true;
    }
    if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      execute(items[activeIndex]);
      return true;
    }
    return false;
  }

  const onMenuPointerDown = (event: PointerEvent) => {
    const target = event.target as Element;
    const back = target.closest<HTMLButtonElement>('[data-slash-back]');
    if (back) {
      event.preventDefault();
      event.stopPropagation();
      collapse();
      return;
    }
    const button = target.closest<HTMLButtonElement>('.slash-menu-item');
    if (!button || button.disabled) return;
    event.preventDefault();
    event.stopPropagation();
    const index = Number(button.dataset.slashIndex);
    execute(items[index]);
  };
  const onMenuPointerOver = (event: PointerEvent) => {
    const button = (event.target as Element).closest<HTMLButtonElement>('.slash-menu-item');
    if (!button || button.disabled) return;
    const index = Number(button.dataset.slashIndex);
    if (Number.isInteger(index) && index !== activeIndex) updateActive(index);
  };
  const onDocPointerDown = (event: PointerEvent) => {
    if (!visible) return;
    if (event.composedPath?.().includes(menu)) return;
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
