const inset = 8;
const clamp = (value: number, maximum: number) => Math.max(inset, Math.min(value, maximum - inset));

export function tooltipPosition(anchor: Pick<DOMRect, 'left' | 'width' | 'top' | 'bottom'>,
  tip: Pick<DOMRect, 'width' | 'height'>, viewport: Pick<Window, 'innerWidth' | 'innerHeight'>) {
  const above = anchor.top - tip.height - inset;
  return {
    left: clamp(anchor.left + (anchor.width - tip.width) / 2, viewport.innerWidth - tip.width),
    top: clamp(above >= inset ? above : anchor.bottom + inset, viewport.innerHeight - tip.height),
  };
}

export function tooltipDelay(sinceLast: number, keyboard = false) {
  return keyboard ? 0 : sinceLast < 650 ? 70 : 420;
}

/** One delegated tooltip for labeled controls. Native text previews, custom
 * tooltips and the reading companion keep their own interactions. */
export function attachControlFeedback(doc: Document = document) {
  const view = doc.defaultView!;
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  const scrolling = new Map<HTMLElement, number>();
  const tip = doc.createElement('div');
  tip.id = 'unk-control-tip';
  tip.setAttribute('role', 'tooltip');
  tip.setAttribute('popover', 'manual');
  doc.body.append(tip);
  let active: HTMLButtonElement | null = null;
  let last = -Infinity;
  let label = '';
  let timer: number | undefined;
  let open = false;
  const mutation = new MutationObserver(() => {
    if (!active) return;
    if (!active.isConnected || active.hidden || active.getAttribute('aria-expanded') === 'true') { hide(); return; }
    if (active.hasAttribute('title')) {
      label = active.title;
      if (!label) { hide(); return; }
      active.removeAttribute('title');
      if (open) position();
    }
  });

  function hide() {
    view.clearTimeout(timer);
    mutation.disconnect();
    if (open) {
      last = view.performance.now();
      tip.hidePopover();
      open = false;
    }
    if (active) {
      if (label && !active.hasAttribute('title')) active.title = label;
      if (active.getAttribute('aria-describedby') === tip.id) active.removeAttribute('aria-describedby');
      active = null;
    }
    label = '';
  }

  function position() {
    if (!active?.isConnected || active.closest('[hidden], [inert]')) { hide(); return; }
    const anchor = active.getBoundingClientRect();
    if (!anchor.width || !anchor.height) { hide(); return; }
    tip.textContent = label;
    if (!open) { tip.showPopover(); open = true; }
    const point = tooltipPosition(anchor, tip.getBoundingClientRect(), view);
    tip.style.left = Math.round(point.left) + 'px';
    tip.style.top = Math.round(point.top) + 'px';
  }

  function enter(event: PointerEvent | FocusEvent) {
    if ('pointerType' in event && (event.pointerType === 'touch' || event.buttons)) return;
    const button = (event.target as Element | null)?.closest?.('button');
    if (button === active) return;
    hide();
    const keyboard = event.type === 'focusin';
    if (!button || !button.title || !button.hasAttribute('aria-label') || button.title.length > 160
      || button.matches('[aria-expanded=true], [data-tooltip], #reading-companion')
      || (keyboard && !button.matches(':focus-visible'))) return;
    active = button;
    label = button.title;
    button.removeAttribute('title');
    if (!button.hasAttribute('aria-describedby') && label !== button.getAttribute('aria-label')) {
      button.setAttribute('aria-describedby', tip.id);
    }
    mutation.observe(button, { attributes: true, attributeFilter: ['title', 'hidden', 'aria-expanded'] });
    timer = view.setTimeout(position, tooltipDelay(view.performance.now() - last, keyboard));
  }

  function leave(event: PointerEvent | FocusEvent) {
    if (!active?.contains(event.target as Node) || active.contains(event.relatedTarget as Node | null)) return;
    hide();
  }

  doc.addEventListener('pointerover', enter, options);
  doc.addEventListener('pointerout', leave, options);
  doc.addEventListener('focusin', enter, options);
  doc.addEventListener('focusout', leave, options);
  doc.addEventListener('pointerdown', hide, options);
  doc.addEventListener('keydown', event => { if (event.key === 'Escape') hide(); }, options);
  doc.addEventListener('scroll', event => {
    hide();
    const el = event.target === doc ? doc.documentElement : event.target;
    if (!(el instanceof HTMLElement)) return;
    if (!scrolling.has(el)) el.dataset.scrolling = 'true';
    view.clearTimeout(scrolling.get(el));
    scrolling.set(el, view.setTimeout(() => {
      delete el.dataset.scrolling;
      scrolling.delete(el);
    }, 550));
  }, { ...options, passive: true });
  view.addEventListener('blur', hide, options);
  view.addEventListener('resize', hide, options);
  return {
    dispose() {
      controller.abort();
      hide();
      tip.remove();
      for (const [el, timeout] of scrolling) { view.clearTimeout(timeout); delete el.dataset.scrolling; }
      scrolling.clear();
    },
  };
}
