import { PLUGIN_PERMISSIONS } from '../../../types/plugin-sdk.ts';
import type { PluginManifest } from '../../../types/plugin-sdk.ts';
import { createLocalManualStore } from '../../core/local-manual-store.ts';
import type { LocalManualStore } from '../../core/local-manual-store.ts';
import { formatVersionBadge, renderManualMarkdown } from '../../core/manual-preview.ts';
import type { PluginEntry } from './plugin-discovery.ts';
import { loadPluginManualContent, pluginManualKey } from './plugin-manual.ts';
import type { ManagedPluginOrigin, ManagedPluginRecord, PendingPluginInstall } from './plugin-management-service.ts';
import {
  applyPluginRemovalAction,
  deleteManagedPlugin,
  formatPluginStorageText,
  installedCompiledPluginNotice,
  installedPluginNotice,
  loadPluginCatalog,
  parseAndCheckPluginZip,
  pendingInstallPrompt,
  pendingRuntimeInstallPrompt,
  pluginStatusLabel,
} from './plugin-management-service.ts';
import type { InstalledVersionSnapshot, PluginInstallProgress } from './plugin-discover-view.ts';
import { createPluginDiscoverView } from './plugin-discover-view.ts';
import { registryCompatibilityMatches } from './plugin-registry.ts';
import type { ParsedPluginPackage } from './plugin-package.ts';
import { parsePluginZip } from './plugin-package.ts';
import { ensurePluginSourceWrite, installPluginZip, isAbortError } from './plugin-package-installer.ts';
import type { PluginRegistryClient, RegistryPluginEntry } from './plugin-registry.ts';
import type { PluginRuntimeDirectory, RuntimeDirectoryInfo } from './plugin-runtime-directory.ts';
import type { PluginSourceDirectory, SourceDirectoryInfo } from './plugin-source-directory.ts';
import type { PluginStore } from './plugin-store.ts';
import { isRestorableRemoved } from './plugin-store.ts';
import type { RemovedPlugin } from './plugin-removal.ts';
import { createRemovalList, removalPrompt } from './plugin-removal.ts';
import { createPluginUpdateGuide } from './plugin-update-guide.ts';

interface ViewSession {
  epoch: number;
  controller: AbortController;
  signal: AbortSignal;
}

export interface PluginLibraryViewOptions {
  root: HTMLDialogElement;
  entries: readonly PluginEntry[];
  store: Pick<PluginStore, 'settings' | 'configure' | 'inspect' | 'scoped' | 'removeSettings' | 'markRemoved' | 'resolveRemoval'>;
  sourceDir: Pick<PluginSourceDirectory, 'info' | 'choose' | 'getPluginsDir' | 'listSourcePlugins' | 'readPluginManual'>;
  runtimeDir?: Pick<PluginRuntimeDirectory, 'info' | 'ensureWriteAccess' | 'installCompiledPlugin' | 'removeCompiledPlugin' | 'readPluginManual' | 'listInstalled'>;
  registry?: PluginRegistryClient;
  hostVersion?: string;
  manualStore?: Pick<LocalManualStore, 'supportsFilePicker' | 'getInfo' | 'linkViaPicker' | 'linkFromFile' | 'readContent' | 'unlink'>;
  panel: {
    current(): PluginManifest | undefined;
    isRemoved(id: string): boolean;
    markRemoved(id: string): Promise<void>;
    restoreRemoved?(id: string): void;
  };
  onTogglePlugin(id: string): void;
  onReloadExtension(): void;
  refreshEntries?: () => Promise<readonly PluginEntry[]>;
  checkBuiltUpdate?: (signal: AbortSignal) => Promise<boolean>;
  onNotice?: (message: string, kind: string) => void;
  autoReloadDelayMs?: number;
  now?: () => number;
}

/** Sidepanel modal with default-collapsed plugin cards, transparent `src/plugins` binding, and safe local manual preview. */
export function createPluginLibraryView({
  root, entries, store, sourceDir, runtimeDir, registry, hostVersion, manualStore = createLocalManualStore(), panel, onTogglePlugin, onReloadExtension, refreshEntries, checkBuiltUpdate, onNotice = () => {}, autoReloadDelayMs = 900, now = Date.now,
}: PluginLibraryViewOptions) {
  if (!root || !store || !sourceDir || !panel) throw new TypeError('插件管理器缺少必要依赖。');
  const document = root.ownerDocument;
  const titleId = `${root.id || 'plugins-dialog'}-title`;
  let currentEntries: readonly PluginEntry[] = entries;
  let entryById = new Map(currentEntries.map(entry => [entry.manifest.id, entry]));

  root.classList.add('plugins-dialog');
  root.setAttribute('aria-labelledby', titleId);
  root.innerHTML = `
    <header class="plugins-header">
      <div class="plugins-heading"><h2 id="${titleId}">工作台插件</h2><span class="plugins-count" hidden></span></div>
      <button type="button" class="plugins-close" data-plugin-action="close" aria-label="关闭插件管理">×</button>
    </header>
    <div class="plugins-content">
      <div class="plugins-main">
        <div class="plugins-toolbar">
          <div class="plugins-toolbar-actions">
            <button type="button" class="button" data-plugin-action="reload" hidden>重新加载扩展</button>
            <button type="button" class="button" data-plugin-action="import">导入插件 ZIP</button>
          </div>
          <input type="file" class="plugins-file-input" accept=".zip,application/zip" hidden aria-label="选择插件压缩包">
          <input type="file" class="plugins-manual-file-input" accept=".md,.markdown,text/markdown" hidden aria-label="选择操作手册文件">
        </div>
        <div class="plugins-feedback-bar" hidden>
          <p class="plugins-feedback" role="status" aria-live="polite"></p>
          <button type="button" class="button button-primary plugins-feedback-action" data-plugin-action="authorize-pending" hidden></button>
        </div>
        <div class="plugins-empty" hidden>
          <span class="plugins-empty-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><path d="M14 17.5h7M17.5 14v7"/></svg></span>
          <h3>暂无工作台插件</h3>
          <p>可在「发现插件」直接安装官方插件，或导入本地插件 ZIP。</p>
        </div>
        <div class="plugins-layout" hidden>
          <div class="plugins-list" aria-label="工作台插件列表"></div>
        </div>
      </div>
      <section class="manual-preview plugins-manual-preview" aria-label="操作手册预览" hidden>
        <div class="manual-preview-bar">
          <div class="manual-preview-nav">
            <button type="button" class="manual-preview-back" data-plugin-action="close-manual">返回</button>
            <h3 class="manual-preview-title"></h3>
            <span class="manual-preview-version" hidden></span>
          </div>
          <div class="manual-preview-actions">
            <button type="button" class="manual-preview-action" data-plugin-action="link-manual">更换手册</button>
            <button type="button" class="manual-preview-action manual-preview-action-danger" data-plugin-action="unlink-manual" hidden>解绑</button>
          </div>
        </div>
        <p class="manual-preview-path"></p>
        <div class="manual-preview-body"></div>
      </section>
    </div>`;

  const node = <T extends HTMLElement = HTMLElement>(selector: string): T => root.querySelector<T>(selector)!;
  const mainPane = node('.plugins-main');
  const toolbar = node('.plugins-toolbar');
  let installedTabBtn: HTMLButtonElement | null = null;
  let discoverTabBtn: HTMLButtonElement | null = null;
  let discoverHost: HTMLElement | null = null;
  if (registry) {
    const tabsWrap = document.createElement('div');
    tabsWrap.className = 'plugins-tabs';
    installedTabBtn = document.createElement('button');
    installedTabBtn.type = 'button';
    installedTabBtn.className = 'plugin-tab-btn is-active';
    installedTabBtn.dataset.pluginAction = 'tab-installed';
    installedTabBtn.textContent = '已安装';
    discoverTabBtn = document.createElement('button');
    discoverTabBtn.type = 'button';
    discoverTabBtn.className = 'plugin-tab-btn';
    discoverTabBtn.dataset.pluginAction = 'tab-discover';
    discoverTabBtn.textContent = '发现插件';
    tabsWrap.append(installedTabBtn, discoverTabBtn);
    toolbar.prepend(tabsWrap);
    discoverHost = document.createElement('div');
    discoverHost.className = 'plugins-discover-host';
    discoverHost.hidden = true;
    mainPane.append(discoverHost);
  }
  const list = node('.plugins-list');
  const removals = createRemovalList(list, 'library', now, renderAll);
  const feedbackBar = node('.plugins-feedback-bar');
  const feedback = node('.plugins-feedback');
  const authorizeBtn = node<HTMLButtonElement>('[data-plugin-action="authorize-pending"]');
  const empty = node('.plugins-empty');
  const layout = node('.plugins-layout');
  const importBtn = node<HTMLButtonElement>('[data-plugin-action="import"]');
  const reloadBtn = node<HTMLButtonElement>('[data-plugin-action="reload"]');
  const toolbarActions = root.querySelector('.plugins-toolbar-actions') ?? toolbar;
  const unifiedRefreshMode = Boolean(refreshEntries || checkBuiltUpdate);
  let refreshReloadBtn: HTMLButtonElement | null = null;
  if (unifiedRefreshMode) {
    refreshReloadBtn = document.createElement('button');
    refreshReloadBtn.type = 'button';
    refreshReloadBtn.className = 'button';
    refreshReloadBtn.dataset.pluginAction = 'refresh-reload';
    refreshReloadBtn.textContent = '刷新并重载';
    toolbarActions.append(refreshReloadBtn);
  }
  const updateGuide = createPluginUpdateGuide(document, { compact: true, hasReloadHandler: true });
  mainPane.append(updateGuide.element);
  const fileInput = node<HTMLInputElement>('.plugins-file-input');
  const manualFileInput = node<HTMLInputElement>('.plugins-manual-file-input');
  const countBadge = node('.plugins-count');
  const manualPreview = node('.plugins-manual-preview');
  const manualTitle = node('.plugins-manual-preview .manual-preview-title');
  const manualVersion = node('.plugins-manual-preview .manual-preview-version');
  const manualPathEl = node('.plugins-manual-preview .manual-preview-path');
  const manualBodyEl = node('.plugins-manual-preview .manual-preview-body');
  const manualLinkBtn = node<HTMLButtonElement>('[data-plugin-action="link-manual"]');
  const manualUnlinkBtn = node<HTMLButtonElement>('[data-plugin-action="unlink-manual"]');

  let disposed = false, epoch = 0, manualToken = 0;
  let session: ViewSession | null = null;
  let fileChoiceSession: ViewSession | null = null;
  let manualChoiceSession: { operation: ViewSession; pluginId: string } | null = null;
  let autoReloadTimer: ReturnType<typeof setTimeout> | null = null;
  let busy = false, needsReload = false, builtUpdateAvailable = false;
  let activeTab: 'installed' | 'discover' = 'installed';
  let expandedId: string | null = null;
  let confirmDeleteId: string | null = null;
  let manualPluginId: string | null = null;
  let pendingAction: PendingPluginInstall | null = null;
  let items: ManagedPluginRecord[] = [];
  let knownIds = new Set<string>();
  let knownCommands = new Set<string>();
  const installedVersions = new Map<string, InstalledVersionSnapshot>();
  let restorableBundledEntries: RemovedPlugin[] = [];
  let dirInfo: SourceDirectoryInfo = { supported: false, configured: false, granted: false, permission: 'unsupported', name: '' };
  let runtimeDirInfo: RuntimeDirectoryInfo | undefined;

  function current(operation: ViewSession): boolean {
    return !disposed && root.open && session === operation && !operation.signal.aborted && operation.epoch === epoch;
  }

  function assertCurrent(operation: ViewSession): void {
    if (!current(operation)) throw new DOMException('插件管理窗口已关闭。', 'AbortError');
  }

  function notice(message: string, kind = 'error', actionLabel = ''): void {
    feedback.textContent = message;
    feedback.classList.toggle('is-error', kind === 'error');
    authorizeBtn.textContent = actionLabel;
    authorizeBtn.hidden = !actionLabel;
    feedbackBar.hidden = !message;
    try { onNotice(message, kind); } catch { /* Independent notice listener. */ }
  }

  function clearNotice(): void {
    feedback.textContent = '';
    feedback.classList.remove('is-error');
    authorizeBtn.textContent = '';
    authorizeBtn.hidden = true;
    feedbackBar.hidden = true;
  }

  function expandedItem(): ManagedPluginRecord | null {
    return items.find(item => item.id === expandedId) ?? null;
  }

  function setManualVisible(visible: boolean): void {
    mainPane.hidden = visible;
    manualPreview.hidden = !visible;
    if (!visible) manualPluginId = null;
    renderControls();
  }

  function closeManual(): void {
    manualToken += 1;
    setManualVisible(false);
  }

  function renderControls(): void {
    const canImportAny = dirInfo.supported || Boolean(runtimeDirInfo?.supported);
    importBtn.disabled = busy || !canImportAny;
    importBtn.hidden = activeTab !== 'installed';
    importBtn.classList.toggle('button-primary', items.length === 0 && !registry);
    if (refreshReloadBtn) {
      refreshReloadBtn.hidden = activeTab !== 'installed';
      refreshReloadBtn.disabled = busy;
      if (!busy) {
        const pendingReload = needsReload || builtUpdateAvailable;
        refreshReloadBtn.textContent = pendingReload ? '立即重载生效' : '刷新并重载';
        refreshReloadBtn.classList.toggle('button-primary', pendingReload);
      }
      reloadBtn.hidden = true;
    } else {
      reloadBtn.hidden = !(needsReload || builtUpdateAvailable);
      reloadBtn.classList.toggle('button-primary', needsReload || builtUpdateAvailable);
    }
    reloadBtn.disabled = busy;
    authorizeBtn.disabled = busy;
    updateGuide.setHidden(activeTab !== 'installed');
    updateGuide.setBusy(busy);
    if (installedTabBtn && discoverTabBtn) {
      installedTabBtn.classList.toggle('is-active', activeTab === 'installed');
      discoverTabBtn.classList.toggle('is-active', activeTab === 'discover');
      installedTabBtn.disabled = busy;
      discoverTabBtn.disabled = busy;
    }
    discoverView?.setBusy(busy);

    for (const button of list.querySelectorAll('button')) {
      button.disabled = busy || button.dataset.staticDisabled === 'true';
    }
    root.setAttribute('aria-busy', String(busy));
  }

  const discoverView = registry && discoverHost
    ? createPluginDiscoverView({
        root: discoverHost,
        repository: registry.repository,
        hostVersion,
        ...(registry.getSource ? { getSource: () => registry.getSource!() } : {}),
        ...(registry.getRepository ? { getRepository: () => registry.getRepository!() } : {}),
        ...(registry.setSource ? { onChangeSource: next => registry.setSource!(next) } : {}),
        getInstalledVersion: id => installedVersions.get(id),
        fetchCatalog: reqSignal => registry.fetchCatalog(reqSignal),
        onInstall: (entry, isUpdate, onProgress) => {
          const op = session;
          if (!op || !current(op)) return Promise.resolve();
          return run(op, async () => {
            const zipFile = await registry.downloadPackage(entry, op.signal, download => {
              onProgress?.({
                stage: 'downloading',
                percent: Math.min(85, Math.round(download.percent * 0.85)),
                loadedBytes: download.loaded,
                totalBytes: download.total,
              });
            });
            assertCurrent(op);
            onProgress?.({ stage: 'verifying', percent: 90 });
            const otherCommands = [...knownCommands].filter(cmd => cmd !== entry.slashCommand);
            const parsed = await parsePluginZip(zipFile, {
              existingCommands: otherCommands,
              hostVersion,
              signal: op.signal,
            });
            assertCurrent(op);
            if (parsed.manifest.id !== entry.id || parsed.format !== 'compiled'
              || !registryCompatibilityMatches(entry, parsed.manifest)) {
              throw new Error('下载的插件包与仓库清单不匹配。');
            }
            if (!isUpdate && knownIds.has(parsed.manifest.id)) {
              throw new Error(`插件「${parsed.manifest.name}」（${parsed.manifest.id}）已存在。`);
            }
            const pending: Extract<PendingPluginInstall, { kind: 'install-compiled' }> = {
              kind: 'install-compiled',
              parsed,
              allowOverwrite: isUpdate,
              source: 'registry',
              registryRepo: registry.repository,
            };
            const granted = await acquireRuntimeWriteOrStagePending(op, pending);
            if (!granted) return;
            await executeCompiledInstall(op, pending, onProgress);
          });
        },
        onPreviewManual: entry => {
          const op = session;
          if (!op || !current(op)) return Promise.resolve();
          return run(op, () => openRegistryManual(op, entry));
        },
      })
    : null;

  function setActiveTab(tab: 'installed' | 'discover'): void {
    if (!registry && tab === 'discover') return;
    activeTab = tab;
    renderAll();
    if (tab === 'discover') discoverView?.activate();
  }

  function buildDetailNode(item: ManagedPluginRecord): HTMLElement {
    const detail = document.createElement('section');
    detail.className = 'plugins-detail';
    detail.setAttribute('aria-label', `${item.name}详情`);

    if (item.description) {
      const desc = document.createElement('p');
      desc.className = 'plugins-description';
      desc.textContent = item.description;
      detail.append(desc);
    }

    const usage = item.usage ?? { usedBytes: 0, maxBytes: 0, draftCount: 0, preferenceCount: 0 };
    const metaRow = document.createElement('div');
    metaRow.className = 'plugins-meta-row';
    const metaTokens = [item.id, item.slashCommand, formatPluginStorageText(usage, '暂无缓存')].filter((token): token is string => Boolean(token));
    for (const token of metaTokens) {
      const chip = document.createElement('span');
      chip.className = 'plugins-meta-chip';
      chip.textContent = token;
      metaRow.append(chip);
    }
    detail.append(metaRow);

    const srcRow = document.createElement('div');
    srcRow.className = 'plugins-kv-row';
    const srcLabel = document.createElement('span');
    srcLabel.className = 'plugins-kv-label';
    srcLabel.textContent = item.origin === 'runtime' ? '安装位置' : '源码位置';
    const srcValue = document.createElement('code');
    srcValue.className = 'plugins-source-path';
    srcValue.textContent = item.origin === 'runtime'
      ? (item.onDisk ? `plugins/${item.id}/` : `plugins/${item.id}/（目录已删除）`)
      : (item.onDisk ? `src/plugins/${item.id}/` : `src/plugins/${item.id}/（目录已删除）`);
    srcRow.append(srcLabel, srcValue);
    detail.append(srcRow);

    const manualRow = document.createElement('div');
    manualRow.className = 'plugins-kv-row';
    const manualLabel = document.createElement('span');
    manualLabel.className = 'plugins-kv-label';
    manualLabel.textContent = '操作手册';
    const manualValueWrap = document.createElement('div');
    manualValueWrap.className = 'plugins-manual-row';
    const manualText = document.createElement('span');
    manualText.className = 'plugins-manual-path-note';
    manualText.textContent = item.manualSource ? item.manualSource.label : '未随包提供（支持手动关联本地 .md）';
    const manualBtns = document.createElement('div');
    manualBtns.className = 'plugins-manual-actions';
    if (item.manualSource) {
      const previewBtn = document.createElement('button');
      previewBtn.type = 'button';
      previewBtn.className = 'plugins-inline-btn plugins-inline-btn-primary';
      previewBtn.dataset.pluginAction = 'open-manual';
      previewBtn.dataset.pluginManualId = item.id;
      previewBtn.textContent = '打开预览';
      manualBtns.append(previewBtn);
    }
    const linkBtn = document.createElement('button');
    linkBtn.type = 'button';
    linkBtn.className = 'plugins-inline-btn';
    linkBtn.dataset.pluginAction = 'link-manual';
    linkBtn.dataset.pluginManualId = item.id;
    linkBtn.textContent = item.manualSource ? '更换本地手册' : '关联本地手册';
    manualBtns.append(linkBtn);
    if (item.manualSource?.kind === 'linked') {
      const unlinkBtn = document.createElement('button');
      unlinkBtn.type = 'button';
      unlinkBtn.className = 'plugins-inline-btn';
      unlinkBtn.dataset.pluginAction = 'unlink-manual';
      unlinkBtn.dataset.pluginManualId = item.id;
      unlinkBtn.textContent = '解绑';
      manualBtns.append(unlinkBtn);
    }
    manualValueWrap.append(manualText, manualBtns);
    manualRow.append(manualLabel, manualValueWrap);
    detail.append(manualRow);

    const permDetails = document.createElement('details');
    permDetails.className = 'plugins-permissions-details';
    const permSummary = document.createElement('summary');
    const permTitle = document.createElement('span');
    permTitle.textContent = '声明权限';
    const permCount = document.createElement('span');
    permCount.className = 'plugins-perm-count';
    permCount.textContent = item.permissions.length ? `${item.permissions.length} 项` : '无额外权限';
    permSummary.append(permTitle, permCount);
    const permList = document.createElement('ul');
    permList.className = 'plugins-permissions';
    if (!item.permissions.length) {
      const tag = document.createElement('li');
      tag.className = 'plugins-permission-tag';
      tag.textContent = '仅基础文本模式';
      permList.append(tag);
    } else {
      for (const perm of item.permissions) {
        const tag = document.createElement('li');
        tag.className = 'plugins-permission-tag';
        tag.textContent = PLUGIN_PERMISSIONS[perm] || perm;
        permList.append(tag);
      }
    }
    permDetails.append(permSummary, permList);
    detail.append(permDetails);

    if (item.error) {
      const errNote = document.createElement('p');
      errNote.className = 'plugins-error-note';
      errNote.textContent = item.error;
      detail.append(errNote);
    }

    const cardFooter = document.createElement('div');
    cardFooter.className = 'plugins-card-footer';
    if (confirmDeleteId === item.id) {
      const confirmBox = document.createElement('div');
      confirmBox.className = 'plugins-delete-confirm';
      const confirmText = document.createElement('p');
      confirmText.className = 'plugins-delete-confirm-text';
      confirmText.textContent = removalPrompt(item.name, item.bundled, item.origin);
      const confirmActions = document.createElement('div');
      confirmActions.className = 'plugins-delete-confirm-actions';
      const cancelDelBtn = document.createElement('button');
      cancelDelBtn.type = 'button';
      cancelDelBtn.className = 'button';
      cancelDelBtn.dataset.pluginAction = 'cancel-delete';
      cancelDelBtn.textContent = '取消';
      const confirmDelBtn = document.createElement('button');
      confirmDelBtn.type = 'button';
      confirmDelBtn.className = 'button button-danger';
      confirmDelBtn.dataset.pluginAction = 'confirm-delete';
      confirmDelBtn.textContent = item.origin === 'runtime' ? '确认卸载' : '确认删除';
      confirmActions.append(cancelDelBtn, confirmDelBtn);
      confirmBox.append(confirmText, confirmActions);
      cardFooter.append(confirmBox);
    } else {
      const dangerGroup = document.createElement('div');
      dangerGroup.className = 'plugins-card-footer-danger';
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'button plugins-delete';
      delBtn.dataset.pluginAction = 'delete';
      delBtn.textContent = item.origin === 'runtime' ? '卸载插件' : '删除插件';
      const clearBtn = document.createElement('button');
      clearBtn.type = 'button';
      clearBtn.className = 'button';
      clearBtn.dataset.pluginAction = 'clear-cache';
      clearBtn.textContent = '清除缓存';
      if (!usage.usedBytes && !usage.recordBytes && !usage.corrupted) {
        clearBtn.disabled = true;
        clearBtn.dataset.staticDisabled = 'true';
      }
      dangerGroup.append(delBtn, clearBtn);

      const primaryGroup = document.createElement('div');
      primaryGroup.className = 'plugins-card-footer-primary';
      if (item.bundled && item.status === 'loaded') {
        const disableBtn = document.createElement('button');
        disableBtn.type = 'button';
        disableBtn.className = 'button';
        disableBtn.dataset.pluginAction = 'toggle-enabled';
        disableBtn.textContent = '停用';
        primaryGroup.append(disableBtn);
      }
      const priBtn = document.createElement('button');
      priBtn.type = 'button';
      priBtn.className = 'button button-primary';
      priBtn.dataset.pluginAction = 'primary';
      const isActive = panel.current()?.id === item.id;
      if (item.status === 'loaded') {
        priBtn.textContent = isActive ? '退出工作台' : '进入工作台';
      } else if (item.status === 'disabled' && item.bundled) {
        priBtn.textContent = '启用插件';
      } else {
        priBtn.textContent = pluginStatusLabel(item.status);
        priBtn.disabled = true;
        priBtn.dataset.staticDisabled = 'true';
      }
      primaryGroup.append(priBtn);
      cardFooter.append(dangerGroup, primaryGroup);
    }
    detail.append(cardFooter);

    return detail;
  }

  function renderAll(): void {
    const time = now();
    restorableBundledEntries = restorableBundledEntries.filter(({ removedAt }) =>
      isRestorableRemoved({ removed: true, removedAt }, time));
    if (expandedId && !items.some(item => item.id === expandedId)) expandedId = null;
    if (confirmDeleteId && confirmDeleteId !== expandedId) confirmDeleteId = null;
    const hasItems = items.length > 0;
    const hasRestorable = restorableBundledEntries.length > 0;
    root.classList.toggle('is-empty', activeTab === 'installed' && !hasItems);
    empty.hidden = activeTab !== 'installed' || hasItems;
    layout.hidden = activeTab !== 'installed' || (!hasItems && !hasRestorable);
    if (discoverHost) discoverHost.hidden = activeTab !== 'discover' || !registry;
    countBadge.textContent = String(items.length);
    countBadge.hidden = !hasItems;
    list.replaceChildren();
    installedVersions.clear();
    for (const item of items) {
      installedVersions.set(item.id, { version: item.version, origin: item.origin });
    }

    for (const item of items) {
      const isExpanded = item.id === expandedId;
      const card = document.createElement('article');
      card.className = isExpanded ? 'plugins-card is-expanded' : 'plugins-card';

      const head = document.createElement('div');
      head.className = 'plugins-card-head';

      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'plugins-item';
      toggleBtn.dataset.pluginId = item.id;
      toggleBtn.setAttribute('aria-expanded', String(isExpanded));

      const topRow = document.createElement('div');
      topRow.className = 'plugins-item-top';

      const titleGroup = document.createElement('div');
      titleGroup.className = 'plugins-item-title';
      const nameEl = document.createElement('span');
      nameEl.className = 'plugins-item-name';
      nameEl.textContent = item.name;
      titleGroup.append(nameEl);

      const verLabel = formatVersionBadge(item.version);
      if (verLabel) {
        const verEl = document.createElement('span');
        verEl.className = 'plugins-item-version';
        verEl.textContent = verLabel;
        titleGroup.append(verEl);
      }

      const rightMeta = document.createElement('div');
      rightMeta.className = 'plugins-item-meta';
      const statusEl = document.createElement('span');
      statusEl.className = 'plugins-item-status';
      statusEl.dataset.status = item.status;
      statusEl.textContent = pluginStatusLabel(item.status);
      const chevron = document.createElement('span');
      chevron.className = 'plugins-item-chevron';
      chevron.setAttribute('aria-hidden', 'true');
      chevron.textContent = '▾';
      rightMeta.append(statusEl, chevron);

      topRow.append(titleGroup, rightMeta);

      const descEl = document.createElement('p');
      descEl.className = 'plugins-item-desc';
      descEl.textContent = item.description || '暂无功能简介';

      toggleBtn.append(topRow, descEl);
      head.append(toggleBtn);

      if (item.manualSource) {
        const quick = document.createElement('div');
        quick.className = 'plugins-card-quick';
        const pill = document.createElement('button');
        pill.type = 'button';
        pill.className = 'plugins-manual-pill';
        pill.dataset.pluginAction = 'open-manual';
        pill.dataset.pluginManualId = item.id;
        pill.textContent = '操作手册';
        const fileEl = document.createElement('span');
        fileEl.className = 'plugins-manual-file';
        fileEl.textContent = item.manualSource.fileName;
        quick.append(pill, fileEl);
        head.append(quick);
      }

      card.append(head);
      if (isExpanded) card.append(buildDetailNode(item));
      list.append(card);
    }

    removals.render(restorableBundledEntries);
    discoverView?.syncInstalled();

    renderControls();
  }

  async function loadSnapshot(operation: ViewSession): Promise<void> {
    const catalog = await loadPluginCatalog({
      entries: currentEntries,
      store,
      sourceDir,
      runtimeDir,
      manualStore,
      isMarkedRemoved: id => panel.isRemoved(id),
      inspectUsage: true,
      now,
      assertActive: () => assertCurrent(operation),
    });
    dirInfo = catalog.dirInfo;
    runtimeDirInfo = catalog.runtimeDirInfo;
    items = catalog.items;
    knownIds = catalog.knownIds;
    knownCommands = catalog.knownCommands;
    restorableBundledEntries = catalog.restorableBundledEntries;
    renderAll();
  }

  async function refreshPlugins(operation: ViewSession): Promise<void> {
    if (needsReload || builtUpdateAvailable) {
      onReloadExtension();
      return;
    }
    if (refreshReloadBtn) refreshReloadBtn.textContent = '检查中…';
    try {
      const [nextEntries, builtUpdate] = await Promise.all([
        refreshEntries ? refreshEntries() : Promise.resolve(currentEntries),
        checkBuiltUpdate ? checkBuiltUpdate(operation.signal) : Promise.resolve(false),
      ]);
      assertCurrent(operation);
      const prevRuntime = new Map(currentEntries.filter(entry => entry.origin === 'runtime')
        .map(entry => [entry.manifest.id, entry.manifest.version]));
      const runtimeChanged = nextEntries.some(entry => entry.origin === 'runtime'
        && prevRuntime.get(entry.manifest.id) !== entry.manifest.version);
      if (runtimeChanged) needsReload = true;
      builtUpdateAvailable = builtUpdate;
      currentEntries = nextEntries;
      entryById = new Map(currentEntries.map(entry => [entry.manifest.id, entry]));
      await loadSnapshot(operation);
      assertCurrent(operation);

      const anySourceUpdate = items.some(item => item.origin === 'bundled'
        ? Boolean(item.pendingVersion)
        : item.origin === 'disk-source' && item.status === 'pending-reload');
      const anyRuntimeUpdate = items.some(item => item.origin === 'runtime'
        && (Boolean(item.pendingVersion) || item.status === 'pending-reload'));
      const countMessage = `已刷新插件列表（共 ${items.length} 个）。`;
      if (builtUpdateAvailable) {
        const detail = `${countMessage}检测到新构建，正在重新加载扩展以切换至新代码…`;
        updateGuide.setState({ kind: 'built-update', detail });
        notice(`${countMessage}检测到新的构建，正在重新加载扩展…`, 'info');
        onReloadExtension();
        return;
      } else if (needsReload || anyRuntimeUpdate) {
        const detail = `${countMessage}检测到待重载的插件更新，正在重新加载扩展…`;
        updateGuide.setState({ kind: 'runtime-update', detail });
        notice(`${countMessage}检测到插件更新，正在重新加载扩展…`, 'info');
        onReloadExtension();
        return;
      } else if (anySourceUpdate) {
        const detail = `${countMessage}检测到源码版本变化，请先运行 npm run build，再点击「刷新并重载」。`;
        updateGuide.setState({ kind: 'source-update', detail });
        notice(`${countMessage}检测到源码版本变化，请构建后点击「刷新并重载」。`, 'info');
      } else {
        const detail = items.some(item => item.origin === 'bundled')
          ? `${countMessage}未检测到待重载的新构建；如果刚改过源码请先构建，再点「刷新并重载」。若仍需强制切换可点下方「强制重载扩展」。`
          : `${countMessage}当前插件均为已加载版本。`;
        updateGuide.setState({ kind: 'ready', expanded: false, detail });
        notice(countMessage, 'info');
      }
    } finally {
      if (refreshReloadBtn && !needsReload && !builtUpdateAvailable) {
        refreshReloadBtn.textContent = '刷新并重载';
      }
    }
  }

  async function run(operation: ViewSession, action: () => Promise<void>, { keepNotice = false } = {}): Promise<void> {
    if (!current(operation) || busy) return;
    busy = true;
    if (!keepNotice) clearNotice();
    renderControls();
    try { await action(); }
    catch (error) {
      if (current(operation) && !isAbortError(error)) {
        notice((error as Error).message || '插件操作失败。');
      }
    } finally {
      if (current(operation)) { busy = false; renderControls(); }
    }
  }

  async function acquireSourceWriteOrStagePending(
    operation: ViewSession,
    pending: Extract<PendingPluginInstall, { kind: 'install' }>,
  ): Promise<boolean> {
    const access = await ensurePluginSourceWrite(sourceDir);
    assertCurrent(operation);
    dirInfo = access.info;
    if (access.status === 'granted') return true;
    if (access.status === 'cancelled') {
      notice('已取消目录授权，未改动本地源码目录。', 'info');
      return false;
    }
    pendingAction = pending;
    updateGuide.setState({ kind: 'pending-auth-source', detail: pendingInstallPrompt(pending.parsed.manifest.name) });
    notice(pendingInstallPrompt(pending.parsed.manifest.name), 'info', '授权目录并完成导入');
    return false;
  }

  async function acquireRuntimeWriteOrStagePending(
    operation: ViewSession,
    pending: Extract<PendingPluginInstall, { kind: 'install-compiled' }>,
  ): Promise<boolean> {
    if (!runtimeDir) {
      throw new Error('当前环境缺少扩展目录控制器，无法安装预编译插件。');
    }
    const access = await runtimeDir.ensureWriteAccess();
    assertCurrent(operation);
    runtimeDirInfo = access.info;
    if (access.status === 'granted') return true;
    if (access.status === 'cancelled') {
      notice('已取消扩展目录授权，未写入插件文件。', 'info');
      return false;
    }
    pendingAction = pending;
    updateGuide.setState({ kind: 'pending-auth-compiled', detail: pendingRuntimeInstallPrompt(pending.parsed.manifest.name) });
    notice(pendingRuntimeInstallPrompt(pending.parsed.manifest.name), 'info', '授权扩展目录并安装');
    return false;
  }

  async function executeInstall(operation: ViewSession, parsed: ParsedPluginPackage, file: File): Promise<void> {
    const result = await installPluginZip({
      file,
      parsed,
      sourceDir,
      existingIds: knownIds,
      existingCommands: knownCommands,
      signal: operation.signal,
    });
    assertCurrent(operation);
    pendingAction = null;
    needsReload = true;
    expandedId = result.manifest.id;
    await loadSnapshot(operation);
    updateGuide.setState({ kind: 'installed-source', detail: installedPluginNotice(result) });
    notice(installedPluginNotice(result), 'info');
  }

  function scheduleAutoReload(): void {
    if (disposed) return;
    if (autoReloadTimer !== null) clearTimeout(autoReloadTimer);
    autoReloadTimer = setTimeout(() => {
      autoReloadTimer = null;
      if (!disposed) onReloadExtension();
    }, Math.max(0, autoReloadDelayMs));
  }

  async function executeCompiledInstall(
    operation: ViewSession,
    pending: Extract<PendingPluginInstall, { kind: 'install-compiled' }>,
    onProgress?: (progress: PluginInstallProgress) => void,
  ): Promise<void> {
    if (!runtimeDir) return;
    onProgress?.({ stage: 'installing', percent: 95 });
    const result = await runtimeDir.installCompiledPlugin(pending.parsed, {
      allowOverwrite: pending.allowOverwrite,
      source: pending.source,
      registryRepo: pending.registryRepo,
      signal: operation.signal,
    });
    assertCurrent(operation);
    pendingAction = null;
    needsReload = true;
    expandedId = result.manifest.id;
    await loadSnapshot(operation);
    const shouldAutoReload = Boolean(result.upgraded);
    const noticeText = shouldAutoReload
      ? `已更新「${result.manifest.name}」至 v${result.manifest.version}，即将自动重载 UNK 生效…`
      : installedCompiledPluginNotice(result);
    updateGuide.setState({ kind: 'installed-compiled', detail: noticeText });
    notice(noticeText, 'info');
    if (shouldAutoReload) {
      onProgress?.({ stage: 'reloading', percent: 100, message: '更新完成，即将自动重载 UNK…' });
      scheduleAutoReload();
    }
  }

  async function openRegistryManual(operation: ViewSession, entry: RegistryPluginEntry): Promise<void> {
    if (!registry) return;
    const token = ++manualToken;
    const content = await registry.fetchManual(entry, operation.signal);
    assertCurrent(operation);
    if (token !== manualToken) throw new DOMException('Superseded', 'AbortError');
    if (!content) {
      throw new Error('该插件暂未提供在线操作手册。');
    }
    manualPluginId = null;
    manualTitle.textContent = `${entry.name} · 操作手册`;
    const ver = formatVersionBadge(entry.version);
    manualVersion.textContent = ver;
    manualVersion.hidden = !ver;
    manualPathEl.textContent = `在线文档：${entry.manualUrl ?? registry.repository}`;
    manualLinkBtn.hidden = true;
    manualUnlinkBtn.hidden = true;
    renderManualMarkdown(manualBodyEl, content);
    setManualVisible(true);
  }

  async function executeDelete(
    operation: ViewSession,
    target: { id: string; name: string; bundled: boolean; origin: ManagedPluginOrigin },
  ): Promise<void> {
    const result = await deleteManagedPlugin({
      target,
      store,
      sourceDir,
      runtimeDir,
      manualStore,
      onDeactivate: targetId => panel.markRemoved(targetId),
      now,
      signal: operation.signal,
      assertActive: () => assertCurrent(operation),
    });
    if (result.dirInfo) dirInfo = result.dirInfo;
    if (result.runtimeDirInfo) runtimeDirInfo = result.runtimeDirInfo;
    if (result.needsReload) needsReload = true;
    pendingAction = null;
    confirmDeleteId = null;
    expandedId = null;
    await loadSnapshot(operation);
    if (result.needsReload) {
      updateGuide.setState({ kind: 'uninstalled-runtime', detail: result.message });
    }
    notice(result.message, 'info');
  }

  async function openManual(operation: ViewSession, id: string): Promise<void> {
    const item = items.find(entry => entry.id === id);
    if (!item) return;
    const token = ++manualToken;
    let loaded = await loadPluginManualContent({
      id,
      manualSource: item.manualSource,
      manualStore,
      sourceDir,
      signal: operation.signal,
      assertActive: () => {
        assertCurrent(operation);
        if (token !== manualToken) throw new DOMException('Superseded', 'AbortError');
      },
    });
    if (!loaded && item.origin === 'runtime' && runtimeDir) {
      const runtimeManual = await runtimeDir.readPluginManual(id, undefined, { requestPermission: false }).catch(() => null);
      assertCurrent(operation);
      if (token !== manualToken) throw new DOMException('Superseded', 'AbortError');
      if (runtimeManual) {
        loaded = { sourceLabel: `扩展目录：${runtimeManual.relativePath}`, content: runtimeManual.content };
      }
    }
    if (!loaded) {
      throw new Error('该插件暂未附带操作手册，可点击「关联本地手册」选择 Markdown 文件。');
    }

    manualPluginId = id;
    manualTitle.textContent = `${item.name} · 操作手册`;
    const ver = formatVersionBadge(item.version);
    manualVersion.textContent = ver;
    manualVersion.hidden = !ver;
    manualPathEl.textContent = loaded.sourceLabel;
    manualLinkBtn.hidden = false;
    manualUnlinkBtn.hidden = item.manualSource?.kind !== 'linked';
    renderManualMarkdown(manualBodyEl, loaded.content);
    setManualVisible(true);
  }

  function startLinkManual(operation: ViewSession, id: string): void {
    if (manualStore.supportsFilePicker()) {
      void run(operation, async () => {
        try {
          await manualStore.linkViaPicker(pluginManualKey(id), operation.signal);
        } catch (error) {
          if (isAbortError(error)) return;
          throw error;
        }
        assertCurrent(operation);
        await loadSnapshot(operation);
        await openManual(operation, id);
      });
      return;
    }
    manualChoiceSession = { operation, pluginId: id };
    manualFileInput.value = '';
    manualFileInput.click();
  }

  function invalidate(): void {
    removals.clear();
    restorableBundledEntries = [];
    epoch += 1;
    manualToken += 1;
    session?.controller.abort(new DOMException('插件管理已关闭。', 'AbortError'));
    session = null;
    fileChoiceSession = null;
    manualChoiceSession = null;
    pendingAction = null;
    confirmDeleteId = null;
    manualPluginId = null;
    busy = false;
  }

  function close(): void {
    invalidate();
    if (root.open) root.close();
  }

  async function open(): Promise<void> {
    if (disposed) return;
    invalidate();
    const controller = new AbortController();
    const operation = session = { epoch, controller, signal: controller.signal };
    activeTab = 'installed';
    items = [];
    expandedId = null;
    confirmDeleteId = null;
    list.replaceChildren();
    empty.hidden = true;
    layout.hidden = true;
    setManualVisible(false);
    clearNotice();
    if (!root.open) root.showModal();
    await run(operation, async () => {
      await loadSnapshot(operation);
      if (checkBuiltUpdate) {
        const hasUpdate = await checkBuiltUpdate(operation.signal).catch(() => false);
        assertCurrent(operation);
        if (hasUpdate) {
          builtUpdateAvailable = true;
          updateGuide.setState({ kind: 'built-update' });
          renderControls();
        }
      }
    });
  }

  const click = (event: MouseEvent) => {
    const operation = session;
    if (!operation || !current(operation)) { if (root.open) close(); return; }
    const targetEl = event.target as Element;
    const actionEl = targetEl.closest<HTMLElement>('[data-plugin-action]');
    const action = actionEl?.dataset.pluginAction;
    if (action === 'close') { close(); return; }
    if (action === 'close-manual') { closeManual(); return; }
    if (action === 'tab-installed') { setActiveTab('installed'); return; }
    if (action === 'tab-discover') { setActiveTab('discover'); return; }
    if (busy) return;

    if (action === 'open-manual') {
      const targetId = actionEl?.dataset.pluginManualId ?? expandedId;
      if (targetId) void run(operation, () => openManual(operation, targetId));
      return;
    }

    if (action === 'link-manual') {
      const targetId = actionEl?.dataset.pluginManualId ?? manualPluginId ?? expandedId;
      if (targetId) startLinkManual(operation, targetId);
      return;
    }

    if (action === 'unlink-manual') {
      const targetId = actionEl?.dataset.pluginManualId ?? manualPluginId ?? expandedId;
      if (!targetId) return;
      void run(operation, async () => {
        await manualStore.unlink(pluginManualKey(targetId));
        assertCurrent(operation);
        await loadSnapshot(operation);
        const refreshed = items.find(entry => entry.id === targetId);
        if (!manualPreview.hidden && refreshed?.hasBuiltManual) {
          await openManual(operation, targetId);
        } else {
          setManualVisible(false);
          notice('已解绑本地操作手册。', 'info');
        }
      });
      return;
    }

    if (action === 'import') {
      if (!dirInfo.supported && !runtimeDirInfo?.supported) {
        notice('当前浏览器不支持读写扩展目录，请使用最新版 Chrome。');
        return;
      }
      pendingAction = null;
      clearNotice();
      fileChoiceSession = operation;
      fileInput.value = '';
      fileInput.click();
      return;
    }

    if (action === 'authorize-pending') {
      const queued = pendingAction;
      if (!queued) return;
      void run(operation, async () => {
        if (queued.kind === 'install-compiled') {
          const granted = await acquireRuntimeWriteOrStagePending(operation, queued);
          if (!granted) return;
          await executeCompiledInstall(operation, queued);
        } else {
          const granted = await acquireSourceWriteOrStagePending(operation, queued);
          if (!granted) return;
          await executeInstall(operation, queued.parsed, queued.file);
        }
      }, { keepNotice: true });
      return;
    }

    if (action === 'refresh' || action === 'refresh-reload') {
      void run(operation, () => refreshPlugins(operation));
      return;
    }

    if (action === 'reload') {
      onReloadExtension();
      return;
    }

    if (action === 'purge-removed' || action === 'restore-bundled') {
      const item = removals.target(actionEl!);
      if (!item) return;
      void run(operation, async () => {
        const outcome = await applyPluginRemovalAction({
          item,
          action,
          store,
          now,
          signal: operation.signal,
          onRestored: id => panel.restoreRemoved?.(id),
        });
        assertCurrent(operation);
        await loadSnapshot(operation);
        assertCurrent(operation);
        notice(outcome.message, outcome.isError ? 'error' : 'info');
      });
      return;
    }

    const id = !action ? targetEl.closest<HTMLElement>('[data-plugin-id]')?.dataset.pluginId : undefined;
    if (id) {
      expandedId = expandedId === id ? null : id;
      confirmDeleteId = null;
      renderAll();
      return;
    }

    const item = expandedItem();
    if (!item) return;

    if (action === 'toggle-enabled') {
      const entry = entryById.get(item.id);
      if (!entry) return;
      const nextEnabled = item.status === 'disabled';
      void run(operation, async () => {
        await store.configure(entry.manifest, value => { value.enabled = nextEnabled; });
        assertCurrent(operation);
        await loadSnapshot(operation);
        notice(nextEnabled ? `已启用「${item.name}」。` : `已停用「${item.name}」。`, 'info');
      });
      return;
    }

    if (action === 'primary') {
      if (item.status === 'disabled' && item.bundled) {
        const entry = entryById.get(item.id);
        if (!entry) return;
        void run(operation, async () => {
          await store.configure(entry.manifest, value => { value.enabled = true; });
          assertCurrent(operation);
          await loadSnapshot(operation);
          notice(`已启用「${item.name}」，可点击「进入工作台」使用。`, 'info');
        });
        return;
      }
      if (item.status !== 'loaded') return;
      close();
      onTogglePlugin(item.id);
      return;
    }

    if (action === 'clear-cache') {
      if (!globalThis.confirm(`清除「${item.name}」的本机偏好、草稿和工作台记录？`)) return;
      void run(operation, async () => {
        await store.scoped(item.id, operation.signal).clear();
        assertCurrent(operation);
        await loadSnapshot(operation);
        notice(`已清除「${item.name}」的本机缓存。`, 'info');
      });
      return;
    }

    if (action === 'delete') {
      confirmDeleteId = item.id;
      renderAll();
      return;
    }

    if (action === 'cancel-delete') {
      confirmDeleteId = null;
      renderAll();
      return;
    }

    if (action === 'confirm-delete') {
      confirmDeleteId = null;
      const target = { id: item.id, name: item.name, bundled: item.bundled, origin: item.origin };
      void run(operation, async () => {
        await executeDelete(operation, target);
      });
    }
  };

  const change = () => {
    const operation = fileChoiceSession;
    const file = fileInput.files?.[0];
    fileChoiceSession = null;
    fileInput.value = '';
    if (!operation || !file) return;
    void run(operation, async () => {
      const parsed = await parseAndCheckPluginZip(file, { knownIds, knownCommands, hostVersion, signal: operation.signal });
      assertCurrent(operation);
      if (parsed.format === 'compiled') {
        const pending: Extract<PendingPluginInstall, { kind: 'install-compiled' }> = {
          kind: 'install-compiled',
          parsed,
          allowOverwrite: false,
          source: 'zip',
        };
        const granted = await acquireRuntimeWriteOrStagePending(operation, pending);
        if (!granted) return;
        await executeCompiledInstall(operation, pending);
        return;
      }
      const granted = await acquireSourceWriteOrStagePending(operation, { kind: 'install', parsed, file });
      if (!granted) return;
      await executeInstall(operation, parsed, file);
    });
  };

  const manualFileChange = () => {
    const choice = manualChoiceSession;
    const file = manualFileInput.files?.[0];
    manualChoiceSession = null;
    manualFileInput.value = '';
    if (!choice || !file || !current(choice.operation)) return;
    void run(choice.operation, async () => {
      await manualStore.linkFromFile(pluginManualKey(choice.pluginId), file, choice.operation.signal);
      assertCurrent(choice.operation);
      await loadSnapshot(choice.operation);
      await openManual(choice.operation, choice.pluginId);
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
  const closed = () => { if (!root.open && session) invalidate(); };

  root.addEventListener('click', click);
  root.addEventListener('cancel', cancel);
  root.addEventListener('close', closed);
  fileInput.addEventListener('change', change);
  manualFileInput.addEventListener('change', manualFileChange);

  return Object.freeze({
    open,
    close,
    dispose() {
      if (disposed) return;
      if (autoReloadTimer !== null) {
        clearTimeout(autoReloadTimer);
        autoReloadTimer = null;
      }
      close();
      disposed = true;
      discoverView?.dispose();
      root.removeEventListener('click', click);
      root.removeEventListener('cancel', cancel);
      root.removeEventListener('close', closed);
      fileInput.removeEventListener('change', change);
      manualFileInput.removeEventListener('change', manualFileChange);
    },
  });
}
