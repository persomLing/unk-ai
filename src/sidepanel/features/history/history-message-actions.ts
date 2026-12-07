import type { Conversation } from '../../../types/domain.ts';
import type { createMessageRewind } from '../messages/message-rewind.ts';

interface HistoryMessageOptions {
  getConversation(): Conversation | null | undefined;
  isHistoryBusy(): boolean;
  agentSlot: { getTask(): { id?: string } | null | undefined; resume(): unknown; stop(reason: 'user'): unknown };
  agentTaskRestart: { isPending(): boolean; restart(id: string): unknown };
  messageRewind: Pick<ReturnType<typeof createMessageRewind>, 'rewind'>;
  regenerateReply(id: string): unknown;
  toast(message: string, level?: 'error'): void;
}

type RegenerateOptions = Pick<HistoryMessageOptions, 'isHistoryBusy' | 'agentTaskRestart' | 'regenerateReply' | 'toast'>;

export function createRegenerateAction({ isHistoryBusy, agentTaskRestart, regenerateReply, toast }:
  Omit<RegenerateOptions, 'agentTaskRestart'> & { agentTaskRestart: Pick<RegenerateOptions['agentTaskRestart'], 'isPending'> }) {
  return async function regenerate(assistantId: string) {
    if (agentTaskRestart.isPending()) { toast('正在准备重新开始任务，请先停止或等待完成。'); return; }
    if (isHistoryBusy()) { toast('正在整理历史对话，请稍后重试。'); return; }
    return regenerateReply(assistantId);
  };
}

export function createHistoryMessageActions({
  getConversation, isHistoryBusy, agentSlot, agentTaskRestart, messageRewind, regenerateReply, toast,
}: HistoryMessageOptions) {
  async function handleAgentAction(agentButton: HTMLElement) {
    const action = agentButton.dataset.agentAction;
    if (isHistoryBusy() && action !== 'stop') { toast('正在整理历史对话，请稍后继续任务。'); return; }
    const taskId = agentButton.closest<HTMLElement>('[data-agent-task]')?.dataset.agentTask;
    if (!taskId || taskId !== agentSlot.getTask()?.id) {
      toast('这不是当前浏览器任务，请使用当前任务的操作按钮。');
      return;
    }
    if (action === 'resume') await agentSlot.resume();
    if (action === 'stop') await agentSlot.stop('user');
  }

  async function rewind(id: string) {
    const conversation = getConversation();
    try {
      const result = await messageRewind.rewind(id);
      if (!result.ok) { if (result.message) toast(result.message); return; }
      if (result.current) toast('已回退到该提问，附件已恢复，可重新编辑');
    } catch (error) {
      if (getConversation() === conversation) toast((error as Error).message || '草稿已恢复，但回退保存失败，请保留当前侧栏并重试保存。', 'error');
    }
  }

  const regenerate = createRegenerateAction({ isHistoryBusy, agentTaskRestart, regenerateReply, toast });

  async function restartAgent(id: string) {
    await agentTaskRestart.restart(id);
  }

  return { handleAgentAction, rewind, regenerate, restartAgent };
}
