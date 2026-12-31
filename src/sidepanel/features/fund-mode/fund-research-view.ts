import { escapeHtml, toast } from '../../core/dom.ts';
import { syncSlidingIndicator } from '../../core/sliding-indicator.ts';
import { buildChartCardElement, disposeChartsIn, handleChartAction, mountChartBlocks } from '../charts/chart-blocks.ts';
import type { ChartSpec } from '../charts/chart-spec.ts';
import { awaitWithTimeout } from '../../../utils/abortable.ts';
import { icon } from '../../icons.ts';
import type { FundCompareBasketItem } from './fund-compare-basket.ts';
import type { FundSkillId } from './fund-skills.ts';
import { fundSnapshotTable, fundTypes, modelPortfolio, parseFundQuery, periods, screenDraft } from './fund-research.ts';
import type { FundQuery, FundSnapshot } from './fund-research.ts';

type Pane = 'lookup' | 'screen' | 'model';
interface DeskOptions {
  doc: Document;
  onVisibilityChange(): void;
  owner(): string;
  readDraft(): string;
  lookup(query: FundQuery, signal: AbortSignal): Promise<FundSnapshot[]>;
  trend(codes: string[], period: string, signal: AbortSignal): Promise<ChartSpec | null>;
  basket(code: string, name: string): void;
  draft(scenario: { id: string; skillId: FundSkillId; prompt: string; autoSend: false }): void;
  settings(): void;
}

function choices(values: readonly string[], selected = '') {
  return values.map(item => `<option${item === selected ? ' selected' : ''}>${item}</option>`).join('');
}

export function fundBasketButtonContent(showLabels: boolean) {
  return `<span class="fund-basket-add">${icon('plus')}${showLabels ? '<span class="fund-basket-label">对比</span>' : ''}</span>
    <span class="fund-basket-added">${icon('check')}${showLabels ? '<span class="fund-basket-label">已选</span>' : ''}</span>`;
}

const markup = `
  <header class="fund-desk-head">
    <h2>基金研究工具</h2>
    <button type="button" class="fund-desk-close" data-desk="close" aria-label="关闭研究工具" title="关闭">${icon('close')}</button>
  </header>
  <div class="unk-segmented" role="group" aria-label="研究任务">
    <button type="button" data-pane="lookup" aria-pressed="true">查基金</button>
    <button type="button" data-pane="screen" aria-pressed="false">条件选基</button>
    <button type="button" data-pane="model" aria-pressed="false">模拟组合<span class="fund-desk-tab-count" data-model-count hidden></span></button>
  </div>
  <section data-section="lookup">
    <form class="fund-desk-search">
      ${icon('search')}
      <input type="search" aria-label="公募基金名称或代码" placeholder="基金名称或代码，最多 5 只" autocomplete="off" spellcheck="false">
      <button type="button" class="fund-desk-clear" data-desk="clear" aria-label="清空输入" title="清空" hidden>${icon('close')}</button>
      <button class="is-primary" type="submit" data-desk="lookup" title="仅查询盈米，不调用模型">查询</button>
    </form>
    <div class="fund-desk-row fund-desk-shortcuts" data-shortcuts>
      <span class="fund-desk-hint" data-shortcut-hint>直连盈米核对数据，不消耗模型对话</span>
      <span class="fund-desk-shortcut-btns">
        <button type="button" data-desk="example">试填示例</button>
        <button type="button" data-desk="use-basket" hidden></button>
        <button type="button" data-desk="report" hidden>准备研报</button>
      </span>
    </div>
    <div class="fund-desk-note" data-info role="status"></div>
    <div data-results></div>
  </section>
  <section data-section="screen" hidden>
    <div class="fund-desk-fields">
      <label>基金类型<select data-type>${choices(fundTypes)}</select></label>
      <label>考察区间<select data-period>${choices(periods, '近3年')}</select></label>
      <label>最大回撤上限（%）<input type="text" inputmode="decimal" placeholder="不限" data-loss></label>
      <label>成立时间至少<select data-age>${choices(['不限','1年','3年','5年'])}</select></label>
    </div>
    <div class="fund-desk-presets" role="group" aria-label="常用最大回撤上限">
      <span>常用回撤</span>
      <button type="button" data-loss-preset="3" aria-pressed="false">3%</button>
      <button type="button" data-loss-preset="5" aria-pressed="false">5%</button>
      <button type="button" data-loss-preset="10" aria-pressed="false">10%</button>
      <button type="button" data-loss-preset="20" aria-pressed="false">20%</button>
      <button type="button" data-loss-preset="" aria-pressed="true">不限</button>
    </div>
    <label class="fund-desk-check"><input type="checkbox" checked data-open>仅看开放申购的基金</label>
    <div class="fund-desk-row fund-desk-footer">
      <p class="fund-desk-note" data-loss-note role="status"></p>
      <button type="button" class="is-primary" data-desk="screen">填入选基问题 ${icon('arrow-right')}</button>
    </div>
  </section>
  <section data-section="model" hidden>
    <div class="fund-desk-row fund-desk-model-bar"><label>回测区间 <select data-window>${choices(periods, '近3年')}</select></label>
    <button type="button" data-desk="equal">恢复等权</button></div>
    <p class="fund-desk-note" data-model-hint>按份数分配，填 3 和 2 即为 60% 和 40%。</p>
    <div data-holdings></div>
    <div data-stats role="status"></div>
    <div class="fund-desk-row fund-desk-footer">
      <button type="button" data-desk="add">查找基金</button>
      <button type="button" class="is-primary" data-desk="model">填入回测问题 ${icon('arrow-right')}</button>
    </div>
  </section>
  <aside class="fund-desk-replace" hidden>
    <span role="status">输入框已有草稿，要替换吗？</span>
    <div class="fund-desk-row">
      <button type="button" data-desk="keep">保留原稿</button>
      <button type="button" data-desk="replace">替换草稿</button>
    </div>
  </aside>`;

export function createFundResearchDesk({ doc, onVisibilityChange, owner, readDraft, lookup, trend, basket, draft, settings }: DeskOptions) {
  const lifetime = new AbortController();
  const dialog = doc.createElement('dialog');
  dialog.className = 'fund-desk-dialog';
  dialog.setAttribute('aria-label', '基金研究工具');
  const root = doc.createElement('div');
  root.className = 'fund-desk';
  dialog.append(root);
  doc.body.append(dialog);
  const get = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const value = (name: string) => get<HTMLInputElement | HTMLSelectElement>(`[data-${name}]`).value;
  const btn = (id: string) => get<HTMLButtonElement>(`[data-desk="${id}"]`);
  let selected: readonly FundCompareBasketItem[] = [];
  let snapshots: FundSnapshot[] = [];
  let lastCandidates: { queryText: string; rows: FundSnapshot[] } | null = null;
  let backdropPointerDown = false;
  let configured = false;
  let scope = owner();
  let running: AbortController | null = null;
  let current: Pane = 'lookup';
  let active = false;
  let pending: { before: string; scenario: Parameters<DeskOptions['draft']>[0] } | null = null;

  function syncTabIndicator(animate: boolean) {
    const track = root.querySelector<HTMLElement>('.unk-segmented');
    const activeButton = track?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (track && activeButton) syncSlidingIndicator(track, activeButton, { animate });
  }

  function cancelReplace() {
    if (!pending) return;
    pending = null;
    get('.fund-desk-replace').hidden = true;
  }

  function stop() {
    running?.abort();
    running = null;
    btn('lookup').textContent = '查询';
    get('[data-results]').removeAttribute('aria-busy');
  }

  function clearSearch(keepCandidates = false) {
    stop();
    snapshots = [];
    if (!keepCandidates) lastCandidates = null;
    disposeChartsIn(root);
    get('[data-results]').replaceChildren();
    get('[data-info]').textContent = '';
    updateShortcuts();
  }

  function showPane(pane: Pane) {
    if (current === 'lookup' && running && pane !== current) {
      if (snapshots.length) stopTrend();
      else clearSearch();
    }
    const switched = current !== pane;
    current = pane;
    for (const button of root.querySelectorAll<HTMLElement>('[data-pane]')) {
      button.setAttribute('aria-pressed', String(button.dataset.pane === pane));
    }
    for (const section of root.querySelectorAll<HTMLElement>('[data-section]')) {
      section.hidden = section.dataset.section !== pane;
    }
    if (dialog.open) syncTabIndicator(switched);
  }

  function updateShortcuts() {
    const raw = valueOfSearch();
    const typed = Boolean(raw.trim());
    btn('clear').hidden = !raw.length || Boolean(running);
    get('[data-shortcuts]').hidden = snapshots.length > 0 || Boolean(running);
    get('[data-shortcut-hint]').textContent = typed
      ? '按回车核对数据，也可直接生成研报'
      : '直连盈米核对数据，不消耗模型对话';
    btn('example').hidden = typed || selected.length > 0;
    btn('use-basket').hidden = typed || !selected.length;
    btn('use-basket').textContent = `查篮子中 ${selected.length} 只`;
    btn('report').hidden = !typed;
  }

  function updateBasketButtons() {
    updateShortcuts();
    const badge = root.querySelector<HTMLElement>('[data-model-count]');
    if (badge) {
      badge.textContent = selected.length ? String(selected.length) : '';
      badge.hidden = !selected.length;
    }
    for (const button of root.querySelectorAll<HTMLButtonElement>('[data-pick]')) {
      const present = selected.some(item => item.code === button.dataset.pick);
      button.setAttribute('aria-pressed', String(present));
      button.title = present ? '移出对比篮子' : '加入对比篮子';
    }
  }

  function showRows(query: FundQuery, rows: FundSnapshot[]) {
    snapshots = rows;
    const details = 'codes' in query;
    if (!details && rows.length) lastCandidates = { queryText: valueOfSearch().trim(), rows };
    const missing = details ? query.codes.filter(code => !rows.some(item => item.code === code)) : [];
    const differentDates = new Set(rows.map(item => item.date).filter(Boolean)).size > 1;
    const note = !rows.length ? '未匹配到基金，请检查名称或代码。'
      : details ? [differentDates && '净值日不同', missing.length && `未核对 ${missing.join('、')}`].filter(Boolean).join(' · ')
      : '请点选基金确认份额。';
    get('[data-info]').textContent = note;
    const backBtn = details && lastCandidates?.rows.length
      ? `<div class="fund-desk-back-bar"><button type="button" class="fund-desk-back" data-desk="back-candidates">${icon('chevron-left')}返回候选列表</button></div>`
      : '';
    get('[data-results]').innerHTML = backBtn + rows.map(item => `
      <div class="fund-desk-item">
        <div class="fund-desk-line">
          <button type="button" class="fund-desk-name" data-${details ? 'expand' : 'match'}="${item.code}" ${details ? `aria-expanded="false" aria-controls="fund-extra-${item.code}"` : ''}>
            <strong>${escapeHtml(item.name)}${details ? icon('chevron-down') : ''}</strong><small>${escapeHtml([item.code, item.type, item.risk].filter(Boolean).join(' · '))}</small>
          </button>
          ${details ? `<div class="fund-desk-nav"><strong title="单位净值">${item.nav || '—'}</strong><small>${item.date || '净值日未知'}</small></div>` : ''}
          <button type="button" class="fund-sheet-action fund-basket-toggle" data-pick="${item.code}"
            aria-label="${item.code} 对比篮子" aria-pressed="false">${fundBasketButtonContent(true)}</button>
        </div>
        ${details ? `<div id="fund-extra-${item.code}" class="fund-desk-extra" hidden>
          ${item.benchmark ? `<small>业绩基准　${escapeHtml(item.benchmark)}</small>` : ''}
          <div class="fund-desk-row">
            <small>${escapeHtml([item.manager, item.purchase].filter(Boolean).join(' · '))}</small>
            <button type="button" data-fees="${item.code}">查费率</button>
            <button type="button" data-inspect="${item.code}">深度体检</button>
          </div>
        </div>` : ''}
      </div>`).join('') + (details && rows.length ? `
        <div class="fund-desk-row fund-trend-controls">
          <select aria-label="净值区间" data-range>${choices(periods)}</select>
          <button type="button" data-desk="trend">查看走势</button>
          ${rows.length > 1 ? `<button type="button" data-desk="compare" class="is-primary">对比 ${rows.length} 只</button>`
            : `<button type="button" data-inspect="${rows[0]!.code}" class="is-primary">准备研报</button>`}
        </div>
        <details class="fund-desk-more">
          <summary>更多操作</summary>
          <div class="fund-desk-row">
            ${rows.length > 1 ? '<button type="button" data-desk="overlap">查持仓重合</button>' : ''}
            <button type="button" data-desk="table" title="可粘贴到电子表格，缺失项留空">复制表格</button>
          </div>
        </details>
        <div data-trend role="status"></div>` : '');
    updateBasketButtons();
  }

  function putQuery(text: string, { keepCandidates = false } = {}) {
    get<HTMLInputElement>('input[type=search]').value = text;
    clearSearch(keepCandidates);
    get('input[type=search]').focus();
  }

  async function search({ keepCandidates = false } = {}) {
    if (running) { clearSearch(); return; }
    const query = parseFundQuery(valueOfSearch());
    const info = get('[data-info]');
    if (typeof query === 'string') { info.textContent = query; return; }
    if (!configured) { settings(); return; }
    clearSearch(keepCandidates);
    const controller = new AbortController();
    running = controller;
    updateShortcuts();
    const owns = () => running === controller && active && scope === owner() && !controller.signal.aborted;
    info.textContent = '正在向盈米核对基金资料…';
    btn('lookup').textContent = '取消';
    const results = get('[data-results]');
    results.setAttribute('aria-busy', 'true');
    results.innerHTML = '<div class="fund-desk-skeleton" aria-hidden="true"><i></i><i></i></div>';
    try {
      const rows = await lookup(query, controller.signal);
      if (owns()) showRows(query, rows);
    } catch (error) {
      if (owns()) {
        results.replaceChildren();
        info.textContent = error instanceof Error ? error.message : '查询失败，请稍后重试。';
      }
    } finally {
      if (running === controller) { stop(); updateShortcuts(); }
    }
  }

  function valueOfSearch() { return get<HTMLInputElement>('input[type=search]').value; }

  async function copyTable(button: HTMLButtonElement) {
    const rows = snapshots;
    const valid = () => active && scope === owner() && snapshots === rows && button.isConnected;
    button.disabled = true;
    try {
      await awaitWithTimeout(navigator.clipboard.writeText(fundSnapshotTable(rows)), { signal: lifetime.signal, timeoutMs: 3000 });
      if (valid()) button.textContent = '已复制';
    } catch {
      if (valid()) button.textContent = '复制失败，重试';
    } finally {
      if (valid()) button.disabled = false;
    }
  }

  function stopTrend() {
    stop();
    btn('trend').textContent = '查看走势';
    const host = get('[data-trend]');
    disposeChartsIn(host);
    host.replaceChildren();
  }

  async function showTrend() {
    if (running) { stopTrend(); return; }
    stopTrend();
    const host = get('[data-trend]');
    const controller = new AbortController();
    running = controller;
    const valid = () => running === controller && active && scope === owner() && !controller.signal.aborted;
    btn('trend').textContent = '取消';
    host.textContent = '正在获取已核对基金的净值…';
    try {
      const chart = await trend(snapshots.map(item => item.code), value('range'), controller.signal);
      if (!valid()) return;
      if (!chart) {
        host.textContent = '缺少可核对的共同净值区间，无法绘图。请改选区间或准备研报。';
        return;
      }
      host.replaceChildren(buildChartCardElement(root.ownerDocument, chart));
      void mountChartBlocks(host);
    } catch (error) {
      if (valid()) host.textContent = error instanceof Error ? error.message : '净值查询失败。';
    } finally {
      if (running === controller) {
        running = null;
        btn('trend').textContent = '查看走势';
      }
    }
  }

  function updateScreen() {
    const loss = value('loss').trim();
    const prompt = screenDraft(value('type'), value('period'), loss, value('age'), get<HTMLInputElement>('[data-open]').checked);
    btn('screen').disabled = !prompt;
    for (const preset of root.querySelectorAll<HTMLButtonElement>('[data-loss-preset]')) {
      preset.setAttribute('aria-pressed', String((preset.dataset.lossPreset ?? '') === loss));
    }
    get('[data-loss-note]').textContent = prompt
      ? loss ? `区间内从高点到低点的最大跌幅不超过 ${loss}%。` : '可选上方快捷回撤，或留空表示不限。'
      : '请填 0 到 100 的数字，最多两位小数，或留空。';
    return prompt;
  }

  function updateMath() {
    const inputs = [...root.querySelectorAll<HTMLInputElement>('[data-weight]')];
    const math = modelPortfolio(selected.map(item => item.code), inputs.map(input => input.value), value('window'));
    btn('model').disabled = !math;
    btn('model').hidden = selected.length < 2;
    btn('equal').parentElement!.hidden = selected.length < 2;
    get('[data-model-hint]').hidden = selected.length < 2;
    get('[data-holdings]').hidden = selected.length < 2;
    btn('equal').disabled = !inputs.length;
    inputs.forEach((input, i) => {
      const row = input.parentElement!;
      row.querySelector('output')!.textContent = math?.weights[i] ?? '—';
      row.style.setProperty('--share', String(math ? parseFloat(math.weights[i]!) / 100 : 0));
    });
    get('[data-stats]').innerHTML = math
      ? `<div class="fund-desk-stats-card">
          <div class="fund-desk-stat"><span>有效持仓</span><b>${math.effective}<small> 只</small></b></div>
          <div class="fund-desk-stat"><span>集中度 HHI</span><b>${math.hhi}</b></div>
        </div>
        <p class="fund-desk-note">按权重折算成等权基金的数量，未考虑持仓重叠与相关性。</p>`
      : selected.length < 2
        ? `<p class="fund-desk-empty">${selected.length ? `已选 1 只（${escapeHtml(selected[0]!.name || selected[0]!.code)}），再加 1 只即可开始组合模拟。` : '先在「查基金」或市场速览中点「+ 对比」加入 2–5 只基金。'}</p>`
        : '每只请填 0.01 到 9999.99 之间的正数，最多两位小数。';
    return math;
  }

  function updateSelection(items: readonly FundCompareBasketItem[], reset = false) {
    const changed = selected.map(item => item.code).join() !== items.map(item => item.code).join();
    selected = items;
    updateBasketButtons();
    if (!changed && !reset) return;
    cancelReplace();
    const prior = new Map([...root.querySelectorAll<HTMLInputElement>('[data-weight]')].map(el => [el.dataset.weight, el.value]));
    get('[data-holdings]').innerHTML = selected.map(({ code, name }) => `
      <div class="fund-desk-weight">
        <label class="fund-desk-weight-label" for="fund-weight-${code}">
          <span class="fund-desk-weight-name">${escapeHtml(name || code)}</span>${name ? `<small>${code}</small>` : ''}
        </label>
        <input id="fund-weight-${code}" data-weight="${code}" aria-label="${code} 模拟份数" inputmode="decimal" value="${escapeHtml(reset ? '1' : prior.get(code) ?? '1')}">
        <output></output>
        <button type="button" class="fund-desk-remove" data-remove-holding="${code}" aria-label="将 ${escapeHtml(name || code)} 移出对比篮子" title="移出对比篮子">${icon('close')}</button>
      </div>`).join('');
    updateMath();
  }

  function close() {
    cancelReplace();
    if (running) {
      if (snapshots.length) stopTrend();
      else clearSearch();
    }
    if (dialog.open) {
      dialog.close();
      onVisibilityChange();
    }
  }

  function write(id: string, skillId: FundSkillId, prompt: string) {
    const before = readDraft();
    const scenario = { id, skillId, prompt, autoSend: false } as const;
    if (before.trim() && before !== prompt) {
      pending = { before, scenario };
      get('.fund-desk-replace').hidden = false;
      btn('keep').focus();
      return;
    }
    close();
    draft(scenario);
  }

  function report() {
    const query = parseFundQuery(valueOfSearch());
    if (typeof query === 'string') { get('[data-info]').textContent = query; return; }
    if ('codes' in query && query.codes.length > 1) return compare(query.codes, false);
    const target = 'codes' in query ? query.codes[0] : query.name;
    write('single-fund', 'fund-analysis', `请先核对「${target}」的全称、代码和份额，再做基金体检。用白话解释主要风险，并列出阶段业绩、最大回撤和修复时间、费率与申赎限制。`);
  }

  function compare(codes: string[], overlap: boolean) {
    const focus = overlap ? '按同一报告期对比已披露重仓、共同持有的证券和行业。注明重合度算法、披露覆盖范围，另列收益相关性。'
      : '以共同起止日对比近1年和近3年的收益、最大回撤、修复时间、费率和收益相关性，标注各自的合同基准与缺失区间。';
    write('compare-funds', 'fund-analysis', `请比较 ${codes.join('、')}。${focus}先概括关键差异，再附对比矩阵与图表。`);
  }

  const options = { signal: lifetime.signal };
  // Chrome otherwise clears a non-empty search field on the first Escape.
  root.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented || !dialog.open
      || !(event.target as Element).matches('input[type=search]')) return;
    event.preventDefault();
    event.stopPropagation();
    close();
  }, options);
  root.addEventListener('submit', event => {
    event.preventDefault();
    if (active && scope === owner()) void search();
  }, options);
  root.addEventListener('input', event => {
    cancelReplace();
    const target = event.target as HTMLElement;
    if (target.matches('input[type=search]')) clearSearch();
    if (target.matches('[data-range]')) stopTrend();
    if (current === 'screen') updateScreen();
    if (current === 'model') updateMath();
  }, options);
  root.addEventListener('click', event => {
    const button = (event.target as Element).closest('button');
    if (!button || !active || scope !== owner()) return;
    if (button.closest('.unk-chart-card')) {
      void handleChartAction(button, { writeText: text => navigator.clipboard.writeText(text), notify: toast });
      return;
    }
    const { pane, desk, pick, match, inspect, fees, expand, lossPreset, removeHolding } = button.dataset;
    if (desk === 'replace' && pending && pending.before === readDraft()) {
      const { scenario } = pending;
      close();
      draft(scenario);
      return;
    }
    cancelReplace();
    if (lossPreset !== undefined) {
      get<HTMLInputElement>('[data-loss]').value = lossPreset;
      updateScreen();
      return;
    }
    if (removeHolding) {
      const holding = selected.find(item => item.code === removeHolding);
      if (holding) basket(holding.code, holding.name ?? '');
      return;
    }
    if (expand) {
      const extra = get(`#fund-extra-${expand}`);
      extra.hidden = !extra.hidden;
      button.setAttribute('aria-expanded', String(!extra.hidden));
    }
    if (pane === 'lookup' || pane === 'screen' || pane === 'model') showPane(pane);
    if (desk === 'close') close();
    if (desk === 'clear') putQuery('');
    if (desk === 'back-candidates' && lastCandidates) {
      const saved = lastCandidates;
      get<HTMLInputElement>('input[type=search]').value = saved.queryText;
      clearSearch(true);
      showRows({ name: saved.queryText }, saved.rows);
      return;
    }
    if (desk === 'add') { showPane('lookup'); get('input[type=search]').focus(); }
    if (desk === 'example') {
      putQuery('110011 005827');
      if (configured) void search();
    }
    if (desk === 'use-basket') {
      putQuery(selected.map(item => item.code).join(' '));
      if (configured) void search();
    }
    if (desk === 'report') report();
    if (desk === 'trend') void showTrend();
    if (desk === 'table') void copyTable(button);
    if (desk === 'compare' || desk === 'overlap') compare(snapshots.map(item => item.code), desk === 'overlap');
    if (desk === 'equal') updateSelection(selected, true);
    if (desk === 'model') {
      const math = updateMath();
      if (math) write('portfolio-diag', 'portfolio-analysis', math.prompt);
    }
    if (desk === 'screen') {
      const prompt = updateScreen();
      if (prompt) write('fund-screen', 'fund-screener', prompt);
    }
    const row = snapshots.find(item => item.code === (pick ?? match ?? inspect ?? fees));
    if (!row) return;
    if (pick) basket(row.code, row.name);
    if (match) { putQuery(row.code, { keepCandidates: true }); void search({ keepCandidates: true }); }
    if (inspect) write('single-fund', 'fund-analysis', `请深度体检基金 ${row.code}，核对份额与基准，分析收益来源、回撤与修复、申赎限制。`);
    if (fees) write('single-fund-fees', 'product-qa', `请核验基金 ${row.code} 的费率、限额和交易日规则。如有同一产品的 A/C 份额，按实际费率阶梯比较持有成本与拐点。`);
  }, options);
  dialog.addEventListener('pointerdown', event => {
    backdropPointerDown = event.target === dialog;
  }, options);
  dialog.addEventListener('click', event => {
    if (backdropPointerDown && event.target === dialog) close();
    backdropPointerDown = false;
  }, options);
  dialog.addEventListener('cancel', () => close(), options);

  return {
    sync(enabled: boolean, ready: boolean, items: readonly FundCompareBasketItem[], reset = false) {
      const changed = !active || scope !== owner() || reset;
      if (active && (changed || !enabled)) close();
      active = enabled;
      scope = owner();
      if (!active) {
        if (root.childElementCount) { disposeChartsIn(root); root.replaceChildren(); }
        snapshots = [];
        return;
      }
      if (changed) {
        disposeChartsIn(root);
        root.innerHTML = markup;
        showPane('lookup');
        updateScreen();
      }
      const reconfigure = ready !== configured;
      configured = ready;
      if (changed || reconfigure) clearSearch();
      if (changed || selected !== items) updateSelection(items, changed);
    },
    get visible() { return dialog.open; },
    open(pane: Pane) {
      if (!active) return;
      showPane(pane);
      dialog.showModal();
      syncTabIndicator(false);
      onVisibilityChange();
      dialog.scrollTop = 0;
      if (pane === 'lookup') get('input[type=search]').focus();
      else if (pane === 'screen') get('[data-type]').focus();
      else get(selected.length < 2 ? '[data-desk=add]' : '[data-window]').focus();
    },
    close,
    dispose() { close(); lifetime.abort(); disposeChartsIn(root); dialog.remove(); root.replaceChildren(); },
  };
}
