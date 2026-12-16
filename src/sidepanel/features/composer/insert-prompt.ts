import type { EditableDraft } from '../messages/pasted-text-draft.ts';

export function insertPrompt(draft: EditableDraft, cursor: number, text: string, slash: boolean, total: number) {
  const at = slash ? 0 : cursor;
  const end = slash ? draft.text.length : cursor;
  if (total + text.length - (end - at) > 200000) throw new Error('插入后超过输入长度上限。');
  return { text: draft.text.slice(0, at) + text + draft.text.slice(end), cursor: at + text.length,
    anchors: draft.anchors.map(item => ({...item, at: item.at <= at ? item.at : Math.max(0, item.at - end) + at + text.length })) };
}

