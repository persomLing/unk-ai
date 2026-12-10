import { icon } from '../../icons.ts';

export type SvgMotion = 'paused' | 'playing';

export const SVG_MOTION_ICONS = Object.freeze({ play: icon('play'), pause: icon('pause') });

/** Self-contained so the offline export can embed the same controls. */
export function createSvgMotionControls(icons: typeof SVG_MOTION_ICONS) {
  const action = 'toggle-svg-motion';
  const buttonSelector = `[data-action="${action}"]`;

  function preferredState(view: Pick<Window, 'matchMedia'> | null): SvgMotion {
    return view?.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'paused' : 'playing';
  }

  function setState(root: HTMLElement, motion: SvgMotion, button = root.querySelector<HTMLButtonElement>(buttonSelector)) {
    if (!button) return;
    const paused = motion === 'paused';
    const label = paused ? '播放动效' : '暂停动效';
    root.setAttribute('data-svg-motion', motion);
    button.innerHTML = paused ? icons.play : icons.pause;
    button.title = label;
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-pressed', String(paused));
  }

  function toggleState(root: HTMLElement, button?: HTMLButtonElement): SvgMotion | null {
    const current = root.getAttribute('data-svg-motion');
    if (current !== 'paused' && current !== 'playing') return null;
    const next = current === 'paused' ? 'playing' : 'paused';
    setState(root, next, button);
    return next;
  }

  return { action, buttonSelector, preferredState, setState, toggleState };
}
