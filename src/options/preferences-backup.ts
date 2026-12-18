import { normalizeSkillLibrary } from '../sidepanel/features/skills/skill-library.ts';
import { BUILTIN_SKILLS } from '../sidepanel/features/skills/builtin-skills.ts';
import { normalizeAppearance, APPEARANCE_STORAGE_KEY } from '../ui/appearance-control.ts';
import { decodeWelcomeTopics, WELCOME_TOPICS_KEY } from '../sidepanel/features/welcome/topic-preferences.ts';
import { decodeTemplates, TEMPLATE_KEY } from '../utils/prompt-templates.ts';
import { normalizeConversationOrganization, CONVERSATION_ORGANIZATION_KEY, ORGANIZATION_LOCK } from '../utils/conversation-organization.ts';
import { withOrganizationDirectory } from '../utils/local-directory.ts';

export const names = {
  [APPEARANCE_STORAGE_KEY]: '界面外观',
  [WELCOME_TOPICS_KEY]: '提示词库 · 原话题灵感',
  [TEMPLATE_KEY]: '提示词库 · 提示词模板',
  importedSkills: '提示词库 · 自定义技能',
  [CONVERSATION_ORGANIZATION_KEY]: '历史分组、置顶与自定义标题',
};
export type Section = keyof typeof names;
export const sections = Object.keys(names) as Section[];
export const sizeLimit = 16 * 1024 * 1024;
type Values = Record<string, unknown>;
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

export function preferences(raw: Values, includeSkills = false) {
  const org = normalizeConversationOrganization(raw[CONVERSATION_ORGANIZATION_KEY]);
  const appearance = raw[APPEARANCE_STORAGE_KEY] as {version?:unknown} | undefined;
  if (appearance !== undefined && appearance?.version !== 1) throw new Error('无法读取外观版本。');
  return {
    ...(includeSkills ? {importedSkills:{...normalizeSkillLibrary(raw.importedSkills),revision:0}} : {}),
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

export async function packPreferences(raw: Values, includeSkills = false) {
  const data = preferences(raw, includeSkills);
  const file = {format:'unk-ai-preferences', version:1, data, sha256:await checksum(data)};
  if (encode(file).length > sizeLimit) throw new Error('偏好备份超过 16 MB。');
  return JSON.stringify(file);
}

export async function unpackPreferences(text: string) {
  if (new TextEncoder().encode(text).length > sizeLimit) throw new Error('备份文件超过 16 MB。');
  const file = JSON.parse(text) as {format?:unknown; version?:unknown; data?:Values; sha256?:unknown} | null;
  if (file?.format !== 'unk-ai-preferences' || file.version !== 1 || !file.data || Object.keys(file).length !== 4)
    throw new Error('请选择 UNK AI 偏好备份 v1 文件。');
  const data = preferences(file.data,Object.hasOwn(file.data,'importedSkills'));
  if (JSON.stringify(data) !== JSON.stringify(file.data) || file.sha256 !== await checksum(data))
    throw new Error('备份字段或校验值不匹配，未恢复。');
  return data;
}

export function describePreferences(data: Snapshot, key: Section) {
  const appearance = data.interfacePreferences, history = data.conversationOrganization;
  switch (key) {
    case 'importedSkills': return (data.importedSkills?.records.length ?? 0)+' 个技能';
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
  const current = JSON.stringify(preferences(raw,key==='importedSkills')[key]);
  if (current === JSON.stringify(next[key])) return;
  if (current !== JSON.stringify(before[key])) throw new Error('本地设置已变化，请重新预览。');
  if(key==='importedSkills'){
    if(!next.importedSkills)throw new Error('备份中没有技能。');
    const existing=normalizeSkillLibrary(raw.importedSkills);
    const normalize=(s:string)=>s.normalize('NFKC').trim().toLowerCase();
    if(next.importedSkills.records.some(item=>BUILTIN_SKILLS.some(b=>b.id===item.id||normalize(b.name)===normalize(item.name))))
      throw new Error('技能与内置项冲突，请手动导入。');
    await storage.set({[key]:normalizeSkillLibrary({...next.importedSkills,revision:existing.revision+1})});
    return;
  }
  if (key === CONVERSATION_ORGANIZATION_KEY) {
    const existing = normalizeConversationOrganization(raw[key]);
    if (existing.revision >= Number.MAX_SAFE_INTEGER) throw new Error('历史版本已达上限。');
    await storage.set({[key]:{...existing,...next[key],revision:existing.revision + 1}});
  } else await storage.set({[key]:next[key]});
}

/** Lock directory first, then organization, in the same order as normal edits. */
export function restoreOrganizationPreferences(before: Snapshot, next: Snapshot,
  storage: Pick<typeof chrome.storage.local, 'get' | 'set'>,
  { withDirectory = withOrganizationDirectory, locks = globalThis.navigator?.locks }: {
    withDirectory?: typeof withOrganizationDirectory;
    locks?: Pick<LockManager, 'request'>;
  } = {},
) {
  return withDirectory((store, signal) => {
    const restore = async () => {
      signal.throwIfAborted();
      await restoreSection(CONVERSATION_ORGANIZATION_KEY, before, next, storage, signal);
      // The browser commit is durable even if the file mirror fails. Keep the
      // row retryable: restoreSection is idempotent for the same content.
      const failure = '浏览器中的历史分组已恢复，但文件夹同步未确认。请检查权限后重试。';
      try {
        signal.throwIfAborted();
        const saved = await storage.get(CONVERSATION_ORGANIZATION_KEY);
        signal.throwIfAborted();
        if (!saved?.[CONVERSATION_ORGANIZATION_KEY]) throw new Error(failure);
        const organization = normalizeConversationOrganization(saved[CONVERSATION_ORGANIZATION_KEY]);
        if (!await store.write(organization)) throw new Error(failure);
      } catch {
        throw new Error(failure);
      }
    };
    // Do not release the directory lock while an inner write can still finish.
    return locks?.request ? locks.request(ORGANIZATION_LOCK, {signal}, restore) : restore();
  });
}
