import { allowsMotion } from '../sidepanel/core/motion.ts';

type ThemeDocument = Pick<Document, 'documentElement' | 'defaultView'>;
type ThemeButton = Pick<HTMLElement, 'dataset' | 'innerHTML' | 'title' | 'setAttribute'>;
type ViewTransitionLike = { ready?: Promise<unknown>; finished?: Promise<unknown> };
type ViewTransitionDocument = ThemeDocument & {
  startViewTransition?: (updateCallback: () => void) => ViewTransitionLike;
};
type TransitionableButton = ThemeButton & Partial<HTMLElement>;

const vtSeq = new WeakMap<object, number>();
let maskSeq = 0;

function renderThemeGlyph(theme: 'light' | 'dark'): string {
  const maskId = `theme-eclipse-mask-${++maskSeq}`;
  return `<svg class="icon theme-glyph" data-state="${theme}" viewBox="0 0 24 24" aria-hidden="true">` +
    `<mask id="${maskId}" maskUnits="userSpaceOnUse">` +
    `<rect x="-12" y="-12" width="48" height="48" fill="white"/>` +
    `<circle class="theme-glyph-cut" cx="12" cy="12" r="4.5" fill="black"/>` +
    `</mask>` +
    `<circle class="theme-glyph-sun" cx="12" cy="12" r="5" fill="currentColor" stroke="none" mask="url(#${maskId})"/>` +
    `<g class="theme-glyph-rays" fill="none" stroke="currentColor" stroke-linecap="round">` +
    `<line x1="12" y1="2.2" x2="12" y2="4.2"/>` +
    `<line x1="12" y1="19.8" x2="12" y2="21.8"/>` +
    `<line x1="4.93" y1="4.93" x2="6.34" y2="6.34"/>` +
    `<line x1="17.66" y1="17.66" x2="19.07" y2="19.07"/>` +
    `<line x1="2.2" y1="12" x2="4.2" y2="12"/>` +
    `<line x1="19.8" y1="12" x2="21.8" y2="12"/>` +
    `<line x1="4.93" y1="19.07" x2="6.34" y2="17.66"/>` +
    `<line x1="17.66" y1="6.34" x2="19.07" y2="4.93"/>` +
    `</g>` +
    `</svg>`;
}

export function paintTheme(document: ThemeDocument, button: ThemeButton | null | undefined, value: unknown, remember = true): void {
  const theme = value === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = theme;
  if (button?.dataset.themeIcon === theme) return;
  if (remember) {
    try { document.defaultView!.localStorage.setItem('theme', theme); } catch {}
  }
  if (!button) return;
  const dark = theme === 'dark';
  button.dataset.themeIcon = theme;
  const btnEl = button as TransitionableButton;
  const existing = typeof btnEl.querySelector === 'function' ? btnEl.querySelector<HTMLElement>('.theme-glyph') : null;
  if (existing) {
    existing.dataset.state = theme;
  } else {
    button.innerHTML = renderThemeGlyph(theme);
  }
  button.title = dark ? '切换为亮色模式' : '切换为暗色模式';
  button.setAttribute('aria-label', button.title);
}

export function transitionTheme(document: ThemeDocument, button: ThemeButton | null | undefined, value: unknown): void {
  const theme = value === 'dark' ? 'dark' : 'light';
  if (!button || button.dataset.themeIcon === theme) {
    paintTheme(document, button, theme);
    return;
  }

  const prevTheme = button.dataset.themeIcon;
  const hadTheme = prevTheme === 'light' || prevTheme === 'dark';
  const btnEl = button as TransitionableButton;
  const doc = document as ViewTransitionDocument;
  const win = document.defaultView;
  const rootEl = document.documentElement as HTMLElement;
  const canViewTransition = Boolean(
    hadTheme &&
    typeof doc.startViewTransition === 'function' &&
    allowsMotion(btnEl as Element) &&
    typeof btnEl.getBoundingClientRect === 'function' &&
    typeof rootEl.animate === 'function' &&
    win,
  );

  if (!canViewTransition) {
    paintTheme(document, button, theme);
    return;
  }

  const rect = btnEl.getBoundingClientRect!();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const maxRadius = Math.hypot(
    Math.max(cx, win!.innerWidth - cx),
    Math.max(cy, win!.innerHeight - cy),
  );

  const seq = (vtSeq.get(rootEl) ?? 0) + 1;
  vtSeq.set(rootEl, seq);
  if (rootEl.dataset) rootEl.dataset.themeVt = 'true';
  else rootEl.setAttribute?.('data-theme-vt', 'true');

  const clearVt = () => {
    if (vtSeq.get(rootEl) !== seq) return;
    if (rootEl.dataset) delete rootEl.dataset.themeVt;
    rootEl.removeAttribute?.('data-theme-vt');
  };

  try {
    const vt = doc.startViewTransition!(() => {
      paintTheme(document, button, theme);
    });
    void vt.ready?.then(
      () => {
        if (vtSeq.get(rootEl) !== seq) return;
        rootEl.animate(
          {
            clipPath: [
              `circle(0px at ${cx}px ${cy}px)`,
              `circle(${maxRadius}px at ${cx}px ${cy}px)`,
            ],
          },
          {
            duration: 420,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
            pseudoElement: '::view-transition-new(root)',
          },
        );
      },
      () => {},
    );
    if (vt.finished) {
      void vt.finished.then(clearVt, clearVt);
    } else {
      clearVt();
    }
  } catch {
    clearVt();
    paintTheme(document, button, theme);
  }
}
