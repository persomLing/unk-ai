interface MermaidActions {
  writeText?: (text: string) => unknown;
  notify?: (message: string, level: 'error') => void;
}

interface MermaidDecorationOptions {
  streaming?: boolean;
  exportMode?: boolean | 'html';
  runtimeLoader?: MermaidRuntimeLoader;
}

import DOMPurify from 'dompurify';
import { awaitWithTimeout } from '../../../utils/abortable.ts';
import { icon } from '../../icons.ts';
import { showCopied } from './copy-feedback.ts';
import { decorateCodeBlocks } from './code-blocks.ts';
import { createMermaidRuntimeLoader } from './mermaid-runtime-loader.ts';

import type { MermaidRuntime, MermaidRuntimeLoader } from './mermaid-runtime-loader.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';
const MAX_MERMAID_CHARS = 24_000;
const MERMAID_FONT = '"Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';
const defaultRuntimeLoader = createMermaidRuntimeLoader(() => import('beautiful-mermaid'));
const MERMAID_RENDER_TIMEOUT_MS = 15_000;

const LIVE_THEME = Object.freeze({
  bg: 'var(--mermaid-bg, var(--surface))',
  fg: 'var(--ink)',
  line: 'var(--ink-secondary)',
  accent: 'var(--teal)',
  muted: 'var(--mermaid-muted)',
  surface: 'var(--surface-alt)',
  border: 'var(--line-strong)',
  transparent: true,
  font: MERMAID_FONT,
  padding: 28,
  nodeSpacing: 22,
  layerSpacing: 36,
});

const EXPORT_THEME = Object.freeze({
  bg: '#ffffff',
  fg: '#24332c',
  line: '#4d6155',
  accent: '#20685d',
  muted: '#69766e',
  surface: '#f3f6f3',
  border: '#c7d3ca',
  transparent: false,
  font: MERMAID_FONT,
  padding: 28,
  nodeSpacing: 22,
  layerSpacing: 36,
});

const MERMAID_SANITIZE_CONFIG = Object.freeze({
  USE_PROFILES: { svg: true, svgFilters: true },
  ADD_TAGS: ['style'],
  FORBID_TAGS: ['script', 'foreignObject', 'iframe', 'object', 'embed'],
  FORBID_ATTR: ['onload', 'onerror', 'onclick', 'onmouseover', 'onfocus', 'onblur'],
});

let diagramSeq = 0;
let pendingMermaidSeq = 0;

/**
 * Infer a human-readable Chinese label from the Mermaid diagram header.
 */
export function inferMermaidKind(source: unknown) {
  const lines = String(source || '').split(/\r?\n/);
  let inDirective = false;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (inDirective) {
      if (line.includes('}%%')) inDirective = false;
      continue;
    }
    if (line.startsWith('%%{')) {
      if (!line.includes('}%%')) inDirective = true;
      continue;
    }
    if (line.startsWith('%%')) continue;
    if (/^(?:flowchart|graph)\b/i.test(line)) return '流程图';
    if (/^sequenceDiagram\b/i.test(line)) return '时序图';
    if (/^stateDiagram(?:-v2)?\b/i.test(line)) return '状态图';
    if (/^classDiagram\b/i.test(line)) return '类图';
    if (/^erDiagram\b/i.test(line)) return 'ER 图';
    if (/^xychart(?:-beta)?\b/i.test(line)) return 'XY 图';
    if (/^timeline\b/i.test(line)) return '时间线';
    return 'Mermaid 图表';
  }
  return 'Mermaid 图表';
}

function scopeSvgIds(svgText: string, prefix: string) {
  const ids = new Set<string>();
  svgText.replace(/\bid="([a-zA-Z_][\w:-]*)"/g, (_m, id) => {
    ids.add(id);
    return _m;
  });
  if (!ids.size) return svgText;
  let scoped = svgText;
  for (const id of ids) {
    const nextId = `${prefix}-${id}`;
    const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    scoped = scoped
      .replace(new RegExp(`\\bid="${escaped}"`, 'g'), `id="${nextId}"`)
      .replace(new RegExp(`url\\(#${escaped}\\)`, 'g'), `url(#${nextId})`)
      .replace(new RegExp(`href="#${escaped}"`, 'g'), `href="#${nextId}"`);
  }
  return scoped;
}

function fallbackSanitizeSvg(raw: unknown) {
  return String(raw || '')
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject\b[\s\S]*?<\/foreignObject>/gi, '')
    // Preserve the legacy octal escape as an explicit U+0001 match.
    .replace(/<(?:iframe|object|embed)\b[\s\S]*?<\/\x01>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript:/gi, '');
}

function sanitizeMermaidSvg(rawSvg: string, { diagramId }: { diagramId: number }) {
  const scope = `mmd-${diagramId}`;
  const root = `svg[data-mermaid-scope="${scope}"]`;
  const scoped = scopeSvgIds(String(rawSvg || ''), scope)
    .replace(/<svg\b/i, `<svg data-mermaid-scope="${scope}"`)
    .replace(/<style>([\s\S]*?)<\/style>/gi, (_tag, css: string) => {
      // The renderer emits flat rules; an inline SVG style element otherwise applies to the entire document.
      const rules = css.replace(/@import\s+url\([^)]*\)\s*;?|\/\*[\s\S]*?\*\//gi, '');
      const local = [...rules.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selectors, value]) => {
        const list = selectors!.trim().split(/\s*,\s*/).map(selector =>
          selector === 'svg' ? root : `${root} ${selector}`);
        return `${list.join(', ')} {${value}}`;
      });
      return `<style>\n${local.join('\n')}\n</style>`;
    });
  const clean = DOMPurify?.isSupported
    ? DOMPurify.sanitize(scoped, MERMAID_SANITIZE_CONFIG)
    : fallbackSanitizeSvg(scoped);
  if (!/<svg\b/i.test(clean)) return '';
  return clean;
}

function decodeXmlEntities(text: unknown) {
  return String(text || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/**
 * Fallback lightweight XML->SVG DOM parser for non-HTML mock DOMs in Node unit tests.
 */
function buildSvgElementFallback(doc: Document, svgMarkup: string) {
  const tokenRe = /<!--[\s\S]*?-->|<\/([a-zA-Z_][\w:-]*)\s*>|<([a-zA-Z_][\w:-]*)((?:\s+[a-zA-Z_:][\w:.-]*\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  const root = doc.createDocumentFragment();
  const stack: Array<DocumentFragment | Element> = [root];
  const attrRe = /([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match;
  while ((match = tokenRe.exec(svgMarkup)) !== null) {
    if (match[1]) {
      if (stack.length > 1) stack.pop();
    } else if (match[2]) {
      const tag = match[2];
      const el = doc.createElementNS(SVG_NS, tag);
      const attrStr = match[3] || '';
      attrRe.lastIndex = 0;
      let am;
      while ((am = attrRe.exec(attrStr)) !== null) {
        el.setAttribute(am[1]!, decodeXmlEntities(am[2] ?? am[3] ?? ''));
      }
      stack[stack.length - 1]!.append(el);
      if (!match[4]) stack.push(el);
    } else if (match[5]) {
      const text = decodeXmlEntities(match[5]);
      const parent = stack[stack.length - 1];
      if (parent && parent !== root) {
        parent.append(doc.createTextNode(text));
      }
    }
  }
  return root.firstElementChild || null;
}

function parseSvgToNode(doc: Document, svgMarkup: string) {
  if (doc.defaultView?.DOMParser) {
    try {
      const parsed = new doc.defaultView.DOMParser().parseFromString(svgMarkup, 'image/svg+xml');
      const svg = parsed?.documentElement;
      if (svg && svg.nodeName.toLowerCase() === 'svg' && !parsed.querySelector('parsererror')) {
        return typeof doc.importNode === 'function' ? doc.importNode(svg, true) : svg;
      }
    } catch {
      // Fall through to template/fallback parser.
    }
  }
  const tpl = doc.createElement('template');
  if (tpl && 'content' in tpl) {
    tpl.innerHTML = svgMarkup;
    const svg = tpl.content?.firstElementChild;
    if (svg && svg.tagName?.toLowerCase() === 'svg') return svg;
  }
  return buildSvgElementFallback(doc, svgMarkup);
}

function escapeXml(value: unknown) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function cleanTimelineText(value: unknown) {
  return String(value ?? '')
    .replace(/<br\s*\/?>/gi, '\n')
    .split('\n')
    .map(part => part.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

const timelineWords = new Intl.Segmenter('zh', { granularity: 'word' });
const timelineGraphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const noTimelineLineStart = /^[，。、；：！？％…）】》〉」』〕”’.,:;!?%\])}]/u;
const noTimelineLineEnd = /[（【《〈「『〔“‘([{]$/u;

function wrapTimelineText(text: string, maxWidth: number, measure: (text: string) => number) {
  const lines: string[] = [];
  for (const raw of text.split('\n')) {
    const paragraph = raw.trim();
    if (!paragraph) continue;
    const glyphs = [...timelineGraphemes.segment(paragraph)];
    const wordStarts = new Set(Array.from(timelineWords.segment(paragraph), word => word.index));
    const offset = (index: number) => glyphs[index]?.index ?? paragraph.length;
    for (let start = 0; start < glyphs.length;) {
      const safe: number[] = [];
      const preferred: number[] = [];
      let end = start + 1;
      for (; end <= glyphs.length; end++) {
        const line = paragraph.slice(offset(start), offset(end)).trimEnd();
        if (measure(line) > maxWidth) break;
        if (end === glyphs.length || (!noTimelineLineEnd.test(line)
          && !noTimelineLineStart.test(paragraph.slice(offset(end)).trimStart()))) {
          safe.push(end);
          if (end === glyphs.length || wordStarts.has(offset(end))) preferred.push(end);
        }
      }
      let cut = preferred.at(-1) ?? safe.at(-1) ?? Math.max(start + 1, end - 1);
      // Give a very short final fragment company, without changing the preceding lines.
      if (glyphs.length - cut <= 2 && cut < glyphs.length && cut - start >= 8) {
        cut = preferred.findLast(index => index <= cut - 3 && index >= start + 4)
          ?? safe.findLast(index => index <= cut - 3 && index >= start + 4) ?? cut;
      }
      lines.push(paragraph.slice(offset(start), offset(cut)).trim());
      start = cut;
      while (glyphs[start] && /^\s$/u.test(glyphs[start]!.segment)) start++;
    }
  }
  return lines.length ? lines : [''];
}

function splitTimelineParts(line: string) {
  const spaced = line.split(/\s+[:：]\s*/);
  if (spaced.length >= 2) {
    return { period: spaced[0], events: spaced.slice(1) };
  }
  const idx = line.search(/[:：]/);
  if (idx > 0) {
    return { period: line.slice(0, idx), events: [line.slice(idx + 1)] };
  }
  return null;
}

export function parseMermaidTimeline(source: unknown) {
  const rawLines = String(source || '').split(/\r?\n/);
  const activeLines = [];
  let inDirective = false;
  for (const rawLine of rawLines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (inDirective) {
      if (line.includes('}%%')) inDirective = false;
      continue;
    }
    if (line.startsWith('%%{')) {
      if (!line.includes('}%%')) inDirective = true;
      continue;
    }
    if (line.startsWith('%%')) continue;
    activeLines.push(line);
  }
  if (!activeLines.length || !/^timeline\b/i.test(activeLines[0]!)) return null;

  let title = '';
  let currentSection = '';
  const entries = [];
  for (const line of activeLines.slice(1)) {
    const titleMatch = line.match(/^title\b\s*(.*)$/i);
    if (titleMatch) {
      title = cleanTimelineText(titleMatch[1]);
      continue;
    }
    const sectionMatch = line.match(/^section\b\s*(.*)$/i);
    if (sectionMatch) {
      currentSection = cleanTimelineText(sectionMatch[1]);
      continue;
    }
    const contMatch = line.match(/^[:：]\s*(.+)$/);
    if (contMatch && entries.length) {
      const more = contMatch[1]!.split(/\s+[:：]\s*/).map(cleanTimelineText).filter(Boolean);
      entries[entries.length - 1]!.events.push(...more);
      continue;
    }
    const parsed = splitTimelineParts(line);
    if (!parsed) continue;
    const period = cleanTimelineText(parsed.period);
    const events = parsed.events.map(cleanTimelineText).filter(Boolean);
    if (!period || !events.length) continue;
    entries.push({ section: currentSection, period, events });
  }
  return entries.length ? { title, entries } : null;
}

function renderMermaidTimelineSvg(source: string, theme: typeof LIVE_THEME | typeof EXPORT_THEME, doc?: Document) {
  const parsed = parseMermaidTimeline(source);
  if (!parsed) return null;

  const width = 520;
  const padTop = 18;
  const padBottom = 18;
  const spineX = 24;
  const cardX = 44;
  const cardWidth = 456;
  const cardPadX = 14;
  const cardPadY = 10;
  const textX = cardX + cardPadX;
  const cardTextWidth = cardWidth - cardPadX * 2;
  const bulletInset = 12;
  const periodLineH = 17;
  const eventLineH = 19;
  const nodeFill = theme.transparent ? 'var(--surface)' : theme.bg;
  const bodyParts = [];
  const nodeCenters = [];
  const context = doc?.createElement('canvas').getContext?.('2d');
  const wrap = (text: string, maxWidth: number, size: number, weight = 400) => {
    if (context) context.font = `${weight} ${size}px ${theme.font}`;
    // Canvas metrics can be zero in restricted browser contexts, so retain a deterministic fallback.
    return wrapTimelineText(text, maxWidth - 4, line => {
      const measured = context?.measureText(line).width;
      if (measured && Number.isFinite(measured)) return measured;
      return Array.from(line).reduce((total, char) => total + (char.charCodeAt(0) > 127 ? size : size * .65), 0);
    });
  };
  let y = padTop;

  if (parsed.title) {
    const titleLines = wrap(parsed.title, width - 40, 14, 700);
    for (const tLine of titleLines) {
      bodyParts.push(
        `<text x="20" y="${y + 14}" font-family="${escapeXml(theme.font)}" font-size="14" font-weight="700" fill="${escapeXml(theme.fg)}">${escapeXml(tLine)}</text>`,
      );
      y += 20;
    }
    y += 8;
  }

  let lastSection = '';
  for (const entry of parsed.entries) {
    if (entry.section && entry.section !== lastSection) {
      lastSection = entry.section;
      for (const line of wrap(entry.section, cardWidth, 11.5, 650)) {
        bodyParts.push(
          `<text x="${cardX}" y="${y + 13}" font-family="${escapeXml(theme.font)}" font-size="11.5" font-weight="650" fill="${escapeXml(theme.accent)}">${escapeXml(line)}</text>`,
        );
        y += 17;
      }
      y += 7;
    }

    const periodLines = wrap(entry.period, cardTextWidth, 12, 700);
    const indent = entry.events.length > 1 ? bulletInset : 0;
    const eventLines = entry.events.flatMap(event => wrap(event, cardTextWidth - indent, 12.5)
      .map((text, index) => ({ text, bullet: indent > 0 && index === 0 })));

    const cardHeight = cardPadY * 2 + periodLines.length * periodLineH + 4 + eventLines.length * eventLineH;
    const nodeY = y + Math.min(20, cardHeight / 2);
    nodeCenters.push(nodeY);

    bodyParts.push(
      `<rect x="${cardX}" y="${y}" width="${cardWidth}" height="${cardHeight}" rx="8" fill="${escapeXml(theme.surface)}" stroke="${escapeXml(theme.border)}" stroke-width="1" />`,
    );

    let textY = y + cardPadY + 12;
    for (const pLine of periodLines) {
      bodyParts.push(
        `<text x="${textX}" y="${textY}" font-family="${escapeXml(theme.font)}" font-size="12" font-weight="700" fill="${escapeXml(theme.accent)}">${escapeXml(pLine)}</text>`,
      );
      textY += periodLineH;
    }
    textY += 4;
    for (const { text, bullet } of eventLines) {
      if (bullet) bodyParts.push(`<circle cx="${textX + 2}" cy="${textY - 4}" r="1.5" fill="${escapeXml(theme.fg)}" />`);
      bodyParts.push(
        `<text x="${textX + indent}" y="${textY}" font-family="${escapeXml(theme.font)}" font-size="12.5" fill="${escapeXml(theme.fg)}">${escapeXml(text)}</text>`,
      );
      textY += eventLineH;
    }

    y += cardHeight + 12;
  }

  const height = Math.max(80, y - 12 + padBottom);
  const bgRect = theme.transparent
    ? ''
    : `<rect x="0" y="0" width="${width}" height="${height}" fill="${escapeXml(theme.bg)}" />`;
  const spine = nodeCenters.length > 1
    ? `<line x1="${spineX}" y1="${nodeCenters[0]}" x2="${spineX}" y2="${nodeCenters[nodeCenters.length - 1]}" stroke="${escapeXml(theme.border)}" stroke-width="2" stroke-linecap="round" />`
    : '';
  const dots = nodeCenters.map(cy =>
    `<circle cx="${spineX}" cy="${cy}" r="5.5" fill="${escapeXml(theme.accent)}" stroke="${escapeXml(nodeFill)}" stroke-width="2.5" />`,
  ).join('');

  return `<svg xmlns="${SVG_NS}" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">${bgRect}${spine}${bodyParts.join('')}${dots}</svg>`;
}

/**
 * Synchronously render a Mermaid source string into a sanitized SVG string.
 * Returns null if source is empty, oversized, or unsupported/invalid.
 */
export function renderMermaidDiagram(
  source: unknown,
  { exportMode = false, runtime = defaultRuntimeLoader.current(), document = globalThis.document }: Pick<MermaidDecorationOptions, 'exportMode'> & {
    runtime?: MermaidRuntime | null;
    document?: Document;
  } = {},
) {
  const text = String(source || '').trim();
  if (!text || text.length > MAX_MERMAID_CHARS) return null;
  const kind = inferMermaidKind(text);
  const options = exportMode && exportMode !== 'html' ? EXPORT_THEME : LIVE_THEME;
  let rawSvg;
  if (kind === '时间线') {
    rawSvg = renderMermaidTimelineSvg(text, options, document);
  } else {
    if (!runtime) return null;
    try {
      rawSvg = runtime.renderMermaidSVG(text, { ...options, font: 'Segoe UI' });
    } catch {
      return null;
    }
  }
  if (!rawSvg || typeof rawSvg !== 'string') return null;
  const diagramId = ++diagramSeq;
  const svg = sanitizeMermaidSvg(rawSvg, { diagramId });
  if (!svg) return null;
  return { kind, svg };
}

/** All exports wait for the exact blocks discovered by the Markdown renderer. */
export async function finishMermaidExport(paper: Element, signal?: AbortSignal, runtimeLoader = defaultRuntimeLoader): Promise<void> {
  signal?.throwIfAborted();
  const pending = [...paper.querySelectorAll<HTMLElement>('[data-mermaid-export]')];
  if (!pending.length) return;
  const blocks = pending.map(code => {
    const mode = code.dataset.mermaidExport;
    code.removeAttribute('data-mermaid-export');
    return { code, mode };
  });
  let runtime: MermaidRuntime;
  try {
    runtime = await awaitWithTimeout(runtimeLoader.load(), {
      signal, timeoutMs: MERMAID_RENDER_TIMEOUT_MS, message: '加载 Mermaid 图表超时。',
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    return; // Keep the original code blocks when the local module is unavailable.
  }
  signal?.throwIfAborted();
  for (const { code, mode } of blocks) {
    const pre = code.parentElement;
    if (pre) buildMermaidCard(paper.ownerDocument, pre, code.textContent || '', mode === 'html' ? 'html' : true, runtime);
  }
}

function buildStreamingMermaidSkeleton(doc: Document, kind: string) {
  const box = doc.createElement('div');
  box.className = 'mermaid-vis-skeleton';
  box.dataset.mermaidDecoration = 'true';
  box.setAttribute('aria-label', `正在绘制${kind}`);
  const badge = doc.createElement('span');
  badge.className = 'mermaid-vis-skeleton-label';
  badge.textContent = `正在绘制${kind}…`;
  const nodes = doc.createElement('div');
  nodes.className = 'mermaid-vis-skeleton-nodes';
  for (let i = 0; i < 3; i++) nodes.append(doc.createElement('i'));
  box.append(badge, nodes);
  return box;
}

function makeActionButton(doc: Document, { action, iconName, label, title }: { action: string; iconName: string; label: string; title?: string }) {
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.className = 'mermaid-vis-btn';
  btn.dataset.action = action;
  btn.title = title || label;
  btn.setAttribute('aria-label', title || label);
  btn.innerHTML = icon(iconName);
  const text = doc.createElement('span');
  text.textContent = label;
  btn.append(text);
  return btn;
}

function buildMermaidCard(doc: Document, pre: Element, renderSource: string, exportMode: boolean | 'html', runtime: MermaidRuntime | null) {
  const rendered = renderMermaidDiagram(renderSource, { exportMode, runtime, document: doc });
  if (!rendered) return null;

  const svgNode = parseSvgToNode(doc, rendered.svg);
  if (!svgNode) return null;
  svgNode.classList.add('mermaid-vis-svg');
  if (exportMode) {
    svgNode.removeAttribute('width');
    svgNode.removeAttribute('height');
  }

  const figure = doc.createElement('figure');
  figure.className = 'mermaid-vis-card';
  figure.dataset.mermaidDecoration = 'true';
  figure.dataset.mermaidKind = rendered.kind;

  const header = doc.createElement('div');
  header.className = 'mermaid-vis-header';

  const badge = doc.createElement('span');
  badge.className = 'mermaid-vis-badge';
  badge.textContent = rendered.kind;

  const actions = doc.createElement('div');
  actions.className = 'mermaid-vis-actions';

  const toggleBtn = makeActionButton(doc, {
    action: 'toggle-mermaid-source',
    iconName: 'article',
    label: '源码',
    title: '切换源码与图表视图',
  });
  toggleBtn.setAttribute('aria-pressed', 'false');

  const copyBtn = makeActionButton(doc, {
    action: 'copy-mermaid-source',
    iconName: 'copy',
    label: '复制',
    title: '复制 Mermaid 源码',
  });

  const expandBtn = makeActionButton(doc, {
    action: 'expand-mermaid',
    iconName: 'maximize',
    label: '放大',
    title: '放大查看图表',
  });

  actions.append(toggleBtn, copyBtn, expandBtn);
  header.append(badge, actions);

  const stage = doc.createElement('div');
  stage.className = 'mermaid-vis-stage';
  stage.append(svgNode);

  const sourceBox = doc.createElement('div');
  sourceBox.className = 'mermaid-vis-source';
  sourceBox.hidden = true;
  figure.append(header, stage, sourceBox);
  if (pre.parentNode) pre.replaceWith(figure);
  sourceBox.append(pre);
  return figure;
}

function restoreMermaidSource(placeholder: HTMLElement, pre: Element): void {
  if (!placeholder.parentNode) return;
  const fallback = placeholder.ownerDocument.createElement('div');
  fallback.append(pre);
  decorateCodeBlocks(fallback);
  placeholder.replaceWith(fallback.firstElementChild || pre);
}

/**
 * Transform `<pre><code class="language-mermaid">` fences in a rendered Markdown fragment
 * into Paper & Ink SVG diagram cards (or streaming placeholders while generating).
 */
export function decorateMermaidBlocks(fragment: Element | DocumentFragment | null, {
  streaming = false,
  exportMode = false,
  runtimeLoader = defaultRuntimeLoader,
}: MermaidDecorationOptions = {}) {
  if (!fragment?.querySelectorAll) return;
  const doc = fragment.ownerDocument || globalThis.document;
  for (const code of [...fragment.querySelectorAll<HTMLElement>('pre > code')]) {
    const cls = code.className || '';
    const isMermaid = /\blanguage-mermaid\b/i.test(cls);
    const isTimeline = /\blanguage-timeline\b/i.test(cls);
    if (!isMermaid && !isTimeline) continue;
    const pre = code.parentElement;
    if (!pre || pre.closest?.('.mermaid-vis-source')) continue;
    const raw = code.textContent || '';
    if (!raw.trim()) continue;

    let renderSource = raw;
    if (isTimeline && !/^\s*(?:%%[^\n]*\n\s*)*timeline\b/i.test(raw)) {
      const candidate = `timeline\n${raw}`;
      if (!parseMermaidTimeline(candidate)) continue;
      renderSource = candidate;
    }

    if (streaming) {
      pre.replaceWith(buildStreamingMermaidSkeleton(doc, inferMermaidKind(renderSource)));
      continue;
    }

    if (renderSource.trim().length > MAX_MERMAID_CHARS) continue;
    const runtime = runtimeLoader.current();
    if (runtime || inferMermaidKind(renderSource) === '时间线') {
      buildMermaidCard(doc, pre, renderSource, exportMode, runtime);
      continue;
    }

    if (exportMode) {
      code.dataset.mermaidExport = String(exportMode);
      continue;
    }

    const placeholder = buildStreamingMermaidSkeleton(doc, inferMermaidKind(renderSource));
    placeholder.dataset.mermaidPending = String(++pendingMermaidSeq);
    pre.replaceWith(placeholder);
    void awaitWithTimeout(runtimeLoader.load(), {
      timeoutMs: MERMAID_RENDER_TIMEOUT_MS,
      message: '加载 Mermaid 图表超时。',
    }).then(
      loaded => {
        if (!placeholder.parentNode) return;
        const figure = buildMermaidCard(doc, pre, renderSource, exportMode, loaded);
        if (figure) placeholder.replaceWith(figure);
        else restoreMermaidSource(placeholder, pre);
      },
    ).catch(() => {
      restoreMermaidSource(placeholder, pre);
    });
  }
}

let activeMermaidDialog: HTMLDialogElement | null = null;

function openMermaidPreview(triggerButton: HTMLButtonElement, { writeText, notify }: MermaidActions = {}) {
  const card = triggerButton?.closest?.<HTMLElement>('.mermaid-vis-card');
  const sourceSvg = card?.querySelector('.mermaid-vis-stage svg');
  if (!card || !sourceSvg) return null;

  const doc = triggerButton.ownerDocument || globalThis.document;
  if (activeMermaidDialog?.isConnected) {
    activeMermaidDialog.close?.();
    activeMermaidDialog.remove();
    activeMermaidDialog = null;
  }

  const kind = card.dataset.mermaidKind || 'Mermaid 图表';
  const sourceText = card.querySelector('.mermaid-vis-source code')?.textContent || '';

  const dialog = doc.createElement('dialog');
  dialog.className = 'mermaid-preview-dialog';
  dialog.setAttribute('aria-label', `${kind}放大视图`);

  const shell = doc.createElement('div');
  shell.className = 'mermaid-preview-shell';

  const header = doc.createElement('header');
  header.className = 'mermaid-preview-header';

  const titleGroup = doc.createElement('div');
  titleGroup.className = 'mermaid-preview-title';
  const strong = doc.createElement('strong');
  strong.textContent = kind;
  const zoomLabel = doc.createElement('span');
  zoomLabel.textContent = '100%';
  titleGroup.append(strong, zoomLabel);

  const actions = doc.createElement('div');
  actions.className = 'mermaid-preview-actions';

  let zoom = 1;
  const canvas = doc.createElement('div');
  canvas.className = 'mermaid-preview-canvas';
  const clonedSvg = sourceSvg.cloneNode(true) as SVGSVGElement;
  const vb = (clonedSvg.getAttribute('viewBox') || '').trim().split(/\s+/).map(Number);
  const naturalWidth = Number.isFinite(vb[2]) && vb[2]! > 0 ? vb[2]! : 560;
  const applyZoom = (next: number) => {
    zoom = Math.max(0.5, Math.min(2.5, Number(next.toFixed(2))));
    zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
    clonedSvg.style.width = `${Math.round(naturalWidth * zoom)}px`;
    clonedSvg.style.maxWidth = 'none';
  };

  const zoomOutBtn = doc.createElement('button');
  zoomOutBtn.type = 'button';
  zoomOutBtn.className = 'mermaid-preview-btn';
  zoomOutBtn.textContent = '−';
  zoomOutBtn.title = '缩小';
  zoomOutBtn.addEventListener('click', () => applyZoom(zoom - 0.25));

  const zoomResetBtn = doc.createElement('button');
  zoomResetBtn.type = 'button';
  zoomResetBtn.className = 'mermaid-preview-btn';
  zoomResetBtn.textContent = '1:1';
  zoomResetBtn.title = '重置缩放';
  zoomResetBtn.addEventListener('click', () => applyZoom(1));

  const zoomInBtn = doc.createElement('button');
  zoomInBtn.type = 'button';
  zoomInBtn.className = 'mermaid-preview-btn';
  zoomInBtn.textContent = '+';
  zoomInBtn.title = '放大';
  zoomInBtn.addEventListener('click', () => applyZoom(zoom + 0.25));

  actions.append(zoomOutBtn, zoomResetBtn, zoomInBtn);

  if (typeof writeText === 'function' && sourceText) {
    const copyBtn = doc.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'mermaid-preview-btn';
    copyBtn.innerHTML = `${icon('copy')}<span>复制源码</span>`;
    copyBtn.addEventListener('click', async () => {
      try {
        await awaitWithTimeout(writeText(sourceText), { timeoutMs: 3000, message: '复制等待超时，请检查剪贴板。' });
        showCopied(copyBtn, { lock: true });
      } catch (err) {
        notify?.((err as Error | null)?.message || '复制失败，请手动复制。', 'error');
      }
    });
    actions.append(copyBtn);
  }

  const closeBtn = doc.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'icon-button mermaid-preview-close';
  closeBtn.title = '关闭 (Esc)';
  closeBtn.setAttribute('aria-label', '关闭图表放大视图');
  closeBtn.innerHTML = icon('close');
  actions.append(closeBtn);

  header.append(titleGroup, actions);

  const viewport = doc.createElement('div');
  viewport.className = 'mermaid-preview-viewport';
  canvas.append(clonedSvg);
  viewport.append(canvas);
  applyZoom(1);

  shell.append(header, viewport);
  dialog.append(shell);

  const cleanup = () => {
    if (activeMermaidDialog === dialog) activeMermaidDialog = null;
    dialog.remove();
  };

  closeBtn.addEventListener('click', () => {
    if (typeof dialog.close === 'function' && dialog.open) dialog.close();
    else cleanup();
  });
  dialog.addEventListener('close', cleanup);
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) {
      if (typeof dialog.close === 'function' && dialog.open) dialog.close();
      else cleanup();
    }
  });

  doc.body.append(dialog);
  activeMermaidDialog = dialog;
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
  closeBtn.focus?.();
  return dialog;
}

/**
 * Handle delegated clicks for Mermaid diagram card toolbar buttons.
 */
export async function handleMermaidAction(button: HTMLButtonElement | null, { writeText, notify }: MermaidActions = {}) {
  const action = button?.dataset?.action;
  if (!action) return false;
  const card = button.closest?.('.mermaid-vis-card');
  if (!card) return false;

  if (action === 'toggle-mermaid-source') {
    const stage = card.querySelector<HTMLElement>('.mermaid-vis-stage');
    const sourceBox = card.querySelector<HTMLElement>('.mermaid-vis-source');
    if (!stage || !sourceBox) return false;
    const showingSource = sourceBox.hidden;
    sourceBox.hidden = !showingSource;
    stage.hidden = showingSource;
    button.setAttribute('aria-pressed', showingSource ? 'true' : 'false');
    const label = button.querySelector('span');
    if (label) label.textContent = showingSource ? '图表' : '源码';
    return true;
  }

  if (action === 'copy-mermaid-source') {
    const code = card.querySelector('.mermaid-vis-source code');
    const text = code?.textContent;
    if (!text || button.disabled || button.dataset?.copied === 'true') return true;
    try {
      await awaitWithTimeout(writeText!(text), { timeoutMs: 3000, message: '复制等待超时，请检查剪贴板。' });
      if (button.isConnected && !button.closest('[inert]')) showCopied(button, { lock: true });
    } catch (error) {
      if (button.isConnected && !button.closest('[inert]')) {
        notify?.((error as Error | null)?.name === 'TimeoutError' ? (error as Error).message : '复制失败，请手动复制源码。', 'error');
      }
    }
    return true;
  }

  if (action === 'expand-mermaid') {
    openMermaidPreview(button, { writeText, notify });
    return true;
  }

  return false;
}
