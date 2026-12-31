import type { ConversationState } from '../../../app/conversation-service.ts';
import type { VideoDraft } from './composer-submission.ts';
import type { PastedTextSnapshot } from '../messages/pasted-text-draft.ts';

type Target = NonNullable<ConversationState['activePageSignal']>;
type State = Required<Pick<ConversationState, 'draft' | 'draftRevision' | 'draftSource' | 'directModelRequest'
  | 'rewoundCommand' | 'attachments' | 'pageSelection' | 'webpageSelection' | 'fundMode' | 'fundSkillId'>> & {
  suppressedWebSelection?: ConversationState['suppressedWebSelection'];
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
  getFundWorkflow(): string;
  restoreFundSkill(id: string, target: Target | null, workflow: string): void;
  resizeInput(): void;
  input: Pick<HTMLTextAreaElement, 'scrollTop'>;
}

/** Only explicit, committed navigation parks a draft. First-send ID assignment
 * and repository refreshes must leave the live editor with its owner. */
export function createConversationDrafts({ state, editor, getVerificationTarget, getFundWorkflow, restoreFundSkill, resizeInput, input }: DraftPorts) {
  function capture(restored: State['webpageSelection']) {
    const quote = state.pageSelection?.source === 'conversation' ? state.pageSelection : null;
    return {
      text: editor.snapshot(), image: editor.enabled, video: state.videoDraft,
      source: state.draftSource, direct: state.directModelRequest, command: state.rewoundCommand,
      target: state.draftPageTarget, attachments: state.attachments.slice(), quote, restored,
      fundSkill: state.fundSkillId, workflow: getFundWorkflow(), verification: getVerificationTarget(),
    };
  }
  type Draft = ReturnType<typeof capture>;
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
    restoreFundSkill(saved?.fundSkill ?? '', saved?.verification ?? null, saved?.workflow ?? '');
    resizeInput();
    input.scrollTop = saved?.text.scrollTop ?? 0;
  }

  function leave() {
    const previous = state.conversation;
    const restored = state.restoredWebSelection ? state.webpageSelection : null;
    const current = editor.getValue() || state.attachments.length || state.pageSelection?.source === 'conversation'
      || restored || state.videoDraft ? capture(restored) : null;
    if (previous?.id && (previous.messages.length || previous.storage !== 'temporary')) {
      if (current) drafts.set(previous.id, current);
      else drafts.delete(previous.id);
    } else if (current) pending().push(current);
    apply();
  }

  function hasContent() {
    return Boolean(editor.getValue() || state.attachments.length || state.pageSelection || state.webpageSelection
      || state.videoDraft || state.rewoundCommand || state.fundSkillId);
  }

  // A deliberate clear also dismisses live selections. Keep the snapshot only
  // in the existing undo action, never in the list of resumable drafts.
  function clear() {
    const web = state.pageSelection?.source === 'conversation' ? state.webpageSelection : state.pageSelection ?? state.webpageSelection;
    const saved = capture(web);
    if (web) state.suppressedWebSelection = web;
    state.webpageSelection = null;
    apply();
    const owner = state.conversation?.id;
    const revision = state.draftRevision;
    const valid = () => state.conversation?.id === owner && state.draftRevision === revision && !hasContent();
    return {
      valid,
      restore() {
        if (!valid()) return false;
        if (web) state.suppressedWebSelection = null;
        apply(saved);
        return true;
      },
    };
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
    leave, enter, canResume, hasContent, clear,
    resume() {
      if (!canResume()) return false;
      apply(pending().pop());
      return true;
    },
    dispose() { drafts.clear(); chatDrafts.length = fundDrafts.length = 0; },
  };
}
