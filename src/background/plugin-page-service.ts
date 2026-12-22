import { awaitWithTimeout } from '../utils/abortable.ts';

type TargetInput = { ref?: string; selector?: string; textContains?: string;
  contextRef?: string; input?: { ref: string; value: string } };
type BrowserGuard = { leaseId: string; url: string; snapshotId: string };
type Lease = { id: string; owner: string; pluginId: string; tabId: number; origin: string; documentId: string; url: string; snapshotId: string; touched: number };
type ObserveArgs = { selector: string; includeStructure: boolean };
type ScrollArgs = { ref: string; selector: string; deltaY: number };
type TypeArgs = { target: TargetInput; text: string; clear: boolean; pressEnter: boolean };

interface PageRect { x: number; y: number; width: number; height: number; top: number; bottom: number; left: number; right: number }
interface PageStyle { display: string; visibility: string; opacity: string; overflowY?: string }
interface PageAttr { name: string; value: string }
interface PageEl {
  tagName: string;
  isConnected?: boolean;
  className: unknown;
  textContent: string | null;
  innerText?: string;
  value?: string;
  href?: string;
  placeholder?: string;
  disabled?: boolean;
  isContentEditable?: boolean;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  attributes: ArrayLike<PageAttr>;
  contentDocument?: PageDocument | null;
  contentWindow?: PageRoot | null;
  ownerDocument?: PageDocument | null;
  getAttribute(name: string): string | null;
  getBoundingClientRect(): PageRect;
  querySelector(selector: string): PageEl | null;
  querySelectorAll(selector: string): ArrayLike<PageEl>;
  scrollIntoView(options?: { block?: string; behavior?: string }): void;
  scrollBy(options: { top: number; behavior?: string }): void;
  focus(): void;
  click(): void;
  dispatchEvent(event: unknown): boolean;
  replaceChildren?(): void;
  contains?(other: PageEl): boolean;
}
interface PageDocument {
  title: string;
  body: PageEl | null;
  documentElement: PageEl | null;
  scrollingElement: PageEl | null;
  defaultView?: PageRoot | null;
  location?: { href: string; origin: string; pathname?: string };
  querySelector(selector: string): PageEl | null;
  querySelectorAll(selector: string): ArrayLike<PageEl>;
}
interface PageRoot {
  document: PageDocument;
  location: { href: string; origin: string; pathname?: string };
  frameElement?: PageEl | null;
  parent?: PageRoot;
  innerWidth: number;
  innerHeight: number;
  getComputedStyle(el: PageEl): PageStyle;
  Event: new (type: string, init?: { bubbles?: boolean; cancelable?: boolean }) => unknown;
  InputEvent?: new (type: string, init?: { bubbles?: boolean; cancelable?: boolean; data?: string; inputType?: string }) => unknown;
  MouseEvent: new (type: string, init?: { bubbles?: boolean; cancelable?: boolean; view?: unknown }) => unknown;
  KeyboardEvent: new (type: string, init?: { bubbles?: boolean; cancelable?: boolean; key?: string; code?: string; keyCode?: number; which?: number }) => unknown;
  PointerEvent?: new (type: string, init?: { bubbles?: boolean; cancelable?: boolean }) => unknown;
  HTMLInputElement?: { prototype: object };
  HTMLTextAreaElement?: { prototype: object };
  addEventListener(type: string, listener: (event: { isTrusted?: boolean }) => void, capture?: boolean): void;
  removeEventListener(type: string, listener: (event: { isTrusted?: boolean }) => void, capture?: boolean): void;
  __unkPluginLease?: string;
  __unkPluginSnapshot?: string;
  __unkPluginGuard?: (guard: BrowserGuard) => void;
  __unkPluginTakeover?: boolean;
  __unkPluginTakeoverOff?: (() => void) | null;
  __unkPluginTakeoverWins?: WeakSet<object> | null;
  __unkPluginTakeoverCleanups?: (() => void)[] | null;
  __unkPluginTakeoverHandler?: ((event: { isTrusted?: boolean }) => void) | null;
  __unkPluginRefs?: Map<string, PageEl>;
  __unkPluginContext?: Map<string, string>;
  __unkPluginInspect?: (el: PageEl) => string;
}

const SCRIPT_TIMEOUT_MS = 15000;
const tabQueues = new Map<number, Promise<unknown>>();
const leases = new Map<number, Lease>();
const LEASE_IDLE_MS = 5 * 60_000;
const requests = new Map<string, AbortController>();
const owners = new Map<string, chrome.runtime.Port>();

function releaseLease(lease: Lease) {
  const { tabId } = lease;
  if (leases.get(tabId) !== lease) return;
  leases.delete(tabId);
  void enqueueTab(tabId, () => inject(tabId, lease.documentId, (id: string) => {
    const w = globalThis as unknown as PageRoot;
    if (w.__unkPluginLease !== id) return;
    w.__unkPluginTakeoverOff?.();
    w.__unkPluginLease = undefined;
    w.__unkPluginSnapshot = undefined;
    w.__unkPluginGuard = undefined;
    w.__unkPluginRefs?.clear();
    w.__unkPluginContext?.clear();
  }, [lease.id])).catch(() => {});
}

function endPluginPageOwner(owner: string, port: chrome.runtime.Port) {
  if (owners.get(owner) !== port) return;
  owners.delete(owner);
  for (const lease of leases.values()) if (lease.owner === owner) releaseLease(lease);
  for (const [key, request] of requests) {
    if (JSON.parse(key)[0] === owner) request.abort();
  }
}

export function connectPluginPageOwner(owner: string, port: chrome.runtime.Port) {
  const previous = owners.get(owner);
  if (previous) {
    endPluginPageOwner(owner, previous);
    previous.disconnect();
  }
  owners.set(owner, port);
  port.onDisconnect.addListener(() => endPluginPageOwner(owner, port));
  port.postMessage({ ready: true });
}

export function isPluginPageOwner(owner: string) {
  return owners.has(owner);
}

function originOf(url: unknown): string {
  try {
    const parsed = new URL(String(url || ''));
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed.origin : '';
  } catch {
    return '';
  }
}

function enqueueTab<T>(tabId: number, work: () => Promise<T>): Promise<T> {
  const previous = tabQueues.get(tabId) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(work);
  tabQueues.set(tabId, next);
  next.finally(() => {
    if (tabQueues.get(tabId) === next) tabQueues.delete(tabId);
  }).catch(() => undefined);
  return next;
}

async function verifyBoundTab(tabId: number, expectedOrigin: string): Promise<chrome.tabs.Tab> {
  if (!Number.isInteger(tabId) || tabId < 0) throw new Error('绑定标签页无效。');
  const tab = await awaitWithTimeout(chrome.tabs.get(tabId), { timeoutMs: SCRIPT_TIMEOUT_MS, message: '获取标签页状态超时。' });
  if (tab.pendingUrl && tab.pendingUrl !== tab.url) throw new Error('标签页正在切换文档，请核对后重试。');
  const actualOrigin = originOf(tab.url);
  if (!actualOrigin) throw new Error('绑定的标签页不是网页，请重新绑定。');
  if (expectedOrigin && actualOrigin !== expectedOrigin) {
    throw new Error('绑定标签页已跳转到其他网站，请重新绑定。');
  }
  return tab;
}

async function inject<T, A extends unknown[]>(tabId: number, documentId: string, func: (...args: A) => T, args: A) {
  const results = await chrome.scripting.executeScript({
    target: { tabId, ...(documentId ? { documentIds: [documentId] } : { frameIds: [0] }) },
    func: func as (...args: unknown[]) => unknown,
    args,
  });
  const first = results?.[0];
  if (!first || first.frameId !== 0 || !first.documentId || (documentId && documentId !== first.documentId)) {
    throw new Error('页面文档已变化，请重新绑定。');
  }
  return { result: first.result as T, documentId: first.documentId };
}

export async function handlePluginPageMessage(
  message: Record<string, unknown>,
  sendResponse: (response: unknown) => void,
  owner: string,
): Promise<boolean> {
  const type = String(message.type || '');
  const leaseId = String(message.leaseId || '');
  const requestId = String(message.requestId || '');
  const key = JSON.stringify([owner, leaseId, requestId]);
  let request: AbortController | undefined;
  try {
    if (!owner || !/^[\w-]{16,64}$/.test(leaseId)) throw new Error('页面操作许可无效。');
    if (type === 'PLUGIN_PAGE_CANCEL') {
      requests.get(key)?.abort();
      sendResponse({ ok: true });
      return true;
    }
    if (type === 'PLUGIN_PAGE_RELEASE') {
      for (const lease of leases.values()) {
        if (lease.id === leaseId && lease.owner === owner) releaseLease(lease);
      }
      sendResponse({ ok: true });
      return true;
    }
    if (!/^[\w-]{16,64}$/.test(requestId) || requests.has(key)) throw new Error('页面操作请求无效。');
    request = new AbortController();
    requests.set(key, request);
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(SCRIPT_TIMEOUT_MS)]);
    const pluginId = String(message.pluginId || '');
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(pluginId)) throw new Error('插件身份无效。');
    async function verifyGrant() {
      const name = 'unkPluginSettings:' + pluginId;
      const settings = (await awaitWithTimeout(chrome.storage.local.get(name), { signal, timeoutMs: 4000 }))[name] as
        { enabled?: unknown; removed?: unknown; grants?: unknown } | null | undefined;
      signal.throwIfAborted();
      if (settings !== undefined && (settings?.enabled !== true || settings?.removed || !Array.isArray(settings.grants) || !settings.grants.includes('page-control'))) {
        throw new Error('页面控制权限已撤销。');
      }
    }
    if (type === 'PLUGIN_PAGE_BIND_CURRENT') {
      const tabs = await awaitWithTimeout(chrome.tabs.query({ active: true, lastFocusedWindow: true }), {
        signal, timeoutMs: SCRIPT_TIMEOUT_MS, message: '查询当前标签页超时。',
      });
      const tab = tabs?.[0];
      const url = String(tab?.url || '');
      const origin = originOf(url);
      const tabId = tab?.id;
      if (tabId === undefined || !Number.isInteger(tabId) || tabId < 0 || !origin
        || (message.expectedOrigin && message.expectedOrigin !== origin)) {
        throw new Error('当前标签不符合目标网站，请切到对应页面后再绑定。');
      }
      const pending = enqueueTab(tabId, async () => {
        await verifyGrant();
        const previous = leases.get(tabId);
        if (previous && previous.owner !== owner && Date.now() - previous.touched < LEASE_IDLE_MS) throw new Error('另一个窗口已绑定该标签页。');
        const entry = await inject(tabId, '', (id: string, expectedUrl: string) => {
          const w = globalThis as unknown as PageRoot;
          if (w.location.href !== expectedUrl) throw new Error('页面地址已变化，请重新绑定。');
          w.__unkPluginLease = id;
          w.__unkPluginSnapshot = undefined;
          w.__unkPluginRefs?.clear();
          w.__unkPluginGuard = input => {
            if (w.__unkPluginLease !== input.leaseId || w.location.href !== input.url
              || !input.snapshotId || w.__unkPluginSnapshot !== input.snapshotId) {
              throw new Error('页面或观察结果已变化，请重新核对。');
            }
            if (w.__unkPluginTakeover) throw new Error('检测到你手动操作页面，已暂停接管。');
            for (const dialog of Array.from(w.document.querySelectorAll('[role="dialog"], .modal, .dialog, .boss-popup'))) {
              const rect = dialog.getBoundingClientRect();
              const text = dialog.innerText || '';
              if (rect.width > 0 && rect.height > 0 && /验证码|安全验证|滑动验证|扫码登录|登录已过期|确认支付|立即购买|畅聊卡/.test(text)) {
                throw new Error('检测到平台限制，已暂停接管。');
              }
            }
          };
          const oldCleanups = w.__unkPluginTakeoverCleanups;
          if (oldCleanups) {
            for (const fn of oldCleanups) {
              try { fn(); } catch { /* Frame may already be detached. */ }
            }
          }
          w.__unkPluginTakeoverOff?.();
          w.__unkPluginTakeover = false;

          const onUser = (event: { isTrusted?: boolean }) => {
            if (event && event.isTrusted === true) w.__unkPluginTakeover = true;
          };
          const attachedWins = new WeakSet<object>();
          const cleanups: (() => void)[] = [];
          const attachWin = (targetWin: PageRoot) => {
            try {
              if (attachedWins.has(targetWin)) return;
              attachedWins.add(targetWin);
              targetWin.addEventListener('pointerdown', onUser, true);
              targetWin.addEventListener('keydown', onUser, true);
              targetWin.addEventListener('wheel', onUser, true);
              cleanups.push(() => {
                try {
                  targetWin.removeEventListener('pointerdown', onUser, true);
                  targetWin.removeEventListener('keydown', onUser, true);
                  targetWin.removeEventListener('wheel', onUser, true);
                } catch { /* Frame may already be detached. */ }
              });
            } catch { /* Cross-origin or detached frame. */ }
          };
          const visitFrames = (doc: PageDocument, depth: number) => {
            if (depth > 3) return;
            const iframes = Array.from(doc.querySelectorAll('iframe'));
            for (const frame of iframes) {
              try {
                const childDoc = frame.contentDocument;
                const childWin = frame.contentWindow || childDoc?.defaultView;
                if (!childDoc || !childWin) continue;
                attachWin(childWin);
                visitFrames(childDoc, depth + 1);
              } catch { /* Cross-origin iframe. */ }
            }
          };

          attachWin(w);
          visitFrames(w.document, 0);
          w.__unkPluginTakeoverWins = attachedWins;
          w.__unkPluginTakeoverCleanups = cleanups;
          w.__unkPluginTakeoverHandler = onUser;
          w.__unkPluginTakeoverOff = () => {
            for (const fn of cleanups.splice(0)) {
              try { fn(); } catch { /* Frame may already be detached. */ }
            }
            w.__unkPluginTakeoverWins = null;
            w.__unkPluginTakeoverCleanups = null;
            w.__unkPluginTakeoverHandler = null;
            w.__unkPluginTakeoverOff = null;
          };
          return true;
        }, [leaseId, url]);
        if (signal.aborted) {
          await inject(tabId, entry.documentId, (id: string) => {
            const w = globalThis as unknown as PageRoot;
            if (w.__unkPluginLease === id) w.__unkPluginTakeoverOff?.();
          }, [leaseId]).catch(() => {});
          signal.throwIfAborted();
        }
        leases.set(tabId, { id: leaseId, owner, pluginId, tabId, documentId: entry.documentId, origin, url, snapshotId: '', touched: Date.now() });
        return entry.documentId;
      });
      const documentId = await awaitWithTimeout(pending, { signal });
      sendResponse({ ok: true, tabId, url, title: String(tab?.title || '').slice(0, 200), origin, documentId });
      return true;
    }

    const tabId = Number(message.tabId);
    const lease = leases.get(tabId);
    if (!lease || lease.id !== leaseId || lease.owner !== owner || lease.pluginId !== pluginId) throw new Error('页面操作许可已失效，请重新绑定。');
    lease.touched = Date.now();
    const expectedOrigin = lease.origin;
    const expectedUrl = String(message.expectedUrl || '');
    const snapshotId = String(message.snapshotId || '');
    const guard = { leaseId, url: expectedUrl, snapshotId };
    async function execute<T, A extends unknown[]>(func: (...args: A) => T, args: A, requiresSnapshot = false) {
      const pending = enqueueTab(tabId, async () => {
        signal.throwIfAborted();
        const current = await verifyBoundTab(tabId, expectedOrigin);
        await verifyGrant();
        if (requiresSnapshot || type === 'PLUGIN_PAGE_CHECK_TAKEOVER' || type === 'PLUGIN_PAGE_OBSERVE') {
          const [active] = await awaitWithTimeout(chrome.tabs.query({ active: true, lastFocusedWindow: true }), { signal });
          if (active?.id !== tabId) throw new Error('活动标签已改变，请返回原页面后核对。');
        }
        signal.throwIfAborted();
        if (lease !== leases.get(tabId) || (requiresSnapshot &&
          (!snapshotId || snapshotId !== lease!.snapshotId || expectedUrl !== lease!.url || current.url !== expectedUrl))) {
          throw new Error('页面或观察结果已变化，请重新核对。');
        }
        return (await inject(tabId, lease!.documentId, func, args)).result;
      });
      return awaitWithTimeout(pending, { signal, message: '页面操作超时，已提交的动作须人工核对。' });
    }
    if (type === 'PLUGIN_PAGE_FOCUS') {
      const href = await execute(() => (globalThis as unknown as PageRoot).location.href, []);
      const tab = await verifyBoundTab(tabId, expectedOrigin);
      signal.throwIfAborted();
      if (href !== tab.url || lease !== leases.get(tabId)) throw new Error('页面已变化，请重新绑定。');
      await awaitWithTimeout(chrome.tabs.update(tabId, { active: true }), { timeoutMs: SCRIPT_TIMEOUT_MS, message: '切换标签页超时。' });
      signal.throwIfAborted();
      if (lease === leases.get(tabId) && Number.isInteger(tab.windowId)) {
        await awaitWithTimeout(chrome.windows.update(tab.windowId, { focused: true }), { timeoutMs: SCRIPT_TIMEOUT_MS, message: '聚焦浏览器窗口超时。' });
      }
      sendResponse({ ok: true });
      return true;
    }

    if (type === 'PLUGIN_PAGE_CHECK_TAKEOVER') {
      const tookOver = await execute((id: string) => {
        const w = globalThis as unknown as PageRoot;
        if (w.__unkPluginLease !== id) throw new Error('页面操作许可已失效。');
        return Boolean(w.__unkPluginTakeover);
      }, [leaseId]);
      sendResponse({ ok: true, tookOver });
      return true;
    }

    if (type === 'PLUGIN_PAGE_RESET_TAKEOVER') {
      await execute((id: string) => {
        const w = globalThis as unknown as PageRoot;
        if (w.__unkPluginLease !== id) throw new Error('页面操作许可已失效。');
        w.__unkPluginTakeover = false;
        return true;
      }, [leaseId]);
      sendResponse({ ok: true });
      return true;
    }

    if (type === 'PLUGIN_PAGE_OBSERVE') {
      const args: ObserveArgs = {
        selector: typeof message.selector === 'string' ? message.selector.slice(0, 240) : '',
        includeStructure: message.includeStructure === true,
      };
      const nextSnapshot = crypto.randomUUID();
      const snapshot = await execute((input: ObserveArgs, id: string, observedLease: string) => {
        const w = globalThis as unknown as PageRoot;
        if (w.__unkPluginLease !== observedLease) throw new Error('页面操作许可已失效。');
        const topDoc = w.document;
        const clean = (val: unknown, max: number) => String(val || '').replace(/\s+/g, ' ').trim().slice(0, max);
        const cleanLines = (val: unknown, max: number) => String(val || '')
          .replace(/\r\n?/g, '\n')
          .split('\n')
          .map(line => line.replace(/[ \t\f\v]+/g, ' ').trim())
          .filter(Boolean)
          .join('\n')
          .slice(0, max);
        const mask = (val: string) => val
          .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, '[邮箱]')
          .replace(/(?:\+?86[- ]?)?1[3-9](?:[ -]?\d){9}/g, '[手机]');
        const isVisible = (win: PageRoot, el: PageEl): boolean => {
          const rect = el.getBoundingClientRect();
          if (rect.width < 2 || rect.height < 2) return false;
          const style = win.getComputedStyle(el);
          return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity || '1') > 0.05;
        };

        type FrameEntry = { win: PageRoot; doc: PageDocument; offsetX: number; offsetY: number; isFrame: boolean };
        type FrameDiag = { kind: 'same-origin' | 'cross-origin'; path: string; size: string };
        const frames: FrameEntry[] = [{ win: w, doc: topDoc, offsetX: 0, offsetY: 0, isFrame: false }];
        const frameDiags: FrameDiag[] = [];

        const sanitizePath = (raw: string): string => {
          try {
            const idx = raw.indexOf('?');
            const noQuery = idx >= 0 ? raw.slice(0, idx) : raw;
            const hashIdx = noQuery.indexOf('#');
            return (hashIdx >= 0 ? noQuery.slice(0, hashIdx) : noQuery).slice(0, 120);
          } catch {
            return '';
          }
        };

        const collectFrames = (parentWin: PageRoot, parentDoc: PageDocument, parentOffsetX: number, parentOffsetY: number, depth: number) => {
          if (depth > 3) return;
          const iframes = Array.from(parentDoc.querySelectorAll('iframe'));
          for (const frame of iframes) {
            if (!isVisible(parentWin, frame)) continue;
            const frameRect = frame.getBoundingClientRect();
            const size = `${Math.round(frameRect.width)}x${Math.round(frameRect.height)}`;
            const srcAttr = frame.getAttribute('src') || '';
            try {
              const childDoc = frame.contentDocument;
              const childWin = frame.contentWindow || childDoc?.defaultView;
              if (!childDoc || !childWin || !childDoc.body) {
                frameDiags.push({ kind: 'cross-origin', path: sanitizePath(srcAttr), size });
                continue;
              }
              const path = sanitizePath(childDoc.location?.pathname || childDoc.location?.href || srcAttr);
              frameDiags.push({ kind: 'same-origin', path, size });
              const offsetX = parentOffsetX + frameRect.left;
              const offsetY = parentOffsetY + frameRect.top;
              frames.push({ win: childWin, doc: childDoc, offsetX, offsetY, isFrame: true });
              collectFrames(childWin, childDoc, offsetX, offsetY, depth + 1);
            } catch {
              frameDiags.push({ kind: 'cross-origin', path: sanitizePath(srcAttr), size });
            }
          }
        };
        collectFrames(w, topDoc, 0, 0, 0);

        // Attach takeover listeners to any newly mounted same-origin iframes
        const handler = w.__unkPluginTakeoverHandler;
        const attachedWins = w.__unkPluginTakeoverWins;
        const cleanups = w.__unkPluginTakeoverCleanups;
        if (handler && attachedWins && cleanups) {
          for (const f of frames) {
            if (!f.isFrame) continue;
            try {
              if (attachedWins.has(f.win)) continue;
              attachedWins.add(f.win);
              f.win.addEventListener('pointerdown', handler, true);
              f.win.addEventListener('keydown', handler, true);
            f.win.addEventListener('wheel', handler, true);
              const winRef = f.win;
              cleanups.push(() => {
                try {
                  winRef.removeEventListener('pointerdown', handler, true);
                  winRef.removeEventListener('keydown', handler, true);
                winRef.removeEventListener('wheel', handler, true);
                } catch { /* Frame may already be detached. */ }
              });
            } catch { /* Ignore frame listener errors. */ }
          }
        }

        const bodyParts: string[] = [];
        const overlayParts: string[] = [];
        let hasQrOrPwd = false;
        for (const f of frames) {
          try {
            const text = cleanLines(f.doc.body?.innerText || '', 24000);
            if (text) bodyParts.push(text);
            const dialogs = Array.from(f.doc.querySelectorAll('[role="dialog"], .dialog, .modal, .boss-popup, [class*="dialog"], [class*="modal"], [class*="popup"]'))
              .filter(el => isVisible(f.win, el));
            for (const el of dialogs) {
              const dt = clean(el.innerText || el.textContent || '', 1200);
              if (dt) overlayParts.push(dt);
            }
            if (!hasQrOrPwd && f.doc.querySelectorAll('input[type="password"], [class*="qrcode"], [class*="qr-code"]').length > 0) {
              hasQrOrPwd = true;
            }
          } catch { /* Ignore detached frame. */ }
        }
        const bodyText = bodyParts.join('\n').slice(0, 24000);
        const overlayText = overlayParts.join(' ');
        const captchaRe = /captcha|recaptcha|hcaptcha|验证码|人机验证|安全验证|滑动验证|拖动滑块/i;
        const loginRe = /请登录|扫码登录|账号登录|登录已过期|重新登录/i;
        const paymentRe = /畅聊卡|立即购买|去充值|确认支付|购买权益|开通VIP|升级VIP|付费解锁|消耗.*卡/i;

        const flags = {
          captcha: captchaRe.test(overlayText) || captchaRe.test(bodyText.slice(0, 4000)),
          login: loginRe.test(overlayText) || (hasQrOrPwd && loginRe.test(bodyText.slice(0, 2000))),
          payment: paymentRe.test(overlayText),
        };

        const refMap = new Map<string, PageEl>();
        const context = new Map<string, string>();
        const inspect = (el: PageEl) => JSON.stringify([
          el.getAttribute('aria-selected'), el.getAttribute('class'),
          el.getAttribute('data-chat-id'), el.getAttribute('data-uid'), el.getAttribute('data-geek'),
          (el.innerText || el.textContent || '').slice(0, 600),
        ]);
        const items: {
          ref: string; tag: string; role: string; text: string; classes: string;
          href?: string; placeholder?: string; disabled?: boolean; visible: boolean;
          rect: { x: number; y: number; w: number; h: number }; attrs: Record<string, string>;
        }[] = [];

        const query = [
          'a[href]', 'button', 'input', 'textarea', 'select',
          '[role="button"]', '[role="tab"]', '[role="listitem"]', '[role="option"]', '[role="dialog"]', '[role="menuitem"]',
          '[contenteditable]', '[data-geek]', '[data-jid]', '[data-uid]',
          '[class*="dialog"]', '[class*="modal"]', '[class*="drawer"]', '[class*="preview"]',
          '[class*="close"]', '[class*="more"]', '[class*="dropdown"]', '[class*="popover"]', '[class*="menu"]',
          '[class*="operate"]', '[class*="action"]', '[class*="expand"]', '[class*="unfold"]', '[class*="toggle"]',
          '[class*="btn"]', '[class*="send"]', '[class*="submit"]', '[class*="editor"]', '[class*="chat-input"]',
          '[class*="pdf"]', '[class*="attachment"]',
          '[class*="tab"]', '[class*="filter"]', '[class*="unread"]',
          '[class*="filter"] span', '[class*="filter"] a',
          '[class*="notice"] span', '[class*="notice"] a', '[class*="notice"] button',
          '[class*="resume"] a', '[class*="resume"] span', '[class*="resume"] div',
          '[class*="dropdown"] li', '[class*="dropdown"] a', '[class*="dropdown"] span',
          '[class*="popover"] li', '[class*="popover"] a', '[class*="popover"] span',
          '[class*="menu"] li', '[class*="menu"] a', '[class*="menu"] span',
          '[aria-label*="关闭"]', '[aria-label*="更多"]', 'i[class]',
          '[class*="job-"]', '[class*="list-item"]', '[class*="card"]',
          '[class*="title"]', '[class*="name"]',
          '[class*="geek"]', '[class*="chat-"]', '[class*="friend-item"]',
          '[class*="item-boss"]', '[class*="btn-greet"]', '[class*="resume"]',
          '[class*="message-item"]', '[class*="msg-item"]', '[class*="item-myself"]', '[class*="item-friend"]', '[class*="chat-record"]',
          'li',
        ].join(',');
        const seen = new Set<PageEl>();
        let seq = 0;
        const nextRef = (n: number) => id + ':' + n;

        for (const f of frames) {
          if (items.length >= 700) break;
          let rootNode: PageEl | null = null;
          try {
            rootNode = (input.selector ? f.doc.querySelector(input.selector) : null) || f.doc.body;
          } catch { continue; }
          if (!rootNode) continue;

          const nodes = Array.from(rootNode.querySelectorAll(query));
          for (const el of nodes) {
            if (items.length >= 700 || seen.has(el)) continue;
            seen.add(el);
            if (!isVisible(f.win, el)) continue;
            const rect = el.getBoundingClientRect();
            const tag = el.tagName.toLowerCase();
            const role = el.getAttribute('role') || '';
            const classes = typeof el.className === 'string' ? clean(el.className, 160) : '';
            const inputType = tag === 'input' ? (el.getAttribute('type') || 'text').toLowerCase() : '';
            const isIconAction = (/close|more|dropdown|ellipsis|operate|action|icon/i.test(classes)
              || (el.getAttribute('aria-label') || '').includes('关闭')
              || (el.getAttribute('aria-label') || '').includes('更多'))
              && rect.width >= 8 && rect.width <= 80 && rect.height >= 8 && rect.height <= 60;
            const isOverlayContent = role === 'dialog' || /modal|dialog|drawer|preview|resume-box|pdf|attachment/i.test(classes);
            const isEditable = el.isContentEditable === true || el.getAttribute('contenteditable') !== null;
            let text = '';
            if (tag === 'textarea') {
              text = cleanLines(el.value || el.innerText || el.textContent || '', 4800);
            } else if (tag === 'input') {
              if (inputType !== 'password' && inputType !== 'hidden' && inputType !== 'checkbox' && inputType !== 'radio') {
                text = clean(el.value || '', 240);
              }
            } else if (tag === 'select') {
              const rawSelect = cleanLines(el.innerText || el.textContent || '', 120);
              const valSelect = clean(el.value || '', 120);
              text = valSelect || rawSelect;
            } else if (isEditable) {
              text = cleanLines(el.innerText || el.textContent || '', 2000);
            } else if (isIconAction) {
              text = cleanLines(el.innerText || el.textContent || '', 40);
            } else if (tag === 'i') {
              const iconText = cleanLines(el.innerText || el.textContent || '', 40);
              if (!iconText || rect.width > 80) continue;
              text = iconText;
            } else if (isOverlayContent) {
              const overlayRaw = cleanLines(el.innerText || el.textContent || '', 4800);
              if (!overlayRaw && !/preview|resume|pdf|attachment/i.test(classes)) continue;
              text = overlayRaw;
            } else {
              const rawText = cleanLines(el.innerText || el.textContent || '', 600);
              const isContainerTag = tag === 'div' || tag === 'li' || tag === 'section' || tag === 'article';
              const isInteractiveRole = role === 'button' || role === 'tab' || role === 'option' || role === 'menuitem';
              const hasKeyData = Boolean(el.getAttribute('data-geek') || el.getAttribute('data-jid') || el.getAttribute('data-uid'));
              if (isContainerTag && !isInteractiveRole && !hasKeyData) {
                if (!rawText || rawText.length > 520) continue;
                if (rect.height > 460 && rawText.length > 300) continue;
              }
              text = rawText.slice(0, 400);
            }
            const ref = nextRef(++seq);
            refMap.set(ref, el);
            if (/geek-item|chat-item|friend-item/i.test(classes)) context.set(ref, inspect(el));
            const attrs: Record<string, string> = {};
            for (let i = 0; i < el.attributes.length; i++) {
              const attr = el.attributes[i];
              if (!attr) continue;
              if (attr.name === 'id' || attr.name === 'name' || attr.name === 'type' || attr.name === 'title'
                || attr.name.startsWith('aria-') || attr.name.startsWith('data-')) {
                attrs[attr.name] = clean(attr.value, 120);
              }
            }
            if (isEditable && !attrs.contenteditable) {
              attrs.contenteditable = 'true';
            }
            items.push({
              ref,
              tag,
              role,
              text,
              classes,
              ...(typeof el.href === 'string' && el.href ? { href: el.href.slice(0, 300) } : {}),
              ...(typeof el.placeholder === 'string' && el.placeholder ? { placeholder: el.placeholder.slice(0, 120) } : {}),
              ...(el.disabled === true ? { disabled: true } : {}),
              visible: true,
              rect: {
                x: Math.round(rect.x + f.offsetX),
                y: Math.round(rect.y + f.offsetY),
                w: Math.round(rect.width),
                h: Math.round(rect.height),
              },
              attrs,
            });
          }
        }
        w.__unkPluginRefs = refMap;
        w.__unkPluginContext = context;
        w.__unkPluginInspect = inspect;
        w.__unkPluginSnapshot = id;

        const containers: { selector: string; count: number; sampleClass: string; sampleText: string }[] = [];
        if (input.includeStructure) {
          for (const d of frameDiags) {
            containers.push({
              selector: d.kind === 'same-origin' ? 'iframe[same-origin]' : 'iframe[cross-origin]',
              count: 1,
              sampleClass: d.size,
              sampleText: d.path || '(no-src)',
            });
          }
          const buckets = new Map<string, { count: number; sampleClass: string; sampleText: string }>();
          for (const f of frames) {
            if (!f.doc.body) continue;
            const all = Array.from(f.doc.body.querySelectorAll('div, li, article, section, tr'));
            for (let i = 0; i < Math.min(all.length, 2500); i++) {
              const el = all[i];
              if (!el) continue;
              const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 2).join('.') : '';
              if (!cls) continue;
              const key = (f.isFrame ? 'iframe>' : '') + el.tagName.toLowerCase() + '.' + cls;
              const existing = buckets.get(key);
              if (existing) existing.count++;
              else {
                const sample = mask(clean(el.innerText || '', 120));
                if (sample) buckets.set(key, { count: 1, sampleClass: cls, sampleText: sample });
              }
            }
          }
          const ranked = Array.from(buckets.entries())
            .filter(([, val]) => val.count >= 3)
            .sort((a, b) => b[1].count - a[1].count)
            .slice(0, Math.max(5, 20 - frameDiags.length));
          for (const [selector, val] of ranked) {
            containers.push({ selector, count: val.count, sampleClass: val.sampleClass, sampleText: val.sampleText });
          }
        }

        return {
          snapshotId: id,
          url: w.location.href,
          title: clean(topDoc.title, 200),
          text: bodyText,
          flags,
          items,
          containers,
          capturedAt: Date.now(),
        };
      }, [args, nextSnapshot, leaseId]);
      if (leases.get(tabId) !== lease) throw new Error('页面操作许可已失效。');
      lease.url = snapshot.url;
      lease.snapshotId = nextSnapshot;
      sendResponse({ ok: true, ...snapshot });
      return true;
    }

    if (type === 'PLUGIN_PAGE_REGION') {
      const ref = String(message.ref || '');
      const region = await execute((elementRef: string, expected: BrowserGuard) => {
        const w = globalThis as unknown as PageRoot;
        w.__unkPluginGuard!(expected);
        const el = w.__unkPluginRefs?.get(elementRef);
        if (!el?.isConnected) throw new Error('预览已关闭。');
        const rect = el.getBoundingClientRect();
        let { x, y } = rect;
        for (let frame = el.ownerDocument?.defaultView; frame && frame !== w; frame = frame.parent) {
          const bounds = frame.frameElement?.getBoundingClientRect();
          if (!bounds || frame.parent === frame) throw new Error('无法确认预览区域。');
          x += bounds.left;
          y += bounds.top;
        }
        return { x, y, w: rect.width, h: rect.height, viewportWidth: w.innerWidth, viewportHeight: w.innerHeight };
      }, [ref, guard], true);
      sendResponse({ ok: true, ...region });
      return true;
    }

    if (type === 'PLUGIN_PAGE_CLICK') {
      const target = (message.target || {}) as TargetInput;
      const result = await execute((input: TargetInput, expected: BrowserGuard) => {
        const w = globalThis as unknown as PageRoot;
        w.__unkPluginGuard!(expected);
        if (input.contextRef) {
          const row = w.__unkPluginRefs?.get(input.contextRef);
          if (!row?.isConnected || !w.__unkPluginContext?.has(input.contextRef)
            || w.__unkPluginContext.get(input.contextRef) !== w.__unkPluginInspect?.(row)) {
            throw new Error('当前会话已变化，请重新核对。');
          }
        }
        if (input.input) {
          const editor = w.__unkPluginRefs?.get(input.input.ref);
          const actual = (editor?.value ?? editor?.innerText ?? editor?.textContent ?? '').replace(/\s+/g, ' ').trim();
          if (!editor?.isConnected || actual !== input.input.value.replace(/\s+/g, ' ').trim()) {
            throw new Error('待发送文本已变化，请重新核对。');
          }
        }
        const clean = (val: unknown) => String(val || '').replace(/\s+/g, ' ').trim();
        const docs: PageDocument[] = [w.document];
        const collectDocs = (doc: PageDocument, depth: number) => {
          if (depth > 3) return;
          for (const frame of Array.from(doc.querySelectorAll('iframe'))) {
            try {
              const childDoc = frame.contentDocument;
              if (!childDoc) continue;
              docs.push(childDoc);
              collectDocs(childDoc, depth + 1);
            } catch { /* Cross-origin iframe. */ }
          }
        };
        collectDocs(w.document, 0);

        let el: PageEl | null | undefined;
        let scopedInVisibleContainer = false;
        if (input.ref && (input.selector || input.textContains)) {
          const container = w.__unkPluginRefs?.get(input.ref);
          if (!container || container.isConnected === false) return { ok: false, url: w.location.href, message: '未找到目标容器，页面可能已刷新。' };
          const containerRect = container.getBoundingClientRect();
          if (containerRect.width < 1 || containerRect.height < 1 || container.disabled === true) {
            return { ok: false, url: w.location.href, message: '目标容器不可见或已禁用。' };
          }
          const containerWin = container.ownerDocument?.defaultView || w;
          container.scrollIntoView({ block: 'center', behavior: 'instant' });
          if (containerWin.PointerEvent) {
            container.dispatchEvent(new containerWin.PointerEvent('pointerover', { bubbles: true, cancelable: true }));
            container.dispatchEvent(new containerWin.PointerEvent('pointerenter', { bubbles: false, cancelable: false }));
          }
          container.dispatchEvent(new containerWin.MouseEvent('mouseover', { bubbles: true, cancelable: true, view: containerWin }));
          container.dispatchEvent(new containerWin.MouseEvent('mouseenter', { bubbles: false, cancelable: false, view: containerWin }));
          const all = Array.from(container.querySelectorAll(input.selector || 'li, [role="menuitem"], button, a, span, div'));
          if (input.textContains) {
            el = all.find(node => clean(node.textContent || node.innerText) === input.textContains!)
              || all.find(node => clean(node.textContent || node.innerText).includes(input.textContains!));
          } else {
            el = all[0];
          }
          if (!el) return { ok: false, url: w.location.href, message: '未在目标容器内找到匹配子元素。' };
          scopedInVisibleContainer = true;
        } else {
          if (input.ref) el = w.__unkPluginRefs?.get(input.ref);
          if (!input.ref && !el && input.selector) {
            for (const doc of docs) {
              const all = Array.from(doc.querySelectorAll(input.selector));
              el = input.textContains ? all.find(node => clean(node.innerText || node.textContent).includes(input.textContains!)) : all[0];
              if (el) break;
            }
          }
          if (!input.ref && !el && input.textContains) {
            for (const doc of docs) {
              const all = Array.from(doc.querySelectorAll('button, a, [role="button"], [role="tab"], li, span'));
              el = all.find(node => clean(node.innerText || node.textContent).includes(input.textContains!));
              if (el) break;
            }
          }
        }
        if (!el || el.isConnected === false) return { ok: false, url: w.location.href, message: '未找到目标元素，页面可能已刷新。' };
        const rect = el.getBoundingClientRect();
        const style = (el.ownerDocument?.defaultView || w).getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || el.getAttribute('aria-disabled') === 'true') {
          return { ok: false, url: w.location.href, message: '目标元素不可见或已禁用。' };
        }
        if ((!scopedInVisibleContainer && (rect.width < 1 || rect.height < 1)) || el.disabled === true) {
          return { ok: false, url: w.location.href, message: '目标元素不可见或已禁用。' };
        }
        const label = clean(el.innerText || el.textContent || '');
        if (/立即购买|去充值|确认支付|购买权益|开通VIP|升级VIP|付费解锁|消耗.*畅聊卡/i.test(label)) {
          return { ok: false, url: w.location.href, message: '已拦截付费操作按钮，请人工确认。' };
        }
        const targetWin = el.ownerDocument?.defaultView || w;
        if (!scopedInVisibleContainer) {
          el.scrollIntoView({ block: 'center', behavior: 'instant' });
        }
        if (targetWin.PointerEvent) {
          el.dispatchEvent(new targetWin.PointerEvent('pointerover', { bubbles: true, cancelable: true }));
          el.dispatchEvent(new targetWin.PointerEvent('pointerenter', { bubbles: false, cancelable: false }));
        }
        el.dispatchEvent(new targetWin.MouseEvent('mouseover', { bubbles: true, cancelable: true, view: targetWin }));
        el.dispatchEvent(new targetWin.MouseEvent('mouseenter', { bubbles: false, cancelable: false, view: targetWin }));
        if (targetWin.PointerEvent) el.dispatchEvent(new targetWin.PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
        el.dispatchEvent(new targetWin.MouseEvent('mousedown', { bubbles: true, cancelable: true, view: targetWin }));
        el.dispatchEvent(new targetWin.MouseEvent('mouseup', { bubbles: true, cancelable: true, view: targetWin }));
        el.click();
        if (typeof el.focus === 'function') el.focus();
        return { ok: true, url: w.location.href };
      }, [target, guard], true);
      sendResponse(result);
      return true;
    }

    if (type === 'PLUGIN_PAGE_TYPE') {
      const args: TypeArgs = {
        target: (message.target || {}) as TargetInput,
        text: String(message.text ?? '').slice(0, 2000),
        clear: message.clear !== false,
        pressEnter: message.pressEnter === true,
      };
      const result = await execute((input: TypeArgs, expected: BrowserGuard) => {
        const w = globalThis as unknown as PageRoot;
        w.__unkPluginGuard!(expected);
        if (input.target.contextRef) {
          const row = w.__unkPluginRefs?.get(input.target.contextRef);
          if (!row?.isConnected || !w.__unkPluginContext?.has(input.target.contextRef)
            || w.__unkPluginContext.get(input.target.contextRef) !== w.__unkPluginInspect?.(row)) {
            throw new Error('当前会话已变化，请重新核对。');
          }
        }
        const clean = (val: unknown) => String(val || '').replace(/\s+/g, ' ').trim();
        const docs: PageDocument[] = [w.document];
        const collectDocs = (doc: PageDocument, depth: number) => {
          if (depth > 3) return;
          for (const frame of Array.from(doc.querySelectorAll('iframe'))) {
            try {
              const childDoc = frame.contentDocument;
              if (!childDoc) continue;
              docs.push(childDoc);
              collectDocs(childDoc, depth + 1);
            } catch { /* Cross-origin iframe. */ }
          }
        };
        collectDocs(w.document, 0);

        let el: PageEl | null | undefined;
        if (input.target.ref) el = w.__unkPluginRefs?.get(input.target.ref);
        if (!input.target.ref && !el && input.target.selector) {
          for (const doc of docs) {
            el = doc.querySelector(input.target.selector);
            if (el) break;
          }
        }
        if (!input.target.ref && !el && input.target.textContains) {
          for (const doc of docs) {
            const all = Array.from(doc.querySelectorAll('input, textarea, [contenteditable]'));
            el = all.find(node => clean(node.placeholder || node.getAttribute('aria-label')).includes(input.target.textContains!));
            if (el) break;
          }
        }
        if (!el || el.isConnected === false || el.disabled || !(el.isContentEditable ||
          (['input', 'textarea'].includes(el.tagName.toLowerCase())
          && !/^(password|hidden|checkbox|radio|file|submit)$/i.test(el.getAttribute('type') || '')))) {
          return { ok: false, message: '未找到可写入的输入框。' };
        }
        const targetWin = el.ownerDocument?.defaultView || w;
        el.scrollIntoView({ block: 'center', behavior: 'instant' });
        el.focus();
        const tag = el.tagName.toLowerCase();
        if (tag === 'input' || tag === 'textarea') {
          const proto = tag === 'textarea' ? targetWin.HTMLTextAreaElement?.prototype : targetWin.HTMLInputElement?.prototype;
          const desc = proto ? Object.getOwnPropertyDescriptor(proto, 'value') : undefined;
          const nextValue = input.clear ? input.text : String(el.value || '') + input.text;
          if (desc?.set) desc.set.call(el, nextValue);
          else el.value = nextValue;
          el.dispatchEvent(new targetWin.Event('input', { bubbles: true }));
          el.dispatchEvent(new targetWin.Event('change', { bubbles: true }));
        } else {
          if (input.clear) el.replaceChildren?.();
          el.textContent = input.clear ? input.text : String(el.textContent || '') + input.text;
          if (targetWin.InputEvent) {
            el.dispatchEvent(new targetWin.InputEvent('input', { bubbles: true, cancelable: true, data: input.text, inputType: 'insertText' }));
          } else {
            el.dispatchEvent(new targetWin.Event('input', { bubbles: true }));
          }
        }
        if (input.pressEnter) {
          const keyInit = { bubbles: true, cancelable: true, key: 'Enter', code: 'Enter', keyCode: 13, which: 13 };
          el.dispatchEvent(new targetWin.KeyboardEvent('keydown', keyInit));
          el.dispatchEvent(new targetWin.KeyboardEvent('keypress', keyInit));
          el.dispatchEvent(new targetWin.KeyboardEvent('keyup', keyInit));
        }
        return { ok: true };
      }, [args, guard], true);
      sendResponse(result);
      return true;
    }

    if (type === 'PLUGIN_PAGE_SCROLL') {
      const args: ScrollArgs = {
        ref: typeof message.ref === 'string' ? message.ref : '',
        selector: typeof message.selector === 'string' ? message.selector.slice(0, 240) : '',
        deltaY: Number.isFinite(Number(message.deltaY)) ? Number(message.deltaY) : 600,
      };
      const result = await execute((input: ScrollArgs, expected: BrowserGuard) => {
        const w = globalThis as unknown as PageRoot;
        w.__unkPluginGuard!(expected);
        const frames: { win: PageRoot; doc: PageDocument; isFrame: boolean }[] = [{ win: w, doc: w.document, isFrame: false }];
        const collectFrames = (doc: PageDocument, depth: number) => {
          if (depth > 3) return;
          for (const frame of Array.from(doc.querySelectorAll('iframe'))) {
            try {
              const childDoc = frame.contentDocument;
              const childWin = frame.contentWindow || childDoc?.defaultView;
              if (!childDoc || !childWin) continue;
              frames.push({ win: childWin, doc: childDoc, isFrame: true });
              collectFrames(childDoc, depth + 1);
            } catch { /* Cross-origin iframe. */ }
          }
        };
        collectFrames(w.document, 0);

        let target: PageEl | null = null;
        if (input.ref) {
          const root = w.__unkPluginRefs?.get(input.ref);
          if (!root?.isConnected) return { ok: false, message: '滚动区域已变化。' };
          const frame = root.ownerDocument?.defaultView || w;
          const nodes = [root, ...Array.from(root.querySelectorAll('div, main, section, article')).slice(0, 300)];
          target = nodes.find(el => {
            const style = frame.getComputedStyle(el);
            return el.scrollHeight > el.clientHeight + 40 && /auto|scroll/.test(style.overflowY || '')
              && el.getBoundingClientRect().height >= 100;
          }) || null;
          if (!target) return { ok: true, scrollTop: 0, maxScrollTop: 0 };
        } else if (input.selector) {
          for (const f of frames) {
            target = f.doc.querySelector(input.selector);
            if (target) break;
          }
        } else {
          const findScrollableInRoot = (root: PageEl): PageEl | null => {
            const candidates: PageEl[] = [root];
            const inner = Array.from(root.querySelectorAll('div, main, ul, section'));
            for (let i = 0; i < Math.min(inner.length, 400); i++) {
              const node = inner[i];
              if (node) candidates.push(node);
            }
            let best: PageEl | null = null;
            let bestArea = 0;
            for (const el of candidates) {
              if (el.scrollHeight <= el.clientHeight + 40) continue;
              const rect = el.getBoundingClientRect();
              if (rect.width < 260 || rect.height < 200) continue;
              const area = rect.width * rect.height;
              if (area > bestArea) {
                bestArea = area;
                best = el;
              }
            }
            return best;
          };
          const findScrollableOverlay = (f: { win: PageRoot; doc: PageDocument }): PageEl | null => {
            const overlays = Array.from(f.doc.querySelectorAll('[role="dialog"], [class*="dialog"], [class*="modal"], [class*="drawer"], [class*="preview"]'));
            let best: PageEl | null = null;
            let bestArea = 0;
            for (const overlay of overlays) {
              const rect = overlay.getBoundingClientRect();
              if (rect.width < 260 || rect.height < 200) continue;
              const style = f.win.getComputedStyle(overlay);
              if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity || '1') <= 0.05) continue;
              const inner = findScrollableInRoot(overlay);
              if (!inner) continue;
              const ir = inner.getBoundingClientRect();
              const area = ir.width * ir.height;
              if (area > bestArea) {
                bestArea = area;
                best = inner;
              }
            }
            return best;
          };
          const findScrollable = (f: { win: PageRoot; doc: PageDocument }): PageEl | null => {
            const candidates: PageEl[] = [];
            if (f.doc.scrollingElement) candidates.push(f.doc.scrollingElement);
            if (f.doc.documentElement) candidates.push(f.doc.documentElement);
            if (f.doc.body) candidates.push(f.doc.body);
            const inner = Array.from(f.doc.querySelectorAll('div, main, ul, section'));
            for (let i = 0; i < Math.min(inner.length, 400); i++) {
              const node = inner[i];
              if (node) candidates.push(node);
            }
            let best: PageEl | null = null;
            let bestArea = 0;
            for (const el of candidates) {
              if (el.scrollHeight <= el.clientHeight + 40) continue;
              const rect = el.getBoundingClientRect();
              if (rect.width < 260 || rect.height < 200) continue;
              const area = rect.width * rect.height;
              if (area > bestArea) {
                bestArea = area;
                best = el;
              }
            }
            return best;
          };
          for (const f of frames) {
            target = findScrollableOverlay(f);
            if (target) break;
          }
          if (!target) {
            for (const f of frames) {
              if (!f.isFrame) continue;
              target = findScrollable(f);
              if (target) break;
            }
          }
          if (!target && frames[0]) {
            target = findScrollable(frames[0]);
          }
        }
        if (input.selector && !target) return { ok: false, message: '目标滚动区域不存在。' };
        const el = target || w.document.scrollingElement || w.document.documentElement;
        if (!el) return { ok: false, scrollTop: 0, maxScrollTop: 0 };
        el.scrollBy({ top: input.deltaY, behavior: 'instant' });
        const maxScrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
        return { ok: true, scrollTop: Math.round(el.scrollTop), maxScrollTop: Math.round(maxScrollTop) };
      }, [args, guard], true);
      sendResponse(result);
      return true;
    }

    return false;
  } catch (error) {
    sendResponse({ ok: false, error: error instanceof Error ? error.message : '页面交互失败。' });
    return true;
  } finally {
    if (request && requests.get(key) === request) requests.delete(key);
  }
}
