export type MaterialCounts = { files: number; pages: number; selection: boolean; quotes: number; texts: number };

export function materialSummary({ files, pages, selection, quotes, texts }: MaterialCounts) {
  const total = files + pages + Number(selection) + quotes + texts;
  const detail = [
    files && `附件 ${files}`, pages && `网页 ${pages}`, selection && '网页选区',
    quotes && `引用 ${quotes}`, texts && `长文本 ${texts}`,
  ].filter(Boolean).join(' · ');
  // A lone group of quotes already has its own accessible disclosure.
  return { total, detail, compact: total >= 3 && total !== quotes };
}

export function createComposerView({ root, input, resizeInput, closeMenus }: {
  root: HTMLElement;
  input: HTMLTextAreaElement;
  resizeInput(): void;
  closeMenus(): void;
}) {
  const draft = root.querySelector<HTMLElement>('#composer-draft')!;
  const toggle = root.querySelector<HTMLButtonElement>('#material-toggle')!;
  const materials = root.querySelector<HTMLElement>('#composer-materials')!;
  const title = toggle.querySelector('strong')!;
  const summary = toggle.querySelector('span')!;
  const dialog = root.querySelector<HTMLDialogElement>('#draft-editor')!;
  const expand = root.querySelector<HTMLButtonElement>('#expand-draft')!;
  const done = dialog.querySelector<HTMLButtonElement>('[data-done]')!;
  const count = dialog.querySelector<HTMLElement>('[data-count]')!;
  const placeholder = root.ownerDocument.createElement('div');
  let expanded = false;
  let large = false;
  let totalLength = 0;
  const listeners = new AbortController();
  const { signal } = listeners;

  function reflect() {
    materials.hidden = !toggle.hidden && !expanded;
    toggle.setAttribute('aria-expanded', String(!materials.hidden));
    if (!toggle.hidden) {
      const hint = expanded ? '收起本次材料' : '展开本次材料';
      toggle.title = hint;
      toggle.setAttribute('aria-label', [hint, title.textContent, summary.textContent].join('，'));
    }
  }

  function sync(counts: MaterialCounts, length: number) {
    totalLength = length;
    const { total, detail, compact } = materialSummary(counts);
    if (!compact) expanded = false;
    if (toggle.hidden === compact || detail !== summary.textContent) {
      if (compact && materials.contains(root.ownerDocument.activeElement)) expanded = true;
      toggle.hidden = !compact;
      title.textContent = `本次材料 ${total}`;
      summary.textContent = detail;
      reflect();
    }
    expand.hidden = dialog.open || (!large && !counts.texts);
    expand.disabled = input.readOnly || input.disabled;
    if (dialog.open) {
      const message = `${length.toLocaleString('zh-CN')} 字符`;
      if (count.textContent !== message) count.textContent = message;
    }
  }

  function openEditor() {
    if (input.readOnly || input.disabled || dialog.open) return;
    closeMenus();
    // Keep the reading viewport still while editing the original textarea.
    placeholder.style.height = draft.getBoundingClientRect().height + 'px';
    draft.before(placeholder);
    dialog.querySelector('footer')!.before(draft);
    expand.hidden = true;
    count.textContent = `${totalLength.toLocaleString('zh-CN')} 字符`;
    dialog.showModal();
    // Native focus reveals the active end of the selection in the new line
    // layout. A pixel offset from the other editor can hide the caret.
    input.focus();
  }
  function closeEditor() {
    if (!placeholder.isConnected) return;
    if (dialog.open) dialog.close();
    placeholder.replaceWith(draft);
    resizeInput();
    input.focus();
  }
  // Wrapping changes when resizing the side panel or showing the expand
  // button. Re-measure only on an actual change to the available text width.
  let width = 0;
  let height = 0;
  let resizeFrame = 0;
  const observer = new ResizeObserver(([entry]) => {
    if (!entry || dialog.open || !entry.contentRect.width) return;
    const previousHeight = height;
    height = entry.contentRect.height;
    // A short panel can shrink the textarea even when wrapping is unchanged.
    // Follow a visible end caret, but leave a manually scrolled draft alone.
    if (height < previousHeight && input === root.ownerDocument.activeElement && input.selectionStart === input.value.length
      && input.scrollHeight - input.scrollTop - input.clientHeight <= previousHeight - height + 12) {
      input.scrollTop = input.scrollHeight;
    }
    if (width === entry.contentRect.width) return;
    width = entry.contentRect.width;
    if (!input.value || resizeFrame) return;
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = 0;
      if (!dialog.open) resizeInput();
    });
  });
  observer.observe(input);
  toggle.addEventListener('click', () => {
    expanded = !expanded;
    reflect();
    if (expanded) materials.scrollTop = 0;
  }, { signal });
  expand.addEventListener('click', openEditor, { signal });
  done.addEventListener('click', closeEditor, { signal });
  dialog.addEventListener('cancel', event => { event.preventDefault(); closeEditor(); }, { signal });
  dialog.addEventListener('close', () => { if (!dialog.open) closeEditor(); }, { signal });
  dialog.addEventListener('keydown', event => {
    if (event.key === 'Escape') event.stopPropagation();
  }, { signal });
  // The anchor and quote editor live in the reading area outside the modal.
  dialog.addEventListener('click', event => {
    if ((event.target as Element).closest('[data-quote-action="edit"], [data-quote-action="locate"], #locate-selection')) closeEditor();
  }, { capture: true, signal });

  return {
    sync,
    get editing() { return dialog.open; },
    measure(height: number) {
      if (!dialog.open) {
        large = height >= 94 || input.value.length >= 240;
        expand.hidden = !large && !root.querySelector('.pasted-text-card');
      }
    },
    reset() { closeEditor(); expanded = false; reflect(); },
    dispose() { observer.disconnect(); cancelAnimationFrame(resizeFrame); listeners.abort(); closeEditor(); },
  };
}
