import type { Attachment, Conversation } from '../../../types/domain.ts';
import type { SkillAttachmentInput } from './skill-context.ts';

type SkillSnapshot = NonNullable<Conversation['activeSkill']>;
type SnapshotInput = SkillAttachmentInput & { version?: number };

import { escapeHtml } from '../../core/dom.js';
import { icon } from '../../icons.js';
import { isBuiltinSkillId } from './builtin-skills.js';
import { createSkillAttachment } from './skill-context.js';
import { parseSkillMarkdown } from './skill-format.js';

export const CONVERSATION_SKILL_VERSION = 1;

/** Validate and build an immutable V1 skill snapshot persisted on a conversation. */
export function createConversationSkillSnapshot(record: SkillAttachmentInput | null | undefined): SkillSnapshot {
  const attachment = createSkillAttachment(record);
  const parsed = parseSkillMarkdown(attachment.skill.raw, {
    fileName: attachment.skill.sourceFileName || 'SKILL.md',
  });
  return {
    version: CONVERSATION_SKILL_VERSION,
    id: attachment.skill.id,
    name: parsed.name,
    description: parsed.description || '',
    raw: parsed.raw,
    sourceFileName: parsed.sourceFileName,
    importedAt: attachment.skill.importedAt || '',
    ...(record?.builtin || isBuiltinSkillId(attachment.skill.id) ? { builtin: true } : {}),
  };
}

/** Normalize persisted `conversation.activeSkill`; returns null for missing or invalid legacy entries. */
export function normalizeConversationSkill(raw: SnapshotInput | null | undefined): SkillSnapshot | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (raw.version !== CONVERSATION_SKILL_VERSION) return null;
  try {
    return createConversationSkillSnapshot(raw);
  } catch {
    return null;
  }
}

/** Convert a conversation-persistent skill snapshot into a per-turn attachment snapshot. */
export function conversationSkillToAttachment(snapshot: SnapshotInput | null | undefined) {
  const normalized = normalizeConversationSkill(snapshot);
  if (!normalized) return null;
  return createSkillAttachment(normalized);
}

/** Merge conversation-persistent skill into per-turn attachments unless overridden or disabled. */
export function effectiveTurnAttachments(
  attachments: Attachment[] | null = [],
  conversationSkill: SnapshotInput | null = null,
  { allowConversationSkill = true } = {},
) {
  const list = Array.isArray(attachments) ? attachments : [];
  if (list.some(item => item?.type === 'skill')) return list;
  if (!allowConversationSkill || !conversationSkill) return list;
  const attachment = conversationSkillToAttachment(conversationSkill);
  return attachment ? [...list, attachment] : list;
}

/**
 * Render the unmistakable warm-amber alert bar at the top of the composer when a
 * skill is pinned for the whole conversation. Single-turn skills stay in `#attachment-list`.
 */
export function renderComposerSkillBar({ root, activeSkill, mode = '', pausedReason = '' }: { root?: HTMLElement | null; activeSkill?: SkillSnapshot | null; mode?: string; pausedReason?: string } = {}): void {
  if (!root) return;
  if (!activeSkill || mode !== 'conversation') {
    root.hidden = true;
    root.innerHTML = '';
    delete root.dataset.skillMode;
    return;
  }
  const effectiveMode = pausedReason ? 'paused' : 'conversation';
  const builtin = Boolean(activeSkill.builtin || isBuiltinSkillId(activeSkill.id));
  const statusPill = pausedReason
    ? `<span class="composer-skill-alert-pill is-paused">${escapeHtml(pausedReason)}</span>`
    : '<span class="composer-skill-alert-pill"><span class="composer-skill-pulse" aria-hidden="true"></span>常驻生效</span>';
  const builtinBadge = builtin ? '<span class="composer-skill-builtin">内置</span>' : '';
  const hint = pausedReason ? '切回普通提问后自动恢复' : '本对话每轮自动附带';

  root.hidden = false;
  root.dataset.skillMode = effectiveMode;
  root.innerHTML = `
    ${statusPill}
    <button type="button" class="composer-skill-info" data-skill-bar-action="inspect" title="查看或更换技能">
      <span class="composer-skill-title">
        <strong>${escapeHtml(activeSkill.name)}</strong>
        ${builtinBadge}
        <span class="composer-skill-hint">${hint}</span>
      </span>
    </button>
    <div class="composer-skill-controls">
      <button type="button" class="composer-skill-scope" data-skill-bar-action="toggle-scope" title="切换为仅用于本次提问">
        改仅本轮
      </button>
      <button type="button" class="composer-skill-clear" data-skill-bar-action="clear" aria-label="退出常驻技能" title="退出常驻技能">
        ${icon('close')}
      </button>
    </div>
  `;
}
