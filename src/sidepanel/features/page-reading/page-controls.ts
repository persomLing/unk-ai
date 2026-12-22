import type { ConversationState } from '../../../app/conversation-service.ts';
import type { PageTarget } from '../../../types/domain.ts';
import type { VideoDraft } from '../composer/composer-submission.ts';
import type { ReadableTab } from './page-control-state.ts';
import type { PageReadActivity } from './page-read-state.ts';

import { normalizePageContext } from '../../../utils/reading-context.ts';
import { normalizeDraftSource } from '../welcome/draft-source.ts';
import { rewoundCommandForDraft, rewoundCommandHint } from '../messages/rewound-command.ts';
import { parseVideoUrl } from '../video-notes/video-request.ts';
import { parseVideoDraftIntent } from '../video-notes/video-draft-plan.ts';
import { hasVideoTranscript } from '../video-notes/video-request.ts';
import { isReadablePageUrl, pageContextEnabledForNavigation, pageControlState, pageFaviconUrl } from './page-control-state.ts';
import { pageSelectionBelongsToTab } from './page-selection-sync.ts';

type PageControlState = ConversationState & {
  draftPageTarget?: PageTarget | null;
  videoDraft?: VideoDraft | null;
  restoredWebSelection?: boolean;
};
type SyncPort = { sync(): void };
type PageControlsPorts = {
  state: PageControlState;
  input: HTMLTextAreaElement | null;
  document: Document;
  find(selector: string): HTMLElement | null | undefined;
  pastedText: { enabled: boolean; getValue(): string; getPrompt(): string };
  getAgentSlot(): { isMode(): boolean; isBusy(): boolean; stop(reason: string): Promise<unknown>; setMode(enabled: boolean): void } | null | undefined;
  agentTaskRestart: { isPending(): boolean; cancel(): void };
  composition: { status(slot: 'agent'): { status: string } | null | undefined };
  composerModeBlockReason?: (mode: 'agent') => string;
  conversations: { cancelPagePreparation(): unknown };
  pageQuestionChoice: { clear(): void; refresh(): void };
  pageReadState: { current(): PageReadActivity | null | undefined };
  visualPreparation: { cancel(): void };
  getComposerAddMenu(): SyncPort | null | undefined;
  getVideoNotesEntry(): SyncPort | null | undefined;
  getVideoTimestampNavigation(): SyncPort | null | undefined;
  markActiveTabResolved(): void;
  updateComposer(): void;
  renderQueueBar(): void;
  processQueue(): unknown;
  renderPageSelection(): void;
  renderWelcomePrompts(): void;
  toast(message: string, tone?: string): void;
  icon(name: string): string;
};

export function createPageControls({ state, input, document, find, pastedText, getAgentSlot, agentTaskRestart, composition,
  composerModeBlockReason, conversations, pageQuestionChoice, pageReadState, visualPreparation, getComposerAddMenu,
  getVideoNotesEntry, getVideoTimestampNavigation, markActiveTabResolved, updateComposer, renderQueueBar, processQueue,
  renderPageSelection, renderWelcomePrompts, toast, icon }: PageControlsPorts) {
  const $ = <ElementType extends HTMLElement = HTMLElement>(selector: string) => find(selector) as ElementType | null | undefined;
  const modeHint = $('#composer-mode-hint');
  const modeHintText = $('#composer-mode-hint-text');
  const clearRewoundCommand = $<HTMLButtonElement>('#clear-rewound-command');
  clearRewoundCommand?.addEventListener('click', () => {
    if (!rewoundCommandForDraft(state, pastedText.getValue())) return;
    state.rewoundCommand = null;
    state.draftPageTarget = null;
    updateComposer();
    input?.focus({ preventScroll: true });
  });

  function setPageMode(enabled: boolean) {
    const agentSlot = getAgentSlot();
    state.pageContextPreference = enabled;
    state.disablePageContext = !enabled || !state.activePageSignal;
    if (!enabled && agentTaskRestart.isPending()) agentTaskRestart.cancel();
    if (enabled) state.draftSource = null;
    if (state.disablePageContext && (agentSlot?.isMode() || agentSlot?.isBusy())) {
      // stop revokes the current owner synchronously; cleanup keeps its captured task.
      void agentSlot!.stop('已关闭“基于当前页”，页面操作已停止。').catch(() => toast('页面操作停止失败，请检查任务状态。', 'error'));
      agentSlot!.setMode(false);
    }
    if (state.disablePageContext) conversations.cancelPagePreparation();
    updateComposer();
    renderQueueBar();
    if (!state.disablePageContext) void processQueue();
  }

  function updatePageToolbar() {
    const agentSlot = getAgentSlot();
    const page = normalizePageContext((state.pendingPage || state.conversation?.pageContext) as Parameters<typeof normalizePageContext>[0]);
    const active = state.activePageSignal;
    const draftSource = normalizeDraftSource(state.draftSource);
    const restoredCommand = rewoundCommandForDraft(state, pastedText.getValue());
    const imageMode = pastedText.enabled;
    const pageEnabled = !state.disablePageContext && !draftSource && !imageMode;
    pageQuestionChoice.refresh();
    if (!pastedText.getValue().trim()) state.draftPageTarget = null;
    const draftPageChanged = Boolean(state.draftPageTarget && active
      && (state.draftPageTarget.url !== active.url || state.draftPageTarget.tabId !== active.tabId));
    const disabled = Boolean(state.generatingId) || state.isSubmitting || state.compressing || state.preparingAttachments
      || Boolean(agentSlot?.isBusy()) || Boolean(agentSlot?.isMode());
    const summarizeBtn = $<HTMLButtonElement>('#summarize-page');
    if (summarizeBtn) {
      summarizeBtn.disabled = disabled || state.disablePageContext || !active;
      summarizeBtn.title = state.disablePageContext ? '请先开启输入框中的页面读取开关' : '读取并总结当前页面';
      const hint = summarizeBtn.querySelector('small');
      if (hint) hint.textContent = state.disablePageContext ? '页面读取已关闭，开启后可总结' : '快速了解内容和重点';
    }
    const latestRead = pageReadState.current();
    const activity = (latestRead?.target as (ReadableTab & { conversationId?: string }) | undefined)?.conversationId === state.conversation?.id ? latestRead : null;
    const control = pageControlState({ active, page, enabled: pageEnabled, activity, draftPageChanged });
    const pageToggle = $<HTMLInputElement>('#composer-page-toggle');
    if (pageToggle) pageToggle.checked = pageEnabled;
    if (pageToggle) pageToggle.disabled = false;
    const pageControl = $('#composer-page-control');
    if (pageControl) pageControl.hidden = imageMode || !control.available;
    const modes = $('#composer-modes');
    if (modes) modes.hidden = !control.available || !pageEnabled;
    const agentToggle = $<HTMLButtonElement>('#agent-toggle');
    if (agentToggle) {
      const availability = composition.status('agent');
      const agentMode = Boolean(agentSlot?.isMode());
      const agentConflict = !agentMode && composerModeBlockReason ? composerModeBlockReason('agent') : '';
      agentToggle.disabled = !state.ready || Boolean(state.generatingId) || state.isSubmitting || state.compressing
        || Boolean(agentSlot?.isBusy()) || availability!.status !== 'ready' || !control.available || !pageEnabled;
      agentToggle.setAttribute('aria-pressed', String(agentMode));
      agentToggle.setAttribute('aria-disabled', String(Boolean(!agentToggle.disabled && agentConflict)));
      $('#attach-button')?.classList.toggle('is-active', agentMode);
      agentToggle.title = agentConflict || (availability!.status === 'ready' ? (agentMode ? '关闭页面操作' : '页面操作')
        : availability!.status === 'initializing' ? '页面操作正在初始化' : '页面操作暂不可用，请重新打开侧栏');
    }
    const iconContainer = $('#composer-page-icon');
    const favicon = control.available ? pageFaviconUrl(active) : '';
    if (iconContainer && iconContainer.dataset.favicon !== favicon) {
      iconContainer.dataset.favicon = favicon;
      iconContainer.innerHTML = icon('globe');
      if (favicon) {
        const fallback = iconContainer.firstElementChild;
        const img = document.createElement('img');
        img.className = 'page-pill-fav';
        img.alt = '';
        img.referrerPolicy = 'no-referrer';
        img.hidden = true;
        img.addEventListener('load', () => { img.hidden = false; fallback?.setAttribute('hidden', ''); });
        img.addEventListener('error', () => img.remove(), { once: true });
        img.src = favicon;
        iconContainer.append(img);
      }
    }
    const pill = $('#composer-page-pill');
    if (pill) {
      pill.title = control.title + '\n' + control.url + '\n' + control.status;
      pill.classList.toggle('is-off', !pageEnabled);
      pill.classList.toggle('is-changed', control.changed && pageEnabled);
    }
    const name = $('#composer-page-name');
    if (name) name.textContent = control.available ? control.title : '当前网页';
    const modeLabel = $('#composer-page-mode');
    if (modeLabel) modeLabel.textContent = control.label;
    const status = $('#composer-page-status');
    if (status) {
      status.hidden = !control.available || !pageEnabled || Boolean(agentSlot?.isMode());
      status.classList.toggle('sr-only', !control.showStatus);
      status.textContent = control.status;
      status.classList.toggle('is-error', pageEnabled && activity?.status === 'failed'
        && activity?.target?.url === active?.url);
      status.title = control.title + '\n' + control.url;
    }
    const agentModeActive = Boolean(agentSlot?.isMode() && pageEnabled && control.available);
    const agentModeEl = $('#composer-agent-mode');
    if (agentModeEl) agentModeEl.hidden = !agentModeActive;
    if (modeHint && modeHintText) {
      const text = restoredCommand ? rewoundCommandHint(restoredCommand, hasVideoTranscript(state.attachments)) : draftSource
        ? `独立话题 · ${draftSource.label} · 本轮不携带当前网页`
        : '';
      if (modeHintText.textContent !== text) modeHintText.textContent = text;
      modeHint.hidden = !text;
      if (clearRewoundCommand) clearRewoundCommand.hidden = !restoredCommand;
    }
    getComposerAddMenu()?.sync();
    getVideoNotesEntry()?.sync();
    const videoDraft = state.videoDraft;
    const videoMode = Boolean(videoDraft);
    const videoPlan = videoDraft
      ? parseVideoDraftIntent(pastedText.getPrompt(), { baseTarget: videoDraft.target, illustration: videoDraft.illustration,
        explicitTarget: videoDraft.explicitTarget, splitQueueItem: videoDraft.splitQueueItem })
      : null;
    const videoModeEl = $('#composer-video-mode');
    if (videoModeEl) {
      videoModeEl.hidden = !videoMode;
      videoModeEl.classList.toggle('is-warning', Boolean(videoPlan?.warning));
    }
    const videoScopeEl = $('#composer-video-scope');
    if (videoScopeEl) {
      videoScopeEl.textContent = videoPlan?.pillHint || '';
      videoScopeEl.title = videoPlan?.pillHint || '';
    }
    if (input && state.ready) input.placeholder = imageMode ? (state.attachments.some(item => item.type === 'image') ? '描述想怎样修改参考图…' : '描述要生成的图片…')
      : videoDraft && parseVideoUrl(videoDraft.target?.url)?.platform === 'youtube'
        ? '留空整理当前 YouTube 视频，或补充要求、粘贴视频链接'
      : videoMode ? '留空整理当前集；例：“69-71”合并，“69-71依次总结”排队，或粘贴 B 站、YouTube 链接'
      : draftSource ? '编辑独立话题…（本轮不携带当前网页）'
      : restoredCommand ? '编辑原视频的笔记要求…'
      : agentSlot?.isMode() ? '描述要在当前页面完成的任务…' : !active || state.disablePageContext ? '输入问题…' : '针对当前页提问…';

  }

  function activePageSignal(tab?: ReadableTab | null): ReadableTab | null {
    if (!isReadablePageUrl(tab?.url)) return null;
    return {
      tabId: tab!.id,
      windowId: tab!.windowId,
      url: tab!.url,
      documentId: tab!.documentId,
      title: String(tab!.title || '').trim(),
      favIconUrl: tab!.favIconUrl || '',
    };
  }

  function syncActivePageSignal(tab: ReadableTab | null | undefined = null) {
    markActiveTabResolved();
    const next = activePageSignal(tab);
    if (state.activePageSignal?.tabId !== next?.tabId || state.activePageSignal?.url !== next?.url
      || state.activePageSignal?.documentId !== next?.documentId) visualPreparation.cancel();
    const enabled = pageContextEnabledForNavigation(state.activePageSignal, next, state.pageContextPreference);
    state.disablePageContext = !enabled;
    const toggle = $<HTMLInputElement>('#composer-page-toggle');
    if (toggle) toggle.checked = enabled;
    state.activePageSignal = next;
    const invalidWeb = !state.restoredWebSelection && state.webpageSelection && !pageSelectionBelongsToTab(state.webpageSelection, next);
    const invalidPage = !state.restoredWebSelection && state.pageSelection && state.pageSelection.source !== 'conversation'
      && !pageSelectionBelongsToTab(state.pageSelection, next);
    if (invalidWeb || invalidPage) {
      if (invalidWeb) state.webpageSelection = null;
      if (invalidPage) state.pageSelection = null;
      renderPageSelection();
      updateComposer();
    }
    getVideoTimestampNavigation()?.sync();
    renderWelcomePrompts();
    return next;
  }

  return { setPageMode, updatePageToolbar, syncActivePageSignal };
}
