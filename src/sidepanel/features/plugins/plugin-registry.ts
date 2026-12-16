import { PLUGIN_PERMISSIONS } from '../../../types/plugin-sdk.ts';
import type { PluginManifest, PluginPermission } from '../../../types/plugin-sdk.ts';
import type { PluginCompatibility } from '../../../types/domain.ts';
import { awaitWithAbort } from '../../../utils/abortable.ts';
import { MAX_MANUAL_BYTES, normalizeManualText } from '../../core/manual-preview.ts';
import { validPluginId } from './plugin-context.ts';
import { resolvePluginCompatibility } from './plugin-compatibility.ts';
import { MAX_ZIP_BYTES, compareSemver } from './plugin-package.ts';

export const DEFAULT_PLUGIN_REGISTRY_REPO = 'persomLing/unk-ai-plugins';
export const DEFAULT_PLUGIN_REGISTRY_URL = `https://raw.githubusercontent.com/${DEFAULT_PLUGIN_REGISTRY_REPO}/main/registry.json`;
export const REGISTRY_MAX_BYTES = 512 * 1024;

const REPO_PATTERN = /^[\w.-]+\/[\w.-]+$/;
const SEMVER_PATTERN = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/i;
const DOWNLOAD_REDIRECT_ORIGINS = new Set([
  'https://github.com',
  'https://release-assets.githubusercontent.com',
  'https://objects.githubusercontent.com',
]);

export interface RegistryPluginEntry {
  id: string;
  name: string;
  version: string;
  summary: string;
  tags: readonly string[];
  author: string;
  apiVersion: 1;
  minHostVersion: string;
  icon: string;
  slashCommand?: string;
  compatibility: Required<PluginCompatibility>;
  permissions: readonly PluginPermission[];
  manualUrl?: string;
  downloadUrl: string;
  size: number;
  sha256: string;
  publishedAt: string;
  changelog: string;
}

export interface PluginRegistryDocument {
  schemaVersion: 1;
  repository: string;
  updatedAt: string;
  plugins: readonly RegistryPluginEntry[];
}

export function registryCompatibilityMatches(entry: Pick<RegistryPluginEntry, 'compatibility'>, manifest: PluginManifest): boolean {
  try {
    const actual = resolvePluginCompatibility(manifest.compatibility);
    return actual.multiTabCompare === entry.compatibility.multiTabCompare
      && actual.promptOptimize === entry.compatibility.promptOptimize
      && actual.skills === entry.compatibility.skills;
  } catch { return false; }
}

export interface PluginRegistryClient {
  readonly repository: string;
  fetchCatalog(signal?: AbortSignal): Promise<PluginRegistryDocument>;
  downloadPackage(entry: RegistryPluginEntry, signal?: AbortSignal): Promise<{ name: string; size: number; arrayBuffer(): Promise<ArrayBuffer> }>;
  fetchManual(entry: RegistryPluginEntry, signal?: AbortSignal): Promise<string | null>;
}

async function readBoundedBytes(response: Response, limit: number, signal: AbortSignal, errorMessage: string): Promise<Uint8Array<ArrayBuffer>> {
  const declared = Number(response.headers.get('Content-Length'));
  if (!response.body || (Number.isFinite(declared) && declared > limit)) {
    throw new Error(errorMessage);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await awaitWithAbort(reader.read(), signal);
      if (done) break;
      total += value.byteLength;
      if (total > limit) throw new Error(errorMessage);
      chunks.push(value);
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function isHostVersionCompatible(hostVersion: string | undefined, minHostVersion: string): boolean {
  if (!hostVersion || !SEMVER_PATTERN.test(hostVersion)) return true;
  if (!SEMVER_PATTERN.test(minHostVersion)) return false;
  return compareSemver(hostVersion, minHostVersion) >= 0;
}

export function parsePluginRegistry(raw: unknown): PluginRegistryDocument {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('插件仓库索引格式无效。');
  }
  const doc = raw as Record<string, unknown>;
  if (doc.schemaVersion !== 1 || typeof doc.repository !== 'string' || !REPO_PATTERN.test(doc.repository) || !Array.isArray(doc.plugins)) {
    throw new Error('插件仓库索引版本或仓库标识不受支持。');
  }
  const repository = doc.repository;
  const expectedDownloadPrefix = `https://github.com/${repository}/releases/download/`;
  const expectedManualPrefix = `https://raw.githubusercontent.com/${repository}/`;

  const plugins: RegistryPluginEntry[] = [];
  const seenIds = new Set<string>();
  for (const item of doc.plugins) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const entry = item as Record<string, unknown>;
    if (
      typeof entry.id !== 'string' || !validPluginId(entry.id) || seenIds.has(entry.id)
      || typeof entry.name !== 'string' || !entry.name.trim() || entry.name.length > 24
      || typeof entry.version !== 'string' || !SEMVER_PATTERN.test(entry.version)
      || typeof entry.summary !== 'string' || entry.summary.length > 160
      || entry.apiVersion !== 1
      || typeof entry.minHostVersion !== 'string' || !SEMVER_PATTERN.test(entry.minHostVersion)
      || typeof entry.icon !== 'string' || !/^[a-z][a-z0-9-]{0,40}$/.test(entry.icon)
      || !Array.isArray(entry.permissions)
      || entry.permissions.some(p => typeof p !== 'string' || !Object.hasOwn(PLUGIN_PERMISSIONS, p))
      || typeof entry.downloadUrl !== 'string' || !entry.downloadUrl.startsWith(expectedDownloadPrefix) || !entry.downloadUrl.endsWith('.zip')
      || !Number.isSafeInteger(entry.size) || (entry.size as number) < 1 || (entry.size as number) > MAX_ZIP_BYTES
      || typeof entry.sha256 !== 'string' || !SHA256_PATTERN.test(entry.sha256)
    ) {
      throw new Error(`插件索引条目「${String(entry.id ?? '')}」字段无效或来源不受信任。`);
    }
    if (entry.slashCommand !== undefined && (typeof entry.slashCommand !== 'string' || !/^\/[a-z][a-z0-9-]{0,30}$/.test(entry.slashCommand))) {
      throw new Error(`插件索引条目「${entry.id}」斜杠命令无效。`);
    }
    if (entry.manualUrl !== undefined && (typeof entry.manualUrl !== 'string' || !entry.manualUrl.startsWith(expectedManualPrefix))) {
      throw new Error(`插件索引条目「${entry.id}」操作手册地址不受信任。`);
    }
    let compatibility: Required<PluginCompatibility>;
    try { compatibility = resolvePluginCompatibility(entry.compatibility); }
    catch { throw new Error(`插件索引条目「${entry.id}」兼容声明无效。`); }
    seenIds.add(entry.id);
    plugins.push(Object.freeze({
      id: entry.id,
      name: entry.name.trim(),
      version: entry.version,
      summary: entry.summary,
      tags: Object.freeze(Array.isArray(entry.tags) ? entry.tags.filter((t): t is string => typeof t === 'string' && Boolean(t.trim())).slice(0, 8) : []),
      author: typeof entry.author === 'string' && entry.author.trim() ? entry.author.trim() : repository.split('/')[0]!,
      apiVersion: 1,
      minHostVersion: entry.minHostVersion,
      icon: entry.icon,
      ...(typeof entry.slashCommand === 'string' ? { slashCommand: entry.slashCommand } : {}),
      compatibility,
      permissions: Object.freeze([...new Set(entry.permissions as PluginPermission[])]),
      ...(typeof entry.manualUrl === 'string' ? { manualUrl: entry.manualUrl } : {}),
      downloadUrl: entry.downloadUrl,
      size: entry.size as number,
      sha256: entry.sha256.toLowerCase(),
      publishedAt: typeof entry.publishedAt === 'string' ? entry.publishedAt : '',
      changelog: typeof entry.changelog === 'string' ? entry.changelog : '',
    }));
  }

  return Object.freeze({
    schemaVersion: 1,
    repository,
    updatedAt: typeof doc.updatedAt === 'string' ? doc.updatedAt : '',
    plugins: Object.freeze(plugins),
  });
}

export function filterRegistryPlugins(plugins: readonly RegistryPluginEntry[], query: string): RegistryPluginEntry[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [...plugins];
  const terms = normalized.split(/\s+/).filter(Boolean);
  return plugins.filter(item => {
    const haystack = [item.id, item.name, item.summary, item.slashCommand || '', item.author, ...item.tags]
      .join(' ')
      .toLowerCase();
    return terms.every(term => haystack.includes(term));
  });
}

export async function fetchPluginRegistry({
  url = DEFAULT_PLUGIN_REGISTRY_URL,
  fetchImpl = fetch,
  signal,
}: { url?: string; fetchImpl?: typeof fetch; signal?: AbortSignal } = {}): Promise<PluginRegistryDocument> {
  const parsedUrl = new URL(url);
  if (parsedUrl.origin !== 'https://raw.githubusercontent.com') {
    throw new Error('插件市场仅支持从 GitHub 仓库索引读取。');
  }
  const requestSignal = AbortSignal.any([AbortSignal.timeout(10000), ...(signal ? [signal] : [])]);
  const response = await awaitWithAbort(fetchImpl(url, {
    signal: requestSignal,
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    headers: { Accept: 'application/json' },
  }), requestSignal);
  if (!response.ok) {
    throw new Error(`获取插件仓库索引失败（HTTP ${response.status}）。`);
  }
  const bytes = await readBoundedBytes(response, REGISTRY_MAX_BYTES, requestSignal, '插件仓库索引大小超出限制。');
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new Error('插件仓库索引 JSON 解析失败。');
  }
  return parsePluginRegistry(raw);
}

export async function downloadRegistryPluginZip(
  entry: RegistryPluginEntry,
  { fetchImpl = fetch, signal }: { fetchImpl?: typeof fetch; signal?: AbortSignal } = {},
): Promise<{ name: string; size: number; arrayBuffer(): Promise<ArrayBuffer> }> {
  const requestSignal = AbortSignal.any([AbortSignal.timeout(45000), ...(signal ? [signal] : [])]);
  const response = await awaitWithAbort(fetchImpl(entry.downloadUrl, {
    signal: requestSignal,
    credentials: 'omit',
    cache: 'no-store',
  }), requestSignal);
  const location = new URL(response.url || entry.downloadUrl);
  if (!response.ok || (!DOWNLOAD_REDIRECT_ORIGINS.has(location.origin) && location.href !== entry.downloadUrl)) {
    throw new Error(`下载插件「${entry.name}」失败（HTTP ${response.status} 或来源不受信任）。`);
  }
  const bytes = await readBoundedBytes(response, entry.size, requestSignal, `插件「${entry.name}」压缩包大小超出声明限制。`);
  const digest = await sha256Hex(bytes);
  if (bytes.byteLength !== entry.size || digest !== entry.sha256) {
    throw new Error(`插件「${entry.name}」SHA-256 校验失败，已中止安装。`);
  }
  requestSignal.throwIfAborted();
  const filename = `${entry.id}-v${entry.version}.zip`;
  return {
    name: filename,
    size: bytes.byteLength,
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  };
}

export async function fetchRegistryPluginManual(
  entry: RegistryPluginEntry,
  { fetchImpl = fetch, signal }: { fetchImpl?: typeof fetch; signal?: AbortSignal } = {},
): Promise<string | null> {
  if (!entry.manualUrl) return null;
  const parsedUrl = new URL(entry.manualUrl);
  if (parsedUrl.origin !== 'https://raw.githubusercontent.com') {
    throw new Error('插件操作手册仅支持从 GitHub 仓库读取。');
  }
  const requestSignal = AbortSignal.any([AbortSignal.timeout(10000), ...(signal ? [signal] : [])]);
  const response = await awaitWithAbort(fetchImpl(entry.manualUrl, {
    signal: requestSignal,
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
  }), requestSignal);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`读取在线操作手册失败（HTTP ${response.status}）。`);
  const bytes = await readBoundedBytes(response, MAX_MANUAL_BYTES, requestSignal, '插件操作手册大小超出限制。');
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  return normalizeManualText(text);
}

export function createDefaultPluginRegistryClient({
  repository = DEFAULT_PLUGIN_REGISTRY_REPO,
  registryUrl = DEFAULT_PLUGIN_REGISTRY_URL,
  fetchImpl = fetch,
}: { repository?: string; registryUrl?: string; fetchImpl?: typeof fetch } = {}): PluginRegistryClient {
  const client: PluginRegistryClient = {
    repository,
    fetchCatalog: (signal?: AbortSignal) => fetchPluginRegistry({ url: registryUrl, fetchImpl, signal }),
    downloadPackage: (entry: RegistryPluginEntry, signal?: AbortSignal) => downloadRegistryPluginZip(entry, { fetchImpl, signal }),
    fetchManual: (entry: RegistryPluginEntry, signal?: AbortSignal) => fetchRegistryPluginManual(entry, { fetchImpl, signal }),
  };
  return Object.freeze(client);
}
