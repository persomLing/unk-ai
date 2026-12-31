import type { FundMcpTool } from './fund-mode-config.ts';
import { CHART_TYPES } from '../charts/chart-spec.ts';
import { FUND_DATASET_METRICS, MAX_FUND_DATASET_BINDINGS } from './fund-dataset-store.ts';
import { FUND_FEE_COMPARE_TOOL_NAME, FUND_METRICS_MATH_TOOL_NAME, PORTFOLIO_MATH_TOOL_NAME } from './fund-skills.ts';

export type FundToolSchema = {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
};

export const LOCAL_RENDER_ECHART_TOOL = 'RenderEchart';

const BLOCKED_FUND_TOOLS = new Set(['renderhtmltopdf']);

/**
 * Remote static PDF rendering tools return non-interactive external files
 * that bypass UNK AI's local renderer.
 */
export function isBlockedFundTool(name: unknown) {
  return BLOCKED_FUND_TOOLS.has(String(name || '').trim().toLowerCase());
}

/**
 * `RenderEchart` is intercepted locally (zero remote quota) and converted
 * into UNK AI's theme-aware interactive ECharts card.
 */
export function isLocalOverrideFundTool(name: unknown) {
  return String(name || '').trim().toLowerCase() === LOCAL_RENDER_ECHART_TOOL.toLowerCase();
}

export const DISCOVER_TOOLS_NAME = 'discover_fund_tools';
export const MAX_TOOL_RESULT_CHARS = 48000;

export const LOCAL_FUND_TOOL_NAMES = [
  DISCOVER_TOOLS_NAME,
  PORTFOLIO_MATH_TOOL_NAME,
  FUND_METRICS_MATH_TOOL_NAME,
  FUND_FEE_COMPARE_TOOL_NAME,
  LOCAL_RENDER_ECHART_TOOL,
] as const;
const RESERVED_TOOL_NAMES = new Set(LOCAL_FUND_TOOL_NAMES.map(name => name.toLowerCase()));

export function isLocalFundTool(name: string) {
  return isLocalOverrideFundTool(name) || LOCAL_FUND_TOOL_NAMES.some(localName => localName === name);
}

const SHORT_TTL_MS = 10 * 60 * 1000;
const MEDIUM_TTL_MS = 30 * 60 * 1000;

/** High-frequency core tools exposed by default in Fund Mode. */
export const CORE_FUND_TOOL_NAMES = Object.freeze([
  'GuessFundCode',
  'SearchFunds',
  'BatchGetFundsDetail',
  'BatchGetFundNavHistory',
  'GetBatchFundPerformance',
  'AnalyzeFundRisk',
  'fund-recovery-ability',
  'getStockAllocationAndMetricsByFundCode',
  'getFundIndustryAllocation',
  'getFundBrinsonIndicator',
  'getBondIndicator',
  'GetFundDiagnosis',
  'DiagnoseFundPortfolio',
  'GetFundsCorrelation',
  'GetFundsBackTest',
  'GetAssetAllocation',
  'GetLatestQuotations',
  'SearchFinancialNews',
  'BatchGetFundTradeLimit',
  'BatchGetFundTradeRules',
]);

/** Layer 2: Categorized long-tail tools unlocked on demand via `discover_fund_tools`. */
export const FUND_TOOL_CATEGORIES = Object.freeze({
  bond_deep: {
    label: '债基专项分析',
    description: '债基净值异动告警、跳水次数、券种风格筛选、信用评级分布与 Campisi 归因',
    tools: [
      'getBondFundWithAlertRecord',
      'filterBondFundByBondType',
      'filterBondFundByCreditRating',
      'getFundDiveCount',
      'getBondAllocationByFundCode',
      'getBondFundCreditRatingLevel',
      'getFundCampisiIndicator',
    ],
  },
  style_attribution: {
    label: '深度风格、择时与分红',
    description: '换手率筛选、行业偏好与集中度、权益仓位/板块偏好、QDII 地区配置、择时能力、行业收益拆解、业绩基准、分红与拆分记录',
    tools: [
      'filterStockFundByStockTurnover',
      'getFundBenchmarkInfo',
      'getFundIndustryPreference',
      'getFundIndustryConcentration',
      'getFundTurnoverRate',
      'fund-equity-position',
      'fund-sector-preference',
      'getQdFundAreaAllocation',
      'getFundIndustryReturns',
      'getMarketTimingIndicator',
      'BatchGetFundsDividendRecord',
      'BatchGetFundsSplitHistory',
    ],
  },
  advisor_strategy: {
    label: '投顾策略研究',
    description: '投顾策略搜索、详情、重仓基金反查、持仓明细、交易成分、大类资产分布、业绩基准、历史净值、调仓记录与投顾费率模式',
    tools: [
      'StrategySearchByKeyword',
      'GetStrategyDetails',
      'GetFundRelatedStrategies',
      'BatchGetStrategyRiskInfo',
      'GetPortfolioNavHistoryV2',
      'GetPortfolioNavHistory',
      'BatchGetStrategiesComposition',
      'BatchGetPoTradeComposition',
      'GetStrategyAssetClassAnalysis',
      'GetStrategyBenchmark',
      'GetStrategyAdjustments',
      'GetAdvisorChargeFeeModel',
      'GetPomodelTradeRule',
    ],
  },
  private_fund: {
    label: '代销私募研究',
    description: '仅限盈米代销范围。产品消歧、策略分类、搜索、产品概览、管理人档案与区间业绩',
    tools: [
      'GetPrivateFundResolve', 'GetPrivateFundSearch', 'GetPrivateFundStrategyTree',
      'GetPrivateFundOverview', 'GetPrivateFundManagerProfile', 'GetPrivateFundMetrics',
    ],
  },
  wealth_planning: {
    label: '家庭财务与组合规划',
    description: '家庭收支/资产负债/财务指标/家庭结构/现金流预测、资产大类分布、投后风险分析、蒙特卡洛收益测算、资产配置与复合基金方案',
    tools: [
      'AnalyzeIncomeExpense',
      'AnalyzeFinancialIndicators',
      'AnalyzeAssetLiability',
      'AnalyzeFamilyMembers',
      'AnalyzeCashFlow',
      'GetFundAssetClassAnalysis',
      'AnalyzePortfolioRisk',
      'MonteCarloSimulate',
      'GetAssetAllocationPlan',
      'GetCompositeModel',
      'AnalyzeInvestmentPerformance',
      'GetTxnDayRange',
    ],
  },
  market_content: {
    label: '市场热点与投顾观点',
    description: '热门基金、热点财经话题榜单、实时资讯 AI 解读、基金经理观点与投顾研报内容',
    tools: [
      'GetPopularFund',
      'SearchHotTopic',
      'searchRealtimeAiAnalysis',
      'SearchManagerViewpoint',
      'searchInvestAdvisorContent',
    ],
  },
  render_utils: {
    label: '服务器时间工具',
    description: '获取服务器当前时间',
    tools: [
      'GetCurrentTime',
    ],
  },
  other: {
    label: '其他只读查询',
    description: '工具目录中明确标注为只读且未归入上述分类的新工具',
    tools: [],
  },
});

const KNOWN_READ_ONLY_TOOLS = new Set([
  ...CORE_FUND_TOOL_NAMES,
  ...Object.values(FUND_TOOL_CATEGORIES).flatMap(category => category.tools),
]);
const MUTATING_TOOL_WORD = /\b(?:create|update|delete|write|mutate|insert|add|edit|modify|remove|clear|set|patch|replace|save|persist|submit|cancel|confirm|approve|revoke|execute|send|upload|transfer|place)\b/;
const MUTATING_COMPACT_NAME = /^(?:create|update|delete|write|modify|submit|cancel|place|execute|buy|sell|trade|redeem|subscribe)(?:fund|portfolio|account|watchlist|record|position|trade|order|subscription|transaction)/;
const TRANSACTION_WORD = /\b(?:trade|buy|sell|purchase|redeem|subscribe|follow|unsubscribe|unfollow)\b/;
const READ_TOOL_PREFIX = /^(?:batch )?(?:get|list|query|search|read|lookup|filter|view|analyze|calculate|check|fetch|describe)\b/;
const MUTATING_DESCRIPTION = new RegExp(String.raw`\b(?:` + [
  String.raw`(?:creat|updat|delet|mutat|writ|remov|sav|plac|execut|purchas|subscrib|chang)(?:e|es|ing)`,
  String.raw`(?:add|edit|send|clear|confirm|upload|buy|sell|redeem)(?:s|ing)?`,
  String.raw`modif(?:y|ies|ying)|(?:set|submit)(?:s|ting)?|cancel(?:s|l?ing)?|transfer(?:s|ring)?`,
].join('|') + String.raw`)(?:\s+[\w'-]+){0,4}\s+(?:orders?|trades?|transactions?|subscriptions?|funds?|shares?|portfolios?|positions?|holdings?|accounts?|records?|watchlists?|preferences?|baskets?|data|settings)\b`, 'gi');
const MUTATING_DESCRIPTION_ZH = /(?:(?:交易|自动|直接|代为|实际|用于)下单|(?:提交|执行|撤销|取消|确认|发起|创建)(?:\s|买入|卖出|申购|赎回|基金|投资|交易)*(?:下单|订单|交易|申购|赎回)|(?:买入|卖出|申购|认购|赎回|交易|购买)(?:该|指定|选定|所选|这只)*(?:基金|份额)|(?:创建|新增|添加|更新|修改|删除|移除|保存|清空|调整)(?:用户|的|指定|所选|基金|持仓|自选|观察)*(?:组合|持仓|账户|自选|记录|数据|设置|列表|篮子)|加入自选|移出自选)/g;

function hasMutatingToolName(name: string) {
  const words = name.replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase();
  return MUTATING_COMPACT_NAME.test(name.toLowerCase()) || MUTATING_TOOL_WORD.test(words) || TRANSACTION_WORD.test(words)
    && (!READ_TOOL_PREFIX.test(words) || TRANSACTION_WORD.test(words.split(/\b(?:and|then|with)\b/).slice(1).join(' ')));
}

function hasMutatingDescription(description: string) {
  const clauses = description.split(/[.!?;。！？；\n]|\b(?:but|however|then)\b|(?:然后|随后|并且|同时)/i);
  return clauses.some(clause => {
    for (const match of clause.matchAll(MUTATING_DESCRIPTION)) {
      const before = clause.slice(0, match.index).split(/\b(?:and|also)\b/i).at(-1) ?? '';
      if (!/\b(?:does not|doesn't|do not|don't|will not|won't|cannot|can't|without|never|no ability to|how to)\b/i.test(before)
        && !/\b(?:get|list|query|review|read(?![- ]only)|check|display|describe|retrieve|return|search)(?:s|ing)?\b/i.test(before)) return true;
    }
    for (const match of clause.matchAll(MUTATING_DESCRIPTION_ZH)) {
      const before = clause.slice(0, match.index);
      if (!/(?:不|未|禁止|无法)(?:会|能|可|支持|允许|执行)?[^，,、并]*$/.test(before)
        && !/(?:查询|查看|读取|获取|统计|分析|返回|规则|说明)[^，,、并]*$/.test(before)) return true;
    }
    return false;
  });
}

// Read-only is insufficient here. The Yingmi user-data group includes a report
// endpoint without the GetUser prefix. Check identifiers in nested inputs too.
const PERSONAL_TOOL = /user|account|customer|watchlist|followproduct|assetanalysisreports?|(?:get|list|query|read|fetch)my|personal(?:asset|portfolio|profit|holding)/i;
const PERSONAL_DESCRIPTION = /(?:用户|本人|我的|个人|登录者)(?:的|在且慢的)?(?:账户|账号|持仓|资产树|收益日历|关注产品|关注列表|自选|资产曲线)|(?:账户|账号)(?:诊断|收益|资产|持仓|回撤)|\b(?:my|user(?:'s)?|personal|customer)\s+(?:account|holdings?|assets?|watchlist|portfolio|positions?|balances?)\b/i;
const PERSONAL_FIELD = /^(?:(?:user|account|client|customer|investor|member|owner|tradeaccount|fundaccount|subaccount|qiemanuser)(?:id|ids|number|no|code|key|token)?|uid|openid|mobilephone|idcard|accesstoken|usemyholdings)$/i;

export function hasPersonalFundInput(value: unknown, depth = 0): boolean {
  if (!value || typeof value !== 'object') return false;
  if (depth > 24) return true;
  return Object.entries(value).some(([key, item]) =>
    PERSONAL_FIELD.test(key.replace(/[_-]/g, '')) || hasPersonalFundInput(item, depth + 1));
}

export function isPersonalFundTool(name: string) {
  return PERSONAL_TOOL.test(name.replace(/[_-]/g, ''));
}

/** The catalog and every activation path use the same checked read-only boundary. */
export function filterAvailableFundTools(tools: readonly FundMcpTool[] = []) {
  const available = new Map<string, FundMcpTool>();
  const denied = new Set<string>();
  for (const tool of tools) {
    const name = tool?.name;
    if (typeof name !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(name)) continue;
    const annotations = tool.annotations;
    const safe = !isBlockedFundTool(name) && !RESERVED_TOOL_NAMES.has(name.toLowerCase())
      && annotations?.readOnlyHint !== false && annotations?.destructiveHint !== true
      && (KNOWN_READ_ONLY_TOOLS.has(name) || annotations?.readOnlyHint === true)
      && !isPersonalFundTool(name) && !hasPersonalFundInput(tool.inputSchema)
      && !PERSONAL_DESCRIPTION.test(`${tool.title ?? ''} ${tool.description ?? ''}`)
      && !hasMutatingToolName(name) && !hasMutatingDescription(String(tool.description || ''));
    if (safe) {
      if (!available.has(name)) available.set(name, tool);
    } else {
      denied.add(name);
    }
  }
  return [...available.values()].filter(tool => !denied.has(tool.name));
}

const TOOL_LABELS = Object.freeze({
  [DISCOVER_TOOLS_NAME]: '加载专项基金分析工具',
  calculate_portfolio_math: '计算组合权重与 HHI 集中度',
  analyze_fund_metrics: '计算多基统计分位与异常偏离带',
  [FUND_FEE_COMPARE_TOOL_NAME]: '测算 A/C 类费率与持有成本',
  GuessFundCode: '匹配基金代码',
  SearchFunds: '搜索筛选基金',
  GetPopularFund: '获取热门关注基金',
  getBondFundWithAlertRecord: '查询债基净值异动',
  filterStockFundByStockTurnover: '按换手率筛选基金',
  filterBondFundByBondType: '按券种风格筛选债基',
  filterBondFundByCreditRating: '按信用评级筛选债基',
  BatchGetFundsDetail: '获取基金详细信息',
  getFundBenchmarkInfo: '查询业绩比较基准',
  BatchGetFundNavHistory: '查询历史净值走势',
  GetBatchFundPerformance: '对比阶段业绩表现',
  AnalyzeFundRisk: '分析基金风险指标',
  getFundDiveCount: '查询债基跳水异动次数',
  'fund-recovery-ability': '评估回撤修复能力',
  getBondIndicator: '分析债基久期与杠杆',
  getFundIndustryAllocation: '查询行业配置比例',
  getFundIndustryPreference: '分析长期行业偏好',
  getFundIndustryConcentration: '计算行业持仓集中度',
  getStockAllocationAndMetricsByFundCode: '穿透持仓估值与盈利指标',
  getFundTurnoverRate: '查询持仓换手率',
  'fund-equity-position': '分析权益仓位偏好',
  'fund-sector-preference': '分析板块配置偏好',
  getBondAllocationByFundCode: '解析债基券种配置',
  getBondFundCreditRatingLevel: '拆解债基信用评级',
  getQdFundAreaAllocation: '解析 QDII 地区配置',
  getFundBrinsonIndicator: '执行 Brinson 业绩归因',
  getFundCampisiIndicator: '执行 Campisi 债基归因',
  getFundIndustryReturns: '拆解行业收益贡献',
  getMarketTimingIndicator: '评估权益择时能力',
  BatchGetFundsDividendRecord: '查询历史分红记录',
  BatchGetFundsSplitHistory: '查询历史拆分记录',
  GetFundDiagnosis: '生成基金综合诊断',
  BatchGetStrategyRiskInfo: '查询策略风险画像',
  GetPortfolioNavHistory: '查询组合历史净值',
  GetPortfolioNavHistoryV2: '查询投顾策略区间净值',
  GetPrivateFundResolve: '识别代销私募产品',
  GetPrivateFundSearch: '筛选代销私募产品',
  GetPrivateFundStrategyTree: '核对私募策略分类',
  GetPrivateFundOverview: '查询代销私募概览',
  GetPrivateFundManagerProfile: '核验私募管理人档案',
  GetPrivateFundMetrics: '查询私募区间业绩',
  GetFundRelatedStrategies: '反查重仓投顾策略',
  StrategySearchByKeyword: '搜索投顾策略',
  GetStrategyDetails: '查询投顾策略详情',
  BatchGetStrategiesComposition: '查询策略底层持仓',
  BatchGetPoTradeComposition: '查询策略交易成分',
  GetStrategyAssetClassAnalysis: '穿透策略大类资产',
  GetStrategyBenchmark: '查询策略业绩基准',
  GetStrategyAdjustments: '查询策略调仓记录',
  AnalyzeIncomeExpense: '分析家庭收支结构',
  AnalyzeFinancialIndicators: '计算财务健康指标',
  AnalyzeAssetLiability: '分析资产负债状况',
  AnalyzeFamilyMembers: '识别家庭生命周期',
  AnalyzeCashFlow: '预测跨期现金流',
  GetAssetAllocation: '穿透组合大类资产配置',
  GetFundAssetClassAnalysis: '分析基金资产大类分布',
  DiagnoseFundPortfolio: '执行持仓组合综合诊断',
  GetFundsCorrelation: '计算基金持仓相关性',
  AnalyzePortfolioRisk: '测算组合投后风险',
  GetFundsBackTest: '执行组合历史回测',
  MonteCarloSimulate: '运行蒙特卡洛收益测算',
  GetAssetAllocationPlan: '生成资产配置方案',
  GetCompositeModel: '获取复合基金方案',
  AnalyzeInvestmentPerformance: '评估投资方案可行性',
  GetLatestQuotations: '获取今日市场温度计',
  SearchFinancialNews: '检索财经资讯',
  SearchHotTopic: '查询热点财经话题',
  searchRealtimeAiAnalysis: '检索实时资讯 AI 解读',
  SearchManagerViewpoint: '检索基金经理观点',
  searchInvestAdvisorContent: '检索投顾研报观点',
  BatchGetFundTradeLimit: '查询基金申赎限额',
  BatchGetFundTradeRules: '查询申赎费率与确认规则',
  GetTxnDayRange: '查询有效交易日',
  GetAdvisorChargeFeeModel: '查询投顾费率模式',
  GetPomodelTradeRule: '查询组合交易规则',
  GetCurrentTime: '获取服务器当前时间',
  RenderHtmlToPdf: '渲染 PDF 报告',
  RenderEchart: '渲染 ECharts 图表',
});

const NO_CACHE_TOOLS = new Set(['GetCurrentTime', 'RenderHtmlToPdf', 'RenderEchart']);
const SHORT_CACHE_TOOLS = new Set([
  'GetLatestQuotations',
  'SearchFinancialNews',
  'SearchHotTopic',
  'searchRealtimeAiAnalysis',
  'GetPopularFund',
  'getBondFundWithAlertRecord',
]);

export function fundToolLabel(name: string) {
  return (TOOL_LABELS as Readonly<Record<string, string>>)[name] || `查询 ${name}`;
}

export function fundToolCacheTtl(name: string) {
  if (NO_CACHE_TOOLS.has(name)) return 0;
  if (SHORT_CACHE_TOOLS.has(name)) return SHORT_TTL_MS;
  return MEDIUM_TTL_MS;
}

export function discoverToolsSchema(): FundToolSchema {
  const categoryList = Object.entries(FUND_TOOL_CATEGORIES)
    .map(([key, meta]) => `${key}（${meta.label}：${meta.description}）`)
    .join('；');
  return {
    type: 'function',
    function: {
      name: DISCOVER_TOOLS_NAME,
      description: `按需加载更多盈米专项基金分析工具（不消耗远程配额）。当默认核心工具不足时调用，可一次传多个分类或传 "all" 解锁全部工具。可选分类：${categoryList}`,
      parameters: {
        type: 'object',
        properties: {
          categories: {
            type: 'array',
            items: {
              type: 'string',
              enum: [...Object.keys(FUND_TOOL_CATEGORIES), 'all'],
            },
            description: '要启用的工具分类列表（支持多个分类，或传 ["all"] 一次解锁全部工具）。',
          },
        },
        required: ['categories'],
        additionalProperties: false,
      },
    },
  };
}

export function renderEchartLocalToolSchema(): FundToolSchema {
  const bindings = {
    type: 'array',
    minItems: 1,
    maxItems: MAX_FUND_DATASET_BINDINGS,
    items: {
      type: 'object',
      properties: {
        datasetId: { type: 'string', description: '本轮盈米工具返回的数据集编号，如 ds_1' },
        label: { type: 'string', description: '图例显示名称，可省略' },
        metric: { type: 'string', enum: [...FUND_DATASET_METRICS] },
      },
      required: ['datasetId', 'metric'],
      additionalProperties: false,
    },
  };
  return {
    type: 'function',
    function: {
      name: LOCAL_RENDER_ECHART_TOOL,
      description: '本地零额度渲染 ECharts。全年或多年走势图传 datasets，同一 datasetId 可同时绑 cumulative_return 与 drawdown，自动分左右轴，保留全量交易日和缺值，无需抽点。也接受标准 ECharts option 或简明字段。请将 placeholder 单独放在正文一行。',
      parameters: {
        type: 'object',
        properties: {
          option: {
            description: '标准 ECharts option 对象或 JSON 字符串（如 {title, xAxis, yAxis, series}）',
          },
          datasets: bindings,
          bindings: { ...bindings, description: 'datasets 的等价参数，仅传一个' },
          type: {
            type: 'string',
            description: `简明图型为 ${CHART_TYPES.join(' / ')}`,
          },
          title: {
            type: 'string',
            description: '图表标题',
          },
          subtitle: { type: 'string', description: '图表副标题，可补充指标口径' },
        },
        additionalProperties: true,
      },
    },
  };
}

/** Convert an MCP tool descriptor into an OpenAI-compatible function tool schema. */
export function toOpenAiToolSchema(mcpTool: FundMcpTool): FundToolSchema {
  const rawParams = mcpTool?.inputSchema && typeof mcpTool.inputSchema === 'object'
    ? structuredClone(mcpTool.inputSchema)
    : { type: 'object', properties: {} };
  if (!rawParams.type) rawParams.type = 'object';
  if (rawParams.type === 'object' && !rawParams.properties) rawParams.properties = {};
  return {
    type: 'function',
    function: {
      name: String(mcpTool.name),
      description: String(mcpTool.description || fundToolLabel(mcpTool.name)).slice(0, 600),
      parameters: rawParams,
    },
  };
}

/** Select checked core tools. New tools are discovered on demand. */
export function selectCoreMcpTools(allTools: readonly FundMcpTool[] = []) {
  const safeTools = filterAvailableFundTools(allTools);
  const byName = new Map(safeTools.map(tool => [tool.name, tool]));
  const selected: FundMcpTool[] = [];
  for (const name of CORE_FUND_TOOL_NAMES) {
    if (byName.has(name)) selected.push(byName.get(name)!);
  }
  if (!selected.length) {
    return safeTools.filter(tool => KNOWN_READ_ONLY_TOOLS.has(tool.name)).slice(0, 20);
  }
  return selected;
}

export function selectCategoryMcpTools(allTools: readonly FundMcpTool[] = [], categories: unknown = []) {
  const safeTools = filterAvailableFundTools(allTools);
  const byName = new Map(safeTools.map(tool => [tool.name, tool]));
  const normalized = Array.isArray(categories)
    ? categories.map(raw => String(raw || '').trim()).filter(Boolean)
    : [];
  if (normalized.includes('all')) {
    return safeTools;
  }
  const activated: FundMcpTool[] = [];
  const seen = new Set();
  for (const rawCategory of normalized) {
    if (!Object.hasOwn(FUND_TOOL_CATEGORIES, rawCategory)) continue;
    const names = rawCategory === 'other'
      ? safeTools.filter(tool => !KNOWN_READ_ONLY_TOOLS.has(tool.name)).map(tool => tool.name)
      : FUND_TOOL_CATEGORIES[rawCategory as keyof typeof FUND_TOOL_CATEGORIES].tools;
    for (const name of names) {
      if (byName.has(name) && !seen.has(name)) {
        seen.add(name);
        activated.push(byName.get(name)!);
      }
    }
  }
  return activated;
}

/** Safely trim an oversized MCP tool payload to fit within a character budget. */
export function trimToolPayload(payload: unknown, maxChars = MAX_TOOL_RESULT_CHARS) {
  const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload) ?? '';
  if (serialized.length <= maxChars) {
    return { data: payload, truncated: false };
  }
  if (typeof payload === 'string') {
    return {
      data: `${payload.slice(0, maxChars)}\n…[数据过长已截断，原文共 ${serialized.length} 字符]`,
      truncated: true,
    };
  }
  const cloned = structuredClone(payload);
  const shrink = (node: unknown, depth = 0) => {
    if (depth > 6 || !node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      if (node.length > 60) node.length = 60;
      for (const item of node) shrink(item, depth + 1);
      return;
    }
    for (const key of Object.keys(node)) {
      const value = (node as Record<string, unknown>)[key];
      if (typeof value === 'string' && value.length > 1200) {
        (node as Record<string, unknown>)[key] = `${value.slice(0, 1200)}…`;
      } else if (value && typeof value === 'object') {
        shrink(value, depth + 1);
      }
    }
  };
  shrink(cloned);
  const compact = JSON.stringify(cloned);
  if (compact.length <= maxChars) {
    return { data: cloned, truncated: true };
  }
  return {
    data: `${compact.slice(0, maxChars)}…[结构化结果已按预算截断]`,
    truncated: true,
  };
}

const CHART_KEY_RE = /(echart|chart|radar|graph|image).*url$|^echartUrl$/i;
const IMAGE_URL_RE = /^https:\/\/[^\s"'<>]+(?:\.(?:png|jpe?g|webp|svg)(?:\?[^\s"'<>]*)?|(?:echart|chart|render)[^\s"'<>]*)/i;

/** Extract verified HTTPS chart image URLs returned by Yingmi MCP tools. */
export function extractSafeChartUrls(payload: unknown, label = '研报图表') {
  const urls: { url: string; label: string }[] = [];
  const seen = new Set();
  const pushUrl = (raw: unknown) => {
    if (typeof raw !== 'string') return;
    const trimmed = raw.trim();
    if (!trimmed.startsWith('https://') || seen.has(trimmed)) return;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'https:') return;
      seen.add(trimmed);
      urls.push({ url: parsed.toString(), label });
    } catch {
      // Ignore malformed URLs.
    }
  };

  const walk = (node: unknown, depth = 0) => {
    if (depth > 6 || !node || urls.length >= 4) return;
    if (typeof node === 'string') {
      const match = node.match(IMAGE_URL_RE);
      if (match) pushUrl(match[0]);
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }
    if (typeof node === 'object') {
      for (const [key, value] of Object.entries(node)) {
        if (typeof value === 'string' && CHART_KEY_RE.test(key)) {
          pushUrl(value);
        } else if (value && typeof value === 'object') {
          walk(value, depth + 1);
        }
      }
    }
  };

  walk(payload);
  return urls;
}
