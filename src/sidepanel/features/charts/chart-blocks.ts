/**
 * Global Paper & Ink Chart Block decorator, lazy ECharts lifecycle manager,
 * theme observer, and card action / lightbox dialog controller.
 *
 * Keeps ZERO top-level static imports from `echarts-runtime.js` (and `echarts/*`)
 * so Vite places Apache ECharts in an isolated async chunk loaded only when a
 * conversation message actually renders a chart.
 */

import { awaitWithTimeout } from '../../../utils/abortable.ts';
import { icon } from '../../icons.ts';
import { showCopied } from '../messages/copy-feedback.ts';
import { chartKindLabel, gaugeGridColumns, parseAsciiBarChartSpec, parseChartSpec, recommendedChartHeight } from './chart-spec.ts';
import { resolveChartPalette } from './chart-option.ts';


import type { ChartSpec } from './chart-spec.ts';
import type { mountEChartInstance, renderEChartSvgString } from './echarts-runtime.ts';

type ChartRuntime = Pick<typeof import('./echarts-runtime.ts'), 'mountEChartInstance'>;
type RuntimeLoader = () => Promise<ChartRuntime>;
type ChartInstance = ReturnType<typeof mountEChartInstance>;
type ChartContainer = Element | DocumentFragment;
type Timer = ReturnType<typeof setTimeout>;
type RenderOptions = { exportMode?: boolean | 'html'; renderStaticSvg?: typeof renderEChartSvgString | null };
type CardOptions = RenderOptions & { rawSource?: string; sourceNode?: Node | null };
type ActionOptions = { writeText?: (text: string) => unknown; notify?: (message: string, kind?: string) => void; loadRuntime?: RuntimeLoader };
interface MountedChart {
  instance: ChartInstance;
  spec: ChartSpec;
  hash: string;
  themeKey: string;
  observer: ResizeObserver | null;
  rafId: number | null;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const defaultLoadRuntime = () => import('./echarts-runtime.ts');

/**
 * Mounted live ECharts instances keyed by stage element.
 * Owners dispose discarded messages and individual reconciled stages.
 * The document observer only reacts to changes of the root theme attributes.
 */
const mountedCharts = new Map<HTMLElement, MountedChart>();
const observedDocuments = new WeakSet<Document>();
const boundEllipsisContainers = new WeakSet<ChartContainer>();
const boundEllipsisDocs = new WeakSet<Document>();
let sharedChartTip: HTMLElement | null = null;
let sharedChartTipTarget: HTMLElement | null = null;
let sharedChartTipTimer: Timer | null = null;
let activeChartDialog: HTMLDialogElement | null = null;

function hashString(text: unknown): string {
  let h = 2166136261;
  const s = String(text || '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function decodeXmlEntities(text: unknown): string {
  return String(text || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function createSvgNode(doc: Document, tag: string): Element {
  return typeof doc.createElementNS === 'function'
    ? doc.createElementNS(SVG_NS, tag)
    : doc.createElement(tag);
}

function buildSvgElementFallback(doc: Document, svgMarkup: string): Element | null {
  const cleanMarkup = String(svgMarkup || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  const tokenRe = /<!--[\s\S]*?-->|<\/([a-zA-Z_][\w:-]*)\s*>|<([a-zA-Z_][\w:-]*)((?:\s+[a-zA-Z_:][\w:.-]*\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  const root = doc.createDocumentFragment();
  const stack: (DocumentFragment | Element)[] = [root];
  const attrRe = /([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match;
  while ((match = tokenRe.exec(cleanMarkup)) !== null) {
    if (match[1]) {
      if (stack.length > 1) stack.pop();
    } else if (match[2]) {
      const el = createSvgNode(doc, match[2]);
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
      if (parent && parent !== root && typeof doc.createTextNode === 'function') {
        parent.append(doc.createTextNode(text));
      }
    }
  }
  return root.firstElementChild || null;
}

function parseSvgToNode(doc: Document, svgMarkup: string): Element | null {
  if ((doc.defaultView as (Window & typeof globalThis) | null)?.DOMParser) {
    try {
      const parsed = new (doc.defaultView as Window & typeof globalThis).DOMParser().parseFromString(svgMarkup, 'image/svg+xml');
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

function makeActionButton(doc: Document, { action, iconName, label, title }: { action: string; iconName: string; label: string; title?: string }): HTMLButtonElement {
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.className = 'unk-chart-btn';
  btn.dataset.action = action;
  btn.title = title || label;
  btn.setAttribute('aria-label', title || label);
  btn.innerHTML = icon(iconName);
  const span = doc.createElement('span');
  span.textContent = label;
  btn.append(span);
  return btn;
}

function buildStreamingChartSkeleton(doc: Document): HTMLDivElement {
  const box = doc.createElement('div');
  box.className = 'unk-chart-skeleton';
  box.dataset.chartDecoration = 'true';
  box.setAttribute('aria-label', '正在绘制数据图表');
  const label = doc.createElement('span');
  label.className = 'unk-chart-skeleton-label';
  label.textContent = '正在绘制数据图表…';
  const bars = doc.createElement('div');
  bars.className = 'unk-chart-skeleton-bars';
  for (let i = 0; i < 5; i++) bars.append(doc.createElement('i'));
  box.append(label, bars);
  return box;
}

function readStageSpec(stage: HTMLElement | null | undefined): ChartSpec | null {
  const raw = stage?.dataset?.chartSpec || stage?.getAttribute?.('data-chart-spec') || '';
  if (!raw) return null;
  try {
    return JSON.parse(raw) as ChartSpec;
  } catch {
    return parseChartSpec(raw);
  }
}

/**
 * Build a complete `<figure class="unk-chart-card">` element for a normalized chart spec.
 * Shared cleanly by live message decoration, Fund Mode table synthesis, and static export.
 */
export function buildChartCardElement(doc: Document, spec: ChartSpec, {
  rawSource = '',
  sourceNode = null,
  exportMode = false,
  renderStaticSvg = null,
}: CardOptions = {}): HTMLElement {
  const specJson = JSON.stringify(spec);
  const chartHash = hashString(`${spec.type}:${specJson}`);
  const height = recommendedChartHeight(spec);
  const kind = chartKindLabel(spec);

  const figure = doc.createElement('figure');
  figure.className = `unk-chart-card is-${spec.type}`;
  figure.dataset.chartDecoration = 'true';
  figure.dataset.chartType = spec.type;
  figure.dataset.chartHash = chartHash;

  const header = doc.createElement('div');
  header.className = 'unk-chart-header';

  const headerTop = doc.createElement('div');
  headerTop.className = 'unk-chart-header-top';

  const titleRow = doc.createElement('div');
  titleRow.className = 'unk-chart-title-row';

  const badge = doc.createElement('span');
  badge.className = 'unk-chart-badge';
  badge.textContent = kind;
  titleRow.append(badge);

  if (spec.title) {
    const titleEl = doc.createElement('div');
    titleEl.className = 'unk-chart-title';
    titleEl.textContent = spec.title;
    titleEl.title = spec.title;
    titleEl.dataset.chartEllipsis = 'true';
    titleRow.append(titleEl);
  }
  headerTop.append(titleRow);

  const rawText = rawSource || JSON.stringify(spec, null, 2);

  if (!exportMode) {
    const actions = doc.createElement('div');
    actions.className = 'unk-chart-actions';

    const toggleBtn = makeActionButton(doc, {
      action: 'toggle-chart-source',
      iconName: 'article',
      label: '源码',
      title: '切换图表配置与视图',
    });
    toggleBtn.setAttribute('aria-pressed', 'false');

    const copyBtn = makeActionButton(doc, {
      action: 'copy-chart-source',
      iconName: 'copy',
      label: '复制',
      title: '复制图表 JSON 配置',
    });

    const expandBtn = makeActionButton(doc, {
      action: 'expand-chart',
      iconName: 'maximize',
      label: '放大',
      title: '放大交互查看图表',
    });

    actions.append(toggleBtn, copyBtn, expandBtn);
    headerTop.append(actions);
  }

  header.append(headerTop);

  if (spec.subtitle) {
    const subEl = doc.createElement('div');
    subEl.className = 'unk-chart-subtitle';
    subEl.textContent = spec.subtitle;
    subEl.title = spec.subtitle;
    subEl.dataset.chartEllipsis = 'true';
    header.append(subEl);
  }

  const stage = doc.createElement('div');
  stage.className = 'unk-chart-stage';
  stage.dataset.chartStage = 'true';
  stage.dataset.chartHash = chartHash;
  stage.dataset.chartSpec = specJson;
  if (!exportMode) {
    stage.style.height = `${height}px`;
  }

  if (exportMode && typeof renderStaticSvg === 'function') {
    const palette = resolveChartPalette(doc, { exportMode: true });
    let svgString = '';
    try {
      svgString = renderStaticSvg(spec, { width: 660, height, palette }) || '';
    } catch {
      svgString = '';
    }
    const svgNode = svgString ? parseSvgToNode(doc, svgString) : null;
    if (svgNode) {
      svgNode.classList?.add('unk-chart-svg');
      svgNode.removeAttribute('width');
      svgNode.removeAttribute('height');
      stage.append(svgNode);
    } else {
      const note = doc.createElement('p');
      note.className = 'unk-chart-fallback';
      note.textContent = '图表导出渲染不可用';
      stage.append(note);
    }
  }

  figure.append(header, stage);

  if (spec.source || (!exportMode && spec.type === 'scatter' && spec.totalPoints > 24)) {
    const footer = doc.createElement('div');
    footer.className = 'unk-chart-footer';
    footer.textContent = spec.source || '部分密集点可悬停查看详情';
    figure.append(footer);
  }

  if (!exportMode) {
    const sourceBox = doc.createElement('div');
    sourceBox.className = 'unk-chart-source';
    sourceBox.hidden = true;
    if (sourceNode) {
      sourceBox.append(sourceNode);
    } else {
      const pre = doc.createElement('pre');
      const code = doc.createElement('code');
      code.className = 'language-chart';
      code.textContent = rawText;
      pre.append(code);
      sourceBox.append(pre);
    }
    figure.append(sourceBox);
  }

  return figure;
}

function elementSiblings(node: Element): Element[] {
  if (node?.parentNode?.children) return [...node.parentNode.children];
  if (node?.parentNode?.childNodes) return [...node.parentNode.childNodes].filter((n): n is ChildNode & Element => n?.nodeType === 1);
  return [];
}

function prevElement(node: Element): Element | null {
  if (node?.previousElementSibling !== undefined) return node.previousElementSibling;
  const siblings = elementSiblings(node);
  const idx = siblings.indexOf(node);
  return idx > 0 ? siblings[idx - 1]! : null;
}

function nextElement(node: Element): Element | null {
  if (node?.nextElementSibling !== undefined) return node.nextElementSibling;
  const siblings = elementSiblings(node);
  const idx = siblings.indexOf(node);
  return idx >= 0 && idx < siblings.length - 1 ? siblings[idx + 1]! : null;
}

function asciiFallbackTitle(pre: Element): string {
  const prev = prevElement(pre);
  if (!prev) return '';
  const text = String(prev.textContent || '').replace(/\s+/g, ' ').trim();
  if (!text || text.length > 80) return '';
  if (/^H[1-6]$/.test(prev.tagName || '')) return text;
  if (prev.tagName === 'P' && !/[。；]$/.test(text)) return text;
  return '';
}

function isAsciiBarStreaming(pre: Element, raw: string): boolean {
  const next = nextElement(pre);
  const atTail = !next || next.classList?.contains('streaming-cursor');
  if (!atTail) return false;
  const lines = String(raw || '').split(/\r?\n/).filter(line => /[█▓▒▉▊▋▌▍▎▏]/.test(line));
  return lines.length >= 2;
}

/**
 * Transform `<pre><code class="language-chart">` and `<pre><code class="language-fund-chart">`
 * fences (as well as Unicode block-bar plaintext blocks) inside a rendered Markdown fragment
 * into ECharts cards (or streaming placeholders).
 */
export function decorateChartBlocks(fragment: ChartContainer | null | undefined, {
  streaming = false,
  exportMode = false,
  renderStaticSvg = null,
}: RenderOptions & { streaming?: boolean } = {}): void {
  if (!fragment?.querySelectorAll) return;
  const doc = fragment.ownerDocument || globalThis.document;
  for (const code of [...fragment.querySelectorAll<HTMLElement>('pre > code')]) {
    const cls = code.className || '';
    const isExplicitChart = /\blanguage-(?:chart|fund-chart)\b/i.test(cls);
    const isPlaintextBlock = !cls.trim() || /\blanguage-(?:text|plaintext|txt|ascii)\b/i.test(cls);
    if (!isExplicitChart && !isPlaintextBlock) continue;
    const pre = code.parentElement;
    if (!pre || pre.parentNode === null || pre.closest?.('.unk-chart-source')) continue;
    const raw = code.textContent || '';
    if (!raw.trim()) continue;

    if (!isExplicitChart) {
      if (streaming && isAsciiBarStreaming(pre, raw)) {
        pre.replaceWith(buildStreamingChartSkeleton(doc));
        continue;
      }
      const spec = parseAsciiBarChartSpec(raw, { fallbackTitle: asciiFallbackTitle(pre) });
      if (!spec) continue;
      const placeholder = doc.createElement('div');
      pre.replaceWith(placeholder);
      const card = buildChartCardElement(doc, spec, {
        rawSource: raw,
        sourceNode: exportMode ? null : pre,
        exportMode,
        renderStaticSvg,
      });
      placeholder.replaceWith(card);
      continue;
    }

    const spec = parseChartSpec(raw);
    if (!spec) {
      if (streaming) pre.replaceWith(buildStreamingChartSkeleton(doc));
      continue;
    }

    const placeholder = doc.createElement('div');
    pre.replaceWith(placeholder);
    const card = buildChartCardElement(doc, spec, {
      rawSource: raw,
      sourceNode: exportMode ? null : pre,
      exportMode,
      renderStaticSvg,
    });
    placeholder.replaceWith(card);
  }
}

/**
 * Preserve live mounted ECharts SVG subtrees across streaming `syncChildren` DOM reconciliation
 * so completed charts above an actively streaming paragraph never flicker or tear down.
 */
export function preserveMountedCharts(container: ChartContainer | null | undefined, nextFragment: ChartContainer | null | undefined): HTMLElement[] {
  if (!container?.querySelectorAll || !nextFragment?.querySelectorAll) return [];
  const prevStages = [...container.querySelectorAll<HTMLElement>('[data-chart-stage="true"]')];
  if (!prevStages.length) return prevStages;
  const nextStages = [...nextFragment.querySelectorAll<HTMLElement>('[data-chart-stage="true"]')];

  const used = new Set();
  for (const nextStage of nextStages) {
    const nextHash = nextStage.dataset?.chartHash;
    if (!nextHash) continue;
    const match = prevStages.find((prev) => {
      if (used.has(prev)) return false;
      const entry = mountedCharts.get(prev);
      if (!entry) return false;
      return prev.dataset?.chartHash === nextHash
        && Boolean(prev.getAttribute?.('_echarts_instance_'))
        && Boolean(prev.firstElementChild);
    });
    if (!match) continue;
    used.add(match);
    nextStage.setAttribute('_echarts_instance_', match.getAttribute('_echarts_instance_')!);
    const prevStyle = match.getAttribute?.('style');
    if (prevStyle) nextStage.setAttribute('style', prevStyle);
    while (match.firstChild) {
      nextStage.append(match.firstChild);
    }
  }
  return prevStages;
}

function disposeEntry(stageEl: HTMLElement, entry: MountedChart | null | undefined): void {
  try {
    entry?.observer?.disconnect?.();
  } catch {}
  try {
    if (entry?.rafId != null) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(entry.rafId);
      else clearTimeout(entry.rafId);
    }
  } catch {}
  try {
    entry?.instance?.dispose?.();
  } catch {}
  mountedCharts.delete(stageEl);
}

/** Dispose stages removed or repurposed by the current message reconciliation. */
export function disposeReplacedCharts(stages: Iterable<HTMLElement>): void {
  for (const stage of stages) {
    const entry = mountedCharts.get(stage);
    if (entry && (!stage.isConnected || stage.dataset.chartStage !== 'true')) disposeEntry(stage, entry);
  }
}

/** Dispose all mounted chart instances under `container`. */
export function disposeChartsIn(container: ChartContainer | null | undefined): void {
  if (!container?.querySelectorAll) return;
  for (const stageEl of container.querySelectorAll<HTMLElement>('[data-chart-stage="true"]')) {
    const entry = mountedCharts.get(stageEl);
    if (entry) disposeEntry(stageEl, entry);
  }
}

function measureStageSize(stage: HTMLElement, spec: ChartSpec) {
  const rect = stage.getBoundingClientRect?.();
  const cs = stage.ownerDocument?.defaultView?.getComputedStyle?.(stage);
  const padX = cs ? (Number.parseFloat(cs.paddingLeft) || 0) + (Number.parseFloat(cs.paddingRight) || 0) : 0;
  const rawWidth = stage.clientWidth || rect?.width || 420;
  const width = Math.max(220, Math.floor(rawWidth - padX));
  const height = recommendedChartHeight(spec, width);
  stage.style.height = `${height}px`;
  return { width, height };
}

function hideChartEllipsisTip() {
  if (sharedChartTipTimer !== null) {
    clearTimeout(sharedChartTipTimer);
    sharedChartTipTimer = null;
  }
  sharedChartTipTarget = null;
  if (sharedChartTip) sharedChartTip.hidden = true;
}

function showChartEllipsisTip(target: HTMLElement | null): void {
  if (!target?.isConnected) return;
  if (!((target.scrollWidth || 0) > (target.clientWidth || 0) + 1)) {
    hideChartEllipsisTip();
    return;
  }
  const text = String(target.textContent || '').trim();
  if (!text) {
    hideChartEllipsisTip();
    return;
  }
  const doc = target.ownerDocument || globalThis.document;
  if (!sharedChartTip || sharedChartTip.ownerDocument !== doc) {
    sharedChartTip?.remove?.();
    sharedChartTip = doc.createElement('div');
    sharedChartTip.className = 'unk-chart-ellipsis-tip';
    sharedChartTip.setAttribute('role', 'tooltip');
    sharedChartTip.hidden = true;
    doc.body?.append(sharedChartTip);
  }
  sharedChartTip.textContent = text;
  sharedChartTip.hidden = false;

  const win = doc.defaultView;
  const vw = win?.innerWidth || 440;
  const vh = win?.innerHeight || 720;
  const rect = target.getBoundingClientRect?.();
  const tipRect = sharedChartTip.getBoundingClientRect?.();
  if (!rect || !tipRect) return;

  const pad = 10;
  let left = rect.left + rect.width / 2 - tipRect.width / 2;
  left = Math.max(pad, Math.min(vw - tipRect.width - pad, left));
  let top = rect.top - tipRect.height - 6;
  if (top < pad) top = rect.bottom + 6;
  if (top + tipRect.height > vh - pad) top = Math.max(pad, vh - tipRect.height - pad);
  sharedChartTip.style.left = `${Math.round(left)}px`;
  sharedChartTip.style.top = `${Math.round(top)}px`;
}

function bindChartEllipsisTooltips(container: ChartContainer | null): void {
  if (!container || boundEllipsisContainers.has(container) || typeof container.addEventListener !== 'function') {
    return;
  }
  boundEllipsisContainers.add(container);

  const scheduleTip = (target: Element | null) => {
    const el = target?.closest?.<HTMLElement>('[data-chart-ellipsis="true"]');
    if (!el) {
      if (sharedChartTipTarget) hideChartEllipsisTip();
      return;
    }
    if (el === sharedChartTipTarget && sharedChartTip && !sharedChartTip.hidden) return;
    if (sharedChartTipTimer !== null) clearTimeout(sharedChartTipTimer);
    sharedChartTipTarget = el;
    sharedChartTipTimer = setTimeout(() => {
      sharedChartTipTimer = null;
      if (sharedChartTipTarget === el && el.isConnected) showChartEllipsisTip(el);
    }, 120);
  };

  container.addEventListener('pointerover', (event) => scheduleTip(event.target as Element | null));
  container.addEventListener('focusin', (event) => scheduleTip(event.target as Element | null));
  container.addEventListener('pointerout', (event) => {
    if (!sharedChartTipTarget) return;
    const next = ((event as PointerEvent).relatedTarget as Element | null)?.closest?.('[data-chart-ellipsis="true"]');
    if (next !== sharedChartTipTarget) hideChartEllipsisTip();
  });
  container.addEventListener('focusout', hideChartEllipsisTip);
  container.addEventListener('scroll', hideChartEllipsisTip, { capture: true, passive: true });
  container.addEventListener('pointerdown', hideChartEllipsisTip, { capture: true });

  const doc = container.ownerDocument;
  if (doc && !boundEllipsisDocs.has(doc) && typeof doc.addEventListener === 'function') {
    boundEllipsisDocs.add(doc);
    doc.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') hideChartEllipsisTip();
    });
  }
}

function ensureChartObserver(doc: Document | null | undefined): void {
  if (!doc?.documentElement || observedDocuments.has(doc)) return;
  const MutationObs = (doc.defaultView as (Window & typeof globalThis) | null)?.MutationObserver || globalThis.MutationObserver;
  if (typeof MutationObs !== 'function') return;
  observedDocuments.add(doc);

  const observer = new MutationObs(() => {
    if (!mountedCharts.size) return;
    const palette = resolveChartPalette(doc, { exportMode: false });
    for (const [stageEl, entry] of mountedCharts) {
      if (!stageEl.isConnected || stageEl.ownerDocument !== doc || entry.themeKey === palette.themeKey) continue;
      const dims = measureStageSize(stageEl, entry.spec);
      entry.instance.update(entry.spec, palette, dims);
      entry.themeKey = palette.themeKey;
    }
  });

  observer.observe(doc.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme', 'data-accent'],
  });
}

function renderStageError(doc: Document, stage: HTMLElement, message: string): void {
  stage.replaceChildren();
  const note = doc.createElement('p');
  note.className = 'unk-chart-fallback';
  note.textContent = message;
  stage.append(note);
}

/**
 * Lazily load Apache ECharts (only when at least one `[data-chart-stage="true"]` exists
 * inside `container`) and mount/update responsive SVG charts with theme reactivity.
 */
export async function mountChartBlocks(container: ChartContainer | null | undefined, { loadRuntime = defaultLoadRuntime }: Pick<ActionOptions, 'loadRuntime'> = {}): Promise<void> {
  if (!container?.querySelectorAll) return;

  const stages = [...container.querySelectorAll<HTMLElement>('[data-chart-stage="true"]')];
  if (!stages.length) return;
  bindChartEllipsisTooltips(container);

  let runtime;
  try {
    runtime = await loadRuntime();
  } catch {
    const doc = container.ownerDocument || globalThis.document;
    for (const stage of stages) {
      if (stage.isConnected) {
        renderStageError(doc, stage, '图表组件加载失败，可点击右上角「源码」查看原始数据。');
      }
    }
    return;
  }

  const doc = container.ownerDocument || globalThis.document;
  ensureChartObserver(doc);
  const palette = resolveChartPalette(doc, { exportMode: false });

  for (const stage of stages) {
    if (!stage.isConnected) continue;
    const spec = readStageSpec(stage);
    if (!spec) continue;
    const hash = stage.dataset?.chartHash || '';
    const existing = mountedCharts.get(stage);
    const hasIntactDom = Boolean(stage.getAttribute?.('_echarts_instance_') && stage.firstElementChild);

    if (existing && hasIntactDom) {
      if (existing.hash === hash && existing.themeKey === palette.themeKey) {
        continue;
      }
      const dims = measureStageSize(stage, spec);
      existing.instance.update(spec, palette, dims);
      existing.spec = spec;
      existing.hash = hash;
      existing.themeKey = palette.themeKey;
      continue;
    }

    if (existing) {
      disposeEntry(stage, existing);
    }

    stage.replaceChildren();
    stage.removeAttribute?.('_echarts_instance_');
    const dims = measureStageSize(stage, spec);

    let instance;
    try {
      instance = runtime.mountEChartInstance(stage, spec, palette, dims);
    } catch {
      renderStageError(doc, stage, '当前图表渲染异常，可点击右上角「源码」查看数据。');
      continue;
    }

    const entry: MountedChart = {
      instance,
      spec,
      hash,
      themeKey: palette.themeKey,
      observer: null,
      rafId: null,
    };

    const ResizeObs = (doc.defaultView as (Window & typeof globalThis) | null)?.ResizeObserver || globalThis.ResizeObserver;
    if (typeof ResizeObs === 'function') {
      const resizeObserver = new ResizeObs(() => {
        if (!stage.isConnected) {
          disposeEntry(stage, entry);
          return;
        }
        if (entry.rafId != null) return;
        const scheduleFrame = typeof requestAnimationFrame === 'function'
          ? requestAnimationFrame
          : (cb: () => void) => setTimeout(cb, 16);
        entry.rafId = scheduleFrame(() => {
          entry.rafId = null;
          if (!stage.isConnected || stage.closest?.('[hidden]')) return;
          const nextDims = measureStageSize(stage, entry.spec);
          entry.instance.resize(nextDims);
        });
      });
      resizeObserver.observe(stage);
      entry.observer = resizeObserver;
    }

    mountedCharts.set(stage, entry);
  }
}

async function openChartPreview(triggerButton: HTMLElement, { writeText, notify, loadRuntime = defaultLoadRuntime }: ActionOptions = {}): Promise<HTMLDialogElement | null> {
  const card = triggerButton?.closest?.('.unk-chart-card');
  const stage = card?.querySelector<HTMLElement>('[data-chart-stage="true"]');
  const spec = readStageSpec(stage);
  if (!card || !stage || !spec) return null;

  const doc = triggerButton.ownerDocument || globalThis.document;
  if (activeChartDialog?.isConnected) {
    activeChartDialog.close?.();
    activeChartDialog.remove();
    activeChartDialog = null;
  }

  const titleText = spec.title || chartKindLabel(spec);
  const sourceText = card.querySelector('.unk-chart-source code')?.textContent || JSON.stringify(spec, null, 2);

  const dialog = doc.createElement('dialog');
  dialog.className = 'unk-chart-preview-dialog';
  dialog.setAttribute('aria-label', `${titleText}放大视图`);

  const shell = doc.createElement('div');
  shell.className = 'unk-chart-preview-shell';

  const header = doc.createElement('header');
  header.className = 'unk-chart-preview-header';

  const titleGroup = doc.createElement('div');
  titleGroup.className = 'unk-chart-preview-title';
  const badge = doc.createElement('span');
  badge.className = 'unk-chart-badge';
  badge.textContent = chartKindLabel(spec);
  const strong = doc.createElement('strong');
  strong.textContent = titleText;
  titleGroup.append(badge, strong);

  const actions = doc.createElement('div');
  actions.className = 'unk-chart-preview-actions';

  if (typeof writeText === 'function' && sourceText) {
    const copyBtn = doc.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'unk-chart-btn';
    copyBtn.innerHTML = `${icon('copy')}<span>复制配置</span>`;
    copyBtn.addEventListener('click', async () => {
      try {
        await awaitWithTimeout(writeText(sourceText), { timeoutMs: 3000, message: '复制等待超时，请检查剪贴板。' });
        showCopied(copyBtn, { lock: true });
      } catch (err) {
        notify?.((err as Error | null | undefined)?.message || '复制失败，请手动复制。', 'error');
      }
    });
    actions.append(copyBtn);
  }

  const closeBtn = doc.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'icon-button';
  closeBtn.title = '关闭 (Esc)';
  closeBtn.setAttribute('aria-label', '关闭图表放大视图');
  closeBtn.innerHTML = icon('close');
  actions.append(closeBtn);

  header.append(titleGroup, actions);

  const viewport = doc.createElement('div');
  viewport.className = 'unk-chart-preview-viewport';
  const previewStage = doc.createElement('div');
  previewStage.className = 'unk-chart-preview-stage';
  viewport.append(previewStage);

  shell.append(header, viewport);
  dialog.append(shell);
  doc.body.append(dialog);
  activeChartDialog = dialog;

  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
  closeBtn.focus?.();

  let previewInstance: ChartInstance | null = null;
  let previewObserver: ResizeObserver | null = null;
  let closed = false;

  const cleanup = () => {
    closed = true;
    try { previewObserver?.disconnect?.(); } catch {}
    try { previewInstance?.dispose?.(); } catch {}
    previewObserver = null;
    previewInstance = null;
    if (activeChartDialog === dialog) activeChartDialog = null;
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

  try {
    const runtime = await loadRuntime();
    if (closed || !dialog.isConnected) return dialog;
    const rect = previewStage.getBoundingClientRect?.();
    const width = Math.max(360, Math.round(previewStage.clientWidth || rect?.width || 720));
    const height = Math.max(320, Math.round(previewStage.clientHeight || rect?.height || 460));
    const palette = resolveChartPalette(doc, { exportMode: false });
    previewInstance = runtime.mountEChartInstance(previewStage, spec, palette, { width, height });

    const ResizeObs = (doc.defaultView as (Window & typeof globalThis) | null)?.ResizeObserver || globalThis.ResizeObserver;
    if (typeof ResizeObs === 'function') {
      previewObserver = new ResizeObs(() => {
        if (closed || !previewStage.isConnected) return;
        const r = previewStage.getBoundingClientRect?.();
        const w = Math.round(previewStage.clientWidth || r?.width || 0);
        const h = Math.round(previewStage.clientHeight || r?.height || 0);
        if (w > 0 && h > 0) previewInstance!.resize({ width: w, height: h });
      });
      previewObserver.observe(previewStage);
    }
  } catch {
    if (!closed && previewStage.isConnected) {
      renderStageError(doc, previewStage, '放大图表加载失败，请重试。');
    }
  }

  return dialog;
}

/** Handle delegated toolbar button clicks on `.unk-chart-card` (toggle source, copy, expand). */
export async function handleChartAction(button: HTMLButtonElement, { writeText, notify, loadRuntime = defaultLoadRuntime }: ActionOptions = {}): Promise<boolean> {
  const action = button?.dataset?.action;
  if (!action) return false;
  const card = button.closest?.('.unk-chart-card');
  if (!card) return false;

  if (action === 'toggle-chart-source') {
    const stage = card.querySelector<HTMLElement>('[data-chart-stage="true"]');
    const sourceBox = card.querySelector<HTMLElement>('.unk-chart-source');
    if (!stage || !sourceBox) return false;
    const showingSource = sourceBox.hidden;
    sourceBox.hidden = !showingSource;
    stage.hidden = showingSource;
    button.setAttribute('aria-pressed', showingSource ? 'true' : 'false');
    const label = button.querySelector('span');
    if (label) label.textContent = showingSource ? '图表' : '源码';
    if (!showingSource) {
      const entry = mountedCharts.get(stage);
      if (entry) {
        const dims = measureStageSize(stage, entry.spec);
        entry.instance.resize(dims);
      } else {
        void mountChartBlocks(card, { loadRuntime });
      }
    }
    return true;
  }

  if (action === 'copy-chart-source') {
    const code = card.querySelector('.unk-chart-source code');
    const text = code?.textContent;
    if (!text || button.disabled || button.dataset?.copied === 'true') return true;
    try {
      await awaitWithTimeout(writeText!(text), { timeoutMs: 3000, message: '复制等待超时，请检查剪贴板。' });
      if (button.isConnected && !button.closest?.('[inert]')) showCopied(button, { lock: true });
    } catch (error) {
      if (button.isConnected && !button.closest?.('[inert]')) {
        notify?.((error as Error | null | undefined)?.name === 'TimeoutError' ? (error as Error).message : '复制失败，请手动复制配置。', 'error');
      }
    }
    return true;
  }

  if (action === 'expand-chart') {
    await openChartPreview(button, { writeText, notify, loadRuntime });
    return true;
  }

  return false;
}
