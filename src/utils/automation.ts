import type { AutomationBook, AutomationControl, AutomationSchedule, AutomationStep } from '../types/domain.ts';
import type { AgentElement } from './agent-schema.ts';
import { agentPageError } from './agent-permissions.ts';
import { classifyElement } from './agent-safety.ts';

export const BOOK = 'automationBookV1';
export const LIMIT = 60;
// Keep page ownership explicit when the user discards a sign-in prefix.
export function stepsFromArrival(steps: AutomationStep[], index: number): AutomationStep[] {
  const start = steps[index];
  if (start?.kind !== 'arrive') throw new Error('请选择跳转后的目标页。');
  const kept: AutomationStep[] = [{ kind: 'open', page: start.page, url: start.url }];
  const pages = new Set([start.page]);
  for (const item of steps.slice(index + 1)) {
    if (!pages.has(item.page)) {
      pages.add(item.page);
      if (item.kind !== 'open') kept.push({ kind:'open', page:item.page, url:item.url });
      if (item.kind === 'arrive') continue;
    }
    kept.push(item);
  }
  return kept;
}
export function checkUrl(url: string) {
  const reason = agentPageError(url);
  if (reason) throw new Error(reason);
  const parsed = new URL(url);
  if (parsed.username || parsed.password || url.length > 1500 || parsed.href !== url
    || /(?:[?&#/]|^)(?:[\w-]*token|password|passwd|secret|code|session(?:id)?|auth|signature|api[_-]?key|otp)=/i.test(decodeURIComponent(url))) {
    throw new Error('网址过长或可能含有凭据，请换用不含敏感信息的入口。');
  }
  const risk = classifyElement({ name: parsed.pathname, href: url }, { currentUrl: url });
  if (risk.level !== 'normal') throw new Error(risk.reason);
}

export function nextTime(schedule: AutomationSchedule, now: number): number {
  if (schedule.kind === 'manual') return 0;
  if (schedule.kind === 'once' && Number.isSafeInteger(schedule.at) && schedule.at > 0) return schedule.at > now ? schedule.at : 0;
  if (schedule.kind === 'interval' && Number.isInteger(schedule.minutes) && schedule.minutes >= 5 && schedule.minutes <= 1440)
    return now + schedule.minutes * 60000;
  if ((schedule.kind === 'daily' || schedule.kind === 'weekdays') && /^([01]\d|2[0-3]):[0-5]\d$/.test(schedule.time)) {
    const date = new Date(now);
    const [hour, minute] = schedule.time.split(':').map(Number);
    date.setHours(hour!, minute!, 0, 0);
    while (+date <= now || (schedule.kind === 'weekdays' && [0, 6].includes(date.getDay()))) date.setDate(date.getDate() + 1);
    return +date;
  }
  throw new Error('请检查执行时间，间隔可设为 5 至 1440 分钟。');
}

export const CLICK_TAGS = Object.freeze([
  'a','button','div','span','li','i','summary','img','p','section','article','label','td','th','dt','dd','figure','figcaption','h1','h2','h3','h4','h5','h6',
] as const);

export function validateSteps(steps: AutomationStep[]) {
  if (!Array.isArray(steps) || !steps.length || steps.length > LIMIT) throw new Error('每个流程需要 1 至 60 步。');
  const pages = new Map<number, string>();
  const previous = new Map<number, AutomationStep>();
  for (const step of steps) {
    checkUrl(step.url);
    if (step.intent !== undefined && (typeof step.intent !== 'string' || step.intent.length > 80)) throw new Error('步骤说明过长。');
    if (step.optional !== undefined && typeof step.optional !== 'boolean') throw new Error('步骤属性无效。');
    if (!Number.isSafeInteger(step.page) || step.page < 1 || step.page > 8) throw new Error('每个流程最多加入 8 个标签页。');
    if (step.kind === 'open') {
      if (pages.has(step.page)) throw new Error('页面编号重复。');
      pages.set(step.page, step.url);
    } else if (step.kind === 'arrive') {
      const last = previous.get(step.page);
      if ((last?.kind !== 'click' && last?.kind !== 'handoff') || new URL(last.url).origin !== new URL(step.url).origin
        || (last.kind === 'click' && last.control.href && last.control.href !== step.url))
        throw new Error('跳转与来源操作不匹配。');
      pages.set(step.page, step.url);
    } else {
      if (pages.get(step.page) !== step.url) throw new Error('页面不匹配，请重新加入该页。');
      if (step.kind === 'handoff') {
        if (!['登录授权','退出登录'].includes(step.reason)) throw new Error('无法识别手动步骤。');
      } else if (step.kind === 'read') {
        if (typeof step.keyword !== 'string' || step.keyword.length > 100) throw new Error('正文关键词过长。');
      } else if ('control' in step && ['click','search','select'].includes(step.kind)) {
        const c = step.control;
        if (!c || ![c.tag,c.name,c.domId,c.href,c.type,step.value].every(v => typeof v === 'string' && v.length <= 1500)
          || (!c.name && !c.domId) || step.value.length > 160 || (step.kind !== 'click' && !step.value.trim())
          || (step.kind === 'search' && (c.tag !== 'input' || !['search', 'text', ''].includes(c.type)))
          || (step.kind === 'select' && c.tag !== 'select')
          || (step.kind === 'click' && !(CLICK_TAGS as readonly string[]).includes(c.tag))) throw new Error('请检查目标及搜索词或选项。');
        if (c.href) {
          checkUrl(c.href);
          if (new URL(c.href).origin !== new URL(step.url).origin) throw new Error('跨站页面请单独加入。');
        }
        const risk = classifyElement(c, { currentUrl: step.url });
        if (risk.level !== 'normal') throw new Error(risk.reason);
      } else throw new Error('不支持的步骤。');
    }
    previous.set(step.page,step);
  }
}

export type ObservedControl = AgentElement & { domId?: string; contentEditable?: boolean; formAction?: string };
const DYNAMIC_DOM_ID = /^(?::r[a-z0-9]+:|radix-|rc-|semi-|ant-|el-|mui-|headlessui-|chakra-|v-)|[-_:]\d{2,}|[0-9a-f]{6,}/i;
export function isDynamicDomId(id: string): boolean {
  return Boolean(id) && DYNAMIC_DOM_ID.test(id);
}
export function matchControl(control: AutomationControl, elements: ObservedControl[]) {
  const sameShape = (el: ObservedControl) => el.frameId === 0 && el.tag === control.tag &&
    (el.type || '') === control.type && (el.href || '') === control.href &&
    (el.name || '') === control.name;
  const exact = elements.filter(el => sameShape(el) && (el.domId || '') === control.domId);
  if (exact.length > 1) throw new Error('页面有多个相同控件，请重新示范。');
  if (exact.length === 1) return exact[0];
  if (!control.name || (control.domId && !isDynamicDomId(control.domId))) return undefined;
  const fallback = elements.filter(el => sameShape(el) && (!el.domId || isDynamicDomId(el.domId)));
  if (fallback.length > 1) throw new Error('页面有多个相同控件，请重新示范。');
  return fallback[0];
}

export function readBook(input: unknown): AutomationBook {
  if (input === undefined) return { version: 1, flows: [], runs: [] };
  const data = input as AutomationBook;
  if (data?.version !== 1 || !Array.isArray(data.flows) || !Array.isArray(data.runs))
    throw new Error('无法识别自动化记录，已保留原数据。');
  return data;
}
