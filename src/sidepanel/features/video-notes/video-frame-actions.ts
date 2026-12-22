import type { Conversation, Message, PageTarget, TurnRef } from '../../../types/domain.ts';
import type { UnavailableVideo, VideoRequest } from './video-request.ts';

type FrameAction = NonNullable<Message['preparationAction']>;
type Recovery = { partial: boolean; continue: boolean };
type RecoveryRef = Omit<Pick<TurnRef, 'conversationId' | 'userId' | 'turnId'>, 'turnId'> & { turnId?: string };
type GetRecovery = (ref: RecoveryRef, offer?: UnavailableVideo) => Recovery | null;
type FrameActionState = { actions: FrameAction[]; hideRetry?: true; request?: VideoRequest };
type FrameOfferOwner = Pick<TurnRef, 'conversationId' | 'assistantId' | 'runId'>;
type FrameRunEvent = { type: string; status?: string; conversationId?: string | null; assistantId?: string | null; runId?: string | null };
type FrameConfirmation = { confirmed: boolean; remember: boolean };
type FrameActionPorts = {
  dialog: HTMLDialogElement; getConversation(): Conversation | null | undefined;
  getState(): { ready?: boolean; busy?: boolean; supportsVision?: boolean; pageEnabled?: boolean; pagePreference?: boolean; target?: PageTarget | null };
  queryActiveTarget(): Promise<PageTarget | null>;
  getRecovery: GetRecovery;
  regenerate(assistantId: string, options: { preparationAction: FrameAction }): unknown;
  leaveAgent(): void; notify(message: string, tone: 'error'): void;
};

import { assertPageTarget } from '../../../utils/page-target.ts';
import { awaitWithTimeout } from '../../../utils/abortable.ts';
import { captureVideoRequest, hasVideoTranscript, validateVideoResult } from './video-request.ts';
import { canScanFrames } from './video-scan-protocol.ts';
import { VIDEO_FRAME_LABEL } from './video-notes-command.ts';

const LABELS = Object.freeze({ scan: VIDEO_FRAME_LABEL, partial: '先用已扫描画面整理', continue: '继续扫描' });

function frameActionState(message: Message | null | undefined, conversation: Conversation | null | undefined, getRecovery: GetRecovery): FrameActionState | null {
  if (message?.role !== 'assistant' || !conversation || message.videoNotesVersion !== 1) return null;
  const index = conversation.messages.findIndex(item => item.id === message.id);
  const user = index > 0 ? conversation.messages[index - 1] : null;
  if (user?.role !== 'user' || (message.turnId && message.turnId !== user.turnId)) return null;
  try {
    const request = captureVideoRequest(user.pageCommand);
    if (request.frameFallback) {
      if (hasVideoTranscript(user.attachments)) return null;
      const recoverable = (message.status === 'complete' && message.videoNotesOutcome === 'scan-interrupted') || message.status === 'error';
      const recovery = recoverable && getRecovery({ conversationId: conversation.id, userId: user.id, turnId: user.turnId }, request.frameOffer);
      return { hideRetry: true, request, actions: recovery ? (['partial', 'continue'] as const).filter(action => recovery[action]) : [] };
    }
    if (message.status !== 'complete' || message.videoNotesOutcome !== 'unavailable') return null;
    const offer = validateVideoResult(message.videoFrameOffer, request.target);
    if (offer.kind !== 'unavailable' || !canScanFrames(offer.reason)) return null;
    return { actions: ['scan'], request: captureVideoRequest({ ...request, frameFallback: true, frameOffer: offer }) };
  } catch { return null; }
}

export function videoFrameActionsFor(message: Message | null | undefined, conversation: Conversation | null | undefined, getRecovery: GetRecovery) {
  const state = frameActionState(message, conversation, getRecovery);
  return state ? { hideRetry: state.hideRetry, buttons: state.actions.map(action => ({ action: `video-frame-${action}`, label: LABELS[action] })) } : null;
}

function matchesLatestOffer(conversation: Conversation | null | undefined, owner: FrameOfferOwner): boolean {
  const latest = conversation?.messages.at(-1);
  return conversation?.id === owner.conversationId && latest?.role === 'assistant' && latest.id === owner.assistantId
    && latest.runId === owner.runId && latest.terminalRunId === owner.runId && latest.status === 'complete'
    && latest.videoNotesVersion === 1 && latest.videoNotesOutcome === 'unavailable' && Boolean(latest.videoFrameOffer);
}

function scanConsentKey(offer?: UnavailableVideo): string | null {
  const video = offer?.video;
  if (video?.platform === 'youtube') return `youtube:${video.videoId}`;
  if (video?.bvid) return `bvid:${video.bvid}`;
  return video?.aid ? `aid:${video.aid}` : null;
}

function assertScanTarget(expected: PageTarget, observed: PageTarget | null | undefined): void {
  assertPageTarget({ tabId: expected.tabId, url: expected.url }, observed ?? {});
  if (observed?.documentId) assertPageTarget(expected, observed);
}

export function createVideoFrameActions({ dialog, getConversation, getState, queryActiveTarget, getRecovery, regenerate,
  leaveAgent, notify }: FrameActionPorts) {
  const autoConsentKeys = new Set<string>();
  const autoTriggeredIds = new Set<string>();
  const lifetime = new AbortController();
  let pending = false;

  function capture(conversation: Conversation | null | undefined, assistantId: string, action: FrameAction) {
    const message = conversation?.messages.find(item => item.id === assistantId);
    const data = frameActionState(message, conversation, getRecovery);
    if (!data?.actions.includes(action)) throw new Error('这条消息没有可用的画面扫描资料，请回原视频重新读取。');
    const state = getState();
    if (!state.ready || state.busy) throw new Error('请等待当前任务完成或停止后再识别画面。');
    if (!state.supportsVision) throw new Error('请先在设置中配置并选择支持图片输入的视觉模型。');
    if (action === 'scan') {
      if (!state.pageEnabled) throw new Error('请回到原视频并开启“基于当前页”。');
      assertScanTarget(data.request!.target!, state.target);
    } else if (action === 'continue' && !state.pagePreference) throw new Error('请先开启“基于当前页”，再继续扫描。');
    return { data, runId: message!.runId };
  }

  async function verifyActiveTarget(target: PageTarget): Promise<void> {
    const observed = await awaitWithTimeout(queryActiveTarget(), { signal: lifetime.signal, timeoutMs: 3000 });
    assertScanTarget(target, observed);
  }

  function confirm(action: FrameAction, youtube: boolean): Promise<FrameConfirmation> {
    dialog.querySelector('h2')!.textContent = LABELS[action];
    const scan = dialog.querySelector<HTMLElement>('[data-frame-consent-scan]')!;
    scan.hidden = action === 'partial';
    scan.textContent = youtube
      ? '在临时静音标签页播放原 YouTube 视频，可能留下观看记录并消耗流量。单次最多扫描 10 分钟。请勿切到临时页，任务结束后会自动关闭。'
      : '独立下载 B 站视频分片，不暂停或跳转播放器。单次扫描最多下载约 192 MiB，通常需几十秒到数分钟。';
    dialog.querySelector<HTMLElement>('[data-frame-consent-resume]')!.hidden = youtube || action !== 'continue';
    const remember = dialog.querySelector<HTMLElement>('[data-frame-consent-remember]')!;
    const checkbox = remember.querySelector('input')!;
    remember.hidden = action !== 'scan';
    checkbox.checked = false;
    dialog.returnValue = '';
    return new Promise((resolve, reject) => {
      const close = () => resolve({ confirmed: dialog.returnValue === 'start', remember: action === 'scan' && checkbox.checked });
      dialog.addEventListener('close', close, { once: true });
      try { dialog.showModal(); }
      catch (error) { dialog.removeEventListener('close', close); reject(error); }
    });
  }

  async function activate(assistantId: string, action: FrameAction, automatic?: FrameOfferOwner) {
    if (pending || lifetime.signal.aborted) return;
    pending = true;
    let reportError = !automatic;
    try {
      const original = getConversation();
      if (automatic && !matchesLatestOffer(original, automatic)) return;
      const initial = capture(original, assistantId, action);
      const target = action === 'scan' ? initial.data.request!.target! : null;
      const key = action === 'scan' ? scanConsentKey(initial.data.request?.frameOffer) : null;
      const currentConversation = () => {
        const current = getConversation();
        if (lifetime.signal.aborted || current?.id !== original?.id || (automatic && !matchesLatestOffer(current, automatic))) return null;
        const message = current?.messages.find(item => item.id === assistantId);
        return message && message.runId === initial.runId ? current : null;
      };
      if (target) {
        await verifyActiveTarget(target);
        const current = currentConversation();
        if (!current) return;
        assertPageTarget(target, capture(current, assistantId, action).data.request!.target!);
      }
      reportError = true;
      const choice = key && autoConsentKeys.has(key) ? null : await confirm(action, initial.data.request?.frameOffer?.video.platform === 'youtube');
      if (choice?.confirmed === false || !currentConversation()) return;
      if (target && choice) await verifyActiveTarget(target);
      const current = currentConversation();
      if (!current) return;
      const { data } = capture(current, assistantId, action);
      if (target) assertPageTarget(target, data.request!.target!);
      if (key && choice?.remember) autoConsentKeys.add(key);
      leaveAgent();
      await regenerate(assistantId, { preparationAction: action });
    } catch (error) { if (reportError && !lifetime.signal.aborted) notify((error as Error).message || '无法开始画面识别。', 'error'); }
    finally { pending = false; }
  }

  function onTerminal({ type, status, conversationId, assistantId, runId }: FrameRunEvent) {
    if (lifetime.signal.aborted || type !== 'run:terminal' || status !== 'completed' || !conversationId || !assistantId || !runId) return;
    const id = JSON.stringify([conversationId, assistantId, runId]);
    if (autoTriggeredIds.has(id)) return;
    autoTriggeredIds.add(id);
    const owner = { conversationId, assistantId, runId };
    if (!matchesLatestOffer(getConversation(), owner)) return;
    // The unavailable reply emits its terminal event before releasing the submission lock.
    queueMicrotask(() => { void activate(assistantId, 'scan', owner); });
  }

  return Object.freeze({ activate, onTerminal, dispose() {
    lifetime.abort();
    autoConsentKeys.clear();
    autoTriggeredIds.clear();
    if (dialog.open) dialog.close();
  } });
}
