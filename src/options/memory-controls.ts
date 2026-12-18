import { readMemories, updateMemories } from '../utils/user-memory.ts';
import type { Memory } from '../utils/user-memory.ts';
import { normalizeConversationOrganization } from '../utils/conversation-organization.ts';
import { awaitWithTimeout } from '../utils/abortable.ts';
import { icon } from '../sidepanel/icons.ts';
import { emptyState } from '../ui/empty-state.ts';

export function bindMemories() {
  const root = document.querySelector<HTMLElement>('#memory-section')!;
  root.innerHTML = `<div class="section-heading">
      <span class="section-symbol">${icon('article')}</span>
      <div>
        <h2 id="memory-title">偏好与记忆 <span class="section-badge">自动保存</span></h2>
        <p>保存在本机。开启后可在侧栏「＋」或消息操作中手动引用，仅用于所选回合，不自动提取。</p>
      </div>
    </div>
    <label class="toggle-card" for="memory-manual-enabled">
      <span><strong>允许手动引用</strong><small>开启后可在侧栏选择已保存的记忆加入当前提问</small></span>
      <span class="ui-switch"><input id="memory-manual-enabled" type="checkbox" role="switch" /><i aria-hidden="true"></i></span>
    </label>
    <div class="memory-editor-card">
      <div class="memory-editor-head">
        <strong data-editor-heading>新增记忆</strong>
        <span class="memory-char-count" data-char-count>0 / 3,000</span>
      </div>
      <div class="field">
        <label for="memory-scope-select">可用范围</label>
        <select id="memory-scope-select" aria-label="可用范围"></select>
      </div>
      <div class="field">
        <label for="memory-content-input">记忆内容</label>
        <textarea id="memory-content-input" class="local-input" rows="4" placeholder="例如：解释专业术语时附带英文原词和简明示例" maxlength="3000"></textarea>
      </div>
      <div class="memory-editor-actions">
        <button class="button button-secondary" type="button" data-cancel hidden>取消编辑</button>
        <button class="button button-primary" type="button" data-save>新增记忆</button>
      </div>
    </div>
    <output class="inline-feedback" role="status" hidden></output>
    <div class="memory-list-header">
      <input class="local-input memory-search-input" type="search" placeholder="查找记忆内容或分组" aria-label="查找记忆" />
      <div class="memory-clear-wrap">
        <button class="inline-action is-danger" type="button" data-clear>清空全部</button>
        <button class="inline-action" type="button" data-clear-cancel hidden>取消</button>
      </div>
    </div>
    <div class="memory-list"></div>`;

  const save = root.querySelector<HTMLButtonElement>('[data-save]')!;
  const cancel = root.querySelector<HTMLButtonElement>('[data-cancel]')!;
  const clear = root.querySelector<HTMLButtonElement>('[data-clear]')!;
  const clearCancel = root.querySelector<HTMLButtonElement>('[data-clear-cancel]')!;
  const editorHeading = root.querySelector<HTMLElement>('[data-editor-heading]')!;
  const charCount = root.querySelector<HTMLElement>('[data-char-count]')!;
  const scope = root.querySelector<HTMLSelectElement>('#memory-scope-select')!;
  const text = root.querySelector<HTMLTextAreaElement>('#memory-content-input')!;
  const enabled = root.querySelector<HTMLInputElement>('#memory-manual-enabled')!;
  const search = root.querySelector<HTMLInputElement>('[type="search"]')!;
  const status = root.querySelector<HTMLOutputElement>('output')!;
  const list = root.querySelector<HTMLElement>('.memory-list')!;

  let editing: Memory | undefined;
  let busy = false;
  let clearConfirming = false;
  let deleteConfirmId: string | null = null;
  let cachedItems: Memory[] = [];
  let cachedGroups: { id: string; name: string }[] = [];

  function setStatus(message: string, kind: '' | 'success' | 'error' = '') {
    status.textContent = message;
    status.className = `inline-feedback ${kind}`.trim();
    status.hidden = !message;
  }

  function updateCount() {
    charCount.textContent = `${text.value.length.toLocaleString('zh-CN')} / 3,000`;
  }

  function setClearConfirm(active: boolean) {
    clearConfirming = active;
    clear.textContent = active ? '确认清空全部' : '清空全部';
    clearCancel.hidden = !active;
  }

  function reset() {
    editing = undefined;
    editorHeading.textContent = '新增记忆';
    save.textContent = '新增记忆';
    cancel.hidden = true;
    text.value = '';
    scope.value = '';
    updateCount();
  }

  function report(error: Error) {
    setStatus(error.message, 'error');
  }

  function renderList() {
    list.replaceChildren();
    clear.disabled = busy || !cachedItems.length;
    if (!cachedItems.length) {
      setClearConfirm(false);
      list.innerHTML = emptyState({
        symbol: 'article',
        title: '还没有保存的记忆',
        hint: '可在上方新增常用背景或回答偏好，或在侧栏消息中点击「记住这条」。',
      });
      return;
    }

    const query = search.value.trim().toLowerCase();
    let visibleCount = 0;
    for (const item of cachedItems) {
      const scopeLabel = item.group
        ? cachedGroups.find(group => group.id === item.group)?.name || '分组已移除'
        : '全局';
      const searchable = `${scopeLabel} ${item.text}`.toLowerCase();
      if (query && !searchable.includes(query)) continue;
      visibleCount += 1;

      const card = document.createElement('div');
      card.className = `memory-card${editing?.id === item.id ? ' is-editing' : ''}`;

      const head = document.createElement('div');
      head.className = 'memory-card-head';
      const badge = document.createElement('span');
      badge.className = `memory-scope-badge${item.group ? '' : ' is-global'}`;
      badge.textContent = scopeLabel;

      const actions = document.createElement('div');
      actions.className = 'memory-card-actions';

      if (deleteConfirmId === item.id) {
        const cancelDel = document.createElement('button');
        cancelDel.type = 'button';
        cancelDel.className = 'inline-action is-compact';
        cancelDel.textContent = '取消';
        cancelDel.disabled = busy;
        cancelDel.onclick = () => { deleteConfirmId = null; renderList(); };

        const confirmDel = document.createElement('button');
        confirmDel.type = 'button';
        confirmDel.className = 'inline-action is-danger is-compact';
        confirmDel.textContent = '确认删除';
        confirmDel.disabled = busy;
        confirmDel.onclick = () => {
          deleteConfirmId = null;
          void write(data => {
            if (JSON.stringify(data.items.find(entry => entry.id === item.id)) !== JSON.stringify(item)) {
              throw new Error('记忆已变化，请重新载入。');
            }
            data.items = data.items.filter(entry => entry.id !== item.id);
          });
        };
        actions.append(cancelDel, confirmDel);
      } else {
        const edit = document.createElement('button');
        edit.type = 'button';
        edit.className = 'inline-action is-compact';
        edit.textContent = '编辑';
        edit.disabled = busy;
        edit.onclick = () => {
          editing = item;
          deleteConfirmId = null;
          editorHeading.textContent = '编辑记忆';
          text.value = item.text;
          scope.value = item.group;
          save.textContent = '保存修改';
          cancel.hidden = false;
          updateCount();
          renderList();
          text.focus();
        };

        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'inline-action is-danger is-compact';
        remove.textContent = '删除';
        remove.disabled = busy;
        remove.onclick = () => {
          deleteConfirmId = item.id;
          renderList();
        };
        actions.append(edit, remove);
      }

      head.append(badge, actions);

      const body = document.createElement('p');
      body.className = 'memory-card-body';
      body.textContent = item.text;

      card.append(head, body);
      list.append(card);
    }

    if (!visibleCount) {
      list.innerHTML = emptyState({
        symbol: 'search',
        title: '没有匹配的记忆',
        hint: '试试更短的关键词，或清空搜索查看全部记忆。',
      });
    }
  }

  let reloadVersion = 0;
  async function reload() {
    const version = ++reloadVersion;
    const groups = normalizeConversationOrganization((await awaitWithTimeout(chrome.storage.local.get('conversationOrganization'))).conversationOrganization).groups;
    const data = await readMemories();
    if (version !== reloadVersion) return;
    const previous = scope.value;
    scope.replaceChildren(new Option('所有对话（全局）', ''), ...groups.map(group => new Option(group.name, group.id)));
    scope.value = previous;
    enabled.checked = data.enabled;
    cachedGroups = groups;
    cachedItems = data.items;
    renderList();
  }

  async function write(operation: Parameters<typeof updateMemories>[0]) {
    if (busy) return;
    busy = true;
    const draft = { text: text.value, scope: scope.value, editing };
    root.querySelectorAll<HTMLButtonElement>('button').forEach(button => { button.disabled = true; });
    enabled.disabled = true;
    try {
      await updateMemories(operation);
      if (text.value === draft.text && scope.value === draft.scope && editing === draft.editing) reset();
      setClearConfirm(false);
      await reload();
      setStatus('已保存到本机。', 'success');
    } catch (error) {
      try { enabled.checked = (await readMemories()).enabled; } catch {}
      report(error as Error);
    } finally {
      busy = false;
      root.querySelectorAll<HTMLButtonElement>('button').forEach(button => { button.disabled = false; });
      enabled.disabled = false;
      renderList();
    }
  }

  enabled.onchange = () => {
    const value = enabled.checked;
    void write(data => { data.enabled = value; });
  };
  text.oninput = updateCount;
  search.oninput = renderList;
  cancel.onclick = () => { reset(); renderList(); };
  clearCancel.onclick = () => setClearConfirm(false);
  clear.onclick = () => {
    if (!cachedItems.length) return;
    if (!clearConfirming) { setClearConfirm(true); return; }
    void write(data => { data.items = []; });
  };
  save.onclick = () => {
    if (!text.value.trim() || scope.selectedIndex < 0) {
      setStatus('请填写内容并选择可用范围。', 'error');
      return;
    }
    const old = editing;
    const item = { ...old, id: old?.id || crypto.randomUUID(), text: text.value, group: scope.value };
    void write(data => {
      if (old && JSON.stringify(data.items.find(entry => entry.id === old.id)) !== JSON.stringify(old)) {
        throw new Error('记忆已变化，请重新载入。');
      }
      data.items = [item, ...data.items.filter(entry => entry.id !== item.id)];
    });
  };

  chrome.storage.onChanged?.addListener((changes, area) => {
    if (area !== 'local' || busy || !(changes.userMemories || changes.conversationOrganization)) return;
    setClearConfirm(false);
    deleteConfirmId = '';
    void reload().catch(report);
  });
  updateCount();
  void reload().catch(report);
}
