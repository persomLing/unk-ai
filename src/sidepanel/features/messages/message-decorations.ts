import type { Attachment, Message } from '../../../types/domain.ts';

interface QuoteCard { text: string; comment?: string; heading?: string; title?: string }
export interface MessageFrameActions { hideRetry?: boolean }

import { stripAutoVisualAttachments } from '../../../utils/attachments.ts';
import { escapeHtml } from '../../core/dom.ts';
import { icon } from '../../icons.ts';

export function visibleUserAttachments<T extends Attachment>(files: T[] | null = []) {
  return stripAutoVisualAttachments(files);
}

export function selectionPreviewText(text: unknown, maxChars = 120) {
  const normalized = String(text || '').replace(/\s+/g, ' ').trim();
  return normalized.length > maxChars ? `${normalized.slice(0, maxChars)}…` : normalized;
}

function selectionCardMarkup({ action = '', messageId = '', iconName = 'quote', title = '', preview = '', web = false, locatable = false, ariaLabel = '', tooltip = '' }) {
  const classes = ['message-selection'];
  if (web) classes.push('is-web-selection');
  if (locatable) classes.push('is-locatable');
  const inner = `<span class="message-selection-icon">${icon(iconName)}</span><span class="message-selection-body"><strong class="message-selection-title">${escapeHtml(title)}</strong><small class="message-selection-preview">${escapeHtml(preview)}</small></span>${locatable ? '<span class="message-selection-locate" aria-hidden="true">定位</span>' : ''}`;
  if (!locatable) {
    return `<div class="${classes.join(' ')}">${inner}</div>`;
  }
  return `<button type="button" class="${classes.join(' ')}" data-action="${escapeHtml(action)}" data-message-id="${escapeHtml(messageId)}" aria-label="${escapeHtml(ariaLabel)}" title="${escapeHtml(tooltip)}">${inner}</button>`;
}

/** Render compact, clickable quote / webpage selection cards for a user message bubble. */
export function userSelectionCardsMarkup(message: Message | null, { quoteBundle = [] }: { quoteBundle?: readonly QuoteCard[] } = {}) {
  const quoteMarkup = quoteBundle.length
    ? `<details class="message-quote-bundle"><summary>${icon('quote')}<span>${quoteBundle.length} 条引用注释</span></summary><ol>${quoteBundle.map((quote, index) => `<li><span class="article-quote-number">${index + 1}</span><div><blockquote>${escapeHtml(quote.text)}</blockquote>${quote.comment ? `<p>${escapeHtml(quote.comment)}</p>` : '<small>仅引用原文</small>'}<small>${escapeHtml(quote.heading || quote.title || '对话回答')}</small></div></li>`).join('')}</ol></details>`
    : message?.selection?.source === 'conversation'
    ? selectionCardMarkup({
        action: 'locate-message-quote',
        messageId: message!.id,
        iconName: 'quote',
        title: '已引用回答',
        preview: selectionPreviewText(message.selection.text),
        locatable: Boolean(message.selection.messageId),
        ariaLabel: '定位引用的回答',
        tooltip: '点击定位到引用的回答',
      })
    : '';
  const webSelection = message?.selection?.source === 'conversation' ? message.selection.webpageSelection : message?.selection;
  const webPreview = selectionPreviewText(webSelection?.text);
  const webSelectionMarkup = webSelection?.text
    ? selectionCardMarkup({
        action: 'locate-message-web-selection',
        messageId: message!.id,
        iconName: 'globe',
        title: webSelection.title ? `网页选区 · ${webSelection.title}` : '网页选区',
        preview: webPreview,
        web: true,
        locatable: true,
        ariaLabel: '定位网页选区原文',
        tooltip: `点击定位网页原文 · ${webPreview}`,
      })
    : '';
  return `${quoteMarkup}${webSelectionMarkup}`;
}

function errorText(value: unknown) {
  return typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : '';
}

/** Present old errorMessage records and newer summary/detail records alike. */
export function normalizeMessageError(message: Message | null | undefined) {
  if (message?.status !== 'error') return null;
  const fallback = message.agent ? '浏览器任务未完成。' : '请求未完成，请重试。';
  const content = errorText(message.content);
  let summary = errorText(message.errorMessage);
  let detail = errorText(message.errorDetail);
  // Older Agent turns stored the entire answer as an error as well. Keep the
  // answer in its normal bubble, and never repeat it inside the error card.
  if (content && summary === content) summary = '';
  if (content && detail === content) detail = '';
  if (detail === summary) detail = '';
  summary ||= fallback;
  const text = detail.startsWith(`${summary}\n`)
    ? detail
    : [summary, detail].filter(Boolean).join('\n');
  return { summary, detail, text, expanded: (message as Message & { errorExpanded?: boolean }).errorExpanded === true };
}

export function messageModeBadgeMarkup(message: Message | null | undefined) {
  if (message?.role !== 'user') return '';
  if (message.agentTask === true) return `<div class="message-mode"><span class="message-mode-badge" title="以页面操作模式发送">${icon('globe')}<span>页面操作</span></span></div>`;
  const reading = message.pageSource?.reading;
  if (!reading || !(reading.supplemented || reading.rechecked || reading.status === 'limited' || reading.mode === 'deep' || reading.networkStatus)) return '';
  const label = reading.networkStatus === 'reused' ? '已复用接口资料'
    : reading.supplemented ? '已补充页面结构' : reading.rechecked ? '已重新核验页面' : '页面读取说明';
  const details = [reading.note, reading.networkNote].filter(value => typeof value === 'string').join('\n').slice(0, 1200);
  return `<div class="message-mode"><details class="message-reading-note"><summary>${escapeHtml(label)}${reading.networkCount ? ` · ${Math.min(6, Number(reading.networkCount) || 0)} 个接口响应` : ''}</summary><small>${escapeHtml(details || '本轮按所选方式读取了页面。')}</small></details></div>`;
}

export function assistantRetryActionsMarkup(message: Message | null | undefined, { frameActions }: { frameActions?: MessageFrameActions | null } = {}) {
  if (message?.agent) {
    return ['failed', 'cancelled'].includes(message.agent.status)
      ? `<button class="action-text" data-action="restart-agent" type="button">${icon('regenerate')}重新开始任务</button>`
      : '';
  }
  if (frameActions?.hideRetry) return '';
  const status = message?.status || 'complete';
  if (['stopped', 'error'].includes(status)) {
    return `<button class="action-text" data-action="retry" type="button">${icon('regenerate')}重试</button>`;
  }
  return `<button class="icon-button" data-action="regenerate" type="button" aria-label="重新生成回答" title="重新生成回答">${icon('regenerate')}</button>`;
}

export function messageErrorMarkup(message: Message) {
  const error = normalizeMessageError(message);
  if (!error) return '';
  const hasContent = Boolean(errorText(message.content));
  const detailId = `message-error-${encodeURIComponent(String(message.id || 'detail'))}`;
  return `<div class="message-error${hasContent ? ' is-partial' : ''}${error.expanded ? ' is-expanded' : ''}">
    <div class="message-error-detail" id="${escapeHtml(detailId)}">${escapeHtml(error.text)}</div>
    <button class="message-error-toggle" data-action="toggle-error" type="button" aria-expanded="${String(error.expanded)}" aria-controls="${escapeHtml(detailId)}" hidden>${error.expanded ? '收起' : '展开详情'}</button>
    <div class="message-diagnostic-help"><span>需要协助排查？导出后可发给支持人员。</span>
      <button class="message-diagnostic-export" data-action="export-diagnostics" type="button" title="导出本对话今天（北京时间）的诊断记录，不含对话正文、附件或密钥；不会自动发送">${icon('download')}导出今天的诊断日志</button>
      <small class="message-diagnostic-feedback" role="status" aria-live="polite"></small>
    </div>
  </div>`;
}

/** Measure real wrapping, including narrow panels, instead of guessing by length. */
export function syncMessageErrorToggle(root: ParentNode | null) {
  if (!root?.querySelectorAll) return;
  for (const card of root.querySelectorAll('.message-error')) {
    const detail = card.querySelector('.message-error-detail');
    const toggle = card.querySelector<HTMLElement>('.message-error-toggle');
    if (!detail || !toggle || !detail.clientWidth) continue;
    const view = detail.ownerDocument?.defaultView;
    const lineHeight = Number.parseFloat(view?.getComputedStyle(detail).lineHeight!);
    if (!Number.isFinite(lineHeight) || lineHeight <= 0) continue;
    toggle.hidden = detail.scrollHeight <= lineHeight * 2 + 1;
  }
}

let resizeListenerInstalled = false;

export function syncMessageDecorations(root: ParentNode | null) {
  syncMessageErrorToggle(root);
  if (!resizeListenerInstalled && typeof globalThis.addEventListener === 'function') {
    resizeListenerInstalled = true;
    globalThis.addEventListener('resize', () => syncMessageErrorToggle(globalThis.document));
  }
}
