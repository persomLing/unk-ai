import type { Message, PageCommandRequest } from '../../../types/domain.ts';

type CapturedVideoRequest = ReturnType<typeof captureVideoRequest>;
export interface RewoundCommand { version: number; conversationId: string; pageCommand: CapturedVideoRequest }
type StoredRewoundCommand = Omit<RewoundCommand, 'pageCommand'> & { pageCommand: PageCommandRequest };
interface DraftState {
  draft?: string;
  draftSource?: Parameters<typeof normalizeDraftSource>[0];
  conversation?: { id?: string } | null;
  rewoundCommand?: StoredRewoundCommand | null;
}
type DraftOptions = Partial<Record<'fromQueue' | 'pageCommand' | 'requestSource' | 'agentTask' | 'directModelRequest' | 'requirePage', unknown>>;

import { captureVideoRequest, parseVideoUrl } from '../video-notes/video-request.ts';
import { normalizeDraftSource } from '../welcome/draft-source.ts';

function capturePageCommand(request: PageCommandRequest | null | undefined): CapturedVideoRequest {
  if (request?.kind !== 'video-notes') throw new Error('这条提问的页面入口暂不支持恢复，请重新选择对应功能。');
  return captureVideoRequest(request);
}

/** An editable draft keeps its original command, not a global video mode. */
export function captureRewoundCommand(message: Pick<Message, 'pageCommand'> | null | undefined, conversationId: string): RewoundCommand | null {
  if (!message?.pageCommand) return null;
  return { version: 1, conversationId, pageCommand: capturePageCommand(message.pageCommand) };
}

export function rewoundCommandForDraft(state: DraftState, text = state.draft, options: DraftOptions = {}): RewoundCommand | null {
  const record = state.rewoundCommand;
  if (!record || record.conversationId !== state.conversation?.id || options.fromQueue
    || Object.hasOwn(options, 'pageCommand') || Object.hasOwn(options, 'requestSource')
    || options.agentTask === true || options.directModelRequest === true || options.requirePage === true
    || normalizeDraftSource(state.draftSource) || !String(text ?? '').trim()
    || String(text).trim() !== String(state.draft ?? '').trim()) return null;
  if (record.version !== 1) throw new Error('这条提问的页面入口记录版本不支持，请重新选择对应功能。');
  return { version: 1, conversationId: record.conversationId, pageCommand: capturePageCommand(record.pageCommand) };
}

export function rewoundCommandHint(record: RewoundCommand | null | undefined, hasTranscript?: boolean): string {
  if (!record) return '';
  const request = record.pageCommand;
  if (request.rejectionReason) return '视频笔记 · 原请求未能执行';
  const video = parseVideoUrl(request.target?.url);
  if (!video) return '视频笔记 · 原视频地址不可用';
  const mode = { off: '', frame: ' · 截帧', generate: ' · 生图' }[request.illustration as 'off' | 'frame' | 'generate'];
  const evidence = request.frameFallback ? (hasTranscript ? '使用已识别画面' : '未保存画面识别资料') : (hasTranscript ? '使用原视频字幕' : '读取原视频字幕');
  if (video.platform === 'youtube') return `视频笔记 · YouTube${mode} · ${evidence}`;
  return `视频笔记 · P${video.part}${mode || ''} · ${evidence}`;
}
