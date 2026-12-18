type DraftSourceInput = { scope?: string; topicId?: unknown; label?: unknown; version?: number };

import { BUILTIN_TOPIC_LABELS, isWelcomeTopicId, TOPIC_LIMITS } from './topic-preferences.ts';

/** Keep source intent separate from editable text and exclude executable fields. */
export function normalizeDraftSource(value: DraftSourceInput | null | undefined) {
  if (!value || typeof value !== 'object' || value.scope !== 'independent') return null;
  const { topicId } = value;
  if (typeof topicId !== 'string' || (!/^tpl-[a-z0-9-]{1,64}$/i.test(topicId) && !isWelcomeTopicId(topicId))) return null;
  const original = BUILTIN_TOPIC_LABELS[topicId];
  if (value.version === undefined && original) return { scope: 'independent' as const, topicId, label: original };
  const label = typeof value.label === 'string' ? value.label.trim().replace(/\s+/g, ' ') : '';
  if (value.version !== 1 || !label || label.length > (topicId.startsWith('tpl-') ? 40 : TOPIC_LIMITS.title)) return null;
  return original === label ? { scope: 'independent' as const, topicId, label } : { version: 1 as const, scope: 'independent' as const, topicId, label };
}

/** Validate an explicit independent insertion before changing the composer. */
export function requireIndependentDraftSource(source: {topicId: string; label: string}) {
  const normalized = normalizeDraftSource({ version: 1, scope: 'independent', ...source });
  if (!normalized) throw new Error('独立提问的名称或标识无效，请核对后再插入。');
  return normalized;
}
