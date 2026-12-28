type TimeoutHandle = ReturnType<typeof setTimeout>;

import { allowsMotion, playMotion } from '../../core/motion.ts';
import { icon } from '../../icons.ts';

const pending = new WeakMap<HTMLButtonElement, TimeoutHandle>();
const activeSwaps = new WeakMap<HTMLButtonElement, () => void>();

function findSourceIcon(button: HTMLElement): HTMLElement | null {
  const children = button.children as Iterable<Element> | undefined;
  if (children && typeof children[Symbol.iterator] === 'function') {
    for (const child of children) {
      if (!child.classList?.contains('copy-icon-out')) return child as HTMLElement;
    }
  }
  return (button.firstElementChild as HTMLElement | null) ?? null;
}

function swapIcon(button: HTMLButtonElement, nextHtml: string, { drawCheck = false } = {}): void {
  activeSwaps.get(button)?.();

  const container = button.querySelector?.<HTMLElement>('[data-copy-icon]') ?? button;
  const source = findSourceIcon(container);
  if (
    !allowsMotion(button) ||
    typeof container.append !== 'function' ||
    !source ||
    typeof source.cloneNode !== 'function'
  ) {
    container.innerHTML = nextHtml;
    return;
  }

  const outgoing = source.cloneNode(true) as HTMLElement;
  outgoing.classList?.add('copy-icon-out');
  outgoing.setAttribute?.('aria-hidden', 'true');

  container.innerHTML = nextHtml;
  const incoming = findSourceIcon(container);
  container.append(outgoing);
  button.classList?.add('is-copy-swapping');

  const outAnim = playMotion(
    outgoing,
    'copy-icon-out',
    [
      { opacity: 1, transform: 'scale(1) rotate(0deg)' },
      { opacity: 0, transform: 'scale(0.72) rotate(-10deg)' },
    ],
    { duration: 100, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'forwards' },
  );

  const inAnim = incoming
    ? playMotion(
      incoming,
      'copy-icon-in',
      drawCheck
        ? [{ opacity: 0, transform: 'scale(0.85)' }, { opacity: 1, transform: 'scale(1)' }]
        : [
          { opacity: 0, transform: 'scale(0.8) rotate(8deg)' },
          { opacity: 1, transform: 'scale(1) rotate(0deg)' },
        ],
      {
        duration: drawCheck ? 130 : 140,
        delay: drawCheck ? 0 : 15,
        easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        fill: 'backwards',
      },
    )
    : null;

  const strokeNode = drawCheck
    ? (incoming?.querySelector?.('path, polyline') as (Element & { style?: CSSStyleDeclaration }) | null)
    : null;
  let strokeAnim: Animation | null = null;
  if (strokeNode && strokeNode.style) {
    strokeNode.style.strokeDasharray = '24';
    strokeAnim = playMotion(
      strokeNode,
      'copy-check-draw',
      [{ strokeDashoffset: '24' }, { strokeDashoffset: '0' }],
      { duration: 180, delay: 0, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'backwards' },
    );
  }

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    if (activeSwaps.get(button) === cleanup) activeSwaps.delete(button);
    outAnim?.cancel?.();
    inAnim?.cancel?.();
    strokeAnim?.cancel?.();
    if (strokeNode?.style) strokeNode.style.strokeDasharray = '';
    outgoing.remove?.();
    button.classList?.remove('is-copy-swapping');
  };
  activeSwaps.set(button, cleanup);

  const finished = [outAnim?.finished, inAnim?.finished, strokeAnim?.finished].filter(
    (promise): promise is Promise<Animation> => Boolean(promise),
  );
  if (finished.length > 0) {
    void Promise.allSettled(finished).then(() => cleanup(), () => cleanup());
  } else {
    cleanup();
  }
}

export function showCopied(button: HTMLButtonElement, { lock = false } = {}): void {
  clearTimeout(pending.get(button));
  activeSwaps.get(button)?.();
  if (button.dataset) button.dataset.copied = 'true';
  if (lock) button.disabled = true;
  button.classList?.add('is-copied');
  swapIcon(button, icon('check'), { drawCheck: true });
  const timer = setTimeout(() => {
    pending.delete(button);
    if (button.isConnected) {
      if (button.dataset) delete button.dataset.copied;
      if (lock) button.disabled = false;
      button.classList?.remove('is-copied');
      swapIcon(button, icon('copy'));
    }
  }, 1500);
  (timer as unknown as { unref?: () => void }).unref?.();
  pending.set(button, timer);
}
