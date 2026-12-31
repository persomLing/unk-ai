import type { SvgStepMode } from './svg-stepper.ts';
import type { SvgMotion } from './svg-motion.ts';

interface SvgDownload { filename: string; content: string; mimeType: string }
interface SvgActions {
  writeText?: (text: string) => unknown;
  notify?: (message: string, level: 'error') => void;
  download?: (file: SvgDownload) => unknown;
}

import DOMPurify from 'dompurify';
import { awaitWithTimeout } from '../../../utils/abortable.ts';
import { icon } from '../../icons.ts';
import { showCopied } from './copy-feedback.ts';

import { SVG_SCOPE_PREFIX, hasScopedSvgKeyframes, sanitizeSvgCss, scopeSvgCssUrls } from './svg-css.ts';
import { parseViewBox, polishSvgLayout } from './svg-layout.ts';
import { createSvgMotionControls, SVG_MOTION_ICONS } from './svg-motion.ts';
import { createSvgStepper } from './svg-stepper.ts';
import { bindArticleSvgPreview } from './article-card-text.ts';

const {
  MAX_SVG_STEPS, parseStepRange, parseSayStep, normalizeStepMode, applySvgStepToNode,
  syncStepperControls, resolveNextStepMode, applySvgStep, handleStepButton,
} = createSvgStepper();

export { applySvgStep };

const SVG_NS = 'http://www.w3.org/2000/svg';
const MAX_SVG_CHARS = 120_000;
const SVG_ELEMENT_PRESENT_RE = /<(?:path|rect|circle|ellipse|line|polyline|polygon|text|tspan|g|use|symbol)\b/i;
const SVG_MARKUP_TOKENS = /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<style(?=[\s>])(?:[^"'<>]|"[^"]*"|'[^']*')*>([\s\S]*?)<\/style\s*>|<[a-z][\w:.-]*(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi;
const SVG_ATTR = /\s+([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
const SVG_URL_ATTRS = new Set(['clip-path', 'cursor', 'fill', 'filter', 'mask', 'marker', 'marker-start', 'marker-mid', 'marker-end', 'stroke']);
const { action: SVG_MOTION_ACTION, buttonSelector: SVG_MOTION_BUTTON, preferredState: preferredSvgMotion,
  setState: setSvgMotion, toggleState: toggleSvgMotionState } = createSvgMotionControls(SVG_MOTION_ICONS);

const SVG_STEP_ACTIONS = new Set([
  'svg-step-prev',
  'svg-step-next',
  'svg-step-goto',
  'svg-step-all',
]);

const SVG_CARD_ACTIONS = new Set([
  'toggle-svg-source',
  SVG_MOTION_ACTION,
  'copy-svg-source',
  'download-svg',
  'expand-svg',
  ...SVG_STEP_ACTIONS,
]);

export function isSvgAction(action: string | null | undefined) {
  return SVG_CARD_ACTIONS.has(action!);
}

const SVG_SANITIZE_CONFIG = Object.freeze({
  USE_PROFILES: { svg: true, svgFilters: true },
  ADD_TAGS: ['style'],
  ADD_ATTR: ['data-step', 'data-say'],
  FORBID_TAGS: [
    'script',
    'foreignObject',
    'iframe',
    'object',
    'embed',
    'image',
    'audio',
    'video',
    'a',
    'handler',
    'listener',
    'set',
    'animate',
    'animateMotion',
    'animateTransform',
  ],
  FORBID_ATTR: ['onload', 'onerror', 'onclick', 'onmouseover', 'onfocus', 'onblur'],
});

let svgSeq = 0;
let activeSvgPreview: { dialog: HTMLDialogElement; card: HTMLElement } | null = null;
const pendingSvgMounts = new WeakSet<Element>();
const svgViewportObservers = new WeakMap<Document, (card: HTMLElement) => void>();

function extractLanguage(codeElement: Element | null) {
  const cls = String(codeElement?.className || '');
  const match = cls.match(/\blanguage-([a-z0-9_-]+)\b/i);
  return match ? match[1]!.toLowerCase() : '';
}

function stripLeadingXmlPrelude(text: unknown) {
  let out = String(text || '').trimStart();
  while (out) {
    if (/^<\?xml[\s\S]*?\?>/i.test(out)) {
      out = out.replace(/^<\?xml[\s\S]*?\?>\s*/i, '');
      continue;
    }
    if (/^<!DOCTYPE\b[^>]*>/i.test(out)) {
      out = out.replace(/^<!DOCTYPE\b[^>]*>\s*/i, '');
      continue;
    }
    if (/^<!--[\s\S]*?-->/.test(out)) {
      out = out.replace(/^<!--[\s\S]*?-->\s*/, '');
      continue;
    }
    break;
  }
  return out;
}

function stripTrailingComments(text: unknown) {
  return String(text || '').replace(/(?:\s|<!--[\s\S]*?-->)+$/g, '').trimEnd();
}

/**
 * Determine whether a fenced code element contains renderable SVG (or streaming SVG).
 */
export function isSvgCodeBlock(codeElement: Element | null, { streaming = false } = {}) {
  const raw = String(codeElement?.textContent || '');
  if (!raw.trim()) return false;
  const lang = extractLanguage(codeElement);
  if (lang === 'svg') return true;
  if (!['', 'xml', 'html', 'xhtml'].includes(lang)) return false;

  const headStripped = stripLeadingXmlPrelude(raw);
  if (!/^<svg\b/i.test(headStripped)) return false;

  if (streaming) {
    return /xmlns\s*=\s*(?:"http:\/\/www\.w3\.org\/2000\/svg"|'http:\/\/www\.w3\.org\/2000\/svg')/i.test(headStripped)
      || /\bviewBox\s*=/i.test(headStripped)
      || /<\/svg>/i.test(headStripped);
  }

  const trimmed = stripTrailingComments(headStripped);
  return /<\/svg>$/i.test(trimmed);
}

function extractRootSvgSlice(raw: unknown) {
  const source = String(raw || '');
  const start = source.search(/<svg\b/i);
  if (start < 0) return '';
  const tail = source.slice(start);
  const closeMatch = [...tail.matchAll(/<\/svg\s*>/gi)].pop();
  if (!closeMatch) return '';
  return tail.slice(0, closeMatch.index + closeMatch[0].length);
}

function escapeBareAmpersands(text: unknown) {
  return String(text || '').replace(/&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-fA-F]+;)/g, '&amp;');
}

function encodeXmlText(text: string) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function encodeXmlAttribute(value: string) {
  return encodeXmlText(value).replace(/"/g, '&quot;');
}

function scopeSvgStyles(svgMarkup: string, scopeClass: string, idPrefix: string, allowMotion: boolean) {
  const cssBlocks: string[] = [];
  const ids = new Map<string, string>();
  for (const [tag, css] of svgMarkup.matchAll(SVG_MARKUP_TOKENS)) {
    if (css !== undefined) {
      cssBlocks.push(css.split(/<!\[CDATA\[([\s\S]*?)\]\]>/).map((text, index) => index % 2 ? text : decodeXmlEntities(text)).join(''));
    } else if (tag?.startsWith('<') && !tag.startsWith('<!')) {
      for (const [, name, dq, sq, bare] of tag.matchAll(SVG_ATTR)) {
        if (name !== 'id') continue;
        const id = decodeXmlEntities(dq ?? sq ?? bare);
        if (/^[-\w:.]+$/.test(id)) ids.set(id, `${idPrefix}-${id}`);
      }
    }
  }

  const { styles, inlineStyle } = sanitizeSvgCss(cssBlocks, scopeClass, ids, allowMotion);
  let styleIndex = 0;
  return svgMarkup.replace(SVG_MARKUP_TOKENS, (tag: string, css?: string) => {
    if (css !== undefined) {
      const clean = styles[styleIndex++];
      return clean ? `<style>${encodeXmlText(clean)}</style>` : '';
    }
    if (tag.startsWith('<!')) return tag;
    if (/^<(?:[\w.-]+:)?style\b/i.test(tag)) return '';
    return tag.replace(SVG_ATTR, (attr, name: string, dq, sq, bare) => {
      const value = decodeXmlEntities(dq ?? sq ?? bare);
      const key = name.toLowerCase();
      if (key === 'data-svg-polished') return '';
      let clean: string;
      if (key === 'style') {
        clean = inlineStyle(value);
      } else if (key === 'class') {
        clean = value.split(/[ \t\r\n\f]+/).filter(token => !token.startsWith(SVG_SCOPE_PREFIX)).join(' ').trim();
      } else if (key === 'id') {
        clean = ids.get(value) ?? '';
      } else if (key === 'href' || key === 'xlink:href') {
        const ref = value.trim();
        const id = ref.startsWith('#') ? ids.get(ref.slice(1)) : undefined;
        clean = id ? `#${id}` : '';
      } else if (SVG_URL_ATTRS.has(key) || /\burl\s*\(/i.test(value)) {
        clean = scopeSvgCssUrls(value, ids);
      } else {
        return attr;
      }
      return clean ? ` ${name}="${encodeXmlAttribute(clean)}"` : '';
    });
  });
}

function defenseInDepthStrip(markup: unknown) {
  let clean = String(markup || '');
  for (const tag of SVG_SANITIZE_CONFIG.FORBID_TAGS) {
    clean = clean.replace(new RegExp(`<${tag}\\b[\\s\\S]*?<\\/${tag}>`, 'gi'), '');
    clean = clean.replace(new RegExp(`<${tag}\\b[^>]*\\/?>`, 'gi'), '');
  }
  clean = clean
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\b(?:javascript|vbscript)\s*:/gi, '')
    .replace(/\bdata\s*:\s*[a-z0-9.+-]+\/[a-z0-9.+-]+/gi, '');
  return clean;
}

function sanitizeStepAttributes(markup: unknown) {
  return String(markup || '').replace(/<([a-zA-Z_:][\w:.-]*)([^>]*)>/g, (full, tag: string, attrs: string) => {
    if (!/\bdata-(?:step|say)\b/i.test(attrs)) return full;
    const cleanAttrs = attrs
      .replace(/\sdata-step(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>/]+)))?/gi, (_m, dq, sq, bare) => {
        const parsed = parseStepRange(dq ?? sq ?? bare ?? '');
        return parsed ? ` data-step="${parsed.normalized}"` : '';
      })
      .replace(/\sdata-say(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>/]+)))?/gi, (_m, dq, sq, bare) => {
        const parsed = parseSayStep(dq ?? sq ?? bare ?? '');
        return parsed ? ` data-say="${parsed.normalized}"` : '';
      });
    return `<${tag}${cleanAttrs}>`;
  });
}

function parseLengthNumber(value: unknown) {
  const match = String(value || '').trim().match(/^(\d+(?:\.\d+)?)(?:px)?$/i);
  if (!match) return null;
  const num = Number(match[1]);
  return Number.isFinite(num) && num > 0 ? num : null;
}

function normalizeRootSvgTag(markup: string, scopeClass: string) {
  return markup.replace(/^<svg\b((?:[^"'<>]|"[^"]*"|'[^']*')*)>/i, (_full, rawAttrs: string) => {
    const attrs = new Map<string, { name: string; value: string }>();
    const getAttr = (name: string) => attrs.get(name.toLowerCase())?.value;
    const setAttr = (name: string, value: string) => attrs.set(name.toLowerCase(), { name, value });
    for (const [, name, dq, sq, bare] of rawAttrs.matchAll(SVG_ATTR)) {
      if (name && !attrs.has(name.toLowerCase())) setAttr(name, decodeXmlEntities(dq ?? sq ?? bare));
    }

    if (!attrs.has('xmlns')) {
      setAttr('xmlns', SVG_NS);
    }
    if (/\bxlink:/i.test(markup) && !attrs.has('xmlns:xlink')) {
      setAttr('xmlns:xlink', 'http://www.w3.org/1999/xlink');
    }

    setAttr('class', `${getAttr('class') || ''} ${scopeClass}`.trim());

    const vb = parseViewBox(getAttr('viewBox'));
    const rawWidth = getAttr('width');
    const rawHeight = getAttr('height');
    const numWidth = parseLengthNumber(rawWidth);
    const numHeight = parseLengthNumber(rawHeight);

    if (!vb && numWidth && numHeight) {
      setAttr('viewBox', `0 0 ${numWidth} ${numHeight}`);
      setAttr('width', `${numWidth}`);
      attrs.delete('height');
    } else if (vb) {
      if (!rawWidth || /%$/.test(String(rawWidth).trim())) {
        setAttr('width', `${vb.width}`);
      } else if (numWidth) {
        setAttr('width', `${numWidth}`);
      }
      attrs.delete('height');
    }

    const cleanAttrs = Array.from(attrs.values(), ({ name, value }) => `${name}="${encodeXmlAttribute(value)}"`);
    return `<svg ${cleanAttrs.join(' ')}>`;
  });
}

/**
 * Sanitize and normalize standalone LLM SVG markup so it renders safely inline
 * and in static exports without CSS leakage, ID collisions, or XML parse errors.
 */
export function sanitizeSvgMarkup(rawSvg: unknown, { svgId, allowMotion = true }: { svgId?: number | string; allowMotion?: boolean } = {}) {
  const input = String(rawSvg || '');
  if (!input.trim() || input.length > MAX_SVG_CHARS) return '';

  const slice = extractRootSvgSlice(input);
  if (!slice) return '';

  const id = svgId !== undefined && /^[\w-]+$/.test(String(svgId)) ? svgId : ++svgSeq;
  const scopeClass = `${SVG_SCOPE_PREFIX}${id}`;

  const prepared = escapeBareAmpersands(slice);
  let clean = DOMPurify?.isSupported
    ? DOMPurify.sanitize(prepared, SVG_SANITIZE_CONFIG)
    : prepared;

  clean = defenseInDepthStrip(clean);
  clean = sanitizeStepAttributes(clean);
  clean = scopeSvgStyles(clean, scopeClass, `svg-${id}`, allowMotion);
  if (!/<svg\b/i.test(clean) || !SVG_ELEMENT_PRESENT_RE.test(clean)) return '';

  clean = normalizeRootSvgTag(clean, scopeClass);
  return clean;
}

const XML_ENTITIES: ReadonlyMap<string, string> = new Map([['lt', '<'], ['gt', '>'], ['quot', '"'], ['apos', "'"], ['amp', '&'], ['nbsp', '\u00a0']]);

function decodeXmlEntities(text: unknown) {
  return String(text || '').replace(/&(lt|gt|quot|apos|amp|nbsp|#\d+|#x[0-9a-f]+);/gi, (entity, name: string) => {
    if (!name.startsWith('#')) return XML_ENTITIES.get(name) ?? entity;
    const code = /^#x/i.test(name) ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffd';
  });
}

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

function extractSvgTitle(svgMarkup: unknown) {
  const match = String(svgMarkup || '').match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  if (!match) return '';
  const text = decodeXmlEntities(match[1]).replace(/\s+/g, ' ').trim();
  if (!text) return '';
  return text.length > 48 ? `${text.slice(0, 47).trimEnd()}…` : text;
}

function serializeSvgSnapshot(svgNode: Element) {
  const cleanNode = svgNode.cloneNode(true) as Element;
  cleanNode.removeAttribute('data-svg-polished');
  const { stepped, totalSteps } = inspectSvgSteps(cleanNode);
  if (stepped) applySvgStepToNode(cleanNode, totalSteps, 'all');
  cleanNode.removeAttribute('data-step-state');
  cleanNode.removeAttribute('data-say-state');
  // Standalone SVG has no sidepanel stylesheet to hide inactive layers or captions.
  for (const el of cleanNode.querySelectorAll('[data-step-state], [data-say-state]')) {
    if (stepped && (el.getAttribute('data-step-state') === 'hidden' || el.getAttribute('data-say-state') === 'hidden')) {
      const style = el.getAttribute('style')?.trim().replace(/;$/, '');
      el.setAttribute('style', `${style ? `${style}; ` : ''}display: none !important`);
    }
    el.removeAttribute('data-step-state');
    el.removeAttribute('data-say-state');
  }

  const view = svgNode.ownerDocument?.defaultView;
  let serialized = '';
  if (view?.XMLSerializer) {
    try {
      serialized = new view.XMLSerializer().serializeToString(cleanNode);
    } catch {
      serialized = '';
    }
  }
  if (!serialized && typeof cleanNode.outerHTML === 'string') serialized = cleanNode.outerHTML;
  if (!/<svg\b/i.test(serialized)) return '';
  if (!/\bxmlns\s*=/i.test(serialized.slice(0, serialized.indexOf('>') + 1))) {
    serialized = serialized.replace(/<svg\b/i, `<svg xmlns="${SVG_NS}"`);
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n${serialized}`;
}

function serializeSvgForDownload(doc: Document, svgNode: Element | null, rawSource: string) {
  const rendered = svgNode ? serializeSvgSnapshot(svgNode) : '';
  if (rendered) return rendered;
  const fallback = sanitizeSvgMarkup(rawSource);
  const parsed = fallback ? parseSvgToNode(doc, fallback) : null;
  return parsed ? serializeSvgSnapshot(parsed) : '';
}

function safeDownloadFilename(title: unknown) {
  const cleaned = String(title || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return `${cleaned || 'unk-ai-graphic'}.svg`;
}

function triggerBrowserSvgDownload(doc: Document, { filename, content, mimeType }: SvgDownload) {
  const win = doc?.defaultView || globalThis;
  const UrlApi = win.URL || globalThis.URL;
  const BlobApi = win.Blob || globalThis.Blob;
  if (!UrlApi?.createObjectURL || !BlobApi) {
    throw new Error('当前环境不支持下载 SVG 文件。');
  }
  const blob = new BlobApi([content], { type: mimeType });
  const href = UrlApi.createObjectURL(blob);
  const link = doc.createElement('a');
  link.href = href;
  link.download = filename;
  link.style.display = 'none';
  doc.body?.append(link);
  link.click?.();
  link.remove?.();
  setTimeout(() => UrlApi.revokeObjectURL?.(href), 1500);
}

function buildStreamingSvgSkeleton(doc: Document) {
  const box = doc.createElement('div');
  box.className = 'svg-vis-skeleton';
  box.dataset.svgDecoration = 'true';
  box.setAttribute('aria-label', '正在绘制 SVG 图形');
  const badge = doc.createElement('span');
  badge.className = 'svg-vis-skeleton-label';
  badge.textContent = '正在绘制 SVG 图形…';
  const bars = doc.createElement('div');
  bars.className = 'svg-vis-skeleton-bars';
  for (let i = 0; i < 3; i++) bars.append(doc.createElement('i'));
  box.append(badge, bars);
  return box;
}

function makeActionButton(doc: Document, { action, iconName, label, title }: { action: string; iconName: string; label: string; title?: string }) {
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.className = 'svg-vis-btn';
  btn.dataset.action = action;
  btn.title = title || label;
  btn.setAttribute('aria-label', title || label);
  btn.innerHTML = icon(iconName);
  const text = doc.createElement('span');
  text.textContent = label;
  btn.append(text);
  return btn;
}

function appendMotionButton(root: HTMLElement, toolbar: HTMLElement, className: string, motion: SvgMotion) {
  const button = root.ownerDocument.createElement('button');
  button.type = 'button';
  button.className = className;
  button.dataset.action = SVG_MOTION_ACTION;
  setSvgMotion(root, motion, button);
  toolbar.append(button);
  return button;
}

function toggleSvgMotion(card: HTMLElement) {
  const next = toggleSvgMotionState(card);
  if (!next) return false;
  if (activeSvgPreview?.card === card) setSvgMotion(activeSvgPreview.dialog, next);
  return true;
}

function setSvgOffscreen(card: Element, offscreen: boolean) {
  if (offscreen) card.setAttribute('data-svg-offscreen', 'true');
  else card.removeAttribute('data-svg-offscreen');
}

function watchSvgViewport(card: HTMLElement) {
  const doc = card.ownerDocument;
  const view = doc.defaultView as (Window & typeof globalThis) | null;
  if (!doc.documentElement || !view?.IntersectionObserver || !view.MutationObserver) return;
  let watch = svgViewportObservers.get(doc);
  if (!watch) {
    const tracked = new Map<Element, boolean>();
    const intersection = new view.IntersectionObserver(entries => {
      for (const { target, isIntersecting } of entries) {
        if (!tracked.has(target) || !target.isConnected || target.ownerDocument !== doc || !target.getAttribute('data-svg-motion')) continue;
        const offscreen = !isIntersecting;
        tracked.set(target, offscreen);
        setSvgOffscreen(target, offscreen);
      }
    });
    const removals = new view.MutationObserver(records => {
      if (!records.some(record => record.type === 'attributes' || record.removedNodes.length)) return;
      for (const target of tracked.keys()) {
        if (target.isConnected && target.ownerDocument === doc && target.getAttribute('data-svg-motion')) continue;
        intersection.unobserve(target);
        tracked.delete(target);
        if (target.ownerDocument === doc) setSvgOffscreen(target, false);
      }
      if (!tracked.size) {
        intersection.disconnect();
        removals.disconnect();
        svgViewportObservers.delete(doc);
      }
    });
    removals.observe(doc.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-svg-motion'] });
    watch = target => {
      const offscreen = tracked.get(target);
      if (offscreen !== undefined) {
        setSvgOffscreen(target, offscreen);
        return;
      }
      tracked.set(target, false);
      intersection.observe(target);
    };
    svgViewportObservers.set(doc, watch);
  }
  watch(card);
}

/** Measure after the renderer inserts its completed markup into the document. */
export function mountSvgBlocks(container: Element) {
  if (pendingSvgMounts.has(container) || !container.querySelector('.svg-vis-card')) return;
  pendingSvgMounts.add(container);
  queueMicrotask(() => {
    pendingSvgMounts.delete(container);
    for (const card of container.querySelectorAll<HTMLElement>('.svg-vis-card')) {
      if (!card.isConnected) continue;
      const svg = card.querySelector('.svg-vis-stage > svg');
      if (!svg) continue;
      if (card.getAttribute('data-svg-motion')) watchSvgViewport(card);
      polishSvgLayout(svg);
    }
  });
}

function inspectSvgSteps(svgNode: Element) {
  let maxStep = 0;
  for (const el of svgNode.querySelectorAll('[data-step]')) {
    const parsed = parseStepRange(el.getAttribute('data-step'));
    if (parsed && parsed.finiteEnd > maxStep) maxStep = parsed.finiteEnd;
  }
  for (const el of svgNode.querySelectorAll('[data-say]')) {
    const parsed = parseSayStep(el.getAttribute('data-say'));
    if (parsed && parsed.step > maxStep) maxStep = parsed.step;
  }
  const totalSteps = Math.min(MAX_SVG_STEPS, maxStep);
  return { totalSteps, stepped: totalSteps >= 2 };
}

function buildStepperBar(doc: Document, totalSteps: number, { preview = false } = {}) {
  const bar = doc.createElement('div');
  bar.className = preview ? 'svg-vis-stepper svg-preview-stepper' : 'svg-vis-stepper';
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', '分步图解控制');

  const nav = doc.createElement('div');
  nav.className = 'svg-vis-step-nav';

  const prevBtn = makeActionButton(doc, {
    action: 'svg-step-prev',
    iconName: 'chevron-left',
    label: '上一步',
    title: '上一步',
  });
  prevBtn.className = 'svg-vis-step-btn';

  const dots = doc.createElement('div');
  dots.className = 'svg-vis-step-dots';
  for (let i = 1; i <= totalSteps; i++) {
    const dot = doc.createElement('button');
    dot.type = 'button';
    dot.className = 'svg-vis-step-dot';
    dot.dataset.action = 'svg-step-goto';
    dot.dataset.stepIndex = String(i);
    dot.title = `第 ${i} 步`;
    dot.setAttribute('aria-label', `第 ${i} 步`);
    dots.append(dot);
  }

  const nextBtn = makeActionButton(doc, {
    action: 'svg-step-next',
    iconName: 'chevron-right',
    label: '下一步',
    title: '下一步',
  });
  nextBtn.className = 'svg-vis-step-btn svg-vis-step-next';

  nav.append(prevBtn, dots, nextBtn);

  const meta = doc.createElement('div');
  meta.className = 'svg-vis-step-meta';

  const count = doc.createElement('span');
  count.className = 'svg-vis-step-count';

  const allBtn = makeActionButton(doc, {
    action: 'svg-step-all',
    iconName: 'layers',
    label: '全图',
    title: '切换完整全图视图',
  });
  allBtn.className = 'svg-vis-step-btn svg-vis-step-all';
  allBtn.setAttribute('aria-pressed', 'false');

  meta.append(count, allBtn);
  bar.append(nav, meta);
  return bar;
}

/**
 * Transform `<pre><code>` SVG blocks inside a rendered Markdown fragment into
 * sanitized Paper & Ink SVG figure cards (or streaming placeholders while generating).
 */
export function decorateSvgBlocks(fragment: Element | DocumentFragment | null, { streaming = false, exportMode = false, previous }: {
  streaming?: boolean;
  exportMode?: boolean | 'html';
  previous?: Element;
} = {}) {
  if (!fragment?.querySelectorAll) return;
  const doc = fragment.ownerDocument || globalThis.document;
  const standaloneHtml = exportMode === 'html';
  const previousCards = new Map<string, Element[]>();
  if (previous && !streaming && !exportMode) {
    for (const card of previous.querySelectorAll('.svg-vis-card')) {
      if (!card.querySelector('.svg-vis-stage > svg')) continue;
      const source = card.querySelector('.svg-vis-source code')?.textContent;
      if (!source) continue;
      const cards = previousCards.get(source) || [];
      cards.push(card);
      previousCards.set(source, cards);
    }
  }
  for (const code of [...fragment.querySelectorAll('pre > code')]) {
    const pre = code.parentElement;
    if (!pre || pre.closest?.('.mermaid-vis-source, .unk-chart-source, .svg-vis-source')) continue;
    if (!isSvgCodeBlock(code, { streaming })) continue;

    if (streaming) {
      pre.replaceWith(buildStreamingSvgSkeleton(doc));
      continue;
    }

    const raw = code.textContent || '';
    const existing = previousCards.get(raw)?.shift();
    if (existing) {
      // Reconciliation can keep the mounted SVG and its animation timeline intact.
      pre.replaceWith(existing.cloneNode(true));
      continue;
    }
    const cleanSvg = sanitizeSvgMarkup(raw, { allowMotion: !exportMode || standaloneHtml });
    if (!cleanSvg) continue;

    const svgNode = parseSvgToNode(doc, cleanSvg);
    if (!svgNode) continue;
    svgNode.classList.add('svg-vis-svg');
    if (exportMode) {
      svgNode.removeAttribute('height');
    }

    const { totalSteps, stepped } = inspectSvgSteps(svgNode);
    const title = extractSvgTitle(cleanSvg);
    const figure = doc.createElement('figure');
    figure.className = stepped ? 'svg-vis-card is-stepped' : 'svg-vis-card';
    figure.dataset.svgDecoration = 'true';
    if (title) figure.dataset.svgTitle = title;

    const header = doc.createElement('div');
    header.className = 'svg-vis-header';

    const meta = doc.createElement('div');
    meta.className = 'svg-vis-meta';

    const badge = doc.createElement('span');
    badge.className = 'svg-vis-badge';
    badge.textContent = stepped ? 'SVG · 分步' : 'SVG';
    meta.append(badge);

    if (title) {
      const titleEl = doc.createElement('span');
      titleEl.className = 'svg-vis-title';
      titleEl.textContent = title;
      meta.append(titleEl);
    }

    const actions = doc.createElement('div');
    actions.className = 'svg-vis-actions';

    if (!standaloneHtml) {
      const toggleBtn = makeActionButton(doc, {
        action: 'toggle-svg-source',
        iconName: 'article',
        label: '源码',
        title: '切换源码与图像视图',
      });
      toggleBtn.setAttribute('aria-pressed', 'false');

      const copyBtn = makeActionButton(doc, {
        action: 'copy-svg-source',
        iconName: 'copy',
        label: '复制',
        title: '复制 SVG 源码',
      });

      const downloadBtn = makeActionButton(doc, {
        action: 'download-svg',
        iconName: 'download',
        label: '下载',
        title: '下载 SVG 文件',
      });

      const expandBtn = makeActionButton(doc, {
        action: 'expand-svg',
        iconName: 'maximize',
        label: '放大',
        title: '放大查看 SVG 图形',
      });
      actions.append(toggleBtn, copyBtn, downloadBtn, expandBtn);
    }

    if (Array.from(svgNode.querySelectorAll('style')).some(style => hasScopedSvgKeyframes(style.textContent || ''))) {
      // The exported page starts paused until the viewing browser checks its motion preference.
      appendMotionButton(figure, actions, standaloneHtml ? 'svg-vis-step-btn' : 'svg-vis-btn',
        standaloneHtml ? 'paused' : preferredSvgMotion(doc.defaultView || previous?.ownerDocument.defaultView || null));
    }
    header.append(meta, actions);

    const stage = doc.createElement('div');
    stage.className = 'svg-vis-stage';
    stage.append(svgNode);

    const sourceBox = doc.createElement('div');
    sourceBox.className = 'svg-vis-source';
    sourceBox.hidden = true;

    pre.replaceWith(figure);
    sourceBox.append(pre);
    if (stepped) {
      figure.dataset.svgTotalSteps = String(totalSteps);
      const stepper = buildStepperBar(doc, totalSteps);
      figure.append(header, stage, stepper, sourceBox);
      applySvgStep(figure, exportMode ? 'all' : 1);
    } else {
      figure.append(header, stage, sourceBox);
    }
  }
}

function executeDownload(card: HTMLElement, triggerButton: HTMLButtonElement, { download, notify }: SvgActions = {}) {
  const doc = triggerButton.ownerDocument || globalThis.document;
  const svgNode = card.querySelector('.svg-vis-stage svg');
  const rawSource = card.querySelector('.svg-vis-source code')?.textContent || '';
  const content = serializeSvgForDownload(doc, svgNode, rawSource);
  if (!content) {
    notify?.('SVG 内容不可用，无法下载。', 'error');
    return false;
  }
  const filename = safeDownloadFilename(card.dataset.svgTitle || '');
  const mimeType = 'image/svg+xml;charset=utf-8';
  try {
    if (typeof download === 'function') {
      download({ filename, content, mimeType });
    } else {
      triggerBrowserSvgDownload(doc, { filename, content, mimeType });
    }
    return true;
  } catch (err) {
    notify?.((err as Error | null)?.message || '下载 SVG 失败。', 'error');
    return false;
  }
}

function openSvgPreview(triggerButton: HTMLButtonElement, { writeText, notify, download }: SvgActions = {}) {
  const card = triggerButton?.closest?.<HTMLElement>('.svg-vis-card');
  if (!card) return null;

  const doc = triggerButton.ownerDocument || globalThis.document;
  const titleText = card.dataset.svgTitle || 'SVG 矢量图';
  const sourceText = card.querySelector('.svg-vis-source code')?.textContent || '';
  const previewSvg = parseSvgToNode(doc, sanitizeSvgMarkup(sourceText)) as SVGSVGElement | null;
  if (!previewSvg) return null;
  previewSvg.classList.add('svg-vis-svg');

  const previous = activeSvgPreview?.dialog;
  if (previous?.isConnected) {
    previous.close?.();
    previous.remove();
  }

  const dialog = doc.createElement('dialog');
  dialog.className = 'svg-preview-dialog';
  dialog.setAttribute('aria-label', `${titleText}放大视图`);

  const shell = doc.createElement('div');
  shell.className = 'svg-preview-shell';

  const header = doc.createElement('header');
  header.className = 'svg-preview-header';

  const titleGroup = doc.createElement('div');
  titleGroup.className = 'svg-preview-title';
  const strong = doc.createElement('strong');
  strong.textContent = titleText;
  const zoomLabel = doc.createElement('span');
  zoomLabel.textContent = '100%';
  titleGroup.append(strong, zoomLabel);

  const actions = doc.createElement('div');
  actions.className = 'svg-preview-actions';

  let zoom = 1;
  const canvas = doc.createElement('div');
  canvas.className = 'svg-preview-canvas';
  const vb = parseViewBox(previewSvg.getAttribute('viewBox'));
  const attrWidth = parseLengthNumber(previewSvg.getAttribute('width'));
  const naturalWidth = vb?.width || attrWidth || 560;
  const applyZoom = (next: number) => {
    zoom = Math.max(0.5, Math.min(3, Number(next.toFixed(2))));
    zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
    if (previewSvg.style) {
      previewSvg.style.width = `${Math.round(naturalWidth * zoom)}px`;
      previewSvg.style.maxWidth = 'none';
    }
  };

  const zoomOutBtn = doc.createElement('button');
  zoomOutBtn.type = 'button';
  zoomOutBtn.className = 'svg-preview-btn';
  zoomOutBtn.dataset.previewAction = 'zoom-out';
  zoomOutBtn.textContent = '−';
  zoomOutBtn.title = '缩小';
  zoomOutBtn.addEventListener('click', () => applyZoom(zoom - 0.25));

  const zoomResetBtn = doc.createElement('button');
  zoomResetBtn.type = 'button';
  zoomResetBtn.className = 'svg-preview-btn';
  zoomResetBtn.dataset.previewAction = 'zoom-reset';
  zoomResetBtn.textContent = '1:1';
  zoomResetBtn.title = '重置缩放';
  zoomResetBtn.addEventListener('click', () => applyZoom(1));

  const zoomInBtn = doc.createElement('button');
  zoomInBtn.type = 'button';
  zoomInBtn.className = 'svg-preview-btn';
  zoomInBtn.dataset.previewAction = 'zoom-in';
  zoomInBtn.textContent = '+';
  zoomInBtn.title = '放大';
  zoomInBtn.addEventListener('click', () => applyZoom(zoom + 0.25));

  actions.append(zoomOutBtn, zoomResetBtn, zoomInBtn);

  const motion = card.dataset.svgMotion;
  if (motion === 'paused' || motion === 'playing') {
    const motionBtn = appendMotionButton(dialog, actions, 'svg-preview-btn', motion);
    motionBtn.addEventListener('click', () => toggleSvgMotion(card));
  }

  if (typeof writeText === 'function' && sourceText) {
    const copyBtn = doc.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'svg-preview-btn';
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

  const downloadBtn = doc.createElement('button');
  downloadBtn.type = 'button';
  downloadBtn.className = 'svg-preview-btn';
  downloadBtn.innerHTML = `${icon('download')}<span>下载 SVG</span>`;
  downloadBtn.addEventListener('click', () => {
    executeDownload(card, downloadBtn, { download, notify });
  });
  actions.append(downloadBtn);

  const closeBtn = doc.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'icon-button svg-preview-close';
  closeBtn.title = '关闭 (Esc)';
  closeBtn.setAttribute('aria-label', '关闭 SVG 放大视图');
  closeBtn.innerHTML = icon('close');
  actions.append(closeBtn);

  header.append(titleGroup, actions);

  const viewport = doc.createElement('div');
  viewport.className = 'svg-preview-viewport';
  canvas.append(previewSvg);
  viewport.append(canvas);
  applyZoom(1);

  shell.append(header, viewport);

  let removeKeyListener: (() => void) | null = null;
  if (card.classList.contains('is-stepped')) {
    const totalSteps = Number(card.dataset.svgTotalSteps || 0);
    if (totalSteps >= 2) {
      let currentMode = card.dataset.svgStep === 'all'
        ? 'all'
        : normalizeStepMode(card.dataset.svgStep, totalSteps);
      const previewStepper = buildStepperBar(doc, totalSteps, { preview: true });
      const syncPreviewStep = (nextMode: SvgStepMode) => {
        currentMode = applySvgStepToNode(previewSvg, totalSteps, nextMode);
        syncStepperControls(previewStepper, totalSteps, currentMode);
      };
      syncPreviewStep(currentMode);
      for (const stepBtn of previewStepper.querySelectorAll<HTMLButtonElement>('[data-action]')) {
        stepBtn.addEventListener('click', () => {
          const stepAction = stepBtn.dataset?.action;
          if (stepBtn.disabled || !SVG_STEP_ACTIONS.has(stepAction!)) return;
          syncPreviewStep(resolveNextStepMode(currentMode, totalSteps, stepAction, stepBtn.dataset.stepIndex));
        });
      }
      if (typeof doc.addEventListener === 'function') {
        const onKeydown = (event: KeyboardEvent) => {
          if (!dialog.open) return;
          if (event.key === 'ArrowLeft') {
            event.preventDefault();
            syncPreviewStep(resolveNextStepMode(currentMode, totalSteps, 'svg-step-prev'));
          } else if (event.key === 'ArrowRight') {
            event.preventDefault();
            syncPreviewStep(resolveNextStepMode(currentMode, totalSteps, 'svg-step-next'));
          }
        };
        doc.addEventListener('keydown', onKeydown);
        removeKeyListener = () => doc.removeEventListener?.('keydown', onKeydown);
      }
      shell.append(previewStepper);
    }
  }
  dialog.append(shell);

  const cleanup = () => {
    removeKeyListener?.();
    removeKeyListener = null;
    if (activeSvgPreview?.dialog === dialog) activeSvgPreview = null;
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

  doc.body?.append(dialog);
  activeSvgPreview = { dialog, card };
  bindArticleSvgPreview(dialog, card);
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
  polishSvgLayout(previewSvg);
  closeBtn.focus?.();
  return dialog;
}

/**
 * Handle delegated clicks for SVG graphic card toolbar buttons.
 */
export async function handleSvgAction(button: HTMLButtonElement | null, { writeText, notify, download }: SvgActions = {}) {
  const action = button?.dataset?.action;
  if (!action) return false;
  const card = button.closest?.<HTMLElement>('.svg-vis-card');
  if (!card) return false;

  if (action === SVG_MOTION_ACTION) {
    return button === card.querySelector(`.svg-vis-actions ${SVG_MOTION_BUTTON}`) && toggleSvgMotion(card);
  }

  if (action === 'toggle-svg-source') {
    const stage = card.querySelector<HTMLElement>('.svg-vis-stage');
    const sourceBox = card.querySelector<HTMLElement>('.svg-vis-source');
    if (!stage || !sourceBox) return false;
    const showingSource = sourceBox.hidden;
    sourceBox.hidden = !showingSource;
    stage.hidden = showingSource;
    if (!showingSource) {
      const svg = stage.querySelector('svg');
      if (svg) polishSvgLayout(svg);
    }
    button.setAttribute('aria-pressed', showingSource ? 'true' : 'false');
    const label = button.querySelector('span');
    if (label) label.textContent = showingSource ? '图像' : '源码';
    return true;
  }

  if (action === 'copy-svg-source') {
    const code = card.querySelector('.svg-vis-source code');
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

  if (action === 'download-svg') {
    executeDownload(card, button, { download, notify });
    return true;
  }

  if (action === 'expand-svg') {
    return openSvgPreview(button, { writeText, notify, download });
  }

  return handleStepButton(button);
}
