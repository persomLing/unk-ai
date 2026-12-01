export const APPEARANCE_STORAGE_KEY = 'interfacePreferences';

export const DEFAULT_APPEARANCE = Object.freeze({
  version: 1,
  font: 'system',
  bodyFontSize: 13,
  density: 'comfortable',
  accent: 'forest',
  texture: 'none',
  companion: 'dynamic',
  companionDoze: true,
  companionScroll: true,
  companionAccents: true,
});

const FONTS = new Set(['system', 'humanist', 'serif', 'rounded']);
const BODY_FONT_SIZES = new Set([12, 13, 14, 16, 18, 20]);
const DENSITIES = new Set(['compact', 'comfortable', 'spacious']);
const ACCENTS = new Set(['forest', 'matcha', 'parchment', 'ocean', 'dusk', 'wine']);
const LEGACY_ACCENT_MAP = Object.freeze({ amber: 'parchment', tiffany: 'ocean', sage: 'matcha' });
const TEXTURES = new Set(['none', 'grain', 'dots', 'grid', 'wood', 'leaves', 'ripple']);

function normalizeAccent(value) {
  if (ACCENTS.has(value)) return value;
  if (Object.prototype.hasOwnProperty.call(LEGACY_ACCENT_MAP, value)) return LEGACY_ACCENT_MAP[value];
  return DEFAULT_APPEARANCE.accent;
}

export function normalizeAppearance(value) {
  if (!value || typeof value !== 'object' || value.version !== 1) return { ...DEFAULT_APPEARANCE };
  return {
    version: 1,
    font: FONTS.has(value.font) ? value.font : DEFAULT_APPEARANCE.font,
    bodyFontSize: BODY_FONT_SIZES.has(value.bodyFontSize) ? value.bodyFontSize : DEFAULT_APPEARANCE.bodyFontSize,
    density: DENSITIES.has(value.density) ? value.density : DEFAULT_APPEARANCE.density,
    accent: normalizeAccent(value.accent),
    texture: TEXTURES.has(value.texture) ? value.texture : value.texture == null && value.grain === true ? 'grain' : DEFAULT_APPEARANCE.texture,
    ...(Number.isInteger(value.leafSeed) && value.leafSeed >= 0 && value.leafSeed < 65536 ? { leafSeed: value.leafSeed } : {}),
    companion: ['dynamic', 'static', 'off'].includes(value.companion) ? value.companion : DEFAULT_APPEARANCE.companion,
    companionDoze: value.companionDoze !== false,
    companionScroll: value.companionScroll !== false,
    companionAccents: value.companionAccents !== false,
  };
}

export function applyAppearance(document, value) {
  const appearance = normalizeAppearance(value);
  const root = document.documentElement;
  root.dataset.font = appearance.font;
  root.dataset.bodyFontSize = String(appearance.bodyFontSize);
  root.dataset.density = appearance.density;
  root.dataset.accent = appearance.accent;
  root.dataset.texture = appearance.texture;
  if (appearance.leafSeed != null) root.style?.setProperty('--leaf-seed', String(appearance.leafSeed));
  else root.style?.removeProperty('--leaf-seed');
  root.dataset.companion = appearance.companion;
  for (const key of ['companionDoze', 'companionScroll', 'companionAccents']) {
    root.dataset[key] = appearance[key] ? 'on' : 'off';
  }
  root.dataset.grain = appearance.texture === 'grain' ? 'on' : 'off';
  try { document.defaultView.localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(appearance)); } catch {}
  return appearance;
}
