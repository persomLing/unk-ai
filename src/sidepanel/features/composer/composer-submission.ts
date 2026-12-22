import type { ConversationState, SubmissionOptions } from '../../../app/conversation-service.ts';
import type { Selection } from '../../../utils/selection.ts';
import type { VideoIllustrationMode, VideoRequest } from '../video-notes/video-request.ts';
import type { ReadableTab } from '../page-reading/page-control-state.ts';
import type { createPageQuestionChoice } from '../page-reading/page-question-choice.ts';

import { directImageForMessage } from '../../../utils/image-generation-command.ts';
import { createRegenerateAction } from '../history/history-message-actions.ts';
import { rewoundCommandForDraft } from '../messages/rewound-command.ts';
import { isReadablePageUrl } from '../page-reading/page-control-state.ts';
import { needsPageQuestionChoice } from '../page-reading/page-question-choice.ts';
import { parseVideoUrl } from '../video-notes/video-request.ts';
import { parseVideoDraftIntent } from '../video-notes/video-draft-plan.ts';
import { VIDEO_NOTES_LABEL } from '../video-notes/video-notes-command.ts';
import { normalizeDraftSource } from '../welcome/draft-source.ts';

export type VideoDraft = { target: ReadableTab | null; illustration: VideoIllustrationMode; explicitTarget?: true; splitQueueItem?: true };
type RejectedVideoDraft = Extract<ReturnType<typeof parseVideoDraftIntent>, { ok: false }>;
type ComposerSubmissionState = ConversationState & { videoDraft?: VideoDraft | null };
type ComposerSubmissionPorts = {
  state: ComposerSubmissionState;
  pastedText: { enabled: boolean; getValue(): string; getPrompt(): string; setValue(value: string): void };
  summarizePage(options: { fromSlash: boolean }): unknown;
  getFundModeUi(): { ensureConfigured?(signal: AbortSignal): unknown; setSkill?(skill: string): void } | null | undefined;
  getAgentSlot(): { isMode(): boolean } | null | undefined;
  agentTaskRestart: { isPending(): boolean };
  historyMutationBusy(): boolean;
  toast(message: string, tone?: string): void;
  pageQuestionChoice: Pick<ReturnType<typeof createPageQuestionChoice>, 'clear' | 'offer'>;
  pageQuestionChoiceNeeded?: typeof needsPageQuestionChoice;
  activeChatProfile(): unknown;
  resizeInput(): void;
  updateComposer(): void;
  makeId(): string;
  conversations: { sendMessage(text: string, options: SubmissionOptions): unknown; regenerate(assistantId: string): unknown };
};

/** Routes composer intent through the existing conversation service. */
export function createComposerSubmission({ state, pastedText, summarizePage, getFundModeUi, getAgentSlot,
  agentTaskRestart, historyMutationBusy, toast, pageQuestionChoice, pageQuestionChoiceNeeded = needsPageQuestionChoice,
  activeChatProfile, resizeInput, updateComposer, makeId, conversations }: ComposerSubmissionPorts) {
  async function sendMessage(text = pastedText.getValue(), options: SubmissionOptions = {}) {
    const summaryDraft = pastedText.enabled && text === pastedText.getValue() ? pastedText.getPrompt() : text;
    if (!options.fromQueue && !options.requirePage && !options.pageCommand && /^\/sum$/i.test(String(summaryDraft).trim())) {
      return summarizePage({ fromSlash: true });
    }
    if (!options.fromQueue && !options.requirePage && state.pageSelection?.source === 'conversation') {
      const webSelection = state.webpageSelection?.text ? state.webpageSelection : null;
      if (webSelection) {
        const cloneSelection = <Value extends Selection>(value: Value): Value => (typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value)));
        options = {
          ...options,
          selection: { ...cloneSelection(state.pageSelection), webpageSelection: cloneSelection(webSelection) },
          agentTask: false,
        };
      } else {
        options = { ...options, directModelRequest: true, pageContextEnabled: false,
          agentTask: false, pageTargetPromise: Promise.resolve(null) };
      }
    }
    if (agentTaskRestart.isPending()) { toast('正在准备重新开始任务，请先停止或等待完成。'); return; }
    if (historyMutationBusy()) { toast('正在整理历史对话，请稍后发送。'); return; }
    if (state.preparingAttachments) { toast('请先完成图片选择，或取消后再发送。'); return; }
    if ((options.agentTask || getAgentSlot()?.isMode()) && (state.disablePageContext
      || normalizeDraftSource(state.draftSource) || !isReadablePageUrl(state.activePageSignal?.url))) {
      toast('请先开启“基于当前页”，再使用页面操作。');
      return;
    }
    state.draft = pastedText.getValue();
    if (!options.fromQueue && !options.pageCommand && state.videoDraft) {
      const draftVideo = state.videoDraft;
      const plan = parseVideoDraftIntent(text, { baseTarget: draftVideo.target, illustration: draftVideo.illustration,
        explicitTarget: draftVideo.explicitTarget, splitQueueItem: draftVideo.splitQueueItem });
      if (plan.ok && state.disablePageContext && plan.items.some(item => !item.pageCommand.explicitTarget)) {
        toast('请先选中原视频页面并开启页面读取，再使用视频笔记。');
        return;
      }
      state.videoDraft = null;
      pastedText.setValue('');
      state.draft = '';
      state.draftSource = null;
      state.rewoundCommand = null;
      pageQuestionChoice.clear();
      resizeInput();
      updateComposer();
      if (!plan.ok) {
        return conversations.sendMessage(String(text ?? '').trim() || VIDEO_NOTES_LABEL, {
          pageCommand: {
            kind: 'video-notes',
            version: 1,
            ...((plan as RejectedVideoDraft).fallbackTarget ? { target: (plan as RejectedVideoDraft).fallbackTarget } : {}),
            explicitTarget: true,
            illustration: 'off',
            rejectionReason: (plan as RejectedVideoDraft).rejectionReason,
          } as VideoRequest,
          commandId: makeId(),
          fromComposerVideoMode: true,
        });
      }
      if (plan.items[0]?.pageCommand?.illustration === 'frame') {
        toast(parseVideoUrl(plan.items[0].pageCommand.target?.url)?.platform === 'youtube'
          ? '笔记完成后会在临时静音标签页截帧，可能留下 YouTube 观看记录。' : '笔记完成后会独立取帧，你可以继续观看。', 'info');
      }
      const firstPromise = conversations.sendMessage(plan.items[0]!.text, {
        pageCommand: plan.items[0]!.pageCommand,
        displayContent: plan.items[0]!.displayContent,
        commandId: makeId(),
        fromComposerVideoMode: true,
      });
      for (const item of plan.items.slice(1)) {
        void conversations.sendMessage(item.text, {
          pageCommand: item.pageCommand,
          displayContent: item.displayContent,
          commandId: makeId(),
          preserveComposerDraft: true,
        });
      }
      return firstPromise;
    }
    const restoredCommand = rewoundCommandForDraft(state, text, options);
    const webSelectionForChoice = state.webpageSelection?.text ? state.webpageSelection : null;
    const choiceSelection = state.pageSelection?.source === 'conversation' && webSelectionForChoice
      ? { ...state.pageSelection, webpageSelection: webSelectionForChoice }
      : (state.pageSelection || webSelectionForChoice);
    if (state.ready && activeChatProfile() && !options.fromQueue && !options.requirePage && !Object.hasOwn(options, 'pageContextEnabled')
      && !restoredCommand && !directImageForMessage({ content: text })
      && pageQuestionChoiceNeeded({ question: text, enabled: !state.disablePageContext,
        active: state.activePageSignal, messages: state.conversation?.messages,
        attachments: state.attachments, selection: choiceSelection,
        independent: Boolean(normalizeDraftSource(state.draftSource)) || options.directModelRequest === true
          || state.directModelRequest === String(text).trim(), agentMode: Boolean(options.agentTask || getAgentSlot()?.isMode()) })) {
      pageQuestionChoice.offer(text, options);
      return;
    }
    pageQuestionChoice.clear();
    if (!options.fromQueue && state.fundMode && !options.agentTask && !options.pageCommand && !restoredCommand) {
      const selected = state.fundSkillId;
      options = {
        ...options, commandId: options.commandId || makeId(),
        fundMode: true, fundSkillId: options.fundSkillId ?? selected ?? '',
        prepareFund: async signal => {
          const configured = await getFundModeUi()?.ensureConfigured?.(signal);
          signal.throwIfAborted();
          if (!configured) throw new Error('尚未检测到可用的盈米 MCP 密钥，请在设置页「基金研究」填写个人密钥，或检查账号后台默认盈米配置。');
        },
        onFundConsumed: () => {
          if (selected && state.fundSkillId === selected) getFundModeUi()?.setSkill?.('');
        },
        onFundRestored: () => {
          if (selected && state.fundMode && !state.fundSkillId) getFundModeUi()?.setSkill?.(selected);
        },
      };
    }
    return conversations.sendMessage(text, options);
  }

  const regenerate = createRegenerateAction({ isHistoryBusy: historyMutationBusy, agentTaskRestart,
    regenerateReply: id => conversations.regenerate(id), toast });

  return { sendMessage, regenerate };
}
