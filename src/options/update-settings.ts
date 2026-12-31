import type { GitHubUpdate } from './github-update.ts';
import type { ExtensionDirectoryStore } from '../utils/extension-directory-store.ts';
import type { MirrorSource } from '../utils/mirror-source.ts';
import type { NativeHelperStatus } from '../utils/native-helper-client.ts';
import type { UpdateEntry } from './unpacked-update.ts';

type UpdateWindow = {
  showDirectoryPicker?: (options: { id: string; mode: 'readwrite' }) => Promise<FileSystemDirectoryHandle>;
  navigator: Pick<Navigator, 'locks'>;
  addEventListener: Window['addEventListener'];
  removeEventListener: Window['removeEventListener'];
};

interface UpdateSettingsOptions {
  root: HTMLElement;
  runtime: Pick<typeof chrome.runtime, 'getManifest' | 'getURL' | 'reload'>;
  win?: UpdateWindow;
  directoryStore?: ExtensionDirectoryStore;
  probeHelper?: () => Promise<NativeHelperStatus | null>;
  getHelperDirectory?: (displayName: string) => FileSystemDirectoryHandle;
  checkUpdate?: (version: string, options?: { signal?: AbortSignal; source?: MirrorSource }) => Promise<Readonly<GitHubUpdate> | null>;
  fetchArchive?: typeof fetchUpdateArchive;
  unpackArchive?: typeof unpackUpdate;
  verifyDirectory?: typeof verifyInstallDirectory;
  writeUpdate?: typeof writeUnpackedUpdate;
}

import {
  EXTENSION_DIRECTORY_CHANGED_EVENT,
  EXTENSION_DIRECTORY_PICKER_ID,
  createDefaultExtensionDirectoryStore,
} from '../utils/extension-directory-store.ts';
import {
  DEFAULT_MIRROR_SOURCE,
  MIRROR_SOURCE_STORAGE_KEY,
  mainRepoReleasesUrl,
  mainRepoWebUrl,
  mirrorSourceLabel,
  normalizeMirrorSource,
  readMirrorSource,
  saveMirrorSource,
} from '../utils/mirror-source.ts';
import { createNativeDirectoryHandle, probeNativeHelper } from '../utils/native-helper-client.ts';
import { checkExtensionUpdate, fetchUpdateArchive } from './github-update.ts';
import { unpackUpdate, verifyInstallDirectory, writeUnpackedUpdate } from './unpacked-update.ts';

const SEMVER_PATTERN = /^(?:0|[1-9][0-9]{0,4})\.(?:0|[1-9][0-9]{0,4})\.(?:0|[1-9][0-9]{0,4})$/;

function compareSemver(left: string | null | undefined, right: string | null | undefined): number | null {
  if (typeof left !== 'string' || typeof right !== 'string') return null;
  if (!SEMVER_PATTERN.test(left) || !SEMVER_PATTERN.test(right)) return null;
  const a = left.split('.').map(Number);
  const b = right.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i]! - b[i]!;
  }
  return 0;
}

export function installUpdateSettings({
  root,
  runtime,
  win = window,
  directoryStore = createDefaultExtensionDirectoryStore(),
  probeHelper = () => probeNativeHelper(),
  getHelperDirectory = displayName => createNativeDirectoryHandle('extension', displayName),
  checkUpdate = checkExtensionUpdate,
  fetchArchive = fetchUpdateArchive,
  unpackArchive = unpackUpdate,
  verifyDirectory = verifyInstallDirectory,
  writeUpdate = writeUnpackedUpdate,
}: UpdateSettingsOptions): () => void {
  const installed = runtime.getManifest() as chrome.runtime.ManifestV3;
  const checkButton = root.querySelector<HTMLButtonElement>('#check-extension-update')!;
  const installButton = root.querySelector<HTMLButtonElement>('#install-extension-update')!;
  const defaultInstallLabel = installButton.textContent?.trim() || '更新并重启';
  const downloadLink = root.querySelector<HTMLAnchorElement>('#download-extension-update')!;
  const notesLink = root.querySelector<HTMLAnchorElement>('#extension-release-notes')!;
  const repoLink = root.querySelector<HTMLAnchorElement>('#extension-repo-link');
  const sourceSelect = root.querySelector<HTMLSelectElement>('#extension-update-source');
  const feedback = root.querySelector<HTMLElement>('#extension-update-status')!;
  const hasLocks = Boolean(win.navigator?.locks);
  const hasPicker = typeof win.showDirectoryPicker === 'function';
  const lifetime = new AbortController();
  let busy = false;
  let update: GitHubUpdate | null = null;
  let currentSource: MirrorSource = DEFAULT_MIRROR_SOURCE;
  let directoryRefreshId = 0;
  let helperState: NativeHelperStatus | null = null;
  let directoryState = { configured: false, granted: false, name: '' };

  const canInstallNow = () => hasLocks && (Boolean(helperState) || hasPicker);
  const pendingDiskVersion = () => {
    const diskVer = helperState?.installedVersion;
    return diskVer && (compareSemver(diskVer, installed.version) ?? 0) > 0 ? diskVer : null;
  };

  root.querySelector<HTMLElement>('#extension-installed-version')!.textContent = `v${installed.version}`;

  function status(message: string, kind = '') {
    if (lifetime.signal.aborted) return;
    feedback.textContent = message;
    feedback.className = `inline-feedback ${kind}`.trim();
    feedback.hidden = !message;
  }

  function paint() {
    if (lifetime.signal.aborted) return;
    const installable = canInstallNow();
    const diskPending = pendingDiskVersion();
    checkButton.disabled = busy;
    installButton.disabled = busy;
    if (sourceSelect) {
      sourceSelect.disabled = busy;
      sourceSelect.value = currentSource;
    }
    installButton.hidden = !diskPending && (!update || !installable);
    installButton.textContent = diskPending ? `立即重载到 v${diskPending}` : defaultInstallLabel;
    downloadLink.hidden = !update;
    notesLink.href = update?.notesUrl || mainRepoReleasesUrl(currentSource);
    if (repoLink) {
      repoLink.href = mainRepoWebUrl(currentSource);
      repoLink.textContent = `${mirrorSourceLabel(currentSource)} 仓库`;
    }
    if (update) downloadLink.href = update.url;
    else downloadLink.removeAttribute('href');
  }

  async function refreshDirectoryState() {
    if (lifetime.signal.aborted) return;
    const refreshId = ++directoryRefreshId;
    const helper = await probeHelper().catch(() => null);
    if (lifetime.signal.aborted || refreshId !== directoryRefreshId) return;
    helperState = helper;
    if (helper) {
      const diskPending = pendingDiskVersion();
      if (diskPending && !busy && !update) {
        status(`本机助手已写入 v${diskPending}，点击“立即重载到 v${diskPending}”即可切换，无需重新下载。`, 'success');
      }
      paint();
      return;
    }
    if (!hasPicker) {
      directoryState = { configured: false, granted: false, name: '' };
      paint();
      return;
    }
    try {
      const handle = await directoryStore.readHandle();
      if (lifetime.signal.aborted || refreshId !== directoryRefreshId) return;
      if (!handle) {
        directoryState = { configured: false, granted: false, name: '' };
      } else {
        const perm = await directoryStore.queryPermission(handle, false);
        if (lifetime.signal.aborted || refreshId !== directoryRefreshId) return;
        directoryState = {
          configured: true,
          granted: perm === 'granted',
          name: handle.name || '扩展目录',
        };
      }
    } catch {
      if (lifetime.signal.aborted || refreshId !== directoryRefreshId) return;
      directoryState = { configured: false, granted: false, name: '' };
    }
    paint();
  }

  async function check() {
    if (busy) return;
    busy = true;
    update = null;
    paint();
    status(`正在检查 ${mirrorSourceLabel(currentSource)} 发布版本…`);
    try {
      const [latest] = await Promise.all([
        checkUpdate(installed.version, { signal: lifetime.signal, source: currentSource }),
        refreshDirectoryState().catch(() => {}),
      ]);
      lifetime.signal.throwIfAborted();
      const diskPending = pendingDiskVersion();
      if (diskPending) {
        const remoteNewerThanDisk = Boolean(latest && (compareSemver(latest.version, diskPending) ?? 0) > 0);
        update = remoteNewerThanDisk ? latest : null;
        if (remoteNewerThanDisk && latest) {
          status(`本机助手已写入 v${diskPending}，远程有更新的 v${latest.version}。请先点击“立即重载到 v${diskPending}”完成切换，再更新到 v${latest.version}。`, 'success');
        } else {
          status(`本机助手已写入最新版本 v${diskPending}，点击“立即重载到 v${diskPending}”即可生效，无需重新下载。`, 'success');
        }
      } else {
        update = latest;
        if (!update) status('已是最新正式版本。', 'success');
        else if (!canInstallNow()) status(`发现 v${update.version}。可以下载新版安装包。`, 'success');
        else if (helperState) {
          status(`发现 v${update.version}。点击“更新并重启”即可自动更新，无需选择文件夹。`, 'success');
        } else if (directoryState.configured && directoryState.granted) {
          status(`发现 v${update.version}。已记住扩展目录「${directoryState.name}」，点击“更新并重启”即可直接更新。`, 'success');
        } else if (directoryState.configured) {
          status(`发现 v${update.version}。已记住扩展目录「${directoryState.name}」，点击“更新并重启”并确认一次授权即可更新。`, 'success');
        } else {
          status(`发现 v${update.version}。首次更新时请选择 Chrome 当前加载的扩展文件夹，之后会自动记住。`, 'success');
        }
      }
    } catch (error) {
      if ((error as Error | null | undefined)?.name === 'AbortError') return;
      status((error as Error | null | undefined)?.name === 'TimeoutError' ? '检查更新超时，请稍后重试。' : (error as Error).message || '无法检查更新。', 'error');
    } finally {
      busy = false;
      if (!lifetime.signal.aborted) paint();
    }
  }

  const guardClose = (event: BeforeUnloadEvent) => { event.preventDefault(); };

  async function install() {
    if (busy) return;
    const immediateDiskPending = pendingDiskVersion();
    if (immediateDiskPending) {
      status(`正在重新加载扩展以切换到 v${immediateDiskPending}…`, 'success');
      runtime.reload();
      return;
    }
    if (!hasLocks || !update) return;
    const selected = update;
    busy = true;
    paint();
    try {
      if (!helperState) {
        helperState = await probeHelper().catch(() => null);
        lifetime.signal.throwIfAborted();
      }
      const probedDiskPending = pendingDiskVersion();
      if (probedDiskPending) {
        status(`正在重新加载扩展以切换到 v${probedDiskPending}…`, 'success');
        runtime.reload();
        return;
      }
      if (!canInstallNow()) return;

      let directory: FileSystemDirectoryHandle | null = null;
      let fromSaved = false;
      let fromHelper = false;

      if (helperState) {
        directory = getHelperDirectory(helperState.extensionDir);
        fromHelper = true;
      } else {
        const saved = await directoryStore.readHandle().catch(() => null);
        lifetime.signal.throwIfAborted();
        if (saved) {
          const initialPerm = await directoryStore.queryPermission(saved, false);
          lifetime.signal.throwIfAborted();
          if (initialPerm === 'granted') {
            directory = saved;
            fromSaved = true;
          } else if (initialPerm === 'prompt') {
            const nextPerm = await directoryStore.queryPermission(saved, true);
            lifetime.signal.throwIfAborted();
            if (nextPerm !== 'granted') {
              throw new Error('未获得扩展目录的读写权限，请重新点击并允许编辑。');
            }
            directory = saved;
            fromSaved = true;
          }
        }
        if (!directory) {
          const picked = await win.showDirectoryPicker!({ id: EXTENSION_DIRECTORY_PICKER_ID, mode: 'readwrite' });
          lifetime.signal.throwIfAborted();
          const perm = await directoryStore.queryPermission(picked, true);
          lifetime.signal.throwIfAborted();
          if (perm !== 'granted') throw new Error('未获得所选扩展目录的读写权限。');
          directory = picked;
        }
      }

      const targetDirectory = directory;
      await win.navigator.locks.request('unk-ai-extension-update', { ifAvailable: true }, async lock => {
        if (!lock) throw new Error('另一个设置页正在更新扩展。');
        status(fromHelper
          ? '正在核对本机助手配置的扩展目录…'
          : fromSaved ? '正在核对已记住的扩展目录…' : '正在核对 Chrome 当前加载的目录…');
        try {
          await verifyDirectory(targetDirectory, runtime);
        } catch (error) {
          if (fromHelper) {
            throw new Error(`Chrome 当前加载的不是本机助手目录（${helperState?.extensionDir || ''}）：${(error as Error).message}`);
          }
          if (fromSaved) {
            await directoryStore.clearHandle().catch(() => {});
            directoryRefreshId += 1;
            directoryState = { configured: false, granted: false, name: '' };
            throw new Error(`${(error as Error).message} 已清除旧目录记录，请再次点击“更新并重启”重新选择扩展目录。`);
          }
          throw error;
        }
        lifetime.signal.throwIfAborted();
        if (!fromHelper && !fromSaved) {
          await directoryStore.writeHandle(targetDirectory).catch(() => {});
          lifetime.signal.throwIfAborted();
        }
        if (!fromHelper) {
          directoryRefreshId += 1;
          directoryState = { configured: true, granted: true, name: targetDirectory.name || '扩展目录' };
        }

        status('正在下载并校验安装包…');
        const bytes: Uint8Array = await fetchArchive(selected, { signal: lifetime.signal });
        const entries: UpdateEntry[] = unpackArchive(bytes, selected.version, installed);
        lifetime.signal.throwIfAborted();

        win.addEventListener('beforeunload', guardClose);
        try {
          status(`正在安装 v${selected.version}，请保持设置页打开。`);
          await writeUpdate(targetDirectory, entries);
        } finally { win.removeEventListener('beforeunload', guardClose); }
        lifetime.signal.throwIfAborted();
        status(`已写入 v${selected.version}，正在重新加载扩展。`, 'success');
        runtime.reload();
      });
    } catch (error) {
      const name = (error as Error | null | undefined)?.name;
      if (name === 'AbortError') status('已取消更新。');
      else status(name === 'TimeoutError' ? '更新等待超时，可以下载安装包手动更新。' : (error as Error).message || '安装更新失败。', 'error');
    } finally {
      busy = false;
      if (!lifetime.signal.aborted) paint();
    }
  }

  const onDirectoryChanged = () => { void refreshDirectoryState(); };
  const onWindowFocus = () => { void refreshDirectoryState(); };
  const onSourceChange = () => {
    if (busy || !sourceSelect) return;
    currentSource = normalizeMirrorSource(sourceSelect.value);
    update = null;
    status('');
    paint();
    void saveMirrorSource(currentSource).catch(() => {});
  };
  const onStorageChanged = (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => {
    if (lifetime.signal.aborted || areaName !== 'local' || !Object.hasOwn(changes, MIRROR_SOURCE_STORAGE_KEY)) return;
    const next = normalizeMirrorSource(changes[MIRROR_SOURCE_STORAGE_KEY]?.newValue);
    if (next === currentSource) return;
    currentSource = next;
    if (!busy) update = null;
    paint();
  };

  checkButton.addEventListener('click', check);
  installButton.addEventListener('click', install);
  sourceSelect?.addEventListener('change', onSourceChange);
  globalThis.chrome?.storage?.onChanged?.addListener(onStorageChanged);
  win.addEventListener(EXTENSION_DIRECTORY_CHANGED_EVENT, onDirectoryChanged);
  win.addEventListener('focus', onWindowFocus);
  paint();
  void readMirrorSource().then(saved => {
    if (lifetime.signal.aborted || saved === currentSource) return;
    currentSource = saved;
    paint();
  });
  void refreshDirectoryState();

  return () => {
    lifetime.abort();
    checkButton.removeEventListener('click', check);
    installButton.removeEventListener('click', install);
    sourceSelect?.removeEventListener('change', onSourceChange);
    globalThis.chrome?.storage?.onChanged?.removeListener(onStorageChanged);
    win.removeEventListener(EXTENSION_DIRECTORY_CHANGED_EVENT, onDirectoryChanged);
    win.removeEventListener('focus', onWindowFocus);
  };
}
