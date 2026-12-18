import { createSpringLoop, stepSpring } from '../../core/spring.ts';
import { clearViewScrollMark, isRestoringViewScroll, markViewScroll } from './scroll-position.ts';

const FOLLOW_SPRING = { omega: 24, zeta: 1 };
const BOTTOM_EPSILON = 1;

/** Follow the moving bottom of one scrollport, retaining manual reading intent. */
export function createReplyScrollFollow({
  view, getFollow, setFollow, canFollow = () => true, nearBottom = 65,
  onPosition = () => {}, onUserScroll = () => {},
}: {
  view: HTMLElement;
  getFollow: () => boolean;
  setFollow: (follow: boolean) => void;
  canFollow?: () => boolean;
  nearBottom?: number;
  onPosition?: () => void;
  onUserScroll?: (distanceToBottom: number) => void;
}) {
  const win = view.ownerDocument.defaultView!;
  const reducedMotion = win.matchMedia('(prefers-reduced-motion: reduce)');
  const loop = createSpringLoop(win);
  const listeners = new AbortController();
  const options = { signal: listeners.signal, passive: true };
  let removeTick: (() => void) | null = null;
  let lastTop = view.scrollTop;
  let manualPause = false;

  const bottom = () => Math.max(0, view.scrollHeight - view.clientHeight);
  const allowed = () => getFollow() && canFollow();

  function cancel() {
    removeTick?.();
    removeTick = null;
  }

  function reset() {
    cancel();
    manualPause = false;
    lastTop = view.scrollTop;
  }

  function write(top: number) {
    if (view.scrollTop !== top) {
      view.scrollTop = top;
      markViewScroll(view);
    }
    lastTop = view.scrollTop;
    onPosition();
  }

  function jump() {
    reset();
    setFollow(true);
    write(bottom());
  }

  function interrupt() {
    cancel();
    manualPause = true;
    lastTop = view.scrollTop;
    clearViewScrollMark(view);
    setFollow(false);
    onPosition();
  }

  function follow() {
    if (!allowed()) { cancel(); return; }
    const target = bottom();
    if (reducedMotion.matches || target - view.scrollTop <= BOTTOM_EPSILON) {
      cancel();
      write(target);
      return;
    }
    if (removeTick) return;

    lastTop = view.scrollTop;
    const spring = { x: lastTop, v: 0 };
    removeTick = loop.add(dt => {
      if (!allowed()) { cancel(); return false; }
      const top = view.scrollTop;
      const target = bottom();
      if (top < lastTop && target - top > BOTTOM_EPSILON) {
        // A native scroll can reach the compositor before its scroll event.
        interrupt();
        return false;
      }
      if (reducedMotion.matches || target - top <= BOTTOM_EPSILON) {
        cancel();
        write(target);
        return false;
      }

      stepSpring(spring, target, FOLLOW_SPRING, dt);
      const next = Math.min(target, Math.max(top, spring.x));
      if (target - next <= BOTTOM_EPSILON) {
        cancel();
        write(target);
        return false;
      }
      write(next);
      return true;
    });
  }

  view.addEventListener('scroll', () => {
    const top = view.scrollTop;
    const delta = top - lastTop;
    lastTop = top;
    if (isRestoringViewScroll(view)) return;
    clearViewScrollMark(view);
    cancel();
    const gap = bottom() - top;
    if (delta < 0 && gap > BOTTOM_EPSILON) manualPause = true;
    else if (delta > 0 && gap <= BOTTOM_EPSILON) manualPause = false;
    setFollow(canFollow() && !manualPause && gap < nearBottom);
    onPosition();
    onUserScroll(gap);
  }, options);

  function yieldToScroll() {
    cancel();
    clearViewScrollMark(view);
  }
  view.addEventListener('wheel', event => {
    if (event.deltaY < 0 && bottom() > 0) interrupt();
    else if (event.deltaY > 0) yieldToScroll();
  }, options);
  view.addEventListener('touchmove', interrupt, options);
  view.addEventListener('pointerdown', event => {
    const left = view.getBoundingClientRect().left + view.clientLeft;
    if (event.button === 0 && (event.clientX < left || event.clientX >= left + view.clientWidth)) interrupt();
  }, options);
  view.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    if (['PageUp', 'ArrowUp', 'Home'].includes(event.key) || (event.key === ' ' && event.shiftKey)) interrupt();
    else if (['PageDown', 'ArrowDown', 'End'].includes(event.key) || event.key === ' ') yieldToScroll();
  }, options);

  return {
    follow, jump, cancel, reset, interrupt, isMoving: () => removeTick !== null,
    dispose() {
      reset();
      listeners.abort();
      loop.dispose();
    },
  };
}
