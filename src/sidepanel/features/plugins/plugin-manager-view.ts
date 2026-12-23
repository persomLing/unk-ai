import { PLUGIN_PERMISSIONS } from '../../../types/plugin-sdk.ts';
import type { PluginManifest } from '../../../types/plugin-sdk.ts';
import { createLocalManualStore } from '../../core/local-manual-store.ts';
import type { LocalManualStore } from '../../core/local-manual-store.ts';
import { formatVersionBadge, renderManualMarkdown } from '../../core/manual-preview.ts';
import type { PluginEntry } from './plugin-discovery.ts';
import type { ManualSourceInfo } from './plugin-manual.ts';
import { loadPluginManualContent, pluginManualKey } from './plugin-manual.ts';
import type { ManagedPluginOrigin, ManagedPluginStatus, PendingPluginInstall } from './plugin-management-service.ts';
import {
  applyPluginRemovalAction,
  deleteManagedPlugin,
  formatPluginPermissionsSummary,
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
import type { ParsedPluginPackage } from './plugin-package.ts';
import { parsePluginZip } from './plugin-package.ts';
import { ensurePluginSourceWrite, installPluginZip, isAbortError } from './plugin-package-installer.ts';
import type { PluginRegistryClient, RegistryPluginEntry } from './plugin-registry.ts';
import { registryCompatibilityMatches } from './plugin-registry.ts';
import type { PluginRuntimeDirectory } from './plugin-runtime-directory.ts';
import type { PluginSourceDirectory } from './plugin-source-directory.ts';
import type { PluginSettings, PluginStore } from './plugin-store.ts';
import { dataKey, settingsKey } from './plugin-store.ts';
import { createRemovalList, removalPrompt } from './plugin-removal.ts';
import { createPluginUpdateGuide } from './plugin-update-guide.ts';

export interface PluginSdkGuideSource {
  readonly title: string;
  readonly version: string;
  readonly sdkApiVersion: number;
  readonly fileName: string;
  readonly localPath: string;
  load(): Promise<string>;
}

interface CardController {
  refresh(): Promise<void>;
}

interface Options {
  root: HTMLElement;
  entries: readonly PluginEntry[];
  store: PluginStore;
  changes: typeof chrome.storage.onChanged;
  sourceDir?: Pick<PluginSourceDirectory, 'info' | 'choose' | 'getPluginsDir' | 'listSourcePlugins' | 'readPluginManual'>;
  runtimeDir?: Pick<PluginRuntimeDirectory, 'info' | 'ensureWriteAccess' | 'installCompiledPlugin' | 'removeCompiledPlugin' | 'readPluginManual' | 'listInstalled'>;
  registry?: PluginRegistryClient;
  hostVersion?: string;
  manualStore?: Pick<LocalManualStore, 'supportsFilePicker' | 'getInfo' | 'linkViaPicker' | 'linkFromFile' | 'readContent' | 'unlink'>;
  sdkGuide?: PluginSdkGuideSource;
  copyText?: (text: string) => Promise<void>;
  downloadText?: (filename: string, content: string) => void;
  refreshEntries?: () => Promise<readonly PluginEntry[]>;
  checkBuiltUpdate?: (signal: AbortSignal) => Promise<boolean>;
  onReloadExtension?: () => void;
  initialTab?: 'installed' | 'discover';
  autoReloadDelayMs?: number;
  now?: () => number;
}

function defaultCopyText(text: string): Promise<void> {
  if (!navigator.clipboard?.writeText) {
    return Promise.reject(new Error('当前环境不支持自动复制，请点击「查看文档」或「下载 .md」。'));
  }
  return navigator.clipboard.writeText(text);
}

function defaultDownloadText(doc: Document, filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = doc.createElement('a');
  link.href = url;
  link.download = filename;
  link.hidden = true;
  (doc.body || doc.documentElement)?.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Options page Plugin Center with default-collapsed cards, ZIP import, manual preview, SDK guide, and two-step deletion. */
export function createPluginManagerView({
  root,
  entries,
  store,
  changes,
  sourceDir,
  runtimeDir,
  registry,
  hostVersion,
  manualStore = createLocalManualStore(),
  sdkGuide,
  copyText = defaultCopyText,
  downloadText,
  refreshEntries,
  checkBuiltUpdate,
  onReloadExtension,
  initialTab = 'installed',
  autoReloadDelayMs = 900,
  now = Date.now,
}: Options) {
  const hasReloadHandler = typeof onReloadExtension === 'function';
  const slot = root.querySelector<HTMLElement>('[data-plugin-slot="settings.section"]')!;
  const feedback = root.querySelector<HTMLElement>('[data-plugin-feedback]')!;
  const document = root.ownerDocument;
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const triggerDownload = downloadText ?? ((filename: string, content: string) => defaultDownloadText(document, filename, content));

  let currentEntries: readonly PluginEntry[] = entries;
  const loadedRuntimeVersions = new Map(entries.filter(entry => entry.origin === 'runtime')
    .map(entry => [entry.manifest.id, entry.manifest.version]));
  let bundledSettingsByKey = new Map(currentEntries.map(entry => [settingsKey(entry.manifest.id), entry.manifest.id]));
  const removedIds = new Set<string>();
  const expandedIds = new Set<string>();
  const refreshers = new Map<string, () => void>();
  let renderToken = 0;

  let confirmDeleteId: string | null = null;
  let previewKind: 'plugin' | 'sdk-guide' | null = null;
  let manualPluginId: string | null = null;
  let manualToken = 0;
  let cachedSdkGuideText: string | null = null;
  let needsReload = false;
  let builtUpdateAvailable = false;
  let busy = false;
  let pendingAction: PendingPluginInstall | null = null;
  let knownIds = new Set<string>();
  let knownCommands = new Set<string>();
  let activeTab: 'installed' | 'discover' = registry && initialTab === 'discover' ? 'discover' : 'installed';
  let autoReloadTimer: ReturnType<typeof setTimeout> | null = null;
  const installedVersions = new Map<string, InstalledVersionSnapshot>();
  let itemManualMap = new Map<string, { manualSource?: ManualSourceInfo; hasBuiltManual: boolean; version: string; name: string; origin: ManagedPluginOrigin }>();

  slot.replaceChildren();
  const mainPane = document.createElement('div');
  mainPane.className = 'plugin-manager-main';

  const toolbar = document.createElement('div');
  toolbar.className = 'plugin-manager-toolbar';
  toolbar.hidden = !sourceDir && !runtimeDir && !hasReloadHandler && !refreshEntries;

  const tabsWrap = document.createElement('div');
  tabsWrap.className = 'plugin-manager-tabs';
  tabsWrap.hidden = !registry;
  const installedTabBtn = document.createElement('button');
  installedTabBtn.type = 'button';
  installedTabBtn.className = 'plugin-tab-btn is-active';
  installedTabBtn.dataset.pluginAction = 'tab-installed';
  installedTabBtn.textContent = '已安装';
  const discoverTabBtn = document.createElement('button');
  discoverTabBtn.type = 'button';
  discoverTabBtn.className = 'plugin-tab-btn';
  discoverTabBtn.dataset.pluginAction = 'tab-discover';
  discoverTabBtn.textContent = '发现插件';
  tabsWrap.append(installedTabBtn, discoverTabBtn);

  const toolbarActions = document.createElement('div');
  toolbarActions.className = 'plugin-manager-toolbar-actions';

  const refreshReloadBtn = document.createElement('button');
  refreshReloadBtn.type = 'button';
  refreshReloadBtn.className = 'button button-secondary';
  refreshReloadBtn.dataset.pluginAction = 'refresh-reload';
  refreshReloadBtn.textContent = hasReloadHandler ? '刷新并重载' : '刷新插件';

  const importBtn = document.createElement('button');
  importBtn.type = 'button';
  importBtn.className = 'button button-secondary';
  importBtn.dataset.pluginAction = 'import';
  importBtn.textContent = '导入插件 ZIP';

  const zipInput = document.createElement('input');
  zipInput.type = 'file';
  zipInput.className = 'plugin-manager-file-input';
  zipInput.accept = '.zip,application/zip';
  zipInput.hidden = true;
  zipInput.setAttribute('aria-label', '选择插件压缩包');

  const manualInput = document.createElement('input');
  manualInput.type = 'file';
  manualInput.className = 'plugin-manager-manual-input';
  manualInput.accept = '.md,.markdown,text/markdown';
  manualInput.hidden = true;
  manualInput.setAttribute('aria-label', '选择操作手册文件');

  toolbarActions.append(refreshReloadBtn, importBtn, zipInput, manualInput);
  toolbar.append(tabsWrap, toolbarActions);

  const updateGuide = createPluginUpdateGuide(document, { hasReloadHandler });
  const authBar = document.createElement('div');
  authBar.className = 'plugin-manager-auth-bar';
  authBar.hidden = true;
  const authText = document.createElement('span');
  authText.className = 'plugin-manager-auth-text';
  const authBtn = document.createElement('button');
  authBtn.type = 'button';
  authBtn.className = 'button button-primary';
  authBtn.dataset.pluginAction = 'authorize-pending';
  authBar.append(authText, authBtn);

  const list = document.createElement('div');
  list.className = 'plugin-manager-list';
  const removals = createRemovalList(list, 'manager', now, () => { void renderAll(); });

  const sdkGuideCard = document.createElement('section');
  sdkGuideCard.className = 'plugin-sdk-guide-card';
  sdkGuideCard.setAttribute('aria-label', '插件开发技术文档');
  sdkGuideCard.hidden = !sdkGuide;

  if (sdkGuide) {
    const guideCopy = document.createElement('div');
    guideCopy.className = 'plugin-sdk-guide-copy';

    const guideHead = document.createElement('div');
    guideHead.className = 'plugin-sdk-guide-head';
    const guideTitle = document.createElement('strong');
    guideTitle.textContent = sdkGuide.title;
    guideHead.append(guideTitle);

    const guideVer = formatVersionBadge(sdkGuide.version);
    if (guideVer) {
      const guideVerEl = document.createElement('span');
      guideVerEl.className = 'plugin-manager-version';
      guideVerEl.textContent = guideVer;
      guideHead.append(guideVerEl);
    }

    const sdkBadge = document.createElement('span');
    sdkBadge.className = 'plugin-sdk-guide-badge';
    sdkBadge.textContent = `SDK v${sdkGuide.sdkApiVersion}`;
    guideHead.append(sdkBadge);

    const guideDesc = document.createElement('p');
    guideDesc.className = 'plugin-sdk-guide-desc';
    guideDesc.textContent = '包含接口契约、主题令牌、打包限制与版本更新注释，可直接发给 AI 快速开发或迭代插件。';
    guideCopy.append(guideHead, guideDesc);

    const guideActions = document.createElement('div');
    guideActions.className = 'plugin-sdk-guide-actions';

    const openGuideBtn = document.createElement('button');
    openGuideBtn.type = 'button';
    openGuideBtn.className = 'button button-secondary';
    openGuideBtn.dataset.pluginAction = 'open-sdk-guide';
    openGuideBtn.textContent = '查看文档';

    const copyGuideBtn = document.createElement('button');
    copyGuideBtn.type = 'button';
    copyGuideBtn.className = 'button button-secondary';
    copyGuideBtn.dataset.pluginAction = 'copy-sdk-guide';
    copyGuideBtn.textContent = '复制给 AI';

    const downloadGuideBtn = document.createElement('button');
    downloadGuideBtn.type = 'button';
    downloadGuideBtn.className = 'button button-secondary';
    downloadGuideBtn.dataset.pluginAction = 'download-sdk-guide';
    downloadGuideBtn.textContent = '下载 .md';

    guideActions.append(openGuideBtn, copyGuideBtn, downloadGuideBtn);
    sdkGuideCard.append(guideCopy, guideActions);
  }

  const discoverHost = document.createElement('div');
  discoverHost.hidden = true;

  mainPane.append(toolbar, updateGuide.element, authBar, list, sdkGuideCard, discoverHost);

  const manualPreview = document.createElement('section');
  manualPreview.className = 'manual-preview plugin-manager-manual-preview';
  manualPreview.setAttribute('aria-label', '操作手册预览');
  manualPreview.hidden = true;

  const previewBar = document.createElement('div');
  previewBar.className = 'manual-preview-bar';
  const previewNav = document.createElement('div');
  previewNav.className = 'manual-preview-nav';
  const backBtn = document.createElement('button');
  backBtn.type = 'button';
  backBtn.className = 'manual-preview-back';
  backBtn.dataset.pluginAction = 'close-manual';
  backBtn.textContent = '返回';
  const manualTitle = document.createElement('h3');
  manualTitle.className = 'manual-preview-title';
  const manualVersion = document.createElement('span');
  manualVersion.className = 'manual-preview-version';
  manualVersion.hidden = true;
  previewNav.append(backBtn, manualTitle, manualVersion);

  const previewActions = document.createElement('div');
  previewActions.className = 'manual-preview-actions';
  const manualLinkBtn = document.createElement('button');
  manualLinkBtn.type = 'button';
  manualLinkBtn.className = 'manual-preview-action';
  manualLinkBtn.dataset.pluginAction = 'link-manual';
  manualLinkBtn.textContent = '更换手册';
  const manualUnlinkBtn = document.createElement('button');
  manualUnlinkBtn.type = 'button';
  manualUnlinkBtn.className = 'manual-preview-action manual-preview-action-danger';
  manualUnlinkBtn.dataset.pluginAction = 'unlink-manual';
  manualUnlinkBtn.textContent = '解绑';
  manualUnlinkBtn.hidden = true;
  const sdkCopyBtn = document.createElement('button');
  sdkCopyBtn.type = 'button';
  sdkCopyBtn.className = 'manual-preview-action';
  sdkCopyBtn.dataset.pluginAction = 'copy-sdk-guide';
  sdkCopyBtn.textContent = '复制全文';
  sdkCopyBtn.hidden = true;
  const sdkDownloadBtn = document.createElement('button');
  sdkDownloadBtn.type = 'button';
  sdkDownloadBtn.className = 'manual-preview-action';
  sdkDownloadBtn.dataset.pluginAction = 'download-sdk-guide';
  sdkDownloadBtn.textContent = '下载 .md';
  sdkDownloadBtn.hidden = true;
  previewActions.append(manualLinkBtn, manualUnlinkBtn, sdkCopyBtn, sdkDownloadBtn);
  previewBar.append(previewNav, previewActions);

  const manualPathEl = document.createElement('p');
  manualPathEl.className = 'manual-preview-path';
  const manualBodyEl = document.createElement('div');
  manualBodyEl.className = 'manual-preview-body';
  manualPreview.append(previewBar, manualPathEl, manualBodyEl);

  slot.append(mainPane, manualPreview);

  let manualChoicePluginId: string | null = null;

  function report(message: string, isError = false): void {
    if (signal.aborted) return;
    feedback.hidden = !message;
    feedback.textContent = message;
    feedback.classList.toggle('is-error', isError);
  }

  function clearPendingAuth(): void {
    pendingAction = null;
    authText.textContent = '';
    authBtn.textContent = '';
    authBar.hidden = true;
    const currentKind = updateGuide.getKind();
    if (currentKind === 'pending-auth-compiled' || currentKind === 'pending-auth-source') {
      updateGuide.setState({ kind: needsReload ? 'runtime-update' : builtUpdateAvailable ? 'built-update' : 'ready' });
    }
  }

  function showPendingAuth(pending: PendingPluginInstall): void {
    pendingAction = pending;
    if (pending.kind === 'install-compiled') {
      authText.textContent = pendingRuntimeInstallPrompt(pending.parsed.manifest.name);
      authBtn.textContent = '授权扩展目录并安装';
      updateGuide.setState({
        kind: 'pending-auth-compiled',
        detail: pendingRuntimeInstallPrompt(pending.parsed.manifest.name),
      });
    } else {
      authText.textContent = pendingInstallPrompt(pending.parsed.manifest.name);
      authBtn.textContent = '授权目录并完成导入';
      updateGuide.setState({
        kind: 'pending-auth-source',
        detail: pendingInstallPrompt(pending.parsed.manifest.name),
      });
    }
    authBar.hidden = false;
  }

  function syncToolbar(): void {
    const canRefreshOrReload = Boolean(refreshEntries || checkBuiltUpdate || hasReloadHandler);
    importBtn.disabled = busy || (!sourceDir && !runtimeDir);
    importBtn.hidden = activeTab !== 'installed';
    refreshReloadBtn.hidden = activeTab !== 'installed' || !canRefreshOrReload;
    refreshReloadBtn.disabled = busy;
    if (!busy) {
      if ((needsReload || builtUpdateAvailable) && hasReloadHandler) {
        refreshReloadBtn.textContent = '立即重载生效';
        refreshReloadBtn.className = 'button button-primary';
      } else {
        refreshReloadBtn.textContent = hasReloadHandler ? '刷新并重载' : '刷新插件';
        refreshReloadBtn.className = 'button button-secondary';
      }
    }
    authBtn.disabled = busy;
    installedTabBtn.classList.toggle('is-active', activeTab === 'installed');
    discoverTabBtn.classList.toggle('is-active', activeTab === 'discover');
    installedTabBtn.disabled = busy;
    discoverTabBtn.disabled = busy;
    list.hidden = activeTab !== 'installed';
    sdkGuideCard.hidden = activeTab !== 'installed' || !sdkGuide;
    discoverHost.hidden = activeTab !== 'discover' || !registry;
    updateGuide.setHidden(activeTab !== 'installed');
    updateGuide.setBusy(busy);
    discoverView?.setBusy(busy);
    for (const button of list.querySelectorAll<HTMLButtonElement>('.plugin-removed-actions button')) button.disabled = busy;
  }

  const discoverView = registry
    ? createPluginDiscoverView({
        root: discoverHost,
        repository: registry.repository,
        hostVersion,
        ...(registry.getSource ? { getSource: () => registry.getSource!() } : {}),
        ...(registry.getRepository ? { getRepository: () => registry.getRepository!() } : {}),
        ...(registry.setSource ? { onChangeSource: next => registry.setSource!(next) } : {}),
        getInstalledVersion: id => installedVersions.get(id),
        fetchCatalog: reqSignal => registry.fetchCatalog(reqSignal),
        onInstall: (entry, isUpdate, onProgress) => installFromRegistry(entry, isUpdate, onProgress),
        onPreviewManual: entry => openRegistryManual(entry),
      })
    : null;

  function setActiveTab(tab: 'installed' | 'discover'): void {
    if (!registry && tab === 'discover') return;
    activeTab = tab;
    syncToolbar();
    if (tab === 'discover') discoverView?.activate();
  }

  function setManualVisible(visible: boolean): void {
    mainPane.hidden = visible;
    manualPreview.hidden = !visible;
    if (!visible) {
      manualPluginId = null;
      previewKind = null;
      delete manualPreview.dataset.previewKind;
    } else {
      manualBodyEl.scrollTop = 0;
    }
  }

  function closeManual(): void {
    manualToken += 1;
    setManualVisible(false);
  }

  async function loadSdkGuideContent(): Promise<string> {
    if (!sdkGuide) throw new Error('当前环境未内置插件开发技术文档。');
    if (cachedSdkGuideText !== null) return cachedSdkGuideText;
    const content = await sdkGuide.load();
    signal.throwIfAborted();
    cachedSdkGuideText = content;
    return content;
  }

  async function openSdkGuide(): Promise<void> {
    if (!sdkGuide) return;
    const token = ++manualToken;
    const content = await loadSdkGuideContent();
    if (signal.aborted || token !== manualToken) return;
    previewKind = 'sdk-guide';
    manualPluginId = null;
    manualPreview.dataset.previewKind = 'sdk-guide';
    manualTitle.textContent = `${sdkGuide.title} · SDK v${sdkGuide.sdkApiVersion}`;
    const ver = formatVersionBadge(sdkGuide.version);
    manualVersion.textContent = ver;
    manualVersion.hidden = !ver;
    manualPathEl.textContent = `本地源码：${sdkGuide.localPath}`;
    manualLinkBtn.hidden = true;
    manualUnlinkBtn.hidden = true;
    sdkCopyBtn.hidden = false;
    sdkDownloadBtn.hidden = false;
    renderManualMarkdown(manualBodyEl, content);
    setManualVisible(true);
  }

  async function ensureSourceAccess(pending: Extract<PendingPluginInstall, { kind: 'install' }>): Promise<boolean> {
    if (!sourceDir) throw new Error('当前页面未配置本地源码目录控制器。');
    const access = await ensurePluginSourceWrite(sourceDir);
    if (signal.aborted) return false;
    if (access.status === 'granted') return true;
    if (access.status === 'cancelled') {
      report('已取消目录授权，未改动本地源码目录。');
      return false;
    }
    showPendingAuth(pending);
    return false;
  }

  async function ensureRuntimeAccess(pending: Extract<PendingPluginInstall, { kind: 'install-compiled' }>): Promise<boolean> {
    if (!runtimeDir) throw new Error('当前页面未配置扩展目录控制器，无法安装预编译插件。');
    const access = await runtimeDir.ensureWriteAccess();
    if (signal.aborted) return false;
    if (access.status === 'granted') return true;
    if (access.status === 'cancelled') {
      report('已取消扩展目录授权，未写入插件文件。');
      return false;
    }
    showPendingAuth(pending);
    return false;
  }

  async function executeInstall(parsed: ParsedPluginPackage, file: File): Promise<void> {
    if (!sourceDir) return;
    const result = await installPluginZip({
      file,
      parsed,
      sourceDir,
      existingIds: knownIds,
      existingCommands: knownCommands,
      signal,
    });
    if (signal.aborted) return;
    clearPendingAuth();
    needsReload = true;
    expandedIds.add(result.manifest.id);
    confirmDeleteId = null;
    await renderAll();
    updateGuide.setState({ kind: 'installed-source', detail: installedPluginNotice(result) });
    report(installedPluginNotice(result));
  }

  function scheduleAutoReload(): void {
    if (!hasReloadHandler || signal.aborted) return;
    if (autoReloadTimer !== null) clearTimeout(autoReloadTimer);
    autoReloadTimer = setTimeout(() => {
      autoReloadTimer = null;
      if (!signal.aborted) onReloadExtension?.();
    }, Math.max(0, autoReloadDelayMs));
  }

  async function executeCompiledInstall(
    pending: Extract<PendingPluginInstall, { kind: 'install-compiled' }>,
    onProgress?: (progress: PluginInstallProgress) => void,
  ): Promise<void> {
    if (!runtimeDir) return;
    onProgress?.({ stage: 'installing', percent: 95 });
    const result = await runtimeDir.installCompiledPlugin(pending.parsed, {
      allowOverwrite: pending.allowOverwrite,
      source: pending.source,
      registryRepo: pending.registryRepo,
      signal,
    });
    if (signal.aborted) return;
    clearPendingAuth();
    needsReload = true;
    expandedIds.add(result.manifest.id);
    confirmDeleteId = null;
    await renderAll();
    discoverView?.syncInstalled();
    const shouldAutoReload = Boolean(result.upgraded && hasReloadHandler);
    const noticeText = shouldAutoReload
      ? `已更新「${result.manifest.name}」至 v${result.manifest.version}，即将自动重载 UNK 生效…`
      : installedCompiledPluginNotice(result);
    updateGuide.setState({ kind: 'installed-compiled', detail: noticeText });
    report(noticeText);
    if (shouldAutoReload) {
      onProgress?.({ stage: 'reloading', percent: 100, message: '更新完成，即将自动重载 UNK…' });
      scheduleAutoReload();
    }
  }

  async function installFromRegistry(
    entry: RegistryPluginEntry,
    isUpdate: boolean,
    onProgress?: (progress: PluginInstallProgress) => void,
  ): Promise<void> {
    if (!registry || busy || signal.aborted) return;
    clearPendingAuth();
    busy = true;
    syncToolbar();
    try {
      const zipFile = await registry.downloadPackage(entry, signal, download => {
        onProgress?.({
          stage: 'downloading',
          percent: Math.min(85, Math.round(download.percent * 0.85)),
          loadedBytes: download.loaded,
          totalBytes: download.total,
        });
      });
      if (signal.aborted) return;
      onProgress?.({ stage: 'verifying', percent: 90 });
      const otherCommands = [...knownCommands].filter(cmd => cmd !== entry.slashCommand);
      const parsed = await parsePluginZip(zipFile, {
        existingCommands: otherCommands,
        hostVersion,
        signal,
      });
      if (signal.aborted) return;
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
      const granted = await ensureRuntimeAccess(pending);
      if (!granted) return;
      await executeCompiledInstall(pending, onProgress);
    } catch (err) {
      if (!signal.aborted && !isAbortError(err)) {
        report((err as Error).message || '在线安装插件失败。', true);
      }
    } finally {
      busy = false;
      syncToolbar();
    }
  }

  async function openRegistryManual(entry: RegistryPluginEntry): Promise<void> {
    if (!registry || signal.aborted) return;
    const token = ++manualToken;
    try {
      const content = await registry.fetchManual(entry, signal);
      if (signal.aborted || token !== manualToken) return;
      if (!content) {
        report('该插件暂未提供在线操作手册。');
        return;
      }
      previewKind = 'plugin';
      manualPluginId = null;
      manualPreview.dataset.previewKind = 'plugin';
      manualTitle.textContent = `${entry.name} · 操作手册`;
      const ver = formatVersionBadge(entry.version);
      manualVersion.textContent = ver;
      manualVersion.hidden = !ver;
      manualPathEl.textContent = `在线文档：${entry.manualUrl ?? registry.repository}`;
      manualLinkBtn.hidden = true;
      manualUnlinkBtn.hidden = true;
      sdkCopyBtn.hidden = true;
      sdkDownloadBtn.hidden = true;
      renderManualMarkdown(manualBodyEl, content);
      setManualVisible(true);
    } catch (err) {
      if (!signal.aborted && !isAbortError(err)) {
        report((err as Error).message || '加载在线操作手册失败。', true);
      }
    }
  }

  async function executeDelete(target: { id: string; name: string; bundled: boolean; origin: ManagedPluginOrigin }): Promise<void> {
    const result = await deleteManagedPlugin({
      target,
      store,
      sourceDir,
      runtimeDir,
      manualStore,
      onDeactivate: targetId => { removedIds.add(targetId); },
      now,
      signal,
      assertActive: () => { if (signal.aborted) throw new DOMException('Aborted', 'AbortError'); },
    });
    if (result.needsReload) needsReload = true;
    clearPendingAuth();
    confirmDeleteId = null;
    expandedIds.delete(target.id);
    await renderAll();
    discoverView?.syncInstalled();
    if (result.needsReload) {
      needsReload = true;
      updateGuide.setState({ kind: 'uninstalled-runtime', detail: result.message });
    }
    report(result.message);
  }

  async function openManual(id: string): Promise<void> {
    const entryMeta = itemManualMap.get(id);
    if (!entryMeta) return;
    const token = ++manualToken;
    let loaded = await loadPluginManualContent({
      id,
      manualSource: entryMeta.manualSource,
      manualStore,
      sourceDir,
      signal,
      assertActive: () => { if (token !== manualToken) throw new DOMException('Superseded', 'AbortError'); },
    });
    if (!loaded && entryMeta.origin === 'runtime' && runtimeDir) {
      const runtimeManual = await runtimeDir.readPluginManual(id, undefined, { requestPermission: false }).catch(() => null);
      if (signal.aborted || token !== manualToken) return;
      if (runtimeManual) {
        loaded = { sourceLabel: `扩展目录：${runtimeManual.relativePath}`, content: runtimeManual.content };
      }
    }
    if (signal.aborted || token !== manualToken) return;
    if (!loaded) {
      report('该插件暂未附带操作手册，可点击卡片内的「关联本地手册」选择 Markdown 文件。');
      return;
    }

    previewKind = 'plugin';
    manualPluginId = id;
    manualPreview.dataset.previewKind = 'plugin';
    manualTitle.textContent = `${entryMeta.name} · 操作手册`;
    const ver = formatVersionBadge(entryMeta.version);
    manualVersion.textContent = ver;
    manualVersion.hidden = !ver;
    manualPathEl.textContent = loaded.sourceLabel;
    manualLinkBtn.hidden = false;
    manualUnlinkBtn.hidden = entryMeta.manualSource?.kind !== 'linked';
    sdkCopyBtn.hidden = true;
    sdkDownloadBtn.hidden = true;
    renderManualMarkdown(manualBodyEl, loaded.content);
    setManualVisible(true);
  }

  function startLinkManual(id: string): void {
    if (manualStore.supportsFilePicker()) {
      void (async () => {
        try {
          await manualStore.linkViaPicker(pluginManualKey(id), signal);
          if (signal.aborted) return;
          await renderAll();
          await openManual(id);
        } catch (error) {
          if (!signal.aborted && !isAbortError(error)) {
            report((error as Error).message || '关联本地操作手册失败。', true);
          }
        }
      })();
      return;
    }
    manualChoicePluginId = id;
    manualInput.value = '';
    manualInput.click();
  }

  function buildCard(options: {
    id: string;
    name: string;
    version: string;
    pendingVersion?: string;
    description: string;
    slashCommand?: string;
    status: ManagedPluginStatus;
    bundled: boolean;
    origin: ManagedPluginOrigin;
    onDisk: boolean;
    error?: string;
    manifest?: PluginManifest;
    manualInfo: { manualSource?: ManualSourceInfo; hasBuiltManual: boolean };
  }): { card: HTMLFieldSetElement; controller: CardController } {
    const { id, name, version, pendingVersion, description, slashCommand, status, bundled, origin, onDisk, error, manifest, manualInfo } = options;
    const isExpanded = expandedIds.has(id);

    const card = document.createElement('fieldset');
    card.className = isExpanded ? 'plugin-manager-card is-expanded' : 'plugin-manager-card';
    card.disabled = true;
    card.dataset.pluginId = id;

    const head = document.createElement('div');
    head.className = 'plugin-manager-head';

    const toggleExpand = document.createElement('button');
    toggleExpand.type = 'button';
    toggleExpand.className = 'plugin-manager-toggle';
    toggleExpand.dataset.pluginToggle = id;
    toggleExpand.setAttribute('aria-expanded', String(isExpanded));

    const topLine = document.createElement('div');
    topLine.className = 'plugin-manager-top';
    const titleGroup = document.createElement('div');
    titleGroup.className = 'plugin-manager-title-group';
    const title = document.createElement('strong');
    title.textContent = name;
    titleGroup.append(title);
    const verLabel = formatVersionBadge(version);
    if (verLabel) {
      const verBadge = document.createElement('span');
      verBadge.className = 'plugin-manager-version';
      verBadge.textContent = verLabel;
      titleGroup.append(verBadge);
    }
    if (pendingVersion) {
      const pendingBadge = document.createElement('span');
      pendingBadge.className = 'plugin-manager-version plugin-manager-pending-version';
      const pendingLabel = formatVersionBadge(pendingVersion);
      pendingBadge.textContent = origin === 'runtime' ? `磁盘 ${pendingLabel} · 待重载` : `源码 ${pendingLabel}`;
      titleGroup.append(pendingBadge);
    }
    if (slashCommand) {
      const cmdBadge = document.createElement('small');
      cmdBadge.className = 'plugin-manager-command';
      cmdBadge.textContent = slashCommand;
      titleGroup.append(cmdBadge);
    }

    const headRight = document.createElement('div');
    headRight.className = 'plugin-manager-head-meta';
    const statusEl = document.createElement('span');
    statusEl.className = 'plugin-manager-status';
    statusEl.dataset.status = status;
    statusEl.textContent = pluginStatusLabel(status);
    const chevron = document.createElement('span');
    chevron.className = 'plugin-manager-chevron';
    chevron.setAttribute('aria-hidden', 'true');
    chevron.textContent = '▾';
    headRight.append(statusEl, chevron);
    topLine.append(titleGroup, headRight);

    const summary = document.createElement('p');
    summary.className = 'plugin-manager-summary';
    summary.textContent = description || '暂无功能简介';
    toggleExpand.append(topLine, summary);
    head.append(toggleExpand);

    let enableSwitch: HTMLButtonElement | null = null;
    if (bundled && manifest) {
      enableSwitch = document.createElement('button');
      enableSwitch.type = 'button';
      enableSwitch.className = 'plugin-manager-switch';
      enableSwitch.setAttribute('role', 'switch');
      enableSwitch.setAttribute('aria-label', `启用${name}`);
      head.append(enableSwitch);
    }

    card.append(head);

    if (manualInfo.manualSource) {
      const quick = document.createElement('div');
      quick.className = 'plugin-manager-quick';
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.className = 'plugin-manager-manual-pill';
      pill.dataset.pluginAction = 'open-manual';
      pill.dataset.pluginManualId = id;
      pill.textContent = '操作手册';
      const fileEl = document.createElement('span');
      fileEl.className = 'plugin-manager-manual-file';
      fileEl.textContent = manualInfo.manualSource.fileName;
      quick.append(pill, fileEl);
      card.append(quick);
    }

    const body = document.createElement('div');
    body.className = 'plugin-manager-body';
    body.hidden = !isExpanded;

    const copy = document.createElement('p');
    copy.className = 'plugin-manager-desc';
    copy.textContent = description;
    copy.hidden = !description;
    body.append(copy);

    const meta = document.createElement('p');
    meta.className = 'plugin-meta';
    meta.hidden = !bundled;
    body.append(meta);

    if (origin === 'runtime' || sourceDir) {
      const srcRow = document.createElement('div');
      srcRow.className = 'plugin-manager-kv';
      const srcLabel = document.createElement('span');
      srcLabel.className = 'plugin-manager-kv-label';
      srcLabel.textContent = origin === 'runtime' ? '安装位置' : '源码位置';
      const srcPath = document.createElement('code');
      srcPath.className = 'plugin-manager-source-path';
      srcPath.textContent = origin === 'runtime'
        ? (onDisk ? `plugins/${id}/` : `plugins/${id}/（目录已删除）`)
        : (onDisk ? `src/plugins/${id}/` : `src/plugins/${id}/（目录已删除）`);
      srcRow.append(srcLabel, srcPath);
      body.append(srcRow);
    }

    const manualRow = document.createElement('div');
    manualRow.className = 'plugin-manager-kv';
    const manualLabel = document.createElement('span');
    manualLabel.className = 'plugin-manager-kv-label';
    manualLabel.textContent = '操作手册';
    const manualControl = document.createElement('div');
    manualControl.className = 'plugin-manager-manual-row';
    const manualText = document.createElement('span');
    manualText.className = 'plugin-manager-manual-note';
    manualText.textContent = manualInfo.manualSource ? manualInfo.manualSource.label : '未随包提供（可手动关联本地 .md）';
    const manualBtns = document.createElement('div');
    manualBtns.className = 'plugin-manager-manual-actions';
    if (manualInfo.manualSource) {
      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'plugin-manager-inline-btn plugin-manager-inline-btn-primary';
      openBtn.dataset.pluginAction = 'open-manual';
      openBtn.dataset.pluginManualId = id;
      openBtn.textContent = '打开预览';
      manualBtns.append(openBtn);
    }
    const linkBtn = document.createElement('button');
    linkBtn.type = 'button';
    linkBtn.className = 'plugin-manager-inline-btn';
    linkBtn.dataset.pluginAction = 'link-manual';
    linkBtn.dataset.pluginManualId = id;
    linkBtn.textContent = manualInfo.manualSource ? '更换本地手册' : '关联本地手册';
    manualBtns.append(linkBtn);
    if (manualInfo.manualSource?.kind === 'linked') {
      const unlinkBtn = document.createElement('button');
      unlinkBtn.type = 'button';
      unlinkBtn.className = 'plugin-manager-inline-btn';
      unlinkBtn.dataset.pluginAction = 'unlink-manual';
      unlinkBtn.dataset.pluginManualId = id;
      unlinkBtn.textContent = '解绑';
      manualBtns.append(unlinkBtn);
    }
    manualControl.append(manualText, manualBtns);
    manualRow.append(manualLabel, manualControl);
    body.append(manualRow);

    const grants = document.createElement('div');
    grants.className = 'plugin-grants';
    grants.hidden = !bundled || !(manifest?.permissions.length);
    const controls = (bundled && manifest ? manifest.permissions : []).map(permission => {
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.dataset.permission = permission;
      input.addEventListener('change', () => {
        const checked = input.checked;
        void change(value => {
          const selected = new Set(value.grants);
          if (checked) selected.add(permission);
          else selected.delete(permission);
          value.grants = [...selected];
        });
      }, { signal });
      label.append(input, PLUGIN_PERMISSIONS[permission]);
      grants.append(label);
      return { input, permission };
    });
    body.append(grants);

    if (error) {
      const errEl = document.createElement('p');
      errEl.className = 'plugin-manager-error';
      errEl.textContent = error;
      body.append(errEl);
    }

    const actionsWrap = document.createElement('div');
    actionsWrap.className = 'plugin-card-actions-wrap';

    const actions = document.createElement('div');
    actions.className = 'plugin-card-actions';

    let restoreDefaults: HTMLButtonElement | null = null;
    let clearData: HTMLButtonElement | null = null;
    if (bundled && manifest) {
      restoreDefaults = document.createElement('button');
      restoreDefaults.type = 'button';
      restoreDefaults.className = 'button button-secondary';
      restoreDefaults.textContent = '恢复默认权限';
      restoreDefaults.addEventListener('click', () => {
        void change(value => { value.grants = [...manifest.permissions]; });
      }, { signal });

      clearData = document.createElement('button');
      clearData.type = 'button';
      clearData.className = 'button button-secondary';
      clearData.textContent = '清除插件数据';
      clearData.addEventListener('click', () => {
        if (globalThis.confirm(`清除「${name}」在本机保存的偏好、所有会话的插件草稿和工作台记录？`)) {
          void change();
        }
      }, { signal });
      actions.append(restoreDefaults, clearData);
    }

    const confirmBox = document.createElement('div');
    confirmBox.className = 'plugin-delete-confirm';
    confirmBox.hidden = true;
    const confirmText = document.createElement('p');
    confirmText.className = 'plugin-delete-confirm-text';
    const confirmBtns = document.createElement('div');
    confirmBtns.className = 'plugin-delete-confirm-actions';
    const cancelDeleteBtn = document.createElement('button');
    cancelDeleteBtn.type = 'button';
    cancelDeleteBtn.className = 'button button-secondary';
    cancelDeleteBtn.textContent = '取消';
    const confirmDeleteBtn = document.createElement('button');
    confirmDeleteBtn.type = 'button';
    confirmDeleteBtn.className = 'button button-danger';
    confirmDeleteBtn.textContent = '确认永久删除';
    confirmBtns.append(cancelDeleteBtn, confirmDeleteBtn);
    confirmBox.append(confirmText, confirmBtns);

    const canDelete = Boolean(bundled || sourceDir || (origin === 'runtime' && runtimeDir));

    function syncDeleteConfirm(): void {
      const confirming = Boolean(canDelete && confirmDeleteId === id);
      actions.hidden = confirming;
      confirmBox.hidden = !confirming;
      if (confirming) {
        confirmText.textContent = removalPrompt(name, bundled, origin);
        confirmDeleteBtn.textContent = origin === 'runtime' ? '确认卸载' : '确认删除';
      }
    }

    if (canDelete) {
      const deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = 'button plugin-manager-delete';
      deleteBtn.dataset.pluginAction = 'delete';
      deleteBtn.textContent = origin === 'runtime' ? '卸载插件' : '删除插件';
      deleteBtn.addEventListener('click', () => {
        confirmDeleteId = id;
        expandedIds.add(id);
        card.classList.add('is-expanded');
        body.hidden = false;
        toggleExpand.setAttribute('aria-expanded', 'true');
        syncDeleteConfirm();
      }, { signal });
      actions.append(deleteBtn);

      cancelDeleteBtn.addEventListener('click', () => {
        confirmDeleteId = null;
        syncDeleteConfirm();
      }, { signal });

      confirmDeleteBtn.addEventListener('click', () => {
        confirmDeleteId = null;
        syncDeleteConfirm();
        const target = { id, name, bundled, origin };
        void (async () => {
          if (busy || signal.aborted) return;
          busy = true;
          syncToolbar();
          card.disabled = true;
          try {
            await executeDelete(target);
          } catch (err) {
            if (!signal.aborted && !isAbortError(err)) {
              report((err as Error).message || '删除插件失败。', true);
            }
          } finally {
            busy = false;
            syncToolbar();
            if (!signal.aborted && card.parentNode) card.disabled = false;
          }
        })();
      }, { signal });
    }

    actionsWrap.append(actions, confirmBox);
    body.append(actionsWrap);
    card.append(body);

    toggleExpand.addEventListener('click', () => {
      const next = !expandedIds.has(id);
      if (next) expandedIds.add(id);
      else {
        expandedIds.delete(id);
        if (confirmDeleteId === id) confirmDeleteId = null;
      }
      card.classList.toggle('is-expanded', next);
      body.hidden = !next;
      toggleExpand.setAttribute('aria-expanded', String(next));
      syncDeleteConfirm();
    }, { signal });

    let revision = 0;
    let cardBusy = false;

    async function refresh(): Promise<void> {
      if (signal.aborted || cardBusy) return;
      const token = ++revision;
      if (!bundled || !manifest) {
        syncDeleteConfirm();
        card.disabled = false;
        return;
      }
      try {
        const [value, usage] = await Promise.all([store.settings(manifest), store.inspect(id)]);
        if (token !== revision || signal.aborted) return;
        const effectiveStatus: ManagedPluginStatus = status === 'removed-on-disk'
          ? 'removed-on-disk'
          : value.enabled ? 'loaded' : 'disabled';
        statusEl.dataset.status = effectiveStatus;
        statusEl.textContent = pluginStatusLabel(effectiveStatus);
        if (enableSwitch) {
          enableSwitch.textContent = value.enabled ? '已启用' : '已停用';
          enableSwitch.setAttribute('aria-checked', String(value.enabled));
        }
        for (const { input, permission } of controls) input.checked = value.grants.includes(permission);
        const allGranted = value.grants.length === manifest.permissions.length
          && manifest.permissions.every(permission => value.grants.includes(permission));
        if (restoreDefaults) restoreDefaults.disabled = allGranted;
        if (clearData) clearData.disabled = !usage.usedBytes && !usage.recordBytes && !usage.corrupted;
        meta.textContent = formatPluginPermissionsSummary(value.grants.length, manifest.permissions.length, usage);
        syncDeleteConfirm();
        card.disabled = false;
      } catch (err) {
        if (token !== revision || signal.aborted) return;
        card.disabled = true;
        report(`${name}读取失败。${(err as Error).message}`, true);
      }
    }

    async function change(mutate?: (settings: PluginSettings) => void): Promise<void> {
      if (signal.aborted || cardBusy || !manifest) return;
      cardBusy = true;
      revision++;
      card.disabled = true;
      try {
        if (mutate) await store.configure(manifest, mutate);
        else await store.scoped(id, signal).clear();
        report(mutate ? `${name}设置已保存。` : `${name}本机偏好、草稿和工作台记录已清除。`);
      } catch (err) {
        report(`操作未完成。${(err as Error).message}`, true);
      } finally {
        cardBusy = false;
        void refresh();
      }
    }

    if (enableSwitch) {
      enableSwitch.addEventListener('click', () => {
        const enabled = enableSwitch.getAttribute('aria-checked') !== 'true';
        void change(value => { value.enabled = enabled; });
      }, { signal });
    }

    return { card, controller: { refresh } };
  }

  async function renderAll() {
    if (signal.aborted) return;
    const token = ++renderToken;
    const assertCurrentRender = () => {
      if (signal.aborted || token !== renderToken) throw new DOMException('Render superseded', 'AbortError');
    };
    let catalog;
    try {
      catalog = await loadPluginCatalog({
        entries: currentEntries,
        store,
        sourceDir,
        runtimeDir,
        manualStore,
        isMarkedRemoved: id => removedIds.has(id),
        ignoreSettingsError: true,
        now,
        assertActive: assertCurrentRender,
      });
      assertCurrentRender();
    } catch (error) {
      if (isAbortError(error)) return;
      throw error;
    }

    refreshers.clear();
    itemManualMap.clear();
    installedVersions.clear();
    for (const hidden of catalog.hiddenBundledEntries) removedIds.add(hidden.manifest.id);
    knownIds = catalog.knownIds;
    knownCommands = catalog.knownCommands;
    const cards: HTMLElement[] = [];

    for (const item of catalog.items) {
      installedVersions.set(item.id, { version: item.version, origin: item.origin });
      itemManualMap.set(item.id, {
        ...(item.manualSource ? { manualSource: item.manualSource } : {}),
        hasBuiltManual: item.hasBuiltManual,
        version: item.version,
        name: item.name,
        origin: item.origin,
      });
      const loadedRuntimeVersion = item.origin === 'runtime' ? loadedRuntimeVersions.get(item.id) : undefined;
      const replacedRuntime = loadedRuntimeVersion !== undefined && loadedRuntimeVersion !== item.version;
      const { card, controller } = buildCard({
        id: item.id,
        name: item.name,
        version: loadedRuntimeVersion ?? item.version,
        pendingVersion: replacedRuntime ? item.version : item.pendingVersion,
        description: item.description,
        slashCommand: item.slashCommand,
        status: item.status,
        bundled: item.bundled,
        origin: item.origin,
        onDisk: item.onDisk,
        error: item.error,
        manifest: item.manifest,
        manualInfo: {
          ...(item.manualSource ? { manualSource: item.manualSource } : {}),
          hasBuiltManual: item.hasBuiltManual,
        },
      });
      if (item.bundled) {
        refreshers.set(settingsKey(item.id), () => { void controller.refresh(); });
        refreshers.set(dataKey(item.id), () => { void controller.refresh(); });
      }
      cards.push(card);
      void controller.refresh();
    }

    list.replaceChildren();
    if (!cards.length) {
      const emptyNote = document.createElement('p');
      emptyNote.className = 'plugin-manager-empty';
      emptyNote.textContent = catalog.restorableBundledEntries.length
        ? '已删除内置工作台插件，2 天内可在下方恢复，或点击「导入插件 ZIP」添加新插件。'
        : registry
          ? '当前暂无已安装的工作台插件，可切换「发现插件」直接安装，或点击「导入插件 ZIP」。'
          : (sourceDir || runtimeDir)
            ? '当前暂无已安装的工作台插件，可点击「导入插件 ZIP」添加。'
            : '当前扩展没有内置工作台。';
      list.append(emptyNote);
    } else {
      list.append(...cards);
    }
    removals.render(catalog.restorableBundledEntries);
    discoverView?.syncInstalled();
    syncToolbar();
    return catalog;
  }

  async function refreshPlugins(): Promise<void> {
    if (busy || signal.aborted) return;
    if ((needsReload || builtUpdateAvailable) && hasReloadHandler) {
      onReloadExtension?.();
      return;
    }
    busy = true;
    refreshReloadBtn.textContent = '检查中…';
    syncToolbar();
    try {
      const [nextEntries, builtUpdate] = await Promise.all([
        refreshEntries?.() ?? currentEntries,
        checkBuiltUpdate?.(signal) ?? false,
      ]);
      if (signal.aborted) return;
      const previousRuntime = new Map(currentEntries.filter(entry => entry.origin === 'runtime')
        .map(entry => [entry.manifest.id, entry.manifest.version]));
      const runtimeChanged = nextEntries.some(entry => entry.origin === 'runtime'
        && previousRuntime.get(entry.manifest.id) !== entry.manifest.version);
      if (runtimeChanged) needsReload = true;
      builtUpdateAvailable = builtUpdate;
      currentEntries = nextEntries;
      bundledSettingsByKey = new Map(currentEntries.map(entry => [settingsKey(entry.manifest.id), entry.manifest.id]));
      const catalog = await renderAll();
      if (!catalog || signal.aborted) return;
      const anySourceUpdate = catalog.items.some(item => item.origin === 'bundled' ? item.pendingVersion
        : item.origin === 'disk-source' && item.status === 'pending-reload');
      const anyRuntimeUpdate = catalog.items.some(item => item.origin === 'runtime'
        && (item.pendingVersion || item.status === 'pending-reload'));
      const countMessage = `已刷新插件列表（共 ${catalog.items.length} 个）。`;
      if (builtUpdateAvailable) {
        const detail = `${countMessage}检测到新的构建，正在重新加载扩展以切换至新代码…`;
        updateGuide.setState({ kind: 'built-update', detail });
        report(`${countMessage}检测到新的构建。点击「重新加载扩展」让新代码生效。`);
        if (hasReloadHandler) {
          onReloadExtension?.();
          return;
        }
      } else if (needsReload || anyRuntimeUpdate) {
        const detail = `${countMessage}检测到待重载的插件更新，正在重新加载扩展…`;
        updateGuide.setState({ kind: 'runtime-update', detail });
        report(`${countMessage}点击「重新加载扩展」可使更新生效。`);
        if (hasReloadHandler) {
          onReloadExtension?.();
          return;
        }
      } else if (anySourceUpdate) {
        const detail = `${countMessage}检测到源码版本变化，请先运行 npm run build 完成构建，再点击「刷新并重载」。`;
        updateGuide.setState({ kind: 'source-update', detail });
        report(`${countMessage}检测到源码版本变化。请构建后点击「重新加载扩展」。`);
      } else if (catalog.items.some(item => item.origin === 'bundled')) {
        const detail = `${countMessage}未检测到待重载的新构建；如果刚改过源码请先重新构建，再点击「刷新并重载」。若仍想强制切换请点下方「强制重载扩展」。`;
        updateGuide.setState({ kind: 'ready', expanded: false, detail });
        report(`${countMessage}当前已是最新加载版本（源码修改后需先构建再点「刷新并重载」）。`);
      } else {
        updateGuide.setState({ kind: 'ready', expanded: false, detail: `${countMessage}当前插件均为已加载版本。` });
        report(countMessage);
      }
    } catch (err) {
      if (!signal.aborted && !isAbortError(err)) {
        report((err as Error).message || '刷新插件列表失败。', true);
      }
    } finally {
      busy = false;
      syncToolbar();
    }
  }

  slot.addEventListener('click', event => {
    if (signal.aborted) return;
    const actionEl = (event.target as Element).closest<HTMLElement>('[data-plugin-action]');
    const action = actionEl?.dataset.pluginAction;
    if (!action) return;

    if (action === 'close-manual') { closeManual(); return; }
    if (action === 'tab-installed') { setActiveTab('installed'); return; }
    if (action === 'tab-discover') { setActiveTab('discover'); return; }
    if (action === 'open-sdk-guide') {
      void openSdkGuide().catch(err => {
        if (!signal.aborted && !isAbortError(err)) report((err as Error).message || '打开插件技术文档失败。', true);
      });
      return;
    }
    if (action === 'copy-sdk-guide') {
      void (async () => {
        try {
          const content = await loadSdkGuideContent();
          await copyText(content);
          if (!signal.aborted) report(`已复制「${sdkGuide?.title || '插件开发技术文档'}」完整 Markdown，可直接发给 AI。`);
        } catch (err) {
          if (!signal.aborted && !isAbortError(err)) report((err as Error).message || '复制插件技术文档失败。', true);
        }
      })();
      return;
    }
    if (action === 'download-sdk-guide') {
      void (async () => {
        try {
          const content = await loadSdkGuideContent();
          if (signal.aborted || !sdkGuide) return;
          triggerDownload(sdkGuide.fileName, content);
          report(`已导出 ${sdkGuide.fileName}。`);
        } catch (err) {
          if (!signal.aborted && !isAbortError(err)) report((err as Error).message || '下载插件技术文档失败。', true);
        }
      })();
      return;
    }
    if (action === 'refresh' || action === 'refresh-reload') { void refreshPlugins(); return; }
    if (action === 'reload') { onReloadExtension?.(); return; }
    if (busy) return;

    if (action === 'open-manual') {
      const id = actionEl?.dataset.pluginManualId ?? manualPluginId;
      if (id) {
        void openManual(id).catch(err => {
          if (!signal.aborted && !isAbortError(err)) report((err as Error).message || '打开操作手册失败。', true);
        });
      }
      return;
    }

    if (action === 'link-manual') {
      const id = actionEl?.dataset.pluginManualId ?? manualPluginId;
      if (id) startLinkManual(id);
      return;
    }

    if (action === 'unlink-manual') {
      const id = actionEl?.dataset.pluginManualId ?? manualPluginId;
      if (!id) return;
      void (async () => {
        try {
          await manualStore.unlink(pluginManualKey(id));
          if (signal.aborted) return;
          await renderAll();
          const refreshed = itemManualMap.get(id);
          if (!manualPreview.hidden && previewKind === 'plugin' && refreshed?.hasBuiltManual) {
            await openManual(id);
          } else {
            setManualVisible(false);
            report('已解绑本地操作手册。');
          }
        } catch (err) {
          if (!signal.aborted && !isAbortError(err)) report((err as Error).message || '解绑失败。', true);
        }
      })();
      return;
    }

    if (action === 'import') {
      if (!sourceDir && !runtimeDir) return;
      clearPendingAuth();
      zipInput.value = '';
      zipInput.click();
      return;
    }

    if (action === 'purge-removed' || action === 'restore-bundled') {
      const item = removals.target(actionEl!);
      if (!item) return;
      void (async () => {
        busy = true;
        syncToolbar();
        try {
          const outcome = await applyPluginRemovalAction({
            item,
            action,
            store,
            now,
            signal,
            onRestored: id => { removedIds.delete(id); },
          });
          if (signal.aborted) return;
          await renderAll();
          if (signal.aborted) return;
          report(outcome.message, outcome.isError);
        } catch (err) {
          if (!signal.aborted && !isAbortError(err)) report((err as Error).message || '插件操作失败。', true);
        } finally {
          busy = false;
          syncToolbar();
        }
      })();
      return;
    }

    if (action === 'authorize-pending') {
      const queued = pendingAction;
      if (!queued) return;
      void (async () => {
        busy = true;
        syncToolbar();
        try {
          if (queued.kind === 'install-compiled') {
            const granted = await ensureRuntimeAccess(queued);
            if (!granted) return;
            await executeCompiledInstall(queued);
          } else {
            const granted = await ensureSourceAccess(queued);
            if (!granted) return;
            await executeInstall(queued.parsed, queued.file);
          }
        } catch (err) {
          if (!signal.aborted && !isAbortError(err)) report((err as Error).message || '插件操作失败。', true);
        } finally {
          busy = false;
          syncToolbar();
        }
      })();
    }
  }, { signal });

  zipInput.addEventListener('change', () => {
    const file = zipInput.files?.[0];
    zipInput.value = '';
    if (!file || signal.aborted || (!sourceDir && !runtimeDir)) return;
    void (async () => {
      busy = true;
      syncToolbar();
      try {
        const parsed = await parseAndCheckPluginZip(file, { knownIds, knownCommands, hostVersion, signal });
        if (signal.aborted) return;
        if (parsed.format === 'compiled') {
          const pending: Extract<PendingPluginInstall, { kind: 'install-compiled' }> = {
            kind: 'install-compiled',
            parsed,
            allowOverwrite: false,
            source: 'zip',
          };
          const granted = await ensureRuntimeAccess(pending);
          if (!granted) return;
          await executeCompiledInstall(pending);
          return;
        }
        if (!sourceDir) {
          throw new Error('导入未编译源码 ZIP 需连接项目源码目录；普通用户请安装官方仓库或预编译插件包。');
        }
        const granted = await ensureSourceAccess({ kind: 'install', parsed, file });
        if (!granted) return;
        await executeInstall(parsed, file);
      } catch (err) {
        if (!signal.aborted && !isAbortError(err)) report((err as Error).message || '导入插件压缩包失败。', true);
      } finally {
        busy = false;
        syncToolbar();
      }
    })();
  }, { signal });

  manualInput.addEventListener('change', () => {
    const id = manualChoicePluginId;
    const file = manualInput.files?.[0];
    manualChoicePluginId = null;
    manualInput.value = '';
    if (!id || !file || signal.aborted) return;
    void (async () => {
      try {
        await manualStore.linkFromFile(pluginManualKey(id), file, signal);
        if (signal.aborted) return;
        await renderAll();
        await openManual(id);
      } catch (err) {
        if (!signal.aborted && !isAbortError(err)) report((err as Error).message || '关联本地操作手册失败。', true);
      }
    })();
  }, { signal });

  function changed(items: Record<string, chrome.storage.StorageChange>, area: string) {
    if (area !== 'local' || signal.aborted) return;
    let needsFullRender = false;
    for (const [key, change] of Object.entries(items)) {
      const bundledId = bundledSettingsByKey.get(key);
      if (!bundledId) continue;
      const oldSettings = change.oldValue as Partial<PluginSettings> | undefined;
      const newSettings = change.newValue as Partial<PluginSettings> | undefined;
      const wasRemoved = Boolean(oldSettings?.removed) || removedIds.has(bundledId);
      const nowRemoved = Boolean(newSettings?.removed);
      if (wasRemoved !== nowRemoved || oldSettings?.removedAt !== newSettings?.removedAt) {
        if (nowRemoved) removedIds.add(bundledId);
        else removedIds.delete(bundledId);
        needsFullRender = true;
      }
    }
    if (needsFullRender) {
      void renderAll();
  if (checkBuiltUpdate) {
    void checkBuiltUpdate(signal).then(hasUpdate => {
      if (!hasUpdate || signal.aborted) return;
      builtUpdateAvailable = true;
      if (updateGuide.getKind() === 'ready') {
        updateGuide.setState({ kind: 'built-update' });
      }
      syncToolbar();
    }).catch(() => {});
  }
      return;
    }
    const pending = new Set<() => void>();
    for (const key of Object.keys(items)) {
      const refresh = refreshers.get(key);
      if (refresh) pending.add(refresh);
    }
    for (const refresh of pending) refresh();
  }
  changes.addListener(changed);

  void renderAll();
  if (activeTab === 'discover') {
    discoverView?.activate();
  }
  if (checkBuiltUpdate) {
    void checkBuiltUpdate(signal).then(hasUpdate => {
      if (!hasUpdate || signal.aborted) return;
      builtUpdateAvailable = true;
      if (updateGuide.getKind() === 'ready') {
        updateGuide.setState({ kind: 'built-update' });
      }
      syncToolbar();
    }).catch(() => {});
  }

  return {
    setActiveTab(tab: 'installed' | 'discover') {
      if (signal.aborted) return;
      setActiveTab(tab);
    },
    dispose() {
      if (autoReloadTimer !== null) {
        clearTimeout(autoReloadTimer);
        autoReloadTimer = null;
      }
      discoverView?.dispose();
      lifetime.abort();
      removals.clear();
      changes.removeListener(changed);
    },
  };
}
