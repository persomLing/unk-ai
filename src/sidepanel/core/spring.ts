// Analytical damped spring math (MIT-inspired, adapted from bilalgursen/liquid-glass).

export type Spring = { x: number; v: number };
export type SpringConfig = { omega: number; zeta: number };

/**
 * Advances a damped harmonic spring toward `target` over `dt` seconds.
 * Returns `true` while still moving, or `false` once snapped and settled.
 */
export function stepSpring(s: Spring, target: number, { omega, zeta }: SpringConfig, dt: number): boolean {
  const d = s.x - target;
  if (zeta >= 0.9995) {
    const b = s.v + omega * d;
    const e = Math.exp(-omega * dt);
    s.x = target + (d + b * dt) * e;
    s.v = (s.v - omega * b * dt) * e;
  } else {
    const wd = omega * Math.sqrt(1 - zeta * zeta);
    const b = (s.v + zeta * omega * d) / wd;
    const e = Math.exp(-zeta * omega * dt);
    const cos = Math.cos(wd * dt);
    const sin = Math.sin(wd * dt);
    const x = (d * cos + b * sin) * e;
    s.x = target + x;
    s.v = e * wd * (b * cos - d * sin) - zeta * omega * x;
  }
  const settled =
    Math.abs(s.x - target) < 5e-4 * Math.max(1, Math.abs(target)) &&
    Math.abs(s.v) < 0.005;
  if (settled) {
    s.x = target;
    s.v = 0;
  }
  return !settled;
}

/**
 * Asymptotically clamps `offset` within `(-limit, limit)` using rubber-band resistance.
 */
export function rubberBand(offset: number, limit: number, resistance = 0.55): number {
  if (limit <= 0 || offset === 0) return 0;
  return Math.sign(offset) * (1 - 1 / ((Math.abs(offset) * resistance) / limit + 1)) * limit;
}

type AnimationFrameHost = Pick<Window, 'requestAnimationFrame' | 'cancelAnimationFrame'>;

/**
 * Shares a single `requestAnimationFrame` loop across active springs and stops automatically at rest.
 */
export function createSpringLoop(win: AnimationFrameHost | null | undefined) {
  const ticks = new Set<(dt: number) => boolean>();
  let frameId: number | null = null;
  let lastTime = 0;
  let disposed = false;

  const step = (now: number) => {
    frameId = null;
    if (disposed) return;
    const dt = lastTime > 0 ? Math.max(0.001, Math.min(0.05, (now - lastTime) / 1000)) : 1 / 60;
    lastTime = now;
    for (const tick of [...ticks]) {
      if (!tick(dt)) ticks.delete(tick);
    }
    if (ticks.size > 0 && win && typeof win.requestAnimationFrame === 'function') {
      frameId = win.requestAnimationFrame(step);
    } else {
      lastTime = 0;
    }
  };

  const wake = () => {
    if (disposed || frameId !== null || ticks.size === 0) return;
    if (!win || typeof win.requestAnimationFrame !== 'function') return;
    lastTime = 0;
    frameId = win.requestAnimationFrame(step);
  };

  return {
    add(tick: (dt: number) => boolean): () => void {
      if (disposed) return () => {};
      ticks.add(tick);
      wake();
      return () => {
        ticks.delete(tick);
      };
    },
    wake,
    dispose() {
      disposed = true;
      ticks.clear();
      if (frameId !== null && win && typeof win.cancelAnimationFrame === 'function') {
        win.cancelAnimationFrame(frameId);
      }
      frameId = null;
      lastTime = 0;
    },
  };
}
