type SnowFlakeKind = 'soft' | 'crystal';

interface SnowFlake {
  x: number;
  y: number;
  size: number;
  vy: number;
  vx: number;
  swayAmp: number;
  swayFreq: number;
  swayPhase: number;
  angle: number;
  spin: number;
  alpha: number;
  kind: SnowFlakeKind;
}

export interface SeasonalSnowController {
  setActive(next: boolean): void;
  dispose(): void;
}

const SEASONAL_KEY = 'winter-spring';
const PILE_STEP = 2;
const MAX_PILE_HEIGHT = 18;
const TARGET_FLAKES = 64;

function createFlake(width: number, height: number, spawnAtTop: boolean, random: () => number): SnowFlake {
  const size = 1.6 + Math.pow(random(), 1.35) * 3.8;
  const kind: SnowFlakeKind = random() < 0.55 ? 'crystal' : 'soft';
  return {
    x: random() * Math.max(width, 1),
    y: spawnAtTop ? -(6 + random() * 32) : random() * Math.max(height, 1),
    size,
    vy: 18 + size * 7.5 + random() * 14,
    vx: (random() - 0.5) * 14,
    swayAmp: 8 + random() * 24,
    swayFreq: 0.45 + random() * 1.15,
    swayPhase: random() * Math.PI * 2,
    angle: random() * Math.PI * 2,
    spin: (random() - 0.5) * 1.6,
    alpha: 0.45 + random() * 0.48,
    kind,
  };
}

function drawCrystal(ctx: CanvasRenderingContext2D, radius: number): void {
  const r = radius * 1.45;
  ctx.beginPath();
  for (let i = 0; i < 3; i += 1) {
    const a = (i * Math.PI) / 3;
    const dx = Math.cos(a) * r;
    const dy = Math.sin(a) * r;
    ctx.moveTo(-dx, -dy);
    ctx.lineTo(dx, dy);
  }
  ctx.stroke();

  if (radius >= 2.6) {
    const branch = r * 0.42;
    const tip = r * 0.62;
    ctx.beginPath();
    for (let i = 0; i < 6; i += 1) {
      const a = (i * Math.PI) / 3;
      const bx = Math.cos(a) * tip;
      const by = Math.sin(a) * tip;
      const a1 = a + 0.55;
      const a2 = a - 0.55;
      ctx.moveTo(bx + Math.cos(a1) * branch, by + Math.sin(a1) * branch);
      ctx.lineTo(bx, by);
      ctx.lineTo(bx + Math.cos(a2) * branch, by + Math.sin(a2) * branch);
    }
    ctx.stroke();
  }
}

export function createSeasonalSnow(container: Element | null | undefined, random = Math.random): SeasonalSnowController {
  if (!container || typeof container.ownerDocument?.createElement !== 'function') {
    return { setActive() {}, dispose() {} };
  }
  const doc = container.ownerDocument;
  const win = doc.defaultView;
  const root = doc.documentElement;
  if (!win || typeof win.requestAnimationFrame !== 'function') {
    return { setActive() {}, dispose() {} };
  }

  const canvas = doc.createElement('canvas');
  canvas.className = 'seasonal-snow-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return { setActive() {}, dispose() {} };
  }
  container.append(canvas);

  const reduced = win.matchMedia?.('(prefers-reduced-motion: reduce)');
  let active = false;
  let raf = 0;
  let lastTime = 0;
  let elapsed = 0;
  let width = 0;
  let height = 0;
  let dpr = 1;
  let flakes: SnowFlake[] = [];
  let pile = new Float32Array(0);
  let disposed = false;

  function isSeasonalEnabled(): boolean {
    return root.dataset.seasonal === SEASONAL_KEY;
  }

  function isDarkMode(): boolean {
    return root.dataset.theme === 'dark';
  }

  function resize(): void {
    const rect = container!.getBoundingClientRect();
    const nextWidth = Math.max(1, Math.round(rect.width));
    const nextHeight = Math.max(1, Math.round(rect.height));
    const nextDpr = Math.min(2, win!.devicePixelRatio || 1);
    if (nextWidth === width && nextHeight === height && nextDpr === dpr) return;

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
    dpr = nextDpr;
    pile = nextPile;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);

    if (!flakes.length) {
      flakes = Array.from({ length: TARGET_FLAKES }, () => createFlake(width, height, false, random));
    } else {
      for (const flake of flakes) {
        if (flake.x > width) flake.x = random() * width;
        if (flake.y > height) flake.y = random() * height;
      }
    }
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

  function renderFrame(dt: number): void {
    elapsed += dt;
    ctx!.clearRect(0, 0, width, height);
    const dark = isDarkMode();
    const gust = Math.sin(elapsed * 0.24) * 14 + Math.sin(elapsed * 0.67 + 1.3) * 7;

    for (let i = 0; i < flakes.length; i += 1) {
      const flake = flakes[i]!;
      const sway = Math.sin(elapsed * flake.swayFreq + flake.swayPhase) * flake.swayAmp;
      flake.x += (flake.vx + gust * (0.45 + flake.size * 0.1) + sway * 0.32) * dt;
      flake.y += flake.vy * dt;
      flake.angle += flake.spin * dt;

      if (flake.x < -12) flake.x = width + 10;
      else if (flake.x > width + 12) flake.x = -10;

      const col = Math.max(0, Math.min(pile.length - 1, Math.round(flake.x / PILE_STEP)));
      const floorY = height - (pile[col] || 0);

      if (flake.y >= floorY) {
        depositSnow(flake.x, flake.size);
        flakes[i] = createFlake(width, height, true, random);
        continue;
      }

      ctx!.save();
      ctx!.translate(flake.x, flake.y);
      ctx!.globalAlpha = flake.alpha;

      if (flake.kind === 'crystal') {
        ctx!.rotate(flake.angle);
        ctx!.strokeStyle = dark ? '#f4eceb' : '#9eb4c4';
        ctx!.lineWidth = Math.max(0.85, flake.size * 0.28);
        ctx!.lineCap = 'round';
        drawCrystal(ctx!, flake.size);
      } else {
        const g = ctx!.createRadialGradient(0, 0, 0, 0, 0, flake.size * 1.15);
        if (dark) {
          g.addColorStop(0, 'rgba(255, 250, 249, 0.95)');
          g.addColorStop(0.65, 'rgba(238, 224, 224, 0.52)');
          g.addColorStop(1, 'rgba(238, 224, 224, 0)');
        } else {
          g.addColorStop(0, 'rgba(255, 255, 255, 0.96)');
          g.addColorStop(0.6, 'rgba(182, 200, 214, 0.54)');
          g.addColorStop(1, 'rgba(182, 200, 214, 0)');
        }
        ctx!.fillStyle = g;
        ctx!.beginPath();
        ctx!.arc(0, 0, flake.size * 1.15, 0, Math.PI * 2);
        ctx!.fill();
      }
      ctx!.restore();
    }

    settlePile(dt);
    drawPile(dark);
  }

  function tick(now: number): void {
    raf = 0;
    if (!shouldRun()) return;
    const dt = lastTime ? Math.min(0.05, Math.max(0.004, (now - lastTime) / 1000)) : 0.016;
    lastTime = now;
    renderFrame(dt);
    raf = win!.requestAnimationFrame(tick);
  }

  function shouldRun(): boolean {
    return !disposed && active && isSeasonalEnabled() && !doc.hidden && !reduced?.matches;
  }

  function stop(clear = false): void {
    if (raf) {
      win!.cancelAnimationFrame(raf);
      raf = 0;
    }
    lastTime = 0;
    if (clear) {
      ctx!.clearRect(0, 0, width, height);
      pile.fill(0);
    }
  }

  function sync(): void {
    const enabled = isSeasonalEnabled();
    canvas.hidden = !enabled;
    if (!shouldRun()) {
      stop(!enabled);
      return;
    }
    resize();
    if (!raf) {
      lastTime = 0;
      raf = win!.requestAnimationFrame(tick);
    }
  }

  const attrObserver = typeof MutationObserver === 'function'
    ? new MutationObserver(() => sync())
    : null;
  attrObserver?.observe(root, { attributes: true, attributeFilter: ['data-seasonal', 'data-theme'] });

  const resizeObserver = typeof ResizeObserver === 'function'
    ? new ResizeObserver(() => {
      if (shouldRun()) resize();
    })
    : null;
  resizeObserver?.observe(container);

  const onVisibility = () => sync();
  const onReducedMotion = () => sync();
  doc.addEventListener('visibilitychange', onVisibility);
  reduced?.addEventListener?.('change', onReducedMotion);
  sync();

  return {
    setActive(next: boolean) {
      active = Boolean(next);
      sync();
    },
    dispose() {
      disposed = true;
      stop(true);
      attrObserver?.disconnect();
      resizeObserver?.disconnect();
      doc.removeEventListener('visibilitychange', onVisibility);
      reduced?.removeEventListener?.('change', onReducedMotion);
      canvas.remove();
    },
  };
}
