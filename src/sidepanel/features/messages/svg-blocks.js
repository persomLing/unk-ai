import DOMPurify from 'dompurify';
import { awaitWithTimeout } from '../../../utils/abortable.js';
import { icon } from '../../icons.js';
import { showCopied } from './copy-feedback.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const MAX_SVG_CHARS = 120_000;
const MAX_SVG_STEPS = 20;
const SAY_OVERLAP_TOLERANCE_PX = 24;
const SVG_ELEMENT_PRESENT_RE = /<(?:path|rect|circle|ellipse|line|polyline|polygon|text|tspan|g|use|symbol)\b/i;

const SVG_STEP_ACTIONS = new Set([
  'svg-step-prev',
  'svg-step-next',
  'svg-step-goto',
  'svg-step-all',
]);

const SVG_CARD_ACTIONS = new Set([
  'toggle-svg-source',
  'copy-svg-source',
  'download-svg',
  'expand-svg',
  ...SVG_STEP_ACTIONS,
]);

export function isSvgAction(action) {
  return SVG_CARD_ACTIONS.has(action);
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
let activeSvgDialog = null;

function extractLanguage(codeElement) {
  const cls = String(codeElement?.className || '');
  const match = cls.match(/\blanguage-([a-z0-9_-]+)\b/i);
  return match ? match[1].toLowerCase() : '';
}

function stripLeadingXmlPrelude(text) {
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

function stripTrailingComments(text) {
  return String(text || '').replace(/(?:\s|<!--[\s\S]*?-->)+$/g, '').trimEnd();
}

/**
 * Determine whether a fenced code element contains renderable SVG (or streaming SVG).
 */
export function isSvgCodeBlock(codeElement, { streaming = false } = {}) {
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

function extractRootSvgSlice(raw) {
  const source = String(raw || '');
  const start = source.search(/<svg\b/i);
  if (start < 0) return '';
  const tail = source.slice(start);
  const closeMatch = [...tail.matchAll(/<\/svg\s*>/gi)].pop();
  if (!closeMatch) return '';
  return tail.slice(0, closeMatch.index + closeMatch[0].length);
}

function escapeBareAmpersands(text) {
  return String(text || '').replace(/&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-fA-F]+;)/g, '&amp;');
}

function sanitizeCssBody(cssText, scopeClass) {
  let clean = String(cssText || '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/@import\b[^;]*;?/gi, '')
    .replace(/@font-face\s*\{[\s\S]*?\}/gi, '')
    .replace(/expression\s*\([^)]*\)/gi, '')
    .replace(/behavior\s*:[^;]*(;|$)/gi, '')
    .replace(/-moz-binding\s*:[^;]*(;|$)/gi, '')
    .replace(/url\s*\(\s*(['"]?)([^)'"]*)\1\s*\)/gi, (full, _q, target) => {
      const ref = String(target || '').trim();
      return ref.startsWith('#') ? full : 'none';
    });

  // Drop remaining @rules (including nested blocks like @media / @keyframes) to avoid host CSS leakage.
  clean = clean.replace(/@[a-z-]+[^{;]*(?:\{(?:[^{}]|\{[^{}]*\})*\}|;)/gi, '');

  return clean.replace(/([^{}]+)\{([^{}]*)\}/g, (_m, rawSelectors, body) => {
    const selectors = String(rawSelectors || '')
      .split(',')
      .map((sel) => {
        const s = sel.trim();
        if (!s) return '';
        if (/^svg(?=$|[\s.:#\[>+~])/i.test(s)) {
          return s.replace(/^svg/i, `.${scopeClass}`);
        }
        if (s.startsWith(`.${scopeClass}`)) return s;
        return `.${scopeClass} ${s}`;
      })
      .filter(Boolean);
    if (!selectors.length) return '';
    return `${selectors.join(', ')} { ${String(body || '').trim()} }`;
  });
}

function scopeStyleBlocks(svgMarkup, scopeClass) {
  return String(svgMarkup || '').replace(/<style(\b[^>]*)>([\s\S]*?)<\/style>/gi, (_m, attrs, css) => {
    const scopedCss = sanitizeCssBody(css, scopeClass).trim();
    if (!scopedCss) return '';
    return `<style${attrs || ''}>${scopedCss}</style>`;
  });
}

function scopeSvgInternalIds(svgText, prefix) {
  const ids = new Set();
  svgText.replace(/\bid\s*=\s*(?:"([a-zA-Z_][\w:-]*)"|'([a-zA-Z_][\w:-]*)')/g, (_m, dq, sq) => {
    const id = dq || sq;
    if (id) ids.add(id);
    return _m;
  });
  if (!ids.size) return svgText;
  let scoped = svgText;
  for (const id of ids) {
    const nextId = `${prefix}-${id}`;
    const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    scoped = scoped
      .replace(new RegExp(`\\bid\\s*=\\s*"${escaped}"`, 'g'), `id="${nextId}"`)
      .replace(new RegExp(`\\bid\\s*=\\s*'${escaped}'`, 'g'), `id='${nextId}'`)
      .replace(new RegExp(`url\\(\\s*(['"]?)#${escaped}\\1\\s*\\)`, 'g'), `url(#${nextId})`)
      .replace(new RegExp(`((?:xlink:)?href)\\s*=\\s*"#${escaped}"`, 'gi'), `$1="#${nextId}"`)
      .replace(new RegExp(`((?:xlink:)?href)\\s*=\\s*'#${escaped}'`, 'gi'), `$1='#${nextId}'`);
  }
  return scoped;
}

function defenseInDepthStrip(markup) {
  let clean = String(markup || '');
  for (const tag of SVG_SANITIZE_CONFIG.FORBID_TAGS) {
    clean = clean.replace(new RegExp(`<${tag}\\b[\\s\\S]*?<\\/${tag}>`, 'gi'), '');
    clean = clean.replace(new RegExp(`<${tag}\\b[^>]*\\/?>`, 'gi'), '');
  }
  clean = clean
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\b(?:xlink:)?href\s*=\s*(?:"([^"]*)"|'([^']*)')/gi, (full, dq, sq) => {
      const val = String(dq ?? sq ?? '').trim();
      return val.startsWith('#') ? full : '';
    })
    .replace(/url\s*\(\s*(['"]?)([^)'"]*)\1\s*\)/gi, (full, _q, target) => {
      const ref = String(target || '').trim();
      return ref.startsWith('#') ? full : 'none';
    })
    .replace(/\b(?:javascript|vbscript)\s*:/gi, '')
    .replace(/\bdata\s*:\s*[a-z0-9.+-]+\/[a-z0-9.+-]+/gi, '');
  return clean;
}

function parseStepRange(value) {
  const match = /^\s*(\d{1,2})\s*(?:-\s*(\d{1,2})\s*)?$/.exec(String(value ?? ''));
  if (!match) return null;
  const start = Number(match[1]);
  const hasEnd = match[2] !== undefined;
  const end = hasEnd ? Number(match[2]) : Infinity;
  if (!Number.isInteger(start) || start < 1 || start > MAX_SVG_STEPS) return null;
  if (hasEnd && (!Number.isInteger(end) || end < start || end > MAX_SVG_STEPS)) return null;
  return { start, end, finiteEnd: hasEnd ? end : start, normalized: hasEnd ? `${start}-${end}` : `${start}` };
}

function parseSayStep(value) {
  const match = /^\s*(\d{1,2})\s*$/.exec(String(value ?? ''));
  if (!match) return null;
  const step = Number(match[1]);
  if (!Number.isInteger(step) || step < 1 || step > MAX_SVG_STEPS) return null;
  return { step, normalized: `${step}` };
}

function sanitizeStepAttributes(markup) {
  return String(markup || '').replace(/<([a-zA-Z_:][\w:.-]*)([^>]*)>/g, (full, tag, attrs) => {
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

function parseLengthNumber(value) {
  const match = String(value || '').trim().match(/^(\d+(?:\.\d+)?)(?:px)?$/i);
  if (!match) return null;
  const num = Number(match[1]);
  return Number.isFinite(num) && num > 0 ? num : null;
}

function parseViewBox(value) {
  const parts = String(value || '').trim().split(/[\s,]+/).map(Number);
  if (parts.length !== 4 || !parts.every(Number.isFinite)) return null;
  if (parts[2] <= 0 || parts[3] <= 0) return null;
  return { x: parts[0], y: parts[1], width: parts[2], height: parts[3] };
}

function normalizeRootSvgTag(markup, scopeClass) {
  return String(markup || '').replace(/<svg\b([^>]*)>/i, (_full, rawAttrs) => {
    let attrs = String(rawAttrs || '');
    const getAttr = (name) => {
      const m = attrs.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i'));
      return m ? (m[1] ?? m[2] ?? '') : null;
    };
    const setAttr = (name, val) => {
      const re = new RegExp(`\\b${name}\\s*=\\s*(?:"[^"]*"|'[^']*')`, 'i');
      if (re.test(attrs)) {
        attrs = attrs.replace(re, `${name}="${val}"`);
      } else {
        attrs = `${attrs} ${name}="${val}"`;
      }
    };
    const removeAttr = (name) => {
      attrs = attrs.replace(new RegExp(`\\s*\\b${name}\\s*=\\s*(?:"[^"]*"|'[^']*')`, 'gi'), '');
    };

    if (!/\bxmlns\s*=/i.test(attrs)) {
      setAttr('xmlns', SVG_NS);
    }
    if (/\bxlink:/i.test(markup) && !/\bxmlns:xlink\s*=/i.test(attrs)) {
      setAttr('xmlns:xlink', 'http://www.w3.org/1999/xlink');
    }

    const existingClass = getAttr('class');
    if (existingClass === null) {
      setAttr('class', scopeClass);
    } else if (!existingClass.split(/\s+/).includes(scopeClass)) {
      setAttr('class', `${existingClass} ${scopeClass}`.trim());
    }

    const vb = parseViewBox(getAttr('viewBox'));
    const rawWidth = getAttr('width');
    const rawHeight = getAttr('height');
    const numWidth = parseLengthNumber(rawWidth);
    const numHeight = parseLengthNumber(rawHeight);

    if (!vb && numWidth && numHeight) {
      setAttr('viewBox', `0 0 ${numWidth} ${numHeight}`);
      setAttr('width', `${numWidth}`);
      removeAttr('height');
    } else if (vb) {
      if (!rawWidth || /%$/.test(String(rawWidth).trim())) {
        setAttr('width', `${vb.width}`);
      } else if (numWidth) {
        setAttr('width', `${numWidth}`);
      }
      removeAttr('height');
    }

    const cleanAttrs = attrs.replace(/\s+/g, ' ').trim();
    return cleanAttrs ? `<svg ${cleanAttrs}>` : '<svg>';
  });
}

/**
 * Sanitize and normalize standalone LLM SVG markup so it renders safely inline
 * and in static exports without CSS leakage, ID collisions, or XML parse errors.
 */
export function sanitizeSvgMarkup(rawSvg, { svgId } = {}) {
  const input = String(rawSvg || '');
  if (!input.trim() || input.length > MAX_SVG_CHARS) return '';

  const slice = extractRootSvgSlice(input);
  if (!slice) return '';

  const id = svgId ?? ++svgSeq;
  const scopeClass = `unk-svg-scope-${id}`;

  let prepared = escapeBareAmpersands(slice);
  prepared = scopeStyleBlocks(prepared, scopeClass);
  prepared = scopeSvgInternalIds(prepared, `svg-${id}`);

  let clean = DOMPurify?.isSupported
    ? DOMPurify.sanitize(prepared, SVG_SANITIZE_CONFIG)
    : prepared;

  clean = defenseInDepthStrip(clean);
  clean = sanitizeStepAttributes(clean);
  clean = scopeStyleBlocks(clean, scopeClass);
  if (!/<svg\b/i.test(clean) || !SVG_ELEMENT_PRESENT_RE.test(clean)) return '';

  clean = normalizeRootSvgTag(clean, scopeClass);
  return clean;
}

function decodeXmlEntities(text) {
  return String(text || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function buildSvgElementFallback(doc, svgMarkup) {
  const tokenRe = /<!--[\s\S]*?-->|<\/([a-zA-Z_][\w:-]*)\s*>|<([a-zA-Z_][\w:-]*)((?:\s+[a-zA-Z_:][\w:.-]*\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  const root = doc.createDocumentFragment();
  const stack = [root];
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
        el.setAttribute(am[1], decodeXmlEntities(am[2] ?? am[3] ?? ''));
      }
      stack[stack.length - 1].append(el);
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

function parseSvgToNode(doc, svgMarkup) {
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

function extractSvgTitle(svgMarkup) {
  const match = String(svgMarkup || '').match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  if (!match) return '';
  const text = decodeXmlEntities(match[1]).replace(/\s+/g, ' ').trim();
  if (!text) return '';
  return text.length > 48 ? `${text.slice(0, 47).trimEnd()}…` : text;
}

function serializeSvgForDownload(svgNode, rawSource) {
  if (svgNode) {
    const cleanNode = svgNode.cloneNode(true);
    cleanNode.removeAttribute('data-step-state');
    cleanNode.removeAttribute('data-say-state');
    for (const el of cleanNode.querySelectorAll('[data-step-state]')) el.removeAttribute('data-step-state');
    for (const el of cleanNode.querySelectorAll('[data-say-state]')) el.removeAttribute('data-say-state');
    const view = svgNode.ownerDocument?.defaultView;
    let serialized = '';
    if (view?.XMLSerializer) {
      try {
        serialized = new view.XMLSerializer().serializeToString(cleanNode);
      } catch {
        serialized = '';
      }
    }
    if (!serialized && typeof cleanNode.outerHTML === 'string') {
      serialized = cleanNode.outerHTML;
    }
    if (serialized && /<svg\b/i.test(serialized)) {
      if (!/\bxmlns\s*=/i.test(serialized.slice(0, serialized.indexOf('>') + 1))) {
        serialized = serialized.replace(/<svg\b/i, `<svg xmlns="${SVG_NS}"`);
      }
      return `<?xml version="1.0" encoding="UTF-8"?>\n${serialized}`;
    }
  }
  const fallback = sanitizeSvgMarkup(rawSource);
  return fallback ? `<?xml version="1.0" encoding="UTF-8"?>\n${fallback}` : '';
}

function safeDownloadFilename(title) {
  const cleaned = String(title || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return `${cleaned || 'unk-ai-graphic'}.svg`;
}

function triggerBrowserSvgDownload(doc, { filename, content, mimeType }) {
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

function buildStreamingSvgSkeleton(doc) {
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

function makeActionButton(doc, { action, iconName, label, title }) {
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

function inspectSvgSteps(svgNode) {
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

function normalizeStepMode(modeOrStep, totalSteps) {
  if (modeOrStep === 'all') return 'all';
  const num = Math.trunc(Number(modeOrStep) || 1);
  return Math.max(1, Math.min(totalSteps, num));
}

function parseTranslateY(transformText) {
  let totalY = 0;
  const re = /translate\(\s*[-+]?(?:\d+\.?\d*|\.\d+)(?:[\s,]+([-+]?(?:\d+\.?\d*|\.\d+)))?\s*\)/gi;
  let match;
  while ((match = re.exec(String(transformText || ''))) !== null) {
    if (match[1] !== undefined) {
      const num = Number(match[1]);
      if (Number.isFinite(num)) totalY += num;
    }
  }
  return totalY;
}

function ancestorTranslateY(el, stopAt) {
  let offset = 0;
  let cur = el;
  while (cur && cur !== stopAt) {
    if (typeof cur.getAttribute === 'function') {
      offset += parseTranslateY(cur.getAttribute('transform'));
    }
    cur = cur.parentElement;
  }
  return offset;
}

function extractSayVerticalBand(el, svgRoot) {
  const ys = [];
  const textNodes = [];
  if (String(el.tagName || '').toLowerCase() === 'text') textNodes.push(el);
  if (typeof el.querySelectorAll === 'function') {
    for (const node of el.querySelectorAll('text')) textNodes.push(node);
  }
  for (const node of textNodes) {
    const rawY = node.getAttribute?.('y');
    if (rawY !== null && rawY !== undefined && rawY !== '') {
      const firstNum = Number(String(rawY).trim().split(/[\s,]+/)[0]);
      if (Number.isFinite(firstNum)) {
        const baseY = firstNum + ancestorTranslateY(node, svgRoot);
        const tspans = typeof node.querySelectorAll === 'function' ? node.querySelectorAll('tspan').length : 0;
        ys.push(baseY, baseY + Math.max(0, tspans - 1) * 18);
      }
    }
  }
  if (!ys.length) return null;
  return { minY: Math.min(...ys), maxY: Math.max(...ys) };
}

function hasOverlappingSayNodes(svgNode) {
  const entries = [];
  for (const el of svgNode.querySelectorAll('[data-say]')) {
    const say = parseSayStep(el.getAttribute('data-say'));
    if (!say) continue;
    entries.push({ step: say.step, band: extractSayVerticalBand(el, svgNode), parent: el.parentElement || svgNode });
  }
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const a = entries[i];
      const b = entries[j];
      if (a.step === b.step) continue;
      if (a.band && b.band) {
        if (a.band.minY <= b.band.maxY + SAY_OVERLAP_TOLERANCE_PX && b.band.minY <= a.band.maxY + SAY_OVERLAP_TOLERANCE_PX) {
          return true;
        }
      } else if (!a.band && !b.band && a.parent === b.parent) {
        return true;
      }
    }
  }
  return false;
}

function applySvgStepToNode(svgNode, totalSteps, modeOrStep) {
  const mode = normalizeStepMode(modeOrStep, totalSteps);
  for (const el of svgNode.querySelectorAll('[data-step]')) {
    const range = parseStepRange(el.getAttribute('data-step'));
    if (!range) continue;
    if (mode === 'all') {
      el.setAttribute('data-step-state', range.end < totalSteps ? 'hidden' : 'shown');
    } else if (mode < range.start || mode > range.end) {
      el.setAttribute('data-step-state', 'hidden');
    } else {
      el.setAttribute('data-step-state', mode === range.start ? 'enter' : 'shown');
    }
  }
  const overlappingSay = hasOverlappingSayNodes(svgNode);
  const sayEls = [...svgNode.querySelectorAll('[data-say]')];
  let maxSayStep = 0;
  for (const el of sayEls) {
    const say = parseSayStep(el.getAttribute('data-say'));
    if (say && say.step > maxSayStep) maxSayStep = say.step;
  }
  for (const el of sayEls) {
    const say = parseSayStep(el.getAttribute('data-say'));
    if (!say) continue;
    if (el.getAttribute('data-step-state') === 'hidden') {
      el.setAttribute('data-say-state', 'hidden');
      continue;
    }
    if (overlappingSay) {
      if (mode === 'all') {
        el.setAttribute('data-say-state', say.step === maxSayStep ? 'shown' : 'hidden');
      } else {
        el.setAttribute('data-say-state', mode === say.step ? 'active' : 'hidden');
      }
      continue;
    }
    if (mode === 'all') {
      el.setAttribute('data-say-state', 'shown');
    } else if (mode < say.step) {
      el.setAttribute('data-say-state', 'hidden');
    } else {
      el.setAttribute('data-say-state', mode === say.step ? 'active' : 'past');
    }
  }
  return mode;
}

function syncStepperControls(container, totalSteps, mode) {
  container.dataset.svgStep = String(mode);
  container.dataset.svgTotalSteps = String(totalSteps);
  const countEl = container.querySelector('.svg-vis-step-count');
  if (countEl) {
    countEl.textContent = mode === 'all' ? `全图 · ${totalSteps} 步` : `${mode} / ${totalSteps}`;
  }
  const prevBtn = container.querySelector('[data-action="svg-step-prev"]');
  if (prevBtn) prevBtn.disabled = mode === 1;
  const nextBtn = container.querySelector('[data-action="svg-step-next"]');
  if (nextBtn) {
    nextBtn.disabled = mode !== 'all' && mode >= totalSteps;
    const label = nextBtn.querySelector('span');
    if (label) label.textContent = mode === 'all' ? '重看分步' : '下一步';
  }
  const allBtn = container.querySelector('[data-action="svg-step-all"]');
  if (allBtn) {
    allBtn.setAttribute('aria-pressed', mode === 'all' ? 'true' : 'false');
  }
  for (const dot of container.querySelectorAll('[data-action="svg-step-goto"]')) {
    const stepIndex = Number(dot.dataset.stepIndex);
    const isActive = mode !== 'all' && stepIndex === mode;
    const isDone = mode === 'all' || stepIndex < mode;
    if (isActive) {
      dot.classList.add('is-active');
      dot.setAttribute('aria-current', 'step');
    } else {
      dot.classList.remove('is-active');
      dot.removeAttribute('aria-current');
    }
    if (isDone) dot.classList.add('is-done');
    else dot.classList.remove('is-done');
  }
}

function resolveNextStepMode(currentMode, totalSteps, action, stepIndex) {
  if (action === 'svg-step-prev') {
    if (currentMode === 'all') return totalSteps;
    return Math.max(1, Number(currentMode) - 1);
  }
  if (action === 'svg-step-next') {
    if (currentMode === 'all') return 1;
    return Math.min(totalSteps, Number(currentMode) + 1);
  }
  if (action === 'svg-step-goto') {
    return normalizeStepMode(stepIndex, totalSteps);
  }
  if (action === 'svg-step-all') {
    return currentMode === 'all' ? totalSteps : 'all';
  }
  return currentMode;
}

function buildStepperBar(doc, totalSteps, { preview = false } = {}) {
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

export function applySvgStep(card, modeOrStep) {
  const svgNode = card?.querySelector?.('.svg-vis-stage svg');
  const totalSteps = Number(card?.dataset?.svgTotalSteps || 0);
  if (!svgNode || totalSteps < 2) return null;
  const mode = applySvgStepToNode(svgNode, totalSteps, modeOrStep);
  syncStepperControls(card, totalSteps, mode);
  return mode;
}

/**
 * Transform `<pre><code>` SVG blocks inside a rendered Markdown fragment into
 * sanitized Paper & Ink SVG figure cards (or streaming placeholders while generating).
 */
export function decorateSvgBlocks(fragment, { streaming = false, exportMode = false } = {}) {
  if (!fragment?.querySelectorAll) return;
  const doc = fragment.ownerDocument || globalThis.document;
  for (const code of [...fragment.querySelectorAll('pre > code')]) {
    const pre = code.parentElement;
    if (!pre || pre.closest?.('.mermaid-vis-source, .unk-chart-source, .svg-vis-source')) continue;
    if (!isSvgCodeBlock(code, { streaming })) continue;

    if (streaming) {
      pre.replaceWith(buildStreamingSvgSkeleton(doc));
      continue;
    }

    const raw = code.textContent || '';
    const cleanSvg = sanitizeSvgMarkup(raw);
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

function executeDownload(card, triggerButton, { download, notify } = {}) {
  const svgNode = card.querySelector('.svg-vis-stage svg');
  const rawSource = card.querySelector('.svg-vis-source code')?.textContent || '';
  const content = serializeSvgForDownload(svgNode, rawSource);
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
      const doc = triggerButton.ownerDocument || globalThis.document;
      triggerBrowserSvgDownload(doc, { filename, content, mimeType });
    }
    return true;
  } catch (err) {
    notify?.(err?.message || '下载 SVG 失败。', 'error');
    return false;
  }
}

function openSvgPreview(triggerButton, { writeText, notify, download } = {}) {
  const card = triggerButton?.closest?.('.svg-vis-card');
  const sourceSvg = card?.querySelector('.svg-vis-stage svg');
  if (!card || !sourceSvg) return null;

  const doc = triggerButton.ownerDocument || globalThis.document;
  if (activeSvgDialog?.isConnected) {
    activeSvgDialog.close?.();
    activeSvgDialog.remove();
    activeSvgDialog = null;
  }

  const titleText = card.dataset.svgTitle || 'SVG 矢量图';
  const sourceText = card.querySelector('.svg-vis-source code')?.textContent || '';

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
  const clonedSvg = sourceSvg.cloneNode(true);
  const vb = parseViewBox(clonedSvg.getAttribute('viewBox'));
  const attrWidth = parseLengthNumber(clonedSvg.getAttribute('width'));
  const naturalWidth = vb?.width || attrWidth || 560;
  const applyZoom = (next) => {
    zoom = Math.max(0.5, Math.min(3, Number(next.toFixed(2))));
    zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
    if (clonedSvg.style) {
      clonedSvg.style.width = `${Math.round(naturalWidth * zoom)}px`;
      clonedSvg.style.maxWidth = 'none';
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
        notify?.(err?.message || '复制失败，请手动复制。', 'error');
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
  canvas.append(clonedSvg);
  viewport.append(canvas);
  applyZoom(1);

  shell.append(header, viewport);

  let removeKeyListener = null;
  if (card.classList.contains('is-stepped')) {
    const totalSteps = Number(card.dataset.svgTotalSteps || 0);
    if (totalSteps >= 2) {
      let currentMode = card.dataset.svgStep === 'all'
        ? 'all'
        : normalizeStepMode(card.dataset.svgStep, totalSteps);
      const previewStepper = buildStepperBar(doc, totalSteps, { preview: true });
      const syncPreviewStep = (nextMode) => {
        currentMode = applySvgStepToNode(clonedSvg, totalSteps, nextMode);
        syncStepperControls(previewStepper, totalSteps, currentMode);
      };
      syncPreviewStep(currentMode);
      for (const stepBtn of previewStepper.querySelectorAll('[data-action]')) {
        stepBtn.addEventListener('click', () => {
          const stepAction = stepBtn.dataset?.action;
          if (stepBtn.disabled || !SVG_STEP_ACTIONS.has(stepAction)) return;
          syncPreviewStep(resolveNextStepMode(currentMode, totalSteps, stepAction, stepBtn.dataset.stepIndex));
        });
      }
      if (typeof doc.addEventListener === 'function') {
        const onKeydown = (event) => {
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
    if (activeSvgDialog === dialog) activeSvgDialog = null;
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
  activeSvgDialog = dialog;
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
  closeBtn.focus?.();
  return dialog;
}

/**
 * Handle delegated clicks for SVG graphic card toolbar buttons.
 */
export async function handleSvgAction(button, { writeText, notify, download } = {}) {
  const action = button?.dataset?.action;
  if (!action) return false;
  const card = button.closest?.('.svg-vis-card');
  if (!card) return false;

  if (action === 'toggle-svg-source') {
    const stage = card.querySelector('.svg-vis-stage');
    const sourceBox = card.querySelector('.svg-vis-source');
    if (!stage || !sourceBox) return false;
    const showingSource = sourceBox.hidden;
    sourceBox.hidden = !showingSource;
    stage.hidden = showingSource;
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
      await awaitWithTimeout(writeText(text), { timeoutMs: 3000, message: '复制等待超时，请检查剪贴板。' });
      if (button.isConnected && !button.closest('[inert]')) showCopied(button, { lock: true });
    } catch (error) {
      if (button.isConnected && !button.closest('[inert]')) {
        notify?.(error?.name === 'TimeoutError' ? error.message : '复制失败，请手动复制源码。', 'error');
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

  if (SVG_STEP_ACTIONS.has(action)) {
    const totalSteps = Number(card.dataset.svgTotalSteps || 0);
    if (totalSteps < 2) return false;
    const currentMode = card.dataset.svgStep === 'all'
      ? 'all'
      : normalizeStepMode(card.dataset.svgStep, totalSteps);
    applySvgStep(card, resolveNextStepMode(currentMode, totalSteps, action, button.dataset.stepIndex));
    return true;
  }

  return false;
}
