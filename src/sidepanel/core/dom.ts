import { escape, isNil, trim } from 'lodash-es';
import { icon } from '../icons.ts';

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
  setTimeout(() => element.remove?.(), kind === 'error' ? 5500 : 2800);
}

export function renderIcon(container: Pick<Element, 'innerHTML'> | null | undefined, name = 'file') {
  if (container) container.innerHTML = icon(name);
}
