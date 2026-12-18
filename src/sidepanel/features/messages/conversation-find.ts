import type { Conversation, Message } from '../../../types/domain.ts';
import { directImageForMessage } from '../../../utils/image-generation-command.ts';
import { searchableMarkdown } from './copy-text.ts';
import { articleTextSnapshot } from './article-text.ts';
import { captureViewPosition, restoreViewPosition } from './scroll-position.ts';
import { presentVideoNotesMessage } from '../video-notes/video-notes-presentation.ts';

export function messageSearchText(message: Message, messages: Message[]) {
  if (message.role === 'assistant') {
    return searchableMarkdown(presentVideoNotesMessage(message, messages).content || '');
  }
  if (message.role !== 'user') return '';
  if (message.pageCommand?.kind === 'video-notes') return message.displayContent || '';
  return directImageForMessage(message)?.prompt ?? message.displayContent ?? message.content ?? '';
}

function markResult(article: HTMLElement, query: string) {
  const body = article.querySelector<HTMLElement>('.message-content');
  if (!body) return;
  const snapshot = articleTextSnapshot(body);
  if (!snapshot) return;
  const pattern = new RegExp(query.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&'), 'giu');
  const ranges: Range[] = [];
  let cursor = 0;
  for (const match of snapshot.text.matchAll(pattern)) {
    while (snapshot.nodes[cursor] && snapshot.nodes[cursor]!.end <= match.index) cursor++;
    const start = snapshot.nodes[cursor];
    const endIndex = match.index + match[0].length;
    while (snapshot.nodes[cursor] && snapshot.nodes[cursor]!.end < endIndex) cursor++;
    const end = snapshot.nodes[cursor];
    if (!start || !end) break;
    const range = new Range();
    range.setStart(start.node, match.index - start.start);
    range.setEnd(end.node, endIndex - end.start);
    ranges.push(range);
    if (ranges.length >= 250) break;
  }
  if (ranges.length && globalThis.Highlight) CSS.highlights.set('unk-chat-match', new Highlight(...ranges));
  return ranges[0];
}

type FindOptions = {
  view: HTMLElement;
  messages: HTMLElement;
  getConversation(): Conversation | null | undefined;
  reveal(id: string): void;
  getFollow(): boolean;
  setFollow(value: boolean): void;
};

export function createConversationFind({ view, messages, getConversation, reveal, getFollow, setFollow }: FindOptions) {
  const button = document.querySelector<HTMLButtonElement>('#find-in-chat')!;
  const bar = document.querySelector<HTMLElement>('#chat-find')!;
  const input = bar.querySelector('input')!;
  const counter = bar.querySelector('output')!;
  const previous = bar.querySelector<HTMLButtonElement>('[data-find="previous"]')!;
  const next = bar.querySelector<HTMLButtonElement>('[data-find="next"]')!;
  let origin: { id: string; position: ReturnType<typeof captureViewPosition>; follow: boolean } | null = null;
  let hits: string[] = [], index = 0, timer = 0, generation = 0;
  let jumping = false, pendingSearch = false;
  let cache = new WeakMap<Message, { source: string; text: string }>();

  function clearMark() {
    CSS.highlights?.delete('unk-chat-match');
    messages.querySelector('.is-find-result')?.classList.remove('is-find-result');
  }

  function show(scroll: boolean) {
    clearMark();
    const id = hits[index];
    previous.disabled = next.disabled = hits.length < 2;
    counter.value = id ? (index + 1) + ' / ' + hits.length : input.value.trim() ? '无结果' : '';
    if (!id) return;
    if (scroll) {
      setFollow(false);
      jumping = true;
      try { reveal(id); } finally { jumping = false; }
    }
    const article = [...messages.children].find(node => (node as HTMLElement).dataset.messageId === id) as HTMLElement | undefined;
    if (!article) return;
    article.classList.add('is-find-result');
    const range = markResult(article, input.value.trim());
    if (!scroll) return;
    const rect = range?.getBoundingClientRect();
    const top = rect?.height ? rect.top : article.getBoundingClientRect().top;
    view.scrollTop += top - view.getBoundingClientRect().top - view.clientHeight * 0.32;
    view.dataset.scrollRestoringUntil = String(Date.now() + 200);
    view.dataset.scrollRestoringTarget = String(Math.round(view.scrollTop));
  }

  function scan(jump: boolean) {
    const owner = ++generation;
    clearTimeout(timer);
    const current = jump ? undefined : hits[index];
    const query = input.value.trim().toLowerCase();
    const list = getConversation()?.messages || [];
    const results: string[] = [];
    let i = 0;
    const batch = () => {
      if (owner !== generation || !origin || getConversation()?.id !== origin.id) return;
      const start = performance.now();
      while (query && i < list.length) {
        const message = list[i++]!;
        const source = message.content || '';
        let cached = cache.get(message);
        if (!cached || cached.source !== source || message.role === 'user') {
          cached = { source, text: messageSearchText(message, list).toLowerCase() };
          cache.set(message, cached);
        }
        if (cached.text.includes(query)) results.push(message.id);
        if (performance.now() - start > 10) { timer = window.setTimeout(batch, 0); return; }
      }
      pendingSearch = false;
      hits = results;
      index = current ? Math.max(0, hits.indexOf(current)) : 0;
      show(jump);
    };
    if (jump) {
      pendingSearch = true;
      hits = [];
      clearMark();
      previous.disabled = next.disabled = true;
      counter.value = query ? '查找中' : '';
      timer = window.setTimeout(batch, 100);
    } else batch();
  }

  function close(restore: boolean) {
    const saved = origin;
    if (!saved) return;
    generation++;
    pendingSearch = false;
    clearTimeout(timer);
    clearMark();
    origin = null;
    cache = new WeakMap();
    hits = [];
    bar.hidden = true;
    input.value = '';
    counter.value = '';
    button.setAttribute('aria-expanded', 'false');
    if (restore && saved.id === getConversation()?.id) {
      if (saved.position.anchorId) reveal(saved.position.anchorId);
      setFollow(saved.follow);
      restoreViewPosition(view, messages, saved.position, saved.follow);
      button.focus({ preventScroll: true });
    }
  }

  function open() {
    const conversation = getConversation();
    if (!conversation?.messages.length) return;
    if (!origin) {
      origin = { id: conversation.id, position: captureViewPosition(view, messages), follow: getFollow() };
      button.setAttribute('aria-expanded', 'true');
      bar.hidden = false;
      scan(false);
    }
    input.focus();
    input.select();
  }
  function step(delta: number) {
    if (!hits.length) return;
    index = (index + delta + hits.length) % hits.length;
    show(true);
  }

  button.addEventListener('click', open);
  input.addEventListener('input', () => scan(true));
  previous.addEventListener('click', () => step(-1));
  next.addEventListener('click', () => step(1));
  bar.querySelector('[data-find="close"]')!.addEventListener('click', () => close(true));
  document.addEventListener('pointerdown', event => {
    if (!origin) return;
    const target = event.target as Node | null;
    if (target && (bar.contains(target) || button.contains(target))) return;
    close(false);
  });
  document.addEventListener('keydown', event => {
    if (event.isComposing || event.defaultPrevented || document.querySelector('dialog[open]')) return;
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f'
      && !button.hidden && !document.querySelector('#history-drawer[aria-modal="true"]')) {
      event.preventDefault();
      open();
    } else if (origin && event.key === 'Escape' && bar.contains(event.target as Node)) {
      event.preventDefault();
      close(true);
    } else if (origin && event.key === 'Enter' && event.target === input) {
      event.preventDefault();
      step(event.shiftKey ? -1 : 1);
    }
  });
  return { sync() {
    const conversation = getConversation();
    button.hidden = !conversation?.messages.length;
    if (!origin) return;
    if (button.hidden || conversation?.id !== origin.id) close(false);
    else if (!jumping) scan(pendingSearch);
  } };
}
