interface PromptInput { prompt?: unknown; description?: unknown; text?: unknown; hint?: unknown; note?: unknown; reason?: unknown }
interface PromptSpec { prompt: string; hint: string }

import { escapeHtml } from '../../core/dom.ts';
import { icon } from '../../icons.ts';
import { IMAGE_DRAFT_PREFIX } from '../../../utils/image-generation-command.ts';

const MAX_PROMPT_CHARS = 1200;
const MAX_HINT_CHARS = 120;

function stripPromptWrapper(value: unknown): string {
  let text = String(value || '')
    .replace(/\r\n/g, '\n')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.startsWith(IMAGE_DRAFT_PREFIX.trimEnd())) {
    text = text.slice(IMAGE_DRAFT_PREFIX.trimEnd().length).replace(/^[:：\s]+/, '').trim();
  }
  if ((text.startsWith('“') && text.endsWith('”')) || (text.startsWith('"') && text.endsWith('"'))) {
    text = text.slice(1, -1).trim();
  }
  if (text.length > MAX_PROMPT_CHARS) {
    text = text.slice(0, MAX_PROMPT_CHARS).trimEnd();
  }
  return text;
}

function clampHint(value: unknown): string {
  const text = String(value || '').replace(/\r\n/g, '\n').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  return text.length > MAX_HINT_CHARS ? `${text.slice(0, MAX_HINT_CHARS - 1)}…` : text;
}

function tryParseJson(rawText: unknown): PromptInput | null {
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

/**
 * Parse a model-emitted `image-prompt` fenced block into `{ prompt, hint }`.
 * Returns null if the fence is empty, malformed JSON, or lacks a usable prompt.
 */
export function parseImagePromptSpec(rawText: unknown): PromptSpec | null {
  const raw = String(rawText || '').trim();
  if (!raw) return null;
  const parsed = tryParseJson(raw);
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const candidate = parsed.prompt ?? parsed.description ?? parsed.text;
    if (typeof candidate !== 'string' && typeof candidate !== 'number') return null;
    const prompt = stripPromptWrapper(candidate);
    if (prompt.length < 4) return null;
    const hint = clampHint(parsed.hint ?? parsed.note ?? parsed.reason);
    return { prompt, hint };
  }
  if (raw.startsWith('{') || raw.startsWith('[')) return null;
  const plain = stripPromptWrapper(raw);
  if (plain.length < 4) return null;
  return { prompt: plain, hint: '' };
}

/**
 * Render the interactive handoff card when the model decides bitmap generation
 * is appropriate and supplies a tailored image prompt.
 */
export function imageHandoffMarkup({ prompt, hint = '', hasImageModel = false }: { prompt?: string; hint?: string; hasImageModel?: boolean } = {}): string {
  const cleanPrompt = stripPromptWrapper(prompt);
  if (!cleanPrompt) return '';
  const text = hint || (hasImageModel
    ? '如需使用生图模型直接生成图片，可切换至「生成图片」指令'
    : '如需使用生图模型生成图片，请先在设置中配置生图模型，再切换至「生成图片」指令');
  return `<div class="image-command-handoff" data-image-handoff-decoration="true" data-image-prompt="${escapeHtml(cleanPrompt)}" role="note">
    <span class="image-handoff-text">${icon('sparkles')}<span>${escapeHtml(text)}</span></span>
    <button class="image-handoff-btn" type="button" data-action="handoff-image-command" title="定位到输入框，自动选中「生成图片」指令并填入提示词">${icon('sparkles')}<span>切换生图并填入提示词</span></button>
  </div>`;
}

function buildHandoffElement(doc: Document, markup: string): Element {
  const tpl = doc.createElement('template');
  if (tpl && 'content' in tpl) {
    tpl.innerHTML = markup;
    if (tpl.content?.firstElementChild) return tpl.content.firstElementChild;
  }
  // Fallback for lightweight DOM mocks in Node tests where <template> does not parse HTML.
  const promptMatch = markup.match(/data-image-prompt="([^"]*)"/);
  const textMatch = markup.match(/class="image-handoff-text"[^>]*>[\s\S]*?<span>([\s\S]*?)<\/span><\/span>/);
  const decode = (s: unknown) => String(s || '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
  const box = doc.createElement('div');
  box.className = 'image-command-handoff';
  box.dataset.imageHandoffDecoration = 'true';
  box.dataset.imagePrompt = decode(promptMatch?.[1] || '');
  box.setAttribute('role', 'note');
  const span = doc.createElement('span');
  span.className = 'image-handoff-text';
  const label = doc.createElement('span');
  label.textContent = decode(textMatch?.[1] || '');
  span.append(label);
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.className = 'image-handoff-btn';
  btn.dataset.action = 'handoff-image-command';
  btn.textContent = '切换生图并填入提示词';
  box.append(span, btn);
  return box;
}

function buildStreamingSkeleton(doc: Document): HTMLDivElement {
  const box = doc.createElement('div');
  box.className = 'image-handoff-skeleton';
  box.dataset.imageHandoffDecoration = 'true';
  box.setAttribute('role', 'status');
  const dot = doc.createElement('span');
  dot.className = 'image-handoff-skeleton-dot';
  const label = doc.createElement('span');
  label.textContent = '正在准备生图提示词…';
  box.append(dot, label);
  return box;
}

/**
 * Transform model-emitted `<pre><code class="language-image-prompt">` blocks
 * into interactive composer handoff cards (or streaming placeholders / stripped in exports).
 */
export function decorateImageHandoffBlocks(fragment: (DocumentFragment | Element) | null | undefined, { streaming = false, exportMode = false, hasImageModel = false } = {}) {
  if (!fragment?.querySelectorAll) return;
  const doc = fragment.ownerDocument || globalThis.document;
  for (const code of [...fragment.querySelectorAll('pre > code')]) {
    const cls = code.className || '';
    if (!/\blanguage-image-prompt\b/i.test(cls)) continue;
    const pre = code.parentElement;
    if (!pre || pre.closest?.('.mermaid-vis-source, .unk-chart-source, .svg-vis-source')) continue;

    if (exportMode) {
      pre.remove();
      continue;
    }
    if (streaming) {
      pre.replaceWith(buildStreamingSkeleton(doc));
      continue;
    }
    const spec = parseImagePromptSpec(code.textContent || '');
    if (!spec) {
      pre.remove();
      continue;
    }
    const markup = imageHandoffMarkup({ ...spec, hasImageModel });
    const node = markup ? buildHandoffElement(doc, markup) : null;
    if (node) pre.replaceWith(node);
    else pre.remove();
  }
}
