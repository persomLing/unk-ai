import { queuePreviewIndex } from '../../../app/conversation-queue.ts';
import type { QueueItem } from '../../../app/conversation-service.ts';
import type { ProviderConfig } from '../../../types/domain.ts';
import { directImageForMessage } from '../../../utils/image-generation-command.ts';
import { normalizeDraftSource } from '../welcome/draft-source.ts';

interface QueuePreviewOptions {
  state: {
    messageQueue?: readonly QueueItem[];
    conversation?: { id: string } | null;
    disablePageContext?: boolean;
    selectedModelId?: string;
    config?: Partial<ProviderConfig> | null;
  };
  $(selector: string): HTMLElement | null;
  activeModel(config: Partial<ProviderConfig> | null | undefined, modelId?: string): unknown;
  truncateText(text: string, length: number): string;
}

export function renderQueueBar({ state, $, activeModel, truncateText }: QueuePreviewOptions) {
  const queueBar = $('#queue-bar');
  const queuePreview = $('#queue-preview');
  if (!queueBar || !queuePreview) return;
  const count = state.messageQueue?.length || 0;
  queueBar.hidden = !count;
  if (!count) return;
  const items = state.messageQueue!;
  const item = items[queuePreviewIndex(items, state.conversation?.id)]!;
  const image = directImageForMessage({ content: item.content, agentTask: item.agentTask });
  const content = image ? `生成图片 · ${image.prompt}` : (item.displayContent || item.content);
  const preview = content || (item.attachments?.length ? `${item.attachments.length} 个附件` : '新消息');
  const sourceHint = normalizeDraftSource(item.requestSource) ? '独立话题 · ' : '';
  const waitingForConversation = Object.hasOwn(item, 'conversationId') && item.conversationId !== state.conversation?.id;
  const waitingForPage = item.pageContextEnabled && item.readingPolicy?.scope !== 'none'
    && !item.pageCommand?.explicitTarget && state.disablePageContext;
  const waitingForModel = !image && !item.pageCommand?.rejectionReason
    && !activeModel(state.config, item.modelId ?? state.selectedModelId);
  const waiting = item.pausedByRetry && !waitingForConversation ? '重试中断，已暂停，可撤回编辑'
    : item.dispatchFailed ? '发送前检查失败，可撤回编辑'
    : waitingForConversation ? (item.conversationId ? '等待返回原会话' : '等待会话准备')
    : waitingForModel ? '原模型不可用，可撤回后重选' : waitingForPage ? '等待开启页面读取' : '';
  $('#queue-tag')!.textContent = count > 1 ? `${count} 条排队` : '排队中';
  queuePreview.textContent = sourceHint + truncateText(preview.replace(/\s+/g, ' '), 240);
  queuePreview.title = queuePreview.textContent;
  const status = $('#queue-state');
  status!.textContent = waiting;
  status!.hidden = !waiting;
}
