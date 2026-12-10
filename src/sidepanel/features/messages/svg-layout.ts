import { createSvgStepper } from './svg-stepper.ts';

type Box = { x: number; y: number; width: number; height: number };
type Axes = { x: number; y: number; scaleX: number; scaleY: number };
type StepRange = { first: number; last: number };
type Geometry = { box: Box; axes: Axes | null };
type CardBounds = Box & StepRange;
type Label = StepRange & { node: SVGTextElement; box: Box; fraction: number; size: number; scaleX: number };

const { MAX_SVG_STEPS, parseStepRange, parseSayStep } = createSvgStepper();
const GRAPHICS = 'text, path, rect, circle, ellipse, line, polyline, polygon, use';
const DEFINITIONS = new Set(['defs', 'symbol', 'marker', 'pattern', 'clippath', 'mask', 'filter']);
const TEXT_GAP = 6;
const MIN_FONT_SIZE = 11;
const AXIS_EPSILON = 1e-6;
const identityAxes: Axes = { x: 0, y: 0, scaleX: 1, scaleY: 1 };

export function parseViewBox(value: unknown): Box | null {
  const [x, y, width, height, extra] = String(value || '').trim().split(/[\s,]+/).map(Number);
  if (x === undefined || y === undefined || width === undefined || height === undefined || extra !== undefined
    || ![x, y, width, height, x + width, y + height].every(Number.isFinite) || width <= 0 || height <= 0) return null;
  return { x, y, width, height };
}

const right = (box: Box) => box.x + box.width;
const bottom = (box: Box) => box.y + box.height;
const tagOf = (node: Element) => node.tagName.toLowerCase();

function readGeometry(node: SVGGraphicsElement, inverse: DOMMatrix | null): Geometry | null {
  try {
    const local = node.getBBox?.();
    if (!local || ![local.x, local.y, right(local), bottom(local)].every(Number.isFinite)
      || local.width < 0 || local.height < 0 || !(local.width || local.height)) return null;
    if (!inverse) return { box: local, axes: identityAxes };
    const screen = node.getScreenCTM?.();
    if (!screen) return null;
    const { a, b, c, d, e, f } = inverse.multiply(screen);
    if (![a, b, c, d, e, f].every(Number.isFinite)) return null;
    const axes = a > 0 && d > 0 && Math.abs(b) < AXIS_EPSILON && Math.abs(c) < AXIS_EPSILON
      ? { x: e, y: f, scaleX: a, scaleY: d } : null;
    const x = a * local.x + c * local.y + e;
    const y = b * local.x + d * local.y + f;
    const dx = a * local.width, dy = d * local.height;
    const skewX = c * local.height, skewY = b * local.width;
    const box = { x: x + Math.min(0, dx) + Math.min(0, skewX), y: y + Math.min(0, dy) + Math.min(0, skewY),
      width: Math.abs(dx) + Math.abs(skewX), height: Math.abs(dy) + Math.abs(skewY) };
    return [box.x, box.y, right(box), bottom(box)].every(Number.isFinite) ? { box, axes } : null;
  } catch {
    // Detached, hidden and incomplete SVGs do not always have measurable geometry.
    return null;
  }
}

function hasAnimation(node: Element, style: CSSStyleDeclaration | undefined) {
  if (style?.animationName) return style.animationName.split(',').some(name => name.trim() !== 'none');
  for (const [, value] of (node.getAttribute('style') || '').matchAll(/(?:^|;)\s*(?:-webkit-)?animation(?:-name)?\s*:([^;]+)/gi)) {
    if (value?.trim() && !/^(?:none|initial|unset|revert(?:-layer)?)(?:\s*!\s*important)?$/i.test(value.trim())) return true;
  }
  return false;
}

function layoutState(svg: Element) {
  const cache = new Map<Element, { style?: CSSStyleDeclaration; steps: StepRange | null }>();
  const view = svg.ownerDocument.defaultView;
  function forNode(node: Element): { style?: CSSStyleDeclaration; steps: StepRange | null } {
    const saved = cache.get(node);
    if (saved) return saved;
    const parent = node !== svg && node.parentElement;
    const inherited = parent ? forNode(parent).steps : { first: 1, last: MAX_SVG_STEPS };
    const style = inherited ? view?.getComputedStyle?.(node) : undefined;
    let steps: StepRange | null = null;
    if (inherited && !DEFINITIONS.has(tagOf(node)) && !hasAnimation(node, style)
      && node.getAttribute('data-step-state') !== 'hidden' && node.getAttribute('data-say-state') !== 'hidden'
      && (style?.display || node.getAttribute('display')) !== 'none'
      && !['hidden', 'collapse'].includes(style?.visibility || node.getAttribute('visibility') || '')
      && (style?.opacity || node.getAttribute('opacity')) !== '0') {
      const range = parseStepRange(node.getAttribute('data-step'));
      const say = parseSayStep(node.getAttribute('data-say'));
      const sayState = node.getAttribute('data-say-state');
      const lastSayStep = say && sayState !== 'past' && sayState !== 'shown' ? say.step : MAX_SVG_STEPS;
      const first = Math.max(inherited.first, range?.start ?? 1, say?.step ?? 1);
      const last = Math.min(inherited.last, range?.end ?? MAX_SVG_STEPS, lastSayStep);
      if (first <= last) steps = { first, last };
    }
    const result = { style, steps };
    cache.set(node, result);
    return result;
  }
  return forNode;
}

function readLabel(node: SVGTextElement, geometry: Geometry, steps: StepRange, style?: CSSStyleDeclaration): Label | null {
  if (!geometry.axes || !geometry.box.height || !geometry.box.width || node.getAttribute('textLength') !== null
    || node.querySelector('textPath') || (style?.writingMode && !style.writingMode.startsWith('horizontal'))
    || node.getAttribute('rotate')) return null;
  // Explicitly positioned spans may be independent lines or glyph runs.
  for (const span of node.querySelectorAll('tspan')) {
    if (['x', 'y', 'dx', 'dy', 'rotate', 'textLength'].some(name => span.getAttribute(name) !== null)) return null;
  }
  const size = Number.parseFloat(style?.fontSize || node.getAttribute('font-size') || '');
  if (!Number.isFinite(size) || size <= 0) return null;
  const alignment = style?.textAnchor || node.getAttribute('text-anchor') || 'start';
  const rtl = style?.direction === 'rtl';
  const fraction = alignment === 'middle' ? 0.5 : (alignment === 'end') !== rtl ? 1 : 0;
  return { node, box: geometry.box, fraction, size, scaleX: geometry.axes.scaleX, ...steps };
}

const stepsIntersect = (a: StepRange, b: StepRange) => Math.max(a.first, b.first) <= Math.min(a.last, b.last);

function sharedRow(a: Label, b: Label) {
  const overlap = Math.min(bottom(a.box), bottom(b.box)) - Math.max(a.box.y, b.box.y);
  return stepsIntersect(a, b) && overlap > Math.min(a.box.height, b.box.height) * 0.5;
}

/** Allocate only the width each label can give up without moving its anchor. */
function fitRowLabels(labels: readonly Label[], widths: Map<Label, number>, minWidths: ReadonlyMap<Label, number>, onlyIfFits: boolean) {
  const sorted = [...labels].sort((a, b) => a.box.x - b.box.x);
  for (const [i, a] of sorted.entries()) {
    for (let j = i + 1; j < sorted.length; j += 1) {
      const b = sorted[j]!;
      if (right(a.box) + TEXT_GAP <= b.box.x) break;
      if (!sharedRow(a, b)) continue;
      const widthA = widths.get(a) ?? a.box.width;
      const widthB = widths.get(b) ?? b.box.width;
      const gap = right(a.box) - (a.box.width - widthA) * (1 - a.fraction) + TEXT_GAP
        - (b.box.x + (b.box.width - widthB) * b.fraction);
      if (gap <= AXIS_EPSILON) continue;
      const availableA = Math.max(0, widthA - (minWidths.get(a) ?? widthA));
      const availableB = Math.max(0, widthB - (minWidths.get(b) ?? widthB));
      const capacity = availableA * (1 - a.fraction) + availableB * b.fraction;
      if (capacity <= AXIS_EPSILON || (onlyIfFits && gap > capacity + AXIS_EPSILON)) continue;
      const share = Math.min(1, gap / capacity);
      if (a.fraction < 1 && availableA) widths.set(a, widthA - availableA * share);
      if (b.fraction > 0 && availableB) widths.set(b, widthB - availableB * share);
    }
  }
}

function containerLabelWidth(label: Label, cards: readonly CardBounds[]) {
  const { box, fraction } = label;
  const centerX = box.x + box.width / 2;
  const centerY = box.y + box.height / 2;
  const card = cards.find(rect => stepsIntersect(label, rect)
    && centerX >= rect.x && centerX <= right(rect) && centerY >= rect.y && centerY <= bottom(rect));
  if (!card || card.width <= TEXT_GAP * 2) return box.width;
  const anchor = box.x + box.width * fraction;
  const left = fraction ? (anchor - card.x - TEXT_GAP) / fraction : Infinity;
  const rightWidth = fraction < 1 ? (right(card) - TEXT_GAP - anchor) / (1 - fraction) : Infinity;
  return Math.min(box.width, left, rightWidth);
}

function coversViewBox(box: Box, view: Box) {
  return box.x <= view.x + 1 && box.y <= view.y + 1 && right(box) >= right(view) - 1 && bottom(box) >= bottom(view) - 1;
}

function expandViewBox(svg: Element, view: Box, geometries: ReadonlyMap<SVGGraphicsElement, Geometry>, backgrounds: ReadonlySet<SVGGraphicsElement>) {
  const overflow = { left: 0, right: 0, top: 0, bottom: 0 };
  for (const [node, { box }] of geometries) {
    if (backgrounds.has(node)) continue;
    const edges = { left: view.x - box.x, right: right(box) - right(view), top: view.y - box.y, bottom: bottom(box) - bottom(view) };
    if (Object.values(edges).some(amount => amount > 180)) continue;
    for (const edge of ['left', 'right', 'top', 'bottom'] as const) {
      if (edges[edge] > 2) overflow[edge] = Math.max(overflow[edge], edges[edge] + 12);
    }
  }
  if (!Object.values(overflow).some(Boolean)) return;
  const expanded = { x: view.x - overflow.left, y: view.y - overflow.top,
    width: view.width + overflow.left + overflow.right, height: view.height + overflow.top + overflow.bottom };
  // Keep a full-canvas backdrop aligned, including one with a local translate or scale.
  for (const node of backgrounds) {
    const geometry = geometries.get(node);
    if (!geometry?.axes || coversViewBox(geometry.box, expanded)) continue;
    const { box, axes } = geometry;
    const left = Math.min(box.x, expanded.x), top = Math.min(box.y, expanded.y);
    const values = { x: (left - axes.x) / axes.scaleX, y: (top - axes.y) / axes.scaleY,
      width: (Math.max(right(box), right(expanded)) - left) / axes.scaleX,
      height: (Math.max(bottom(box), bottom(expanded)) - top) / axes.scaleY };
    if (!Object.values(values).every(Number.isFinite)) continue;
    for (const [property, value] of Object.entries(values)) {
      node.setAttribute(property, String(value));
      node.style?.setProperty?.(property, `${value}px`, node.style.getPropertyPriority?.(property));
    }
  }
  svg.setAttribute('viewBox', Object.values(expanded).join(' '));
}

/** One measured pass over the visible, static stage. Geometry is in root SVG units. */
export function polishSvgLayout(svg: Element) {
  if (!svg.isConnected || svg.getAttribute('data-svg-polished') === 'true') return;
  const root = svg as SVGGraphicsElement;
  if (typeof root.getBBox !== 'function') return;
  let inverse: DOMMatrix | null;
  try {
    if (svg.getClientRects && !svg.getClientRects().length) return;
    inverse = root.getScreenCTM?.()?.inverse() ?? null;
    if (typeof root.getScreenCTM === 'function' && !inverse) return;
  } catch {
    return;
  }

  const stateFor = layoutState(svg);
  const view = parseViewBox(svg.getAttribute('viewBox'));
  const geometries = new Map<SVGGraphicsElement, Geometry>();
  const backgrounds = new Set<SVGGraphicsElement>();
  const cardsByParent = new Map<Element | null, CardBounds[]>();
  const labels: Label[] = [];
  for (const node of svg.querySelectorAll<SVGGraphicsElement>(GRAPHICS)) {
    const { steps, style } = stateFor(node);
    if (!steps) continue;
    const tag = tagOf(node);
    if (tag === 'text' && [...node.querySelectorAll('tspan, textPath')].some(child => !stateFor(child).steps)) continue;
    const geometry = readGeometry(node, inverse);
    if (!geometry) continue;
    geometries.set(node, geometry);
    if (tag === 'rect' && geometry.axes) {
      if (view && node.parentElement === svg && coversViewBox(geometry.box, view)) {
        backgrounds.add(node);
      } else {
        const parent = node.parentElement;
        const cards = cardsByParent.get(parent) || [];
        cards.push({ ...geometry.box, ...steps });
        cardsByParent.set(parent, cards);
      }
    } else if (tag === 'text') {
      const label = readLabel(node as SVGTextElement, geometry, steps, style);
      if (label) labels.push(label);
    }
  }

  for (const cards of cardsByParent.values()) cards.sort((a, b) => a.width * a.height - b.width * b.height);
  const widths = new Map<Label, number>();
  const minWidths = new Map<Label, number>();
  for (const label of labels) {
    const available = containerLabelWidth(label, cardsByParent.get(label.node.parentElement) || []);
    const constrained = available < label.box.width;
    const minWidth = label.box.width * Math.min(1, Math.max(MIN_FONT_SIZE / label.size, constrained ? 0.8 : 0.78));
    minWidths.set(label, minWidth);
    if (constrained) widths.set(label, Math.max(minWidth, available));
  }
  fitRowLabels(labels, widths, minWidths, false);
  for (const [label, width] of widths) {
    if (width >= label.box.width || !width) continue;
    const size = Math.ceil((label.size * width / label.box.width) * 1000) / 1000;
    if (size < label.size) label.node.style?.setProperty?.('font-size', `${size}px`, label.node.style.getPropertyPriority?.('font-size'));
  }

  // Measure after the font writes so the optional length adjustment uses actual glyph bounds.
  const resized: Label[] = [];
  for (const label of labels) {
    const geometry = widths.has(label) ? readGeometry(label.node, inverse) : geometries.get(label.node);
    if (!geometry) continue;
    geometries.set(label.node, geometry);
    resized.push({ ...label, box: geometry.box });
  }
  const lengths = new Map<Label, number>();
  fitRowLabels(resized, lengths, new Map(resized.map(label => [label, label.box.width * 0.86])), true);
  for (const [label, width] of lengths) {
    label.node.setAttribute('textLength', String(width / label.scaleX));
    label.node.setAttribute('lengthAdjust', 'spacingAndGlyphs');
  }
  for (const label of lengths.keys()) {
    const geometry = readGeometry(label.node, inverse);
    if (geometry) geometries.set(label.node, geometry);
  }
  if (view) expandViewBox(svg, view, geometries, backgrounds);
  svg.setAttribute('data-svg-polished', 'true');
}
