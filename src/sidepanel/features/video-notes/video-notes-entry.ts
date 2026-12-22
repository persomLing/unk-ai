import type { PageTarget } from '../../../types/domain.ts';
import type { VideoIllustrationMode, VideoRequest, VideoTarget } from './video-request.ts';

type EntryState = { ready?: boolean; pageEnabled?: boolean; target?: PageTarget | null; busy?: boolean; imageGenerationAvailable?: boolean };
type EntryPorts = {
  button: HTMLButtonElement; modeButton?: HTMLButtonElement | null;
  getState(): EntryState; submit(text: string, options: { pageCommand: VideoRequest; commandId: string }): unknown;
  onActivate?: ((selection: { target: VideoTarget; illustration: VideoIllustrationMode }) => unknown) | null;
  leaveAgent?(): void; getModeBlockReason?(): string; closeMenu?(): void; onNotice?(message: string, tone: 'info' | 'error'): void; createId?(): string;
};

import { parseVideoUrl, captureVideoRequest, VIDEO_ILLUSTRATION_MODES } from './video-request.ts';
import { IMAGE_MODEL_REQUIRED } from '../../../utils/image-generation-command.ts';

const MODE_LABELS = Object.freeze({ off: '配图·关', frame: '截帧', generate: '生图' });
const MODE_NAMES = Object.freeze({ off: '关', frame: '方案A·视频截帧', generate: '生成图片' });
const NON_GENERATING_MODES = VIDEO_ILLUSTRATION_MODES.filter(mode => mode !== 'generate');

export function videoNotesBlockReason({ ready, pageEnabled, target, busy }: EntryState = {}) {
  if (!ready) return '请等待侧栏准备完成。';
  if (!pageEnabled) return '请先选中当前页面。';
  if (!parseVideoUrl(target?.url)) return '请打开 B 站或 YouTube 视频页面。';
  if (busy) return '请等待当前任务完成或停止后，再整理视频笔记。';
  return '';
}

/** The menu only captures intent; the existing application owns the entire run.
 * The row-end mode button is a user opt-in for illustration; it never submits. */
export function createVideoNotesEntry({ button, modeButton, getState, submit, onActivate = null, leaveAgent = () => {},
  getModeBlockReason = () => '', closeMenu = () => {}, onNotice = () => {}, createId = () => crypto.randomUUID() }: EntryPorts) {
  let disposed = false, pending: object | null = null, mode: VideoIllustrationMode = 'off';
  function syncMode(state: EntryState) {
    if (mode === 'generate' && !state.imageGenerationAvailable) mode = 'off';
    const youtube = parseVideoUrl(state.target?.url)?.platform === 'youtube';
    if (!modeButton || disposed) return;
    modeButton.disabled = false;
    modeButton.textContent = MODE_LABELS[mode];
    modeButton.setAttribute('aria-pressed', String(mode !== 'off'));
    modeButton.setAttribute('aria-label', `视频配图方式：${MODE_NAMES[mode]}`);
    modeButton.title = `视频配图方式：${MODE_NAMES[mode]}（点击切换）${mode === 'frame' ? '。按原视频时间点独立取帧，视觉模型审阅通过后插入笔记' : ''}`
      + (youtube ? '。YouTube 截帧会临时静音播放，可能留下观看记录' : '')
      + (!state.imageGenerationAvailable ? '。配置生图模型后可选生图' : '');
  }
  function sync() {
    if (disposed) return;
    const state = getState(), reason = videoNotesBlockReason(state);
    const modeBlocked = !reason && !pending ? getModeBlockReason() : '';
    button.disabled = Boolean(reason || pending);
    button.setAttribute?.('aria-disabled', String(Boolean(modeBlocked)));
    button.title = reason || modeBlocked || '读取当前视频字幕，用中文整理笔记';
    syncMode(state);
  }
  async function activate() {
    if (disposed || pending) return;
    const state = getState(), reason = videoNotesBlockReason(state);
    if (reason) { onNotice(reason, 'info'); sync(); return; }
    const modeBlocked = getModeBlockReason();
    if (modeBlocked) { onNotice(modeBlocked, 'info'); sync(); return; }
    if (mode === 'generate' && !state.imageGenerationAvailable) {
      syncMode(state);
      onNotice(IMAGE_MODEL_REQUIRED, 'error');
      return;
    }
    syncMode(state);
    const operation = {};
    pending = operation;
    try {
      const pageCommand = captureVideoRequest({ kind: 'video-notes', version: 1, target: state.target!, illustration: mode });
      // This action disables itself immediately; close before the parent's
      // bubbling menu listener sees the now-disabled button.
      closeMenu(); sync();
      leaveAgent();
      if (typeof onActivate === 'function') {
        await onActivate({ target: pageCommand.target!, illustration: pageCommand.illustration });
        return;
      }
      if (pageCommand.illustration === 'frame') onNotice('笔记完成后会独立取帧，你可以继续观看。', 'info');
      await submit('整理当前视频的笔记', { pageCommand, commandId: createId() });
    } catch (error) { if (!disposed) onNotice((error as Error).message || '无法开始视频笔记。', 'error'); }
    finally { if (pending === operation) { pending = null; sync(); } }
  }
  const click = () => { void activate(); };
  const cycleMode = (event: MouseEvent) => {
    event.preventDefault(); event.stopPropagation();
    if (disposed) return;
    const state = getState();
    const modes = state.imageGenerationAvailable ? VIDEO_ILLUSTRATION_MODES : NON_GENERATING_MODES;
    mode = modes[(modes.indexOf(mode) + 1) % modes.length]!;
    syncMode(state);
  };
  button.addEventListener('click', click);
  modeButton?.addEventListener('click', cycleMode);
  sync();
  return Object.freeze({ sync, activate, getMode: () => mode,
    dispose() {
      if (disposed) return;
      disposed = true;
      button.removeEventListener('click', click);
      modeButton?.removeEventListener('click', cycleMode);
    } });
}
