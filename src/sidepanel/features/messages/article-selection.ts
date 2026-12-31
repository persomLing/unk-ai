import type { Conversation } from '../../../types/domain.ts';

type ArticleConversation = Pick<Conversation, 'id' | 'title' | 'messages'>;
type SelectionCapture = { selection?: Selection | null; root?: HTMLElement | null; conversation?: ArticleConversation | null;
  now?: () => string };

import { CONVERSATION_SELECTION_LIMITS, normalizeConversationSelection,
  conversationSelectionContextForModel } from '../../../utils/selection.ts';
import { articleTextForRange, articleTextSnapshot, isArticleDecoration } from './article-text.ts';
import { articleCardAt, cardAnchor, cardTextSnapshot } from './article-card-text.ts';

export const ARTICLE_SELECTION_LIMITS = CONVERSATION_SELECTION_LIMITS;
export const normalizeArticleSelection = normalizeConversationSelection;
export const articleSelectionContextForModel = conversationSelectionContextForModel;

const normalizedText = (value: unknown) => String(value || '').replace(/\r\n?/g, '\n').trim();
const compactText = (value: unknown) => normalizedText(value).replace(/\s+/g, ' ');

/** Only displayed question text belongs with the selected answer. */
function originalQuestion(conversation: ArticleConversation, answerIndex: number) {
  for (let index = answerIndex - 1; index >= 0; index--) {
    const message = conversation.messages[index];
    if (message?.role !== 'user') continue;
    const text = normalizedText(message.displayContent ?? message.content);
    // Older messages may not have a separate displayContent field.
    return text.split(/\n\s*<(?:selection_context|selected_text|image_reference|attached_visuals)\b/)[0]!.trim();
  }
  return '';
}

function elementFor(node: Node | null | undefined) { return node?.nodeType === 1 ? node as Element : node?.parentElement; }
function contains(node: Node | null | undefined, target: Node | null | undefined) { return Boolean(node && target && (node === target || node.contains?.(target))); }

function nearestHeading(body: Element, range: Range) {
  const ownHeading = elementFor(range.startContainer)?.closest?.<HTMLElement>('h1,h2,h3,h4,h5,h6');
  if (ownHeading && contains(body, ownHeading)) return compactText(ownHeading.innerText || ownHeading.textContent);
  let found = '';
  for (const heading of body.querySelectorAll?.<HTMLElement>('h1,h2,h3,h4,h5,h6') || []) {
    try {
      if (range.comparePoint(heading, 0) < 0) found = compactText(heading.innerText || heading.textContent);
      else break;
    } catch { break; }
  }
  return found;
}

function selectionRect(range: Range) {
  const rects = Array.from(range.getClientRects?.() || []).filter(rect => rect.width > 0 && rect.height > 0);
  const rect = rects.at(-1) || range.getBoundingClientRect?.();
  if (!rect) return null;
  const left = Number(rect.left ?? rect.x), top = Number(rect.top ?? rect.y);
  const width = Number(rect.width), height = Number(rect.height);
  if (![left, top, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null;
  return { left, top, width, height, right: left + width, bottom: top + height };
}

/** Capture one visible assistant answer synchronously; no live DOM is retained. */
export function captureArticleSelection({ selection, root, conversation, now = () => new Date().toISOString() }: SelectionCapture = {}) {
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1 || !root || !conversation?.id
    || !Array.isArray(conversation.messages)) return null;
  try {
    const range = selection.getRangeAt(0);
    const start = elementFor(range.startContainer), end = elementFor(range.endContainer);
    const card = articleCardAt(start), endCard = articleCardAt(end);
    if (card?.content !== endCard?.content) return null;
    const body = (card?.source ?? start)?.closest?.('.message-content');
    const endBody = (endCard?.source ?? end)?.closest?.('.message-content');
    const scope = card?.content ?? body;
    const article = body?.closest?.<HTMLElement>('.assistant-message[data-message-id]');
    if (!body || body !== endBody || !article || !contains(root, article)
      || body.isConnected === false || article.isConnected === false
      || !scope || !contains(scope, range.startContainer) || !contains(scope, range.endContainer)
      || (!card && (isArticleDecoration(range.startContainer) || isArticleDecoration(range.endContainer)))) return null;
    const answerIndex = conversation.messages.findIndex(message => message?.id === article.dataset?.messageId);
    const answer = conversation.messages[answerIndex];
    if (!answer || answer.role !== 'assistant') return null;
    const anchorCard = card && cardAnchor(body, card);
    if (anchorCard && anchorCard.index < 0) return null;
    const hasDecorations = card || body.querySelectorAll?.('.message-illustrations, [data-page-citation-decoration="true"], [data-reading-decoration="true"], [data-svg-decoration="true"]')?.length;
    const snapshot = card ? cardTextSnapshot(card.content, card.kind) : hasDecorations ? articleTextSnapshot(body) : null;
    if (hasDecorations && !snapshot) return null;
    const textForRange = (selectedRange: Range) => snapshot ? articleTextForRange(selectedRange, snapshot) : selectedRange.toString();
    const rawText = textForRange(range);
    const text = normalizedText(rawText);
    if (!text) return null;
    const beforeRange = range.cloneRange();
    beforeRange.selectNodeContents(scope);
    beforeRange.setEnd(range.startContainer, range.startOffset);
    const afterRange = range.cloneRange();
    afterRange.selectNodeContents(scope);
    afterRange.setStart(range.endContainer, range.endOffset);
    const rawBefore = textForRange(beforeRange);
    const before = normalizedText(rawBefore);
    const after = normalizedText(textForRange(afterRange));
    const context = [
      before ? `前文：\n${before.slice(-ARTICLE_SELECTION_LIMITS.nearby)}` : '',
      after ? `后文：\n${after.slice(0, ARTICLE_SELECTION_LIMITS.nearby)}` : '',
    ].filter(Boolean).join('\n\n');
    const payload = normalizeArticleSelection({
      source: 'conversation', conversationId: conversation.id, messageId: answer.id, role: 'assistant',
      text, context, question: originalQuestion(conversation, answerIndex), title: conversation.title,
      heading: card?.source.dataset.svgTitle || card?.source.getAttribute?.('aria-label') || nearestHeading(body, range),
      selectedAt: now(), originalLength: text.length,
      anchor: { start: rawBefore.length + rawText.length - rawText.trimStart().length,
        end: rawBefore.length + rawText.trimEnd().length, ...(anchorCard ? { card: anchorCard } : {}) },
      contextTruncated: before.length > ARTICLE_SELECTION_LIMITS.nearby || after.length > ARTICLE_SELECTION_LIMITS.nearby,
    });
    const rect = selectionRect(range);
    return payload && rect ? { selection: payload, rect } : null;
  } catch { return null; }
}

/** Bound to the original conversation and answer rather than the currently visible page. */
export function articleSelectionBelongsTo(value: Parameters<typeof normalizeArticleSelection>[0], conversation: ArticleConversation | null | undefined) {
  const selection = normalizeArticleSelection(value);
  return Boolean(selection && selection.conversationId === conversation?.id
    && conversation!.messages?.some(message => message?.id === selection.messageId && message.role === 'assistant'));
}
