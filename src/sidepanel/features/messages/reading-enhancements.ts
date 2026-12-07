import { handleQuizOptionClick } from './reading-quiz-interaction.ts';
import { icon } from '../../icons.ts';

const MAX_STEPS = 5;
const MAX_OPTIONS = 5;
const ALERT_RE = /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:\s+|$)/i;

const ALERT_META = Object.freeze({
  note: { tone: 'note', label: '核心要点', icon: 'info' },
  tip: { tone: 'tip', label: '通俗类比 · 技巧', icon: 'sparkles' },
  important: { tone: 'important', label: '核心结论', icon: 'compass' },
  warning: { tone: 'warning', label: '避坑提醒', icon: 'shield' },
  caution: { tone: 'caution', label: '风险边界', icon: 'flame' },
});

const PREFIX_PATTERNS = [
  { re: /^(?:核心结论|一句话结论|一句话总结|核心要点|关键结论)\s*[：:]/, meta: ALERT_META.important },
  { re: /^(?:通俗类比|生活类比|形象类比|举个类比|实用技巧|小技巧)\s*[：:]/, meta: ALERT_META.tip },
  { re: /^(?:避坑提醒|常见误区|容易踩坑|注意事项|关键边界|局限性)\s*[：:]/, meta: ALERT_META.warning },
];

export const READING_ALERT_LABELS = Object.freeze(
  Object.fromEntries(Object.entries(ALERT_META).map(([k, v]) => [k, v.label])),
);

const CODE_SOURCE_PREFIX_RE = /^代码来源\s*[：:]/;
const ADJACENT_CODE_SOURCE_RE = /^(?:来源\s*[：:]|(?:屏幕识别|补充示例|根据讲解复原|视频字幕原文|字幕原文|视频原文)(?:$|[\s（(：:·,，—-]))/;

/** Identify short code-source attributions suitable for subtle bottom-left captions. */
export function isCodeSourceCaptionText(text: unknown, { adjacentToCode = false } = {}) {
  const cleaned = String(text || '').trim();
  if (!cleaned || cleaned.length > 240) return false;
  if (CODE_SOURCE_PREFIX_RE.test(cleaned)) return true;
  return Boolean(adjacentToCode && cleaned.length <= 180 && ADJACENT_CODE_SOURCE_RE.test(cleaned));
}

function singleParagraphOf(quote: Element) {
  let paragraph: Element | null = null;
  for (const child of quote?.childNodes || []) {
    if (child.nodeType === 3) {
      if (/\S/.test(child.nodeValue ?? child.textContent ?? '')) return null;
      continue;
    }
    if (child.nodeType === 1 && (child as Element).tagName?.toLowerCase() === 'p' && !paragraph) {
      paragraph = child as Element;
      continue;
    }
    return null;
  }
  return paragraph;
}

function elementSiblings(node: Element) {
  const siblings = node?.parentNode?.childNodes;
  if (!siblings) {
    return { prev: node?.previousElementSibling || null, next: node?.nextElementSibling || null };
  }
  const list = [...siblings];
  const index = list.indexOf(node);
  if (index < 0) return { prev: null, next: null };

  let prev: Element | null = null;
  for (let i = index - 1; i >= 0; i--) {
    const child = list[i]!;
    if (child.nodeType === 1) { prev = child as Element; break; }
    if (child.nodeType === 3 && /\S/.test(child.nodeValue ?? child.textContent ?? '')) break;
  }

  let next: Element | null = null;
  for (let i = index + 1; i < list.length; i++) {
    const child = list[i]!;
    if (child.nodeType === 1) { next = child as Element; break; }
    if (child.nodeType === 3 && /\S/.test(child.nodeValue ?? child.textContent ?? '')) break;
  }

  return { prev, next };
}

function isCodeBlockTarget(node: Element | null): node is Element {
  if (!node || node.nodeType !== 1) return false;
  if (node.classList?.contains('message-code-block')) return true;
  return node.tagName?.toLowerCase() === 'pre'
    && Boolean(node.querySelector?.('code'))
    && !node.closest?.('.mermaid-vis-source, .unk-chart-source, .svg-vis-source');
}

function insertAfter(target: Element | null, node: Node) {
  const parent = target?.parentNode;
  if (!parent) return;
  const siblings = [...(parent.childNodes || [])];
  const index = siblings.indexOf(target!);
  const ref = index >= 0 ? siblings[index + 1] || null : null;
  parent.insertBefore(node, ref);
}

function clampString(value: unknown, maxLen = 120) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const text = String(value).replace(/\r\n/g, '\n').trim();
  if (!text) return '';
  return text.length > maxLen ? `${text.slice(0, maxLen - 1)}…` : text;
}

function tryParseJson(rawText: string): unknown {
  const cleaned = String(rawText || '').trim();
  if (!cleaned) return null;
  try {
    return JSON.parse(cleaned);
  } catch {
    try {
      return JSON.parse(cleaned.replace(/,\s*([}\]])/g, '$1'));
    } catch {
      return null;
    }
  }
}

function parseMarkdownStepsFallback(rawText: unknown) {
  if (typeof rawText !== 'string') return null;
  const lines = rawText.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (lines.length < 2) return null;
  const itemRe = /^(?:[-*•]|\d+[.、)])\s+(.+)$/;
  const steps = [];
  for (const line of lines) {
    const match = itemRe.exec(line);
    if (!match) return null;
    if (steps.length >= MAX_STEPS) continue;
    const cleaned = match[1]!
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .trim();
    if (!cleaned) continue;
    const colonMatch = /^([^：:]{1,28}?)\s*[：:]\s*(.+)$/.exec(cleaned);
    const title = colonMatch ? clampString(colonMatch[1], 28) : clampString(cleaned, 28);
    const summary = colonMatch ? clampString(colonMatch[2], 52) : '';
    if (!title) continue;
    steps.push({
      badge: String(steps.length + 1).padStart(2, '0'),
      title,
      summary,
      meta: '',
      tone: 'neutral',
    });
  }
  return steps.length >= 2 ? { title: '', subtitle: '', steps } : null;
}

/** Parse global `steps` fenced JSON (or clean Markdown list fallback) into normalized 2..5 horizontal stages. */
export function parseStepsSpec(rawText: unknown) {
  const parsed = (typeof rawText === 'string' ? tryParseJson(rawText) : rawText) as Record<string, unknown> | null;
  if (!parsed || typeof parsed !== 'object') return parseMarkdownStepsFallback(rawText);
  const rawSteps = Array.isArray(parsed) ? parsed : Array.isArray(parsed.steps) ? parsed.steps : null;
  if (!rawSteps || rawSteps.length < 2) return null;

  const validTones = new Set(['neutral', 'accent', 'warm', 'risk']);
  const steps = [];
  for (const entry of (rawSteps as Record<string, unknown>[]).slice(0, MAX_STEPS)) {
    if (!entry || typeof entry !== 'object') continue;
    const title = clampString(entry.title ?? entry.label ?? entry.name, 28);
    if (!title) continue;
    const rawTone = String(entry.tone || '').trim().toLowerCase();
    steps.push({
      badge: clampString(entry.badge ?? entry.step ?? String(steps.length + 1).padStart(2, '0'), 8),
      title,
      summary: clampString(entry.summary ?? entry.desc ?? entry.subtitle, 52),
      meta: clampString(entry.meta ?? entry.tools ?? entry.note, 56),
      tone: validTones.has(rawTone) ? rawTone : 'neutral',
    });
  }
  if (steps.length < 2) return null;
  return {
    title: Array.isArray(parsed) ? '' : clampString(parsed.title, 64),
    subtitle: Array.isArray(parsed) ? '' : clampString(parsed.subtitle, 88),
    steps,
  };
}

/** Parse interactive `quiz` fenced JSON (`question` + `answer`, optional `options`/`hint`/`explanation`). */
export function parseQuizSpec(rawText: unknown) {
  const parsed = (typeof rawText === 'string' ? tryParseJson(rawText) : rawText) as Record<string, unknown> | null;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const question = clampString(parsed.question ?? parsed.prompt, 240);
  const answerText = clampString(parsed.answer ?? parsed.correctIndex ?? parsed.answerIndex, 140);
  if (!question || !answerText) return null;
  const options = Array.isArray(parsed.options)
    ? (parsed.options as unknown[]).map(item => clampString(item, 96)).filter(Boolean).slice(0, MAX_OPTIONS)
    : [];
  const correctIndex = options.length >= 2 ? resolveQuizCorrectIndex(options, answerText) : -1;
  let answer = answerText;
  if (options.length >= 2 && correctIndex >= 0 && /^\d+$/.test(answerText)) {
    const matched = options[correctIndex]!;
    const letter = String.fromCharCode(65 + correctIndex);
    answer = /^(?:[A-Za-z]|\d+)\s*[.、)）\s]/.test(matched) ? matched : `${letter}. ${matched}`;
  }
  return {
    title: clampString(parsed.title, 56) || '思考小测',
    question,
    hint: clampString(parsed.hint, 120),
    options,
    answer,
    rawAnswer: answerText,
    correctIndex,
    explanation: clampString(parsed.explanation ?? parsed.explain ?? parsed.analysis, 360),
  };
}

/** Parse collapsible `example` fenced JSON (`body` required). */
export function parseExampleSpec(rawText: unknown) {
  const parsed = (typeof rawText === 'string' ? tryParseJson(rawText) : rawText) as Record<string, unknown> | null;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const body = clampString(parsed.body ?? parsed.content ?? parsed.story, 900);
  if (!body) return null;
  return {
    title: clampString(parsed.title, 56) || '举个例子',
    summary: clampString(parsed.summary ?? parsed.subtitle, 88) || '点击展开生活化实例，帮助建立直觉',
    body,
    takeaway: clampString(parsed.takeaway ?? parsed.key ?? parsed.conclusion, 180),
  };
}

/** Classify GitHub alert syntax (`[!TIP]`) or Chinese editorial prefixes in a blockquote. */
export function classifyCallout(firstParagraphText: unknown) {
  const text = String(firstParagraphText || '').trim();
  if (!text) return null;
  const alertMatch = text.match(ALERT_RE);
  if (alertMatch) {
    const key = alertMatch[1]!.toLowerCase() as keyof typeof ALERT_META;
    const meta = ALERT_META[key];
    return meta ? { kind: 'alert' as const, token: alertMatch[0], ...meta } : null;
  }
  for (const rule of PREFIX_PATTERNS) {
    if (rule.re.test(text)) return { kind: 'prefix' as const, ...rule.meta };
  }
  return null;
}

const stripOptionLabel = (text: unknown) => String(text || '').trim().toLowerCase().replace(/^(?:[a-z]|\d+)\s*[.、)）\s]+/i, '').trim();

/** Resolve the zero-based matching option index for letters, text, ordinals, or numeric indices. */
export function resolveQuizCorrectIndex(options: readonly unknown[] | null, answer: unknown) {
  if (!Array.isArray(options) || !options.length) return -1;
  const ansNorm = String(answer ?? '').trim().toLowerCase();
  if (!ansNorm) return -1;

  const normalized = options.map(opt => String(opt || '').trim().toLowerCase());
  const exactIdx = normalized.findIndex(opt => opt === ansNorm);
  if (exactIdx >= 0) return exactIdx;

  const bareLetterMatch = ansNorm.match(/^(?:(?:选项|答案)\s*[：:]?\s*)?([a-z])(?:\s*[.、)）])?$/);
  const prefixedLetterMatch = ansNorm.match(/^(?:(?:选项|答案)\s*[：:]?\s*)?([a-z])(?:\s*[.、)）]|\s)/);
  const ansLetter = bareLetterMatch?.[1] || prefixedLetterMatch?.[1];
  if (ansLetter) {
    const labelledIdx = normalized.findIndex(opt => opt.match(/^([a-z])(?:\s*[.、)）]|\s)/)?.[1] === ansLetter);
    if (labelledIdx >= 0) return labelledIdx;
    if (bareLetterMatch) {
      const idx = ansLetter.charCodeAt(0) - 97;
      if (idx >= 0 && idx < options.length) return idx;
    }
  }

  const strippedAns = stripOptionLabel(ansNorm);
  if (strippedAns) {
    const strippedIdx = normalized.findIndex(opt => stripOptionLabel(opt) === strippedAns);
    if (strippedIdx >= 0) return strippedIdx;
  }

  const ordinalMatch = ansNorm.match(/^(?:第\s*(\d+)\s*[项个]|(?:选项|答案)\s*[：:]?\s*(\d+)|(\d+)\s*[.、)）])$/);
  if (ordinalMatch) {
    const oneBased = Number(ordinalMatch[1] || ordinalMatch[2] || ordinalMatch[3]);
    if (Number.isInteger(oneBased) && oneBased >= 1 && oneBased <= options.length) return oneBased - 1;
  }

  if (/^\d+$/.test(ansNorm)) {
    const num = Number(ansNorm);
    const hasNumericPrefix = /^\d+\s*[.、)）\s]/.test(normalized[0] || '');
    if (hasNumericPrefix) {
      if (num >= 1 && num <= options.length) return num - 1;
    } else if (num === options.length) {
      return options.length - 1;
    } else if (num >= 0 && num < options.length) {
      return num;
    }
  }

  return -1;
}

export function optionMatchesAnswer(option: unknown, index: number, answer: unknown, options: readonly unknown[] | null = null) {
  if (Array.isArray(options) && options.length) {
    return resolveQuizCorrectIndex(options, answer) === index;
  }
  const optNorm = String(option || '').trim().toLowerCase();
  const ansNorm = String(answer ?? '').trim().toLowerCase();
  if (!optNorm || !ansNorm) return false;
  if (optNorm === ansNorm) return true;
  const letter = String.fromCharCode(97 + index);
  if (ansNorm === letter || new RegExp(`^(?:(?:选项|答案)\\s*[：:]?\\s*)?${letter}[.、)）]?$`).test(ansNorm)) return true;
  const optLetter = optNorm.match(/^([a-z])(?:[.、)）]|\s)/)?.[1];
  const ansLetter = ansNorm.match(/^(?:(?:选项|答案)\s*[：:]?\s*)?([a-z])(?:[.、)）]|\s|$)/)?.[1];
  if (optLetter && ansLetter && optLetter === ansLetter) return true;
  const ordinalMatch = ansNorm.match(/^(?:第\s*(\d+)\s*[项个]|(?:选项|答案)\s*[：:]?\s*(\d+)|(\d+)\s*[.、)）])$/);
  if (ordinalMatch) {
    const oneBased = Number(ordinalMatch[1] || ordinalMatch[2] || ordinalMatch[3]);
    if (oneBased - 1 === index) return true;
  }
  if (/^\d+$/.test(ansNorm)) {
    const num = Number(ansNorm);
    if (/^\d+\s*[.、)）\s]/.test(optNorm)) return optNorm.match(/^(\d+)/)?.[1] === String(num);
    if (num === index) return true;
  }
  const strippedOpt = stripOptionLabel(optNorm);
  return Boolean(strippedOpt) && strippedOpt === stripOptionLabel(ansNorm);
}

function el<Tag extends keyof HTMLElementTagNameMap>(doc: Document, tag: Tag, className: string, text?: unknown) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = String(text);
  return node;
}

function buildSkeleton(doc: Document, label: string) {
  const box = el(doc, 'div', 'reading-block-skeleton');
  box.dataset.readingDecoration = 'true';
  box.append(el(doc, 'span', 'reading-block-skeleton-dot'), el(doc, 'span', '', label));
  return box;
}

function buildStepsElement(doc: Document, spec: NonNullable<ReturnType<typeof parseStepsSpec>>) {
  const figure = el(doc, 'figure', 'reading-steps-card');
  figure.dataset.readingDecoration = 'true';
  figure.setAttribute('aria-label', spec.title || '步骤拆解');

  if (spec.title || spec.subtitle) {
    const header = el(doc, 'div', 'reading-card-header');
    const titles = el(doc, 'div', 'reading-card-titles');
    if (spec.title) titles.append(el(doc, 'div', 'reading-card-title', spec.title));
    if (spec.subtitle) titles.append(el(doc, 'div', 'reading-card-subtitle', spec.subtitle));
    header.append(titles);
    figure.append(header);
  }

  const track = el(doc, 'div', 'reading-steps-track');
  spec.steps.forEach((step, idx) => {
    const col = el(doc, 'div', 'reading-step-col');
    const box = el(doc, 'div', `reading-step-box tone-${step.tone}`);
    box.append(
      el(doc, 'span', 'reading-step-badge', step.badge),
      el(doc, 'strong', 'reading-step-title', step.title),
    );
    if (step.summary) box.append(el(doc, 'p', 'reading-step-summary', step.summary));
    col.append(box);
    if (step.meta) col.append(el(doc, 'div', 'reading-step-meta', step.meta));
    track.append(col);

    if (idx < spec.steps.length - 1) {
      const arrow = el(doc, 'span', 'reading-step-arrow');
      arrow.setAttribute('aria-hidden', 'true');
      arrow.innerHTML = icon('arrow-right');
      track.append(arrow);
    }
  });
  figure.append(track);
  return figure;
}

function buildQuizElement(doc: Document, spec: NonNullable<ReturnType<typeof parseQuizSpec>>, { exportMode = false } = {}) {
  const card = el(doc, 'section', 'reading-interactive-card reading-quiz-card');
  card.dataset.readingDecoration = 'true';
  card.setAttribute('aria-label', spec.title);

  const head = el(doc, 'div', 'reading-card-header');
  const headLeft = el(doc, 'div', 'reading-card-label');
  headLeft.innerHTML = icon('sparkles');
  headLeft.append(el(doc, 'span', '', spec.title));
  head.append(headLeft);
  card.append(head);

  const body = el(doc, 'div', 'reading-quiz-body');
  body.append(el(doc, 'p', 'reading-quiz-question', spec.question));
  if (spec.hint) body.append(el(doc, 'p', 'reading-quiz-hint', `提示：${spec.hint}`));

  if (spec.options.length >= 2) {
    const list = el(doc, 'div', 'reading-quiz-options');
    spec.options.forEach((optionText, idx) => {
      const btn = el(doc, 'button', 'reading-quiz-option', optionText);
      btn.type = 'button';
      btn.dataset.quizOption = String(idx);
      const matched = spec.correctIndex >= 0
        ? idx === spec.correctIndex
        : optionMatchesAnswer(optionText, idx, spec.answer, spec.options);
      btn.dataset.quizCorrect = matched ? 'true' : 'false';
      btn.setAttribute('aria-pressed', 'false');
      list.append(btn);
    });
    body.append(list);
    const feedback = el(doc, 'p', 'reading-quiz-feedback', '');
    feedback.hidden = true;
    body.append(feedback);
  }

  const reveal = el(doc, 'details', 'reading-reveal');
  if (exportMode) reveal.setAttribute('open', '');
  const summary = el(doc, 'summary', 'reading-reveal-summary', '查看参考答案与解析');
  const revealBody = el(doc, 'div', 'reading-reveal-body');
  revealBody.append(el(doc, 'p', 'reading-reveal-answer', `参考答案：${spec.answer}`));
  if (spec.explanation) revealBody.append(el(doc, 'p', 'reading-reveal-explanation', spec.explanation));
  reveal.append(summary, revealBody);
  body.append(reveal);
  card.append(body);
  return card;
}

function buildExampleElement(doc: Document, spec: NonNullable<ReturnType<typeof parseExampleSpec>>, { exportMode = false } = {}) {
  const details = el(doc, 'details', 'reading-example-card');
  details.dataset.readingDecoration = 'true';
  if (exportMode) details.setAttribute('open', '');

  const summary = el(doc, 'summary', 'reading-example-summary');
  const head = el(doc, 'span', 'reading-example-head');
  head.innerHTML = icon('compass');
  head.append(el(doc, 'strong', '', spec.title));
  const sub = el(doc, 'span', 'reading-example-sub', spec.summary);
  const chevron = el(doc, 'span', 'reading-example-chevron');
  chevron.setAttribute('aria-hidden', 'true');
  chevron.innerHTML = icon('chevron-down');
  summary.append(head, sub, chevron);

  const body = el(doc, 'div', 'reading-example-body');
  for (const para of spec.body.split(/\n{2,}/).map(s => s.trim()).filter(Boolean)) {
    body.append(el(doc, 'p', '', para));
  }
  if (spec.takeaway) {
    body.append(el(doc, 'div', 'reading-example-takeaway', `直观收获：${spec.takeaway}`));
  }

  details.append(summary, body);
  return details;
}

function stripLeadingAlertToken(firstParagraph: Element) {
  const firstChild = firstParagraph?.firstChild;
  if (!firstChild || firstChild.nodeType !== 3) return;
  const cleaned = String(firstChild.nodeValue || '').replace(/^\s*\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*\r?\n?/i, '');
  if (cleaned) {
    firstChild.nodeValue = cleaned;
    return;
  }
  (firstChild as Text).remove();
  while ((firstParagraph.firstChild as Element | null)?.tagName === 'BR') (firstParagraph.firstChild as Element).remove();
  if (!firstParagraph.childNodes.length && !(firstParagraph.textContent || '').trim()) {
    firstParagraph.remove();
  }
}

/**
 * Decorate global reading enhancements (`steps`, `quiz`, `example` fenced blocks
 * and semantic callouts) after Markdown/DOMPurify sanitization.
 */
export function enhanceReadingBlocks(root: Element | DocumentFragment | null, { streaming = false, exportMode = false } = {}) {
  if (!root?.querySelectorAll) return;
  const doc = root.ownerDocument || globalThis.document;

  for (const code of [...root.querySelectorAll<HTMLElement>('pre > code')]) {
    const cls = code.className || '';
    const langMatch = cls.match(/\blanguage-(steps|quiz|example)\b/i);
    if (!langMatch) continue;
    const kind = langMatch[1]!.toLowerCase();
    const pre = code.parentElement;
    if (!pre || pre.parentNode === null) continue;
    const raw = code.textContent || '';

    let spec: ReturnType<typeof parseStepsSpec> | ReturnType<typeof parseQuizSpec> | ReturnType<typeof parseExampleSpec> = null;
    let built: HTMLElement | null = null;
    if (kind === 'steps') {
      spec = parseStepsSpec(raw);
      if (spec) built = buildStepsElement(doc, spec);
      else if (streaming) built = buildSkeleton(doc, '正在整理步骤卡片…');
    } else if (kind === 'quiz') {
      spec = parseQuizSpec(raw);
      if (spec) built = buildQuizElement(doc, spec, { exportMode });
      else if (streaming) built = buildSkeleton(doc, '正在生成思考小测…');
    } else if (kind === 'example') {
      spec = parseExampleSpec(raw);
      if (spec) built = buildExampleElement(doc, spec, { exportMode });
      else if (streaming) built = buildSkeleton(doc, '正在整理实例卡片…');
    }
    if (built) pre.replaceWith(built);
  }

  for (const quote of [...root.querySelectorAll('blockquote')]) {
    if (quote.classList?.contains('fund-callout') || quote.classList?.contains('reading-callout')) continue;
    const singleP = singleParagraphOf(quote);
    if (singleP) {
      const { prev, next } = elementSiblings(quote);
      const prevTarget = isCodeBlockTarget(prev) && !prev.classList?.contains('has-code-source') ? prev : null;
      const nextTarget = !prevTarget && isCodeBlockTarget(next) && !next.classList?.contains('has-code-source') ? next : null;
      const target = prevTarget || nextTarget;
      if (isCodeSourceCaptionText(singleP.textContent || '', { adjacentToCode: Boolean(target) })) {
        const caption = el(doc, 'div', 'reading-code-source');
        caption.append(...[...singleP.childNodes]);
        if (target) {
          target.classList?.add('has-code-source');
          if (target.classList?.contains('message-code-block')) {
            target.querySelector?.('pre')?.classList?.add('has-code-source');
            quote.remove();
            target.append(caption);
          } else if (target === prevTarget) {
            quote.replaceWith(caption);
          } else {
            quote.remove();
            insertAfter(nextTarget, caption);
          }
        } else {
          quote.replaceWith(caption);
        }
        continue;
      }
    }
    const firstP = quote.querySelector('p');
    if (!firstP) continue;
    const matched = classifyCallout(firstP.textContent || '');
    if (!matched) continue;

    quote.classList.add('reading-callout', `tone-${matched.tone}`);
    if (matched.kind === 'alert') stripLeadingAlertToken(firstP);

    const head = el(doc, 'div', 'reading-callout-head');
    head.dataset.readingDecoration = 'true';
    head.innerHTML = `${icon(matched.icon)}<span>${matched.label}</span>`;
    quote.insertBefore(head, quote.firstChild);
  }

  if (exportMode) {
    for (const details of root.querySelectorAll('details.md-details')) {
      details.setAttribute('open', '');
    }
  }
}

const boundReadingContainers = new WeakSet<EventTarget>();

/** Bind interactive option selection on `.reading-quiz-card` widgets (idempotent). */
export function bindReadingInteractions(container: HTMLElement | null) {
  if (!container?.addEventListener || boundReadingContainers.has(container)) return;
  boundReadingContainers.add(container);

  container.addEventListener('click', handleQuizOptionClick);
}
