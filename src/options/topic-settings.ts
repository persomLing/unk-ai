import type { WelcomeTopic } from '../sidepanel/features/welcome/topic-preferences.ts';
interface TopicSettingsOptions {
  root: HTMLElement;
  storage: Parameters<typeof loadWelcomeTopics>[0];
  storageChanges: Pick<typeof chrome.storage.onChanged, 'addListener' | 'removeListener'>;
}
type TopicEditor = HTMLFormElement & { elements: HTMLFormControlsCollection & { title: HTMLInputElement; subtitle: HTMLInputElement; prompt: HTMLTextAreaElement } };

import { icon } from '../sidepanel/icons.ts';
import { decodeWelcomeTopics, loadWelcomeTopics, saveWelcomeTopic, TOPIC_LIMITS, WELCOME_TOPICS_KEY } from '../sidepanel/features/welcome/topic-preferences.ts';

export function installTopicSettings({ root, storage, storageChanges }: TopicSettingsOptions) {
  const doc = root.ownerDocument;
  const controller = new AbortController();
  const { signal } = controller;
  const list = root.querySelector<HTMLElement>('#topics-list')!;
  const add = root.querySelector<HTMLButtonElement>('#topics-add')!;
  const editor = root.querySelector<TopicEditor>('#topics-editor')!;
  const fields = editor.querySelector('fieldset')!;
  const remove = root.querySelector<HTMLButtonElement>('#topics-remove')!;
  const status = root.querySelector<HTMLElement>('#topics-status')!;
  const { title, subtitle, prompt } = editor.elements;
  for (const key of ['title', 'subtitle', 'prompt'] as const) editor.elements[key].maxLength = TOPIC_LIMITS[key];
  let topics: WelcomeTopic[] | null = null;
  let previous: WelcomeTopic | null = null;
  let editorId: string;
  let saving = false;
  let storageRevision = 0;

  function announce(message: string, error = false) {
    status.textContent = message;
    status.classList.toggle('is-error', error);
  }

  function render() {
    const editing = !editor.hidden;
    fields.disabled = saving;
    add.disabled = !topics || editing || topics.length >= TOPIC_LIMITS.count;
    const focusId = (doc.activeElement as HTMLElement | null)?.dataset.editTopic;
    list.replaceChildren();
    if (!topics) return;
    for (const topic of topics) {
      const button = doc.createElement('button');
      button.type = 'button';
      button.className = 'topic-settings-row';
      button.dataset.editTopic = topic.id;
      button.disabled = editing;
      const copy = doc.createElement('span');
      const heading = doc.createElement('strong');
      heading.textContent = topic.title;
      copy.append(heading);
      if (topic.subtitle) {
        const detail = doc.createElement('small');
        detail.textContent = topic.subtitle;
        copy.append(detail);
      }
      const edit = doc.createElement('span');
      edit.innerHTML = icon('pencil');
      button.append(copy, edit);
      list.append(button);
      if (topic.id === focusId && !editing) button.focus({ preventScroll: true });
    }
    if (!topics.length && !editing) list.textContent = '还没有话题。';
  }

  function openEditor(topic: WelcomeTopic | null = null) {
    previous = topic;
    editorId = topic?.id || `topic-${crypto.randomUUID()}`;
    title.value = topic?.title || '';
    subtitle.value = topic?.subtitle || '';
    prompt.value = topic?.prompt || '';
    remove.hidden = !topic;
    editor.hidden = false;
    announce('');
    render();
    title.focus();
  }

  function closeEditor(id?: string) {
    editor.hidden = true;
    previous = null;
    render();
    (([...list.children] as HTMLElement[]).find(button => button.dataset.editTopic === id) || add).focus({ preventScroll: true });
  }

  async function save(deleting = false) {
    if (saving || !topics || editor.hidden) return;
    const next = deleting ? null : { id: editorId, title: title.value, subtitle: subtitle.value, prompt: prompt.value };
    saving = true;
    fields.disabled = true;
    announce('正在保存话题…');
    const revision = storageRevision;
    try {
      const saved = await saveWelcomeTopic({ storage, previous, next, signal });
      if (signal.aborted) return;
      if (revision === storageRevision) topics = saved;
      saving = false;
      closeEditor(next?.id);
      announce(deleting ? '话题已删除。' : '话题已保存。');
    } catch (error) {
      if (signal.aborted) return;
      announce((error as Error).name === 'TimeoutError' ? '话题保存尚未确认，请检查列表后再试。' : (error as Error).message || '话题保存失败。', true);
    } finally {
      saving = false;
      if (!signal.aborted) fields.disabled = false;
    }
  }

  function onStorageChanged(changes: Record<string, chrome.storage.StorageChange>, area: string) {
    if (area !== 'local' || !Object.hasOwn(changes, WELCOME_TOPICS_KEY) || signal.aborted) return;
    storageRevision += 1;
    try { topics = decodeWelcomeTopics(changes[WELCOME_TOPICS_KEY]!.newValue as Parameters<typeof decodeWelcomeTopics>[0]); }
    catch (error) { topics = null; announce((error as Error).message, true); }
    render();
  }

  add.addEventListener('click', () => openEditor(), { signal });
  list.addEventListener('click', event => {
    const id = (event.target as Element).closest<HTMLElement>('[data-edit-topic]')?.dataset.editTopic;
    const topic = topics?.find(item => item.id === id);
    if (topic && editor.hidden) openEditor(topic);
  }, { signal });
  editor.addEventListener('submit', event => { event.preventDefault(); void save(); }, { signal });
  root.querySelector<HTMLButtonElement>('#topics-cancel')!.addEventListener('click', () => { closeEditor(previous?.id); announce(''); }, { signal });
  remove.addEventListener('click', () => { if (previous) void save(true); }, { signal });
  storageChanges.addListener(onStorageChanged);
  void loadWelcomeTopics(storage, signal).then(value => {
    if (signal.aborted || storageRevision) return;
    topics = value;
    render();
  }).catch(error => {
    if (!signal.aborted && !storageRevision) announce(error.message || '无法读取话题灵感。', true);
  });

  return { dispose() { controller.abort(); storageChanges.removeListener(onStorageChanged); } };
}
