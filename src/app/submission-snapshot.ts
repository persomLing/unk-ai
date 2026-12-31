import type { ConversationState, SubmissionOptions } from './conversation-service.ts';
import type { Selection } from '../utils/selection.ts';
import { shouldReleaseSelection } from '../utils/selection.ts';

type Composer = Pick<ConversationState, 'conversation' | 'draft' | 'draftRevision' | 'draftSource' | 'rewoundCommand'
  | 'directModelRequest' | 'attachments' | 'pageSelection' | 'webpageSelection' | 'suppressedWebSelection'>;

/** Capture the editable inputs separately from the derived prompt and attachments.
 * Queue dispatch and menu commands do not acquire the live composer. */
export function captureComposerDraft(state: Composer, selection: Selection | null | undefined, options: SubmissionOptions, preserve: boolean) {
  if (preserve || options.fromQueue) return null;
  return {
    conversation: state.conversation, revision: state.draftRevision ?? 0,
    value: state.draft ?? '', attachments: new Set(state.attachments), selection,
  };
}

export function consumeComposerDraft(state: Composer, draft: ReturnType<typeof captureComposerDraft>, onConsumed?: () => void): boolean {
  if (!draft || draft.conversation !== state.conversation) return false;
  if (draft.revision === (state.draftRevision ?? 0) && draft.value === (state.draft ?? '')) {
    state.draft = '';
    state.draftSource = null;
    state.rewoundCommand = null;
    state.directModelRequest = '';
    onConsumed?.();
  }
  state.attachments = state.attachments.filter(item => !draft.attachments.has(item));
  const { selection } = draft;
  if (!selection) return false;
  let changed = false;
  if (selection.source === 'conversation'
    && (state.pageSelection === selection || shouldReleaseSelection(state.pageSelection, selection))) {
    state.pageSelection = null;
    changed = true;
  }
  const web = selection.source === 'conversation' ? selection.webpageSelection : selection;
  if (web) {
    const current = state.pageSelection?.source === 'conversation'
      ? state.webpageSelection : state.pageSelection || state.webpageSelection;
    if (current && (current === web || shouldReleaseSelection(current, web))) {
      state.webpageSelection = null;
      if (state.pageSelection?.source !== 'conversation'
        && (state.pageSelection === web || shouldReleaseSelection(state.pageSelection, web))) {
        state.pageSelection = null;
      }
      changed = true;
    }
    state.suppressedWebSelection = structuredClone(web);
  }
  return changed;
}
