import { allowsMotion } from './motion.ts';

export const MENU_GLIDER_LIST_SELECTOR =
  '.dropdown-model-list, .composer-add-menu, .conversation-export-menu, .sources-popover-list, [data-menu-glider]';

const MENU_ITEM_SELECTOR =
  'button:not(:disabled):not([aria-disabled="true"]):not(.dropdown-settings-link):not(.add-menu-manage):not(.add-menu-mode):not(.add-menu-plugin-update):not(.add-menu-tile):not(.add-menu-card):not(.add-menu-row-btn):not(.add-menu-footer-btn), a.source-popover-item';

/**
 * Tracks hover/focus inside floating menus and glides a single background pill between items.
 */
export function attachMenuGlider(root: Document = document): { dispose(): void } {
  const view = root.defaultView ?? null;
  let activeList: HTMLElement | null = null;
  let activeItem: HTMLElement | null = null;
  let instantFrameId: number | null = null;
  let instantList: HTMLElement | null = null;

  const cancelPendingInstant = () => {
    if (instantFrameId !== null && view && typeof view.cancelAnimationFrame === 'function') {
      view.cancelAnimationFrame(instantFrameId);
    }
    instantFrameId = null;
    instantList = null;
  };

  const hide = (list: HTMLElement | null) => {
    if (!list) return;
    if (instantList === list) cancelPendingInstant();
    list.style?.setProperty?.('--glide-o', '0');
    list.classList?.remove?.('is-glider-visible', 'is-glider-instant');
    if (activeList === list) {
      activeList = null;
      activeItem = null;
    }
  };

  const moveTo = (list: HTMLElement, item: HTMLElement) => {
    if (
      !allowsMotion(list) ||
      typeof list.getBoundingClientRect !== 'function' ||
      typeof item.getBoundingClientRect !== 'function' ||
      !list.style?.setProperty
    ) {
      return;
    }

    const listRect = list.getBoundingClientRect();
    const itemRect = item.getBoundingClientRect();
    if (listRect.width <= 0 || listRect.height <= 0 || itemRect.width <= 0 || itemRect.height <= 0) {
      return;
    }

    const x = itemRect.left - listRect.left + (list.scrollLeft || 0) - (list.clientLeft || 0);
    const y = itemRect.top - listRect.top + (list.scrollTop || 0) - (list.clientTop || 0);

    if (activeList && activeList !== list) hide(activeList);
    cancelPendingInstant();

    const isFirstEntry = !list.classList.contains('is-glider-visible');
    if (isFirstEntry) list.classList.add('is-glider-instant');

    list.style.setProperty('--glide-x', `${x.toFixed(2)}px`);
    list.style.setProperty('--glide-y', `${y.toFixed(2)}px`);
    list.style.setProperty('--glide-w', `${itemRect.width.toFixed(2)}px`);
    list.style.setProperty('--glide-h', `${itemRect.height.toFixed(2)}px`);
    list.style.setProperty('--glide-o', '1');
    list.classList.add('has-glider', 'is-glider-visible');

    if (isFirstEntry) {
      if (view && typeof view.requestAnimationFrame === 'function') {
        instantList = list;
        instantFrameId = view.requestAnimationFrame(() => {
          instantFrameId = null;
          if (instantList === list) {
            list.classList.remove('is-glider-instant');
            instantList = null;
          }
        });
      } else {
        list.classList.remove('is-glider-instant');
      }
    }

    activeList = list;
    activeItem = item;
  };

  const resolveMatch = (target: EventTarget | null): { list: HTMLElement; item: HTMLElement } | null => {
    const el = target as Element | null;
    if (!el || typeof el.closest !== 'function') return null;
    const item = el.closest(MENU_ITEM_SELECTOR) as HTMLElement | null;
    if (!item) return null;
    const list = item.closest?.(MENU_GLIDER_LIST_SELECTOR) as HTMLElement | null;
    if (!list) return null;
    return { list, item };
  };

  const handleEnter = (event: Event) => {
    const match = resolveMatch(event.target);
    if (!match) {
      if (activeList) {
        const el = event.target as Element | null;
        if (el && el !== activeList && typeof el.closest === 'function' && (el.closest('button') || el.closest('.add-menu-quick-grid, .add-menu-modes-grid, .add-menu-footer, .add-menu-heading'))) {
          hide(activeList);
        }
      }
      return;
    }
    if (match.item !== activeItem || match.list !== activeList) {
      moveTo(match.list, match.item);
    }
  };

  const handleLeave = (event: Event) => {
    if (!activeList) return;
    const related = (event as PointerEvent | FocusEvent).relatedTarget as Node | null;
    if (related && typeof activeList.contains === 'function' && activeList.contains(related)) {
      return;
    }
    hide(activeList);
  };

  const handleBlur = () => {
    hide(activeList);
  };

  const captureOptions = { capture: true } as const;
  root.addEventListener('pointerover', handleEnter, captureOptions);
  root.addEventListener('pointerout', handleLeave, captureOptions);
  root.addEventListener('focusin', handleEnter, captureOptions);
  root.addEventListener('focusout', handleLeave, captureOptions);
  if (view) view.addEventListener('blur', handleBlur);

  return {
    dispose() {
      cancelPendingInstant();
      root.removeEventListener('pointerover', handleEnter, captureOptions);
      root.removeEventListener('pointerout', handleLeave, captureOptions);
      root.removeEventListener('focusin', handleEnter, captureOptions);
      root.removeEventListener('focusout', handleLeave, captureOptions);
      if (view) view.removeEventListener('blur', handleBlur);
      if (activeList) {
        const list = activeList;
        hide(list);
        list.classList?.remove?.('has-glider', 'is-glider-instant');
      }
    },
  };
}
