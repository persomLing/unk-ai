import type { CompanionActivity, CompanionGesture, CompanionMode, GestureKey } from './reading-companion-state.ts';

export type SpriteName = typeof SPRITE_NAMES[number];
export type CompanionPoint = { x: number; y: number };
type Work = Exclude<CompanionActivity, 'idle'>;
export type CompanionPose = Partial<Record<Work | 'x' | 'y' | 'scrollY' | 'curious' | 'drowsy' | 'lookAround' | 'drink' | 'hum' | 'idleProgress', number>>;

export interface CompanionFrame {
  animated?: boolean;
  dark?: boolean;
  pose?: CompanionPose;
  gesture?: CompanionGesture | null;
  now?: number;
  workAge?: number;
  sleepBreathAge?: number;
  blinkAge?: number;
  scrollNodAge?: number;
  waking?: boolean;
  wakingFrom?: number;
  selectionGaze?: CompanionPoint;
  hovering?: boolean;
  mode?: CompanionMode;
  seek?: boolean;
}

export interface SpriteMotion {
  key: SpriteName;
  headX: number; headY: number; roll: number; shoulderX: number; shoulderY: number; width: number;
  handX: number; handY: number; handCenter: number; gazeX: number; gazeY: number; flyaway: number;
  blink: number; think: number; star: number; page: number; sleep: number; sleepFrame?: number;
  note: number; noteProgress: number; mode?: CompanionMode; modePulse: number;
}

import { COMPANION_GESTURES } from './reading-companion-state.js';

export const SPRITE_NAMES = Object.freeze([
  'neutral', 'read-start', 'read-end', 'look', 'think', 'write', 'draw', 'page',
  'cup-low', 'sip', 'droop', 'sleep', 'shy-low', 'shy', 'pet', 'receive', 'done',
  'sigh', 'bookmark', 'leaf-low', 'blink',
  'cup-mid', 'sleep-mid', 'look-mid', 'think-mid', 'write-mid', 'read-mid',
] as const);
export const SLEEP_BUBBLE_MS = 3200;
export const SLEEP_SETTLE_MS = 3200;
const clamp = (x: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, x));
const smooth = (x: number) => { const t = clamp(x); return t * t * (3 - 2 * t); };
const windowAt = (t: number, enter: number, peak: number, release: number, end: number) => smooth((t - enter) / (peak - enter)) * (1 - smooth((t - release) / (end - release)));
const pulse = (t: number) => Number.isFinite(t) && t > 0 && t < 1 ? Math.sin(t * Math.PI) ** 2 : 0;

// A short passage of work followed by a still hold. Both the painter and the
// controller consult the same stage clock; a parked canvas resumes at the start
// of the next passage, independent of pointer, blink or gesture wakeups.
const workBeats: Partial<Record<CompanionActivity, { first: number; duration: number; period: number }>> = {
  reading:  { first: 1050, duration: 2050, period: 15600 },
  thinking: { first: 1050, duration: 2050, period: 17300 },
  writing:  { first: 950,  duration: 1550, period: 8500 },
  drawing:  { first: 1050, duration: 1850, period: 10900 },
};

function workBeat(activity: CompanionActivity, age: number) {
  const beat = workBeats[activity];
  if (!beat || !Number.isFinite(age)) return { progress: 0, delay: Infinity };
  const elapsed = Math.max(0, age) - beat.first;
  if (elapsed < 0) return { progress: 0, delay: -elapsed };
  const time = elapsed % beat.period;
  if (time >= beat.duration) return { progress: 0, delay: beat.period - time };
  return { progress: time / beat.duration, delay: Math.min(32, beat.duration - time) };
}

export function workMotionDelay(activity: CompanionActivity, workAge: number): number {
  return workBeat(activity, workAge).delay;
}

const reactions: Partial<Record<GestureKey, SpriteName>> = {
  shy: 'shy', bookmark: 'bookmark', turnPage: 'page',
  done: 'done', sigh: 'sigh', pet: 'pet', receive: 'receive',
};

// Crown height and horizontal hair mass in the four native drawings, in design
// pixels. Register the crown to one continuous descent while the book stays put.
export const sleepAnchors = {
  neutral: [83.6, 7.5], droop: [80.6, 13.5], 'sleep-mid': [84.9, 22.5], sleep: [83.3, 24.5],
} as const;

function settleToSleep(m: SpriteMotion, t: number, frame: CompanionFrame): SpriteMotion {
  const waking = frame.waking && frame.wakingFrom! > 0;
  const from = waking ? clamp(frame.wakingFrom!) : t;
  const release = waking ? clamp(t / from) : 1;
  // On waking, lift directly from the interrupted position. Replaying the nod
  // backwards would make her nod off a second time on the way up.
  const dip = smooth((from - .07) / .28) * release;
  const recover = smooth((from - .35) / .145) * release;
  const fold = smooth((from - .52) / .45) * release;
  const tuck = windowAt(from, .51, .65, .73, .91) * release;
  const resting = t >= 1 && !waking;
  const breath = resting ? pulse(frame.sleepBreathAge! / SLEEP_BUBBLE_MS) : 0;
  m.key = t < .25 ? 'neutral' : t < .73 ? 'droop' : t < .92 ? 'sleep-mid' : 'sleep';
  const [sourceX, crown] = sleepAnchors[m.key];
  m.headX = 83.6 - .9 * dip + .6 * recover - sourceX;
  m.headY = 7.5 + 11 * dip - 4.3 * recover + 10.3 * fold - crown - .8 * breath;
  m.roll = 1.25 * dip - .75 * recover - .5 * fold;
  m.shoulderY = 1.9 * dip - .9 * recover - fold + 1.3 * tuck - .45 * breath;
  m.width = -.025 * dip + .012 * recover + .013 * fold + .012 * breath;
  m.handCenter = 83; m.handY = -1.7 * tuck;
  m.sleepFrame = 12 * (smooth((t-.175)/.205) + smooth((t-.515)/.325) + smooth((t-.84)/.14));
  if (m.key === 'neutral') {
    // These are the same mobile lids used for a blink, held increasingly low.
    m.blink = smooth((t - .01) / .165);
    m.gazeX = (frame.pose!.x || 0) * (1 - m.blink);
    m.gazeY = (frame.pose!.y || 0) * (1 - m.blink) + .3 * m.blink;
  }
  m.sleep = Number(resting);
  return m;
}

// Timing comes entirely from the controller, so pausing a preview or hiding the panel
// freezes the pose. High-priority actions temporarily own both the key drawing and the rig.
export function spriteMotion(frame: CompanionFrame): SpriteMotion {
  const { pose = {}, gesture, now = 0, workAge = 0 } = frame;
  const m: SpriteMotion = { key: 'neutral', headX: 0, headY: 0, roll: 0, shoulderX: 0, shoulderY: 0,
    width: 0, handX: 0, handY: 0, handCenter: 67, gazeX: 0, gazeY: 0, flyaway: 0,
    blink: 0, think: 0, star: 0, page: 0, sleep: 0, note: 0, noteProgress: 0, mode: null, modePulse: 0 };
  if (!frame.animated) return m;
  if (pose.drowsy! > 0) return settleToSleep(m, clamp(pose.drowsy!), frame);
  const x = clamp(pose.x || 0, -1, 1), y = clamp(pose.y || 0, -1, 1);
  const scroll = pose.scrollY || 0;
  m.gazeX = x;
  m.gazeY = clamp(y + scroll * 0.6, -1, 1);
  m.blink = windowAt(frame.blinkAge ?? Infinity, 0, 75, 110, 220);
  const age = gesture ? now - gesture.start : Infinity;
  const duration = COMPANION_GESTURES[gesture?.key!];
  const g = duration ? windowAt(age, 0, duration * 0.24, duration * 0.69, duration) : 0;
  if (g > 0.025 && reactions[gesture!.key]) {
    const key = gesture!.key;
    const progress = age / duration!;
    m.key = reactions[key]!;
    if (key === 'shy') {
      m.key = age < 130 || age > 1560 ? 'neutral' : age < 410 || age > 1270 ? 'shy-low' : 'shy';
      m.headY = 3.4 * g - 1.8 * pulse((age - 760) / 550);
      m.shoulderY = -2.3 * g; m.width = -0.065 * g; m.handY = -2.2 * g;
    } else if (key === 'turnPage') {
      m.key = progress < 0.08 || progress > 0.94 ? 'neutral' : 'page';
      m.page = progress;
      m.handX = -3.5 * Math.sin(progress * Math.PI); m.handY = -1.5 * g;
      m.headX = -1.8 * g; m.roll = -3 * g; m.shoulderX = -1.5 * g;
    } else if (key === 'bookmark') {
      m.headX = 2.2 * (frame.selectionGaze?.x || 0) * g;
      m.handY = -1.6 * g; m.gazeY += ((frame.selectionGaze?.y || 0) - m.gazeY) * g;
    } else if (key === 'receive') {
      m.headY = -2.8 * g; m.roll = 2 * g;
      m.shoulderY = -1.7 * g; m.handY = -1.3 * g; m.width = 0.04 * g;
    } else if (key === 'pet' || key === 'done') {
      m.headY = 3.2 * pulse(progress / 0.75); m.roll = (key === 'pet' ? 4.5 : 2) * g;
      m.shoulderY = 1.3 * g; m.flyaway = 1.4 * g * Math.sin(progress * 10);
      m.star = pulse(progress / 0.70);
    } else {
      m.headY = 2.5 * g; m.roll = 3 * g * Math.sin(progress * 9);
      m.shoulderY = 2.1 * g; m.width = -0.035 * g;
    }
    return m;
  }
  const { drink = 0, lookAround = 0, hum = 0, idleProgress = 0 } = pose;
  if (drink > 0.025) {
    m.key = drink < 0.08 ? 'neutral' : drink < 0.40 ? 'cup-low' : drink < 0.76 ? 'cup-mid' : 'sip';
    m.headY = -1.9 * drink; m.roll = -2.6 * drink;
    m.width = -0.07 * drink; m.shoulderY = -1.5 * drink;
    m.handCenter = 83; m.handY = -1.9 * drink;
  } else if (lookAround > 0) {
    // The eyes find the other side of the room slightly before the head follows.
    const gaze = 1.8 * smooth((idleProgress - .37) / .19) - .9;
    const turn = (2 * smooth((idleProgress - .40) / .28) - 1) * lookAround;
    m.gazeX += (gaze - m.gazeX) * lookAround;
    m.gazeY += (-.78 - m.gazeY) * lookAround;
    m.headX = 1.7 * turn; m.headY = -3.1 * lookAround; m.roll = 2.8 * turn;
    m.shoulderX = .85 * turn; m.shoulderY = -.9 * lookAround;
  } else if (hum > 0) {
    const beat = idleProgress * Math.PI * 3;
    const sway = hum * Math.sin(beat);
    m.roll = 3.3 * sway; m.headX = 1.15 * sway;
    m.headY = -.75 * hum * Math.cos(beat);
    m.shoulderX = 1.6 * sway; m.shoulderY = -.7 * hum;
    m.blink = Math.max(m.blink, (.38 + .12 * Math.cos(beat)) * hum);
    m.noteProgress = clamp((idleProgress - .22) / .61);
    m.note = hum * windowAt(idleProgress, .22, .37, .67, .83);
  } else {
    const phases = ['reading', 'thinking', 'writing', 'drawing'] as const;
    const active = phases.reduce((a, b) => (pose[b] || 0) > (pose[a] || 0) ? b : a);
    const strength = pose[active] || 0;
    if (strength > 0.075) {
      const { progress } = workBeat(active, workAge);
      const moving = strength * windowAt(progress, 0, .2, .74, 1);
      m.key = ({ reading: 'neutral',
        thinking: strength < 0.5 ? 'think-mid' : 'think', writing: strength < 0.5 ? 'write-mid' : 'write', drawing: 'draw' } as const)[active];
      m.mode = frame.mode;
      m.modePulse = moving;
      if (active === 'reading') {
        // Her palm rests on the same page throughout. The wrist shifts a little
        // as her eyes travel across one line, then both return to rest.
        const line = (2 * smooth((progress - .18) / .62) - 1) * moving;
        if (!frame.hovering && Math.abs(x) + Math.abs(y) + Math.abs(scroll) < .05) {
          m.gazeX += .52 * line;
          m.gazeY += .34 * moving;
        }
        m.handCenter = 63; m.handX = 1.05 * line; m.handY = .48 * moving;
        m.headX = .47 * line; m.headY = .38 * strength + .7 * moving;
        m.shoulderX = .23 * line; m.shoulderY = .28 * moving;
      } else if (active === 'thinking') {
        const nod = pulse(progress);
        m.think = moving;
        m.roll = (1.25 + .45 * nod) * strength;
        m.headY = (-1.1 + 1.05 * nod) * strength;
        m.handY = .4 * nod * strength; m.shoulderY = .32 * nod * strength;
      } else {
        const stroke = Math.sin(progress * Math.PI * (active === 'drawing' ? 4 : 6));
        m.handX = 1.9 * stroke * moving;
        m.handY = (.68 * Math.sin(progress * Math.PI * 9) - .3) * moving;
        m.shoulderX = .32 * stroke * moving; m.shoulderY = .2 * moving;
        m.headY = 1.05 * strength + .35 * moving; m.roll = .8 * strength;
        if (active === 'drawing') m.star = pulse(progress) * strength;
      }
    } else {
      const type = pose.curious || 0;
      m.headX -= 1.25 * type; m.headY += .85 * type; m.roll -= 1.6 * type;
      m.shoulderX -= .65 * type;
    }
  }
  if (gesture?.key === 'notice') {
    // Lift the head on the current drawing. A passing pointer shouldn't cut between
    // different faces, or briefly replace the pen during an active writing task.
    const lift = windowAt(age / duration!, 0, 0.35, 0.52, 1);
    m.headY -= 3.6 * lift;
    m.roll -= 3.3 * lift;
    m.shoulderY -= 1.35 * lift;
  }
  m.headX += .28 * x; m.headY += .13 * y + scroll + 1.8 * pulse((frame.scrollNodAge ?? Infinity) / 650);
  m.roll += .2 * x; m.shoulderX += .06 * x;
  return m;
}
