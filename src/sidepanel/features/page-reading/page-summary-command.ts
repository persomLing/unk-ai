import type { ConversationState, SubmissionOptions } from '../../../app/conversation-service.ts';

type SummaryState = Pick<ConversationState, 'generatingId' | 'isSubmitting' | 'compressing' | 'preparingAttachments' | 'ready' | 'disablePageContext' | 'activePageSignal' | 'draftSource' | 'rewoundCommand' | 'lastSentFingerprint' | 'lastQueuedSendId'>;
type SummaryPorts = { state: SummaryState; getDraft(): string; consumeSlash?(): void; send(prompt: string, options: SubmissionOptions): unknown; notify(text: string, kind?: string): void; modeBlockReason(mode: 'summary'): string | null | undefined; isAgentBusy(): boolean; now?: () => number };

import { normalizeDraftSource } from '../welcome/draft-source.ts';
import { isReadablePageUrl } from './page-control-state.ts';

const PROMPT = '请总结这个网页的主要内容、核心观点和关键结论。用简洁清晰的 Markdown 组织回答。';

export function createPageSummaryCommand({ state, getDraft, consumeSlash = () => {}, send, notify, modeBlockReason, isAgentBusy, now = Date.now }: SummaryPorts) {
  let lastSubmittedAt = -Infinity;
  return async function summarizePage({ fromSlash = false } = {}) {
    if (fromSlash) consumeSlash();
    const blocked = modeBlockReason('summary');
    if (blocked) { notify(blocked, 'info'); return; }
    if (state.generatingId || state.isSubmitting || state.compressing || state.preparingAttachments || isAgentBusy() || !state.ready) {
      notify('正在生成中，请等待完成或点击停止。', 'error');
      return;
    }
    if (state.disablePageContext) {
      notify('页面读取已关闭，请先开启输入框中的页面开关。');
      return;
    }
    if (!isReadablePageUrl(state.activePageSignal?.url)) {
      notify('当前页面没有可读取的正文。');
      return;
    }
    const timestamp = now();
    if (timestamp - lastSubmittedAt < 500) return;
    lastSubmittedAt = timestamp;
    const custom = !fromSlash && !normalizeDraftSource(state.draftSource) ? getDraft().trim() : '';
    state.draftSource = null;
    state.rewoundCommand = null;
    state.lastSentFingerprint = '';
    state.lastQueuedSendId = '';
    await send(custom || PROMPT, { requirePage: true, pageSummary: true });
  };
}
