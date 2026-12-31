import type { Conversation, IllustrationLayout, ImageAttachment, Message, PageSource, TurnRef } from '../../../types/domain.ts';
import type { VideoNotesScope } from '../video-notes/transcript-context.ts';
import type { MessageFrameActions } from './message-decorations.ts';

interface MathExpression { token: string; raw: string; source: string; display: boolean }
interface FundChart { url?: string; label?: string }
interface FundSource { ok?: boolean; cached?: boolean; durationMs?: number; label?: string; tool?: string }
type RenderedSource = PageSource & { readError?: string; readStatus?: string; favicon?: string; truncated?: boolean };
export interface RenderedMessage extends Message {
  sources?: RenderedSource[];
  pageCommand?: Message['pageCommand'] & { frameFallback?: boolean };
  videoNotesScope?: VideoNotesScope;
  userToggledThinking?: boolean;
  thinkingExpanded?: boolean;
  errorExpanded?: boolean;
}

interface MessageContentOptions {
  textOnly?: boolean;
  fundMode?: boolean;
  exportMode?: boolean | 'html';
  hasImageModel?: boolean;
  renderStaticChartSvg?: NonNullable<Parameters<typeof enhanceFundMarkdown>[1]>['renderStaticChartSvg'];
  citationContext?: Parameters<typeof decoratePageCitations>[1] | null;
  pluginReplyId?: string;
  fadingCursor?: boolean;
}

interface MessageViewOptions extends Pick<MessageContentOptions, 'textOnly' | 'citationContext' | 'hasImageModel' | 'pluginReplyId'> {
  previewDocuments?: boolean;
  allowEdit?: boolean;
  bodyContent?: string;
  showSuggestions?: boolean;
  frameActions?: (MessageFrameActions & { buttons?: readonly { action: string; label: string }[] }) | null;
  allowImageReference?: boolean;
  live?: boolean;
  imageLayout?: IllustrationLayout | null;
}

interface StreamingMessageOptions extends MessageViewOptions {
  afterPaint?: (article: HTMLElement) => void;
  message?: RenderedMessage | null;
  article?: HTMLElement | null;
  messagesElement: HTMLElement;
  conversationView: HTMLElement;
  followToPage?: boolean;
  followBottom?: () => void;
}

interface ReplyClockOptions {
  root: ParentNode;
  getConversation: () => Conversation | null | undefined;
  getRun: () => { ref: TurnRef | null } | null | undefined;
  isVisible?: () => boolean;
}

type PartsCache = Map<string, { node: HTMLElement; markup: string }>;
interface ArticlePaint {
  markup?: string;
  parts?: PartsCache;
  gallery?: string;
  status?: string;
  content?: string;
  citationKey?: string;
  hasImageModel?: boolean;
  pluginReplyId?: string;
}

import { compact, escape, filter, map } from 'lodash-es';
import DOMPurify from 'dompurify';
import { mathRuntime, codeRuntime } from './message-enhancement-runtime.ts';
import 'katex/dist/katex.min.css';
import 'highlight.js/styles/github-dark.css';
import { renderMarkdown } from '../../../utils/markdown.ts';
import { imageAttachmentLoadError, safeAttachmentDataUrl } from '../../../utils/attachments.ts';
import { formatCompactUrlLabel, linkifyPlainTextToHtml } from '../../../utils/link-display.ts';
import { escapeHtml } from '../../core/dom.ts';
import { formatTime } from '../../core/format.ts';
import { hydrateIcons, icon } from '../../icons.ts';
import { disclaimerForSkill } from '../fund-mode/fund-mode-prompt.ts';
import { getFundSkill } from '../fund-mode/fund-skills.ts';
import { bindFundMarkdownInteractions, enhanceFundMarkdown } from '../fund-mode/fund-markdown-view.ts';
import { agentPanelMarkup, syncAgentPanel } from './agent-message-view.ts';
import { captureViewPosition, restoreViewPosition } from './scroll-position.ts';
import { replyElapsedLabel } from './reply-progress.ts';
import { refreshImageProgress } from '../illustration/image-progress.ts';
import { replyActivityMarkup, updateReplyActivity } from './reply-activity-view.ts';
import { appendReplyCursor, finishReplyMotion, revealGeneratedImage, revealSuggestions, syncReplyTextEntrance } from './reply-motion.ts';
import { allowsMotion, reveal } from '../../core/motion.ts';
import { assistantRetryActionsMarkup, messageErrorMarkup, messageModeBadgeMarkup, syncMessageDecorations, userSelectionCardsMarkup, visibleUserAttachments } from './message-decorations.ts';
import { syncChildren } from './dom-reconcile.ts';
import { clearMarkdownPrefix, prepareMarkdownTail, reconcileMarkdownTail } from './streaming-markdown.ts';
import { parseSuggestionResponse, suggestedReadingQuestions, suggestedVideoQuestions } from './model-suggestions.ts';
import { articleQuotes } from './article-quote-draft.ts';
import { shouldCollapseMessageText } from './text-preview.ts';
import { videoAttachmentName } from '../video-notes/video-notes-presentation.ts';
import { sourceRangeLabel } from '../../../utils/source-document.ts';
import { videoNotesDetailsMarkup } from '../video-notes/video-notes-details.ts';
import { directImageForMessage } from '../../../utils/image-generation-command.ts';
import { visualEvidenceView } from './visual-evidence-view.ts';
import { decorateCodeBlocks } from './code-blocks.ts';
import { decorateChartBlocks, disposeChartsIn, disposeReplacedCharts, mountChartBlocks, preserveMountedCharts } from '../charts/chart-blocks.ts';
import '../charts/chart-blocks.css';
import { decorateMermaidBlocks } from './mermaid-blocks.ts';
import './mermaid-blocks.css';
import { decorateSvgBlocks, mountSvgBlocks } from './svg-blocks.ts';
import './svg-blocks.css';
import { bindReadingInteractions, enhanceReadingBlocks } from './reading-enhancements.ts';
import './reading-enhancements.css';
import { bindTableCellTooltips, decorateTableBlocks, restoreTableLineBreaks } from './table-blocks.ts';
import { detachMessageIllustrations, generatedImagesMarkup, illustrationNote, imageReplyPlaceholder, replaceMessageIllustrations, restoreMessageIllustrations, videoIllustrationNote } from '../illustration/illustration-view.ts';
import { decorateImageHandoffBlocks } from '../illustration/image-handoff.ts';
import '../illustration/illustration-inline.css';
import { decoratePageCitations } from '../page-reading/page-citation-locate.ts';
import { decoratePluginBlockFallbacks, disposeRenderedPluginBlocks } from '../plugins/plugin-message-blocks.ts';
import '../plugins/plugin-message-blocks.css';

export { normalizeMessageError, syncMessageErrorToggle } from './message-decorations.ts';
export { setThinkingExpanded } from './reply-activity-view.ts';

const SAFE_MARKDOWN = {
  USE_PROFILES: { html: true },
  FORBID_TAGS: ['style', 'form', 'input', 'button', 'iframe', 'object', 'embed'],
  FORBID_ATTR: ['style', 'data-unk-math'],
};

function protectMath(content: unknown) {
  const expressions: MathExpression[] = [];
  const text = String(content || '').replace(
    /```[\s\S]*?(?:```|$)|`[^`\n]*`|\$\$[\s\S]*?\$\$|(?<!\$)\$[^\s$][^$\n]*?[^\s$]\$(?!\$)/g,
    (match) => {
      if (!match.startsWith('$')) return match;
      const display = match.startsWith('$$');
      const source = match.slice(display ? 2 : 1, display ? -2 : -1).trim();
      if (!source) return match;
      // Dollar signs are common in prices, shell snippets and prose. Only
      // hand genuine math to KaTeX so CJK text cannot produce console warnings.
      if (/[\u3400-\u9fff\u3000-\u303f\uff00-\uffef]/.test(source)) return match;
      const token = `UNKAIGUARDEDMATH${expressions.length}TOKEN`;
      expressions.push({ token, raw: match, source, display });
      return token;
    },
  );
  return { text, expressions };
}

function renderMath(formula: HTMLElement, item: MathExpression, runtime: NonNullable<ReturnType<typeof mathRuntime.current>>) {
  formula.removeAttribute('data-unk-math');
  formula.classList.remove('math-pending');
  try {
    runtime.render(item.source, formula, { displayMode: item.display, throwOnError: true, strict: 'ignore' });
  } catch {
    formula.textContent = item.raw;
  }
}

function replaceToken(container: DocumentFragment, item: MathExpression) {
  const NodeFilterApi = container.ownerDocument.defaultView?.NodeFilter || globalThis.NodeFilter;
  const walker = container.ownerDocument.createTreeWalker(container, NodeFilterApi.SHOW_TEXT);
  let textNode;
  while ((textNode = walker.nextNode())) {
    const index = textNode.nodeValue!.indexOf(item.token);
    if (index === -1) continue;
    // Tildes and longer fences can pass the text preprocessor. The Markdown
    // parser still knows these are literal code and must retain the delimiters.
    if (textNode.parentElement?.closest('code, pre')) {
      textNode.nodeValue = textNode.nodeValue!.replace(item.token, () => item.raw);
      break;
    }
    const formula = container.ownerDocument.createElement(item.display ? 'div' : 'span');
    if (item.display) formula.className = 'math-block';
    const runtime = mathRuntime.current();
    if (runtime) renderMath(formula, item, runtime);
    else {
      formula.dataset.unkMath = item.token;
      formula.classList.add('math-pending');
      formula.textContent = item.raw;
    }
    (textNode as Text).splitText(index + item.token.length);
    (textNode as Text).splitText(index).replaceWith(formula);
    break;
  }
}

function renderedContent(content: unknown, ownerDocument: Document) {
  const { text, expressions } = protectMath(content);
  const clean = DOMPurify.sanitize(renderMarkdown(text), SAFE_MARKDOWN);
  const template = ownerDocument.createElement('template');
  template.innerHTML = clean;
  const fragment = template.content;
  expressions.forEach((item) => replaceToken(fragment, item));
  return { fragment, expressions };
}

const enhancementRevision = new WeakMap<HTMLElement, object>();

function normalizeMessageLinks(root: ParentNode): void {
  root.querySelectorAll('a').forEach((link) => {
    if (link.closest('pre, code')) return;
    link.target = '_blank';
    link.rel = 'noopener noreferrer nofollow';
    if (link.querySelector('code')) return;
    const visibleText = link.textContent?.trim() ?? '';
    const visibleLabel = formatCompactUrlLabel(visibleText);
    if (!visibleLabel) return;
    const href = link.getAttribute('href') ?? '';
    const label = href === visibleText ? visibleLabel : formatCompactUrlLabel(href);
    if (!label) return;
    link.textContent = label;
    if (!link.title) link.title = href;
    link.classList.add('inline-compact-link');
  });
}

export function renderMessageContent(container: HTMLElement | null | undefined, content: unknown, streaming = false, { textOnly = false, fundMode = false, exportMode = false, hasImageModel = false, renderStaticChartSvg = null, citationContext = null, pluginReplyId, fadingCursor = false }: MessageContentOptions = {}) {
  if (!container) return;
  const revision = {};
  enhancementRevision.set(container, revision);
  const isCurrent = () => enhancementRevision.get(container) === revision;
  const hasCodeWrapper = !exportMode && container.hasAttribute('data-message-content');
  const canStreamTail = streaming && typeof content === 'string' && hasCodeWrapper && !fundMode && !pluginReplyId
    && !container.querySelector('figure.generated-image')
    && !container.parentElement?.querySelector(':scope > .message-illustrations');
  if (!canStreamTail) clearMarkdownPrefix(container);
  const tailPaint = canStreamTail ? prepareMarkdownTail(
    container, content, JSON.stringify([textOnly, hasImageModel, citationContext]),
    html => DOMPurify.sanitize(html, SAFE_MARKDOWN),
  ) : null;
  const { fragment, expressions } = tailPaint
    ? { fragment: tailPaint.fragment, expressions: [] }
    : renderedContent(content, container.ownerDocument);
  if (textOnly) fragment.querySelectorAll('picture, img, audio, video').forEach(node => node.remove());
  if (exportMode) restoreTableLineBreaks(fragment);
  decorateChartBlocks(fragment, { streaming, exportMode, renderStaticSvg: renderStaticChartSvg });
  if (fundMode) enhanceFundMarkdown(fragment, { streaming, useECharts: true, exportMode, renderStaticChartSvg });
  decorateMermaidBlocks(fragment, { streaming, exportMode });
  decorateSvgBlocks(fragment, { streaming, exportMode, previous: container });
  enhanceReadingBlocks(fragment, { streaming, exportMode: Boolean(exportMode) });
  decorateImageHandoffBlocks(fragment, { streaming, exportMode: Boolean(exportMode || textOnly), hasImageModel });
  if (citationContext || exportMode || String(content || '').includes('[[', tailPaint?.offset ?? 0)) {
    decoratePageCitations(fragment, { ...(citationContext || {}), exportMode: Boolean(exportMode) });
  }
  if (hasCodeWrapper) {
    decorateTableBlocks(fragment, { streaming });
    decorateCodeBlocks(fragment, { streaming });
  }
  if (!streaming && pluginReplyId && typeof content === 'string') {
    decoratePluginBlockFallbacks(fragment, content, pluginReplyId, { hasCodeWrapper });
  }
  if (!exportMode && content && (streaming || fadingCursor)) appendReplyCursor(fragment);
  if (!exportMode) disposeRenderedPluginBlocks(container);
  detachMessageIllustrations(container);
  const previousStages = exportMode ? [] : preserveMountedCharts(container, fragment);
  if (tailPaint) {
    normalizeMessageLinks(fragment);
    // Keep live charts in the editable suffix so their mount ownership stays with the chart reconciler.
    reconcileMarkdownTail(container, tailPaint, !fragment.querySelector('[data-chart-stage="true"]'));
  } else syncChildren(container, fragment);
  restoreMessageIllustrations(container);
  if (!exportMode) {
    disposeReplacedCharts(previousStages);
    if (fundMode) bindFundMarkdownInteractions(container);
    bindReadingInteractions(container);
    mountSvgBlocks(container);
    void mountChartBlocks(container);
  }
  if (!streaming && container.hasAttribute('data-message-content')) bindTableCellTooltips(container);
  if (!tailPaint) normalizeMessageLinks(container);
  const pending: Promise<void>[] = [];
  if (!tailPaint && container.querySelector('[data-unk-math]')) {
    const hydrateMath = (runtime: NonNullable<ReturnType<typeof mathRuntime.current>>) => {
      if (!isCurrent()) return;
      const byToken = new Map(expressions.map(item => [item.token, item]));
      for (const formula of container.querySelectorAll<HTMLElement>('[data-unk-math]')) {
        const item = byToken.get(formula.dataset.unkMath || '');
        if (item) renderMath(formula, item, runtime);
      }
    };
    const runtime = mathRuntime.current();
    if (runtime) hydrateMath(runtime);
    else pending.push(mathRuntime.load().then(hydrateMath).catch(() => {
      if (!isCurrent()) return;
      // Plain delimiters remain visible if the optional renderer cannot load.
      for (const formula of container.querySelectorAll<HTMLElement>('[data-unk-math]')) {
        formula.title = '数学公式渲染暂不可用';
      }
    }));
  }
  if (!streaming) {
    const codeBlocks = () => [...container.querySelectorAll<HTMLElement>('pre code')]
      .filter(block => !block.closest('.unk-chart-source, .mermaid-vis-source, .svg-vis-source, .plugin-block-fallback'));
    if (codeBlocks().length) {
      const highlight = (runtime: NonNullable<ReturnType<typeof codeRuntime.current>>) => {
        if (!isCurrent()) return;
        for (const block of codeBlocks()) runtime.highlightElement(block);
      };
      const runtime = codeRuntime.current();
      if (runtime) highlight(runtime);
      else pending.push(codeRuntime.load().then(highlight).catch(() => {}));
    }
  }
  syncMessageDecorations(container.closest('.assistant-message'));
  // Ordinary painting remains synchronous. Export explicitly awaits enhancements
  // before taking its snapshot; older painting revisions cannot mutate new ones.
  return Promise.all(pending).then(() => {});

}

function messageOperation(message: RenderedMessage) {
  if (message.pageCommand?.kind === 'video-notes' && message.pageCommand.version === 1) {
    const scan = message.pageCommand.frameFallback === true;
    const title = scan ? '从画面识别字幕' : '整理当前视频的笔记';
    const text = String(message.displayContent || '');
    return { title, type: scan ? '画面识别' : '视频笔记', iconName: scan ? 'scan' : 'video', text: text === title ? '' : text };
  }
  const image = directImageForMessage(message);
  if (!image) return null;
  return { title: '生成图片', type: message.attachments?.some(item => item.type === 'image') ? '参考图生图' : '图片生成',
    iconName: 'sparkles', text: image.prompt };
}

function userMessageMarkup(message: RenderedMessage, { previewDocuments = false }: MessageViewOptions = {}) {
  const files = Array.isArray(message.attachments) ? message.attachments : [];
  const visibleFiles = visibleUserAttachments(files);
  const images = map(filter(visibleFiles, (item) =>
    item.type === 'image' && safeAttachmentDataUrl(item.dataUrl)) as ImageAttachment[], (item) =>
    `<img class="message-image" data-image-preview tabindex="0" role="button" aria-haspopup="dialog" aria-label="查看图片 ${escapeHtml(item.name)}" title="点击放大" src="${safeAttachmentDataUrl(item.dataUrl)}" alt="${escapeHtml(item.name)}" />`)
    .join('');
  const names = map(visibleFiles.filter(item => item.type !== 'skill'), (item) => {
    const range = item.type === 'document' ? sourceRangeLabel(item.sourceRange) : '';
    const label = [videoAttachmentName(item), range].filter(Boolean).join(' · ');
    if (previewDocuments && item.type === 'document' && item.text) {
      return `<button type="button" class="message-file" data-preview-document="${escapeHtml(item.id)}" aria-label="预览文件 ${escapeHtml(item.name)}" aria-haspopup="dialog">${icon('file')}<span>${escapeHtml(label)}</span></button>`;
    }
    return `<span class="message-file">${icon(item.type === 'image' ? 'image' : 'file')}<span>${escapeHtml(label)}</span></span>`;
  })
    .join('');
  const skills = visibleFiles.filter(item => item.type === 'skill').map(item =>
    `<details class="message-skill"><summary>Skill · ${escapeHtml(item.name || '本轮指南')}</summary><pre>${escapeHtml(item.skill?.raw || '本轮 Skill 记录不可用，请回退重新选择。')}</pre></details>`).join('');
  const imageErrors = visibleFiles.map(imageAttachmentLoadError).filter(Boolean)
    .map(error => `<small class="message-file-error">${escapeHtml(error)}</small>`).join('');
  const agentNotice = message.agentTask && !message.optimistic && message.errorMessage
    ? `<small class="message-file-error">${escapeHtml(message.errorMessage)}</small>` : '';
  const operation = messageOperation(message);
  const operationHeader = operation ? `<header class="user-operation-header"><span class="user-operation-icon">${icon(operation.iconName)}</span><span><small>快捷操作 · ${operation.type}</small><strong>${operation.title}</strong></span></header>` : '';
  const bodyText = operation ? operation.text : message.displayContent ?? message.content;
  const bodyHtml = bodyText ? linkifyPlainTextToHtml(bodyText, escape).replace(/\r/g, '&#13;') : '';
  const body = !bodyText ? '' : shouldCollapseMessageText(bodyText)
    ? `<div class="user-text-preview" data-text-preview-candidate><div class="message-content user-text-preview-content" data-text-preview-content>${bodyHtml}</div><span class="user-text-preview-more" aria-hidden="true" hidden>查看全文 ${icon('external')}</span></div>`
    : `<div class="message-content">${bodyHtml}</div>`;
  const quoteBundle = message.selection?.sourceVersion === 2 ? articleQuotes(message.selection) : [];
  const selection = userSelectionCardsMarkup(message, { quoteBundle });
  const actions = `<div class="user-message-actions" role="group" aria-label="提问操作">
    <button class="user-action-btn" data-action="message-tools" type="button" title="分支、收藏与记忆" aria-label="提问更多操作">${icon('ellipsis')}</button>
    <button class="user-action-btn" data-action="rewind" data-message-id="${message.id}" type="button" aria-label="回退并重新编辑" title="回退到此提问并编辑">
      ${icon('rewind')}
    </button>
    <button class="user-action-btn" data-action="copy-user" data-message-id="${message.id}" type="button" aria-label="复制提问" title="复制提问">
      ${icon('copy')}
    </button>
  </div>`;
  return `<article class="message user-message${operation ? ' user-operation' : ''}" data-message-id="${message.id}">${operationHeader || messageModeBadgeMarkup(message)}${selection}${images}${body}${names ? `<div class="message-files">${names}</div>` : ''}${skills}${imageErrors}${agentNotice}${actions}</article>`;
}

function fundChartsMarkup(message: RenderedMessage) {
  const charts = Array.isArray(message.fundCharts) ? message.fundCharts as FundChart[] : [];
  const safe = charts.filter(item => typeof item?.url === 'string' && item.url.startsWith('https://')).slice(0, 4);
  if (!safe.length) return '';
  const items = safe.map(item => `
    <figure class="fund-chart-card">
      <div class="fund-chart-frame">
        <img src="${escapeHtml(item.url)}" alt="${escapeHtml(item.label || '盈米研报图表')}" loading="lazy" referrerpolicy="no-referrer" />
      </div>
      <figcaption>
        <span class="fund-chart-caption">${escapeHtml(item.label || '盈米研报图表')}</span>
        <a href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">查看大图 ↗</a>
      </figcaption>
    </figure>
  `).join('');
  return `<div class="fund-charts-grid">${items}</div>`;
}

function fundMetaMarkup(message: RenderedMessage) {
  if (!message.fundMode) return '';
  const status = message.status || 'complete';
  const list = Array.isArray(message.fundSources) ? message.fundSources as FundSource[] : [];
  const skill = getFundSkill(message.fundSkillId);
  const skillBadge = skill ? ` · ${escapeHtml(skill.shortLabel)}` : '';
  const sourcesHtml = list.length ? `
    <details class="fund-sources-details">
      <summary><span>盈米 MCP 数据调用（${list.length} 项）${skillBadge}</span><span>展开</span></summary>
      <ul class="fund-sources-list">
        ${list.map(item => {
          const badge = item.ok === false
            ? '<span class="fund-source-tag is-error">失败</span>'
            : item.cached
              ? '<span class="fund-source-tag">命中缓存</span>'
              : `<span class="fund-source-tag">${Number(item.durationMs || 0)} ms</span>`;
          return `<li><span>${escapeHtml(item.label || item.tool || '盈米查询')}</span>${badge}</li>`;
        }).join('')}
      </ul>
    </details>
  ` : '';
  const disclaimerHtml = status === 'complete' || status === 'stopped'
    ? `<p class="fund-disclaimer">${escapeHtml(disclaimerForSkill(message.fundSkillId))}</p>`
    : '';
  if (!sourcesHtml && !disclaimerHtml) return '';
  return `<div class="fund-meta-footer">${sourcesHtml}${disclaimerHtml}</div>`;
}

function sourcesMarkup(message: RenderedMessage) {
  const sources = Array.isArray(message.sources) ? message.sources : [];
  const visual = message.visualContextSummary ? visualEvidenceView(message.visualContextSummary) : null;
  if (!sources.length && !visual) return '';
  const readUnavailable = (source: RenderedSource) => source.readError === 'upstream-unavailable';
  const allRead = sources.every(source => source.readStatus === 'body' && !readUnavailable(source));
  const sourceIcon = (source: RenderedSource, mini = false) => {
    const favicon = typeof source.favicon === 'string' ? source.favicon.trim() : '';
    return `<span class="${mini ? 'source-icon-mini' : 'source-popover-icon'}"><span data-source-favicon-fallback aria-hidden="true">${icon('globe')}</span>${favicon ? `<img class="${mini ? 'source-favicon-mini' : 'source-popover-favicon'}" data-source-favicon src="${escapeHtml(favicon)}" alt="" hidden />` : ''}</span>`;
  };
  const favicons = sources.slice(0, 3).map(s => sourceIcon(s, true)).join('');
  const listItems = sources.map((s) => {
    const domain = typeof s.domain === 'string' ? s.domain.trim() : '';
    let host = formatCompactUrlLabel(domain) || domain;
    if (!host && s.url) {
      try { host = new URL(s.url).hostname; } catch {}
    }
    const sourceTitle = typeof s.title === 'string' ? s.title.trim() : '';
    const title = formatCompactUrlLabel(sourceTitle) || sourceTitle || (domain ? host : formatCompactUrlLabel(s.url || '')) || host || '引用信源';
    const unavailable = readUnavailable(s);
    const evidence = s.readStatus === 'body' ? (unavailable ? '已有正文' : '已读正文')
      : ['search-summary', 'snippet'].includes(s.readStatus!) ? '搜索摘要' : '读取状态未知';
    const details = `${host ? `${host} · ` : ''}${evidence}${unavailable ? ' · 正文读取暂不可用' : ''}${s.truncated === true ? ' · 内容已截断' : ''}`;
    return `<a class="source-popover-item" href="${escapeHtml(s.url || '#')}" target="_blank" rel="noopener noreferrer">
      ${sourceIcon(s)}
      <div class="source-popover-meta">
        <strong class="source-popover-title">${escapeHtml(title)}</strong>
        <small class="source-popover-domain">${escapeHtml(details)}</small>
      </div>
    </a>`;
  }).join('');
  const label = [sources.length ? `${allRead ? '已读取 ' : ''}${sources.length} 个来源` : '', visual?.label].filter(Boolean).join(' · ');
  return `<div class="message-sources" data-sources-for="${message.id}">
    <button type="button" class="sources-pill${visual ? ' has-visual-evidence' : ''}" data-action="toggle-sources" aria-expanded="false" title="查看来源及读取状态">
      ${favicons ? `<span class="sources-favicons">${favicons}</span>` : `<span class="source-icon-mini" aria-hidden="true">${icon('image')}</span>`}
      <span class="sources-count">${escapeHtml(label)}</span>
      <i class="sources-chevron" data-icon="chevron-down"></i>
    </button>
    <div class="sources-popover ui-popover" hidden>
      <div class="sources-popover-list">${visual?.cards || ''}${listItems}</div>
    </div>
  </div>`;
}

function tryNextMarkup(message: RenderedMessage, { showSuggestions = false } = {}) {
  if (!showSuggestions || (message.status && message.status !== 'complete')) return '';
  let suggestions = Array.isArray(message.suggestions) && message.suggestions.length > 0
    ? parseSuggestionResponse(JSON.stringify(message.suggestions.filter(value => typeof value === 'string')), { answer: message.content })
    : [];
  if (!suggestions.length && !message.agent) {
    if (message.videoNotesOutcome === 'notes') suggestions = suggestedVideoQuestions(message.content);
    else if (!message.videoNotesVersion) suggestions = suggestedReadingQuestions(message.content);
  }
  if (!suggestions.length) return '';
  const chips = suggestions.map((s) =>
    `<button class="try-next-chip" type="button" data-suggestion="${escapeHtml(s)}">
      <span>${escapeHtml(s)}</span>
      ${icon('arrow-right')}
    </button>`
  ).join('');
  return `<div class="try-next-container" data-for-message="${message.id}">
    <span class="try-next-label">下一步探索</span>
    <div class="try-next-chips">${chips}</div>
  </div>`;
}

function assistantParts(message: RenderedMessage, { showSuggestions = false, frameActions, allowImageReference = false, textOnly = false, live = false, allowEdit = false }: MessageViewOptions = {}) {
  const status = message.status || 'complete';
  const interrupted = status === 'error' || status === 'stopped';
  const partial = interrupted && Boolean(message.content?.trim());
  const stopped = status === 'stopped'
    ? `<div class="message-state">${icon('stop')}已停止，已保留当前回答</div>`
    : '';
  const error = messageErrorMarkup(message);
  const activity = `<div class="message-activity">${live ? '' : replyActivityMarkup(message)}</div>`;
  const elapsed = live ? '' : replyElapsedLabel(message);
  const elapsedTitle = message.agent ? '从任务开始到结束，含暂停和人工处理时间'
    : '从本轮开始执行到回复结束，不含排队与回复后配图';
  const model = message.model
    ? `<span class="message-model">${escapeHtml(message.model)}${message.reasoningEffort && message.reasoningEffort !== 'default' ? ` · ${escapeHtml(message.reasoningEffort)}` : ''}</span>`
    : '';
  const agent = message.agent
    ? agentPanelMarkup(message.agent)
    : '';
  const sources = textOnly ? '' : sourcesMarkup(message);
  const fundCharts = textOnly ? '' : fundChartsMarkup(message);
  const fundMeta = textOnly ? '' : fundMetaMarkup(message);
  const reportMenuId = !textOnly && message.fundMode && status !== 'streaming' && message.content?.trim()
    ? `fund-report-export-${encodeURIComponent(message.id)}` : '';
  const tryNext = textOnly ? '' : tryNextMarkup(message, { showSuggestions });
  const details = textOnly ? '' : videoNotesDetailsMarkup(message.videoNotesScope);
  const frameButtons = frameActions?.buttons?.length ? `<div class="video-frame-actions" role="group" aria-label="视频画面识别">${frameActions.buttons.map(button =>
    `<button class="action-text" data-action="${escapeHtml(button.action)}" type="button" aria-haspopup="dialog">${icon('article')}${escapeHtml(button.label)}</button>`).join('')}</div>` : '';
  return {
    label: `<div class="message-label"><span class="assistant-avatar" aria-hidden="true"></span><span class="assistant-name">UNK AI</span>${model}<span class="message-meta">${live || elapsed ? `<span class="message-elapsed" data-message-elapsed title="${elapsedTitle}">${escapeHtml(elapsed)}</span>` : ''}<time>${formatTime(message.createdAt)}</time></span></div>`,
    agent, activity, body: '<div class="message-content" data-message-content></div>', videoNotesDetails: details, frameButtons,
    gallery: textOnly ? '' : generatedImagesMarkup(message, { allowImageReference }),
    illustration: textOnly ? '' : illustrationNote(message),
    videoIllustration: textOnly ? '' : videoIllustrationNote(message),
    sources, fundCharts, fundMeta, tryNext, stopped, error,
    actions: `<div class="message-actions"${status === 'streaming' ? ' inert' : ''}>
      ${interrupted && !partial ? '' : `<button class="${partial ? 'action-text' : 'icon-button'}" data-action="copy" type="button" aria-label="${partial ? '复制已有内容' : '复制回答'}" title="选择复制格式" aria-haspopup="menu" aria-expanded="false">${partial ? `<span data-copy-icon>${icon('copy')}</span>复制已有内容` : icon('copy')}</button>`}
      ${assistantRetryActionsMarkup(message, { frameActions })}
      ${allowEdit && interrupted && !message.agent ? `<button class="action-text" data-action="edit-failed-question" type="button" title="回退这一轮，将原问题和附件放回输入框">${icon('rewind')}回退修改</button>` : ''}
      <button class="icon-button" data-action="message-tools" type="button" title="分支、收藏与记忆" aria-label="回复更多操作">${icon('ellipsis')}</button>
      ${reportMenuId ? `
        <button class="fund-report-export" type="button" popovertarget="${reportMenuId}">${icon('download')}导出研报${icon('chevron-up')}</button>
        <div id="${reportMenuId}" class="fund-report-export-options ui-popover" popover="auto" role="group" aria-label="研报导出格式">
          <button type="button" data-action="export-fund-report-html">${icon('globe')}离线 HTML</button>
          <button type="button" data-action="print-fund-report">${icon('file')}打印 PDF</button>
        </div>` : ''}
    </div>`,
  };
}

function nodeFromMarkup(ownerDocument: Document, markup: string): HTMLElement | null {
  const template = ownerDocument.createElement('template');
  template.innerHTML = markup.trim();
  return template.content.firstElementChild as HTMLElement | null;
}

export function createReplyClock({ root, getConversation, getRun, isVisible = () => true }: ReplyClockOptions) {
  let timer: ReturnType<typeof setInterval> | null = null;
  function stop() {
    if (timer !== null) clearInterval(timer);
    timer = null;
  }
  function sync() {
    const ref = getRun()?.ref;
    const conversation = getConversation();
    if (!conversation || !isVisible()) { stop(); return; }
    const message = ref && conversation.id === ref.conversationId
      ? conversation.messages.find(item => item.id === ref.assistantId && item.runId === ref.runId) : null;
    const article = message?.status === 'streaming' && root.querySelector(`[data-message-id="${CSS.escape(message.id)}"]`);
    const pendingImages = refreshImageProgress(root);
    if (article) updateReplyActivity(article, message!);
    else if (!pendingImages) { stop(); return; }
    timer ??= setInterval(sync, 1000);
  }
  return Object.freeze({ sync, stop });
}

export function messageMarkup(message: RenderedMessage, options: MessageViewOptions = {}) {
  return message?.role === 'user'
    ? userMessageMarkup(message, options)
    : `<article class="message assistant-message" data-message-id="${message.id}" data-response-status="${message.status || 'complete'}"${message.fundMode ? ' data-fund-mode="true"' : ''}>${Object.values(assistantParts(message, options)).join('')}</article>`;
}

const articlePaints = new WeakMap<HTMLElement, ArticlePaint>();
const figureId = (node: HTMLElement) => node.dataset.illustrationId;

function paintParts(article: HTMLElement, parts: Record<string, string>, cache: PartsCache) {
  let anchor: HTMLElement | null = null;
  for (const [key, markup] of Object.entries(parts).reverse()) {
    const previous = cache.get(key);
    let node: HTMLElement | null | undefined = previous?.node;
    if (markup !== previous?.markup) {
      const next = markup ? nodeFromMarkup(article.ownerDocument, markup) : null;
      if (key === 'agent' && node && next && node.dataset.agentTask === next.dataset.agentTask) syncAgentPanel(node, next);
      else {
        if (key === 'body' && node) disposeChartsIn(node);
        node?.remove();
        node = next;
        if (node) (hydrateIcons as (root: ParentNode) => void)(node);
      }
      if (node) cache.set(key, { node, markup });
      else cache.delete(key);
    }
    if (!node) continue;
    if (node.parentElement !== article || node.nextElementSibling !== anchor) article.insertBefore(node, anchor);
    anchor = node;
  }
}

function updateLiveReply(article: HTMLElement, message: RenderedMessage, imageLayout: IllustrationLayout | null | undefined) {
  const status = message.status || 'complete';
  article.dataset.responseStatus = status;
  article.classList.toggle('is-awaiting-first-token', status === 'streaming' && !message.agent && !message.content);
  updateReplyActivity(article, message);
  const activity = article.querySelector('.message-activity');
  const pending = activity!.querySelector('[data-image-reply-placeholder]');
  if (message.status === 'streaming' && message.requestPhase === 'generating-image') {
    if (!pending) {
      activity!.append(nodeFromMarkup(article.ownerDocument, imageReplyPlaceholder(imageLayout, message.phaseStartedAt))!);
      refreshImageProgress(activity!);
    }
  } else pending?.remove();
}

export function paintConversationMessage(article: HTMLElement, message: RenderedMessage, options: MessageViewOptions = {}) {
  const previous = articlePaints.get(article);
  article.dataset.messageId = message.id;
  if (message.role === 'user') {
    const markup = userMessageMarkup(message, options);
    if (markup !== previous?.markup) {
      const next = nodeFromMarkup(article.ownerDocument, markup);
      article.className = next!.className;
      disposeChartsIn(article);
      article.replaceChildren(...next!.childNodes);
      (hydrateIcons as (root: ParentNode) => void)(article);
    }
    articlePaints.set(article, { markup });
    return;
  }

  const { gallery, ...parts } = assistantParts(message, { ...options, live: true });
  const cache = previous?.parts || new Map<string, { node: HTMLElement; markup: string }>();
  const galleryChanged = previous?.gallery !== gallery;
  const status = message.status || 'complete';
  const finished = previous?.status === 'streaming' && status === 'complete';
  const bodyContent = status === 'streaming' ? options.bodyContent ?? message.content : message.content;
  const fadingCursor = finished && allowsMotion(article) && Boolean(article.querySelector('.streaming-cursor'));
  const newSources = Boolean(parts.sources && !cache.has('sources'));
  const newSuggestions = Boolean(parts.tryNext && parts.tryNext !== cache.get('tryNext')?.markup);
  const reserve = new Map();
  const ready = new Set();
  let directHeight = 0;
  if (gallery && galleryChanged && previous && allowsMotion(article)) {
    for (const figure of article.querySelectorAll<HTMLElement>('figure.generated-image[data-illustration-id]')) {
      const pending = figure.querySelector<HTMLElement>('.generated-image-placeholder');
      if (pending) reserve.set(figureId(figure), pending.offsetHeight);
      else if (figure.querySelector('.generated-image-media')) ready.add(figureId(figure));
    }
    directHeight = article.querySelector<HTMLElement>('[data-image-reply-placeholder]')?.offsetHeight || 0;
  }
  if (!previous) article.className = 'message assistant-message';
  if (message.fundMode) article.dataset.fundMode = 'true';
  else delete article.dataset.fundMode;
  paintParts(article, parts, cache);
  updateLiveReply(article, message, options.imageLayout);
  const content = cache.get('body')!.node;
  const citationContext = options.citationContext || null;
  const citationKey = JSON.stringify(citationContext);
  const hasImageModel = Boolean(options.hasImageModel);
  const { pluginReplyId } = options;
  if (galleryChanged) replaceMessageIllustrations(content, gallery ? nodeFromMarkup(article.ownerDocument, gallery) : null);
  if (galleryChanged || previous?.content !== bodyContent || previous?.status !== status || previous?.citationKey !== citationKey
    || previous?.hasImageModel !== hasImageModel || previous?.pluginReplyId !== pluginReplyId) {
    renderMessageContent(content, bodyContent, status === 'streaming', {
      textOnly: Boolean(options.textOnly),
      fundMode: Boolean(message.fundMode),
      hasImageModel,
      citationContext,
      pluginReplyId,
      fadingCursor,
    });
    syncReplyTextEntrance(content, message);
  } else syncMessageDecorations(article);
  articlePaints.set(article, { parts: cache, gallery, status, content: bodyContent, citationKey, hasImageModel, pluginReplyId });
  if (finished) finishReplyMotion(article);
  if (!previous || status !== 'complete') return;

  if (newSources) {
    const sources = cache.get('sources')!.node;
    reveal(sources.querySelector('.sources-pill'), 'sources-enter', { distance: 4, delay: finished ? 90 : 0 });
    sources.querySelectorAll('.source-icon-mini').forEach((item, index) => {
      reveal(item, 'source-icon-enter', { distance: 3, delay: (finished ? 104 : 14) + index * 28 });
    });
  }
  if (gallery && galleryChanged) {
    const images = [...content.querySelectorAll<HTMLImageElement>('.generated-image-media > img')];
    images.forEach((image, index) => {
      const id = figureId(image.closest('figure')!);
      if (!ready.has(id)) revealGeneratedImage(image, { delay: (finished ? 80 : 0) + index * 30, reservedHeight: reserve.get(id) || directHeight });
    });
  }
  if (newSuggestions && article.parentElement!.dataset.nextExploration === 'on') {
    revealSuggestions(cache.get('tryNext')!.node, finished || newSources ? 150 : 0);
  }
}

export function updateStreamingMessage({
  message,
  allowEdit,
  bodyContent,
  frameActions,
  allowImageReference,
  article,
  messagesElement,
  conversationView,
  followToPage,
  followBottom,
  showSuggestions = false,
  imageLayout,
  hasImageModel = false,
  citationContext = null,
  pluginReplyId,
  afterPaint,
}: StreamingMessageOptions) {
  if (!message || !article) return false;
  if ((message.status || 'complete') !== 'streaming') {
    const position = captureViewPosition(conversationView, messagesElement);
    if (articlePaints.has(article)) {
      paintConversationMessage(article, message, { showSuggestions, frameActions, allowEdit, allowImageReference, imageLayout, hasImageModel, citationContext, pluginReplyId });
      afterPaint?.(article);
      restoreViewPosition(conversationView, messagesElement, position, followToPage, followBottom);
      return true;
    }
    disposeChartsIn(article);
    article.outerHTML = messageMarkup(message, { showSuggestions, frameActions, allowImageReference });
    const rendered = messagesElement.querySelector<HTMLElement>(`[data-message-id="${message.id}"]`);
    if (!rendered) return false;
    renderMessageContent(rendered.querySelector<HTMLElement>('[data-message-content]'), message.content, false, {
      fundMode: Boolean(message.fundMode),
      hasImageModel,
      citationContext,
      pluginReplyId,
    });
    (hydrateIcons as (root: ParentNode) => void)(rendered);
    afterPaint?.(rendered);
    restoreViewPosition(conversationView, messagesElement, position, followToPage, followBottom);
    return true;
  }
  const position = captureViewPosition(conversationView, messagesElement);
  updateLiveReply(article, message, imageLayout);
  const contentElement = article.querySelector<HTMLElement>('[data-message-content]');
  if (!contentElement) return false;
  const painted = articlePaints.get(article);
  const visibleContent = bodyContent ?? message.content;
  if (!painted || painted.content !== visibleContent) {
    renderMessageContent(contentElement, visibleContent, true, {
      fundMode: Boolean(message.fundMode),
      hasImageModel,
      citationContext,
    });
    syncReplyTextEntrance(contentElement, message);
  }
  if (painted) painted.content = visibleContent;
  restoreViewPosition(conversationView, messagesElement, position, followToPage, followBottom);
  return true;
}

export function messageAttachments(message: Pick<Message, "attachments"> | null | undefined) {
  return Array.isArray(message?.attachments) ? message.attachments : [];
}

export function messageFileNames(message: Pick<Message, "attachments"> | null | undefined) {
  return compact(map(messageAttachments(message), 'name'));
}
