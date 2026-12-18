import { allowsMotion } from './motion.ts';

/**
 * Positions a CSS-variable-driven sliding pill indicator on a segmented track.
 * Returns `false` when layout measurements are unavailable (e.g. hidden elements or minimal test mocks).
 */
export function syncSlidingIndicator(
  track: HTMLElement | null | undefined,
  active: HTMLElement | null | undefined,
  options?: { animate?: boolean },
): boolean {
  if (
    !track ||
    !active ||
    typeof track.getBoundingClientRect !== 'function' ||
    typeof active.getBoundingClientRect !== 'function' ||
    !track.style?.setProperty
  ) {
    return false;
  }

  const trackRect = track.getBoundingClientRect();
  const activeRect = active.getBoundingClientRect();
  if (trackRect.width <= 0 || activeRect.width <= 0) {
    return false;
  }

  const x = activeRect.left - trackRect.left + (track.scrollLeft || 0) - (track.clientLeft || 0);
  const w = activeRect.width;
  const shouldAnimate = Boolean(options?.animate) && track.classList.contains('has-indicator') && allowsMotion(track);

  if (!shouldAnimate) {
    track.classList.add('is-indicator-instant');
  }
  track.style.setProperty('--indicator-x', `${x.toFixed(2)}px`);
  track.style.setProperty('--indicator-w', `${w.toFixed(2)}px`);
  track.style.setProperty('--indicator-opacity', '1');
  track.classList.add('has-indicator');
  if (!shouldAnimate) {
    void track.offsetWidth;
    track.classList.remove('is-indicator-instant');
  }
  return true;
}

const SEGMENTED_TRACK_SELECTOR = '.unk-segmented, [data-segmented]';
const SEGMENTED_ACTIVE_SELECTOR = 'button:is([aria-selected="true"], [aria-pressed="true"], .is-active)';

/**
 * Automatically mounts and slides indicators for `.unk-segmented` / `[data-segmented]` rails.
 */
export function attachSegmentedIndicators(root: Document = document): { dispose(): void } {
  const view = root.defaultView ?? null;
  let disposed = false;

  const findTrack = (target: EventTarget | null): HTMLElement | null => {
    const el = target as Element | null;
    if (!el || typeof el.closest !== 'function') return null;
    const button = el.closest('button');
    if (!button) return null;
    return button.closest(SEGMENTED_TRACK_SELECTOR) as HTMLElement | null;
  };

  const primeTrack = (event: Event) => {
    const track = findTrack(event.target);
    if (!track || track.classList.contains('has-indicator')) return;
    const current = track.querySelector<HTMLElement>(SEGMENTED_ACTIVE_SELECTOR);
    if (current) syncSlidingIndicator(track, current, { animate: false });
  };

  const handleClick = (event: Event) => {
    const track = findTrack(event.target);
    if (!track) return;
    queueMicrotask(() => {
      if (disposed || track.isConnected === false) return;
      const nextActive = track.querySelector<HTMLElement>(SEGMENTED_ACTIVE_SELECTOR);
      if (nextActive) syncSlidingIndicator(track, nextActive, { animate: true });
    });
  };

  const handleResize = () => {
    const tracks = root.querySelectorAll?.<HTMLElement>('.unk-segmented.has-indicator, [data-segmented].has-indicator');
    if (!tracks) return;
    for (const track of tracks) {
      const active = track.querySelector<HTMLElement>(SEGMENTED_ACTIVE_SELECTOR);
      if (active) syncSlidingIndicator(track, active, { animate: false });
    }
  };

  const captureOptions = { capture: true } as const;
  root.addEventListener('pointerdown', primeTrack, captureOptions);
  root.addEventListener('click', primeTrack, captureOptions);
  root.addEventListener('click', handleClick);
  if (view) view.addEventListener('resize', handleResize, { passive: true });

  return {
    dispose() {
      disposed = true;
      root.removeEventListener('pointerdown', primeTrack, captureOptions);
      root.removeEventListener('click', primeTrack, captureOptions);
      root.removeEventListener('click', handleClick);
      if (view) view.removeEventListener('resize', handleResize);
    },
  };
}
