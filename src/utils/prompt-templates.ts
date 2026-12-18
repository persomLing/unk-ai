import { withPreferenceLock } from './preference-lock.ts';


export const TEMPLATE_KEY = 'promptTemplates';
export interface PromptTemplate { id: string; title: string; text: string; menu?: true; home?: true; independent?: true; subtitle?: string }

export function decodeTemplates(value: unknown): PromptTemplate[] {
  if (value === undefined) return [];
  const data = value as {version?: unknown; items?: unknown} | null;
  if (data?.version !== 1 || !Array.isArray(data.items) || data.items.length > 100) throw new Error('模板库无效或超过 100 条。');
  const ids = new Set<string>(), titles = new Set<string>();
  return data.items.map((row: Partial<PromptTemplate>) => {
    const {id, title, text, subtitle, home} = row || {};
    if ((row?.independent !== undefined && typeof row.independent !== 'boolean') || (home !== undefined && typeof home !== 'boolean') || (subtitle !== undefined && (typeof subtitle !== 'string' || subtitle.length > 72))) throw new Error('首页展示设置无效。');
    if (typeof id !== 'string' || !/^[a-z0-9-]{1,64}$/i.test(id) || ids.has(id)
      || typeof title !== 'string' || !title.trim() || title.length > 40 || titles.has(title.trim())
      || typeof text !== 'string' || !text.trim() || text.length > 12000) {
      throw new Error('请检查模板名称、重复项和正文（最多 12000 字符）。');
    }
    ids.add(id);
    titles.add(title.trim());
    return { id, title: title.trim(), text: text.replace(/\r\n?/g, '\n'), ...(row.menu===true?{menu:true as const}:{}), ...(home ? {home:true as const}:{}), ...(row.independent ? {independent:true as const}:{}), ...(subtitle ? {subtitle}: {}) };
  });
}

export function writeTemplate(previous: PromptTemplate | undefined, next: PromptTemplate | null) {
  return withPreferenceLock(TEMPLATE_KEY, async signal => {
    const items = decodeTemplates((await chrome.storage.local.get(TEMPLATE_KEY))[TEMPLATE_KEY]);
    const current = items.find(item => item.id === previous?.id);
    if (JSON.stringify(current) !== JSON.stringify(previous)) throw new Error('模板已在其他窗口修改，请重新打开。');
    const updated = items.filter(item => item !== current);
    if (next) updated.unshift(next);
    const data = {version: 1, items: decodeTemplates({version:1, items:updated})};
    signal.throwIfAborted();
    await chrome.storage.local.set({[TEMPLATE_KEY]: data});
    return data.items;
  });
}
