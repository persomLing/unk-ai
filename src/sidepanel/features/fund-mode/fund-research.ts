import type { FundMcpTool } from './fund-mode-config.ts';
import { MAX_FUND_COMPARE_ITEMS, normalizeFundCode, normalizeFundName } from './fund-compare-basket.ts';
import { computePortfolioMath } from './fund-skills.ts';
import { filterAvailableFundTools } from './fund-tool-registry.ts';
import { createFundDatasetStore } from './fund-dataset-store.ts';
import { parseChartSpec } from '../charts/chart-spec.ts';
import { beijingDateKey } from './fund-tool-cache.ts';

export type TrendQuery = { codes: string[]; start: string; end: string };
export type FundQuery = { codes: string[] } | { name: string } | TrendQuery;
export type FundSnapshot = {
  code: string; name: string; type: string; risk: string; nav: string; date: string;
  manager: string; benchmark: string; purchase: string;
};
export const periods = ['近1年', '近3年', '近5年'] as const;
export const fundTypes = ['纯债型', '短债型', '宽基指数', '主动权益', '偏股混合', 'QDII'] as const;
type Fields = Record<string, unknown>;
function fields(value: unknown): Fields {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : {};
}

export function parseFundQuery(input: string): FundQuery | string {
  const value = input.normalize('NFKC').trim();
  if (!value) return '请输入基金名称或六位代码。';
  const parts = value.split(/[\s,、;|]+/).filter(Boolean);
  if (parts.length && parts.every(part => normalizeFundCode(part))) {
    const codes = [...new Set(parts)];
    return codes.length <= MAX_FUND_COMPARE_ITEMS ? { codes } : '一次最多查询 5 只，请分批查询。';
  }
  if (!/^[\p{L}\d·.()（）\- ]{2,48}$/u.test(value) || !/\p{L}/u.test(value) || /\d{6}/.test(value)) {
    return '请单独输入一个基金名称，或用空格、逗号分隔六位代码。';
  }
  return { name: value };
}

// Bind only one recognised input from the checked live schema. Never fill in
// arbitrary required fields, send the draft, or treat a name as a confirmed code.
export function planFundLookup(catalog: readonly FundMcpTool[], query: FundQuery) {
  const tools = filterAvailableFundTools(catalog);
  const codes = 'codes' in query;
  const trend = 'start' in query;
  for (const name of trend ? ['BatchGetFundNavHistory'] : codes ? ['BatchGetFundsDetail'] : ['GuessFundCode', 'SearchFunds']) {
    const tool = tools.find(item => item.name === name);
    if (!tool) continue;
    const properties = fields(tool.inputSchema?.properties);
    const required = Array.isArray(tool.inputSchema?.required) ? tool.inputSchema.required : [];
    const extra: Fields = {};
    if (trend) {
      const pair = [['start', 'end'], ['startDate', 'endDate'], ['beginDate', 'endDate']] as const;
      const range = pair.find(keys => keys.every(key => fields(properties[key]).type === 'string'));
      if (!range) continue;
      extra[range[0]] = query.start;
      extra[range[1]] = query.end;
      if (fields(properties.isDesc).type === 'boolean') extra.isDesc = false;
    }
    const supported = codes ? /^(fundCodes?|fundCodeList|codes)$/i : /^(fundNames?|keyword|name|query|searchKey)$/i;
    for (const [key, spec] of Object.entries(properties)) {
      if (!supported.test(key) || required.some(field => field !== key && !Object.hasOwn(extra, field))) continue;
      const { type, items, maxItems } = fields(spec);
      const list = codes ? query.codes : [query.name];
      if (type === 'array' && (!items || fields(items).type === 'string' || fields(items).type === undefined)
        && !(typeof maxItems === 'number' && list.length > maxItems)) {
        return { name, args: { ...extra, [key]: list } };
      }
      if (type === 'string' && list.length === 1) return { name, args: { ...extra, [key]: list[0] } };
    }
  }
  return null;
}

export function trendWindow(codes: string[], period: string, now: number): TrendQuery {
  const years = [1, 3, 5][periods.findIndex(entry => entry === period)] ?? 1;
  const end = beijingDateKey(now);
  const start = new Date(end);
  const month = start.getUTCMonth();
  start.setUTCFullYear(start.getUTCFullYear() - years);
  if (month !== start.getUTCMonth()) start.setUTCDate(0);
  return { codes, start: start.toISOString().slice(0, 10), end };
}

// Unit NAV is distinct from reinvested total return. Keep a common base
// and end date across share classes and preserve gaps within the window.
export function fundTrend(raw: unknown, query: TrendQuery) {
  const store = createFundDatasetStore();
  const { datasets } = store.project(raw, 'BatchGetFundNavHistory');
  const bindings = [];
  for (const code of query.codes) {
    const matches = datasets.filter(row => row.label.split(' ')[0] === code && row.metrics.includes('unit_nav'));
    if (matches.length !== 1 || matches[0]?.dateConflicts) return null;
    bindings.push({ datasetId: matches[0]!.datasetId, label: code, metric: 'unit_nav' });
  }
  const result = store.chart(bindings);
  if (!result.ok) return null;
  const { labels, series } = result.chart;
  const valid = (date: string, i: number) => date >= query.start && date <= query.end
    && series.every(row => (row.values[i] ?? 0) > 0);
  const start = labels.findIndex(valid);
  const end = labels.findLastIndex(valid);
  if (start < 0 || end <= start) return null;
  return parseChartSpec({
    type: 'line', unit: '%', title: '单位净值变化',
    subtitle: `${labels[start]} 至 ${labels[end]} · 共同首日为 0%`,
    source: '盈米 MCP · 未复权，分红和拆分会影响曲线，不代表实际收益。',
    labels: labels.slice(start, end + 1),
    series: series.map(row => ({
      name: row.name, values: row.values.slice(start, end + 1)
        .map(nav => nav && nav > 0 ? Number(((nav / row.values[start]! - 1) * 100).toFixed(4)) : null),
    })),
  });
}

function navDay(raw: unknown) {
  const match = /^(\d{4})[-/]?(\d{2})[-/]?(\d{2})(?:[T ].*)?$/.exec(String(raw));
  if (!match) return '';
  const date = [match[1], match[2], match[3]].join('-');
  const ms = Date.parse(date);
  return Number.isFinite(ms) && new Date(ms).toISOString().startsWith(date) ? date : '';
}

function snapshot(row: Fields, key?: string): FundSnapshot | null {
  const info = { ...row, ...fields(row.basicInfo ?? row.fundInfo ?? row.fundBasicInfo ?? row['基本概况']) };
  const code = normalizeFundCode(info.fundCode ?? info.fdCode ?? info['基金代码'] ?? info.code ?? key);
  const name = normalizeFundName(info.fundName ?? info.fundShortName ?? info.shortName ?? info.fundAbbr ?? info['基金简称'] ?? info['基金名称'] ?? info.name);
  if (!code || !name || (key && code !== key)) return null;
  const raw = info.unitNav ?? info.latestNav ?? info.nav ?? info.unitNetValue ?? info['单位净值'];
  const nav = (typeof raw === 'number' || typeof raw === 'string')
    && /^\d{1,7}(?:\.\d{1,8})?$/.test(String(raw)) && Number(raw) > 0 ? String(raw) : '';
  const risk = info.riskLevelName ?? info.riskLevel ?? info.riskGrade ?? info['风险等级'];
  const managers = Array.isArray(info.managers) ? info.managers.slice(0, 6)
    .map(entry => normalizeFundName(fields(entry).managerName ?? fields(entry).name ?? entry)).filter(Boolean).join('、') : '';
  const purchase = info.canAllot ?? fields(info.tradeLimit).canAllot;
  return {
    code, name, nav,
    date: navDay(info.navDate ?? info.latestNavDate ?? info.netValueDate ?? info['净值日期']),
    type: normalizeFundName(info.fundTypeName ?? info.fundType ?? info.categoryName ?? info['基金类型']),
    risk: normalizeFundName(risk),
    manager: normalizeFundName(info.managerName ?? info.fundManager ?? info['基金经理'] ?? managers),
    benchmark: normalizeFundName(info.benchmark ?? info.performanceBenchmark ?? info['业绩比较基准']),
    purchase: purchase === true ? '开放申购' : purchase === false ? '不可申购' : '',
  };
}

// Only walk envelope fields. A product's holdings can contain unrelated six-digit
// stock identifiers. Conflicting rows for a code must not be silently merged.
export function readFundSnapshots(raw: unknown, query: FundQuery) {
  const found = new Map<string, FundSnapshot | null>();
  let remaining = 300;
  function visit(node: unknown, depth: number, key?: string) {
    if (depth > 6 || --remaining < 0) return;
    if (typeof node === 'string' && node.length <= 512000 && /^[\s]*[\[{]/.test(node)) {
      try { visit(JSON.parse(node), depth + 1, key); } catch { /* unstructured result */ }
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node.slice(0, 100)) visit(item, depth + 1);
      return;
    }
    const obj = fields(node);
    const item = snapshot(obj, key);
    if (item) {
      if ('codes' in query && !query.codes.includes(item.code)) return;
      const previous = found.get(item.code);
      found.set(item.code, previous === undefined || JSON.stringify(previous) === JSON.stringify(item) ? item : null);
      return;
    }
    for (const [field, child] of Object.entries(obj)) {
      if (remaining < 1) break;
      if (/^\d{6}$/.test(field)) visit(child, depth + 1, field);
      else if (/^(data|result|results|items|list|rows|records|content|matches|candidates|funds?|fundList|fundDetails?|fundInfos?|fundDetailList|基金列表)$/i.test(field)) visit(child, depth + 1);
    }
  }
  visit(raw, 0);
  const codes = 'codes' in query ? query.codes : [...found.keys()];
  return codes.map(code => found.get(code)).filter((item): item is FundSnapshot => Boolean(item)).slice(0, 8);
}

/** Keep leading zeroes and prevent spreadsheet formula execution in MCP text. */
export function fundSnapshotTable(rows: readonly FundSnapshot[]) {
  const cell = (value: string) => {
    const cleaned = value.replace(/[\t\r\n]/g, ' ').trim();
    return /^[=+@\-＝＋＠－]/.test(cleaned) ? "'" + cleaned : cleaned;
  };
  return [
    ['基金代码', '名称', '类型', '风险等级', '单位净值', '净值日期', '经理', '申购状态', '业绩基准', '来源'],
    ...rows.map(item => ["'" + item.code, item.name, item.type, item.risk, item.nav, item.date,
      item.manager, item.purchase, item.benchmark, '盈米 MCP'].map(cell)),
  ].map(row => row.join('\t')).join('\n');
}

export function screenDraft(type: string, period: string, loss: string, minAge: string, open: boolean) {
  if (!fundTypes.some(value => value === type) || !periods.some(value => value === period)
    || !['不限', '1年', '3年', '5年'].includes(minAge)) return null;
  if (loss !== '' && (!/^\d{1,3}(?:\.\d{1,2})?$/.test(loss) || Number(loss) > 100)) return null;
  const conditions = [type + '基金', period + '有完整记录', loss && '同期最大回撤绝对值不超过' + loss + '%',
    minAge !== '不限' && '成立至少' + minAge, open && '当前开放申购'].filter(Boolean);
  return '请筛选公募基金，硬条件为' + conditions.join('、') + '。同一产品标明份额差异，避免重复计数。' +
    '列出符合条件的最多5只，按相同起止日比较收益、最大回撤、修复时间、费率与风险。注明筛选范围、数据日期、未能核实的条件。缺数据不能视为通过，无匹配时不要放宽条件。';
}

export function modelPortfolio(codes: string[], parts: string[], period: string) {
  if (!periods.some(value => value === period) || codes.length < 2 || codes.length > MAX_FUND_COMPARE_ITEMS
      || codes.length !== parts.length || new Set(codes).size !== codes.length || !codes.every(normalizeFundCode)
      || parts.some(part => !/^\d{1,4}(?:\.\d{1,2})?$/.test(part) || Number(part) <= 0)) return null;
  const holdings = codes.map((fundCode, index) => ({ fundCode, weight: Number(parts[index]) }));
  const stats = computePortfolioMath({ holdings });
  if (!stats.ok || !stats.holdings) return null;
  const weights = codes.map(code => stats.holdings?.find(item => item.fundCode === code)?.weightPercent ?? '');
  const ratios = holdings.map(item => item.fundCode + ' 占 ' + item.weight + ' 份').join('、');
  const prompt = '请对假设组合进行' + period + '回测，初始配比为' + ratios + '。按份数归一化，名义本金10万元。'
    + '与相同基金的等权组合使用共同样本期，注明起止日期、净值口径、再平衡与费用假设。比较区间收益、最大回撤、修复时间、相关性和持仓重叠，列出数据缺口。仅为模拟。';
  return { weights, hhi: stats.hhi, effective: stats.effectiveHoldings, prompt };
}
