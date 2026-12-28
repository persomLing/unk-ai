interface SavedPanel { id?: string; selector: string; index: number; top: number; left: number; atBottom: boolean }
export interface ViewPosition { top: number; anchorId?: string; offset: number; panels: SavedPanel[] }

const PANELS = ['.thinking-content', '.message-agent-body', '.message-error-detail', '.md-table-scroll', '.message-code-block > pre'];
// User action buttons repeat their parent's message ID. An off-screen article
// and a visible button must never resolve to different origins on restore.
const MESSAGE_ROOTS = ':scope > [data-message-id]';

export function markViewScroll(view: HTMLElement): void {
  view.dataset.scrollRestoringUntil = String(Date.now() + 100);
  view.dataset.scrollRestoringTarget = String(Math.round(view.scrollTop));
}

export function isRestoringViewScroll(view: HTMLElement): boolean {
  return Date.now() < Number(view.dataset.scrollRestoringUntil)
    && Math.abs(view.scrollTop - Number(view.dataset.scrollRestoringTarget)) <= 2;
}

export function clearViewScrollMark(view: HTMLElement): void {
  delete view.dataset.scrollRestoringUntil;
  delete view.dataset.scrollRestoringTarget;
}

function collapsedError(selector: string, panel: Element): boolean {
  return selector === '.message-error-detail'
    && !panel.closest?.('.message-error')?.classList.contains('is-expanded');
}

/** Preserve reading position when a message/markdown subtree is replaced. */
export function captureViewPosition(view: HTMLElement, messages: Element): ViewPosition {
  const top = view.scrollTop;
  const viewportTop = view.getBoundingClientRect?.().top || 0;
  const articles = [...messages.querySelectorAll<HTMLElement>(MESSAGE_ROOTS)];
  const anchor = articles.find(article => article.getBoundingClientRect?.().bottom > viewportTop);
  const panels: SavedPanel[] = [];
  for (const article of articles) {
    for (const selector of PANELS) {
      [...article.querySelectorAll(selector)].forEach((panel, index) => {
        if (collapsedError(selector, panel)) return;
        panels.push({
          id: article.dataset.messageId, selector, index,
          top: panel.scrollTop, left: panel.scrollLeft,
          atBottom: panel.scrollHeight - panel.scrollTop - panel.clientHeight < 24,
        });
      });
    }
  }
  return { top, anchorId: anchor?.dataset.messageId, offset: anchor ? anchor.getBoundingClientRect().top - viewportTop : 0, panels };
}

export function restoreViewPosition(
  view: HTMLElement, messages: Element, saved: ViewPosition | null | undefined, follow = false,
  followBottom?: () => void,
): void {
  if (!saved) return;
  const articles = [...messages.querySelectorAll<HTMLElement>(MESSAGE_ROOTS)];
  for (const item of saved.panels) {
    const article = articles.find(node => node.dataset.messageId === item.id);
    const panel = article?.querySelectorAll(item.selector)[item.index];
    if (!panel) continue;
    if (collapsedError(item.selector, panel)) {
      if (Math.abs(panel.scrollTop) > 0.5) panel.scrollTop = 0;
      if (Math.abs(panel.scrollLeft) > 0.5) panel.scrollLeft = 0;
      continue;
    }
    const targetTop = item.atBottom ? Math.max(0, panel.scrollHeight - panel.clientHeight) : item.top;
    if (Math.abs(panel.scrollTop - targetTop) > 0.5) panel.scrollTop = targetTop;
    if (Math.abs(panel.scrollLeft - item.left) > 0.5) panel.scrollLeft = item.left;
  }
  if (follow && followBottom) {
    followBottom();
    return;
  }
  let moved = false;
  if (follow) {
    const maxTop = Math.max(0, view.scrollHeight - view.clientHeight);
    if (Math.abs(view.scrollTop - maxTop) > 1) {
      view.scrollTop = view.scrollHeight;
      moved = true;
    }
  } else {
    if (Math.abs(view.scrollTop - saved.top) > 1) {
      view.scrollTop = saved.top;
      moved = true;
    }
    const anchor = articles.find(node => node.dataset.messageId === saved.anchorId);
    if (anchor && view.getBoundingClientRect) {
      const delta = anchor.getBoundingClientRect().top - view.getBoundingClientRect().top - saved.offset;
      if (Math.abs(delta) > 0.5) {
        view.scrollTop += delta;
        moved = true;
      }
    }
  }
  if (moved) markViewScroll(view);
}
