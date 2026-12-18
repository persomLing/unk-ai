const LEGACY_TAB_REF_NAME_RE = /^(?:多页对比-\d+个标签页|引用标签页(?:-.+)?)\.md$/;
const LEGACY_TAB_REF_HEADER_RE = /^# (?:多标签页(?:联合|引用)资料（共 \d+ 页）|引用标签页资料)\r?\n> 以下内容为(?:从所选浏览器标签页提取|本次提问(?:单次)?引用)的外部(?:网页|浏览器标签页)正文/;

export function isTurnScopedTabReference(attachment: { type: string; name?: string; text?: string; ephemeralScope?: string } | null | undefined): boolean {
  if (attachment?.type !== 'document') return false;
  if (attachment.ephemeralScope === 'turn-tab-reference') return true;
  const name = String(attachment.name || '').trim();
  const text = String(attachment.text || '').trimStart();
  return LEGACY_TAB_REF_NAME_RE.test(name) && LEGACY_TAB_REF_HEADER_RE.test(text);
}
