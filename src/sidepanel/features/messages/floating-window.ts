export type WindowRect = { left: number; top: number; width: number; height: number };
type AnchorRect = Partial<WindowRect> & { x?: number; y?: number; right?: number; bottom?: number };
export type WindowDragEnd = { rect: WindowRect; deltaX: number; deltaY: number; pointerX: number; pointerY: number };
type WindowOptions = {
  element?: HTMLElement | null; dragHandle?: HTMLElement | null; resizeHandle?: HTMLElement | null;
  window?: Window | null; minWidth?: number; minHeight?: number; width?: number; height?: number; margin?: number;
  onDragEnd?: (result: WindowDragEnd) => void;
};
type WindowViewport = { viewWidth: number; viewHeight: number; insetX: number; insetY: number; availableWidth: number; availableHeight: number };
type Interaction = { mode: 'drag' | 'resize'; handle: HTMLElement; pointerId: number;
  clientX: number; clientY: number; lastX: number; lastY: number; rect: WindowRect; view: WindowViewport;
  useTransform: boolean; offsetX: number; offsetY: number; pendingDelta: { deltaX: number; deltaY: number } | null; frameId: number | null };

const INTERACTIVE = 'button, a, input, textarea, select, [role="button"], [role="link"], [contenteditable="true"], [contenteditable=""]';

/** Position and resize one UI window without owning its conversation or scroll. */
export function createFloatingWindow({ element, dragHandle, resizeHandle,
  window = element?.ownerDocument?.defaultView, minWidth = 280, minHeight = 260,
  width = 420, height = 480, margin = 10, onDragEnd }: WindowOptions = {}) {
  if (!element || !dragHandle || !resizeHandle || !window) throw new TypeError('浮窗需要窗口、拖动和尺寸调整节点。');
  const document = element.ownerDocument;
  const removers: (() => void)[] = [];
  let interaction: Interaction | null = null;
  let disposed = false;
  const previousTouchAction: [string, string] = [dragHandle.style.touchAction, resizeHandle.style.touchAction];
  dragHandle.style.touchAction = 'none';
  resizeHandle.style.touchAction = 'none';

  const numeric = (value: unknown, fallback: number) => Number.isFinite(Number(value)) ? Number(value) : fallback;
  const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), Math.max(low, high));
  const scheduleFrame = typeof window.requestAnimationFrame === 'function'
    ? (callback: FrameRequestCallback) => window!.requestAnimationFrame(callback)
    : null;
  const cancelFrame = typeof window.cancelAnimationFrame === 'function'
    ? (id: number) => window!.cancelAnimationFrame(id)
    : () => {};
  function viewport() {
    const viewWidth = Math.max(1, numeric(window!.innerWidth, document.documentElement?.clientWidth || 1));
    const viewHeight = Math.max(1, numeric(window!.innerHeight, document.documentElement?.clientHeight || 1));
    const insetX = Math.min(Math.max(0, margin), (viewWidth - 1) / 2);
    const insetY = Math.min(Math.max(0, margin), (viewHeight - 1) / 2);
    return { viewWidth, viewHeight, insetX, insetY,
      availableWidth: viewWidth - 2 * insetX, availableHeight: viewHeight - 2 * insetY };
  }
  function currentRect() {
    if (interaction?.mode === 'drag' && interaction.useTransform) {
      return {
        left: interaction.rect.left + interaction.offsetX,
        top: interaction.rect.top + interaction.offsetY,
        width: interaction.rect.width,
        height: interaction.rect.height,
      };
    }
    const rect = element!.getBoundingClientRect();
    return {
      left: numeric(rect.left, numeric(element!.style.left?.replace('px', ''), 0)),
      top: numeric(rect.top, numeric(element!.style.top?.replace('px', ''), 0)),
      width: rect.width > 0 ? rect.width : numeric(element!.style.width?.replace('px', ''), width),
      height: rect.height > 0 ? rect.height : numeric(element!.style.height?.replace('px', ''), height),
    };
  }
  function fit(rect: WindowRect, view = viewport()) {
    const fittedWidth = clamp(rect.width, Math.min(minWidth, view.availableWidth), view.availableWidth);
    const fittedHeight = clamp(rect.height, Math.min(minHeight, view.availableHeight), view.availableHeight);
    return {
      left: clamp(rect.left, view.insetX, view.viewWidth - view.insetX - fittedWidth),
      top: clamp(rect.top, view.insetY, view.viewHeight - view.insetY - fittedHeight),
      width: fittedWidth,
      height: fittedHeight,
    };
  }
  function write(rect: WindowRect) {
    if (disposed) return;
    element!.style.position = 'fixed';
    element!.style.left = `${rect.left}px`;
    element!.style.top = `${rect.top}px`;
    element!.style.width = `${rect.width}px`;
    element!.style.height = `${rect.height}px`;
  }
  function applyDragDelta(current: Interaction, deltaX: number, deltaY: number) {
    const next = fit({ ...current.rect, left: current.rect.left + deltaX, top: current.rect.top + deltaY }, current.view);
    if (current.useTransform) {
      current.offsetX = next.left - current.rect.left;
      current.offsetY = next.top - current.rect.top;
      element!.style.transform = `translate3d(${current.offsetX}px, ${current.offsetY}px, 0)`;
    } else {
      write(next);
    }
  }
  function applyResizeDelta(current: Interaction, deltaX: number, deltaY: number) {
    const { rect, view } = current;
    const maxWidth = Math.max(1, view.viewWidth - view.insetX - rect.left);
    const maxHeight = Math.max(1, view.viewHeight - view.insetY - rect.top);
    element!.style.width = `${clamp(rect.width + deltaX, Math.min(minWidth, maxWidth), maxWidth)}px`;
    element!.style.height = `${clamp(rect.height + deltaY, Math.min(minHeight, maxHeight), maxHeight)}px`;
  }
  function flushPending(current: Interaction) {
    if (current.frameId !== null) {
      cancelFrame(current.frameId);
      current.frameId = null;
    }
    if (!current.pendingDelta) return;
    const { deltaX, deltaY } = current.pendingDelta;
    current.pendingDelta = null;
    if (current.mode === 'drag') applyDragDelta(current, deltaX, deltaY);
    else applyResizeDelta(current, deltaX, deltaY);
  }
  function resize(rect: WindowRect, deltaX: number, deltaY: number, view = viewport()) {
    const maxWidth = Math.max(1, view.viewWidth - view.insetX - rect.left);
    const maxHeight = Math.max(1, view.viewHeight - view.insetY - rect.top);
    write({ ...rect,
      width: clamp(rect.width + deltaX, Math.min(minWidth, maxWidth), maxWidth),
      height: clamp(rect.height + deltaY, Math.min(minHeight, maxHeight), maxHeight) });
  }
  function finish(event?: PointerEvent, completed = false) {
    if (!interaction || (event?.pointerId !== undefined && event.pointerId !== interaction.pointerId)) return;
    const current = interaction;
    if (!disposed && current.pendingDelta) {
      flushPending(current);
    } else if (current.frameId !== null) {
      cancelFrame(current.frameId);
      current.frameId = null;
    }
    interaction = null;
    if (current.useTransform) {
      if (!disposed) {
        element!.style.left = `${current.rect.left + current.offsetX}px`;
        element!.style.top = `${current.rect.top + current.offsetY}px`;
      }
      element!.style.transform = '';
      element!.style.willChange = '';
      if (element!.dataset) delete element!.dataset.dragging;
    }
    try { current.handle.releasePointerCapture?.(current.pointerId); } catch {}
    if (!disposed && completed && current.mode === 'drag') {
      onDragEnd?.({ rect: currentRect(), deltaX: current.lastX - current.clientX,
        deltaY: current.lastY - current.clientY, pointerX: current.lastX, pointerY: current.lastY });
    }
  }
  function start(event: PointerEvent, mode: Interaction['mode'], handle: HTMLElement) {
    if (disposed || interaction || event.isPrimary === false || (event.button !== undefined && event.button !== 0)) return;
    if (mode === 'drag' && (event.target as Element | null)?.closest?.(INTERACTIVE)) return;
    if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
    const view = viewport();
    const rect = fit(currentRect(), view);
    write(rect);
    const useTransform = mode === 'drag' && Boolean(scheduleFrame);
    interaction = { mode, handle, pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY,
      lastX: event.clientX, lastY: event.clientY, rect, view, useTransform,
      offsetX: 0, offsetY: 0, pendingDelta: null, frameId: null };
    if (useTransform) {
      element!.style.willChange = 'transform';
      if (element!.dataset) element!.dataset.dragging = 'true';
    }
    try { handle.setPointerCapture?.(event.pointerId); } catch {}
    event.preventDefault();
  }
  function move(event: PointerEvent) {
    if (disposed || !interaction || event.pointerId !== interaction.pointerId) return;
    const deltaX = event.clientX - interaction.clientX;
    const deltaY = event.clientY - interaction.clientY;
    if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY)) return;
    interaction.lastX = event.clientX;
    interaction.lastY = event.clientY;
    interaction.pendingDelta = { deltaX, deltaY };
    if (scheduleFrame) {
      if (interaction.frameId === null) {
        const active = interaction;
        active.frameId = scheduleFrame(() => {
          active.frameId = null;
          if (disposed || interaction !== active) return;
          flushPending(active);
        });
      }
    } else {
      flushPending(interaction);
    }
    event.preventDefault();
  }
  function keyResize(event: KeyboardEvent) {
    if (disposed || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    finish();
    const step = event.shiftKey ? 60 : 20;
    const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
    const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;
    resize(fit(currentRect()), dx, dy);
    event.preventDefault();
    event.stopPropagation();
  }
  function listen<Key extends keyof GlobalEventHandlersEventMap>(target: EventTarget, type: Key, handler: (event: GlobalEventHandlersEventMap[Key]) => void, options?: boolean | AddEventListenerOptions) {
    target.addEventListener(type, handler as EventListener, options);
    removers.push(() => target.removeEventListener(type, handler as EventListener, options));
  }
  listen(dragHandle, 'pointerdown', event => start(event, 'drag', dragHandle));
  listen(resizeHandle, 'pointerdown', event => start(event, 'resize', resizeHandle));
  listen(resizeHandle, 'keydown', keyResize);
  listen(document, 'pointermove', move, { capture: true, passive: false });
  listen(document, 'pointerup', event => finish(event, true), true);
  listen(document, 'pointercancel', finish, true);
  listen(dragHandle, 'lostpointercapture', finish);
  listen(resizeHandle, 'lostpointercapture', finish);
  listen(window, 'blur', () => finish());
  listen(window, 'resize', () => { finish(); write(fit(currentRect())); });

  return Object.freeze({
    rect: () => currentRect(),
    restoreRect(rect?: Partial<WindowRect> | null) {
      if (disposed || !rect) return;
      finish();
      const current = currentRect();
      write(fit({ left: numeric(rect.left, current.left), top: numeric(rect.top, current.top),
        width: numeric(rect.width, current.width), height: numeric(rect.height, current.height) }));
    },
    place(anchorRect?: AnchorRect | null) {
      if (disposed) return;
      finish();
      const view = viewport();
      const fitted = fit({ left: view.insetX, top: view.insetY, width, height });
      const anchorLeft = numeric(anchorRect?.left ?? anchorRect?.x, view.viewWidth - view.insetX - fitted.width);
      const anchorTop = numeric(anchorRect?.top ?? anchorRect?.y, view.insetY);
      const anchorRight = numeric(anchorRect?.right, anchorLeft + numeric(anchorRect?.width, 0));
      const anchorBottom = numeric(anchorRect?.bottom, anchorTop + numeric(anchorRect?.height, 0));
      const hasRightRoom = anchorRect && anchorRight + margin + fitted.width <= view.viewWidth - view.insetX;
      const left = hasRightRoom ? anchorRight + margin : anchorLeft;
      const top = anchorRect ? anchorBottom + margin : view.viewHeight - view.insetY - fitted.height;
      write(fit({ ...fitted, left, top }));
    },
    dispose() {
      if (disposed) return;
      finish();
      disposed = true;
      removers.forEach(remove => remove());
      [dragHandle.style.touchAction, resizeHandle.style.touchAction] = previousTouchAction;
    },
  });
}
