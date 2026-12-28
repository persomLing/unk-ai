import type { ConversationState, QueueItem } from '../../../app/conversation-service.ts';
import { beginQueueReview } from '../../../app/conversation-queue.ts';
import { awaitWithTimeout } from '../../../utils/abortable.ts';
import { icon } from '../../icons.ts';
import { escapeHtml } from '../../core/dom.ts';
import { queueWaitReason } from './queue-preview.ts';

interface ReviewPorts {
  state: Pick<ConversationState, 'messageQueue' | 'conversation' | 'disablePageContext' | 'selectedModelId'>;
  openButton: HTMLButtonElement;
  dialog: HTMLDialogElement;
  modelName(id?: string): string | undefined;
  conversationName(id: string): string | undefined;
  recall(item: QueueItem, notify: (text: string) => void): boolean;
  resume(): void;
}

export function createQueueReview({ state, openButton, dialog, modelName, conversationName, recall, resume }: ReviewPorts) {
  const list = dialog.querySelector('ol')!;
  const hint = dialog.querySelector<HTMLElement>('.queue-hint')!;
  const total = dialog.querySelector<HTMLElement>('[data-total]')!;
  const finish = dialog.querySelector<HTMLButtonElement>('[data-finish]')!;
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let session: ReturnType<typeof beginQueueReview> | undefined;
  let targets: AbortController | undefined;
  let editing: QueueItem | undefined;
  let rows = new Map<HTMLElement, QueueItem>();
  const notify = (text: string) => { hint.textContent = text; };

  function describePage(item: QueueItem, row: HTMLElement, signal: AbortSignal) {
    const label = row.querySelector<HTMLElement>('[data-page]')!;
    const selection = item.selection?.source === 'conversation' ? item.selection.webpageSelection : item.selection;
    const savedUrl = item.pageCommand?.target?.url || selection?.url;
    function show(url?: string) {
      label.textContent = url ? '网页 · ' + url : '未能确认原网页';
      label.title = url || '';
    }
    if (savedUrl) return show(savedUrl);
    if (!item.pageContextEnabled || item.readingPolicy?.scope === 'none') { label.hidden = true; return; }
    label.textContent = '正在核对原网页…';
    void awaitWithTimeout(item.pageTargetPromise, { signal, timeoutMs: 4000 }).then(target => target?.url, () => undefined)
      .then(url => { if (!signal.aborted && rows.get(row) === item) show(url); });
  }

  function render(focus?: QueueItem, action?: string) {
    if (!session || !dialog.open) return;
    const review = session;
    const items = state.messageQueue;
    if (editing && !items.includes(editing)) editing = undefined;
    const activeRow = list.querySelector('textarea')?.closest('li');
    const retained = editing && activeRow && rows.get(activeRow) === editing ? activeRow : null;
    const active = dialog.ownerDocument.activeElement;
    if (!focus && !editing && active instanceof HTMLButtonElement && list.contains(active)) {
      focus = rows.get(active.closest('li')!);
      action = active.dataset.action;
    }
    const scroll = list.scrollTop;
    targets?.abort();
    targets = new AbortController();
    rows = new Map();
    const nodes: HTMLElement[] = [];
    let pending = 0;
    for (const item of items) {
      const row = retained && item === editing ? retained : document.createElement('li');
      const foreign = item.conversationId && item.conversationId !== state.conversation?.id;
      const owner = foreign ? conversationName(item.conversationId!) || '其他会话' : '';
      const name = item.queuedImageId || modelName(item.modelId ?? state.selectedModelId);
      const details = [owner, name || item.modelId || '未选模型', item.selection?.text && '含引用',
        item.fundMode && '基金研究', item.plugin?.name, item.researchEnabled && '联网检索'].filter(Boolean);
      const waiting = queueWaitReason(item, state, Boolean(name));
      const text = item.displayContent || item.content || '仅附件';
      const removed = review.cancelled(item);
      const moving = (dir: -1 | 1) => {
        const up = dir < 0;
        const label = up ? '上移' : '下移';
        return `<button type="button" data-action="${up ? 'up' : 'down'}" title="${label}" aria-label="${label}"
          ${review.neighbor(item, dir) ? '' : 'disabled'}>${icon(up ? 'chevron-up' : 'chevron-down')}</button>`;
      };
      const attachments = item.attachments?.map(a => a.name || a.type).join('、');
      rows.set(row, item);
      if (removed) {
        row.className = 'is-removed';
        row.innerHTML = `<span>已取消 · ${escapeHtml(text.slice(0,60))}</span><button type="button" data-action="undo">撤销</button>`;
        row.querySelector('button')!.disabled = Boolean(editing);
      } else {
        pending++;
        if (row !== retained) {
          row.innerHTML = `<div class="queue-meta"><b></b><span></span>
          ${moving(-1)}${moving(1)}</div>
          <div class="queue-question"></div>
          <small data-page></small>
          ${attachments ? '<small>附件 · ' + escapeHtml(attachments) + '</small>' : ''}
          <small class="queue-wait"></small>
          <div class="queue-actions">
          ${editing === item ? '<button type="button" data-action="discard">放弃修改</button><button type="button" data-action="save" aria-keyshortcuts="Control+Enter Meta+Enter">保存修改</button>'
          : `<button type="button" data-action="cancel">取消排队</button>
            ${review.editable(item) ? '<button type="button" data-action="edit">编辑</button>' : ''}
            <button type="button" data-action="recall" ${foreign ? 'disabled title="返回原会话后撤回"' : ''}>撤回到输入框</button>`}
          </div>`;
          const question = row.querySelector<HTMLElement>('.queue-question')!;
          if (item === editing) {
            const input = document.createElement('textarea');
            input.setAttribute('aria-label', '编辑排队问题');
            input.value = item.content;
            question.append(input);
          } else question.textContent = text;
        }
        row.querySelector('.queue-meta b')!.textContent = String(pending);
        row.querySelector('.queue-meta span')!.textContent = details.join(' · ');
        const status = row.querySelector<HTMLElement>('.queue-wait')!;
        status.textContent = waiting;
        status.hidden = !waiting;
        describePage(item, row, targets.signal);
        if (editing) row.querySelectorAll<HTMLButtonElement>('button:not([data-action=discard], [data-action=save])').forEach(b => b.disabled = true);
      }
      nodes.push(row);
    }
    total.textContent = String(pending) + ' 条';
    finish.disabled = Boolean(editing);
    // Detaching an active textarea interrupts IME composition even if its
    // selection is restored. Keep its row mounted across settings refreshes.
    if (retained) {
      for (const row of [...list.children]) if (row !== retained) row.remove();
      const index = nodes.indexOf(retained);
      retained.before(...nodes.slice(0, index));
      retained.after(...nodes.slice(index + 1));
    } else list.replaceChildren(...nodes);
    list.scrollTop = scroll;
    notify(editing ? '仅修改文字，保留原模型和材料。按 Ctrl / ⌘ + Enter 保存。' : items.length
      ? '管理时暂停自动发送。完成后按各会话的顺序继续。' : '当前没有排队消息。');
    if (focus) {
      const row = nodes.find(n => rows.get(n) === (editing || focus));
      const control = row?.querySelector<HTMLElement>(editing ? 'textarea' : `[data-action="${action}"]:enabled`)
        || row?.querySelector<HTMLButtonElement>('button:enabled');
      control?.focus({ preventScroll: true });
      control?.scrollIntoView({ block: 'nearest' });
    }
  }

  function open() {
    if (session || !state.messageQueue.length) return;
    dialog.showModal();
    session = beginQueueReview(state);
    render();
  }
  function close() {
    if (!session) return;
    targets?.abort();
    session.finish();
    session = editing = undefined;
    rows.clear();
    list.replaceChildren();
    dialog.close();
    if (!signal.aborted) resume();
  }
  list.addEventListener('click', event => {
    const button = (event.target as Element).closest<HTMLButtonElement>('button[data-action]');
    if (!button || button.disabled || !session) return;
    const item = rows.get(button.closest('li')!);
    if (!item || !state.messageQueue.includes(item)) return render();
    const action = button.dataset.action;
    if (editing && item !== editing) return;
    switch (action) {
      case 'up': case 'down': session.move(item, action === 'up' ? -1 : 1); break;
      case 'edit': editing = item; break;
      case 'discard': editing = undefined; break;
      case 'save':
        if (!session.edit(item, list.querySelector('textarea')!.value)) return notify('请填写问题。要扩大读取范围或切换任务类型，请先撤回。');
        editing = undefined;
        break;
      case 'cancel': session.cancel(item); break;
      case 'undo': session.undo(item); break;
      case 'recall':
        if (recall(item, notify)) {
          close();
          document.querySelector<HTMLElement>('#message-input')?.focus({ preventScroll: true });
        }
        return;
    }
    const nextAction = action === 'save' || action === 'discard' ? 'edit'
      : action === 'cancel' ? 'undo' : action === 'undo' ? 'cancel' : action;
    render(item, nextAction);
  }, { signal });
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    if (!editing) return close();
    const input = list.querySelector('textarea');
    if (input && input.value !== editing.content.replace(/\r\n?/g, '\n')) {
      notify('修改尚未保存。请点「保存修改」或「放弃修改」。');
      input.focus();
      return;
    }
    const item = editing;
    editing = undefined;
    render(item, 'edit');
  }, { signal });
  dialog.addEventListener('close', () => { if (!dialog.open) close(); }, { signal });
  dialog.addEventListener('keydown', event => {
    event.stopPropagation();
    if (!editing || event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat
      || event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey
      || !(event.target instanceof HTMLTextAreaElement)) return;
    event.preventDefault();
    list.querySelector<HTMLButtonElement>('[data-action="save"]')?.click();
  }, { signal });
  finish.addEventListener('click', close, { signal });
  openButton.addEventListener('click', open, { signal });
  return { sync() { render(); }, dispose() { lifetime.abort(); close(); } };
}
