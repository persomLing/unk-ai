import type { ConversationState } from '../../../app/conversation-service.ts';

import { appendArticleQuote } from './article-quote-draft.ts';
import { createArticleSelectionMenu } from './article-selection-menu.ts';

type MenuOptions = Parameters<typeof createArticleSelectionMenu>[0];
type ArticleSelectionState = Pick<ConversationState, 'conversation' | 'pageSelection' | 'draftSource' | 'rewoundCommand' | 'isSubmitting' | 'generatingId'>;
type ArticleSelectionEntryPorts = {
  state: ArticleSelectionState;
  document: Document;
  root: HTMLElement;
  getViewportRect?: MenuOptions['getViewportRect'];
  createMenu?: typeof createArticleSelectionMenu;
  getAgentSlot(): { isBusy(): boolean; setMode(enabled: boolean): void } | null | undefined;
  setSelectionClearing(value: boolean): void;
  pageQuestionChoice: { clear(): void };
  setPageSelection(value: ReturnType<typeof appendArticleQuote>): void;
  focusInput(): void;
  selectionChatsDisposed(): boolean;
  openChat(selection: Parameters<MenuOptions['onAsk']>[0], anchor: Parameters<MenuOptions['onAsk']>[1]): { accepted: boolean; reason?: string };
  toast(message: string, tone?: string): void;
};

export function articleQuoteMutationBlocked(state: Pick<ArticleSelectionState, 'isSubmitting' | 'generatingId'>): string {
  return state.isSubmitting && !state.generatingId ? '正在准备发送，请稍后再修改引用注释。' : '';
}

export function createArticleSelectionEntry({ state, document, root: messagesElement, getViewportRect, getAgentSlot,
  setSelectionClearing, pageQuestionChoice, setPageSelection, focusInput, selectionChatsDisposed, openChat, toast,
  createMenu = createArticleSelectionMenu }: ArticleSelectionEntryPorts) {
  function quote(selection: Parameters<MenuOptions['onQuote']>[0], comment = '') {
    if (getAgentSlot()?.isBusy()) { toast('请先停止页面操作，再引用回答提问。'); return false; }
    const blocked = articleQuoteMutationBlocked(state);
    if (blocked) throw new Error(blocked);
    if (selection.conversationId !== state.conversation?.id) throw new Error('当前对话已切换，请重新选择需要引用的内容。');
    const next = appendArticleQuote(state.pageSelection, selection, comment);
    setSelectionClearing(false);
    getAgentSlot()?.setMode(false);
    pageQuestionChoice.clear();
    state.draftSource = null;
    state.rewoundCommand = null;
    setPageSelection(next);
    focusInput();
    return true;
  }
  const menu = createMenu({ document, root: messagesElement,
    getConversation: () => state.conversation,
    getViewportRect,
    onQuote: (selection, _rect, comment) => quote(selection, comment),
    onAsk: (selection, anchorRect) => {
      if (selectionChatsDisposed()) return;
      const result = openChat(selection, anchorRect);
      if (!result.accepted) throw new Error(('reason' in result && result.reason === 'source-mismatch')
        ? '当前对话已切换，请重新选择需要追问的内容。' : '追问窗口暂时无法接收选区，请稍后重试。');
      return true;
    },
    onError: error => toast((error as Error).message || '无法打开选区提问，请重试。', 'error'),
  });
  return { ...menu, quote };
}
