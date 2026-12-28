import type { ConversationState } from '../../../app/conversation-service.ts';
import type { VideoDraft } from './composer-submission.ts';
import type { PastedTextSnapshot } from '../messages/pasted-text-draft.ts';

type Target = NonNullable<ConversationState['activePageSignal']>;
type State = Required<Pick<ConversationState, 'draft' | 'draftRevision' | 'draftSource' | 'directModelRequest'
  | 'rewoundCommand' | 'attachments' | 'pageSelection' | 'webpageSelection' | 'fundMode' | 'fundSkillId'>> & {
  conversation?: ConversationState['conversation'];
  videoDraft: VideoDraft | null;
  draftPageTarget: Target | null;
  restoredWebSelection: boolean;
  articleQuoteDraftOwnerId?: string | null;
  contextUsageScope: string;
};

interface DraftPorts {
  state: State;
  editor: {
    snapshot(): PastedTextSnapshot;
    restore(saved?: PastedTextSnapshot): void;
    getValue(): string;
    enabled: boolean;
    setImageMode(value: boolean): void;
  };
  getVerificationTarget(): Target | null;
  restoreFundSkill(id: string, target: Target | null): void;
  resizeInput(): void;
  input: Pick<HTMLTextAreaElement, 'scrollTop'>;
}

/** Only explicit, committed navigation parks a draft. First-send ID assignment
 * and repository refreshes must leave the live editor with its owner. */
export function createConversationDrafts({ state, editor, getVerificationTarget, restoreFundSkill, resizeInput, input }: DraftPorts) {
  function capture() {
    const quote = state.pageSelection?.source === 'conversation' ? state.pageSelection : null;
    const restored = state.restoredWebSelection ? state.webpageSelection : null;
    if (!editor.getValue() && !state.attachments.length && !quote && !restored && !state.videoDraft) return null;
    return {
      text: editor.snapshot(), image: editor.enabled, video: state.videoDraft,
      source: state.draftSource, direct: state.directModelRequest, command: state.rewoundCommand,
      target: state.draftPageTarget, attachments: state.attachments.slice(), quote, restored,
      fundSkill: state.fundSkillId, verification: getVerificationTarget(),
    };
  }
  type Draft = NonNullable<ReturnType<typeof capture>>;
  const drafts = new Map<string, Draft>();
  // Empty temporary conversations do not have a history row. Offer their
  // unsent text in an empty new chat, only on explicit user action.
  const chatDrafts: Draft[] = [];
  const fundDrafts: Draft[] = [];
  const pending = () => state.fundMode ? fundDrafts : chatDrafts;

  function apply(saved?: Draft) {
    editor.setImageMode(false);
    if (saved?.image) {
      editor.restore();
      editor.setImageMode(true);
    }
    editor.restore(saved?.text);
    state.draft = editor.getValue();
    state.draftRevision++;
    state.draftSource = saved?.source ?? null;
    state.directModelRequest = saved?.direct ?? '';
    state.videoDraft = saved?.video ?? null;
    state.rewoundCommand = saved?.command ?? null;
    state.draftPageTarget = saved?.target ?? null;
    state.attachments = saved?.attachments ?? [];
    // Live page selection still follows the page controls. A recalled snapshot
    // and annotations belong solely to the draft that captured them.
    if (state.restoredWebSelection || saved?.restored) {
      state.webpageSelection = saved?.restored ?? null;
      state.restoredWebSelection = Boolean(saved?.restored);
    }
    state.pageSelection = saved?.quote ?? state.webpageSelection;
    state.articleQuoteDraftOwnerId = saved?.quote ? state.conversation?.id : null;
    if (saved) state.contextUsageScope = 'preview';
    restoreFundSkill(saved?.fundSkill ?? '', saved?.verification ?? null);
    resizeInput();
    input.scrollTop = saved?.text.scrollTop ?? 0;
  }

  function leave() {
    const previous = state.conversation;
    const current = capture();
    if (previous?.id && (previous.messages.length || previous.storage !== 'temporary')) {
      if (current) drafts.set(previous.id, current);
      else drafts.delete(previous.id);
    } else if (current) pending().push(current);
    apply();
  }

  function enter() {
    const id = state.conversation?.id;
    const saved = id && drafts.get(id);
    if (!saved) return;
    drafts.delete(id);
    apply(saved);
  }

  function canResume() {
    return pending().length > 0 && !state.conversation?.messages.length && !state.conversation?.activeSkill
      && !state.attachments.length && !state.videoDraft && !state.pageSelection && !editor.getValue();
  }

  return {
    leave, enter, canResume,
    resume() {
      if (!canResume()) return false;
      apply(pending().pop());
      return true;
    },
    dispose() { drafts.clear(); chatDrafts.length = fundDrafts.length = 0; },
  };
}
