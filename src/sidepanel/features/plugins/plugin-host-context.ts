import type { DiagnosticInput } from '../../../utils/diagnostic-schema.ts';
import { safeDiagnostic, diagnosticFailure } from '../../../utils/diagnostic-observer.ts';
import type { ModelGateway } from '../../../app/model-gateway.ts';
import type { Conversation, PageContext, PageTarget, PluginSnapshot, RequestProfile } from '../../../types/domain.ts';
import type { PluginActiveContext, PluginBrowserSession, PluginChatState, PluginEffectScope, PluginManifest, PluginPageSnapshot, PluginPermission, PluginTextInput, PluginThemeSnapshot } from '../../../types/plugin-sdk.ts';
import type { PluginSettings, PluginStore } from './plugin-store.ts';
import { PLUGIN_DATA_LIMIT_BYTES } from './plugin-store.ts';
import type { createPluginImageSaver } from './plugin-image-save.ts';
import { canPluginAttachToReply } from './plugin-image-save.ts';
import { awaitWithAbort } from '../../../utils/abortable.ts';
import { prepareAttachment, prepareImageDataUrl } from '../../../utils/attachments.ts';
import { IMAGE_MODEL_REQUIRED, IMAGE_TURN_TIMEOUT_MS } from '../../../utils/image-generation-command.ts';
import { assertPageTarget, requireBoundPageTarget } from '../../../utils/page-target.ts';
import { createResearchToolSession } from '../web-research/research-tools.ts';
import { createPublicResearchTransport } from '../web-research/public-research-transport.ts';
import { createPluginAssets, encodeCanvas, rasterBlob, readRaster } from './plugin-assets.ts';
import { pluginSnapshot } from './plugin-context.ts';
import { createPluginRegions } from './plugin-region-manager.ts';
import { scopedAttribute } from './plugin-style-manager.ts';
import { createPluginZip, MAX_DOWNLOAD_BYTES } from './plugin-archive.ts';
import { createMessageBlocks } from './plugin-message-blocks.ts';
import { createPluginPageFigures } from './plugin-page-figures.ts';

export interface PluginPorts {
  diagnostic?(event: DiagnosticInput): unknown;
  shell: HTMLElement;
  input: HTMLTextAreaElement;
  store: PluginStore;
  modelGateway: ModelGateway;
  profileFor(image?: boolean): RequestProfile | null | undefined;
  pageEnabled(): boolean;
  sendPageMessage(message: object): Promise<unknown>;
  connectPageControl?(): chrome.runtime.Port;
  captureTarget(signal: AbortSignal): Promise<(PageTarget & { id?: number }) | null>;
  readPage(target: PageTarget, deep: boolean, signal: AbortSignal): Promise<PageContext | null>;
  download(input: { filename: string; blob: Blob; signal: AbortSignal }): Promise<unknown>;
  saveImage: ReturnType<typeof createPluginImageSaver>;
  prefill(text: string): void;
  submit(text: string): Promise<unknown>;
  notify(message: string): void;
  openLightbox?(input: { items: readonly { src: string; name: string }[]; index: number }): void;
  openSettings?(): void;
  isBusy?(): boolean;
}

type ImageRequest = Parameters<PluginActiveContext['image']['generate']>[0];
function modelOrigin(profile: RequestProfile) {
  try { return new URL(profile.endpointUrl).origin; } catch { return ''; }
}
type PluginHost = {
  context: PluginActiveContext;
  snapshot(): PluginSnapshot;
  adoptDraft(conversation: Conversation): Promise<void>;
  syncBlocks: ReturnType<typeof createMessageBlocks>['sync'];
  notifyChatState(): void;
};

/** The owner supplies only bounded adapters. An active scope never exposes a
 * model run, mutable conversation or underlying storage area to a plugin. */
export function createPluginHostContext(manifest: PluginManifest, scope: PluginEffectScope, settings: PluginSettings,
  ports: PluginPorts, exit: () => void,
  getOwner: () => Partial<Conversation> | null | undefined = () => null): PluginHost {
  const { id, name } = manifest;
  const allowed = new Set(manifest.permissions.filter(key => settings.enabled && settings.grants.includes(key)));
  function check(permission?: PluginPermission) {
    scope.signal.throwIfAborted();
    if (permission && !allowed.has(permission)) throw new Error('工作台未获此权限，请在设置的插件中心查看。');
  }
  function signalFor(ms: number, extra?: AbortSignal) {
    const signal = AbortSignal.any([scope.signal, AbortSignal.timeout(ms), ...(extra ? [extra] : [])]);
    signal.throwIfAborted();
    return signal;
  }
  const regions = createPluginRegions(ports.shell, id, scope);
  const blocks = createMessageBlocks(id, scope);
  const placeholder = scopedAttribute(scope, ports.input, 'placeholder');
  const storage = ports.store.scoped(id, scope.signal);
  let stagedDraft: string | undefined;
  let adoptedKey: string | undefined;
  let adoption: Promise<void> | undefined;
  scope.onDispose(() => { stagedDraft = undefined; });
  function draftKey(owner = getOwner()) {
    return owner?.id ? JSON.stringify([owner.id, owner.createdAt, owner.storageGeneration]) : undefined;
  }
  function verifyDraft(key: string | undefined) {
    check('storage');
    if (draftKey() !== key) throw new Error('会话已变化，请回到原会话核对草稿。');
  }
  function prepareStagedDraft(value: unknown): string | undefined {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) return;
    const envelope = '{"version":1,"values":{"draft:":' + serialized + '}}';
    if (new TextEncoder().encode(envelope).length > PLUGIN_DATA_LIMIT_BYTES) {
      throw new Error('工作台临时草稿上限为 64 KiB，请精简后重试。');
    }
    return serialized;
  }
  async function persistStagedDraft(key: string, value: unknown) {
    const pending = storage.draft(key, () => verifyDraft(key), 'set', value, { expected: undefined })
      .then(() => { stagedDraft = undefined; });
    adoption = pending;
    try { await pending; }
    finally { if (adoption === pending) adoption = undefined; }
  }
  async function adoptDraft(conversation: Conversation): Promise<void> {
    if (stagedDraft === undefined) return;
    const key = draftKey(conversation);
    verifyDraft(key);
    if (!key || (adoptedKey && adoptedKey !== key)) throw new Error('会话已变化，请回到原会话核对草稿。');
    if (adoption) return adoption;
    adoptedKey = key;
    await persistStagedDraft(key, JSON.parse(stagedDraft));
  }
  async function draft(action: 'read' | 'set' | 'remove', value?: unknown, condition?: { expected: unknown }) {
    check('storage');
    const key = draftKey();
    const verify = () => verifyDraft(key);
    const capturedValue = structuredClone(value);
    const capturedCondition = structuredClone(condition);
    while (adoption && key === adoptedKey) {
      const pending = adoption;
      try { await pending; } catch { /* The staged draft is still available. */ }
      verify();
    }
    if (!key || (key === adoptedKey && stagedDraft !== undefined)) {
      const current = stagedDraft === undefined ? undefined : JSON.parse(stagedDraft);
      if (action === 'read') return current;
      if (capturedCondition && stagedDraft !== JSON.stringify(capturedCondition.expected)) {
        throw new Error('本机草稿已变化，请重新查看。');
      }
      if (action === 'remove') { stagedDraft = undefined; return; }
      if (!key) { stagedDraft = prepareStagedDraft(capturedValue); return; }
      // A failed migration never replaces a draft already written by another window.
      await persistStagedDraft(key, capturedValue);
      verify();
      return;
    }
    const result = await storage.draft(key, verify, action, capturedValue, capturedCondition);
    verify();
    return result;
  }
  const assets = createPluginAssets(scope);
  const providers = new Set<() => string>();
  const submitted = new WeakSet<MouseEvent>();
  function readTheme(): PluginThemeSnapshot {
    const doc = ports.shell.ownerDocument;
    const root = doc?.documentElement;
    const mode = root?.dataset?.theme === 'dark' ? 'dark' : 'light';
    const palette = root?.dataset?.accent || root?.dataset?.colorTheme || 'forest';
    const font = root?.dataset?.font || 'system';
    const density = root?.dataset?.density || 'comfortable';
    const texture = root?.dataset?.texture || 'none';
    const reducedMotion = Boolean(doc?.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
    return Object.freeze({ mode, palette, font, density, texture, reducedMotion });
  }
  const themeListeners = new Set<(theme: PluginThemeSnapshot) => void>();
  let lastTheme = readTheme();
  let disconnectTheme: (() => void) | undefined;
  function publishTheme() {
    if (scope.signal.aborted || !themeListeners.size) return;
    const next = readTheme();
    if (next.mode === lastTheme.mode
      && next.palette === lastTheme.palette
      && next.font === lastTheme.font
      && next.density === lastTheme.density
      && next.texture === lastTheme.texture
      && next.reducedMotion === lastTheme.reducedMotion) return;
    lastTheme = next;
    for (const listener of [...themeListeners]) {
      if (scope.signal.aborted) break;
      try { listener(next); } catch { /* Independent theme listener. */ }
    }
  }
  function ensureThemeObserver() {
    if (disconnectTheme) return;
    lastTheme = readTheme();
    const doc = ports.shell.ownerDocument;
    const root = doc?.documentElement;
    const cleanups: Array<() => void> = [];
    if (root && typeof MutationObserver === 'function') {
      const observer = new MutationObserver(() => publishTheme());
      observer.observe(root, { attributes: true, attributeFilter: ['data-theme', 'data-accent', 'data-color-theme', 'data-font', 'data-density', 'data-texture'] });
      cleanups.push(() => observer.disconnect());
    }
    const media = doc?.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (media?.addEventListener) {
      const onMedia = () => publishTheme();
      media.addEventListener('change', onMedia);
      cleanups.push(() => media.removeEventListener('change', onMedia));
    }
    disconnectTheme = () => {
      for (const stop of cleanups.splice(0)) stop();
      disconnectTheme = undefined;
    };
  }
  function readChatState(): PluginChatState {
    const owner = getOwner();
    const messageCount = Array.isArray(owner?.messages) ? owner.messages.length : 0;
    return Object.freeze({
      hasConversation: Boolean(owner?.id),
      messageCount,
      canAttachToReply: canPluginAttachToReply(id, owner),
      isBusy: Boolean(ports.isBusy?.()),
    });
  }
  const chatListeners = new Set<(state: PluginChatState) => void>();
  let lastChatState = readChatState();
  function notifyChatState() {
    if (scope.signal.aborted || !chatListeners.size) return;
    const next = readChatState();
    if (next.hasConversation === lastChatState.hasConversation
      && next.messageCount === lastChatState.messageCount
      && next.canAttachToReply === lastChatState.canAttachToReply
      && next.isBusy === lastChatState.isBusy) return;
    lastChatState = next;
    for (const listener of [...chatListeners]) {
      if (scope.signal.aborted) break;
      try { listener(next); } catch { /* Independent chat state listener. */ }
    }
  }
  scope.onDispose(() => {
    providers.clear();
    themeListeners.clear();
    disconnectTheme?.();
    chatListeners.clear();
  });
  function snapshot() {
    check();
    const texts: string[] = [];
    for (const provider of providers) {
      const text = provider();
      check();
      if (typeof text !== 'string') throw new Error('工作台提供的资料格式错误。');
      if (text.trim()) texts.push(text);
    }
    const result = pluginSnapshot({ version: 1, id, name, context: texts.join('\n\n'), compatibility: manifest.compatibility });
    if (result.truncated) throw new Error('工作台资料超出本轮预算，请精简后再发送。');
    return result;
  }
  let running = 0;
  async function modelOperation<T>(permission: 'model' | 'image-generation' | 'research', signal: AbortSignal, run: () => Promise<T>) {
    check(permission);
    if (running >= 2) throw new Error('请等待当前工作台请求完成。');
    running++;
    try {
      const result = await awaitWithAbort(run(), signal);
      signal.throwIfAborted();
      return result;
    } catch (error) {
      signal.throwIfAborted();
      // Provider errors can include full URLs and response bodies.
      if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
        throw new DOMException('工作台请求已取消或超时。', error.name);
      }
      throw new Error(permission === 'image-generation' ? '生图失败，请检查模型、参考图和服务支持的尺寸。' : '工作台请求失败，请检查服务配置后重试。');
    } finally { running--; }
  }
  async function textRequest(input: PluginTextInput, onDelta?: (chunk: string) => void) {
    check('model');
    const signal = signalFor(30000, input.signal);
    const profile = ports.profileFor();
    if (!profile?.model) throw new Error('请先选择对话模型。');
    if (input.expectedDestination && (input.expectedDestination.model !== (profile.remoteModel || profile.model)
      || input.expectedDestination.origin !== modelOrigin(profile))) throw new Error('模型服务已变更，请重新核对发送范围。');
    const { messages, temperature = 0, maxTokens = 1000 } = input;
    if (!Array.isArray(messages) || !messages.length || messages.length > 24 || !Number.isSafeInteger(maxTokens) || maxTokens < 1
      || !Number.isFinite(temperature) || temperature < 0 || temperature > 2) throw new Error('工作台请求参数无效。');
    let chars = 0;
    const safe = messages.map(message => {
      if (!message || !['user', 'assistant'].includes(message.role) || typeof message.content !== 'string'
        || (chars += message.content.length) > 12000) throw new Error('辅助请求仅接受 12000 字以内的对话文本。');
      return { role: message.role, content: message.content };
    });
    const ids = input.imageAssetIds;
    if (ids !== undefined) {
      check('vision');
      if (!profile.supportsVision) throw new Error('请先选择支持图片理解的对话模型。');
      if (!Array.isArray(ids) || ids.length < 1 || ids.length > 4 || ids.some(id => typeof id !== 'string')
        || new Set(ids).size !== ids.length || safe.at(-1)?.role !== 'user') throw new Error('请选择 1–4 张不同的工作台图片。');
    }
    const photos = (ids ?? []).map(key => ({ key, blob: assets.getBlob(key) }));
    if (photos.reduce((sum, item) => sum + item.blob.size, 0) > 16 * 1024 * 1024) throw new Error('视觉请求的图片总量超过 16 MiB。');
    return modelOperation('model', signal, async () => {
      const run = ports.modelGateway.createRun({ runId: `plugin-${id}-${crypto.randomUUID()}`, profile, signal });
      try {
        const pictures = [];
        for (const { blob } of photos) {
          signal.throwIfAborted();
          const url = await readRaster(blob, signal);
          signal.throwIfAborted();
          pictures.push({ type: 'image_url', image_url: { url } });
        }
        if (photos.some(item => assets.getBlob(item.key) !== item.blob)) throw new Error('图片已更换。');
        const payload = pictures.length ? [...safe.slice(0, -1), { role: 'user',
          content: [{ type: 'text', text: safe.at(-1)!.content }, ...pictures] }] : safe;
        return await run.request({ requestId: 'assist', purpose: 'plugin-assist', messages: payload,
          temperature, maxTokens: Math.min(maxTokens, profile.maxTokens || 1200, 1200),
          ...(onDelta ? { onAssistDelta: (chunk: string) => { if (!signal.aborted) onDelta(chunk); } } : {}) });
      } finally { run.dispose(); }
    });
  }
  async function imageRequest({ prompt, size, signal: external }: ImageRequest, reference?: Blob) {
    check('image-generation');
    const signal = signalFor(IMAGE_TURN_TIMEOUT_MS, external);
    const profile = ports.profileFor(true);
    if (!profile?.imageProfile?.model) throw new Error(IMAGE_MODEL_REQUIRED);
    return modelOperation('image-generation', signal, async () => {
      const run = ports.modelGateway.createRun({ runId: `plugin-image-${id}-${crypto.randomUUID()}`, profile, signal });
      try {
        const referenceImage = reference ? await readRaster(reference, signal) : undefined;
        signal.throwIfAborted();
        const result = await run.request({ requestId: 'image', purpose: 'image-generation', prompt, size, referenceImage });
        signal.throwIfAborted();
        return await assets.put(rasterBlob(result.dataUrl), signal);
      } finally { run.dispose(); }
    });
  }
  // Each explicit search has a fresh cache and its own source ID namespace.
  let research: { session: ReturnType<typeof createResearchToolSession>; owner: PluginEffectScope; handles: Map<string, string> } | undefined;
  async function lookup(args: { query: string } | { sourceId: string }, external?: AbortSignal) {
    check('research');
    const signal = signalFor(15000, external);
    const profile = ports.profileFor();
    const fetch = 'sourceId' in args;
    if (!profile || profile.webSearchEnabled === false || (fetch && profile.webFetchEnabled === false)) throw new Error('请先开启联网检索和所需的正文读取。');
    return modelOperation('research', signal, async () => {
      if (!fetch) {
        void research?.owner.dispose();
        research = undefined;
        const owner = scope.fork('search');
        try {
          const fallback = createPublicResearchTransport();
          const connection = ports.modelGateway.createRun({ runId: `plugin-search-${crypto.randomUUID()}`, profile, signal: owner.signal });
          owner.onDispose(connection.dispose);
          const session = createResearchToolSession({ connection, signal: owner.signal, fetchEnabled: profile.webFetchEnabled,
            maxCalls: 6, maxSearches: 3,
            fallbackSearch: fallback.search, fallbackFetch: fallback.fetch });
          owner.onDispose(session.dispose);
          research = { session, owner, handles: new Map() };
        } catch (error) { void owner.dispose(); throw error; }
      }
      const active = research;
      const sourceId = fetch ? active?.handles.get(args.sourceId) : undefined;
      if (!active || (fetch && !sourceId)) throw new Error('该来源已失效。');
      const result = await active.session.execute({ id: crypto.randomUUID(), type: 'function',
        function: { name: fetch ? 'read_webpage' : 'web_search', arguments: JSON.stringify(fetch ? { sourceId } : args) } }, { signal });
      signal.throwIfAborted();
      active.owner.signal.throwIfAborted();
      if (result.kind === 'search') {
        return { ...result, sources: result.sources.map(source => {
          const handle = crypto.randomUUID();
          active.handles.set(handle, source.sourceId);
          return { ...source, sourceId: handle };
        }) };
      }
      if (!fetch || result.source.sourceId !== sourceId) throw new Error('正文与来源不符。');
      return { ...result, source: { ...result.source, sourceId: args.sourceId } };
    });
  }
  const pageFigures = createPluginPageFigures(ports, scope, check, assets);
  const boundTabs = new Map<string, { tabId: number; origin: string; url: string; documentId: string; snapshotId?: string }>();
  async function releaseTab(tabKey: string) {
    const bound = boundTabs.get(tabKey);
    boundTabs.delete(tabKey);
    if (bound) await awaitWithAbort(ports.sendPageMessage({ type: 'PLUGIN_PAGE_RELEASE', tabId: bound.tabId, leaseId: tabKey }),
      AbortSignal.timeout(1500)).catch(() => {});
  }
  let pagePort: chrome.runtime.Port | undefined;
  let pagePortReady: Promise<void> | undefined;
  function ensurePagePort() {
    if (pagePortReady || !ports.connectPageControl) return pagePortReady;
    const port = ports.connectPageControl();
    pagePort = port;
    pagePortReady = new Promise<void>((resolve, reject) => {
      port.onMessage.addListener((message: { ready?: boolean }) => { if (message?.ready) resolve(); });
      port.onDisconnect.addListener(() => {
        if (pagePort === port) {
          pagePort = undefined;
          pagePortReady = undefined;
          boundTabs.clear();
        }
        reject(new Error('页面操作连接已断开，请重新绑定。'));
      });
    });
    return pagePortReady;
  }
  scope.onDispose(() => {
    if (pagePort) pagePort.disconnect();
    else for (const key of boundTabs.keys()) void releaseTab(key);
    boundTabs.clear();
  });
  async function browserSend(message: { type: string; leaseId: string; tabId?: number }, external?: AbortSignal) {
    check('page-control');
    const signal = signalFor(15000, external);
    await awaitWithAbort(ensurePagePort(), signal);
    signal.throwIfAborted();
    const requestId = crypto.randomUUID();
    const cancel = () => {
      void ports.sendPageMessage({ type: 'PLUGIN_PAGE_CANCEL', leaseId: message.leaseId, requestId }).catch(() => {});
    };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      const reply = await awaitWithAbort(ports.sendPageMessage({ ...message, pluginId: id, requestId }), signal) as Record<string, unknown> | undefined;
      signal.throwIfAborted();
      if (reply?.ok !== true) throw new Error(String(reply?.error || reply?.message || '页面操作失败，结果可能不明。'));
      return reply;
    } finally { signal.removeEventListener('abort', cancel); }
  }
  function requireBoundTab(tabKey: string) {
    check('page-control');
    const bound = boundTabs.get(tabKey);
    if (!bound) throw new Error('目标标签页未绑定或已失效，请重新绑定。');
    return bound;
  }
  function identity(tabKey: string) {
    const { tabId, url, origin, snapshotId } = requireBoundTab(tabKey);
    return { leaseId: tabKey, tabId, expectedOrigin: origin, expectedUrl: url, snapshotId };
  }
  const tabControl: PluginBrowserSession = {
    releaseTab,
    async bindCurrentTab(external, expectedOrigin) {
      const tabKey = crypto.randomUUID();
      const request = { type: 'PLUGIN_PAGE_BIND_CURRENT', leaseId: tabKey, expectedOrigin };
      const reply = await browserSend(request, external);
      const tabId = Number(reply.tabId);
      const url = String(reply.url || '');
      const title = String(reply.title || '');
      const origin = String(reply.origin || '');
      const documentId = String(reply.documentId || '');
      if (!Number.isInteger(tabId) || tabId < 0 || !documentId || !origin) throw new Error('未能确认当前网页文档。');
      boundTabs.set(tabKey, { tabId, origin, url, documentId });
      return { tabKey, url, title, origin };
    },
    async captureRegion(tabKey, snapshotId, ref, external) {
      const bound = requireBoundTab(tabKey);
      if (bound.snapshotId !== snapshotId) throw new Error('简历预览已变化。');
      const request = { type: 'PLUGIN_PAGE_REGION', ...identity(tabKey), ref };
      const rect = async () => browserSend(request, external);
      const region = await rect();
      const { x, y, w, h, viewportWidth, viewportHeight } = region;
      if (![x, y, w, h, viewportWidth, viewportHeight].every(value => typeof value === 'number' && Number.isFinite(value))) {
        throw new Error('无法确认简历预览区域。');
      }
      return pageFigures.captureBoundRegion({ tabId: bound.tabId, url: bound.url, documentId: bound.documentId },
        { x: Number(x), y: Number(y), w: Number(w), h: Number(h), viewportWidth: Number(viewportWidth), viewportHeight: Number(viewportHeight) }, async () => {
          const current = await rect();
          if (bound.snapshotId !== snapshotId || ['x', 'y', 'w', 'h', 'viewportWidth', 'viewportHeight'].some(key => current[key] !== region[key])) {
            throw new Error('简历预览已变化，已舍弃截图。');
          }
        }, external);
    },
    async focusTab(tabKey, external) {
      await browserSend({ type: 'PLUGIN_PAGE_FOCUS', ...identity(tabKey) }, external);
    },
    async observe(tabKey, options) {
      const bound = requireBoundTab(tabKey);
      const message = {
        type: 'PLUGIN_PAGE_OBSERVE',
        ...identity(tabKey),
        selector: options?.selector,
        includeStructure: options?.includeStructure === true,
      };
      const reply = await browserSend(message, options?.signal);
      check('page-control');
      if (boundTabs.get(tabKey) !== bound || typeof reply.snapshotId !== 'string' || typeof reply.url !== 'string') {
        throw new Error('页面来源已失效。');
      }
      bound.url = reply.url;
      bound.snapshotId = reply.snapshotId;
      const flags = (reply.flags || {}) as { captcha?: boolean; login?: boolean; payment?: boolean };
      return {
        snapshotId: reply.snapshotId,
        tabKey,
        url: bound.url,
        title: String(reply.title || ''),
        text: String(reply.text || ''),
        flags: { captcha: Boolean(flags.captcha), login: Boolean(flags.login), payment: Boolean(flags.payment) },
        items: Array.isArray(reply.items) ? reply.items as PluginPageSnapshot['items'] : [],
        containers: Array.isArray(reply.containers) ? reply.containers as PluginPageSnapshot['containers'] : [],
        capturedAt: Number(reply.capturedAt) || Date.now(),
      };
    },
    async click(tabKey, target, external) {
      const request = { type: 'PLUGIN_PAGE_CLICK', ...identity(tabKey), target };
      const reply = await browserSend(request, external);
      return { ok: true, url: String(reply.url || request.expectedUrl) };
    },
    async type(tabKey, target, textValue, options) {
      const request = { type: 'PLUGIN_PAGE_TYPE', ...identity(tabKey), target, text: textValue,
        clear: options?.clear !== false, pressEnter: options?.pressEnter === true };
      await browserSend(request, options?.signal);
      return { ok: true };
    },
    async scroll(tabKey, options) {
      const request = { type: 'PLUGIN_PAGE_SCROLL', ...identity(tabKey), ref: options.ref, selector: options.selector, deltaY: options.deltaY };
      const reply = await browserSend(request, options.signal);
      return { ok: true, scrollTop: Number(reply.scrollTop) || 0, maxScrollTop: Number(reply.maxScrollTop) || 0 };
    },
    async checkTakeover(tabKey, external) {
      const reply = await browserSend({ type: 'PLUGIN_PAGE_CHECK_TAKEOVER', ...identity(tabKey) }, external);
      return { tookOver: Boolean(reply.tookOver) };
    },
    async resetTakeover(tabKey, external) {
      await browserSend({ type: 'PLUGIN_PAGE_RESET_TAKEOVER', ...identity(tabKey) }, external);
    },
  };
  async function observe<T>(stage: 'scan' | 'capture' | 'export' | 'model' | 'saving', work: () => Promise<T>) {
    const context = { conversationId: getOwner()?.id, requestId: crypto.randomUUID() };
    const start = Date.now();
    safeDiagnostic(ports.diagnostic, { event: 'diagnostic.started', source: 'sidepanel', context, data: { stage } });
    try {
      const result = await work();
      safeDiagnostic(ports.diagnostic, { event: 'diagnostic.completed', source: 'sidepanel', context,
        data: { stage, durationMs: Date.now() - start, ...(Array.isArray(result) ? { count: result.length } : {}) } });
      return result;
    } catch (error) {
      safeDiagnostic(ports.diagnostic, { event: (error as Error)?.name === 'AbortError' ? 'diagnostic.cancelled' : 'diagnostic.failed',
        source: 'sidepanel', context, data: { stage, durationMs: Date.now() - start }, error: diagnosticFailure(error as Error) });
      throw error;
    }
  }
  const context: PluginActiveContext = {
    manifest, scope, assets,
    ui: { mountRegion: regions.mountRegion, mountStyle: regions.mountStyle, setShellLayout: regions.setShellLayout,
      isWorkbenchVisible: regions.isWorkbenchVisible, setWorkbenchVisible: regions.setWorkbenchVisible,
      async openLightbox(assetIds, { index = 0, names = [] } = {}) {
        check();
        if (!Array.isArray(assetIds) || !assetIds.length || assetIds.length > 15 || assetIds.some(assetId => typeof assetId !== 'string')) {
          throw new Error('请选择 1–15 张有效工作台图片。');
        }
        const blobs = assetIds.map(assetId => ({ assetId, blob: assets.getBlob(assetId) }));
        const signal = signalFor(10000);
        const items: { src: string; name: string }[] = [];
        for (let i = 0; i < blobs.length; i++) {
          signal.throwIfAborted();
          const { assetId, blob } = blobs[i]!;
          const src = await readRaster(blob, signal);
          signal.throwIfAborted();
          if (assets.getBlob(assetId) !== blob) throw new Error('图片已更换，请重新打开预览。');
          const customName = typeof names?.[i] === 'string' ? names[i]!.trim().slice(0, 100) : '';
          items.push({ src, name: customName || `图片 ${i + 1}` });
        }
        signal.throwIfAborted();
        const safeIndex = Number.isSafeInteger(index) ? Math.max(0, Math.min(index, items.length - 1)) : 0;
        ports.openLightbox?.({ items, index: safeIndex });
      },
      openSettings() { check(); ports.openSettings?.(); },
      getTheme() { check(); return readTheme(); },
      onThemeChange(listener) {
        check();
        if (typeof listener !== 'function') throw new Error('主题监听回调无效。');
        ensureThemeObserver();
        themeListeners.add(listener);
        return () => {
          themeListeners.delete(listener);
          if (!themeListeners.size) disconnectTheme?.();
        };
      },
      exit() { check(); exit(); }, toast(text) { check(); ports.notify(String(text).slice(0, 300)); } },
    chat: {
      registerMessageBlock: blocks.register,
      registerContextProvider(provider) {
        check();
        if (typeof provider !== 'function' || providers.has(provider) || providers.size >= 8) throw new Error('工作台资料来源无效、重复或超过上限。');
        providers.add(provider);
        return () => { providers.delete(provider); };
      },
      setComposerPlaceholder: text => placeholder(String(text).slice(0, 120)),
      prefillComposer(text) { check(); ports.prefill(text); },
      async submitTurn(text, event) {
        check();
        if (!(event instanceof MouseEvent) || !regions.ownsEvent(event) || submitted.has(event)) throw new Error('请通过工作台按钮发起本轮提问。');
        submitted.add(event);
        await awaitWithAbort(ports.submit(text), scope.signal);
      },
      getState() { check(); return readChatState(); },
      onStateChange(listener) {
        check();
        if (typeof listener !== 'function') throw new Error('会话状态监听回调无效。');
        lastChatState = readChatState();
        chatListeners.add(listener);
        return () => { chatListeners.delete(listener); };
      },
    },
    storage: {
      getDraft: () => draft('read'),
      async saveDraft(value, condition) { await observe('saving', () => draft('set', value, condition)); },
      async removeDraft(condition) { await draft('remove', undefined, condition); },
      async get(key) { check('storage'); return storage.get(key); },
      async set(key, value) { check('storage'); await storage.set(key, value); },
      async remove(key) { check('storage'); await storage.remove(key); },
      async clear() { check('storage'); stagedDraft = undefined; await storage.clearPreferences(); },
      usage: () => { check('storage'); return storage.usage(); },
      listKeys: () => { check('storage'); return storage.listKeys(); },
    },
    model: {
      describe() {
        check('model');
        const profile = ports.profileFor();
        if (!profile?.model) return null;
        return { model: profile.remoteModel || profile.model, origin: modelOrigin(profile) };
      },
      getCapabilities() {
        check();
        const p = allowed.has('model') ? ports.profileFor() : null;
        return { chat: Boolean(p?.model), vision: allowed.has('vision') && Boolean(p?.model && p.supportsVision), contextLength: p?.contextLength || 0,
          image: allowed.has('image-generation') && Boolean(ports.profileFor(true)?.imageProfile?.model) };
      },
      completeText: input => textRequest(input),
      streamText: (input, callback) => textRequest(input, callback),
    },
    records: {
      load(external) { check('records'); return storage.loadRecords(signalFor(5000, external)); },
      save(expected, value, external) { check('records'); return storage.saveRecords(expected, value, signalFor(5000, external)); },
    },
    documents: {
      async read(file, external) {
        check('document-read');
        const signal = signalFor(20000, external);
        if (!(file instanceof File) || !/\.(?:txt|pdf|docx)$/i.test(file.name)) {
          throw new Error('请选择 TXT、PDF 或 DOCX 文档。');
        }
        const item = await awaitWithAbort(prepareAttachment(file, 'document'), signal);
        signal.throwIfAborted();
        if (item.type !== 'document' || !item.text.trim()) throw new Error('文档没有可读取的文字。');
        return { text: item.text, truncated: item.truncated, pages: item.pages, pagesRead: item.pagesRead };
      },
    },
    image: {
      generate: input => observe('model', () => imageRequest(input)),
      async edit(input) { check('image-generation'); return observe('model', () => imageRequest(input, assets.getBlob(input.referenceAssetId))); },
      async saveCanvas(canvas, options) {
        const signal = signalFor(10000);
        return assets.put(await encodeCanvas(canvas, signal, options), signal);
      },
      async attachToReply(source, filename) {
        check('save-image');
        const signal = signalFor(30000);
        const status = await ports.saveImage(id, signal, async () => {
          const blob = typeof source === 'string' ? assets.getBlob(source) : await encodeCanvas(source, signal);
          const url = await readRaster(blob, signal);
          signal.throwIfAborted();
          return prepareImageDataUrl(url, { name: filename.slice(0, 100), source: 'plugin' });
        });
        signal.throwIfAborted();
        if (status === 'error' || status === 'deleted') throw new Error('图片保存失败，请核对原回答。');
        return status === 'pending' ? 'pending' : 'saved';
      },
    },
    page: {
      listReadableTabs: pageFigures.listReadableTabs,
      listFigures: options => observe('scan', () => pageFigures.listFigures(options)),
      captureFigure: (key, signal) => observe('capture', () => pageFigures.captureFigure(key, signal)),
      captureViewport: signal => observe('capture', () => pageFigures.captureViewport(signal)),
      async readCurrentPage({ deep = false, signal: external } = {}) {
        check('page-read');
        const signal = signalFor(20000, external);
        const checkPage = () => {
          signal.throwIfAborted();
          if (!ports.pageEnabled()) throw new Error('请先开启“基于当前页”。');
        };
        const context = { conversationId: getOwner()?.id, requestId: crypto.randomUUID() };
        const started = Date.now();
        let stage = 'page-target', expectedChars = 0, actualChars = 0;
        safeDiagnostic(ports.diagnostic, { event: 'reading.started', source: 'page-reading', context, data: { stage } });
        try {
          checkPage();
          const target = requireBoundPageTarget(await awaitWithAbort(ports.captureTarget(signal), signal));
          expectedChars = target.url.length;
          stage = 'read';
          checkPage();
          if (!/^https?:/i.test(target.url)) throw new Error('工作台仅支持读取网页。');
          const page = await awaitWithAbort(ports.readPage(target, deep, signal), signal);
          checkPage();
          if (!page?.text?.trim() || page.bodyStatus === 'unavailable') throw new Error('未能取得当前页正文。');
          actualChars = page.url?.length ?? 0;
          stage = 'verify';
          assertPageTarget(target, page);
          const truncated = Boolean(page.truncated || page.text.length > 12000);
          safeDiagnostic(ports.diagnostic, { event: 'reading.completed', source: 'page-reading', context,
            data: { stage, expectedChars, actualChars, truncated, textChars: page.text.length, durationMs: Date.now() - started } });
          return { title: page.title.slice(0, 512), url: target.url, text: page.text.slice(0, 12000), truncated };
        } catch (error) {
          safeDiagnostic(ports.diagnostic, { event: signal.reason?.name === 'AbortError' ? 'reading.cancelled' : 'reading.failed', source: 'page-reading',
            level: signal.aborted ? 'info' : 'error', context, data: { stage, expectedChars, actualChars, durationMs: Date.now() - started },
            error: diagnosticFailure(error as Error) });
          throw error;
        }
      },
    },
    tabControl,
    research: {
      async search(query, signal) { const result = await lookup({ query }, signal); return structuredClone(result.sources || []); },
      async fetchSource(sourceId, signal) {
        const result = await lookup({ sourceId }, signal);
        if (!result.source || result.ok === false) throw new Error('未取得来源正文。');
        return structuredClone(result.source);
      },
    },
    archive: {
      async createZip(entries, external) {
        check('download');
        return createPluginZip(entries, signalFor(15000, external));
      },
    },
    export: {
      async downloadFile({ blob, filename, signal: external }) {
        check('download');
        const signal = signalFor(61000, external);
        if (!(blob instanceof Blob) || !blob.size || blob.size > MAX_DOWNLOAD_BYTES || typeof filename !== 'string'
          || !/^[^\\/:*?"<>|\u0000-\u001f]{1,112}\.(?:png|jpe?g|webp|txt|md|json|csv|zip|unkproject)$/i.test(filename)) throw new Error('文件名、格式或大小不受支持。');
        await observe('export', () => awaitWithAbort(ports.download({ blob, filename, signal }), signal));
      },
    },
  };
  return { context: Object.freeze(context), snapshot, adoptDraft, syncBlocks: blocks.sync, notifyChatState };
}
