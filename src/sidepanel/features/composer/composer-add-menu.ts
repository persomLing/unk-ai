import type { SkillLibrarySnapshot, SkillRecord } from '../skills/skill-library.ts';

interface AddMenuOptions {
  root: HTMLElement;
  trigger: HTMLButtonElement;
  store: {
    list(options: { signal: AbortSignal }): Promise<SkillLibrarySnapshot>;
    subscribe?: (listener: (snapshot: SkillLibrarySnapshot) => void) => () => void;
  };
  getContextKey?: () => unknown;
  getSkillBlockReason?: () => string;
  getSelectedSkillId?: () => string;
  onApplySkill: (record: SkillRecord) => unknown;
  onOpenSkills: (options?: { recordId?: string }) => unknown;
  onOpenPlugins?: () => unknown;
  onOpenPluginUpdate?: (id: string) => unknown;
  onTogglePlugin?: (id: string) => void;
  onNotice?: (text: string, level: 'info' | 'error') => unknown;
}

type MenuSession = { controller: AbortController; signal: AbortSignal; contextKey: unknown };

import { parseSkillMarkdown } from '../skills/skill-format.ts';
import { icon } from '../../icons.ts';

/** A composer menu owns selection only; file, Agent and send actions keep their existing owners. */
export function createComposerAddMenu({ root, trigger, store, getContextKey = () => '',
  getSkillBlockReason = () => '', getSelectedSkillId = () => '', onApplySkill, onOpenSkills, onOpenPlugins, onOpenPluginUpdate, onTogglePlugin,
  onNotice = () => {} }: AddMenuOptions) {
  const document = root.ownerDocument;
  const list = root.querySelector<HTMLElement>('[data-menu-skills]')!;
  let disposed = false, session: MenuSession | null = null, records: SkillRecord[] = [], loaded = false, presentationKey = '';
  const presentation = () => JSON.stringify([getSkillBlockReason(), getSelectedSkillId()]);
  const current = (token: MenuSession) => !disposed && token === session && !token.signal.aborted
    && !root.hidden && Object.is(token.contextKey, getContextKey());
  const items = () => [...root.querySelectorAll('button')].filter(button => !button.disabled
    && button.getAttribute('aria-disabled') !== 'true' && !button.closest('[hidden]'));

  function findGroupElements(group: string) {
    const toggles = [...root.querySelectorAll<HTMLButtonElement>('button')];
    const toggle = toggles.find(node => node.dataset?.menuGroupToggle === group) || null;
    const panels = [...root.querySelectorAll<HTMLElement>('[data-menu-group-panel]')];
    const panel = panels.find(node => node.dataset?.menuGroupPanel === group) || null;
    const metas = [...root.querySelectorAll<HTMLElement>('[data-menu-group-meta]')];
    const meta = metas.find(node => node.dataset?.menuGroupMeta === group) || null;
    return { toggle, panel, meta };
  }

  function setGroupExpanded(group: string, expanded: boolean): void {
    const { toggle, panel } = findGroupElements(group);
    if (!toggle || !panel) return;
    panel.hidden = !expanded;
    toggle.setAttribute('aria-expanded', String(expanded));
  }

  function syncPluginMeta(): void {
    const { panel, meta } = findGroupElements('plugins');
    if (!panel && !meta) return;
    const slot = root.querySelector<HTMLElement>('[data-plugin-slot="composer.add-menu"]');
    const entries = slot ? [...slot.querySelectorAll<HTMLButtonElement>('button')].filter(b => Boolean(b.dataset?.pluginEntry)) : [];
    const active = entries.some(b => b.getAttribute('aria-pressed') === 'true');
    const hasUpdate = slot ? [...slot.querySelectorAll<HTMLButtonElement>('button')].some(b => Boolean(b.dataset?.pluginUpdate)) : false;
    if (meta) {
      meta.textContent = active ? '已开启' : hasUpdate ? '有更新' : entries.length ? `${entries.length} 个` : '未安装';
      meta.classList?.toggle?.('is-accent', active || hasUpdate);
    }
    if (panel) {
      let empty = [...panel.children].find(node => (node as HTMLElement).dataset?.menuPluginsEmpty === 'true') as HTMLButtonElement | undefined;
      if (!entries.length) {
        if (!empty) {
          empty = document.createElement('button');
          empty.type = 'button';
          empty.dataset.menuAction = 'plugins';
          empty.dataset.menuPluginsEmpty = 'true';
          empty.setAttribute('role', 'menuitem');
          empty.innerHTML = `${icon('plus')}<span class="add-menu-name">安装工作台</span><span class="add-menu-description">前往插件中心浏览</span>`;
          panel.append(empty);
        }
        empty.hidden = false;
      } else if (empty) {
        empty.hidden = true;
      }
    }
  }

  function syncSkillMeta(): void {
    const { meta } = findGroupElements('skills');
    if (!meta) return;
    const selectedId = getSelectedSkillId();
    const selectedRecord = selectedId ? records.find(item => item.id === selectedId) : undefined;
    if (selectedRecord) {
      const parsed = parseSkillMarkdown(selectedRecord.raw, { fileName: selectedRecord.sourceFileName });
      meta.textContent = `已选 · ${parsed.name}`;
      meta.classList?.toggle?.('is-accent', true);
      return;
    }
    meta.textContent = loaded ? (records.length ? `${records.length} 项` : '未导入') : '';
    meta.classList?.toggle?.('is-accent', false);
  }

  function collapseGroups(): void {
    setGroupExpanded('plugins', false);
    setGroupExpanded('skills', false);
  }

  function close({ restoreFocus = false } = {}) {
    session?.controller.abort(); session = null;
    collapseGroups();
    root.hidden = true; trigger.setAttribute('aria-expanded', 'false');
    if (restoreFocus && !trigger.disabled && !disposed) trigger.focus();
  }

  function renderSkills(next: SkillRecord[]): void {
    records = structuredClone(next);
    loaded = true; presentationKey = presentation();
    const focusedId = (document.activeElement as HTMLElement | null)?.dataset?.skillId;
    const focusedImport = list.contains(document.activeElement) && (document.activeElement as HTMLElement | null)?.dataset?.menuAction === 'skills';
    list.replaceChildren();
    if (!records.length) {
      const button = document.createElement('button');
      button.type = 'button'; button.dataset.menuAction = 'skills'; button.setAttribute('role', 'menuitem');
      button.innerHTML = `${icon('plus')}<span class="add-menu-name">导入 Skill</span><span class="add-menu-description">添加常用工作指南</span>`;
      list.append(button);
      syncSkillMeta();
      if (focusedImport) button.focus();
      return;
    }
    for (const record of records) {
      const parsed = parseSkillMarkdown(record.raw, { fileName: record.sourceFileName });
      const supported = parsed.compatibility.status === 'compatible';
      const blocked = supported ? getSkillBlockReason() : '';
      const selected = getSelectedSkillId() === record.id;
      const button = document.createElement('button');
      button.type = 'button'; button.dataset.skillId = record.id; button.setAttribute('role', 'menuitem');
      button.setAttribute('aria-disabled', String(Boolean(blocked)));
      button.title = blocked || (supported ? parsed.description : '查看未满足的依赖');
      const glyph = document.createElement('span'); glyph.className = 'add-menu-skill-icon'; glyph.innerHTML = icon('sparkles');
      const name = document.createElement('span'); name.className = 'add-menu-name'; name.textContent = parsed.name;
      const description = document.createElement('span'); description.className = 'add-menu-description';
      description.textContent = supported ? parsed.description : '需适配 · 查看原因';
      button.append(glyph, name, description);
      if (record.builtin) { const builtinBadge = document.createElement('span'); builtinBadge.className = 'add-menu-builtin'; builtinBadge.textContent = '内置'; button.append(builtinBadge); }
      if (selected) { const mark = document.createElement('span'); mark.className = 'add-menu-selected'; mark.textContent = '已选'; button.append(mark); }
      list.append(button);
      if (focusedId === record.id) button.focus();
    }
    syncSkillMeta();
  }

  async function open({ last = false } = {}) {
    if (disposed || trigger.disabled) return;
    close();
    const controller = new AbortController();
    const token = session = { controller, signal: controller.signal, contextKey: getContextKey() };
    records = []; loaded = false;
    collapseGroups();
    syncPluginMeta();
    syncSkillMeta();
    root.hidden = false; trigger.setAttribute('aria-expanded', 'true');
    list.textContent = '读取技能…';
    const initialFocus = last ? items().at(-1) : items()[0];
    initialFocus?.focus();
    try {
      const snapshot = await store.list({ signal: token.signal });
      if (current(token)) {
        const keepLast = last && document.activeElement === initialFocus;
        renderSkills(snapshot.records);
        if (keepLast) items().at(-1)?.focus();
      }
    } catch {
      if (current(token)) list.textContent = '暂时无法读取技能，请打开技能库重试。';
    }
  }

  function sync() {
    if (!session) return;
    if (!current(session) || trigger.disabled) { close(); return; }
    syncPluginMeta();
    if (loaded && presentationKey !== presentation()) renderSkills(records);
  }

  const toggle = () => { if (root.hidden) void open(); else close({ restoreFocus: true }); };
  const beforeAction = (event: MouseEvent) => {
    const button = (event.target as Element).closest('button');
    if (!button || !root.contains(button)) return;
    if (!session || !current(session)) {
      event.preventDefault(); event.stopImmediatePropagation(); close();
    }
  };
  const click = (event: MouseEvent) => {
    const button = (event.target as Element).closest('button');
    if (!button || !root.contains(button) || button.disabled) return;
    if (!session || !current(session)) { close(); return; }
    if (button.dataset.menuGroupToggle) {
      const group = button.dataset.menuGroupToggle;
      const expanded = button.getAttribute('aria-expanded') === 'true';
      if (group === 'plugins') syncPluginMeta();
      setGroupExpanded(group, !expanded);
      return;
    }
    if (button.dataset.pluginUpdate && onOpenPluginUpdate) {
      const id = button.dataset.pluginUpdate;
      close();
      onOpenPluginUpdate(id);
      return;
    }
    // Switching workbenches replaces the entry buttons. Close while this
    // selection still belongs to the current menu session.
    if (button.dataset.pluginEntry && onTogglePlugin) {
      const id = button.dataset.pluginEntry;
      close({ restoreFocus: true });
      onTogglePlugin(id);
      return;
    }
    const record = records.find(item => item.id === button.dataset.skillId);
    if (record) {
      const parsed = parseSkillMarkdown(record.raw, { fileName: record.sourceFileName });
      if (parsed.compatibility.status !== 'compatible') { close(); onOpenSkills({ recordId: record.id }); return; }
      const blocked = getSkillBlockReason();
      if (blocked) { onNotice(blocked, 'info'); return; }
      try { onApplySkill(structuredClone(record)); close(); }
      catch (error) { onNotice((error as Error).message || '无法选用此技能。', 'error'); }
      return;
    }
    if (button.dataset.menuAction === 'skills') { close(); onOpenSkills(); return; }
    if (button.dataset.menuAction === 'plugins') { close(); onOpenPlugins?.(); return; }
    // Existing input and Agent listeners execute the selected action.
    close();
  };
  const keydown = (event: KeyboardEvent) => {
    if (root.hidden) {
      if (event.target === trigger && ['ArrowDown', 'ArrowUp'].includes(event.key)) { event.preventDefault(); void open({ last: event.key === 'ArrowUp' }); }
      return;
    }
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close({ restoreFocus: true }); return; }
    if (event.key === 'Tab') { close({ restoreFocus: true }); return; }
    if (!root.contains(event.target as Node | null) && event.target !== trigger) return;
    const active = document.activeElement as HTMLButtonElement | null;
    if (event.key === 'ArrowRight' && active?.dataset?.menuGroupToggle) {
      event.preventDefault();
      const group = active.dataset.menuGroupToggle;
      if (group === 'plugins') syncPluginMeta();
      setGroupExpanded(group, true);
      const { panel } = findGroupElements(group);
      const first = panel ? [...panel.querySelectorAll<HTMLButtonElement>('button')].find(b => !b.disabled && !b.hidden && b.getAttribute('aria-disabled') !== 'true') : null;
      first?.focus();
      return;
    }
    if (event.key === 'ArrowLeft' && active) {
      const group = active.dataset?.menuGroupToggle || active.closest?.<HTMLElement>('[data-menu-group-panel]')?.dataset?.menuGroupPanel;
      if (group) {
        const { toggle, panel } = findGroupElements(group);
        if (panel && !panel.hidden) {
          event.preventDefault();
          setGroupExpanded(group, false);
          toggle?.focus();
          return;
        }
      }
    }
    const choices = items(), index = choices.indexOf(active as HTMLButtonElement);
    let next;
    if (event.key === 'ArrowDown') next = (index + 1) % choices.length;
    if (event.key === 'ArrowUp') next = (index - 1 + choices.length) % choices.length;
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = choices.length - 1;
    if (next !== undefined) { event.preventDefault(); choices[next]?.focus(); }
  };
  const outside = (event: PointerEvent) => { if (!root.contains(event.target as Node | null) && !trigger.contains(event.target as Node | null)) close(); };
  trigger.addEventListener('click', toggle);
  root.addEventListener('click', beforeAction, true);
  root.addEventListener('click', click);
  document.addEventListener('keydown', keydown);
  document.addEventListener('pointerdown', outside);
  const unsubscribe = store.subscribe?.(snapshot => { if (session && current(session)) renderSkills(snapshot.records); });
  return Object.freeze({ open, close, sync,
    dispose() {
      if (disposed) return;
      close(); disposed = true; unsubscribe?.();
      trigger.removeEventListener('click', toggle); root.removeEventListener('click', beforeAction, true); root.removeEventListener('click', click);
      document.removeEventListener('keydown', keydown); document.removeEventListener('pointerdown', outside);
    },
  });
}
