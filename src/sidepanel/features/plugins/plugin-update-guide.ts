export type PluginUpdateGuideKind =
  | 'ready'
  | 'built-update'
  | 'source-update'
  | 'installed-source'
  | 'installed-compiled'
  | 'runtime-update'
  | 'uninstalled-runtime'
  | 'pending-auth-compiled'
  | 'pending-auth-source';

export interface PluginUpdateGuideState {
  kind: PluginUpdateGuideKind;
  detail?: string;
  expanded?: boolean;
}

type StepState = 'done' | 'active' | 'pending';
type IconName = 'package' | 'refresh' | 'reload' | 'terminal' | 'sidebar' | 'folder' | 'check' | 'code' | 'trash' | 'info' | 'arrow';

interface StepSpec {
  icon: IconName;
  title: string;
  hint: string;
  state: StepState;
}

interface GuideTemplate {
  tone: 'neutral' | 'accent' | 'warm';
  badge: string;
  title: string;
  summary: string;
  defaultDetail: string;
  steps: readonly [StepSpec, StepSpec, StepSpec];
  actionLabel?: string;
  actionKind?: 'reload';
  actionVariant?: 'primary' | 'secondary';
  tip?: string;
  autoExpand: boolean;
}

const ICON_PATHS: Record<IconName, readonly string[]> = {
  package: ['M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z', 'M12 12l8-4.5', 'M12 12v9', 'M12 12L4 7.5'],
  refresh: ['M20 11a8 8 0 0 0-14.3-4.9L4 8', 'M4 3.5V8h4.5', 'M4 13a8 8 0 0 0 14.3 4.9L20 16', 'M20 20.5V16h-4.5'],
  reload: ['M21 12a9 9 0 1 1-2.64-6.36L21 8', 'M21 3v5h-5'],
  terminal: ['M4 6h16v12H4z', 'M8 10l2.5 2L8 14', 'M12.5 14H16'],
  sidebar: ['M4 5h16v14H4z', 'M14 5v14', 'M16.5 9h1.5', 'M16.5 12h1.5'],
  folder: ['M3 6.5h6l2 2h10v9.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18z'],
  check: ['M5 12.5l4.5 4.5L19 7.5'],
  code: ['M8 9l-3 3 3 3', 'M16 9l3 3-3 3', 'M13.5 7l-3 10'],
  trash: ['M5 7h14', 'M9 7V5h6v2', 'M7 7l1 12h8l1-12'],
  info: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M12 10.5v5.5', 'M12 7.5h.01'],
  arrow: ['M5 12h14', 'M13 6l6 6-6 6'],
};

const GUIDE_TEMPLATES: Record<PluginUpdateGuideKind, GuideTemplate> = {
  ready: {
    tone: 'neutral',
    badge: '图文说明',
    title: '插件更新后怎么生效？',
    summary: '点击「刷新并重载」会自动检测更新并一键重载，无需去浏览器扩展页。',
    defaultDetail: 'Chrome 会缓存已打开侧栏里的插件脚本。「刷新并重载」会先检测磁盘与后台版本；发现新构建或免编译插件更新时会自动重载扩展，未检测到变化时不会中断当前对话。',
    steps: [
      { icon: 'terminal', title: '更新或构建', hint: '源码插件需先 build；免编译插件跳过', state: 'pending' },
      { icon: 'refresh', title: '点「刷新并重载」', hint: '自动比对磁盘与后台版本', state: 'pending' },
      { icon: 'reload', title: '自动重载生效', hint: '发现新版本时一步完成', state: 'active' },
    ],
    actionLabel: '强制重载扩展',
    actionKind: 'reload',
    actionVariant: 'secondary',
    tip: '重载会自动刷新扩展页面，已保存的会话、设置和插件数据不会丢失。',
    autoExpand: false,
  },
  'built-update': {
    tone: 'accent',
    badge: '待重载生效',
    title: '检测到新构建，旧版仍在运行',
    summary: '磁盘已是新版代码，直接点击「立即重新加载扩展」切换。',
    defaultDetail: '浏览器里当前打开的侧栏或后台服务仍在使用旧脚本。无需手动去浏览器扩展中心，直接点下方按钮重载即可。',
    steps: [
      { icon: 'package', title: '新构建已就绪', hint: '磁盘脚本已更新', state: 'done' },
      { icon: 'sidebar', title: '旧脚本仍在运行', hint: '侧栏 / 后台待切换', state: 'done' },
      { icon: 'reload', title: '立即重载扩展', hint: '点下方按钮一步生效', state: 'active' },
    ],
    actionLabel: '立即重新加载扩展',
    actionKind: 'reload',
    autoExpand: true,
  },
  'source-update': {
    tone: 'warm',
    badge: '需先构建',
    title: '检测到本地源码版本变化',
    summary: '源码已更新，但浏览器加载的是构建后的产物。',
    defaultDetail: '本地源码插件会随扩展一起打包。请先在项目目录运行 npm run build（或等待 npm run dev 完成），再点「重新加载扩展」。',
    steps: [
      { icon: 'code', title: '源码已更新', hint: '发现新的源码版本', state: 'done' },
      { icon: 'terminal', title: '运行 build', hint: 'npm run build', state: 'active' },
      { icon: 'reload', title: '重新加载扩展', hint: '构建完成后点此生效', state: 'pending' },
    ],
    actionLabel: '已构建，立即重载',
    actionKind: 'reload',
    autoExpand: true,
  },
  'installed-source': {
    tone: 'warm',
    badge: '已导入源码',
    title: '源码已写入，需构建后重载',
    summary: '插件源码已放入 src/plugins/，构建并重载后即可使用。',
    defaultDetail: '请运行 npm run build 或等待 npm run dev 完成构建，然后点击「重新加载扩展」。',
    steps: [
      { icon: 'folder', title: '已写入源码', hint: 'src/plugins/ 目录', state: 'done' },
      { icon: 'terminal', title: '运行 build', hint: 'npm run build / dev', state: 'active' },
      { icon: 'reload', title: '重新加载扩展', hint: '完成后点此生效', state: 'pending' },
    ],
    actionLabel: '已构建，立即重载',
    actionKind: 'reload',
    autoExpand: true,
  },
  'installed-compiled': {
    tone: 'accent',
    badge: '免编译就绪',
    title: '插件包已写入，重载即可使用',
    summary: '免编译插件无需运行构建命令，直接重载扩展即可生效。',
    defaultDetail: '新插件文件已写入当前 Chrome 加载的扩展目录。直接点击下方「立即重新加载扩展」，重开侧栏就能看到新版本。',
    steps: [
      { icon: 'package', title: '插件包已写入', hint: '已通过校验无需编译', state: 'done' },
      { icon: 'reload', title: '立即重载扩展', hint: '点下方按钮切换版本', state: 'active' },
      { icon: 'sidebar', title: '重开侧栏使用', hint: '自动加载新版插件', state: 'pending' },
    ],
    actionLabel: '立即重新加载扩展',
    actionKind: 'reload',
    autoExpand: true,
  },
  'runtime-update': {
    tone: 'accent',
    badge: '待重载生效',
    title: '免编译插件已更新',
    summary: '磁盘列表已检测到新版本，重载扩展后替换内存里的旧代码。',
    defaultDetail: '点击下方「立即重新加载扩展」，浏览器会加载最新的免编译插件代码。',
    steps: [
      { icon: 'package', title: '磁盘已是新版', hint: '免编译插件已更新', state: 'done' },
      { icon: 'reload', title: '立即重载扩展', hint: '替换内存旧脚本', state: 'active' },
      { icon: 'sidebar', title: '重开侧栏使用', hint: '新版立即生效', state: 'pending' },
    ],
    actionLabel: '立即重新加载扩展',
    actionKind: 'reload',
    autoExpand: true,
  },
  'uninstalled-runtime': {
    tone: 'warm',
    badge: '待重载清理',
    title: '插件已卸载，重载完成清理',
    summary: '文件与本机缓存已移除，重载扩展后侧栏入口同步清除。',
    defaultDetail: '点击下方「立即重新加载扩展」完成最后一步清理。',
    steps: [
      { icon: 'trash', title: '已移除文件缓存', hint: '历史对话已保留', state: 'done' },
      { icon: 'reload', title: '立即重载扩展', hint: '清除运行中旧实例', state: 'active' },
      { icon: 'sidebar', title: '侧栏同步更新', hint: '菜单已清理干净', state: 'pending' },
    ],
    actionLabel: '立即重新加载扩展',
    actionKind: 'reload',
    autoExpand: true,
  },
  'pending-auth-compiled': {
    tone: 'accent',
    badge: '首次授权',
    title: '请选择 Chrome 当前加载的扩展目录',
    summary: '选择包含 manifest.json 的扩展目录（例如 dist/）以写入插件。',
    defaultDetail: '首次安装需要一次目录授权。请在弹窗中选择 Chrome 正在加载的那个文件夹（根目录直接看到 manifest.json）。',
    steps: [
      { icon: 'folder', title: '选扩展目录', hint: '含 manifest.json', state: 'active' },
      { icon: 'package', title: '写入免编译包', hint: '无需构建命令', state: 'pending' },
      { icon: 'reload', title: '重载扩展生效', hint: '直接点按钮重载', state: 'pending' },
    ],
    autoExpand: true,
  },
  'pending-auth-source': {
    tone: 'accent',
    badge: '首次授权',
    title: '请选择 UNK AI 项目源码目录',
    summary: '选择包含 src/plugins/ 的项目根目录以导入源码插件。',
    defaultDetail: '首次导入源码 ZIP 需要目录授权。请在弹窗中选择 UNK AI 项目根目录（内含 src/plugins/）。',
    steps: [
      { icon: 'folder', title: '选源码目录', hint: '含 src/plugins/', state: 'active' },
      { icon: 'terminal', title: '写入并构建', hint: 'npm run build', state: 'pending' },
      { icon: 'reload', title: '重载扩展生效', hint: '直接点按钮重载', state: 'pending' },
    ],
    autoExpand: true,
  },
};

function createSvgElement(doc: Document, tag: string, attrs: Record<string, string> = {}): Element {
  const el = typeof doc.createElementNS === 'function'
    ? doc.createElementNS('http://www.w3.org/2000/svg', tag)
    : doc.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    el.setAttribute(key, value);
  }
  return el;
}

function createIconSvg(doc: Document, name: IconName, className = 'plugin-guide-svg'): Element {
  const svg = createSvgElement(doc, 'svg', {
    class: className,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': '1.8',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
  });
  for (const d of ICON_PATHS[name]) {
    svg.append(createSvgElement(doc, 'path', { d }));
  }
  return svg;
}

export interface PluginUpdateGuideController {
  element: HTMLElement;
  setState(next: PluginUpdateGuideState): void;
  setBusy(busy: boolean): void;
  setHidden(hidden: boolean): void;
  getKind(): PluginUpdateGuideKind;
}

/**
 * Illustrated 3-step visual prompt for plugin refresh, source build, directory auth, and reload flows.
 * Uses only basic DOM APIs so it works identically in browsers and minimal test DOM harnesses.
 */
export function createPluginUpdateGuide(
  doc: Document,
  options: { compact?: boolean; hasReloadHandler?: boolean } = {},
): PluginUpdateGuideController {
  const compact = Boolean(options.compact);
  const hasReloadHandler = options.hasReloadHandler !== false;

  const root = doc.createElement('section');
  root.className = compact ? 'plugin-update-guide is-compact' : 'plugin-update-guide';
  root.setAttribute('aria-label', '插件更新与生效指引');
  root.dataset.guideKind = 'ready';
  root.dataset.tone = 'neutral';

  const head = doc.createElement('div');
  head.className = 'plugin-guide-head';

  const lead = doc.createElement('div');
  lead.className = 'plugin-guide-lead';
  const badgeIconWrap = doc.createElement('span');
  badgeIconWrap.className = 'plugin-guide-lead-icon';
  const copyWrap = doc.createElement('div');
  copyWrap.className = 'plugin-guide-copy';
  const titleRow = doc.createElement('div');
  titleRow.className = 'plugin-guide-title-row';
  const titleEl = doc.createElement('strong');
  titleEl.className = 'plugin-guide-title';
  const badgeEl = doc.createElement('span');
  badgeEl.className = 'plugin-guide-badge';
  titleRow.append(titleEl, badgeEl);
  const summaryEl = doc.createElement('p');
  summaryEl.className = 'plugin-guide-summary';
  copyWrap.append(titleRow, summaryEl);
  lead.append(badgeIconWrap, copyWrap);

  const toggleBtn = doc.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.className = 'plugin-guide-toggle';
  toggleBtn.dataset.pluginGuideToggle = 'true';
  head.append(lead, toggleBtn);

  const body = doc.createElement('div');
  body.className = 'plugin-guide-body';
  const stepsEl = doc.createElement('div');
  stepsEl.className = 'plugin-guide-steps';
  stepsEl.setAttribute('role', 'list');
  const detailEl = doc.createElement('p');
  detailEl.className = 'plugin-guide-detail';
  const footer = doc.createElement('div');
  footer.className = 'plugin-guide-footer';
  const tipEl = doc.createElement('span');
  tipEl.className = 'plugin-guide-tip';
  const actionBtn = doc.createElement('button');
  actionBtn.type = 'button';
  actionBtn.className = 'button button-primary plugin-guide-action';
  actionBtn.hidden = true;
  footer.append(tipEl, actionBtn);
  body.append(stepsEl, detailEl, footer);

  root.append(head, body);

  let currentKind: PluginUpdateGuideKind = 'ready';
  let currentDetail = '';
  let expanded = false;
  let busy = false;

  function renderSteps(steps: readonly [StepSpec, StepSpec, StepSpec]): void {
    stepsEl.replaceChildren();
    steps.forEach((step, index) => {
      const card = doc.createElement('div');
      card.className = 'plugin-guide-step';
      card.dataset.stepState = step.state;
      card.setAttribute('role', 'listitem');

      const top = doc.createElement('div');
      top.className = 'plugin-guide-step-top';
      const iconBox = doc.createElement('span');
      iconBox.className = 'plugin-guide-icon';
      iconBox.append(createIconSvg(doc, step.state === 'done' ? 'check' : step.icon));
      const num = doc.createElement('span');
      num.className = 'plugin-guide-step-num';
      num.textContent = String(index + 1);
      top.append(iconBox, num);

      const textBox = doc.createElement('div');
      textBox.className = 'plugin-guide-step-text';
      const stepTitle = doc.createElement('strong');
      stepTitle.textContent = step.title;
      const stepHint = doc.createElement('span');
      stepHint.textContent = step.hint;
      textBox.append(stepTitle, stepHint);

      card.append(top, textBox);
      stepsEl.append(card);

      if (index < steps.length - 1) {
        const arrow = doc.createElement('span');
        arrow.className = 'plugin-guide-arrow';
        arrow.setAttribute('aria-hidden', 'true');
        arrow.append(createIconSvg(doc, 'arrow', 'plugin-guide-arrow-svg'));
        stepsEl.append(arrow);
      }
    });
  }

  function render(): void {
    const spec = GUIDE_TEMPLATES[currentKind];
    root.dataset.guideKind = currentKind;
    root.dataset.tone = spec.tone;
    root.classList.toggle('is-expanded', expanded);

    const leadIcon: IconName = spec.tone === 'neutral' ? 'info' : spec.actionKind === 'reload' ? 'reload' : 'folder';
    badgeIconWrap.replaceChildren(createIconSvg(doc, leadIcon));
    titleEl.textContent = spec.title;
    badgeEl.textContent = spec.badge;
    summaryEl.textContent = spec.summary;

    toggleBtn.textContent = expanded ? '收起' : '图文指引';
    toggleBtn.setAttribute('aria-expanded', String(expanded));
    toggleBtn.disabled = false;

    body.hidden = !expanded;
    renderSteps(spec.steps);
    detailEl.textContent = currentDetail || spec.defaultDetail;

    const showAction = Boolean(spec.actionKind === 'reload' && spec.actionLabel && hasReloadHandler);
    actionBtn.hidden = !showAction;
    if (showAction && spec.actionLabel) {
      actionBtn.dataset.pluginAction = 'reload';
      actionBtn.className = spec.actionVariant === 'secondary'
        ? 'button button-secondary plugin-guide-action'
        : 'button button-primary plugin-guide-action';
      actionBtn.textContent = spec.actionLabel;
      actionBtn.disabled = busy;
    } else {
      delete actionBtn.dataset.pluginAction;
      actionBtn.textContent = '';
    }

    tipEl.textContent = spec.tip || '';
    tipEl.hidden = !spec.tip;
    footer.hidden = !showAction && !spec.tip;
  }

  toggleBtn.addEventListener('click', () => {
    expanded = !expanded;
    render();
  });

  render();

  return {
    element: root,
    setState(next) {
      currentKind = next.kind;
      const spec = GUIDE_TEMPLATES[next.kind];
      currentDetail = next.detail ?? '';
      expanded = next.expanded ?? spec.autoExpand;
      render();
    },
    setBusy(nextBusy) {
      busy = nextBusy;
      actionBtn.disabled = busy;
    },
    setHidden(hidden) {
      root.hidden = hidden;
    },
    getKind() {
      return currentKind;
    },
  };
}
