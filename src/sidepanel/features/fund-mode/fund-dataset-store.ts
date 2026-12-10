import { MAX_LINE_POINTS } from '../charts/chart-spec.ts';

export const FUND_DATASET_METRICS = ['cumulative_return', 'unit_nav', 'acc_nav', 'drawdown'] as const;
export const MAX_FUND_DATASET_BINDINGS = 6;

type Metric = typeof FUND_DATASET_METRICS[number];
type Column = 'unit_nav' | 'acc_nav' | 'adjusted_nav' | 'return_pct' | 'unscaled_cumulative_return' | 'reported_return_pct' | 'reported_return';
type ReturnUnit = 'percent' | 'ratio';
type RecordValue = Record<string, unknown>;
type Values = Partial<Record<Column, number>>;
type DatedValue = { date: string; value: number };
type Point = { date: string; values: Values };
type Field = { column: Column; returnUnit?: ReturnUnit };
type SeriesContext = { label: string; returnUnit?: ReturnUnit; navUnit?: string; field?: Field; defaultNav?: boolean };
type LineChart = { type: 'line'; title: string; subtitle: string; source: string; unit: string; yLabel: string;
  y2Unit?: string; y2Label?: string; labels: string[]; series: { name: string; values: (number | null)[]; yAxisIndex: number; dashed?: boolean; area?: boolean }[] };
type ChartSeries = { metric: Metric; relative: boolean; observations: Map<string, number | null>; name: string };

interface Dataset {
  id: string;
  label: string;
  rawRows: readonly unknown[];
  groupRowCount?: number;
  points: Point[];
  navUnit: string;
  columns: Set<Column>;
  basis: Column | undefined;
  dateConflicts: number;
}

const DATE_FIELDS = ['navdate', 'netvaluedate', 'networthdate', 'tradedate', 'tradingdate', 'navday', 'tradeday', 'tradingday', 'caldate', 'statdate',
  'valuedate', 'valuationdate', 'date', '净值日期', '净值日', '交易日期', '日期'];
const LEVEL_FIELDS = [
  ['unit_nav', ['unitnav', 'unitnetvalue', 'nav', 'netvalue', 'unitvalue', 'portfolionav', 'strategynav', 'portfolionetvalue', 'strategynetvalue', 'unitnetworth', 'networth', '单位净值', '净值']],
  ['acc_nav', ['accnav', 'accunitnav', 'accumnav', 'cumnav', 'cumulativenav', 'accumulativenav', 'accumulatednav', 'cumulativeunitnav', 'accnetvalue', 'cumulativenetvalue', 'accumulatednetvalue', 'accumulativenetvalue', 'totalnav', 'totalnetworth', 'cumulativenetworth', '累计净值']],
  ['adjusted_nav', ['adjustednav', 'adjnav', 'adjustednetvalue', 'adjnetvalue', '复权净值']],
] as const;
const CUMULATIVE_RETURN_FIELD = /^(?:(?:cum|acc|accum|accumulated|accumulative|cumulative|total|backtest|portfolio|strategy)(?:return|profit|yield|income)(?:rate)?|累计收益率)(pct|percent|percentage|ratio|fraction|decimal)?$/;
const NATIVE_RETURN_FIELD = /^(?:return|profit|yield|dailyreturn|dayreturn|dailychange)(?:rate)?(pct|percent|percentage|ratio|fraction|decimal)?$/;
const NAV_HISTORY_TOOL = /nav.?history|net.?value.?history/i;
const SERIES_TOOL = /nav.?history|net.?value.?history|back.?test|strategy.?nav|portfolio.?nav/i;
const BASIS_PRIORITY = ['return_pct', 'adjusted_nav', 'acc_nav', 'unit_nav'] as const;
const SUMMARY_FALLBACK = [...BASIS_PRIORITY, 'unscaled_cumulative_return', 'reported_return_pct', 'reported_return'] as const;
const METRIC_LABELS: Record<Metric, string> = {
  cumulative_return: '累计收益率',
  unit_nav: '单位净值',
  acc_nav: '累计净值',
  drawdown: '动态回撤',
};

function record(value: unknown): RecordValue | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : undefined;
}

function text(value: unknown, limit: number): string {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').slice(0, limit) : '';
}

function fieldKey(key: string) {
  return key.toLowerCase().replace(/[_\s-]/g, '');
}

function normalizeDate(value: unknown) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const input = String(value).trim();
  const match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T ]\d{2}:\d{2}.*)?$/.exec(input)
    || /^(\d{4})(\d{2})(\d{2})$/.exec(input);
  if (!match) return '';
  const date = `${match[1]}-${match[2]!.padStart(2, '0')}-${match[3]!.padStart(2, '0')}`;
  const ms = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().startsWith(date) ? date : '';
}

function identity(fields: RecordValue) {
  return text(fields.fundcode ?? fields.pocode ?? fields.portfoliocode ?? fields.strategycode ?? fields.benchmarkcode ?? fields.indexcode ?? fields.code, 24);
}

function seriesLabel(fields: RecordValue) {
  const name = text(fields.fundname ?? fields.portfolioname ?? fields.strategyname ?? fields.benchmarkname ?? fields.indexname ?? fields.name, 36);
  return [identity(fields), name].filter(Boolean).join(' ');
}

function returnUnit(value: unknown): ReturnUnit | undefined {
  const unit = text(value, 20).toLowerCase();
  if (/^(?:%|％|pct|percent|percentage|百分比|百分点)$/.test(unit)) return 'percent';
  if (/^(?:ratio|fraction|decimal|小数)$/.test(unit)) return 'ratio';
}

function navUnit(value: unknown) {
  const unit = text(value, 12);
  return /^(?:元|人民币元|美元|港元|点|CNY|RMB|USD|HKD|EUR|JPY|GBP)$/i.test(unit) ? unit : undefined;
}

function declaredReturnUnit(fields: RecordValue) {
  return returnUnit(fields.cumulativereturnunit ?? fields.returnrateunit ?? fields.returnunit ?? fields.yieldunit ?? fields.unit);
}

function containerField(key: string): Field | undefined {
  const normalized = fieldKey(key).replace(/(?:history|trend|series|list|curve|data|records|values)$/, '');
  for (const [column, keys] of LEVEL_FIELDS) {
    if (keys.some(alias => alias === normalized)) return { column };
  }
  const cumulative = CUMULATIVE_RETURN_FIELD.exec(normalized);
  if (cumulative) return { column: 'return_pct', returnUnit: returnUnit(cumulative[1]) };
}

function readValue(raw: unknown, allowPercent: boolean): { value: number; percent: boolean } | undefined {
  if (typeof raw === 'number') return Number.isFinite(raw) ? { value: raw, percent: false } : undefined;
  if (typeof raw !== 'string') return undefined;
  const input = raw.trim().replace(/−/g, '-').replace(/＋/g, '+');
  const percent = /[%％]$/.test(input);
  if (percent && !allowPercent) return undefined;
  const numeric = percent ? input.slice(0, -1).trim() : input;
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(numeric)) return undefined;
  const value = Number(numeric);
  return Number.isFinite(value) ? { value, percent } : undefined;
}

function assignValue(values: Values, field: Field, raw: unknown, declaredUnit?: ReturnUnit) {
  const isReturn = field.column === 'return_pct' || field.column === 'reported_return_pct';
  const number = readValue(raw, isReturn);
  if (!number) return;
  if (!isReturn) {
    values[field.column] ??= number.value;
    return;
  }
  const unit = number.percent ? 'percent' : field.returnUnit ?? declaredUnit;
  if (!unit) {
    const unscaled = field.column === 'return_pct' ? 'unscaled_cumulative_return' : 'reported_return';
    values[unscaled] ??= number.value;
    return;
  }
  const percent = unit === 'ratio' ? number.value * 100 : number.value;
  if (Number.isFinite(percent)) values[field.column] ??= percent;
}

function normalizedFields(value: RecordValue): RecordValue {
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [fieldKey(key), entry]));
}

function parseRow(row: unknown, context: SeriesContext) {
  const obj = record(row);
  const fields = obj ? normalizedFields(obj) : undefined;
  let date = '';
  if (fields) {
    for (const key of DATE_FIELDS) {
      date = normalizeDate(fields[key]);
      if (date) break;
    }
  } else if (Array.isArray(row) && (context.field || context.defaultNav)) {
    date = normalizeDate(row[0]);
  }
  if (!date) return null;

  const values: Values = {};
  let hasSeriesField = false;
  const unit = (fields ? declaredReturnUnit(fields) : undefined) ?? context.returnUnit;
  if (fields) {
    for (const [column, aliases] of LEVEL_FIELDS) {
      for (const key of aliases) {
        if (!Object.hasOwn(fields, key)) continue;
        hasSeriesField = true;
        assignValue(values, { column }, fields[key]);
        if (values[column] !== undefined) break;
      }
    }
    for (const [key, value] of Object.entries(fields)) {
      const cumulative = CUMULATIVE_RETURN_FIELD.exec(key);
      const native = cumulative ? null : NATIVE_RETURN_FIELD.exec(key);
      if (cumulative || native) {
        hasSeriesField = true;
        const column = cumulative ? 'return_pct' : 'reported_return_pct';
        assignValue(values, { column, returnUnit: returnUnit((cumulative ?? native)?.[1]) }, value, unit);
      }
    }
  }
  const field = context.field ?? (context.defaultNav && !hasSeriesField ? { column: 'unit_nav' as const } : undefined);
  if (field && (fields ? Object.hasOwn(fields, 'value') : Array.isArray(row) && row.length === 2)) {
    hasSeriesField = true;
    assignValue(values, field, fields ? fields.value : (row as unknown[])[1], unit);
  }
  return {
    date,
    values,
    hasSeriesField,
    code: fields ? identity(fields) : '',
    label: fields ? seriesLabel(fields) : '',
    navUnit: navUnit(fields?.navunit ?? fields?.unit) ?? context.navUnit ?? '',
  };
}

type ParsedRow = NonNullable<ReturnType<typeof parseRow>>;

function pointsByDate(rows: ParsedRow[]) {
  const byDate = new Map<string, { point: Point; conflicts: Set<Column> }>();
  for (const row of rows) {
    let entry = byDate.get(row.date);
    if (!entry) {
      entry = { point: { date: row.date, values: {} }, conflicts: new Set() };
      byDate.set(row.date, entry);
    }
    for (const [key, value] of Object.entries(row.values)) {
      const column = key as Column;
      if (entry.conflicts.has(column)) continue;
      const previous = entry.point.values[column];
      if (previous !== undefined && previous !== value) {
        entry.conflicts.add(column);
        delete entry.point.values[column];
      } else {
        entry.point.values[column] = value;
      }
    }
  }
  const entries = [...byDate.values()];
  return {
    points: entries.map(entry => entry.point).sort((a, b) => a.date.localeCompare(b.date)),
    dateConflicts: entries.filter(entry => entry.conflicts.size > 0).length,
  };
}

function growthLevel(column: Column, value: number) {
  return column === 'return_pct' ? value + 100 : value;
}

function knownMetrics(dataset: Dataset): Metric[] {
  return FUND_DATASET_METRICS.filter(metric => metric === 'unit_nav' || metric === 'acc_nav'
    ? dataset.columns.has(metric) : dataset.basis !== undefined);
}

function summarize(dataset: Dataset) {
  const column = dataset.basis ?? SUMMARY_FALLBACK.find(field => dataset.columns.has(field));
  let first: DatedValue | undefined, last: DatedValue | undefined, min: DatedValue | undefined, max: DatedValue | undefined;
  let maxDrawdown: DatedValue | undefined;
  let peak = 0;
  let valueCount = 0;
  if (column) {
    for (const point of dataset.points) {
      const value = point.values[column];
      if (value === undefined) continue;
      const dated = { date: point.date, value };
      first ??= dated;
      last = dated;
      if (!min || value < min.value) min = dated;
      if (!max || value > max.value) max = dated;
      valueCount++;
      if (column !== dataset.basis) continue;
      const level = growthLevel(column, value);
      peak = Math.max(peak, level);
      if (level < 0 || peak <= 0) continue;
      const drawdown = (level - peak) / peak * 100;
      if (!maxDrawdown || drawdown < maxDrawdown.value) maxDrawdown = { date: point.date, value: drawdown };
    }
  }
  let periodReturnPct: number | null = null;
  if (dataset.basis && first && last && valueCount >= 2) {
    const base = growthLevel(dataset.basis, first.value);
    const end = growthLevel(dataset.basis, last.value);
    if (base > 0 && end >= 0) {
      const change = (end - base) / base * 100;
      if (Number.isFinite(change)) periodReturnPct = change;
    }
  }
  return {
    datasetId: dataset.id,
    label: dataset.label,
    startDate: dataset.points[0]?.date,
    endDate: dataset.points.at(-1)?.date,
    pointCount: dataset.points.length,
    rawPointCount: dataset.groupRowCount ?? dataset.rawRows.length,
    metrics: knownMetrics(dataset),
    ...(dataset.dateConflicts ? { dateConflicts: dataset.dateConflicts } : {}),
    summary: {
      column,
      unit: column === 'return_pct' || column === 'reported_return_pct' ? '%'
        : column && column !== 'reported_return' && column !== 'unscaled_cumulative_return' ? dataset.navUnit : null,
      valueCount,
      first,
      last,
      min,
      max,
      periodReturnPct,
      maxDrawdownPct: valueCount >= 2 ? maxDrawdown?.value ?? null : null,
      maxDrawdownDate: valueCount >= 2 ? maxDrawdown?.date ?? null : null,
    },
  };
}

export type FundDatasetSummary = ReturnType<typeof summarize>;

function chartError(code: string, error: string) {
  return { ok: false as const, code, error };
}

/** Full response arrays and their normalized dates stay in this fund tool session. */
export function createFundDatasetStore() {
  const datasets = new Map<string, Dataset>();

  function project(payload: unknown, toolName: string, args: RecordValue = {}) {
    const summaries: FundDatasetSummary[] = [];
    const knownSeriesTool = SERIES_TOOL.test(toolName);
    const codes = args.fundCodes;
    const label = seriesLabel(normalizedFields(args)) || (Array.isArray(codes) && codes.length === 1 ? text(codes[0], 24) : '');

    function visit(value: unknown, context: SeriesContext, depth = 0): unknown {
      if (depth > 24 || !value || typeof value !== 'object') return value;
      if (Array.isArray(value)) {
        if (value.length > 30 || knownSeriesTool) {
          const rows = value.map(entry => parseRow(entry, context)).filter((row): row is ParsedRow => row !== null);
          const codes = new Set(rows.flatMap(row => row.code ? [row.code] : []));
          const singleCode = codes.size === 1 ? codes.values().next().value! : '';
          const groups = new Map<string, ParsedRow[]>();
          for (const row of rows) {
            const code = row.code || singleCode;
            const group = groups.get(code);
            if (group) group.push(row);
            else groups.set(code, [row]);
          }
          const ids = [];
          for (const group of groups.values()) {
            if (!group.some(row => row.hasSeriesField)) continue;
            const { points, dateConflicts } = pointsByDate(group);
            if (points.length < (knownSeriesTool ? 1 : 31)) continue;
            const columns = new Set(points.flatMap(point => Object.keys(point.values) as Column[]));
            const bases = BASIS_PRIORITY.filter(column => points.some(point => {
              const observed = point.values[column];
              return observed !== undefined && growthLevel(column, observed) > 0;
            }));
            const basis = bases.find(column => points.filter(point => point.values[column] !== undefined).length >= 2) ?? bases[0];
            const id = `ds_${datasets.size + 1}`;
            const dataset: Dataset = {
              id, points, columns, basis, dateConflicts, rawRows: value,
              ...(groups.size > 1 ? { groupRowCount: group.length } : {}),
              label: (group.find(row => row.label)?.label || context.label || id).slice(0, 64),
              navUnit: group.find(row => row.navUnit)?.navUnit ?? '',
            };
            datasets.set(id, dataset);
            summaries.push(summarize(dataset));
            ids.push(id);
          }
          if (ids.length) return ids.length === 1 ? { datasetId: ids[0] } : { datasetIds: ids };
        }
        return value.map(entry => visit(entry, context, depth + 1));
      }
      const obj = record(value)!;
      const fields = normalizedFields(obj);
      const branchContext = {
        ...context,
        label: seriesLabel(fields) || context.label,
        returnUnit: declaredReturnUnit(fields) ?? context.returnUnit,
        navUnit: navUnit(fields.navunit ?? fields.unit) ?? context.navUnit,
      };
      return Object.fromEntries(Object.entries(obj).map(([key, child]) => [key, visit(child, {
        ...branchContext,
        label: /^\d{6}$/.test(key) ? key : branchContext.label,
        field: containerField(key) ?? branchContext.field,
      }, depth + 1)]));
    }

    return { data: visit(payload, { label, defaultNav: NAV_HISTORY_TOOL.test(toolName) }), datasets: summaries };
  }

  function chart(bindings: unknown, { title, subtitle }: { title?: unknown; subtitle?: unknown } = {}) {
    if (!Array.isArray(bindings) || !bindings.length || bindings.length > MAX_FUND_DATASET_BINDINGS) {
      return chartError('ERR_FUND_DATASET_BINDINGS', `请提供 1–${MAX_FUND_DATASET_BINDINGS} 个数据集绑定。`);
    }
    const series: ChartSeries[] = [];
    const labels = new Set<string>();
    const navUnits = new Set<string>();
    for (const raw of bindings) {
      const binding = record(raw);
      const id = text(binding?.datasetId, 24);
      const dataset = datasets.get(id);
      if (!dataset) return chartError('ERR_FUND_DATASET_NOT_FOUND', `找不到本轮数据集 ${id || '（缺少 datasetId）'}，请核对本轮工具返回的 datasetId。`);
      const metric = FUND_DATASET_METRICS.find(item => item === binding?.metric);
      if (!metric || !knownMetrics(dataset).includes(metric)) {
        return chartError('ERR_FUND_DATASET_METRIC', `数据集 ${id} 无法计算此指标，请使用本轮返回的 metrics。`);
      }
      const relative = metric === 'cumulative_return' || metric === 'drawdown';
      const column = relative ? dataset.basis! : metric;
      const observations = new Map(dataset.points.map(point => {
        labels.add(point.date);
        const rawValue = point.values[column];
        const level = rawValue === undefined ? null : relative ? growthLevel(column, rawValue) : rawValue;
        return [point.date, level === null || relative && level < 0 ? null : level] as const;
      }));
      if (!relative) navUnits.add(dataset.navUnit);
      series.push({ metric, relative, observations, name: text(binding?.label, 32) || dataset.label.slice(0, 32) });
    }
    if (labels.size > MAX_LINE_POINTS) {
      return chartError('ERR_FUND_DATASET_POINT_LIMIT', `对齐后有 ${labels.size} 个日期，超出单图 ${MAX_LINE_POINTS} 点上限。请缩小查询区间或分图，原始数据仍保留在本轮。`);
    }
    if (labels.size < 2) return chartError('ERR_FUND_DATASET_INSUFFICIENT_POINTS', '折线图至少需要两个不同的交易日。');
    if (navUnits.size > 1) return chartError('ERR_FUND_DATASET_UNITS', '净值计价单位不同，请分别绘图。');

    const dates = [...labels].sort();
    const cumulativeSeries = series.filter(entry => entry.metric === 'cumulative_return');
    const baselineDate = cumulativeSeries.length
      ? dates.find(date => cumulativeSeries.every(entry => (entry.observations.get(date) ?? 0) > 0))
      : undefined;
    if (cumulativeSeries.length && !baselineDate) {
      return chartError('ERR_FUND_DATASET_NO_COMMON_BASE', '各序列没有共同且可用的基期交易日，请核对时间区间或分别绘图。');
    }
    const splitNavAxis = navUnits.size > 0 && series.some(entry => entry.relative);
    const splitReturnAxis = navUnits.size === 0 && cumulativeSeries.length > 0 && series.some(entry => entry.metric === 'drawdown');
    const singleMetric = series.every(entry => entry.metric === series[0]!.metric) ? series[0]!.metric : undefined;
    const metricTitle = singleMetric ? METRIC_LABELS[singleMetric] : '基金走势';
    const rendered: LineChart = {
      type: 'line',
      title: text(title, 72) || metricTitle,
      subtitle: [baselineDate ? `基期 ${baselineDate}` : '', text(subtitle, 96)].filter(Boolean).join(' · '),
      source: '盈米 MCP',
      unit: navUnits.size ? navUnits.values().next().value! : '%',
      yLabel: splitNavAxis ? '净值' : splitReturnAxis ? '累计收益' : metricTitle,
      ...(splitNavAxis ? { y2Unit: '%', y2Label: '收益率 / 回撤' }
        : splitReturnAxis ? { y2Unit: '%', y2Label: '动态回撤' } : {}),
      labels: dates,
      series: series.map(entry => {
        const base = baselineDate ? entry.observations.get(baselineDate) : undefined;
        const drawdown = entry.metric === 'drawdown';
        let peak = 0;
        return {
          name: entry.name,
          yAxisIndex: (splitNavAxis && entry.relative) || (splitReturnAxis && drawdown) ? 1 : 0,
          ...(drawdown ? { dashed: true, area: true } : {}),
          values: dates.map(date => {
            const level = entry.observations.get(date) ?? null;
            if (!entry.relative || level === null) return level;
            if (drawdown) peak = Math.max(peak, level);
            const reference = drawdown ? peak : base;
            if (!reference) return null;
            const value = (level - reference) / reference * 100;
            return Number.isFinite(value) ? value : null;
          }),
        };
      }),
    };
    return { ok: true as const, chart: rendered, baselineDate };
  }

  return { project, chart, clear: () => datasets.clear() };
}
