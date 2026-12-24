import { syncSlidingIndicator } from '../sidepanel/core/sliding-indicator.ts';

const groups = [
  ['外观与偏好','appearance','topics','skills','memory'],
  ['账号与模型','account','connection','models','parameters','providers'],
  ['工具与权限','research','fund','agent'],
  ['数据与用量','storage','backup','usage','diagnostics'],
  ['插件与更新','plugins','update'],
] as const;

export type SettingsNavigationSource = 'init' | 'hash' | 'nav' | 'programmatic';

export function shouldShowSetupBanner({
  setupRequired,
  targetSection,
  activeSection,
}: {
  setupRequired: boolean;
  targetSection: string;
  activeSection: string;
}): boolean {
  return Boolean(setupRequired && targetSection && activeSection !== targetSection);
}

/** Cards stay mounted so changing tabs cannot discard model or account drafts. */
export function installSettingsNavigation(
  doc: Document,
  options?: { onShow?: (id: string, meta: { source: SettingsNavigationSource }) => void },
) {
  const win = doc.defaultView!;
  const content = doc.getElementById('settings-content')!;
  const panels = content.querySelector<HTMLElement>('.settings-panels');
  const scrollHost = panels ?? content;
  const rail = doc.querySelector<HTMLElement>('.settings-nav')!;
  const tabs = doc.createElement('nav');
  tabs.className = 'settings-tabs';
  tabs.setAttribute('aria-label', '当前分类');
  const links = [...rail.querySelectorAll<HTMLAnchorElement>('[data-settings-nav]')];
  const cards = [...doc.querySelectorAll<HTMLElement>('[data-settings-section]')];
  let activeId = '';
  let activeGroupIndex = -1;
  let activeLink: HTMLElement | null = null;
  let layoutFrame: number | null = null;
  let railInstantFrame: number | null = null;
  let railInstant = false;
  let tabsInstant = false;
  const controller = new AbortController();
  const { signal } = controller;
  const buttons = groups.map(([label, ...ids]) => {
    const button = doc.createElement('button');
    button.type = 'button';
    button.append(links.find(link => link.hash === '#' + ids[0] + '-section')!.firstElementChild!.cloneNode(true), label);
    button.onclick = () => show(button.dataset.last || ids[0] + '-section', true, 'nav');
    return button;
  });
  rail.replaceChildren(...buttons);
  content.insertBefore(tabs, panels ?? content.querySelector('#setup-banner') ?? content.querySelector('[data-settings-section]'));

  function cancelFrame(frame: number | null) {
    if (frame !== null && typeof win.cancelAnimationFrame === 'function') win.cancelAnimationFrame(frame);
  }

  function positionRailIndicator(instant: boolean) {
    const button = buttons[activeGroupIndex];
    const classes = rail.classList;
    if (typeof win.matchMedia === 'function' && win.matchMedia('(max-width: 720px)').matches) {
      classes?.remove?.('has-rail-indicator');
      return;
    }
    if (
      typeof rail.getBoundingClientRect !== 'function' ||
      !button || typeof button.getBoundingClientRect !== 'function' ||
      typeof rail.style?.setProperty !== 'function'
    ) return;

    const railRect = rail.getBoundingClientRect();
    const buttonRect = button.getBoundingClientRect();
    if (railRect.width <= 0 || buttonRect.width <= 0 || buttonRect.height <= 0) {
      classes?.remove?.('has-rail-indicator');
      return;
    }
    const y = buttonRect.top - railRect.top + (rail.scrollTop || 0) - (rail.clientTop || 0);
    if (instant || !classes?.contains?.('has-rail-indicator')) {
      classes?.add?.('is-rail-instant');
      cancelFrame(railInstantFrame);
      if (typeof win.requestAnimationFrame === 'function') {
        railInstantFrame = win.requestAnimationFrame(() => {
          railInstantFrame = null;
          if (!signal.aborted) classes?.remove?.('is-rail-instant');
        });
      }
    }
    rail.style.setProperty('--rail-y', `${y.toFixed(2)}px`);
    rail.style.setProperty('--rail-w', `${buttonRect.width.toFixed(2)}px`);
    rail.style.setProperty('--rail-h', `${buttonRect.height.toFixed(2)}px`);
    classes?.add?.('has-rail-indicator');
  }

  function revealActiveTab(behavior: ScrollBehavior) {
    if (
      !activeLink || typeof activeLink.scrollIntoView !== 'function' ||
      tabs.scrollWidth <= tabs.clientWidth ||
      typeof tabs.getBoundingClientRect !== 'function' ||
      typeof activeLink.getBoundingClientRect !== 'function'
    ) return;
    const left = tabs.getBoundingClientRect().left + tabs.clientLeft;
    const linkRect = activeLink.getBoundingClientRect();
    if (linkRect.left < left - 1 || linkRect.right > left + tabs.clientWidth + 1) {
      const scrollOptions = { inline: 'nearest', block: 'nearest', behavior, container: 'nearest' } as const;
      activeLink.scrollIntoView?.(scrollOptions);
    }
  }

  function scheduleLayout(instantRail: boolean, instantTabs: boolean) {
    if (signal.aborted) return;
    if (layoutFrame !== null) {
      railInstant ||= instantRail;
      tabsInstant ||= instantTabs;
      return;
    }
    railInstant = instantRail;
    tabsInstant = instantTabs;
    const syncLayout = () => {
      layoutFrame = null;
      if (signal.aborted) return;
      const reduce = typeof win.matchMedia === 'function' && win.matchMedia('(prefers-reduced-motion: reduce)').matches;
      positionRailIndicator(railInstant || reduce);
      // The shared helper can flush styles when it snaps. Keep that work out of the click handler.
      syncSlidingIndicator(tabs, activeLink, { animate: !tabsInstant && !reduce });
      revealActiveTab(railInstant || reduce ? 'instant' : 'smooth');
    };
    if (typeof win.requestAnimationFrame === 'function') layoutFrame = win.requestAnimationFrame(syncLayout);
    else syncLayout();
  }

  function show(id: string, remember = true, source: SettingsNavigationSource = 'programmatic') {
    if (signal.aborted) return;
    const index = groups.findIndex(([, ...ids]) => ids.some(item => item + '-section' === id));
    if (index < 0 || !doc.getElementById(id)) return;
    const group = groups[index]!;
    const groupChanged = index !== activeGroupIndex;
    const sections = group.slice(1).map(key => key + '-section');
    const animate = source !== 'init' && id !== activeId;
    const direction = animate && (groupChanged
      ? (index > activeGroupIndex ? 'down' : 'up')
      : (sections.indexOf(id) > sections.indexOf(activeId) ? 'forward' : 'backward'));

    if (groupChanged) {
      buttons.forEach((button, i) => button.setAttribute('aria-pressed', String(i === index)));
      if (animate) tabs.dataset.groupEntry = String(index);
      tabs.replaceChildren(...sections.flatMap(section => links.filter(link => link.hash === '#' + section)));
    }
    buttons[index]!.dataset.last = id;
    for (const link of links) {
      if (link.hash === '#' + id) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    activeLink = links.find(link => link.hash === '#' + id) ?? null;
    activeGroupIndex = index;
    for (const card of cards) {
      if (card.id === id && direction) card.dataset.navTransition = direction;
      else delete card.dataset.navTransition;
      card.hidden = card.id !== id;
    }
    activeId = id;
    doc.body.dataset.settingsCard = id;
    if (scrollHost.scrollTop) scrollHost.scrollTop = 0;
    scheduleLayout(source === 'init', groupChanged);
    if (remember && win.location.hash !== '#' + id) win.history.pushState(null, '', '#' + id);
    options?.onShow?.(id, { source });
  }
  function route(source: SettingsNavigationSource = 'hash') {
    const id = win.location.hash.slice(1);
    show(cards.some(card => card.id === id) ? id : 'appearance-section', false, source);
  }
  content.addEventListener('click', event => {
    const link = (event.target as Element).closest<HTMLAnchorElement>('a[href^="#"]');
    if (link && cards.some(card => card.id === link.hash.slice(1))) {
      event.preventDefault();
      const isTabLink = Boolean(link.closest('.settings-tabs'));
      show(link.hash.slice(1), true, isTabLink ? 'nav' : 'programmatic');
      if (isTabLink) link.focus({ preventScroll: true });
    }
  }, { signal });
  // Traversing fragment history emits both popstate and hashchange for the same switch.
  win.addEventListener('hashchange', () => route('hash'), { signal });
  const handleResize = () => scheduleLayout(true, true);
  win.addEventListener('resize', handleResize, { signal, passive: true });
  route('init');
  const observer = typeof win.ResizeObserver === 'function' ? new win.ResizeObserver(handleResize) : null;
  observer?.observe?.(rail, { box: 'border-box' });
  observer?.observe?.(tabs, { box: 'border-box' });
  return {
    show: (id: string, remember = true) => show(id, remember, 'programmatic'),
    current: () => activeId,
    dispose() {
      controller.abort();
      observer?.disconnect?.();
      cancelFrame(layoutFrame);
      cancelFrame(railInstantFrame);
      rail.classList?.remove?.('is-rail-instant');
    },
  };
}
