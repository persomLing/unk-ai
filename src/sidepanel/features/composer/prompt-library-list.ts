import { icon } from '../../icons.ts';
import type { Entry } from '../../../utils/prompt-library.ts';

interface LibraryItem {
  id: string;
  title: string;
  detail: string;
  search: string;
  badge: string;
}

export function libraryItems(prompts: Entry[]): LibraryItem[] {
  const names = new Set(prompts.filter(p => p.topic).map(p => p.title));
  return prompts.map(p => ({
    id: p.id,
    title: p.title,
    detail: p.subtitle || p.text.slice(0, 100).replace(/\s+/g, ' '),
    search: [p.title, p.subtitle, p.text].join(' ').toLocaleLowerCase(),
    badge: p.home ? '首页' : (!p.topic && names.has(p.title) ? '模板' : ''),
  }));
}

export function createLibraryList(root: HTMLElement, pick: (id: string, insert: boolean) => void, quick: boolean) {
  const search = root.querySelector<HTMLInputElement>('#pl-find')!;
  const list = root.querySelector<HTMLElement>('#template-select')!;
  let items: LibraryItem[] = [];
  let selected = '';

  function highlight(id: string) {
    selected = id;
    list.querySelectorAll<HTMLButtonElement>('[data-entry]').forEach(button => {
      button.setAttribute('aria-pressed', String(button.dataset.entry === id));
    });
  }

  function render() {
    const term = search.value.trim().toLocaleLowerCase();
    const results = items.filter(item => item.search.includes(term));
    const fragment = document.createDocumentFragment();
    for (const item of results) {
      const row = document.createElement('div');
      row.className = 'pl-item';
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.entry = item.id;
      button.setAttribute('aria-pressed', String(item.id === selected));
      button.innerHTML = `<span class="pl-glyph">${icon('message')}</span>
        <span class="pl-copy"><strong></strong><small></small></span>`;
      button.querySelector('strong')!.textContent = item.title;
      button.querySelector('small')!.textContent = item.detail;
      if (item.badge) {
        const badge = document.createElement('span');
        badge.className = 'pl-badge';
        badge.textContent = item.badge;
        button.append(badge);
      }
      button.onclick = () => pick(item.id, false);
      row.append(button);
      if (quick) {
        const action = document.createElement('button');
        action.type = 'button';
        action.className = 'pl-use';
        action.textContent = '插入';
        action.setAttribute('aria-label', '插入「' + item.title + '」');
        action.onclick = () => pick(item.id, true);
        row.append(action);
      }
      fragment.append(row);
    }
    if (!results.length) {
      const note = document.createElement('p');
      note.className = 'pl-empty';
      note.textContent = term ? '没有匹配的提示词，试试其他关键词。' : '还没有提示词。';
      fragment.append(note);
    }
    list.replaceChildren(fragment);
    list.scrollTop = 0;
  }

  search.oninput = render;
  search.onkeydown = e => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'ArrowDown' || e.key === 'Enter') {
      e.preventDefault();
      const first = list.querySelector<HTMLButtonElement>('[data-entry]');
      if (e.key === 'Enter') first?.click();
      else first?.focus();
    }
  };
  return {
    highlight,
    update(next: LibraryItem[], reset: boolean) {
      items = next;
      if (reset) search.value = '';
      render();
    },
  };
}
