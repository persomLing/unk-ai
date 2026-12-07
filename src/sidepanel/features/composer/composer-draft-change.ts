import type { ConversationState } from '../../../app/conversation-service.ts';
import type { PageTarget } from '../../../types/domain.ts';

type DraftState = Pick<ConversationState, 'activePageSignal' | 'draft' | 'draftSource' | 'rewoundCommand'> & {
  draftPageTarget?: PageTarget | null;
  contextUsageScope?: string;
};

interface DraftChangeOptions {
  state: DraftState;
  getDraft(): string;
  resizeInput(): void;
  updateComposer(): void;
}

export function createComposerDraftChange({ state, getDraft, resizeInput, updateComposer }: DraftChangeOptions) {
  return (value: string) => {
    if (!String(state.draft || '').trim() && value.trim()) state.draftPageTarget = state.activePageSignal ? { ...state.activePageSignal } : null;
    state.draft = getDraft();
    state.contextUsageScope = 'preview';
    if (!value.trim()) { state.draftSource = null; state.rewoundCommand = null; }
    resizeInput();
    updateComposer();
  };
}
