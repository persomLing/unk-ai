type MotionElement = Pick<Element, 'ownerDocument' | 'animate'>;

const EASE_OUT = 'cubic-bezier(.2,.75,.25,1)';

export function allowsMotion(node: MotionElement | null | undefined) {
  const view = node?.ownerDocument?.defaultView;
  return Boolean(node?.animate && !view?.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
}

export function playMotion(node: MotionElement | null | undefined, name: string, keyframes: Keyframe[] | PropertyIndexedKeyframes, options: KeyframeAnimationOptions) {
  if (!allowsMotion(node)) return null;
  const animation = node!.animate(keyframes, { easing: EASE_OUT, ...options });
  animation.id = name;
  return animation;
}

export function reveal(node: MotionElement | null | undefined, name: string, { distance = 0, scale = 1, delay = 0, duration = 180 } = {}) {
  return playMotion(node, name, [
    { opacity: 0, translate: `0 ${distance}px`, scale },
    { opacity: 1, translate: '0 0', scale: 1 },
  ], { duration, delay, fill: 'backwards' });
}

export function tickNumber(node: (MotionElement & Pick<Node, 'textContent'>) | null | undefined, value: unknown) {
  if (!node) return;
  const prev = node.textContent ?? '';
  const next = String(value ?? '');
  if (prev === next) return;

  const el = node as MotionElement & Element;
  const doc = el.ownerDocument;
  if (prev === '' || !allowsMotion(el) || !doc?.createElement || typeof el.replaceChildren !== 'function') {
    node.textContent = next;
    return;
  }

  if (!/\d/.test(next)) {
    node.textContent = next;
    playMotion(el, 'odometer-tick', [
      { opacity: 0.35, transform: 'translateY(5px)' },
      { opacity: 1, transform: 'translateY(0)' },
    ], { duration: 170 });
    return;
  }

  const prevMatch = prev.match(/-?\d+(?:\.\d+)?/);
  const nextMatch = next.match(/-?\d+(?:\.\d+)?/);
  const prevNum = prevMatch ? Number(prevMatch[0]) : NaN;
  const nextNum = nextMatch ? Number(nextMatch[0]) : NaN;
  const direction = Number.isFinite(prevNum) && Number.isFinite(nextNum) && nextNum < prevNum ? -1 : 1;

  const prevDigits = [...prev].filter(ch => /\d/.test(ch));
  const nextDigits = [...next].filter(ch => /\d/.test(ch));
  const children: Array<Node | string> = [];
  const changedDigits: MotionElement[] = [];
  let digitCursor = 0;

  for (const ch of next) {
    if (/\d/.test(ch)) {
      const clip = doc.createElement('span');
      clip.className = 'motion-digit-clip';
      const inner = doc.createElement('span');
      inner.className = 'motion-digit';
      inner.textContent = ch;
      clip.append(inner);
      children.push(clip);

      const fromRight = nextDigits.length - 1 - digitCursor;
      const prevDigit = prevDigits[prevDigits.length - 1 - fromRight];
      if (prevDigit !== ch) changedDigits.push(inner);
      digitCursor += 1;
    } else {
      children.push(typeof doc.createTextNode === 'function' ? doc.createTextNode(ch) : ch);
    }
  }

  el.replaceChildren(...children);
  for (const span of changedDigits) {
    playMotion(
      span,
      'digit-roll',
      [
        { opacity: 0.25, transform: `translateY(${direction * 65}%)` },
        { opacity: 1, transform: 'translateY(0)' },
      ],
      { duration: 190 },
    );
  }
}
