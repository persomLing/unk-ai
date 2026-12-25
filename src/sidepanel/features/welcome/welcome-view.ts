import type { welcomePromptsFor } from './welcome-prompts.ts';

type WelcomeItem = { action: string; icon: string; label: string; description: string };
type WelcomeData = ReturnType<typeof welcomePromptsFor>;
type Globe = { setActive(next: boolean): void; dispose(): void };

import { icon } from '../../icons.ts';
import { createPixelDayStage } from './pixel-day-view.ts';
import { createSeasonalSnow } from './seasonal-snow.ts';
import { createTopicCarousel } from './topic-carousel.ts';
import { mountWelcomeSky } from './welcome-sky.ts';

function paintCard(button: HTMLElement, item: WelcomeItem): void {
  button.dataset.action = item.action;
  button.querySelector('.welcome-card-icon')!.innerHTML = icon(item.icon);
  button.querySelector('strong')!.textContent = item.label;
  const subtitle = button.querySelector<HTMLElement>('small')!;
  subtitle.textContent = item.description;
  subtitle.hidden = !item.description;
}

function createInteractiveGlobe(planet: SVGSVGElement | null | undefined): Globe {
  if (!planet || typeof planet.querySelectorAll !== 'function') {
    return { setActive() {}, dispose() {} };
  }
  const win = planet.ownerDocument?.defaultView;
  const meridians = [...planet.querySelectorAll<SVGElement>('.planet-meridian')].slice(0, 6);
  const satellite = planet.querySelector<SVGElement>('.planet-satellite');
  if (!meridians.length || !win?.requestAnimationFrame) {
    return { setActive() {}, dispose() {} };
  }
  const reduced = win.matchMedia?.('(prefers-reduced-motion: reduce)');
  const BASE_SPEED = 0.00024; // rad/ms (~26s per full rotation)
  const MAX_SPEED = 0.012;
  let angle = 0;
  let satAngle = 145;
  let velocity = BASE_SPEED;
  let active = false;
  let raf = 0;
  let lastTime = 0;
  let dragging = false;
  let dragged = false;
  let lastX = 0;
  let lastMoveTime = 0;
  let activePointerId: number | null = null;

  function paint() {
    const step = Math.PI / meridians.length;
    for (let i = 0; i < meridians.length; i += 1) {
      const phase = ((angle + i * step) % Math.PI + Math.PI) % Math.PI;
      const sx = Math.cos(phase);
      const visibility = Math.sin(phase);
      meridians[i]!.style.transform = `scaleX(${sx.toFixed(4)})`;
      meridians[i]!.style.opacity = (0.14 + visibility * 0.68).toFixed(3);
    }
    if (satellite) {
      satellite.style.transform = `rotate(${satAngle.toFixed(2)}deg)`;
    }
  }

  function tick(now: number): void {
    raf = 0;
    if (!active || reduced?.matches) return;
    const dt = lastTime ? Math.min(48, now - lastTime) : 16;
    lastTime = now;
    if (!dragging) {
      angle += velocity * dt;
      satAngle = (satAngle + dt * (0.019 + Math.abs(velocity - BASE_SPEED) * 18)) % 360;
      const decay = Math.exp(-dt / 620);
      velocity = BASE_SPEED + (velocity - BASE_SPEED) * decay;
      if (Math.abs(velocity - BASE_SPEED) < 0.00001) velocity = BASE_SPEED;
    }
    paint();
    raf = win!.requestAnimationFrame(tick);
  }

  function start() {
    if (!active || reduced?.matches || raf) return;
    lastTime = 0;
    raf = win!.requestAnimationFrame(tick);
  }

  function stop() {
    if (raf) {
      win!.cancelAnimationFrame(raf);
      raf = 0;
    }
    lastTime = 0;
  }

  function onPointerDown(event: PointerEvent): void {
    if (event.button !== 0 || reduced?.matches) return;
    dragging = true;
    dragged = false;
    activePointerId = event.pointerId;
    lastX = event.clientX;
    lastMoveTime = win!.performance?.now?.() || Date.now();
    planet!.classList.add('is-dragging');
    try { planet!.setPointerCapture?.(event.pointerId); } catch {}
    start();
  }

  function onPointerMove(event: PointerEvent): void {
    if (!dragging || event.pointerId !== activePointerId) return;
    const now = win!.performance?.now?.() || Date.now();
    const dx = event.clientX - lastX;
    const dt = Math.max(8, now - lastMoveTime);
    if (Math.abs(dx) > 2) dragged = true;
    lastX = event.clientX;
    lastMoveTime = now;
    const deltaAngle = dx * 0.018;
    angle += deltaAngle;
    satAngle = (satAngle + dx * 0.65) % 360;
    velocity = Math.max(-MAX_SPEED, Math.min(MAX_SPEED, deltaAngle / dt));
    paint();
  }

  function endDrag(event: PointerEvent): void {
    if (!dragging || (event && event.pointerId !== activePointerId)) return;
    dragging = false;
    planet!.classList.remove('is-dragging');
    try { planet!.releasePointerCapture?.(activePointerId!); } catch {}
    activePointerId = null;
    if (!dragged) {
      // Gentle flick impulse on tap/click
      const dir = velocity < -BASE_SPEED ? -1 : 1;
      velocity = Math.max(-MAX_SPEED, Math.min(MAX_SPEED, velocity + dir * 0.0052));
    }
    start();
  }

  planet.addEventListener('pointerdown', onPointerDown);
  planet.addEventListener('pointermove', onPointerMove);
  planet.addEventListener('pointerup', endDrag);
  planet.addEventListener('pointercancel', endDrag);
  paint();

  return {
    setActive(next: boolean) {
      active = Boolean(next);
      if (active) start();
      else stop();
    },
    dispose() {
      stop();
      planet.removeEventListener('pointerdown', onPointerDown);
      planet.removeEventListener('pointermove', onPointerMove);
      planet.removeEventListener('pointerup', endDrag);
      planet.removeEventListener('pointercancel', endDrag);
    },
  };
}

export function createWelcomeView(root: HTMLElement, { createCarousel = createTopicCarousel, mountSky = mountWelcomeSky } = {}) {
  const template = root.querySelector<HTMLTemplateElement>('#welcome-card')!.content.firstElementChild!;
  const start = root.querySelector<HTMLElement>('.welcome-start')!;
  const primary = template.cloneNode(true) as HTMLElement;
  primary.classList.add('welcome-primary');
  primary.querySelector('.welcome-card-end')!.innerHTML = icon('arrow-right');
  start.prepend(primary);
  const secondary = start.querySelector<HTMLElement>('.welcome-secondary')!;
  const viewport = root.querySelector<HTMLElement>('#welcome-carousel')!;
  const track = viewport.querySelector<HTMLElement>('.welcome-carousel-track')!;
  const carousel = createCarousel({ viewport, track });
  const sky = root.ownerDocument?.querySelector?.('#welcome-sky') || root.querySelector('.welcome-sky')!;
  mountSky(sky);
  const cover = root.querySelector<HTMLElement>('.welcome-cover');
  const snow = createSeasonalSnow(sky, Math.random, cover);
  const pixelDay = createPixelDayStage(cover);
  const globe = createInteractiveGlobe(root.querySelector<SVGSVGElement>('.atlas-planet'));
  const doc = root.ownerDocument;
  let visible = false;
  const history = doc?.querySelector?.('#history-drawer');
  const syncScene = () => {
    const active = visible && !doc?.hidden && history?.getAttribute('aria-modal') !== 'true';
    globe.setActive(active && doc?.documentElement?.dataset.seasonal === 'none');
    carousel.setActive(active);
    pixelDay.setActive(active);
  };
  const observer = doc?.defaultView?.MutationObserver ? new doc.defaultView.MutationObserver(syncScene) : null;
  if (doc?.documentElement) observer?.observe(doc.documentElement, { attributes: true, attributeFilter: ['data-seasonal'] });
  if (history) observer?.observe(history, { attributes: true, attributeFilter: ['aria-modal'] });
  doc?.addEventListener?.('visibilitychange', syncScene);
  const empty = root.querySelector<HTMLElement>('#welcome-topics-empty')!;
  let previousTopics: string | undefined;
  let previousKind: WelcomeData['kind'] | undefined;

  function render(welcome: WelcomeData): void {
    const topicsKey = JSON.stringify(welcome.topics.map(({ id, label, description, icon }) => [id, label, description, icon]));
    if (topicsKey !== previousTopics) {
      previousTopics = topicsKey;
      empty.hidden = Boolean(welcome.topics.length);
      viewport.hidden = !welcome.topics.length;
      track.replaceChildren(...welcome.topics.map(topic => {
        const button = template.cloneNode(true) as HTMLElement;
        button.classList.add('welcome-topic');
        button.dataset.topicId = topic.id;
        button.title = [topic.label, topic.description].filter(Boolean).join(' · ');
        button.querySelector('.welcome-card-end')!.remove();
        paintCard(button, topic);
        return button;
      }));
      carousel.refresh();
    }
    if (welcome.kind === previousKind) return;
    previousKind = welcome.kind;
    root.querySelector('#welcome-title')!.textContent = welcome.title;
    root.querySelector('[data-welcome-subtitle]')!.textContent = welcome.subtitle;
    paintCard(primary, welcome.primary);
    primary.id = welcome.primary.action === 'summarize-page' ? 'summarize-page' : 'welcome-primary';
    secondary.hidden = !welcome.secondary;
    secondary.dataset.prompt = welcome.secondary?.prompt || '';
    secondary.title = welcome.secondary?.description || '';
    secondary.querySelector('span')!.textContent = welcome.secondary?.label || '';
  }

  return {
    render,
    togglePixelTheme: pixelDay.toggle,
    setActive(next: boolean) {
      visible = next;
      syncScene();
      snow.setActive(next);
    },
    dispose() {
      observer?.disconnect();
      doc?.removeEventListener?.('visibilitychange', syncScene);
      pixelDay.dispose();
      snow.dispose();
      globe.dispose();
      carousel.dispose();
    },
  };
}
