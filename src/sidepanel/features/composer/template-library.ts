import { insertPrompt } from './insert-prompt.ts';
import { parseSlashQuery } from './slash-commands.ts';
import { decodeTemplates, TEMPLATE_KEY, writeTemplate } from '../../../utils/prompt-templates.ts';
import { awaitWithTimeout } from '../../../utils/abortable.ts';
import type { EditableDraft } from '../messages/pasted-text-draft.ts';

interface Ports {
  input: HTMLTextAreaElement;
  owner(): unknown;
  draft(): EditableDraft;
  total(): number;
  apply(value: ReturnType<typeof insertPrompt>): void;
}

export function createTemplateLibrary(ports: Ports) {
  const dialog = document.querySelector<HTMLDialogElement>('#template-library')!;
  const list = dialog.querySelector<HTMLSelectElement>('#template-select')!;
  const title = dialog.querySelector<HTMLInputElement>('#template-name')!;
  const body = dialog.querySelector<HTMLTextAreaElement>('#template-body')!;
  const menu = dialog.querySelector<HTMLInputElement>('[data-menu]')!;
  const status = dialog.querySelector<HTMLOutputElement>('output')!;
  const remove = dialog.querySelector<HTMLButtonElement>('[data-delete]')!;
  const removeCancel = dialog.querySelector<HTMLButtonElement>('[data-delete-cancel]')!;
  const fields = dialog.querySelector<HTMLFieldSetElement>('fieldset')!;
  const { input } = ports;
  let session = 0;
  let items = decodeTemplates(undefined);
  let snapshot: { owner: unknown; draft: EditableDraft; cursor: number; slash: boolean } | undefined;
  let deleteConfirming = false;

  const current = () => items.find(item => item.id === list.value);

  function setDeleteConfirm(active: boolean) {
    deleteConfirming = active;
    remove.textContent = active ? '确认删除' : '删除';
    removeCancel.hidden = !active;
  }

  function select() {
    const item = current();
    title.value = item?.title || '';
    menu.checked = item?.menu === true;
    body.value = item?.text ?? (snapshot?.slash ? '' : snapshot?.draft.text || '');
    remove.disabled = !item;
    setDeleteConfirm(false);
    status.textContent = '';
  }

  function display(id: string) {
    list.replaceChildren(new Option('新建 · 使用输入框文字', ''), ...items.map(item => new Option(item.title, item.id)));
    list.value = id;
    select();
  }

  async function run(work: () => Promise<() => void>) {
    const token = session;
    fields.disabled = true;
    status.textContent = '处理中…';
    try {
      const finish = await work();
      if (session === token) finish();
    } catch (error) {
      if (session === token) {
        status.textContent = error instanceof DOMException && error.name === 'TimeoutError'
          ? '等待超时，请重新打开核对。'
          : (error as Error).message;
      }
    } finally {
      if (session === token) fields.disabled = false;
    }
  }

  function open(slash = false) {
    if (dialog.open || input.disabled || input.readOnly) return;
    if (slash && parseSlashQuery(input.value) === null) return;
    session += 1;
    snapshot = { owner: ports.owner(), draft: ports.draft(), cursor: input.selectionEnd, slash };
    dialog.showModal();
    void run(async () => {
      const data = await awaitWithTimeout(chrome.storage.local.get(TEMPLATE_KEY), { timeoutMs: 4000 });
      const loaded = decodeTemplates(data[TEMPLATE_KEY]);
      return () => {
        items = loaded;
        display(slash ? items[0]?.id || '' : '');
      };
    });
  }

  list.onchange = select;

  dialog.querySelector('button[data-save]')!.addEventListener('click', () => {
    const previous = current();
    const value = {
      id: previous?.id || crypto.randomUUID(),
      title: title.value,
      text: body.value,
      ...(menu.checked ? { menu: true as const } : {}),
    };
    void run(async () => {
      const updated = await writeTemplate(previous, value);
      return () => {
        items = updated;
        display(value.id);
        status.textContent = '已保存到本机。';
      };
    });
  });

  removeCancel.onclick = () => setDeleteConfirm(false);
  remove.onclick = () => {
    const previous = current();
    if (!previous) return;
    if (!deleteConfirming) {
      setDeleteConfirm(true);
      return;
    }
    void run(async () => {
      const updated = await writeTemplate(previous, null);
      return () => {
        items = updated;
        display('');
        status.textContent = '已删除。';
      };
    });
  };

  dialog.querySelector('[data-insert]')!.addEventListener('click', () => {
    if (!snapshot || input.disabled || input.readOnly || ports.owner() !== snapshot.owner
      || JSON.stringify(ports.draft()) !== JSON.stringify(snapshot.draft)) {
      status.textContent = '对话或草稿已变化，请重新打开。';
      return;
    }
    if (!body.value.trim()) {
      status.textContent = '请填写模板正文。';
      return;
    }
    try {
      const value = insertPrompt(snapshot.draft, snapshot.cursor, body.value, snapshot.slash, ports.total());
      dialog.close();
      ports.apply(value);
    } catch (error) {
      status.textContent = (error as Error).message;
    }
  });

  dialog.querySelector('[data-close]')!.addEventListener('click', () => dialog.close());
  dialog.onclose = () => {
    session += 1;
    snapshot = undefined;
    items = [];
    setDeleteConfirm(false);
    list.replaceChildren();
    title.value = body.value = status.textContent = '';
    input.focus();
  };
  return { open };
}
