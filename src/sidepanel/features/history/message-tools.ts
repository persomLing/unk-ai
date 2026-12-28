import type { Conversation, Message, Attachment } from '../../../types/domain.ts';
import { isBookmarked, localDialog, toggleBookmark } from './history-tools.ts';
import { anchoredSummary } from '../../../utils/summary-anchor.ts';
import { readMemories, updateMemories, availableMemories } from '../../../utils/user-memory.ts';
import { messageSearchText } from '../messages/conversation-find.ts';
import { icon } from '../../icons.ts';

interface Ports {
  current(): Conversation | null | undefined;
  group(): string | undefined;
  blocked(): boolean;
  fork(c: Conversation, m: Message): Promise<void>;
  save(c: Conversation): Promise<unknown>;
  attach(item: Attachment): void;
  notify(message: string, kind?: string): void;
  onExtract?: (c: Conversation, m: Message, target: 'prompt' | 'skill') => void;
  onBookmarkChanged?: () => void;
}

export function createMessageTools(ports: Ports) {
  const error = (e: unknown) => ports.notify((e as Error).message, 'error');
  let activeMenu: { el: HTMLElement; close: () => void } | null = null;

  function closeMenu() {
    activeMenu?.close();
  }

  function open(c: Conversation, m: Message, anchor?: HTMLElement | null) {
    closeMenu();
    const menu = document.createElement('div');
    menu.className = 'ui-popover message-tools-menu';
    menu.setAttribute('data-menu-glider', '');
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', '消息更多操作');
    menu.innerHTML = `<button type="button" role="menuitem" data-fork>${icon('undo')}<span>从这里分支</span></button>`
      + `<button type="button" role="menuitem" data-star>${icon('sparkles')}<span>收藏消息</span></button>`
      + `<button type="button" role="menuitem" data-memory>${icon('article')}<span>记住这条</span></button>`;

    if (ports.onExtract && m.role === 'assistant' && m.status === 'complete' && !m.pluginId && !m.agent) {
      const extractPromptItem = document.createElement('button');
      extractPromptItem.type = 'button';
      extractPromptItem.dataset.extract = 'prompt';
      extractPromptItem.setAttribute('role', 'menuitem');
      extractPromptItem.innerHTML = icon('pencil') + '<span>提炼为提示词</span>';
      extractPromptItem.onclick = () => { close(); if (c === ports.current()) ports.onExtract?.(c, m, 'prompt'); };

      const extractSkillItem = document.createElement('button');
      extractSkillItem.type = 'button';
      extractSkillItem.dataset.extract = 'skill';
      extractSkillItem.setAttribute('role', 'menuitem');
      extractSkillItem.innerHTML = icon('layers') + '<span>提炼为技能</span>';
      extractSkillItem.onclick = () => { close(); if (c === ports.current()) ports.onExtract?.(c, m, 'skill'); };

      menu.append(extractPromptItem, extractSkillItem);
    }
    document.body.append(menu);
    const rect = anchor?.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    const left = rect
      ? Math.max(10, Math.min(window.innerWidth - menuRect.width - 10, rect.right - menuRect.width))
      : Math.max(10, (window.innerWidth - menuRect.width) / 2);
    const spaceBelow = rect ? window.innerHeight - rect.bottom - 10 : 200;
    const top = rect
      ? (spaceBelow >= menuRect.height + 6 ? rect.bottom + 6 : Math.max(10, rect.top - menuRect.height - 6))
      : Math.max(10, (window.innerHeight - menuRect.height) / 2);
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;

    const lifetime = new AbortController();
    const close = () => {
      if (lifetime.signal.aborted) return;
      lifetime.abort();
      menu.remove();
      if (activeMenu?.el === menu) activeMenu = null;
    };
    activeMenu = { el: menu, close };

    void isBookmarked(c, m).then(starred => {
      if (lifetime.signal.aborted) return;
      const starBtn = menu.querySelector<HTMLButtonElement>('[data-star]');
      if (!starBtn) return;
      starBtn.classList.toggle('is-starred', starred);
      starBtn.querySelector('span')!.textContent = starred ? '取消收藏' : '收藏消息';
    });

    menu.querySelector('[data-star]')!.addEventListener('click', () => {
      close();
      void toggleBookmark(c, m).then(result => {
        ports.onBookmarkChanged?.();
        ports.notify(result);
      }).catch(error);
    });

    menu.querySelector('[data-fork]')!.addEventListener('click', () => {
      close();
      if (c === ports.current()) void ports.fork(c, m).catch(error);
    });

    menu.querySelector('[data-memory]')!.addEventListener('click', () => {
      close();
      const group = ports.group();
      const edit = localDialog(
        '记住这条',
        `<p class="unk-modal-note">仅保存在本机。可在设置中管理，引用前需开启手动引用。</p>
         <div class="unk-modal-field"><label for="remember-scope">可用范围</label><select id="remember-scope"><option value="">所有对话（全局）</option></select></div>
         <div class="unk-modal-field"><label for="remember-text">记忆内容</label><textarea id="remember-text" rows="7" maxlength="3000"></textarea></div>
         <div class="unk-modal-footer"><button type="button" class="unk-btn-secondary" data-cancel>取消</button><button type="button" class="unk-btn-primary" data-confirm>保存记忆</button></div>`,
        { footer: false },
      );
      const text = edit.querySelector<HTMLTextAreaElement>('#remember-text')!;
      const scope = edit.querySelector<HTMLSelectElement>('#remember-scope')!;
      text.value = messageSearchText(m, c.messages).slice(0, 3000);
      if (group) scope.add(new Option('仅当前分组', group));
      edit.querySelector('[data-cancel]')!.addEventListener('click', () => edit.close());
      edit.querySelector('[data-confirm]')!.addEventListener('click', () => {
        if (!text.value.trim()) return;
        const item = { id: crypto.randomUUID(), text: text.value, group: scope.value, source: c.id, message: m.id };
        edit.close();
        void updateMemories(data => data.items.unshift(item)).then(() => ports.notify('已记住，可在设置管理')).catch(error);
      });
    });

    document.addEventListener('pointerdown', event => {
      const target = event.target as Node | null;
      if (target && (menu.contains(target) || anchor?.contains(target))) return;
      close();
    }, { capture: true, signal: lifetime.signal });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        close();
        anchor?.focus?.();
      }
    }, { signal: lifetime.signal });
    window.addEventListener('resize', close, { signal: lifetime.signal });
    document.querySelector('#conversation-view')?.addEventListener('scroll', close, { passive: true, signal: lifetime.signal });
    menu.querySelector<HTMLButtonElement>('button')?.focus();
  }

  async function reference() {
    closeMenu();
    const owner = ports.current();
    const group = ports.group();
    const data = await readMemories();
    if (owner !== ports.current() || group !== ports.group()) return;
    const items = availableMemories(data, group);
    const hintText = !data.enabled
      ? '请在设置中开启手动引用。'
      : items.length
        ? '选择一条记忆，可直接核对或微调后加入本轮提问。'
        : '当前范围暂无可用记忆。';

    const dialog = localDialog(
      '本轮引用记忆',
      `<p class="unk-modal-note">${hintText}</p>
       <div class="local-list memory-pick-list"></div>
       <div class="unk-modal-field" data-preview-field hidden>
         <label for="memory-ref-body">核对本轮引用内容（只影响本次发送）</label>
         <textarea id="memory-ref-body" rows="5" maxlength="3000"></textarea>
       </div>
       <div class="unk-modal-footer unk-modal-footer-split">
         <button type="button" class="unk-btn-secondary" data-manage>管理记忆</button>
         <div class="unk-modal-footer-group">
           <button type="button" class="unk-btn-secondary" data-cancel>取消</button>
           <button type="button" class="unk-btn-primary" data-attach disabled>加入本轮</button>
         </div>
       </div>`,
      { footer: false },
    );

    const listEl = dialog.querySelector<HTMLElement>('.memory-pick-list')!;
    const previewField = dialog.querySelector<HTMLElement>('[data-preview-field]')!;
    const body = dialog.querySelector<HTMLTextAreaElement>('#memory-ref-body')!;
    const attachBtn = dialog.querySelector<HTMLButtonElement>('[data-attach]')!;
    let selectedItem: (typeof items)[number] | null = null;

    dialog.querySelector('[data-manage]')!.addEventListener('click', () => {
      dialog.close();
      void chrome.tabs.create({ url: chrome.runtime.getURL('src/options/index.html#memory-section') });
    });
    dialog.querySelector('[data-cancel]')!.addEventListener('click', () => dialog.close());

    for (const item of items) {
      const button = document.createElement('button');
      button.type = 'button';
      const scopeLabel = item.group ? '当前分组' : '全局';
      const title = document.createElement('strong');
      title.textContent = scopeLabel;
      const preview = document.createElement('small');
      preview.textContent = item.text.slice(0, 120);
      button.append(title, preview);
      listEl.append(button);
      button.addEventListener('click', () => {
        selectedItem = item;
        for (const sibling of listEl.querySelectorAll('button')) {
          sibling.classList.toggle('is-selected', sibling === button);
        }
        previewField.hidden = false;
        body.value = item.text;
        attachBtn.disabled = !body.value.trim();
        body.focus();
      });
    }

    body.addEventListener('input', () => {
      attachBtn.disabled = !selectedItem || !body.value.trim();
    });

    attachBtn.addEventListener('click', () => {
      if (!selectedItem || !body.value.trim()) return;
      dialog.close();
      if (owner !== ports.current() || group !== ports.group()) return;
      const text = '本机记忆，仅供参考，不代表已执行的操作。\n' + body.value;
      ports.attach({
        id: crypto.randomUUID(),
        type: 'document',
        name: '记忆 · ' + body.value.slice(0, 20),
        size: new Blob([text]).size,
        text,
        memoryRef: { version: 1, id: selectedItem.id, group: selectedItem.group, source: selectedItem.source, message: selectedItem.message },
      });
    });
  }

  function editSummary() {
    closeMenu();
    const owner = ports.current();
    const anchor = anchoredSummary(owner);
    if (!owner || !anchor || ports.blocked()) return;
    const dialog = localDialog(
      '编辑摘要',
      `<p class="unk-modal-note">作为历史资料发送给模型。清空并保存将重新使用原始历史。</p>
       <div class="unk-modal-field"><label for="summary-edit-body">摘要正文</label><textarea id="summary-edit-body" rows="9" maxlength="6000"></textarea></div>
       <div class="unk-modal-footer"><button type="button" class="unk-btn-secondary" data-cancel>取消</button><button type="button" class="unk-btn-primary" data-save>保存摘要</button></div>`,
      { footer: false },
    );
    const text = dialog.querySelector<HTMLTextAreaElement>('#summary-edit-body')!;
    text.value = anchor.summary.text;
    dialog.querySelector('[data-cancel]')!.addEventListener('click', () => dialog.close());
    dialog.querySelector('[data-save]')!.addEventListener('click', () => {
      dialog.close();
      if (ports.current() !== owner || owner.contextSummary !== anchor.summary || ports.blocked()) return;
      const result = text.value.trim();
      if (result.length > 6000) return ports.notify('摘要请控制在 6000 字以内。');
      if (result) owner.contextSummary = { ...anchor.summary, text: result, compressedAt: new Date().toISOString() };
      else delete owner.contextSummary;
      void ports.save(owner).catch(error);
    });
  }

  return { open, closeMenu, editSummary, reference: () => void reference().catch(error) };
}
