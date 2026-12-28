type SearchItem = {
  section: string;
  group: string;
  label: string;
  selector: string;
  keywords: string;
};

// Keep the search index independent of user data, including form values, keys,
// plug-in content, saved memories and the names of configured models.
function section(id: string, group: string, fields: [string, string, string?][]): SearchItem[] {
  return fields.map(([selector, label, keywords = '']) => ({ section: id + '-section', group, selector, label, keywords }));
}

const entries = [
  ...section('appearance', '界面外观', [
    ['#appearance-font', '全局字体', '字型 衬线 圆体 font'],
    ['#appearance-body-font-size', '正文字号', '字体大小 大字 px'],
    ['#appearance-density', '界面间距', '紧凑 舒适 宽松 密度'],
    ['.seasonal-options [aria-pressed="true"]', '氛围主题', '皮肤 踏雪寻梅 像素晴雨 明暗 深色 夜间 浅色'],
    ['.texture-options [aria-pressed="true"]', '局部纹理', '颗粒 点阵 方格 原木 树叶 水波 纸感'],
    ['.accent-options [aria-pressed="true"]', '主题色', '配色 颜色 鼠尾草 草甸 琥珀 晴空 薰衣草 酒红'],
    ['#appearance-companion', '输入框搭子 · 小笺', '陪读 动态 静态'],
    ['#companion-doze', '小笺 · 空闲打盹', '睡觉'],
    ['#companion-scroll', '小笺 · 长文随读', '陪读 滚动'],
    ['#companion-accents', '小笺 · 基金研究与视频笔记微光'],
    ['#appearance-show-context-meter', '会话整理入口', '上下文容量 压缩'],
    ['#next-exploration-enabled', '下一步探索', '推荐问题 建议问题 追问建议'],
  ]),
  ...section('topics', '提示词库', [
    ['#template-name', '提示词名称', '模板 欢迎话题 快捷指令 prompt'],
    ['#template-body', '提示词正文', '模板 内容 prompt'],
    ['#template-menu-pin', '选区右键菜单'],
  ]),
  ...section('skills', '技能库', [
    ['[data-skill-action="import"]', '导入 SKILL.md', '技能 手册 依赖'],
    ['[data-skill-action="ai-create"]', 'AI 帮我创建技能'],
  ]),
  ...section('memory', '我的记忆', [
    ['#memory-manual-enabled', '允许手动引用记忆'],
    ['#memory-scope-select', '记忆可用范围', '分组'],
    ['#memory-content-input', '新增记忆', '编辑 记忆内容'],
    ['.memory-search-input', '查找记忆'],
  ]),
  ...section('account', '账号与接入', [
    ['#account-mode-local', 'API 接入', '本地 自配'],
    ['#account-mode-account', '账号登录与同步', '账户 退出 密码'],
  ]),
  ...section('connection', '连接服务', [
    ['#endpoint-url', '主服务地址', 'API Base URL OpenAI endpoint 接口'],
    ['#api-key', 'API Key', '密钥 令牌 apikey'],
    ['#load-models', '获取模型', '发现 拉取列表'],
  ]),
  ...section('models', '模型库', [
    ['#model-select', '从服务添加模型', '发现'],
    ['#model-library', '管理模型与能力标签', '排序 默认 视觉 推理 工具调用 移除'],
    ['#image-model-select', '默认生图模型', '图片 画图 配图'],
  ]),
  ...section('parameters', '生成参数', [
    ['#model-kind', '模型用途', '对话 生图 类型'],
    ['#context-length', '上下文长度', 'tokens 窗口 高级参数'],
    ['#max-tokens', '最大输出', 'tokens 长度 上限 高级参数'],
    ['#temperature', '回答随机性', '温度 temperature 高级参数'],
    ['#reasoning-enabled', '思考模式', '推理 reasoning'],
    ['#reasoning-effort', '思考强度', '推理 effort'],
    ['#vision-enabled', '视觉输入', '图片 识图 vision'],
  ]),
  ...section('providers', '其他模型服务', [
    ['#route-name', '新增独立服务模型', '简称 分流 路由'],
    ['#route-model', '远端模型 ID'],
    ['#route-kind', '独立模型类型'],
    ['#route-url', '独立服务地址', 'API Base URL'],
    ['#route-key', '独立 API Key', '密钥'],
    ['#route-purpose-compression', '摘要整理', '独立服务 压缩 辅助请求分流'],
    ['#route-purpose-suggestions', '建议问题', '推荐 追问 辅助请求分流'],
    ['#route-purpose-title', '自动标题', '命名 辅助请求分流'],
  ]),
  ...section('research', '联网检索', [
    ['#web-research-enabled', '启用搜索与抓取', '联网搜索 网页'],
    ['#web-search-endpoint', '搜索接口', 'web_search 高级设置'],
    ['#web-fetch-endpoint', '抓取接口', 'web_fetch 高级设置'],
    ['#detect-research', '检测接口'],
  ]),
  ...section('fund', '基金研究', [
    ['#fund-api-key', '盈米 MCP API Key', '密钥 基金模式'],
    ['#fund-endpoint', '盈米服务端点', '盈米端点 MCP 地址 Streamable HTTP 高级设置'],
    ['#fund-clear-cache', '清空缓存'],
  ]),
  ...section('agent', '浏览器控制', [
    ['#agent-enabled', '允许浏览器控制', 'Agent 页面操作 站点 授权 权限'],
    ['#agent-approval-mode', '操作确认方式', 'Agent 审批 逐次 严格 自动批准'],
    ['#agent-max-steps', '任务总步数', 'Agent 限制 预算'],
    ['#agent-max-minutes', '任务总时长', 'Agent 分钟 超时 预算'],
  ]),
  ...section('storage', '本地数据', [['#choose-directory', '选择文件夹', '存储路径 对话 保存位置 目录 授权 同步']]),
  ...section('backup', '备份迁移', [
    ['[data-export]', '导出偏好', '备份 JSON'],
    ['[data-import]', '导入并预览', '恢复 JSON'],
    ['[data-export-skills]', '导出自定义技能'],
    ['[data-archive-export]', '导出会话与图片', '迁移 导出对话 打包 归档'],
    ['[data-archive-import]', '导入会话与图片', '迁移 归档'],
  ]),
  ...section('usage', '用量与费用', [
    ['[data-usage-mode]', '统计方式', '账单 消耗 记录 tokens'],
    ['#rate-model', '模型单价', '计价 价格'],
    ['#rate-currency', '币种', '汇率'],
    ['#rate-input', '每百万输入单价'], ['#rate-cached', '缓存输入单价'],
    ['#rate-output', '每百万输出单价'], ['#rate-image', '每张图片单价'],
  ]),
  ...section('diagnostics', '诊断日志', [['#export-diagnostics', '导出诊断日志', '故障 错误 排查 保存 刷新']]),
  ...section('plugins', '插件中心', [['h2', '安装与管理插件', '发现 扩展 目录 权限']]),
  ...section('update', '版本更新', [
    ['#extension-update-source', '下载与更新源', 'Gitee GitHub 国内源'],
    ['#check-extension-update', '检查更新', '升级 安装'],
  ]),
];

const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[\s·_-]+/g, '');

export function searchSettings(query: string): SearchItem[] {
  const words = query.trim().split(/\s+/).map(normalize).filter(Boolean);
  if (!words.length) return entries.filter((item, i) => entries[i - 1]?.section !== item.section);
  const matches = entries.flatMap(item => {
    const title = normalize(item.label);
    const all = normalize([item.group, item.label, item.keywords].join(' '));
    if (!words.every(word => all.includes(word))) return [];
    const rank = title === words.join('') ? 0 : words.every(word => title.includes(word)) ? 1 : 2;
    return [{ item, rank }];
  });
  return matches.sort((a, b) => a.rank - b.rank).map(match => match.item);
}

/** Reveal a hidden advanced field before focusing it, also on validation errors. */
export function revealSetting(control: HTMLElement) {
  for (let parent = control.parentElement; parent; parent = parent.parentElement) {
    if (parent instanceof HTMLDetailsElement) parent.open = true;
  }
  const visible = control.closest<HTMLElement>('.field, .toggle-card, fieldset.appearance-accent') ?? control;
  visible.scrollIntoView({ block: 'center', behavior: 'instant' });
  if (control.matches(':disabled') || control.tabIndex < 0) {
    visible.tabIndex = -1;
    visible.focus({ preventScroll: true });
  } else {
    control.focus({ preventScroll: true });
  }
  return visible;
}

export function installSettingsSearch(doc: Document, show: (id: string) => void) {
  const controller = new AbortController();
  const { signal } = controller;
  const win = doc.defaultView!;
  const dialog = doc.querySelector<HTMLDialogElement>('#settings-search-dialog')!;
  const open = doc.querySelector<HTMLButtonElement>('#settings-search-open')!;
  const input = doc.querySelector<HTMLInputElement>('#settings-query')!;
  const results = doc.querySelector<HTMLElement>('#settings-results')!;
  const info = doc.querySelector<HTMLElement>('#settings-search-info')!;
  let index = -1;
  let matches: SearchItem[] = [];
  let highlighted: HTMLElement | undefined;
  let timer: number | undefined;
  function clear() {
    win.clearTimeout(timer);
    highlighted?.classList.remove('is-setting-target');
    highlighted = undefined;
  }
  function move(next: number) {
    if (!matches.length) return;
    results.children[index]?.setAttribute('aria-selected', 'false');
    index = (next + matches.length) % matches.length;
    const row = results.children[index]!;
    row.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', row.id);
    row.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }
  function render() {
    matches = searchSettings(input.value);
    index = -1;
    input.removeAttribute('aria-activedescendant');
    results.replaceChildren(...matches.map((entry, i) => {
      const row = doc.createElement('div');
      row.id = 'setting-result-' + i;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', 'false');
      const group = doc.createElement('small');
      group.textContent = entry.group;
      row.append(entry.label, group);
      row.addEventListener('click', () => jump(entry));
      return row;
    }));
    results.scrollTop = 0;
    move(0);
    info.textContent = !matches.length ? '没有匹配的设置，请换个关键词。'
      : (input.value.trim() ? matches.length + ' 项匹配' : '按分类浏览') + '　↑ ↓ 选择　Enter 定位　Esc 关闭';
  }
  function jump(item: SearchItem) {
    clear();
    dialog.close();
    show(item.section);
    const card = doc.getElementById(item.section)!;
    let target = card.querySelector<HTMLElement>(item.selector);
    // Do not enable capabilities or switch the edited model just to expose a field.
    if (!target || target.closest('[hidden]')) {
      target = item.section === 'parameters-section'
        ? card.querySelector<HTMLElement>(item.selector === '#reasoning-effort' && !card.querySelector('.capability-row[hidden]')
          ? '#reasoning-enabled' : '#model-kind') : null;
    }
    highlighted = revealSetting(target ?? card.querySelector<HTMLElement>('h2') ?? card);
    highlighted.classList.add('is-setting-target');
    timer = win.setTimeout(clear, 1800);
  }
  function start() {
    if (dialog.open) return;
    input.value = '';
    dialog.showModal();
    render();
    input.focus();
  }
  open.addEventListener('click', start, { signal });
  dialog.querySelector('button')!.addEventListener('click', () => dialog.close(), { signal });
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) dialog.close();
  }, { signal });
  doc.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.key !== '/' || event.ctrlKey || event.altKey || event.metaKey
      || doc.querySelector('dialog[open]') || (event.target as Element)?.closest?.('input, textarea, select, [contenteditable]')) return;
    event.preventDefault();
    start();
  }, { signal });
  input.addEventListener('input', render, { signal });
  input.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      dialog.close();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'Enter') {
      const current = matches[index];
      if (current) jump(current);
    } else move(index + (event.key === 'ArrowDown' ? 1 : -1));
  }, { signal });
  return { dispose() { controller.abort(); clear(); if (dialog.open) dialog.close(); } };
}
