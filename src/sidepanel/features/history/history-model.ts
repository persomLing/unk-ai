import type { ConversationOrganization } from '../../../utils/conversation-organization.ts';
import type { Conversation } from '../../../types/domain.ts';

export type HistoryView = ConversationOrganization['preferences']['view'];
export interface HistoryEntry extends Pick<Conversation, 'id' | 'title' | 'updatedAt' | 'syncStatus'> {
  pageUrl?: string;
  pageTitle?: string;
  messageCount?: number;
}
export type ProjectedHistoryEntry<T extends HistoryEntry = HistoryEntry> = T & { title: string; group: string };
type OrganizationProjection = Pick<ConversationOrganization, 'groups' | 'assignments' | 'titles' | 'pinned'>;
interface ProjectionOptions { query?: string; view?: HistoryView; collapsed?: Iterable<string> }

/** Organizing history changes its navigation only, never the message snapshots. */
export function projectHistory<T extends HistoryEntry>(entries: readonly T[], organization: OrganizationProjection | null | undefined, { query = '', view = 'groups', collapsed = [] }: ProjectionOptions = {}) {
  const groups = [...(organization?.groups || []), { id: 'none', name: '未分组' }];
  const known = new Set(groups.map(group => group.id));
  const folded = new Set(collapsed);
  const needle = query.trim().toLocaleLowerCase();
  const ranks = new Map(organization?.pinned?.map((id, index) => [id, index]));
  const all = entries.map(entry => {
    const assigned = organization?.assignments?.[entry.id];
    return { ...entry, title: organization?.titles?.[entry.id] || entry.title || '未命名会话',
      group: known.has(assigned!) ? assigned! : 'none' };
  });
  if (ranks.size) all.sort((a, b) => (ranks.get(a.id) ?? ranks.size) - (ranks.get(b.id) ?? ranks.size));
  const filtered = all.filter(entry => !needle || [entry.title, entry.pageTitle, entry.pageUrl]
    .some(value => String(value || '').toLocaleLowerCase().includes(needle)));
  const visible = filtered.filter(entry => view === 'all' || needle || !folded.has(entry.group));
  return { all, filtered, visible, groups, searching: Boolean(needle) };
}

export function historySelection(projected: Pick<ReturnType<typeof projectHistory>, 'all' | 'visible'>, selected: Iterable<string>) {
  const existing = new Set(projected.all.map(entry => entry.id));
  const visible = new Set(projected.visible.map(entry => entry.id));
  const ids = [...new Set(selected)].filter(id => existing.has(id));
  return { ids, hidden: ids.filter(id => !visible.has(id)).length,
    allVisible: visible.size > 0 && [...visible].every(id => ids.includes(id)) };
}

export function toggleHistorySelection(selected: Iterable<string>, ids: readonly string[]): Set<string> {
  const next = new Set(selected);
  const remove = ids.length > 0 && ids.every(id => next.has(id));
  ids.forEach(id => remove ? next.delete(id) : next.add(id));
  return next;
}
