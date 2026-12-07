import { normalizeDraftSource } from '../welcome/draft-source.js';
import { isReadablePageUrl } from './page-control-state.js';

const PROMPT = '请总结这个网页的主要内容、核心观点和关键结论。用简洁清晰的 Markdown 组织回答。';

export function createPageSummaryCommand({ state, getDraft, consumeSlash = () => {}, send, notify, modeBlockReason, isAgentBusy, now = Date.now }) {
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
    await send(custom || PROMPT, { requirePage: true });
  };
}
