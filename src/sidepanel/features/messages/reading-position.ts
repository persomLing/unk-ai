import type { Conversation, Message } from '../../../types/domain.ts';
import { captureViewPosition, markViewScroll, restoreViewPosition } from './scroll-position.ts';

export function createNewContentTracker() {
  let previous: { id: string; run?: string; length: number; streaming: boolean } | undefined;
  let unread = false;
  function reset() { previous = undefined; unread = false; }
  function observe(reply: Pick<Message, 'id' | 'status' | 'content' | 'runId'> | undefined, readingAway: boolean) {
    if (!reply) { reset(); return false; }
    const length = reply.content?.length || 0;
    const streaming = reply.status === 'streaming';
    const same = previous?.id === reply.id && (!previous.run || previous.run === reply.runId);
    if (!readingAway || !same) unread = false;
    if (readingAway && same && previous && (previous.streaming || streaming) && length > previous.length) unread = true;
    previous = { id: reply.id, run: reply.runId, length, streaming };
    return unread;
  }
  return { observe, reset };
}

export function createReadingPosition({ view, messages, back, latest, getConversation, pause, ensureVisible }: {
  view: HTMLElement;
  messages: HTMLElement;
  back: HTMLElement;
  latest: HTMLElement;
  getConversation: () => Conversation | null | undefined;
  pause: () => void;
  ensureVisible: (id: string) => boolean;
}) {
  const tracker = createNewContentTracker();
  const jump = latest.querySelector('button')!;
  let saved: { owner: string; position: ReturnType<typeof captureViewPosition>; block?: ReturnType<typeof captureBlock> } | undefined;
  let highlighted: Element | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function unmark() {
    clearTimeout(timer);
    highlighted?.classList.remove('is-reading-target');
    highlighted = null;
  }
  function highlight(target: Element | null) {
    unmark();
    if (!target) return;
    highlighted = target;
    target.classList.add('is-reading-target');
    timer = setTimeout(unmark, 1350);
  }
  // Keep a block anchor across layout changes without retaining a detached
  // article when the conversation window moves.
  function answerBody(id: string) {
    return messages.querySelector(`:scope > [data-message-id="${CSS.escape(id)}"] > [data-message-content]`);
  }
  function captureBlock(id: string) {
    const body = answerBody(id);
    const top = view.getBoundingClientRect().top;
    if (!body || body.getBoundingClientRect().top > top) return;
    for (const [index, child] of Array.from(body.children).entries()) {
      const rect = child.getBoundingClientRect();
      if (rect.height && rect.bottom > top) return { index, tag: child.tagName, offset: rect.top - top };
    }
  }
  function remember() {
    const owner = getConversation()?.id;
    if (!owner) return;
    const position = captureViewPosition(view, messages);
    saved = position.anchorId ? { owner, position, block: captureBlock(position.anchorId) } : undefined;
    pause();
  }
  function arrived(target: Element | null) {
    back.hidden = !saved;
    highlight(target);
  }
  function goBack() {
    const entry = saved;
    saved = undefined;
    back.hidden = true;
    unmark();
    const anchor = entry?.position.anchorId;
    if (!entry || !anchor || entry.owner !== getConversation()?.id) return;
    pause();
    if (!ensureVisible(anchor)) return;
    restoreViewPosition(view, messages, entry.position);
    if (entry.block) {
      const child = answerBody(anchor)?.children[entry.block.index];
      if (child?.tagName === entry.block.tag && child.getClientRects().length) {
        const delta = child.getBoundingClientRect().top - view.getBoundingClientRect().top - entry.block.offset;
        if (Math.abs(delta) > .5) view.scrollTop += delta;
      }
    }
    markViewScroll(view);
    view.focus({ preventScroll: true });
  }
  function update(away: boolean) {
    const conversation = getConversation();
    const last = conversation?.messages.at(-1);
    const unread = tracker.observe(last?.role === 'assistant' ? last : undefined, away);
    const label = unread ? '有新内容，滚动到最新消息' : '滚动到最新消息';
    if (jump.getAttribute('aria-label') !== label) jump.setAttribute('aria-label', label);
    if (saved && (saved.owner !== conversation?.id || !conversation.messages.some(m => m.id === saved?.position.anchorId))) {
      saved = undefined;
      back.hidden = true;
    }
  }
  function reset() {
    unmark();
    saved = undefined;
    back.hidden = true;
    tracker.reset();
  }
  back.addEventListener('click', goBack);
  return { remember, arrived, update, reset, dispose() { reset(); back.removeEventListener('click', goBack); } };
}

export interface CitationNavigation {
  index: number;
  total: number;
  select(index: number): void;
}

export function createReadingDialog(dialog: HTMLDialogElement) {
  const title = dialog.querySelector('h2')!;
  const body = dialog.querySelector<HTMLElement>('.reading-dialog-body')!;
  const nav = dialog.querySelector<HTMLElement>('.citation-nav')!;
  const count = nav.querySelector('span')!;
  const prev = nav.querySelector<HTMLButtonElement>('[data-prev]')!;
  const next = nav.querySelector<HTMLButtonElement>('[data-next]')!;
  let navigation: CitationNavigation | undefined;
  const close = () => dialog.close();
  const clear = () => {
    if (dialog.open) return;
    navigation = undefined;
    body.replaceChildren();
  };
  const button = dialog.querySelector<HTMLButtonElement>('header > button')!;
  const lifetime = new AbortController();
  const { signal } = lifetime;
  button.addEventListener('click', close, { signal });
  dialog.addEventListener('close', clear, { signal });
  prev.addEventListener('click', () => navigation?.select(navigation.index - 1), { signal });
  next.addEventListener('click', () => navigation?.select(navigation.index + 1), { signal });
  dialog.addEventListener('keydown', event => {
    if (!navigation || event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey
      || event.metaKey || event.shiftKey || !['ArrowLeft','ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    const control = event.key === 'ArrowLeft' ? prev : next;
    if (!control.disabled) control.click();
  }, { signal });
  return {
    open(label: string, content: HTMLElement, pager?: CitationNavigation) {
      navigation = pager;
      nav.hidden = !pager;
      if (pager) {
        count.textContent = '/ ' + pager.total;
        prev.disabled = pager.index <= 0;
        next.disabled = pager.index >= pager.total - 1;
      }
      title.textContent = label;
      body.replaceChildren(content);
      if (!dialog.open) dialog.showModal();
      else if (!dialog.contains(dialog.ownerDocument.activeElement)) button.focus({ preventScroll: true });
      body.scrollTop = 0;
    },
    close,
    dispose() {
      close();
      clear();
      lifetime.abort();
    },
  };
}
