import { icon } from '../../icons.ts';
import { createLibraryList, libraryItems } from './prompt-library-list.ts';
import { insertPrompt } from './insert-prompt.ts';
import { parseSlashQuery } from './slash-commands.ts';
import { TEMPLATE_KEY } from '../../../utils/prompt-templates.ts';
import { promptEntries, savePrompt } from '../../../utils/prompt-library.ts';
import type { Entry } from '../../../utils/prompt-library.ts';
import { TOPIC_LIMITS, WELCOME_TOPICS_KEY } from '../welcome/topic-preferences.ts';
import { requireIndependentDraftSource } from '../welcome/draft-source.ts';
import { expandPrompt } from './expand-prompt.ts';
import { awaitWithTimeout } from '../../../utils/abortable.ts';
import type { EditableDraft } from '../messages/pasted-text-draft.ts';
import { authorDraft, similarTitle, suggestionKey } from './prompt-author.ts';
import './prompt-library.css';

interface Ports {
  mount?: HTMLElement;
  input?: HTMLTextAreaElement;
  owner(): unknown;
  draft?(): EditableDraft;
  total?(): number;
  apply?(value: ReturnType<typeof insertPrompt>, independent?: { topicId: string; label: string }): void;
  gateway: Parameters<typeof authorDraft>[0];
  profile(): Parameters<typeof authorDraft>[1] | null | Promise<Parameters<typeof authorDraft>[1] | null>;
}

export function createTemplateLibrary(ports: Ports) {
  const modal = ports.mount ? null : document.createElement('dialog');
  const root = ports.mount ?? modal!;
  const libraryTitle = modal ? '提示词' : '提示词库';
  root.id = 'template-library';
  root.setAttribute('aria-labelledby', 'template-title');
  root.innerHTML = `
    <header class="pl-header">
      <button data-list aria-label="返回列表" hidden>${icon('arrow-left')}</button>
      <h2 id="template-title">${libraryTitle}</h2>
      <div class="pl-actions">
        <button data-ai>${icon('sparkles')}AI 帮我创建</button>
        <button data-new>${icon('plus')}新建</button>
      </div>
      <button data-close aria-label="关闭" ${modal ? '' : 'hidden'}>${icon('close')}</button>
    </header>
    <fieldset disabled>
      <div class="pl-layout">
        <div class="pl-browser">
          <label class="pl-search">${icon('search')}<input id="pl-find" type="search" placeholder="搜索提示词名称或正文" aria-label="搜索提示词" autocomplete="off"></label>
          <div id="template-select" role="group" aria-label="提示词列表"></div>
        </div>
        <div class="pl-editor">
          <h3 id="pl-editor-title"></h3>
          <div class="pl-fields">
            <label id="pl-title">名称<input id="template-name" aria-label="模板名称" maxlength="40" placeholder="例如，读懂产品更新"></label>
            <label id="pl-desc">简介<input id="pl-sub" maxlength="72" placeholder="可选，简要说明用途"></label>
            <label><span id="pl-label">提示词正文</span><textarea id="template-body" aria-label="模板正文" rows="6" maxlength="12000"></textarea></label>
            <div id="pl-flags">
              <label><input type="checkbox" id="pl-home">首页展示</label>
              <label><input id="template-menu-pin" type="checkbox" data-menu>选区右键菜单</label>
              <label><input type="checkbox" id="pl-independent">插入时独立提问</label>
              <small>勾选「首页展示」后出现在新对话首页并默认独立提问；独立提问不自动读取网页，右键使用时保留选区；可用 {{北京时间}} 插入当前时间。</small>
            </div>
            <small id="pl-info"></small>
            <details hidden><summary>查看相似内容</summary><pre></pre><button data-update>用草稿更新此项</button></details>
          </div>
          <footer><button data-delete>删除</button><button data-delete-cancel hidden>取消</button><button data-back hidden>返回</button><button data-insert>插入草稿</button><button data-save>保存</button></footer>
        </div>
      </div>
      <label class="pl-pref"><input type="checkbox" id="pl-pref">回答后提示可复用的做法</label>
    </fieldset>
    <div class="pl-feedback"><output role="status"></output><button data-reload hidden>重新读取</button><button data-stop hidden>停止生成</button></div>`;
  if (modal) {
    const tools = document.createElement('div');
    tools.className = 'pl-tools';
    tools.append(root.querySelector('[data-new]')!);
    root.querySelector('.pl-browser')!.append(tools);
    document.body.append(modal);
  }
  root.querySelectorAll('button').forEach(button => { button.type = 'button'; });
  const el = <T extends HTMLElement = HTMLElement>(q: string) => root.querySelector<T>(q)!;
  const field = (q: string) => el<HTMLInputElement>(q);
  const btn = (q: string) => el<HTMLButtonElement>('[data-' + q + ']');
  const fields = el<HTMLFieldSetElement>('fieldset');
  const title = field('#template-name'), sub = field('#pl-sub'), body = el<HTMLTextAreaElement>('textarea');
  const independent = field('#pl-independent'), menu = field('[data-menu]'), home = field('#pl-home'), pref = field('#pl-pref');
  const info = el('#pl-info'), status = el('output'), save = btn('save'), remove = btn('delete'), insert = btn('insert');
  const match = el<HTMLDetailsElement>('details');
  let prompts: Entry[] = [];
  let owner: unknown, draft: EditableDraft | undefined, cursor = 0, slash = false;
  let previous: Entry | undefined;
  let aiMode = false, active: AbortController | undefined;
  let ready = false, disposed = false;
  let confirming = false, updating = false, generated = false, originalSource = '';
  let selected = '', dirty = false;

  const browser = createLibraryList(root, (id, quick) => {
    if (!canReplace()) return;
    select(id);
    if (quick) insert.click();
    else focusEditor();
  }, Boolean(modal));

  function canReplace() {
    return !active && (!dirty || window.confirm('放弃未保存的编辑并切换？'));
  }

  function focusEditor() {
    const target = aiMode ? body : title;
    target.focus({ preventScroll: true });
    if (!modal && root.clientWidth <= 550) el('.pl-editor').scrollIntoView({ block: 'nearest' });
  }

  function showEditor(show: boolean) {
    root.classList.toggle('pl-editing', show);
    btn('list').hidden = !modal || !show;
    el('.pl-actions').hidden = Boolean(modal && show && (aiMode || generated || updating));
    el('#template-title').textContent = modal && show ? el('#pl-editor-title').textContent : libraryTitle;
    if (modal) {
      el('.pl-browser').hidden = show;
      el('.pl-editor').hidden = !show;
      el('.pl-pref').hidden = show;
      el('.pl-fields').scrollTop = 0;
    }
  }

  const close = () => { active?.abort(); active = undefined; modal?.close(); };
  const valid = () => !disposed && (modal ? modal.open && owner === ports.owner() : true);

  function resetDelete() {
    confirming = false;
    remove.textContent = '删除';
    btn('delete-cancel').hidden = true;
  }

  function busy(value: boolean) {
    fields.disabled = value;
    for (const b of root.querySelectorAll<HTMLButtonElement>('.pl-actions button, [data-list]')) b.disabled = value;
    btn('reload').hidden = ready || Boolean(active);
    btn('stop').hidden = !active || !aiMode || !ready;
  }

  async function run(work: (signal: AbortSignal) => Promise<() => void>) {
    if (active || !valid()) { status.textContent = '会话已切换，请重新打开。'; return; }
    ++refreshId;
    const op = active = new AbortController();
    busy(true);
    status.textContent = '处理中…';
    try {
      const finish = await work(op.signal);
      if (!op.signal.aborted && valid()) { status.textContent = ''; finish(); }
      else if (!op.signal.aborted) status.textContent = '会话已切换，请重新打开核对。';
    } catch (e) {
      if (!op.signal.aborted) status.textContent = (e as Error).message || '操作失败，请重试。';
    } finally {
      if (active === op) { active = undefined; busy(!ready); }
    }
  }

  btn('reload').onclick = () => open(slash);

  function listMode() {
    if (!canReplace()) return;
    dirty = false;
    resetDelete();
    status.textContent = '';
    showEditor(false);
    field('#pl-find').focus();
  }

  btn('list').onclick = listMode;
  btn('new').onclick = () => {
    if (!canReplace()) return;
    select('');
    focusEditor();
  };
  btn('stop').onclick = () => {
    active?.abort();
    active = undefined;
    busy(false);
    status.textContent = '已停止，需求已保留。';
  };
  el('.pl-fields').addEventListener('input', () => { dirty = true; status.textContent = ''; resetDelete(); });

  function layout() {
    const ai = aiMode;
    const editorTitle = ai ? 'AI 帮我创建' : updating ? '确认更新' : generated ? '确认 AI 草稿'
      : previous ? '编辑提示词' : '新建提示词';
    el('#pl-editor-title').textContent = editorTitle;
    showEditor(true);
    browser.highlight(selected);
    resetDelete();
    status.textContent = '';
    el('#pl-flags').hidden = ai;
    el('#pl-title').hidden = el('#pl-desc').hidden = ai;
    body.readOnly = false;
    title.maxLength = previous?.topic ? TOPIC_LIMITS.title : 40;
    body.maxLength = previous?.topic ? TOPIC_LIMITS.prompt : 12000;
    el('#pl-label').textContent = ai ? '发送给当前模型的内容 · 可删改' : '提示词正文';
    body.placeholder = ai ? '用自己的话描述想重复使用的提示词，或粘贴一段满意的对话。' : '输入要复用的提示词…';
    remove.hidden = ai || updating || !previous;
    insert.hidden = !ports.input || ai;
    insert.textContent = '插入草稿';
    save.hidden = false;
    save.textContent = ai ? '生成草稿' : updating ? '确认更新' : generated ? '确认保存' : '保存';
    btn('back').hidden = !generated && !ai;
    btn('back').textContent = generated ? '修改需求' : '取消';
    info.textContent = ai ? '只有上方文字会发送给模型，可能产生用量。请先移除隐私信息。生成后可修改，确认才保存。' : '';
    match.hidden = true;
    match.open = false;
  }

  function select(id: string) {
    selected = id;
    dirty = false;
    generated = updating = false;
    aiMode = false;
    previous = prompts.find(p => p.id === id);
    layout();
    title.value = previous?.title || '';
    sub.value = previous?.subtitle || '';
    independent.checked = !!previous?.independent;
    menu.checked = !!previous?.menu;
    home.checked = !!previous?.home;
    body.value = previous?.text ?? (slash ? '' : draft?.text || '');
  }

  function startAI(source: string) {
    previous = undefined;
    aiMode = true;
    generated = updating = false;
    dirty = false;
    selected = '';
    layout();
    title.value = sub.value = '';
    independent.checked = menu.checked = home.checked = false;
    body.value = source;
    body.focus();
  }

  async function read(signal: AbortSignal) {
    const data = await awaitWithTimeout(
      chrome.storage.local.get([TEMPLATE_KEY, WELCOME_TOPICS_KEY, suggestionKey]),
      { signal, timeoutMs: 4000 },
    );
    const entries = promptEntries(data);
    const rows = libraryItems(entries);
    return (reset = true) => {
      prompts = entries;
      pref.checked = data[suggestionKey] !== false;
      browser.update(rows, reset);
    };
  }

  function open(fromSlash = false, source?: string) {
    const input = ports.input;
    if (disposed || active || (modal?.open && ready) || input?.disabled || input?.readOnly || (fromSlash && parseSlashQuery(input?.value) === null)) return;
    slash = fromSlash;
    owner = ports.owner();
    draft = ports.draft?.();
    cursor = input?.selectionEnd || 0;
    ready = false;
    dirty = false;
    if (modal) btn('new').innerHTML = icon('plus') + (!slash && draft?.text.trim() ? '从草稿新建' : '新建');
    showEditor(false);
    if (modal && !modal.open) modal.showModal();
    void run(async signal => {
      const load = await read(signal);
      return () => {
        load(true);
        ready = true;
        if (source !== undefined) startAI(source);
        else if (!modal) select(prompts[0]?.id || '');
        else {
          showEditor(false);
          queueMicrotask(() => { if (valid()) field('#pl-find').focus({ preventScroll: true }); });
        }
      };
    });
  }

  // The options page can remain mounted across tabs and concurrent side-panel edits.
  // Refresh the list without replacing a draft or the snapshot used to guard its save.
  let refreshId = 0;
  const refresh = async (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area !== 'local' || !ready || active || disposed || !ports.mount) return;
    if (![TEMPLATE_KEY, WELCOME_TOPICS_KEY, suggestionKey].some(key => key in changes)) return;
    const version = ++refreshId;
    try {
      const load = await read(AbortSignal.timeout(5000));
      if (version !== refreshId || disposed || active) return;
      load(false);
      if (!dirty && !aiMode && !generated && !updating) select(selected);
    } catch {
      if (!disposed && version === refreshId && !active) status.textContent = '列表刷新失败，请重新打开设置核对。';
    }
  };
  if (ports.mount) chrome.storage.onChanged.addListener(refresh);

  function compare() {
    match.hidden = true;
    if (aiMode || previous) return;
    const p = prompts.find(item => similarTitle(item.title, title.value));
    if (!p) return;
    match.hidden = false;
    el('summary').textContent = '相似内容 · ' + p.title;
    el('pre').textContent = p.text;
    btn('update').hidden = false;
    btn('update').onclick = () => {
      previous = p;
      updating = true;
      independent.checked = !!p.independent;
      menu.checked = !!p.menu;
      home.checked = !!p.home;
      layout();
      info.textContent = '将替换「' + p.title + '」的内容，请核对后确认。';
      btn('back').hidden = false;
      btn('back').textContent = '改为新建';
    };
  }
  title.oninput = compare;

  btn('ai').onclick = () => {
    const inNewMode = !previous && !aiMode && !generated && !updating && (!modal || root.classList.contains('pl-editing'));
    if (inNewMode) {
      const seed = [title.value.trim(), body.value.trim()].filter(Boolean).join('\n') || (modal && !slash ? draft?.text || '' : '');
      startAI(seed);
      focusEditor();
      return;
    }
    if (!canReplace()) return;
    startAI(modal && !slash ? draft?.text || '' : '');
    focusEditor();
  };

  btn('back').onclick = () => {
    if (updating) { previous = undefined; updating = false; layout(); compare(); }
    else if (generated) startAI(originalSource);
    else if (modal) { dirty = false; listMode(); }
    else select(prompts[0]?.id || '');
  };

  pref.onchange = () => {
    const enabled = pref.checked;
    void run(async signal => {
      try { await awaitWithTimeout(chrome.storage.local.set({ [suggestionKey]: enabled }), { signal }); }
      catch (e) { if (!signal.aborted) pref.checked = !enabled; throw e; }
      return () => { status.textContent = enabled ? '已开启建议。' : '已关闭建议。'; };
    });
  };

  function generate() {
    const source = body.value;
    void run(async signal => {
      const account = ports.owner();
      const profile = await awaitWithTimeout(Promise.resolve(ports.profile()), { signal, timeoutMs: 5000 });
      if (!profile || !valid() || account !== ports.owner()) throw new Error('请检查登录状态与对话模型后重试。');
      const result = await authorDraft(
        ports.gateway,
        profile,
        source,
        AbortSignal.any([signal, AbortSignal.timeout(32000)]),
        'prompt',
      );
      return () => {
        if (account !== ports.owner()) { status.textContent = '账号已切换，请重新生成。'; return; }
        dirty = true;
        originalSource = source;
        generated = true;
        aiMode = false;
        layout();
        title.value = result.title;
        sub.value = result.description;
        body.value = result.text;
        home.checked = result.home;
        independent.checked = result.home;
        info.textContent = 'AI 建议 · ' + result.reason + ' 请核对内容和隐私后保存。';
        compare();
      };
    });
  }

  function commit(deleting: boolean) {
    const oldPrompt = previous;
    const name = title.value.trim(), description = sub.value.trim(), text = body.value;
    void run(async signal => {
      let nextSelected = '';
      const id = oldPrompt?.id || crypto.randomUUID();
      await savePrompt(oldPrompt, deleting ? null : {
        id,
        title: name,
        text,
        subtitle: description,
        ...(home.checked ? { home: true } : {}),
        ...(independent.checked ? { independent: true } : {}),
        ...(menu.checked ? { menu: true } : {}),
      }, signal);
      if (!deleting) nextSelected = id;
      signal.throwIfAborted();
      const load = await read(signal);
      return () => {
        load();
        select(deleting && !modal ? prompts[0]?.id || '' : nextSelected);
        if (deleting && modal) showEditor(false);
        status.textContent = deleting ? '已删除。' : '已保存到本机。';
      };
    });
  }

  save.onclick = () => aiMode ? generate() : commit(false);
  remove.onclick = () => {
    if (!confirming) { confirming = true; remove.textContent = '确认删除'; btn('delete-cancel').hidden = false; return; }
    commit(true);
  };
  btn('delete-cancel').onclick = resetDelete;

  insert.onclick = () => {
    const input = ports.input;
    if (!valid() || !input || input.disabled || input.readOnly || !draft || JSON.stringify(ports.draft?.()) !== JSON.stringify(draft)) {
      status.textContent = '对话或草稿已变化，请重新打开。';
      return;
    }
    if (!body.value.trim()) { status.textContent = '请填写提示词正文。'; return; }
    try {
      const value = insertPrompt(draft, cursor, expandPrompt(body.value), slash, ports.total!());
      const source = independent.checked
        ? { topicId: previous?.topic?.id || 'tpl-' + (previous?.id || crypto.randomUUID()), label: title.value.trim() || '独立提问' }
        : undefined;
      if (source) requireIndependentDraftSource(source);
      close();
      ports.apply?.(value, source);
    } catch (e) {
      status.textContent = (e as Error).message;
    }
  };

  btn('close').onclick = close;
  if (modal) modal.oncancel = () => { active?.abort(); active = undefined; };
  if (modal) modal.onclose = () => {
    if (modal.open) return;
    active?.abort();
    active = undefined;
    draft = previous = undefined;
    owner = undefined;
    prompts = [];
    browser.update([], true);
    originalSource = body.value = title.value = sub.value = status.textContent = el('pre').textContent = '';
    btn('update').onclick = null;
    ports.input?.focus();
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    if (ports.mount) chrome.storage.onChanged.removeListener(refresh);
    close();
    root.remove();
  };
  window.addEventListener('pagehide', dispose, { once: true });
  return { open, dispose };
}

export { expandPrompt } from './expand-prompt.ts';
