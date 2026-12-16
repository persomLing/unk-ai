import type { Conversation, PageContext } from '../../../types/domain.ts';

import { normalizePageContext, pageContextStats } from '../../../utils/reading-context.ts';
import { formatTokenCount } from '../../../utils/context.ts';
import { renderContextUsageView } from './context-usage-view.ts';
import { manualCompressionPlan } from './context-slot.ts';
import { anchoredSummary } from '../../../utils/summary-anchor.ts';

type MeterUsage = Parameters<typeof renderContextUsageView>[0]['usage'];
type ExtendedPageStats = { pdfPages?: number; pdfPagesRead?: number; deepReading?: boolean; axNodes?: number; domNodes?: number };
type ContextUsageOptions = { beforeAssistantId?: string };
type ContextPanelState = {
  contextClosed: boolean;
  contextUsage?: MeterUsage | null;
  conversation?: Conversation | null;
  compressing?: boolean;
  pendingPage?: PageContext | null;
};
type ContextPanelPorts = {
  state: ContextPanelState;
  find(selector: string): HTMLElement | null | undefined;
  currentContextUsage(options?: ContextUsageOptions): MeterUsage;
  recentContextUsage(): Partial<Pick<MeterUsage, 'source' | 'scope'>> | null | undefined;
  activeChatProfile(): unknown;
  formatDate(value: string): string;
  manual?: { blockReason(): string; contextWindow(): number; run(conversation: Conversation): void };
};

export function createContextPanel({ state, find: $, currentContextUsage, recentContextUsage, activeChatProfile,
  formatDate, manual }: ContextPanelPorts) {
  const action = $('#context-compress') as HTMLButtonElement | null;
  const description = $('#context-compress-plan');
  function refreshPlan() {
    if (!manual || !action || !description || state.contextClosed) return;
    const conversation = state.conversation;
    const anchor = anchoredSummary(state.conversation);
    const hasSummary = Boolean(anchor?.summary?.text);
    const blocked = manual.blockReason();
    const plan = conversation && !blocked ? manualCompressionPlan(conversation, manual.contextWindow()) : null;
    action.disabled = !plan;
    action.textContent = state.compressing ? '正在整理…' : '整理较早记录';
    description.textContent = blocked || (plan
      ? '前 ' + plan.throughTurn + ' 轮整理为最多 ' + formatTokenCount(plan.budget) + ' Token，保留最近两轮。历史资料将发给模型，可能计费。'
      : hasSummary
        ? '较早记录已整理，当前保留最近两轮原文。'
        : '暂无较早记录，保留最近两轮。');
    action.hidden = !plan && !blocked;
    return plan;
  }
  action?.addEventListener('click', () => {
    if (refreshPlan() && state.conversation) {
      manual!.run(state.conversation);
      refreshPlan();
    }
  });
  function setContextPanel(open: boolean) {
    state.contextClosed = !open;
    const popover = $('#context-popover');
    popover!.hidden = !open;
    $('#context-meter-button')!.setAttribute('aria-expanded', String(open));
    if (open) renderContextUsage();
  }

  function renderContextUsage(options?: ContextUsageOptions) {
    const usage = currentContextUsage(options);
    state.contextUsage = usage;
    const recent = recentContextUsage();
    renderContextUsageView({ find: $, usage, hasModel: Boolean(activeChatProfile()),
      hasRequest: Boolean(recent), hasRealRequest: recent?.source === 'provider' });
    const anchor = anchoredSummary(state.conversation);
    const summary = anchor?.summary;
    refreshPlan();
    const summaryRow = $('#context-summary-row');
    if (summaryRow) {
      summaryRow.hidden = !summary?.text;
      if (summary?.text) {
        $('#context-summary-time')!.textContent = summary.compressedAt ? formatDate(summary.compressedAt) : '';
        const turns = state.conversation!.messages.slice(0, anchor!.index + 1).filter(item => item.role === 'user').length;
        $('#context-summary-count')!.textContent = ` · 至第 ${turns} 轮（${summary.originalMessageCount || anchor!.index + 1} 条消息）`;
        $('#context-summary-preview')!.textContent = summary.text;
      }
    }
    const page = normalizePageContext((state.pendingPage || state.conversation?.pageContext) as Parameters<typeof normalizePageContext>[0]);
    const pageStats: ReturnType<typeof pageContextStats> & ExtendedPageStats = pageContextStats(page);
    const pageRow = $('#context-page-row');
    if (pageRow) {
      pageRow.hidden = !page;
      if (page) {
        $('#context-page-title')!.textContent = page.title;
        const details = [
          pageStats.chars ? `${formatTokenCount(pageStats.chars)} 字符` : '',
          pageStats.pdfPages
            ? `${pageStats.pdfPages} 页${pageStats.pdfPagesRead && pageStats.pdfPagesRead < pageStats.pdfPages ? ` · 已读取 ${pageStats.pdfPagesRead} 页` : ''}`
            : '',
          pageStats.deepReading
            ? `深度结构已读取${pageStats.axNodes ? ` · ${pageStats.axNodes} 个语义节点` : ''}${pageStats.domNodes ? ` · ${pageStats.domNodes} 个结构节点` : ''}`
            : '',
          !pageStats.pdfPages && pageStats.outline ? `${pageStats.outline} 个章节` : '',
          pageStats.tables ? `${pageStats.tables} 个表格` : '',
          pageStats.links ? `${pageStats.links} 个链接` : '',
          pageStats.forms ? `${pageStats.forms} 个表单` : '',
          pageStats.figures ? `${pageStats.figures} 个图片/图表索引` : '',
          pageStats.truncated ? '正文已截断' : '',
        ].filter(Boolean);
        $('#context-page-detail')!.textContent = details.length
          ? `已读取：${details.join(' · ')}。${state.pendingPage ? '用于下一次提问。' : '已关联到本会话。'}`
          : `已读取《${page.title}》。`;
      }
    }
    if (state.contextClosed) return;
    $('#context-popover')!.hidden = false;
  }
  return { setContextPanel, renderContextUsage };
}
