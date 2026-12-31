import { allowsMotion } from '../../core/motion.ts';
import { createWinterCover } from './winter-cover.ts';
import { advanceFlake, createFlake, snowBrushes, snowCount } from './winter-flakes.ts';
import type { SnowFlake, SnowLevel, SnowPointer } from './winter-flakes.ts';

export interface SeasonalSnowController {
  setActive(next: boolean): void;
  dispose(): void;
}

const PILE_STEP = 2;
const MAX_PILE_HEIGHT = 18;
const FRAME_MS = 1000 / 60;
const FRAME_TOLERANCE_MS = 1;

function fitCanvas(ctx: CanvasRenderingContext2D, width: number, height: number, dpr: number) {
  const w = Math.round(width * dpr), h = Math.round(height * dpr);
  if (ctx.canvas.width !== w) ctx.canvas.width = w;
  if (ctx.canvas.height !== h) ctx.canvas.height = h;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

export function createSeasonalSnow(
  container: Element | null | undefined,
  random = Math.random,
  cover?: HTMLElement | null,
): SeasonalSnowController {
  if (!container || typeof container.ownerDocument?.createElement !== 'function') {
    return { setActive() {}, dispose() {} };
  }
  const doc = container.ownerDocument;
  const win = doc.defaultView;
  if (!win) return { setActive() {}, dispose() {} };
  const root = doc.documentElement;
  const history = doc.querySelector('#history-drawer');
  const scope = new AbortController();
  const { signal } = scope;
  const canvas = doc.createElement('canvas');
  canvas.className = 'seasonal-snow-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  const ctx = canvas.getContext('2d');
  const winter = createWinterCover(cover, () => sync(false));
  const front = winter?.canvas.getContext('2d');
  container.append(canvas);

  const reduced = win.matchMedia?.('(prefers-reduced-motion: reduce)');
  const contrast = win.matchMedia?.('(forced-colors: active)');
  let active = false, visible = false, dark = false;
  let level: SnowLevel = 1;
  let frameId: number | undefined;
  let lastTime = 0, nextFrameTime = 0, elapsed = 0;
  let width = 0, height = 0, coverWidth = 0, coverHeight = 0;
  let pile = new Float32Array(0);
  const flakes: SnowFlake[] = [], foreground: SnowFlake[] = [];
  let brushes: ReturnType<typeof snowBrushes> | undefined;
  let pointer: SnowPointer | undefined;
  let lastMove = -Infinity, lastInput = -Infinity;
  let skyLeft = 0, skyTop = 0, coverLeft = 0, coverTop = 0;
  let quiet = 1;

  function resize(): void {
    const rect = container!.getBoundingClientRect();
    skyLeft = rect.left;
    skyTop = rect.top;
    const nextWidth = Math.round(rect.width);
    const nextHeight = Math.round(rect.height);
    const dpr = Math.min(2, win!.devicePixelRatio || 1);
    if (winter && front) {
      const bounds = winter.canvas.getBoundingClientRect();
      coverLeft = bounds.left;
      coverTop = bounds.top;
      coverWidth = Math.round(bounds.width);
      coverHeight = Math.round(bounds.height);
      winter.measure(bounds);
      fitCanvas(front, coverWidth, coverHeight, dpr);
    }
    fitCanvas(ctx!, nextWidth, nextHeight, dpr);
    if (!nextWidth || !nextHeight) return;
    if (width === nextWidth && height === nextHeight) return;
    const prevPile = pile;
    const nextCols = Math.ceil(nextWidth / PILE_STEP) + 1;
    const nextPile = new Float32Array(nextCols);
    if (prevPile.length > 1) {
      for (let i = 0; i < nextCols; i += 1) {
        const src = (i / Math.max(1, nextCols - 1)) * (prevPile.length - 1);
        const lo = Math.floor(src);
        const hi = Math.min(prevPile.length - 1, lo + 1);
        const t = src - lo;
        nextPile[i] = prevPile[lo]! * (1 - t) + prevPile[hi]! * t;
      }
    } else {
      // Seed a gentle, wide undulating snowbank so the bottom drift feels soft right away
      for (let i = 0; i < nextCols; i += 1) {
        const ratio = i / Math.max(1, nextCols - 1);
        const wave = Math.sin(ratio * Math.PI * 2.2 + 0.4) * 1.9 + Math.cos(ratio * Math.PI * 4.6 - 0.8) * 0.8;
        nextPile[i] = Math.max(1.8, 4.4 + wave);
      }
    }

    width = nextWidth;
    height = nextHeight;
    pile = nextPile;
  }

  function depositSnow(x: number, radius: number): void {
    if (!pile.length) return;
    const center = Math.max(0, Math.min(pile.length - 1, Math.round(x / PILE_STEP)));
    const spread = 15;
    const amount = 0.14 + radius * 0.08;
    for (let offset = -spread; offset <= spread; offset += 1) {
      const idx = center + offset;
      if (idx < 0 || idx >= pile.length) continue;
      const weight = Math.exp(-(offset * offset) / 68);
      pile[idx] = Math.min(MAX_PILE_HEIGHT, pile[idx]! + amount * weight);
    }
  }

  function settlePile(dt: number): void {
    if (pile.length < 3) return;
    let sum = 0;
    for (let i = 1; i < pile.length - 1; i += 1) {
      const avg = (pile[i - 1]! + pile[i]! * 2 + pile[i + 1]!) * 0.25;
      pile[i] = pile[i]! + (avg - pile[i]!) * Math.min(0.45, dt * 7.5);
      sum += pile[i]!;
    }
    const mean = sum / Math.max(1, pile.length - 2);
    if (mean > MAX_PILE_HEIGHT * 0.72) {
      const melt = dt * 0.16;
      for (let i = 0; i < pile.length; i += 1) {
        pile[i] = Math.max(1.5, pile[i]! - melt);
      }
    }
  }

  function traceSmoothDrift(offsetY: number, scaleY: number, phaseShift: number): void {
    const stride = Math.max(6, Math.round(18 / PILE_STEP));
    const pts: Array<{ x: number; y: number }> = [];
    for (let i = 0; i < pile.length; i += stride) {
      const idx = (i + phaseShift) % pile.length;
      pts.push({ x: i * PILE_STEP, y: height - pile[idx]! * scaleY - offsetY });
    }
    const lastIdx = (pile.length - 1 + phaseShift) % pile.length;
    pts.push({ x: width, y: height - pile[lastIdx]! * scaleY - offsetY });

    ctx!.beginPath();
    ctx!.moveTo(0, height);
    ctx!.lineTo(pts[0]!.x, pts[0]!.y);
    for (let i = 0; i < pts.length - 1; i += 1) {
      const curr = pts[i]!;
      const next = pts[i + 1]!;
      const midX = (curr.x + next.x) * 0.5;
      const midY = (curr.y + next.y) * 0.5;
      ctx!.quadraticCurveTo(curr.x, curr.y, midX, midY);
    }
    const tail = pts[pts.length - 1]!;
    ctx!.lineTo(tail.x, tail.y);
    ctx!.lineTo(width, height);
    ctx!.closePath();
  }

  function drawPile(dark: boolean): void {
    if (pile.length < 4) return;
    let maxH = 0;
    for (let i = 0; i < pile.length; i += 1) {
      if (pile[i]! > maxH) maxH = pile[i]!;
    }
    if (maxH < 0.6) return;

    // Back translucent snow mist layer for soft watercolor depth
    ctx!.save();
    const backShift = Math.floor(pile.length * 0.18);
    traceSmoothDrift(1.5, 1.16, backShift);
    const backGrad = ctx!.createLinearGradient(0, height - maxH * 1.2 - 4, 0, height);
    if (dark) {
      backGrad.addColorStop(0, 'rgba(224, 214, 220, 0.22)');
      backGrad.addColorStop(1, 'rgba(180, 166, 174, 0.04)');
    } else {
      backGrad.addColorStop(0, 'rgba(235, 224, 222, 0.42)');
      backGrad.addColorStop(1, 'rgba(235, 224, 222, 0.08)');
    }
    ctx!.fillStyle = backGrad;
    ctx!.fill();
    ctx!.restore();

    // Front pillowy snowbank with soft ambient glow and no harsh outline
    ctx!.save();
    ctx!.shadowColor = dark ? 'rgba(255, 248, 246, 0.24)' : 'rgba(156, 118, 118, 0.14)';
    ctx!.shadowBlur = 10;
    ctx!.shadowOffsetY = -2;
    traceSmoothDrift(0, 1, 0);
    const frontGrad = ctx!.createLinearGradient(0, height - maxH - 2, 0, height);
    if (dark) {
      frontGrad.addColorStop(0, 'rgba(248, 242, 242, 0.56)');
      frontGrad.addColorStop(0.55, 'rgba(226, 214, 216, 0.3)');
      frontGrad.addColorStop(1, 'rgba(202, 188, 192, 0.08)');
    } else {
      frontGrad.addColorStop(0, 'rgba(255, 255, 255, 0.96)');
      frontGrad.addColorStop(0.55, 'rgba(252, 248, 246, 0.86)');
      frontGrad.addColorStop(1, 'rgba(248, 244, 241, 0.2)');
    }
    ctx!.fillStyle = frontGrad;
    ctx!.fill();
    ctx!.restore();
  }

  function populate(list: SnowFlake[], w: number, h: number) {
    const count = snowCount(w, h, level);
    if (list.length > count) list.length = count;
    for (let i = 0; i < count; i++) {
      const f = list[i];
      if (!f || f.x > w + 9 || f.y > h) list[i] = createFlake(w, h, false, random);
    }
  }

  function renderLayer(
    paint: CanvasRenderingContext2D, list: SnowFlake[], w: number, h: number,
    dt: number, gust: number, cursor?: SnowPointer,
  ) {
    const onCover = paint === front;
    paint.clearRect(0, 0, w, h);
    for (let i = 0; i < list.length; i++) {
      const f = list[i]!;
      if (dt) {
        const prevY = f.y;
        advanceFlake(f, w, elapsed, dt, gust, cursor);
        if (onCover) {
          if (f.y > h + 7 || (f.shape !== 'blur' && winter?.land(f.x, prevY, f.y))) {
            list[i] = createFlake(w, h, true, random);
            continue;
          }
        } else if (f.y >= h - (pile[Math.round(f.x / PILE_STEP)] ?? 0)) {
          depositSnow(f.x, f.size);
          list[i] = createFlake(w, h, true, random);
          continue;
        }
      }
      // Keep the title and the snow control clear even during a flurry.
      const fade = onCover ? Math.min(1, (f.x / w - .46) * 6) : 1;
      if (fade <= 0) continue;
      paint.globalAlpha = f.alpha * quiet * fade;
      const r = f.size, sprite = brushes![f.shape];
      if (f.shape === 'crystal') {
        paint.save();
        paint.translate(f.x, f.y);
        paint.rotate(f.angle);
        paint.drawImage(sprite, -r, -r, 2 * r, 2 * r);
        paint.restore();
      } else {
        paint.drawImage(sprite, f.x - r, f.y - r, 2 * r, 2 * r);
      }
    }
    paint.globalAlpha = 1;
  }

  function renderFrame(dt: number, now: number) {
    const step = dt * (level === 2 ? 1.18 : 1);
    elapsed += step;
    const gust = Math.sin(elapsed * .34) * 11 + Math.sin(elapsed * .86 + 1.3) * 6;
    const cursor = now - lastMove < 320 ? pointer : undefined;
    quiet += ((now - lastInput < 1250 ? .28 : 1) - quiet) * Math.min(1, dt * 5);
    renderLayer(ctx!, flakes, width, height, step, gust,
      cursor && { x: cursor.x - skyLeft, y: cursor.y - skyTop });
    if (dt) settlePile(dt);
    drawPile(dark);
    if (front && coverWidth && coverHeight) {
      renderLayer(front, foreground, coverWidth, coverHeight, step, gust,
        cursor && { x: cursor.x - coverLeft, y: cursor.y - coverTop });
      winter?.drawSnow(front, dt);
    }
  }

  function stopFrame() {
    if (frameId !== undefined) win!.cancelAnimationFrame(frameId);
    frameId = undefined;
  }

  function tick(now: number) {
    frameId = undefined;
    if (!visible || !level || signal.aborted || doc.hidden) return;
    // Keep a steady 60 Hz target across fractional refresh intervals. Never replay missed frames.
    if (now + FRAME_TOLERANCE_MS >= nextFrameTime) {
      renderFrame(Math.min(.08, (now - lastTime) / 1000), now);
      lastTime = now;
      nextFrameTime += FRAME_MS;
      if (nextFrameTime <= now + FRAME_TOLERANCE_MS) nextFrameTime = now + FRAME_MS;
    }
    frameId = win!.requestAnimationFrame(tick);
  }

  function sync(measure = true) {
    if (signal.aborted) return;
    stopFrame();
    // Keep the last frame behind a modal drawer. The wide dock leaves the scene visible.
    if (active && !doc.hidden && root.dataset.seasonal === 'winter-spring' && !contrast?.matches
        && history?.getAttribute('aria-modal') === 'true') return;
    visible = active && !doc.hidden && root.dataset.seasonal === 'winter-spring' && !contrast?.matches;
    canvas.hidden = !visible;
    const night = root.dataset.theme === 'dark';
    const still = !!reduced?.matches || !allowsMotion(canvas) || !ctx;
    level = winter?.sync(visible, night, still) ?? (still ? 0 : 1);
    if (!visible || !ctx) {
      pointer = undefined;
      front?.clearRect(0, 0, coverWidth, coverHeight);
      return;
    }
    if (!brushes || dark !== night) brushes = snowBrushes(doc, night);
    dark = night;
    if (measure) resize();
    if (!canvas.width || !canvas.height) return;
    populate(flakes, width, height);
    populate(foreground, coverWidth, coverHeight);
    lastTime = win!.performance.now();
    nextFrameTime = lastTime + FRAME_MS;
    if (!level) quiet = 1;
    renderFrame(0, lastTime);
    if (level) frameId = win!.requestAnimationFrame(tick);
  }

  const update = () => sync();
  const attributes = new win.MutationObserver(update);
  attributes.observe(root, { attributes: true, attributeFilter: ['data-seasonal', 'data-theme'] });
  if (history) attributes.observe(history, { attributes: true, attributeFilter: ['aria-modal'] });
  const sizes = new win.ResizeObserver(() => { if (visible) sync(); });
  sizes.observe(container);
  if (winter) sizes.observe(winter.canvas);
  doc.addEventListener('visibilitychange', update, { signal });
  reduced?.addEventListener('change', update, { signal });
  contrast?.addEventListener('change', update, { signal });
  container.parentElement?.addEventListener('pointermove', event => {
    if (!visible || !level || event.pointerType === 'touch') return;
    pointer = { x: event.clientX, y: event.clientY };
    lastMove = win.performance.now();
  }, { signal, passive: true });
  doc.querySelector('#message-input')?.addEventListener('input', () => {
    if (visible && level) lastInput = win.performance.now();
  }, { signal });
  sync();

  return {
    setActive(next: boolean) {
      if (next === active) return;
      active = next;
      sync();
    },
    dispose() {
      scope.abort();
      stopFrame();
      attributes.disconnect();
      sizes.disconnect();
      winter?.dispose();
      front?.clearRect(0, 0, coverWidth, coverHeight);
      canvas.remove();
    },
  };
}
