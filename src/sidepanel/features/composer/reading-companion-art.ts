import type { CompanionFrame, SpriteMotion, SpriteName } from './companion-sprite-motion.ts';
import type { Contour } from './companion-sprite-mesh.ts';
import type { SleepAtlasData } from './companion-sprite-sleep.ts';

type AssetName = SpriteName | 'sleep-transitions';
type FrameState = { key: SpriteName; now: number; shape?: Contour | null };
type PendingAsset = { promise: Promise<boolean>; cancel(): void };

export interface CompanionPainter {
  (frame: CompanionFrame): boolean;
  ready?: Promise<boolean>;
  prepareSleep?(): Promise<boolean>;
  preload?(): Promise<boolean>;
  dispose?(): void;
}

import { SPRITE_NAMES, spriteMotion, sleepAnchors, SLEEP_BUBBLE_MS } from './companion-sprite-motion.ts';
import { makeMesh, paintMesh, parseContour, releaseMesh, warpedContour } from './companion-sprite-mesh.ts';
import { createSleepAtlas } from './companion-sprite-sleep.ts';
import { createEyePainter } from './companion-sprite-eyes.ts';

export { COMPANION_GESTURES } from './reading-companion-state.ts';
export { SLEEP_BUBBLE_MS };

const W = 168, H = 116;
const sleepSheet = 'sleep-transitions';
const bound = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, hi));
function smooth(v: number): number {
  const t = bound(v, 0, 1);
  return t * t * (3 - 2 * t);
}
const envelope = (v: number, a: number, b: number, c: number, d: number) => smooth((v - a) / (b - a)) * (1 - smooth((v - c) / (d - c)));

// Vite resolves the literal directory and extension. The offline manual can supply
// its embedded data URLs through the same filename contract.
const imageUrl = (name: string) => new URL(`./xiaojian/${name}.webp`, import.meta.url).href;
function defaultAssetUrl(filename: string): string {
  if (filename === 'contours.json') return new URL('./xiaojian/contours.json', import.meta.url).href;
  if (filename === 'sleep-transitions.json') return new URL('./xiaojian/sleep-transitions.json', import.meta.url).href;
  return imageUrl(filename.slice(0, -5));
}

export function createCompanionPainter(canvas: HTMLCanvasElement, hitArea: SVGSVGElement, { assetUrl = defaultAssetUrl }: { assetUrl?: (file: string) => string } = {}): CompanionPainter | null {
  const g = canvas.getContext('2d')!;
  if (!g) return null;
  const win = canvas.ownerDocument.defaultView!;
  const eyePatch = createEyePainter(canvas.ownerDocument);
  let sleepAtlas: ReturnType<typeof createSleepAtlas> = null, sleepingAssets: Promise<boolean> | null = null;
  const hit = hitArea.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'path');
  hitArea.setAttribute('viewBox', '0 0 168 116');
  hitArea.setAttribute('preserveAspectRatio', 'none');
  hit.setAttribute('fill', 'transparent');
  hit.setAttribute('fill-rule', 'evenodd');
  hitArea.append(hit);

  let disposed = false, lastFrame: CompanionFrame | null = null, requested: SpriteName = 'neutral', previous: FrameState | null = null;
  let correctionX = 0, correctionY = 0, changedAt = -Infinity;
  let hairPosition = 0, hairSpeed = 0;
  let lastD = '', contourData: Partial<Record<SpriteName, string>> | null = null;
  const images = new Map<AssetName, HTMLImageElement>(), pending = new Map<AssetName, PendingAsset>(),
    failed = new Set<AssetName>(), shapes = new Map<SpriteName, Contour | null>();
  const controller = new AbortController();
  const inkPaths = new Map<string, Path2D>();
  function path(d: string, fill?: string | null, stroke?: string, width = 1): void {
    if (!inkPaths.has(d)) inkPaths.set(d, new Path2D(d));
    const p = inkPaths.get(d)!;
    if (fill) { g.fillStyle = fill; g.fill(p); }
    if (stroke) { g.strokeStyle = stroke; g.lineWidth = width; g.stroke(p); }
  }
  function load(name: AssetName): Promise<boolean> {
    if (disposed || failed.has(name)) return Promise.resolve(false);
    if (images.has(name)) return Promise.resolve(true);
    if (pending.has(name)) return pending.get(name)!.promise;
    const image = new win.Image();
    let resolve: (success: boolean) => void;
    const promise = new Promise<boolean>(r => { resolve = r; });
    const complete = (success: boolean) => {
      if (!pending.delete(name)) return;
      image.onload = image.onerror = null;
      if (success && !disposed) images.set(name, image);
      else failed.add(name);
      resolve(success && !disposed);
      if (!disposed && success && lastFrame && (requested === name || !previous)) render(lastFrame);
    };
    pending.set(name, { promise, cancel() { complete(false); image.removeAttribute('src'); } });
    image.onload = () => complete(true);
    image.onerror = () => complete(false);
    image.decoding = 'async';
    try { image.src = assetUrl(name + '.webp'); }
    catch { complete(false); }
    return promise;
  }
  const metadata = (async () => {
    try {
      const response = await win.fetch(assetUrl('contours.json'), { signal: controller.signal });
      if (!response.ok) return false;
      const data = await response.json();
      if (disposed) return false;
      contourData = data;
      if (lastFrame) render(lastFrame);
      return true;
    } catch { return false; }
  })();

  // Hand-letter the marginalia so their strokes stay legible on a 68px-wide canvas.
  const thoughts = [
    { x: 20, y: 48, tilt: -0.16, gold: false, strokes: [
      'M-6 -3 l6 7 M0 -4 l-7 8 M2 -6 q2 -4 4 -2 q2 2 -3 5 h5', 'M-4 -6 q3 -2 4 3 l4 8 M0 -1 l-5 7'] },
    { x: 134, y: 26, tilt: 0.14, gold: true, strokes: [
      'M4 -5 h-8 l5 5 l-5 5 h9', 'M-8 0 l3 -1 l2 6 l3 -11 h8 M2 -2 h4 l-3 6'] },
    { x: 149, y: 54, tilt: -0.12, gold: false, strokes: [
      'M-4 -4 q4 -4 6 -1 q1 2 -3 4 q5 -1 4 3 q-2 4 -8 1', 'M-4 -3 q1 -5 6 -3 q4 2 0 5 q-2 1 -2 3 M0 5 v0.4'] },
  ];
  function thoughtMarks(strength: number, time: number, dark?: boolean): void {
    if (strength < 0.015) return;
    const restingMark = Math.floor(time / 8000) % thoughts.length;
    for (const [i, mark] of thoughts.entries()) {
      if (i === restingMark) continue;
      const cycle = time / 4400 + i / 3;
      const progress = cycle % 1;
      const alpha = envelope(progress, 0, 0.17, 0.63, 0.86) * strength;
      if (alpha < 0.015) continue;
      g.save();
      g.globalAlpha = alpha * 0.9;
      g.translate(mark.x + 2 * Math.sin(progress * Math.PI), mark.y - 7 * progress);
      g.rotate(mark.tilt + 0.12 * progress);
      const color = mark.gold ? (dark ? '#ecc98d' : '#997344') : (dark ? '#b2d8c5' : '#527e72');
      path(mark.strokes[Math.floor(cycle) % mark.strokes.length]!, null, color, 1.85);
      g.restore();
    }
  }
  function sleepMarks(sleep: number, age: number, dark?: boolean): void {
    if (sleep < 0.45) return;
    const strength = smooth((sleep - 0.45) / 0.55);
    const rim = dark ? '#accdc5' : '#74978e';
    const letter = dark ? '#d7ebe2' : '#50776f';
    const z = 'M-3.5 -3 h7 l-7 6 h7';
    g.save();
    g.globalAlpha = 0.85 * strength;
    g.translate(134, 51);
    g.rotate(-0.13);
    path(z, null, letter, 1.7);
    g.restore();
    for (let i = 0; i < 2; i++) {
      const t = (age - 850 * i) / (SLEEP_BUBBLE_MS - 850);
      if (t <= 0 || t >= 1) continue;
      g.save();
      g.globalAlpha = strength * envelope(t, 0, 0.15, 0.73, 1);
      g.translate(135 + 14 * t + 2 * Math.sin(t * Math.PI * 2), 48 - 28 * t);
      const scale = 0.58 + 0.42 * t;
      g.scale(scale, scale);
      g.rotate(-0.12 + 0.18 * t);
      path('M-8 4 C-14 -4 -7 -10 1 -10 C12 -10 15 0 8 5 Q4 9 -2 7 L-8 10 L-7 6Z',
        dark ? '#344740' : '#f2f5e9', rim, 1.3);
      path(z, null, letter, 1.9);
      g.restore();
    }
  }
  function decorations(m: SpriteMotion, frame: CompanionFrame): void {
    if (frame.dark) {
      g.save();
      g.globalCompositeOperation = 'source-atop';
      const lamp = g.createRadialGradient(81, 112, 1, 81, 109, 58);
      lamp.addColorStop(0, 'rgba(255,208,131,.22)');
      lamp.addColorStop(.65, 'rgba(255,200,124,.07)');
      lamp.addColorStop(1, 'rgba(255,200,124,0)');
      g.fillStyle = lamp;
      g.fillRect(0, 49, W, 67);
      g.restore();
    }
    if (!frame.animated) return;
    const workAge = frame.workAge || 0;
    thoughtMarks(m.think, workAge, frame.dark);
    sleepMarks(m.sleep, frame.sleepBreathAge ?? Infinity, frame.dark);
    if (m.note > .01) {
      const t = m.noteProgress;
      g.save();
      g.globalAlpha = .86 * m.note;
      g.translate(139 + 5 * t, 45 - 11 * t);
      g.rotate(-.15 + .23 * t);
      path('M0 0 V-8.5 Q2 -7.7 3.9 -5.9 Q6 -3.6 3.2 -1.4 Q4.4 -4 1.5 -4.8 V1.6 C1.4 4.8 -4.5 6 -5 3.4 C-5.4 1 -2.5 -.4 0 0 Z',
        frame.dark ? '#b0d9c2' : '#557d6a');
      g.restore();
    }
    if (m.star > .01) {
      g.save();
      g.globalAlpha = m.star * .85;
      g.translate(m.key === 'draw' ? 60 : 47, m.key === 'draw' ? 98 : 41);
      path('M0 -3.6 Q.6 -.5 3.1 0 Q.6 .6 0 3.6 Q-.5 .5 -3.1 0 Q-.5 -.5 0 -3.6Z', '#f3c67a');
      g.restore();
    }
    if (m.page > 0 && m.page < 1) {
      const t = smooth(m.page), reach = -32 * Math.cos(Math.PI * t), lift = 15 * Math.sin(Math.PI * t);
      g.save();
      g.globalAlpha = envelope(t, .05, .18, .8, .94) * .88;
      g.translate(83, 106);
      g.beginPath();
      g.moveTo(0, 2);
      g.quadraticCurveTo(reach * .55, -lift - 6, reach, -lift * .6 - 2);
      g.lineTo(reach + 1, -lift * .6 + 1);
      g.quadraticCurveTo(reach * .55, -lift + 1, 0, 4);
      g.closePath();
      g.fillStyle = '#f5e5bb'; g.fill();
      g.strokeStyle = '#a58d68'; g.lineWidth = .72; g.stroke();
      g.restore();
    }
    if (m.mode === 'fund' || m.mode === 'video') {
      const pulse = m.modePulse;
      g.save();
      g.globalAlpha = .65 + .18 * pulse;
      if (m.mode === 'fund') {
        path('M48 110 v-2 M51.5 109.5 v-3.5 M55 109 v-2.5 M58.5 108.5 v-4', null, '#548477', 1.5);
      } else {
        path('M48 106.5 l12 -1 v4.5 l-12 1Z M54 106 v4', '#f4dfb6', '#947259', .8);
        g.fillStyle = '#e8b670'; g.fillRect(49 + 6 * pulse, 107, 2.7, 2);
      }
      g.restore();
    }
  }

  function prepareSleep(): Promise<boolean> {
    if (disposed) return Promise.resolve(false);
    if (!sleepingAssets) sleepingAssets = (async () => {
      try {
        const [loaded, response] = await Promise.all([
          load(sleepSheet),
          win.fetch(assetUrl(sleepSheet+'.json'), { signal: controller.signal }),
        ]);
        if (disposed || !loaded || !response.ok) return false;
        const data = await response.json();
        const atlas = images.get(sleepSheet);
        if (disposed || !atlas) return false;
        await atlas.decode();
        if (disposed) return false;
        sleepAtlas = createSleepAtlas(canvas.ownerDocument, atlas, data as SleepAtlasData);
        return Boolean(sleepAtlas);
      } catch { return false; }
    })();
    return sleepingAssets;
  }

  function render(frame: CompanionFrame): boolean {
    if (disposed) return false;
    const m = spriteMotion(frame);
    requested = m.key;
    const napping = frame.animated && frame.pose?.drowsy! > 0;
    if (napping && !sleepingAssets) prepareSleep();
    // The open lids, the held nod and the final resting pose can use their native
    // drawings. All movement between them samples the registered transition sheet.
    const position = m.sleepFrame;
    if (!images.has(requested)) load(requested);
    const nativeReady = images.has(requested);
    const between = position! > 0 && position! < 36 && position !== 12;
    const blend = napping && sleepAtlas && (between || !nativeReady) ? sleepAtlas(position!) : null;
    if (napping && !blend && !nativeReady && previous) return false;
    const key = (nativeReady || blend) ? requested : frame.animated && previous ? previous.key : 'neutral';
    const image = blend?.image ?? images.get(key);
    if (!image) return false;
    if (!blend && !shapes.has(key) && contourData?.[key]) shapes.set(key, parseContour(contourData[key]));
    const shape = blend?.shape ?? shapes.get(key);
    if (blend) {
      const [center, crown] = sleepAnchors[key as keyof typeof sleepAnchors];
      m.headX += center-blend.center;
      m.headY += crown-blend.crown;
    }
    const now = frame.now || 0;
    const cut = frame.seek || !frame.animated || !previous || now < previous.now || now - previous!.now > 240;
    const hairTarget = m.headX + .65 * m.roll - .28 * m.headY;
    if (cut) {
      correctionX = correctionY = 0; changedAt = -Infinity;
      hairPosition = hairTarget; hairSpeed = 0;
    } else if (previous!.key !== key && napping) {
      correctionX = correctionY = 0; changedAt = -Infinity;
    } else if (previous!.key !== key && previous!.shape && shape) {
      const remaining = 1 - smooth((now - changedAt) / 160);
      correctionX = bound(previous!.shape.center - shape.center + correctionX * remaining, -3, 3);
      correctionY = bound(previous!.shape.crown - shape.crown + correctionY * remaining, -4, 4);
      changedAt = now;
    }
    if (!cut) {
      // Closed-form damped spring. It also settles correctly during the slower idle ticks.
      const dt = now - previous!.now;
      const lag = hairPosition - hairTarget, decay = .019, frequency = .026;
      const coupling = (hairSpeed + decay * lag) / frequency;
      const a = frequency * dt, fade = Math.exp(-decay * dt);
      const displacement = fade * (lag * Math.cos(a) + coupling * Math.sin(a));
      hairSpeed = fade * frequency * (-lag * Math.sin(a) + coupling * Math.cos(a)) - decay * displacement;
      hairPosition = hairTarget + displacement;
      m.flyaway += bound(.62 * displacement, -1.8, 1.8);
    }
    const remaining = 1 - smooth((now - changedAt) / 160);
    const mesh = makeMesh(m, correctionX * remaining, correctionY * remaining);
    if (!blend && key === 'sleep-mid' && mesh) {
      // This source's binding was sampled one texture pixel lower than its neighbours.
      for (const point of mesh) point[1] -= .5 * smooth((point[1]-92)/13);
    }
    g.setTransform(canvas.width / W, 0, 0, canvas.height / H, 0, 0);
    g.clearRect(0, 0, W, H);
    g.lineCap = g.lineJoin = 'round';
    g.imageSmoothingQuality = 'high';
    const detail = blend ? null : eyePatch(image as HTMLImageElement, key, m.gazeX, m.gazeY, m.blink);
    paintMesh(g, image, mesh, detail);
    decorations(m, frame);
    const d = shape ? warpedContour(shape, mesh) : '';
    if (lastD !== d) { hit.setAttribute('d', d); lastD = d; }
    previous = { key, shape, now };
    return (remaining > .001 && (Math.abs(correctionX) + Math.abs(correctionY)) > .05)
      || Math.abs(hairPosition - hairTarget) > .045 || Math.abs(hairSpeed) > .002;
  }
  function paint(frame: CompanionFrame): boolean {
    if (disposed) return false;
    lastFrame = frame;
    return render(frame);
  }
  paint.ready = Promise.all([load('neutral'), metadata]).then(ok => ok.every(Boolean));
  paint.prepareSleep = prepareSleep;
  paint.preload = () => Promise.all([metadata, prepareSleep(), ...SPRITE_NAMES.map(load)]).then(ok => ok.every(Boolean));
  paint.dispose = () => {
    if (disposed) return;
    disposed = true;
    controller.abort();
    for (const item of pending.values()) item.cancel();
    releaseMesh(g);
    images.clear(); shapes.clear(); inkPaths.clear(); failed.clear();
    hit.remove();
    contourData = lastFrame = previous = sleepAtlas = null;
  };
  return paint;
}
