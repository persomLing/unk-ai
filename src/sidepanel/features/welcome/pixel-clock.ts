import { paintTheme } from '../../../ui/theme-control.ts';
import {
  DEFAULT_PIXEL_DAY_HOUR, DEFAULT_PIXEL_NIGHT_HOUR, PIXEL_DAY_HOUR_STORAGE_KEY, PIXEL_DAY_THEME_ID,
  applyPixelDayTokens, clearPixelDayTokens, fixedPixelHour, pixelMinute, saveStoredPixelDayHour,
} from './pixel-day-palette.ts';
import type { PixelDayState } from './pixel-day-palette.ts';

export type PixelClockMode = 'following' | 'fixed' | 'preview';

/** The selected minute owns both the palette and the theme button. An animation
 * or a delayed storage notification is never an instruction to change time. */
export function createPixelClock(doc: Document, button: HTMLButtonElement | null,
  change: (state: PixelDayState | null, mode: PixelClockMode | null) => void = () => {}) {
  const win = doc.defaultView!;
  const root = doc.documentElement;
  const enabled = () => root.dataset.seasonal === PIXEL_DAY_THEME_ID;
  let storage: Storage | undefined;
  try { storage = win.localStorage; } catch { /* session-only */ }
  let fixed = fixedPixelHour(storage);
  let day = DEFAULT_PIXEL_DAY_HOUR, night = DEFAULT_PIXEL_NIGHT_HOUR;
  let current: PixelDayState | undefined;
  let committedTheme: 'light' | 'dark' | undefined;
  let previewing = false;
  let retrySave = false;
  let writeRevision = 0;
  let timer: number | undefined;
  let disposed = false;

  function refresh(preview?: number) {
    win.clearTimeout(timer);
    if (disposed || !enabled()) return;
    const now = new Date();
    const hour = preview ?? fixed ?? (now.getHours() + now.getMinutes() / 60);
    if (!current || current.hour !== hour) current = applyPixelDayTokens(doc, hour);
    const theme = current.ui.isNight ? 'dark' : 'light';
    if (root.dataset.theme !== theme || (button && button.dataset.themeIcon !== theme)) paintTheme(doc, button, theme, false);
    previewing = preview != null;
    if (!previewing) {
      if (current.ui.isNight) night = hour;
      else day = hour;
      if (committedTheme !== theme || retrySave) {
        committedTheme = theme;
        retrySave = false;
        const revision = ++writeRevision;
        try { storage?.setItem('theme', theme); } catch { /* session-only */ }
        void globalThis.chrome?.storage?.local?.set({ theme }).catch(() => {
          if (!disposed && revision === writeRevision) retrySave = true;
        });
      }
      if (fixed == null && !doc.hidden) {
        timer = win.setTimeout(refresh, 60015 - now.getSeconds() * 1000 - now.getMilliseconds());
      }
    }
    change(current, previewing ? 'preview' : fixed == null ? 'following' : 'fixed');
  }

  function select(hour: number | null) {
    if (disposed || !enabled()) return;
    fixed = hour == null ? null : pixelMinute(hour) / 60;
    if (fixed == null) {
      try { storage?.removeItem(PIXEL_DAY_HOUR_STORAGE_KEY); } catch { /* session-only */ }
    } else saveStoredPixelDayHour(storage, fixed);
    refresh();
  }

  function restorePreview() {
    if (previewing && committedTheme) paintTheme(doc, button, committedTheme, false);
    previewing = false;
  }

  function sync() {
    if (disposed) return;
    if (enabled()) {
      fixed = fixedPixelHour(storage);
      current = undefined;
      refresh();
    } else if (current) {
      win.clearTimeout(timer);
      current = undefined;
      restorePreview();
      committedTheme = undefined;
      clearPixelDayTokens(doc);
      change(null, null);
    }
  }
  const visibility = () => doc.hidden ? win.clearTimeout(timer) : refresh();
  const onStorage = (event: StorageEvent) => {
    if (event.key === PIXEL_DAY_HOUR_STORAGE_KEY || event.key === null) sync();
  };
  const observer = new win.MutationObserver(sync);
  observer.observe(root, { attributes: true, attributeFilter: ['data-seasonal'] });
  doc.addEventListener('visibilitychange', visibility);
  win.addEventListener('storage', onStorage);
  sync();
  return {
    select,
    preview(hour: number) { refresh(pixelMinute(hour) / 60); },
    cancelPreview() { refresh(); },
    toggle() {
      if (disposed || !enabled()) return false;
      select(current?.ui.isNight ? day : night);
      return true;
    },
    dispose() {
      disposed = true;
      restorePreview();
      observer.disconnect();
      win.clearTimeout(timer);
      doc.removeEventListener('visibilitychange', visibility);
      win.removeEventListener('storage', onStorage);
    },
  };
}
