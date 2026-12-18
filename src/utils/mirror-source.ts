export type MirrorSource = 'gitee' | 'github';

export const DEFAULT_MIRROR_SOURCE: MirrorSource = 'gitee';
export const MIRROR_SOURCE_STORAGE_KEY = 'releaseMirrorSource';

export const MAIN_REPOS: Record<MirrorSource, string> = {
  gitee: 'xqw-code/unk-ai',
  github: 'persomLing/unk-ai',
};

export const PLUGIN_REPOS: Record<MirrorSource, string> = {
  gitee: 'xqw-code/unk-ai-plugins',
  github: 'persomLing/unk-ai-plugins',
};

export function normalizeMirrorSource(value: unknown): MirrorSource {
  return value === 'github' ? 'github' : 'gitee';
}

export function mirrorSourceLabel(source: MirrorSource): string {
  return source === 'github' ? 'GitHub' : 'Gitee';
}

export function mainRepoWebUrl(source: MirrorSource): string {
  return source === 'github'
    ? `https://github.com/${MAIN_REPOS.github}`
    : `https://gitee.com/${MAIN_REPOS.gitee}`;
}

export function mainRepoReleasesUrl(source: MirrorSource): string {
  return `${mainRepoWebUrl(source)}/releases`;
}

export function pluginRegistryRepoFor(source: MirrorSource): string {
  return PLUGIN_REPOS[source];
}

export function pluginRegistryUrlsFor(source: MirrorSource): readonly string[] {
  if (source === 'github') {
    return [`https://raw.githubusercontent.com/${PLUGIN_REPOS.github}/main/registry.json`];
  }
  return [
    `https://gitee.com/${PLUGIN_REPOS.gitee}/raw/main/registry.json`,
    `https://gitee.com/${PLUGIN_REPOS.gitee}/raw/master/registry.json`,
  ];
}

export function isTrustedGiteeHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === 'gitee.com' || lower.endsWith('.gitee.com') || lower === 'raw.giteeusercontent.com';
}

type StorageLike = Pick<chrome.storage.StorageArea, 'get' | 'set'>;

export async function readMirrorSource(storage: StorageLike | undefined = globalThis.chrome?.storage?.local): Promise<MirrorSource> {
  if (!storage?.get) return DEFAULT_MIRROR_SOURCE;
  try {
    const raw = await storage.get(MIRROR_SOURCE_STORAGE_KEY);
    return normalizeMirrorSource(raw?.[MIRROR_SOURCE_STORAGE_KEY]);
  } catch {
    return DEFAULT_MIRROR_SOURCE;
  }
}

export async function saveMirrorSource(
  source: MirrorSource,
  storage: StorageLike | undefined = globalThis.chrome?.storage?.local,
): Promise<MirrorSource> {
  const normalized = normalizeMirrorSource(source);
  if (storage?.set) {
    await storage.set({ [MIRROR_SOURCE_STORAGE_KEY]: normalized });
  }
  return normalized;
}
