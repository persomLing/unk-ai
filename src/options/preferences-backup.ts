import { normalizeAppearance, APPEARANCE_STORAGE_KEY } from '../ui/appearance-control.ts';
import { decodeWelcomeTopics, WELCOME_TOPICS_KEY } from '../sidepanel/features/welcome/topic-preferences.ts';
import { decodeTemplates, TEMPLATE_KEY } from '../utils/prompt-templates.ts';
import { normalizeConversationOrganization, CONVERSATION_ORGANIZATION_KEY } from '../utils/conversation-organization.ts';

export const names = {
  [APPEARANCE_STORAGE_KEY]: '界面外观',
  [WELCOME_TOPICS_KEY]: '话题灵感',
  [TEMPLATE_KEY]: '提示词模板',
  [CONVERSATION_ORGANIZATION_KEY]: '历史分组、置顶与自定义标题',
};
export type Section = keyof typeof names;
export const sections = Object.keys(names) as Section[];
export const sizeLimit = 2 * 1024 * 1024;
type Values = Record<string, unknown>;
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

export function preferences(raw: Values) {
  const org = normalizeConversationOrganization(raw[CONVERSATION_ORGANIZATION_KEY]);
  const appearance = raw[APPEARANCE_STORAGE_KEY] as {version?:unknown} | undefined;
  if (appearance !== undefined && appearance?.version !== 1) throw new Error('无法读取外观版本。');
  return {
    [APPEARANCE_STORAGE_KEY]: normalizeAppearance(appearance),
    [WELCOME_TOPICS_KEY]: {version:1, topics:decodeWelcomeTopics(raw[WELCOME_TOPICS_KEY])},
    [TEMPLATE_KEY]: {version:1, items:decodeTemplates(raw[TEMPLATE_KEY])},
    [CONVERSATION_ORGANIZATION_KEY]: {
      version:1, revision:0, groups: org.groups.map(({id,name,createdAt}) => ({id,name,createdAt})),
      assignments:org.assignments, titles:org.titles, pinned:org.pinned || [],
      preferences: {view:org.preferences.view, collapsed:org.preferences.collapsed},
    },
  };
}

export type Snapshot = ReturnType<typeof preferences>;
async function checksum(data: Snapshot) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', encode(data)));
  return Array.from(bytes, n => n.toString(16).padStart(2,'0')).join('');
}

export async function packPreferences(raw: Values) {
  const data = preferences(raw);
  const file = {format:'unk-ai-preferences', version:1, data, sha256:await checksum(data)};
  if (encode(file).length > sizeLimit) throw new Error('偏好备份超过 2 MB。');
  return JSON.stringify(file);
}

export async function unpackPreferences(text: string) {
  if (new TextEncoder().encode(text).length > sizeLimit) throw new Error('备份文件超过 2 MB。');
  const file = JSON.parse(text) as {format?:unknown; version?:unknown; data?:Values; sha256?:unknown} | null;
  if (file?.format !== 'unk-ai-preferences' || file.version !== 1 || !file.data || Object.keys(file).length !== 4)
    throw new Error('请选择 UNK AI 偏好备份 v1 文件。');
  const data = preferences(file.data);
  if (JSON.stringify(data) !== JSON.stringify(file.data) || file.sha256 !== await checksum(data))
    throw new Error('备份字段或校验值不匹配，未恢复。');
  return data;
}

export function describePreferences(data: Snapshot, key: Section) {
  const appearance = data.interfacePreferences, history = data.conversationOrganization;
  switch (key) {
    case 'interfacePreferences': return [appearance.accent, appearance.font, appearance.bodyFontSize + 'px', appearance.texture].join(' · ');
    case 'welcomeTopicPreferences': return data.welcomeTopicPreferences.topics.length + ' 个话题';
    case 'promptTemplates': return data.promptTemplates.items.length + ' 个模板';
    case 'conversationOrganization': return history.groups.length + ' 组，' + history.pinned.length + ' 个置顶，' + Object.keys(history.titles).length + ' 个标题';
  }
}

export async function restoreSection(key: Section, before: Snapshot, next: Snapshot,
  storage: Pick<typeof chrome.storage.local, 'get' | 'set'>, signal: AbortSignal) {
  signal.throwIfAborted();
  const raw = await storage.get(key);
  signal.throwIfAborted();
  const current = JSON.stringify(preferences(raw)[key]);
  if (current === JSON.stringify(next[key])) return;
  if (current !== JSON.stringify(before[key])) throw new Error('本地设置已变化，请重新预览。');
  if (key === CONVERSATION_ORGANIZATION_KEY) {
    const existing = normalizeConversationOrganization(raw[key]);
    if (existing.revision >= Number.MAX_SAFE_INTEGER) throw new Error('历史版本已达上限。');
    await storage.set({[key]:{...existing,...next[key],revision:existing.revision + 1}});
  } else await storage.set({[key]:next[key]});
}
