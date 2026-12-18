type ActivityMessage = NonNullable<Parameters<typeof thinkingPresentation>[0]> & NonNullable<Parameters<typeof replyActivity>[0]>;
type Thinking = ReturnType<typeof thinkingPresentation>;
type Phase = { phase: string; iconName: string; label: string; details: string };

import { escapeHtml } from '../../core/dom.ts';
import { icon } from '../../icons.ts';
import { formatElapsedSeconds, replyActivity, replyElapsedLabel } from './reply-progress.ts';
import { thinkingPresentation } from './thinking-view.ts';
import { transitionReplyPhase } from './reply-motion.ts';

function phaseOf(message: ActivityMessage, thinking: Thinking, now: number): Phase | null {
  const progress = replyActivity(message, now);
  if (progress?.phase === 'answering' && message.content?.trim() && !thinking.visible) return null;
  if (progress && thinking.active && thinking.elapsedSeconds) {
    return { ...(progress as Phase), details: ` · ${formatElapsedSeconds(thinking.elapsedSeconds)}…` };
  }
  if (progress) return progress as Phase;
  return thinking.visible ? { phase: '', iconName: 'brain', label: thinking.label, details: '' } : null;
}

function phaseMarkup({ phase, iconName, label, details }: Phase): string {
  const attributes = phase ? ` data-message-progress data-request-phase="${escapeHtml(phase)}"` : '';
  return `<span class="thinking-phase" data-activity-phase${attributes}>
    <span class="thinking-phase-icon" aria-hidden="true">${icon(iconName)}</span>
    <span class="thinking-text" data-progress-text><span data-progress-label${phase ? ' role="status"' : ''}>${escapeHtml(label)}</span><span data-progress-detail>${escapeHtml(details)}</span></span>
  </span>`;
}

function isWorking({ phase }: Pick<Phase, "phase">): boolean {
  return Boolean(phase && phase !== 'answering');
}

function thinkingPreviewText(reasoning: string | undefined, active: boolean): string {
  // Keep the preview DOM bounded. CSS clips this tail to the last two visual lines.
  return active && reasoning
    ? reasoning.trimEnd().slice(-480).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/gu, '').trimStart()
    : '';
}

function rowMarkup(message: ActivityMessage, thinking: Thinking, phase: Phase): string {
  const expanded = thinking.visible && thinking.expanded;
  const cursor = thinking.active ? '<span class="thinking-cursor" aria-hidden="true"></span>' : '';
  const preview = thinkingPreviewText(message.reasoning, thinking.active);
  return `<div class="thinking-block${expanded ? ' is-open' : ''}${isWorking(phase) ? ' is-working' : ''}" data-reply-activity>
    <div class="thinking-header" title="${escapeHtml(phase.label + phase.details)}">
      ${phaseMarkup(phase)}
      <button type="button" class="thinking-toggle" data-action="toggle-thinking" aria-label="思考过程" aria-expanded="${expanded}"${thinking.visible ? '' : ' hidden'}>
        <span class="thinking-chevron">${icon('chevron-down')}</span>
      </button>
    </div>
    <div class="thinking-preview" aria-hidden="true"${preview ? '' : ' hidden'}><span data-thinking-preview-text>${escapeHtml(preview)}</span></div>
    <div class="thinking-body"${expanded ? '' : ' inert'}><div class="thinking-clip"><div class="thinking-content"><span class="thinking-reason-text" data-thinking-text>${escapeHtml(message.reasoning || '')}</span>${cursor}</div></div></div>
  </div>`;
}

export function replyActivityMarkup(message: ActivityMessage, now = Date.now()): string {
  const thinking = thinkingPresentation(message, now);
  const phase = phaseOf(message, thinking, now);
  return phase ? rowMarkup(message, thinking, phase) : '';
}

export function setThinkingExpanded(button: Element, expanded: boolean) {
  const block = button.closest('[data-reply-activity]')!;
  block.querySelector<HTMLElement>('.thinking-body')!.inert = !expanded;
  block.classList.toggle('is-open', expanded);
  button.setAttribute('aria-expanded', String(expanded));
}

function setText(node: Node | null, value: string): void {
  if (node && node.textContent !== value) node.textContent = value;
}

function updateThinkingText(node: Element | null, value: string): void {
  const text = node?.firstChild;
  if (!(text instanceof Text) || text !== node?.lastChild) {
    setText(node, value);
    return;
  }
  const previous = text.data;
  if (value === previous) return;
  if (value.startsWith(previous)) {
    // Appending at the end preserves selection endpoints inside the existing text.
    text.appendData(value.slice(previous.length));
  } else {
    text.data = value;
  }
}

export function updateReplyActivity(article: Element, message: ActivityMessage, now = Date.now()): void {
  setText(article.querySelector('[data-message-elapsed]'), replyElapsedLabel(message, now));
  const activity = article.querySelector('.message-activity')!;
  const block = activity.querySelector('[data-reply-activity]');
  const thinking = thinkingPresentation(message, now);
  const phase = phaseOf(message, thinking, now);
  if (!phase) {
    block?.remove();
    return;
  }
  if (!block) {
    activity.insertAdjacentHTML('afterbegin', rowMarkup(message, thinking, phase));
    // HTML parsing normalizes line endings before the first streaming delta.
    updateThinkingText(activity.querySelector('[data-thinking-text]'), message.reasoning || '');
    return;
  }

  const currentPhase = block.querySelector<HTMLElement>('[data-activity-phase]')!;
  const title = phase.label + phase.details;
  if (currentPhase.parentElement!.title !== title) currentPhase.parentElement!.title = title;
  if ((currentPhase.dataset.requestPhase || '') !== phase.phase) {
    const template = article.ownerDocument.createElement('template');
    template.innerHTML = phaseMarkup(phase);
    transitionReplyPhase(currentPhase, template.content.firstElementChild!);
  } else {
    setText(currentPhase.querySelector('[data-progress-label]'), phase.label);
    setText(currentPhase.querySelector('[data-progress-detail]'), phase.details);
  }

  block.classList.toggle('is-working', isWorking(phase));
  const button = block.querySelector<HTMLButtonElement>('.thinking-toggle')!;
  button.hidden = !thinking.visible;
  const expanded = thinking.visible && thinking.expanded;
  if (button.getAttribute('aria-expanded') !== String(expanded)) setThinkingExpanded(button, expanded);
  updateThinkingText(block.querySelector('[data-thinking-text]'), message.reasoning || '');
  const preview = block.querySelector<HTMLElement>('.thinking-preview')!;
  const previewText = thinkingPreviewText(message.reasoning, thinking.active);
  // Activity is updated before the answer body, so no painted paragraph shifts on exit.
  const hidePreview = !previewText;
  if (preview.hidden !== hidePreview) preview.hidden = hidePreview;
  setText(preview.firstElementChild, previewText);
  const cursor = block.querySelector('.thinking-cursor');
  if (thinking.active && !cursor) {
    block.querySelector('.thinking-content')!.insertAdjacentHTML('beforeend', '<span class="thinking-cursor" aria-hidden="true"></span>');
  } else if (!thinking.active) cursor?.remove();
}
