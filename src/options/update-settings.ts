import type { GitHubUpdate } from './github-update.ts';
import type { ExtensionDirectoryStore } from '../utils/extension-directory-store.ts';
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
  checkUpdate?: typeof checkGitHubUpdate;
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
import { checkGitHubUpdate, fetchUpdateArchive, RELEASES_URL } from './github-update.ts';
import { unpackUpdate, verifyInstallDirectory, writeUnpackedUpdate } from './unpacked-update.ts';

export function installUpdateSettings({
  root,
  runtime,
  win = window,
  directoryStore = createDefaultExtensionDirectoryStore(),
  checkUpdate = checkGitHubUpdate,
  fetchArchive = fetchUpdateArchive,
  unpackArchive = unpackUpdate,
  verifyDirectory = verifyInstallDirectory,
  writeUpdate = writeUnpackedUpdate,
}: UpdateSettingsOptions): () => void {
  const installed = runtime.getManifest() as chrome.runtime.ManifestV3;
  const checkButton = root.querySelector<HTMLButtonElement>('#check-extension-update')!;
  const installButton = root.querySelector<HTMLButtonElement>('#install-extension-update')!;
  const bindButton = root.querySelector<HTMLButtonElement>('#bind-extension-directory');
  const downloadLink = root.querySelector<HTMLAnchorElement>('#download-extension-update')!;
  const notesLink = root.querySelector<HTMLAnchorElement>('#extension-release-notes')!;
  const directoryStatus = root.querySelector<HTMLElement>('#extension-directory-status');
  const feedback = root.querySelector<HTMLElement>('#extension-update-status')!;
  const canInstall = typeof win.showDirectoryPicker === 'function' && Boolean(win.navigator?.locks);
  const lifetime = new AbortController();
  let busy = false;
  let update: GitHubUpdate | null = null;
  let directoryRefreshId = 0;
  let directoryState = { configured: false, granted: false, name: '' };

  root.querySelector<HTMLElement>('#extension-installed-version')!.textContent = `v${installed.version}`;
  notesLink.href = RELEASES_URL;

  function status(message: string, kind = '') {
    if (lifetime.signal.aborted) return;
    feedback.textContent = message;
    feedback.className = `inline-feedback ${kind}`.trim();
    feedback.hidden = !message;
  }

  function paint() {
    if (lifetime.signal.aborted) return;
    checkButton.disabled = busy;
    installButton.disabled = busy;
    installButton.hidden = !update || !canInstall;
    if (bindButton) {
      bindButton.hidden = !canInstall;
      bindButton.disabled = busy;
      bindButton.textContent = directoryState.configured ? '更换目录' : '绑定扩展目录';
    }
    if (directoryStatus) {
      directoryStatus.hidden = !canInstall;
      if (directoryState.configured && directoryState.granted) {
        directoryStatus.textContent = `已记住扩展目录：${directoryState.name}（更新时可直接覆写）`;
      } else if (directoryState.configured) {
        directoryStatus.textContent = `已记住扩展目录：${directoryState.name}（更新时确认一次授权即可）`;
      } else {
        directoryStatus.textContent = '尚未绑定扩展目录，首次更新时选择一次即可记住。';
      }
    }
    downloadLink.hidden = !update;
    notesLink.href = update?.notesUrl || RELEASES_URL;
    if (update) downloadLink.href = update.url;
    else downloadLink.removeAttribute('href');
  }

  async function refreshDirectoryState() {
    if (!canInstall || lifetime.signal.aborted) return;
    const refreshId = ++directoryRefreshId;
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
    status('正在检查 GitHub 发布版本…');
    try {
      const [latest] = await Promise.all([
        checkUpdate(installed.version, { signal: lifetime.signal }),
        refreshDirectoryState().catch(() => {}),
      ]);
      lifetime.signal.throwIfAborted();
      update = latest;
      if (!update) status('已是最新正式版本。', 'success');
      else if (!canInstall) status(`发现 v${update.version}。可以下载新版安装包。`, 'success');
      else if (directoryState.configured && directoryState.granted) {
        status(`发现 v${update.version}。已记住扩展目录「${directoryState.name}」，点击“更新并重启”即可直接更新。`, 'success');
      } else if (directoryState.configured) {
        status(`发现 v${update.version}。已记住扩展目录「${directoryState.name}」，点击“更新并重启”并确认一次授权即可更新。`, 'success');
      } else {
        status(`发现 v${update.version}。首次更新时请选择 Chrome 当前加载的扩展文件夹，之后会自动记住。`, 'success');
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

  async function bindDirectory() {
    if (busy || !canInstall) return;
    busy = true;
    paint();
    try {
      const picked = await win.showDirectoryPicker!({ id: EXTENSION_DIRECTORY_PICKER_ID, mode: 'readwrite' });
      lifetime.signal.throwIfAborted();
      const perm = await directoryStore.queryPermission(picked, true);
      lifetime.signal.throwIfAborted();
      if (perm !== 'granted') throw new Error('未获得所选扩展目录的读写权限。');
      await win.navigator.locks.request('unk-ai-extension-update', { ifAvailable: true }, async lock => {
        if (!lock) throw new Error('另一个设置页正在更新扩展。');
        status('正在核对 Chrome 当前加载的目录…');
        await verifyDirectory(picked, runtime);
        lifetime.signal.throwIfAborted();
        await directoryStore.writeHandle(picked);
        lifetime.signal.throwIfAborted();
        directoryRefreshId += 1;
        directoryState = { configured: true, granted: true, name: picked.name || '扩展目录' };
        status(`已记住扩展目录「${directoryState.name}」，后续点击“更新并重启”可直接更新。`, 'success');
      });
    } catch (error) {
      const name = (error as Error | null | undefined)?.name;
      if (name === 'AbortError') status('已取消选择目录。');
      else if (name === 'TimeoutError') status('核对目录超时，请重试。', 'error');
      else status((error as Error).message || '绑定扩展目录失败。', 'error');
    } finally {
      busy = false;
      if (!lifetime.signal.aborted) paint();
    }
  }

  async function install() {
    if (busy || !canInstall || !update) return;
    const selected = update;
    busy = true;
    paint();
    try {
      let directory: FileSystemDirectoryHandle | null = null;
      let fromSaved = false;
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
            throw new Error('未获得扩展目录的读写权限，请重新点击并允许编辑，或点击“更换目录”。');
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

      const targetDirectory = directory;
      await win.navigator.locks.request('unk-ai-extension-update', { ifAvailable: true }, async lock => {
        if (!lock) throw new Error('另一个设置页正在更新扩展。');
        status(fromSaved ? '正在核对已记住的扩展目录…' : '正在核对 Chrome 当前加载的目录…');
        try {
          await verifyDirectory(targetDirectory, runtime);
        } catch (error) {
          if (fromSaved) {
            await directoryStore.clearHandle().catch(() => {});
            directoryRefreshId += 1;
            directoryState = { configured: false, granted: false, name: '' };
            throw new Error(`${(error as Error).message} 已清除旧目录记录，请再次点击“更新并重启”重新选择扩展目录。`);
          }
          throw error;
        }
        lifetime.signal.throwIfAborted();
        if (!fromSaved) {
          await directoryStore.writeHandle(targetDirectory).catch(() => {});
          lifetime.signal.throwIfAborted();
        }
        directoryRefreshId += 1;
        directoryState = { configured: true, granted: true, name: targetDirectory.name || '扩展目录' };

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

  checkButton.addEventListener('click', check);
  installButton.addEventListener('click', install);
  bindButton?.addEventListener('click', bindDirectory);
  win.addEventListener(EXTENSION_DIRECTORY_CHANGED_EVENT, onDirectoryChanged);
  win.addEventListener('focus', onWindowFocus);
  paint();
  void refreshDirectoryState();

  return () => {
    lifetime.abort();
    checkButton.removeEventListener('click', check);
    installButton.removeEventListener('click', install);
    bindButton?.removeEventListener('click', bindDirectory);
    win.removeEventListener(EXTENSION_DIRECTORY_CHANGED_EVENT, onDirectoryChanged);
    win.removeEventListener('focus', onWindowFocus);
  };
}
