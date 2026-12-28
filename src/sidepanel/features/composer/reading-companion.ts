import type { CompanionActivity, CompanionBreak, CompanionGesture, CompanionSnapshot, GestureKey, HairStroke } from './reading-companion-state.ts';
import type { CompanionPainter } from './reading-companion-art.ts';
import type { CompanionPoint } from './companion-sprite-motion.ts';

interface CompanionOptions {
  button: HTMLButtonElement;
  panel: HTMLElement;
  input: HTMLTextAreaElement | HTMLInputElement;
  messages: HTMLElement;
  view: HTMLElement;
  occluders: HTMLElement[];
  createPainter?: (canvas: HTMLCanvasElement, hitArea: SVGSVGElement) => CompanionPainter | null;
}

export interface ReadingCompanion {
  accepted(): void;
  project(snapshot: CompanionSnapshot): void;
  receive(conversationId: string | null | undefined): void;
  dispose(): void;
}

import { createCompanionPainter, SLEEP_BUBBLE_MS } from './reading-companion-art.ts';
import {
  advanceGesture, IDLE_BREAK_MS, MIN_AWAKE_IDLE_GAP, idleBreakDelay, idleBreakStrength, planIdleRound,
  projectCompanion, requestGesture, strokeHair, whisperReady,
} from './reading-companion-state.ts';
import { observeCompanionScroll } from './reading-companion-scroll.ts';
import { SLEEP_SETTLE_MS, workMotionDelay } from './companion-sprite-motion.ts';

const WORK_SETTLE_MS = 800;
const gestureCooldown = new Map<GestureKey, number>([['notice', 15000], ['pet', 8000], ['bookmark', 8000], ['receive', 5000]]);

/** A local UI projection. The composer owns the draft, selection and submission. */
export function createReadingCompanion({ button, panel, input, messages, view, occluders, createPainter = createCompanionPainter }: CompanionOptions): ReadingCompanion {
  const document = button.ownerDocument;
  const win = document.defaultView!;
  const root = document.documentElement;
  const reduced = win.matchMedia('(prefers-reduced-motion: reduce)');
  const controller = new AbortController();
  const listener = { signal: controller.signal };
  const passive = { ...listener, passive: true };
  const paint = createPainter(button.querySelector('canvas')!, button.querySelector<SVGSVGElement>('.companion-hit')!);
  if (!paint) {
    button.hidden = true;
    return { accepted() {}, project() {}, receive() {}, dispose() {} };
  }
  const neutral = { x: 0, y: 0, curious: 0, reading: 0, thinking: 0, writing: 0, drawing: 0, drowsy: 0,
    scrollY: 0, drink: 0, lookAround: 0, hum: 0, idleProgress: 0 };
  const breaks = Object.keys(IDLE_BREAK_MS) as CompanionBreak[];
  const pose = { ...neutral };
  const work = ['reading', 'thinking', 'writing', 'drawing'] as const;
  let scene = projectCompanion(null, {});
  let gesture: CompanionGesture | null = null, stroke: HairStroke | null = null, workStart = 0, lastWhisper = -Infinity;
  let shownWork: CompanionActivity = 'idle', phaseSince = 0;
  const lastGesture = new Map<GestureKey, number>();
  let idleFrame: number | undefined, idleDeferred = false, lateGreetingTried = false;
  let aim = { x: 0, y: 0 };
  let selectionGaze = { x: 0, y: -1 };
  let bounds: DOMRect | null | undefined, lastPointer: CompanionPoint | null = null, hovering = false;
  let raf: number | undefined, previous: number | undefined, idleTimer: number | undefined, typingTimer: number | undefined,
    hoverTimer: number | undefined, focusTimer: number | undefined, selectionTimer: number | undefined,
    whisperTimer: number | undefined, pokeResetTimer: number | undefined;
  let composing = false, typing = false, marked = false, inView = false, animated = false;
  let dozeEnabled = true, scrollEnabled = true, accentsEnabled = true;
  let dozing = false, lastActivity = win.performance.now();
  let idleRound: CompanionBreak[], idleWait: number, lastPlayed: CompanionBreak | null = null, awakeCooldownUntil = -Infinity;
  let activeBreak: CompanionBreak | null = null, breakStartedAt = 0, breakEndedAt: number | null = null;
  resetIdleRound();
  let sleepStart = -Infinity, sleepBreathStart = -Infinity;
  let sleepArtRequested = false;
  let wakeStart = 0, wakingFrom = 0;
  let blinkStart = -Infinity, blinkTimer: number | null = null;
  let scrollUntil = -Infinity, scrollNodAt = -Infinity, scrollDirection = 0;
  const scrollReading = observeCompanionScroll({ view, messages, signal: controller.signal,
    enabled: () => animated && !dozing && scrollEnabled && !typing && !composing,
    onActivity() { if (animated && !dozing) resetIdleClock(); },
    onGlance(direction, nod) {
      const now = win.performance.now();
      scrollUntil = now + 480;
      scrollDirection = direction;
      if (nod) scrollNodAt = now;
      wake();
    },
  });
  let pokeCount = 0;
  let lastTheme = root.dataset.theme || 'light';
  const perch = button.parentElement;
  const whisper = perch ? document.createElement('span') : null;
  if (whisper) {
    whisper.className = 'companion-whisper';
    whisper.setAttribute('aria-hidden', 'true');
    whisper.hidden = true;
    perch!.append(whisper);
  }

  function pickWhisper(pokes: number): string {
    if (pokes >= 5) return '再点就要躲进书页里了…';
    if (pokes === 4) return '好啦好啦，我在认真看呢 ✨';
    const seasonal = root.dataset.seasonal;
    if (seasonal === 'winter-spring') {
      const seasonalPool = [
        '瑞雪兆丰年，今天也一起看书吧 ❄️',
        '天冷记得添衣，新春万事顺意 🏮',
        '雪落窗台，慢慢读不着急',
        '岁末迎新，今天想翻哪一页？',
      ];
      return seasonalPool[Math.floor(Math.random() * seasonalPool.length)]!;
    }
    if (seasonal === 'pixel-day') {
      const pixelPool = [
        '拖动上方像素时间轴，天色会跟着变哦',
        '晴午、骤雨、晚霞和星夜，今天想停在哪一刻？',
        '湖畔小屋亮灯了，慢慢看这页内容吧',
      ];
      return pixelPool[Math.floor(Math.random() * pixelPool.length)]!;
    }
    const hour = new Date().getHours();
    const pool = hour < 6 || hour >= 23
      ? ['夜深了，记得护眼呀', '点灯夜读，陪你再看一篇', '慢慢读，不着急']
      : hour < 12
        ? ['早安，今天想翻哪一页？', '刚泡好茶，想了解点什么？', '随时听你差遣']
        : hour < 18
          ? ['午后好，顺手整理点资料？', '有意思的段落随时喊我', '正在翻书待命…']
          : ['傍晚好，今天收获怎么样？', '随时帮你划重点', '我在，直接问就好'];
    return pool[Math.floor(Math.random() * pool.length)]!;
  }

  function showWhisper(text: string): void {
    const now = win.performance.now();
    if (!animated || dozing || !whisper || !whisperReady(lastWhisper, now)) return;
    lastWhisper = now;
    win.clearTimeout(whisperTimer);
    whisper.textContent = text;
    whisper.hidden = false;
    whisper.classList.remove('is-visible');
    whisper.classList.add('is-visible');
    whisperTimer = win.setTimeout(() => {
      whisper.classList.remove('is-visible');
      whisperTimer = win.setTimeout(() => { whisper.hidden = true; }, 220);
    }, 2200);
  }

  function draw(now: number): boolean {
    return paint!({ now, pose, gesture, selectionGaze,
      mode: animated && !dozing && accentsEnabled ? scene.mode : null, scrollNodAge: now - scrollNodAt,
      workAge: Math.max(0, now - workStart), sleepBreathAge: now - sleepBreathStart, blinkAge: now - blinkStart,
      waking: wakingFrom > 0, wakingFrom, hovering, dark: animated && lastTheme === 'dark', animated });
  }

  function wake() {
    if (animated && !raf) {
      win.clearTimeout(idleFrame);
      raf = win.requestAnimationFrame(frame);
    }
  }

  function frame(now: number): void {
    raf = 0;
    if (!animated) return;
    const elapsed = previous ? Math.min(100, now - previous) : 16;
    const follow = 1 - Math.exp(-elapsed / 85);
    const lean = 1 - Math.exp(-elapsed / 125);
    const x = typing ? -0.75 : aim.x;
    const y = typing ? 0.8 : aim.y;
    const scrollTarget = now < scrollUntil ? scrollDirection : 0;
    pose.scrollY += (scrollTarget - pose.scrollY) * follow;
    if (Math.abs(scrollTarget - pose.scrollY) < 0.008) pose.scrollY = scrollTarget;
    pose.drowsy = sleepProgress(now);
    if (dozing && pose.drowsy === 1 && sleepBreathStart === -Infinity) scheduleSleepBreath(now);
    pose.x += (x - pose.x) * follow;
    pose.y += (y - pose.y) * follow;
    pose.curious += (Number(typing) - pose.curious) * lean;
    // The runner can pass through several short preparation/tool phases. Keep the
    // settled pose until a new phase lasts long enough to read as an action.
    const workDue = phaseSince + WORK_SETTLE_MS;
    if (!dozing && shownWork !== scene.activity && now >= workDue) {
      shownWork = scene.activity;
      workStart = phaseSince;
    }
    let settling = 0;
    for (const key of work) {
      const target = Number(!dozing && shownWork === key);
      pose[key] += (target - pose[key]) * lean;
      if (Math.abs(target - pose[key]) < 0.004) pose[key] = target;
      settling += Math.abs(target - pose[key]);
    }
    gesture = advanceGesture(gesture, now);
    if (idleDeferred && canRest()) scheduleIdle();
    if (activeBreak && now - breakStartedAt >= IDLE_BREAK_MS[activeBreak]) {
      pose[activeBreak] = 0;
      pose.idleProgress = 0;
      activeBreak = null;
      breakEndedAt = now;
      if (!dozeEnabled) awakeCooldownUntil = now + MIN_AWAKE_IDLE_GAP;
      if (idleRound.length) idleWait = idleBreakDelay(dozeEnabled ? 'between' : 'awake');
      else if (dozeEnabled) idleWait = idleBreakDelay('beforeSleep');
      scheduleIdle();
    }
    if (activeBreak) {
      pose.idleProgress = Math.max(0, (now - breakStartedAt) / IDLE_BREAK_MS[activeBreak]);
      for (const key of breaks) pose[key] = key === activeBreak ? idleBreakStrength(key, now - breakStartedAt) : 0;
    } else if (breaks.some(key => pose[key])) {
      // Ease out on a small pointer movement. A deliberate gesture or new task owns the hands immediately.
      const release = canRest() && !dozing ? Math.exp(-elapsed / 65) : 0;
      for (const key of breaks) {
        pose[key] *= release;
        if (pose[key] < .005) pose[key] = 0;
      }
      if (!breaks.some(key => pose[key])) pose.idleProgress = 0;
    }
    const springMoving = draw(now);
    previous = now;
    const workDelay = dozing ? Infinity : Math.min(workMotionDelay(shownWork, now - workStart),
      shownWork === scene.activity ? Infinity : Math.max(0, workDue - now));
    if (Math.abs(x - pose.x) + Math.abs(y - pose.y) + Math.abs(Number(typing) - pose.curious) > 0.007
        || gesture || settling || scrollTarget || pose.scrollY || now - scrollNodAt < 650
        || now - blinkStart < 240
        || (dozing && pose.drowsy < 1)
        || (!dozing && (pose.drowsy || (!activeBreak && springMoving)))) wake();
    else if (activeBreak || breaks.some(key => pose[key])) idleFrame = win.setTimeout(wake, 26);
    else if (dozing && (springMoving || now - sleepBreathStart < SLEEP_BUBBLE_MS))
      idleFrame = win.setTimeout(wake, 90);
    else if (Number.isFinite(workDelay)) idleFrame = win.setTimeout(wake, workDelay);
    else previous = 0;
  }

  function play(key: GestureKey): boolean {
    const now = win.performance.now();
    if (!animated || dozing) return false;
    const cooldown = gestureCooldown.get(key);
    if (cooldown && now - (lastGesture.get(key) ?? -Infinity) < cooldown) return false;
    if (key !== 'notice') resetIdleClock();
    const next = requestGesture(gesture, key, now);
    if (next === gesture) return false;
    gesture = next;
    if (cooldown && gesture.key === key) lastGesture.set(key, now);
    wake();
    return gesture.key === key;
  }

  function resetIdleRound() {
    activeBreak = breakEndedAt = null;
    idleRound = planIdleRound(dozeEnabled, lastPlayed);
    idleWait = idleBreakDelay(idleRound.length ? 'first' : 'sleepOnly');
  }

  function resetIdleClock(restart = false) {
    lastActivity = win.performance.now();
    if (restart || dozing || activeBreak || breakEndedAt !== null) {
      if (activeBreak) wake();
      resetIdleRound();
      scheduleIdle();
    }
  }

  // A model or storage callback may update the scene while she sleeps. Only the
  // panel's user-input/return events release the nap and display that current scene.
  function userActivity(event: Event): void {
    if (!event.isTrusted || document.hidden || (!animated && !dozing)) return;
    resetIdleClock();
    if (dozing) {
      leaveNap(lastActivity);
      workStart = lastActivity;
      scheduleIdle();
      scheduleBlink();
      wake();
    }
  }

  function canRest() {
    return !scene.busy && !gesture && !typing && !composing;
  }
  function scheduleBlink() {
    if (!animated || dozing || blinkTimer !== null) return;
    blinkTimer = win.setTimeout(() => {
      blinkTimer = null;
      blinkStart = win.performance.now();
      wake();
      scheduleBlink();
    }, 2700 + Math.random() * 3800);
  }
  function stopBlink() {
    win.clearTimeout(blinkTimer!);
    blinkTimer = null;
    blinkStart = -Infinity;
  }
  function sleepProgress(now: number): number {
    if (dozing) return Math.max(0, Math.min(1, (now - sleepStart) / SLEEP_SETTLE_MS));
    if (!wakingFrom) return 0;
    const t = Math.min(1, Math.max(0, (now - wakeStart) / (220 + 240 * wakingFrom)));
    if (t === 1) wakingFrom = 0;
    return wakingFrom * (1 - t * t * (3 - 2 * t));
  }
  function leaveNap(now: number): void {
    wakingFrom = pose.drowsy;
    wakeStart = now;
    dozing = false;
    sleepStart = sleepBreathStart = -Infinity;
  }
  function scheduleSleepBreath(now: number): void {
    // The bubbles have their own clock after the head is down. Uncovering a nap
    // resumes that clock, including its quiet stretch between exhalations.
    const period = SLEEP_BUBBLE_MS + 16000;
    const age = Math.max(0, now - sleepStart - SLEEP_SETTLE_MS) % period;
    sleepBreathStart = now - age;
    idleTimer = win.setTimeout(() => {
      if (!animated || !dozing) return;
      scheduleSleepBreath(win.performance.now());
      wake();
    }, period - age);
  }
  function scheduleIdle() {
    if (dozing) return;
    win.clearTimeout(idleTimer);
    idleDeferred = false;
    if (!animated || scene.busy || hovering || activeBreak) return;
    const napNext = idleRound.length === 0;
    if (napNext && !dozeEnabled) return;
    const shouldWarm = napNext && !sleepArtRequested && paint!.prepareSleep;
    // Each pause starts at the preceding action's actual return to neutral.
    const deadline = () => Math.max((breakEndedAt ?? lastActivity) + idleWait,
      dozeEnabled ? -Infinity : awakeCooldownUntil);
    const delay = deadline() - (shouldWarm ? 3000 : 0) - win.performance.now();
    idleTimer = win.setTimeout(() => {
      if (!animated || scene.busy || hovering) return;
      if (!canRest()) { idleDeferred = true; return; }
      const now = win.performance.now();
      const due = deadline();
      if (shouldWarm && now >= due - 3000) {
        sleepArtRequested = true;
        paint!.prepareSleep!();
      }
      if (now < due) {
        scheduleIdle();
        return;
      }
      if (napNext) {
        dozing = true;
        sleepStart = now;
        stopBlink();
        resetScroll();
      } else {
        activeBreak = idleRound.shift()!;
        lastPlayed = activeBreak;
        breakStartedAt = now;
        if (!dozeEnabled) awakeCooldownUntil = now + IDLE_BREAK_MS[activeBreak] + MIN_AWAKE_IDLE_GAP;
      }
      wake();
    }, Math.max(1, delay));
  }

  function resetScroll() {
    scrollReading.reset();
    scrollUntil = scrollNodAt = -Infinity;
    scrollDirection = 0;
  }
  function rest() {
    win.cancelAnimationFrame(raf!);
    for (const timer of [idleTimer, idleFrame, typingTimer, hoverTimer, focusTimer, selectionTimer, whisperTimer, pokeResetTimer]) win.clearTimeout(timer);
    previous = raf = pokeCount = 0;
    gesture = stroke = null;
    shownWork = 'idle';
    idleDeferred = false;
    sleepBreathStart = -Infinity;
    resetIdleRound();
    lastActivity = win.performance.now();
    resetScroll();
    composing = typing = marked = false;
    button.classList.remove('is-poked');
    if (whisper) { whisper.hidden = true; whisper.classList.remove('is-visible'); }
    Object.assign(pose, neutral);
    pose.drowsy = sleepProgress(lastActivity);
    aim = { x: 0, y: 0 };
    bounds = null;
  }

  function sync() {
    bounds = null;
    const mode = root.dataset.companion;
    const canAnimate = mode !== 'static' && mode !== 'off' && !reduced.matches;
    button.disabled = !canAnimate;
    const next = canAnimate && inView && !document.hidden && occluders.every(element => element.hidden);
    const doze = root.dataset.companionDoze !== 'off';
    const scroll = root.dataset.companionScroll !== 'off';
    const accents = root.dataset.companionAccents !== 'off';
    const cancelNap = dozing && (!canAnimate || !doze);
    const cancelRecovery = !canAnimate && wakingFrom > 0;
    if (cancelNap) leaveNap(win.performance.now());
    if (!canAnimate) wakingFrom = 0;
    if (dozeEnabled !== doze) { dozeEnabled = doze; resetIdleClock(true); }
    if (scrollEnabled !== scroll) { scrollEnabled = scroll; resetScroll(); if (pose.scrollY) wake(); }
    if (accentsEnabled !== accents) { accentsEnabled = accents; if (scene.mode && !dozing) wake(); }
    if (next === animated) {
      if (cancelNap || cancelRecovery) {
        if (animated) { scheduleIdle(); scheduleBlink(); wake(); }
        else { Object.assign(pose, neutral); draw(win.performance.now()); }
      }
      return;
    }
    animated = next;
    if (!animated) { hovering = false; stopBlink(); }
    rest();
    const now = win.performance.now();
    if (animated && dozing && pose.drowsy === 1) scheduleSleepBreath(now);
    // CSS can reveal the canvas a frame before the visibility observer fires.
    // A covered sleeper keeps her last pose until then. Static/off still reset to neutral.
    if (animated || !dozing || !canAnimate) draw(now);
    if (animated && dozing) {
      if (pose.drowsy < 1 || now - sleepBreathStart < SLEEP_BUBBLE_MS) wake();
    }
    else if (animated) {
      scheduleIdle();
      scheduleBlink();
      if (wakingFrom || scene.activity !== 'idle') wake();
    }
  }

  function project(snapshot: CompanionSnapshot): void {
    const next = projectCompanion(scene, snapshot);
    const switched = next.conversationId !== scene.conversationId;
    const newRun = next.owner && next.owner.runId !== scene.owner?.runId;
    if (switched || newRun || next.activity !== scene.activity) {
      phaseSince = win.performance.now();
      if (switched || newRun || next.activity === 'idle') shownWork = 'idle';
    }
    if (dozing) {
      // Sync ownership and task state silently; stale terminal gestures are never replayed on wake.
      scene = next;
      return;
    }
    if (switched) {
      rest();
    } else if (newRun) {
      for (const key of work) pose[key] = 0;
      // A queued terminal belongs to the previous reply, even in the same chat.
      if (['turnPage', 'done', 'sigh'].includes(gesture?.key!)) gesture = null;
      if (gesture?.pending) gesture = { ...gesture, pending: null };
    }
    const changed = switched || newRun || scene.activity !== next.activity || scene.busy !== next.busy || scene.mode !== next.mode;
    scene = next;
    if (changed) {
      if (newRun) resetScroll();
      resetIdleClock();
      scheduleIdle();
      wake();
    }
    if (next.reaction) {
      play(next.reaction);
      if (next.reaction === 'done' && snapshot.assistant!.replyTiming?.durationMs! >= 30000 && Math.random() < 0.35)
        showWhisper('这几页写好了，慢慢看。');
    } else if (newRun && animated && !lateGreetingTried) {
      const hour = new Date().getHours();
      if (hour < 6 || hour >= 23) {
        lateGreetingTried = true;
        if (Math.random() < 0.3) showWhisper('灯还亮着，陪你看一会儿。');
      }
    }
  }

  function actorBounds() { return bounds ??= button.getBoundingClientRect(); }
  function direction(clientX: number, clientY: number): CompanionPoint {
    const { left, top, width, height } = actorBounds();
    if (!width || !height) return { x: 0, y: 0 };
    const dx = clientX - left - width * .5, dy = clientY - top - height * .5;
    const distance = Math.max(1, Math.hypot(dx, dy));
    // Near the face each eye axis responds at the scale of this panel. Further away,
    // blend into the bearing so the eyes distinguish a distant corner from straight up.
    const far = Math.min(1, Math.max(0, distance / width - .65));
    return {
      x: Math.tanh(dx / (width * .23)) * (1 - far) + dx / distance * far,
      y: Math.tanh(dy / (height * .23)) * (1 - far) + dy / distance * far,
    };
  }

  function clearHoverOutside(x: number, y: number): void {
    if (!hovering) return;
    const { left, top, width, height } = actorBounds();
    const margin = 5;
    if (x >= left - margin && x <= left + width + margin && y >= top - margin && y <= top + height + margin) return;
    // The painted SVG outline changes with the pose. Only physical travel beyond
    // the canvas ends the visit; the transparent canvas itself stays click-through.
    hovering = false;
    stroke = null;
    win.clearTimeout(hoverTimer);
    scheduleIdle();
  }
  function waitNearby() { return win.setTimeout(() => play('notice'), 460); }
  panel.addEventListener('pointermove', event => {
    if (!event.isTrusted || document.hidden || !animated || event.pointerType === 'touch') return;
    const { clientX: x, clientY: y } = event;
    if (lastPointer && Math.abs(x - lastPointer.x) < .5 && Math.abs(y - lastPointer.y) < .5) return;
    lastPointer = { x, y };
    userActivity(event);
    clearHoverOutside(x, y);
    const onCharacter = button.contains(event.target as Node | null);
    if (onCharacter && !hovering) {
      hovering = true;
      win.clearTimeout(focusTimer);
      if (!event.buttons) hoverTimer = waitNearby();
      scheduleIdle();
    }
    aim = direction(x, y);
    wake();
    if (!onCharacter || event.pointerType !== 'mouse' || event.buttons) { stroke = null; return; }
    const rect = actorBounds();
    stroke = strokeHair(stroke, (x - rect.left) * 168 / rect.width, (y - rect.top) * 116 / rect.height, win.performance.now());
    if (stroke?.rubbed) {
      stroke = null;
      if (play('pet') && Math.random() < 0.3) showWhisper('头发要被揉蓬啦。');
    }
  }, { ...passive, capture: true });
  panel.addEventListener('pointerenter', userActivity, passive);
  for (const type of ['pointerdown', 'click', 'keydown', 'touchstart', 'touchmove', 'wheel', 'dragenter', 'drop', 'paste']) {
    panel.addEventListener(type, userActivity, { ...passive, capture: true });
  }
  panel.addEventListener('pointerleave', event => {
    if (!event.isTrusted || event.pointerType === 'touch') return;
    clearHoverOutside(event.clientX, event.clientY);
    lastPointer = null;
    aim = { x: 0, y: 0 };
    if (!dozing) wake();
  }, passive);
  button.addEventListener('focus', () => {
    if (animated && !dozing && !hovering && button.matches(':focus-visible')) focusTimer = waitNearby();
  }, listener);
  button.addEventListener('blur', () => win.clearTimeout(focusTimer), listener);
  button.addEventListener('animationend', event => {
    if (event.animationName === 'companion-poke') button.classList.remove('is-poked');
  }, listener);
  button.addEventListener('pointerdown', event => {
    if (event.button === 0 && document.activeElement === input) event.preventDefault();
  }, listener);
  button.addEventListener('click', () => {
    if (!animated || dozing) return;
    win.clearTimeout(hoverTimer);
    win.clearTimeout(focusTimer);
    play('shy');
    pokeCount += 1;
    win.clearTimeout(pokeResetTimer);
    pokeResetTimer = win.setTimeout(() => { pokeCount = 0; }, 15000);
    button.classList.add('is-poked');
    showWhisper(pickWhisper(pokeCount));
  }, listener);

  function curious(event: Event): void {
    userActivity(event);
    if (!animated || dozing) return;
    win.clearTimeout(typingTimer);
    typing = true;
    wake();
    if (!composing) typingTimer = win.setTimeout(() => { typing = false; wake(); }, 1800);
  }
  input.addEventListener('input', curious, listener);
  input.addEventListener('compositionstart', event => {
    if (animated && (!dozing || event.isTrusted)) composing = true;
    curious(event);
  }, listener);
  input.addEventListener('compositionend', event => { composing = false; curious(event); }, listener);
  input.addEventListener('blur', () => {
    win.clearTimeout(typingTimer);
    composing = typing = false;
    if (!dozing) wake();
  }, listener);

  function selectedAnswer() {
    const selection = document.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
    const range = selection.getRangeAt(0);
    const node = range.commonAncestorContainer;
    const element = node.nodeType === 1 ? node as Element : node.parentElement;
    return messages.contains(element) && element?.closest('.assistant-message [data-message-content]') ? range : null;
  }
  document.addEventListener('selectionchange', () => {
    if (!animated || dozing) return;
    win.clearTimeout(selectionTimer);
    if (!selectedAnswer()) { marked = false; return; }
    if (marked) return;
    selectionTimer = win.setTimeout(() => {
      const bounds = selectedAnswer()?.getBoundingClientRect();
      if (!bounds) return;
      marked = true;
      selectionGaze = direction(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2);
      play('bookmark');
    }, 180);
  }, listener);

  const visibility = new win.IntersectionObserver(([entry]) => { inView = entry!.isIntersecting; sync(); });
  const invalidateBounds = () => { bounds = null; };
  const layout = new win.ResizeObserver(invalidateBounds);
  const prefs = new win.MutationObserver(mutations => {
    sync();
    for (const mutation of mutations) {
      if (mutation.target === root && mutation.attributeName === 'data-theme') {
        const nextTheme = root.dataset.theme || 'light';
        if (nextTheme !== lastTheme) {
          lastTheme = nextTheme;
          if (animated) draw(win.performance.now());
          showWhisper(nextTheme === 'dark' ? '点灯夜读 ✨' : '天亮啦，继续阅读');
        }
      }
    }
  });
  visibility.observe(button);
  layout.observe(button);
  layout.observe(button.closest('.composer-area')!);
  prefs.observe(root, { attributes: true, attributeFilter: ['data-companion', 'data-theme',
    'data-companion-doze', 'data-companion-scroll', 'data-companion-accents'] });
  for (const element of occluders) prefs.observe(element, { attributes: true, attributeFilter: ['hidden'] });
  win.addEventListener('resize', invalidateBounds, passive);
  let windowAway = !document.hasFocus(), wasHidden = document.hidden;
  win.addEventListener('blur', event => { if (event.target === win && event.isTrusted) windowAway = true; }, listener);
  win.addEventListener('focus', event => {
    if (event.target !== win || !event.isTrusted || !windowAway) return;
    windowAway = false;
    userActivity(event);
  }, listener);
  document.addEventListener('visibilitychange', event => {
    if (wasHidden && !document.hidden) userActivity(event);
    wasHidden = document.hidden;
    sync();
  }, listener);
  reduced.addEventListener('change', sync, listener);
  draw(win.performance.now());
  sync();
  return {
    project,
    receive(conversationId: string | null | undefined) { if (conversationId === scene.conversationId) play('receive'); },
    accepted() { typing = false; win.clearTimeout(typingTimer); play('turnPage'); },
    dispose() {
      animated = false;
      stopBlink();
      win.clearTimeout(whisperTimer);
      win.clearTimeout(pokeResetTimer);
      whisper?.remove();
      controller.abort();
      visibility.disconnect();
      layout.disconnect();
      prefs.disconnect();
      paint.dispose?.();
      rest();
    },
  };
}
