interface HistoryLayoutOptions {
  app: HTMLElement;
  drawer: HTMLElement;
  backdrop: HTMLElement;
  trigger: HTMLElement;
  closeButton?: HTMLElement | null;
  searchInput?: HTMLElement | null;
  workspace?: readonly HTMLElement[];
  window?: Pick<Window, 'matchMedia'>;
  onOpenChange?: (open: boolean) => void;
}

const DOCK_QUERY = '(min-width: 960px)';

/** Reuses one history drawer; presentation changes never rebuild its contents. */
export function createHistoryLayout({ app, drawer, backdrop, trigger, closeButton, searchInput, workspace = [],
  window = globalThis.window, onOpenChange = () => {} }: HistoryLayoutOptions) {
  const media = window.matchMedia(DOCK_QUERY);
  const document = drawer.ownerDocument;
  let wide: boolean | null = null, open = false, disposed = false;

  function apply(nextOpen: boolean, { focus = false, notify = false } = {}) {
    if (disposed) return;
    const changed = open !== nextOpen;
    const hiddenFocus = !nextOpen && drawer.contains(document.activeElement);
    open = nextOpen;
    const modal = open && !wide;
    app.classList.toggle('history-docked', (wide && open)!);
    drawer.classList.toggle('open', open);
    if (open) {
      drawer.inert = false;
      drawer.setAttribute('aria-hidden', 'false');
    }
    if (modal) {
      drawer.setAttribute('role', 'dialog');
      drawer.setAttribute('aria-modal', 'true');
    } else {
      drawer.removeAttribute('role');
      drawer.removeAttribute('aria-modal');
    }
    workspace.forEach(node => { node.inert = modal; });
    backdrop.hidden = !modal;
    trigger.setAttribute('aria-expanded', String(open));
    if (wide) trigger.removeAttribute('aria-haspopup');
    else trigger.setAttribute('aria-haspopup', 'dialog');
    if (closeButton) {
      closeButton.setAttribute('title', wide ? '收起历史侧栏' : '关闭');
      closeButton.setAttribute('aria-label', wide ? '收起历史侧栏' : '关闭侧边栏');
    }
    if (focus) {
      if (open) (searchInput || closeButton)?.focus({ preventScroll: true });
      else trigger.focus({ preventScroll: true });
    } else if (hiddenFocus) trigger.focus({ preventScroll: true });
    if (!open) {
      drawer.inert = true;
      drawer.setAttribute('aria-hidden', 'true');
    }
    if (changed || notify) onOpenChange(open);
  }

  function sync() {
    if (disposed) return;
    const first = wide === null, changedMode = wide !== media.matches;
    wide = media.matches;
    // Closing on shrink avoids turning a visible column into a covering drawer.
    // A new wide interval reopens it even after a previous manual wide close.
    apply(changedMode ? wide : open, { notify: first });
  }

  function setOpen(value: boolean, { keepDocked = false } = {}) {
    if (disposed) return;
    if (!value && keepDocked && wide) return;
    apply(Boolean(value), { focus: true });
  }

  media.addEventListener('change', sync);
  sync();
  return Object.freeze({ setOpen, isDocked: () => wide && open, isOpen: () => open, sync,
    dispose() { if (disposed) return; disposed = true; media.removeEventListener('change', sync); } });
}
