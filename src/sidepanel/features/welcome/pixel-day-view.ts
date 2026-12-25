import { createPixelClock } from './pixel-clock.ts';
import type { PixelClockMode } from './pixel-clock.ts';
import { formatPixelHour, pixelMinute } from './pixel-day-palette.ts';
import { createLake } from './pixel-lake.ts';
import type { PixelDayState } from './pixel-day-palette.ts';

const presets = [ ['晨雾', 6.5], ['晴空', 11], ['听雨', 15.5], ['晚霞', 18.5], ['星夜', 22] ] as const;
const glyphs = [
  'M1 5h2V3h2V2h3v1h2v2h1v1H1zM0 8h8v1H0zm4 2h8v1H4z',
  'M5 0h2v2H5zm0 10h2v2H5zM0 5h2v2H0zm10 0h2v2h-2zM2 2h1v1H2zm7 0h1v1H9zM2 9h1v1H2zm7 0h1v1H9zM4 3h4v1h1v4H8v1H4V8H3V4h1z',
  'M1 4h2V2h2V1h3v1h1v2h2v3H1zM2 8h1v2H2zm3 1h1v2H5zm3-1h1v2H8z',
  'M2 7V4h1V3h2V2h2v1h2v1h1v3zM0 8h12v1H0zm3 2h6v1H3z',
  'M5 1H3v1H2v1H1v5h1v1h1v1h2v1h3v-1h2V9h1V7H9v1H6V7H5V6H4V3h1zM9 1h1v1h1v1h-1v1H9V3H8V2h1z',
];

export function createPixelDayStage(cover: HTMLElement | null | undefined) {
  const noop = { setActive(_next: boolean) {}, toggle: () => false, dispose() {} };
  if (!cover?.ownerDocument?.defaultView) return noop;
  const doc = cover.ownerDocument, win = doc.defaultView!;
  const controller = new AbortController();
  const { signal } = controller;
  const reduced = win.matchMedia('(prefers-reduced-motion: reduce)');
  const stage = doc.createElement('div');
  stage.className = 'welcome-pixel-stage';
  stage.innerHTML = `<canvas class="welcome-pixel-canvas" aria-hidden="true"></canvas>
    <span class="welcome-pixel-hud" aria-hidden="true"></span>
    <div class="pixel-controls">
      <div class="welcome-pixel-scrubber" tabindex="0" role="slider" aria-valuemin="0" aria-valuemax="1439" aria-label="湖畔时间，方向键调分钟，翻页键调小时" title="拖动预览，松开固定，Esc 取消 · 方向键调分钟，按住 Shift 调 15 分钟 · Page Up / Down 调小时">
        <div class="pixel-track"></div><div class="welcome-pixel-thumb"></div>
        <span class="welcome-pixel-thumb-label"></span>
      </div>
      <div class="pixel-presets" role="group" aria-label="快捷场景">
        ${presets.map(([label], i) => `<button type="button"><svg width="12" height="12" viewBox="0 0 12 12" shape-rendering="crispEdges" aria-hidden="true"><path fill="currentColor" d="${glyphs[i]}"/></svg>${label}</button>`).join('')}
        <button type="button" class="pixel-now" title="回到现在，自动跟随本机时间"></button>
      </div>
    </div>`;
  cover.append(stage);
  const canvas = stage.querySelector('canvas')!;
  const lake = createLake(canvas);
  const condition = stage.querySelector<HTMLElement>('.welcome-pixel-hud')!;
  const scrubber = stage.querySelector<HTMLElement>('.welcome-pixel-scrubber')!;
  const label = scrubber.querySelector('span')!;
  const ticks = [0, 6, 12, 18, 24].map(h => {
    const tick = doc.createElement('span');
    tick.className = 'pixel-tick';
    tick.setAttribute('aria-hidden', 'true');
    tick.textContent = String(h).padStart(2, '0');
    tick.style.left = `${h / 24 * 100}%`;
    scrubber.append(tick);
    return tick;
  });
  const buttons = [...stage.querySelectorAll<HTMLButtonElement>('.pixel-presets button')];
  const now = buttons.at(-1)!;
  let active = false, visible = true, disposed = false;
  let minute = 0, scene: PixelDayState | null = null;
  let timer: number | undefined, elapsed = 0, lastFrame = 0;
  let pointer: number | null = null, left = 0, width = 0, labelWidth = 42;
  let previewFrame: number | undefined, pendingX = 0;
  function stop() { win.clearTimeout(timer); timer = undefined; lastFrame = 0; }
  function frame() {
    timer = undefined;
    if (!active || !visible || !scene || doc.hidden || disposed) return;
    const t = win.performance.now();
    if (lastFrame) elapsed += Math.min(.15, (t - lastFrame) / 1000);
    lastFrame = t;
    lake.draw(scene, elapsed);
    if (!reduced.matches) timer = win.setTimeout(frame, scene.rainIntensity > .2 ? 56 : 95);
  }
  function restart() { stop(); frame(); }
  function align() {
    if (!width) return;
    const pct = minute / 1439;
    const center = Math.min(width - labelWidth / 2, Math.max(labelWidth / 2, width * pct));
    scrubber.style.setProperty('--progress', `${width * pct}px`);
    label.style.transform = `translateX(${center - labelWidth / 2}px)`;
    ticks.forEach((tick, i) => {
      const overlaps = Math.abs(width * i / 4 - center) < labelWidth / 2 + 11;
      if (tick.hidden !== overlaps) tick.hidden = overlaps;
    });
  }
  function resize() {
    if (!active || !scene || disposed) return;
    const box = canvas.getBoundingClientRect();
    if (!box.width || !box.height) return;
    const nextW = Math.max(132, Math.min(282, Math.round(box.width / 2.18)));
    const nextH = Math.round(box.height / 2.18);
    ({ left, width } = scrubber.getBoundingClientRect());
    labelWidth = label.getBoundingClientRect().width;
    if (canvas.width !== nextW) canvas.width = nextW;
    if (canvas.height !== nextH) canvas.height = nextH;
    align();
    restart();
  }
  function project(state: PixelDayState | null, mode: PixelClockMode | null) {
    // A choice made in another window supersedes any local drag in progress.
    if (mode !== 'preview') endDrag();
    const first = !scene;
    const changed = scene !== state;
    scene = state;
    if (!state) {
      stop();
      return;
    }
    if (condition.textContent !== state.caption) condition.textContent = state.caption;
    const time = formatPixelHour(state.hour);
    minute = pixelMinute(state.hour);
    if (label.textContent !== time) label.textContent = time;
    scrubber.setAttribute('aria-valuenow', String(minute));
    const status = mode === 'following' ? '跟随本机' : mode === 'preview' ? '预览' : '固定时间';
    scrubber.setAttribute('aria-valuetext', `${time} ${state.caption}，${status}`);
    if (stage.dataset.mode !== mode) {
      stage.dataset.mode = mode ?? '';
      now.textContent = mode === 'following' ? '跟随中' : '回到现在';
      now.setAttribute('aria-pressed', String(mode === 'following'));
    }
    presets.forEach(([, hour], i) => {
      const pressed = String(mode === 'fixed' && state.hour === hour);
      if (buttons[i]!.getAttribute('aria-pressed') !== pressed) buttons[i]!.setAttribute('aria-pressed', pressed);
    });
    if (first) resize();
    else if (changed) { align(); restart(); }
  }
  const clock = createPixelClock(doc, doc.querySelector('#theme-toggle'), project);
  presets.forEach(([, hour], i) => buttons[i]!.addEventListener('click', () => clock.select(hour)));
  now.addEventListener('click', () => clock.select(null));
  const at = (x: number) => Math.min(1439, Math.max(0, Math.round((x - left) / Math.max(1, width) * 1440)));
  function endDrag() {
    if (previewFrame != null) {
      win.cancelAnimationFrame(previewFrame);
      previewFrame = undefined;
    }
    const id = pointer;
    pointer = null;
    if (id !== null && scrubber.hasPointerCapture(id)) scrubber.releasePointerCapture(id);
  }
  scrubber.addEventListener('pointerdown', e => {
    if (!active || !scene || pointer !== null || e.button !== 0) return;
    ({ left, width } = scrubber.getBoundingClientRect());
    pointer = e.pointerId;
    scrubber.setPointerCapture(pointer);
    scrubber.focus({ preventScroll: true });
    clock.preview(at(e.clientX) / 60);
    e.preventDefault();
  });
  scrubber.addEventListener('pointermove', e => {
    if (e.pointerId !== pointer) return;
    pendingX = e.clientX;
    if (previewFrame != null) return;
    previewFrame = win.requestAnimationFrame(() => {
      previewFrame = undefined;
      const next = at(pendingX);
      if (pointer !== null && next !== minute) clock.preview(next / 60);
    });
  });
  scrubber.addEventListener('pointerup', e => {
    if (e.pointerId !== pointer) return;
    endDrag(); clock.select(at(e.clientX) / 60);
  });
  function cancelDrag(e: PointerEvent) {
    if (e.pointerId === pointer) { endDrag(); clock.cancelPreview(); }
  }
  scrubber.addEventListener('pointercancel', cancelDrag);
  scrubber.addEventListener('lostpointercapture', cancelDrag);
  scrubber.addEventListener('dblclick', () => clock.select(null));
  scrubber.addEventListener('keydown', e => {
    if (e.key === 'Escape' && pointer !== null) {
      e.preventDefault(); e.stopPropagation();
      endDrag(); clock.cancelPreview();
      return;
    }
    const step = e.shiftKey ? 15 : 1;
    const keys: Record<string, number> = { ArrowRight: step, ArrowUp: step, ArrowLeft: -step, ArrowDown: -step,
      PageUp: 60, PageDown: -60, Home: -minute, End: 1439 - minute };
    if (!Object.hasOwn(keys, e.key)) return;
    e.preventDefault(); e.stopPropagation();
    clock.select(Math.min(1439, Math.max(0, minute + keys[e.key]!)) / 60);
  });
  const layout = new win.ResizeObserver(resize);
  layout.observe(canvas); layout.observe(label);
  const viewport = new win.IntersectionObserver(([entry]) => { visible = Boolean(entry?.isIntersecting); restart(); });
  viewport.observe(canvas);
  reduced.addEventListener('change', restart, { signal });
  doc.addEventListener('visibilitychange', () => {
    if (doc.hidden && pointer !== null) { endDrag(); clock.cancelPreview(); }
    restart();
  }, { signal });
  return {
    toggle: clock.toggle,
    setActive(next: boolean) {
      if (disposed || next === active) return;
      active = next;
      if (next) resize();
      else {
        if (pointer !== null) { endDrag(); clock.cancelPreview(); }
        stop();
      }
    },
    dispose() {
      disposed = true;
      controller.abort(); viewport.disconnect(); layout.disconnect();
      endDrag(); stop(); clock.dispose(); stage.remove();
    },
  };
}
