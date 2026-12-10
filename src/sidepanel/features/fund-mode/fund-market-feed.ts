import type { FundBondAlert } from './fund-tool-cache.ts';
import { normalizeFundCode, normalizeFundName } from './fund-compare-basket.ts';

export const FUND_BOND_ALERT_TOOL_NAME = 'getBondFundWithAlertRecord';
const MAX_ALERTS = 8;
const CONTAINERS = [
  'items', 'list', 'records', 'data', 'result', 'rows', 'funds', 'fundList', 'entries',
  'alerts', 'alertList', 'alertRecords', 'alertRecordList', 'alertRecord', 'events', 'event',
];
const CODE_KEYS = ['fundCode', 'fdCode', 'productCode', 'secuCode', 'code', 'symbol', '基金代码'];
const NAME_KEYS = ['fundName', 'fundAbbr', 'shortName', 'productName', 'name', '基金名称', '基金简称'];
const REASON_KEYS = ['alertReason', 'reason', 'alertContent', 'alertMsg', 'warningMsg', 'eventDescription', 'alertDescription',
  'alertDesc', 'warningReason', 'description', 'content', 'summary', 'remark', 'message', 'msg', 'event', 'alertTitle',
  'eventName', 'alertTypeName', 'eventType', 'alertType', 'title', '异动原因', '预警原因'];
const CHANGE_KEYS = ['navChangeRate', 'dailyReturn', 'dailyGrowthRate', 'changeRate', 'returnRate', 'fluctuation',
  'navChangePct', 'dailyReturnPct', 'pctChange', 'changePercent', 'navGrowthRate', 'netValueChangeRate', 'dayReturn'];
const EMPTY_REASON = /^(?:暂无(?:异动)?说明|暂无|无|(?:查询|请求|操作)?成功|[-—]+|n\/?a|null|undefined|ok|success(?:ful)?)$/i;
const DATE_KEYS = ['alertDate', 'date', 'eventDate', 'recordDate', 'tradeDate', 'occurDate', 'calDate',
  'alertTime', 'eventTime', 'warningDate', '日期', '异动日期', '预警日期'];
const ALERT_ID_KEYS = ['alertId', 'eventId', 'recordId'];

interface FundToolFeedResult { text?: unknown; structured?: unknown }
interface FeedFund { code: string; name: string }

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function firstText(node: Record<string, unknown>, keys: string[], limit: number) {
  for (const key of keys) {
    const value = node[key];
    const text = typeof value === 'string' ? value.trim() : '';
    if (text) return text.slice(0, limit);
  }
  return '';
}

function firstDate(node: Record<string, unknown>) {
  for (const key of DATE_KEYS) {
    const value = node[key];
    const text = typeof value === 'string' ? value.trim()
      : typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
    if (!text) continue;
    const match = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})(?:日|[T\s]|$)/.exec(text)
      || /^(\d{4})(\d{2})(\d{2})$/.exec(text);
    if (match) return `${match[1]}-${match[2]!.padStart(2, '0')}-${match[3]!.padStart(2, '0')}`;
    return text.slice(0, 32);
  }
  return '';
}

function alertReason(node: Record<string, unknown>, date: string): string {
  for (const key of REASON_KEYS) {
    const value = node[key];
    if (typeof value !== 'string') continue;
    const reason = value.replace(/\s+/g, ' ').trim();
    if (reason && !EMPTY_REASON.test(reason)) {
      // A title equal to the fund name often describes the surrounding group.
      if (key === 'title' && !date && reason === firstText(node, NAME_KEYS, 80)) continue;
      return reason.slice(0, 240);
    }
  }
  for (const key of CHANGE_KEYS) {
    const value = node[key];
    if (typeof value !== 'string' && typeof value !== 'number') continue;
    const text = String(value).trim().replace(/−/g, '-');
    const match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s*([%％])?$/i.exec(text);
    if (!match) continue;
    const number = Number(match[1]);
    if (!Number.isFinite(number)) continue;
    const unit = firstText(node, [`${key}Unit`, 'changeRateUnit', 'returnRateUnit', 'rateUnit', 'unit'], 24);
    const inPercent = Boolean(match[2]) || /pct|percent/i.test(key) || /^(?:%|％|pct|percent(?:age)?|百分比|百分点)$/i.test(unit);
    const inRatio = /^(?:ratio|decimal|fraction|小数)$/i.test(unit);
    // Unlabelled values use the same rate convention as market temperature.
    const pct = !inPercent && (inRatio || !unit && Math.abs(number) <= 0.25) ? number * 100 : number;
    if (Number.isFinite(pct)) return `单日涨跌幅 ${pct > 0 ? '+' : ''}${pct.toFixed(2)}%`;
  }
  return '';
}

function fundIdentity(node: Record<string, unknown>, hasAlert: boolean) {
  const details = record(node.fund) ?? record(node.fundInfo) ?? record(node.product) ?? node;
  const name = normalizeFundName(firstText(node, NAME_KEYS, 80) || firstText(details, NAME_KEYS, 80));
  for (const key of CODE_KEYS) {
    const value = node[key] ?? details[key];
    const numeric = typeof value === 'number' && Number.isInteger(value);
    const fundSpecific = key !== 'code' || details !== node || hasAlert;
    const code = normalizeFundCode(numeric && (fundSpecific || value >= 100000)
      ? String(value).padStart(6, '0') : value);
    if (code) return { code, name };
  }
  return null;
}

function parseJson(text: string): unknown {
  try { return JSON.parse(text); }
  catch { return null; }
}

/** Accept alert lists, wrapped results, and per-fund lists of alert records. */
export function parseBondAlertsList(raw: FundToolFeedResult | null | undefined): FundBondAlert[] {
  const groups = new Map<string, { name: string; records: Map<string, Pick<FundBondAlert, 'date' | 'reason'>> }>();
  const dateKey = (date: string) => /^\d{4}-\d\d-\d\d$/.test(date) ? date : '';
  const byLatestDate = (a: Pick<FundBondAlert, 'date'>, b: Pick<FundBondAlert, 'date'>) => dateKey(b.date).localeCompare(dateKey(a.date));
  const byLatestDetail = (a: Pick<FundBondAlert, 'date' | 'reason'>, b: Pick<FundBondAlert, 'date' | 'reason'>) => byLatestDate(a, b) || b.reason.length - a.reason.length;
  let remainingNodes = 1000;

  function visit(value: unknown, depth = 0, parentFund?: FeedFund): void {
    if (depth > 7 || remainingNodes-- <= 0) return;
    if (Array.isArray(value)) {
      for (const entry of value) {
        visit(entry, depth + 1, parentFund);
        if (remainingNodes <= 0) break;
      }
      return;
    }
    const node = record(value);
    if (!node) return;
    const date = firstDate(node);
    const reason = alertReason(node, date);
    const children = CONTAINERS.map(key => node[key]).filter(child => Array.isArray(child) || record(child));
    const identity = fundIdentity(node, !children.length && Boolean(reason || date));
    const fund = identity ?? parentFund;
    if (fund && (date || !children.length && (reason || identity))) {
      let group = groups.get(fund.code);
      if (!group) {
        group = { name: fund.name, records: new Map() };
        groups.set(fund.code, group);
      }
      if (!group.name && fund.name) group.name = fund.name;
      const id = ALERT_ID_KEYS.map(key => node[key]).find(value => typeof value === 'string' && value.trim()
        || typeof value === 'number' && Number.isSafeInteger(value));
      const key = id === undefined ? JSON.stringify([date, reason]) : `id:${String(id).trim()}`;
      const item = { reason, date };
      const previous = group.records.get(key);
      if (!previous || byLatestDetail(item, previous) < 0) group.records.set(key, item);
    }
    for (const child of children) visit(child, depth + 1, fund ?? undefined);
  }

  const structured = raw?.structured;
  visit(typeof structured === 'string' ? parseJson(structured) : structured);
  if (!groups.size && typeof raw?.text === 'string') {
    const text = raw.text.trim();
    const fenced = text.match(/```(?:json)?\s*([\s\S]+?)```/i)?.[1];
    const embedded = text.match(/\{[\s\S]*\}|\[[\s\S]*\]/)?.[0];
    remainingNodes = 1000;
    visit(parseJson(text) ?? (fenced ? parseJson(fenced) : null) ?? (embedded ? parseJson(embedded) : null));
  }
  return [...groups].map(([code, { name, records }]) => {
    const occurrences = [...records.values()];
    const describedDates = new Set(occurrences.filter(item => item.reason).map(item => item.date));
    const distinct = occurrences.filter(item => item.reason || item.date && !describedDates.has(item.date) || occurrences.length === 1);
    distinct.sort(byLatestDetail);
    return { code, name, date: distinct[0]?.date ?? '', reason: distinct.find(item => item.reason)?.reason ?? '', alertCount: distinct.length };
  }).sort(byLatestDate).slice(0, MAX_ALERTS);
}

export function restoreCachedBondAlerts(items: readonly unknown[]): FundBondAlert[] {
  const counts = new Map<string, number>();
  for (const value of items) {
    const entry = record(value);
    const code = normalizeFundCode(entry?.code);
    const count = entry?.alertCount;
    if (code && typeof count === 'number' && Number.isSafeInteger(count) && count <= 1000 && count > (counts.get(code) ?? 0)) counts.set(code, count);
  }
  return parseBondAlertsList({ structured: items }).map(item => ({ ...item,
    alertCount: Math.max(item.alertCount ?? 1, counts.get(item.code) ?? 1),
  }));
}
