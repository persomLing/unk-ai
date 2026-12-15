import type { PluginActiveContext, PluginEffectScope, PluginManifest, UnkPluginDefinition } from '../../../types/plugin-sdk.ts';
import type { PluginEntry } from './plugin-discovery.ts';
import type { PluginSettings, PluginStore } from './plugin-store.ts';
import { awaitWithTimeout } from '../../../utils/abortable.ts';
import { createPluginEffectScope } from './plugin-effect-scope.ts';

interface Installation {
  entry: PluginEntry;
  scope: PluginEffectScope;
  settings: PluginSettings;
  definition?: Promise<UnkPluginDefinition>;
}

interface RuntimeOptions {
  entries: readonly PluginEntry[];
  store: Pick<PluginStore, 'settings'>;
  createContext(manifest: PluginManifest, scope: PluginEffectScope, settings: PluginSettings): PluginActiveContext;
  onChange(): void;
  onError(id: string, error: unknown): void;
  timeoutMs?: number;
}

/** Menus and commands only need the manifest. Lazy initialization is shared
 * across conversations until a grant changes or the plugin is disabled. */
export function createPluginRuntime({ entries, store, createContext, onChange, onError, timeoutMs = 8000 }: RuntimeOptions) {
  const installed = new Map<string, Installation>();
  const revisions = new Map<string, number>();
  let active: { installation: Installation; scope: PluginEffectScope; ready: boolean; pending: Promise<boolean> } | undefined;
  let disposed = false;
  const bounded = <T>(value: T, scope: PluginEffectScope) => awaitWithTimeout(value, {
    signal: scope.signal, timeoutMs, message: '加载工作台超时。',
  });

  function deactivate() {
    const previous = active;
    active = undefined;
    const pending = previous?.scope.dispose();
    if (previous && !disposed) onChange();
    return pending ?? Promise.resolve();
  }

  function uninstall(id: string) {
    const instance = installed.get(id);
    if (!instance) return;
    installed.delete(id);
    if (active?.installation === instance) void deactivate();
    void instance.scope.dispose();
  }

  function configure(entry: PluginEntry, settings?: PluginSettings) {
    if (disposed) return;
    const { id } = entry.manifest;
    revisions.set(id, (revisions.get(id) ?? 0) + 1);
    uninstall(id);
    if (settings?.enabled && !settings.removed) installed.set(id, { entry, settings, scope: createPluginEffectScope() });
    onChange();
  }

  async function start(onSettings?: (id: string, settings: PluginSettings) => void) {
    await Promise.all(entries.map(async entry => {
      const { id } = entry.manifest;
      const revision = revisions.get(id);
      try {
        const settings = await store.settings(entry.manifest);
        if (disposed || revision !== revisions.get(id)) return;
        onSettings?.(id, settings);
        configure(entry, settings);
      } catch (error) {
        if (!disposed && revision === revisions.get(id)) onError(id, error);
      }
    }));
  }

  async function initialize({ entry, scope }: Installation) {
    const { default: definition } = await bounded(entry.load(), scope);
    scope.signal.throwIfAborted();
    if (!definition || definition.manifest?.id !== entry.manifest.id || definition.manifest.version !== entry.manifest.version
      || typeof definition.onActivate !== 'function') throw new Error('插件入口与清单不匹配。');
    await bounded(definition.onEnable?.({ manifest: entry.manifest, scope }), scope);
    scope.signal.throwIfAborted();
    return definition;
  }

  async function activate(id: string): Promise<boolean> {
    const installation = installed.get(id);
    if (disposed || !installation) return false;
    if (active?.installation === installation) return active.ready ? true : active.pending;
    void deactivate();
    const scope = installation.scope.fork('active');
    const current: NonNullable<typeof active> = {
      installation, scope, ready: false, pending: Promise.resolve(false),
    };
    active = current;
    current.pending = (async () => {
      try {
        installation.definition ??= initialize(installation).catch(error => {
          // Clean registrations from a partially initialized module before retry.
          if (installed.get(id) === installation) {
            installation.scope.signal.throwIfAborted();
            const { entry, settings } = installation;
            installed.set(id, { entry, settings, scope: createPluginEffectScope() });
            void installation.scope.dispose();
            if (active?.installation === installation) {
              void deactivate();
              onError(id, error);
            }
          }
          throw error;
        });
        const definition = await bounded(installation.definition, scope);
        scope.signal.throwIfAborted();
        const context = createContext(installation.entry.manifest, scope, installation.settings);
        await bounded(definition.onActivate(context), scope);
        scope.signal.throwIfAborted();
        if (active !== current) return false;
        current.ready = true;
        onChange();
        return true;
      } catch (error) {
        if (active === current) { void deactivate(); onError(id, error); }
        return false;
      }
    })();
    onChange();
    return current.pending;
  }

  return {
    start, configure, activate, deactivate,
    list: () => entries.filter(entry => installed.has(entry.manifest.id)).map(entry => entry.manifest),
    current: () => active?.installation.entry.manifest,
    ready: () => active?.ready === true,
    async dispose() {
      disposed = true;
      const pending = deactivate();
      const waits = [...installed.values()].map(item => item.scope.dispose());
      installed.clear();
      await Promise.all([pending, ...waits]);
    },
  };
}
