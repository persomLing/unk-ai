export type ComposerMode = typeof COMPOSER_MODES[number];

export interface ComposerModeSnapshot {
  pluginName?: string;
  hasTabReferences?: boolean;
  pluginCompatibility?: { multiTabCompare?: boolean; skills?: boolean };
  skillName?: string;
  skillScope?: string;
  fundMode?: boolean;
  imageMode?: boolean;
  agentMode?: boolean;
  videoMode?: boolean;
}

export const COMPOSER_MODES = Object.freeze(['skill', 'fund', 'image', 'agent', 'video', 'plugin'] as const);

const TARGET_PHRASES = Object.freeze({
  plugin: '进入插件工作台',
  skill: '使用技能',
  fund: '开启基金研究模式',
  image: '进入生成图片模式',
  agent: '开启页面操作',
  video: '使用视频笔记',
  summary: '总结当前页',
});

/** Return the currently active exclusive composer mode, if any. */
export function activeExclusiveMode(snapshot: ComposerModeSnapshot | null = {}): ComposerMode | '' {
  const {
    skillName = '',
    skillScope = '',
    fundMode = false,
    imageMode = false,
    agentMode = false,
    videoMode = false,
  } = snapshot || {};
  if (skillScope || skillName) return 'skill';
  if (fundMode) return 'fund';
  if (imageMode) return 'image';
  if (agentMode) return 'agent';
  if (videoMode) return 'video';
  if (snapshot?.pluginName) return 'plugin';
  return '';
}

function activeSkillPrefix(skillName: string, skillScope: string): string {
  const label = skillName ? `「${skillName}」` : '';
  return skillScope === 'conversation'
    ? `当前已开启常驻技能${label}，请先关闭技能后再`
    : `当前已添加技能${label}，请先移除技能后再`;
}

/**
 * Return a non-empty user-facing reason when entering `target` conflicts with
 * an active composer mode, or `''` when entering `target` is allowed.
 */
export function modeConflictReason(target: string | null | undefined, snapshot: ComposerModeSnapshot | null = {},
  targetPluginCompatibility?: ComposerModeSnapshot['pluginCompatibility']): string {
  if (!target) return '';
  const {
    skillName = '',
    skillScope = '',
    fundMode = false,
    imageMode = false,
    agentMode = false,
    videoMode = false,
  } = snapshot || {};

  if (target === 'plugin' && snapshot?.hasTabReferences && targetPluginCompatibility?.multiTabCompare !== true) {
    return '该工作台未启用多标签引用，请先移除草稿中的标签页资料。';
  }
  if (target === 'compare') {
    if (snapshot?.pluginName && snapshot.pluginCompatibility?.multiTabCompare !== true) {
      return `当前处于「${snapshot.pluginName}」，该工作台未启用多标签引用。`;
    }
    if (imageMode) return '当前处于生成图片模式，仅支持提示词和参考图，请先退出生图模式后再引用标签页。';
    if (agentMode) return '当前处于页面操作模式，仅作用于当前页，请先关闭页面操作后再引用标签页。';
    if (videoMode) return '当前处于视频笔记模式，请先取消视频笔记后再引用标签页。';
    return '';
  }

  const targetPhrase = TARGET_PHRASES[target as keyof typeof TARGET_PHRASES];
  if (!targetPhrase) return '';
  if (snapshot?.pluginName && target !== 'plugin' && target !== 'summary'
    && !(target === 'skill' && snapshot.pluginCompatibility?.skills === true)) {
    return `当前处于「${snapshot.pluginName}」，请先退出工作台后再${targetPhrase}。`;
  }

  const hasSkill = Boolean(skillScope || skillName);
  if (target !== 'skill' && target !== 'summary' && hasSkill
    && !(target === 'plugin' && targetPluginCompatibility?.skills === true)) {
    return `${activeSkillPrefix(skillName, skillScope)}${targetPhrase}。`;
  }
  if (target !== 'fund' && fundMode) {
    return `当前处于基金研究模式，请先退出基金模式后再${targetPhrase}。`;
  }
  if (target !== 'image' && imageMode) {
    return `当前处于生成图片模式，请先退出生图模式后再${targetPhrase}。`;
  }
  if (target !== 'agent' && agentMode) {
    return `当前处于页面操作模式，请先关闭页面操作后再${targetPhrase}。`;
  }
  if (target !== 'video' && videoMode) {
    return `当前处于视频笔记模式，请先取消视频笔记后再${targetPhrase}。`;
  }
  return '';
}
