export type SnowLevel = 0 | 1 | 2;
export type SnowPointer = { x: number; y: number };
type Shape = 'distant' | 'flake' | 'crystal' | 'blur';

export function snowCount(width: number, height: number, level: SnowLevel): number {
  if (width <= 0 || height <= 0) return 0;
  const base = Math.max(10, Math.min(120, width * height / 3600));
  return Math.round(base * [0.7, 1, 1.85][level]!);
}

export function createFlake(width: number, height: number, atTop: boolean, random: () => number) {
  const depth = random();
  const shape: Shape = depth < .5 ? 'distant' : depth < .78 ? 'flake' : depth < .9 ? 'crystal' : 'blur';
  const size = shape === 'distant' ? .85 + random() * .9
    : shape === 'flake' ? 1.8 + random() * 1.3
    : shape === 'crystal' ? 3.2 + random() * 2.7 : 4 + random() * 3.5;
  return {
    x: random() * width,
    y: atTop ? -(6 + random() * 22) : random() * height,
    size, shape, depth,
    speed: 11 + depth * depth * 45 + random() * 9,
    phase: random() * Math.PI * 2,
    angle: random() * Math.PI,
    spin: (random() - .5) * 1.4,
    alpha: (.55 + random() * .35) * (shape === 'blur' ? .62 : 1),
  };
}
export type SnowFlake = ReturnType<typeof createFlake>;

export function advanceFlake(f: SnowFlake, width: number, time: number, dt: number, wind: number, pointer?: SnowPointer) {
  const sway = Math.sin(time * (.5 + f.depth) + f.phase) * (4 + f.depth * 9);
  f.x += (wind * (.4 + f.depth) + sway) * dt;
  f.y += f.speed * dt;
  f.angle += f.spin * dt;
  if (pointer) {
    const dx = f.x - pointer.x, dy = f.y - pointer.y;
    const distance = Math.hypot(dx, dy);
    if (distance < 64) {
      const force = (1 - distance / 64) * 78 * dt / Math.max(1, distance);
      f.x += dx * force;
      f.y += dy * force * .5;
    }
  }
  if (f.x < -9) f.x = width + 8;
  if (f.x > width + 9) f.x = -8;
}

// Rasterise the four brushes once per palette, shared by the sky and the cover.
export function snowBrushes(doc: Document, dark: boolean) {
  function brush(shape: Shape) {
    const tile = doc.createElement('canvas');
    tile.width = tile.height = 32;
    const ctx = tile.getContext('2d');
    if (!ctx) return tile;
    ctx.translate(16, 16);
    const tint = dark ? '#fffbf8' : '#829faf';
    if (shape === 'crystal') {
      ctx.lineCap = 'round';
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = tint;
      ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        ctx.moveTo(0, 0);
        ctx.lineTo(14, 0);
        ctx.moveTo(11, -3);
        ctx.lineTo(7, 0);
        ctx.lineTo(11, 3);
        ctx.rotate(Math.PI / 3);
      }
      ctx.stroke();
    } else {
      const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, 16);
      grad.addColorStop(0, shape === 'distant' ? tint : '#fff');
      grad.addColorStop(shape === 'blur' ? .35 : .57, tint + (shape === 'blur' ? '95' : 'ca'));
      grad.addColorStop(1, tint + '00');
      ctx.fillStyle = grad;
      ctx.fillRect(-16, -16, 32, 32);
    }
    return tile;
  }
  return { distant: brush('distant'), flake: brush('flake'), crystal: brush('crystal'), blur: brush('blur') };
}
