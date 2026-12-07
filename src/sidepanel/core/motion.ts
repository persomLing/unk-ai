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
  const next = String(value ?? '');
  const changed = node.textContent !== '' && node.textContent !== next;
  node.textContent = next;
  if (changed) {
    playMotion(node, 'odometer-tick', [
      { opacity: 0.35, transform: 'translateY(5px)' },
      { opacity: 1, transform: 'translateY(0)' },
    ], { duration: 170 });
  }
}
