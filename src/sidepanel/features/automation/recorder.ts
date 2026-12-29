import type { AutomationControl, AutomationStep } from '../../../types/domain.ts';
import { checkUrl, LIMIT, validateSteps } from '../../../utils/automation.ts';
import { getAgentSettings, getOriginGrant, grantOrigin, saveAgentSettings } from '../../../utils/agent-permissions.ts';
import { assertPageTarget, requireBoundPageTarget } from '../../../utils/page-target.ts';
import { awaitWithTimeout } from '../../../utils/abortable.ts';

type EventData = { kind: 'click' | 'search' | 'select'; control: AutomationControl; value: string }
  | { kind: 'handoff'; reason: '登录授权' | '退出登录'; provider?: 'github' | 'other' } | { notice: string };

// Serialized into the isolated world of one explicitly chosen main document.
function listenForLesson(name: string, url: string) {
  const scanner = globalThis.__unkAiAgentScanner;
  if (location.href !== url || !scanner?.lessonTarget) return false;
  const start = (port: chrome.runtime.Port) => {
    if (port.name !== name || port.sender?.id !== chrome.runtime.id) return;
    chrome.runtime.onConnect.removeListener(start);
    const abort = new AbortController();
    const isDynamicId = (id: string) => /^(?::r[a-z0-9]+:|radix-|rc-|semi-|ant-|el-|mui-|headlessui-|chakra-|v-)|[-_:]\d{2,}|[0-9a-f]{6,}/i.test(id);
    const isSearchInput = (node: HTMLElement) => {
      if (!(node instanceof HTMLInputElement)) return false;
      const inputType = (node.type || 'text').toLowerCase();
      if (inputType !== 'search' && inputType !== 'text') return false;
      if (node.closest('form')?.querySelector('input[type="password"]')) return false;
      const identity = [node.id, node.getAttribute('name'), node.getAttribute('autocomplete')].join(' ');
      if (/password|验证码|captcha|one-time-code|cc-|信用卡|密码|otp|email|phone|tel|mobile|user|account/i.test(identity)) return false;
      if (inputType === 'search') return true;
      if (node.getAttribute('role') === 'searchbox' || Boolean(node.closest('[role="search"], search'))) return true;
      const hint = [node.placeholder, node.getAttribute('aria-label'), node.getAttribute('name'), node.id].join(' ');
      return /搜索|检索|查找|\bsearch\b/i.test(hint);
    };
    const receive = (event: Event) => {
      if (!event.isTrusted || location.href !== url) return;
      const path = event.composedPath();
      const nonSearchEditable = path.some(node => node instanceof HTMLElement
        && (node.isContentEditable || node.matches('textarea') || (node instanceof HTMLInputElement && !isSearchInput(node))));
      if (nonSearchEditable) {
        if (event.type === 'change') port.postMessage({ notice: '仅记录搜索框，普通表单输入不会被记录。' });
        return;
      }
      const target = scanner.lessonTarget(path);
      if (!target) {
        if (event.type === 'click' && path.some(node => node instanceof SVGElement ||
          (node instanceof HTMLElement && node.matches('[role="button"],[role="menuitem"],[onclick]'))))
          port.postMessage({ notice: '未能识别这次点击的控件，请选择有文字或标签的入口。' });
        return;
      }
      const el = target.element;
      const search = el instanceof HTMLInputElement;
      const select = el instanceof HTMLSelectElement;
      if ((event.type === 'change') !== (search || select)) return;
      const clean = (s: string) => s.replace(/\s+/g,' ').trim().slice(0,180);
      if (!search && !select) {
        const logout = /^(?:退出(?:登录|登陆|账号)?|登出|log\s*out|sign\s*out)$/i.test(target.name);
        if (logout || /登录|登陆|sign\s*in|log\s*in|(?:github|google|linux\s*do).*继续|continue with/i.test(target.name)) {
          port.postMessage({ kind: 'handoff', reason: logout ? '退出登录' : '登录授权',
            ...(!logout ? { provider: /github/i.test(target.name) ? 'github' : 'other' } : {}) });
          return;
        }
      }
      if (el instanceof HTMLAnchorElement && (el.target && el.target !== '_self' || el.origin !== location.origin
        || (event instanceof MouseEvent && (event.ctrlKey || event.metaKey || event.shiftKey)))) {
        port.postMessage({ notice: '新标签或跨站链接请切换后点「加入当前页」。' });
        return;
      }
      if (el.hasAttribute('download') || el.closest('form')?.querySelector('input[type=password]')
        || /password|验证码|captcha|one-time-code|cc-|信用卡|密码|otp/i.test([el.id, el.getAttribute('name'), el.getAttribute('autocomplete')].join(' '))) {
        port.postMessage({ notice: '已忽略敏感控件或下载。' });
        return;
      }
      if (!target.name && !el.id) {
        port.postMessage({ notice: '这个控件没有可识别的名称或标识，未记录。请试试有文字的按钮。' });
        return;
      }
      const rawDomId = clean(el.id).slice(0, 80);
      const domId = target.name && isDynamicId(rawDomId) ? '' : rawDomId;
      const control = { tag: el.localName, domId, name: target.name,
        type: search || el instanceof HTMLButtonElement ? el.type : '', href: el instanceof HTMLAnchorElement ? el.href : '' };
      // Never read keystrokes or input values. Search text is supplied in the editor.
      port.postMessage({ kind: search ? 'search' : select ? 'select' : 'click', control,
        value: select ? clean(el.selectedOptions[0]?.text || '') : '' } satisfies EventData);
    };
    for (const type of ['click','change']) window.addEventListener(type, receive, { capture: true, signal: abort.signal });
    port.onDisconnect.addListener(() => abort.abort());
    window.addEventListener('pagehide', () => { abort.abort(); port.disconnect(); }, { once: true, signal: abort.signal });
    port.postMessage({ ready: true });
  };
  chrome.runtime.onConnect.addListener(start);
  setTimeout(() => chrome.runtime.onConnect.removeListener(start), 6000);
  return true;
}

export function createRecorder(steps: AutomationStep[], changed: (notice: string) => void,
  ask: (message: string, signal: AbortSignal) => Promise<boolean>) {
  const owner = new AbortController();
  const pages = new Map<number, { page: number; url: string; port: chrome.runtime.Port; documentId: string }>();
  const following = new Map<number, { step: AutomationStep; timer: number }>();
  const connecting = new Set<number>();
  const clearFollow = (tabId: number) => {
    clearTimeout(following.get(tabId)?.timer);
    following.delete(tabId);
  };
  const { signal } = owner;
  const wait = <T>(task: Promise<T>) => awaitWithTimeout(task, { signal, timeoutMs: 5000 });
  const fail = (error: unknown) => { if (!signal.aborted) changed((error as Error).message); };
  async function active() {
    const [tab] = await wait(chrome.tabs.query({ active: true, currentWindow: true }));
    if (!tab?.url || tab.incognito || tab.pendingUrl) throw new Error('请在普通窗口打开要学习的网页并等待加载。');
    checkUrl(tab.url);
    return requireBoundPageTarget(tab);
  }
  function push(...items: AutomationStep[]) {
    if (steps.length + items.length > LIMIT) throw new Error('最多记录 60 步。');
    steps.push(...items);
  }
  async function bind(tabId: number, page: number, url: string, follow: boolean) {
    if (connecting.has(tabId)) throw new Error('正在连接该页面，请等待学习提示。');
    connecting.add(tabId);
    try { await attach(tabId,page,url,follow); }
    finally { connecting.delete(tabId); }
  }
  async function attach(tabId: number, page: number, url: string, follow: boolean) {
    if (signal.aborted) return;
    const origin = new URL(url).origin;
    const settings = await wait(getAgentSettings());
    const grant = await wait(getOriginGrant(origin));
    if (!settings.enabled || !grant) {
      if (follow) throw new Error('浏览器控制或站点授权已关闭。');
      const request = (!settings.enabled ? '开启扩展的浏览器控制。' : '') +
        (!grant ? '始终允许页面操作访问 ' + origin + '，可在设置中撤销。' : '');
      if (!await ask(request + ' 仅在示范期间记录控件和网址。', signal)) return;
      signal.throwIfAborted();
      assertPageTarget({ tabId, url }, await active());
      if (!settings.enabled) await wait(saveAgentSettings({ enabled: true }));
      if (!grant) await wait(grantOrigin(origin, { scope: 'always' }));
    }
    const name = crypto.randomUUID();
    const [document] = await wait(chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, func: () => location.href }));
    if (!document?.documentId || document.result !== url) throw new Error('页面已变化，请重新加入。');
    const target = { tabId, documentIds: [document.documentId] };
    await wait(chrome.scripting.executeScript({ target, files: ['content/agent-scanner.js'] }));
    const [injection] = await wait(chrome.scripting.executeScript({ target,
      func: listenForLesson, args: [name, url] }));
    if (!injection?.result || !injection.documentId) throw new Error('页面已变化，请重新加入。');
    if (!(await wait(getAgentSettings())).enabled || !await wait(getOriginGrant(origin))) throw new Error('页面授权已撤销。');
    const documentId = injection.documentId;
    const port = chrome.tabs.connect(tabId, { name, documentId });
    const binding = { page, url, port, documentId };
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      if (pages.get(tabId) === binding) {
        pages.delete(tabId);
        if (!signal.aborted && !following.has(tabId)) changed('页面已关闭或更换，继续示范请重新加入。');
      }
    });
    try {
      await wait(new Promise<void>((resolve, reject) => {
        port.onMessage.addListener(data => { if (data?.ready) resolve(); });
        port.onDisconnect.addListener(() => reject(new Error('录制连接已断开，请重新加入。')));
      }));
      push({ page, url, kind: follow ? 'arrive' : 'open' });
      pages.get(tabId)?.port.disconnect();
      pages.set(tabId, binding);
      port.onMessage.addListener((data: EventData) => {
        if (signal.aborted || pages.get(tabId) !== binding) return;
        clearFollow(tabId);
        if ('notice' in data) { changed(data.notice); return; }
        try {
          const step = { ...data, page, url };
          validateSteps([{ page, url, kind: 'open' }, step.kind === 'search' ? { ...step, value: '搜索词' } : step]);
          push(step);
          if (step.kind === 'click' || step.kind === 'handoff') {
            const timer = window.setTimeout(() => {
              following.delete(tabId);
              if (!pages.has(tabId) || (step.kind === 'click' && step.control.href))
                changed('没有检测到预期跳转。请检查步骤，必要时重新加入页面。');
            }, step.kind === 'handoff' ? 120000 : 12000);
            following.set(tabId,{step,timer});
            // SPA route notifications may precede the port message.
            void wait(chrome.tabs.get(tabId)).then(tab => {
              if (following.get(tabId)?.step === step) updated(tabId, {}, tab);
            }).catch(fail);
          }
          changed(data.kind === 'search' ? '未记录输入内容，请结束后补填搜索词。'
            : data.kind === 'handoff' ? '已记录账号操作。结束后可为匹配的流程设置 GitHub 重新登录。' : '');
        } catch (error) { fail(error); }
      });
      changed('正在学习第 ' + page + ' 页。');
    } catch (error) { port.disconnect(); throw error; }
  }
  const updated = (tabId: number, _info: chrome.tabs.OnUpdatedInfo, tab: chrome.tabs.Tab) => {
    const next = following.get(tabId);
    if (signal.aborted || tab.status !== 'complete' || !tab.url || tab.pendingUrl) return;
    if (!next) {
      const current = pages.get(tabId);
      if (_info.url && current && current.url !== tab.url && !connecting.has(tabId))
        changed('页面地址已更换。若未出现跳转步骤，请点「加入当前页」继续。');
      return;
    }
    if (tab.url === next.step.url) return;
    const { step } = next;
    const target = new URL(tab.url);
    if (target.origin !== new URL(step.url).origin || /\/(?:oauth2?|callback)(?:\/|$)/i.test(target.pathname)
      || /[?&#](?:code|state|access_token|id_token)=/i.test(tab.url)) {
      if (step.kind !== 'handoff') clearFollow(tabId);
      changed('已暂停采集跨站或授权页面，回到原站后继续。');
      return;
    }
    clearFollow(tabId);
    if (step.kind === 'click' && step.control.href && step.control.href !== tab.url) {
      changed('跳转地址与链接不同，请核对后重新加入。');
      return;
    }
    try { checkUrl(tab.url); } catch (error) { fail(error); return; }
    void bind(tabId, step.page, tab.url, true).catch(fail);
  };
  chrome.tabs.onUpdated.addListener(updated);
  const revoke = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area !== 'local' || !(changes.agentOriginGrants || changes.agentSettings)) return;
    void Promise.all([...pages].map(async ([id, binding]) => {
      const allowed = await wait(getOriginGrant(new URL(binding.url).origin)).catch(() => null);
      const enabled = await wait(getAgentSettings()).then(s => s.enabled, () => false);
      if ((!allowed || !enabled) && pages.get(id) === binding) {
        binding.port.disconnect();
        pages.delete(id);
        changed('浏览器控制或站点权限已更改，已停止学习该页面。');
      }
    }));
  };
  chrome.storage.onChanged.addListener(revoke);
  return {
    async add(read = false) {
      const { tabId, url } = await active();
      const bound = pages.get(tabId);
      if (bound?.url === url) {
        const [current] = await wait(chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, func: () => location.href }));
        assertPageTarget({ tabId, url, documentId: bound.documentId }, { tabId, url: current?.result, documentId: current?.documentId });
        if (pages.get(tabId) !== bound) throw new Error('页面已变化，请重新加入。');
        if (read) { clearFollow(tabId); push({ kind: 'read', page: bound.page, url, keyword: '' }); }
        changed(read ? '已添加正文摘录。结束后可以指定关键词。' : '这个页面已加入。');
        return;
      }
      if (read) throw new Error('请先加入当前页。');
      const page = Math.max(0, ...steps.map(s => s.page)) + 1;
      if (page > 8) throw new Error('最多加入 8 个页面。');
      clearFollow(tabId);
      await bind(tabId, page, url, false);
    },
    dispose() {
      owner.abort();
      for (const id of following.keys()) clearFollow(id);
      chrome.tabs.onUpdated.removeListener(updated);
      chrome.storage.onChanged.removeListener(revoke);
      for (const binding of pages.values()) binding.port.disconnect();
      pages.clear();
    },
  };
}
