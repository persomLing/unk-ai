import { allowsMotion, playMotion } from '../../core/motion.ts';
import type { SnowLevel } from './winter-flakes.ts';

const snowModes = ['静雪', '微雪', '漫雪'] as const;
type Point = readonly [number, number];

// Normalized points along the painted snow line, in each of the four local plates.
const ridges = {
  light: {
    roof: [[.56,.12],[.59,.16],[.65,.19],[.72,.19],[.8,.16],[.9,.1],[.97,.035]],
    twig: [[.12,.14],[.27,.21],[.48,.25],[.6,.25],[.83,.15],[.94,.04]],
    flowers: [[.40,.17],[.61,.13],[.71,.46],[.77,.59]],
  },
  dark: {
    roof: [[.47,.15],[.52,.19],[.61,.22],[.71,.215],[.83,.15],[.94,.055]],
    twig: [[.29,.17],[.5,.21],[.67,.19],[.87,.08],[.97,.02]],
    flowers: [[.57,.21],[.6,.12],[.66,.44],[.49,.65]],
  },
} as const;

function snowLine(element: HTMLElement, points: readonly Point[], bounds: DOMRect): Point[] {
  const box = element.getBoundingClientRect();
  return points.map(([x, y]) => [box.left - bounds.left + box.width * x, box.top - bounds.top + box.height * y]);
}

export function createWinterCover(cover: HTMLElement | null | undefined, refresh: () => void) {
  const branch = cover?.querySelector<HTMLButtonElement>('.winter-plum');
  const lamp = cover?.querySelector<HTMLButtonElement>('.winter-lantern');
  const roof = cover?.querySelector<HTMLElement>('.winter-eaves');
  const petals = cover?.querySelector<HTMLElement>('.winter-petals');
  const choice = cover?.querySelector<HTMLButtonElement>('.winter-snow-choice');
  const canvas = cover?.querySelector<HTMLCanvasElement>('.winter-cover-snow');
  if (!branch || !lamp || !roof || !petals || !choice || !canvas) return;

  const scope = new AbortController();
  const { signal } = scope;
  const animations = new Set<Animation>();
  let dark = false, enabled = false, reduced = false;
  let lit: boolean | undefined;
  let level: SnowLevel = 1;
  let ledges: Point[][] = [];
  let resting: { x: number; y: number; twig: boolean; age: number }[] = [];

  function measure(bounds: DOMRect) {
    const points = dark ? ridges.dark : ridges.light;
    ledges = [snowLine(roof!, points.roof, bounds), snowLine(petals!, points.twig, bounds)];
    resting = [];
  }

  function stopBurst() {
    for (const animation of animations) animation.cancel();
    animations.clear();
    petals!.replaceChildren();
  }

  function track(animation: Animation | null, node?: HTMLElement) {
    if (!animation) { node?.remove(); return; }
    animations.add(animation);
    animation.onfinish = () => {
      animations.delete(animation);
      node?.remove();
    };
  }

  function light() {
    const on = lit ?? dark;
    lamp!.setAttribute('aria-pressed', String(on));
    lamp!.title = on ? '熄灭灯笼' : '点亮灯笼';
  }

  lamp.addEventListener('click', () => {
    if (!enabled) return;
    lit = !(lit ?? dark);
    light();
  }, { signal });
  choice.addEventListener('click', () => {
    if (!enabled || reduced) return;
    stopBurst();
    level = ([1, 2, 0] as const)[level];
    refresh();
  }, { signal });
  branch.addEventListener('click', () => {
    if (!enabled) return;
    const still = !level || reduced || !allowsMotion(branch);
    const reset = still && petals.childElementCount > 0;
    stopBurst();
    resting = resting.filter(p => !p.twig);
    if (reset) return;
    if (!still) {
      track(playMotion(branch, 'plum-branch', [
        { transform: 'rotate(0)' }, { transform: 'rotate(-3.2deg)', offset: .18 }, { transform: 'rotate(0)' },
      ], { duration: 430 }));
    }
    const flowers = (dark ? ridges.dark : ridges.light).flowers;
    for (let i = 0; i < (still ? 3 : 15); i++) {
      const [x, y] = flowers[i % flowers.length]!;
      const powder = i >= 5;
      const bit = petals.ownerDocument.createElement('i');
      if (powder) bit.className = 'winter-powder';
      bit.style.left = (still ? 14 + i * 25 : x * 100) + '%';
      bit.style.top = still ? `calc(100cqh - ${8 + i % 2 * 6}px)` : y * 100 + '%';
      petals.append(bit);
      if (still) continue;
      const drift = (Math.random() - .45) * 54;
      const turn = i % 2 ? 1 : -1;
      track(playMotion(bit, 'plum-fall', [
        { transform: 'translate(0, 0) rotate(0deg)', opacity: 1 },
        { transform: `translate(${drift * .6 + turn * 7}px, 28px) rotate(${turn * 112}deg)`, opacity: .95, offset: .53 },
        { transform: `translate(${drift}px, 132px) rotate(${turn * 305}deg)`, opacity: .1 },
      ], { duration: (powder ? 540 : 1190) + Math.random() * 370, delay: 17 * i, fill: 'backwards', easing: 'linear' }), bit);
    }
  }, { signal });
  return {
    canvas,
    measure,
    sync(active: boolean, night: boolean, reduce: boolean) {
      if (!active && !enabled) return level;
      if (!active || dark !== night || reduced !== reduce) stopBurst();
      enabled = active;
      dark = night;
      reduced = reduce;
      const mode = reduced ? 0 : level;
      choice.disabled = reduced;
      choice.querySelector('span')!.textContent = snowModes[mode];
      choice.title = reduced ? '已按系统偏好减少动态效果' : '点击切换到' + snowModes[(mode + 1) % snowModes.length];
      choice.setAttribute('aria-label', snowModes[mode] + '，' + choice.title);
      branch.title = mode ? '轻摇梅枝，抖落花瓣和积雪' : '点按梅枝，显示或收起落花';
      light();
      return mode;
    },
    // Land only when crossing a ridge. Leave nearby flakes in the foreground.
    land(x: number, from: number, to: number) {
      for (const line of ledges) {
        if (x < line[0]![0] || x > line[line.length - 1]![0]) continue;
        for (let i = 1; i < line.length; i++) {
          const [x0, y0] = line[i - 1]!, [x1, y1] = line[i]!;
          if (x > x1) continue;
          const y = y0 + (y1 - y0) * ((x - x0) / (x1 - x0));
          if (from < y && to >= y) {
            if (resting.length >= 36) resting.shift();
            resting.push({ x, y, twig: line === ledges[1], age: 0 });
            return true;
          }
          break;
        }
      }
      return false;
    },
    drawSnow(ctx: CanvasRenderingContext2D, dt: number) {
      ctx.fillStyle = '#fff';
      for (let i = resting.length - 1; i >= 0; i--) {
        const dot = resting[i]!;
        dot.age += dt;
        if (dot.age > 16) { resting.splice(i, 1); continue; }
        ctx.globalAlpha = Math.min(.9, (16 - dot.age) / 5);
        ctx.beginPath();
        ctx.ellipse(dot.x, dot.y, 2.6, 1.25, -.16, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    },
    dispose() {
      enabled = false;
      scope.abort();
      stopBurst();
      resting = [];
    },
  };
}
