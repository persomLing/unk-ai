import type { Message } from '../../../types/domain.ts';
import { allowsMotion, playMotion, reveal } from '../../core/motion.ts';

type ReplyTextEntrance = {
  messageId: string;
  runId?: string;
  waiting: boolean;
  animation?: Animation | null;
};

const replyTextEntrances = new WeakMap<HTMLElement, ReplyTextEntrance>();

/** Fade the first visible body of a mounted reply, even when more deltas arrive during the fade. */
export function syncReplyTextEntrance(body: HTMLElement, message: Pick<Message, 'id' | 'runId' | 'status' | 'agent'>): void {
  const { id, runId, status, agent } = message;
  const streaming = status === 'streaming' && !agent;
  const entrance = replyTextEntrances.get(body);
  // An empty placeholder can gain its run ID on the first streamed update.
  const sameReply = entrance?.messageId === id
    && (entrance.runId === runId || (!entrance.runId && entrance.waiting));
  if (!sameReply) {
    entrance?.animation?.cancel();
    replyTextEntrances.set(body, { messageId: id, runId, waiting: streaming && !body.textContent?.trim() });
    return;
  }
  entrance.runId = runId;
  if (agent || (status !== 'streaming' && status !== 'complete')) {
    entrance.waiting = false;
    entrance.animation?.cancel();
    return;
  }
  if (!entrance.waiting) return;
  if (!body.textContent?.trim()) {
    if (!streaming) entrance.waiting = false;
    return;
  }

  entrance.waiting = false;
  const animation = playMotion(body, 'reply-text-enter', [{ opacity: 0.45 }, { opacity: 1 }],
    { duration: 120, fill: 'backwards' });
  if (!animation) return;
  entrance.animation = animation;
  const preference = body.ownerDocument.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)');
  const onPreferenceChange = () => { if (preference?.matches) animation.cancel(); };
  preference?.addEventListener('change', onPreferenceChange);
  const cleanup = () => {
    preference?.removeEventListener('change', onPreferenceChange);
    if (entrance.animation === animation) entrance.animation = null;
  };
  animation.finished.then(cleanup, cleanup);
}

export function transitionReplyPhase(previous: HTMLElement, next: Element): void {
  const region = previous.parentElement!;
  region.querySelector('.reply-phase-exit')?.remove();
  if (allowsMotion(previous)) {
    const snapshot = previous.cloneNode(true) as HTMLElement;
    snapshot.classList.add('reply-phase-exit');
    snapshot.inert = true;
    snapshot.setAttribute('aria-hidden', 'true');
    snapshot.removeAttribute('data-activity-phase');
    snapshot.removeAttribute('data-message-progress');
    snapshot.removeAttribute('data-request-phase');
    snapshot.style.top = `${previous.offsetTop}px`;
    region.append(snapshot);
    playMotion(snapshot.querySelector('[data-progress-text]'), 'phase-label-exit', [
      { translate: '0 0' }, { translate: '0 -4px' },
    ], { duration: 120 });
    const leaving = playMotion(snapshot, 'phase-exit', [{ opacity: 0.8 }, { opacity: 0 }], { duration: 125 });
    leaving!.finished.then(() => snapshot.remove(), () => snapshot.remove());
  }
  previous.replaceWith(next);
  reveal(next.querySelector('[data-progress-text]'), 'phase-label-enter', { distance: 4, duration: 155 });
  reveal(next.querySelector('.thinking-phase-icon'), 'phase-icon-enter', { duration: 145 });
}

function cursorTextBlock(tail: Element | null): Element | null {
  if (!tail) return null;
  if (tail.matches('blockquote, ol, ul')) return cursorTextBlock(tail.lastElementChild);
  if (tail.matches('li') && tail.lastElementChild?.matches('p, blockquote, ol, ul, pre, div, table, hr')) {
    return cursorTextBlock(tail.lastElementChild);
  }
  return tail.matches('p, h1, h2, h3, h4, h5, h6, li') && tail.textContent?.trim() ? tail : null;
}

const STREAMING_SKELETON_SELECTOR =
  '.svg-vis-skeleton, .mermaid-vis-skeleton, .unk-chart-skeleton, .direct-image-placeholder, .generated-image-placeholder';

export function appendReplyCursor(fragment: DocumentFragment): void {
  const tail = fragment.lastElementChild;
  if (!tail || tail.matches?.(STREAMING_SKELETON_SELECTOR)) return;
  const block = cursorTextBlock(tail);
  const cursor = fragment.ownerDocument.createElement('span');
  cursor.className = block ? 'streaming-cursor' : 'streaming-cursor reply-cursor-tail';
  cursor.setAttribute('aria-hidden', 'true');
  (block ?? fragment).append(cursor);
}

export function finishReplyMotion(article: Element): void {
  const actions = article.querySelector(':scope > .message-actions');
  reveal(actions, 'reply-actions', { distance: 3, delay: 42, duration: 160 });
  reveal(article.querySelector('[data-message-elapsed]'), 'reply-elapsed', { distance: 3, duration: 170 });
  const cursor = article.querySelector('[data-message-content] .streaming-cursor');
  if (!cursor) return;
  cursor.classList.replace('streaming-cursor', 'reply-cursor-exit');
  const leaving = playMotion(cursor, 'reply-cursor-exit', [{ opacity: 0.76 }, { opacity: 0 }], { duration: 145 });
  if (!leaving) cursor.remove();
  else leaving.finished.then(() => {
    if (cursor.classList.contains('reply-cursor-exit')) cursor.remove();
  }, () => {
    if (cursor.classList.contains('reply-cursor-exit')) cursor.remove();
  });
}

export function revealSuggestions(node: Element | null | undefined, delay: number): void {
  reveal(node?.querySelector('.try-next-label'), 'suggestions-enter', { distance: 6, delay });
  node?.querySelectorAll('.try-next-chip').forEach((chip, index) => {
    reveal(chip, 'suggestion-enter', { distance: 6, delay: delay + index * 40 });
  });
}

export function revealGeneratedImage(image: HTMLImageElement, { delay = 0, reservedHeight = 0 } = {}) {
  if (!allowsMotion(image)) return;
  const media = image.parentElement!;
  if (reservedHeight > 0) {
    playMotion(media, 'image-resize', [
      { opacity: 0.65 }, { opacity: 1 },
    ], { duration: 160 });
  }
  function revealImage() {
    media.classList.remove('is-decoding');
    if (!image.isConnected || !image.naturalWidth) return;
    const fade = reveal(image, 'image-ready', { duration: 180, delay });
    if (!fade) return;
    media.classList.add('is-revealing');
    const finish = () => media.classList.remove('is-revealing');
    fade.finished.then(finish, finish);
  }
  if (image.complete) revealImage();
  else {
    media.classList.add('is-decoding');
    image.decode().then(revealImage, revealImage);
  }
}
