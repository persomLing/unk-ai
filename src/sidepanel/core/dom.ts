import { escape, isNil, trim } from 'lodash-es';
import { icon } from '../icons.ts';
import { allowsMotion, playMotion } from './motion.ts';

export const $ = <ElementType extends Element = HTMLElement>(selector: string): ElementType | null => document.querySelector<ElementType>(selector);

export function text(value: unknown) {
  return isNil(value) ? '' : trim(String(value));
}

export function escapeHtml(value: unknown) {
  return escape(text(value));
}

export function toast(message: unknown, kind = '') {
  const region = $('#toast-region');
  if (!region) return;
  const label = text(message);
  for (const existing of region.querySelectorAll?.('.toast') || []) {
    if (existing.textContent === label) existing.remove?.();
  }
  while ((region.children?.length || 0) >= 2) region.firstElementChild?.remove?.();
  const element = document.createElement('div');
  element.className = `toast ${kind}`.trim();
  element.textContent = label;
  region.append(element);
  setTimeout(() => {
    if (element.isConnected === false) return;
    const remove = () => element.remove?.();
    if (!allowsMotion(element)) {
      remove();
      return;
    }
    element.classList?.add?.('is-leaving');
    const animation = playMotion(
      element,
      'toast-leave',
      [
        { opacity: 1, transform: 'translateY(0) scale(1)' },
        { opacity: 0, transform: 'translateY(-4px) scale(0.96)' },
      ],
      { duration: 130, fill: 'forwards' },
    );
    if (animation?.finished) animation.finished.then(remove, remove);
    else remove();
  }, kind === 'error' ? 5500 : 2800);
}

export function renderIcon(container: Pick<Element, 'innerHTML'> | null | undefined, name = 'file') {
  if (container) container.innerHTML = icon(name);
}
