import { allowsMotion } from './motion.ts';

export const PRESS_GLOW_SELECTOR = [
  '#new-chat',
  '.send-button',
  '.model-trigger',
  '.composer-page-pill',
  '.sources-pill',
  '.button',
  '.drawer-settings',
  '.save-conversation',
  '.queue-recall-btn',
  '.unk-plugin-root button:is(.button-primary, [data-variant="primary"])',
  '[data-press-glow]',
].join(', ');

type PressGlowTarget = HTMLElement & { disabled?: boolean };

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

function isTargetDisabled(element: PressGlowTarget): boolean {
  if (element.disabled === true) return true;
  return Boolean(element.matches?.(':disabled, [aria-disabled="true"]'));
}

function glowRadiusFor(element: PressGlowTarget): number {
  const rect = element.getBoundingClientRect?.();
  if (!rect) return 72;
  return clamp(Math.max(rect.width, rect.height) * 1.15, 48, 180);
}

/**
 * Attaches delegated press-origin inner glow tracking for primary controls.
 */
export function attachPressGlow(root: Document = document): { dispose(): void } {
  const view = root.defaultView ?? null;
  const releaseTarget: EventTarget = view ?? root;
  let activePointerEl: PressGlowTarget | null = null;
  let activeKeyEl: PressGlowTarget | null = null;

  const clearPointerGlow = () => {
    const target = activePointerEl;
    activePointerEl = null;
    if (target && target !== activeKeyEl) {
      target.classList.remove('is-press-lit');
    }
  };

  const clearKeyGlow = () => {
    const target = activeKeyEl;
    activeKeyEl = null;
    if (target && target !== activePointerEl) {
      target.classList.remove('is-press-lit');
    }
  };

  const clearAllGlow = () => {
    const pointer = activePointerEl;
    const key = activeKeyEl;
    activePointerEl = null;
    activeKeyEl = null;
    pointer?.classList.remove('is-press-lit');
    if (key && key !== pointer) key.classList.remove('is-press-lit');
  };

  const handlePointerDown = (event: Event) => {
    const pointerEvent = event as PointerEvent;
    if (pointerEvent.pointerType === 'mouse' && pointerEvent.button !== 0) return;
    const rawTarget = pointerEvent.target as Element | null;
    const element = rawTarget?.closest?.(PRESS_GLOW_SELECTOR) as PressGlowTarget | null;
    if (!element || isTargetDisabled(element) || !allowsMotion(element)) return;

    if (activePointerEl && activePointerEl !== element && activePointerEl !== activeKeyEl) {
      activePointerEl.classList.remove('is-press-lit');
    }
    const rect = element.getBoundingClientRect?.();
    const x = rect ? pointerEvent.clientX - rect.left : 0;
    const y = rect ? pointerEvent.clientY - rect.top : 0;
    const size = glowRadiusFor(element);
    element.style.setProperty('--press-x', `${x}px`);
    element.style.setProperty('--press-y', `${y}px`);
    element.style.setProperty('--press-size', `${size}px`);
    element.classList.add('is-press-lit');
    activePointerEl = element;
  };

  const handleKeyDown = (event: Event) => {
    const keyEvent = event as KeyboardEvent;
    if ((keyEvent.key !== ' ' && keyEvent.key !== 'Enter') || keyEvent.repeat) return;
    const active = root.activeElement as Element | null;
    const element = active?.matches?.(PRESS_GLOW_SELECTOR) ? (active as PressGlowTarget) : null;
    if (!element || isTargetDisabled(element) || !allowsMotion(element)) return;

    if (activeKeyEl && activeKeyEl !== element && activeKeyEl !== activePointerEl) {
      activeKeyEl.classList.remove('is-press-lit');
    }
    const size = glowRadiusFor(element);
    element.style.setProperty('--press-x', '50%');
    element.style.setProperty('--press-y', '50%');
    element.style.setProperty('--press-size', `${size}px`);
    element.classList.add('is-press-lit');
    activeKeyEl = element;
  };

  const handleKeyUp = (event: Event) => {
    const keyEvent = event as KeyboardEvent;
    if (keyEvent.key !== ' ' && keyEvent.key !== 'Enter') return;
    clearKeyGlow();
  };

  const captureOptions = { capture: true } as const;
  root.addEventListener('pointerdown', handlePointerDown, captureOptions);
  root.addEventListener('keydown', handleKeyDown, captureOptions);
  root.addEventListener('keyup', handleKeyUp, captureOptions);
  releaseTarget.addEventListener('pointerup', clearPointerGlow, captureOptions);
  releaseTarget.addEventListener('pointercancel', clearPointerGlow, captureOptions);
  if (view) view.addEventListener('blur', clearAllGlow);

  return {
    dispose() {
      root.removeEventListener('pointerdown', handlePointerDown, captureOptions);
      root.removeEventListener('keydown', handleKeyDown, captureOptions);
      root.removeEventListener('keyup', handleKeyUp, captureOptions);
      releaseTarget.removeEventListener('pointerup', clearPointerGlow, captureOptions);
      releaseTarget.removeEventListener('pointercancel', clearPointerGlow, captureOptions);
      if (view) view.removeEventListener('blur', clearAllGlow);
      clearAllGlow();
    },
  };
}
