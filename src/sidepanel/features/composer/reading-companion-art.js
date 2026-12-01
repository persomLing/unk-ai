import { COMPANION_GESTURES } from './reading-companion-state.js';
export { COMPANION_GESTURES };
export const SLEEP_BUBBLE_MS = 3200;

// Original layered artwork. All coordinates are in a 168 × 116 design space.

export function createCompanionPainter(canvas, hitArea) {
  const g = canvas.getContext('2d');
  if (!g) return null;
  const paths = new Map();
  const hitPaths = new Map();
  const drawnContours = new Set();
  hitArea.setAttribute('viewBox', `0 0 ${canvas.width} ${canvas.height}`);
  hitArea.setAttribute('preserveAspectRatio', 'none');
  hitArea.setAttribute('stroke-linecap', 'round');
  hitArea.setAttribute('stroke-linejoin', 'round');
  const ink = '#363345',
    hair = '#343a52',
    skin = '#ffe2c9',
    blush = '#eda898';
  function path(points, fill, stroke = ink, width = 1.5, part = points) {
    let cached = paths.get(part);
    if (cached?.points !== points) {
      cached = { points, outline: new Path2D(points) };
      paths.set(part, cached);
    }
    const p = cached.outline;
    if (fill) {
      g.fillStyle = fill;
      g.fill(p);
    }
    if (stroke) {
      g.strokeStyle = stroke;
      g.lineWidth = width;
      g.stroke(p);
    }
  }
  // Share the painted outlines with native SVG hit testing so empty canvas pixels pass input through.
  function contour(points, fill, stroke = ink, width = 1.5, part = points) {
    path(points, fill, stroke, width, part);
    let node = hitPaths.get(part);
    if (!node) {
      node = hitArea.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'path');
      node.setAttribute('fill', fill ? 'transparent' : 'none');
      node.setAttribute('stroke', stroke ? 'transparent' : 'none');
      node.setAttribute('stroke-width', width);
      hitArea.append(node);
      hitPaths.set(part, node);
    }
    if (node.getAttribute('d') !== points) node.setAttribute('d', points);
    const transform = g.getTransform().toString();
    if (node.getAttribute('transform') !== transform) node.setAttribute('transform', transform);
    if (node.hasAttribute('display')) node.removeAttribute('display');
    drawnContours.add(part);
  }
  function oval(x, y, rx, ry, fill, angle = 0, stroke = null, width = 1.2) {
    g.beginPath();
    g.ellipse(x, y, rx, ry, angle, 0, Math.PI * 2);
    if (fill) {
      g.fillStyle = fill;
      g.fill();
    }
    if (stroke) {
      g.strokeStyle = stroke;
      g.lineWidth = width;
      g.stroke();
    }
  }
  const clamp = (v, low, high) => Math.max(low, Math.min(high, v));
  const easePulse = (t) => Math.sin(Math.PI * clamp(t, 0, 1)) ** 2;
  function smooth(value) {
    const t = clamp(value, 0, 1);
    return t * t * (3 - 2 * t);
  }
  function envelope(age, start, peak, release, end) {
    return smooth((age - start) / (peak - start)) * (1 - smooth((age - release) / (end - release)));
  }
  function liftedCover(amount) {
    if (amount < 0.002) return;
    g.save();
    g.translate(81, 105);
    g.scale(1, amount);
    contour('M-57 -4 L-58 -30 Q-36 -35 -1 -29 Q26 -36 54 -32 L56 -5 Q26 -6 0 -1 Q-28 -7 -57 -4Z', '#80b5a1', ink, 1.5);
    contour('M-58 -30 Q-33 -36 -1 -30 Q23 -37 54 -32 L54 -29 Q26 -33 -1 -26 Q-31 -32 -57 -27Z', '#fff1d4', ink, 1);
    path('M-1 -26 L0 -3 M-53 -24 L-52 -10 M5 -25 Q26 -30 48 -26', null, '#548575', 1);
    oval(28, -17, 4.1, 3.6, '#eed6a2', -0.3);
    oval(28, -17, 7, 1.7, null, -0.45, '#fbe9c1', 1);
    contour(
      'M-39 -30 Q-39 -35 -36 -35 Q-34 -36 -33 -32 Q-32 -37 -29 -36 Q-27 -36 -26 -31 Q-24 -34 -22 -33 Q-20 -32 -21 -28 Q-29 -25 -38 -27Z',
      skin,
      ink,
      1,
    );
    contour(
      'M22 -30 Q22 -35 25 -35 Q27 -35 28 -32 Q29 -37 32 -36 Q34 -36 35 -32 Q37 -35 39 -33 Q41 -32 40 -29 Q32 -26 23 -27Z',
      skin,
      ink,
      1,
    );
    g.restore();
  }
  function turningLeaf(progress) {
    if (progress <= 0 || progress >= 1) return;
    const t = smooth(progress),
      reach = 53 * Math.cos(Math.PI * t),
      arch = 33 * Math.sin(Math.PI * t);
    g.save();
    g.translate(81, 104);
    g.globalAlpha = envelope(t, 0, 0.09, 0.93, 1);
    g.beginPath();
    g.moveTo(0, 0);
    g.quadraticCurveTo(reach * 0.55, -arch - 7, reach, -arch * 0.72 - 3);
    g.lineTo(reach + 1, -arch * 0.72 + 4);
    g.quadraticCurveTo(reach * 0.5, -arch + 2, 0, 4);
    g.closePath();
    g.fillStyle = t < 0.5 ? '#fff2d5' : '#f3dfbb';
    g.fill();
    g.lineWidth = 1.3;
    g.strokeStyle = '#8f7963';
    g.stroke();
    g.beginPath();
    g.moveTo(reach * 0.22, -arch * 0.42);
    g.quadraticCurveTo(reach * 0.6, -arch - 2, reach * 0.86, -arch * 0.75);
    g.lineWidth = 0.85;
    g.strokeStyle = '#c1ac88';
    g.stroke();
    g.restore();
  }
  // Decorative light is paint only. Only the character contours enter the hit SVG.
  function glint(x, y, size, opacity) {
    if (opacity < 0.015) return;
    g.save();
    g.translate(x, y);
    g.scale(size, size);
    g.globalAlpha = opacity;
    path('M0 -3 Q0 -0.5 2.5 0 Q0.5 0.4 0 3 Q-0.4 0.5 -2.5 0 Q-0.4 -0.4 0 -3Z', '#edcb94', null);
    g.restore();
  }
  // Hand-letter the marginalia so their strokes stay legible on a 68px-wide canvas.
  const thoughts = [
    { x: 20, y: 48, tilt: -0.16, gold: false, strokes: [
      'M-6 -3 l6 7 M0 -4 l-7 8 M2 -6 q2 -4 4 -2 q2 2 -3 5 h5', 'M-4 -6 q3 -2 4 3 l4 8 M0 -1 l-5 7'] },
    { x: 134, y: 26, tilt: 0.14, gold: true, strokes: [
      'M4 -5 h-8 l5 5 l-5 5 h9', 'M-8 0 l3 -1 l2 6 l3 -11 h8 M2 -2 h4 l-3 6'] },
    { x: 149, y: 54, tilt: -0.12, gold: false, strokes: [
      'M-4 -4 q4 -4 6 -1 q1 2 -3 4 q5 -1 4 3 q-2 4 -8 1', 'M-4 -3 q1 -5 6 -3 q4 2 0 5 q-2 1 -2 3 M0 5 v0.4'] },
  ];
  function thoughtMarks(strength, time, dark) {
    if (strength < 0.015) return;
    for (const [i, mark] of thoughts.entries()) {
      const cycle = time / 4400 + i / 3;
      const progress = cycle % 1;
      const alpha = envelope(progress, 0, 0.17, 0.63, 0.86) * strength;
      if (alpha < 0.015) continue;
      g.save();
      g.globalAlpha = alpha * 0.9;
      g.translate(mark.x + 2 * Math.sin(progress * Math.PI), mark.y - 7 * progress);
      g.rotate(mark.tilt + 0.12 * progress);
      const color = mark.gold ? (dark ? '#ecc98d' : '#997344') : (dark ? '#b2d8c5' : '#527e72');
      path(mark.strokes[Math.floor(cycle) % mark.strokes.length], null, color, 1.85);
      g.restore();
    }
  }
  function sleepMarks(sleep, age, dark) {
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
  function eye(x, y, close, dx, dy, happy, bright, sleep) {
    g.save();
    g.translate(x, y);
    if (sleep > 0.74) {
      path('M-7 -1 Q-1 5 6.5 -0.8 M-5.5 0.3 l-1.4 1.4', null, ink, 1.9);
      g.restore();
      return;
    }
    if (happy > 0.65) {
      path('M-7 1 Q-1 -7 6.5 0', null, ink, 2);
      g.restore();
      return;
    }
    g.scale(1, Math.max(0.09, 1 - close));
    oval(0, 0, 7.1, 8.2, '#fff6e7', 0, ink, 1.2);
    oval(dx, dy + 0.5, 4.85, 6.6, '#754f40');
    oval(dx + 0.2, dy + 2.8, 3.35, 3.2, '#c69760');
    oval(dx, dy - 0.4, 2.65, 4, '#352f3c');
    oval(dx - 1.1, dy - 3.3, 1.6, 1.7, '#fff9e9');
    oval(dx + 2.1, dy + 2.5, 0.75, 0.8, '#fff6ce');
    if (bright > 0.1) {
      g.save();
      g.translate(dx + 1.5, dy - 1);
      g.scale(bright, bright);
      path('M0 -3 L0.9 -0.7 L3 0 L0.8 0.8 L0 3 L-0.8 0.7 L-3 0 L-0.8 -0.7Z', '#fff3c7', null);
      g.restore();
    }
    path('M-8 -3 Q-5 -10 1 -8 Q5 -8 7 -4', null, ink, 1.85);
    g.restore();
    if (close > 0.62) {
      g.save();
      g.translate(x, y);
      path('M-7 1 Q0 -5 7 0', null, ink, 1.85);
      g.restore();
    }
  }
  // Matching cubic segments let the knuckles and fingertips curl without swapping silhouettes.
  // All poses start and end at the cuff. In these local coordinates +x points toward the fingers.
  const hands = {
    rest: [
      -2,-3, 1,-3.8, 3.8,-5.7, 7,-5.3, 9.4,-5.4, 11.1,-4.1, 13.2,-3.2,
      15.4,-2.7, 17,-1.8, 16.2,-0.4, 15.6,0.7, 14.7,0.7, 13.5,0.4,
      14.1,1.8, 13.2,2.8, 11.5,2.5, 8.8,3.7, 4.7,4, 1.4,3.3, 0.3,3, -1.5,2.9, -2,2.5,
    ],
    chin: [
      -2,-3, 0.8,-3.9, 1.5,-6.4, 4.1,-6.3, 5.1,-8.1, 7.3,-8.5, 8.7,-7.1,
      10.8,-7.6, 12.5,-6.4, 12,-4.6, 14,-4.1, 14.6,-2.3, 13,-1.1,
      13.8,0.6, 12.8,2.2, 11,2.3, 8.5,4.2, 4.6,4.4, 1.2,3.4, 0,3.2, -1.5,2.9, -2,2.5,
    ],
    grip: [
      -2,-3, 0.2,-4.8, 3.2,-7.9, 6,-8.4, 9,-8.7, 12.2,-7.5, 14.3,-5.7,
      16.5,-4, 17.4,-1.8, 16.6,-0.6, 15.3,0.7, 13.5,-1.5, 12.1,-2.1,
      12.6,0, 16,0.7, 15.1,2.5, 14.4,4.5, 7.3,5.3, 2.6,4.2, 0,3.4, -1.5,2.9, -2,2.5,
    ],
    cradle: [
      -2,-3, 1,-4.2, 3.2,-6.1, 6,-6.8, 8.9,-7.8, 12.2,-8.2, 13.1,-6.8,
      13.7,-5.9, 12.9,-5.2, 11.5,-4.7, 14.4,-5.4, 16,-4.6, 15.1,-3.1,
      14.5,-2.1, 13.2,-1.5, 11.8,-1, 9.4,2.8, 4.9,4.1, 1.4,3.4, 0.1,3.1, -1.5,2.9, -2,2.5,
    ],
  };
  const lastPalm = {};
  function palm(side, chin, pen, sleep) {
    let pose = lastPalm[side];
    if (!pose || pose.chin !== chin || pose.pen !== pen || pose.sleep !== sleep) {
      const points = hands.rest.map((v, i) => Math.round(100 * (v + (hands.chin[i] - v) * chin
        + (hands.grip[i] - v) * pen + (hands.cradle[i] - v) * sleep)) / 100);
      const outline = 'M' + points[0] + ' ' + points[1] + ' C' + points.slice(2).join(' ') + 'Z';
      pose = lastPalm[side] = { chin, pen, sleep, outline };
    }
    contour(pose.outline, '#ffdec7', ink, 1.2, side + '-palm');
  }
  function sleeve(side, elbowX, elbowY, wristX, wristY) {
    const dx = wristX - elbowX, dy = wristY - elbowY;
    g.save();
    g.translate(elbowX, elbowY);
    g.rotate(Math.atan2(dy, dx));
    g.scale(1, side === 'left' ? 1 : -1);
    // Lengthen the fabric between the seams. The elbow, cuff and ink keep their line weight.
    const length = Math.round(Math.hypot(dx, dy) * 100) / 100;
    const outline = `M-4 -2.5 C-4 -7.8 1.4 -9.5 6.8 -8.4 Q${length - 9} -5.7 ${length} -5
      L${length} 3.8 Q${length - 8} 6.4 5 6.4 C-1.2 6.4 -5 4.4 -4 -2.5Z`;
    contour(outline,
      '#f6ecd7', ink, 1.55, side + '-sleeve');
    path('M-1 2.1 Q3.4 5.8 9 4.8 M3 -5.5 Q6 -4.7 8 -2.4', null, '#c9b9a6', 0.9);
    g.translate(length - 24, 0);
    contour('M19.5 -5.3 Q21.5 -5.9 24.1 -5 L24.8 3.6 Q22.7 5.1 20.2 5Z',
      '#83afa1', ink, 1.05, side + '-cuff');
    path('M21.4 -3.4 L21.9 3', null, '#d4e5d6', 0.85);
    g.restore();
  }
  function fountainPen(strength, drawing, beat) {
    g.save();
    g.translate(10.5, 0.2);
    g.scale(strength, strength);
    path('M7.8 4.2 L-11.5 -12.6 Q-13.2 -14.1 -14.6 -12.6 Q-15.4 -11.4 -13.6 -9.6 L5.9 6.2Z', '#426761', ink, 1.05);
    path('M-12.4 -11.2 L-1.8 -1.8', null, '#9bc9b2', 1.25);
    path('M-11 -10.8 L-12.7 -9.3', null, '#f3d69d', 1.35);
    path('M6.1 5.6 L7.9 4.1 Q10.6 5.4 12.1 8.2 Q8.5 7.9 6.1 5.6Z', '#e6c17c', ink, 0.9);
    path('M8.8 6.1 l2.8 1.9', null, '#88644c', 0.65);
    glint(12.2, 8.2, 0.85, drawing * (0.45 + 0.4 * beat) + (1 - drawing) * 0.22 * (0.5 + 0.5 * beat));
    g.restore();
  }
  // Clean 3-layer pen grip: curled lower fingers under the barrel, pen in the web, unified back-of-hand + index finger in front.
  function penBackHand(strength) {
    if (strength < 0.01) return;
    g.save();
    g.globalAlpha = strength;
    contour(
      'M1 0.5 Q7 0.2 12.6 2.1 Q14.2 3.1 13.1 4.4 Q11.4 5.5 8.5 5.2 Q4.2 5.4 0.5 3.6Z',
      '#f5cfb6',
      ink,
      1.15,
      'right-pen-back',
    );
    g.restore();
  }
  function penFrontHand(strength) {
    if (strength < 0.01) return;
    g.save();
    g.globalAlpha = strength;
    contour(
      'M-2 -3.1 C1.8 -4.4 6.2 -4.8 9.6 -3.6 C12.4 -2.5 14.9 -0.6 15.2 0.8 C15.4 2.1 13.7 2.8 11.4 2.2 C9.6 1.7 8.4 0.9 7.2 0.7 C6.9 2.3 5.2 3.6 2.5 3.6 C0.4 3.6 -1.1 3.1 -2 2.6Z',
      '#ffdec7',
      ink,
      1.2,
      'right-pen-front',
    );
    path('M6.8 0.5 Q9.2 0.7 11.4 1.6 M2.5 -1.4 Q5.2 -1.9 7.8 -1.2', null, '#cfa08e', 0.9);
    g.restore();
  }
  const openFringe = 'M40 61 Q32 48 42 32 Q49 18 66 15 Q81 10 93 16 Q111 14 121 32 Q126 44 119 64 Q117 77 110 83 Q113 71 111 60 Q107 53 109 43 Q98 45 91 33 Q85 42 75 45 Q82 38 80 31 Q68 46 59 48 Q60 43 61 39 Q54 46 47 48 L46 62 Q45 72 40 76 Q42 67 40 61Z';
  const bowedFringe = 'M37 63 Q31 45 42 30 Q51 16 68 14 Q83 9 95 15 Q113 14 123 32 Q130 48 121 69 Q117 83 110 87 Q113 82 112 74 Q108 84 99 88 Q95 90 91 89 Q97 85 97 81 Q88 90 76 91 Q81 88 83 83 Q72 91 59 89 Q54 88 46 82 L43 78 Q42 76 39 77 Q41 71 37 63Z';
  const coordinates = /-?\d+(?:\.\d+)?/g;
  const faceUp = openFringe.match(coordinates).map(Number);
  const faceDown = bowedFringe.match(coordinates).map(Number);
  function fringeOutline(bow) {
    if (!bow) return openFringe;
    if (bow === 1) return bowedFringe;
    let i = 0;
    return openFringe.replace(coordinates, () => {
      const from = faceUp[i];
      return String(Math.round((from + (faceDown[i++] - from) * bow) * 100) / 100);
    });
  }
  let hairAngle = 0, velocity = 0, lastPaint = 0;
  function bookDetail(mode, strength, workAge) {
    if (!mode || strength < 0.01) return;
    g.save();
    const light = easePulse((workAge % 4800) / 1700);
    g.globalAlpha = strength * (0.52 + 0.38 * light);
    if (mode === 'fund') {
      path('M22 110 v-2 M26 110 v-4 M30 110 v-3 M34 110 v-5', null, '#548477', 1.7);
      oval(34, 105.6, 1 + light * 0.6, 0.85, '#afc8a4');
    } else {
      path('M21 105.5 h14 v5 h-14Z M28 106 v4', null, '#a17b61', 1);
      g.fillStyle = '#e8bd7b';
      g.fillRect(22.5 + 7 * light, 106.5, 3, 2.8);
    }
    g.restore();
  }
  return function paint({ now, pose, gesture, idleAge, workAge, sleepBreathAge, glance, dark, animated, selectionGaze, mode, scrollNodAge }) {
    drawnContours.clear();
    g.setTransform(canvas.width / 168, 0, 0, canvas.height / 116, 0, 0);
    g.clearRect(0, 0, 168, 116);
    g.lineCap = 'round';
    g.lineJoin = 'round';
    const age = key => gesture?.key === key ? now - gesture.start : Infinity;
    const shyAge = age('shy');
    const shy = envelope(shyAge, 50, 380, 1110, 1660);
    const flush = envelope(shyAge, 35, 300, 1170, 1700);
    const surprise = easePulse(shyAge / 230);
    const peek = envelope(shyAge, 720, 980, 1190, 1570);
    const lift = envelope(shyAge, 170, 520, 1110, 1550);
    const pageAge = age('turnPage'),
      page = envelope(pageAge, 0, 170, 620, 980) * (1 - shy);
    const mark = envelope(age('bookmark'), 0, 320, 940, 1400);
    const notice = envelope(age('notice'), 0, 300, 760, 1350) * (1 - pose.curious);
    const pet = envelope(age('pet'), 0, 230, 800, 1250);
    const done = envelope(age('done'), 0, 180, 680, 1150);
    const sigh = envelope(age('sigh'), 0, 260, 580, 1100);
    const receive = envelope(age('receive'), 0, 210, 580, 1050);
    const foreground = Math.max(shy, page, mark, notice, pet, done, sigh, receive, pose.curious);
    const base = 1 - foreground;
    const reading = base * pose.reading, thinking = base * pose.thinking;
    const drawing = base * pose.drawing, pen = base * (pose.writing + pose.drawing);
    const breath = easePulse(idleAge / 1850) * base;
    const dip = glance ? breath : 0;
    const beat = Math.sin(workAge / 235);
    const scan = Math.sin(workAge / 710) * reading;
    const sleep = pose.drowsy * base;
    const sleepBreath = sleep * easePulse(sleepBreathAge / SLEEP_BUBBLE_MS);
    const scroll = pose.scrollY * base * (1 - 0.45 * (reading + thinking + pen));
    const nod = done * easePulse(age('done') / 830) + reading * easePulse((workAge % 5600 - 2900) / 840)
      + 0.65 * base * easePulse(scrollNodAge / 650);
    const happy = Math.max(pet, done);
    const blinking = easePulse((idleAge - 560) / 280);
    const close = Math.max(blinking * (1 - flush), 0.64 * shy * (1 - peek), easePulse((shyAge - 175) / 210),
      happy * 0.9, thinking * 0.2, pen * 0.08, sigh * 0.48, sleep);
    const q = pose.curious * (1 - shy) * (1 - page) * (1 - mark);
    const dx =
      pose.x * (1 - sleep) * (1 - notice) * (1 - page) * (1 - mark) * (1 - shy) * (1 - reading - thinking - pen)
      + selectionGaze.x * mark - 0.5 * page + shy * (1 - 1.75 * peek) + scan * 1.3 + thinking * 1.05 - pen * 0.25 + beat * pen * 0.25;
    const dy =
      (pose.y * (1 - Math.abs(scroll)) * (1 - sleep) + 0.65 * sleep)
      * (1 - notice) * (1 - page) * (1 - mark) * (1 - shy) * (1 - reading - thinking - pen) +
      selectionGaze.y * mark -
      0.95 * page +
      shy * (0.95 - 1.15 * peek) + dip * 0.65 + reading * 1.05 - thinking * 1.25 + pen * 1.25 + 1.35 * scroll;
    const angle = dx * 2.2 - q * 5 + shy * 8 - notice * 10 - mark * 4 - page * 3
      + thinking * 3.8 + pen * 2.2 + pet * 4 + nod * 4 + sleep * 7.2 + sleepBreath * 0.7 + scroll * 1.25
      + sigh * Math.sin(Math.min(age('sigh'), 1100) / 125) * 4;
    const headY = -5 * q + 10.5 * shy - 3.5 * peek - 2.5 * surprise - 2 * notice + 2 * mark - 2.5 * page
      - breath * 1.25 + dip * 2.4 + nod * 3.6 - thinking * 1.2 + pen * 2.6 + receive * 2.2
      + 16.5 * sleep - sleepBreath * 1.25;
    // A damped strand lags the head and overshoots slightly as it settles.
    const target = angle + headY * 0.55;
    const dt = Math.min(0.025, Math.max(0, now - lastPaint) / 1000);
    lastPaint = now;
    if (animated) {
      velocity += ((target - hairAngle) * 180 - velocity * 15) * dt;
      hairAngle += velocity * dt;
    } else { hairAngle = target; velocity = 0; }
    const lag = clamp(hairAngle - target, -12, 12);
    // In a desk nap the softened shoulders and sailor back-collar cradle the bowed crown.
    if (sleep > 0.01) {
      g.save();
      g.translate(83, 100 - sleepBreath * 0.9);
      g.scale(sleep, sleep);
      contour('M-51 0 C-53 -10 -46 -22 -35 -26 Q-18 -31 0 -29 Q20 -31 37 -25 C48 -20 54 -9 52 1 L32 3 L-34 2Z',
        '#f2e7d1', ink, 1.6);
      path('M-41 -17 Q-28 -25 -15 -26 L-12 -15 Q-27 -13 -39 -8Z M16 -26 Q30 -24 42 -16 L40 -7 Q28 -13 14 -15Z',
        '#83aea0', ink, 1.15);
      path('M-37 -12 Q-26 -17 -16 -18 M17 -18 Q28 -16 38 -11', null, '#c8ddc9', 1.1);
      path('M-45 -7 q3 -4 7 -5 M40 -12 q4 2 6 5', null, '#c8b7a4', 1);
      g.restore();
    }
    // Blouse and sailor collar behind the face.
    g.save();
    g.translate(0, 104);
    g.scale(1, 1 - sleep * 0.57);
    g.translate(0, -104);
    contour('M45 103 Q46 84 61 78 Q73 74 91 78 Q112 78 124 90 Q132 94 140 103 Q118 107 96 104 L60 105Z', '#f5ebd6', ink, 2);
    path('M51 86 Q63 76 76 78 Q85 83 91 81 Q104 78 113 85 L97 98 L79 91 L67 97Z', '#83aea0', ink, 1.3);
    path('M56 85 Q61 89 67 92 M99 93 L108 86', null, '#c8ddc9', 1.4);
    path('M73 93 Q75 89 80 90 Q85 89 89 93 L83 97 L85 102 L79 100 L76 103 L76 96Z', '#416a68', ink, 1);
    g.restore();
    g.save();
    g.translate(83, 79);
    g.translate(
      -3 * q + 4 * shy - 1.5 * notice - 2 * mark - 3 * sleep,
      headY,
    );
    g.rotate(angle * Math.PI / 180);
    g.translate(-83, -79);
    // Rear bob, loose waves and soft reflected highlights.
    contour(
      'M42 83 Q28 83 36 69 Q30 45 45 28 Q59 11 85 14 Q111 9 124 30 Q132 39 129 56 Q135 66 141 68 Q139 75 131 75 Q139 82 145 79 Q140 93 125 91 Q122 99 110 96 Q99 96 91 86 L57 83 Q44 94 35 89Z',
      hair,
      ink,
      2.3,
    );
    path('M113 75 Q126 77 129 67 M115 84 Q127 89 134 80 M42 70 Q40 82 34 83', null, '#626179', 1.55);
    g.save();
    g.globalAlpha = 1 - smooth((sleep - 0.48) / 0.45);
    // Exposed neck and warm reflected shadow under the chin.
    path('M75 75 L75 84 Q83 90 88 82 L88 74Z', '#edbba9', ink, 1);
    oval(42.5, 61, 5.3, 7.5, '#efc0ac', -0.25, ink, 1.2);
    oval(115.5, 59, 5.6, 7.4, '#efc0ac', 0.25, ink, 1.2);
    const face = 'M43 46 Q51 25 81 24 Q106 25 116 46 L113 66 Q108 82 86 86 Q62 86 49 72 Q43 64 43 46Z';
    path(face, skin, ink, 1.8);
    if (dark) {
      const lamp = g.createLinearGradient(80, 57, 80, 86);
      lamp.addColorStop(0, 'rgba(255,213,139,0)');
      lamp.addColorStop(1, 'rgba(251,198,114,0.45)');
      path(face, lamp, null);
    }
    oval(55, 68, 6.2, 2.9, '#f3b8a9', 0.1);
    oval(101, 68, 6.5, 2.9, '#f3b8a9', -0.15);
    path('M51 69 l1 -2 M54 70 l1 -2 M101 70 l1 -2 M104 69 l1 -2', null, blush, 0.85);
    if (Math.max(flush, pet) > 0.002) {
      g.save();
      g.globalAlpha = Math.max(flush * 0.85, pet * 0.65);
      oval(55, 68, 8.8, 4.3, '#ef9290', 0.12);
      oval(101, 67, 9, 4.3, '#ef9290', -0.13);
      path('M49 69 l2 -3 M53 70 l2 -3 M57 70 l2 -3 M96 69 l2 -3 M100 69 l2 -3 M104 68 l2 -3', null, '#d46f71', 1.2);
      g.restore();
    }
    g.save();
    g.translate(0, -q * 1.7 - notice * 1.8 - surprise * 2 + shy * 0.8 + pen * 0.6);
    if (sigh > 0.35) path('M55 47 Q61 46 66 49 M88 49 Q94 45 101 47', null, '#80605e', 1.6);
    else {
      g.save();
      g.translate(62 + thinking * 1.2, 46 + thinking * 2.2);
      g.rotate(thinking * 0.36);
      path('M-7 2 Q-1 -1.6 5 0.4', null, '#765451', 1.6 + 0.25 * thinking);
      g.restore();
      g.translate(94 - thinking * 1.2, 46 + thinking * 2.2);
      g.rotate(-thinking * 0.34);
      path('M-6 0.4 Q0 -2.2 7 1', null, '#765451', 1.6 + 0.25 * thinking);
    }
    g.restore();
    if (thinking > 0.35) {
      g.save();
      g.globalAlpha = smooth((thinking - 0.35) / 0.65) * 0.65;
      path('M76.5 47.2 q1 1.6 0.5 3.1 M79.8 47.4 q-0.9 1.5 -0.4 2.9', null, '#b88878', 0.85);
      g.restore();
    }
    eye(61, 57.8, close, dx * 2.05, dy * 1.45, happy, receive, sleep);
    eye(94.5, 57, close, dx * 2.05, dy * 1.45, happy, receive, sleep);
    path('M77 64 q-1 2 1 2', null, '#c18f82', 1);
    if (surprise > 0.42) oval(77, 73, 1.8, 2.3, '#ca8c80', 0, ink, 0.8);
    else if (shy > 0.35) path('M74 72 Q76 73.5 78 72 Q79 73 80 72', null, '#a86b63', 1.25);
    else if (happy > 0.4) path('M74 71.5 Q77 73 81 71 Q79 78 75.5 74Z', '#d48f80', '#9c655f', 1);
    else if (sigh > 0.35) path('M75 73.2 Q78 71.8 80.5 73', null, '#936762', 1.3);
    else if (thinking > 0.5) path('M75.5 72.7 Q77.6 72.1 79.4 72.8', null, '#9c655f', 1.25);
    else if (pen > 0.5) path('M74.6 72.1 Q77.6 73.9 80.5 71.7', null, '#9c655f', 1.3);
    else path('M74 72 Q77 74.5 81 71.1', null, '#9c655f', 1.35);
    g.restore();
    contour(fringeOutline(sleep), hair, ink, 2, 'fringe');
    if (sleep > 0.01) {
      g.save();
      g.globalAlpha = smooth(sleep);
      // As the head bows, the parting and locks describe the round back of the head.
      path('M45 53 C52 35 69 24 82 25 C92 25 96 32 92 38 C93 31 86 29 80 29 Q60 31 45 53Z', '#4d536d', null);
      path('M88 31 C100 30 111 41 114 54 Q104 39 92 36Z', '#50566e', null);
      path('M77 33 C66 45 68 65 52 80 Q67 72 71 53Z', '#50566e', null);
      path('M86 37 C95 51 89 72 79 84 Q90 76 93 61 Q96 47 86 37Z', '#444b64', null);
      path('M73 38 Q67 45 65 57 M97 43 Q104 52 102 64', null, '#5c627a', 1.2);
      path('M62 33 Q71 27 80 29 M85 28 q6 -1 12 3', null, '#76798b', 1.4);
      g.restore();
    }
    g.save();
    g.globalAlpha = 1 - sleep;
    path('M46 37 Q53 23 69 21 M83 19 Q91 17 98 21 M111 29 Q117 34 117 41', null, '#727087', 1.7);
    path('M53 30 Q61 23 68 23 M96 25 Q102 29 103 33 M48 49 Q45 60 45 63', null, '#535970', 1);
    g.restore();
    g.save();
    g.translate(76, 16);
    g.rotate((lag + pet * Math.sin(Math.min(age('pet'), 1250) / 85) * 7) * Math.PI / 180);
    g.translate(-76, -16);
    contour('M70.8 17.1 C72.6 10.4 77.1 8.5 83.8 8.6 Q90 8.9 93.8 6.4 C92.3 10.6 88.3 12.2 83.4 12.2 Q77.6 12.2 74.3 17.5',
      hair, ink, 1.35);
    path('M73.5 14.6 Q77.3 10.2 83.1 10', null, '#777a90', 0.95);
    g.restore();
    // Mint Saturn pin is the same identifying mark as the app icon.
    g.save();
    g.translate(112.8 + 5.2 * sleep, 40.2 + 9.5 * sleep);
    g.rotate(lag * 0.024 + sleep * 0.24);
    g.translate(-111, -41);
    oval(111, 41, 6.4, 5.8, '#8ec8b7', -0.45, ink, 1.2);
    oval(111, 41, 10.7, 2.9, null, -0.48, '#e9c07d', 2);
    oval(109.5, 38.3, 1.4, 1.1, '#e4f2db');
    path('M122 48 l1 -3 l1 3 l2 1 l-2 1 l-1 2 l-1 -2 l-2 -1Z', '#f4d295', null);
    glint(121, 36, 1.1, done * easePulse(age('done') / 700) + drawing * easePulse((workAge % 4100) / 1100));
    g.restore();
    g.restore();
    const sweep = Math.sin(workAge / 430) * pen;
    const wristX = 100 + 5.2 * thinking + 3.2 * pen + 2.4 * sweep - 36.5 * sleep + 3 * receive;
    const wristY = 99 - 11.5 * thinking - 2.6 * pen + 0.6 * beat * pen + 0.5 * sleep - 4 * receive;
    // Book cover, paper leaves, cloth bookmark.
    contour(
      'M12 105 Q12 102 19 102 L138 101 Q145 102 148 107 L147 112 Q146 114 140 114 L18 114 Q11 113 12 105Z',
      '#7ea99c',
      ink,
      1.7,
    );
    path('M18 106 Q46 108 140 105 L140 111 Q77 114 19 111Z', '#f7e6c6', null);
    path('M16 105 Q70 107 141 104 M19 109 Q55 111 79 109', null, '#9e8d77', 0.9);
    g.save();
    g.translate(42 + 17 * mark, 106 - mark * 2);
    g.rotate(-0.25 * mark);
    contour('M-4 -1 L5 -1 L4 8 L0 6 L-4 9Z', '#d6a670', ink, 0.8);
    g.restore();
    sleeve('right', 123 - 4.5 * thinking - 1 * pen + 6 * sleep, 98 + 2.2 * thinking + 1 * pen - 1.5 * sleep, wristX, wristY);
    g.save();
    g.translate(wristX, wristY);
    g.scale(-1, 1);
    g.rotate(-0.48 * thinking - 0.12 * pen - 0.34 * sleep);
    if (pen > 0.01) {
      if (pen < 0.99) {
        g.save();
        g.globalAlpha = 1 - pen;
        palm('right', thinking, 0, sleep);
        g.restore();
      }
      penBackHand(pen);
      fountainPen(pen, drawing, beat);
      penFrontHand(pen);
    } else {
      palm('right', thinking, 0, sleep);
    }
    if (thinking > 0.01) {
      g.save();
      g.globalAlpha = thinking;
      path('M5.5 -5.4 q1.6 0.5 1.8 2.1 M9.3 -5.6 q1.3 0.7 1.4 2.1', null, '#bd8a78', 0.9);
      g.restore();
    }
    g.globalAlpha = 1 - Math.max(thinking, pen);
    path('M5.5 -3 Q8 -3.2 10.6 -2 M8.4 -0.1 l3.5 0.8', null, '#bc9180', 0.95);
    g.restore();
    // The nearer forearm crosses last, with its relaxed hand on the opposite sleeve.
    const leftX = 61 - 12 * mark - 3 * receive + 4 * pen + 43 * sleep;
    const leftY = 99 - 2 * mark - 4 * receive + 1 * pen + 1.5 * sleep;
    sleeve('left', 43 - 5 * mark - 8 * sleep, 98, leftX, leftY);
    g.save();
    g.translate(leftX, leftY);
    g.rotate(0.10 * sleep);
    palm('left', 0, 0, sleep);
    path('M6 -2.8 Q8 -2.8 10.2 -1.7 M8.8 0.1 l2.7 0.9', null, '#bc9180', 0.95);
    g.restore();
    if (sleep > 0.72) {
      g.save();
      g.globalAlpha = smooth((sleep - 0.72) / 0.28);
      // Soft contact shadow and draped side-locks ground the resting head onto the front forearm.
      path('M52 94.5 Q74 97.5 94 95.5', null, 'rgba(54,51,69,0.22)', 2.4);
      path('M55 90 Q53 96 47 100 Q55 99 61 92Z M72 91 Q71 98 64 101 Q73 99 78 92Z M88 91 Q89 96 94 98.5 Q87 98 83 92Z',
        hair, ink, 1.15);
      path('M55 93 q-2 3 -5 5 M73 94 q-2 3 -5 5', null, '#5a607a', 0.9);
      g.restore();
    }

    if (mark > 0.002) {
      g.save();
      g.translate(42 + 17 * mark, 106 - mark * 2);
      g.rotate(-0.25 * mark);
      g.scale(1, mark);
      contour('M-4 0 Q-9 -9 -6 -21 L3 -20 Q0 -8 5 0Z', '#e5b675', ink, 1);
      path('M-4 -17 l4 1 M-4 -14 l3 1', null, '#a27954', 1);
      g.restore();
    }
    if (dark) path('M18 106 Q46 108 140 105 L140 110 Q77 113 19 110Z', 'rgba(255,211,136,0.28)', null);
    bookDetail(mode, reading + thinking + pen, workAge);
    if (receive > 0.01 || reading > 0.1) {
      g.save();
      g.translate(0, 104);
      g.scale(1, Math.max(0.01, 0.32 * receive + 0.56 * reading));
      g.translate(0, -104);
      turningLeaf(receive > 0.01 ? receive * 0.36 : (workAge % 6500 - 3900) / 1050);
      g.restore();
    }
    turningLeaf(pageAge / COMPANION_GESTURES.turnPage);
    liftedCover(lift);
    thoughtMarks(thinking, workAge, dark);
    sleepMarks(sleep, sleepBreathAge, dark);
    const spark = (workAge % 4100) / 1450;
    glint(143 + 2 * clamp(spark, 0, 1), 84 - 10 * clamp(spark, 0, 1), 1.4, drawing * easePulse(spark));
    glint(150, 73, 0.83, drawing * easePulse(spark - 0.28));
    glint(43, 18 - pet * 3, 0.76, pet * easePulse(age('pet') / 900));
    for (const [points, node] of hitPaths) {
      if (!drawnContours.has(points) && !node.hasAttribute('display')) node.setAttribute('display', 'none');
    }
    return Math.abs(lag) + Math.abs(velocity) * 0.04 > 0.09;
  };
}
