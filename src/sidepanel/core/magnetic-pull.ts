import { allowsMotion } from './motion.ts';
import { createSpringLoop, rubberBand, stepSpring, type Spring } from './spring.ts';

export const MAGNETIC_PULL_SELECTOR = '#new-chat, .send-button, #previous-chat-btn, [data-magnetic-pull]';

const MAX_TRAVEL = 4;
const RESISTANCE = 0.35;
const DRAG_DEADZONE = 2;
const RELEASE_SPRING = { omega: 34, zeta: 0.85 };

type PullTarget = HTMLElement & { disabled?: boolean };
type SettlingEntry = { sx: Spring; sy: Spring; unsub: () => void };

function isTargetDisabled(element: PullTarget): boolean {
  if (element.disabled === true) return true;
  return Boolean(element.matches?.(':disabled, [aria-disabled="true"]'));
}

function formatTranslate(x: number, y: number): string {
  return `${x.toFixed(2)}px ${y.toFixed(2)}px`;
}

/**
 * Attaches restrained rubber-band drag pull with spring rebound to isolated primary controls.
 */
export function attachMagneticPull(root: Document = document): { dispose(): void } {
  const view = root.defaultView ?? null;
  const releaseTarget: EventTarget = view ?? root;
  const loop = createSpringLoop(view);
  const settling = new Map<PullTarget, SettlingEntry>();

  const captureOptions = { capture: true } as const;
  let activeEl: PullTarget | null = null;
  let dragging = false;
  let moveListening = false;
  let originX = 0;
  let originY = 0;
  let currentX = 0;
  let currentY = 0;

  const stopMoveListening = () => {
    if (!moveListening) return;
    releaseTarget.removeEventListener('pointermove', handlePointerMove, captureOptions);
    moveListening = false;
  };

  const cancelSettling = (element: PullTarget) => {
    const entry = settling.get(element);
    if (!entry) return;
    entry.unsub();
    settling.delete(element);
  };

  const handlePointerDown = (event: Event) => {
    const pointerEvent = event as PointerEvent;
    if (pointerEvent.pointerType === 'mouse' && pointerEvent.button !== 0) return;
    const rawTarget = pointerEvent.target as Element | null;
    const element = rawTarget?.closest?.(MAGNETIC_PULL_SELECTOR) as PullTarget | null;
    if (!element || isTargetDisabled(element) || !allowsMotion(element)) return;

    const existing = settling.get(element);
    if (existing) {
      currentX = existing.sx.x;
      currentY = existing.sy.x;
      dragging = currentX !== 0 || currentY !== 0;
      cancelSettling(element);
    } else {
      currentX = 0;
      currentY = 0;
      dragging = false;
    }

    activeEl = element;
    originX = pointerEvent.clientX - currentX;
    originY = pointerEvent.clientY - currentY;
    if (!moveListening) {
      releaseTarget.addEventListener('pointermove', handlePointerMove, captureOptions);
      moveListening = true;
    }
  };

  function handlePointerMove(event: Event) {
    if (!activeEl) return;
    const pointerEvent = event as PointerEvent;
    const rawX = pointerEvent.clientX - originX;
    const rawY = pointerEvent.clientY - originY;
    if (!dragging) {
      if (Math.hypot(rawX, rawY) <= DRAG_DEADZONE) return;
      dragging = true;
    }
    currentX = rubberBand(rawX, MAX_TRAVEL, RESISTANCE);
    currentY = rubberBand(rawY, MAX_TRAVEL, RESISTANCE);
    activeEl.style.translate = formatTranslate(currentX, currentY);
  }

  const releaseActive = () => {
    stopMoveListening();
    const element = activeEl;
    if (!element) return;
    const startX = currentX;
    const startY = currentY;
    activeEl = null;
    dragging = false;
    currentX = 0;
    currentY = 0;

    if ((startX === 0 && startY === 0) || !allowsMotion(element)) {
      element.style.translate = '';
      return;
    }

    const sx: Spring = { x: startX, v: 0 };
    const sy: Spring = { x: startY, v: 0 };
    let hasFrameHost = Boolean(view && typeof view.requestAnimationFrame === 'function');
    if (!hasFrameHost) {
      element.style.translate = '';
      return;
    }

    const unsub = loop.add((dt) => {
      if (element.isConnected === false) {
        element.style.translate = '';
        settling.delete(element);
        return false;
      }
      const movingX = stepSpring(sx, 0, RELEASE_SPRING, dt);
      const movingY = stepSpring(sy, 0, RELEASE_SPRING, dt);
      if (!movingX && !movingY) {
        element.style.translate = '';
        settling.delete(element);
        return false;
      }
      element.style.translate = formatTranslate(sx.x, sy.x);
      return true;
    });
    settling.set(element, { sx, sy, unsub });
  };

  root.addEventListener('pointerdown', handlePointerDown, captureOptions);
  releaseTarget.addEventListener('pointerup', releaseActive, captureOptions);
  releaseTarget.addEventListener('pointercancel', releaseActive, captureOptions);
  if (view) view.addEventListener('blur', releaseActive);

  return {
    dispose() {
      stopMoveListening();
      root.removeEventListener('pointerdown', handlePointerDown, captureOptions);
      releaseTarget.removeEventListener('pointerup', releaseActive, captureOptions);
      releaseTarget.removeEventListener('pointercancel', releaseActive, captureOptions);
      if (view) view.removeEventListener('blur', releaseActive);

      if (activeEl) {
        activeEl.style.translate = '';
        activeEl = null;
      }
      for (const [element, entry] of settling) {
        entry.unsub();
        element.style.translate = '';
      }
      settling.clear();
      loop.dispose();
    },
  };
}
