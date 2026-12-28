import type { createPastedTextDraft, PastedTextSnapshot } from '../messages/pasted-text-draft.ts';
import type { PasteAction } from './smart-paste.ts';
import { matchNativePaste, suggestPaste } from './smart-paste.ts';

type Editor = ReturnType<typeof createPastedTextDraft>;
type Pending = { run(): void; valid(): boolean };

export function createDraftActions({ input, bar, editor, scope, allowSuggestions }: {
  input: HTMLTextAreaElement;
  bar: HTMLElement;
  editor: Editor;
  scope(): string;
  allowSuggestions(): boolean;
}) {
  const label = bar.querySelector<HTMLElement>('[role=status]')!;
  const apply = bar.querySelector<HTMLButtonElement>('[data-apply]')!;
  const dismiss = bar.querySelector<HTMLButtonElement>('[data-dismiss]')!;
  let current: Pending | null = null;
  let nativePaste: (() => void) | null = null;
  const focus = () => input.focus({ preventScroll: true });

  function clear() {
    nativePaste = null;
    current = null;
    bar.hidden = true;
  }

  function offer(message: string, title: string, run: () => void, check = () => true) {
    const owner = scope(), value = editor.getValue();
    current = { run,
      valid: () => owner === scope() && value === editor.getValue() && check() };
    label.textContent = message;
    apply.textContent = title;
    bar.hidden = false;
  }

  function undoText(saved: PastedTextSnapshot, message: string, restoreMetadata?: () => void) {
    offer(message, '撤销', () => {
      editor.restore(saved);
      editor.handleInput();
      restoreMetadata?.();
      input.scrollTop = saved.scrollTop;
    });
  }

  function suggest(plan: PasteAction, range: number | string, text: string) {
    if (!allowSuggestions()) return;
    offer(plan.label, plan.action, () => {
      const saved = editor.snapshot();
      if (plan.kind === 'text') {
        const end = input.value.length;
        if (!editor.replaceRange(end, end, '\n\n' + plan.replacement)) return;
      } else if (typeof range === 'string') {
        const part = saved.parts.find(item => item.id === range);
        if (!part) return;
        const line = plan.kind === 'code' && (part.at || saved.parts.indexOf(part)) ? '\n' : '';
        if (!editor.replaceFolded(range, line + plan.replacement)) return;
      } else {
        if (input.value.slice(range, range + text.length) !== text) return;
        const line = plan.kind === 'code' && range > 0 && input.value[range - 1] !== '\n' ? '\n' : '';
        if (!editor.replaceRange(range, range + text.length, line + plan.replacement)) return;
        if (plan.selection) input.setSelectionRange(range + plan.selection[0], range + plan.selection[1]);
      }
      undoText(saved, '已更新草稿');
    }, allowSuggestions);
  }

  function onFold(id: string, text: string) {
    const plan = suggestPaste(text);
    if (plan) suggest(plan, id, text);
  }

  function paste(event: ClipboardEvent) {
    clear();
    if (editor.handlePaste(event) || event.defaultPrevented || !allowSuggestions()) return;
    const text = event.clipboardData?.getData('text/plain').replace(/\r\n?/g, '\n');
    if (!text) return;
    const plan = suggestPaste(text);
    if (!plan) return;
    // Leave short pastes and the browser's native undo stack alone. Never
    // offer a replacement for a truncated paste or a subsequent keystroke.
    const { value, selectionStart: start, selectionEnd: end } = input;
    nativePaste = () => {
      if (matchNativePaste(value, start, end, text, input.value)) suggest(plan, start, text);
    };
  }

  function handleInput(event: Event) {
    const pending = nativePaste;
    nativePaste = null;
    editor.handleInput();
    if ((event as InputEvent).inputType === 'insertFromPaste') pending?.();
  }

  function sync() {
    if (!current) return;
    if (!current.valid()) { clear(); return; }
    apply.disabled = input.readOnly || input.disabled;
  }

  function commit() {
    const active = current;
    clear();
    if (active?.valid() && !input.readOnly && !input.disabled) active.run();
    focus();
  }
  function cancel() { clear(); focus(); }
  apply.addEventListener('click', commit);
  dismiss.addEventListener('click', cancel);
  return {
    clear, sync, onFold, paste, handleInput, undoText,
    undoRemoval(message: string, undo: () => void, valid: () => boolean) { offer(message, '撤销', undo, valid); },
    dismiss() { if (!current) return false; cancel(); return true; },
    dispose() {
      clear();
      apply.removeEventListener('click', commit);
      dismiss.removeEventListener('click', cancel);
    },
  };
}
