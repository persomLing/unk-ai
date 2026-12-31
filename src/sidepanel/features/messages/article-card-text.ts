import type { ArticleCardAnchor } from '../../../types/domain.ts';
import { articleTextSnapshot } from './article-text.ts';

const cards = {
  quiz: '.reading-quiz-card', example: '.reading-example-card', steps: '.reading-steps-card', svg: '.svg-vis-card',
};
const fields = {
  quiz: '.reading-quiz-question, .reading-quiz-hint, .reading-quiz-option, .reading-reveal-answer, .reading-reveal-explanation',
  example: '.reading-example-head strong, .reading-example-sub, .reading-example-body p, .reading-example-takeaway',
  steps: '.reading-card-title, .reading-card-subtitle, .reading-step-title, .reading-step-summary, .reading-step-meta',
  svg: 'text',
};

// Only the live expansion of a rendered answer may refer back to its source card.
const previews = new WeakMap<HTMLDialogElement, HTMLElement>();
export function bindArticleSvgPreview(dialog: HTMLDialogElement, card: HTMLElement) {
  previews.set(dialog, card);
}

export function articleCardAt(element: Element | null | undefined) {
  const dialog = element?.closest<HTMLDialogElement>('.svg-preview-dialog');
  if (dialog) {
    const source = dialog.open && previews.get(dialog);
    return source && element?.closest('.svg-preview-canvas') ? { source, content: dialog, kind: 'svg' as const, dialog } : null;
  }
  for (const kind of Object.keys(cards) as ArticleCardAnchor['kind'][]) {
    const source = element?.closest<HTMLElement>(cards[kind]);
    if (source) return { source, content: source, kind, dialog: null };
  }
  return null;
}

export function cardAnchor(body: Element, card: NonNullable<ReturnType<typeof articleCardAt>>): ArticleCardAnchor {
  return { version: 1, kind: card.kind, index: [...body.querySelectorAll(cards[card.kind])].indexOf(card.source) };
}

export function cardForAnchor(body: Element, anchor: ArticleCardAnchor) {
  return body.querySelectorAll<HTMLElement>(cards[anchor.kind])[anchor.index];
}

/** Keep offsets local to the card. Its controls, markup and hidden answers never enter the prose snapshot. */
export function cardTextSnapshot(card: HTMLElement, kind: ArticleCardAnchor['kind']) {
  const visibleFields = new Set<Element>();
  for (const field of card.querySelectorAll(fields[kind])) {
    if (field.closest('[hidden], [aria-hidden="true"], [data-step-state="hidden"], [data-say-state="hidden"]')) continue;
    if (field.closest('details:not([open])') && !field.closest('summary')) continue;
    if (kind === 'svg' && (!field.closest('.svg-vis-stage, .svg-preview-canvas')
      || field.closest('defs, marker, mask, clipPath, symbol, pattern') || field.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) === false)) continue;
    visibleFields.add(field);
  }
  const snapshot = articleTextSnapshot(card, node => {
    if (node?.nodeType === 1) return (node as Element).matches('style, title, desc, script, .svg-vis-source, .svg-vis-header, .svg-vis-stepper, .svg-preview-header, .svg-preview-stepper, [hidden], [data-step-state="hidden"], [data-say-state="hidden"]');
    const field = node?.parentElement?.closest(fields[kind]);
    return !field || !visibleFields.has(field);
  });
  return snapshot?.nodes.length ? snapshot : null;
}
