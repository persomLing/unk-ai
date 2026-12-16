import type { UnzipFileInfo } from 'fflate';
type PackageBytes = Uint8Array<ArrayBuffer>;
type PermissionField = 'permissions' | 'host_permissions' | 'optional_permissions' | 'optional_host_permissions';
type ManifestField = typeof MANIFEST_ACCESS_FIELDS[number];
type InjectedScript = { js?: string[]; css?: string[]; matches?: string[]; world?: string; run_at?: string; all_frames?: boolean; match_about_blank?: boolean; match_origin_as_fallback?: boolean };
type UpdateManifest = Partial<Record<PermissionField, readonly string[]>> & Partial<Record<ManifestField, unknown>> & {
  name: string; version: string; manifest_version: number; key?: string; update_url?: string;
  background?: { service_worker?: string }; options_ui?: { page?: string }; side_panel?: { default_path?: string };
  content_scripts?: readonly InjectedScript[];
};
export type UpdateEntry = [name: string, bytes: PackageBytes];
type UpdateRuntime = Pick<typeof chrome.runtime, 'getManifest' | 'getURL'>;
interface Snapshot { name: string; bytes: PackageBytes; previous?: ArrayBuffer }
type ResolvedFile = { directory: FileSystemDirectoryHandle; filename: string; file: FileSystemFileHandle };

import { Unzip, UnzipInflate, unzipSync } from 'fflate';
import { awaitWithTimeout } from '../utils/abortable.ts';

const BUILD_ROOTS = new Set(['_locales', 'assets', 'content', 'icons', 'pdfjs', 'src', 'third-party']);
const RELEASE_FILES = new Set(['RELEASE-NOTES.md', 'RELEASE-INFO.json', 'USER-GUIDE.html']);
const MAX_FILE_SIZE = 12 * 1024 * 1024;
const MAX_TOTAL_SIZE = 48 * 1024 * 1024;
const MAX_ENTRIES = 1800;
// Keep each synchronous DEFLATE step small enough to bound temporary output,
// even when an entry advertises a much smaller size than its data produces.
const INFLATE_INPUT_BYTES = 4096;
const MANIFEST_ACCESS_FIELDS = [
  'content_security_policy', 'externally_connectable', 'web_accessible_resources',
  'sandbox', 'cross_origin_embedder_policy', 'cross_origin_opener_policy',
  'oauth2', 'declarative_net_request', 'natively_connectable', 'webview',
  'chrome_url_overrides', 'chrome_settings_overrides', 'devtools_page',
] as const;
const DEVICE_NAME = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i;
const IO = { timeoutMs: 12000, message: '等待安装目录读写超时。' };
const decoder = new TextDecoder('utf-8', { fatal: true });
const disk = <T>(pending: T): Promise<Awaited<T>> => awaitWithTimeout(pending, IO);

function safeParts(name: string): string[] {
  const parts = name.replace(/\/$/, '').split('/');
  if (name.length > 200 || parts.length > 8 || parts.some(part => !/^[a-z0-9_][a-z0-9_.-]*$/i.test(part)
    || part.endsWith('.') || DEVICE_NAME.test(part) || part === '__proto__')) throw new Error('安装包含有不安全的文件路径。');
  return parts;
}

function sameJson(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object'
    || Array.isArray(left) !== Array.isArray(right)) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length
    && keys.every(key => Object.hasOwn(right, key) && sameJson((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]));
}

function scriptScope(script: InjectedScript) {
  const { js, css, matches, world = 'ISOLATED', run_at = 'document_idle',
    all_frames = false, match_about_blank = false, match_origin_as_fallback = false, ...filters } = script;
  return { ...filters, world, run_at, all_frames, match_about_blank, match_origin_as_fallback };
}

function unchangedAccess(installed: UpdateManifest, incoming: UpdateManifest): boolean {
  for (const key of ['permissions', 'host_permissions', 'optional_permissions', 'optional_host_permissions'] as const) {
    const existing = new Set(installed[key] || []);
    if (!Array.isArray(incoming[key] ?? []) || (incoming[key] || []).some(value => !existing.has(value))) return false;
  }
  if (!MANIFEST_ACCESS_FIELDS.every(key => sameJson(installed[key], incoming[key]))) return false;
  return Array.isArray(incoming.content_scripts ?? []) && (incoming.content_scripts || []).every(script =>
    script && Array.isArray(script.matches) && (installed.content_scripts || []).some(previous =>
      sameJson(scriptScope(script), scriptScope(previous)) && script.matches!.every(value => previous.matches!.includes(value))));
}

function readPackage(bytes: Uint8Array): Record<string, PackageBytes> {
  const directory = new Map<string, UnzipFileInfo & { keep: boolean }>();
  const seen = new Set<string>();
  let declaredTotal = 0;
  // Inspect the ZIP directory without inflating. Compare it with the stream's
  // local entries before copying any output into installed-file buffers.
  unzipSync(bytes, { filter(file) {
    const name = file.name.toLowerCase(), parts = safeParts(file.name);
    if (seen.has(name) || seen.size >= MAX_ENTRIES || file.originalSize > MAX_FILE_SIZE) throw new Error('安装包文件数量或大小无效。');
    seen.add(name);
    declaredTotal += file.originalSize;
    if (declaredTotal > MAX_TOTAL_SIZE) throw new Error('安装包解压大小超出限制。');
    const releaseFile = RELEASE_FILES.has(file.name);
    const directoryEntry = file.name.endsWith('/');
    if (!releaseFile && file.name !== 'manifest.json' && file.name !== 'service-worker.js'
      && (!BUILD_ROOTS.has(parts[0]!) || (!directoryEntry && parts.length === 1))) {
      throw new Error('安装包包含无法识别的扩展文件。');
    }
    directory.set(file.name, { ...file, keep: !releaseFile && !directoryEntry });
    return false;
  } });
  const files: Record<string, PackageBytes> = Object.create(null);
  let actualTotal = 0;
  let completed = 0;
  const stream = new Unzip(file => {
    const expected = directory.get(file.name);
    if (!expected || expected.compression !== file.compression
      || (file.size !== undefined && (file.size !== expected.size || file.originalSize !== expected.originalSize))) {
      throw new Error('安装包文件信息不一致。');
    }
    directory.delete(file.name);
    let size = 0;
    const output = expected.keep ? new Uint8Array(expected.originalSize) : null;
    file.ondata = (error, chunk, final) => {
      if (error) throw error;
      const nextSize = size + chunk.byteLength;
      actualTotal += chunk.byteLength;
      if (nextSize > expected.originalSize || nextSize > MAX_FILE_SIZE || actualTotal > MAX_TOTAL_SIZE) {
        throw new Error('安装包实际解压大小超出限制。');
      }
      output?.set(chunk, size);
      size = nextSize;
      if (final) {
        if (size !== expected.originalSize) throw new Error('安装包实际文件大小与声明不一致。');
        if (output) files[file.name] = output;
        completed += 1;
      }
    };
    file.start();
  });
  stream.register(UnzipInflate);
  for (let offset = 0; offset < bytes.length; offset += INFLATE_INPUT_BYTES) {
    const end = Math.min(bytes.length, offset + INFLATE_INPUT_BYTES);
    stream.push(bytes.subarray(offset, end), end === bytes.length);
  }
  if (completed !== seen.size || directory.size) throw new Error('安装包文件不完整。');
  return files;
}

export function unpackUpdate(bytes: Uint8Array, version: string, installed: UpdateManifest): UpdateEntry[] {
  const files = readPackage(bytes);
  const incoming: UpdateManifest | undefined = files['manifest.json'] && JSON.parse(decoder.decode(files['manifest.json']!));
  if (!incoming || incoming.manifest_version !== 3 || incoming.version !== version || incoming.name !== installed.name
    || incoming.key !== installed.key || incoming.update_url !== installed.update_url || !unchangedAccess(installed, incoming)) {
    throw new Error('安装包的版本、身份或权限与当前安装不一致。请从版本说明查看安装步骤。');
  }
  const required = [incoming.background?.service_worker, incoming.options_ui?.page, incoming.side_panel?.default_path,
    ...(incoming.content_scripts || []).flatMap(script => [...(script.js || []), ...(script.css || [])])];
  for (const path of required) {
    if (typeof path !== 'string' || !Object.hasOwn(files, path) || !files[path]!.byteLength) throw new Error('安装包缺少必需的扩展文件。');
  }
  const entries = Object.entries(files);
  return entries.filter(([name]) => name !== 'manifest.json').concat([['manifest.json', files['manifest.json']!]]);
}

async function fileAt(root: FileSystemDirectoryHandle, name: string, create: boolean): Promise<ResolvedFile> {
  const parts = safeParts(name), filename = parts.pop()!;
  let directory = root;
  for (const part of parts) directory = await disk(directory.getDirectoryHandle(part, { create }));
  return { directory, filename, file: await disk(directory.getFileHandle(filename, { create })) };
}

async function put(file: FileSystemFileHandle, bytes: PackageBytes | ArrayBuffer): Promise<void> {
  const opening = file.createWritable({ mode: 'exclusive' } as FileSystemCreateWritableOptions);
  let writer;
  try { writer = await disk(opening); }
  catch (error) { void opening.then(late => late.abort()).catch(() => {}); throw error; }
  try {
    await disk(writer.write(bytes));
    await disk(writer.close());
  } catch (error) {
    await disk(writer.abort()).catch(() => {});
    throw error;
  }
}

type IterableDir = FileSystemDirectoryHandle & {
  entries?: () => AsyncIterable<[string, { kind: 'file' | 'directory' }]>;
};

function errorName(error: unknown): string {
  return error && typeof error === 'object' && typeof (error as { name?: unknown }).name === 'string'
    ? (error as { name: string }).name
    : '';
}

async function findMatchingChildDirectory(root: FileSystemDirectoryHandle, installed: UpdateManifest): Promise<string | null> {
  const entries = (root as IterableDir).entries;
  if (typeof entries !== 'function') return null;
  const deadline = Date.now() + 2500;
  let scanned = 0;
  let fallbackCandidate: string | null = null;
  try {
    for await (const [name, handle] of entries.call(root)) {
      if (scanned >= 24 || Date.now() > deadline) break;
      scanned += 1;
      if (handle.kind !== 'directory' || !name || name.startsWith('.')) continue;
      try {
        const child = await awaitWithTimeout(root.getDirectoryHandle(name, { create: false }), { timeoutMs: 600 });
        const fileHandle = await awaitWithTimeout(child.getFileHandle('manifest.json', { create: false }), { timeoutMs: 600 });
        const file = await awaitWithTimeout(fileHandle.getFile(), { timeoutMs: 600 });
        if (file.size > 128 * 1024) continue;
        const parsed = JSON.parse(await awaitWithTimeout(file.text(), { timeoutMs: 600 })) as Partial<UpdateManifest>;
        if (parsed.manifest_version === 3 && parsed.name === installed.name) {
          if (parsed.version === installed.version) return name;
          if (!fallbackCandidate) fallbackCandidate = name;
        }
      } catch {
        /* Ignore unreadable or non-extension child directories. */
      }
    }
  } catch {
    /* Ignore directory iteration failures. */
  }
  return fallbackCandidate;
}

export async function verifyInstallDirectory(root: FileSystemDirectoryHandle, runtime: UpdateRuntime, { fetchImpl = fetch }: { fetchImpl?: typeof fetch } = {}): Promise<void> {
  const installed = runtime.getManifest() as UpdateManifest;
  let manifest: UpdateManifest;
  try {
    const { file } = await fileAt(root, 'manifest.json', false);
    const current = await disk(file.getFile());
    if (current.size > 128 * 1024) throw new Error('manifest size');
    manifest = JSON.parse(await disk(current.text()));
  } catch (error) {
    const kind = errorName(error);
    if (kind === 'NotFoundError') {
      const child = await findMatchingChildDirectory(root, installed);
      if (child) {
        throw new Error(`所选文件夹不含 manifest.json，请重新选择里面的「${child}」文件夹（Chrome 当前加载的扩展目录）。`);
      }
      throw new Error('所选文件夹不含 manifest.json，请选择 Chrome 当前加载的扩展文件夹（可在 chrome://extensions 查看来源路径）。');
    }
    if (kind === 'NotAllowedError' || kind === 'SecurityError') {
      throw new Error('没有读取所选目录的权限，请重新选择 Chrome 当前加载的扩展文件夹并允许访问。');
    }
    if (kind === 'TimeoutError') {
      throw new Error('读取所选目录中的 manifest.json 超时，请重试。');
    }
    throw new Error('所选目录中的 manifest.json 无法解析，请选择 Chrome 当前加载的扩展文件夹。');
  }
  if (manifest.manifest_version !== 3 || manifest.name !== installed.name) {
    throw new Error('所选目录不是当前扩展目录，请选择 Chrome 当前加载的扩展文件夹。');
  }
  if (manifest.version !== installed.version) {
    throw new Error(`所选目录版本（v${manifest.version}）与当前运行版本（v${installed.version}）不一致，请选择 Chrome 当前加载的扩展文件夹。`);
  }
  const marker = `unk-ai-update-${crypto.randomUUID()}.txt`;
  const bytes = new TextEncoder().encode(crypto.randomUUID());
  let created = false;
  try {
    const { file } = await fileAt(root, marker, true);
    created = true;
    await put(file, bytes);
    const signal = AbortSignal.timeout(4500);
    const response = await disk(fetchImpl(runtime.getURL(marker), { cache: 'no-store', signal }));
    if (!response.ok || await disk(response.text()) !== decoder.decode(bytes)) throw new Error('directory mismatch');
  } catch (error) {
    const kind = errorName(error);
    if (kind === 'NotAllowedError' || kind === 'SecurityError') {
      throw new Error('没有写入所选扩展目录的权限，请重新授权或更换目录。');
    }
    const child = await findMatchingChildDirectory(root, installed);
    if (child) {
      throw new Error(`此文件夹不是 Chrome 当前加载的扩展目录，请改选里面的「${child}」文件夹。`);
    }
    throw new Error('无法确认此文件夹是 Chrome 当前加载的扩展目录。可在 chrome://extensions 查看 UNK AI 来源路径。');
  } finally {
    if (created) await disk(root.removeEntry(marker)).catch(() => {});
  }
}

export async function writeUnpackedUpdate(root: FileSystemDirectoryHandle, entries: readonly UpdateEntry[]): Promise<void> {
  let backupSize = 0;
  const snapshots: Snapshot[] = [];
  for (const [name, bytes] of entries) {
    try {
      const { file } = await fileAt(root, name, false);
      const previous = await disk(file.getFile());
      backupSize += previous.size;
      if (backupSize > MAX_TOTAL_SIZE) throw new Error('当前安装需要备份的文件过大。');
      snapshots.push({ name, bytes, previous: await disk(previous.arrayBuffer()) });
    } catch (error) {
      if ((error as Error | null | undefined)?.name !== 'NotFoundError') throw error;
      snapshots.push({ name, bytes });
    }
  }
  const applied: (ResolvedFile & { previous?: ArrayBuffer })[] = [];
  try {
    for (const snapshot of snapshots) {
      const location = await fileAt(root, snapshot.name, true);
      applied.push({ ...location, previous: snapshot.previous });
      await put(location.file, snapshot.bytes);
    }
  } catch (error) {
    let restored = true;
    for (const item of applied.reverse()) {
      try {
        if (item.previous) await put(item.file, item.previous);
        else await disk(item.directory.removeEntry(item.filename));
      } catch { restored = false; }
    }
    if (!restored || (error as Error | null | undefined)?.name === 'TimeoutError') throw new Error('安装目录写入结果需要核对。请解压已校验的新版安装包到原目录后重新加载。');
    throw new Error('浏览器未能写入安装目录，已回退本次写入。可以下载安装包手动更新。');
  }
}
