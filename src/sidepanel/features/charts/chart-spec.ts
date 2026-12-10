/**
 * Normalized chart specification parser, validator, height heuristic, and
 * plain-text serializer shared by live ECharts rendering, copy-text, and export.
 *
 * Pure ES module with zero DOM or ECharts dependencies so prompt layers,
 * exporters, and unit tests stay lightweight.
 */


type ChartMetadata = { title: string; subtitle: string; source: string };
type UnitMetadata = ChartMetadata & { unit: string; unitExplicit: boolean };
type ChartItem = { label: string; value: number; note: string; tone: string };
type ScaleIndicators = { min: number; max: number };
type SignedIndicators = { colorBySign: boolean; hasNegative: boolean; hasPositive: boolean };
type CategorySeries = { name: string; values: (number | null)[]; dashed?: boolean; area?: boolean;
  smooth?: boolean; yAxisIndex?: number; stack?: string };
export type CategorySpec = ChartMetadata & SignedIndicators & {
  type: 'line' | 'bar'; unit: string; minVal: number; maxVal: number; labels: string[]; series: CategorySeries[];
  yLabel?: string; y2Label?: string; y2Unit?: string; stack?: boolean; items?: never;
};
type ComboSeries = CategorySeries & { kind: 'bar' | 'line'; colorBySign?: boolean };
export type ComboSpec = Omit<CategorySpec, 'type' | 'series' | 'stack'> & { type: 'combo'; series: ComboSeries[] };
type WaterfallItem = { label: string; value: number; kind: 'delta' | 'start' | 'total'; note: string };
export type WaterfallSpec = ChartMetadata & { type: 'waterfall'; unit: string; items: WaterfallItem[] };
type BoxplotItem = { label: string; min: number; q1: number; median: number; q3: number; max: number;
  highlight?: number; highlightLabel: string; note: string };
export type BoxplotSpec = ChartMetadata & { type: 'boxplot'; unit: string; yLabel: string; items: BoxplotItem[] };
export type FunnelSpec = ChartMetadata & { type: 'funnel'; unit: string; items: Omit<ChartItem, 'tone'>[] };
type NonCategorySpec = { labels?: never; series?: never; y2Unit?: never };
export type ItemSpec = ChartMetadata & SignedIndicators & NonCategorySpec & {
  unit: string; items: ChartItem[]; pie?: boolean; centerLabel?: string; centerValue?: string;
} & ({ type: 'donut' } | { type: 'hbar' });
export type GaugeSpec = ChartMetadata & ScaleIndicators & NonCategorySpec & {
  type: 'gauge'; unit: string; items: ChartItem[]; colorBySign?: never; hasNegative?: never;
};
export type ScatterPoint = { x: number; y: number; size?: number; label: string; note: string; annotate: boolean };
type ScatterSeries = { name: string; shape: string; highlight: boolean; points: ScatterPoint[] };
export type ScatterSpec = ChartMetadata & {
  type: 'scatter'; xLabel: string; yLabel: string; xUnit: string; yUnit: string; hasSize: boolean;
  sizeLabel?: string; sizeUnit?: string; sizeMin?: number; sizeMax?: number; includeZero: boolean;
  refLines: { axis: 'x' | 'y'; value: number; label: string }[]; series: ScatterSeries[];
  totalPoints: number; xMin: number; xMax: number; yMin: number; yMax: number;
};
type RadarIndicator = ScaleIndicators & { name: string };
export type RadarSpec = ChartMetadata & { type: 'radar'; unit: string; indicators: RadarIndicator[];
  series: { name: string; values: number[] }[] };
export type HeatmapSpec = ChartMetadata & ScaleIndicators & { type: 'heatmap'; unit: string; colorBySign: boolean;
  xLabels: string[]; yLabels: string[]; cells: [number, number, number][] };
type SankeyNode = { name: string; depth?: number };
export type SankeySpec = ChartMetadata & { type: 'sankey'; unit: string; nodes: SankeyNode[];
  links: { source: string; target: string; value: number }[] };
export type TreemapItem = { name: string; value: number; note?: string; children?: TreemapItem[] };
export type TreemapSpec = ChartMetadata & { type: 'treemap'; unit: string; items: TreemapItem[] };
export type ChartSpec = CategorySpec | ItemSpec | GaugeSpec | ScatterSpec | RadarSpec | HeatmapSpec | SankeySpec | TreemapSpec
  | ComboSpec | WaterfallSpec | BoxplotSpec | FunnelSpec;
type ChartType = ChartSpec['type'];

type RawItem = Record<string, unknown> & { depth?: number; children?: RawItem[] };
type RawSeries = RawItem & { values?: unknown[]; points?: (RawItem | unknown[])[]; data?: RawItem[];
  lineStyle?: { type?: unknown } };
type RawAxis = RawItem & { axisLabel?: { formatter?: unknown }; data?: unknown[] };
type RawChart = RawItem & {
  items?: RawItem[]; labels?: unknown[]; series?: RawSeries[]; data?: RawItem[]; points?: (RawItem | unknown[])[];
  refLines?: RawItem[]; indicators?: (string | RawItem)[]; nodes?: (string | RawItem)[];
  links?: RawItem[]; edges?: RawItem[]; xLabels?: unknown[]; yLabels?: unknown[];
  cols?: unknown[]; rows?: unknown[]; cells?: unknown[]; values?: unknown[]; matrix?: unknown[];
};
type RawECharts = RawItem & { series?: RawSeries[]; title?: string | RawItem | RawItem[];
  radar?: RawItem | RawItem[]; xAxis?: RawAxis | RawAxis[]; yAxis?: RawAxis | RawAxis[] };

export const CHART_TYPES = Object.freeze([
  'line',
  'bar',
  'hbar',
  'donut',
  'scatter',
  'gauge',
  'radar',
  'heatmap',
  'sankey',
  'treemap',
  'combo',
  'waterfall',
  'boxplot',
  'funnel',
] as const);

const CHART_TYPE_SET = new Set<string>(CHART_TYPES);

const TYPE_ALIASES = Object.freeze({
  area: 'line',
  nav: 'line',
  column: 'bar',
  stackedbar: 'bar',
  'stacked-bar': 'bar',
  horizontalbar: 'hbar',
  'horizontal-bar': 'hbar',
  pie: 'donut',
  ring: 'donut',
  allocation: 'donut',
  temperature: 'gauge',
  meter: 'gauge',
  quadrant: 'scatter',
  bubble: 'scatter',
  spider: 'radar',
  matrix: 'heatmap',
  'calendar-matrix': 'heatmap',
  flow: 'sankey',
  hierarchy: 'treemap',
  'bar-line': 'combo',
  barline: 'combo',
  mixed: 'combo',
  'dual-axis': 'combo',
  bridge: 'waterfall',
  attribution: 'waterfall',
  box: 'boxplot',
  distribution: 'boxplot',
  range: 'boxplot',
  conversion: 'funnel',
  screening: 'funnel',
} as const);

const CHART_KIND_LABELS = Object.freeze({
  line: '折线图',
  bar: '柱状图',
  hbar: '条形图',
  donut: '环形图',
  scatter: '散点图',
  gauge: '仪表盘',
  radar: '雷达图',
  heatmap: '热力图',
  sankey: '桑基图',
  treemap: '树图',
  combo: '柱线图',
  waterfall: '瀑布图',
  boxplot: '箱线图',
  funnel: '漏斗图',
});

const VALID_SCATTER_SHAPES = new Set(['circle', 'diamond', 'hollow', 'hollow-diamond', 'square']);
const MAX_SERIES = 6;
export const MAX_LINE_POINTS = 2500;
export const MAX_CATEGORY_POINTS = 120;
export const MAX_SCATTER_POINTS = 500;
const MAX_ITEMS = 16;
const MAX_BOXPLOT_ITEMS = 12;
const MAX_FUNNEL_ITEMS = 10;
const MAX_GAUGE_ITEMS = 4;
const MAX_RADAR_INDICATORS = 10;
const MAX_RADAR_SERIES = 5;
const MAX_HEATMAP_X = 24;
const MAX_HEATMAP_Y = 20;
const MAX_SANKEY_LINKS = 48;
const MAX_SANKEY_NODES = 32;
const MAX_TREEMAP_DEPTH = 3;
const MAX_TREEMAP_NODES = 48;

function clampString(value: unknown, maxLen = 80) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function parseNumericValue(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw === 'string') {
    const cleaned = raw.trim().replace(/,/g, '').replace(/[＋]/g, '+').replace(/[−]/g, '-');
    const match = cleaned.match(/^([+-]?\d+(?:\.\d+)?)/);
    if (!match) return null;
    const num = Number(match[1]);
    return Number.isFinite(num) ? num : null;
  }
  return null;
}

function tryParseSpecJson(rawText: unknown): unknown {
  const text = String(rawText ?? '').trim();
  if (!text || (!text.startsWith('{') && !text.startsWith('['))) return null;
  try {
    return JSON.parse(text);
  } catch {
    try {
      return JSON.parse(text.replace(/,\s*([}\]])/g, '$1'));
    } catch {
      return null;
    }
  }
}

function inferPctUnit(title: string, subtitle: string, items?: RawItem[]): string {
  if (/%|％|占比|权重|比例|收益|回撤|配置|持仓|超额|贡献|胜率/.test(`${title} ${subtitle}`)) {
    return '%';
  }
  if (Array.isArray(items) && items.some(entry => typeof entry?.value === 'string' && /[%％]/.test(entry.value))) {
    return '%';
  }
  return '';
}

function gaugeToneForValue(value: number, explicitTone: unknown = ''): string {
  const tone = String(explicitTone || '').trim().toLowerCase();
  if (['cold', 'cool', 'mid', 'neutral', 'warm', 'hot'].includes(tone)) {
    return tone === 'neutral' ? 'mid' : tone;
  }
  if (value < 15) return 'cold';
  if (value < 30) return 'cool';
  if (value < 60) return 'mid';
  if (value < 80) return 'warm';
  return 'hot';
}

/** Format a numeric value with optional unit and explicit +/- sign for signed series. */
export function formatChartValue(value: unknown, { unit = '', signed = false, decimals }: { unit?: string; signed?: boolean; decimals?: number } = {}): string {
  const num = Number(value);
  if (!Number.isFinite(num)) return '—';
  const abs = Math.abs(num);
  const digits = decimals !== undefined
    ? decimals
    : unit === '%' || unit === '％'
      ? (abs >= 100 ? 1 : 2)
      : (Number.isInteger(num) ? 0 : abs >= 100 ? 1 : 2);
  const fixed = num.toFixed(digits).replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.00$/, (m) => (unit === '%' ? m : ''));
  const prefix = signed && num > 0 ? '+' : '';
  return `${prefix}${fixed}${unit}`;
}

/** Human-readable Chinese label for a chart type or donut/pie variant. */
export function chartKindLabel(specOrType: ChartSpec | string | null | undefined): string {
  if (specOrType && typeof specOrType === 'object') {
    if (specOrType.type === 'donut' && specOrType.pie) return '饼图';
    if (specOrType.type === 'line' && specOrType.series?.some(s => s.area)) return '面积图';
    return CHART_KIND_LABELS[specOrType.type] || '图表';
  }
  return CHART_KIND_LABELS[String(specOrType || '').toLowerCase() as ChartType] || '图表';
}

/** Compute responsive column count for multi-dial gauges across narrow/wide viewports. */
export function gaugeGridColumns(count: number, width = 560) {
  const w = Number(width) || 560;
  if (count <= 1) return 1;
  if (count === 2) return w < 300 ? 1 : 2;
  if (count === 3) return w >= 480 ? 3 : (w >= 290 ? 2 : 1);
  return w < 300 ? 1 : 2;
}

/** Estimate whether a category chart has too many labels for the current viewport width. */
export function shouldEnableDataZoom(spec: ChartSpec | null | undefined, width = 560) {
  if (!spec || typeof spec !== 'object') return false;
  const safeW = Math.max(220, Number(width) || 560);
  const plotWidth = Math.max(160, safeW - 68);
  if (spec.type === 'line' || spec.type === 'bar' || spec.type === 'combo' || spec.type === 'waterfall' || spec.type === 'boxplot') {
    const labels = spec.type === 'waterfall' || spec.type === 'boxplot' ? spec.items.map(item => item.label) : spec.labels;
    if (labels.length <= 6) return false;
    let maxUnits = 0;
    for (const label of labels) {
      let units = 0;
      for (const ch of String(label ?? '')) units += ch.charCodeAt(0) > 0x7f ? 2 : 1;
      if (units > maxUnits) maxUnits = units;
    }
    const minSlot = spec.type === 'line' ? 42 : 46;
    const estSlot = Math.max(minSlot, Math.min(80, maxUnits * 4.4 + 14));
    return labels.length > 10 || labels.length * estSlot > plotWidth * 1.1;
  }
  if (spec.type === 'heatmap') {
    const xLabels = Array.isArray(spec.xLabels) ? spec.xLabels : [];
    return xLabels.length > 10 || (xLabels.length > 6 && xLabels.length * 44 > plotWidth);
  }
  return false;
}

/** Recommended ECharts stage pixel height tuned per chart type, density, and container width. */
export function recommendedChartHeight(spec: ChartSpec | null | undefined, width = 560) {
  if (!spec || typeof spec !== 'object') return 260;
  const w = Number(width) || 560;
  const zoomPad = shouldEnableDataZoom(spec, w) ? 44 : 0;
  switch (spec.type) {
    case 'hbar': {
      const count = spec.items?.length || 4;
      return Math.max(196, Math.min(440, 56 + count * 32));
    }
    case 'donut':
      return w < 380 ? 250 : 276;
    case 'gauge': {
      const count = spec.items?.length || 1;
      const cols = gaugeGridColumns(count, w);
      const rows = Math.ceil(count / cols);
      const rowHeight = cols === 1 ? 182 : 168;
      return rows * rowHeight + 10;
    }
    case 'scatter':
      return (spec.totalPoints || 0) >= 6 ? 336 : 292;
    case 'radar':
      return 300;
    case 'heatmap': {
      const rows = spec.yLabels?.length || 4;
      if (rows === 1) return 148 + zoomPad;
      if (rows === 2) return 176 + zoomPad;
      return Math.max(210, Math.min(440, 108 + rows * 30)) + zoomPad;
    }
    case 'sankey': {
      const nodes = spec.nodes?.length || 6;
      return Math.max(250, Math.min(440, 110 + nodes * 18));
    }
    case 'treemap':
      return 296;
    case 'waterfall':
      return 278 + zoomPad;
    case 'boxplot':
      return (spec.yLabel ? 284 : 264) + zoomPad;
    case 'funnel':
      return Math.max(214, 60 + spec.items.length * 32);
    case 'combo':
    case 'line':
    case 'bar':
    default: {
      const seriesCount = spec.series?.length || 1;
      const axisNamePad = spec.type !== 'bar' && seriesCount > 1 && (spec.yLabel || spec.y2Label) ? 16 : 0;
      return (seriesCount > 1 ? 268 : 244) + axisNamePad + zoomPad;
    }
  }
}

function parseDonutOrHbarSpec(type: ItemSpec['type'], rawType: string, parsed: RawChart, { title, subtitle, source, unitExplicit, unit }: UnitMetadata): ItemSpec | null {
  let rawItems = Array.isArray(parsed.items) ? parsed.items : null;
  if (!rawItems && Array.isArray(parsed.labels) && Array.isArray(parsed.series) && parsed.series[0]?.values) {
    rawItems = parsed.labels.map((label, idx) => ({
      label,
      value: parsed.series![0]!.values![idx],
    }));
  }
  if (!rawItems && Array.isArray(parsed.data)) rawItems = parsed.data;
  if (!Array.isArray(rawItems) || !rawItems.length) return null;

  const items = [];
  for (const entry of rawItems.slice(0, type === 'hbar' ? MAX_CATEGORY_POINTS : MAX_ITEMS)) {
    if (!entry || typeof entry !== 'object') continue;
    const label = clampString(entry.label ?? entry.name ?? entry.title, 36);
    const value = parseNumericValue(entry.value ?? entry.pct ?? entry.weight ?? entry.score);
    if (!label || value === null) continue;
    if (type === 'donut' && value <= 0) continue;
    items.push({
      label,
      value,
      note: clampString(entry.note ?? entry.sub ?? entry.level ?? entry.rating, 28),
      tone: clampString(entry.tone, 12),
    });
  }
  if (!items.length) return null;

  const inferredUnit = unitExplicit
    ? unit
    : type === 'donut'
      ? '%'
      : inferPctUnit(title, subtitle, rawItems);
  const hasNegative = items.some(item => item.value < 0);
  const hasPositive = items.some(item => item.value > 0);
  const colorBySign = parsed.colorBySign !== undefined
    ? Boolean(parsed.colorBySign)
    : (type === 'hbar' && hasNegative);

  return {
    type,
    title,
    subtitle,
    source,
    unit: inferredUnit,
    colorBySign,
    hasNegative,
    hasPositive,
    ...(type === 'donut' ? {
      pie: rawType === 'pie' && parsed.donut !== true,
      centerLabel: clampString(parsed.centerLabel || parsed.totalLabel, 24),
      centerValue: clampString(parsed.centerValue, 24),
    } : {}),
    items,
  };
}

function parseGaugeSpec(parsed: RawChart, { title, subtitle, source, unitExplicit, unit }: UnitMetadata): GaugeSpec | null {
  const rawItems = Array.isArray(parsed.items)
    ? parsed.items
    : Array.isArray(parsed.data)
      ? parsed.data
      : (parsed.value !== undefined ? [{ label: title || parsed.label || '指标', value: parsed.value, note: parsed.note, tone: parsed.tone }] : null);
  if (!Array.isArray(rawItems) || !rawItems.length) return null;

  const rawMin = parseNumericValue(parsed.min);
  const rawMax = parseNumericValue(parsed.max);
  const min = rawMin !== null ? rawMin : 0;
  const max = rawMax !== null && rawMax > min ? rawMax : (min < 100 ? 100 : min + 100);

  const items = [];
  for (const entry of rawItems.slice(0, MAX_GAUGE_ITEMS)) {
    if (!entry || typeof entry !== 'object') continue;
    const label = clampString(entry.label ?? entry.name ?? entry.title, 36);
    const value = parseNumericValue(entry.value ?? entry.pct ?? entry.score);
    if (!label || value === null) continue;
    const clampedValue = Math.max(min, Math.min(max, value));
    const normPct = ((clampedValue - min) / (max - min)) * 100;
    items.push({
      label,
      value: clampedValue,
      note: clampString(entry.note ?? entry.sub ?? entry.level ?? entry.rating, 28),
      tone: gaugeToneForValue(normPct, entry.tone),
    });
  }
  if (!items.length) return null;

  const inferredUnit = unitExplicit ? unit : (min === 0 && max === 100 ? '°' : '');
  return {
    type: 'gauge',
    title,
    subtitle,
    source,
    min,
    max,
    unit: inferredUnit,
    items,
  };
}

function parseScatterSpec(parsed: RawChart, { title, subtitle, source }: ChartMetadata): ScatterSpec | null {
  const xLabel = clampString(parsed.xLabel || parsed.xTitle || 'X 轴', 32);
  const yLabel = clampString(parsed.yLabel || parsed.yTitle || 'Y 轴', 32);
  const inferAxisUnit = (label: string, explicit: unknown) => clampString(
    explicit ?? (/%|％|收益|回撤|波动|超额|胜率/.test(label) ? '%' : ''),
    10,
  );
  const xUnit = inferAxisUnit(xLabel, parsed.xUnit);
  const yUnit = inferAxisUnit(yLabel, parsed.yUnit);
  const sizeUnit = clampString(parsed.sizeUnit ?? '', 10);
  const sizeLabel = clampString(parsed.sizeLabel || '', 24);
  const includeZero = parsed.includeZero === true;

  const rawRefLines = Array.isArray(parsed.refLines) ? parsed.refLines.slice(0, 4) : [];
  const refLines: ScatterSpec['refLines'] = [];
  for (const ref of rawRefLines) {
    if (!ref || typeof ref !== 'object') continue;
    const axis = String(ref.axis || '').trim().toLowerCase();
    const value = parseNumericValue(ref.value);
    if ((axis !== 'x' && axis !== 'y') || value === null) continue;
    refLines.push({
      axis,
      value,
      label: clampString(ref.label, 24),
    });
  }

  let rawSeries = Array.isArray(parsed.series) ? parsed.series : null;
  if (!rawSeries && Array.isArray(parsed.points)) {
    rawSeries = [{ name: clampString(parsed.seriesName || title || '样本', 28), points: parsed.points }];
  }
  if (!Array.isArray(rawSeries) || !rawSeries.length) return null;

  const series: ScatterSeries[] = [];
  let totalPoints = 0;
  let hasSize = false;
  const sizes = [];

  for (const entry of rawSeries.slice(0, MAX_SERIES)) {
    if (!entry || typeof entry !== 'object') continue;
    const rawPoints = Array.isArray(entry.points) ? entry.points : Array.isArray(entry.data) ? entry.data : null;
    if (!rawPoints || !rawPoints.length) continue;
    const tupleExtras = (tuple: unknown[]) => {
      if (!Array.isArray(tuple)) return { sizeInput: undefined, labelInput: '' };
      if (typeof tuple[2] === 'number') {
        return { sizeInput: tuple[2], labelInput: typeof tuple[3] === 'string' ? tuple[3] : '' };
      }
      if (typeof tuple[2] === 'string') {
        if (tuple[3] !== undefined && parseNumericValue(tuple[2]) !== null) {
          return { sizeInput: tuple[2], labelInput: typeof tuple[3] === 'string' ? tuple[3] : '' };
        }
        return { sizeInput: undefined, labelInput: tuple[2] };
      }
      return { sizeInput: undefined, labelInput: typeof tuple[3] === 'string' ? tuple[3] : '' };
    };
    const points = [];
    for (const pt of rawPoints) {
      if (totalPoints >= MAX_SCATTER_POINTS) break;
      if (!pt || typeof pt !== 'object') continue;
      let rawX;
      let rawY;
      let rawSizeInput;
      let rawLabel: unknown = '';
      let rawNote: unknown = '';
      let annotate = false;
      if (Array.isArray(pt)) {
        rawX = pt[0];
        rawY = pt[1];
        const extras = tupleExtras(pt);
        rawSizeInput = extras.sizeInput;
        rawLabel = extras.labelInput;
      } else if (Array.isArray(pt.value)) {
        rawX = pt.value[0];
        rawY = pt.value[1];
        const extras = tupleExtras(pt.value);
        rawSizeInput = pt.size ?? pt.r ?? pt.weight ?? extras.sizeInput;
        rawLabel = pt.label ?? pt.name ?? pt.code ?? extras.labelInput;
        rawNote = pt.note ?? pt.sub ?? pt.desc;
        annotate = pt.annotate === true;
      } else {
        rawX = pt.x;
        rawY = pt.y;
        rawSizeInput = pt.size ?? pt.r ?? pt.weight;
        rawLabel = pt.label ?? pt.name ?? pt.code;
        rawNote = pt.note ?? pt.sub ?? pt.desc;
        annotate = pt.annotate === true;
      }
      const x = parseNumericValue(rawX);
      const y = parseNumericValue(rawY);
      if (x === null || y === null) continue;
      const rawSize = parseNumericValue(rawSizeInput);
      const size = rawSize !== null && rawSize > 0 ? rawSize : null;
      if (size !== null) {
        hasSize = true;
        sizes.push(size);
      }
      points.push({
        x,
        y,
        ...(size !== null ? { size } : {}),
        label: clampString(rawLabel, 24),
        note: clampString(rawNote, 48),
        annotate,
      });
      totalPoints++;
    }
    if (!points.length) continue;
    const rawShape = String(entry.shape || 'circle').trim().toLowerCase();
    series.push({
      name: clampString(entry.name || entry.label || `系列 ${series.length + 1}`, 28),
      shape: VALID_SCATTER_SHAPES.has(rawShape) ? rawShape : 'circle',
      highlight: entry.highlight === true,
      points,
    });
  }
  if (!series.length) return null;

  const xs = series.flatMap(s => s.points.map(p => p.x));
  const ys = series.flatMap(s => s.points.map(p => p.y));
  for (const ref of refLines) {
    if (ref.axis === 'x') xs.push(ref.value);
    else ys.push(ref.value);
  }

  return {
    type: 'scatter',
    title,
    subtitle,
    source,
    xLabel,
    yLabel,
    xUnit,
    yUnit,
    ...(hasSize ? {
      hasSize: true,
      sizeLabel,
      sizeUnit,
      sizeMin: Math.min(...sizes),
      sizeMax: Math.max(...sizes),
    } : { hasSize: false }),
    includeZero,
    refLines,
    series,
    totalPoints,
    xMin: Math.min(...xs),
    xMax: Math.max(...xs),
    yMin: Math.min(...ys),
    yMax: Math.max(...ys),
  };
}

function parseLineOrBarSpec(type: CategorySpec['type'], rawType: string, parsed: RawChart, { title, subtitle, source, unitExplicit, unit }: UnitMetadata): CategorySpec | null {
  const maxPoints = type === 'line' ? MAX_LINE_POINTS : MAX_CATEGORY_POINTS;
  let labels = Array.isArray(parsed.labels) ? parsed.labels.slice(0, maxPoints).map(v => clampString(v, 24)) : [];
  let rawSeries = Array.isArray(parsed.series) ? parsed.series : null;
  if (!rawSeries && Array.isArray(parsed.items)) {
    const items = parsed.items.slice(0, maxPoints);
    labels = items.map(item => clampString(item?.label ?? item?.name, 24));
    rawSeries = [{
      name: clampString(parsed.seriesName || parsed.title || '数值', 32),
      values: items.map(item => item?.value),
    }];
  }
  if (!labels.length || !Array.isArray(rawSeries) || !rawSeries.length) return null;

  const globalStack = type === 'bar' && (parsed.stack === true || rawType === 'stacked-bar' || rawType === 'stackedbar');
  const globalArea = type === 'line' && (parsed.area === true || rawType === 'area');

  const series: CategorySeries[] = [];
  for (const entry of rawSeries.slice(0, MAX_SERIES)) {
    if (!entry || typeof entry !== 'object') continue;
    const rawVals = Array.isArray(entry.values) ? entry.values : Array.isArray(entry.data) ? entry.data : null;
    if (!rawVals || !rawVals.length) continue;
    const values = labels.map((_, idx) => parseNumericValue(rawVals[idx]));
    if (!values.some(v => v !== null)) continue;

    if (type === 'line') {
      const yAxisIndex = (entry.yAxisIndex === 1 || entry.axis === 'right' || entry.yAxis === 'right') ? 1 : 0;
      const area = entry.area !== undefined ? Boolean(entry.area) : globalArea;
      const smooth = parsed.smooth !== false && entry.smooth !== false;
      series.push({
        name: clampString(entry.name || entry.label || `系列 ${series.length + 1}`, 32),
        values,
        dashed: entry.dashed === true || entry.benchmark === true,
        area,
        smooth,
        yAxisIndex,
      });
    } else {
      const stack = typeof entry.stack === 'string' && entry.stack.trim()
        ? clampString(entry.stack, 24)
        : (entry.stack === true || globalStack ? 'total' : '');
      series.push({
        name: clampString(entry.name || entry.label || `系列 ${series.length + 1}`, 32),
        values,
        ...(stack ? { stack } : {}),
      });
    }
  }
  if (!series.length) return null;

  const allValues = series.flatMap(s => s.values).filter(v => v !== null);
  if (!allValues.length) return null;
  if (type === 'line' && labels.length < 2) return null;

  const minVal = Math.min(...allValues);
  const maxVal = Math.max(...allValues);
  const hasNegative = minVal < 0;
  const hasPositive = maxVal > 0;
  const inferredUnit = unitExplicit
    ? unit
    : (/%|％|收益|回撤|涨跌|超额|回报/.test(`${title} ${subtitle}`) ? '%' : '');
  const hasStack = type === 'bar' && series.some(s => s.stack);
  const colorBySign = parsed.colorBySign !== undefined
    ? Boolean(parsed.colorBySign)
    : (type === 'bar' && !hasStack && series.length === 1 && (hasNegative || inferredUnit === '%'));

  return {
    type,
    title,
    subtitle,
    source,
    unit: inferredUnit,
    ...(type === 'line' ? {
      yLabel: clampString(parsed.yLabel || parsed.yAxisLabel || '', 28),
      y2Label: clampString(parsed.y2Label || '', 28),
      y2Unit: clampString(parsed.y2Unit ?? '', 12),
    } : {}),
    ...(type === 'bar' && hasStack ? { stack: true } : {}),
    colorBySign,
    hasNegative,
    hasPositive,
    minVal,
    maxVal,
    labels,
    series,
  };
}

function comboKind(entry: RawSeries): ComboSeries['kind'] | undefined {
  const kind = String(entry.kind ?? entry.chartType ?? entry.type ?? '').trim().toLowerCase();
  return kind === 'bar' || kind === 'line' ? kind : undefined;
}

function parseComboSpec(parsed: RawChart, { title, subtitle, source, unit, unitExplicit }: UnitMetadata): ComboSpec | null {
  if (!Array.isArray(parsed.labels) || !Array.isArray(parsed.series)) return null;
  const entries = parsed.series.slice(0, MAX_SERIES).filter(entry => entry && typeof entry === 'object');
  const cap = entries.some(entry => comboKind(entry) === 'line') ? MAX_LINE_POINTS : MAX_CATEGORY_POINTS;
  const columns: { label: string; index: number }[] = [];
  for (let index = 0; index < parsed.labels.length && columns.length < cap; index++) {
    const label = clampString(parsed.labels[index], 24);
    if (label) columns.push({ label, index });
  }
  if (columns.length < 2) return null;

  const series: ComboSeries[] = [];
  for (const entry of entries) {
    const kind = comboKind(entry);
    const rawValues = Array.isArray(entry.values) ? entry.values : entry.data;
    if (!kind || !Array.isArray(rawValues)) continue;
    const values = columns.map(({ index }) => parseNumericValue(rawValues[index]));
    if (!values.some(value => value !== null)) continue;
    const yAxisIndex = entry.yAxisIndex === 0 || entry.yAxisIndex === 1 ? entry.yAxisIndex : undefined;
    const stack = kind === 'bar' && typeof entry.stack === 'string' ? clampString(entry.stack, 24) : '';
    series.push({ kind, name: clampString(entry.name || entry.label || `系列 ${series.length + 1}`, 32), values, yAxisIndex,
      ...(kind === 'line' ? { dashed: entry.dashed === true, area: entry.area === true,
        smooth: parsed.smooth !== false && entry.smooth !== false } : {}),
      ...(stack ? { stack } : {}),
      ...(typeof entry.colorBySign === 'boolean' ? { colorBySign: entry.colorBySign } : {}),
    });
  }
  if (!series.length) return null;

  const inferredUnit = unitExplicit ? unit : inferPctUnit(title, subtitle);
  const y2Unit = clampString(parsed.y2Unit, 12);
  const y2Label = clampString(parsed.y2Label, 28);
  const barCount = series.filter(entry => entry.kind === 'bar').length;
  const autoRight = Boolean(y2Unit || y2Label) && (barCount > 0 && barCount < series.length || Boolean(y2Unit && y2Unit !== inferredUnit));
  const allValues = series.flatMap(entry => entry.values).filter(value => value !== null);
  const minVal = Math.min(...allValues);
  const maxVal = Math.max(...allValues);
  const colorBySign = parsed.colorBySign === true;
  for (const entry of series) {
    entry.yAxisIndex ??= autoRight && entry.kind === 'line' ? 1 : 0;
    if (entry.kind === 'bar') entry.colorBySign ??= colorBySign || (parsed.colorBySign !== false && barCount === 1
      && entry.values.some(value => value !== null && value < 0) && entry.values.some(value => value !== null && value > 0));
  }

  return { type: 'combo', title, subtitle, source, unit: inferredUnit, yLabel: clampString(parsed.yLabel, 28), y2Unit, y2Label,
    labels: columns.map(entry => entry.label), series, minVal, maxVal, colorBySign, hasNegative: minVal < 0, hasPositive: maxVal > 0 };
}

export function waterfallSteps(items: readonly WaterfallItem[]) {
  let total = 0;
  return items.map(item => {
    const base = item.kind === 'delta' ? total : 0;
    total = base + item.value;
    return { ...item, base, total };
  });
}

function parseWaterfallSpec(parsed: RawChart, { title, subtitle, source, unitExplicit, unit }: UnitMetadata): WaterfallSpec | null {
  if (!Array.isArray(parsed.items)) return null;
  const items: WaterfallItem[] = [];
  let total = 0;
  for (const entry of parsed.items) {
    if (!entry || typeof entry !== 'object') continue;
    const label = clampString(entry.label ?? entry.name, 36);
    const kind = entry.kind === 'start' || entry.kind === 'total' || entry.kind === 'delta' ? entry.kind
      : entry.isStart === true ? 'start' : entry.isTotal === true ? 'total' : 'delta';
    const value = kind === 'total' && entry.value == null ? total : parseNumericValue(entry.value);
    if (!label || value === null) continue;
    total = kind === 'delta' ? total + value : value;
    if (!Number.isFinite(total)) return null;
    items.push({ label, value, kind, note: clampString(entry.note, 80) });
    if (items.length >= MAX_ITEMS) break;
  }
  return items.length < 2 ? null : { type: 'waterfall', title, subtitle, source, unit: unitExplicit ? unit : inferPctUnit(title, subtitle, parsed.items), items };
}

export function boxplotValues(item: BoxplotItem): [number, number, number, number, number] {
  return [item.min, item.q1, item.median, item.q3, item.max];
}
export const BOXPLOT_STAT_LABELS = ['最小值', 'P25', '中位数', 'P75', '最大值'] as const;

function parseBoxplotSpec(parsed: RawChart, { title, subtitle, source, unitExplicit, unit }: UnitMetadata): BoxplotSpec | null {
  if (!Array.isArray(parsed.items)) return null;
  const items: BoxplotItem[] = [];
  for (const entry of parsed.items) {
    if (!entry || typeof entry !== 'object') continue;
    const label = clampString(entry.label ?? entry.name, 36);
    const stats = Array.isArray(entry.values) ? entry.values : [entry.min, entry.q1, entry.median, entry.q3, entry.max];
    if (!label || stats.length !== 5) continue;
    const valid = Array.from(stats, parseNumericValue).filter(value => value !== null).sort((a, b) => a - b);
    if (valid.length !== 5) continue;
    const highlight = parseNumericValue(entry.highlight);
    items.push({ label, min: valid[0]!, q1: valid[1]!, median: valid[2]!, q3: valid[3]!, max: valid[4]!,
      ...(highlight !== null ? { highlight } : {}), highlightLabel: clampString(entry.highlightLabel, 24), note: clampString(entry.note, 80) });
    if (items.length >= MAX_BOXPLOT_ITEMS) break;
  }
  return items.length ? { type: 'boxplot', title, subtitle, source, unit: unitExplicit ? unit : inferPctUnit(title, subtitle),
    yLabel: clampString(parsed.yLabel, 28), items } : null;
}

export function funnelRetention(value: number, first: number): number | null {
  const percent = first > 0 ? value / first * 100 : NaN;
  return Number.isFinite(percent) ? percent : null;
}

function parseFunnelSpec(parsed: RawChart, { title, subtitle, source, unitExplicit, unit }: UnitMetadata): FunnelSpec | null {
  if (!Array.isArray(parsed.items)) return null;
  const items: FunnelSpec['items'] = [];
  for (const entry of parsed.items) {
    if (!entry || typeof entry !== 'object') continue;
    const label = clampString(entry.label ?? entry.name, 36);
    const value = parseNumericValue(entry.value);
    if (!label || value === null || value < 0) continue;
    items.push({ label, value, note: clampString(entry.note, 80) });
    if (items.length >= MAX_FUNNEL_ITEMS) break;
  }
  return items.length < 2 ? null : { type: 'funnel', title, subtitle, source, unit: unitExplicit ? unit : inferPctUnit(title, subtitle, parsed.items), items };
}

function parseRadarSpec(parsed: RawChart, { title, subtitle, source, unitExplicit, unit }: UnitMetadata): RadarSpec | null {
  const rawIndicators = Array.isArray(parsed.indicators)
    ? parsed.indicators
    : Array.isArray(parsed.labels)
      ? parsed.labels
      : null;
  const rawSeries = Array.isArray(parsed.series) ? parsed.series : null;
  if (!Array.isArray(rawIndicators) || rawIndicators.length < 3 || !Array.isArray(rawSeries) || !rawSeries.length) {
    return null;
  }

  const prelimIndicators = [];
  type RawIndicator = { name?: unknown; label?: unknown; title?: unknown; max?: unknown; min?: unknown };
  for (const entry of rawIndicators.slice(0, MAX_RADAR_INDICATORS) as (string | RawIndicator | null)[]) {
    if (typeof entry === 'string') {
      const name = clampString(entry, 24);
      if (name) prelimIndicators.push({ name, max: null, min: 0 });
    } else if (entry && typeof entry === 'object') {

      const name = clampString(entry.name ?? entry.label ?? entry.title, 24);
      if (!name) continue;
      const rawMax = parseNumericValue(entry.max);
      const rawMin = parseNumericValue(entry.min);
      prelimIndicators.push({
        name,
        max: rawMax !== null ? rawMax : null,
        min: rawMin !== null ? rawMin : 0,
      });
    }
  }
  if (prelimIndicators.length < 3) return null;

  const series: RadarSpec['series'] = [];
  for (const entry of rawSeries.slice(0, MAX_RADAR_SERIES)) {
    if (!entry || typeof entry !== 'object') continue;
    const rawVals = Array.isArray(entry.values) ? entry.values : Array.isArray(entry.data) ? entry.data : null;
    if (!rawVals || !rawVals.length) continue;
    const values = prelimIndicators.map((ind, idx) => {
      const num = parseNumericValue(rawVals[idx]);
      return num !== null ? num : ind.min;
    });
    series.push({
      name: clampString(entry.name || entry.label || `系列 ${series.length + 1}`, 28),
      values,
    });
  }
  if (!series.length) return null;

  const indicators = prelimIndicators.map((ind, idx) => {
    const colVals = series.map(s => s.values[idx]!);
    const dataMin = Math.min(...colVals);
    const dataMax = Math.max(...colVals);
    const min = Math.min(ind.min, dataMin);
    let max = ind.max;
    if (max === null || max <= min) {
      if (dataMax <= 0) {
        max = min + 100;
      } else if ((unit === '%' || inferPctUnit(title, subtitle) === '%') && dataMax <= 100) {
        max = 100;
      } else if (dataMax <= 10 && dataMax > 5) {
        max = 10;
      } else {
        max = Math.ceil(dataMax * 1.15);
      }
      if (max <= min) max = min + 10;
    }
    return { name: ind.name, min, max };
  });

  return {
    type: 'radar',
    title,
    subtitle,
    source,
    unit: unitExplicit ? unit : '',
    indicators,
    series,
  };
}

function parseHeatmapSpec(parsed: RawChart, { title, subtitle, source, unitExplicit, unit }: UnitMetadata): HeatmapSpec | null {
  const xLabels = Array.isArray(parsed.xLabels || parsed.cols || parsed.xAxis)
    ? ((parsed.xLabels || parsed.cols || parsed.xAxis) as unknown[]).map(v => clampString(v, 20)).filter(Boolean).slice(0, MAX_HEATMAP_X)
    : [];
  const yLabels = Array.isArray(parsed.yLabels || parsed.rows || parsed.yAxis)
    ? ((parsed.yLabels || parsed.rows || parsed.yAxis) as unknown[]).map(v => clampString(v, 20)).filter(Boolean).slice(0, MAX_HEATMAP_Y)
    : [];
  if (!xLabels.length || !yLabels.length) return null;

  const rawGrid = Array.isArray(parsed.cells)
    ? parsed.cells
    : Array.isArray(parsed.data)
      ? parsed.data
      : Array.isArray(parsed.values)
        ? parsed.values
        : Array.isArray(parsed.matrix)
          ? parsed.matrix
          : null;
  if (!Array.isArray(rawGrid) || !rawGrid.length) return null;

  const cells: HeatmapSpec['cells'] = [];
  const finiteVals = [];
  const isMatrixRows = rawGrid.some((row, idx) =>
    idx < yLabels.length && Array.isArray(row) && (
      row.length !== 3
      || (row.length === xLabels.length && xLabels.length === 3 && (parseNumericValue(row[0]) ?? 99) >= 0 && typeof parsed.cells === 'undefined' && Array.isArray(parsed.matrix))
    ));

  if (Array.isArray(parsed.matrix) || (isMatrixRows && rawGrid.length === yLabels.length && rawGrid.every(r => Array.isArray(r) && r.length === xLabels.length && xLabels.length !== 3))) {
    for (let yi = 0; yi < Math.min(rawGrid.length, yLabels.length); yi++) {
      const row = rawGrid[yi];
      if (!Array.isArray(row)) continue;
      for (let xi = 0; xi < Math.min(row.length, xLabels.length); xi++) {
        const val = parseNumericValue(row[xi]);
        if (val === null) continue;
        cells.push([xi, yi, val]);
        finiteVals.push(val);
      }
    }
  } else {
    for (const entry of rawGrid) {
      if (!Array.isArray(entry) || entry.length < 3) continue;
      const rawX = entry[0];
      const rawY = entry[1];
      const xi = typeof rawX === 'number' && Number.isInteger(rawX)
        ? rawX
        : xLabels.indexOf(clampString(rawX, 20));
      const yi = typeof rawY === 'number' && Number.isInteger(rawY)
        ? rawY
        : yLabels.indexOf(clampString(rawY, 20));
      if (xi < 0 || xi >= xLabels.length || yi < 0 || yi >= yLabels.length) continue;
      const val = parseNumericValue(entry[2]);
      if (val === null) continue;
      cells.push([xi, yi, val]);
      finiteVals.push(val);
    }
  }

  if (!cells.length) return null;
  const min = Math.min(...finiteVals);
  const max = Math.max(...finiteVals);
  const inferredUnit = unitExplicit ? unit : inferPctUnit(title, subtitle);
  const colorBySign = parsed.colorBySign !== undefined
    ? Boolean(parsed.colorBySign)
    : (min < 0 && max > 0);

  return {
    type: 'heatmap',
    title,
    subtitle,
    source,
    unit: inferredUnit,
    colorBySign,
    min,
    max,
    xLabels,
    yLabels,
    cells,
  };
}

function canReach(adj: ReadonlyMap<string, Set<string>>, from: string, goal: string): boolean {
  if (from === goal) return true;
  const visited = new Set([from]);
  const stack = [from];
  while (stack.length) {
    const cur = stack.pop();
    const nexts = adj.get(cur!);
    if (!nexts) continue;
    for (const next of nexts) {
      if (next === goal) return true;
      if (!visited.has(next)) {
        visited.add(next);
        stack.push(next);
      }
    }
  }
  return false;
}

function parseSankeySpec(parsed: RawChart, { title, subtitle, source, unitExplicit, unit }: UnitMetadata): SankeySpec | null {
  const rawLinks = Array.isArray(parsed.links) ? parsed.links : Array.isArray(parsed.edges) ? parsed.edges : null;
  if (!Array.isArray(rawLinks) || !rawLinks.length) return null;

  const explicitNodes = new Map<string, SankeyNode>();
  if (Array.isArray(parsed.nodes)) {
    for (const entry of parsed.nodes.slice(0, MAX_SANKEY_NODES)) {
      if (typeof entry === 'string') {
        const name = clampString(entry, 28);
        if (name && !explicitNodes.has(name)) explicitNodes.set(name, { name });
      } else if (entry && typeof entry === 'object') {
        const name = clampString(entry.name ?? entry.label ?? entry.id, 28);
        if (name && !explicitNodes.has(name)) {
          explicitNodes.set(name, {
            name,
            ...(Number.isInteger(entry.depth) && entry.depth! >= 0 ? { depth: entry.depth } : {}),
          });
        }
      }
    }
  }

  const adj = new Map<string, Set<string>>();
  const links = [];
  const usedNodes = new Map<string, SankeyNode>();

  const registerNode = (name: string) => {
    if (usedNodes.has(name)) return true;
    if (usedNodes.size >= MAX_SANKEY_NODES) return false;
    usedNodes.set(name, explicitNodes.get(name) || { name });
    return true;
  };

  for (const entry of rawLinks) {
    if (links.length >= MAX_SANKEY_LINKS) break;
    if (!entry || typeof entry !== 'object') continue;
    const s = clampString(entry.source ?? entry.from, 28);
    const t = clampString(entry.target ?? entry.to, 28);
    const value = parseNumericValue(entry.value ?? entry.weight ?? entry.amount);
    if (!s || !t || s === t || value === null || value <= 0) continue;
    // Reject links whose addition would introduce a directed cycle (ECharts Sankey requires a DAG).
    if (canReach(adj, t, s)) continue;
    if (!usedNodes.has(s) && usedNodes.size + (usedNodes.has(t) ? 0 : 1) + 1 > MAX_SANKEY_NODES) continue;
    if (!registerNode(s) || !registerNode(t)) continue;
    if (!adj.has(s)) adj.set(s, new Set());
    adj.get(s)!.add(t);
    links.push({ source: s, target: t, value });
  }

  if (!links.length) return null;

  return {
    type: 'sankey',
    title,
    subtitle,
    source,
    unit: unitExplicit ? unit : '',
    nodes: [...usedNodes.values()],
    links,
  };
}

function parseTreemapSpec(parsed: RawChart, { title, subtitle, source, unitExplicit, unit }: UnitMetadata): TreemapSpec | null {
  const rawRoot = Array.isArray(parsed.items)
    ? parsed.items
    : Array.isArray(parsed.data)
      ? parsed.data
      : Array.isArray(parsed.children)
        ? parsed.children
        : null;
  if (!Array.isArray(rawRoot) || !rawRoot.length) return null;

  let nodeCount = 0;

  function walk(list: RawItem[], depth: number): TreemapItem[] {
    if (!Array.isArray(list) || depth > MAX_TREEMAP_DEPTH) return [];
    const out = [];
    for (const entry of list) {
      if (nodeCount >= MAX_TREEMAP_NODES) break;
      if (!entry || typeof entry !== 'object') continue;
      const name = clampString(entry.name ?? entry.label ?? entry.title, 36);
      if (!name) continue;
      const note = clampString(entry.note ?? entry.sub ?? entry.desc, 36);
      const rawChildren = Array.isArray(entry.children) && depth < MAX_TREEMAP_DEPTH ? entry.children : null;
      const children = rawChildren ? walk(rawChildren, depth + 1) : [];
      const explicitValue = parseNumericValue(entry.value ?? entry.weight ?? entry.size);
      if (children.length > 0) {
        if (nodeCount >= MAX_TREEMAP_NODES) break;
        nodeCount++;
        const childSum = children.reduce((sum, c) => sum + c.value, 0);
        const value = explicitValue !== null && explicitValue > 0 ? explicitValue : childSum;
        out.push({ name, value, ...(note ? { note } : {}), children });
      } else if (explicitValue !== null && explicitValue > 0) {
        nodeCount++;
        out.push({ name, value: explicitValue, ...(note ? { note } : {}) });
      }
    }
    return out;
  }

  const items = walk(rawRoot, 1);
  if (!items.length) return null;

  return {
    type: 'treemap',
    title,
    subtitle,
    source,
    unit: unitExplicit ? unit : inferPctUnit(title, subtitle, rawRoot),
    items,
  };
}

function axisObject(axis: RawAxis | RawAxis[] | undefined): RawAxis {
  return Array.isArray(axis) ? (axis[0] || {}) : (axis && typeof axis === 'object' ? axis : {});
}

function unitInAxisTemplate(axisObj: RawAxis | undefined): string | undefined {
  const fmt = axisObj?.axisLabel?.formatter;
  const match = typeof fmt === 'string' ? /^\s*\{value\}([^{}]*)$/.exec(fmt) : null;
  return match ? clampString(match[1], 12) : undefined;
}

function unitFromAxis(axisObj: RawAxis | undefined): string {
  if (!axisObj || typeof axisObj !== 'object') return '';
  const templateUnit = unitInAxisTemplate(axisObj);
  if (templateUnit !== undefined) return templateUnit;
  const fmt = typeof axisObj.axisLabel?.formatter === 'string' ? axisObj.axisLabel.formatter : '';
  const name = typeof axisObj.name === 'string' ? axisObj.name : '';
  const combined = `${fmt} ${name}`;
  if (/%|％/.test(combined)) return '%';
  const match = /\b(bp|亿|万|元|天|年|倍|°|ms|s)\b/i.exec(combined) || /(°|℃|亿|万|元|天|年|倍)/.exec(combined);
  return match ? match[1]! : '';
}

function unwrapSeriesDatumValue(entry: RawItem | undefined): number | null {
  const value = entry && typeof entry === 'object' && !Array.isArray(entry) ? entry.value ?? entry.y ?? entry.val : entry;
  return parseNumericValue(Array.isArray(value) ? value[1] : value);
}

function categoryLabel(value: unknown): string {
  return clampString(value && typeof value === 'object' ? (value as RawItem).value : value, 24);
}

function nativeSeriesType(series: RawSeries): string {
  return String(series.type || '').trim().toLowerCase();
}

function importBoxplot(boxes: RawSeries, series: RawSeries[], axis: RawAxis) {
  const rows = Array.isArray(boxes.data) ? boxes.data.slice(0, MAX_BOXPLOT_ITEMS) : [];
  const labels = rows.map((row, index) => categoryLabel(axis.data?.[index]) || clampString(row?.name, 36) || `第 ${index + 1} 组`);
  const highlights = new Map<number, { highlight: number; highlightLabel?: string }>();
  for (const entry of series.filter(candidate => nativeSeriesType(candidate) === 'scatter')) {
    for (const point of Array.isArray(entry.data) ? entry.data : []) {
      const pair = Array.isArray(point) ? point : point?.value;
      if (!Array.isArray(pair)) continue;
      const index = typeof pair[0] === 'number' && Number.isInteger(pair[0]) ? pair[0] : labels.indexOf(categoryLabel(pair[0]));
      const highlight = parseNumericValue(pair[1]);
      if (index >= 0 && index < rows.length && highlight !== null && !highlights.has(index)) {
        highlights.set(index, { highlight, highlightLabel: Array.isArray(point) ? undefined : clampString(point.name, 24) });
      }
    }
  }
  return rows.map((row, index) => ({ label: labels[index], values: Array.isArray(row) ? row : row?.value,
    note: row?.note, ...highlights.get(index) }));
}

/**
 * Convert a standard Apache ECharts `option` object/JSON string into a validated,
 * theme-safe `chart-spec` (ignoring hardcoded colors and unsafe formatter strings).
 */
export function parseEChartsOptionToSpec(rawOption: unknown, { fallbackTitle = '' } = {}): ChartSpec | null {
  const opt = (typeof rawOption === 'string' ? tryParseSpecJson(rawOption) : rawOption) as RawECharts | null;
  if (!opt || typeof opt !== 'object' || Array.isArray(opt)) return null;
  const rawSeries = Array.isArray(opt.series) ? opt.series.filter(s => s && typeof s === 'object') : [];
  if (!rawSeries.length) return null;

  const titleObj = Array.isArray(opt.title) ? (opt.title[0] || {}) : (opt.title && typeof opt.title === 'object' ? opt.title : {});
  const title = clampString(titleObj.text || (typeof opt.title === 'string' ? opt.title : '') || fallbackTitle, 72);
  const subtitle = clampString(titleObj.subtext || opt.subtitle || '', 96);

  const primaryType = nativeSeriesType(rawSeries[0]!);
  const firstBoxplot = rawSeries.find(entry => nativeSeriesType(entry) === 'boxplot');
  if (firstBoxplot) {
    const yAxis = axisObject(opt.yAxis);
    return parseChartSpec({ type: 'boxplot', title, subtitle, yLabel: yAxis.name,
      unit: unitInAxisTemplate(yAxis) ?? (unitFromAxis(yAxis) || inferPctUnit(title, subtitle)),
      items: importBoxplot(firstBoxplot, rawSeries, axisObject(opt.xAxis)) });
  }

  if (primaryType === 'funnel') {
    const first = rawSeries[0]!;
    return parseChartSpec({ type: 'funnel', title, subtitle, items: first.data,
      ...(typeof opt.unit === 'string' ? { unit: opt.unit } : {}) });
  }

  if (primaryType === 'pie') {
    const first = rawSeries[0]!;
    const items = (Array.isArray(first.data) ? first.data : [])
      .map(d => (d && typeof d === 'object' ? { label: d.name ?? d.label, value: d.value, note: d.note } : null))
      .filter(Boolean);
    if (!items.length) return null;
    const isDonut = Array.isArray(first.radius) && first.radius.length >= 2 && String(first.radius[0]) !== '0' && String(first.radius[0]) !== '0%';
    return parseChartSpec({
      type: isDonut ? 'donut' : 'pie',
      ...(isDonut ? { donut: true } : {}),
      title,
      subtitle,
      items,
    });
  }

  if (primaryType === 'gauge') {
    const items = rawSeries.flatMap(s => (Array.isArray(s.data) ? s.data : []).map(d => ({
      label: d?.name || s.name || title || '指标',
      value: d?.value ?? d,
      note: d?.note || '',
    })));
    return parseChartSpec({ type: 'gauge', title, subtitle, min: rawSeries[0]!.min, max: rawSeries[0]!.max, items });
  }

  if (primaryType === 'radar') {
    const radarObj = Array.isArray(opt.radar) ? (opt.radar[0] || {}) : (opt.radar && typeof opt.radar === 'object' ? opt.radar : {});
    const indicators = Array.isArray(radarObj.indicator)
      ? radarObj.indicator
      : Array.isArray(radarObj.indicators) ? radarObj.indicators : [];
    const series = [];
    for (const s of rawSeries) {
      for (const d of (Array.isArray(s.data) ? s.data : [])) {
        if (d && Array.isArray(d.value)) {
          series.push({ name: d.name || s.name || `系列 ${series.length + 1}`, values: d.value });
        }
      }
    }
    return parseChartSpec({ type: 'radar', title, subtitle, indicators, series });
  }

  if (primaryType === 'heatmap') {
    const xAxis = axisObject(opt.xAxis);
    const yAxis = axisObject(opt.yAxis);
    const xLabels = Array.isArray(xAxis.data) ? xAxis.data : [];
    const yLabels = Array.isArray(yAxis.data) ? yAxis.data : [];
    const cells = Array.isArray(rawSeries[0]!.data) ? rawSeries[0]!.data : [];
    return parseChartSpec({
      type: 'heatmap',
      title,
      subtitle,
      unit: unitFromAxis(xAxis) || unitFromAxis(yAxis) || inferPctUnit(title, subtitle, []),
      xLabels,
      yLabels,
      cells,
    });
  }

  if (primaryType === 'sankey') {
    const first = rawSeries[0]!;
    return parseChartSpec({
      type: 'sankey',
      title,
      subtitle,
      links: Array.isArray(first.links) ? first.links : (Array.isArray(first.data) ? first.data : []),
    });
  }

  if (primaryType === 'treemap') {
    const first = rawSeries[0]!;
    return parseChartSpec({
      type: 'treemap',
      title,
      subtitle,
      items: Array.isArray(first.data) ? first.data : [],
    });
  }

  if (primaryType === 'scatter' || primaryType === 'effectscatter') {
    const xAxis = axisObject(opt.xAxis);
    const yAxis = axisObject(opt.yAxis);
    const xLabel = clampString(xAxis.name || 'X 轴', 32);
    const yLabel = clampString(yAxis.name || 'Y 轴', 32);
    const xUnit = unitFromAxis(xAxis);
    const yUnit = unitFromAxis(yAxis);
    const series = rawSeries.map((s, idx) => {
      const pts = (Array.isArray(s.data) ? s.data : []).map(pt => {
        if (Array.isArray(pt)) {
          return {
            x: pt[0],
            y: pt[1],
            ...(pt[2] !== undefined && parseNumericValue(pt[2]) !== null ? { size: pt[2] } : {}),
            ...(typeof pt[3] === 'string' ? { label: pt[3] } : {}),
          };
        }
        if (pt && typeof pt === 'object') {
          if (Array.isArray(pt.value)) {
            return {
              x: pt.value[0],
              y: pt.value[1],
              ...(pt.value[2] !== undefined && parseNumericValue(pt.value[2]) !== null ? { size: pt.value[2] } : {}),
              label: pt.name ?? pt.label ?? (typeof pt.value[3] === 'string' ? pt.value[3] : ''),
              note: pt.note || '',
            };
          }
          return pt;
        }
        return null;
      }).filter(Boolean);
      return {
        name: clampString(s.name || `系列 ${idx + 1}`, 28),
        points: pts,
      };
    }).filter(s => s.points.length);
    return parseChartSpec({
      type: 'scatter',
      title,
      subtitle,
      xLabel,
      yLabel,
      ...(xUnit ? { xUnit } : {}),
      ...(yUnit ? { yUnit } : {}),
      series,
    });
  }

  if (primaryType === 'line' || primaryType === 'bar') {
    const xAxes = Array.isArray(opt.xAxis) ? opt.xAxis : (opt.xAxis ? [opt.xAxis] : []);
    const yAxes = Array.isArray(opt.yAxis) ? opt.yAxis : (opt.yAxis ? [opt.yAxis] : []);
    const xAxis = xAxes[0] || {};
    const yAxis = yAxes[0] || {};
    const cartesian = rawSeries.filter(s => nativeSeriesType(s) === 'bar' || nativeSeriesType(s) === 'line');
    const mixed = cartesian.some(s => nativeSeriesType(s) === 'bar') && cartesian.some(s => nativeSeriesType(s) === 'line');
    const combo = mixed || cartesian.some(s => typeof s.id === 'string' && /^unk-combo-\d+$/.test(s.id));
    const horizontalBar = !combo && primaryType === 'bar' && (Array.isArray(yAxis.data) || String(yAxis.type || '').toLowerCase() === 'category');
    const catAxis = horizontalBar ? yAxis : xAxis;
    const valAxis = horizontalBar ? xAxis : yAxis;
    const labels = Array.isArray(catAxis.data) ? catAxis.data.map(categoryLabel) : [];
    if (!labels.length) return null;
    const unit = unitInAxisTemplate(valAxis) ?? (unitFromAxis(valAxis) || (!combo ? unitFromAxis(yAxes[1]) : '') || inferPctUnit(title, subtitle, []));
    const y2Unit = unitFromAxis(yAxes[1]);

    if (!horizontalBar && cartesian.length === 2 && cartesian.every(s => s.stack === 'waterfall' && nativeSeriesType(s) === 'bar')) {
      const baseline = cartesian.find(s => s.id === 'unk-waterfall-baseline' || s.silent === true && s.itemStyle
        && typeof s.itemStyle === 'object' && ((s.itemStyle as RawItem).opacity === 0 || (s.itemStyle as RawItem).color === 'transparent'));
      const visible = baseline && cartesian.find(s => s !== baseline);
      if (visible && Array.isArray(visible.data)) {
        return parseChartSpec({ type: 'waterfall', title, subtitle, unit, items: visible.data.map((entry, index) => ({
          label: labels[index], value: unwrapSeriesDatumValue(entry), kind: entry?.kind, note: entry?.note,
          isStart: entry?.isStart, isTotal: entry?.isTotal,
        })) });
      }
    }

    if (horizontalBar && rawSeries.length === 1) {
      const rawVals = Array.isArray(rawSeries[0]!.data) ? rawSeries[0]!.data : [];
      const items = labels.map((label, idx) => ({
        label,
        value: unwrapSeriesDatumValue(rawVals[idx]),
        ...(rawVals[idx]?.note ? { note: rawVals[idx]!.note } : {}),
      })).filter(item => item.label && item.value !== null);
      if (items.length) {
        return parseChartSpec({
          type: 'hbar',
          title,
          subtitle,
          unit,
          items,
        });
      }
    }

    const maxPoints = cartesian.some(s => nativeSeriesType(s) === 'line') ? MAX_LINE_POINTS : MAX_CATEGORY_POINTS;
    const safeLabels = labels.slice(0, maxPoints);
    const mappedSeries = cartesian.map((s, idx) => {
      const kind = nativeSeriesType(s);
      const rawVals = Array.isArray(s.data) ? s.data : [];
      const values = safeLabels.map((_, i) => unwrapSeriesDatumValue(rawVals[i]));
      const dashed = String(s.lineStyle?.type || '').toLowerCase() === 'dashed' || s.dashed === true;
      return {
        name: clampString(s.name || `系列 ${idx + 1}`, 32),
        values,
        ...(combo ? { kind, colorBySign: s.colorBySign } : {}),
        ...(kind === 'line' ? {
          dashed,
          area: Boolean(s.areaStyle),
          smooth: s.smooth === undefined ? undefined : Boolean(s.smooth),
        } : {}),
        ...(s.yAxisIndex === 1 || s.yAxisIndex === 0 ? { yAxisIndex: s.yAxisIndex } : {}),
        ...(kind === 'bar' && s.stack ? { stack: s.stack } : {}),
      };
    });

    return parseChartSpec({
      type: combo ? 'combo' : primaryType,
      title,
      subtitle,
      unit,
      ...(combo || primaryType === 'line' ? {
        yLabel: clampString(yAxis.name || '', 28),
        y2Label: clampString(yAxes[1]?.name || '', 28),
        ...(y2Unit ? { y2Unit } : {}),
      } : {}),
      labels: safeLabels,
      series: mappedSeries,
    });
  }

  return null;
}

/** Serialize a normalized chart spec into compact JSON suitable for ` ```fund-chart `. */
export function serializeChartSpecForFence(spec: ChartSpec | null | undefined): string {
  if (!spec || typeof spec !== 'object') return '';
  const payload: RawChart = {
    type: spec.type === 'donut' && spec.pie ? 'pie' : spec.type,
    ...(spec.title ? { title: spec.title } : {}),
    ...(spec.subtitle ? { subtitle: spec.subtitle } : {}),
    ...(spec.source ? { source: spec.source } : {}),
  };
  if (spec.type === 'hbar') {
    if (spec.unit) payload.unit = spec.unit;
    if (spec.colorBySign) payload.colorBySign = true;
    payload.items = spec.items.map(i => ({ label: i.label, value: i.value, ...(i.note ? { note: i.note } : {}) }));
  } else if (spec.type === 'donut') {
    if (spec.unit) payload.unit = spec.unit;
    if (spec.centerLabel) payload.centerLabel = spec.centerLabel;
    if (spec.centerValue) payload.centerValue = spec.centerValue;
    payload.items = spec.items.map(i => ({ label: i.label, value: i.value, ...(i.note ? { note: i.note } : {}) }));
  } else if (spec.type === 'gauge') {
    if (spec.unit) payload.unit = spec.unit;
    payload.min = spec.min;
    payload.max = spec.max;
    payload.items = spec.items.map(i => ({ label: i.label, value: i.value, ...(i.note ? { note: i.note } : {}) }));
  } else if (spec.type === 'scatter') {
    payload.xLabel = spec.xLabel;
    payload.yLabel = spec.yLabel;
    if (spec.xUnit) payload.xUnit = spec.xUnit;
    if (spec.yUnit) payload.yUnit = spec.yUnit;
    if (spec.sizeLabel) payload.sizeLabel = spec.sizeLabel;
    if (spec.sizeUnit) payload.sizeUnit = spec.sizeUnit;
    if (spec.includeZero) payload.includeZero = true;
    if (spec.refLines?.length) payload.refLines = spec.refLines;
    payload.series = spec.series;
  } else if (spec.type === 'radar') {
    if (spec.unit) payload.unit = spec.unit;
    payload.indicators = spec.indicators;
    payload.series = spec.series;
  } else if (spec.type === 'heatmap') {
    if (spec.unit) payload.unit = spec.unit;
    if (spec.colorBySign) payload.colorBySign = true;
    payload.xLabels = spec.xLabels;
    payload.yLabels = spec.yLabels;
    payload.cells = spec.cells;
  } else if (spec.type === 'sankey') {
    if (spec.unit) payload.unit = spec.unit;
    payload.links = spec.links;
  } else if (spec.type === 'treemap' || spec.type === 'waterfall' || spec.type === 'boxplot' || spec.type === 'funnel') {
    payload.unit = spec.unit;
    payload.items = spec.items;
    if (spec.type === 'boxplot' && spec.yLabel) payload.yLabel = spec.yLabel;
  } else {
    if (spec.unit || spec.type === 'combo') payload.unit = spec.unit;
    if (spec.type === 'line' || spec.type === 'combo') {
      if (spec.yLabel) payload.yLabel = spec.yLabel;
      if (spec.y2Label) payload.y2Label = spec.y2Label;
      if (spec.y2Unit) payload.y2Unit = spec.y2Unit;
    } else if (spec.stack) {
      payload.stack = true;
    }
    if (spec.colorBySign !== undefined) payload.colorBySign = spec.colorBySign;
    payload.labels = spec.labels;
    payload.series = spec.series;
  }
  return JSON.stringify(payload);
}

/**
 * Validate and normalize a `chart` or `fund-chart` JSON specification.
 * Falls back to `parseEChartsOptionToSpec` when given a standard ECharts `option` object.
 * Returns null if the JSON is malformed or missing minimum required data.
 */
export function parseChartSpec(rawText: unknown): ChartSpec | null {
  const parsed = (typeof rawText === 'string' ? tryParseSpecJson(rawText) : rawText) as RawChart | null;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;

  const rawType = String(parsed.type || '').trim().toLowerCase();
  const type = CHART_TYPE_SET.has(rawType) ? rawType as ChartType
    : Object.hasOwn(TYPE_ALIASES, rawType) ? TYPE_ALIASES[rawType as keyof typeof TYPE_ALIASES] : '';
  if (!type) {
    if (Array.isArray(parsed.series)) return parseEChartsOptionToSpec(parsed);
    return null;
  }

  const meta = {
    title: clampString(parsed.title, 72),
    subtitle: clampString(parsed.subtitle || parsed.asOf || parsed.period, 96),
    source: clampString(parsed.source, 48),
    unitExplicit: parsed.unit !== undefined && parsed.unit !== null,
    unit: clampString(parsed.unit ?? '', 12),
  };

  if (type === 'donut' || type === 'hbar') return parseDonutOrHbarSpec(type, rawType, parsed, meta);
  if (type === 'gauge') return parseGaugeSpec(parsed, meta);
  if (type === 'scatter') return parseScatterSpec(parsed, meta);
  if (type === 'radar') return parseRadarSpec(parsed, meta);
  if (type === 'heatmap') return parseHeatmapSpec(parsed, meta);
  if (type === 'sankey') return parseSankeySpec(parsed, meta);
  if (type === 'treemap') return parseTreemapSpec(parsed, meta);
  if (type === 'combo') return parseComboSpec(parsed, meta);
  if (type === 'waterfall') return parseWaterfallSpec(parsed, meta);
  if (type === 'boxplot') return parseBoxplotSpec(parsed, meta);
  if (type === 'funnel') return parseFunnelSpec(parsed, meta);
  return parseLineOrBarSpec(type, rawType, parsed, meta);
}

function flattenTreemapLines(items: TreemapItem[], unit: string, depth = 0): string[] {
  const lines = [];
  const indent = depth > 0 ? '  '.repeat(depth) : '';
  for (const item of items) {
    lines.push(`${indent}${item.name}：${formatChartValue(item.value, { unit })}${item.note ? `（${item.note}）` : ''}`);
    if (item.children?.length) {
      lines.push(...flattenTreemapLines(item.children, unit, depth + 1));
    }
  }
  return lines;
}

/** Convert a normalized chart spec into concise readable Chinese plain text for clipboard/export preview. */
export function formatChartSpecPlainText(spec: ChartSpec | null | undefined): string | null {
  if (!spec || typeof spec !== 'object') return null;
  const head = [spec.title, spec.subtitle].filter(Boolean).join(' · ');

  let rows: string[] = [];
  if (spec.type === 'scatter') {
    for (const s of spec.series) {
      for (const pt of s.points) {
        const xText = formatChartValue(pt.x, { unit: spec.xUnit, signed: spec.xMin < 0 && spec.xUnit === '%' });
        const yText = formatChartValue(pt.y, { unit: spec.yUnit, signed: spec.yMin < 0 && spec.yUnit === '%' });
        const sizeText = pt.size !== undefined ? `，${spec.sizeLabel || '规模'}=${formatChartValue(pt.size, { unit: spec.sizeUnit })}` : '';
        rows.push(`${s.name}${pt.label ? ` · ${pt.label}` : ''}：${spec.xLabel}=${xText}，${spec.yLabel}=${yText}${sizeText}${pt.note ? `（${pt.note}）` : ''}`);
      }
    }
  } else if (spec.type === 'radar') {
    rows = spec.series.map(s => {
      const pairs = spec.indicators.map((ind, idx) =>
        `${ind.name} ${formatChartValue(s.values[idx], { unit: spec.unit })}`).join('，');
      return `${s.name}：${pairs}`;
    });
  } else if (spec.type === 'heatmap') {
    rows = spec.cells.map(([xi, yi, val]) =>
      `${spec.yLabels[yi]} · ${spec.xLabels[xi]}：${formatChartValue(val, { unit: spec.unit, signed: spec.colorBySign })}`);
  } else if (spec.type === 'sankey') {
    rows = spec.links.map(link =>
      `${link.source} → ${link.target}：${formatChartValue(link.value, { unit: spec.unit })}`);
  } else if (spec.type === 'treemap') {
    rows = flattenTreemapLines(spec.items, spec.unit);
  } else if (spec.type === 'waterfall') {
    rows = waterfallSteps(spec.items).map(step =>
      `${step.label}：${formatChartValue(step.value, { unit: spec.unit, signed: step.kind === 'delta' })}`
      + `${step.kind === 'delta' ? `，累计 ${formatChartValue(step.total, { unit: spec.unit })}` : ''}${step.note ? `（${step.note}）` : ''}`);
  } else if (spec.type === 'boxplot') {
    rows = spec.items.map(item => {
      const stats = boxplotValues(item).map((value, index) => `${BOXPLOT_STAT_LABELS[index]} ${formatChartValue(value, { unit: spec.unit })}`);
      if (item.highlight !== undefined) stats.push(`${item.highlightLabel || '目标落点'} ${formatChartValue(item.highlight, { unit: spec.unit })}`);
      return `${item.label}：${stats.join('，')}${item.note ? `（${item.note}）` : ''}`;
    });
  } else if (spec.type === 'funnel') {
    rows = spec.items.map(item => {
      const share = funnelRetention(item.value, spec.items[0]!.value);
      return `${item.label}：${formatChartValue(item.value, { unit: spec.unit })}`
        + `${share === null ? '' : `，留存 ${formatChartValue(share, { unit: '%', decimals: 1 })}`}${item.note ? `（${item.note}）` : ''}`;
    });
  } else if (spec.items) {
    rows = spec.items.map(item =>
      `${item.label}：${formatChartValue(item.value, { unit: spec.unit, signed: Boolean(spec.colorBySign || spec.hasNegative) })}${item.note ? `（${item.note}）` : ''}`);
  } else if (spec.labels && spec.series) {
    rows = spec.labels.map((label, idx) => {
      const vals = spec.series
        .map(s => {
          if (s.values[idx] === null) return null;
          const sUnit = s.yAxisIndex === 1 && spec.y2Unit ? spec.y2Unit : spec.unit;
          return `${spec.series.length > 1 ? `${s.name} ` : ''}${formatChartValue(s.values[idx], { unit: sUnit, signed: Boolean(spec.colorBySign || spec.hasNegative || sUnit === '%') })}`;
        })
        .filter(Boolean)
        .join(' / ');
      return `${label}：${vals}`;
    });
  }

  if (!rows.length) return head || null;
  return head ? `${head}\n${rows.join('\n')}` : rows.join('\n');
}

const ASCII_BLOCK_CHAR_RE = /[█▓▒▉▊▋▌▍▎▏]/;
const ASCII_SINGLE_BAR_FIRST_WIDE_RE = /^(.+?)\s{2,}([█▓▒▉▊▋▌▍▎▏]+)\s+([+\-＋−]?\d+(?:\.\d+)?)(%|bp|亿|万|元|天|年|倍)?\s*$/i;
const ASCII_SINGLE_BAR_FIRST_RE = /^(.+?)\s+([█▓▒▉▊▋▌▍▎▏]+)\s+([+\-＋−]?\d+(?:\.\d+)?)(%|bp|亿|万|元|天|年|倍)?\s*$/i;
const ASCII_SINGLE_VAL_FIRST_WIDE_RE = /^(.+?)\s{2,}([+\-＋−]?\d+(?:\.\d+)?)(%|bp|亿|万|元|天|年|倍)?\s+([█▓▒▉▊▋▌▍▎▏]+)\s*$/i;
const ASCII_SINGLE_VAL_FIRST_RE = /^(.+?)\s+([+\-＋−]?\d+(?:\.\d+)?)(%|bp|亿|万|元|天|年|倍)?\s+([█▓▒▉▊▋▌▍▎▏]+)\s*$/i;
const ASCII_GROUP_PAIR_RE = /(?:([+\-＋−]?\d+(?:\.\d+)?)(%|bp|亿|万|元|天|年|倍)?\s+[█▓▒▉▊▋▌▍▎▏]+|[█▓▒▉▊▋▌▍▎▏]+\s+([+\-＋−]?\d+(?:\.\d+)?)(%|bp|亿|万|元|天|年|倍)?)/gi;

function mostCommonUnit(units: string[]): string {
  const counts = new Map<string, number>();
  let best = '';
  let bestCount = 0;
  for (const unit of units) {
    if (!unit) continue;
    const count = (counts.get(unit) || 0) + 1;
    counts.set(unit, count);
    if (count > bestCount) {
      best = unit;
      bestCount = count;
    }
  }
  return best;
}

function splitTrailingNote(line: string) {
  const noteMatch = /\s+(?:←|<-)\s*(.+)$/.exec(line);
  if (!noteMatch) return { body: line, note: '' };
  return {
    body: line.slice(0, noteMatch.index).trimEnd(),
    note: clampString(noteMatch[1], 48),
  };
}

function parseGroupedAsciiBars(lines: string[], fallbackTitle: string): ChartSpec | null {
  if (lines.length < 3 || ASCII_BLOCK_CHAR_RE.test(lines[0]!)) return null;
  const seriesNames = lines[0]!.trim().split(/\s{2,}/).map(s => clampString(s, 24)).filter(Boolean);
  if (seriesNames.length < 2 || seriesNames.length > 4) return null;

  const dataLines = lines.slice(1);
  const parsedRows: { label: string; values: number[] }[] = [];
  const units = [];

  for (const rawLine of dataLines) {
    const { body } = splitTrailingNote(rawLine);
    ASCII_GROUP_PAIR_RE.lastIndex = 0;
    const matches = [...body.matchAll(ASCII_GROUP_PAIR_RE)];
    if (matches.length !== seriesNames.length) continue;
    const label = clampString(body.slice(0, matches[0]!.index), 36);
    if (!label) continue;
    const values = [];
    let valid = true;
    for (const m of matches) {
      const valStr = m[1] ?? m[3];
      const unitStr = m[2] ?? m[4] ?? '';
      const num = parseNumericValue(valStr);
      if (num === null) {
        valid = false;
        break;
      }
      values.push(num);
      if (unitStr) units.push(unitStr);
    }
    if (valid) parsedRows.push({ label, values });
  }

  if (parsedRows.length < 2 || parsedRows.length / dataLines.length < 0.8) return null;
  return parseChartSpec({
    type: 'bar',
    title: clampString(fallbackTitle, 72) || '多期指标对比',
    unit: mostCommonUnit(units),
    labels: parsedRows.map(r => r.label),
    series: seriesNames.map((name, idx) => ({
      name,
      values: parsedRows.map(r => r.values[idx]),
    })),
  });
}

function parseSingleAsciiBarLine(line: string) {
  const { body, note } = splitTrailingNote(line);
  let m = ASCII_SINGLE_BAR_FIRST_WIDE_RE.exec(body) || ASCII_SINGLE_BAR_FIRST_RE.exec(body);
  if (m) {
    const value = parseNumericValue(m[3]);
    if (value === null) return null;
    return { label: clampString(m[1], 36), value, unit: m[4] || '', note };
  }
  m = ASCII_SINGLE_VAL_FIRST_WIDE_RE.exec(body) || ASCII_SINGLE_VAL_FIRST_RE.exec(body);
  if (m) {
    const value = parseNumericValue(m[2]);
    if (value === null) return null;
    return { label: clampString(m[1], 36), value, unit: m[3] || '', note };
  }
  return null;
}

/**
 * Deterministically convert Unicode block-character bar charts (e.g. `████`)
 * from plain code blocks into validated ECharts specs.
 */
export function parseAsciiBarChartSpec(rawText: unknown, { fallbackTitle = '' } = {}): ChartSpec | null {
  const lines = String(rawText ?? '')
    .split(/\r?\n/)
    .map(line => line.trimEnd())
    .filter(line => line.trim().length > 0);
  if (lines.length < 2 || lines.length > MAX_CATEGORY_POINTS + 1) return null;
  const barLineCount = lines.filter(line => ASCII_BLOCK_CHAR_RE.test(line)).length;
  if (barLineCount < 2) return null;

  const grouped = parseGroupedAsciiBars(lines, fallbackTitle);
  if (grouped) return grouped;

  const items = [];
  const units = [];
  for (const line of lines) {
    const parsed = parseSingleAsciiBarLine(line);
    if (!parsed || !parsed.label) continue;
    items.push({
      label: parsed.label,
      value: parsed.value,
      ...(parsed.note ? { note: parsed.note } : {}),
    });
    if (parsed.unit) units.push(parsed.unit);
  }

  if (items.length < 2 || items.length / lines.length < 0.8) return null;
  return parseChartSpec({
    type: 'hbar',
    title: clampString(fallbackTitle, 72) || '量化指标对比',
    unit: mostCommonUnit(units),
    items,
  });
}
