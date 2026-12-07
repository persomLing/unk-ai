interface ScrollObservationOptions {
  view: HTMLElement;
  messages: HTMLElement;
  signal?: AbortSignal;
  enabled(): boolean;
  onActivity(): void;
  onGlance(direction: number, nod: boolean): void;
}

// Observe the existing scrollport. A scroll produced by history restoration or
// auto-follow has no user intent and cannot start a reading gesture.
export function observeCompanionScroll({ view, messages, signal, enabled, onActivity, onGlance }: ScrollObservationOptions) {
  const document = view.ownerDocument;
  const win = document.defaultView!;
  const passive = { signal, passive: true };
  let intentUntil = -Infinity, sampledAt = -Infinity, lastNod = -Infinity;
  let previousTop = view.scrollTop, distance = 0, timer = 0, dragging = false;

  function reset() {
    win.clearTimeout(timer);
    timer = distance = 0;
    intentUntil = sampledAt = lastNod = -Infinity;
    previousTop = view.scrollTop;
    dragging = false;
  }
  function intent() {
    onActivity();
    if (!enabled()) return;
    const now = win.performance.now();
    // Chromium may already expose the new compositor offset in a passive wheel
    // listener. Keep the baseline from the last scroll event.
    intentUntil = now + 800;
  }
  function seeingLongAnswer() {
    const box = view.getBoundingClientRect();
    const x = box.left + box.width / 2;
    return [0.35, 0.7].some(fraction => {
      const hit = document.elementFromPoint(x, box.top + box.height * fraction);
      const body = hit?.closest<HTMLElement>('.assistant-message [data-message-content]');
      return body && messages.contains(body) && body.offsetHeight >= view.clientHeight;
    });
  }
  function sample() {
    timer = 0;
    const now = win.performance.now();
    sampledAt = now;
    if (!enabled() || now > intentUntil) { previousTop = view.scrollTop; return; }
    const delta = view.scrollTop - previousTop;
    if (Math.abs(delta) < 3) return;
    previousTop = view.scrollTop;
    if (!seeingLongAnswer()) { distance = 0; return; }
    distance += Math.abs(delta);
    const nod = distance >= view.clientHeight * 0.75 && now - lastNod >= 14000;
    if (nod) { distance = 0; lastNod = now; }
    onGlance(Math.sign(delta), nod);
  }
  view.addEventListener('wheel', event => { if (event.deltaY) intent(); }, passive);
  view.addEventListener('touchmove', intent, passive);
  view.addEventListener('keydown', event => {
    if (['PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'Home', 'End', ' '].includes(event.key)) intent();
  }, passive);
  view.addEventListener('pointerdown', event => {
    if (event.button === 0 && event.clientX >= view.getBoundingClientRect().left + view.clientWidth) {
      dragging = true;
      intent();
    }
  }, passive);
  for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, () => { dragging = false; }, passive);
  view.addEventListener('scroll', () => {
    const now = win.performance.now();
    if (dragging) { intentUntil = now + 800; onActivity(); }
    if (!enabled() || now > intentUntil) { previousTop = view.scrollTop; return; }
    if (Date.now() < Number(view.dataset.scrollRestoringUntil)
      && Math.abs(view.scrollTop - Number(view.dataset.scrollRestoringTarget)) <= 2) {
      win.clearTimeout(timer);
      timer = 0;
      previousTop = view.scrollTop;
      return;
    }
    if (!timer) timer = win.setTimeout(sample, Math.max(0, 80 - (now - sampledAt)));
  }, passive);
  return { reset };
}
