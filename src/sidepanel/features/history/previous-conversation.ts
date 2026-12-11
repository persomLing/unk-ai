import type { Conversation } from '../../../types/domain.ts';
import { escapeHtml } from '../../core/dom.ts';
import { normalizeConversationSkill } from '../skills/conversation-skill.ts';

export type PreviousConversation = NonNullable<ReturnType<typeof summarizeConversationForReturn>>;
type PreviousConversationState = {
  conversation?: Conversation | null;
  fundMode?: boolean;
  contextUsageScope?: string;
  videoDraft?: unknown;
  ready?: boolean;
  generatingId?: string | null;
  isSubmitting?: boolean;
  compressing?: boolean;
};

interface PreviousConversationOptions {
  state: PreviousConversationState;
  previousChatWrap?: HTMLElement | null;
  previousChatBtn?: HTMLButtonElement | null;
  previousChatTip?: HTMLElement | null;
  getPreviousConversation(): PreviousConversation | null;
  setPreviousConversation(value: PreviousConversation | null): void;
  clearDraftOverrides(): void;
  isHistoryBusy(): boolean;
  getAgentSlot(): { isBusy(): boolean; isMode(): boolean; setMode(enabled: boolean, options: { silent: boolean }): unknown } | undefined;
  getFundModeUi(): { setActive(active: boolean, options: { hasMessages: boolean; persist?: boolean }): unknown } | undefined;
  getPastedText(): { enabled: boolean; setImageMode(active: boolean): unknown } | undefined;
  toggleModelDropdown(open: boolean): void;
  persistLastActiveConversation(id: string): void;
  recentContextUsage(): { source?: string; scope?: string } | null | undefined;
  syncConversationModel(): void;
  syncConversationSkill(): void;
}

function conversationUsesFundMode(conversation: Conversation | null | undefined): boolean {
  if (!conversation?.messages?.length) return false;
  if (normalizeConversationSkill(conversation.activeSkill)) return false;
  if (typeof conversation.fundMode === 'boolean') return conversation.fundMode;
  const lastTurn = [...conversation.messages].reverse().find(message => message?.role === 'user' || message?.role === 'assistant');
  return lastTurn?.fundMode === true;
}

function summarizeConversationForReturn(conversation: Conversation | null | undefined) {
  if (!conversation?.id) return null;
  const msgs = Array.isArray(conversation.messages) ? conversation.messages : [];
  if (!msgs.length) return null;
  const firstUser = msgs.find(m => m?.role === 'user');
  const lastMsg = [...msgs].reverse().find(m => m?.content || m?.displayContent);
  const rawTitle = String(conversation.title || '').trim();
  const title = rawTitle && rawTitle !== '新对话'
    ? rawTitle
    : String(firstUser?.displayContent ?? firstUser?.content ?? '').replace(/\s+/g, ' ').trim().slice(0, 36) || '新对话';
  const rawPreview = lastMsg
    ? String(lastMsg.displayContent ?? lastMsg.content ?? '')
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/`([^`]*)`/g, '$1')
      .replace(/^#{1,6}\s+/gm, '')
      .replace(/^\s*>\s?/gm, '')
      .replace(/\|?-{3,}\|?/g, ' ')
      .replace(/[*_~|]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    : '';
  const preview = rawPreview
    ? (rawPreview.length > 72 ? `${rawPreview.slice(0, 72).trimEnd()}…` : rawPreview)
    : '已有对话内容';
  return {
    id: conversation.id,
    title,
    preview,
    turnCount: msgs.filter(m => m?.role === 'user').length,
    hasMessages: true,
    isTemporary: conversation.storage === 'temporary',
  };
}

export function createPreviousConversationView({
  state, previousChatWrap, previousChatBtn, previousChatTip, getPreviousConversation, setPreviousConversation, clearDraftOverrides,
  isHistoryBusy, getAgentSlot, getFundModeUi, getPastedText, toggleModelDropdown, persistLastActiveConversation,
  recentContextUsage, syncConversationModel, syncConversationSkill,
}: PreviousConversationOptions) {
  function renderPreviousChatButton() {
    if (!previousChatWrap || !previousChatBtn || !previousChatTip) return;
    const target = getPreviousConversation();
    const visible = Boolean(target?.id && target.hasMessages && target.id !== state.conversation?.id);
    previousChatWrap.hidden = !visible;
    if (!visible) {
      previousChatTip.hidden = true;
      return;
    }
    previousChatBtn.disabled = Boolean(state.generatingId || state.isSubmitting || state.compressing || getAgentSlot()?.isBusy() || isHistoryBusy());
    const countText = target!.turnCount > 0 ? ` · ${target!.turnCount} 轮` : '';
    previousChatTip.innerHTML = `<span class="previous-chat-kicker">返回上一次对话${escapeHtml(countText)}</span><strong>${escapeHtml(target!.title)}</strong><p>${escapeHtml(target!.preview)}</p>`;
  }

  function showConversation(conversation: Conversation | null | undefined) {
    const prev = state.conversation;
    const prevHasMessages = Boolean(prev?.messages?.length);
    const nextHasMessages = Boolean(conversation?.messages?.length);
    const switchingConversation = Boolean(prev?.id && conversation?.id && prev.id !== conversation.id);
    const changingConversation = (prev?.id || '') !== (conversation?.id || '');
    if (switchingConversation) {
      if (prevHasMessages) {
        setPreviousConversation(summarizeConversationForReturn(prev));
      } else if (!nextHasMessages || getPreviousConversation()?.id === conversation!.id) {
        setPreviousConversation(null);
      }
    }
    clearDraftOverrides();
    toggleModelDropdown(false);
    state.conversation = conversation;
    state.videoDraft = null;
    if (changingConversation && nextHasMessages) {
      const targetHasSkill = Boolean(normalizeConversationSkill(conversation?.activeSkill));
      const targetUsesFund = conversationUsesFundMode(conversation);
      if (targetHasSkill || targetUsesFund) {
        const pastedText = getPastedText();
        if (typeof pastedText !== 'undefined' && pastedText?.enabled) {
          pastedText.setImageMode(false);
        }
        const agentSlot = getAgentSlot();
        if (typeof agentSlot !== 'undefined' && agentSlot?.isMode() && !agentSlot?.isBusy()) {
          agentSlot.setMode(false, { silent: true });
        }
      }
      if (targetUsesFund) {
        if (!state.fundMode) getFundModeUi()?.setActive(true, { hasMessages: nextHasMessages, persist: false });
      } else if (state.fundMode) {
        getFundModeUi()?.setActive(false, { hasMessages: nextHasMessages, persist: false });
      }
    }
    state.contextUsageScope = recentContextUsage()?.source === 'provider' ? 'request' : 'preview';
    if (state.ready) persistLastActiveConversation(conversation?.id || '');
    syncConversationModel();
    syncConversationSkill();
    renderPreviousChatButton();
  }

  return { showConversation, renderPreviousChatButton };
}
