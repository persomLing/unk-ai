import type { FundMcpTool, FundModeConfig } from './fund-mode-config.ts';
import type { FundSkillId } from './fund-skills.ts';
import type { FundBondAlert, FundDailyFeed, FundFeedTab, FundTopic, FundUsage, MarketTemperatureSnapshot, PopularFund } from './fund-tool-cache.ts';
import type { FundBasketChange, FundCompareBasketItem } from './fund-compare-basket.ts';

type FundInput = HTMLInputElement | HTMLTextAreaElement;
type FundModeClient = Pick<ReturnType<typeof createYingmiMcpClient>, 'endpoint' | 'lastQuota' | 'callTool' | 'listTools'>;
interface FundPageHintTarget { url?: string; title?: string }
interface FundPageHint { pageEnabled: boolean; target: FundPageHintTarget | null }
type FundCodeAction = 'inspect' | 'fees' | 'basket' | 'remove';
interface FundQuickPrompt {
  id?: string;
  skillId: FundSkillId;
  prompt: string;
  autoSend: false;
  requirePage?: boolean;
}
interface FundWorkflow extends FundQuickPrompt {
  id: string;
  command: string;
  icon: string;
  title: string;
  menuDesc: string;
  description?: string;
  tip: string;
  example: string;
  wide?: boolean;
  keywords: string[];
}
interface FundModeControllerOptions {
  appShell?: HTMLElement | null;
  welcome?: HTMLElement | null;
  fundBar?: HTMLElement | null;
  fundWelcome?: HTMLElement | null;
  getConversationId?(): string;
  readDraft?(): string;
  input?: FundInput | null;
  attachMenuFundBtn?: HTMLElement | null;
  fundSkillChip?: HTMLElement | null;
  basket?: HTMLElement | null;
  pageHint?: HTMLElement | null;
  onQuickPrompt?(prompt: FundQuickPrompt): unknown;
  onInsertBasketCodes?(codes: readonly string[]): boolean | void;
  notify?(message: string, tone?: 'error'): void;
  onSkillChange?(skillId: string): unknown;
  onOpenSettings?(): unknown;
  onModeChange?(active: boolean, options?: { persist?: boolean }): unknown;
  storage?: Pick<chrome.storage.StorageArea, 'get' | 'set' | 'remove'>;
  createClient?: (config: FundModeConfig) => FundModeClient;
  now?: () => number;
}
interface FeedState {
  items: FundTopic[] | PopularFund[] | FundBondAlert[] | null;
  loading: boolean;
  error: string;
  fetchedCycle: string;
  unavailable?: boolean;
}
interface RefreshOptions { force?: boolean }
interface ActivityOptions { hasMessages?: boolean; silent?: boolean; autoSyncMarket?: boolean; persist?: boolean }
interface FundToolFeedResult { text?: unknown; structured?: unknown }
type MarketFields = Partial<Record<'updatedOn' | 'updateTime' | 'calDate' | 'tradeDate' | 'indexName' | 'name' | 'title'
  | 'shortName' | 'temperature' | 'temp' | 'marketTemperature' | 'score' | 'dailyChange' | 'changePercent'
  | 'changeRate' | 'pctChange' | 'dayReturn' | 'riseFall' | 'change' | 'level' | 'rating' | 'valuationStatus' | 'statusDesc', unknown>>;
type TopicFields = Partial<Record<'topic' | 'title' | 'topicName' | 'hotTopic' | 'topicTitle' | 'subject' | 'headline'
  | 'name' | 'keyword' | 'summary' | 'description' | 'reason' | 'logic' | 'abstract' | 'content', unknown>>;
type PopularFundFields = Partial<Record<'fundCode' | 'code' | 'fdCode' | 'productCode' | 'secuCode' | 'symbol'
  | 'fundName' | 'shortName' | 'fundAbbr' | 'productName' | 'name' | 'title', unknown>>;
interface FundSchemaProperty { default?: unknown; enum?: unknown[]; type?: string | string[]; minimum?: number; maximum?: number }

import { icon } from '../../icons.ts';
import { escapeHtml, toast } from '../../core/dom.ts';
import { createTopicCarousel } from '../welcome/topic-carousel.ts';
import { createFundResearchDesk, fundBasketButtonContent } from './fund-research-view.ts';
import { fundTrend, planFundLookup, readFundSnapshots, trendWindow } from './fund-research.ts';
import type { FundQuery } from './fund-research.ts';
import { awaitWithTimeout } from '../../../utils/abortable.ts';
import { ACCOUNT_SESSION_KEY } from '../../../utils/account-auth.ts';
import {
  createYingmiMcpClient,
  FUND_MODE_STORAGE_KEY,
  FUND_TOOLS_CACHE_KEY,
  hasFundModeApiKey,
  loadCachedMcpTools,
  loadFundModeConfig,
  saveCachedMcpTools,
  syncFundModeWithAccount,
} from './fund-mode-config.ts';
import {
  beijingDateKey,
  beijingMorningCycleKey,
  FUND_DAILY_FEED_STORAGE_KEY,
  FUND_MARKET_TEMP_STORAGE_KEY,
  FUND_REMOTE_QUOTA_STORAGE_KEY,
  FUND_USAGE_STORAGE_KEY,
  incrementDailyFundUsage,
  loadDailyFundFeed,
  loadDailyFundUsage,
  loadDailyMarketTemperature,
  saveDailyFundFeed,
  saveDailyMarketTemperature,
  saveRemoteFundQuota,
} from './fund-tool-cache.ts';
import {
  createFundCompareBasket,
  FUND_COMPARE_BASKET_STORAGE_KEY,
  MAX_FUND_COMPARE_ITEMS,
  MIN_FUND_COMPARE_ITEMS,
  normalizeFundCode,
  normalizeFundName,
} from './fund-compare-basket.ts';
import { FUND_BOND_ALERT_TOOL_NAME, parseBondAlertsList, restoreCachedBondAlerts } from './fund-market-feed.ts';
import { getFundSkill, sanitizeFundToolArgs } from './fund-skills.ts';
import { filterAvailableFundTools } from './fund-tool-registry.ts';

export { parseBondAlertsList } from './fund-market-feed.ts';

const FUND_PAGE_DOMAINS = ['eastmoney.com', 'xueqiu.com', 'qieman.com'];
const FUND_PAGE_PATH = /\/(?:funds?|funding|fund[-_]?detail)(?:\/|$)/i;
const FUND_CODE_IN_TITLE = /(?<![a-z\d])(\d{6})(?![a-z\d])/gi;

/** Identify a likely fund code from the browser's existing page metadata. */
export function extractFundPageCode(target: FundPageHintTarget | null): string | null {
  if (!target?.url) return null;
  let url: URL;
  try { url = new URL(target.url); }
  catch { return null; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const host = url.hostname.replace(/\.$/, '');
  const domain = FUND_PAGE_DOMAINS.find(value => host === value || host.endsWith(`.${value}`));
  if (!domain) return null;

  const isEastmoneyFund = /^(?:fund|fundf10)\.eastmoney\.com$/.test(host);
  const path = url.pathname;
  const isFundPath = FUND_PAGE_PATH.test(path);
  const urlCode = path.match(/\/(?:funds?|funding|fund[-_]?detail)(?:\/detail)?\/(\d{6})(?:\.html?)?(?:\/|$)/i)?.[1]
    ?? (isEastmoneyFund ? path.match(/^\/(?:[a-z]+_)?(\d{6})(?:\.html?)?\/?$/i)?.[1] : undefined)
    ?? (domain === 'xueqiu.com' ? path.match(/^\/S\/F(\d{6})\/?$/i)?.[1] : undefined);
  if (urlCode) return urlCode;

  const params = new Set<string>();
  url.searchParams.forEach((value, key) => {
    if (/^(?:fund_?code|fdcode)$/i.test(key) || (isFundPath && /^code$/i.test(key))) {
      const code = normalizeFundCode(value);
      if (code) params.add(code);
    }
  });
  if (params.size) return params.size === 1 ? [...params][0]! : null;

  // Ignore the site name when deciding whether a title describes a fund.
  const title = (target.title ?? '').normalize('NFKC').replace(/天天基金(?:网)?|雪球|且慢/g, '');
  if (/\/manager(?:\/|$)|^\/S\/(?:SZ|SH|BJ|HK)\d+\/?$/i.test(path)) return null;
  const hasFundTitle = /基金|混合|ETF|联接|LOF|QDII|纯债|短债|中长债|债券|货币型|\bfunds?\b/i.test(title);
  if (!isFundPath && !hasFundTitle && !(isEastmoneyFund && /[\p{L}0-9]\s*\(\d{6}\)/u.test(title))) return null;
  const codes = new Set([...title.matchAll(FUND_CODE_IN_TITLE)].map(match => match[1]));
  return codes.size === 1 ? [...codes][0] ?? null : null;
}

export const FUND_WORKFLOW_ITEMS: readonly FundWorkflow[] = Object.freeze([
  {
    id: 'single-fund',
    skillId: 'fund-analysis',
    command: '/check',
    icon: 'stethoscope',
    title: '单基深度研报',
    menuDesc: '买前体检：看业绩、估值与最大回撤',
    description: '按权益/债基/QDII自动分支，输出业绩、估值穿透、归因与回撤修复',
    tip: '买之前做个“体检”：看这只基金稳不稳、最惨跌过多少、多久能回本。',
    example: '点击后补上代码，如「005827」或「易方达蓝筹」',
    prompt: '请按标准投研框架深度分析这只基金（请替换基金代码或名称）：',
    autoSend: false,
    keywords: ['tijian', 'check', '体检', '诊断', '单基', '研报'],
  },
  {
    id: 'fund-screen',
    skillId: 'fund-screener',
    command: '/screen',
    icon: 'search',
    title: '专业选基与债基排雷',
    menuDesc: '按条件筛候选基金，或排查债基跳水',
    description: '按收益/回撤/换手率/债基券种与信用评级筛选候选池，或排查债基异动',
    tip: '不知道买哪只时按条件缩小范围，也能专门查近期有没有异常大跌的债基。',
    example: '如「筛近3年最大回撤小于3%的高评级纯债基」',
    prompt: '请按专业选基框架帮我筛选符合以下条件的基金（可补充类型、回撤/评级/费率要求）：',
    autoSend: false,
    keywords: ['screen', 'xuanji', '筛选', '选基', '排雷', '债基', '跳水'],
  },
  {
    id: 'compare-funds',
    skillId: 'fund-analysis',
    command: '/pk',
    icon: 'scale',
    title: '多基横向对比',
    menuDesc: '多只基金 PK：看抗跌、费率与重合度',
    description: '对比多只基金阶段业绩、最大回撤、相关性重叠度与交易规则差异',
    tip: '纠结买哪只时拉表对比：谁更抗跌、费率谁低、两只买的重仓股是不是差不多。',
    example: '如「对比 110011 和 005827，谁更稳？」',
    prompt: '请帮我横向对比以下基金的业绩、回撤、持仓相关性与费率限额（用核心图表与对比矩阵呈现）：',
    autoSend: false,
    keywords: ['pk', 'duibi', '对比', '比较', '相关性'],
  },
  {
    id: 'portfolio-diag',
    skillId: 'portfolio-analysis',
    command: '/portfolio',
    icon: 'pie-chart',
    title: '组合诊断回测',
    menuDesc: '看配比、集中度与历史表现',
    description: '本地精准归一化与 HHI 测算，叠加资产穿透、相关性、回测与情景模拟',
    tip: '输入假设配比，比较不同组合的行业集中度与历史表现。',
    example: '如「110011 占40%，005827 占60%」',
    prompt: '请帮我诊断并回测以下模拟组合（补充基金代码与占比）：\n',
    autoSend: false,
    keywords: ['zuhe', 'portfolio', '持仓', '组合', '回测', '蒙特卡洛'],
  },
  {
    id: 'strategy-hot',
    skillId: 'strategy-analysis',
    command: '/strategy',
    icon: 'compass',
    title: '投顾策略与调仓追踪',
    menuDesc: '看投顾组合持仓、调仓记录与服务费',
    description: '查询公开投顾策略详情、底层持仓穿透、调仓记录与投顾费率模式',
    tip: '想了解省心的专业投顾组合时用：查它底层买了啥基金、最近怎么调仓、收多少费。',
    example: '如「查一下且慢长赢策略的持仓和近期调仓」',
    prompt: '请按投顾策略研究框架分析这个策略（名称或代码，也可反查重仓某只基金的策略）：',
    autoSend: false,
    keywords: ['celue', 'strategy', '投顾', '策略', '调仓'],
  },
  {
    id: 'private-research',
    skillId: 'private-fund',
    command: '/private',
    icon: 'file-search',
    title: '代销私募研究',
    menuDesc: '核对管理人、合同和区间业绩',
    tip: '仅限盈米代销产品。出现同名产品时，先确认代码与份额。',
    example: '如「主观多头有哪些策略分类？」',
    prompt: '请在盈米代销私募范围内研究以下产品或策略，核对身份、管理人、合同要点与相对基准表现。若有多项匹配先列候选：',
    autoSend: false,
    keywords: ['private', 'simu', '私募', '管理人'],
  },
  {
    id: 'wealth-plan',
    skillId: 'wealth-planning',
    command: '/plan',
    icon: 'layers',
    title: '家庭财务与配置规划',
    menuDesc: '把闲钱按期限分成活钱/稳钱/长钱',
    description: '家庭财务健康体检、资金分桶配置方案与跨周期现金流缺口测算',
    tip: '不用提前给隐私信息！AI 会先问你期限和能承受多大亏损，再帮你做资金分配参考。',
    example: '如「5万闲钱，3年不用，最多能接受亏10%」',
    prompt: '请帮我做家庭财务与资产配置规划（可先列出需要我确认的风险、期限、流动性与资金目标）：',
    autoSend: false,
    keywords: ['plan', 'guihua', '家庭', '财务', '规划', '四笔钱', '资产配置'],
  },
  {
    id: 'product-rules',
    skillId: 'product-qa',
    command: '/rules',
    icon: 'shield-check',
    title: '费率规则与交易日历',
    menuDesc: '查手续费、A/C类对比与赎回到账日',
    description: '核验基金申赎/限额状态、A/C 类费率成本对比、分红与确认到账时间',
    tip: '按实际费率阶梯比较 A 类和 C 类的持有成本，核对赎回确认时间。',
    example: '如「005827 持有一个月买A还是买C？今天卖哪天到账？」',
    prompt: '请帮我核验以下基金的申赎状态、费率阶梯（含 7 天赎回费）、限额及确认到账时间轴：',
    autoSend: false,
    keywords: ['rules', 'feilv', '费率', '规则', '限额', '赎回', '交易日', '分红'],
  },
  {
    id: 'verify-page',
    skillId: 'fund-analysis',
    command: '/pagefund',
    icon: 'file-search',
    title: '核验当前网页基金',
    menuDesc: '读取当前页基金，用权威数据验真伪',
    description: '填入核验草稿，发送时读取所选页面，并用盈米数据交叉核验',
    tip: '在天天基金、雪球等页面看到基金拿不准时，点它用权威数据帮你验真伪、查风险。',
    example: '在基金详情页打开「基于当前页」，填入草稿后可编辑再发送',
    prompt: '请读取当前网页中提到的基金信息，并用盈米 MCP 权威数据按基金研报标准交叉核验其业绩、估值、风险与申赎限制。',
    autoSend: false,
    requirePage: true,
    wide: true,
    keywords: ['page', 'wangye', '网页', '核验', '当前页'],
  },
]);

export const MARKET_TEMP_PROMPT_SCENARIO: Readonly<FundWorkflow> = Object.freeze({
  id: 'market-temp',
  skillId: 'market-analysis',
  command: '/temp',
  icon: 'thermometer',
  title: '今日市场温度与复盘',
  menuDesc: '看大盘冷热、宽基估值与行情复盘',
  tip: '看今天 A 股整体是便宜还是贵（温度越低越便宜），AI 用大白话帮你总结行情。',
  example: '点击填入复盘草稿，可补充你关注的行业再发送',
  prompt: '请按市场洞察框架查询今日市场温度计、核心宽基指数估值与重要财经催化，用紧凑表格呈现并给出简明市场复盘。',
  autoSend: false,
  keywords: ['temp', 'wendu', '温度', '宽基', '估值', '市场', '复盘'],
});

const RATING_CODE_MAP = Object.freeze({
  EL: '极低估',
  L: '低估',
  LOW: '低估',
  ML: '较低估',
  M: '适中',
  MID: '适中',
  MEDIUM: '适中',
  MH: '偏高',
  H: '高估',
  HIGH: '高估',
  EH: '极高估',
});

function temperatureRating(value: unknown) {
  const num = Number(value);
  if (!Number.isFinite(num)) return { level: '—', tone: 'neutral' };
  if (num < 15) return { level: '极低估', tone: 'cold' };
  if (num < 30) return { level: '较低估', tone: 'cool' };
  if (num < 60) return { level: '适中', tone: 'neutral' };
  if (num < 80) return { level: '偏高', tone: 'warm' };
  return { level: '高估', tone: 'hot' };
}

function normalizeLevelLabel(explicitLevel: unknown, fallbackLevel: string) {
  const raw = String(explicitLevel || '').trim();
  if (!raw) return fallbackLevel;
  const upper = raw.toUpperCase();
  if (RATING_CODE_MAP[upper as keyof typeof RATING_CODE_MAP]) return RATING_CODE_MAP[upper as keyof typeof RATING_CODE_MAP];
  // If Yingmi returns an opaque ASCII code, use our Chinese fallback.
  if (/^[A-Za-z0-9_-]{1,6}$/.test(raw)) return fallbackLevel;
  return raw;
}

function formatPct(raw: unknown) {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (/^[+-]?\d+(?:\.\d+)?%$/.test(trimmed)) {
      const n = parseFloat(trimmed);
      return { text: n > 0 && !trimmed.startsWith('+') ? `+${trimmed}` : trimmed, dir: n > 0 ? 'up' : n < 0 ? 'down' : 'flat' };
    }
  }
  const num = Number(raw);
  if (!Number.isFinite(num)) return null;
  const pct = Math.abs(num) <= 0.25 && num !== 0 ? num * 100 : num;
  const fixed = pct.toFixed(2);
  return { text: `${pct > 0 ? '+' : ''}${fixed}%`, dir: pct > 0 ? 'up' : pct < 0 ? 'down' : 'flat' };
}

function tryParseJson(text: string): unknown {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

/**
 * Parse Yingmi `GetLatestQuotations` response into a structured, human-readable snapshot.
 */
export function parseMarketTemperatureSnapshot(raw: FundToolFeedResult | null | undefined): MarketTemperatureSnapshot {
  const text = typeof raw?.text === 'string' ? raw.text : '';
  const data = (raw?.structured && typeof raw.structured === 'object' ? raw.structured : null)
    || tryParseJson(text);

  const gauges: MarketTemperatureSnapshot['gauges'] = [];
  const seenGauges = new Set();
  const indices: MarketTemperatureSnapshot['indices'] = [];
  const seenIndices = new Set();
  let updatedOn = '';
  let calDate = '';

  const addGauge = (name: unknown, tempVal: unknown, explicitLevel: unknown = '') => {
    const label = String(name || '').trim();
    const num = Number(tempVal);
    if (!label || !Number.isFinite(num) || num < 0 || num > 100 || seenGauges.has(label)) return;
    seenGauges.add(label);
    const rated = temperatureRating(num);
    gauges.push({
      name: label,
      value: Number(num.toFixed(2)),
      level: normalizeLevelLabel(explicitLevel, rated.level),
      tone: rated.tone,
    });
  };

  const addIndex = (name: unknown, changeRaw: unknown, valuation: unknown = '') => {
    const label = String(name || '').trim();
    if (!label || seenIndices.has(label)) return;
    const pct = formatPct(changeRaw);
    if (!pct && !valuation) return;
    seenIndices.add(label);
    indices.push({
      name: label,
      changeText: pct?.text || '',
      dir: pct?.dir || 'flat',
      valuation: String(valuation || '').trim(),
    });
  };

  const walk = (node: MarketFields | unknown[], depth = 0) => {
    if (!node || depth > 5) return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item as MarketFields, depth + 1);
      return;
    }
    if (typeof node !== 'object') return;

    if (!updatedOn && typeof node.updatedOn === 'string' && node.updatedOn.trim()) updatedOn = node.updatedOn.trim();
    if (!updatedOn && typeof node.updateTime === 'string' && node.updateTime.trim()) updatedOn = node.updateTime.trim();
    if (!calDate && typeof node.calDate === 'string' && node.calDate.trim()) calDate = node.calDate.trim();
    if (!calDate && typeof node.tradeDate === 'string' && node.tradeDate.trim()) calDate = node.tradeDate.trim();

    const itemName = node.indexName || node.name || node.title || node.shortName || '';
    const tempField = node.temperature ?? node.temp ?? node.marketTemperature ?? node.score;
    const changeField = node.dailyChange ?? node.changePercent ?? node.changeRate ?? node.pctChange ?? node.dayReturn ?? node.riseFall ?? node.change;
    const levelField = node.level || node.rating || node.valuationStatus || node.statusDesc || '';

    if (itemName && tempField !== undefined && tempField !== null && tempField !== '') {
      addGauge(itemName, tempField, levelField);
    }
    if (itemName && (changeField !== undefined && changeField !== null && changeField !== '')) {
      addIndex(itemName, changeField, levelField);
    }
    if (!itemName && tempField !== undefined && tempField !== null && tempField !== '') {
      addGauge('市场温度', tempField, levelField);
    }

    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') walk(value as MarketFields, depth + 1);
    }
  };

  if (data) walk(data as MarketFields);

  if (!gauges.length && text && !text.trim().startsWith('{')) {
    const patterns: [string, RegExp][] = [
      ['中证全A', /中证全A[^\d]{0,12}(\d+(?:\.\d+)?)/],
      ['沪深300', /沪深300[^\d]{0,12}(\d+(?:\.\d+)?)/],
      ['中证500', /中证500[^\d]{0,12}(\d+(?:\.\d+)?)/],
    ];
    for (const [label, re] of patterns) {
      const m = text.match(re);
      if (m) addGauge(label, Number(m[1]));
    }
  }

  return {
    updatedOn: updatedOn || calDate || '',
    calDate,
    gauges: gauges.slice(0, 3),
    indices: indices.slice(0, 6),
    hasData: gauges.length > 0 || indices.length > 0,
  };
}

export function parseHotTopicsList(raw: FundToolFeedResult | null | undefined): FundTopic[] {
  const text = typeof raw?.text === 'string' ? raw.text : '';
  let data = (raw?.structured && typeof raw.structured === 'object' ? raw.structured : null)
    || tryParseJson(text);
  if (!data && text) {
    const jsonMatch = text.match(/(\{[\s\S]*\}|\[[\s\S]*\])/);
    if (jsonMatch) data = tryParseJson(jsonMatch[1]!);
  }
  const items: FundTopic[] = [];
  const seen = new Set();

  const pushTopic = (rawTitle: unknown, rawSummary: unknown = '') => {
    const cleanTitle = String(rawTitle || '')
      .replace(/^[\d.\s、\-*•#]+/, '')
      .replace(/\*{1,2}([^*]+)\*{1,2}/g, '$1')
      .replace(/^【([^】]+)】\s*/, '$1：')
      .trim();
    if (cleanTitle.length < 3 || seen.has(cleanTitle)) return;
    seen.add(cleanTitle);
    const cleanSummary = typeof rawSummary === 'string' ? rawSummary.trim().slice(0, 72) : '';
    items.push({ title: cleanTitle.slice(0, 48), summary: cleanSummary });
  };

  const walk = (node: TopicFields | unknown[] | string, depth = 0) => {
    if (!node || depth > 5 || items.length >= 5) return;
    if (Array.isArray(node)) {
      for (const entry of node) walk(entry as TopicFields, depth + 1);
      return;
    }
    if (typeof node === 'string') {
      if (depth >= 1) pushTopic(node);
      return;
    }
    if (typeof node !== 'object') return;
    const title = node.topic || node.title || node.topicName || node.hotTopic || node.topicTitle || node.subject || node.headline || node.name || node.keyword || '';
    const summary = node.summary || node.description || node.reason || node.logic || node.abstract || node.content || '';
    if (typeof title === 'string' && title.trim().length >= 3) {
      pushTopic(title, summary);
      return;
    }
    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') walk(value as TopicFields, depth + 1);
    }
  };
  if (data) walk(data as TopicFields);

  // Fallback for Markdown / plain-text bullet or numbered topic lists
  if (!items.length && text) {
    for (const rawLine of text.split(/\r?\n/)) {
      if (items.length >= 5) break;
      const line = rawLine.trim();
      if (!line || line.startsWith('{') || line.startsWith('}') || line.startsWith('[') || line.startsWith(']')) continue;
      if (/^(?:共|总计|来源|数据|更新|截至|说明|免责|备注)/.test(line)) continue;
      const numbered = line.match(/^(?:\d+[.、)）]|[-*•])\s+(.+)$/);
      if (numbered) {
        const cleaned = numbered[1]!.replace(/\*{1,2}([^*]+)\*{1,2}/g, '$1');
        const colonIdx = cleaned.search(/[：:]/);
        if (colonIdx >= 3) pushTopic(cleaned.slice(0, colonIdx), cleaned.slice(colonIdx + 1));
        else pushTopic(cleaned, '');
      }
    }
  }
  return items;
}

export function parsePopularFundsList(raw: FundToolFeedResult | null | undefined): PopularFund[] {
  const text = typeof raw?.text === 'string' ? raw.text : '';
  const data = (raw?.structured && typeof raw.structured === 'object' ? raw.structured : null)
    || tryParseJson(text);
  const items: PopularFund[] = [];
  const seen = new Set();

  const pushFund = (code: unknown, name: unknown) => {
    const cleanCode = normalizeFundCode(typeof code === 'number' && Number.isInteger(code) ? String(code).padStart(6, '0') : code);
    const cleanName = String(name || '').replace(/^[\d.\s、\-*]+/, '').replace(/[（(\[]?\d{6}[）)\]]?$/, '').trim();
    if (!cleanCode || !cleanName) return false;
    if (!seen.has(cleanCode)) {
      seen.add(cleanCode);
      items.push({ code: cleanCode, name: cleanName.slice(0, 28) });
    }
    return true;
  };

  const walk = (node: PopularFundFields | unknown[], depth = 0) => {
    if (!node || depth > 6 || items.length >= 8) return;
    if (Array.isArray(node)) {
      for (const entry of node) walk(entry as PopularFundFields, depth + 1);
      return;
    }
    if (typeof node !== 'object') return;
    const code = node.fundCode ?? node.code ?? node.fdCode ?? node.productCode ?? node.secuCode ?? node.symbol ?? '';
    const name = node.fundName ?? node.shortName ?? node.fundAbbr ?? node.productName ?? node.name ?? node.title ?? '';
    if (pushFund(code, name)) return;
    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') walk(value as PopularFundFields, depth + 1);
    }
  };
  if (data) walk(data as PopularFundFields);

  // Fallback for Markdown / plain-text lines containing 6-digit fund codes
  if (!items.length && text) {
    for (const line of text.split(/\r?\n/)) {
      if (items.length >= 8) break;
      const m1 = line.match(/([^\s|｜（(\[\-:：]{2,28})\s*[（(\[]\s*(\d{6})\s*[）)\]]/);
      if (m1) { pushFund(m1[2], m1[1]); continue; }
      const m2 = line.match(/\b(\d{6})\b[\s\-—:：|｜]+([^\s|｜,，。;；]{2,28})/);
      if (m2) { pushFund(m2[1], m2[2]); }
    }
  }
  return items;
}

function defaultArgsFromSchema(toolDef: FundMcpTool | null | undefined, now = Date.now) {
  const schema = toolDef?.inputSchema as { properties?: Record<string, FundSchemaProperty>; required?: unknown[] } | undefined;
  if (!schema || typeof schema !== 'object' || !schema.properties) return {};
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  const args: Record<string, unknown> = {};
  for (const [key, prop] of Object.entries(schema.properties)) {
    if (!required.has(key) || ['__proto__', 'constructor', 'prototype'].includes(key)) continue;
    if (prop && prop.default !== undefined) { args[key] = prop.default; continue; }
    if (Array.isArray(prop?.enum) && prop.enum.length) { args[key] = prop.enum[0]; continue; }
    const type = Array.isArray(prop?.type) ? prop.type[0] : prop?.type;
    if (type === 'number' || type === 'integer') {
      if (/day|period|range/i.test(key)) args[key] = prop.minimum ?? 7;
      else if (/page$/i.test(key)) args[key] = prop.minimum ?? 1;
      else if (/size|limit|count|top|num/i.test(key)) args[key] = Math.min(prop.maximum ?? 10, Math.max(prop.minimum ?? 1, 6));
      else args[key] = prop.minimum ?? 1;
    } else if (type === 'boolean') {
      args[key] = false;
    } else if (type === 'array') {
      args[key] = [];
    } else if (type === 'string') {
      if (/date|day/i.test(key)) args[key] = beijingDateKey(now());
      else if (/query|keyword|topic|search/i.test(key)) args[key] = '今日财经热点';
      else args[key] = '';
    }
  }
  return args;
}

function friendlyFeedError(raw: unknown) {
  const text = String(raw || '');
  if (/401|403|auth|key|鉴权|密钥/i.test(text)) return '盈米 MCP 密钥无效或已失效，请前往设置页检查。';
  if (/429|quota|limit|配额|上限|频率/i.test(text)) return '今日调用额度已达上限，请明天 00:00 后再试。';
  if (/timeout|超时|network|连接|fetch/i.test(text)) return '网络连接不太稳定，暂时未能拉取今日速览。';
  return '暂未能自动拉取今日速览，你可以重试或直接让 AI 帮你查询。';
}

const FEED_TABS = ['topics', 'popular', 'bond-alerts'] as const satisfies readonly FundFeedTab[];
const MARKET_FEEDS = {
  topics: {
    label: '财经热点', symbol: 'flame', tool: 'SearchHotTopic', parse: parseHotTopicsList, limit: 3,
    empty: '今日财经热点暂时为空，可稍后重试或让 AI 直接汇总。',
    skillId: 'market-analysis', prompt: '请帮我汇总今日财经热点话题榜单，并分析对相关行业板块基金的影响。',
  },
  popular: {
    label: '热门关注基金', symbol: 'trending-up', tool: 'GetPopularFund', parse: parsePopularFundsList, limit: 6,
    empty: '暂未能解析热门关注基金列表，可直接让 AI 帮你查询。',
    skillId: 'fund-screener', prompt: '请帮我查询近期且慢热门关注基金列表，并简要对比它们的类型、阶段业绩与风险特征。',
  },
  'bond-alerts': {
    label: '债基排雷', symbol: 'shield-check', tool: FUND_BOND_ALERT_TOOL_NAME, parse: parseBondAlertsList, limit: 8,
    empty: '本期暂无可展示的债基异动记录。',
    skillId: 'fund-screener', prompt: '请查询最近的债券基金净值异动，列出基金代码、异动日期及已披露的原因。',
  },
} as const;
const emptyFeedState = (): FeedState => ({ items: null, loading: false, error: '', fetchedCycle: '' });

const BASKET_WORKFLOWS = [
  { action: 'compare', id: 'compare-funds', skillId: 'fund-analysis', label: '多基对比', minimum: MIN_FUND_COMPARE_ITEMS,
    prompt: '请横向对比以下基金的阶段业绩、最大回撤、持仓相关性和费率限额，并给出对比图表与矩阵。' },
  { action: 'portfolio', id: 'portfolio-diag', skillId: 'portfolio-analysis', label: '组合诊断回测', minimum: MIN_FUND_COMPARE_ITEMS,
    prompt: '请用等权假设诊断并回测以下基金组成的组合，分析集中度、相关性和历史表现，注明「等权模拟」。' },
  { action: 'fees', id: 'product-rules', skillId: 'product-qa', label: '费率对比', minimum: 1,
    prompt: '请核验以下基金的申赎费率阶梯、申购折扣、交易限额与确认时间。若有多只，请列出用同一口径比较的结果。' },
] as const;
const BAR_POPOVERS = {
  basket: { trigger: 'toggle-basket', panel: 'fund-basket-popover' },
  overview: { trigger: 'toggle-popover', panel: 'fund-quick-popover' },
} as const;
type BarPopover = keyof typeof BAR_POPOVERS;
type BasketUpdate = { items: FundCompareBasketItem[]; status?: FundBasketChange['status'] };

function basketNotice(status: BasketUpdate['status'], count: number) {
  const size = `（${count}/${MAX_FUND_COMPARE_ITEMS}）`;
  if (status === 'added') return `已加入对比篮子${size}${count === 2 ? '，点顶部「对比」可发起对比' : ''}`;
  if (status === 'removed') return `已移出对比篮子${size}`;
  if (status === 'cleared') return '已清空对比篮子';
  if (status === 'full') return `对比篮子已满 ${MAX_FUND_COMPARE_ITEMS} 只，请先点顶部「对比」移出后再添加`;
  return '';
}

interface FundCodeMenu {
  anchor: HTMLElement;
  updateBasket(): void;
  close(restoreFocus: boolean): void;
}
let nextFundCodeMenuId = 0;

export function createFundModeController({
  appShell,
  welcome,
  fundBar,
  fundWelcome,
  getConversationId = () => '',
  readDraft = () => input?.value ?? '',
  input,
  attachMenuFundBtn,
  fundSkillChip,
  basket,
  pageHint,
  onQuickPrompt,
  onInsertBasketCodes,
  notify = typeof globalThis.document === 'undefined' ? undefined : toast,
  onSkillChange,
  onOpenSettings,
  onModeChange,
  storage = globalThis.chrome?.storage?.local,
  createClient = createYingmiMcpClient,
  now = Date.now,
}: FundModeControllerOptions = {}) {
  const lifetime = new AbortController();
  const doc = (fundBar ?? fundWelcome ?? basket ?? pageHint ?? appShell)?.ownerDocument ?? globalThis.document;
  const basketStore = createFundCompareBasket({ storage, now, signal: lifetime.signal });
  let basketItems: FundCompareBasketItem[] = [];
  let basketFeedback = '';
  let basketWork = Promise.resolve();
  let basketPulseTimer: ReturnType<typeof setTimeout> | null = null;
  let pageHintTarget: FundPageHintTarget | null = null;
  let renderedPageCode: string | null = null;
  let codeMenu: FundCodeMenu | null = null;
  let active = false;
  let activeSkillId = '';
  let activeWorkflowId = '';
  let basketHintDismissed = false;
  let lastSkillHtml = '';
  let config: FundModeConfig | null = null;
  let toolCount: number | null = null;
  let usage: Omit<FundUsage, 'remaining'> = { date: '', count: 0, limit: null, source: 'local' };
  let tempSnapshot: MarketTemperatureSnapshot | null = null;
  let tempError = '';
  let tempLoading = false;
  let feedTab: FundFeedTab = 'topics';
  const feedState: Record<FundFeedTab, FeedState> = {
    topics: emptyFeedState(),
    popular: emptyFeedState(),
    'bond-alerts': emptyFeedState(),
  };
  let barPopover: BarPopover | null = null;
  let autoFetchedDate = '';
  let lastHasMessages = false;
  let lastBarHtml = '';
  let lastMarketHtml = '';
  let fundCarousel: ReturnType<typeof createTopicCarousel> | null = null;
  let desk: ReturnType<typeof createFundResearchDesk> | null = null;
  let disposed = false;
  let stateRevision = 0;
  let tempController: AbortController | null = null;
  const feedControllers = new Map<FundFeedTab, AbortController>();
  const defaultPlaceholder = input?.getAttribute?.('placeholder') || '输入消息…';
  const waitForStorage = <T>(pending: T, signal = lifetime.signal) => awaitWithTimeout(pending, { signal, timeoutMs: 5000 });

  function syncCarousel() {
    fundCarousel?.setActive(Boolean(active && !disposed && !lastHasMessages && !desk?.visible));
  }

  function openResearchDesk(pane: 'lookup' | 'model') {
    if (!doc || !active || disposed) return;
    desk ??= createFundResearchDesk({
      doc, owner: getConversationId, readDraft, onVisibilityChange: syncCarousel,
      lookup: async (query, signal) => {
        const data = await lookupFunds(query, signal);
        signal.throwIfAborted();
        return readFundSnapshots(data, query);
      },
      trend: async (codes, period, signal) => {
        const query = trendWindow(codes, period, now());
        const data = await lookupFunds(query, signal);
        signal.throwIfAborted();
        return fundTrend(data, query);
      },
      basket: (code, name) => runFundCodeAction('basket', code, name),
      draft: fillQuickDraft, settings: () => onOpenSettings?.(),
    });
    desk.sync(active, hasFundModeApiKey(config), basketItems);
    desk.open(pane);
  }

  function isInBasket(code: string) {
    return basketItems.some(item => item.code === code);
  }

  function renderInlineFundActions(code: string, name?: string, { showLabels = false } = {}) {
    const attributes = `data-fund-code="${escapeHtml(code)}"${name ? ` data-fund-name="${escapeHtml(name)}"` : ''}`;
    return `<span class="fund-inline-actions">
      <button type="button" class="fund-sheet-action fund-inline-fees" data-fund-code-action="fees" ${attributes} aria-label="查询 ${escapeHtml(code)} 费率与限额" title="查询费率与限额">费率</button>
      <button type="button" class="fund-sheet-action fund-basket-toggle" data-fund-code-action="basket" data-fund-focus="inline-basket-${escapeHtml(code)}" ${attributes} aria-pressed="false" aria-label="${escapeHtml(code)} 对比篮子" title="加入对比篮子">
        ${fundBasketButtonContent(showLabels)}
      </button>
    </span>`;
  }

  function syncInlineBasketToggles(root: HTMLElement | null | undefined) {
    root?.querySelectorAll<HTMLButtonElement>('[data-fund-code-action="basket"]').forEach(button => {
      const inBasket = isInBasket(button.dataset.fundCode ?? '');
      if (button.getAttribute('aria-pressed') !== String(inBasket)) button.setAttribute('aria-pressed', String(inBasket));
      button.title = inBasket ? '移出对比篮子' : '加入对比篮子';
    });
  }

  function syncBasketCount() {
    const badge = fundBar?.querySelector<HTMLElement>('.fund-basket-count');
    if (!badge) return;
    const label = basketItems.length ? String(basketItems.length) : '';
    if (badge.textContent !== label) badge.textContent = label;
    badge.hidden = !label;
  }

  function renderBasketPopover() {
    if (barPopover !== 'basket') return '';
    const count = basketItems.length;
    const items = basketItems.map(({ code, name }) => {
      const label = escapeHtml(name ? `${name}（${code}）` : code);
      return `<li class="fund-basket-item">
        <span class="fund-basket-code">${code}</span>
        <span class="fund-basket-name">${escapeHtml(name)}</span>
        <button type="button" class="fund-inline-action fund-basket-remove" data-fund-code-action="remove" data-fund-code="${code}" data-fund-focus="basket-remove-${code}" aria-label="将 ${label} 移出篮子" title="移出对比篮子">${icon('close')}</button>
      </li>`;
    }).join('');
    return `<div id="fund-basket-popover" class="fund-basket-popover ui-popover" role="dialog" aria-labelledby="fund-basket-title">
      <div class="fund-basket-header">
        <strong id="fund-basket-title">对比篮子 <small>${count}/${MAX_FUND_COMPARE_ITEMS}</small></strong>
        <div class="fund-basket-header-actions">
          ${count ? '<button type="button" class="fund-inline-action" data-fund-action="clear-basket" data-fund-focus="clear-basket">清空</button>' : ''}
          <button type="button" class="fund-inline-action fund-basket-close" data-fund-action="close-basket" data-fund-focus="close-basket" aria-label="关闭对比篮子" title="关闭对比篮子">${icon('close')}</button>
        </div>
      </div>
      ${count ? `<ul class="fund-basket-items">${items}</ul>` : '<p class="fund-basket-empty">查基金后点「+ 对比」，也可以从研报、速览或当前页加入。</p>'}
      <div class="fund-basket-actions">
        <button type="button" class="fund-inline-action" data-fund-action="find-funds">查基金</button>
        <button type="button" class="fund-inline-action" data-fund-action="model-funds">模拟配比</button>
      </div>
      <div class="fund-basket-actions">
        ${BASKET_WORKFLOWS.map(workflow => `<button type="button" class="fund-inline-action" data-fund-basket-run="${workflow.action}" data-fund-focus="basket-${workflow.action}"${count < workflow.minimum ? ' disabled' : ''}>${workflow.label}</button>`).join('')}
      </div>
      <span class="fund-basket-feedback" role="status">${escapeHtml(basketFeedback)}</span>
    </div>`;
  }

  function stopBasketPulse() {
    if (basketPulseTimer !== null) clearTimeout(basketPulseTimer);
    basketPulseTimer = null;
    fundBar?.querySelector('[data-fund-action="toggle-basket"]')?.classList.remove('is-pulsing');
  }

  function pulseBasketButton() {
    if (!active || doc?.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const button = fundBar?.querySelector<HTMLButtonElement>('[data-fund-action="toggle-basket"]');
    if (!button) return;
    if (basketPulseTimer !== null) clearTimeout(basketPulseTimer);
    button.classList.add('is-pulsing');
    basketPulseTimer = setTimeout(stopBasketPulse, 180);
  }

  function queueBasketUpdate(operation: () => Promise<BasketUpdate>, interactive = false) {
    basketWork = basketWork.then(async () => {
      if (disposed) return;
      let notice = '';
      let failed = false;
      try {
        const { items, status } = await operation();
        if (disposed) return;
        basketItems = items;
        notice = basketNotice(status, items.length);
      } catch (error) {
        if (disposed) return;
        failed = true;
        notice = error instanceof DOMException && error.name === 'TimeoutError'
          ? '本机篮子操作超时，请核对当前列表。'
          : '无法读取或保存本机对比篮子，请重试。';
      }
      if (interactive) basketFeedback = notice;
      desk?.sync(active, hasFundModeApiKey(config), basketItems);
      renderBar();
      renderSkillChip();
      for (const root of [fundBar, fundWelcome, pageHint]) syncInlineBasketToggles(root);
      codeMenu?.updateBasket();
      if (interactive && notice && barPopover !== 'basket') {
        notify?.(notice, failed ? 'error' : undefined);
        if (!failed) pulseBasketButton();
      }
    });
  }

  function refreshBasket() {
    queueBasketUpdate(async () => ({ items: await basketStore.load() }));
  }

  function renderPageHint() {
    if (!pageHint) return;
    const code = active ? extractFundPageCode(pageHintTarget) : null;
    pageHint.hidden = !code;
    if (code === renderedPageCode) return;
    renderedPageCode = code;
    pageHint.innerHTML = code ? `<div class="fund-page-cue">
      <span class="fund-page-label">${icon('globe')}当前页 <strong>${code}</strong></span>
      <button type="button" class="fund-inline-action" data-fund-code-action="inspect" data-fund-code="${code}" aria-label="深度体检 ${code}">体检</button>
      ${renderInlineFundActions(code)}
    </div>` : '';
    syncInlineBasketToggles(pageHint);
  }

  function syncPageHint({ pageEnabled, target }: FundPageHint) {
    if (disposed) return;
    pageHintTarget = pageEnabled ? target : null;
    renderPageHint();
  }

  function runFundCodeAction(action: FundCodeAction, code: string, name?: string) {
    if (disposed) return;
    if (action === 'basket' || action === 'remove') {
      queueBasketUpdate(() => action === 'remove' || isInBasket(code) ? basketStore.remove(code) : basketStore.add(code, name), true);
    } else if (action === 'fees') {
      fillQuickDraft({ id: 'single-fund-fees', skillId: 'product-qa', prompt: `请核验基金 ${code} 的申赎状态、费率阶梯、交易限额与确认时间。`, autoSend: false });
    } else {
      fillQuickDraft({ id: 'single-fund', skillId: 'fund-analysis', prompt: `请按标准基金研报框架深度体检基金 ${code}，包括阶段业绩、估值与持仓、最大回撤及申赎限额。`, autoSend: false });
    }
  }

  function openFundCodeMenu(anchor: HTMLElement, rawCode: string, rawName?: string) {
    const code = normalizeFundCode(rawCode);
    const owner = anchor.ownerDocument;
    const dialog = anchor.closest('dialog');
    const mount = dialog ?? owner.body;
    const isAnchorVisible = () => anchor.isConnected && !anchor.closest('[hidden], dialog:not([open])');
    if (disposed || !code || !mount || !isAnchorVisible()) return false;
    if (codeMenu?.anchor === anchor) { codeMenu.close(true); return false; }
    codeMenu?.close(false);
    closeBarPopover();
    hideHoverTip();

    const name = normalizeFundName(rawName) || basketItems.find(item => item.code === code)?.name;
    const view = owner.defaultView;
    const menu = owner.createElement('div');
    menu.id = `fund-code-menu-${++nextFundCodeMenuId}`;
    menu.className = 'fund-code-menu ui-popover';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', `${name ? `${name} ` : ''}${code} 的基金操作`);
    const listeners = new AbortController();
    const { signal } = listeners;
    const options: HTMLButtonElement[] = [];
    const Observer = view?.MutationObserver;
    const observer = Observer ? new Observer(() => {
      if (!isAnchorVisible() || !menu.isConnected) close(false);
    }) : null;

    function close(restoreFocus: boolean) {
      if (codeMenu !== entry) return;
      codeMenu = null;
      observer?.disconnect();
      listeners.abort();
      menu.remove();
      anchor.setAttribute('aria-expanded', 'false');
      anchor.removeAttribute('aria-controls');
      if (restoreFocus && isAnchorVisible()) anchor.focus({ preventScroll: true });
    }

    const basketOption = owner.createElement('button');
    const updateBasket = () => {
      const inBasket = isInBasket(code);
      basketOption.innerHTML = `${icon(inBasket ? 'close' : 'plus')}<span>${inBasket ? '移出对比篮子' : '加入对比篮子'}</span>`;
    };
    const entry: FundCodeMenu = { anchor, updateBasket, close };
    for (const [action, symbol, label] of [
      ['inspect', 'stethoscope', '单基深度体检'],
      ['fees', 'shield-check', '查询费率与限额'],
      ['basket', 'plus', '加入对比篮子'],
    ] as const) {
      const option = action === 'basket' ? basketOption : owner.createElement('button');
      option.type = 'button';
      option.dataset.fundCodeAction = action;
      option.setAttribute('role', 'menuitem');
      option.innerHTML = `${icon(symbol)}<span>${label}</span>`;
      option.addEventListener('click', () => {
        if (codeMenu !== entry || !isAnchorVisible()) return;
        close(true);
        runFundCodeAction(action, code, name);
      }, { signal });
      options.push(option);
      menu.append(option);
    }

    function focusOption(index: number) {
      options.forEach((option, i) => { option.tabIndex = i === index ? 0 : -1; });
      options[index]?.focus({ preventScroll: true });
    }
    function position() {
      if (!isAnchorVisible()) { close(false); return; }
      const rect = anchor.getBoundingClientRect();
      const size = menu.getBoundingClientRect();
      const width = view?.innerWidth ?? owner.documentElement.clientWidth;
      const height = view?.innerHeight ?? owner.documentElement.clientHeight;
      const gap = 8;
      const top = rect.bottom + gap + size.height <= height - gap ? rect.bottom + gap : rect.top - size.height - gap;
      menu.style.left = `${Math.max(gap, Math.min(rect.left, width - size.width - gap))}px`;
      menu.style.top = `${Math.max(gap, Math.min(top, height - size.height - gap))}px`;
    }

    const outside = (event: Event) => {
      const target = event.target as Node | null;
      if (!menu.contains(target) && !anchor.contains(target)) close(false);
    };
    owner.addEventListener('pointerdown', outside, { capture: true, signal });
    owner.addEventListener('focusin', outside, { capture: true, signal });
    owner.addEventListener('scroll', event => {
      if (!menu.contains(event.target as Node | null)) close(true);
    }, { capture: true, signal });
    owner.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        close(true);
      } else if (event.key === 'Tab') {
        close(true);
      } else if (menu.contains(event.target as Node | null) && ['Home', 'End', 'ArrowDown', 'ArrowUp'].includes(event.key)) {
        event.preventDefault();
        const index = Math.max(0, options.indexOf(owner.activeElement as HTMLButtonElement));
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1
          : (index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
        focusOption(next);
      }
    }, { capture: true, signal });
    view?.addEventListener('resize', position, { signal });
    view?.addEventListener('blur', () => close(false), { signal });
    dialog?.addEventListener('close', () => close(false), { signal });

    codeMenu = entry;
    anchor.setAttribute('aria-haspopup', 'menu');
    anchor.setAttribute('aria-expanded', 'true');
    anchor.setAttribute('aria-controls', menu.id);
    mount.append(menu);
    observer?.observe(owner.body, { childList: true, subtree: true });
    position();
    updateBasket();
    focusOption(0);
    return true;
  }

  function applyCachedFeed(cached: FundDailyFeed | null) {
    const currentCycle = beijingMorningCycleKey(now());
    for (const tab of FEED_TABS) {
      if (feedState[tab].loading) continue;
      if (feedState[tab].fetchedCycle !== currentCycle) feedState[tab] = emptyFeedState();
      const tabMeta = cached?.meta?.[tab];
      const items = cached?.[tab];
      if ((tabMeta?.cycleKey ?? cached?.cycleKey) !== currentCycle) continue;
      if (Array.isArray(items) || tabMeta?.empty) {
        const list = !Array.isArray(items) ? [] : tab === 'bond-alerts' ? restoreCachedBondAlerts(items) : items;
        feedState[tab] = {
          items: list, loading: false, error: list.length ? '' : MARKET_FEEDS[tab].empty, fetchedCycle: currentCycle,
        };
      }
    }
  }

  function renderQuickPopover(configured: boolean) {
    if (barPopover !== 'overview') return '';
    const tempStrip = configured && tempSnapshot?.hasData && tempSnapshot.gauges.length
      ? `<div class="fund-pop-temp">
          <div class="fund-pop-temp-list">${tempSnapshot.gauges.map(g => {
            const label = normalizeLevelLabel(g.level, temperatureRating(g.value).level);
            return `<span class="fund-pop-temp-item tone-${g.tone}"><span>${escapeHtml(g.name)}</span><strong>${g.value.toFixed(2)}°</strong><em>${escapeHtml(label)}</em></span>`;
          }).join('')}</div>
          <button type="button" class="fund-temp-ask-btn" data-fund-action="ask-temp"><span>解读</span>${icon('arrow-right')}</button>
        </div>`
      : '';
    return `
      <div id="fund-quick-popover" class="fund-quick-popover ui-popover" role="dialog" aria-label="今日市场速览">
        ${tempStrip}
        ${configured ? renderFeedWidget(true, { compact: true }) : `<div class="fund-feed-cta">
          <span>配置盈米 MCP 密钥后可查看今日速览。</span>
          <button type="button" class="fund-feed-load-btn" data-fund-action="open-settings">配置密钥</button>
        </div>`}
      </div>
    `;
  }

  function renderBar() {
    if (!fundBar) return;
    fundBar.hidden = !active;
    if (!active) {
      barPopover = null;
      lastBarHtml = '';
      fundBar.innerHTML = '';
      return;
    }
    const configured = hasFundModeApiKey(config);
    const overviewOpen = barPopover === 'overview';
    const basketOpen = barPopover === 'basket';
    const dotClass = configured ? 'fund-mode-dot is-live' : 'fund-mode-dot is-unconfigured';
    let usageMarkup = '<span class="fund-mode-usage">未配置密钥</span>';
    if (configured) {
      const serverTip = config?.source === 'server-default' ? '默认盈米 · ' : '';
      if (usage.source === 'remote' && usage.limit) {
        usageMarkup = `<span class="fund-mode-usage" title="${serverTip}服务端今日已用 ${usage.count} 次，上限 ${usage.limit} 次">${usage.count}/${usage.limit}</span>`;
      } else {
        usageMarkup = `<span class="fund-mode-usage" title="${serverTip}今日仅统计本机调用，盈米未返回实时额度">本机 ${usage.count} 次</span>`;
      }
    }
    const nextHtml = `
      <div class="fund-mode-bar-left">
        <span class="${dotClass}" aria-hidden="true"></span>
        <span class="fund-mode-badge">${icon('trending-up')}<span>基金研究<span class="fund-mode-provider"> · 盈米 MCP</span></span></span>
        ${usageMarkup}
      </div>
      <div class="fund-mode-bar-actions">
        <button type="button" class="fund-mode-bar-btn fund-basket-trigger${basketOpen ? ' is-open' : ''}" data-fund-action="toggle-basket" data-fund-focus="toggle-basket" aria-haspopup="dialog" aria-controls="fund-basket-popover" aria-expanded="${basketOpen}"><span>对比</span><span class="fund-basket-count" hidden></span></button>
        <button type="button" class="fund-mode-bar-btn fund-mode-quick-btn${overviewOpen ? ' is-open' : ''}" data-fund-action="toggle-popover" data-fund-focus="toggle-popover" aria-haspopup="dialog" aria-controls="fund-quick-popover" aria-expanded="${overviewOpen}" title="今日市场速览">${icon('flame')}<span>速览</span></button>
        <button type="button" class="fund-mode-bar-btn" data-fund-action="exit">退出</button>
      </div>
      ${renderBasketPopover()}
      ${renderQuickPopover(configured)}
    `;
    if (nextHtml !== lastBarHtml) {
      lastBarHtml = nextHtml;
      replaceWorkbenchMarkup(fundBar, nextHtml);
      syncInlineBasketToggles(fundBar);
    }
    syncBasketCount();
  }

  function renderEditorialSheet(configured: boolean, pageVerifyItem: FundWorkflow | undefined) {
    const toolCaption = toolCount === null ? '盈米只读工具 · 输入 / 呼出指令' : `盈米 ${toolCount} 项只读工具 · 输入 / 呼出指令`;
    const marketTime = tempSnapshot?.updatedOn ? `截至 ${escapeHtml(tempSnapshot.updatedOn.replace(/^\d{4}年/, ''))}` : '';

    const verifyBtn = pageVerifyItem ? `
      <button type="button" class="fund-sheet-action" data-fund-scenario="${pageVerifyItem.id}" data-fund-tip="${escapeHtml(pageVerifyItem.tip || '')}" data-fund-example="${escapeHtml(pageVerifyItem.example || '')}">
        ${icon(pageVerifyItem.icon)}
        <span>核验当前页</span>
      </button>
    ` : '';

    let ledgerHtml = '';
    if (!configured) {
      ledgerHtml = `<div class="fund-setup-callout">
        <span>连接盈米 MCP 后可查询基金与行情。</span>
        <button type="button" data-fund-action="open-settings">去设置</button>
      </div>`;
    } else if (tempLoading && !tempSnapshot?.hasData) {
      ledgerHtml = '<div class="fund-temp-skeleton" aria-hidden="true"><i></i><i></i><i></i></div>';
    } else if (tempError && !tempSnapshot?.hasData) {
      ledgerHtml = `<p class="fund-temp-empty is-error">${escapeHtml(tempError)}</p>`;
    } else if (tempSnapshot?.hasData) {
      const gaugesHtml = tempSnapshot.gauges.length
        ? `<div class="fund-ledger-grid">${tempSnapshot.gauges.map(g => {
          const pctPos = Math.max(0, Math.min(100, g.value));
          const displayLevel = normalizeLevelLabel(g.level, temperatureRating(g.value).level);
          return `
            <div class="fund-ledger-col tone-${g.tone}">
              <div class="fund-ledger-head">
                <span class="fund-ledger-name">${escapeHtml(g.name)}</span>
                <span class="fund-ledger-tag">${escapeHtml(displayLevel)}</span>
              </div>
              <div class="fund-ledger-val">${g.value.toFixed(2)}<small>°</small></div>
              <div class="fund-ledger-bar" aria-hidden="true"><i style="--gauge-pct:${pctPos}%"></i></div>
            </div>
          `;
        }).join('')}</div>`
        : '';
      const indicesHtml = tempSnapshot.indices.length
        ? `<div class="fund-ticker-strip">${tempSnapshot.indices.map(idx => `
          <span class="fund-ticker-item">
            <span class="fund-ticker-name">${escapeHtml(idx.name.replace(/指数$/, ''))}</span>
            ${idx.changeText ? `<span class="fund-ticker-chg is-${idx.dir}">${escapeHtml(idx.changeText)}</span>` : ''}
          </span>
        `).join('')}</div>`
        : '';
      ledgerHtml = `${gaugesHtml}${indicesHtml}`;
    } else {
      ledgerHtml = '<p class="fund-temp-empty">点击右侧刷新同步今日市场温度，或点击「AI 解读」生成宽基估值复盘。</p>';
    }

    return `
      <section class="fund-atlas-sheet" aria-label="基金研究工作台与市场温度计">
        <header class="fund-sheet-masthead">
          <div class="fund-sheet-brand">
            <span class="fund-sheet-kicker">FUND FOLIO · 市场温度计</span>
            <div class="fund-sheet-title-row">
              <h2>基金研究工作台</h2>
              <span class="fund-sheet-time" title="${toolCaption}">${marketTime || toolCaption}</span>
            </div>
          </div>
          <div class="fund-sheet-controls">
            ${verifyBtn}
            <button type="button" class="fund-sheet-action is-accent" data-fund-action="ask-temp"${!configured ? ' disabled' : ''}>
              <span>AI 解读</span>${icon('arrow-right')}
            </button>
            <button type="button" class="fund-sheet-icon-btn${tempLoading ? ' is-spinning' : ''}" data-fund-action="refresh-temp" title="刷新市场温度" aria-label="刷新市场温度"${tempLoading || !configured ? ' disabled' : ''}>${icon('regenerate')}</button>
          </div>
        </header>
        <div class="fund-sheet-body">
          ${ledgerHtml}
        </div>
      </section>
    `;
  }

  function renderFeedWidget(configured: boolean, { compact = false } = {}) {
    if (!configured) return '';
    const currentState = feedState[feedTab];
    const currentFeed = MARKET_FEEDS[feedTab];
    const currentCycle = currentState.fetchedCycle === beijingMorningCycleKey(now());
    const list = currentCycle ? currentState.items : null;
    const visibleList = compact ? list : list?.slice(0, currentFeed.limit);
    const panelId = compact ? 'fund-feed-quick-panel' : 'fund-feed-welcome-panel';
    let bodyHtml = '';

    if (currentState.loading) {
      bodyHtml = '<p class="fund-feed-placeholder">正在同步今日速览…</p>';
    } else if (currentState.error && currentCycle) {
      bodyHtml = `<div class="fund-feed-error-box">
        <span>${escapeHtml(currentState.error)}</span>
        <div class="fund-feed-error-actions">
          <button type="button" class="fund-feed-load-btn" data-fund-action="refresh-feed">重试</button>
          ${currentState.unavailable ? '' : `<button type="button" class="fund-temp-ask-btn" data-fund-action="ask-feed-ai"><span>让 AI 查</span>${icon('arrow-right')}</button>`}
        </div>
      </div>`;
    } else if (Array.isArray(visibleList) && visibleList.length) {
      if (feedTab === 'topics') {
        bodyHtml = `<div class="fund-feed-topics">${(visibleList as FundTopic[]).map((item, i) => `
          <button type="button" class="fund-topic-row" data-fund-topic="${escapeHtml(item.title)}">
            <span class="fund-topic-rank">${String(i + 1).padStart(2, '0')}</span>
            <span class="fund-topic-copy"><strong>${escapeHtml(item.title)}</strong>${compact && item.summary ? `<small>${escapeHtml(item.summary)}</small>` : ''}</span>
            <span class="fund-topic-go" aria-hidden="true">${icon('arrow-right')}</span>
          </button>
        `).join('')}</div>`;
      } else if (feedTab === 'popular') {
        bodyHtml = `
          <div class="fund-feed-popular">${(visibleList as PopularFund[]).map(item => `
            <div class="fund-popular-card">
              <button type="button" class="fund-popular-chip" data-fund-code-action="inspect" data-fund-code="${escapeHtml(item.code)}" aria-label="深度体检 ${escapeHtml(item.name)}" data-fund-tip="${escapeHtml(`${item.code} · ${item.name}`)}">
                <span class="fund-popular-code">${escapeHtml(item.code)}</span>
                <span class="fund-popular-name">${escapeHtml(item.name)}</span>
              </button>
              ${renderInlineFundActions(item.code, item.name, { showLabels: true })}
            </div>
          `).join('')}</div>
          ${compact ? '<p class="fund-feed-footnote">口径：近几日且慢基金页关注热度，非收益榜或推荐。</p>' : ''}
        `;
      } else {
        const alerts = visibleList as FundBondAlert[];
        bodyHtml = `<ul class="fund-feed-alerts">${alerts.map(item => {
          const countHtml = item.alertCount && item.alertCount > 1
            ? `近 <strong class="fund-alert-count">${item.alertCount}</strong> 次异动`
            : '';
          const metaHtml = [item.date ? escapeHtml(item.date) : '', countHtml].filter(Boolean).join(' · ');
          return `
          <li class="fund-alert-row">
            <button type="button" class="fund-alert-main" data-fund-code-action="inspect" data-fund-code="${escapeHtml(item.code)}" title="深度体检 ${escapeHtml(item.name || item.code)}">
              <span class="fund-alert-heading">
                <span class="fund-popular-code">${escapeHtml(item.code)}</span>
                ${item.name ? `<span class="fund-popular-name">${escapeHtml(item.name)}</span>` : ''}
              </span>
              ${metaHtml || item.reason ? `<span class="fund-alert-meta">${metaHtml ? `<span class="fund-alert-date">${metaHtml}</span>` : ''}${escapeHtml(item.reason)}</span>` : ''}
            </button>
            ${renderInlineFundActions(item.code, item.name)}
          </li>
        `;
        }).join('')}</ul>${alerts.some(item => !item.reason) ? '<p class="fund-feed-footnote">有记录未返回异动说明。</p>' : ''}`;
      }
    } else {
      bodyHtml = `<div class="fund-feed-cta">
        <span>${currentFeed.label} · 缓存每天北京时间 09:00 到期</span>
        <button type="button" class="fund-feed-load-btn" data-fund-action="load-feed">立即加载</button>
      </div>`;
    }

    return `
      <section class="fund-feed-card${compact ? ' is-compact' : ''}" aria-label="今日市场速览">
        <div class="fund-feed-header">
          <div class="fund-feed-tabs" role="tablist" aria-label="速览分类">
            ${FEED_TABS.map(tab => {
              const selected = feedTab === tab;
              const entry = MARKET_FEEDS[tab];
              return `<button type="button" role="tab" id="${panelId}-${tab}" aria-controls="${panelId}" aria-selected="${selected}" tabindex="${selected ? 0 : -1}" class="fund-feed-tab${selected ? ' is-active' : ''}" data-fund-feed-tab="${tab}">${icon(entry.symbol)}<span>${entry.label}</span></button>`;
            }).join('')}
          </div>
          <button type="button" class="fund-temp-icon-btn${currentState.loading ? ' is-spinning' : ''}" data-fund-action="refresh-feed" title="仅刷新当前标签" aria-label="仅刷新当前标签"${currentState.loading ? ' disabled' : ''}>${icon('regenerate')}</button>
        </div>
        <div class="fund-feed-results" role="tabpanel" id="${panelId}" data-fund-feed-results="${feedTab}" data-fund-focus="feed-results-${feedTab}" aria-labelledby="${panelId}-${feedTab}" aria-busy="${currentState.loading}"${visibleList?.length ? ' tabindex="0"' : ''}>${bodyHtml}</div>
      </section>
    `;
  }

  function replaceWorkbenchMarkup(root: HTMLElement, html: string) {
    const previousResults = root.querySelector<HTMLElement>('[data-fund-feed-results]');
    const scrollTop = previousResults?.scrollTop ?? 0;
    const focused = root.ownerDocument?.activeElement;
    const owned = focused && root.contains(focused) ? focused : null;
    const restoreTabFocus = owned?.hasAttribute('data-fund-feed-tab');
    const focusKey = owned?.getAttribute('data-fund-focus');
    const insideBasket = owned?.closest('#fund-basket-popover');
    root.innerHTML = html;
    if (restoreTabFocus) root.querySelector<HTMLElement>(`[data-fund-feed-tab="${feedTab}"]`)?.focus({ preventScroll: true });
    else if (focusKey || insideBasket) {
      const next = focusKey && [...root.querySelectorAll<HTMLElement>('[data-fund-focus]:not(:disabled)')]
        .find(element => element.dataset.fundFocus === focusKey);
      const fallback = insideBasket && barPopover === 'basket' ? root.querySelector<HTMLElement>('[data-fund-action="close-basket"]') : null;
      (next || fallback)?.focus({ preventScroll: true });
    }
    if (scrollTop > 0) {
      const results = root.querySelector<HTMLElement>('[data-fund-feed-results]');
      if (results && previousResults?.dataset.fundFeedResults === results.dataset.fundFeedResults) results.scrollTop = scrollTop;
    }
  }

  function mountFundCarousel() {
    fundCarousel?.dispose();
    fundCarousel = null;
    if (!fundWelcome || fundWelcome.hidden) return;
    const viewport = fundWelcome.querySelector<HTMLElement>('#fund-carousel');
    const track = viewport?.querySelector<HTMLElement>('.fund-carousel-track');
    const win = viewport?.ownerDocument?.defaultView;
    if (!viewport || !track || !win?.ResizeObserver || !win?.IntersectionObserver || !win?.matchMedia) return;
    fundCarousel = createTopicCarousel({ viewport, track });
    syncCarousel();
  }

  function renderWorkflows() {
    const carouselItems = FUND_WORKFLOW_ITEMS.filter(card => !card.wide);
    const carouselCardsHtml = carouselItems.map(card => `
      <button type="button" class="fund-quick-card fund-carousel-card" data-fund-scenario="${card.id}" data-fund-tip="${escapeHtml(card.tip || '')}" data-fund-example="${escapeHtml(card.example || '')}">
        <span class="fund-card-icon" aria-hidden="true">${icon(card.icon)}</span>
        <span class="fund-card-body">
          <strong>${escapeHtml(card.title)}</strong>
          <small>${escapeHtml(card.menuDesc || card.description)}</small>
        </span>
      </button>
    `).join('');

    return `
      <section class="fund-workflows-section" aria-label="盈米投研 SOP 快捷指令">
        <header class="fund-workflows-header">
          <h3>投研工作流</h3>
          <button type="button" class="fund-sheet-action is-accent" data-fund-action="find-funds" aria-haspopup="dialog" title="查基金、条件选基和模拟组合">${icon('search')}查基金</button>
        </header>
        <div id="fund-carousel" class="fund-carousel" role="region" aria-label="投研工作流轮播">
          <div class="fund-carousel-track">${carouselCardsHtml}</div>
        </div>
      </section>
    `;
  }

  function renderWelcome(hasMessages = false) {
    if (!lastHasMessages && hasMessages) desk?.close();
    lastHasMessages = Boolean(hasMessages);
    const configured = hasFundModeApiKey(config);
    desk?.sync(active, configured, basketItems);
    if (!fundWelcome) return;
    const showFundWelcome = active && !lastHasMessages;
    fundWelcome.hidden = !showFundWelcome;
    if (welcome) welcome.hidden = showFundWelcome || lastHasMessages;
    syncCarousel();
    if (!showFundWelcome) return;

    // Keep the workflow track, its focus and drag position across market updates.
    const pageVerifyItem = FUND_WORKFLOW_ITEMS.find(card => card.wide);
    const html = renderEditorialSheet(configured, pageVerifyItem) + renderFeedWidget(configured);
    if (html === lastMarketHtml) return;
    lastMarketHtml = html;
    const market = fundWelcome.querySelector<HTMLElement>('[data-fund-market]');
    if (market) {
      replaceWorkbenchMarkup(market, html);
    } else {
      fundWelcome.innerHTML = `<div data-fund-market>${html}</div>${renderWorkflows()}`;
      mountFundCarousel();
    }
    syncInlineBasketToggles(market ?? fundWelcome);
  }

  function syncMenuAndComposer() {
    if (appShell) {
      if (active) appShell.dataset.workspaceMode = 'fund';
      else delete appShell.dataset.workspaceMode;
    }
    if (input) {
      input.placeholder = active
        ? '输入代码、名称或模拟配比，输入 / 查看研究指令…'
        : defaultPlaceholder;
    }
    if (attachMenuFundBtn) {
      attachMenuFundBtn.setAttribute('aria-pressed', String(active));
      attachMenuFundBtn.classList.toggle('is-active', active);
    }
    if (basket) basket.hidden = true;
    renderSkillChip();
    renderPageHint();
  }

  function basketHintVisible() {
    if (!active || basketHintDismissed) return false;
    if (activeSkillId === 'product-qa') return basketItems.length > 0 && activeWorkflowId !== 'single-fund-fees';
    return basketItems.length >= MIN_FUND_COMPARE_ITEMS && (activeSkillId === 'portfolio-analysis'
      || (activeSkillId === 'fund-analysis' && activeWorkflowId === 'compare-funds'));
  }

  function resolveActiveSkillGuide() {
    const byWorkflow = activeWorkflowId === MARKET_TEMP_PROMPT_SCENARIO.id
      ? MARKET_TEMP_PROMPT_SCENARIO
      : FUND_WORKFLOW_ITEMS.find(entry => entry.id === activeWorkflowId);
    if (byWorkflow) return byWorkflow;
    if (activeSkillId === MARKET_TEMP_PROMPT_SCENARIO.skillId) return MARKET_TEMP_PROMPT_SCENARIO;
    return FUND_WORKFLOW_ITEMS.find(entry => entry.skillId === activeSkillId) ?? null;
  }

  function renderSkillChip() {
    if (!fundSkillChip) return;
    const skill = active ? getFundSkill(activeSkillId) : null;
    fundSkillChip.hidden = !skill;
    const guide = skill ? resolveActiveSkillGuide() : null;
    const tipAttrs = guide?.tip
      ? ` data-fund-tip="${escapeHtml(guide.tip)}"${guide.example ? ` data-fund-example="${escapeHtml(guide.example)}"` : ''}`
      : '';
    const nextHtml = !skill ? '' : `
      <span class="fund-skill-pill"${tipAttrs}>
        ${icon(skill.icon || 'sparkles')}
        <strong>${escapeHtml(activeWorkflowId === 'compare-funds' ? '多基对比' : skill.shortLabel)}</strong>
        <button type="button" data-fund-clear-skill aria-label="清除投研指南" title="清除投研指南">${icon('close')}</button>
      </span>
      ${basketHintVisible() ? `<span class="fund-skill-basket-hint">
        <button type="button" class="fund-inline-action" data-fund-insert-basket>填入篮子 ${basketItems.length} 只</button>
        <button type="button" class="fund-inline-action fund-basket-close" data-fund-dismiss-basket-hint aria-label="本轮隐藏篮子提示" title="本轮隐藏篮子提示">${icon('close')}</button>
      </span>` : '<small>可编辑问题，确认后发送</small>'}
    `;
    if (nextHtml !== lastSkillHtml) {
      lastSkillHtml = nextHtml;
      fundSkillChip.innerHTML = nextHtml;
    }
  }

  function setSkill(nextSkillId = '', workflowId = '') {
    if (disposed) return activeSkillId;
    const normalized = getFundSkill(nextSkillId) ? nextSkillId : '';
    const nextWorkflowId = normalized ? workflowId : '';
    const changed = activeSkillId !== normalized || activeWorkflowId !== nextWorkflowId;
    activeSkillId = normalized;
    activeWorkflowId = nextWorkflowId;
    if (changed || !normalized) basketHintDismissed = false;
    renderSkillChip();
    if (changed) onSkillChange?.(activeSkillId);
    return activeSkillId;
  }

  function renderMarket() {
    renderBar();
    renderWelcome(lastHasMessages);
  }

  async function recordMarketUsage(client: FundModeClient, signal: AbortSignal) {
    if (client.lastQuota) await waitForStorage(saveRemoteFundQuota(client.lastQuota, { storage, now }), signal).catch(() => {});
    if (signal.aborted) return;
    const nextUsage = await waitForStorage(incrementDailyFundUsage(1, { storage, now }), signal).catch(() => null);
    if (!signal.aborted && nextUsage) usage = nextUsage;
  }

  // A deliberate lookup uses one whitelisted product query. A name returns
  // candidates only. No model, conversation writes, or account data are involved.
  async function lookupFunds(query: FundQuery, signal: AbortSignal) {
    const current = config;
    const owner = getConversationId();
    const checkpoint = () => {
      signal.throwIfAborted();
      if (disposed || !active || owner !== getConversationId() || current?.endpoint !== config?.endpoint
        || current?.apiKey !== config?.apiKey || current?.authMode !== config?.authMode) {
        throw new DOMException('查询已取消', 'AbortError');
      }
    };
    checkpoint();
    if (!current?.apiKey) throw new Error('请先连接盈米 MCP。');
    const client = createClient(current);
    let plan: ReturnType<typeof planFundLookup>;
    try {
      let tools = await waitForStorage(loadCachedMcpTools(client.endpoint, { storage, now }), signal).catch(() => null);
      checkpoint();
      if (!tools) {
        tools = await awaitWithTimeout(client.listTools({ signal, timeoutMs: 12000 }), { signal, timeoutMs: 15000 });
        checkpoint();
        void waitForStorage(saveCachedMcpTools(client.endpoint, tools, { storage, now }), signal).catch(() => {});
      }
      plan = planFundLookup(tools, query);
      if (plan) {
        checkpoint();
        const result = await awaitWithTimeout(client.callTool(plan.name, plan.args, { signal, timeoutMs: 15000 }),
          { signal, timeoutMs: 18000 });
        checkpoint();
        void recordMarketUsage(client, lifetime.signal);
        if (!result.isError) return result.structured ?? result.text;
      }
    } catch (error) {
      signal.throwIfAborted();
      const code = (error as { code?: string } | null)?.code;
      if (code === 'MCP_AUTH_ERROR' || code === 'MCP_FORBIDDEN') throw new Error('盈米连接未授权，请在设置中检查连接。');
      if (code === 'MCP_RATE_LIMIT') throw new Error('盈米调用受限，请核对额度，稍后再试。');
      throw new Error('暂时无法连接盈米，请稍后重试。');
    }
    throw new Error(plan ? '盈米未能完成查询，请核对输入后重试。' : '当前目录不支持此快捷查询，请用「准备研报」或在设置里重新测试连接。');
  }

  async function refreshTemperature({ force = false }: RefreshOptions = {}) {
    const currentConfig = config;
    if (!active || disposed || tempController || !currentConfig?.apiKey) return;
    const controller = new AbortController();
    const { signal } = controller;
    tempController = controller;
    try {
      if (!force) {
        const cached = await waitForStorage(loadDailyMarketTemperature({ storage, now }), signal).catch(() => null);
        if (signal.aborted) return;
        if (cached?.hasData) {
          tempSnapshot = cached;
          tempError = '';
          return;
        }
      }
      tempLoading = true;
      tempError = '';
      renderMarket();
      const client = createClient(currentConfig);
      const result = await awaitWithTimeout(client.callTool('GetLatestQuotations', {}, { signal, timeoutMs: 18000 }), { signal, timeoutMs: 25000 });
      if (signal.aborted) return;
      const parsed = parseMarketTemperatureSnapshot(result);
      tempSnapshot = parsed;
      if (parsed.hasData) await waitForStorage(saveDailyMarketTemperature(parsed, { storage, now }), signal).catch(() => {});
      if (!signal.aborted) await recordMarketUsage(client, signal);
    } catch (error) {
      if (!signal.aborted) tempError = (error as Error | null)?.message || '市场温度获取失败，请检查密钥或网络。';
    } finally {
      controller.abort();
      if (tempController === controller) {
        tempController = null;
        tempLoading = false;
        renderMarket();
      }
    }
  }

  async function loadFeed(tab: FundFeedTab = feedTab, { force = false }: RefreshOptions = {}) {
    const currentConfig = config;
    if (!active || disposed || feedControllers.has(tab) || !currentConfig?.apiKey) return;
    if (!force && feedState[tab].fetchedCycle === beijingMorningCycleKey(now())) return;
    const controller = new AbortController();
    const { signal } = controller;
    feedControllers.set(tab, controller);
    const entry = MARKET_FEEDS[tab];
    try {
      if (!force) {
        const cached = await waitForStorage(loadDailyFundFeed({ storage, now }), signal).catch(() => null);
        if (signal.aborted) return;
        applyCachedFeed(cached);
        if (feedState[tab].fetchedCycle === beijingMorningCycleKey(now())) return;
      }
      feedState[tab] = { ...emptyFeedState(), loading: true };
      renderMarket();
      const client = createClient(currentConfig);
      let tools = await waitForStorage(loadCachedMcpTools(client.endpoint, { storage, now }), signal).catch(() => null);
      if (signal.aborted) return;
      // The alert tool's required fields can vary. Reuse its cached schema, or get it in the same
      // MCP session on explicit selection when a directory has not been fetched yet.
      if (!tools && tab === 'bond-alerts') {
        tools = await awaitWithTimeout(client.listTools({ signal, timeoutMs: 12000 }), { signal, timeoutMs: 18000 });
        if (signal.aborted) return;
        toolCount = filterAvailableFundTools(tools).length;
        await waitForStorage(saveCachedMcpTools(client.endpoint, tools, { storage, now }), signal).catch(() => {});
        if (signal.aborted) return;
      }
      const toolDef = filterAvailableFundTools(tools ?? []).find(tool => tool.name === entry.tool);
      if (tab === 'bond-alerts' && !toolDef) {
        feedState[tab] = { ...feedState[tab], unavailable: true, fetchedCycle: beijingMorningCycleKey(now()),
          error: '当前盈米连接暂不提供债基异动查询。' };
        return;
      }
      if (!toolDef && tools?.some(tool => tool?.name === entry.tool)) {
        throw new Error('盈米工具目录未将此速览标记为可用的只读查询。');
      }
      const args = sanitizeFundToolArgs(entry.tool, defaultArgsFromSchema(toolDef, now));
      const result = await awaitWithTimeout(client.callTool(entry.tool, args, { signal, timeoutMs: 18000 }), { signal, timeoutMs: 25000 });
      if (signal.aborted) return;
      const fetchedAt = now();
      const fetchedCycle = beijingMorningCycleKey(fetchedAt);
      if (result.isError) {
        feedState[tab] = { ...feedState[tab], error: friendlyFeedError(result.text), fetchedCycle };
      } else {
        const items = entry.parse(result);
        const empty = items.length === 0;
        feedState[tab] = { ...feedState[tab], items, error: empty ? entry.empty : '', fetchedCycle };
        await waitForStorage(saveDailyFundFeed({
          [tab]: items,
          cycleKey: fetchedCycle,
          meta: { [tab]: { cycleKey: fetchedCycle, fetchedAt, empty } },
        }, { storage, now }), signal).catch(() => {});
      }
      if (!signal.aborted) await recordMarketUsage(client, signal);
    } catch (error) {
      if (!signal.aborted) {
        feedState[tab] = { ...feedState[tab], error: friendlyFeedError((error as Error | null)?.message), fetchedCycle: beijingMorningCycleKey(now()) };
      }
    } finally {
      controller.abort();
      if (feedControllers.get(tab) === controller) {
        feedControllers.delete(tab);
        feedState[tab].loading = false;
        renderMarket();
      }
    }
  }

  function cancelMarketRequests() {
    if (tempController) autoFetchedDate = '';
    tempController?.abort();
    tempController = null;
    tempLoading = false;
    for (const [tab, controller] of feedControllers) {
      controller.abort();
      feedState[tab].loading = false;
    }
    feedControllers.clear();
  }

  function setConfig(next: FundModeConfig) {
    if (config?.endpoint !== next.endpoint || config.apiKey !== next.apiKey || config.authMode !== next.authMode) {
      cancelMarketRequests();
      if (config) desk?.sync(active, hasFundModeApiKey(next), basketItems, true);
      toolCount = null;
    }
    config = next;
  }

  async function refreshState({ autoSyncTemp = false, syncAccount = false } = {}) {
    const revision = ++stateRevision;
    try {
      let next = await waitForStorage(loadFundModeConfig(storage));
      if (disposed || revision !== stateRevision) return;
      if (syncAccount && active && !hasFundModeApiKey(next)) {
        next = await awaitWithTimeout(syncFundModeWithAccount({ storage, signal: lifetime.signal }), { signal: lifetime.signal, timeoutMs: 8000 });
        if (disposed || revision !== stateRevision) return;
      }
      setConfig(next);
      const [nextUsage, cachedTemp, cachedFeed, tools] = await waitForStorage(Promise.all([
        loadDailyFundUsage({ storage, now }),
        loadDailyMarketTemperature({ storage, now }),
        loadDailyFundFeed({ storage, now }),
        next.apiKey ? loadCachedMcpTools(next.endpoint, { storage, now }) : null,
      ]));
      if (disposed || revision !== stateRevision) return;
      usage = nextUsage;
      const availableTools = tools ? filterAvailableFundTools(tools) : null;
      toolCount = availableTools?.length ?? null;
      if (feedState['bond-alerts'].unavailable && availableTools?.some(tool => tool.name === FUND_BOND_ALERT_TOOL_NAME)) {
        feedState['bond-alerts'] = emptyFeedState();
      }
      if (cachedTemp?.hasData) {
        tempSnapshot = cachedTemp;
        tempError = '';
      }
      applyCachedFeed(cachedFeed);
      renderMarket();

      if (!autoSyncTemp || !active || !next.apiKey) return;
      if (!cachedTemp && autoFetchedDate !== usage.date) {
        autoFetchedDate = usage.date;
        void refreshTemperature();
      }
      if (feedTab !== 'bond-alerts' || !lastHasMessages || barPopover === 'overview') void loadFeed(feedTab);
    } catch {
      if (!disposed && revision === stateRevision) renderMarket();
    }
  }

  function setActive(nextActive: boolean, { hasMessages = lastHasMessages, silent = false, autoSyncMarket = true, persist = true }: ActivityOptions = {}) {
    if (disposed) return false;
    const normalized = Boolean(nextActive);
    if (active === normalized) {
      syncMenuAndComposer();
      renderBar();
      renderWelcome(hasMessages);
      return active;
    }
    active = normalized;
    if (!active) {
      barPopover = null;
      setSkill('');
      codeMenu?.close(false);
      cancelMarketRequests();
      stopBasketPulse();
    }
    syncMenuAndComposer();
    renderBar();
    renderWelcome(hasMessages);
    if (active) void refreshState({ autoSyncTemp: autoSyncMarket, syncAccount: autoSyncMarket });
    if (!silent) onModeChange?.(active, { persist });
    return active;
  }

  function closeBarPopover(restoreFocus = false) {
    if (!barPopover) return;
    const { trigger } = BAR_POPOVERS[barPopover];
    barPopover = null;
    renderBar();
    if (restoreFocus) fundBar?.querySelector<HTMLElement>(`[data-fund-action="${trigger}"]`)?.focus({ preventScroll: true });
  }

  function toggleBarPopover(next: BarPopover) {
    if (barPopover === next) { closeBarPopover(true); return; }
    codeMenu?.close(false);
    barPopover = next;
    if (next === 'basket') basketFeedback = '';
    renderBar();
    const first = next === 'basket' ? '[data-fund-action="close-basket"]'
      : `#fund-quick-popover [data-fund-feed-tab="${feedTab}"], #fund-quick-popover [data-fund-action="open-settings"]`;
    fundBar?.querySelector<HTMLElement>(first)?.focus({ preventScroll: true });
    if (next === 'overview') void loadFeed(feedTab);
  }

  function fillQuickDraft(scenario: FundQuickPrompt) {
    if (disposed) return;
    closeBarPopover();
    codeMenu?.close(false);
    onQuickPrompt?.(scenario);
  }

  function selectFeedTab(tab: FundFeedTab) {
    if (feedTab !== tab) {
      feedTab = tab;
      renderMarket();
    }
    void loadFeed(tab);
  }

  function handleFundCodeClick(event: MouseEvent) {
    const button = (event.target as Element | null)?.closest?.<HTMLButtonElement>('[data-fund-code-action]');
    const code = normalizeFundCode(button?.dataset.fundCode);
    if (!button || !code) return false;
    const { fundCodeAction: action, fundName: name } = button.dataset;
    if (action === 'inspect' || action === 'fees' || action === 'basket' || action === 'remove') {
      runFundCodeAction(action, code, name);
    }
    return true;
  }

  function onFeedTabKeyDown(event: KeyboardEvent) {
    if (!active || disposed || !['Home', 'End', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    const tab = (event.target as Element | null)?.closest?.<HTMLElement>('[data-fund-feed-tab]');
    if (!tab) return;
    const index = FEED_TABS.findIndex(item => item === tab.dataset.fundFeedTab);
    if (index === -1) return;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? FEED_TABS.length - 1
      : (index + (event.key === 'ArrowRight' ? 1 : -1) + FEED_TABS.length) % FEED_TABS.length;
    event.preventDefault();
    selectFeedTab(FEED_TABS[next]!);
    (event.currentTarget as HTMLElement | null)?.querySelector<HTMLElement>(`[data-fund-feed-tab="${feedTab}"]`)?.focus({ preventScroll: true });
  }

  function handleInteractiveClick(event: MouseEvent) {
    if (!active || disposed) return false;
    const tabBtn = (event.target as Element).closest?.<HTMLElement>('[data-fund-feed-tab]');
    if (tabBtn) {
      const nextTab = FEED_TABS.find(tab => tab === tabBtn.dataset.fundFeedTab);
      if (nextTab) selectFeedTab(nextTab);
      return true;
    }
    if (handleFundCodeClick(event)) return true;
    const topicBtn = (event.target as Element).closest?.<HTMLElement>('[data-fund-topic]');
    if (topicBtn) {
      const topic = topicBtn.dataset.fundTopic;
      fillQuickDraft({
        skillId: 'market-analysis',
        prompt: `请结合盈米财经资讯与基金数据，解读热点话题「${topic}」的核心驱动逻辑及其对相关行业板块基金的影响。`,
        autoSend: false,
      });
      return true;
    }
    const actionBtn = (event.target as Element).closest?.<HTMLElement>('[data-fund-action]');
    if (actionBtn) {
      const action = actionBtn.dataset.fundAction;
      if (action === 'exit') setActive(false);
      else if (action === 'open-settings') { closeBarPopover(); onOpenSettings?.(); }
      else if (action === 'toggle-popover') toggleBarPopover('overview');
      else if (action === 'toggle-basket') toggleBarPopover('basket');
      else if (action === 'find-funds' || action === 'model-funds') {
        closeBarPopover(true);
        openResearchDesk(action === 'find-funds' ? 'lookup' : 'model');
      }
      else if (action === 'close-basket' && barPopover === 'basket') closeBarPopover(true);
      else if (action === 'clear-basket' && barPopover === 'basket' && basketItems.length) queueBasketUpdate(basketStore.clear, true);
      else if (action === 'refresh-temp') void refreshTemperature({ force: true });
      else if (action === 'ask-temp') fillQuickDraft(MARKET_TEMP_PROMPT_SCENARIO);
      else if (action === 'load-feed') void loadFeed(feedTab, { force: false });
      else if (action === 'refresh-feed') void loadFeed(feedTab, { force: true });
      else if (action === 'ask-feed-ai') {
        const { skillId, prompt } = MARKET_FEEDS[feedTab];
        fillQuickDraft({ skillId, prompt, autoSend: false });
      }
      return true;
    }
    return false;
  }

  const onBarClick = (event: MouseEvent) => {
    if (handleInteractiveClick(event) || !active || disposed || barPopover !== 'basket') return;
    const run = (event.target as Element | null)?.closest?.<HTMLButtonElement>('[data-fund-basket-run]')?.dataset.fundBasketRun;
    const workflow = BASKET_WORKFLOWS.find(item => item.action === run);
    if (!workflow || basketItems.length < workflow.minimum) return;
    const codes = basketItems.map(item => item.code).join('、');
    fillQuickDraft({ id: workflow.id, skillId: workflow.skillId, prompt: `${workflow.prompt}\n基金代码：${codes}。`, autoSend: false });
    basketHintDismissed = true;
    renderSkillChip();
  };

  const onWelcomeClick = (event: MouseEvent) => {
    if (!active || disposed) return;
    if (handleInteractiveClick(event)) return;
    const scenarioBtn = (event.target as Element).closest?.<HTMLElement>('[data-fund-scenario]');
    if (!scenarioBtn) return;
    const scenario = FUND_WORKFLOW_ITEMS.find(item => item.id === scenarioBtn.dataset.fundScenario);
    if (scenario) fillQuickDraft(scenario);
  };

  const onPageHintClick = (event: MouseEvent) => {
    if (active && renderedPageCode && !pageHint?.hidden) handleFundCodeClick(event);
  };

  const onDocumentPointerDown = (event: PointerEvent) => {
    if (!barPopover || !fundBar) return;
    const inside = (event.target as Element | null)?.closest?.(`.fund-mode-bar-actions, #${BAR_POPOVERS[barPopover].panel}`);
    if (!inside || !fundBar.contains(inside)) closeBarPopover();
  };

  const onDocumentKeyDown = (event: KeyboardEvent) => {
    if (barPopover && event.key === 'Escape') {
      closeBarPopover(true);
    }
    hideHoverTip();
  };

  // Lightweight floating hover guide shared across workflow cards and menus.
  let tipEl: HTMLDivElement | null = null;
  let tipTarget: HTMLElement | null = null;
  let tipTimer: ReturnType<typeof setTimeout> | null = null;

  function ensureTipEl() {
    if (tipEl || !doc?.body) return tipEl;
    tipEl = doc.createElement('div');
    tipEl.className = 'fund-hover-tip';
    tipEl.setAttribute('role', 'tooltip');
    tipEl.hidden = true;
    doc.body.append(tipEl);
    return tipEl;
  }

  function hideHoverTip() {
    if (tipTimer !== null) {
      clearTimeout(tipTimer);
      tipTimer = null;
    }
    tipTarget = null;
    if (tipEl) tipEl.hidden = true;
  }

  function positionHoverTip(target: HTMLElement) {
    if (!tipEl || !target?.isConnected || tipEl.hidden) return;
    const win = doc?.defaultView;
    const vw = win?.innerWidth || 420;
    const vh = win?.innerHeight || 720;
    const rect = target.getBoundingClientRect();
    const tipRect = tipEl.getBoundingClientRect();
    const pad = 10;
    let left = rect.left + rect.width / 2 - tipRect.width / 2;
    left = Math.max(pad, Math.min(vw - tipRect.width - pad, left));
    let top = rect.top - tipRect.height - 8;
    if (top < pad) top = rect.bottom + 8;
    if (top + tipRect.height > vh - pad) top = Math.max(pad, vh - tipRect.height - pad);
    tipEl.style.left = `${Math.round(left)}px`;
    tipEl.style.top = `${Math.round(top)}px`;
  }

  function showHoverTip(target: HTMLElement) {
    const tip = target?.dataset?.fundTip || '';
    const example = target?.dataset?.fundExample || '';
    if (!tip && !example) { hideHoverTip(); return; }
    const el = ensureTipEl();
    if (!el) return;
    el.innerHTML = `
      ${tip ? `<p class="fund-hover-tip-text">${escapeHtml(tip)}</p>` : ''}
      ${example ? `<p class="fund-hover-tip-example"><span>示例</span>${escapeHtml(example)}</p>` : ''}
    `;
    el.hidden = false;
    positionHoverTip(target);
  }

  function resolveTipTarget(node: Element | null) {
    if (!node?.closest) return null;
    const direct = node.closest<HTMLElement>('[data-fund-tip]');
    if (direct) return direct;
    const wfBtn = node.closest<HTMLElement>('[data-fund-workflow]');
    if (wfBtn) {
      const id = wfBtn.dataset.fundWorkflow;
      const item = id === MARKET_TEMP_PROMPT_SCENARIO.id
        ? MARKET_TEMP_PROMPT_SCENARIO
        : FUND_WORKFLOW_ITEMS.find(entry => entry.id === id);
      if (item?.tip) {
        wfBtn.dataset.fundTip = item.tip;
        if (item.example) wfBtn.dataset.fundExample = item.example;
        return wfBtn;
      }
    }
    return null;
  }

  const onTipPointerOver = (event: PointerEvent) => {
    const target = resolveTipTarget(event.target as Element | null);
    if (!target) {
      if (tipTarget) hideHoverTip();
      return;
    }
    if (target === tipTarget) return;
    if (tipTimer !== null) clearTimeout(tipTimer);
    tipTarget = target;
    tipTimer = setTimeout(() => {
      tipTimer = null;
      if (!disposed && tipTarget === target && target.isConnected) {
        showHoverTip(target);
      }
    }, 180);
  };

  const onTipPointerOut = (event: PointerEvent) => {
    if (!tipTarget) return;
    const next = resolveTipTarget(event.relatedTarget as Element | null);
    if (next !== tipTarget) hideHoverTip();
  };

  const onTipScrollOrDown = () => hideHoverTip();

  const onStorageChange = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area !== 'local' || disposed) return;
    if (changes[FUND_COMPARE_BASKET_STORAGE_KEY]) refreshBasket();
    const marketKeys = [FUND_MODE_STORAGE_KEY, ACCOUNT_SESSION_KEY, FUND_TOOLS_CACHE_KEY, FUND_USAGE_STORAGE_KEY,
      FUND_REMOTE_QUOTA_STORAGE_KEY, FUND_MARKET_TEMP_STORAGE_KEY, FUND_DAILY_FEED_STORAGE_KEY];
    if (marketKeys.some(key => changes[key])) {
      void refreshState({ autoSyncTemp: active });
    }
  };

  const onSkillChipClick = (event: MouseEvent) => {
    const target = event.target as Element | null;
    if (target?.closest?.('[data-fund-clear-skill]')) {
      setSkill('');
    } else if (basketHintVisible() && target?.closest?.('[data-fund-insert-basket]')) {
      if (onInsertBasketCodes?.(basketItems.map(item => item.code)) === false) return;
      basketHintDismissed = true;
      renderSkillChip();
    } else if (basketHintVisible() && target?.closest?.('[data-fund-dismiss-basket-hint]')) {
      basketHintDismissed = true;
      renderSkillChip();
      fundSkillChip?.querySelector<HTMLElement>('[data-fund-clear-skill]')?.focus({ preventScroll: true });
    }
  };

  fundBar?.addEventListener('click', onBarClick);
  fundWelcome?.addEventListener('click', onWelcomeClick);
  fundBar?.addEventListener('keydown', onFeedTabKeyDown);
  fundWelcome?.addEventListener('keydown', onFeedTabKeyDown);
  pageHint?.addEventListener('click', onPageHintClick);
  fundSkillChip?.addEventListener('click', onSkillChipClick);
  doc?.addEventListener?.('pointerdown', onDocumentPointerDown);
  doc?.addEventListener?.('pointerdown', onTipScrollOrDown, { capture: true });
  doc?.addEventListener?.('pointerover', onTipPointerOver);
  doc?.addEventListener?.('pointerout', onTipPointerOut);
  doc?.addEventListener?.('scroll', onTipScrollOrDown, { capture: true, passive: true });
  doc?.addEventListener?.('keydown', onDocumentKeyDown);
  globalThis.chrome?.storage?.onChanged?.addListener?.(onStorageChange);

  syncMenuAndComposer();
  refreshBasket();
  void refreshState();

  return Object.freeze({
    isActive: () => active,
    hasApiKey: () => hasFundModeApiKey(config),
    getConfig: () => config,
    getSkillId: () => activeSkillId,
    getWorkflowId: () => activeWorkflowId,
    setSkill,
    fillQuickDraft,
    setActive,
    syncPageHint,
    openFundCodeMenu,
    toggle: (options?: ActivityOptions) => setActive(!active, options),
    syncView({ hasMessages = false } = {}) {
      if (disposed) return;
      syncMenuAndComposer();
      renderBar();
      renderWelcome(hasMessages);
    },
    async ensureConfigured(submissionSignal?: AbortSignal) {
      if (disposed) return false;
      const revision = stateRevision;
      const signal = submissionSignal ? AbortSignal.any([submissionSignal, lifetime.signal]) : lifetime.signal;
      signal.throwIfAborted();
      try {
        const next = await awaitWithTimeout(syncFundModeWithAccount({ storage, signal }), { signal, timeoutMs: 8000 });
        signal.throwIfAborted();
        if (disposed) return false;
        if (revision === stateRevision) {
          setConfig(next);
          renderMarket();
        }
        return hasFundModeApiKey(next);
      } catch {
        submissionSignal?.throwIfAborted();
        return !disposed && hasFundModeApiKey(config);
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      lifetime.abort();
      barPopover = null;
      stopBasketPulse();
      codeMenu?.close(false);
      fundCarousel?.dispose();
      fundCarousel = null;
      desk?.dispose();
      cancelMarketRequests();
      if (basket) basket.hidden = true;
      if (pageHint) pageHint.hidden = true;
      fundBar?.removeEventListener('click', onBarClick);
      fundWelcome?.removeEventListener('click', onWelcomeClick);
      fundBar?.removeEventListener('keydown', onFeedTabKeyDown);
      fundWelcome?.removeEventListener('keydown', onFeedTabKeyDown);
      pageHint?.removeEventListener('click', onPageHintClick);
      fundSkillChip?.removeEventListener('click', onSkillChipClick);
      doc?.removeEventListener?.('pointerdown', onDocumentPointerDown);
      doc?.removeEventListener?.('pointerdown', onTipScrollOrDown, { capture: true });
      doc?.removeEventListener?.('pointerover', onTipPointerOver);
      doc?.removeEventListener?.('pointerout', onTipPointerOut);
      doc?.removeEventListener?.('scroll', onTipScrollOrDown, { capture: true });
      doc?.removeEventListener?.('keydown', onDocumentKeyDown);
      hideHoverTip();
      tipEl?.remove();
      tipEl = null;
      globalThis.chrome?.storage?.onChanged?.removeListener?.(onStorageChange);
    },
  });
}
