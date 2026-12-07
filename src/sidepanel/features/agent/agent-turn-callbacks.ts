import type { Conversation, Message, PageSource } from '../../../types/domain.js';
import type { AgentTurn } from '../../../utils/agent-conversation.js';

export type AgentTurnUpdate = AgentTurn & { sources?: PageSource[]; errorMessage?: string; errorDetail?: string; errorCode?: string };
type AgentTimelineMessage = Message & { agent: AgentTurn };
interface AgentMessageOwner {
  conversationId: string;
  messageId: string;
  conversation: Conversation;
  message: AgentTimelineMessage;
}
interface AgentCallbackOptions {
  getConversation(): Conversation | null | undefined;
  ensureConversation(signal?: AbortSignal): Conversation | null | undefined | PromiseLike<Conversation | null | undefined>;
  save(conversation: Conversation, message: Message): unknown;
  render(options: { scroll: boolean }): unknown;
  getProfile?(): { id?: string } | null;
  getEffort?(): string;
  createId?(): string;
  titleFor?(text: string): string;
  now?(): string;
}
type SignalOptions = { signal?: AbortSignal };

import {
  agentTurnForMessage,
  ensureAgentTurnMessage,
  fallbackAgentSummary,
} from '../../../utils/agent-conversation.js';

const finalStatus = { finished: 'complete', failed: 'error', cancelled: 'stopped' };
const terminal = (message: Message | null | undefined) => Boolean(finalStatus[message?.agent?.status as keyof typeof finalStatus])
  && finalStatus[message?.agent?.status as keyof typeof finalStatus] === message?.status
  && Boolean(message?.content?.trim());

/** Bind every callback to its original conversation/message, independently of
 * which conversation the UI currently displays. Persistence must enqueue the
 * supplied owner immediately and must not read a later "current conversation".
 */
export function createAgentTurnCallbacks({
  getConversation,
  ensureConversation,
  save,
  render,
  getProfile = () => null,
  getEffort = () => 'default',
  createId = () => crypto.randomUUID(),
  titleFor = text => String(text || '').slice(0, 34),
  now = () => new Date().toISOString(),
}: AgentCallbackOptions) {
  const owners = new Map<string, AgentMessageOwner>();

  function findMessage(conversation: Conversation | null | undefined, taskId: string, messageId?: string) {
    return conversation?.messages?.find((message): message is AgentTimelineMessage => message.role === 'assistant'
      && message.agent?.taskId === taskId && (!messageId || message.id === messageId)) || null;
  }

  function bind(conversation: Conversation | null | undefined, message: Message | null | undefined): AgentMessageOwner | null {
    if (!conversation?.id || !message?.id || !message.agent?.taskId) return null;
    const owner = { conversationId: conversation.id, messageId: message.id, conversation, message: message as AgentTimelineMessage };
    owners.set(message.agent.taskId, owner);
    return owner;
  }

  function resolve(taskId: string | undefined) {
    if (!taskId) return null;
    const current = getConversation();
    const owner = owners.get(taskId);
    if (!owner) return bind(current, findMessage(current, taskId));
    if (current?.id === owner.conversationId) {
      const message = findMessage(current, taskId, owner.messageId);
      // A removed/replaced message must not be recreated by a late callback.
      if (!message) return null;
      if (terminal(owner.message) && !terminal(message)) Object.assign(message, structuredClone(owner.message));
      owner.conversation = current;
      owner.message = message;
    }
    return owner;
  }

  function reconcile<T extends Conversation | null | undefined>(conversation: T): T {
    // Loading may have started before a final save committed. Reuse the final
    // result already known by this panel without replacing other messages.
    for (const owner of owners.values()) {
      if (conversation?.id !== owner.conversationId) continue;
      const message = findMessage(conversation, owner.message.agent.taskId, owner.messageId);
      if (!message) continue;
      if (terminal(owner.message) && !terminal(message)) Object.assign(message, structuredClone(owner.message));
      owner.conversation = conversation;
      owner.message = message;
    }
    return conversation;
  }

  function changed(owner: AgentMessageOwner, { scroll = false } = {}) {
    if (getConversation() === owner.conversation) render({ scroll });
    save(owner.conversation, structuredClone(owner.message));
  }

  async function begin(turn: AgentTurnUpdate, { signal }: SignalOptions = {}) {
    signal?.throwIfAborted();
    if (!turn?.taskId) return null;
    const existing = resolve(turn.taskId);
    if (existing) return existing.message;
    const conversation = await ensureConversation(signal);
    signal?.throwIfAborted();
    if (!conversation?.id) return null;
    // Concurrent begin callbacks may have bound the task during the await.
    const established = owners.get(turn.taskId);
    if (established) return established.message;
    const message = ensureAgentTurnMessage(conversation.messages as Parameters<typeof ensureAgentTurnMessage>[0], turn, createId) as Message;
    const profile = getProfile();
    message.model = turn.model || profile?.id || '';
    message.modelId = profile?.id || '';
    message.reasoningEffort = getEffort();
    if (!conversation.title || conversation.title === '新对话') conversation.title = titleFor(turn.goal) || '浏览器任务';
    const owner = bind(conversation, message);
    if (owner) changed(owner, { scroll: true });
    return message;
  }

  async function update(turn: AgentTurnUpdate, { signal }: SignalOptions = {}) {
    signal?.throwIfAborted();
    const owner = resolve(turn?.taskId);
    if (!owner) return null;
    const { message } = owner;
    if (terminal(message)) return message;
    message.agent = { ...message.agent, ...agentTurnForMessage(turn), taskId: turn.taskId };
    changed(owner);
    return message;
  }

  async function end(turn: AgentTurnUpdate, { signal }: SignalOptions = {}) {
    signal?.throwIfAborted();
    const owner = resolve(turn?.taskId);
    if (!owner) return null;
    const { message } = owner;
    // The first terminal callback wins, including after a conversation reload.
    if (terminal(message)) return message;
    message.agent = { ...message.agent, ...agentTurnForMessage(turn), taskId: turn.taskId };
    message.status = turn.status === 'finished' ? 'complete' : turn.status === 'cancelled' ? 'stopped' : 'error';
    message.content = turn.result || fallbackAgentSummary(turn);
    if (Array.isArray(turn.sources)) message.sources = turn.sources;
    message.errorMessage = turn.status === 'failed' ? turn.errorMessage || '页面操作未完成，请查看执行记录。' : '';
    message.errorDetail = turn.status === 'failed' ? turn.errorDetail || '' : '';
    message.errorCode = turn.status === 'failed' ? turn.errorCode || '' : '';
    changed(owner, { scroll: owner.conversation.messages.at(-1) === message });
    return message;
  }

  async function restore(turn: Pick<AgentTurnUpdate, 'taskId'>, { signal }: SignalOptions = {}) {
    signal?.throwIfAborted();
    const owner = resolve(turn?.taskId);
    // Old checkpoints contain no conversationId. Only an actual matching
    // timeline message establishes ownership; never attach it to another chat.
    if (!owner) return null;
    const { message } = owner;
    if (message.agent.status === 'running') {
      message.agent.status = 'paused';
      message.agent.steps = [...(message.agent.steps || []), {
        kind: 'warning', title: '任务已暂停',
        detail: '侧边栏或扩展曾中断，未自动重放页面动作。', at: now(), status: 'done',
      }];
      changed(owner);
    }
    return message;
  }

  function getDiagnosticContext(taskId: string) {
    const owner = owners.get(taskId);
    return owner ? { conversationId: owner.conversationId, turnId: owner.messageId } : {};
  }

  return Object.freeze({ begin, update, end, restore, reconcile, getDiagnosticContext });
}
