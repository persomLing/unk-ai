import type { AutomationSignIn, AutomationStep } from '../types/domain.ts';
import type { ObservedControl } from './automation.ts';
import { checkUrl } from './automation.ts';
import { classifyElement } from './agent-safety.ts';

const DEFAULT_SIGN_IN_RETURN_PATHS: Readonly<Record<string, string>> = {
  'https://agentrouter.org': '/console/token',
};

// Old recordings have markers but no provider. They can be explicitly configured
// in the editor. Never infer permission from a flow name or a recorded click.
export function signInCandidate(steps: AutomationStep[]) {
  const index = steps.findIndex(s => s.kind === 'handoff');
  if (index < 1 || steps.filter(s => s.kind === 'handoff').length !== 2) return;
  const account = steps[index-1]!, logout = steps[index]!, login = steps[index+1], github = steps[index+2];
  const after = steps[index+3];
  if (account.kind !== 'click' || !account.control.name || account.control.href ||
    logout.kind !== 'handoff' || logout.reason !== '退出登录' || logout.url !== account.url ||
    login?.kind !== 'arrive' || github?.kind !== 'handoff' || github.reason !== '登录授权' ||
    (github.provider !== undefined && github.provider !== 'github') ||
    github.url !== login.url || github.url === account.url ||
    [account,login,github].some(s => s.page !== logout.page) ||
    (after && (after.kind !== 'arrive' || after.page !== logout.page))) return;
  const site = new URL(account.url);
  if (site.origin !== new URL(login.url).origin || site.hostname === 'github.com' || site.hostname.endsWith('.github.com')
    || (site.protocol !== 'https:' && !['127.0.0.1','localhost'].includes(site.hostname))) return;
  if (!/^\/(?:login|signin|sign-in)\/?$/i.test(new URL(login.url).pathname)) return;
  const presetPath = DEFAULT_SIGN_IN_RETURN_PATHS[site.origin];
  return { account: account.control, origin: site.origin, loginUrl: login.url, logoutIndex:index, githubIndex:index+2,
    recordedReturn: after?.url, defaultReturn: after?.url || (presetPath ? site.origin + presetPath : account.url) };
}

export function checkedSignIn(steps: AutomationStep[], signIn?: AutomationSignIn) {
  if (signIn === undefined) return;
  const plan = signInCandidate(steps);
  if (!plan || signIn?.version !== 1 || signIn.provider !== 'github' || signIn.account !== plan.account.name
    || signIn.loginUrl !== plan.loginUrl || (plan.recordedReturn && plan.recordedReturn !== signIn.returnUrl))
    throw new Error('重新登录的账号或步骤有变化，请重新确认。');
  checkUrl(signIn.returnUrl);
  const destination = new URL(signIn.returnUrl);
  if (destination.origin !== plan.origin || destination.search || destination.hash ||
      /\/(?:login|sign-?in|oauth2?|authorize|auth|callback|logout|sign-?out)(?:\/|$)/i.test(destination.pathname))
    throw new Error('请填写原站登录后的完整网址，不要包含授权回调、参数或片段。');
  return { ...plan, returnUrl: signIn.returnUrl };
}

export function sameSignIn(a?: AutomationSignIn, b?: AutomationSignIn) {
  return a === b || Boolean(a && b && a.version === b.version && a.provider === b.provider &&
    a.account === b.account && a.loginUrl === b.loginUrl && a.returnUrl === b.returnUrl);
}

type Button = ObservedControl & { targetBlank?: boolean; download?: boolean; formOrigin?: string; fieldName?: string };
const LOGOUT = /^(?:退出(?:登录|登陆|账号)?|登出|log\s*out|sign\s*out)$/i;
const GITHUB = /^(?:使用\s*github\s*(?:继续|登录|登陆)|github\s*(?:登录|登陆)|(?:continue|sign\s*in|log\s*in)\s+with\s+github)$/i;

export function sessionButton(elements: Button[], github: boolean, url: string) {
  const label = github ? GITHUB : LOGOUT;
  const matches = elements.filter(el => el.frameId === 0 && label.test(el.name?.trim() || ''));
  if (matches.length > 1) throw new Error('存在多个同名账号操作，请手动核对。');
  const el = matches[0];
  if (!el) return;
  // Only the explicitly approved site's own non-submitting button is eligible.
  // Check all other safety signals separately from "继续"/"Continue" in its exact label.
  if (!el.id || !['button','menuitem','link'].includes(el.role || '') || el.href || el.formAction || el.formOrigin ||
    el.download || el.targetBlank || el.contentEditable || el.uploadOnly || el.readOnly || el.type === 'submit' ||
    el.risk === 'blocked' || (el.text && !label.test(el.text.trim())) ||
    classifyElement({ ...el, name:'', text:'' }, { currentUrl:url }).level !== 'normal')
    throw new Error('登录或退出控件涉及表单、链接或敏感操作，请手动处理。');
  return el;
}
