import type { BoundVideoTarget } from '../sidepanel/features/video-notes/video-request.ts';
import { videoError } from '../sidepanel/features/video-notes/video-request.ts';
import { isYouTubeFramePage } from '../sidepanel/features/video-notes/video-scan-protocol.ts';
import { awaitWithTimeout, awaitWithAbort } from '../utils/abortable.ts';
import { assertPageTarget } from '../utils/page-target.ts';

type HostApi = Pick<typeof chrome, 'tabs' | 'scripting'>;
const lost = () => videoError('VIDEO_SCAN_HOST_LOST', 'YouTube 临时取帧页已关闭或已切换。');

export async function verifyYouTubeSource(api: HostApi, target: BoundVideoTarget, signal: AbortSignal, timeoutMs: number) {
  signal.throwIfAborted();
  const frames = await awaitWithTimeout(api.scripting.executeScript({
    target: { tabId: target.tabId, documentIds: [target.documentId] },
    world: 'ISOLATED', injectImmediately: true, func: () => location.href,
  }), { signal, timeoutMs });
  signal.throwIfAborted();
  const frame = frames.find(item => item.frameId === 0);
  assertPageTarget(target, { tabId: target.tabId, url: frame?.result, documentId: frame?.documentId });
}

// The source player is never a decoder host. A switched or repurposed tab belongs to the user.
export async function openYouTubeFrameHost(api: HostApi, videoId: string, signal: AbortSignal, timeoutMs: number, onLost: () => void) {
  const url = 'https://www.youtube.com/watch?v=' + videoId + '#unk-ai-frames-' + crypto.randomUUID();
  if (!isYouTubeFramePage(url, videoId)) throw lost();
  const blank = 'about:blank' + new URL(url).hash;
  let adopted = false, tabId: number | undefined;
  const owned = (tab: chrome.tabs.Tab) => !adopted && !tab.active && [blank, url].includes(tab.pendingUrl || tab.url || '');
  const remove = async (id: number) => {
    const tab = await awaitWithTimeout(api.tabs.get(id), { timeoutMs });
    if (owned(tab)) await awaitWithTimeout(api.tabs.remove(id), { timeoutMs });
  };
  const takeOver = () => { adopted = true; onLost(); };
  const activated = (info: chrome.tabs.OnActivatedInfo) => { if (info.tabId === tabId) takeOver(); };
  const updated = (id: number, change: chrome.tabs.OnUpdatedInfo) => {
    if (id === tabId && ((change.url && change.url !== blank && change.url !== url) || change.mutedInfo?.muted === false)) takeOver();
  };
  const removed = (id: number) => { if (id === tabId) takeOver(); };
  let monitor: ReturnType<typeof setInterval> | undefined;
  const cleanup = () => {
    clearInterval(monitor);
    api.tabs.onActivated.removeListener(activated);
    api.tabs.onUpdated.removeListener(updated);
    api.tabs.onRemoved.removeListener(removed);
    if (tabId !== undefined && !adopted) void remove(tabId).catch(() => {});
  };
  signal.throwIfAborted();
  const created = api.tabs.create({ active: false, url: blank });
  let tab: chrome.tabs.Tab;
  try { tab = await awaitWithTimeout(created, { signal, timeoutMs }); }
  catch (error) {
    void created.then(late => late.id === undefined ? undefined : remove(late.id)).catch(() => {});
    throw error;
  }
  if (tab.id === undefined) throw lost();
  tabId = tab.id;
  if (signal.aborted) { cleanup(); signal.throwIfAborted(); }
  signal.addEventListener('abort', cleanup, { once: true });
  api.tabs.onActivated.addListener(activated);
  api.tabs.onUpdated.addListener(updated);
  api.tabs.onRemoved.addListener(removed);
  const io = { signal, timeoutMs };
  if (!owned(tab)) throw lost();
  const muted = await awaitWithTimeout(api.tabs.update(tabId, { muted: true }), io);
  signal.throwIfAborted();
  if (!muted || !owned(muted) || !muted.mutedInfo?.muted) throw lost();
  await awaitWithTimeout(api.tabs.update(tabId, { url }), io);
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    const current = await awaitWithTimeout(api.tabs.get(tabId), io);
    signal.throwIfAborted();
    if (!owned(current) || !current.mutedInfo?.muted) throw lost();
    if (current.url === url) {
      const frames = await awaitWithTimeout(api.scripting.executeScript({ target: { tabId, frameIds: [0] },
        world: 'ISOLATED', injectImmediately: true, func: () => location.href }), io);
      signal.throwIfAborted();
      const frame = frames.find(item => item.frameId === 0);
      if (frame?.result !== url || !frame.documentId) throw lost();
      // Recheck ownership even when the player is waiting on a pre-roll and the
      // decoder has not emitted a frame yet. Stop checking as soon as the job ends.
      const id = tabId;
      monitor = setInterval(() => {
        void awaitWithTimeout(api.tabs.get(id), io).then(tab => {
          if (!signal.aborted && (!owned(tab) || !tab.mutedInfo?.muted)) takeOver();
        }, () => { if (!signal.aborted) onLost(); });
      }, 15000);
      return { tabId, url, documentId: frame.documentId };
    }
    await awaitWithAbort(new Promise(resolve => setTimeout(resolve, 150)), signal);
  }
  throw lost();
}
