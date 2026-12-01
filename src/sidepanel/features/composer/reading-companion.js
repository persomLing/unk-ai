import { createCompanionPainter, SLEEP_BUBBLE_MS } from './reading-companion-art.js';
import { advanceGesture, COMPANION_DOZE_DELAY, projectCompanion, requestGesture, strokeHair, whisperReady } from './reading-companion-state.js';
import { observeCompanionScroll } from './reading-companion-scroll.js';

/** A local UI projection. The composer owns the draft, selection and submission. */
export function createReadingCompanion({ button, panel, input, messages, view, occluders }) {
  const document = button.ownerDocument;
  const win = document.defaultView;
  const root = document.documentElement;
  const reduced = win.matchMedia('(prefers-reduced-motion: reduce)');
  const controller = new AbortController();
  const listener = { signal: controller.signal };
  const passive = { ...listener, passive: true };
  const paint = createCompanionPainter(button.querySelector('canvas'), button.querySelector('.companion-hit'));
  if (!paint) {
    button.hidden = true;
    return { accepted() {}, project() {}, receive() {}, dispose() {} };
  }
  const neutral = { x: 0, y: 0, curious: 0, reading: 0, thinking: 0, writing: 0, drawing: 0, drowsy: 0, scrollY: 0 };
  const pose = { ...neutral };
  const work = ['reading', 'thinking', 'writing', 'drawing'];
  let scene = projectCompanion(null, {});
  let gesture = null, stroke = null, workStart = 0, lastWhisper = -Infinity;
  let idleStart = -Infinity, idleFrame, glance = false, lateGreetingTried = false;
  let aim = { x: 0, y: 0 };
  let selectionGaze = { x: 0, y: -1 };
  let origin, raf, previous, idleTimer, typingTimer, hoverTimer, selectionTimer, whisperTimer, pokeResetTimer;
  let composing = false, typing = false, marked = false, inView = false, animated = false;
  let dozeEnabled = true, scrollEnabled = true, accentsEnabled = true;
  let dozing = false, lastActivity = win.performance.now();
  let sleepBreathStart = -Infinity;
  let scrollUntil = -Infinity, scrollNodAt = -Infinity, scrollDirection = 0;
  const scrollReading = observeCompanionScroll({ view, messages, signal: controller.signal,
    enabled: () => animated && scrollEnabled && !typing && !composing,
    onActivity: userActivity,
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
    perch.append(whisper);
  }

  function pickWhisper(pokes) {
    if (pokes >= 5) return '再点就要躲进书页里了…';
    if (pokes === 4) return '好啦好啦，我在认真看呢 ✨';
    const hour = new Date().getHours();
    const pool = hour < 6 || hour >= 23
      ? ['夜深了，记得护眼呀', '点灯夜读，陪你再看一篇', '慢慢读，不着急']
      : hour < 12
        ? ['早安，今天想翻哪一页？', '刚泡好茶，想了解点什么？', '随时听你差遣']
        : hour < 18
          ? ['午后好，顺手整理点资料？', '有意思的段落随时喊我', '正在翻书待命…']
          : ['傍晚好，今天收获怎么样？', '随时帮你划重点', '我在，直接问就好'];
    return pool[Math.floor(Math.random() * pool.length)];
  }

  function showWhisper(text) {
    const now = win.performance.now();
    if (!animated || !whisper || !whisperReady(lastWhisper, now)) return;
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

  function draw(now) {
    return paint({ now, pose, gesture, selectionGaze, idleAge: now - idleStart,
      mode: animated && accentsEnabled ? scene.mode : null, scrollNodAge: now - scrollNodAt,
      workAge: Math.max(0, now - workStart), sleepBreathAge: now - sleepBreathStart,
      glance, dark: animated && lastTheme === 'dark', animated });
  }

  function wake() {
    if (animated && !raf) {
      win.clearTimeout(idleFrame);
      raf = win.requestAnimationFrame(frame);
    }
  }

  function frame(now) {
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
    const sleepTarget = Number(dozing);
    pose.drowsy += (sleepTarget - pose.drowsy) * (1 - Math.exp(-elapsed / (dozing ? 360 : 100)));
    if (Math.abs(sleepTarget - pose.drowsy) < 0.008) pose.drowsy = sleepTarget;
    pose.x += (x - pose.x) * follow;
    pose.y += (y - pose.y) * follow;
    pose.curious += (Number(typing) - pose.curious) * lean;
    let settling = 0;
    for (const key of work) {
      const target = Number(scene.activity === key);
      pose[key] += (target - pose[key]) * lean;
      if (Math.abs(target - pose[key]) < 0.004) pose[key] = target;
      settling += Math.abs(target - pose[key]);
    }
    gesture = advanceGesture(gesture, now);
    const springMoving = draw(now);
    previous = now;
    if (Math.abs(x - pose.x) + Math.abs(y - pose.y) + Math.abs(Number(typing) - pose.curious) > 0.007
        || scene.activity !== 'idle' || gesture || settling || scrollTarget || pose.scrollY || now - scrollNodAt < 650
        || (!dozing && (pose.drowsy || (springMoving && now - idleStart >= 1900)))) wake();
    else if (now - idleStart < 1900 || (dozing && (pose.drowsy < 1 || springMoving || now - sleepBreathStart < SLEEP_BUBBLE_MS)))
      idleFrame = win.setTimeout(wake, 90);
    else previous = 0;
  }

  function play(key) {
    const now = win.performance.now();
    if (!animated) return false;
    userActivity();
    const next = requestGesture(gesture, key, now);
    if (next === gesture) return false;
    gesture = next;
    wake();
    return gesture.key === key;
  }

  function userActivity() {
    if (!animated) return;
    lastActivity = win.performance.now();
    if (dozing) {
      dozing = false;
      scheduleIdle();
      wake();
    }
  }

  function canDoze() {
    return dozeEnabled && !scene.busy && !gesture && !typing && !composing;
  }
  function sleepBreath() {
    sleepBreathStart = win.performance.now();
    wake();
    // Park the canvas between exhalations. Activity and preference changes cancel this timeout.
    idleTimer = win.setTimeout(sleepBreath, SLEEP_BUBBLE_MS + 16000);
  }
  function scheduleIdle() {
    win.clearTimeout(idleTimer);
    const nextBreath = 4600 + Math.random() * 3400;
    const remaining = COMPANION_DOZE_DELAY - (win.performance.now() - lastActivity);
    idleTimer = win.setTimeout(() => {
      if (!animated) return;
      if (canDoze() && win.performance.now() - lastActivity >= COMPANION_DOZE_DELAY) {
        dozing = true;
        idleStart = -Infinity;
        sleepBreath();
        return;
      }
      if (!gesture && !typing) {
        idleStart = win.performance.now();
        glance = Math.random() < 0.4;
        wake();
      }
      scheduleIdle();
    }, canDoze() ? Math.max(1, Math.min(nextBreath, remaining)) : nextBreath);
  }

  function resetScroll() {
    scrollReading.reset();
    scrollUntil = scrollNodAt = -Infinity;
    scrollDirection = 0;
  }
  function rest() {
    win.cancelAnimationFrame(raf);
    for (const timer of [idleTimer, idleFrame, typingTimer, hoverTimer, selectionTimer, whisperTimer, pokeResetTimer]) win.clearTimeout(timer);
    previous = raf = pokeCount = 0;
    gesture = stroke = null;
    idleStart = -Infinity;
    sleepBreathStart = -Infinity;
    dozing = false;
    lastActivity = win.performance.now();
    resetScroll();
    composing = typing = marked = false;
    button.classList.remove('is-poked');
    if (whisper) { whisper.hidden = true; whisper.classList.remove('is-visible'); }
    Object.assign(pose, neutral);
    aim = { x: 0, y: 0 };
    origin = null;
  }

  function sync() {
    origin = null;
    const mode = root.dataset.companion;
    const canAnimate = mode !== 'static' && mode !== 'off' && !reduced.matches;
    button.disabled = !canAnimate;
    const next = canAnimate && inView && !document.hidden && occluders.every(element => element.hidden);
    const doze = root.dataset.companionDoze !== 'off';
    const scroll = root.dataset.companionScroll !== 'off';
    const accents = root.dataset.companionAccents !== 'off';
    if (dozeEnabled !== doze) { dozeEnabled = doze; userActivity(); }
    if (scrollEnabled !== scroll) { scrollEnabled = scroll; resetScroll(); if (pose.scrollY) wake(); }
    if (accentsEnabled !== accents) { accentsEnabled = accents; if (scene.mode) wake(); }
    if (next === animated) return;
    animated = next;
    rest();
    // Restore the neutral illustration even when switching directly from a gesture to "off".
    draw(win.performance.now());
    if (animated) {
      scheduleIdle();
      if (scene.activity !== 'idle') wake();
    }
  }

  function project(snapshot) {
    const next = projectCompanion(scene, snapshot);
    const switched = next.conversationId !== scene.conversationId;
    const newRun = next.owner && next.owner.runId !== scene.owner?.runId;
    if (switched) {
      rest();
      if (animated) scheduleIdle();
    } else if (newRun) {
      // A queued terminal belongs to the previous reply, even in the same chat.
      if (['turnPage', 'done', 'sigh'].includes(gesture?.key)) gesture = null;
      if (gesture?.pending) gesture = { ...gesture, pending: null };
    }
    const changed = switched || newRun || scene.activity !== next.activity || scene.busy !== next.busy || scene.mode !== next.mode;
    scene = next;
    if (changed) {
      if (newRun) resetScroll();
      workStart = win.performance.now();
      userActivity();
      wake();
    }
    if (next.reaction) {
      play(next.reaction);
      if (next.reaction === 'done' && snapshot.assistant.replyTiming?.durationMs >= 30000 && Math.random() < 0.35)
        showWhisper('这几页写好了，慢慢看。');
    } else if (newRun && animated && !lateGreetingTried) {
      const hour = new Date().getHours();
      if (hour < 6 || hour >= 23) {
        lateGreetingTried = true;
        if (Math.random() < 0.3) showWhisper('灯还亮着，陪你看一会儿。');
      }
    }
  }

  function direction(clientX, clientY) {
    if (!origin) {
      const rect = button.getBoundingClientRect();
      origin = { x: rect.left + rect.width * 0.47, y: rect.top + rect.height * 0.53 };
    }
    const dx = clientX - origin.x, dy = clientY - origin.y;
    const distance = Math.max(72, Math.hypot(dx, dy));
    return { x: dx / distance, y: dy / distance };
  }

  panel.addEventListener('pointermove', event => {
    userActivity();
    if (!animated || event.pointerType === 'touch') return;
    aim = direction(event.clientX, event.clientY);
    wake();
  }, passive);
  panel.addEventListener('pointerdown', userActivity, passive);
  panel.addEventListener('keydown', userActivity, passive);
  panel.addEventListener('pointerleave', () => { aim = { x: 0, y: 0 }; wake(); }, passive);
  function waitNearby() {
    win.clearTimeout(hoverTimer);
    if (animated) hoverTimer = win.setTimeout(() => play('notice'), 460);
  }
  button.addEventListener('pointerenter', e => { if (e.pointerType !== 'touch') waitNearby(); }, passive);
  button.addEventListener('pointermove', event => {
    if (!animated || event.pointerType !== 'mouse' || event.buttons) { stroke = null; return; }
    const rect = button.getBoundingClientRect();
    stroke = strokeHair(stroke, (event.clientX - rect.left) * 168 / rect.width,
      (event.clientY - rect.top) * 116 / rect.height, win.performance.now());
    if (stroke?.rubbed) {
      stroke = null;
      if (play('pet') && Math.random() < 0.3) showWhisper('头发要被揉蓬啦。');
    }
  }, passive);
  button.addEventListener('pointerleave', () => { stroke = null; win.clearTimeout(hoverTimer); }, passive);
  button.addEventListener('focus', () => { if (button.matches(':focus-visible')) waitNearby(); }, listener);
  button.addEventListener('blur', () => win.clearTimeout(hoverTimer), listener);
  button.addEventListener('pointerdown', event => {
    if (event.button === 0 && document.activeElement === input) event.preventDefault();
  }, listener);
  button.addEventListener('click', () => {
    if (!animated) return;
    win.clearTimeout(hoverTimer);
    play('shy');
    pokeCount += 1;
    win.clearTimeout(pokeResetTimer);
    pokeResetTimer = win.setTimeout(() => { pokeCount = 0; }, 15000);
    button.classList.remove('is-poked');
    void button.offsetWidth;
    button.classList.add('is-poked');
    showWhisper(pickWhisper(pokeCount));
  }, listener);

  function curious() {
    if (!animated) return;
    userActivity();
    win.clearTimeout(typingTimer);
    typing = true;
    wake();
    if (!composing) typingTimer = win.setTimeout(() => { typing = false; wake(); }, 950);
  }
  input.addEventListener('input', curious, listener);
  input.addEventListener('compositionstart', () => { composing = true; curious(); }, listener);
  input.addEventListener('compositionend', () => { composing = false; curious(); }, listener);
  input.addEventListener('blur', () => {
    win.clearTimeout(typingTimer);
    composing = typing = false;
    wake();
  }, listener);

  function selectedAnswer() {
    const selection = document.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
    const range = selection.getRangeAt(0);
    const node = range.commonAncestorContainer;
    const element = node.nodeType === 1 ? node : node.parentElement;
    return messages.contains(element) && element?.closest('.assistant-message [data-message-content]') ? range : null;
  }
  document.addEventListener('selectionchange', () => {
    if (!animated) return;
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

  const visibility = new win.IntersectionObserver(([entry]) => { inView = entry.isIntersecting; sync(); });
  const invalidateOrigin = () => { origin = null; };
  const layout = new win.ResizeObserver(invalidateOrigin);
  const prefs = new win.MutationObserver(mutations => {
    sync();
    for (const mutation of mutations) {
      if (mutation.target === root && mutation.attributeName === 'data-theme') {
        const nextTheme = root.dataset.theme || 'light';
        if (nextTheme !== lastTheme) {
          lastTheme = nextTheme;
          wake();
          showWhisper(nextTheme === 'dark' ? '点灯夜读 ✨' : '天亮啦，继续阅读');
        }
      }
    }
  });
  visibility.observe(button);
  layout.observe(button);
  layout.observe(button.closest('.composer-area'));
  prefs.observe(root, { attributes: true, attributeFilter: ['data-companion', 'data-theme',
    'data-companion-doze', 'data-companion-scroll', 'data-companion-accents'] });
  for (const element of occluders) prefs.observe(element, { attributes: true, attributeFilter: ['hidden'] });
  win.addEventListener('resize', invalidateOrigin, passive);
  document.addEventListener('visibilitychange', sync, listener);
  reduced.addEventListener('change', sync, listener);
  draw(win.performance.now());
  sync();
  return {
    project,
    receive(conversationId) { if (conversationId === scene.conversationId) play('receive'); },
    accepted() { typing = false; win.clearTimeout(typingTimer); play('turnPage'); },
    dispose() {
      animated = false;
      win.clearTimeout(whisperTimer);
      win.clearTimeout(pokeResetTimer);
      whisper?.remove();
      controller.abort();
      visibility.disconnect();
      layout.disconnect();
      prefs.disconnect();
      rest();
    },
  };
}
