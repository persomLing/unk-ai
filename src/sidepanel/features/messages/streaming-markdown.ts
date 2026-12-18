import { renderMarkdownTail } from '../../../utils/markdown.ts';
import { syncChildren } from './dom-reconcile.ts';

interface Prefix {
  source: string;
  key: string;
  offset: number;
  lastStable: ChildNode | null;
  references: boolean;
}

interface TailPaint extends Prefix {
  fragment: DocumentFragment;
  boundary: Comment | null;
  nextOffset: number;
}

const MIN_STREAM_LENGTH = 1200;
const prefixes = new WeakMap<HTMLElement, Prefix>();

export function clearMarkdownPrefix(container: HTMLElement): void {
  prefixes.delete(container);
}

/** Prepare the uncommitted suffix. The caller still sanitizes and decorates all new markup. */
export function prepareMarkdownTail(
  container: HTMLElement, source: string, key: string, sanitize: (html: string) => string,
): TailPaint | null {
  const cached = prefixes.get(container);
  const previous = cached?.key === key && source.startsWith(cached.source)
    && (!cached.lastStable || cached.lastStable.parentNode === container) ? cached : undefined;

  // Display math can consume earlier source lines. Reference definitions can resolve earlier links.
  if (source.length < MIN_STREAM_LENGTH || source.includes('$') || previous?.references) {
    if (!previous?.references) clearMarkdownPrefix(container);
    return null;
  }
  const offset = previous?.offset ?? 0;
  const rendered = renderMarkdownTail(source.slice(offset));
  if (offset && rendered.references) {
    prefixes.set(container, { source, key, offset: 0, lastStable: null, references: true });
    return null;
  }

  const document = container.ownerDocument;
  const template = document.createElement('template');
  template.innerHTML = sanitize(rendered.tailHtml);
  const fragment = template.content;
  let boundary: Comment | null = null;
  if (rendered.offset) {
    const head = document.createElement('template');
    head.innerHTML = sanitize(rendered.stableHtml);
    boundary = document.createComment('');
    head.content.append(boundary);
    fragment.prepend(head.content);
  }
  return {
    source, key, offset, lastStable: previous?.lastStable ?? null, references: rendered.references,
    fragment, boundary, nextOffset: offset + rendered.offset,
  };
}

/** Leave the already committed DOM in place, including focus, selections and scroll offsets. */
export function reconcileMarkdownTail(container: HTMLElement, paint: TailPaint, canCommit: boolean): void {
  const { fragment, boundary } = paint;
  let count = 0;
  if (boundary?.parentNode === fragment) {
    if (canCommit) {
      for (let node = fragment.firstChild; node && node !== boundary; node = node.nextSibling) count++;
    }
    boundary.remove();
  }

  let lastStable = paint.lastStable;
  const firstTail = () => lastStable ? lastStable.nextSibling : container.firstChild;
  syncChildren(container, fragment, firstTail());
  for (let i = 0; i < count; i++) lastStable = firstTail();
  prefixes.set(container, {
    source: paint.source, key: paint.key, offset: count ? paint.nextOffset : paint.offset,
    lastStable, references: paint.references,
  });
}
