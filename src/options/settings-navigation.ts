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
  const rail = doc.querySelector<HTMLElement>('.settings-nav')!;
  const tabs = doc.createElement('nav');
  tabs.className = 'settings-tabs';
  tabs.setAttribute('aria-label', '当前分类');
  const links = [...rail.querySelectorAll<HTMLAnchorElement>('[data-settings-nav]')];
  const cards = [...doc.querySelectorAll<HTMLElement>('[data-settings-section]')];
  let activeId = '';
  const buttons = groups.map(([label, ...ids]) => {
    const button = doc.createElement('button');
    button.type = 'button';
    button.append(links.find(link => link.hash === '#' + ids[0] + '-section')!.firstElementChild!.cloneNode(true), label);
    button.onclick = () => show(button.dataset.last || ids[0] + '-section', true, 'nav');
    return button;
  });
  rail.replaceChildren(...buttons);
  content.insertBefore(tabs, content.querySelector('#setup-banner') ?? content.querySelector('[data-settings-section]'));
  function show(id: string, remember = true, source: SettingsNavigationSource = 'programmatic') {
    const index = groups.findIndex(([, ...ids]) => ids.some(item => item + '-section' === id));
    if (index < 0 || !doc.getElementById(id)) return;
    const group = groups[index]!;
    buttons.forEach((button, i) => button.setAttribute('aria-pressed', String(i === index)));
    buttons[index]!.dataset.last = id;
    tabs.replaceChildren(...group.slice(1).flatMap(key => links.filter(link => link.hash === '#' + key + '-section')));
    for (const link of links) {
      if (link.hash === '#' + id) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    cards.forEach(card => { card.hidden = card.id !== id; });
    activeId = id;
    doc.body.dataset.settingsCard = id;
    if (content.scrollTop) content.scrollTop = 0;
    if (remember && win.location.hash !== '#' + id) win.history.pushState(null, '', '#' + id);
    options?.onShow?.(id, { source });
  }
  function route(source: SettingsNavigationSource = 'hash') {
    const id = win.location.hash.slice(1);
    show(cards.some(card => card.id === id) ? id : 'appearance-section', false, source);
  }
  const controller = new AbortController();
  const { signal } = controller;
  content.addEventListener('click', event => {
    const link = (event.target as Element).closest<HTMLAnchorElement>('a[href^="#"]');
    if (link && cards.some(card => card.id === link.hash.slice(1))) {
      event.preventDefault();
      const isTabLink = Boolean(link.closest('.settings-tabs'));
      show(link.hash.slice(1), true, isTabLink ? 'nav' : 'programmatic');
      if (isTabLink) link.focus({ preventScroll: true });
    }
  }, { signal });
  win.addEventListener('hashchange', () => route('hash'), { signal });
  win.addEventListener('popstate', () => route('hash'), { signal });
  route('init');
  return {
    show: (id: string, remember = true) => show(id, remember, 'programmatic'),
    current: () => activeId,
    dispose: () => controller.abort(),
  };
}
