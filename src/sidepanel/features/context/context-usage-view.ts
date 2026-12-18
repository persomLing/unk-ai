import type { ProviderUsage } from '../../../utils/llm-client.ts';

interface MeterUsage {
  scope: 'preview' | 'request';
  source?: string;
  exactPercent?: number;
  estimated: boolean;
  used: number;
  total: number;
  inputBudget: number;
  percent: number;
  budgetPercent: number;
  remainingPercent: number;
  threshold: number;
  modelName: string;
  overBudget: boolean;
  reservedOutputTokens: number;
  safetyTokens: number;
  calibrated?: boolean;
  calibrationRatio?: number;
  pendingContext?: boolean;
  unestimatedParts?: number;
  imageCount?: number;
  providerUsage?: Partial<ProviderUsage>;
  breakdown: Record<string, number>;
}
type MeterOptions = { find(selector: string): HTMLElement | null | undefined; usage: MeterUsage; hasModel: boolean; hasRequest: boolean; hasRealRequest?: boolean };

import { formatTokenCount } from '../../../utils/context.ts';
import { tokenShares } from '../../../utils/token-usage.ts';
import { tickNumber } from '../../core/motion.ts';

function formatPercentText(usage: Pick<MeterUsage, 'percent' | 'exactPercent' | 'used'>, isReal: boolean): string {
  if (!isReal || !Number.isFinite(usage.exactPercent) || usage.used <= 0) return `${usage.percent}%`;
  if (usage.exactPercent! < 0.1) return `${Number(usage.exactPercent!.toFixed(2))}%`;
  if (usage.exactPercent! < 10) return `${usage.exactPercent!.toFixed(1)}%`;
  return `${usage.percent}%`;
}

export function renderContextUsageView({ find, usage, hasModel, hasRequest, hasRealRequest = false }: MeterOptions): void {
  const button = find('#context-meter-button')!;
  const scopeName = usage.scope === 'request' ? '最近请求' : '下一次提问';
  const isReal = usage.estimated === false && usage.source === 'provider';
  const displayPercent = formatPercentText(usage, isReal);
  const kindLabel = isReal ? '输入实测' : '输入估算';
  const overBudget = usage.overBudget;
  const pressure = usage.budgetPercent;
  button.classList.toggle('warning', pressure >= 75 && pressure < 90);
  button.classList.toggle('danger', pressure >= 90);
  const ratio = Math.min(100, Math.max(0, Number(usage.percent) || 0));
  button.style?.setProperty?.('--context-angle', `${(ratio * 3.6).toFixed(1)}deg`);
  button.classList.toggle('has-usage', ratio > 0 || (isReal && usage.used > 0));
  const capacityLabel = overBudget ? `${kindLabel}超过可用空间` : `${kindLabel}占容量 ${displayPercent}`;
  const description = `会话整理 · ${scopeName} · ${capacityLabel}，点击查看详情`;
  button.setAttribute('aria-label', description);
  button.title = description;
  button.dataset.tooltip = description;
  button.hidden = !hasModel;
  const put = (selector: string, value: string) => { const node = find(selector); if (node) node.textContent = value; };
  const progressBar = find('#context-progress-bar');
  const barPercent = isReal && usage.used > 0 && Number.isFinite(usage.exactPercent) ? Math.max(1, usage.exactPercent!) : usage.percent;
  const clampedRatio = Math.max(0, Math.min(100, barPercent)) / 100;
  if (progressBar) progressBar.style.transform = `scaleX(${clampedRatio})`;
  tickNumber(find('#context-meter-label'), overBudget ? '超预算' : displayPercent);
  put('#context-model-name', hasModel ? usage.modelName : '');
  tickNumber(find('#context-used-percent'), overBudget ? '输入超过可用空间' : `${displayPercent} ${kindLabel}`);
  put('#context-remaining-percent', `（${usage.remainingPercent}% 可用）`);
  if (isReal) {
    const parts = [`实测输入 ${formatTokenCount(usage.used)} / 总容量 ${formatTokenCount(usage.total)}`];
    if (Number.isInteger(usage.providerUsage?.outputTokens)) parts.push(`输出 ${formatTokenCount(usage.providerUsage!.outputTokens)}`);
    if (Number.isInteger(usage.providerUsage?.cachedInputTokens) && usage.providerUsage!.cachedInputTokens! > 0) {
      parts.push(`缓存 ${formatTokenCount(usage.providerUsage!.cachedInputTokens)}`);
    }
    put('#context-token-count', parts.join(' · '));
  } else {
    put('#context-token-count', `约 ${formatTokenCount(usage.used)} Tokens / 总容量 ${formatTokenCount(usage.total)}`);
  }
  put('#context-reserve-label', `输入可用 ${formatTokenCount(usage.inputBudget)} · 输出预留 ${usage.reservedOutputTokens ? formatTokenCount(usage.reservedOutputTokens) : '未设置'} · 安全余量 ${formatTokenCount(usage.safetyTokens)}`);
  put('#context-threshold-label', `输入达到约 ${formatTokenCount(usage.threshold)}（可用空间的 90%）时，自动整理较早记录。`);
  let note = isReal
    ? '来自模型服务端返回的真实 Token 用量（最近一次主回答请求，不累加多次请求）；下方分项按消息结构比例估算。'
    : usage.scope === 'request'
      ? '最近一次主回答请求，含实际携带的资料和工具往返；不累加多次请求。'
      : '含草稿与已知资料，补读、整理和裁剪后的组成见“最近请求”。';
  if (!isReal) {
    if (usage.calibrated && usage.calibrationRatio) note += `已按上次服务端实测校准（×${usage.calibrationRatio}）。`;
    if (usage.pendingContext) note += '部分待准备资料尚未计入。';
    if (usage.unestimatedParts) note += '文件等非文本内容的用量未知。';
    if (usage.imageCount) note += '图片按粗略固定值估算。';
    note += '数值为估算，非精确分词或账单。';
  }
  if (!usage.reservedOutputTokens) note += '服务默认输出上限未知。';
  put('#context-estimate-note', note);
  const shares = tokenShares(usage.breakdown);
  for (const [key, value] of Object.entries(usage.breakdown)) {
    put(`#context-tokens-${key}`, `${formatTokenCount(value)} · ${shares[key]}%`);
    const node = find(`#context-tokens-${key}`);
    if (node) node.title = `${value.toLocaleString('zh-CN')} Tokens${isReal ? '（按服务端总量比例分配）' : '（估算）'}`;
  }
  const scope = find('#context-usage-scope') as HTMLSelectElement | null | undefined;
  if (scope) scope.value = usage.scope;
  const requestOption = find('#context-request-option') as HTMLOptionElement | null | undefined;
  if (requestOption) {
    requestOption.disabled = !hasRequest;
    requestOption.textContent = (hasRealRequest || isReal) ? '最近请求 · 实测' : '最近请求 · 估算';
  }
}
