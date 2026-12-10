type Point = { x: number; y: number };
type ViewportState = Point & { width: number; height: number; imageWidth: number; imageHeight: number; scale: number; fit: boolean };
type DragState = Point & { id: number; startX: number; startY: number; moved: boolean };
type ViewportOptions = { viewport: HTMLElement; image: HTMLImageElement; onClose?: () => void; onNavigate?: (delta: -1 | 1) => boolean };
type PointerState = { id: number; allowClick: boolean };
type DragEndOptions = { allowClick?: boolean } & Partial<FocusEvent>;

const PADDING = 12;
const MAX_SCALE = 8;
const ZOOM_STEP = 1.25;
const DRAG_THRESHOLD = 4;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/** Local image navigation only. Owns no attachment, conversation or storage data. */
export function createImagePreviewViewport({ viewport, image, onClose = () => {}, onNavigate }: ViewportOptions) {
  const window = viewport.ownerDocument.defaultView as Window & typeof globalThis | null;
  const removers: (() => void)[] = [];
  let disposed = false;
  let state: ViewportState | null = null;
  let drag: DragState | null = null;
  let completedPointer: PointerState | null = null;

  function listen<Key extends keyof GlobalEventHandlersEventMap>(target: EventTarget | null, type: Key, handler: (event: GlobalEventHandlersEventMap[Key]) => void, options?: AddEventListenerOptions) {
    if (!target) return;
    const guarded = (event: Event) => { if (!disposed) handler(event as GlobalEventHandlersEventMap[Key]); };
    target.addEventListener(type, guarded, options);
    removers.push(() => target.removeEventListener(type, guarded, options));
  }
  function fitScale() { return Math.min(1, Math.max(1, state!.width - PADDING * 2) / state!.imageWidth); }
  function minScale() { return Math.min(0.1, fitScale()); }
  function boundAxis(position: number, size: number, available: number) {
    return size <= available - PADDING * 2 ? (available - size) / 2
      : clamp(position, available - PADDING - size, PADDING);
  }
  function render() {
    if (!state) return;
    const width = state.imageWidth * state.scale, height = state.imageHeight * state.scale;
    state.x = boundAxis(state.x, width, state.width);
    state.y = boundAxis(state.y, height, state.height);
    image.style.width = `${state.imageWidth}px`;
    image.style.height = `${state.imageHeight}px`;
    image.style.transform = `translate3d(${state.x}px, ${state.y}px, 0) scale(${state.scale})`;
    viewport.classList.add('is-ready');
    viewport.classList.toggle('can-pan', width > state.width - PADDING * 2 || height > state.height - PADDING * 2);
  }
  function endDrag({ allowClick = false }: DragEndOptions = {}) {
    const previous = drag;
    drag = null;
    viewport.classList.remove('is-dragging');
    if (previous) {
      completedPointer = { id: previous.id, allowClick: allowClick && !previous.moved };
      try { viewport.releasePointerCapture(previous.id); } catch { /* Capture may already have been released. */ }
    }
  }
  function fit() {
    if (!state) return;
    endDrag();
    state.fit = true;
    state.scale = fitScale();
    state.x = PADDING;
    state.y = PADDING;
    render();
  }
  function zoomTo(scale: number, point: Point = { x: state!.width / 2, y: state!.height / 2 }) {
    endDrag();
    const next = clamp(scale, minScale(), MAX_SCALE);
    if (Math.abs(next - state!.scale) < 1e-10) return;
    const ratio = next / state!.scale;
    state!.x = point.x - (point.x - state!.x) * ratio;
    state!.y = point.y - (point.y - state!.y) * ratio;
    state!.scale = next;
    state!.fit = false;
    render();
  }
  function measure() {
    if (disposed || !image.complete) return;
    const width = viewport.clientWidth, height = viewport.clientHeight;
    const imageWidth = image.naturalWidth, imageHeight = image.naturalHeight;
    if (!(width > 0 && height > 0 && imageWidth > 0 && imageHeight > 0)) return;
    if (!state || imageWidth !== state.imageWidth || imageHeight !== state.imageHeight) {
      state = { width, height, imageWidth, imageHeight, x: 0, y: 0, scale: 1, fit: true };
      fit();
    } else if (width !== state.width || height !== state.height) {
      endDrag();
      state.x += (width - state.width) / 2;
      state.y += (height - state.height) / 2;
      state.width = width;
      state.height = height;
      if (state.fit) fit();
      else {
        state.scale = clamp(state.scale, minScale(), MAX_SCALE);
        render();
      }
    }
  }
  function pointAt(event: MouseEvent) {
    const rect = viewport.getBoundingClientRect();
    return { x: clamp(event.clientX - rect.left, 0, state!.width), y: clamp(event.clientY - rect.top, 0, state!.height) };
  }

  listen(image, 'load', measure);
  listen(viewport, 'wheel', event => {
    // Keep wheel navigation inside the modal, including at the zoom limits.
    event.preventDefault();
    if (!state || !Number.isFinite(event.deltaY) || !event.deltaY) return;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? state.height : 1;
    const delta = clamp(event.deltaY * unit, -240, 240);
    zoomTo(state.scale * Math.exp(-delta * 0.002), pointAt(event));
  }, { passive: false });
  listen(viewport, 'click', event => {
    event.preventDefault();
    event.stopPropagation();
    // Chrome's click PointerEvent has isPrimary=false even after a primary
    // mouse press. Validate that flag on pointerdown instead of the click.
    if (drag || (event.button !== undefined && event.button !== 0)) return;
    const completed = completedPointer;
    completedPointer = null;
    // Pointer capture retargets image clicks to the viewport. Consume the click
    // generated after a drag, even if the image was clamped or moved back.
    if (completed && (!completed.allowClick ||
      (Number.isInteger((event as PointerEvent).pointerId) && (event as PointerEvent).pointerId !== completed.id))) return;
    onClose();
  });
  listen(viewport, 'dragstart', event => event.preventDefault());
  listen(viewport, 'pointerdown', event => {
    if (drag) {
      if (event.pointerId !== drag.id) drag!.moved = true;
      return;
    }
    if (event.button !== 0 || event.isPrimary === false) {
      completedPointer = { id: event.pointerId, allowClick: false };
      return;
    }
    completedPointer = null;
    if (!state) return;
    event.preventDefault();
    viewport.focus({ preventScroll: true });
    drag = { id: event.pointerId, startX: event.clientX, startY: event.clientY, x: state.x, y: state.y, moved: false };
    viewport.classList.add('is-dragging');
    try { viewport.setPointerCapture(event.pointerId); } catch { /* Document listeners also finish uncaptured drags. */ }
  });
  function pan(event: PointerEvent) {
    const dx = event.clientX - drag!.startX, dy = event.clientY - drag!.startY;
    if (Math.hypot(dx, dy) > DRAG_THRESHOLD) drag!.moved = true;
    if (!drag!.moved) return;
    state!.x = drag!.x + dx;
    state!.y = drag!.y + dy;
    render();
  }
  listen(viewport.ownerDocument, 'pointermove', event => {
    if (!drag || event.pointerId !== drag.id) return;
    if (event.buttons === 0 && event.pointerType !== 'touch') { endDrag(); return; }
    event.preventDefault();
    pan(event);
  }, { passive: false });
  listen(viewport.ownerDocument, 'pointerup', event => {
    if (event.pointerId !== drag?.id) return;
    pan(event);
    endDrag({ allowClick: true });
  });
  for (const type of ['pointercancel', 'lostpointercapture'] as const) {
    listen(viewport.ownerDocument, type, event => { if (event.pointerId === drag?.id) endDrag(); });
  }
  listen(window, 'blur', endDrag);
  listen(viewport, 'keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (['Enter', ' '].includes(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (!state) return;
    if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !event.shiftKey && onNavigate) {
      const canPanX = state.imageWidth * state.scale > state.width - PADDING * 2;
      if (!canPanX && onNavigate(event.key === 'ArrowLeft' ? -1 : 1)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
    }
    const step = event.shiftKey ? 120 : 40;
    const movement = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }[event.key as 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown'];
    if (movement) {
      event.preventDefault();
      endDrag();
      state.x += movement[0]!;
      state.y += movement[1]!;
      render();
    } else if (['+', '=', '-', '0', '1'].includes(event.key)) {
      event.preventDefault();
      if (event.key === '0') fit();
      else if (event.key === '1') {
        zoomTo(1);
        state.fit = false;
        render();
      }
      else zoomTo(state.scale * (event.key === '-' ? 1 / ZOOM_STEP : ZOOM_STEP));
    }
  });
  listen(window, 'resize', measure);
  const observer = typeof window?.ResizeObserver === 'function' ? new window.ResizeObserver(measure) : null;
  observer?.observe(viewport);
  measure();

  return {
    measure,
    reset() {
      if (disposed) return;
      endDrag();
      completedPointer = null;
      state = null;
      viewport.classList.remove('is-ready', 'can-pan');
      image.style.width = '';
      image.style.height = '';
      image.style.transform = '';
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      removers.forEach(remove => remove());
      observer?.disconnect();
      endDrag();
      state = null;
    },
  };
}
