interface AssetPayload { name?: string; state?: string; browser_download_url?: string; size?: number; digest?: string }
interface ReleasePayload { tag_name?: string; draft?: boolean; prerelease?: boolean; assets?: readonly AssetPayload[] }
interface FetchOptions { fetchImpl?: typeof fetch; signal?: AbortSignal }
export interface GitHubUpdate {
  version: string;
  name: string;
  url: string;
  size: number;
  sha256: string;
  notesUrl: string;
  source?: MirrorSource;
}

import { awaitWithAbort } from '../utils/abortable.ts';
import {
  DEFAULT_MIRROR_SOURCE,
  MAIN_REPOS,
  isTrustedGiteeHost,
  mainRepoReleasesUrl,
  type MirrorSource,
} from '../utils/mirror-source.ts';

const REPOSITORY = MAIN_REPOS.github;
const GITHUB = `https://github.com/${REPOSITORY}`;
const RELEASE_API = `https://api.github.com/repos/${REPOSITORY}/releases/latest`;
const GITEE_RELEASE_API = `https://gitee.com/api/v5/repos/${MAIN_REPOS.gitee}/releases/latest`;
const VERSION = /^(?:0|[1-9][0-9]{0,4})\.(?:0|[1-9][0-9]{0,4})\.(?:0|[1-9][0-9]{0,4})$/;
const ZIP_LIMIT = 24 * 1024 * 1024;
const RELEASE_LIMIT = 512 * 1024;

export const RELEASES_URL = `${GITHUB}/releases`;

function versionParts(value: unknown): number[] | null {
  if (typeof value !== 'string' || !VERSION.test(value)) return null;
  const parts = value.split('.').map(Number);
  return parts.every(part => part <= 65535) ? parts : null;
}

function isNewerVersion(installed: readonly number[], candidate: readonly number[]): boolean {
  const changed = candidate.findIndex((part, index) => part !== installed[index]);
  return changed !== -1 && candidate[changed]! > installed[changed]!;
}

export function parseSha256Text(text: string, targetFileName?: string): string | null {
  const lines = text
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);
  if (targetFileName) {
    for (const line of lines) {
      const match = line.match(/^([0-9a-f]{64})\s+\*?(.+)$/i);
      if (!match) continue;
      const entryName = match[2]!.trim().split(/[\\/]/).pop() || '';
      if (entryName === targetFileName) {
        return match[1]!.toLowerCase();
      }
    }
    if (lines.length === 1) {
      const bare = lines[0]!.match(/^([0-9a-f]{64})$/i);
      if (bare) return bare[1]!.toLowerCase();
    }
    return null;
  }
  for (const line of lines) {
    const match = line.match(/^([0-9a-f]{64})(?:\s|$)/i);
    if (match) return match[1]!.toLowerCase();
  }
  return null;
}

export function releaseUpdate(release: ReleasePayload | null | undefined, installedVersion: string): Readonly<GitHubUpdate> | null {
  const installed = versionParts(installedVersion);
  const version = typeof release?.tag_name === 'string' ? release.tag_name.slice(1) : '';
  const candidate = versionParts(version);
  if (release?.draft !== false || release?.prerelease !== false || release?.tag_name !== `v${version}` || !candidate || !installed) {
    throw new Error('GitHub 返回的正式版本信息无效。');
  }
  if (!isNewerVersion(installed, candidate)) return null;
  const name = `unk-ai-v${version}.zip`;
  const url = `${RELEASES_URL}/download/v${version}/${name}`;
  const assets: readonly AssetPayload[] = Array.isArray(release.assets) ? release.assets.filter(asset => asset?.name === name && asset.state === 'uploaded') : [];
  const [asset] = assets;
  if (assets.length !== 1 || asset!.browser_download_url !== url || !Number.isSafeInteger(asset!.size)
    || asset!.size! < 1 || asset!.size! > ZIP_LIMIT || !/^sha256:[0-9a-f]{64}$/i.test(asset!.digest || '')) {
    throw new Error('正式版本缺少可校验的安装包。');
  }
  return Object.freeze({ version, name, url, size: asset!.size!, sha256: asset!.digest!.slice(7).toLowerCase(), notesUrl: `${RELEASES_URL}/tag/v${version}` });
}

async function readBytes(response: Response, limit: number, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  const declared = Number(response.headers.get('Content-Length'));
  if (!response.body || (Number.isFinite(declared) && declared > limit)) throw new Error('更新文件大小超出限制。');
  const reader = response.body.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await awaitWithAbort(reader.read(), signal);
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new Error('更新文件大小超出限制。');
      chunks.push(value);
    }
  } finally { void reader.cancel().catch(() => {}); }
  const result = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; }
  return result;
}

export async function checkGitHubUpdate(version: string, { fetchImpl = fetch, signal }: FetchOptions = {}) {
  const requestSignal = AbortSignal.any([AbortSignal.timeout(10000), ...(signal ? [signal] : [])]);
  const response = await awaitWithAbort(fetchImpl(RELEASE_API, { signal: requestSignal, credentials: 'omit', redirect: 'error',
    cache: 'no-store', headers: { Accept: 'application/vnd.github+json' } }), requestSignal);
  if (!response.ok) throw new Error(`GitHub 检查更新失败（HTTP ${response.status}）。`);
  const payload = JSON.parse(new TextDecoder().decode(await readBytes(response, RELEASE_LIMIT, requestSignal)));
  return releaseUpdate(payload, version);
}

function isAllowedGiteeAssetUrl(url: string | undefined): url is string {
  if (typeof url !== 'string') return false;
  return url.startsWith(`https://gitee.com/${MAIN_REPOS.gitee}/releases/download/`)
    || url.startsWith(`https://gitee.com/${MAIN_REPOS.gitee}/attach_files/`);
}

export async function checkGiteeUpdate(version: string, { fetchImpl = fetch, signal }: FetchOptions = {}): Promise<Readonly<GitHubUpdate> | null> {
  const requestSignal = AbortSignal.any([AbortSignal.timeout(10000), ...(signal ? [signal] : [])]);
  const response = await awaitWithAbort(fetchImpl(GITEE_RELEASE_API, {
    signal: requestSignal,
    credentials: 'omit',
    cache: 'no-store',
    headers: { Accept: 'application/json' },
  }), requestSignal);
  if (!response.ok) {
    if (response.status === 403 || response.status === 404) {
      throw new Error(`Gitee 仓库暂不可访问（HTTP ${response.status}）：请确认仓库已公开且已发布正式版本，或手动切换为 GitHub 源。`);
    }
    throw new Error(`Gitee 检查更新失败（HTTP ${response.status}）。`);
  }
  const payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await readBytes(response, RELEASE_LIMIT, requestSignal))) as ReleasePayload | null;
  const installed = versionParts(version);
  const nextVersion = typeof payload?.tag_name === 'string' && payload.tag_name.startsWith('v')
    ? payload.tag_name.slice(1)
    : '';
  const candidate = versionParts(nextVersion);
  if (payload?.prerelease === true || payload?.tag_name !== `v${nextVersion}` || !candidate || !installed) {
    throw new Error('Gitee 返回的正式版本信息无效。');
  }
  if (!isNewerVersion(installed, candidate)) return null;

  const name = `unk-ai-v${nextVersion}.zip`;
  const assets: readonly AssetPayload[] = Array.isArray(payload.assets) ? payload.assets : [];
  const zipAsset = assets.find(asset => asset?.name === name && isAllowedGiteeAssetUrl(asset.browser_download_url));
  if (!zipAsset || !isAllowedGiteeAssetUrl(zipAsset.browser_download_url)) {
    throw new Error(`Gitee v${nextVersion} 正式版本缺少安装包（${name}）。`);
  }

  const shaNames = [`unk-ai-v${nextVersion}.sha256`, `${name}.sha256`];
  const shaAsset = assets.find(asset => Boolean(asset?.name && shaNames.includes(asset.name)) && isAllowedGiteeAssetUrl(asset.browser_download_url));
  if (!shaAsset || !isAllowedGiteeAssetUrl(shaAsset.browser_download_url)) {
    throw new Error(`Gitee 正式版本缺少可校验的 SHA-256 文件（unk-ai-v${nextVersion}.sha256），已中止自动更新。`);
  }

  const shaResponse = await awaitWithAbort(fetchImpl(shaAsset.browser_download_url, {
    signal: requestSignal,
    credentials: 'omit',
    cache: 'no-store',
  }), requestSignal);
  const shaLocation = new URL(shaResponse.url || shaAsset.browser_download_url);
  if (!shaResponse.ok || shaLocation.protocol !== 'https:' || !isTrustedGiteeHost(shaLocation.hostname)) {
    throw new Error(`无法从 Gitee 读取 ${shaAsset.name} 校验文件。`);
  }
  const shaBytes = await readBytes(shaResponse, 4096, requestSignal);
  const sha256 = parseSha256Text(new TextDecoder('utf-8', { fatal: true }).decode(shaBytes), name);
  if (!sha256) {
    throw new Error(`Gitee 正式版本缺少可校验的 SHA-256 文件（${shaAsset.name}），已中止自动更新。`);
  }

  const size = Number.isSafeInteger(zipAsset.size) && zipAsset.size! > 0 && zipAsset.size! <= ZIP_LIMIT
    ? zipAsset.size!
    : 0;
  return Object.freeze({
    version: nextVersion,
    name,
    url: zipAsset.browser_download_url,
    size,
    sha256,
    notesUrl: `${mainRepoReleasesUrl('gitee')}/tag/v${nextVersion}`,
    source: 'gitee',
  });
}

export async function checkExtensionUpdate(
  version: string,
  { source = DEFAULT_MIRROR_SOURCE, fetchImpl = fetch, signal }: FetchOptions & { source?: MirrorSource } = {},
): Promise<Readonly<GitHubUpdate> | null> {
  return source === 'github'
    ? checkGitHubUpdate(version, { fetchImpl, signal })
    : checkGiteeUpdate(version, { fetchImpl, signal });
}

export async function fetchUpdateArchive(update: GitHubUpdate, { fetchImpl = fetch, signal }: FetchOptions = {}): Promise<Uint8Array<ArrayBuffer>> {
  const requestSignal = AbortSignal.any([AbortSignal.timeout(45000), ...(signal ? [signal] : [])]);
  const response = await awaitWithAbort(fetchImpl(update.url, { signal: requestSignal, credentials: 'omit', cache: 'no-store' }), requestSignal);
  const location = new URL(response.url || update.url);
  const isGitee = update.source === 'gitee' || isTrustedGiteeHost(new URL(update.url).hostname);
  if (isGitee) {
    if (!response.ok || location.protocol !== 'https:' || !isTrustedGiteeHost(location.hostname)) {
      throw new Error('无法从 Gitee 下载经过确认的安装包。');
    }
  } else {
    const allowedOrigin = ['https://release-assets.githubusercontent.com', 'https://objects.githubusercontent.com'].includes(location.origin);
    if (!response.ok || (!allowedOrigin && location.href !== update.url)) {
      throw new Error('无法从 GitHub 下载经过确认的安装包。');
    }
  }
  const maxBytes = update.size > 0 ? update.size : ZIP_LIMIT;
  const bytes = await readBytes(response, maxBytes, requestSignal);
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  const digest = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  if (bytes.length === 0 || (update.size > 0 && bytes.length !== update.size) || digest !== update.sha256) {
    throw new Error('安装包 SHA-256 校验失败。');
  }
  requestSignal.throwIfAborted();
  return bytes;
}
