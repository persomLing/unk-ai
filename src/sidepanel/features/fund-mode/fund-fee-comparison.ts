import type { CategorySpec } from '../charts/chart-spec.ts';
import type { FundToolSchema } from './fund-tool-registry.ts';

export const FUND_FEE_COMPARE_TOOL_NAME = 'compute_fund_fee_comparison';

const DAY_COUNT_BASIS = 365;
const DEFAULT_HOLDING_DAYS = 1095;
const MAX_HOLDING_DAYS = 2500;
const KEY_HOLDING_DAYS = new Set([7, 30, 90, 180, 365, 730, 1095]);
const MAX_REDEMPTION_TIERS = 32;
const SHORT_HOLD_MAX_DAYS = 7;
const SHORT_HOLD_RATE_PCT = 1.5;

type RedemptionTier = { maxDays: number; ratePct: number };
type InvalidInput = { ok: false; error: string };
type ShareClass = 'A' | 'C';
type FeePoint = {
  days: number;
  aCostPct: number;
  cCostPct: number;
  aRedemptionRatePct: number;
  cRedemptionRatePct: number;
  differencePctPoints: number;
  cheaper: ShareClass | 'equal';
};
type FeeChangeInterval = { fromDay: number; toDay: number; cheaperFrom: ShareClass; cheaperTo: ShareClass };
type BreakEven = { kind: 'equal-days'; fromDay: number; toDay: number }
  | (FeeChangeInterval & (
    { kind: 'continuous-crossing'; theoreticalEqualDay: number }
    | { kind: 'tier-boundary' }
  ));
type FeeChartInput = Pick<CategorySpec, 'title' | 'subtitle' | 'source' | 'unit' | 'yLabel' | 'labels' | 'series'>
  & { type: 'line' };

function defaultRedemptionTiers(): RedemptionTier[] {
  return [{ maxDays: SHORT_HOLD_MAX_DAYS, ratePct: SHORT_HOLD_RATE_PCT }];
}

function redemptionTiersSchema() {
  return {
    type: 'array',
    maxItems: MAX_REDEMPTION_TIERS,
    default: defaultRedemptionTiers(),
    description: '按 maxDays 递增，取首个满足持有自然日数 < maxDays 的档位。最后一档之后按 0% 计算；若仍收费，请提供覆盖评估期的末档。省略时不足 7 天为 1.5%，从第 7 天起为 0%。空数组表示全程免赎回费。',
    items: {
      type: 'object',
      properties: {
        maxDays: { type: 'integer', minimum: 2, maximum: Number.MAX_SAFE_INTEGER, description: '档位的自然日数上界，不含当天，且各档上界不同。' },
        ratePct: { type: 'number', minimum: 0, maximum: 100, description: '按赎回金额计费的百分数，例如 1.5 表示 1.5%。' },
      },
      required: ['maxDays', 'ratePct'],
      additionalProperties: false,
    },
  };
}

export function fundFeeCompareToolSchema(): FundToolSchema {
  return {
    type: 'function',
    function: {
      name: FUND_FEE_COMPARE_TOOL_NAME,
      description: '在相同申购本金和费前净值不变的假设下，同步计算 A/C 类份额的综合成本、等成本日、换档区间和逐日折线图。纯本地测算，无网络、存储写入或盈米额度消耗，可按相同入参重复计算。费率用百分数，例如 0.4 表示 0.4%。',
      parameters: {
        type: 'object',
        properties: {
          aPurchaseRatePct: { type: 'number', minimum: 0, maximum: 100, description: 'A 类原申购费率（百分数）。已知折后费率时可直接传入并省略折扣。' },
          aPurchaseDiscount: { type: 'number', minimum: 0, maximum: 1, default: 1, description: '实际缴费比例，1 为原价，0.1 为一折，0 为免申购费。' },
          cAnnualServiceRatePct: { type: 'number', minimum: 0, maximum: 100, description: 'C 类年化销售服务费率（百分数），用固定 365 天折算逐日扣费。' },
          aRedemptionTiers: redemptionTiersSchema(),
          cRedemptionTiers: redemptionTiersSchema(),
          maxHoldingDays: { type: 'integer', minimum: 2, maximum: MAX_HOLDING_DAYS, default: DEFAULT_HOLDING_DAYS, description: '评估第 1 天至该自然日之间的全部整日点位，包含首尾。折线至少需要两天。' },
        },
        required: ['aPurchaseRatePct', 'cAnnualServiceRatePct'],
        additionalProperties: false,
      },
    },
  };
}

function invalidInput(error: string): InvalidInput {
  return { ok: false, error };
}

function isNumberInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && value >= min && value <= max;
}

function readRedemptionTiers(raw: unknown, field: string): RedemptionTier[] | InvalidInput {
  if (!Array.isArray(raw) || raw.length > MAX_REDEMPTION_TIERS) {
    return invalidInput(`${field} 须为最多 ${MAX_REDEMPTION_TIERS} 档的赎回费率数组。`);
  }
  const tiers: RedemptionTier[] = [];
  for (const entry of raw as unknown[]) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || !('maxDays' in entry) || !('ratePct' in entry)) {
      return invalidInput(`${field} 的每一档须提供 maxDays 和 ratePct。`);
    }
    const { maxDays, ratePct, ...extraFields } = entry;
    if (Object.keys(extraFields).length || !isNumberInRange(maxDays, 2, Number.MAX_SAFE_INTEGER) || !Number.isInteger(maxDays)
      || !isNumberInRange(ratePct, 0, 100)) {
      return invalidInput(`${field} 每档仅接受至少为 2 的安全整数 maxDays 和 0 至 100 的百分数 ratePct。`);
    }
    tiers.push({ maxDays, ratePct });
  }
  tiers.sort((a, b) => a.maxDays - b.maxDays);
  if (tiers.some((tier, index) => tier.maxDays === tiers[index - 1]?.maxDays)) {
    return invalidInput(`${field} 不能包含重复的 maxDays。`);
  }
  return tiers;
}

function redemptionRateAtDay(tiers: readonly RedemptionTier[], days: number): number {
  return tiers.find(tier => days < tier.maxDays)?.ratePct ?? 0;
}

function findBreakEven(points: readonly FeePoint[], dailyRetentionLog: number): BreakEven[] {
  const breakEven: BreakEven[] = [];
  let previous: FeePoint | undefined;
  for (const point of points) {
    if (point.cheaper === 'equal') {
      const last = breakEven.at(-1);
      if (last?.kind === 'equal-days' && last.toDay === point.days - 1) {
        last.toDay = point.days;
      } else {
        breakEven.push({ kind: 'equal-days', fromDay: point.days, toDay: point.days });
      }
    } else if (previous && previous.cheaper !== 'equal' && previous.cheaper !== point.cheaper) {
      const interval: FeeChangeInterval = {
        fromDay: previous.days,
        toDay: point.days,
        cheaperFrom: previous.cheaper,
        cheaperTo: point.cheaper,
      };
      if (previous.aRedemptionRatePct !== point.aRedemptionRatePct || previous.cRedemptionRatePct !== point.cRedemptionRatePct) {
        breakEven.push({ kind: 'tier-boundary', ...interval });
      } else {
        // Solve for when C's remaining net proceeds lose the cost advantage on the unchanged tier.
        const remainingCPct = (100 - point.cRedemptionRatePct) * Math.exp(previous.days * dailyRetentionLog);
        const additionalDays = Math.log1p(-previous.differencePctPoints / remainingCPct) / dailyRetentionLog;
        breakEven.push({ kind: 'continuous-crossing', ...interval, theoreticalEqualDay: previous.days + additionalDays });
      }
    }
    previous = point;
  }
  return breakEven;
}

export function computeFundFeeComparison(args: Record<string, unknown>) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    return invalidInput('请传入包含 A 类申购费率与 C 类年化销售服务费率的对象。');
  }
  const {
    aPurchaseRatePct,
    aPurchaseDiscount = 1,
    cAnnualServiceRatePct,
    aRedemptionTiers = defaultRedemptionTiers(),
    cRedemptionTiers = defaultRedemptionTiers(),
    maxHoldingDays = DEFAULT_HOLDING_DAYS,
    ...unknownFields
  } = args;
  if (Object.keys(unknownFields).length) return invalidInput('存在未定义参数，请按工具参数表传入费率与持有期。');
  if (!isNumberInRange(aPurchaseRatePct, 0, 100) || !isNumberInRange(cAnnualServiceRatePct, 0, 100)) {
    return invalidInput('aPurchaseRatePct 和 cAnnualServiceRatePct 须为 0 至 100 的百分数，例如 0.4 表示 0.4%。');
  }
  if (!isNumberInRange(aPurchaseDiscount, 0, 1)) {
    return invalidInput('aPurchaseDiscount 须为 0 至 1 的实际缴费比例，例如 0.1 表示一折。');
  }
  if (!isNumberInRange(maxHoldingDays, 2, MAX_HOLDING_DAYS) || !Number.isInteger(maxHoldingDays)) {
    return invalidInput(`maxHoldingDays 须为 2 至 ${MAX_HOLDING_DAYS} 的整自然日数。`);
  }
  const aTiers = readRedemptionTiers(aRedemptionTiers, 'aRedemptionTiers');
  if ('error' in aTiers) return aTiers;
  const cTiers = readRedemptionTiers(cRedemptionTiers, 'cRedemptionTiers');
  if ('error' in cTiers) return cTiers;

  const aDiscountedPurchaseRatePct = aPurchaseRatePct * aPurchaseDiscount;
  const aPurchaseCostPct = aDiscountedPurchaseRatePct / (1 + aDiscountedPurchaseRatePct / 100);
  const dailyRetentionLog = Math.log1p(-cAnnualServiceRatePct / (100 * DAY_COUNT_BASIS));
  const points: FeePoint[] = [];
  for (let days = 1; days <= maxHoldingDays; days++) {
    const aRedemptionRatePct = redemptionRateAtDay(aTiers, days);
    const cRedemptionRatePct = redemptionRateAtDay(cTiers, days);
    const cServiceCostPct = -100 * Math.expm1(days * dailyRetentionLog);
    // Combining fees on successive bases gives r + (1 - r) * priorCost.
    const aPurchaseImpactPct = (1 - aRedemptionRatePct / 100) * aPurchaseCostPct;
    const cServiceImpactPct = (1 - cRedemptionRatePct / 100) * cServiceCostPct;
    const aCostPct = aRedemptionRatePct + aPurchaseImpactPct;
    const cCostPct = cRedemptionRatePct + cServiceImpactPct;
    // Cancel the shared redemption charge before comparing to retain small cost differences.
    const redemptionDiff = aRedemptionRatePct - cRedemptionRatePct;
    const differencePctPoints = redemptionDiff + aPurchaseImpactPct - cServiceImpactPct;
    const tolerance = 4 * Number.EPSILON * Math.max(Math.abs(redemptionDiff), aPurchaseImpactPct, cServiceImpactPct);
    points.push({
      days,
      aCostPct,
      cCostPct,
      aRedemptionRatePct,
      cRedemptionRatePct,
      differencePctPoints,
      cheaper: Math.abs(differencePctPoints) <= tolerance ? 'equal' : differencePctPoints < 0 ? 'A' : 'C',
    });
  }

  const chart: FeeChartInput = {
    type: 'line',
    title: 'A/C 类份额持有期综合成本对比',
    subtitle: `第 1 至 ${maxHoldingDays} 天 · 同额申购，费前净值不变`,
    source: '本地费率测算',
    unit: '%',
    yLabel: '占申购金额的成本',
    labels: points.map(point => `${point.days}天`),
    series: [
      { name: 'A 类', values: points.map(point => point.aCostPct), smooth: false },
      { name: 'C 类', values: points.map(point => point.cCostPct), dashed: true, smooth: false },
    ],
  };
  return {
    ok: true as const,
    chart,
    maxHoldingDays,
    keyPeriods: points.filter(point => KEY_HOLDING_DAYS.has(point.days) || point.days === maxHoldingDays),
    breakEven: findBreakEven(points, dailyRetentionLog),
    assumptions: {
      rateUnit: '%',
      dayCountBasis: DAY_COUNT_BASIS,
      aPurchaseRatePct,
      aPurchaseDiscount,
      aDiscountedPurchaseRatePct,
      aPurchaseCostPct,
      cAnnualServiceRatePct,
      aUsesDefaultRedemption: args.aRedemptionTiers === undefined,
      cUsesDefaultRedemption: args.cRedemptionTiers === undefined,
      purchase: '两类投入相同申购金额，费前单位净值固定为 1 元。A 类采用外扣法，净申购金额为申购金额除以（1 + 折后费率）。C 类无申购费。份额为各自净申购金额除以申购净值。',
      service: 'A 类无销售服务费。C 类每自然日按上一日扣费后的资产乘年化费率除以 365 计提，逐日降低单位净值，份额数不变。',
      redemption: '赎回费按份额乘以持有期末扣费后净值所得的赎回总额收取。maxDays 不含上界，未覆盖的天数按 0%。省略某类费率表时，该类持有不足 7 天按 1.5%，从第 7 天起按 0%。',
      cost: '综合成本为（申购金额 − 净赎回金额）占申购金额的百分数。differencePctPoints 为 A 类减 C 类的百分点差。测算只包含申购、销售服务和赎回费，忽略实际费率结算舍入。',
      breakEven: 'equal-days 为相邻等成本整日的含端点区间，比较仅容许浮点舍入误差。continuous-crossing 为同档位内的理论小数日。tier-boundary 为跨赎回档位的相邻整日成本高低互换区间。',
    },
  };
}
