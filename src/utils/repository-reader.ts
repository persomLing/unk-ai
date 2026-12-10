type Provider = 'github' | 'gitlab' | 'gitee' | 'bitbucket';
type RepositoryKind = 'repository' | 'directory' | 'file';
type RepositorySummaryInput = {
  url?: string;
  title?: string;
  truncated?: boolean;
  structure?: { github?: { branch?: string; path?: string; readFileCount?: number; readFiles?: unknown[] } };
};
type ParsedRepository = NonNullable<ReturnType<typeof parseRepositoryUrl>>;
type ExplorationOptions = { signal?: AbortSignal; fetchImpl?: RepositoryFetch };
type TreeOptions = ExplorationOptions & { path?: string; depth?: number; maxEntries?: number };
type FileOptions = ExplorationOptions & { path: string; startLine?: number; endLine?: number; maxBytes?: number };
type TreeEntry = { path: string; type: 'file' | 'dir'; size?: number };

import type { RepositoryFetch } from './github-repo.ts';

import {
  decodePublicRepositoryText,
  fetchPublicRepositoryJson,
  fetchPublicRepositoryText,
  isPublicRepositoryPath,
  isPublicRepositoryTextPath,
  parseGithubRepoUrl,
  readGithubRepository,
} from './github-repo.ts';

const PROVIDER_CONFIG = {
  github: {
    provider: 'github',
    label: 'GitHub',
    canonicalHost: 'github.com',
    hosts: new Set(['github.com', 'www.github.com']),
  },
  gitlab: {
    provider: 'gitlab',
    label: 'GitLab',
    canonicalHost: 'gitlab.com',
    hosts: new Set(['gitlab.com', 'www.gitlab.com']),
    reservedRoots: new Set([
      'admin',
      'api',
      'dashboard',
      'explore',
      'groups',
      'help',
      'import',
      'login',
      'oauth',
      'profile',
      'projects',
      'public',
      'search',
      'settings',
      'snippets',
      'users',
    ]),
  },
  gitee: {
    provider: 'gitee',
    label: 'Gitee',
    canonicalHost: 'gitee.com',
    hosts: new Set(['gitee.com', 'www.gitee.com']),
    reservedRoots: new Set([
      'about',
      'dashboard',
      'enterprises',
      'explore',
      'gitee',
      'help',
      'issues',
      'login',
      'notifications',
      'organizations',
      'projects',
      'pull_requests',
      'search',
      'settings',
      'signup',
      'users',
    ]),
  },
  bitbucket: {
    provider: 'bitbucket',
    label: 'Bitbucket',
    canonicalHost: 'bitbucket.org',
    hosts: new Set(['bitbucket.org', 'www.bitbucket.org']),
    reservedRoots: new Set([
      'account',
      'admin',
      'dashboard',
      'downloads',
      'login',
      'product',
      'projects',
      'repo',
      'search',
      'signup',
      'team',
      'users',
    ]),
  },
} as const;

const PROVIDER_BY_HOST = new Map<string, Provider>();
for (const config of Object.values(PROVIDER_CONFIG)) {
  for (const host of config.hosts) PROVIDER_BY_HOST.set(host, config.provider);
}

const READERS: Partial<Record<Provider, typeof readGithubRepository>> = {
  github: readGithubRepository,
};

const PROVIDER_LABELS = Object.fromEntries(
  Object.values(PROVIDER_CONFIG).map((config) => [config.provider, config.label]),
);

const SAFE_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9_.-]{0,99})$/;
const SAFE_PATH_SEGMENT_BANNED = new Set(['.', '..']);

export class RepositoryReaderError extends Error {
  declare code: string;
  declare provider: Provider | null;

  constructor(message: string, { code = 'repository-reader-error', provider = null, cause }: { code?: string; provider?: Provider | null; cause?: unknown } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = 'RepositoryReaderError';
    this.code = code;
    this.provider = provider;
  }
}

function decodePath(value: unknown): string[] | null {
  if (typeof value !== 'string') return null;
  const segments = [];
  for (const raw of value.split('/')) {
    if (!raw) continue;
    let segment;
    try {
      segment = decodeURIComponent(raw);
    } catch {
      return null;
    }
    if (
      !segment
      || segment.includes('\\')
      || /[\u0000-\u001f\u007f]/.test(segment)
      || SAFE_PATH_SEGMENT_BANNED.has(segment)
    ) {
      return null;
    }
    segments.push(segment);
  }
  return segments;
}

function safeName(value: string): boolean {
  return SAFE_NAME.test(value) && !SAFE_PATH_SEGMENT_BANNED.has(value);
}

function sourcePathFrom(segments: string[]): string | null | undefined {
  if (!segments.length) return null;
  const path = segments.join('/');
  return !segments.some(segment => segment.includes('/')) && normalizeRepositoryPath(path) ? path : undefined;
}

function stripGitSuffix(value: string): string {
  return value.toLowerCase().endsWith('.git') ? value.slice(0, -4) : value;
}

function canonicalUrl(provider: Provider, ownerSegments: string[], repo: string): string {
  const config = PROVIDER_CONFIG[provider];
  return `https://${config.canonicalHost}/${[
    ...ownerSegments,
    repo,
  ].map(encodeURIComponent).join('/')}`;
}

function baseRepositoryResult(provider: Provider, ownerSegments: string[], repo: string, branch: string | null = null, path: string | null = null, kind: RepositoryKind = 'repository') {
  return {
    provider,
    owner: ownerSegments.join('/'),
    repo,
    branch,
    path,
    kind,
    canonicalUrl: canonicalUrl(provider, ownerSegments, repo),
  };
}

function parseGitlab(segments: string[]) {
  if (segments.length < 2) return null;
  if (PROVIDER_CONFIG.gitlab.reservedRoots.has(segments[0]!.toLowerCase())) return null;

  const markerIndex = segments.findIndex((segment, index) => (
    index >= 2 && segment === '-'
  ));
  let ownerSegments: string[];
  let repo;
  let branch: string | null = null;
  let path: string | null = null;
  let kind: RepositoryKind = 'repository';

  if (markerIndex >= 0) {
    ownerSegments = segments.slice(0, markerIndex - 1);
    repo = stripGitSuffix(segments[markerIndex - 1] || '');
    const action = segments[markerIndex + 1]?.toLowerCase();
    if (action !== 'tree' && action !== 'blob') return null;
    if (!segments[markerIndex + 2]) return null;
    branch = safeRef(segments[markerIndex + 2]);
    const sourcePath = sourcePathFrom(segments.slice(markerIndex + 3));
    if (!branch || sourcePath === undefined) return null;
    path = sourcePath;
    kind = action === 'blob' ? 'file' : 'directory';
    if (kind === 'file' && !path) return null;
  } else {
    ownerSegments = segments.slice(0, -1);
    repo = stripGitSuffix(segments.at(-1)!);
  }

  if (ownerSegments.length < 1 || !ownerSegments.every(safeName) || !safeName(repo)) {
    return null;
  }
  return baseRepositoryResult('gitlab', ownerSegments, repo, branch, path, kind);
}

function parseGitee(segments: string[]) {
  if (segments.length < 2) return null;
  if (PROVIDER_CONFIG.gitee.reservedRoots.has(segments[0]!.toLowerCase())) return null;

  const owner = segments[0]!;
  const repo = stripGitSuffix(segments[1] || '');
  const action = segments[2]?.toLowerCase();
  let branch: string | null = null;
  let path: string | null = null;
  let kind: RepositoryKind = 'repository';

  if (segments.length > 2) {
    if (action !== 'tree' && action !== 'blob') return null;
    branch = safeRef(segments[3]);
    const sourcePath = sourcePathFrom(segments.slice(4));
    if (!branch || sourcePath === undefined) return null;
    path = sourcePath;
    kind = action === 'blob' ? 'file' : 'directory';
    if (kind === 'file' && (!branch || !path)) return null;
  }

  if (!safeName(owner) || !safeName(repo)) return null;
  return baseRepositoryResult('gitee', [owner], repo, branch, path, kind);
}

function inferBitbucketKind(path: string | null | undefined): 'directory' | 'file' {
  if (!path) return 'directory';
  const basename = path.slice(path.lastIndexOf('/') + 1);
  return basename.includes('.') ? 'file' : 'directory';
}

function parseBitbucket(segments: string[]) {
  if (segments.length < 2) return null;
  if (PROVIDER_CONFIG.bitbucket.reservedRoots.has(segments[0]!.toLowerCase())) return null;

  const owner = segments[0]!;
  const repo = stripGitSuffix(segments[1] || '');
  const action = segments[2]?.toLowerCase();
  let branch: string | null = null;
  let path: string | null = null;
  let kind: RepositoryKind = 'repository';

  if (segments.length > 2) {
    if (action !== 'src') return null;
    branch = safeRef(segments[3]);
    const sourcePath = sourcePathFrom(segments.slice(4));
    if (!branch || sourcePath === undefined) return null;
    path = sourcePath;
    kind = inferBitbucketKind(path);
  }

  if (!safeName(owner) || !safeName(repo)) return null;
  return baseRepositoryResult('bitbucket', [owner], repo, branch, path, kind);
}

/**
 * Parse a supported code-hosting URL into a provider-neutral repository shape.
 * Only repository roots and provider-specific source views are accepted.
 */
export function parseRepositoryUrl(value: unknown): ReturnType<typeof baseRepositoryResult> | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const input = value.trim();
  const rawPath = input.split(/[?#]/, 1)[0]!;
  if (PATH_CONTROL.test(rawPath) || /\/(?:\.|%2e){1,2}(?:\/|$)/i.test(rawPath)) return null;
  let url;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  if (!['http:', 'https:'].includes(url.protocol)) return null;
  if (url.username || url.password || url.port) return null;

  const provider = PROVIDER_BY_HOST.get(url.hostname.toLowerCase());
  if (!provider) return null;
  if (provider === 'github') {
    const parsed = parseGithubRepoUrl(value);
    return parsed ? { provider, ...parsed } : null;
  }

  const segments = decodePath(url.pathname);
  if (!segments) return null;
  if (provider === 'gitlab') return parseGitlab(segments);
  if (provider === 'gitee') return parseGitee(segments);
  if (provider === 'bitbucket') return parseBitbucket(segments);
  return null;
}

export function repositoryProviderForUrl(value: unknown): Provider | null {
  return parseRepositoryUrl(value)?.provider ?? null;
}

/**
 * True when the URL is a recognized repository URL, even if the provider's
 * source reader is not implemented yet.
 */
export function isSupportedRepositoryUrl(value: unknown): boolean {
  return Boolean(parseRepositoryUrl(value));
}

export const REPOSITORY_PATH_LIMIT = 1024;
export const REPOSITORY_FILE_LINES = 400;
const EXPLORATION_TIMEOUT_MS = 12000;
const TREE_ENTRY_LIMIT = 200;
const TREE_RESPONSE_BYTES = 4 * 1024 * 1024;
const METADATA_RESPONSE_BYTES = 64 * 1024;
const MAX_FILE_BYTES = 512 * 1024;
const PATH_ESCAPE = /%[0-9a-f]{2}/i;
const PATH_CONTROL = /[\\\u0000-\u001f\u007f-\u009f]/;

/** Paths are literal repository-relative names. Encode each segment only at the transport boundary. */
export function normalizeRepositoryPath(value: unknown, allowRoot = false): string | null {
  if (allowRoot && (value === undefined || value === '')) return '';
  if (typeof value !== 'string' || !value || value.length > REPOSITORY_PATH_LIMIT || value.startsWith('/')
    || /^[a-z][a-z0-9+.-]*:/i.test(value) || PATH_CONTROL.test(value) || PATH_ESCAPE.test(value) || /[\ud800-\udfff]/u.test(value)) return null;
  const path = allowRoot && value.endsWith('/') ? value.slice(0, -1) : value;
  return path.split('/').every(segment => !!segment && segment !== '.' && segment !== '..') ? path : null;
}

export function normalizeRepositoryLineRange(start: unknown, end: unknown): { startLine: number; endLine: number } | null {
  const startLine = start === undefined ? 1 : start;
  if (typeof startLine !== 'number' || !Number.isSafeInteger(startLine) || startLine < 1 || startLine > MAX_FILE_BYTES + 1) return null;
  const endLine = end === undefined ? startLine + REPOSITORY_FILE_LINES - 1 : end;
  return typeof endLine === 'number' && Number.isSafeInteger(endLine) && endLine >= startLine && endLine - startLine < REPOSITORY_FILE_LINES
    ? { startLine, endLine } : null;
}

function safeRef(value: unknown): string | null {
  const ref = normalizeRepositoryPath(value);
  return ref && ref.length <= 255 && !/\s|[~^:?*\[]|\.\.|@\{/.test(ref) ? ref : null;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function encodePath(path: string): string { return path.split('/').map(encodeURIComponent).join('/'); }

function apiFor({ provider, owner, repo }: ParsedRepository): string {
  const project = `${encodePath(owner)}/${encodeURIComponent(repo)}`;
  switch (provider) {
    case 'github': return `https://api.github.com/repos/${project}`;
    case 'gitlab': return `https://gitlab.com/api/v4/projects/${encodeURIComponent(`${owner}/${repo}`)}`;
    case 'gitee': return `https://gitee.com/api/v5/repos/${project}`;
    case 'bitbucket': return `https://api.bitbucket.org/2.0/repositories/${project}`;
  }
}

function isLinkedEntry(entry: Record<string, unknown>): boolean {
  return entry.mode === '120000' || entry.mode === '160000' || Boolean(entry.submodule_git_url)
    || Array.isArray(entry.attributes) && entry.attributes.some(item => item === 'link' || item === 'subrepository');
}

function treeEntry(value: unknown): TreeEntry | null {
  const entry = record(value);
  if (isLinkedEntry(entry)) return null;
  const path = normalizeRepositoryPath(entry.path);
  if (!path || !isPublicRepositoryPath(path)) return null;
  if (entry.type === 'tree' || entry.type === 'dir' || entry.type === 'commit_directory') return { path, type: 'dir' };
  if (entry.type !== 'blob' && entry.type !== 'file' && entry.type !== 'commit_file') return null;
  return { path, type: 'file', ...(typeof entry.size === 'number' && Number.isSafeInteger(entry.size) && entry.size >= 0 ? { size: entry.size } : {}) };
}

function filterTree(values: unknown[], path: string, depth: number, limit: number, providerTruncated: boolean) {
  const prefix = path ? `${path}/` : '';
  const entries = new Map<string, TreeEntry>();
  let truncated = providerTruncated;
  for (const value of values) {
    const entry = treeEntry(value);
    if (!entry || !entry.path.startsWith(prefix) || entry.path.slice(prefix.length).split('/').length > depth || entries.has(entry.path)) continue;
    if (entries.size >= limit) { truncated = true; break; }
    entries.set(entry.path, entry);
  }
  return { entries: [...entries.values()], truncated };
}

function explorationSignal(signal?: AbortSignal): AbortSignal {
  const deadline = AbortSignal.timeout(EXPLORATION_TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, deadline]) : deadline;
}

/** One anonymous exploration session can resolve a root URL's default ref once for its turn. */
export function createRepositoryExplorer(repoUrl: unknown, fetchImpl: RepositoryFetch = globalThis.fetch) {
  const repository = parseRepositoryUrl(repoUrl);
  if (!repository) throw new RepositoryReaderError('无法识别为受支持的代码托管仓库 URL。', { code: 'invalid-url' });
  const { provider, canonicalUrl: browseRoot } = repository;
  const api = apiFor(repository);
  const fail = (code: string, message: string) => new RepositoryReaderError(message, { code, provider });
  const json = (url: string, signal: AbortSignal, maxBytes: number) => fetchPublicRepositoryJson(url, { fetchImpl, signal, maxBytes });
  let pinnedRef = repository.branch ? safeRef(repository.branch) : null;
  if (repository.branch && !pinnedRef) throw fail('invalid-branch', '仓库分支名称无效。');

  async function refFor(signal: AbortSignal): Promise<string> {
    signal.throwIfAborted();
    if (pinnedRef) return pinnedRef;
    const metadata = record((await json(api, signal, METADATA_RESPONSE_BYTES)).value);
    signal.throwIfAborted();
    if (metadata.private === true || metadata.is_private === true || metadata.visibility === 'private' || metadata.visibility === 'internal') {
      throw fail('private-repository', '只读工具仅访问公开代码仓库。');
    }
    const ref = safeRef(provider === 'bitbucket' ? record(metadata.mainbranch).name : metadata.default_branch);
    if (!ref) throw fail('missing-branch', '仓库没有可读取的默认分支。');
    return pinnedRef ??= ref;
  }

  async function listTree({ path: rawPath, depth = 2, maxEntries = TREE_ENTRY_LIMIT, signal: parent }: Omit<TreeOptions, 'fetchImpl'> = {}) {
    const path = normalizeRepositoryPath(rawPath, true);
    if (path === null || !isPublicRepositoryPath(path)) throw fail('invalid-path', '目录路径必须位于当前仓库内。');
    if (!Number.isInteger(depth) || depth < 1 || depth > 3 || !Number.isSafeInteger(maxEntries) || maxEntries < 1) {
      throw fail('invalid-tree-range', '目录深度或条数无效。');
    }
    const limit = Math.min(TREE_ENTRY_LIMIT, maxEntries);
    const signal = explorationSignal(parent);
    const branch = await refFor(signal);
    signal.throwIfAborted();
    let tree;
    if (provider === 'gitlab') {
      const rows: unknown[] = [];
      let hasMore = false;
      for (let page = 1; page <= 4; page++) {
        signal.throwIfAborted();
        const query = new URLSearchParams({ ref: branch, ...(path ? { path } : {}), recursive: String(depth > 1), per_page: '100', page: String(page) });
        const response = await json(`${api}/repository/tree?${query}`, signal, TREE_RESPONSE_BYTES);
        if (!Array.isArray(response.value)) throw fail('invalid-tree', '仓库接口没有返回目录列表。');
        rows.push(...response.value.slice(0, 100));
        hasMore = Boolean(response.nextPage) || response.value.length >= 100;
        if (!hasMore || response.nextPage && response.nextPage !== String(page + 1)) break;
        if (filterTree(rows, path, depth, limit + 1, false).entries.length > limit) break;
      }
      tree = filterTree(rows, path, depth, limit, hasMore);
    } else if (provider === 'bitbucket') {
      const query = new URLSearchParams({ max_depth: String(depth), pagelen: '100' });
      const data = record((await json(`${api}/src/${encodeURIComponent(branch)}/${encodePath(path)}?${query}`, signal, TREE_RESPONSE_BYTES)).value);
      if (!Array.isArray(data.values)) throw fail('invalid-tree', '仓库接口没有返回目录列表。');
      tree = filterTree(data.values, path, depth, limit, Boolean(data.next));
    } else {
      const data = record((await json(`${api}/git/trees/${encodeURIComponent(branch)}?recursive=1`, signal, TREE_RESPONSE_BYTES)).value);
      if (!Array.isArray(data.tree)) throw fail('invalid-tree', '仓库接口没有返回目录树。');
      tree = filterTree(data.tree, path, depth, limit, data.truncated === true);
    }
    signal.throwIfAborted();
    return { branch, ...tree };
  }

  async function readFile({ path: rawPath, startLine, endLine, maxBytes = 128 * 1024, signal: parent }: Omit<FileOptions, 'fetchImpl'>) {
    const path = normalizeRepositoryPath(rawPath);
    if (!path || !isPublicRepositoryTextPath(path)) throw fail('invalid-path', '文件路径无效或对应文件类型不可读取。');
    const range = normalizeRepositoryLineRange(startLine, endLine);
    if (!range || !Number.isSafeInteger(maxBytes) || maxBytes < 1) throw fail('invalid-file-range', '文件行范围或字节预算无效。');
    const signal = explorationSignal(parent);
    const limit = Math.min(MAX_FILE_BYTES, maxBytes);
    const branch = await refFor(signal);
    signal.throwIfAborted();
    const ref = new URLSearchParams({ ref: branch });
    const encodedPath = encodePath(path);
    let text: string;
    if (provider === 'github' || provider === 'gitee') {
      const data = record((await json(`${api}/contents/${encodedPath}?${ref}`, signal, Math.ceil(limit / 3) * 5 + METADATA_RESPONSE_BYTES)).value);
      if (data.type !== 'file' || isLinkedEntry(data) || data.path !== path || data.encoding !== 'base64' || typeof data.content !== 'string') {
        throw fail('invalid-file', '仓库接口没有返回所选文件的文本内容。');
      }
      if (typeof data.size === 'number' && data.size > limit) throw fail('too-large', '仓库文件超过单文件大小限制。');
      const base64 = data.content.replace(/[\r\n]/g, '');
      if (base64.length > Math.ceil(limit / 3) * 4) throw fail('too-large', '仓库文件超过单文件大小限制。');
      let bytes: Uint8Array;
      try { bytes = Uint8Array.from(atob(base64), character => character.charCodeAt(0)); }
      catch { throw fail('invalid-file', '仓库文件编码无效。'); }
      if (bytes.length > limit) throw fail('too-large', '仓库文件超过单文件大小限制。');
      text = decodePublicRepositoryText(bytes);
    } else {
      const url = provider === 'gitlab' ? `${api}/repository/files/${encodeURIComponent(path)}/raw?${ref}`
        : `${api}/src/${encodeURIComponent(branch)}/${encodedPath}`;
      if (provider === 'bitbucket') {
        const meta = record((await json(`${url}?format=meta`, signal, METADATA_RESPONSE_BYTES)).value);
        if (meta.type !== 'commit_file' || meta.path !== path || isLinkedEntry(meta)) throw fail('invalid-file', '所选路径不是可读取的单个文件。');
        if (typeof meta.size === 'number' && meta.size > limit) throw fail('too-large', '仓库文件超过单文件大小限制。');
      }
      signal.throwIfAborted();
      text = (await fetchPublicRepositoryText(url, { fetchImpl, signal, maxBytes: limit })).text;
    }
    signal.throwIfAborted();
    const lines = text ? text.replace(/\r\n?/g, '\n').split('\n') : [];
    if (lines.at(-1) === '') lines.pop();
    if (range.startLine > Math.max(1, lines.length)) throw fail('line-out-of-range', '起始行超出文件行数。');
    const lastLine = Math.min(lines.length, range.endLine);
    const browse = provider === 'gitlab' ? '-/blob' : provider === 'bitbucket' ? 'src' : 'blob';
    return { path, branch, url: `${browseRoot}/${browse}/${encodeURIComponent(branch)}/${encodedPath}`,
      text: lines.slice(range.startLine - 1, lastLine).join('\n'), totalLines: lines.length,
      startLine: range.startLine, endLine: lastLine, truncated: range.startLine > 1 || lastLine < lines.length };
  }

  return Object.freeze({ listTree, readFile });
}

export async function listRepositoryTree(repoUrl: unknown, { fetchImpl, ...options }: TreeOptions = {}) {
  return createRepositoryExplorer(repoUrl, fetchImpl).listTree(options);
}

export async function readRepositoryFile(repoUrl: unknown, { fetchImpl, ...options }: FileOptions) {
  return createRepositoryExplorer(repoUrl, fetchImpl).readFile(options);
}

/**
 * Read a repository through its provider adapter. Provider errors are
 * intentionally propagated unchanged so callers can inspect status and code.
 */
export async function readRepository(value: unknown, options: NonNullable<Parameters<typeof readGithubRepository>[1]> = {}) {
  const parsed = parseRepositoryUrl(value);
  if (!parsed) {
    throw new RepositoryReaderError('无法识别为受支持的代码托管仓库 URL。', {
      code: 'invalid-url',
    });
  }

  const reader = READERS[parsed.provider];
  if (typeof reader !== 'function') {
    throw new RepositoryReaderError(
      `${PROVIDER_LABELS[parsed.provider]} 仓库读取尚未实现；当前仅支持读取 GitHub 仓库。`,
      {
        code: 'provider-unsupported',
        provider: parsed.provider,
      },
    );
  }

  return reader(value, options);
}

function formatFileList(files: readonly unknown[] | null | undefined, limit = 4): string {
  if (!Array.isArray(files) || !files.length) return '';
  const shown = files.slice(0, limit).map((file) => String(file)).join('、');
  return files.length > limit ? `${shown} 等 ${files.length} 个文件` : shown;
}

/**
 * Build a short provenance label for UI display. It never substitutes for the
 * repository source text returned by readRepository.
 */
export function repositoryContextSummary(result: RepositorySummaryInput | null | undefined, maxChars = 1200): string {
  const limit = Number.isFinite(Number(maxChars))
    ? Math.max(0, Math.floor(Number(maxChars)))
    : 1200;
  if (!limit || !result || typeof result !== 'object') return '';

  const parsed = parseRepositoryUrl(result.url);
  const provider = parsed?.provider;
  const github = provider === 'github' ? result.structure?.github : null;
  const title = String(result.title || (parsed ? `${parsed.owner}/${parsed.repo}` : '仓库')).trim();
  const lines = [
    `来源：${PROVIDER_LABELS[provider!] || '代码仓库'}`,
    `仓库：${title}`,
  ];
  if (github?.branch) lines.push(`分支：${github.branch}`);
  if (github?.path) lines.push(`范围：${github.path}`);
  if (github?.readFileCount != null) {
    lines.push(`已读取：${github.readFileCount} 个文件`);
  }
  const files = formatFileList(github?.readFiles);
  if (files) lines.push(`文件：${files}`);
  if (result.truncated) lines.push('完整性：内容已截断');
  if (result.url) lines.push(`链接：${String(result.url)}`);
  return lines.join('\n').slice(0, limit);
}
