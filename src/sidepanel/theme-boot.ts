/**
 * Apply the stored/system theme before the module bundle runs.
 *
 * This lives in its own file because Manifest V3 extension pages enforce
 * `script-src 'self'`; inline scripts are blocked and can prevent the main
 * module from initializing.
 */
interface CachedAppearance {
  version?: unknown;
  accent?: string;
  font?: string;
  bodyFontSize?: number;
  density?: string;
  texture?: string;
  seasonalTheme?: string;
  grain?: boolean;
  leafSeed?: number;
  companion?: string;
  companionDoze?: boolean;
  companionScroll?: boolean;
  companionAccents?: boolean;
  showContextMeter?: boolean;
}

(function applyInitialTheme() {
  try {
    const stored = localStorage.getItem('theme');
    const dark = stored
      ? stored === 'dark'
      : Boolean(globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  } catch {
    document.documentElement.dataset.theme = 'light';
  }
  try {
    const cached = JSON.parse(localStorage.getItem('interfacePreferences') || 'null') as CachedAppearance | null;
    const preferences = cached?.version === 1 ? cached : null;
    const root = document.documentElement;
    const legacyAccent = { amber: 'parchment', tiffany: 'ocean', sage: 'matcha' };
    const rawAccent = preferences?.accent;
    const accent = ['forest', 'matcha', 'parchment', 'ocean', 'dusk', 'wine'].includes(rawAccent!)
      ? rawAccent!
      : (legacyAccent[rawAccent as keyof typeof legacyAccent] || 'forest');
    root.dataset.font = ['system', 'humanist', 'serif', 'rounded'].includes(preferences?.font!) ? preferences!.font! : 'system';
    root.dataset.bodyFontSize = [12, 13, 14, 16, 18, 20].includes(preferences?.bodyFontSize!) ? String(preferences!.bodyFontSize) : '13';
    root.dataset.density = ['compact', 'comfortable', 'spacious'].includes(preferences?.density!) ? preferences!.density! : 'comfortable';
    root.dataset.accent = accent;
    const rawTexture = preferences?.texture;
    const texture = ['none', 'grain', 'dots', 'grid', 'wood', 'leaves', 'ripple'].includes(rawTexture!)
      ? rawTexture! : rawTexture == null && preferences?.grain === true ? 'grain' : 'none';
    root.dataset.texture = texture;
    const rawSeasonal = preferences?.seasonalTheme;
    root.dataset.seasonal = rawSeasonal === 'none' || rawSeasonal === 'pixel-day' ? rawSeasonal : 'winter-spring';
    const seed = preferences?.leafSeed;
    if (Number.isInteger(seed) && seed! >= 0 && seed! < 65536) root.style?.setProperty('--leaf-seed', String(seed));
    root.dataset.companion = ['off', 'static'].includes(preferences?.companion!) ? preferences!.companion! : 'dynamic';
    for (const key of ['companionDoze', 'companionScroll', 'companionAccents'] as const) {
      root.dataset[key] = preferences?.[key] === false ? 'off' : 'on';
    }
    root.dataset.showContextMeter = preferences?.showContextMeter === true ? 'on' : 'off';
    root.dataset.grain = texture === 'grain' ? 'on' : 'off';
  } catch {
    document.documentElement.dataset.font = 'system';
    document.documentElement.dataset.bodyFontSize = '13';
    document.documentElement.dataset.density = 'comfortable';
    document.documentElement.dataset.accent = 'forest';
    document.documentElement.dataset.texture = 'none';
    document.documentElement.dataset.seasonal = 'winter-spring';
    document.documentElement.dataset.companion = 'dynamic';
    for (const key of ['companionDoze', 'companionScroll', 'companionAccents'] as const) document.documentElement.dataset[key] = 'on';
    document.documentElement.dataset.showContextMeter = 'off';
    document.documentElement.dataset.grain = 'off';
  }
  try {
    const lastConversationId = (localStorage.getItem('lastActiveConversationId') || '').trim();
    if (lastConversationId && !lastConversationId.startsWith('{')) {
      document.documentElement.classList?.add('boot-restoring');
    }
  } catch {}
})();
