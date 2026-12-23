import { PLUGIN_PERMISSIONS } from '../../../types/plugin-sdk.ts';
import type { MirrorSource } from '../../../utils/mirror-source.ts';
import { mirrorSourceLabel, normalizeMirrorSource } from '../../../utils/mirror-source.ts';
import type { RegistryPluginEntry } from './plugin-registry.ts';
import { filterRegistryPlugins, isHostVersionCompatible } from './plugin-registry.ts';
import { compareSemver } from './plugin-package.ts';

export interface InstalledVersionSnapshot {
  version: string;
  origin: 'bundled' | 'runtime' | 'disk-source';
}

export interface PluginInstallProgress {
  stage: 'downloading' | 'verifying' | 'installing' | 'reloading';
  percent: number;
  loadedBytes?: number;
  totalBytes?: number;
  message?: string;
}

export interface PluginDiscoverViewOptions {
  root: HTMLElement;
  repository: string;
  hostVersion?: string;
  getSource?: () => MirrorSource;
  getRepository?: () => string;
  onChangeSource?: (source: MirrorSource) => Promise<void>;
  getInstalledVersion(id: string): InstalledVersionSnapshot | undefined;
  fetchCatalog(signal?: AbortSignal): Promise<{ repository?: string; updatedAt: string; plugins: readonly RegistryPluginEntry[] }>;
  onInstall(
    entry: RegistryPluginEntry,
    isUpdate: boolean,
    onProgress?: (progress: PluginInstallProgress) => void,
  ): Promise<void>;
  onPreviewManual(entry: RegistryPluginEntry): Promise<void>;
}

interface ProgressNodes {
  button: HTMLButtonElement;
  label: HTMLElement;
  meta: HTMLElement;
  track: HTMLElement;
  fill: HTMLElement;
  isUpdate: boolean;
}

function formatByteCount(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  return `${Math.max(0.1, bytes / 1024).toFixed(1)} KiB`;
}

function progressButtonLabel(progress: PluginInstallProgress | null, isUpdate: boolean): string {
  if (!progress) return isUpdate ? '更新中...' : '安装中...';
  switch (progress.stage) {
    case 'downloading': return `下载中 ${progress.percent}%`;
    case 'verifying': return '校验中...';
    case 'installing': return '写入中...';
    case 'reloading': return '即将重载...';
  }
}

function progressStageLabel(progress: PluginInstallProgress): string {
  if (progress.message) return progress.message;
  switch (progress.stage) {
    case 'downloading': return '正在下载插件包…';
    case 'verifying': return '正在校验插件包…';
    case 'installing': return '正在写入扩展目录…';
    case 'reloading': return '更新完成，即将自动重载 UNK…';
  }
}

function progressMetaText(progress: PluginInstallProgress): string {
  const pct = `${Math.max(0, Math.min(100, Math.round(progress.percent)))}%`;
  if (
    progress.stage === 'downloading'
    && typeof progress.loadedBytes === 'number'
    && typeof progress.totalBytes === 'number'
    && progress.totalBytes > 0
  ) {
    return `${formatByteCount(progress.loadedBytes)} / ${formatByteCount(progress.totalBytes)} · ${pct}`;
  }
  return pct;
}

/** Shared discover/search pane for browsing and installing plugins from Gitee or GitHub registry. */
export function createPluginDiscoverView({
  root,
  repository,
  hostVersion,
  getSource,
  getRepository,
  onChangeSource,
  getInstalledVersion,
  fetchCatalog,
  onInstall,
  onPreviewManual,
}: PluginDiscoverViewOptions) {
  const doc = root.ownerDocument;
  const lifetime = new AbortController();
  const { signal } = lifetime;

  root.replaceChildren();
  root.classList.add('plugin-discover-pane');

  const controls = doc.createElement('div');
  controls.className = 'plugin-discover-controls';

  const searchInput = doc.createElement('input');
  searchInput.type = 'search';
  searchInput.className = 'plugin-discover-search';
  searchInput.placeholder = '搜索插件名称、功能、标签或命令（如 /notes）';
  searchInput.setAttribute('aria-label', '搜索插件仓库');

  let sourceSelect: HTMLSelectElement | null = null;
  if (getSource && onChangeSource) {
    sourceSelect = doc.createElement('select');
    sourceSelect.className = 'plugin-discover-source';
    sourceSelect.setAttribute('aria-label', '插件下载源');
    for (const [value, label] of [['gitee', 'Gitee 源（默认）'], ['github', 'GitHub 源']] as const) {
      const opt = doc.createElement('option');
      opt.value = value;
      opt.textContent = label;
      sourceSelect.append(opt);
    }
    sourceSelect.value = getSource();
    controls.append(searchInput, sourceSelect);
  } else {
    controls.append(searchInput);
  }

  const refreshBtn = doc.createElement('button');
  refreshBtn.type = 'button';
  refreshBtn.className = 'button button-secondary plugin-discover-refresh';
  refreshBtn.textContent = '刷新目录';

  controls.append(refreshBtn);

  const activeSourceLabel = () => (getSource ? mirrorSourceLabel(getSource()) : 'GitHub');
  const activeRepoName = () => (getRepository ? getRepository() : repository);

  const metaLine = doc.createElement('p');
  metaLine.className = 'plugin-discover-meta';
  metaLine.textContent = `${activeSourceLabel()} 插件仓库：${activeRepoName()}`;

  const statusLine = doc.createElement('p');
  statusLine.className = 'plugin-discover-status';
  statusLine.hidden = true;

  const list = doc.createElement('div');
  list.className = 'plugin-discover-list';

  root.append(controls, metaLine, statusLine, list);

  let catalog: readonly RegistryPluginEntry[] = [];
  let loadedOnce = false;
  let loading = false;
  let activeFetch: AbortController | null = null;
  let busyPluginId: string | null = null;
  let activeProgress: PluginInstallProgress | null = null;
  let activeProgressNodes: ProgressNodes | null = null;
  let globalBusy = false;

  function applyProgressToNodes(nodes: ProgressNodes, progress: PluginInstallProgress): void {
    const clamped = Math.max(0, Math.min(100, Math.round(progress.percent)));
    nodes.button.textContent = progressButtonLabel(progress, nodes.isUpdate);
    nodes.label.textContent = progressStageLabel(progress);
    nodes.meta.textContent = progressMetaText(progress);
    nodes.track.setAttribute('aria-valuenow', String(clamped));
    if (nodes.fill.style) {
      nodes.fill.style.transform = `scaleX(${(clamped / 100).toFixed(4)})`;
    }
    nodes.fill.dataset.percent = String(clamped);
  }

  function setStatus(text: string, isError = false): void {
    statusLine.hidden = !text;
    statusLine.textContent = text;
    statusLine.classList.toggle('is-error', isError);
  }

  function render(): void {
    list.replaceChildren();
    activeProgressNodes = null;
    refreshBtn.disabled = loading || globalBusy || Boolean(busyPluginId);
    if (sourceSelect) {
      sourceSelect.disabled = loading || globalBusy || Boolean(busyPluginId);
      if (getSource) sourceSelect.value = getSource();
    }

    if (loading && !loadedOnce) {
      const note = doc.createElement('p');
      note.className = 'plugin-discover-empty';
      note.textContent = `正在从 ${activeSourceLabel()} 拉取插件目录...`;
      list.append(note);
      return;
    }

    const matches = filterRegistryPlugins(catalog, searchInput.value);
    if (!matches.length) {
      const note = doc.createElement('p');
      note.className = 'plugin-discover-empty';
      note.textContent = catalog.length
        ? '未找到匹配的插件，请更换关键词。'
        : loadedOnce
          ? '插件仓库暂无可安装的插件。'
          : '点击「刷新目录」加载官方插件目录。';
      list.append(note);
      return;
    }

    for (const item of matches) {
      const card = doc.createElement('article');
      card.className = 'plugin-discover-card';
      card.dataset.registryPlugin = item.id;

      const head = doc.createElement('div');
      head.className = 'plugin-discover-card-head';

      const titleGroup = doc.createElement('div');
      titleGroup.className = 'plugin-discover-title-group';
      const title = doc.createElement('strong');
      title.textContent = item.name;
      const version = doc.createElement('span');
      version.className = 'plugin-discover-badge';
      version.textContent = `v${item.version}`;
      titleGroup.append(title, version);
      if (item.slashCommand) {
        const cmd = doc.createElement('span');
        cmd.className = 'plugin-discover-cmd';
        cmd.textContent = item.slashCommand;
        titleGroup.append(cmd);
      }

      const actions = doc.createElement('div');
      actions.className = 'plugin-discover-actions';

      if (item.manualUrl) {
        const manualBtn = doc.createElement('button');
        manualBtn.type = 'button';
        manualBtn.className = 'button button-secondary';
        manualBtn.textContent = '查看手册';
        manualBtn.disabled = globalBusy || Boolean(busyPluginId);
        manualBtn.addEventListener('click', () => {
          void onPreviewManual(item);
        }, { signal });
        actions.append(manualBtn);
      }

      const installed = getInstalledVersion(item.id);
      const compatible = isHostVersionCompatible(hostVersion, item.minHostVersion);
      let hasUpdate = false;
      let upToDate = false;
      if (installed) {
        try {
          hasUpdate = compareSemver(item.version, installed.version) > 0;
          upToDate = !hasUpdate;
        } catch {
          hasUpdate = false;
          upToDate = true;
        }
      }

      const installBtn = doc.createElement('button');
      installBtn.type = 'button';
      installBtn.className = hasUpdate || (!installed && compatible) ? 'button button-primary' : 'button button-secondary';
      installBtn.dataset.registryAction = hasUpdate ? 'update' : 'install';

      if (!compatible) {
        installBtn.textContent = `需 UNK AI v${item.minHostVersion}+`;
        installBtn.disabled = true;
      } else if (busyPluginId === item.id) {
        installBtn.textContent = progressButtonLabel(activeProgress, hasUpdate);
        installBtn.disabled = true;
      } else if (upToDate) {
        installBtn.textContent = installed?.origin === 'bundled' ? '已在源码中内置' : `已安装 v${installed!.version}`;
        installBtn.disabled = true;
      } else if (hasUpdate && installed?.origin === 'bundled') {
        installBtn.textContent = '源码内置版本优先';
        installBtn.disabled = true;
      } else if (hasUpdate) {
        installBtn.textContent = `更新至 v${item.version}`;
        installBtn.disabled = globalBusy || Boolean(busyPluginId);
      } else {
        installBtn.textContent = '安装';
        installBtn.disabled = globalBusy || Boolean(busyPluginId);
      }

      installBtn.addEventListener('click', () => {
        if (busyPluginId || globalBusy) return;
        busyPluginId = item.id;
        activeProgress = {
          stage: 'downloading',
          percent: 0,
          loadedBytes: 0,
          totalBytes: item.size,
        };
        render();
        const reportProgress = (progress: PluginInstallProgress) => {
          if (signal.aborted || busyPluginId !== item.id) return;
          activeProgress = progress;
          if (activeProgressNodes) {
            applyProgressToNodes(activeProgressNodes, progress);
          } else {
            render();
          }
        };
        void onInstall(item, hasUpdate, reportProgress).finally(() => {
          if (busyPluginId === item.id) {
            busyPluginId = null;
            activeProgress = null;
            activeProgressNodes = null;
          }
          if (!signal.aborted) render();
        });
      }, { signal });

      actions.append(installBtn);
      head.append(titleGroup, actions);

      const summary = doc.createElement('p');
      summary.className = 'plugin-discover-summary';
      summary.textContent = item.summary;

      const infoRow = doc.createElement('div');
      infoRow.className = 'plugin-discover-tags';
      for (const tag of item.tags) {
        const tagEl = doc.createElement('span');
        tagEl.className = 'plugin-discover-tag';
        tagEl.textContent = tag;
        infoRow.append(tagEl);
      }
      const compatTag = doc.createElement('span');
      compatTag.className = 'plugin-discover-tag';
      compatTag.textContent = `兼容 UNK AI v${item.minHostVersion}+`;
      infoRow.append(compatTag);

      card.append(head);

      if (busyPluginId === item.id && activeProgress) {
        const progressBox = doc.createElement('div');
        progressBox.className = 'plugin-discover-progress';
        progressBox.dataset.pluginProgress = item.id;
        const progressHead = doc.createElement('div');
        progressHead.className = 'plugin-discover-progress-head';
        const progressLabel = doc.createElement('span');
        progressLabel.className = 'plugin-discover-progress-label';
        const progressMeta = doc.createElement('span');
        progressMeta.className = 'plugin-discover-progress-meta';
        progressHead.append(progressLabel, progressMeta);
        const progressTrack = doc.createElement('div');
        progressTrack.className = 'plugin-discover-progress-track';
        progressTrack.setAttribute('role', 'progressbar');
        progressTrack.setAttribute('aria-valuemin', '0');
        progressTrack.setAttribute('aria-valuemax', '100');
        const progressFill = doc.createElement('div');
        progressFill.className = 'plugin-discover-progress-fill';
        progressTrack.append(progressFill);
        progressBox.append(progressHead, progressTrack);
        card.append(progressBox);
        activeProgressNodes = {
          button: installBtn,
          label: progressLabel,
          meta: progressMeta,
          track: progressTrack,
          fill: progressFill,
          isUpdate: hasUpdate,
        };
        applyProgressToNodes(activeProgressNodes, activeProgress);
      }

      card.append(summary, infoRow);

      if (item.permissions.length) {
        const permEl = doc.createElement('p');
        permEl.className = 'plugin-discover-perms';
        permEl.textContent = `权限：${item.permissions.map(p => PLUGIN_PERMISSIONS[p] || p).join(' · ')}`;
        card.append(permEl);
      }

      if (item.changelog) {
        const logEl = doc.createElement('p');
        logEl.className = 'plugin-discover-changelog';
        logEl.textContent = `更新说明：${item.changelog}`;
        card.append(logEl);
      }

      list.append(card);
    }
  }

  async function refresh({ force = false } = {}): Promise<void> {
    if (signal.aborted) return;
    if (loading && !force) return;
    activeFetch?.abort();
    const controller = new AbortController();
    activeFetch = controller;
    const combined = AbortSignal.any([signal, controller.signal]);
    loading = true;
    setStatus('');
    render();
    try {
      const docResult = await fetchCatalog(combined);
      if (combined.aborted || activeFetch !== controller) return;
      catalog = docResult.plugins;
      loadedOnce = true;
      metaLine.textContent = `${activeSourceLabel()} 插件仓库：${docResult.repository ?? activeRepoName()} · 共 ${catalog.length} 个插件`;
    } catch (error) {
      if (combined.aborted || (error as { name?: string })?.name === 'AbortError') return;
      setStatus((error as Error).message || '加载插件目录失败，可尝试刷新或使用本地「导入插件 ZIP」。', true);
    } finally {
      if (activeFetch === controller) {
        activeFetch = null;
        loading = false;
        if (!signal.aborted) render();
      }
    }
  }

  searchInput.addEventListener('input', () => { render(); }, { signal });
  refreshBtn.addEventListener('click', () => { void refresh({ force: true }); }, { signal });
  if (sourceSelect && onChangeSource) {
    sourceSelect.addEventListener('change', () => {
      const next = normalizeMirrorSource(sourceSelect!.value);
      loadedOnce = false;
      catalog = [];
      void onChangeSource(next).then(() => {
        metaLine.textContent = `${mirrorSourceLabel(next)} 插件仓库：${getRepository ? getRepository() : repository}`;
        return refresh({ force: true });
      }).catch(error => {
        if (!signal.aborted) setStatus((error as Error).message || '切换下载源失败。', true);
      });
    }, { signal });
  }

  return {
    activate() {
      if (!loadedOnce && !loading) {
        void refresh();
      } else {
        render();
      }
    },
    refresh: () => refresh({ force: true }),
    setBusy(busy: boolean) {
      globalBusy = busy;
      if (!signal.aborted) render();
    },
    syncInstalled() {
      if (!signal.aborted) render();
    },
    dispose() {
      activeFetch?.abort();
      lifetime.abort();
    },
  };
}
