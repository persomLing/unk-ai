import {
  captureFailure,
  captureResultForUi,
  capturedOutputHeight,
  computeRegionCrop,
  createPageCapturePlan,
  createRegionCapturePlan,
  jpegDataUrlBytes,
  limitCapturesByBytes,
  normalizePageCaptureOptions,
  normalizePageMetrics,
  normalizePageRegion,
  regionCaptureTail,
} from '../utils/page-capture.ts';
import { mergeFramePages } from '../utils/page-merge.ts';
import { handleAgentMessage, pauseAgentTask } from './agent-service.ts';
import { installAutomation } from './automation-service.ts';
import { connectPluginPageOwner, handlePluginPageMessage, isPluginPageOwner } from './plugin-page-service.ts';
import { recordRuntimeBuildStamp } from '../sidepanel/features/plugins/plugin-build-check.ts';
import { handleMcpProxyMessage } from './mcp-proxy.ts';
import { createBackgroundReplyService } from './background-reply-service.ts';
import { createNetworkReadingService, withPageDebugger } from './network-reading-service.ts';
import { createVideoReadingService } from './video-reading-service.ts';
import { createVideoNavigationService } from './video-navigation-service.ts';
import { createVideoScanService } from './video-scan-service.ts';
import { createPageVisualCaptureService, pageVisualCaller } from './page-visual-service.ts';
import { PAGE_VISUAL_MAX_EDGE, PAGE_VISUAL_TIMEOUT_MS } from '../utils/page-visual-context.ts';
import videoFrameDecoderBundle from '../content/video-frame-decoder-entry.ts?worker&url';
import { captureSiteResearchDiscovery } from '../utils/site-research.ts';
import { assertPageTarget, pageTargetFields } from '../utils/page-target.ts';
import { awaitWithAbort, awaitWithTimeout } from '../utils/abortable.ts';
import { promptEntries } from '../utils/prompt-library.ts';
import { WELCOME_TOPICS_KEY } from '../sidepanel/features/welcome/topic-preferences.ts';
import { TEMPLATE_KEY } from '../utils/prompt-templates.ts';
import { requestPublicResearchPage } from '../utils/public-research-request.ts';
import { PAGE_SELECTION_ACTION_KEY, PAGE_SELECTION_ACTION_VERSION } from '../utils/selection.ts';
import {
  mergeDeepReading,
  summarizeAccessibilityTree,
  summarizeDomSnapshot,
} from '../utils/deep-reading.ts';


import type { PageTarget, SelectionSource } from '../types/domain.ts';
import type { PageDebuggerSendCommand } from './network-reading-service.ts';
import type { PageVisualTarget } from './page-visual-service.ts';

type Tab = chrome.tabs.Tab;
type BoundTab = Tab & { id: number; url: string };
type Sender = chrome.runtime.MessageSender;
type BoundPage = { tabId: number; url: string; documentId?: string };
type ExactPage = BoundPage & { documentId: string };
let pageVisualCaptureService: ReturnType<typeof createPageVisualCaptureService> | undefined;
type RegionInput = NonNullable<Parameters<typeof normalizePageRegion>[0]>;
type CaptureOptions = ReturnType<typeof normalizePageCaptureOptions>;
type CaptureRequest = PageTarget & RegionInput & { options?: Partial<CaptureOptions>; region?: RegionInput; scope?: string };
type Metrics = Omit<ReturnType<typeof normalizePageMetrics>, 'scrollContainer'> & { scrollContainer: string | null; captureType?: string };
type CaptureEntry = {
  token: string;
  tabId: number;
  windowId: number;
  identity: ExactPage;
  original: Metrics;
  options: CaptureOptions;
  cancelled: boolean;
  restoreAttempted: boolean;
  deadline: number;
  cancelPromise: Promise<never>;
  rejectCancelled: (reason: unknown) => void;
};
type CaptureProgress = { mode: 'full-page' | 'region'; completed: number; total: number };
type Timer = ReturnType<typeof setTimeout>;
type ExtractOptions = { maxBudget?: number; includeStructure?: boolean; includeLinks?: boolean; materializeLazy?: boolean;
  lazyOptions?: LazyOptions; skipTop?: boolean; deadlineAt?: number };
type LazyOptions = { maxSteps?: number; stepDelayMs?: number; timeoutMs?: number };
type ExtractRequest = PageTarget & ExtractOptions & { lazyLoad?: boolean; options?: ExtractOptions };
type FramePage = NonNullable<NonNullable<Parameters<typeof mergeFramePages>[0]>[number]['result']>;
type DeepPage = NonNullable<Parameters<typeof mergeDeepReading>[0]>;
type ExtractedPage = FramePage & DeepPage & {
  hasFrames?: boolean;
  content?: string;
  links?: unknown[];
  anchors?: unknown[];
  frameCount?: number;
  videoPlayer?: unknown;
  viewportSlice?: unknown;
  pageComments?: unknown;
  visualSignal?: unknown;
  deepReading?: unknown;
};
type PdfPage = { pdf: { url: string; title: string } };
type ReadablePage = Partial<ExtractedPage & BoundPage & PdfPage>;
type BoundExtraction = ExtractedPage & BoundPage;
type SelectionData = SelectionSource & { visualCount?: number; visualsTruncated?: boolean; imageOnly?: boolean };
type SelectionRequest = PageTarget & { selection?: SelectionData | null; captureToken?: string;
  accentRgb?: unknown; anchorId?: unknown; snippet?: unknown; tag?: unknown };
type InjectedSelectionImage = { figureId: string; dataUrl?: string; caption?: string; width?: number; height?: number;
  rect?: { x: number; y: number; width: number; height: number }; pixelRatio?: number };
type SelectionCapture = { selection: SelectionData; images: InjectedSelectionImage[] };
type SelectionResponse = { selection?: SelectionData | null } & Record<string, unknown>;
type CaptureScreenshotOptions = { format: string; fromSurface: boolean; quality: number; captureBeyondViewport?: boolean;
  clip?: { x: number; y: number; width: number; height: number; scale: number } };

// Page APIs are available inside callbacks that Chrome serializes into a document.
interface InjectedElement {
  id: string;
  tagName?: string;
  nodeType: number;
  parentElement: InjectedElement | null;
  innerText?: string;
  textContent?: string | null;
  clientHeight: number;
  clientWidth: number;
  scrollHeight: number;
  scrollWidth: number;
  scrollTop: number;
  scrollLeft: number;
  classList?: Iterable<string>;
  getBoundingClientRect(): { x: number; y: number; width: number; height: number; top: number; left: number };
  scrollTo(options: { left: number; top: number; behavior: 'instant' }): void;
}
interface InjectedWindow {
  top: InjectedWindow | null;
  scrollX: number;
  scrollY: number;
  devicePixelRatio: number;
  getSelection(): { rangeCount: number; getRangeAt(index: number): { startContainer: InjectedElement }; toString(): string } | null;
  scrollTo(options: { left: number; top: number; behavior: 'instant' }): void;
}
type InjectedSurface = typeof globalThis & {
  window: InjectedWindow;
  document: {
    title: string;
    scrollingElement: InjectedElement | null;
    documentElement: InjectedElement;
    body: InjectedElement | null;
    querySelectorAll(selector: string): ArrayLike<InjectedElement>;
    querySelector(selector: string): InjectedElement | null;
  };
  innerWidth: number;
  innerHeight: number;
  getComputedStyle(element: InjectedElement): { position: string; overflowY: string; overflow: string };
  __unkAiExtractor?: {
    extractPageContent(options: ExtractOptions): ExtractedPage;
    materializeLazyContent(options: LazyOptions): Promise<{ steps: number; positions: number[]; restored: boolean }>;
  };
  __unkAiSelectionVisuals?: {
    capture(selection: SelectionData, pixels: boolean): Promise<SelectionCapture> | SelectionCapture;
    suppressSelection(): string | null;
    restoreSelection(token: string): unknown;
  };
};

const PICKER_FILE = 'content/figure-picker.js';
const CONTENT_FILES = ['content/aria-snapshot-bundle.js', 'content/extractor.js', 'content/content.js', 'content/page-selection.js', PICKER_FILE];
const RESTRICTED_SCHEMES = /^(chrome|chrome-extension|chrome-untrusted|devtools|edge|about|view-source):/i;
const RESTRICTED_HOSTS = new Set(['chromewebstore.google.com', 'chrome.google.com']);
const activeCaptures = new Map<string, CaptureEntry>();
const selectionVisualCaptures = new Map<string, AbortController>();
const cancelledSelectionVisuals = new Map<string, number>();
let captureSequence = 0;
const agentTakeoverTabs = new Map<number, { count: number; taskId?: string }>();
if (chrome.alarms?.onAlarm) installAutomation(message => new Promise((resolve, reject) => {
  handleAgentMessage(message, response => resolve(response as Parameters<typeof resolve>[0])).catch(reject);
}));
const networkReadingService = chrome.runtime.onConnect ? createNetworkReadingService({ chrome }) : null;
const videoReadingService = chrome.runtime.onConnect ? createVideoReadingService({ chrome }) : null;
const videoNavigationService = chrome.runtime.onConnect ? createVideoNavigationService({ chrome }) : null;
const backgroundReplyService = chrome.runtime.onConnect ? createBackgroundReplyService({ chrome }) : null;
if (chrome.runtime.onConnect && (chrome.tabs as Partial<typeof chrome.tabs>).connect) {
  createVideoScanService({ chrome, decoderFile: videoFrameDecoderBundle.replace(/^\//, '') });
}

const pluginSidebarUrl = chrome.runtime.getURL('src/sidepanel/index.html');
chrome.runtime.onConnect?.addListener(port => {
  if (port.name !== 'unk-plugin-page-control') return;
  const sender = port.sender;
  if (sender?.id !== chrome.runtime.id || sender.url !== pluginSidebarUrl || !sender.documentId) {
    port.disconnect();
    return;
  }
  connectPluginPageOwner(sender.documentId, port);
});

chrome.runtime.onMessage.addListener((message, sender) => {
  if (message?.type !== 'AGENT_TAKEOVER' || sender?.id !== chrome.runtime.id || !sender?.tab?.id) return false;
  const tabId = sender.tab.id;
  const current = agentTakeoverTabs.get(tabId) || { count: 0 };
  agentTakeoverTabs.set(tabId, {
    count: current.count + 1,
    taskId: String(message.taskId || current.taskId || ''),
  });
  // The content guard has already invalidated its local snapshot. Persisting
  // the background pause or clearing a slow frame must not delay the UI forever.
  let notified = false;
  const notifyTakeover = () => {
    if (notified) return;
    notified = true;
    void chrome.runtime.sendMessage({
      type: 'AGENT_TAKEOVER',
      tabId,
      taskId: String(message.taskId || ''),
      reason: String(message.reason || 'user-clicked-page').slice(0, 100),
    }).catch(() => {});
  };
  const notificationTimer = setTimeout(notifyTakeover, 1500);
  pauseAgentTask({ tabId, taskId: String(message.taskId || '') })
    .catch(() => {})
    .finally(() => { clearTimeout(notificationTimer); notifyTakeover(); });
  return false;
});

function checkedTab(tab: Tab | null | undefined): BoundTab {
  if (!tab?.id || !/^https?:/i.test(tab.url || '')) {
    throw new Error('当前页面不支持截图。');
  }
  const restrictedReason = pageAccessError(tab.url);
  if (restrictedReason) throw new Error(restrictedReason);
  return tab as BoundTab;
}

async function activeTab(message: PageTarget = {}): Promise<BoundTab> {
  const requestedTabId = Number.isInteger(message.tabId) ? message.tabId : null;
  const [tab] = requestedTabId
    ? [await chrome.tabs.get(requestedTabId).catch((): null => null)]
    : await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  checkedTab(tab);
  assertPageTarget(message, { ...tab, tabId: tab!.id, documentId: message.documentId });
  return tab as BoundTab;
}

async function documentIdentity(tab: Tab, expected: PageTarget = {}): Promise<ExactPage> {
  let entry;
  try {
    [entry] = await chrome.scripting.executeScript({
      target: { tabId: tab.id!, ...(expected.documentId ? { documentIds: [expected.documentId] } : { frameIds: [0] }) },
      func: () => ({ url: location.href }),
    });
  } catch (error) {
    if (expected.documentId) (error as { code: string }).code = 'PAGE_CHANGED';
    throw error;
  }
  if (!entry?.result?.url || !entry.documentId) throw new Error('无法确认当前网页文档，请重新读取。');
  if (entry.frameId !== undefined && entry.frameId !== 0) assertPageTarget({ documentId: entry.documentId }, {});
  const identity = { tabId: tab.id!, documentId: entry.documentId, url: entry.result.url };
  assertPageTarget({ expectedUrl: tab.url, ...pageTargetFields(expected) }, identity);
  return identity;
}

async function assertCurrentDocument(identity: BoundPage, { visible = false } = {}): Promise<Tab> {
  const tab = await chrome.tabs.get(identity.tabId);
  assertPageTarget(identity, { ...tab, tabId: tab.id, documentId: identity.documentId });
  await documentIdentity(tab, identity);
  if (visible) {
    const [active] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
    if (active?.id !== tab.id) {
      const error = new Error('截图目标已不是当前可见标签页，请返回原页面后重试。') as Error & { code: string };
      error.code = 'PAGE_CHANGED';
      throw error;
    }
  }
  return tab;
}

async function captureBoundVisible(identity: ExactPage, quality: number): Promise<string> {
  const tab = await assertCurrentDocument(identity, { visible: true });
  const dataUrl = await captureVisible(tab.windowId, quality);
  await assertCurrentDocument(identity, { visible: true });
  return dataUrl;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
}

function captureVisible(windowId: number, quality: number): Promise<string> {
  return chrome.tabs.captureVisibleTab(windowId, { format: 'jpeg', quality })
    .catch((error) => {
      throw captureFailure(
        'CAPTURE_API_FAILED',
        error?.message || '浏览器未能截取当前标签页。',
      );
    });
}

function readPageCaptureMetrics() {
  const surface = globalThis as InjectedSurface;
  const { document, window, innerHeight, innerWidth } = surface;
  function geometry(element: InjectedElement | null) {
    if (!element) return null;
    const value = element.getBoundingClientRect();
    const position = surface.getComputedStyle(element).position;
    return {
      x: value.x,
      y: value.y,
      width: value.width,
      height: value.height,
      position,
    };
  }
  const headerCandidates = Array.from(document.querySelectorAll(
    'header, [role="banner"], nav, [data-fixed], [class*="header"], [class*="topbar"]',
  )).slice(0, 24);
  const fixedHeaders = headerCandidates
    .map(geometry)
    .filter((value): value is NonNullable<ReturnType<typeof geometry>> => (value
      && (value.position === 'fixed' || value.position === 'sticky')
      && value.width >= innerWidth * 0.72
      && value.height >= 20
      && value.height <= innerHeight * 0.35
      && value.y <= 8)!);
  let scrollContainer = '';
  let container = document.scrollingElement || document.documentElement;
  const scrollingElement = document.scrollingElement;
  const rootScrolls = (scrollingElement?.scrollHeight || 0) > (scrollingElement?.clientHeight || 0) + 1;
  if (!rootScrolls) {
    const candidates = Array.from(document.querySelectorAll('main, [role="main"], article, section, div'))
      .slice(0, 250);
    container = candidates.find((element) => {
      const style = surface.getComputedStyle(element);
      const overflow = `${style.overflowY} ${style.overflow}`;
      return element.scrollHeight > element.clientHeight + 20
        && element.clientHeight >= innerHeight * 0.45
        && element.getBoundingClientRect().height >= innerHeight * 0.45
        && /(auto|scroll|overlay)/.test(overflow);
    }) || document.documentElement;
  }
  const viewportHeight = container === document.documentElement
    ? innerHeight
    : Math.min(innerHeight, container.clientHeight || innerHeight);
  const viewportWidth = container === document.documentElement
    ? innerWidth
    : Math.min(innerWidth, container.clientWidth || innerWidth);
  let contentTop = 0;
  let contentLeft = 0;
  if (container !== document.documentElement) {
    const bounds = container.getBoundingClientRect();
    contentTop = Math.max(0, Math.round(bounds.top));
    contentLeft = Math.max(0, Math.round(bounds.left));
  }
  if (container !== document.documentElement) {
    const tokens = Array.from(container.classList || []).slice(0, 4)
      .filter((token) => /^[a-zA-Z_][\w-]*$/.test(token));
    if (container.id && /^[a-zA-Z_][\w-]*$/.test(container.id)) {
      scrollContainer = `#${container.id}`;
    } else if (tokens.length) {
      scrollContainer = `${container.tagName!.toLowerCase()}.${tokens.join('.')}`;
    }
  }
  return {
    viewportWidth,
    viewportHeight,
    pageWidth: container === document.documentElement
      ? Math.max(document.documentElement?.scrollWidth || 0, document.body?.scrollWidth || 0)
      : container.scrollWidth || viewportWidth,
    pageHeight: container === document.documentElement
      ? Math.max(document.documentElement?.scrollHeight || 0, document.body?.scrollHeight || 0)
      : container.scrollHeight || viewportHeight,
    scrollX: container === document.documentElement ? window.scrollX : container.scrollLeft,
    scrollY: container === document.documentElement ? window.scrollY : container.scrollTop,
    scrollContainer,
    devicePixelRatio: window.devicePixelRatio || 1,
    captureWidth: innerWidth,
    captureHeight: innerHeight,
    contentLeft,
    contentTop,
    fixedHeaderHeight: fixedHeaders.reduce((maximum, value) => Math.max(maximum, value.y + value.height), 0),
    title: document.title,
    url: location.href,
    captureType: container === document.documentElement ? 'document' : 'element',
  };
}

async function readMetrics(tabId: number, documentId?: string): Promise<Metrics> {
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId, ...(documentId ? { documentIds: [documentId] } : {}) },
    func: readPageCaptureMetrics,
  }) as [chrome.scripting.InjectionResult<ReturnType<typeof readPageCaptureMetrics> & { error?: string }>];
  if (!result || result.error) throw new Error(result?.error || '无法读取页面尺寸。');
  const metrics = normalizePageMetrics(result) as Metrics;
  metrics.scrollContainer = result.scrollContainer || null;
  metrics.captureType = result.captureType || 'document';
  return metrics;
}

async function scrollPage(tabId: number, x: number, y: number, selector: string | null, documentId?: string) {
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId, ...(documentId ? { documentIds: [documentId] } : {}) },
    func: (scrollX: number, scrollY: number, containerSelector: string | null) => {
      const { window, document } = globalThis as InjectedSurface;
      let container: InjectedElement | null = null;
      try {
        container = containerSelector ? document.querySelector(containerSelector) : null;
      } catch {
        container = null;
      }
      if (container) {
        container.scrollTo({ left: scrollX, top: scrollY, behavior: 'instant' });
      } else {
        window.scrollTo({ left: scrollX, top: scrollY, behavior: 'instant' });
      }
      return {
        x: container ? container.scrollLeft : window.scrollX,
        y: container ? container.scrollTop : window.scrollY,
        container: Boolean(container),
      };
    },
    args: [x, y, selector || null],
  }) as [chrome.scripting.InjectionResult<{ x: number; y: number; container: boolean }>];
  if (selector && !result?.container) {
    throw captureFailure('SCROLL_CONTAINER_LOST', '页面滚动区域在截图过程中发生了变化。');
  }
  return result;
}

function guarded<T>(entry: CaptureEntry, operation: T): Promise<Awaited<T>> {
  if (entry.cancelled) {
    return Promise.reject(captureFailure('CAPTURE_CANCELLED', '截图已取消。'));
  }
  const remaining = Math.max(0, entry.deadline - Date.now());
  if (!remaining) {
    return Promise.reject(captureFailure('CAPTURE_TIMEOUT', '页面截图超时。'));
  }
  let timer: Timer | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(captureFailure('CAPTURE_TIMEOUT', '页面截图超时。'));
    }, remaining);
  });
  return Promise.race([Promise.resolve(operation), timeout, entry.cancelPromise])
    .finally(() => clearTimeout(timer));
}

function pause(entry: CaptureEntry, milliseconds: number): Promise<void> {
  return guarded(entry, delay(milliseconds));
}

function emitProgress(entry: CaptureEntry, patch: CaptureProgress): void {
  chrome.runtime.sendMessage({
    type: 'CAPTURE_PAGE_PROGRESS',
    token: entry.token,
    ...patch,
  }).catch(() => {});
}

async function beginCapture(tab: BoundTab, options: CaptureOptions, identity: ExactPage): Promise<CaptureEntry> {
  cancelCapturesForTab(tab.id);
  const token = `page-capture-${Date.now()}-${captureSequence += 1}`;
  const original = await readMetrics(tab.id, identity.documentId).catch(() => {
    throw captureFailure('PAGE_NOT_READABLE', '无法读取页面尺寸，请刷新页面后重试。');
  });
  let rejectCancelled: (reason: unknown) => void;
  const cancelPromise = new Promise<never>((_, reject) => {
    rejectCancelled = reject;
  });
  cancelPromise.catch(() => {});
  const entry = {
    token,
    tabId: tab.id,
    windowId: tab.windowId,
    identity,
    original,
    options,
    cancelled: false,
    restoreAttempted: false,
    deadline: Date.now() + options.timeoutMs,
    cancelPromise,
    rejectCancelled: rejectCancelled!,
  };
  activeCaptures.set(token, entry);
  return entry;
}

function cancelCapture(token: string): boolean {
  const entry = activeCaptures.get(token);
  if (!entry || entry.cancelled) return false;
  entry.cancelled = true;
  entry.rejectCancelled(captureFailure('CAPTURE_CANCELLED', '截图已取消。'));
  return true;
}

function cancelCapturesForTab(tabId: number, excludedToken = '') {
  for (const [token, entry] of activeCaptures) {
    if (entry.tabId === tabId && token !== excludedToken) cancelCapture(token);
  }
}

async function endCapture(entry: CaptureEntry | null | undefined, restore = true): Promise<boolean> {
  if (!entry) return false;
  activeCaptures.delete(entry.token);
  let restored = false;
  if (restore) {
    try {
      await assertCurrentDocument(entry.identity);
      await scrollPage(
        entry.tabId,
        entry.original.scrollX,
        entry.original.scrollY,
        entry.original.scrollContainer,
        entry.identity.documentId,
      );
      restored = true;
    } catch {
      // The tab may have navigated or closed; the capture result is still usable.
    }
  }
  return restored;
}

async function captureFullPage(message: CaptureRequest, knownTab?: BoundTab) {
  const tab = knownTab || await activeTab(message);
  const identity = await documentIdentity(tab, message);
  const options = normalizePageCaptureOptions(message?.options);
  const entry = await beginCapture(tab, options, identity);
  try {
    const metrics = entry.original;
    const startScrollY = metrics.scrollY;
    const plan = createPageCapturePlan({ ...metrics, scrollY: 0 }, options);
    const captures = [];
    let currentScrollY = startScrollY;
    for (const chunk of plan.chunks) {
      if (!activeCaptures.has(entry.token)) throw captureFailure('CAPTURE_CANCELLED', '截图已取消。');
      if (chunk.scrollY !== currentScrollY || chunk.index === 0) {
        await guarded(entry, scrollPage(
          tab.id,
          metrics.scrollX,
          chunk.scrollY,
          metrics.scrollContainer,
          identity.documentId,
        ));
        await pause(entry, options.settleMs);
        currentScrollY = chunk.scrollY;
      }
      const dataUrl = await guarded(entry, captureBoundVisible(
        identity,
        options.captureQuality,
      ));
      const bytes = jpegDataUrlBytes(dataUrl);
      if (!bytes) throw captureFailure('CAPTURE_FAILED', '没有获取到页面截图。');
      const currentMetrics = await guarded(entry, readMetrics(tab.id, identity.documentId));
      captures.push({
        index: chunk.index,
        scrollX: currentMetrics.scrollX,
        scrollY: currentMetrics.scrollY,
        sourceCrop: chunk.sourceCrop,
        destination: chunk.destination,
        dataUrl,
        bytes,
      });
      emitProgress(entry, {
        mode: 'full-page',
        completed: captures.length,
        total: plan.chunks.length,
      });
      await pause(entry, options.throttleMs);
    }
    const finalMetrics = await guarded(entry, readMetrics(tab.id, identity.documentId));
    if (finalMetrics.url !== metrics.url) {
      throw captureFailure('PAGE_NAVIGATED', '页面在截图过程中发生变化。');
    }
    const limited = limitCapturesByBytes(captures, options.maxBytes);
    captures.splice(limited.captures.length);
    const totalBytes = limited.bytes;
    const availableHeight = capturedOutputHeight(plan, captures);
    const tail = regionCaptureTail(plan, captures);
    const restored = await endCapture(entry);
    entry.restoreAttempted = true;
    return captureResultForUi({
      ...identity,
      token: entry.token,
      mode: 'full-page',
      plan: {
        width: plan.width,
        height: availableHeight,
        scale: plan.scale,
        viewport: plan.viewport,
        captureViewport: plan.captureViewport,
        page: plan.page,
        fixedHeaderHeight: plan.fixedHeaderHeight,
        chunks: plan.chunks.slice(0, captures.length),
        truncated: plan.truncated || limited.truncated || limited.overLimit,
        capturedPageHeight: plan.capturedPageHeight,
      },
      chunks: captures,
      bytes: totalBytes,
      maxBytes: options.maxBytes,
      quality: options.captureQuality,
      title: metrics.title,
      url: metrics.url,
      originalScroll: { x: metrics.scrollX, y: metrics.scrollY },
      restored,
    });
  } finally {
    if (!entry.restoreAttempted) await endCapture(entry);
  }
}

async function captureRegion(message: CaptureRequest) {
  const tab = await activeTab(message);
  const identity = await documentIdentity(tab, message);
  const options = normalizePageCaptureOptions(message?.options);
  const entry = await beginCapture(tab, options, identity);
  try {
    const metrics = entry.original;
    const region = normalizePageRegion(message?.region || message, metrics, {
      coordinateSpace: message?.coordinateSpace,
    });
    if (!region) throw captureFailure('INVALID_REGION', '截图区域无效。');
    const plan = createRegionCapturePlan(region, metrics, options);
    if (!plan?.chunks.length) throw captureFailure('REGION_NOT_CAPTURABLE', '无法定位截图区域。');
    const captures = [];
    let currentScrollY = metrics.scrollY;
    let currentScrollX = metrics.scrollX;
    for (const chunk of plan.chunks) {
      if (!activeCaptures.has(entry.token)) throw captureFailure('CAPTURE_CANCELLED', '截图已取消。');
      if (chunk.scrollY !== currentScrollY || chunk.scrollX !== currentScrollX || chunk.index === 0) {
        await guarded(entry, scrollPage(
          tab.id,
          chunk.scrollX!,
          chunk.scrollY,
          metrics.scrollContainer,
          identity.documentId,
        ));
        await pause(entry, options.settleMs);
        currentScrollY = chunk.scrollY;
        currentScrollX = chunk.scrollX!;
      }
      const dataUrl = await guarded(entry, captureBoundVisible(
        identity,
        options.captureQuality,
      ));
      const bytes = jpegDataUrlBytes(dataUrl);
      if (!bytes) throw captureFailure('CAPTURE_FAILED', '没有获取到页面截图。');
      const currentMetrics = await guarded(entry, readMetrics(tab.id, identity.documentId));
      const crop = computeRegionCrop({
        x: region.pageRect.x - currentMetrics.scrollX,
        y: region.pageRect.y - currentMetrics.scrollY + chunk.outputY,
        width: region.pageRect.width,
        height: chunk.outputHeight,
      }, currentMetrics);
      if (!crop) throw captureFailure('REGION_NOT_CAPTURABLE', '截图过程中无法定位目标区域。');
      captures.push({
        index: chunk.index,
        scrollX: currentMetrics.scrollX,
        scrollY: currentMetrics.scrollY,
        offsetY: chunk.outputY,
        height: chunk.outputHeight,
        sourceCrop: crop.cropRect,
        destination: chunk.destination,
        dataUrl,
        bytes,
      });
      emitProgress(entry, {
        mode: 'region',
        completed: captures.length,
        total: plan.chunks.length,
      });
      await pause(entry, options.throttleMs);
    }
    const finalMetrics = await guarded(entry, readMetrics(tab.id, identity.documentId));
    if (finalMetrics.url !== metrics.url) {
      throw captureFailure('PAGE_NAVIGATED', '页面在截图过程中发生变化。');
    }
    const limited = limitCapturesByBytes(captures, options.maxBytes);
    captures.splice(limited.captures.length);
    const totalBytes = limited.bytes;
    const availableHeight = capturedOutputHeight(plan, captures);
    const tail = regionCaptureTail(plan, captures);
    const restored = await endCapture(entry);
    entry.restoreAttempted = true;
    return {
      token: entry.token,
      ...identity,
      mode: 'region',
      plan: {
        width: plan.width,
        height: availableHeight,
        scale: plan.scale,
        viewport: plan.viewport,
        captureViewport: (plan as typeof plan & { captureViewport?: typeof plan.viewport }).captureViewport,
        pageRect: plan.pageRect,
        fixedHeaderHeight: plan.fixedHeaderHeight,
        chunks: plan.chunks.slice(0, captures.length),
        truncated: plan.truncated || limited.truncated || limited.overLimit,
        capturedHeight: plan.capturedHeight,
      },
      chunks: captures,
      bytes: totalBytes,
      maxBytes: options.maxBytes,
      quality: options.captureQuality,
      title: metrics.title,
      url: metrics.url,
      pageRect: region.pageRect,
      tail,
      originalScroll: { x: metrics.scrollX, y: metrics.scrollY },
      restored,
    };
  } finally {
    if (!entry.restoreAttempted) await endCapture(entry);
  }
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  installSelectionMenu();
  void recordRuntimeBuildStamp();
});

const CONTEXT_MENU_ACTIONS = Object.freeze({
  'unk-ai-ask-selection': 'explain',
  'unk-ai-translate-selection': 'translate',
  'unk-ai-summarize-selection': 'summarize',
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const templateId = /^unk-template:((?:topic:)?[a-z0-9-]{1,64})$/i.exec(String(info.menuItemId))?.[1];
  const actionKind = templateId ? 'template' : CONTEXT_MENU_ACTIONS[info.menuItemId as keyof typeof CONTEXT_MENU_ACTIONS];
  if (!actionKind || !tab?.id) return;
  void chrome.sidePanel.open({ tabId: tab.id }).catch(() => {});
  let identity;
  try { identity = await documentIdentity(tab, { expectedUrl: tab.url }); }
  catch { return; }
  let text = String(info.selectionText || '').trim();
  let context = '';
  let selectedTitle = String(tab.title || '');
  let selectionDocumentId = identity.documentId;
  let selectionInvalid = false;
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId: tab.id, frameIds: info.frameId === undefined ? undefined : [info.frameId] },
      func: () => {
        const { window, document } = globalThis as InjectedSurface;
        const selection = window.getSelection();
        if (!selection || !selection.rangeCount) return { text: '', context: '' };
        let node: InjectedElement | null = selection.getRangeAt(0).startContainer;
        if (node?.nodeType === 3) node = node.parentElement;
        let container = node;
        for (let depth = 0; container && depth < 5; depth += 1) {
          if (/^(P|LI|BLOCKQUOTE|TD|TH|PRE|H1|H2|H3|H4|SECTION|ARTICLE)$/.test(container.tagName || '')) break;
          container = container.parentElement;
        }
        return {
          text: String(selection.toString() || '').trim(),
          context: String(container?.innerText || container?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 1600),
          title: String(document.title || ''),
          url: String(location.href || ''),
        };
      },
    });
    if (result?.result?.text && (result.result.url !== tab.url || result.documentId !== identity.documentId
      || (info.frameId !== undefined && info.frameId !== 0))) selectionInvalid = true;
    if (!selectionInvalid && result?.documentId === identity.documentId && result?.result?.text && result.result.url === tab.url
      && (info.frameId === undefined || info.frameId === 0)) {
      text = result.result.text;
      context = result.result.context || '';
      selectedTitle = result.result.title || selectedTitle;
      selectionDocumentId = result.documentId;
    }
  } catch {
    // The context menu still works when the page blocks script injection.
  }
  if (selectionInvalid || !text || !selectionDocumentId) return;
  const selection = {
    text,
    context,
    title: selectedTitle,
    url: String(tab.url || ''),
    tabId: tab.id,
    documentId: selectionDocumentId,
    captureSource: 'context-menu',
    selectedAt: new Date().toISOString(),
  };
  await chrome.storage.session.set({
    ...(!templateId ? {pageSelection:selection} : {}),
    [PAGE_SELECTION_ACTION_KEY]: {
      ...(templateId ? {templateId} : {}),
      version: PAGE_SELECTION_ACTION_VERSION,
      action: actionKind,
      requestId: crypto.randomUUID(),
      tabId: tab.id,
      windowId: tab.windowId,
      url: String(tab.url || ''),
      selection,
      documentId: selectionDocumentId,
      createdAt: Date.now(),
    },
  });
});

chrome.runtime.onStartup.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  installSelectionMenu();
  void recordRuntimeBuildStamp();
});

// Installed extensions register their page observer as soon as possible. This
// keeps the first selection working even before the side panel is opened.

let menuGeneration=0;
chrome.storage.onChanged?.addListener((changes,area)=>{
  if(area==='local'&&(changes[TEMPLATE_KEY]||changes[WELCOME_TOPICS_KEY]))installSelectionMenu();
});
function installSelectionMenu() {
  const generation=++menuGeneration;
  chrome.contextMenus.removeAll(() => {
    if(generation!==menuGeneration)return;
    chrome.contextMenus.create({
      id: 'unk-ai-selection-root',
      title: 'UNK AI',
      contexts: ['selection'],
    });
    chrome.contextMenus.create({
      id: 'unk-ai-ask-selection',
      parentId: 'unk-ai-selection-root',
      title: '解释选中内容',
      contexts: ['selection'],
    });
    chrome.contextMenus.create({
      id: 'unk-ai-translate-selection',
      parentId: 'unk-ai-selection-root',
      title: '翻译选中内容（中英互译）',
      contexts: ['selection'],
    });
    chrome.contextMenus.create({
      id: 'unk-ai-summarize-selection',
      parentId: 'unk-ai-selection-root',
      title: '提炼核心要点',
      contexts: ['selection'],
    });
    if (!chrome.storage.local?.get || !chrome.storage.onChanged) return;
    void awaitWithTimeout(chrome.storage.local.get([TEMPLATE_KEY,WELCOME_TOPICS_KEY]),{timeoutMs:3000}).then(data=>{
      if(generation!==menuGeneration)return;
      for(const item of promptEntries(data))if(item.menu)chrome.contextMenus.create({
        id:'unk-template:'+item.id,parentId:'unk-ai-selection-root',title:'模板 · '+item.title.replaceAll('%s','％s'),contexts:['selection'],
      });
    }).catch(()=>{ /* Built-in actions remain available. */ });
  });
}

installSelectionMenu();

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command === '_execute_action' && tab?.windowId != null) {
    await chrome.sidePanel.open({ windowId: tab.windowId });
  }
});

function pageAccessError(url = '') {
  let hostname = '';
  try {
    hostname = new URL(url).hostname;
  } catch {
    return '无法识别当前页面地址，请刷新页面后重试。';
  }
  if (RESTRICTED_SCHEMES.test(url) || RESTRICTED_HOSTS.has(hostname)) {
    return '浏览器不允许读取此页面。你仍可在下方进行普通对话。';
  }
  return '';
}

function pdfDescriptor(tab: Pick<Tab, 'url' | 'title'>): PdfPage {
  return { pdf: { url: String(tab.url || ''), title: String(tab.title || '') } };
}

async function probePdfUrl(url: string): Promise<boolean> {
  if (!/^https?:/i.test(url || '')) return false;
  try {
    const head = await fetch(url, { method: 'HEAD', credentials: 'include', redirect: 'follow' });
    if (head.ok && /application\/pdf/i.test(head.headers.get('content-type') || '')) return true;
  } catch {
    // HEAD is not supported everywhere; fall through to a short range request.
  }
  try {
    const response = await fetch(url, {
      credentials: 'include',
      redirect: 'follow',
      headers: { Range: 'bytes=0-2047' },
    });
    if (!response.ok && response.status !== 206) return false;
    const reader = response.body?.getReader();
    if (!reader) return false;
    const { value } = await reader.read();
    reader.cancel().catch(() => {});
    if (!value?.length) return false;
    return new TextDecoder('latin1').decode(value.subarray(0, 2048)).includes('%PDF-');
  } catch {
    return false;
  }
}

async function pdfFallbackOrThrow(tab: Tab, message: string): Promise<PdfPage> {
  if (await probePdfUrl(tab.url!)) return pdfDescriptor(tab);
  throw new Error(message);
}

async function extractActivePage(options: ExtractRequest = {}): Promise<ReadablePage> {
  const [tab] = Number.isInteger(options.tabId)
    ? [await chrome.tabs.get(options.tabId!)]
    : await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab?.id || !tab.url) throw new Error('没有找到可读取的当前标签页。');
  assertPageTarget(options, { ...tab, tabId: tab.id, documentId: options.documentId });

  const restrictedReason = pageAccessError(tab.url);
  if (restrictedReason) throw new Error(restrictedReason);

  if (/\.pdf(?=[?#]|$)/i.test(new URL(tab.url).pathname)) {
    return { ...pdfDescriptor(tab), tabId: tab.id, url: tab.url };
  }

  let identity;
  try {
    identity = await documentIdentity(tab, options);
  } catch (error) {
    if ((error as { code: string }).code === 'PAGE_CHANGED') throw error;
    return pdfFallbackOrThrow(tab, (error as Error).message);
  }
  const finish = async (page: ExtractedPage): Promise<BoundExtraction> => {
    await assertCurrentDocument(identity);
    assertPageTarget({ expectedUrl: identity.url }, page);
    return { ...page, ...identity };
  };

  try {
    // Read the known main document before asking any embedded frame to run.
    // A lazy cross-origin iframe can remain at document_idle indefinitely;
    // optional frame collection must not hold an already visible article.
    await withTimeout(chrome.scripting.executeScript({
      target: { tabId: tab.id, documentIds: [identity.documentId] },
      files: ['content/extractor.js'],
      injectImmediately: true,
    }), 5000, '主页面正文提取器加载超时。');
    const extractFrame = async (extractOptions: ExtractOptions): Promise<(ExtractedPage | { error: string }) | null> => {
      const surface = globalThis as InjectedSurface;
      if (extractOptions.skipTop && surface.window === surface.window.top) return null;
      if (extractOptions.deadlineAt && Date.now() >= extractOptions.deadlineAt) return null;
      const extractor = surface.__unkAiExtractor;
      if (!extractor?.extractPageContent) return null;
      let lazyMaterialization: Awaited<ReturnType<NonNullable<InjectedSurface['__unkAiExtractor']>['materializeLazyContent']>> | { error: string } | null = null;
      if (extractOptions.materializeLazy) {
        try {
          lazyMaterialization = await extractor.materializeLazyContent({
            ...(extractOptions.lazyOptions || {}),
            maxSteps: 8,
            stepDelayMs: 80,
            timeoutMs: 5000,
          });
        } catch (error) {
          lazyMaterialization = { error: (error as Error)?.message || String(error) };
        }
      }
      try {
        const page = extractor.extractPageContent(extractOptions);
        return { ...page, lazyMaterialization: lazyMaterialization as ExtractedPage['lazyMaterialization'], hasFrames: Boolean(surface.document.querySelector('iframe,frame')) };
      } catch (error) {
        return { error: (error as Error)?.message || String(error) };
      }
    };
    const extractOptions = {
      ...(options.options || {}),
      maxBudget: options.maxBudget,
      includeStructure: options.includeStructure ?? options.options?.includeStructure,
      includeLinks: options.includeLinks ?? options.options?.includeLinks,
      materializeLazy: options.lazyLoad,
      lazyOptions: options.lazyOptions,
    };
    const mainResults = await withTimeout(chrome.scripting.executeScript({
      target: { tabId: tab.id, documentIds: [identity.documentId] },
      func: extractFrame,
      args: [extractOptions],
      injectImmediately: true,
    }), 10000, '主页面正文读取超时。');
    const topFrame = mainResults.find((entry) => entry.frameId === 0);
    if (!topFrame) throw new Error('未读取到主页面文档。');
    if (topFrame.result?.error) throw new Error(topFrame.result.error);
    assertPageTarget(identity, { tabId: tab.id, documentId: topFrame.documentId, url: (topFrame.result as ExtractedPage | null | undefined)?.url });
    const { hasFrames, ...mainPage } = topFrame.result as ExtractedPage;
    const frameResults = [{ ...topFrame, result: mainPage }];
    if (hasFrames !== false) {
      const frameDeadlineAt = Date.now() + 1500;
      try {
        const extraFrames = await withTimeout((async () => {
          await assertCurrentDocument(identity);
          await chrome.scripting.executeScript({
            target: { tabId: tab.id!, allFrames: true }, files: ['content/extractor.js'], injectImmediately: true,
          });
          // An injection may finish after the optional wait has ended. Do not
          // schedule more work then, and never scroll optional embedded frames.
          if (Date.now() >= frameDeadlineAt) return [];
          await assertCurrentDocument(identity);
          if (Date.now() >= frameDeadlineAt) return [];
          return chrome.scripting.executeScript({
            target: { tabId: tab.id!, allFrames: true }, func: extractFrame,
            args: [{ ...extractOptions, skipTop: true, materializeLazy: false, deadlineAt: frameDeadlineAt }],
            injectImmediately: true,
          });
        })(), 1500, '附加框架读取超时。');
        frameResults.push(...extraFrames.filter(entry => entry.frameId !== 0) as typeof frameResults);
      } catch {
        // The validated main body remains usable when an optional frame fails.
      }
    }
    const merged = mergeFramePages(frameResults, options.maxBudget);
    if (merged?.text?.trim()) return await finish(merged);
    // A successful but not-yet-rendered Docsify extraction is authoritative.
    // Let the caller retry readiness instead of treating its shell as content.
    return await finish(mainPage);
  } catch (firstError) {
    if ((firstError as { code: string }).code === 'PAGE_CHANGED') throw firstError;
    // Frame extraction is best effort; fall back to the top content bridge.
  }

  try {
    return await finish(await chrome.tabs.sendMessage(tab.id, { type: 'EXTRACT_PAGE', ...options }, { documentId: identity.documentId }));
  } catch (firstError) {
    if ((firstError as { code: string }).code === 'PAGE_CHANGED') throw firstError;
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id, documentIds: [identity.documentId] }, files: CONTENT_FILES });
    } catch {
      return pdfFallbackOrThrow(tab, (firstError as Error)?.message || '无法访问当前页面，请刷新后重试。');
    }
  }

  try {
    return await finish(await chrome.tabs.sendMessage(tab.id, { type: 'EXTRACT_PAGE', ...options }, { documentId: identity.documentId }));
  } catch (error) {
    if ((error as { code: string }).code === 'PAGE_CHANGED') throw error;
    return pdfFallbackOrThrow(tab, '页面尚未准备好，请刷新页面后再试。');
  }
}

function withTimeout<T>(promise: T, milliseconds: number, message: string): Promise<Awaited<T>> {
  let timer: Timer | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), milliseconds);
  });
  return Promise.race([Promise.resolve(promise), timeout])
    .finally(() => clearTimeout(timer));
}

/**
 * Read AX Tree and DOMSnapshot through a short-lived debugger session. The
 * caller must explicitly opt in; this function never clicks, types, focuses or
 * mutates page content. Detach runs even when a CDP command fails.
 */
async function captureDeepReading(tab: Tab, page: BoundExtraction): Promise<ReadablePage> {
  const target = { tabId: tab.id! };
  try {
    await assertCurrentDocument(page);
    return await withPageDebugger(target, async (_target, sendCommand) => {
    const [ax, dom] = await Promise.all([
      withTimeout(
        sendCommand('Accessibility.getFullAXTree'),
        12000,
        '读取可访问性树超时。',
      ),
      withTimeout(
        sendCommand('DOMSnapshot.captureSnapshot', {
          computedStyles: [],
          includePaintOrder: false,
          includeDOMRects: false,
        }),
        12000,
        '读取页面结构超时。',
      ),
    ]);
    await assertCurrentDocument(page);
    const axSummary = summarizeAccessibilityTree(ax?.nodes);
    const domSummary = summarizeDomSnapshot(dom);
    return mergeDeepReading(page, {
      semanticTree: axSummary.nodes,
      ax: axSummary,
      dom: domSummary,
      frameCount: Number(page?.frameCount) || 0,
      truncated: axSummary.truncated || domSummary.truncated,
    }) as ReadablePage;
    }, { chrome, timeoutMs: 20000 });
  } catch (error) {
    if ((error as { code: string }).code === 'PAGE_CHANGED') throw error;
    return mergeDeepReading(page, {
      available: false,
      error: (error as Error)?.message || '深度读取不可用，已回退到普通读取。',
    }) as ReadablePage;
  }
}

async function captureDeepReadingScreenshot(tab: Tab, scope = 'page'): Promise<string> {
  const target = { tabId: tab.id! };
  return withPageDebugger(target, async (_target, sendCommand) => {
    const options: CaptureScreenshotOptions = { format: 'jpeg', fromSurface: true, quality: 78 };
    if (scope === 'page') {
      const metrics = await withTimeout(
        sendCommand('Page.getLayoutMetrics'),
        8000,
        '读取页面尺寸超时。',
      ) as { cssContentSize?: { width?: number; height?: number }; contentSize?: { width?: number; height?: number } } | undefined;
      const content = metrics?.cssContentSize || metrics?.contentSize || {};
      const width = Math.max(320, Math.ceil(Number(content.width) || 1280));
      const height = Math.max(480, Math.ceil(Number(content.height) || 800));
      const aligned = alignCaptureSize(width, height, 1600, 12000);
      options.captureBeyondViewport = true;
      options.clip = { x: 0, y: 0, width: aligned.width, height: aligned.height, scale: 1 };
    }
    const shot = await withTimeout(
      sendCommand('Page.captureScreenshot', options),
      12000,
      '页面截图超时。',
    );
    const dataUrl = `data:image/jpeg;base64,${shot?.data || ''}`;
    if (!/^data:image\/jpeg;base64,[a-z0-9+/=]+$/i.test(dataUrl)) {
      throw new Error('没有获取到页面截图。');
    }
    return dataUrl;
  }, { chrome, timeoutMs: 30000 });
}

function screenshotScale(width: number, height: number, maxEdge: number, maxHeight: number): number {
  return Math.min(
    1,
    Math.max(320, Number(maxEdge) || 1600) / Math.max(1, width),
    Math.max(480, Number(maxHeight) || 12000) / Math.max(1, height),
  );
}

function alignCaptureSize(width: number, height: number, maxEdge: number, maxHeight: number) {
  const maximumWidth = Math.max(320, Number(maxEdge) || 1600);
  const maximumHeight = Math.max(480, Number(maxHeight) || 12000);
  const scale = Math.min(1, maximumWidth / width, maximumHeight / height);
  return {
    width: Math.ceil(width * scale),
    height: Math.ceil(height * scale),
    scale,
  };
}

function screenshotCaptureOptions({ quality = 78 } = {}) {
  // Always capture the current visible viewport rather than captureBeyondViewport
  // with a tall clip, which can produce tiled/repeated strips on long pages.
  return { format: 'jpeg', fromSurface: true, quality, captureBeyondViewport: false };
}

async function capturePageVisualViewport(identity: PageVisualTarget, signal: AbortSignal): Promise<string> {
  const tab = await awaitWithAbort(assertCurrentDocument(identity, { visible: true }), signal);
  let moved = false;
  const onActivated = ({ tabId, windowId }: chrome.tabs.OnActivatedInfo) => {
    if (windowId === tab.windowId && tabId !== identity.tabId) moved = true;
  };
  const onUpdated = (tabId: number, change: chrome.tabs.OnUpdatedInfo) => {
    if (tabId === identity.tabId && (change.status === 'loading' || (change.url && change.url !== identity.url))) moved = true;
  };
  chrome.tabs.onActivated?.addListener(onActivated);
  chrome.tabs.onUpdated?.addListener(onUpdated);
  try {
    const screenshot = await awaitWithAbort(captureBoundVisible(identity, 84), signal);
    if (moved) assertPageTarget(identity, {});
    return screenshot;
  } finally {
    chrome.tabs.onActivated?.removeListener(onActivated);
    chrome.tabs.onUpdated?.removeListener(onUpdated);
  }
}

function capturePageVisualOverview(identity: PageVisualTarget, signal: AbortSignal) {
  return withPageDebugger({ tabId: identity.tabId }, async (_target, sendCommand) => {
    await awaitWithAbort(assertCurrentDocument(identity), signal);
    signal.throwIfAborted();
    const metrics = await awaitWithAbort(sendCommand('Page.getLayoutMetrics'), signal) as {
      cssContentSize?: { x: number; y: number; width: number; height: number };
    } | undefined;
    const bounds = metrics?.cssContentSize;
    if (!bounds || ![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite)
      || bounds.width < 1 || bounds.height < 1) throw new Error('无法确定整页截图尺寸。');
    const width = Math.min(12000, bounds.width), height = Math.min(12000, bounds.height);
    const truncated = width < bounds.width || height < bounds.height;
    const scale = Math.min(1, PAGE_VISUAL_MAX_EDGE / Math.max(width, height));
    await awaitWithAbort(assertCurrentDocument(identity), signal);
    signal.throwIfAborted();
    const result = await awaitWithAbort(sendCommand('Page.captureScreenshot', {
      ...screenshotCaptureOptions({ quality: 85 }), captureBeyondViewport: true,
      clip: { x: bounds.x, y: bounds.y, width, height, scale },
    }), signal);
    await awaitWithAbort(assertCurrentDocument(identity), signal);
    return { dataUrl: `data:image/jpeg;base64,${result?.data || ''}`, fullPage: !truncated, truncated };
  }, { chrome, signal, timeoutMs: PAGE_VISUAL_TIMEOUT_MS });
}

function pageVisualCaptures() {
  return pageVisualCaptureService ??= createPageVisualCaptureService({
    async resolveTarget(request) {
      const tab = await activeTab(request);
      return { ...await documentIdentity(tab, request), title: tab.title };
    },
    verifyTarget: identity => assertCurrentDocument(identity),
    probe: (target, figureIds, pixels) => chrome.tabs.sendMessage(target.tabId, {
      type: 'EXPORT_PAGE_FIGURES', expectedUrl: target.url, figureIds, pixels,
    }, { documentId: target.documentId }),
    captureViewport: capturePageVisualViewport,
    capturePage: capturePageVisualOverview,
  });
}

/**
 * Capture the active page through CDP when possible. This avoids the
 * captureVisibleTab focus/rate-limit failures and is the same short-lived
 * debugger session used for deep structure reading.
 */
async function captureVisualContext(message: CaptureRequest = {}) {
  const tab = await activeTab(message);
  let identity;
  try {
    identity = await documentIdentity(tab, message);
  } catch (error) {
    // Chrome's PDF viewer blocks content scripts. CDP can still bind its
    // top-level frame/loader before and after a screenshot.
    if (message.documentId || (error as { code: string }).code === 'PAGE_CHANGED') throw error;
    identity = { tabId: tab.id, url: tab.url };
  }
  const target = { tabId: tab.id! };
  let cdpDocument: string | null = null;
  const checkIdentity = async (sendCommand: PageDebuggerSendCommand): Promise<Tab | void> => {
    if (identity.documentId) return assertCurrentDocument(identity);
    await activeTab({ tabId: identity.tabId, expectedUrl: identity.url });
    const tree = await withTimeout(sendCommand('Page.getFrameTree'), 8000, '无法确认截图文档。');
    const frame = tree?.frameTree?.frame;
    if (!frame?.id || !frame.loaderId) throw new Error('无法确认截图文档。');
    assertPageTarget({ expectedUrl: identity.url }, { url: frame.url });
    const key = `${frame.id}:${frame.loaderId}`;
    if (cdpDocument && key !== cdpDocument) {
      const error = new Error('页面在截图过程中发生了变化，请重试。') as Error & { code: string };
      error.code = 'PAGE_CHANGED';
      throw error;
    }
    cdpDocument = key;
  };
  return withPageDebugger(target, async (_target, sendCommand) => {
    await checkIdentity(sendCommand);
    const scope = message.scope === 'page' ? 'page' : 'viewport';
    const options = screenshotCaptureOptions();
    const result = await withTimeout(
      sendCommand('Page.captureScreenshot', options),
      12000,
      '页面截图超时。',
    );
    await checkIdentity(sendCommand);
    const dataUrl = `data:image/jpeg;base64,${result?.data || ''}`;
    if (!/^data:image\/jpeg;base64,[a-z0-9+/=]+$/i.test(dataUrl)) {
      throw new Error('没有获取到页面截图。');
    }
    const truncated = scope === 'page';
    return {
      images: [{
        ...identity,
        dataUrl,
        pageTitle: String(tab.title || ''),
        pageUrl: String(tab.url || ''),
        scope,
        fullPage: false,
        truncated,
      }],
      title: String(tab.title || ''),
      url: String(tab.url || ''),
      scope,
      ...identity as Omit<BoundPage, 'url'>,
      truncated,
    };
  }, { chrome, timeoutMs: 35000 });
}

function selectionVisualOwner(sender: Sender): string {
  const extensionRoot = chrome.runtime.getURL('');
  if (sender?.id !== chrome.runtime.id
    || (sender?.tab && !String(sender.tab.url || '').startsWith(extensionRoot))
    || !String(sender?.url || '').startsWith(extensionRoot)) {
    throw new Error('选区图片只能由扩展界面读取。');
  }
  return `${sender.id}:${sender.documentId || sender.url}`;
}

function selectionVisualToken(message: SelectionRequest, sender: Sender): string {
  const owner = selectionVisualOwner(sender);
  if (typeof message.captureToken !== 'string' || !/^[\w:-]{8,160}$/.test(message.captureToken)) {
    throw new Error('选区图片读取缺少有效任务身份。');
  }
  return `${owner}:${message.captureToken}`;
}

function selectionVisualKey(value: SelectionData | null | undefined): string {
  const visuals = (value?.visuals || []).map(visual => ({ id: visual.id, type: visual.type,
    src: visual.src, alt: visual.alt, title: visual.title }));
  return JSON.stringify({ text: value?.text || '', url: value?.url || '', visuals,
    visualCount: value?.visualCount || 0, visualsTruncated: value?.visualsTruncated === true, imageOnly: value?.imageOnly === true });
}

function cancelSelectionVisualContext(message: SelectionRequest, sender: Sender) {
  const key = selectionVisualToken(message, sender);
  const now = Date.now();
  for (const [token, expiry] of cancelledSelectionVisuals) if (expiry <= now) cancelledSelectionVisuals.delete(token);
  if (cancelledSelectionVisuals.size >= 128) cancelledSelectionVisuals.delete(cancelledSelectionVisuals.keys().next().value!);
  cancelledSelectionVisuals.set(key, now + 30000);
  selectionVisualCaptures.get(key)?.abort(new DOMException('选区图片读取已取消。', 'AbortError'));
  return { ok: true };
}

/** Explicit selection pixels share a fixed document and a cancellable read-only task. */
async function captureSelectionVisualContext(message: SelectionRequest, sender: Sender) {
  const key = selectionVisualToken(message, sender);
  if ((cancelledSelectionVisuals.get(key) || 0) > Date.now()) throw new DOMException('选区图片读取已取消。', 'AbortError');
  if (selectionVisualCaptures.has(key)) throw new Error('这项选区图片读取已经在执行。');
  if (!Number.isInteger(message.tabId) || !message.documentId || !message.expectedUrl
    || !Array.isArray(message.selection?.visuals) || !message.selection.visuals.length || message.selection.visuals.length > 3) {
    throw new Error('选区图片需要固定页面、文档与选中图片身份。');
  }
  const controller = new AbortController();
  selectionVisualCaptures.set(key, controller);
  const timer = setTimeout(() => controller.abort(new DOMException('读取选区图片超时，请重试。', 'TimeoutError')), 20000);
  const wait = async <T>(operation: () => T): Promise<Awaited<T>> => {
    controller.signal.throwIfAborted();
    const value = await awaitWithAbort(operation(), controller.signal);
    controller.signal.throwIfAborted();
    return value;
  };
  let identity: ExactPage;
  const verifyDocument = async () => {
    const tab = await wait(() => chrome.tabs.get(identity.tabId));
    assertPageTarget(identity, { ...tab, tabId: tab.id, documentId: identity.documentId });
    await wait(() => documentIdentity(tab, identity));
  };
  const probe = async (pixels: boolean): Promise<SelectionCapture> => {
    await verifyDocument();
    const results = await wait(() => chrome.scripting.executeScript({
      target: { tabId: identity.tabId, documentIds: [identity.documentId] }, injectImmediately: true,
      func: (expected: SelectionData, readPixels: boolean) => (globalThis as InjectedSurface).__unkAiSelectionVisuals?.capture(expected, readPixels),
      args: [message.selection!, pixels],
    }));
    const entry = results?.find(result => result.frameId === 0);
    assertPageTarget(identity, { tabId: identity.tabId, documentId: entry?.documentId, url: entry?.result?.selection?.url });
    const result = entry?.result;
    if (!result || selectionVisualKey(result.selection) !== selectionVisualKey(message.selection)
      || result.images?.length !== message.selection!.visuals!.length) throw new Error('网页选区或选中图片已变化，请重新选择后发送。');
    await verifyDocument();
    return result;
  };
  const geometryKey = (value: SelectionCapture): string => JSON.stringify(value.images.map(image => ({ id: image.figureId, rect: image.rect, pixelRatio: image.pixelRatio || 1 })));
  const bytes = (dataUrl: string): number => {
    if (!/^data:image\/(?:jpeg|png|webp);base64,[a-z0-9+/=]+$/i.test(dataUrl || '')) throw new Error('没有获取到所选图片的有效像素。');
    return Math.ceil((dataUrl.length - dataUrl.indexOf(',') - 1) * 0.75);
  };
  try {
    const tab = await wait(() => activeTab(message));
    identity = await wait(() => documentIdentity(tab, message));
    assertPageTarget({ expectedUrl: identity.url, ...pageTargetFields(message.selection) }, identity);
    const initial = await probe(true);
    const baseline = geometryKey(initial);
    const check = async () => {
      const current = await probe(false);
      if (geometryKey(current) !== baseline) throw new Error('选中图片的位置或大小已变化，请重新选择后发送。');
    };
    let totalBytes = 0;
    const images = [];
    for (let index = 0; index < initial.images.length; index += 1) {
      await check();
      const image = initial.images[index]!;
      if (image.figureId !== message.selection.visuals[index]!.id) throw new Error('选中图片身份不匹配。');
      let dataUrl = image.dataUrl;
      let width = image.width, height = image.height;
      if (!dataUrl) {
        const rect = image.rect!;
        if (![rect?.x, rect?.y, rect?.width, rect?.height].every(Number.isFinite) || rect.x < 0 || rect.y < 0
          || rect.width < 1 || rect.height < 1 || rect.width > 100000 || rect.height > 100000) throw new Error('所选图片的截图区域无效。');
        const pixelRatio = Number(image.pixelRatio) || 1;
        if (!Number.isFinite(pixelRatio) || pixelRatio < 0.25 || pixelRatio > 10) throw new Error('所选图片的像素比例无效。');
        const scale = Math.min(1, 1600 / (Math.max(rect.width, rect.height) * pixelRatio));
        dataUrl = await wait(() => withPageDebugger({ tabId: identity.tabId }, async (_target, sendCommand) => {
          await check();
          let styleToken;
          try {
            const styles = await wait(() => chrome.scripting.executeScript({
              target: { tabId: identity.tabId, documentIds: [identity.documentId] },
              func: () => (globalThis as InjectedSurface).__unkAiSelectionVisuals?.suppressSelection(),
            }));
            styleToken = styles?.[0]?.result;
            await check();
            const shot = await wait(() => sendCommand('Page.captureScreenshot', {
              format: 'jpeg', quality: 86, fromSurface: true, captureBeyondViewport: true,
              clip: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, scale },
            }));
            await check();
            return `data:image/jpeg;base64,${shot?.data || ''}`;
          } finally {
            if (styleToken) await withTimeout(chrome.scripting.executeScript({
              target: { tabId: identity.tabId, documentIds: [identity.documentId] },
              func: (token: string) => (globalThis as InjectedSurface).__unkAiSelectionVisuals?.restoreSelection(token), args: [styleToken],
            }), 1500, '恢复网页选区样式超时。').catch(() => {});
          }
        }, { chrome, signal: controller.signal, timeoutMs: 20000 }));
        width = Math.max(1, Math.round(rect.width * scale * pixelRatio)); height = Math.max(1, Math.round(rect.height * scale * pixelRatio));
      }
      totalBytes += bytes(dataUrl);
      if (totalBytes > 8 * 1024 * 1024) throw new Error('选区图片总大小超过 8 MiB，请减少所选图片后重试。');
      images.push({ dataUrl, figureId: image.figureId, caption: image.caption || '', width, height,
        pageUrl: identity.url, pageTitle: String(tab.title || ''), scope: 'selection', fullPage: false });
    }
    await check();
    return { ...identity, title: String(tab.title || ''), selection: initial.selection, images,
      truncated: initial.selection.visualsTruncated === true, visualCount: initial.selection.visualCount || images.length };
  } finally {
    clearTimeout(timer);
    if (selectionVisualCaptures.get(key) === controller) selectionVisualCaptures.delete(key);
    controller.abort();
  }
}

async function getBoundPageSelection(message: PageTarget) {
  const deadline = Date.now() + 6500;
  const wait = async <T>(operation: () => T): Promise<Awaited<T>> => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error('读取网页选区超时，请重试。');
    const value = await withTimeout(operation(), remaining, '读取网页选区超时，请重试。');
    if (Date.now() >= deadline) throw new Error('读取网页选区超时，请重试。');
    return value;
  };
  const tab = await wait(() => activeTab(message));
  const identity = await wait(() => documentIdentity(tab, message));
  const verifyDocument = async () => {
    const current = await wait(() => chrome.tabs.get(identity.tabId));
    assertPageTarget(identity, { ...current, tabId: current.id, documentId: identity.documentId });
    await wait(() => documentIdentity(current, identity));
  };
  const read = () => wait(() => chrome.tabs.sendMessage(identity.tabId, { type: 'GET_PAGE_SELECTION' }, { documentId: identity.documentId }));
  let selection;
  try { selection = await read(); }
  catch {
    await verifyDocument();
    await wait(() => chrome.scripting.executeScript({ target: { tabId: identity.tabId, documentIds: [identity.documentId] }, files: ['content/page-selection.js'], injectImmediately: true }));
    await verifyDocument();
    selection = await read();
  }
  await verifyDocument();
  if (!selection?.text) return null;
  assertPageTarget({ expectedUrl: identity.url }, selection);
  return { ...selection, ...identity };
}

async function sendToBoundVisibleTab(message: PageTarget, sender: Sender, buildPayload: (identity: ExactPage) => Record<string, unknown>, { timeoutMessage = '操作网页超时，请重试。', unavailableMessage = '无法操作当前网页，请重试。' } = {}) {
  const extensionRoot = chrome.runtime.getURL('');
  if (sender?.id !== chrome.runtime.id
    || (sender?.tab && !String(sender.tab.url || '').startsWith(extensionRoot))
    || !String(sender?.url || '').startsWith(extensionRoot)) {
    return { ok: false, reason: 'FORBIDDEN', message: '网页定位只能由扩展界面触发。' };
  }
  const deadline = Date.now() + 5500;
  const wait = async <T>(operation: () => T): Promise<Awaited<T>> => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error(timeoutMessage);
    const value = await withTimeout(operation(), remaining, timeoutMessage);
    if (Date.now() >= deadline) throw new Error(timeoutMessage);
    return value;
  };
  try {
    const tab = await wait(() => activeTab(message));
    const identity = await wait(() => documentIdentity(tab, message));
    await wait(() => assertCurrentDocument(identity, { visible: true }));
    const payload = buildPayload(identity);
    const send = () => wait(() => chrome.tabs.sendMessage(
      identity.tabId,
      payload,
      { documentId: identity.documentId },
    ));
    let response: SelectionResponse;
    try { response = await send(); }
    catch {
      await wait(() => assertCurrentDocument(identity, { visible: true }));
      await wait(() => chrome.scripting.executeScript({
        target: { tabId: identity.tabId, documentIds: [identity.documentId] },
        files: ['content/page-selection.js'],
        injectImmediately: true,
      }));
      await wait(() => assertCurrentDocument(identity, { visible: true }));
      response = await send();
    }
    await wait(() => assertCurrentDocument(identity, { visible: true }));
    if (!response || typeof response !== 'object') {
      return { ok: false, reason: 'UNAVAILABLE', message: unavailableMessage };
    }
    return { response, identity };
  } catch (error) {
    if ((error as { code: string })?.code === 'PAGE_CHANGED') {
      return { ok: false, reason: 'PAGE_CHANGED', message: (error as Error).message };
    }
    throw error;
  }
}

async function locateBoundPageSelection(message: SelectionRequest, sender: Sender) {
  const accentRgb = typeof message.accentRgb === 'string' ? message.accentRgb : '';
  const outcome = await sendToBoundVisibleTab(
    message,
    sender,
    () => ({ type: 'LOCATE_PAGE_SELECTION', expected: message.selection || null, ...(accentRgb ? { accentRgb } : {}) }),
    { timeoutMessage: '定位网页选区超时，请重试。', unavailableMessage: '无法定位当前网页选区，请重试。' },
  );
  if (!outcome.response) return outcome;
  const { response, identity } = outcome;
  let selection = null;
  if (response.selection?.text) {
    assertPageTarget({ expectedUrl: identity.url }, response.selection);
    selection = { ...response.selection, ...identity };
  }
  return { ...response, ...(selection ? { selection } : { selection: null }) };
}

async function locateBoundPageAnchor(message: SelectionRequest, sender: Sender) {
  const accentRgb = typeof message.accentRgb === 'string' ? message.accentRgb : '';
  const outcome = await sendToBoundVisibleTab(
    message,
    sender,
    () => ({
      type: 'LOCATE_PAGE_ANCHOR',
      anchorId: String(message.anchorId || ''),
      snippet: String(message.snippet || ''),
      tag: String(message.tag || ''),
      ...(accentRgb ? { accentRgb } : {}),
    }),
    { timeoutMessage: '定位网页原文超时，请重试。', unavailableMessage: '未在当前页面找到对应原文段落。' },
  );
  if (!outcome.response) return outcome;
  return outcome.response;
}

async function captureSiteResearch(message: PageTarget) {
  const tab = await activeTab(message);
  const identity = await documentIdentity(tab, message);
  const [entry] = await chrome.scripting.executeScript({
    target: { tabId: tab.id, documentIds: [identity.documentId] },
    world: 'MAIN',
    func: captureSiteResearchDiscovery,
  });
  assertPageTarget(identity, { tabId: tab.id, documentId: entry?.documentId, url: entry?.result?.url });
  await assertCurrentDocument(identity);
  return { ...entry!.result, ...identity };
}

chrome.tabs?.onRemoved?.addListener((tabId) => {
  if (!Number.isInteger(tabId)) return;
  Promise.resolve(chrome.storage.session?.get?.('pageSelection')).then((stored: { pageSelection?: SelectionData } | undefined) => {
    if (stored?.pageSelection?.tabId === tabId) {
      return chrome.storage.session.remove('pageSelection');
    }
    return undefined;
  }).catch(() => {});
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const networkMethod = message?.type === 'NETWORK_READING_START' ? 'start'
    : message?.type === 'NETWORK_READING_READ' ? 'read' : message?.type === 'NETWORK_READING_STOP' ? 'stop'
    : message?.type === 'NETWORK_READING_VALIDATE' ? 'validateGrant' : null;
  if (networkMethod && networkReadingService) {
    networkReadingService[networkMethod](message, sender).then(sendResponse)
      .catch(error => sendResponse({ error: error.code || 'NETWORK_READING_FAILED', message: error.message }));
    return true;
  }
  if (message?.type === 'LIST_READABLE_TABS') {
    if (sender?.id !== chrome.runtime.id || sender?.tab
      || !String(sender?.url || '').startsWith(chrome.runtime.getURL(''))) {
      sendResponse({ error: '标签页列表只能由扩展界面读取。' });
      return false;
    }
    chrome.tabs.query({ lastFocusedWindow: true }).then(allTabs => {
      const readable = (allTabs || [])
        .filter(tab => Number.isInteger(tab?.id) && /^https?:/i.test(tab.url || '') && !pageAccessError(tab.url))
        .map(tab => ({
          id: tab.id,
          title: String(tab.title || tab.url || '').slice(0, 200),
          url: String(tab.url || ''),
          favIconUrl: typeof tab.favIconUrl === 'string' && tab.favIconUrl.length <= 16384 ? tab.favIconUrl : '',
          active: Boolean(tab.active),
        }));
      readable.sort((a, b) => Number(b.active) - Number(a.active));
      sendResponse({ tabs: readable });
    }).catch(error => sendResponse({ error: error?.message || '读取标签页列表失败。' }));
    return true;
  }
  if (message?.type === 'EXTRACT_MULTIPLE_TABS') {
    if (sender?.id !== chrome.runtime.id || sender?.tab
      || !String(sender?.url || '').startsWith(chrome.runtime.getURL(''))) {
      sendResponse({ error: '多页读取只能由扩展界面发起。' });
      return false;
    }
    const targets: Array<PageTarget & { title?: string }> = Array.isArray(message.tabs) ? message.tabs.slice(0, 4) : [];
    if (targets.length < 1) {
      sendResponse({ error: '请至少选择 1 个标签页。' });
      return false;
    }
    Promise.all(targets.map(async target => {
      try {
        const page = await withTimeout(
          extractActivePage({ tabId: target.tabId, expectedUrl: target.expectedUrl }),
          8000,
          '读取该标签页超时。',
        );
        const title = page?.title || target.title || target.expectedUrl;
        const url = page?.url || target.expectedUrl;
        if (page?.pdf) {
          return {
            ok: false,
            tabId: target.tabId,
            title,
            url,
            error: '暂不支持直接引用 PDF 标签页，请切到该 PDF 后使用当前页阅读',
          };
        }
        const content = String(page?.text || page?.content || '').trim();
        const normalizedLength = content.replace(/\s+/g, ' ').trim().length;
        if (!content || normalizedLength < 20) {
          return {
            ok: false,
            tabId: target.tabId,
            title,
            url,
            error: '未读取到可用正文',
          };
        }
        return {
          ok: true,
          tabId: target.tabId,
          title,
          url,
          content,
          truncated: Boolean(page?.truncated),
        };
      } catch (error) {
        return {
          ok: false,
          tabId: target.tabId,
          title: target.title || target.expectedUrl,
          url: target.expectedUrl,
          error: (error as Error)?.message || '读取失败',
        };
      }
    })).then(pages => sendResponse({ pages }))
      .catch(error => sendResponse({ error: error?.message || '多页读取失败。' }));
    return true;
  }
  if (message?.type === 'CAPTURE_PAGE_TARGET') {
    if (sender?.id !== chrome.runtime.id || sender?.tab
      || !String(sender?.url || '').startsWith(chrome.runtime.getURL(''))) {
      sendResponse({ error: 'ERR_PAGE_TARGET_SENDER', message: '页面来源只能由扩展界面确认。' });
      return false;
    }
    withTimeout(activeTab(message).then(tab => documentIdentity(tab, message)), 4000, '确认页面来源超时。')
      .then(sendResponse).catch(error => sendResponse({ error: error.code || 'PAGE_TARGET_FAILED', message: error.message }));
    return true;
  }
  if (message?.type === 'CAPTURE_SITE_RESEARCH') {
    if (sender?.id !== chrome.runtime.id || sender?.tab
      || !String(sender?.url || '').startsWith(chrome.runtime.getURL(''))) {
      sendResponse({ error: 'ERR_RESEARCH_SENDER', message: '站内研究只能由扩展界面发起。' });
      return false;
    }
    withTimeout(captureSiteResearch(message), 7000, '读取站点目录超时，请重试。')
      .then(sendResponse).catch(error => sendResponse({ error: error.code || 'RESEARCH_DISCOVERY_FAILED', message: error.message }));
    return true;
  }
  if (message?.type === 'WEB_RESEARCH_FETCH') {
    if (sender?.id !== chrome.runtime.id || sender?.tab
      || !String(sender?.url || '').startsWith(chrome.runtime.getURL(''))) {
      sendResponse({ error: 'ERR_WEB_RESEARCH_SENDER', message: '联网检索只能由扩展界面发起。' });
      return false;
    }
    requestPublicResearchPage(message.url)
      .then(({ text, type, truncated, url }) => sendResponse({ text, contentType: type, truncated, url }))
      .catch(error => sendResponse({
        error: error?.name === 'TimeoutError' ? 'WEB_RESEARCH_TIMEOUT'
          : Number.isFinite(error?.status) ? 'WEB_RESEARCH_HTTP' : 'WEB_RESEARCH_FAILED',
        message: error?.message || '公开网页请求失败。',
      }));
    return true;
  }
  if (typeof message?.type === 'string' && message.type.startsWith('PLUGIN_PAGE_')) {
    if (sender?.id !== chrome.runtime.id || sender.url !== pluginSidebarUrl || !sender.documentId
      || !isPluginPageOwner(sender.documentId)) {
      sendResponse({ ok: false, error: '插件页面操作需要来自当前侧栏的有效许可。' });
      return false;
    }
    handlePluginPageMessage(message, sendResponse, sender.documentId).then((handled) => {
      if (!handled) sendResponse({ ok: false, error: '未知的插件页面操作消息。' });
    });
    return true;
  }
  if (typeof message?.type === 'string'
    && message.type.startsWith('AGENT_')
    && message.type !== 'AGENT_TAKEOVER') {
    if (sender?.id !== chrome.runtime.id || sender?.tab
      || !String(sender?.url || '').startsWith(chrome.runtime.getURL(''))) {
      sendResponse({ error: 'ERR_AGENT_SENDER', message: '页面操作只能由扩展界面发起。' });
      return false;
    }
    handleAgentMessage(message, sendResponse).then((handled) => {
      if (!handled) sendResponse({ error: 'ERR_AGENT_UNKNOWN', message: '未知的浏览器 Agent 消息。' });
    });
    return true;
  }
  if (message?.type === 'CAPTURE_PAGE_FIGURES' || message?.type === 'CANCEL_PAGE_VISUAL_CONTEXT'
    || (message?.type === 'CAPTURE_PAGE_VISUAL_CONTEXT' && message.captureToken !== undefined)) {
    try {
      const caller = pageVisualCaller(chrome.runtime, sender);
      const service = pageVisualCaptures();
      if (message.type === 'CANCEL_PAGE_VISUAL_CONTEXT') {
        sendResponse(service.cancel(message, caller));
        return false;
      }
      const kind = message.type === 'CAPTURE_PAGE_FIGURES' ? 'figure' : message.scope === 'page' ? 'page' : 'viewport';
      service.capture(message, caller, kind).then(sendResponse).catch(error => sendResponse({
        error: error?.code || error?.name || 'VISUAL_CAPTURE_FAILED', message: error?.message || error?.error || '读取页面图片失败。',
      }));
      return true;
    } catch (error) {
      sendResponse({ error: 'VISUAL_CAPTURE_REJECTED', message: (error as Error).message });
      return false;
    }
  }
  if (message?.type === 'CAPTURE_PAGE_VISUAL_CONTEXT') {
    captureVisualContext(message)
      .then(sendResponse)
      .catch((error) => sendResponse({
        ...captureFailure('VISUAL_CAPTURE_FAILED', error?.message || '页面截图失败。'),
      }));
    return true;
  }
  if (message?.type === 'CAPTURE_SELECTION_VISUAL_CONTEXT') {
    captureSelectionVisualContext(message, sender).then(sendResponse).catch(error => sendResponse({
      error: error?.code || error?.name || 'SELECTION_VISUAL_FAILED', message: error?.message || '选区图片读取失败。',
    }));
    return true;
  }
  if (message?.type === 'CANCEL_SELECTION_VISUAL_CONTEXT') {
    try { sendResponse(cancelSelectionVisualContext(message, sender)); }
    catch (error) { sendResponse({ error: 'SELECTION_VISUAL_SENDER', message: (error as Error).message }); }
    return false;
  }
  if (message?.type === 'CAPTURE_ACTIVE_TAB') {
    activeTab(message).then(async (tab) => {
      const identity = await documentIdentity(tab, message);
      if (message.fullPage !== true && message.mode !== 'full-page') {
        const quality = message.options?.captureQuality === undefined
          ? 82
          : normalizePageCaptureOptions(message.options).captureQuality;
        const dataUrl = await captureBoundVisible(identity, quality);
        if (!/^data:image\/jpeg;base64,/.test(dataUrl || '')) {
          throw new Error('没有获取到页面截图。');
        }
        return { dataUrl, ...identity, title: tab.title };
      }
      return captureFullPage(message, tab);
    }).then(sendResponse).catch((error) => sendResponse({
      ...captureFailure(error?.code, error?.message || '页面截图失败。'),
    }));
    return true;
  }
  if (message?.type === 'CAPTURE_FULL_PAGE'
    || message?.type === 'CAPTURE_PAGE_REGION'
    || message?.type === 'CAPTURE_PAGE_RECT') {
    if (message.type === 'CAPTURE_FULL_PAGE') {
      captureFullPage(message)
        .then(sendResponse)
        .catch((error) => sendResponse(
          captureFailure(error?.code, error?.message || '页面截图失败。'),
        ));
      return true;
    }
    captureRegion(message)
      .then(sendResponse)
      .catch((error) => sendResponse({
        ...captureFailure(error?.code, error?.message || '页面截图失败。'),
        error: error?.message || '页面截图失败。',
      }));
    return true;
  }
  if (typeof handleMcpProxyMessage === 'function' && handleMcpProxyMessage(message, sender, sendResponse)) return true;
  if (message?.type === 'CANCEL_PAGE_CAPTURE') {
    const cancelled = cancelCapture(String(message.token || ''));
    sendResponse({ ok: cancelled });
    return false;
  }
  if (message?.type === 'START_FIGURE_PICKER') {
    chrome.tabs.query({ active: true, lastFocusedWindow: true }).then(async ([tab]) => {
      if (!tab?.id || !/^https?:/i.test(tab.url || '')) throw new Error('当前页面不支持区域选择。');
      try {
        await chrome.tabs.sendMessage(tab.id, { type: 'START_FIGURE_PICKER' });
      } catch {
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: [PICKER_FILE] });
        await chrome.tabs.sendMessage(tab.id, { type: 'START_FIGURE_PICKER' });
      }
      return { ok: true };
    }).then(sendResponse).catch((error) => sendResponse({ error: error?.message || '无法开始选择图表。' }));
    return true;
  }
  if (message?.type === 'GET_PAGE_SELECTION') {
    const tabId = message.tabId;
    if (!Number.isInteger(tabId)) {
      sendResponse({ selection: null });
      return false;
    }
    withTimeout(getBoundPageSelection(message), 7000, '读取网页选区超时，请重试。')
      .then(selection => sendResponse({ selection }))
      .catch(error => sendResponse({ selection: null, error: error?.code || 'SELECTION_READ_FAILED', message: error?.message || '网页选区读取失败。' }));
    return true;
  }
  if (message?.type === 'LOCATE_PAGE_SELECTION') {
    if (!Number.isInteger(message.tabId)) {
      sendResponse({ ok: false, reason: 'INVALID_TARGET', message: '缺少有效的页面标签标识。' });
      return false;
    }
    withTimeout(locateBoundPageSelection(message, sender), 6000, '定位网页选区超时，请重试。')
      .then(sendResponse)
      .catch(error => sendResponse({
        ok: false,
        reason: error?.code || 'LOCATE_FAILED',
        message: error?.message || '无法定位当前网页选区。',
      }));
    return true;
  }
  if (message?.type === 'LOCATE_PAGE_ANCHOR') {
    if (!Number.isInteger(message.tabId)) {
      sendResponse({ ok: false, reason: 'INVALID_TARGET', message: '缺少有效的页面标签标识。' });
      return false;
    }
    withTimeout(locateBoundPageAnchor(message, sender), 6000, '定位网页原文超时，请重试。')
      .then(sendResponse)
      .catch(error => sendResponse({
        ok: false,
        reason: error?.code || 'LOCATE_FAILED',
        message: error?.message || '无法定位网页原文段落。',
      }));
    return true;
  }
  if (message?.type === 'PAGE_SELECTION_CHANGED') {
    if (sender?.id === chrome.runtime.id
      && Number.isInteger(sender?.tab?.id)
      && !(Number.isInteger(sender?.frameId) && sender.frameId !== 0)
      && sender.tab!.active !== false) {
      if (message.payload) {
        chrome.storage.session.set({
          pageSelection: {
            ...message.payload,
            tabId: sender.tab!.id,
            ...(sender.documentId ? { documentId: sender.documentId } : {}),
            ...(sender.url ? { url: sender.url } : {}),
          },
        }).catch(() => {});
      } else {
        Promise.resolve(chrome.storage.session.get?.('pageSelection')).then((stored: { pageSelection?: SelectionData } | undefined) => {
          const current = stored?.pageSelection;
          if (!current) return;
          if (current.tabId !== sender.tab!.id) return;
          if (current.documentId && sender.documentId && current.documentId !== sender.documentId) return;
          return chrome.storage.session.remove('pageSelection');
        }).catch(() => {});
      }
    }
    return false;
  }
  if (message?.type === 'PAGE_FIGURE_PICKED') {
    chrome.storage.session.set({ pageFigurePick: message.payload ? {
      ...message.payload,
      ...(Number.isInteger(sender?.tab?.id) ? { tabId: sender.tab!.id } : {}),
      ...(sender?.documentId ? { documentId: sender.documentId } : {}),
    } : null }).catch(() => {});
    return false;
  }
  if (message?.type === 'CLEAR_PAGE_SELECTION') {
    chrome.storage.session.remove('pageSelection').catch(() => {});
    return false;
  }
  if (message?.type !== 'EXTRACT_PAGE' && message?.type !== 'EXTRACT_DEEP_PAGE') return false;

  const deep = message.type === 'EXTRACT_DEEP_PAGE' || message.deepReading === true;
  const extraction = extractActivePage({
    ...pageTargetFields(message),
    maxBudget: message.maxBudget,
    options: message.options,
    includeStructure: message.includeStructure,
    includeLinks: message.includeLinks,
    lazyLoad: message.lazyLoad,
    lazyOptions: message.lazyOptions,
  }).then(async (page) => {
    if (!deep || !page || page.error || page.pdf) return page;
    const tab = await chrome.tabs.get(page.tabId!);
    checkedTab(tab);
    return captureDeepReading(tab, page as BoundExtraction);
  });

  extraction
    .then((page) => {
      if (page?.pdf) {
        sendResponse({ pdf: page.pdf });
        return;
      }
      if (!page || typeof page.text !== 'string') throw new Error('没有提取到可用的网页正文。');
      if (page.error) throw new Error(String(page.error));
      sendResponse({
        ...pageTargetFields(page),
        capturedAt: new Date().toISOString(),
        title: String(page.title || '未命名网页'),
        url: String(page.url || ''),
        text: page.text,
        truncated: Boolean(page.truncated),
        sections: Array.isArray(page.sections) ? page.sections : [],
        figures: Array.isArray(page.figures) ? page.figures : [],
        links: Array.isArray(page.links) ? page.links : [],
        tables: Array.isArray(page.structure?.tables) ? page.structure.tables : [],
        structure: page.structure && typeof page.structure === 'object' ? page.structure : null,
        ...(page.videoPlayer ? { videoPlayer: page.videoPlayer } : {}),
        ...(page.viewportSlice ? { viewportSlice: page.viewportSlice } : {}),
        ...(page.pageComments ? { pageComments: page.pageComments } : {}),
        ...(page.visualSignal ? { visualSignal: page.visualSignal } : {}),
        ...(Array.isArray(page.anchors) && page.anchors.length ? { anchors: page.anchors } : {}),
        lazyMaterialization: page.lazyMaterialization || null,
        deepReading: page.deepReading || null,
      });
    })
    .catch((error) => sendResponse({ error: error?.message || '网页正文读取失败。', code: error?.code || '' }));

  return true;
});
