import type { PluginEntry } from './plugin-discovery.ts';
import type { PluginRegistryClient, RegistryPluginEntry } from './plugin-registry.ts';
import { isHostVersionCompatible } from './plugin-registry.ts';
import { compareSemver } from './plugin-package.ts';

export const PLUGIN_UPDATE_CACHE_KEY = 'unk_plugin_update_cache_v1';
export const PLUGIN_UPDATE_CACHE_TTL_MS = 30 * 60 * 1000;

interface CachedPluginVersion {
  version: string;
  minHostVersion: string;
}

interface PluginUpdateCacheRecord {
  checkedAt: number;
  source: string;
  versions: Record<string, CachedPluginVersion>;
}

type StorageLike = Pick<chrome.storage.StorageArea, 'get' | 'set'>;

export function computeAvailablePluginUpdates(
  entries: readonly PluginEntry[],
  remoteVersions: Readonly<Record<string, CachedPluginVersion>>,
  hostVersion?: string,
): Map<string, string> {
  const updates = new Map<string, string>();
  for (const entry of entries) {
    if (entry.origin !== 'runtime') continue;
    const remote = remoteVersions[entry.manifest.id];
    if (!remote) continue;
    if (!isHostVersionCompatible(hostVersion, remote.minHostVersion)) continue;
    try {
      if (compareSemver(remote.version, entry.manifest.version) > 0) {
        updates.set(entry.manifest.id, remote.version);
      }
    } catch {
      // Ignore malformed semver entries.
    }
  }
  return updates;
}

function isValidCacheRecord(raw: unknown): raw is PluginUpdateCacheRecord {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const record = raw as Partial<PluginUpdateCacheRecord>;
  return typeof record.checkedAt === 'number'
    && Number.isFinite(record.checkedAt)
    && typeof record.source === 'string'
    && Boolean(record.versions && typeof record.versions === 'object' && !Array.isArray(record.versions));
}

function buildVersionMap(plugins: readonly RegistryPluginEntry[]): Record<string, CachedPluginVersion> {
  const versions: Record<string, CachedPluginVersion> = {};
  for (const plugin of plugins) {
    versions[plugin.id] = {
      version: plugin.version,
      minHostVersion: plugin.minHostVersion,
    };
  }
  return versions;
}

/** Silently check whether any runtime-installed plugin has a newer compatible version in the registry. */
export async function checkAvailablePluginUpdates({
  entries,
  registry,
  hostVersion,
  storage,
  signal,
  now = Date.now,
  ttlMs = PLUGIN_UPDATE_CACHE_TTL_MS,
}: {
  entries: readonly PluginEntry[];
  registry: Pick<PluginRegistryClient, 'fetchCatalog' | 'getSource'>;
  hostVersion?: string;
  storage?: StorageLike;
  signal?: AbortSignal;
  now?: () => number;
  ttlMs?: number;
}): Promise<Map<string, string>> {
  if (signal?.aborted) return new Map();
  const hasRuntimePlugins = entries.some(entry => entry.origin === 'runtime');
  if (!hasRuntimePlugins) return new Map();

  const currentSource = registry.getSource?.() ?? 'default';
  const currentTime = now();

  if (storage) {
    try {
      const stored = await storage.get(PLUGIN_UPDATE_CACHE_KEY);
      if (signal?.aborted) return new Map();
      const cached = stored?.[PLUGIN_UPDATE_CACHE_KEY];
      if (
        isValidCacheRecord(cached)
        && cached.source === currentSource
        && currentTime - cached.checkedAt >= 0
        && currentTime - cached.checkedAt < ttlMs
      ) {
        return computeAvailablePluginUpdates(entries, cached.versions, hostVersion);
      }
    } catch {
      // Fall through to live registry check.
    }
  }

  try {
    const doc = await registry.fetchCatalog(signal);
    if (signal?.aborted) return new Map();
    const versions = buildVersionMap(doc.plugins);
    if (storage) {
      const cacheRecord: PluginUpdateCacheRecord = {
        checkedAt: now(),
        source: registry.getSource?.() ?? currentSource,
        versions,
      };
      void Promise.resolve(storage.set({ [PLUGIN_UPDATE_CACHE_KEY]: cacheRecord })).catch(() => {});
    }
    return computeAvailablePluginUpdates(entries, versions, hostVersion);
  } catch {
    return new Map();
  }
}
