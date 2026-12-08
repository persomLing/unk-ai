import type { createFloatingWindow, WindowRect } from './floating-window.ts';

type DockState = 'expanded' | 'expanding' | 'collapsing' | 'docked';
type DockActivity = 'idle' | 'thinking' | 'preparing' | 'answering';
type DockOptions = {
  element?: HTMLElement | null; document?: Document; geometry?: Pick<ReturnType<typeof createFloatingWindow>, 'rect' | 'restoreRect'>;
  iconMarkup?: string; onCollapse?(): void; onExpand?(): void; getBusy?(): boolean;
  getDetachedLabel?(): string | boolean; getActivity?(): string; getUnread?(): boolean;
  onHostHiddenChange?(hidden: boolean): void;
};
type LauncherPointer = { pointerId: number; startX: number; startY: number; startTop: number; dragging: boolean };
type TransitionSpec = [HTMLElement, Keyframe[]];

const LAUNCHER_SIZE = 48;
const EDGE_DISTANCE = 24;
const DRAG_DISTANCE = 24;
const INSET = 10;
const LAUNCHER_GAP = 8;
const ANIMATION_MS = 260;
const LAUNCHER_DRAG_THRESHOLD = 4;

/** Collapse one floating view without changing its conversation or execution. */
export function createFloatingChatDock({ element, document = element?.ownerDocument, geometry,
  iconMarkup = '', onCollapse, onExpand, getBusy = () => false, getDetachedLabel = () => '',
  getActivity = () => 'answering', getUnread = () => false, onHostHiddenChange }: DockOptions = {}) {
  if (!document?.body || !element || !geometry?.rect || !geometry?.restoreRect) {
    throw new TypeError('追问收起需要浮窗、尺寸控制和文档。');
  }
  const view = document.defaultView;
  const launcher = document.createElement('button');
  launcher.type = 'button';
  launcher.className = 'selection-chat-launcher';
  launcher.innerHTML = iconMarkup;
  launcher.setAttribute('aria-label', '展开单独追问');
  if (element.id) launcher.setAttribute('aria-controls', element.id);
  launcher.style.position = 'fixed';
  launcher.style.right = `${INSET}px`;
  launcher.style.width = `${LAUNCHER_SIZE}px`;
  launcher.style.height = `${LAUNCHER_SIZE}px`;
  launcher.hidden = true;
  document.body.appendChild(launcher);

  let state: DockState = 'expanded';
  let hostHidden = false;
  let savedRect: WindowRect | null = null;
  let savedFocus: (HTMLElement & { disabled?: boolean }) | null = null;
  let disposed = false;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | number | null = null;
  let finishCurrent: (() => void) | null = null;
  let launcherTop: number | null = null;
  let launcherPointer: LauncherPointer | null = null;
  let draggedPointerId: number | null = null;
  let launcherMoveFrame: number | null = null;
  let pendingLauncherTop: number | null = null;
  const scheduleLauncherFrame = typeof view?.requestAnimationFrame === 'function'
    ? (callback: FrameRequestCallback) => view.requestAnimationFrame(callback)
    : null;
  const cancelLauncherFrame = typeof view?.cancelAnimationFrame === 'function'
    ? (id: number) => view.cancelAnimationFrame(id)
    : () => {};
  const listeners = new AbortController();
  const { signal } = listeners;
  const animations = new Set<Animation>();
  const initialInert = element!.inert;
  const setTimer = view?.setTimeout?.bind(view) || globalThis.setTimeout;
  const clearTimer = view?.clearTimeout?.bind(view) || globalThis.clearTimeout;
  const finite = (value: unknown, fallback: number) => Number.isFinite(Number(value)) ? Number(value) : fallback;

  function setState(next: DockState) {
    state = next;
    element!.dataset.dockState = next;
    launcher.dataset.state = next;
    launcher.setAttribute('aria-expanded', String(next === 'expanded' || next === 'expanding'));
  }
  function availableTop(desired: number, size: number, minimum: number, maximum: number) {
    const occupied: { top: number; bottom: number }[] = [];
    for (const node of document!.querySelectorAll?.<HTMLButtonElement>('.selection-chat-launcher') || []) {
      if (node === launcher || node.hidden || node.style.display === 'none') continue;
      const computed = view?.getComputedStyle?.(node);
      if (computed?.display === 'none' || computed?.visibility === 'hidden') continue;
      const bounds = node.getBoundingClientRect();
      // Use the layout slot, so another launcher's scale animation cannot shrink its reservation.
      const top = finite(parseFloat(node.style.top), bounds.top);
      const height = finite(parseFloat(node.style.height), bounds.height);
      if (Number.isFinite(top) && height > 0) occupied.push({ top, bottom: top + height });
    }
    const clamp = (value: number) => Math.max(minimum, Math.min(value, maximum));
    const target = clamp(desired);
    const candidates = new Set([target, minimum, maximum]);
    for (const slot of occupied) {
      candidates.add(clamp(slot.top - size - LAUNCHER_GAP));
      candidates.add(clamp(slot.bottom + LAUNCHER_GAP));
    }
    const ordered = [...candidates].sort((a, b) => Math.abs(a - target) - Math.abs(b - target) || a - b);
    return ordered.find(top => occupied.every(slot =>
      top + size + LAUNCHER_GAP <= slot.top || top >= slot.bottom + LAUNCHER_GAP)) ?? target;
  }
  function positionLauncher(rect: WindowRect | null = savedRect || geometry!.rect(), preferredTop = launcherTop) {
    const height = Math.max(1, finite(view?.innerHeight, document!.documentElement?.clientHeight || 1));
    const width = Math.max(1, finite(view?.innerWidth, document!.documentElement?.clientWidth || 1));
    const size = Math.min(LAUNCHER_SIZE, width, height);
    const insetY = Math.min(INSET, Math.max(0, (height - size) / 2));
    const insetX = Math.min(INSET, Math.max(0, (width - size) / 2));
    const desiredTop = Number.isFinite(preferredTop) ? preferredTop! : rect!.top + rect!.height / 2 - size / 2;
    const top = availableTop(desiredTop, size, insetY, height - size - insetY);
    launcher.style.right = `${insetX}px`;
    launcher.style.top = `${top}px`;
    launcher.style.width = `${size}px`;
    launcher.style.height = `${size}px`;
    return { left: width - size - insetX, top, width: size, height: size };
  }
  function sync() {
    if (disposed) return;
    if (!hostHidden && state === 'docked' && !launcherPointer) positionLauncher();
    const busy = Boolean(getBusy());
    const phase = getActivity();
    const activity: DockActivity = busy ? ['thinking', 'answering', 'preparing'].includes(phase) ? phase as DockActivity : 'preparing' : 'idle';
    const unread = !busy && Boolean(getUnread());
    const detached = getDetachedLabel();
    launcher.dataset.busy = String(busy);
    launcher.dataset.activity = activity;
    launcher.dataset.unread = String(unread);
    launcher.dataset.detached = String(Boolean(detached));
    const progressLabel = { preparing: '正在准备回答', thinking: '正在思考', answering: '正在回答' };
    const description = [busy ? `${progressLabel[activity as Exclude<DockActivity, 'idle'>]}，收起后会继续` : unread ? '回答已完成，待查看' : '',
      typeof detached === 'string' ? detached : detached ? '已解除跟随当前对话' : ''].filter(Boolean).join('；');
    launcher.title = ['展开单独追问', '上下拖动调整位置', description].filter(Boolean).join(' · ');
    launcher.setAttribute('aria-description', ['可用上、下方向键移动图标', description].filter(Boolean).join('。'));
  }
  function cancelTransition() {
    generation += 1;
    if (timer !== null) clearTimer(timer as Parameters<typeof clearTimer>[0]);
    timer = null;
    finishCurrent = null;
    for (const animation of animations) { try { animation.cancel(); } catch {} }
    animations.clear();
  }
  function transition(specs: TransitionSpec[], complete: () => void) {
    const owner = generation;
    let pending = 0;
    let completed = false;
    const finish = () => {
      if (disposed || owner !== generation || completed) return;
      completed = true;
      if (timer !== null) clearTimer(timer as Parameters<typeof clearTimer>[0]);
      timer = null;
      finishCurrent = null;
      for (const animation of animations) { try { animation.cancel(); } catch {} }
      animations.clear();
      complete();
    };
    finishCurrent = finish;
    const reducedMotion = view?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    if (!reducedMotion) {
      for (const [target, frames] of specs) {
        if (typeof target.animate !== 'function') continue;
        try {
          const animation = target.animate(frames, { duration: ANIMATION_MS,
            easing: 'cubic-bezier(.22, 1, .36, 1)', fill: 'both' });
          animations.add(animation);
          pending += 1;
          Promise.resolve(animation.finished).catch(() => {}).then(() => {
            pending -= 1;
            if (!pending) finish();
          });
        } catch { /* A missing animation implementation must not leave the view stuck. */ }
      }
    }
    if (!pending) finish();
    else timer = setTimer(finish, ANIMATION_MS + 80);
  }
  function animationFrames(rect: WindowRect, dockRect: WindowRect): Keyframe[] {
    const dx = dockRect.left + dockRect.width / 2 - rect.left - rect.width / 2;
    const dy = dockRect.top + dockRect.height / 2 - rect.top - rect.height / 2;
    const transform = `translate(${dx}px, ${dy}px) scale(${dockRect.width / rect.width}, ${dockRect.height / rect.height})`;
    return [
      { transform: 'translate(0, 0) scale(1, 1)', transformOrigin: 'center center', opacity: 1 },
      { transform, transformOrigin: 'center center', opacity: 0 },
    ];
  }
  function collapse() {
    if (disposed || hostHidden || state === 'docked' || state === 'collapsing') return false;
    const reversing = state === 'expanding';
    cancelTransition();
    if (!reversing || !savedRect) savedRect = { ...geometry!.rect() };
    if (element!.contains(document!.activeElement)) savedFocus = document!.activeElement as typeof savedFocus;
    const dockRect = positionLauncher(savedRect);
    launcher.hidden = false;
    element!.inert = true;
    setState('collapsing');
    sync();
    transition([
      [element!, animationFrames(savedRect!, dockRect)],
      [launcher, [{ opacity: 0, transform: 'scale(.6)' }, { opacity: 1, transform: 'scale(1)' }]],
    ], () => {
      element!.hidden = true;
      setState('docked');
    });
    if (savedFocus) launcher.focus?.({ preventScroll: true });
    onCollapse?.();
    return true;
  }
  function expand() {
    if (disposed || hostHidden || state === 'expanded' || state === 'expanding') return false;
    endLauncherDrag();
    cancelTransition();
    element!.hidden = false;
    geometry!.restoreRect(savedRect);
    const rect = geometry!.rect();
    const dockRect = positionLauncher(rect);
    launcher.hidden = false;
    element!.inert = true;
    setState('expanding');
    sync();
    transition([
      [element!, animationFrames(rect, dockRect).reverse()],
      [launcher, [{ opacity: 1, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(.6)' }]],
    ], () => {
      launcher.hidden = true;
      setState('expanded');
      if (hostHidden) return;
      element!.inert = initialInert;
      onExpand?.();
      if (disposed || hostHidden) return;
      const focus = element!.contains(savedFocus) ? savedFocus : element!.querySelector('textarea');
      if (!focus?.disabled) focus?.focus?.({ preventScroll: true });
    });
    return true;
  }
  function handleDragEnd({ rect, deltaX }: { rect?: WindowRect & { right?: number }; deltaX?: number } = {}) {
    if (disposed || hostHidden || state !== 'expanded' || !rect || !Number.isFinite(deltaX) || deltaX! < DRAG_DISTANCE) return false;
    const width = finite(view?.innerWidth, document!.documentElement?.clientWidth || 1);
    const right = finite(rect.right, rect.left + rect.width);
    if (!Number.isFinite(right) || width - right > EDGE_DISTANCE) return false;
    return collapse();
  }

  function flushLauncherDrag({ apply = true } = {}) {
    if (launcherMoveFrame !== null) {
      cancelLauncherFrame(launcherMoveFrame);
      launcherMoveFrame = null;
    }
    if (pendingLauncherTop === null) return;
    const targetTop = pendingLauncherTop;
    pendingLauncherTop = null;
    if (apply && !disposed && !hostHidden && state === 'docked') {
      launcherTop = positionLauncher(savedRect, targetTop).top;
    }
  }

  function endLauncherDrag(event?: PointerEvent) {
    if (!launcherPointer || event?.pointerId !== undefined && event.pointerId !== launcherPointer.pointerId) return;
    const { pointerId, dragging } = launcherPointer;
    flushLauncherDrag({ apply: !disposed && dragging && event?.type !== 'pointercancel' });
    launcherPointer = null;
    if (!dragging) return;
    delete launcher.dataset.dragging;
    draggedPointerId = pointerId;
    try { launcher.releasePointerCapture(pointerId); } catch {}
  }

  function startLauncherDrag(event: PointerEvent) {
    if (hostHidden || state !== 'docked' || launcherPointer || event.isPrimary === false || event.button !== 0) return;
    if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
    draggedPointerId = null;
    launcherPointer = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY,
      startTop: finite(parseFloat(launcher.style.top), 0), dragging: false };
  }

  function moveLauncherPointer(event: PointerEvent) {
    const current = launcherPointer;
    if (!current || event.pointerId !== current.pointerId) return;
    if (event.pointerType === 'mouse' && (event.buttons & 1) === 0) { endLauncherDrag(event); return; }
    const deltaX = event.clientX - current.startX;
    const deltaY = event.clientY - current.startY;
    if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY)) return;
    if (!current.dragging) {
      if (Math.max(Math.abs(deltaX), Math.abs(deltaY)) < LAUNCHER_DRAG_THRESHOLD) return;
      current.dragging = true;
      launcher.dataset.dragging = 'true';
      try { launcher.setPointerCapture(event.pointerId); } catch {}
    }
    pendingLauncherTop = current.startTop + deltaY;
    if (scheduleLauncherFrame) {
      if (launcherMoveFrame === null) {
        launcherMoveFrame = scheduleLauncherFrame(() => {
          launcherMoveFrame = null;
          if (!disposed && launcherPointer === current) flushLauncherDrag({ apply: true });
        });
      }
    } else {
      flushLauncherDrag({ apply: true });
    }
    if (event.cancelable) event.preventDefault();
  }

  function moveLauncherByKey(event: KeyboardEvent) {
    if (hostHidden || state !== 'docked' || launcherPointer || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    const delta = event.key === 'ArrowUp' ? -20 : 20;
    launcherTop = positionLauncher(savedRect, parseFloat(launcher.style.top) + delta).top;
    event.preventDefault();
    event.stopPropagation();
  }

  function setHostHidden(hidden: boolean) {
    if (disposed || hostHidden === hidden) return false;
    endLauncherDrag();
    hostHidden = hidden;
    if (hidden) {
      finishCurrent?.();
      if (state === 'expanded') {
        savedRect = { ...geometry!.rect() };
        // Settle any window drag or resize while the visible rectangle is available.
        geometry!.restoreRect(savedRect);
      }
    }
    const docked = state === 'docked';
    element!.hidden = hidden || docked;
    element!.inert = hidden || docked || initialInert;
    launcher.hidden = hidden || !docked;
    element!.dataset.hostHidden = launcher.dataset.hostHidden = String(hidden);
    if (!hidden && !docked) geometry!.restoreRect(savedRect);
    sync();
    onHostHiddenChange?.(hidden);
    return true;
  }

  const click = (event: MouseEvent) => {
    event.stopPropagation();
    if (draggedPointerId !== null && event.detail !== 0 && (!((event as PointerEvent).pointerId > 0) || (event as PointerEvent).pointerId === draggedPointerId)) {
      draggedPointerId = null;
      event.preventDefault();
      return;
    }
    expand();
  };
  launcher.addEventListener('click', click, { signal });
  launcher.addEventListener('keydown', moveLauncherByKey, { signal });
  launcher.addEventListener('pointerdown', startLauncherDrag, { signal });
  launcher.addEventListener('lostpointercapture', endLauncherDrag, { signal });
  view?.addEventListener('pointermove', moveLauncherPointer, { capture: true, passive: false, signal });
  view?.addEventListener('pointerup', endLauncherDrag, { capture: true, signal });
  view?.addEventListener('pointercancel', endLauncherDrag, { capture: true, signal });
  view?.addEventListener('blur', () => endLauncherDrag(), { signal });
  view?.addEventListener('resize', () => {
    endLauncherDrag();
    if (hostHidden) return;
    if (state !== 'expanded') positionLauncher();
    finishCurrent?.();
  }, { signal });
  document.addEventListener('visibilitychange', () => { if (document.hidden) endLauncherDrag(); }, { signal });
  setState('expanded');
  sync();

  return Object.freeze({ launcher, handleDragEnd, collapse, expand, setHostHidden, isHostHidden: () => hostHidden,
    isDocked: () => state === 'docked' || state === 'collapsing', sync,
    dispose() {
      if (disposed) return;
      cancelTransition();
      flushLauncherDrag({ apply: false });
      endLauncherDrag();
      disposed = true;
      listeners.abort();
      launcher.remove();
      element!.hidden = hostHidden;
      element!.inert = hostHidden || initialInert;
      setState('expanded');
      savedFocus = null;
    },
  });
}
