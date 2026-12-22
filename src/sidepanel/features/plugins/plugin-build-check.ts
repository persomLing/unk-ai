export const RUNTIME_BUILD_STAMP_KEY = 'unk_runtime_build_stamp';

export interface RuntimeBuildStamp {
  optionsModule?: string;
  sidepanelModule?: string;
  capturedAt: number;
}

type PackagedPagePath = 'src/options/index.html' | 'src/sidepanel/index.html';
type RuntimeUrlApi = Pick<typeof chrome.runtime, 'getURL'>;
type SessionStorageWriter = Pick<chrome.storage.StorageArea, 'set'>;
type SessionStorageReader = Pick<chrome.storage.StorageArea, 'get'>;

const MODULE_SCRIPT_TAG_RE = /<script\b[^>]*>/gi;
const MODULE_TYPE_RE = /(?:^|\s)type\s*=\s*(?:"module"|'module'|module)(?=[\s>]|$)/i;
const SCRIPT_SRC_RE = /(?:^|\s)src\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i;

/** Extract the entry module script URL from an HTML document without relying on DOMParser. */
export function extractEntryModuleSrc(markup: string): string | null {
  if (!markup) return null;
  for (const match of markup.matchAll(MODULE_SCRIPT_TAG_RE)) {
    const tag = match[0];
    if (!MODULE_TYPE_RE.test(tag)) continue;
    const srcMatch = SCRIPT_SRC_RE.exec(tag);
    const src = srcMatch?.[1] ?? srcMatch?.[2] ?? srcMatch?.[3];
    if (src) return src;
  }
  return null;
}

/** Read the current on-disk entry module URL for a packaged extension HTML page. */
export async function readPackagedEntryScript(
  pagePath: PackagedPagePath,
  options: {
    runtime?: RuntimeUrlApi;
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
    timeoutMs?: number;
  } = {},
): Promise<string | null> {
  const runtime = options.runtime ?? globalThis.chrome?.runtime;
  if (!runtime?.getURL) return null;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') return null;

  const timeoutSignal = AbortSignal.timeout(options.timeoutMs ?? 3000);
  const requestSignal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;
  try {
    const response = await fetchImpl(runtime.getURL(pagePath), {
      cache: 'no-store',
      signal: requestSignal,
    });
    if (!response.ok) return null;
    const markup = await response.text();
    options.signal?.throwIfAborted();
    return extractEntryModuleSrc(markup);
  } catch {
    options.signal?.throwIfAborted();
    return null;
  }
}

/** Snapshot the running build's entry script URLs into session storage on startup or reload. */
export async function recordRuntimeBuildStamp(options: {
  runtime?: RuntimeUrlApi;
  storage?: SessionStorageWriter;
  fetchImpl?: typeof fetch;
  now?: () => number;
} = {}): Promise<RuntimeBuildStamp | null> {
  const runtime = options.runtime ?? globalThis.chrome?.runtime;
  const storage = options.storage ?? globalThis.chrome?.storage?.session;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const now = options.now ?? Date.now;
  if (!runtime?.getURL || typeof fetchImpl !== 'function') return null;

  const [optionsModule, sidepanelModule] = await Promise.all([
    readPackagedEntryScript('src/options/index.html', { runtime, fetchImpl }),
    readPackagedEntryScript('src/sidepanel/index.html', { runtime, fetchImpl }),
  ]);
  if (!optionsModule && !sidepanelModule) return null;

  const stamp: RuntimeBuildStamp = {
    ...(optionsModule ? { optionsModule } : {}),
    ...(sidepanelModule ? { sidepanelModule } : {}),
    capturedAt: now(),
  };
  if (storage?.set) {
    try {
      await storage.set({ [RUNTIME_BUILD_STAMP_KEY]: stamp });
    } catch {
      // Session storage may be unavailable in restricted contexts.
    }
  }
  return stamp;
}

/** Compare both the current page's loaded script and the recorded runtime stamp against disk. */
export async function detectBuiltExtensionUpdate(options: {
  page: 'options' | 'sidepanel';
  loadedModule: string | null;
  runtime?: RuntimeUrlApi;
  storage?: SessionStorageReader;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}): Promise<boolean> {
  const runtime = options.runtime ?? globalThis.chrome?.runtime;
  if (!runtime?.getURL) return false;
  const storage = options.storage ?? globalThis.chrome?.storage?.session;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') return false;

  const readStamp = async (): Promise<Partial<RuntimeBuildStamp> | null> => {
    if (!storage?.get) return null;
    try {
      const record = await storage.get(RUNTIME_BUILD_STAMP_KEY);
      const value = record?.[RUNTIME_BUILD_STAMP_KEY];
      return value && typeof value === 'object' ? value as Partial<RuntimeBuildStamp> : null;
    } catch {
      return null;
    }
  };

  const [packagedOptions, packagedSidepanel, stamp] = await Promise.all([
    readPackagedEntryScript('src/options/index.html', { runtime, fetchImpl, signal: options.signal }),
    readPackagedEntryScript('src/sidepanel/index.html', { runtime, fetchImpl, signal: options.signal }),
    readStamp(),
  ]);
  options.signal?.throwIfAborted();

  if (options.page === 'options' && options.loadedModule && packagedOptions && packagedOptions !== options.loadedModule) {
    return true;
  }
  if (options.page === 'sidepanel' && options.loadedModule && packagedSidepanel && packagedSidepanel !== options.loadedModule) {
    return true;
  }
  if (stamp?.optionsModule && packagedOptions && packagedOptions !== stamp.optionsModule) {
    return true;
  }
  if (stamp?.sidepanelModule && packagedSidepanel && packagedSidepanel !== stamp.sidepanelModule) {
    return true;
  }
  return false;
}
