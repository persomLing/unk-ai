interface PageReadingInput {
  url?: string;
  title?: unknown;
  query?: unknown;
  text?: unknown;
  capturedAt?: unknown;
  truncated?: boolean;
}

interface PageReadingSource {
  url: string;
  title: string;
  capturedAt: string;
  truncated: boolean;
}

interface PageReading extends PageReadingSource {
  query: string;
  text: string;
}

interface ScrollPosition {
  top?: number;
  left?: number;
  directions?: string[];
}

interface EvidenceElement {
  href?: string;
  name?: string;
  text?: string;
  tag?: string;
  frameId?: number;
  navigation?: { kind?: string };
  id?: string;
  stableKey?: string;
  scroll?: ScrollPosition;
  role?: string;
  disabled?: boolean;
  state?: unknown;
  select?: { selected?: { value?: string; text?: string }[] };
  fileInput?: { selectedFileCount?: number };
  layout?: { region?: string };
}

interface Observation {
  summary?: string;
  elements: EvidenceElement[];
  alerts?: string[];
  documentId?: string;
  scroll?: ScrollPosition;
  scrollY?: number;
  pageHeight?: number;
  url?: string;
  title?: string;
  content?: unknown;
}

export interface ObservationDiff {
  unchanged?: boolean;
  added?: { id: string; role: string; name: string; region?: string }[];
  removed?: string[];
  changed?: { id: string; name: string; changes: string[] }[];
  newAlerts?: string[];
  scrollY?: { from: number; to: number };
}

interface ObservationAction {
  action?: string;
  args?: { elementId?: string; direction?: string };
  effect?: { targetKey?: string; status?: string };
}

const MAX_EVIDENCE = 20000;

function clean(value: unknown, max = 8000) {
  return String(value || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, max);
}

/**
 * Combine the extractor's page text with the most recent visible conversation
 * turns. This is important for chat UIs where the answer lives inside a
 * message component that the generic article extractor may not select.
 */
export function combinePageEvidence<T extends { text?: unknown; truncated?: boolean }>(page: T | Record<string, never> = {}, recentMessages: unknown[] = []) {
  const rawBase = clean(page?.text, Number.MAX_SAFE_INTEGER);
  const recent = [...new Set((Array.isArray(recentMessages) ? recentMessages : [])
    .map((value) => clean(value, 12000))
    .filter(Boolean))].slice(0, 2);
  const recentText = recent.join('\n\n--- 最近消息 ---\n\n');
  const includedRecent = recentText.slice(0, 12000);
  const tail = includedRecent ? `\n\n<latest_conversation>\n${includedRecent}\n</latest_conversation>` : '';
  const base = rawBase.slice(0, MAX_EVIDENCE - tail.length);
  const text = `${base}${tail}`.trim();
  return {
    ...page,
    text: text.slice(0, MAX_EVIDENCE),
    truncated: page?.truncated === true
      || rawBase.length > base.length
      || recentText.length > includedRecent.length,
  };
}

/** Keep recent page bodies separate from short action logs and cap their total cost. */
export function boundedPageReadings(values: readonly PageReadingInput[] = []): PageReading[] {
  const output = [];
  const seen = new Set();
  let remaining = 18000;
  for (const value of [...values].reverse()) {
    let url;
    try { url = new URL(value?.url!); } catch { continue; }
    if (!['http:', 'https:'].includes(url.protocol)) continue;
    const query = clean(value?.query, 200);
    const key = `${url.href}\n${query}`;
    if (seen.has(key)) continue;
    const raw = clean(value?.text, Number.MAX_SAFE_INTEGER);
    if (!raw || remaining <= 0) continue;
    const text = raw.slice(0, Math.min(10000, remaining));
    output.unshift({
      url: url.href, title: clean(value?.title, 300), query, text,
      capturedAt: clean(value?.capturedAt, 80),
      truncated: value?.truncated === true || text.length < raw.length,
    });
    seen.add(key);
    remaining -= text.length;
    if (output.length === 3) break;
  }
  return output;
}

export function agentResultWithSources(summary: unknown, readings: readonly PageReadingInput[] = []): string {
  let result = String(summary || '').trim();
  const used = new Set();
  const sources = [];
  for (const reading of boundedPageReadings(readings)) {
    if (used.has(reading.url) || result.includes(reading.url)) continue;
    used.add(reading.url);
    const title = clean(reading.title || reading.url, 100).replace(/[\\[\]]/g, '\\$&');
    const url = reading.url.replace(/</g, '%3C').replace(/>/g, '%3E');
    const link = `- [${title}](<${url}>)`;
    if (result.length + sources.join('\n').length + link.length + 10 <= 6000) sources.push(link);
  }
  return sources.length ? `${result}\n\n读取来源：\n${sources.join('\n')}` : result;
}

export function agentReadingSources(readings: readonly PageReadingInput[] = []): PageReadingSource[] {
  const sources = new Map<string, PageReadingSource>();
  for (const reading of boundedPageReadings(readings)) {
    sources.set(reading.url, { url: reading.url, title: reading.title, capturedAt: reading.capturedAt, truncated: reading.truncated });
  }
  return [...sources.values()];
}

function chapterNumber(value: unknown): number | null {
  const match = String(value || '').match(/第\s*([\d一二三四五六七八九十百零〇两]+)\s*章|\bchapter\s+(\d+)\b/i);
  if (!match) return null;
  const raw = match[1] || match[2]!;
  if (/^\d+$/.test(raw)) return Number(raw);
  const digits: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  let number = 0, digit = 0;
  for (const char of raw) {
    if (char === '十' || char === '百') { number += (digit || 1) * (char === '十' ? 10 : 100); digit = 0; }
    else digit = digits[char] || 0;
  }
  return number + digit;
}

function readingDocumentUrl(value: string | undefined): string {
  try {
    const url = new URL(value!);
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    if (/^#!?\//.test(url.hash)) {
      const [route, query = ''] = url.hash.replace(/^#!/, '#').split('?');
      const params = new URLSearchParams(query);
      params.delete('id');
      url.hash = route + (params.size ? '?' + params : '');
    } else url.hash = '';
    return url.href;
  } catch { return ''; }
}

function headingChapterNumber(value: unknown): number | null {
  const heading = String(value || '').replace(/^\s*#+\s*/, '');
  const match = heading.match(/(?:^|[|·—:：\-（(])\s*(第\s*[\d一二三四五六七八九十百零〇两]+\s*章|chapter\s+\d+)/i);
  return match ? chapterNumber(match[1]) : null;
}

/** A narrow evidence gate for explicit chapter-reading goals, not a general answer judge. */
export function assessChapterCompletion(goal: unknown, elements: EvidenceElement[] = [], pageReadings: readonly PageReadingInput[] = []) {
  const question = String(goal || '');
  if (!/总结|概括|摘要|阅读|读一下|解释|介绍|summari[sz]e|\bread\b/i.test(question)) return { ok: true };
  const number = chapterNumber(question);
  const locating = /找|定位|查找|find|locate/i.test(question) && /章节|章|chapter/i.test(question);
  if (number === null && !locating) return { ok: true };
  const terms = (question.match(/[a-z][a-z0-9+.-]{1,30}/gi) || [])
    .filter(term => !/^(?:find|locate|chapter|read|summari[sz]e|the|and)$/i.test(term));
  const candidates = (Array.isArray(elements) ? elements : []).filter(element => {
    if (!readingDocumentUrl(element.href) || element.navigation?.kind === 'section') return false;
    const title = String(element.name || element.text || '');
    if (number !== null) return chapterNumber(title) === number;
    return terms.length > 0 && /第.+章|chapter/i.test(title)
      && terms.every(term => (title.toLowerCase().match(/[a-z][a-z0-9+.-]*/g) || [] as string[]).includes(term.toLowerCase()));
  });
  const distinct = [...new Map(candidates.map(element => [readingDocumentUrl(element.href), element])).values()];
  const readings = boundedPageReadings(pageReadings);
  if (distinct.length === 1) {
    const candidate = distinct[0]!;
    const target = { title: String(candidate.name || candidate.text || ''), url: candidate.href };
    const targetNumber = chapterNumber(target.title);
    const targetHeading = target.title.replace(/第\s*[\d一二三四五六七八九十百零〇两]+\s*章|chapter\s+\d+/i, '').replace(/[\s:：.、-]+/g, '').toLowerCase();
    const matchesHeading = (reading: PageReading) => {
      const firstLine = String(reading.text || '').split('\n').find(line => line.trim()) || '';
      const titles = [String(reading.title || ''), firstLine.replace(/^#+\s*/, '')];
      return targetNumber === null || titles.some(title => headingChapterNumber(title) === targetNumber
        || (targetHeading.length >= 4 && title.replace(/[\s:：.、-]+/g, '').toLowerCase().includes(targetHeading)));
    };
    if (readings.some(reading => readingDocumentUrl(reading.url) === readingDocumentUrl(target.url) && matchesHeading(reading))) return { ok: true, target };
    return { ok: false, target, reason: `目标章节是「${target.title}」（${target.url}），尚未读取该文档正文。当前页同名概述不能替代它，请定位并 read_page 后再总结。` };
  }
  if (number !== null && !readings.some(reading => headingChapterNumber(reading.title) === number
    || headingChapterNumber(String(reading.text || '').split('\n').find(line => line.trim()) || '') === number)) {
    return { ok: false, reason: `尚未读到标题明确为第 ${number} 章的正文，不能把当前页概述当作该章完成总结。请查找章节链接或滚动对应目录，读取后再回答。` };
  }
  return { ok: true };
}

/** This compares visible observations, never claims that a business operation succeeded. */
export function observationFeedback(before: Observation | null | undefined, after: Observation | null | undefined, { action, args = {}, effect }: ObservationAction = {}): { changed: boolean | null; message: string } {
  if (!before || !after || typeof before.summary !== 'string' || typeof after.summary !== 'string'
    || !Array.isArray(before.elements) || !Array.isArray(after.elements)) {
    return { changed: null, message: '缺少可比较的页面观察，尚未确认动作结果。' };
  }
  const target = before.elements.find(element => element.id === args.elementId
    || (effect?.targetKey && element.stableKey === effect.targetKey));
  const nextTarget = target && after.elements.find(element => target.stableKey
    ? element.stableKey === target.stableKey : element.id === target.id);
  if (action === 'scroll_page') {
    const from = args.elementId ? target?.scroll : before.scroll || { top: before.scrollY, left: 0 };
    const to = args.elementId ? nextTarget?.scroll : after.scroll || { top: after.scrollY, left: 0 };
    if (!from || !to) return { changed: null, message: '缺少目标滚动容器的新观察，尚未确认位移；请重新观察后选择容器。' };
    const changed = from.top !== to.top || from.left !== to.left;
    const name = target?.name || '页面';
    const boundary = !changed && (effect?.status === 'at_boundary'
      || (Array.isArray(to.directions) && !to.directions.includes(args.direction!)));
    return { changed, message: changed
      ? `目标「${name}」滚动位置有变化（${from.left}, ${from.top} → ${to.left}, ${to.top}）；仍需核对目标章节和正文。`
      : boundary ? `目标「${name}」已到滚动边界，没有移动；请换方向、目标容器或根据章节链接读取。`
        : `目标「${name}」未观察到滚动位移；页面其他变化不能确认这次滚动有效。请核对容器，避免重复同一动作。` };
  }
  const semantic = (element: EvidenceElement) => ({ key: element.stableKey || element.href || element.name,
    name: element.name, href: element.href, role: element.role, disabled: element.disabled, state: element.state });
  const signature = (page: Observation) => {
    // With explicit content/region data, unrelated toolbar clocks and page
    // ornaments cannot make an ineffective chapter click look successful.
    if (action && (before.content || after.content)) {
      const region = target?.layout?.region;
      return JSON.stringify({ url: page.url, title: page.title, content: page.content,
        target: page.elements.filter(element => target?.stableKey && element.stableKey === target.stableKey).map(semantic),
        navigation: page.elements.filter(element => element.layout?.region === 'navigation'
          && (!region || region === 'navigation')).map(semantic) });
    }
    return JSON.stringify({ url: page.url, summary: page.summary, scrollY: page.scrollY, pageHeight: page.pageHeight,
      scroll: page.scroll, content: page.content,
      elements: page.elements.map(({ id, layout, ...element }) => element) });
  };
  const changed = signature(before) !== signature(after);
  return {
    changed,
    message: changed
      ? '动作后已取得新的页面观察，观察内容有变化；业务结果仍需依据页面证据确认。'
      : '动作后观察与之前一致，尚未确认可见变化。请读取正文或换一种方法，避免重复提交同一动作。',
  };
}

function diffKey(element: EvidenceElement): string {
  if (element.stableKey) return element.stableKey;
  return `${element.frameId ?? 0}|${element.role || ''}|${element.tag || ''}|${clean(element.name || element.text, 80)}`;
}

function diffStateFingerprint(element: EvidenceElement): string {
  return JSON.stringify({
    name: clean(element.name || element.text, 120),
    disabled: Boolean(element.disabled),
    state: element.state || null,
    selected: element.select?.selected?.map(item => item.text || item.value || '') || null,
    files: element.fileInput?.selectedFileCount ?? null,
  });
}

/**
 * Bounded structural delta between two observations of the same document.
 * Untrusted page feedback to help the decision model notice menus, toasts and state toggles.
 */
export function computeObservationDiff(before: Observation | null | undefined, after: Observation | null | undefined): ObservationDiff | null {
  if (!before || !after || !Array.isArray(before.elements) || !Array.isArray(after.elements)) return null;
  if (!before.url || before.url !== after.url) return null;
  if (before.documentId && after.documentId && before.documentId !== after.documentId) return null;

  const beforeMap = new Map<string, EvidenceElement>();
  for (const element of before.elements) beforeMap.set(diffKey(element), element);
  const afterMap = new Map<string, EvidenceElement>();
  for (const element of after.elements) afterMap.set(diffKey(element), element);

  const added: NonNullable<ObservationDiff['added']> = [];
  const changed: NonNullable<ObservationDiff['changed']> = [];
  for (const [key, element] of afterMap) {
    const prior = beforeMap.get(key);
    if (!prior) {
      if (added.length < 12) {
        const entry: NonNullable<ObservationDiff['added']>[number] = {
          id: String(element.id || ''),
          role: clean(element.role || element.tag, 30),
          name: clean(element.name || element.text, 100),
        };
        if (element.layout?.region) entry.region = clean(element.layout.region, 30);
        added.push(entry);
      }
      continue;
    }
    if (changed.length < 10 && diffStateFingerprint(prior) !== diffStateFingerprint(element)) {
      const changes: string[] = [];
      if (Boolean(prior.disabled) !== Boolean(element.disabled)) {
        changes.push(`disabled:${Boolean(prior.disabled)}->${Boolean(element.disabled)}`);
      }
      if (JSON.stringify(prior.state || null) !== JSON.stringify(element.state || null)) {
        changes.push(`state:${JSON.stringify(element.state || {})}`);
      }
      const prevSel = JSON.stringify(prior.select?.selected || null);
      const nextSel = JSON.stringify(element.select?.selected || null);
      if (prevSel !== nextSel) {
        changes.push(`selected:${(element.select?.selected || []).map(item => item.text || item.value).join(',')}`);
      }
      if ((prior.fileInput?.selectedFileCount ?? null) !== (element.fileInput?.selectedFileCount ?? null)) {
        changes.push(`files:${element.fileInput?.selectedFileCount ?? 0}`);
      }
      const prevName = clean(prior.name || prior.text, 80);
      const nextName = clean(element.name || element.text, 80);
      if (prevName !== nextName) changes.push(`name:${nextName}`);
      if (changes.length) {
        changed.push({ id: String(element.id || ''), name: nextName || prevName, changes: changes.slice(0, 4) });
      }
    }
  }

  const removed: string[] = [];
  for (const [key, prior] of beforeMap) {
    if (!afterMap.has(key) && removed.length < 10) {
      const label = `${clean(prior.role || prior.tag, 24)} ${clean(prior.name || prior.text, 80)}`.trim();
      if (label) removed.push(label);
    }
  }

  const beforeAlerts = new Set((Array.isArray(before.alerts) ? before.alerts : []).map(item => clean(item, 200)));
  const newAlerts = (Array.isArray(after.alerts) ? after.alerts : [])
    .map(item => clean(item, 200))
    .filter(item => item && !beforeAlerts.has(item))
    .slice(0, 6);

  const beforeScrollY = Number(before.scrollY) || 0;
  const afterScrollY = Number(after.scrollY) || 0;
  const scrollChanged = beforeScrollY !== afterScrollY ? { from: beforeScrollY, to: afterScrollY } : undefined;

  if (!added.length && !removed.length && !changed.length && !newAlerts.length && !scrollChanged) {
    return { unchanged: true };
  }
  return {
    ...(added.length ? { added } : {}),
    ...(removed.length ? { removed } : {}),
    ...(changed.length ? { changed } : {}),
    ...(newAlerts.length ? { newAlerts } : {}),
    ...(scrollChanged ? { scrollY: scrollChanged } : {}),
  };
}
