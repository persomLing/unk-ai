import type { SelectionChatReference, SelectionChatRuntime } from './selection-chat-runtime.ts';
import type { RenderedMessage } from './message-view.ts';

interface SelectionChatViewOptions {
  document?: Document;
  runtime: SelectionChatRuntime;
  selection: SelectionChatReference & { truncated?: boolean };
  anchorRect?: Partial<DOMRectReadOnly> | null;
  getReplaceBlockReason?: () => string;
  onReplace: (runtime: SelectionChatRuntime, options: { signal: AbortSignal; isCurrent(): boolean }) => unknown;
  onClose?: () => void;
  onHostBlocked?: (message: string) => void;
  fallbackFocus?: () => HTMLElement | null;
  textPreview?: Pick<ReturnType<typeof createTextPreview>, 'open' | 'refresh'> | null;
}

import type { createTextPreview } from './text-preview.ts';

import { escapeHtml } from '../../core/dom.ts';
import { icon, hydrateIcons } from '../../icons.ts';
import { createReplyClock, paintConversationMessage, setThinkingExpanded } from './message-view.ts';
import { createReplyTextBuffer } from './reply-text-buffer.ts';
import { createReplyScrollFollow } from './reply-scroll-follow.ts';
import { markViewScroll } from './scroll-position.ts';
import { createFloatingWindow } from './floating-window.ts';
import { createFloatingChatDock } from './floating-chat-dock.ts';
import { createFloatingChatActivity } from './floating-chat-activity.ts';
import { createPastedTextDraft } from './pasted-text-draft.ts';
import { renderAttachmentItems, removeAttachment } from '../attachments/attachments-slot.ts';
import { copyCodeBlock } from './code-blocks.ts';
import { openTablePreview } from './table-blocks.ts';
import { disposeChartsIn, handleChartAction } from '../charts/chart-blocks.ts';
import { handleMermaidAction } from './mermaid-blocks.ts';
import { handleSvgAction, isSvgAction } from './svg-blocks.ts';

/** A separate presenter for the existing conversation runtime. */
export function createSelectionChatView({ document = globalThis.document, runtime, selection, anchorRect,
  getReplaceBlockReason = () => '', onReplace, onClose = () => {}, onHostBlocked,
  fallbackFocus = () => null, textPreview = null }: SelectionChatViewOptions) {
  const view = document.defaultView!;
  const element = document.createElement('section');
  element.className = 'selection-chat-window';
  element.id = `selection-chat-${runtime.state.conversation.id}`;
  element.dataset.conversationId = runtime.state.conversation.id;
  element.setAttribute('role', 'dialog');
  element.setAttribute('aria-label', '单独追问这段内容');
  element.innerHTML = `<header class="selection-chat-header">
    <div class="selection-chat-heading"><strong>单独追问</strong><small class="selection-chat-storage">新对话 · 未分组</small></div>
    <div class="selection-chat-header-actions"><button class="selection-chat-collapse icon-button" type="button" aria-label="收起追问窗口" title="收起到右侧，回答会继续；点击图标可展开">${icon('chevron-right')}</button>
      <button class="selection-chat-close icon-button" type="button" aria-label="关闭追问窗口" title="结束选区跟踪；下次单独追问新建对话，已发送内容保留在历史中">${icon('close')}</button></div>
  </header>
  <p class="selection-chat-scope" role="status">本主对话的选区继续加入这里；关闭后再新建。</p>
  <details class="selection-chat-reference" open><summary><span>选中的原文</span><small>${escapeHtml(selection.heading || selection.title || '回答内容')}</small></summary>
    <blockquote>${escapeHtml(selection.text)}</blockquote><small>同时参考原提问、所在小节及相邻正文${selection.truncated ? '（内容已截断）' : ''}</small>
  </details>
  <div class="selection-chat-messages messages" aria-label="追问对话消息" aria-live="polite"></div>
  <p class="selection-chat-feedback" role="status" hidden></p>
  <form class="selection-chat-composer">
    <input type="file" multiple hidden />
    <div class="selection-chat-images attachment-list" hidden></div>
    <div class="pasted-text-list" hidden></div><textarea rows="2" maxlength="200000" placeholder="想了解这段内容的哪一部分？" aria-label="输入追问"></textarea>
    <div class="selection-chat-toolbar"><button class="selection-chat-replace" type="button" title="在主聊天区打开这段新对话，原对话保留在历史中">替换当前对话</button>
      <button class="selection-chat-files icon-button" type="button" aria-label="上传文件" title="上传文件">${icon('file')}</button>
      <button class="selection-chat-upload icon-button" type="button" aria-label="上传图片" title="上传图片">${icon('image')}</button>
      <button class="selection-chat-send" type="submit" aria-label="发送追问" title="发送追问">${icon('arrow-up')}</button>
    </div>
  </form>
  <button class="selection-chat-resize" type="button" aria-label="调整窗口大小" title="拖动调整大小，也可使用方向键">${icon('resize')}</button>`;
  document.body.append(element);
  function bringToFront() {
    document.querySelectorAll<HTMLElement>('.selection-chat-window').forEach(node => { node.style.zIndex = '2400'; });
    element.style.zIndex = '2401';
  }
  bringToFront();
  const messages = element.querySelector<HTMLElement>('.selection-chat-messages')!;
  const input = element.querySelector('textarea')!;
  const upload = element.querySelector<HTMLButtonElement>('.selection-chat-upload')!;
  const uploadFiles = element.querySelector<HTMLButtonElement>('.selection-chat-files')!;
  const picker = element.querySelector<HTMLInputElement>('input[type="file"]')!;
  const attachments = element.querySelector<HTMLElement>('.selection-chat-images')!;
  let renderedAttachments = runtime.state.attachments;
  const send = element.querySelector<HTMLButtonElement>('.selection-chat-send')!;
  const replace = element.querySelector<HTMLButtonElement>('.selection-chat-replace')!;
  const feedback = element.querySelector<HTMLElement>('.selection-chat-feedback')!;
  const reference = element.querySelector<HTMLDetailsElement>('.selection-chat-reference')!;
  let dock: ReturnType<typeof createFloatingChatDock>;
  const geometry = createFloatingWindow({ element, dragHandle: element.querySelector('header')!,
    resizeHandle: element.querySelector<HTMLButtonElement>('.selection-chat-resize')!, window: view,
    onDragEnd: (details: Parameters<typeof dock.handleDragEnd>[0]) => dock?.handleDragEnd(details) });
  geometry.place(anchorRect);
  const removers: Array<() => void> = [];
  let closed = false;
  let frame: number | null = null;
  let replacing: AbortController | null = null;
  let hostVisible = true;
  const isVisible = () => hostVisible && ['expanded', 'expanding'].includes(element.dataset.dockState!)
    && document.visibilityState !== 'hidden';
  const replyText = createReplyTextBuffer({
    view, isVisible, getConversation: () => runtime.state.conversation, paint: () => paint(),
  });
  let following = true;
  const replyScroll = createReplyScrollFollow({
    view: messages,
    getFollow: () => following,
    setFollow: value => { following = value; },
    canFollow: isVisible,
    nearBottom: 48,
  });
  const replyClock = createReplyClock({ root: messages, getConversation: () => runtime.state.conversation,
    getRun: runtime.application.runner.active, isVisible });
  const activity = createFloatingChatActivity({ conversationId: runtime.state.conversation.id,
    getMessage: id => runtime.state.conversation?.messages.find(message => message.id === id),
    isVisible });
  dock = createFloatingChatDock({ element, document, geometry, iconMarkup: icon('message'),
    getBusy: () => runtime.isBusy(),
    getActivity: () => activity.snapshot().activity, getUnread: () => activity.snapshot().unread,
    onCollapse: () => { replyClock.stop(); replyText.reset(); replyScroll.cancel(); }, onExpand: () => {
      if (isVisible()) activity.acknowledge();
      paint(true, true);
      bringToFront();
    }, onHostHiddenChange: hidden => {
      if (hidden) { replyClock.stop(); replyText.reset(); replyScroll.cancel(); return; }
      if (isVisible()) activity.acknowledge();
      paint(true, true);
    } });
  const listen = <Name extends keyof (HTMLElementEventMap & DocumentEventMap)>(node: HTMLElement | Document, type: Name, handler: (event: (HTMLElementEventMap & DocumentEventMap)[Name]) => unknown, options?: boolean | AddEventListenerOptions) => {
    node.addEventListener(type, handler as EventListener, options);
    removers.push(() => node.removeEventListener(type, handler as EventListener, options));
  };
  function notice(text: unknown) {
    if (closed) return;
    feedback.textContent = String(text || '操作未完成，请重试。');
    feedback.hidden = false;
  }
  const pastedText = createPastedTextDraft({ input, container: element.querySelector<HTMLElement>('.pasted-text-list')!,
    canEdit: () => !closed && !replacing && !input.disabled,
    notify: notice,
    onPreview: value => textPreview?.open(value),
    onChange: value => { runtime.state.draft = value; sync(); },
  });
  function sync() {
    if (closed) return;
    const busy = runtime.isBusy();
    const conversation = runtime.state.conversation;
    element.querySelector('.selection-chat-storage')!.textContent = !conversation?.messages.length ? '新对话 · 未分组'
      : conversation.syncStatus === 'error' ? '未分组 · 保存失败'
      : conversation.syncStatus === 'pending' ? '未分组 · 浏览器已保存'
      : conversation.syncStatus === 'synced' ? '未分组 · 已同步' : '未分组 · 保存中';
    input.disabled = Boolean(replacing);
    if (renderedAttachments !== runtime.state.attachments) {
      renderedAttachments = runtime.state.attachments;
      renderAttachmentItems(attachments, renderedAttachments, { previewDocuments: Boolean(textPreview) });
    }
    uploadFiles.disabled = upload.disabled = Boolean(replacing) || busy;
    attachments.querySelectorAll<HTMLButtonElement>('.attachment-remove').forEach(button => { button.disabled = upload.disabled; });
    send.disabled = Boolean(replacing) || (!busy && !pastedText.getValue().trim() && !renderedAttachments.length);
    send.type = busy ? 'button' : 'submit';
    const preparing = runtime.state.preparingAttachments;
    send.setAttribute('aria-label', preparing ? '取消添加附件' : busy ? '停止追问' : '发送追问');
    send.title = preparing ? '取消添加附件' : busy ? '停止生成，保留当前回答' : '发送追问';
    send.innerHTML = icon(busy ? 'stop' : 'arrow-up');
    const blocked = getReplaceBlockReason();
    replace.disabled = Boolean(replacing) || busy || !runtime.state.conversation?.messages.length || Boolean(blocked);
    replace.title = blocked || (busy ? '请等待回答完成，或先停止生成后打开到主聊天区' : '在主聊天区打开这段新对话，原对话保留在历史中');
    dock.sync();
  }
  function updateReference(value: SelectionChatViewOptions["selection"] | null | undefined) {
    if (!value || closed) return;
    reference.querySelector('summary small')!.textContent = value.heading || value.title || '回答内容';
    reference.querySelector('blockquote')!.textContent = value.text;
    reference.querySelector(':scope > small')!.textContent = `同时参考原提问、所在小节及相邻正文${value.truncated ? '（内容已截断）' : ''}`;
    reference.open = true;
  }
  function acceptSelection(value: Parameters<SelectionChatRuntime["setSelection"]>[0]) {
    if (closed || replacing) return { accepted: false, reason: closed ? 'closed' : 'transferring' };
    const result = runtime.setSelection(value);
    if (!result.accepted) return result;
    setHostVisible(true);
    updateReference(result.selection);
    dock.expand();
    bringToFront();
    notice(result.pending ? '继续使用这段未分组追问。新选区用于下一问，当前回答继续。'
      : '已继续使用这段未分组追问；关闭窗口后，下次会新建。');
    if (!element.inert) input.focus({ preventScroll: true });
    sync();
    return result;
  }
  function setHostVisible(visible: boolean) {
    if (closed || hostVisible === visible) return;
    hostVisible = visible;
    if (!visible) runtime.cancelFiles();
    const focused = document.activeElement;
    if (!visible && focused instanceof view.HTMLElement && (element.contains(focused) || dock.launcher.contains(focused))) {
      focused.blur();
    }
    dock.setHostHidden(!visible);
  }
  function paint(immediate = false, snap = false) {
    if (closed) return;
    const wasStreaming = Boolean(messages.querySelector(':scope > [data-response-status="streaming"]'));
    const previousTop = messages.scrollTop;
    const conversation = runtime.state.conversation;
    const existing = new Map([...messages.children].map(article => [(article as HTMLElement).dataset.messageId, article as HTMLElement]));
    const disableRetry = runtime.isBusy() || Boolean(replacing);
    let cursor = messages.firstElementChild;
    for (const message of conversation?.messages || []) {
      const article = existing.get(message.id) || document.createElement('article');
      if (article !== cursor) messages.insertBefore(article, cursor);
      cursor = article.nextElementSibling;
      paintConversationMessage(article, message, {
        textOnly: true,
        previewDocuments: Boolean(textPreview),
        bodyContent: conversation && replyText.display(conversation.id, message, immediate),
      });
      article.querySelectorAll('.user-message-actions, [data-action="copy"], .message-diagnostic-help, .message-selection-locate').forEach(node => node.remove());
      article.querySelectorAll<HTMLButtonElement>('.message-selection.is-locatable').forEach(node => {
        node.classList.remove('is-locatable');
        node.removeAttribute('data-action');
        node.removeAttribute('title');
        node.disabled = true;
      });
      article.querySelectorAll<HTMLButtonElement>('[data-action="regenerate"], [data-action="retry"]').forEach(button => { button.disabled = disableRetry; });
    }
    while (cursor) {
      const discarded = cursor;
      cursor = discarded.nextElementSibling;
      disposeChartsIn(discarded);
      discarded.remove();
    }
    replyClock.sync();
    if (element.dataset.dragging !== 'true') textPreview?.refresh(messages);
    if (following && isVisible()) {
      const latest = conversation?.messages.at(-1);
      if (!snap && (replyScroll.isMoving() || (latest?.content && (latest.status === 'streaming' || wasStreaming)))) {
        replyScroll.follow();
      } else replyScroll.jump();
    } else {
      replyScroll.cancel();
      if (messages.scrollTop !== previousTop) {
        messages.scrollTop = previousTop;
        markViewScroll(messages);
      }
    }
    sync();
  }
  function schedule() {
    if (closed || frame !== null) return;
    frame = view.requestAnimationFrame(() => {
      frame = null;
      if (hostVisible) paint();
      else sync();
    });
  }
  const unsubscribe = runtime.subscribe(event => {
    if (closed) return;
    activity.observe(event);
    if (event.type === 'notice') notice(event.message);
    if (event.type === 'draft') pastedText.setValue(runtime.state.draft || '');
    if (event.type === 'selection-updated') updateReference(event.selection);
    if (event.type === 'run:terminal' && isVisible()) paint(true);
    else schedule();
  });
  function submit(event: Event | null | undefined) {
    event?.preventDefault();
    if (closed || replacing || runtime.isBusy() || (!pastedText.getValue().trim() && !runtime.state.attachments.length)) return;
    reference.open = false;
    runtime.state.draft = pastedText.getValue();
    feedback.hidden = true;
    void runtime.send(pastedText.getValue()).catch(error => notice(error.message));
    sync();
  }
  function close({ restoreFocus = true } = {}) {
    if (closed) return;
    const hadFocus = element.contains(document.activeElement) || dock.launcher === document.activeElement;
    closed = true;
    replacing?.abort();
    if (frame !== null) view.cancelAnimationFrame(frame);
    replyText.reset();
    replyScroll.dispose();
    replyClock.stop();
    unsubscribe();
    activity.dispose();
    dock.dispose();
    geometry.dispose();
    pastedText.dispose();
    removers.forEach(remove => remove());
    disposeChartsIn(messages);
    element.remove();
    Promise.resolve(runtime.close()).catch(() => {});
    onClose();
    const target = restoreFocus && hadFocus ? fallbackFocus() : null;
    if (target?.isConnected) target.focus({ preventScroll: true });
  }
  listen(input, 'input', () => pastedText.handleInput());
  function addFiles(files: File[]) {
    if (closed || replacing || !hostVisible || !files.length) return;
    if (runtime.isBusy()) { notice('请等待当前任务完成后再添加附件。'); return; }
    feedback.hidden = true;
    void runtime.addFiles(files);
    sync();
    input.focus({ preventScroll: true });
  }
  listen(upload, 'click', () => {
    if (!runtime.canAddImages()) return;
    picker.accept = 'image/png,image/jpeg,image/webp,image/gif';
    picker.click();
  });
  listen(uploadFiles, 'click', () => {
    picker.removeAttribute('accept');
    picker.click();
  });
  listen(picker, 'change', () => {
    const files = Array.from(picker.files || []);
    picker.value = '';
    addFiles(files);
  });
  listen(input, 'paste', event => {
    const files = Array.from(event.clipboardData?.files || []);
    if (!files.length) { pastedText.handlePaste(event); return; }
    event.preventDefault();
    addFiles(files);
  });
  listen(element, 'click', event => {
    const trigger = (event.target as Element).closest<HTMLButtonElement>('button[data-preview-document]');
    if (!trigger || closed || replacing) return;
    const messageId = trigger.closest<HTMLElement>('.user-message')?.dataset.messageId;
    const files = attachments.contains(trigger) ? runtime.state.attachments
      : runtime.state.conversation.messages.find(item => item.role === 'user' && item.id === messageId)?.attachments;
    const file = files?.find(item => item.id === trigger.dataset.previewDocument);
    if (file?.type === 'document') textPreview?.open({ text: file.text, title: file.name + (file.truncated ? '（已截断）' : ''), trigger });
  });
  listen(attachments, 'click', event => {
    const id = (event.target as Element).closest<HTMLElement>('[data-attachment-id]')?.dataset.attachmentId;
    if (!id || replacing || runtime.isBusy()) return;
    runtime.state.attachments = removeAttachment(runtime.state.attachments, id);
    feedback.hidden = true;
    sync();
    input.focus({ preventScroll: true });
  });
  listen(document, 'visibilitychange', () => {
    if (isVisible()) {
      activity.acknowledge();
      paint(true, true);
    } else {
      replyText.reset();
      replyScroll.cancel();
      replyClock.stop();
      dock.sync();
    }
  });
  listen(element, 'pointerdown', bringToFront);
  listen(element.querySelector<HTMLElement>('form')!, 'submit', submit);
  listen(input, 'keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) submit(event);
  });
  listen(send, 'click', event => {
    if (runtime.isBusy()) {
      event.preventDefault();
      if (event.detail > 1) return;
      runtime.stop();
      paint(true);
    }
  });
  listen(element.querySelector<HTMLElement>('.selection-chat-close')!, 'click', () => close());
  listen(element.querySelector<HTMLElement>('.selection-chat-collapse')!, 'click', () => dock.collapse());
  listen(document, 'keydown', event => {
    if (event.key === 'Escape' && element.contains(event.target as Node | null)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      close();
    }
  }, true);
  async function openInMain() {
    if (closed || replacing || !runtime.state.conversation?.messages.length) return false;
    const blocked = getReplaceBlockReason();
    if (runtime.isBusy() || blocked) {
      const message = blocked || '请等待追问回答完成，或先停止生成后打开到主聊天区。';
      if (hostVisible) { dock.expand(); notice(message); }
      else onHostBlocked?.(`请先切回原对话处理追问。${message}`);
      return false;
    }
    const operation = new AbortController();
    replacing = operation;
    sync();
    try {
      const moved = await onReplace(runtime, { signal: operation.signal,
        isCurrent: () => !closed && replacing === operation && !operation.signal.aborted });
      if (!closed && !operation.signal.aborted && moved !== false) {
        close({ restoreFocus: false });
        return true;
      }
      return false;
    } catch (error) {
      if (!closed && !operation.signal.aborted) {
        const message = (error as Error).message || '无法将追问打开到主聊天区，请重试。';
        if (hostVisible) { dock.expand(); notice(message); }
        else onHostBlocked?.(message);
      }
      return false;
    } finally {
      if (replacing === operation) { replacing = null; sync(); }
    }
  }
  listen(replace, 'click', openInMain);
  listen(messages, 'click', event => {
    const button = (event.target as Element).closest<HTMLButtonElement>('[data-action]');
    const article = button?.closest<HTMLElement>('[data-message-id]');
    const message = runtime.state.conversation?.messages.find(item => item.id === article?.dataset.messageId) as RenderedMessage | undefined;
    if (!message || closed || replacing) return;
    const action = button!.dataset.action;
    if (['retry', 'regenerate'].includes(action!) && !runtime.isBusy()) {
      void runtime.retry(message.id).catch(error => notice(error.message));
    } else if (action === 'copy-code') {
      void copyCodeBlock(button!, { writeText: text => view.navigator.clipboard.writeText(text), notify: notice });
    } else if (action === 'expand-table') {
      openTablePreview(button!, { writeText: text => view.navigator.clipboard.writeText(text), notify: notice });
    } else if (['toggle-mermaid-source', 'copy-mermaid-source', 'expand-mermaid'].includes(action!)) {
      void handleMermaidAction(button!, { writeText: text => view.navigator.clipboard.writeText(text), notify: notice });
    } else if (isSvgAction(action)) {
      void handleSvgAction(button!, { writeText: text => view.navigator.clipboard.writeText(text), notify: notice });
    } else if (['toggle-chart-source', 'copy-chart-source', 'expand-chart'].includes(action!)) {
      void handleChartAction(button!, { writeText: text => view.navigator.clipboard.writeText(text), notify: notice });
    } else if (action === 'toggle-thinking') {
      message.userToggledThinking = true;
      message.thinkingExpanded = button!.getAttribute('aria-expanded') !== 'true';
      if (message.thinkingExpanded) replyScroll.interrupt();
      setThinkingExpanded(button!, message.thinkingExpanded);
    } else if (action === 'toggle-error') {
      message.errorExpanded = !message.errorExpanded;
      paint();
    }
  });
  paint(true, true);
  input.focus({ preventScroll: true });
  return Object.freeze({ element, launcher: dock.launcher, conversationId: runtime.state.conversation.id,
    originConversationId: selection.conversationId, isBusy: () => runtime.isBusy(),
    sync, close, openInMain, acceptSelection, setHostVisible, isHostVisible: () => !closed && hostVisible, collapse: dock.collapse,
    expand: dock.expand, isDocked: dock.isDocked });
}
