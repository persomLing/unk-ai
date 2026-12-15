import type { createSkillLibrary, SkillLibrarySnapshot, SkillRecord } from './skill-library.ts';
import type { SkillDocument, SkillStatus } from './skill-format.ts';
import type { LinkedManualInfo, LocalManualStore } from '../../core/local-manual-store.ts';
import { createLocalManualStore } from '../../core/local-manual-store.ts';
import { formatVersionBadge, isValidRelativeManualPath, renderManualMarkdown } from '../../core/manual-preview.ts';
import { awaitWithTimeout } from '../../../utils/abortable.ts';
import { parseSkillMarkdown, SKILL_LIMITS } from './skill-format.ts';

type FileInput = Pick<File, 'name' | 'size' | 'text'>;
type ViewSession = { epoch: number; controller: AbortController; signal: AbortSignal; contextKey: unknown };
type BundledManualResolver = (relativePath: string) => { localPath: string; load(): Promise<string> } | null;

type LibraryViewOptions = {
  root: HTMLDialogElement;
  store: ReturnType<typeof createSkillLibrary>;
  onApply(record: SkillRecord): void;
  getApplyBlockReason?: () => string;
  getContextKey?: () => unknown;
  onNotice?: (message: string, kind: string) => void;
  resolveBundledManual?: BundledManualResolver;
  manualStore?: Pick<LocalManualStore, 'supportsFilePicker' | 'getInfo' | 'linkViaPicker' | 'linkFromFile' | 'readContent' | 'unlink'>;
};

type SkillManualDisplay =
  | { kind: 'linked'; fileName: string; pathLabel: string }
  | { kind: 'bundled'; fileName: string; pathLabel: string; bundled: { localPath: string; load(): Promise<string> } }
  | { kind: 'declared'; fileName: string; pathLabel: string; declaredPath: string };

export function skillCompatibilityLabel(status: SkillStatus | unknown): string {
  return status === 'compatible' ? '未发现已知依赖' : status === 'unsupported' ? '当前无法运行' : '需要检查';
}

function compactStatusLabel(status: SkillStatus | unknown): string {
  return status === 'compatible' ? '可用' : status === 'unsupported' ? '无法运行' : '需检查';
}

function isAbortError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as { name?: string }).name === 'AbortError');
}

const manualKey = (id: string) => `skill:${id}`;

export async function readSkillFile(file: FileInput | null | undefined, { signal, timeoutMs = 5000 }: { signal?: AbortSignal; timeoutMs?: number } = {}) {
  if (!file || typeof file.text !== 'function' || typeof file.name !== 'string' || !/\.md$/i.test(file.name)) {
    throw new Error('请选择单个 Markdown 技能文件（.md）。');
  }
  if (!Number.isFinite(file.size) || file.size < 1 || file.size > SKILL_LIMITS.maxBytes) {
    throw new Error(`技能文件必须非空且不超过 ${Math.round(SKILL_LIMITS.maxBytes / 1024)} KiB。`);
  }
  signal?.throwIfAborted();
  const raw = await awaitWithTimeout(Promise.resolve().then(() => {
    signal?.throwIfAborted();
    return file.text();
  }), { signal, timeoutMs, message: '读取技能文件超时，请重新选择文件。' });
  signal?.throwIfAborted();
  // Recheck the actual UTF-8 payload; declared file.size is not a trust boundary.
  return parseSkillMarkdown(raw, { fileName: file.name });
}

/** The apply callback must synchronously copy the record into the current draft. */
export function createSkillLibraryView({
  root,
  store,
  onApply,
  getApplyBlockReason = () => '',
  getContextKey = () => '',
  onNotice = () => {},
  resolveBundledManual = () => null,
  manualStore = createLocalManualStore(),
}: LibraryViewOptions = {} as LibraryViewOptions) {
  if (!root || !store || typeof onApply !== 'function') throw new TypeError('技能库界面需要容器、存储和草稿回调。');
  const document = root.ownerDocument;
  const titleId = `${root.id || 'skills-dialog'}-title`;
  const applyReasonId = `${root.id || 'skills-dialog'}-apply-reason`;

  root.classList.add('skills-dialog');
  root.setAttribute('aria-labelledby', titleId);
  root.innerHTML = `
    <header class="skills-header">
      <div class="skills-heading"><h2 id="${titleId}">技能库</h2><span class="skills-count" hidden></span></div>
      <button type="button" class="skills-close" data-skill-action="close" aria-label="关闭技能库">×</button>
    </header>
    <div class="skills-content">
      <div class="skills-main">
        <div class="skills-empty" hidden>
          <span class="skills-empty-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 13h8M8 17h5"/></svg></span>
          <h3>添加一个技能</h3>
          <p>导入 SKILL.md，复用常用的工作方式。</p>
        </div>
        <div class="skills-toolbar">
          <button type="button" class="button" data-skill-action="import">导入 SKILL.md</button>
          <input type="file" class="skills-file-input" accept=".md,text/markdown" hidden aria-label="选择技能文件">
          <input type="file" class="skills-manual-file-input" accept=".md,.markdown,text/markdown" hidden aria-label="选择技能操作手册">
        </div>
        <p class="skills-feedback" role="status" aria-live="polite" hidden></p>
        <div class="skills-layout" hidden>
          <div class="skills-list" aria-label="已导入技能"></div>
          <section class="skills-detail" aria-label="技能详情" hidden>
            <h3 class="skills-name"></h3>
            <p class="skills-description"></p>
            <div class="skills-meta-chips" hidden></div>
            <div class="skills-manual-row">
              <div class="skills-manual-meta">
                <span class="skills-manual-label">操作手册</span>
                <span class="skills-manual-location"></span>
              </div>
              <div class="skills-manual-actions">
                <button type="button" class="skills-inline-btn skills-inline-btn-primary" data-skill-action="open-manual">打开预览</button>
                <button type="button" class="skills-inline-btn" data-skill-action="link-manual">关联本地手册</button>
                <button type="button" class="skills-inline-btn" data-skill-action="unlink-manual" hidden>解绑</button>
              </div>
            </div>
            <details class="skills-compatibility">
              <summary><span class="skills-status"></span><span class="skills-inspect-label">依赖检查</span></summary>
              <ul class="skills-issues"></ul>
              <p class="skills-check-note">仅检查已知依赖；技能不会新增工具或权限。</p>
            </details>
            <details class="skills-source">
              <summary>查看原文</summary>
              <p class="skills-source-name"></p>
              <pre></pre>
            </details>
            <footer class="skills-footer" hidden>
              <p id="${applyReasonId}" class="skills-apply-reason" role="status" hidden></p>
              <div class="skills-footer-actions">
                <button type="button" class="button skills-delete" data-skill-action="delete" disabled>删除技能</button>
                <button type="button" class="button button-primary" data-skill-action="apply" aria-describedby="${applyReasonId}" disabled>启用技能</button>
              </div>
              <div class="skills-delete-confirm" hidden>
                <p class="skills-delete-confirm-text"></p>
                <div class="skills-delete-confirm-actions">
                  <button type="button" class="button" data-skill-action="cancel-delete">取消</button>
                  <button type="button" class="button button-danger" data-skill-action="confirm-delete">确认删除</button>
                </div>
              </div>
            </footer>
          </section>
        </div>
      </div>
      <section class="manual-preview skills-manual-preview" aria-label="技能操作手册预览" hidden>
        <div class="manual-preview-bar">
          <div class="manual-preview-nav">
            <button type="button" class="manual-preview-back" data-skill-action="close-manual">返回</button>
            <h3 class="manual-preview-title"></h3>
            <span class="manual-preview-version" hidden></span>
          </div>
          <div class="manual-preview-actions">
            <button type="button" class="manual-preview-action" data-skill-action="link-manual">关联本地手册</button>
            <button type="button" class="manual-preview-action manual-preview-action-danger" data-skill-action="unlink-manual" hidden>解绑</button>
          </div>
        </div>
        <p class="manual-preview-path"></p>
        <p class="manual-preview-hint" hidden></p>
        <div class="manual-preview-body"></div>
      </section>
    </div>`;

  const node = <T extends HTMLElement = HTMLElement>(selector: string): T => root.querySelector<T>(selector)!;
  const mainPane = node('.skills-main');
  const list = node('.skills-list');
  const detail = node('.skills-detail');
  const feedback = node('.skills-feedback');
  const empty = node('.skills-empty');
  const layout = node('.skills-layout');
  const footer = node('.skills-footer');
  const footerActions = node('.skills-footer-actions');
  const deleteConfirmBox = node('.skills-delete-confirm');
  const deleteConfirmText = node('.skills-delete-confirm-text');
  const cancelDeleteButton = node<HTMLButtonElement>('[data-skill-action="cancel-delete"]');
  const confirmDeleteButton = node<HTMLButtonElement>('[data-skill-action="confirm-delete"]');
  const compatibilityDetails = node<HTMLDetailsElement>('.skills-compatibility');
  const sourceDetails = node<HTMLDetailsElement>('.skills-source');
  const fileInput = node<HTMLInputElement>('.skills-file-input');
  const manualFileInput = node<HTMLInputElement>('.skills-manual-file-input');
  const applyButton = node<HTMLButtonElement>('[data-skill-action="apply"]');
  const applyReason = node('.skills-apply-reason');
  const deleteButton = node<HTMLButtonElement>('[data-skill-action="delete"]');
  const importButton = node<HTMLButtonElement>('[data-skill-action="import"]');
  const manualLocation = node('.skills-manual-location');
  const linkManualDetailBtn = node<HTMLButtonElement>('.skills-manual-row [data-skill-action="link-manual"]');
  const unlinkManualDetailBtn = node<HTMLButtonElement>('.skills-manual-row [data-skill-action="unlink-manual"]');
  const openManualDetailBtn = node<HTMLButtonElement>('.skills-manual-row [data-skill-action="open-manual"]');
  const metaChips = node('.skills-meta-chips');
  const manualPreview = node('.skills-manual-preview');
  const manualTitle = node('.skills-manual-preview .manual-preview-title');
  const manualVersion = node('.skills-manual-preview .manual-preview-version');
  const manualPathEl = node('.skills-manual-preview .manual-preview-path');
  const manualHintEl = node('.skills-manual-preview .manual-preview-hint');
  const manualBodyEl = node('.skills-manual-preview .manual-preview-body');
  const manualPreviewLinkBtn = node<HTMLButtonElement>('.skills-manual-preview [data-skill-action="link-manual"]');
  const manualPreviewUnlinkBtn = node<HTMLButtonElement>('.skills-manual-preview [data-skill-action="unlink-manual"]');

  let disposed = false, epoch = 0, manualToken = 0;
  let session: ViewSession | null = null;
  let fileChoiceSession: ViewSession | null = null;
  let manualChoiceSession: { operation: ViewSession; skillId: string } | null = null;
  let snapshot: SkillLibrarySnapshot | null = null;
  let selectedId: string | null = null;
  let confirmDeleteId: string | null = null;
  let manualSkillId: string | null = null;
  let linkedManuals = new Map<string, LinkedManualInfo>();
  let busy = false;

  function selected() {
    return snapshot?.records.find(record => record.id === selectedId) || null;
  }

  function current(operation: ViewSession): boolean {
    return !disposed && root.open && session === operation && !operation.signal.aborted
      && operation.epoch === epoch && Object.is(operation.contextKey, getContextKey());
  }

  function assertCurrent(operation: ViewSession): void {
    if (!current(operation)) throw new DOMException('技能选择已取消或对话已切换。', 'AbortError');
  }

  function notice(message: string, kind = 'error'): void {
    feedback.textContent = message;
    feedback.hidden = !message;
    feedback.classList.toggle('is-error', kind === 'error');
    try { onNotice(message, kind); } catch { /* Notice observers do not own the draft. */ }
  }

  function resolveManualDisplay(record: SkillRecord, parsed: SkillDocument): SkillManualDisplay | null {
    const linked = linkedManuals.get(record.id);
    if (linked) {
      return {
        kind: 'linked',
        fileName: linked.fileName,
        pathLabel: `本地文件：${linked.fileName}`,
      };
    }
    const rawDeclared = typeof parsed.metadata.manual === 'string' ? parsed.metadata.manual.trim() : '';
    if (rawDeclared) {
      const bundled = resolveBundledManual(rawDeclared);
      if (bundled) {
        return {
          kind: 'bundled',
          fileName: bundled.localPath.split('/').at(-1) || rawDeclared,
          pathLabel: `本地位置：${bundled.localPath}`,
          bundled,
        };
      }
      if (isValidRelativeManualPath(rawDeclared)) {
        return {
          kind: 'declared',
          fileName: rawDeclared.split('/').at(-1) || rawDeclared,
          pathLabel: `声明路径：${rawDeclared}`,
          declaredPath: rawDeclared,
        };
      }
    }
    return null;
  }

  function setManualVisible(visible: boolean): void {
    mainPane.hidden = visible;
    manualPreview.hidden = !visible;
    if (!visible) manualSkillId = null;
    stateControls();
  }

  function closeManual(): void {
    manualToken += 1;
    setManualVisible(false);
  }

  function stateControls() {
    for (const row of list.querySelectorAll('button')) row.disabled = busy;
    const record = selected();
    const showingManual = !manualPreview.hidden;
    const compatibility = record && parseSkillMarkdown(record.raw, { fileName: record.sourceFileName }).compatibility;
    const compatible = compatibility?.status === 'compatible';
    const isBuiltin = Boolean(record?.builtin);
    if (!record || isBuiltin || record.id !== confirmDeleteId) confirmDeleteId = null;
    const confirming = Boolean(record && !isBuiltin && confirmDeleteId === record.id);
    const blocked = getApplyBlockReason() || '';
    const reason = record ? blocked || (!compatible && (compatibility!.issues[0]?.message || '请先核对这个技能的依赖。')) || '' : '';
    footer.hidden = showingManual || !record;
    footerActions.hidden = confirming;
    deleteConfirmBox.hidden = !confirming;
    deleteConfirmText.textContent = confirming && record
      ? `确定从技能库删除「${record.name}」吗？已发送对话中的技能快照会保留。`
      : '';
    importButton.disabled = busy;
    deleteButton.hidden = isBuiltin;
    deleteButton.disabled = busy || !record || isBuiltin;
    applyButton.disabled = busy || !compatible || Boolean(blocked);
    applyButton.textContent = compatible ? '启用技能' : '暂不可用';
    cancelDeleteButton.disabled = busy;
    confirmDeleteButton.disabled = busy;
    applyReason.textContent = reason;
    applyReason.hidden = !reason || confirming;
    openManualDetailBtn.disabled = busy;
    linkManualDetailBtn.disabled = busy;
    unlinkManualDetailBtn.disabled = busy;
    manualPreviewLinkBtn.disabled = busy;
    manualPreviewUnlinkBtn.disabled = busy;
    root.setAttribute('aria-busy', String(busy));
  }

  function renderDetail() {
    const record = selected();
    detail.hidden = !record;
    if (detail.dataset.skillId !== (record?.id || '')) {
      compatibilityDetails.open = false;
      sourceDetails.open = false;
      detail.dataset.skillId = record?.id || '';
    }
    if (!record) { stateControls(); return; }
    const parsed = parseSkillMarkdown(record.raw, { fileName: record.sourceFileName });
    node('.skills-name').textContent = parsed.name;
    node('.skills-description').textContent = parsed.description;
    node('.skills-description').hidden = !parsed.description;

    const chips: string[] = [];
    if (typeof parsed.metadata.author === 'string' && parsed.metadata.author.trim()) {
      chips.push(`作者：${parsed.metadata.author.trim()}`);
    }
    if (typeof parsed.metadata.category === 'string' && parsed.metadata.category.trim()) {
      chips.push(`分类：${parsed.metadata.category.trim()}`);
    }
    if (record.sourceFileName) chips.push(record.sourceFileName);
    metaChips.replaceChildren();
    for (const label of chips) {
      const chip = document.createElement('span');
      chip.className = 'skills-meta-chip';
      chip.textContent = label;
      metaChips.append(chip);
    }
    metaChips.hidden = !chips.length;

    const manualDisplay = resolveManualDisplay(record, parsed);
    if (manualDisplay) {
      manualLocation.textContent = manualDisplay.pathLabel;
      openManualDetailBtn.textContent = '打开预览';
      linkManualDetailBtn.textContent = manualDisplay.kind === 'linked' ? '更换手册' : '关联本地手册';
      unlinkManualDetailBtn.hidden = manualDisplay.kind !== 'linked';
    } else {
      manualLocation.textContent = '未额外绑定（可预览技能说明，或关联本地 .md）';
      openManualDetailBtn.textContent = '预览说明';
      linkManualDetailBtn.textContent = '关联本地手册';
      unlinkManualDetailBtn.hidden = true;
    }

    node('.skills-status').textContent = skillCompatibilityLabel(parsed.compatibility.status);
    node('.skills-status').dataset.status = parsed.compatibility.status;
    const issues = node('.skills-issues');
    issues.replaceChildren();
    for (const issue of parsed.compatibility.issues) {
      const item = document.createElement('li');
      item.textContent = issue.message + (issue.evidence ? `（${String(issue.evidence).slice(0, 180)}）` : '');
      issues.append(item);
    }
    issues.hidden = !parsed.compatibility.issues.length;
    node('.skills-source-name').textContent = record.builtin ? `${record.sourceFileName} · 系统内置（不可删除）` : record.sourceFileName;
    node('.skills-source pre').textContent = record.raw;
    stateControls();
  }

  function render(next: SkillLibrarySnapshot): void {
    snapshot = next;
    if (selectedId && !snapshot.records.some(record => record.id === selectedId)) selectedId = null;
    const hasRecords = snapshot.records.length > 0;
    root.classList.toggle('is-empty', !hasRecords);
    empty.hidden = hasRecords;
    layout.hidden = !hasRecords;
    importButton.classList.toggle('button-primary', !hasRecords);
    node('.skills-count').textContent = `${snapshot.records.length}`;
    node('.skills-count').hidden = !hasRecords;

    // Detach persistent detail pane before replacing cards so list.replaceChildren never orphans its child elements.
    detail.hidden = true;
    layout.append(detail);
    list.replaceChildren();

    for (const record of snapshot.records) {
      const parsed = parseSkillMarkdown(record.raw, { fileName: record.sourceFileName });
      const isExpanded = record.id === selectedId;
      const manualDisplay = resolveManualDisplay(record, parsed);

      const card = document.createElement('article');
      card.className = isExpanded ? 'skills-card is-expanded' : 'skills-card';

      const head = document.createElement('div');
      head.className = 'skills-card-head';

      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'skills-item';
      button.dataset.skillId = record.id;
      button.setAttribute('aria-pressed', String(isExpanded));
      button.setAttribute('aria-expanded', String(isExpanded));

      const topRow = document.createElement('div');
      topRow.className = 'skills-item-top';

      const titleGroup = document.createElement('div');
      titleGroup.className = 'skills-item-title';
      const nameEl = document.createElement('span');
      nameEl.className = 'skills-item-name';
      nameEl.textContent = record.name;
      titleGroup.append(nameEl);

      const verLabel = formatVersionBadge(parsed.metadata.version);
      if (verLabel) {
        const verEl = document.createElement('span');
        verEl.className = 'skills-item-version';
        verEl.textContent = verLabel;
        titleGroup.append(verEl);
      }

      const meta = document.createElement('span');
      meta.className = 'skills-item-meta';
      if (record.builtin) {
        const badge = document.createElement('span');
        badge.className = 'skills-item-builtin';
        badge.textContent = '内置';
        meta.append(badge);
      }
      const status = document.createElement('span');
      status.className = 'skills-item-status';
      status.textContent = compactStatusLabel(parsed.compatibility.status);
      status.dataset.status = parsed.compatibility.status;
      const chevron = document.createElement('span');
      chevron.className = 'skills-item-chevron';
      chevron.setAttribute('aria-hidden', 'true');
      chevron.textContent = '▾';
      meta.append(status, chevron);

      topRow.append(titleGroup, meta);

      const desc = document.createElement('p');
      desc.className = 'skills-item-desc';
      desc.textContent = parsed.description || '未填写技能简介';

      button.append(topRow, desc);
      head.append(button);

      if (manualDisplay) {
        const quick = document.createElement('div');
        quick.className = 'skills-card-quick';
        const pill = document.createElement('button');
        pill.type = 'button';
        pill.className = 'skills-manual-pill';
        pill.dataset.skillAction = 'open-manual';
        pill.dataset.skillManualId = record.id;
        pill.textContent = '操作手册';
        const fileEl = document.createElement('span');
        fileEl.className = 'skills-manual-file';
        fileEl.textContent = manualDisplay.fileName;
        quick.append(pill, fileEl);
        head.append(quick);
      }

      card.append(head);
      if (isExpanded) card.append(detail);
      list.append(card);
    }

    renderDetail();
  }

  async function syncManualLinks(records: readonly SkillRecord[], operation: ViewSession): Promise<void> {
    const map = new Map<string, LinkedManualInfo>();
    const entries = await Promise.all(records.map(async record => {
      const info = await manualStore.getInfo(manualKey(record.id)).catch(() => null);
      return [record.id, info] as const;
    }));
    assertCurrent(operation);
    for (const [id, info] of entries) {
      if (info) map.set(id, info);
    }
    linkedManuals = map;
  }

  async function openManual(operation: ViewSession, id: string): Promise<void> {
    const record = snapshot?.records.find(item => item.id === id);
    if (!record) return;
    const token = ++manualToken;
    const parsed = parseSkillMarkdown(record.raw, { fileName: record.sourceFileName });
    const manualDisplay = resolveManualDisplay(record, parsed);

    let pathLabel = '';
    let hintText = '';
    let content = '';
    let isLinked = false;

    const linked = await manualStore.readContent(manualKey(id), { requestPermission: true, signal: operation.signal });
    assertCurrent(operation);
    if (token !== manualToken) return;

    if (linked) {
      pathLabel = `本地文件：${linked.fileName}`;
      content = linked.content;
      isLinked = true;
    } else if (manualDisplay?.kind === 'bundled') {
      const loaded = await manualDisplay.bundled.load();
      assertCurrent(operation);
      if (token !== manualToken) return;
      pathLabel = manualDisplay.pathLabel;
      content = loaded;
    } else if (manualDisplay?.kind === 'declared') {
      pathLabel = `声明路径：${manualDisplay.declaredPath}`;
      hintText = `该技能声明了本地手册 ${manualDisplay.declaredPath}，点击右上角「关联本地手册」选择对应文件即可直接预览；当前先展示技能正文说明。`;
      content = parsed.body;
    } else {
      pathLabel = `本地来源：${record.sourceFileName}`;
      content = parsed.body;
    }

    manualSkillId = id;
    manualTitle.textContent = `${record.name} · 操作手册`;
    const ver = formatVersionBadge(parsed.metadata.version);
    manualVersion.textContent = ver;
    manualVersion.hidden = !ver;
    manualPathEl.textContent = pathLabel;
    manualHintEl.textContent = hintText;
    manualHintEl.hidden = !hintText;
    manualPreviewLinkBtn.textContent = isLinked ? '更换手册' : '关联本地手册';
    manualPreviewUnlinkBtn.hidden = !isLinked;
    renderManualMarkdown(manualBodyEl, content);
    setManualVisible(true);
  }

  function startLinkManual(operation: ViewSession, id: string): void {
    if (manualStore.supportsFilePicker()) {
      void run(operation, async () => {
        try {
          await manualStore.linkViaPicker(manualKey(id), operation.signal);
        } catch (error) {
          if (isAbortError(error)) return;
          throw error;
        }
        assertCurrent(operation);
        await syncManualLinks(snapshot?.records ?? [], operation);
        render(snapshot!);
        await openManual(operation, id);
      });
      return;
    }
    manualChoiceSession = { operation, skillId: id };
    manualFileInput.value = '';
    manualFileInput.click();
  }

  async function run(operation: ViewSession, action: () => Promise<void>): Promise<void> {
    if (!current(operation) || busy) return;
    busy = true;
    feedback.textContent = '';
    feedback.hidden = true;
    feedback.classList.remove('is-error');
    stateControls();
    try { await action(); }
    catch (error) {
      if (current(operation) && !isAbortError(error)) notice((error as Error).message || '技能库操作失败。');
    } finally {
      if (current(operation)) { busy = false; stateControls(); }
    }
  }

  async function refresh() {
    const operation = session;
    if (!operation) return;
    return run(operation, async () => {
      const next = await store.list({ signal: operation.signal });
      assertCurrent(operation);
      await syncManualLinks(next.records, operation);
      render(next);
    });
  }

  function invalidate() {
    epoch += 1;
    manualToken += 1;
    session?.controller.abort(new DOMException('技能库已关闭。', 'AbortError'));
    session = null;
    fileChoiceSession = null;
    manualChoiceSession = null;
    manualSkillId = null;
    confirmDeleteId = null;
    busy = false;
  }

  function close() {
    invalidate();
    if (root.open) root.close();
  }

  async function open({ recordId }: { recordId?: string } = {}): Promise<void> {
    if (disposed) return;
    invalidate();
    const controller = new AbortController();
    session = { epoch, controller, signal: controller.signal, contextKey: getContextKey() };
    selectedId = typeof recordId === 'string' ? recordId : null;
    confirmDeleteId = null;
    snapshot = null;
    linkedManuals = new Map();
    detail.hidden = true;
    layout.append(detail);
    list.replaceChildren();
    detail.dataset.skillId = '';
    compatibilityDetails.open = false;
    sourceDetails.open = false;
    empty.hidden = true;
    layout.hidden = true;
    footer.hidden = true;
    setManualVisible(false);
    root.classList.add('is-empty');
    importButton.classList.add('button-primary');
    feedback.textContent = '';
    feedback.hidden = true;
    node('.skills-count').textContent = '';
    node('.skills-count').hidden = true;
    if (!root.open) root.showModal();
    await refresh();
  }

  const click = (event: MouseEvent) => {
    const operation = session;
    if (!operation || !current(operation)) { if (root.open) close(); return; }
    const targetEl = event.target as Element;
    const actionEl = targetEl.closest<HTMLElement>('[data-skill-action]');
    const action = actionEl?.dataset.skillAction;
    if (action === 'close') { close(); return; }
    if (action === 'close-manual') { closeManual(); return; }
    if (busy) return;

    if (action === 'open-manual') {
      const targetId = actionEl?.dataset.skillManualId ?? selectedId;
      if (targetId) void run(operation, () => openManual(operation, targetId));
      return;
    }

    if (action === 'link-manual') {
      const targetId = actionEl?.dataset.skillManualId ?? manualSkillId ?? selectedId;
      if (targetId) startLinkManual(operation, targetId);
      return;
    }

    if (action === 'unlink-manual') {
      const targetId = actionEl?.dataset.skillManualId ?? manualSkillId ?? selectedId;
      if (!targetId) return;
      void run(operation, async () => {
        await manualStore.unlink(manualKey(targetId));
        assertCurrent(operation);
        await syncManualLinks(snapshot?.records ?? [], operation);
        render(snapshot!);
        if (!manualPreview.hidden) setManualVisible(false);
        notice('已解绑本地操作手册。', 'info');
      });
      return;
    }

    const id = !action ? targetEl.closest<HTMLElement>('[data-skill-id]')?.dataset.skillId : undefined;
    if (id) {
      selectedId = selectedId === id ? null : id;
      confirmDeleteId = null;
      render(snapshot!);
      return;
    }

    if (action === 'import') {
      confirmDeleteId = null;
      fileChoiceSession = operation;
      fileInput.value = '';
      fileInput.click();
      return;
    }

    const record = selected();
    if (!record) return;
    if (action === 'delete') {
      if (record.builtin) { notice('系统内置技能不可删除。', 'info'); return; }
      confirmDeleteId = record.id;
      stateControls();
      return;
    }
    if (action === 'cancel-delete') {
      confirmDeleteId = null;
      stateControls();
      return;
    }
    if (action === 'confirm-delete') {
      if (record.builtin) { notice('系统内置技能不可删除。', 'info'); return; }
      confirmDeleteId = null;
      void run(operation, async () => {
        const next = await store.remove(record.id, { signal: operation.signal });
        assertCurrent(operation);
        await manualStore.unlink(manualKey(record.id)).catch(() => {});
        assertCurrent(operation);
        selectedId = null;
        await syncManualLinks(next.records, operation);
        render(next);
        notice('已从技能库删除。', 'info');
      });
    }
    if (action === 'apply') {
      try {
        assertCurrent(operation);
        const blocked = getApplyBlockReason();
        if (blocked) { stateControls(); notice(blocked); return; }
        const parsed = parseSkillMarkdown(record.raw, { fileName: record.sourceFileName });
        if (parsed.compatibility.status !== 'compatible') { notice('这个技能有未满足或待核对的依赖，当前只能查看。'); return; }
        onApply(structuredClone(record));
        close();
      } catch (error) { if (current(operation)) notice((error as Error).message || '无法选择这个技能。'); }
    }
  };

  const change = () => {
    const operation = fileChoiceSession, file = fileInput.files?.[0];
    fileChoiceSession = null;
    fileInput.value = '';
    if (!operation || !file) return;
    void run(operation, async () => {
      const parsed = await readSkillFile(file, { signal: operation.signal });
      assertCurrent(operation);
      const record = await store.importMarkdown(parsed.raw, { fileName: file.name, signal: operation.signal });
      assertCurrent(operation);
      selectedId = record.id;
      const next = await store.list({ signal: operation.signal });
      assertCurrent(operation);
      await syncManualLinks(next.records, operation);
      render(next);
      notice('已导入。', 'info');
    });
  };

  const manualFileChange = () => {
    const choice = manualChoiceSession;
    const file = manualFileInput.files?.[0];
    manualChoiceSession = null;
    manualFileInput.value = '';
    if (!choice || !file || !current(choice.operation)) return;
    void run(choice.operation, async () => {
      await manualStore.linkFromFile(manualKey(choice.skillId), file, choice.operation.signal);
      assertCurrent(choice.operation);
      await syncManualLinks(snapshot?.records ?? [], choice.operation);
      render(snapshot!);
      await openManual(choice.operation, choice.skillId);
    });
  };

  const cancel = (event: Event) => {
    event.preventDefault();
    if (!manualPreview.hidden) {
      closeManual();
      return;
    }
    close();
  };
  // Native close events are queued. An old event must not cancel a reopened modal.
  const closed = () => { if (!root.open && session) invalidate(); };

  root.addEventListener('click', click);
  root.addEventListener('cancel', cancel);
  root.addEventListener('close', closed);
  fileInput.addEventListener('change', change);
  manualFileInput.addEventListener('change', manualFileChange);

  return Object.freeze({
    open,
    close,
    refresh,
    dispose() {
      if (disposed) return;
      close();
      disposed = true;
      root.removeEventListener('click', click);
      root.removeEventListener('cancel', cancel);
      root.removeEventListener('close', closed);
      fileInput.removeEventListener('change', change);
      manualFileInput.removeEventListener('change', manualFileChange);
    },
  });
}
