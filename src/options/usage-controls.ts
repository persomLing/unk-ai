import { LEDGER, RATES, groupUsage, charge, normalizeUsageRows, normalizePrice } from '../utils/usage-ledger.ts';
import type { UsageRow, Price } from '../utils/usage-ledger.ts';
import { awaitWithTimeout } from '../utils/abortable.ts';
import { getProviderConfig } from '../utils/storage.ts';
import { withPreferenceLock } from '../utils/preference-lock.ts';
import { icon } from '../sidepanel/icons.ts';
import { emptyState } from '../ui/empty-state.ts';

function formatTokens(value: number): string {
  return value >= 10000 ? `${(value / 1000).toFixed(1)}k` : value.toLocaleString('zh-CN');
}

export function bindUsage() {
  const root = document.querySelector<HTMLElement>('#usage-section')!;
  root.innerHTML = `<div class="section-heading">
      <span class="section-symbol">${icon('history')}</span>
      <div>
        <h2 id="usage-title">用量与费用 <span class="section-badge">本机 · 最近 1,500 次</span></h2>
        <p>按北京时间统计实报与估算 Token 消耗；费用依据请求完成时已保存的单价计算，仅供参考。</p>
      </div>
    </div>
    <div class="usage-kpi-grid" data-kpi-grid>
      <div class="usage-kpi-card"><span>总请求数</span><strong data-kpi="count">0</strong><small data-kpi="provider">实报 0</small></div>
      <div class="usage-kpi-card"><span>输入 Tokens</span><strong data-kpi="input">0</strong><small>含提示与上下文</small></div>
      <div class="usage-kpi-card"><span>输出 Tokens</span><strong data-kpi="output">0</strong><small>含推理与回答</small></div>
      <div class="usage-kpi-card"><span>参考费用</span><strong data-kpi="fee">—</strong><small data-kpi="fee-note">按完成时单价</small></div>
    </div>
    <details class="settings-details usage-rate-details">
      <summary><span>配置模型单价 · 单独保存</span>${icon('chevron-down')}</summary>
      <div class="usage-rate-panel">
        <div class="field-grid">
          <div class="field"><label for="rate-model">模型</label><select id="rate-model"></select></div>
          <div class="field"><label for="rate-currency">币种</label><select id="rate-currency"><option>CNY</option><option>USD</option><option>EUR</option><option>HKD</option></select></div>
          <div class="field"><label for="rate-input">每百万输入</label><input id="rate-input" type="number" min="0" step="any" placeholder="0.00" /></div>
          <div class="field"><label for="rate-cached">每百万缓存输入</label><input id="rate-cached" type="number" min="0" step="any" placeholder="默认同输入" /></div>
          <div class="field"><label for="rate-output">每百万输出</label><input id="rate-output" type="number" min="0" step="any" placeholder="0.00" /></div>
          <div class="field"><label for="rate-image">每张图片</label><input id="rate-image" type="number" min="0" step="any" placeholder="0.00" /></div>
        </div>
        <div class="usage-rate-actions">
          <button type="button" class="button button-primary" data-save-rate>保存单价</button>
        </div>
      </div>
    </details>
    <div class="usage-toolbar">
      <select aria-label="统计方式" data-usage-mode>
        <option value="day">每日趋势</option>
        <option value="turn">按轮次</option>
        <option value="model">按模型</option>
        <option value="requests">请求明细</option>
      </select>
      <div class="usage-toolbar-actions">
        <button type="button" class="inline-action" data-refresh>${icon('regenerate')}刷新</button>
        <button type="button" class="inline-action" data-download>${icon('download')}导出 JSON</button>
        <button type="button" class="inline-action is-danger" data-clear>清空记录</button>
        <button type="button" class="inline-action" data-clear-cancel hidden>取消</button>
      </div>
    </div>
    <output class="inline-feedback" role="status" hidden></output>
    <div class="usage-list"></div>
    <div class="usage-more-wrap"><button type="button" class="inline-action" data-more hidden>加载更多记录</button></div>`;

  const save = root.querySelector<HTMLButtonElement>('[data-save-rate]')!;
  const refresh = root.querySelector<HTMLButtonElement>('[data-refresh]')!;
  const download = root.querySelector<HTMLButtonElement>('[data-download]')!;
  const clear = root.querySelector<HTMLButtonElement>('[data-clear]')!;
  const clearCancel = root.querySelector<HTMLButtonElement>('[data-clear-cancel]')!;
  const more = root.querySelector<HTMLButtonElement>('[data-more]')!;
  const model = root.querySelector<HTMLSelectElement>('#rate-model')!;
  const currency = root.querySelector<HTMLSelectElement>('#rate-currency')!;
  const mode = root.querySelector<HTMLSelectElement>('[data-usage-mode]')!;
  const status = root.querySelector<HTMLOutputElement>('output')!;
  const list = root.querySelector<HTMLElement>('.usage-list')!;
  const fields = root.querySelectorAll<HTMLInputElement>('.usage-rate-panel input');

  const kpiCount = root.querySelector<HTMLElement>('[data-kpi="count"]')!;
  const kpiProvider = root.querySelector<HTMLElement>('[data-kpi="provider"]')!;
  const kpiInput = root.querySelector<HTMLElement>('[data-kpi="input"]')!;
  const kpiOutput = root.querySelector<HTMLElement>('[data-kpi="output"]')!;
  const kpiFee = root.querySelector<HTMLElement>('[data-kpi="fee"]')!;
  const kpiFeeNote = root.querySelector<HTMLElement>('[data-kpi="fee-note"]')!;

  let rows: UsageRow[] = [];
  let prices: Record<string, Price> = {};
  let limit = 30;
  let clearConfirming = false;
  const models = new Map<string, string>();
  const keys = ['input', 'cached', 'output', 'image'] as const;

  function setStatus(message: string, kind: '' | 'success' | 'error' = '') {
    status.textContent = message;
    status.className = `inline-feedback ${kind}`.trim();
    status.hidden = !message;
  }

  function setClearConfirm(active: boolean) {
    clearConfirming = active;
    clear.textContent = active ? '确认清空' : '清空记录';
    clearCancel.hidden = !active;
  }

  function showPriceChanges() {
    const price = prices[model.value];
    function mark(input: HTMLInputElement | HTMLSelectElement, modified: boolean) {
      root.querySelector(`label[for="${input.id}"]`)?.toggleAttribute('data-setting-modified', modified);
    }
    mark(currency, currency.value !== (price?.currency || 'CNY'));
    fields.forEach((field, index) => {
      const value = field.value ? field.valueAsNumber : undefined;
      mark(field, field.validity.badInput || value !== price?.[keys[index]!]);
    });
    root.querySelector('.usage-rate-details summary')?.toggleAttribute('data-setting-modified',
      !!root.querySelector('label[data-setting-modified]'));
  }
  currency.addEventListener('input', showPriceChanges);
  fields.forEach(field => field.addEventListener('input', showPriceChanges));

  function fill() {
    const price = prices[model.value];
    currency.value = price?.currency || 'CNY';
    fields.forEach((field, index) => {
      field.value = String(price?.[keys[index]!] ?? '');
    });
    showPriceChanges();
  }

  function updateKpis() {
    let totalInput = 0;
    let totalOutput = 0;
    let providerCount = 0;
    const feeByCurrency = new Map<string, number>();
    for (const row of rows) {
      totalInput += row.input || 0;
      totalOutput += row.output || 0;
      if (row.source === 'provider') providerCount += 1;
      const fee = charge(row);
      if (fee !== undefined && row.price?.currency) {
        feeByCurrency.set(row.price.currency, (feeByCurrency.get(row.price.currency) || 0) + fee);
      }
    }
    kpiCount.textContent = rows.length.toLocaleString('zh-CN');
    kpiProvider.textContent = rows.length
      ? `实报 ${providerCount} 次（${Math.round((providerCount / rows.length) * 100)}%）`
      : '暂无请求';
    kpiInput.textContent = formatTokens(totalInput);
    kpiOutput.textContent = formatTokens(totalOutput);
    if (feeByCurrency.size) {
      kpiFee.textContent = [...feeByCurrency].map(([cur, val]) => `${cur} ${val.toFixed(4)}`).join(' · ');
      kpiFeeNote.textContent = '按币种分开汇总';
    } else {
      kpiFee.textContent = '—';
      kpiFeeNote.textContent = rows.length ? '未配置有效单价' : '按完成时单价';
    }
  }

  function addRow(title: string, badges: string[], detail: string, percent?: number) {
    const row = document.createElement('div');
    row.className = 'usage-row-card';
    const top = document.createElement('div');
    top.className = 'usage-row-top';
    const label = document.createElement('strong');
    label.textContent = title;
    const badgeWrap = document.createElement('div');
    badgeWrap.className = 'usage-row-badges';
    for (const text of badges) {
      const chip = document.createElement('span');
      chip.className = 'usage-badge';
      chip.textContent = text;
      badgeWrap.append(chip);
    }
    top.append(label, badgeWrap);

    const meta = document.createElement('small');
    meta.className = 'usage-row-detail';
    meta.textContent = detail;
    row.append(top, meta);

    if (percent !== undefined) {
      const track = document.createElement('div');
      track.className = 'usage-bar';
      const fillBar = document.createElement('i');
      fillBar.style.width = `${Math.max(2, Math.min(100, Math.round(percent * 100)))}%`;
      track.append(fillBar);
      row.append(track);
    }
    list.append(row);
  }

  function render() {
    updateKpis();
    list.replaceChildren();
    clear.disabled = !rows.length;
    download.disabled = !rows.length;

    if (!rows.length) {
      more.hidden = true;
      setClearConfirm(false);
      list.innerHTML = emptyState({
        symbol: 'history',
        title: '暂无本机请求记录',
        hint: '发起对话、生图或辅助请求后，这里会按天与模型汇总 Token 用量。',
      });
      setStatus('');
      return;
    }

    const key = mode.value;
    if (key === 'requests') {
      for (const row of rows.slice(0, limit)) {
        const fee = charge(row);
        const statusText = row.status === 'completed' ? '完成' : row.status === 'failed' ? '失败' : '取消';
        const sourceText = row.source === 'provider' ? '实报' : row.source === 'estimated' ? '估算' : '未知';
        const time = new Date(row.at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' });
        const detail = [
          `入 ${(row.input ?? '—').toLocaleString('zh-CN')} / 出 ${(row.output ?? '—').toLocaleString('zh-CN')}`,
          fee !== undefined ? `${row.price!.currency} ${fee.toFixed(6)}` : '',
        ].filter(Boolean).join(' · ');
        addRow(`${time} · ${models.get(row.model) || row.model}`, [row.purpose, statusText, sourceText], detail);
      }
      more.hidden = rows.length <= limit;
    } else {
      const groups = [...groupUsage(rows, key as 'day' | 'turn' | 'model')];
      const max = Math.max(1, ...groups.map(([, g]) => g.input + g.output));
      for (const [name, g] of groups.slice(0, limit)) {
        const fees = [...g.fees].map(([cur, val]) => `${cur} ${val.toFixed(6)}`).join(' / ');
        const detail = [
          `入 ${g.input.toLocaleString('zh-CN')} / 出 ${g.output.toLocaleString('zh-CN')}`,
          g.estimates ? `估算 ${g.estimates}` : '',
          g.unknown ? `未知 ${g.unknown}` : '',
          fees,
        ].filter(Boolean).join(' · ');
        addRow(key === 'model' ? models.get(name) || name : name, [`${g.count} 次`], detail, key === 'day' ? (g.input + g.output) / max : undefined);
      }
      more.hidden = groups.length <= limit;
    }
    setStatus('');
  }

  async function load() {
    const [raw, config] = await awaitWithTimeout(Promise.all([chrome.storage.local.get([LEDGER, RATES]), getProviderConfig()]));
    rows = normalizeUsageRows(raw[LEDGER]);
    const stored = raw[RATES];
    prices = Object.fromEntries(stored && typeof stored === 'object' && !Array.isArray(stored)
      ? Object.entries(stored).flatMap(([id, value]) => { const price = normalizePrice(value); return price ? [[id, price]] : []; })
      : []);
    const selected = model.value;
    models.clear();
    for (const item of config?.models || []) models.set(item.id, item.name);
    model.replaceChildren(...[...models].map(([id, label]) => new Option(label, id)));
    if (models.has(selected)) model.value = selected;
    fill();
    render();
  }

  function report(error: Error) {
    setStatus(error.message, 'error');
  }

  model.onchange = fill;
  mode.onchange = () => { limit = 30; render(); };
  save.onclick = () => {
    const id = model.value;
    if (!id || [...fields].some(field => !field.validity.valid || field.valueAsNumber > 100000000)) {
      return report(new Error('请选择模型并核对非负单价。'));
    }
    const price: Price = { currency: currency.value };
    fields.forEach((field, index) => { if (field.value) price[keys[index]!] = field.valueAsNumber; });
    if (!normalizePrice(price)) return report(new Error('请至少填写一项有效的非负单价。'));
    void withPreferenceLock(RATES, async signal => {
      const values = ((await chrome.storage.local.get(RATES))[RATES] || {}) as Record<string, Price>;
      signal.throwIfAborted();
      await chrome.storage.local.set({ [RATES]: { ...values, [id]: price } });
      prices = { ...values, [id]: price };
      showPriceChanges();
      setStatus('单价已保存，仅对后续请求生效。', 'success');
    }).catch(report);
  };
  refresh.onclick = () => void load().catch(report);
  more.onclick = () => { limit += 30; render(); };
  clearCancel.onclick = () => setClearConfirm(false);
  clear.onclick = () => {
    if (!rows.length) return;
    if (!clearConfirming) { setClearConfirm(true); return; }
    void withPreferenceLock(LEDGER, () => chrome.storage.local.set({ [LEDGER]: [] }))
      .then(() => { setClearConfirm(false); return load(); })
      .catch(report);
  };
  download.onclick = () => {
    if (!rows.length) return;
    const link = document.createElement('a');
    link.download = 'UNK-AI-usage.json';
    link.href = URL.createObjectURL(new Blob([JSON.stringify(rows.map(row => ({ ...row, cost: charge(row) })))], { type: 'application/json' }));
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  };
  void load().catch(report);
}
