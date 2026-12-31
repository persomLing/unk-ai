import { escapeHtml as esc } from '../../core/dom.ts';
import { syncSlidingIndicator } from '../../core/sliding-indicator.ts';
import { icon } from '../../icons.ts';
import type { AutomationFlow, AutomationHealRecord, AutomationSchedule, AutomationStep, AutomationRun } from '../../../types/domain.ts';
import type { FlowOptimizeResult } from '../../../utils/automation-ai.ts';
import { BOOK, readBook, stepsFromArrival } from '../../../utils/automation.ts';
import { checkedSignIn, sameSignIn, signInCandidate } from '../../../utils/automation-signin.ts';
import { awaitWithTimeout } from '../../../utils/abortable.ts';
import { createRecorder } from './recorder.ts';
import './automation.css';

const states = { running: '运行中', done: '已完成', stopped: '已停止', failed: '需处理', uncertain: '待核对' };
const when = (time: number) => new Date(time).toLocaleString('zh-CN', { month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit' });
const actions = { open:'打开', arrive:'等待跳转', search:'填写搜索框', click:'点击', select:'选择', read:'摘录正文', handoff:'需手动' };
function safeHost(url: string): string {
  try { return new URL(url).hostname || url; }
  catch { return url; }
}
function frequency(s: AutomationSchedule) {
  if (s.kind === 'interval') return '每 ' + s.minutes + ' 分钟';
  if (s.kind === 'once') return '单次 · ' + when(s.at);
  if (s.kind === 'manual') return '手动运行';
  return (s.kind === 'daily' ? '每天 ' : '周一至周五 ') + s.time;
}
function button(op: string, label: string, glyph = '', style = '', id = '') {
  return `<button type="button" class="auto-btn ${style}" data-op="${op}" data-id="${esc(id)}">${glyph ? icon(glyph) : ''}${label}</button>`;
}
function healLabel(heal: AutomationHealRecord): string {
  if (heal.kind === 'remap') {
    const change = heal.fromName && heal.toName && heal.fromName !== heal.toName
      ? `「${heal.fromName}」→「${heal.toName}」`
      : heal.toName || '新控件';
    return `第 ${heal.step} 步 · AI 改派控件 ${change}${heal.applied ? '（已自动更新步骤）' : ''}`;
  }
  if (heal.kind === 'dismiss_blocker') {
    return `第 ${heal.step} 步 · AI 先关闭遮挡「${heal.toName || '弹窗'}」`;
  }
  if (heal.kind === 'already_done') {
    return `第 ${heal.step} 步 · AI 识别已完成${heal.toName ? `（页面显示「${heal.toName}」）` : ''}`;
  }
  return `第 ${heal.step} 步 · AI 跳过可选步骤${heal.fromName ? `「${heal.fromName}」` : ''}`;
}
function timeline(steps: AutomationStep[], editing: boolean, relogin = false, reachedStep = 0, runStatus?: AutomationRun['status']) {
  return steps.map((step, i) => {
    const open = step.kind === 'open' || step.kind === 'arrive';
    const value = step.kind === 'read' ? step.keyword : 'value' in step ? step.value : '';
    const name = 'control' in step ? step.control.name || step.control.domId : step.kind === 'handoff' ?
      (relogin && step.reason === '登录授权' ? '使用 GitHub 继续' : step.reason) : '';
    const placeholder = step.kind === 'read' ? '可填关键词，未找到则停止' : '请输入非敏感搜索词';
    const field = editing && ['search','read','select'].includes(step.kind);
    const stepNo = i + 1;
    const stepClass = reachedStep > 0
      ? (stepNo < reachedStep || (stepNo === reachedStep && runStatus === 'done')
        ? ' class="is-step-done"'
        : stepNo === reachedStep
          ? ` class="is-step-${runStatus === 'failed' || runStatus === 'uncertain' ? 'failed' : 'active'}"`
          : ' class="is-step-pending"')
      : '';
    return `<li${stepClass}><span>${stepNo}</span><div><small>页 ${step.page}</small> ${step.kind === 'handoff' && relogin ? '点击' : actions[step.kind]} ${esc(name)}${step.optional ? ' <em class="auto-badge">可选</em>' : ''}
      ${step.intent ? `<div class="auto-intent">${esc(step.intent)}</div>` : ''}
      ${open ? `<div class="auto-url">${esc(step.url)}</div>` : ''}
      ${field ? `<input data-index="${i}" aria-label="第 ${stepNo} 步参数" maxlength="${step.kind === 'read' ? 100 : 160}" value="${esc(value)}" placeholder="${placeholder}">` : esc(value)}</div>
      ${editing && step.kind !== 'arrive' ? button('remove','移除','','quiet',String(i)) : ''}
      ${editing && step.kind === 'arrive' ? button('start-here','从此开始','','accent',String(i)) : ''}</li>`;
  }).join('');
}
function historyCard(run: AutomationRun) {
  const tags = [
    run.heals?.length ? `AI 纠错 ${run.heals.length}` : '',
    run.excerpts.length ? `摘录 ${run.excerpts.length}` : '',
  ].filter(Boolean);
  return `<article class="auto-run-card">
    <button type="button" class="auto-run-open" data-op="view-run" data-id="${esc(run.id)}">
      <div class="auto-row"><strong>${esc(run.name)}</strong><small class="auto-status is-${run.status}">${states[run.status]}</small></div>
      <p class="auto-run-meta">${when(run.start)} · ${run.scheduled ? '定时' : '手动'} · 第 ${run.step} 步${tags.length ? ' · ' + tags.join(' · ') : ''}</p>
      ${run.message ? `<p class="auto-run-summary">${esc(run.message)}</p>` : ''}
    </button>
    <div class="auto-row auto-card-actions">${run.status === 'running'
      ? button('stop','停止','stop','',run.id) + button('view-run','查看详情','','quiet',run.id)
      : button('view-run','查看详情','','quiet',run.id) + button('delete-run','删除','trash','danger',run.id)}</div>
  </article>`;
}

export async function openAutomation() {
  if (document.querySelector('#automation')) return;
  const dialog = document.createElement('dialog');
  dialog.id = 'automation';
  dialog.className = 'unk-modal';
  dialog.setAttribute('aria-label','自动化');
  dialog.innerHTML = `<header class="unk-modal-header"><h2>${icon('network')} 自动化</h2>
    <button class="icon-button unk-modal-close" data-op="close" aria-label="关闭">${icon('close')}</button></header>
    <div class="auto-top"></div><div class="auto-content"></div><div role="status"></div><footer></footer>`;
  document.body.append(dialog);
  const get = <T extends HTMLElement = HTMLElement>(selector: string) => dialog.querySelector<T>(selector)!;
  const notice = (message = '') => { get('[role=status]').textContent = message; };
  const top = get('.auto-top'), content = get('.auto-content'), footer = get('footer');
  let tab = 'flows', busy = false;
  let book = readBook(undefined);
  let draft: AutomationFlow | undefined;
  let viewingRunId: string | null = null;
  let recorder: ReturnType<typeof createRecorder> | undefined;
  const wait = <T>(p: Promise<T>, timeoutMs = 10000) => awaitWithTimeout(p, { timeoutMs });
  const lifetime = new AbortController();
  function ask(message: string, signal = lifetime.signal, title = '允许学习这个站点？', action = '允许并开始', style = 'primary'): Promise<boolean> {
    const box = document.createElement('dialog');
    box.className = 'auto-consent';
    box.setAttribute('role', 'alertdialog');
    box.setAttribute('aria-label', title);
    box.innerHTML = `<strong>${esc(title)}</strong><p>${esc(message)}</p>
      <div class="auto-row auto-consent-actions">${button('deny','取消')}${button('allow',action,'',style)}</div>`;
    dialog.append(box);
    return new Promise(resolve => {
      const finish = (allow: boolean) => {
        clearTimeout(timer);
        signal.removeEventListener('abort',cancel);
        box.remove();
        resolve(allow);
      };
      const cancel = () => finish(false);
      const timer = setTimeout(cancel, 90000);
      box.onclick = event => {
        event.stopPropagation();
        const op = (event.target as Element).closest<HTMLButtonElement>('[data-op]')?.dataset.op;
        if (op) finish(op === 'allow');
      };
      box.oncancel = event => { event.preventDefault(); event.stopPropagation(); cancel(); };
      signal.addEventListener('abort',cancel,{once:true});
      box.showModal();
    });
  }
  async function command<T = unknown>(op: string, id = '', flow?: AutomationFlow, confirmSignIn = false): Promise<T | undefined> {
    const result = await wait(chrome.runtime.sendMessage({ type:'UNK_AUTOMATION', op, id, flow, confirmSignIn,
      revision: flow?.revision ?? book.flows.find(f => f.id === id)?.revision }), op === 'optimize' ? 18000 : 10000);
    if (!result?.ok) throw new Error(result?.error || '后台未确认操作，请重新查看。');
    return result.result as T | undefined;
  }
  function home({ preserveScroll = false, animateTab = false } = {}) {
    const tabs = [['flows','操作流程'],['scheduled','定时任务'],['history','运行记录']];
    let nav = top.querySelector<HTMLElement>('nav.unk-segmented[data-auto-tabs]');
    if (!nav) {
      top.innerHTML = `<nav class="unk-segmented" data-auto-tabs>${tabs.map(([key,label]) =>
        `<button type="button" data-op="${key}" aria-pressed="${tab === key}">${label}</button>`).join('')}</nav>`;
      nav = top.querySelector<HTMLElement>('nav.unk-segmented[data-auto-tabs]');
    } else {
      for (const btn of nav.querySelectorAll<HTMLButtonElement>('button[data-op]')) {
        btn.setAttribute('aria-pressed', String(btn.dataset.op === tab));
      }
    }
    if (nav) {
      const activeBtn = nav.querySelector<HTMLButtonElement>(`button[data-op="${tab}"]`);
      if (activeBtn && !syncSlidingIndicator(nav, activeBtn, { animate: animateTab })) {
        requestAnimationFrame(() => {
          if (nav?.isConnected && activeBtn.isConnected) {
            syncSlidingIndicator(nav, activeBtn, { animate: animateTab });
          }
        });
      }
    }
    const prevScrollTop = preserveScroll ? content.scrollTop : 0;
    const deletableRuns = book.runs.some(run => run.status !== 'running');
    footer.innerHTML = tab === 'history'
      ? `<p class="auto-footer-note">本机保留最近 20 次运行记录和正文摘录。</p>${deletableRuns ? button('clear-runs','清空记录','trash','quiet') : ''}`
      : button('new','教我操作','plus','primary');
    if (tab === 'history') {
      content.innerHTML = book.runs.map(historyCard).join('') || '<p>运行流程后，在这里查看结果和正文摘录。</p>';
      content.scrollTop = prevScrollTop;
      return;
    }
    const flows = book.flows.filter(f => tab === 'flows' || f.schedule.kind !== 'manual');
    content.innerHTML = flows.map(flow => {
      const run = book.runs.find(r => r.flowId === flow.id && !(flow.signIn && r.step === 0 && r.message.includes('登录')));
      const needsSetup = !flow.signIn && Boolean(signInCandidate(flow.steps));
      const running = run?.status === 'running';
      const status = flow.next ? '下次 ' + when(flow.next) : flow.schedule.kind !== 'manual' ? '未启用' : flow.verified ? '可设置定时' : '待试跑';
      return `<article><div class="auto-row"><strong>${esc(flow.name)}</strong><small>${status}</small></div>
        <p>${flow.steps.filter(s => s.kind === 'open').length} 页 · ${flow.steps.length} 步 · ${esc(frequency(flow.schedule))}${flow.aiHeal !== false ? ' · AI 自愈' : ''}${flow.signIn ? ' · GitHub 重新登录' : ''}</p>
        ${flow.lastAiUpdate ? `<div class="auto-ai-note"><span>AI 已自动适配：${esc(flow.lastAiUpdate.summary)}</span>${button('revert-ai','撤销优化','','quiet',flow.id)}</div>` : ''}
        ${needsSetup ? '<p>此流程包含退出和登录。可在编辑中允许复用 GitHub 登录状态。</p>' :
          run ? `<p>${states[run.status]}${run.step > 0 && run.status !== 'done' ? ' · 第 ' + run.step + ' 步' : ''}${running ? (run.scheduled ? '' : ' · 可切到任务页观看') : ' · ' + esc(run.message)}</p>` : ''}
        <div class="auto-row auto-card-actions">${running ? button('stop','停止','stop','',run.id) : (needsSetup ? button('edit','编辑登录方式','edit','accent',flow.id) :
          button('run',flow.verified ? '运行' : '试跑','play','accent',flow.id) +
          button('edit',flow.verified ? '编辑与定时' : '编辑','edit','',flow.id) +
          (flow.next ? button('pause','暂停','pause','quiet',flow.id) : '')) +
          button('delete-flow','删除','trash','danger',flow.id)}</div></article>`;
    }).join('') || (tab === 'flows' ? `<section>${icon('network')}<h3>示范一次，按时重复</h3>
      <p>打开网页，示范点击或选择。切换标签页后加入下一页，还可以摘录正文。</p>
      <p>流程和结果只保存在本机。试跑成功后即可设置定时。</p></section>` :
      '<p>在「操作流程」中成功试跑后，点「编辑与定时」设置时间。</p>');
    content.scrollTop = prevScrollTop;
  }
  function record(message: string) {
    if (!draft || !recorder) return;
    notice(message);
    top.innerHTML = `<strong class="auto-recording-title"><span class="auto-recording-dot" aria-hidden="true"></span>正在学习 · ${draft.steps.length} 步</strong><p>只跟踪已加入的网页。新标签或跨站请再加入。搜索词稍后补填，不记录键盘输入。</p>
      <div class="auto-row">${button('join','加入当前页','plus')}${button('read','摘录正文','article')}</div>`;
    content.innerHTML = `<ol>${timeline(draft.steps,false)}</ol>`;
    content.scrollTop = content.scrollHeight;
    footer.innerHTML = button('back','取消') + button('finish','结束学习','check','primary');
  }
  function editor(flow: AutomationFlow) {
    const plan = signInCandidate(flow.steps);
    if (!plan) delete flow.signIn;
    const schedule = flow.verified ? flow.schedule : { kind:'manual' } as const;
    const options = [['manual','仅手动'],['daily','每天'],['weekdays','周一至周五'],['interval','每隔一段时间'],['once','指定时间']];
    top.innerHTML = `<label>流程名称<input id="auto-name" maxlength="60" value="${esc(flow.name)}"></label>`;
    content.innerHTML = `${plan ? `<div class="auto-login">
      <label class="auto-opt"><input type="checkbox" id="auto-github" ${flow.signIn ? 'checked' : ''}>使用 GitHub 重新登录</label>
      <p>${esc(plan.origin)} · ${esc(plan.account.name)}</p>
      <p>退出本站后点击「使用 GitHub 继续」。需要密码、验证码或新授权时停止。退出会影响当前浏览器中的其他标签页。</p>
      <label id="auto-return-label" ${flow.signIn ? '' : 'hidden'}>登录后应返回的网址
      <input id="auto-return" type="url" value="${esc(flow.signIn?.returnUrl || plan.defaultReturn)}" ${plan.recordedReturn ? 'readonly' : ''}></label>
      </div>` : ''}
      <div class="auto-ai-box">
      <label class="auto-opt"><input type="checkbox" id="auto-ai-heal" ${flow.aiHeal !== false ? 'checked' : ''}>页面变化时自动用 AI 纠错并更新步骤</label>
      <p>平时 0 延迟按录制步骤执行；仅在控件变化或被弹窗遮挡时调用已配置模型纠错，跑通后自动优化并支持一键撤销。</p>
      </div>
      <label>执行计划<select id="auto-schedule" ${flow.verified ? '' : 'disabled'}>${options.map(([key,label]) =>
      `<option value="${key}" ${key === schedule.kind ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
      <div id="auto-time"></div><p id="auto-schedule-note">${flow.verified ? '使用本地时间。浏览器重新启动后，错过的任务只补跑一次。修改步骤后需重新试跑。' : '保存并试跑成功后可设置定时。试跑会真实执行这些步骤。'}</p>
      ${!plan && flow.steps.some(s=>s.kind === 'handoff') ? '<p>此流程需手动登录。可在登录后的目标页点「从此开始」。</p>' : ''}
      <div class="auto-row auto-steps-head"><strong>操作步骤 · ${flow.steps.length}</strong>${button('optimize','AI 优化步骤','sparkles','accent')}</div><ol id="auto-steps">${timeline(flow.steps,true,Boolean(flow.signIn))}</ol>
      <p>仅保存非敏感网址与参数。运行时会在当前窗口新开标签页，成功后自动关闭。每次摘录最多保存 600 字。</p>
      ${flow.id ? button('delete','删除流程和记录','trash','danger') : ''}`;
    const timing = () => {
      const kind = get<HTMLSelectElement>('#auto-schedule').value;
      const time = 'time' in schedule ? schedule.time : '09:00';
      const date = new Date(schedule.kind === 'once' ? schedule.at : Date.now() + 3600000);
      const local = new Date(+date - date.getTimezoneOffset()*60000).toISOString().slice(0,16);
      get('#auto-time').innerHTML = kind === 'manual' ? '' : kind === 'interval' ?
        `<label>间隔分钟数<input id="auto-at" type="number" min="5" max="1440" value="${schedule.kind === 'interval' ? schedule.minutes : 30}"></label>` :
        `<label>执行时间<input id="auto-at" type="${kind === 'once' ? 'datetime-local' : 'time'}" value="${kind === 'once' ? local : esc(time)}"></label>`;
    };
    get('#auto-schedule').onchange = timing;
    if (plan) get('#auto-github').onchange = () => {
      sync();
      const checked = get<HTMLInputElement>('#auto-github').checked;
      get('#auto-return-label').hidden = !checked;
      const scheduleSelect = get<HTMLSelectElement>('#auto-schedule');
      scheduleSelect.disabled = !flow.verified;
      if (!flow.verified) scheduleSelect.value = 'manual';
      get('#auto-schedule-note').textContent = flow.verified
        ? '使用本地时间。浏览器重新启动后，错过的任务只补跑一次。修改步骤后需重新试跑。'
        : '保存并试跑成功后可设置定时。试跑会真实执行这些步骤。';
      get('#auto-steps').innerHTML = timeline(flow.steps, true, checked);
      timing();
    };
    timing();
    footer.innerHTML = button('back','返回') + button('save','保存流程','check','primary');
  }
  function sync() {
    if (!draft) return;
    draft.name = get<HTMLInputElement>('#auto-name').value;
    const plan = signInCandidate(draft.steps);
    if (plan && get<HTMLInputElement>('#auto-github').checked) {
      draft.signIn = { version:1, provider:'github', account:plan.account.name, loginUrl:plan.loginUrl,
        returnUrl:get<HTMLInputElement>('#auto-return').value.trim() };
    } else delete draft.signIn;
    const aiHealEl = dialog.querySelector<HTMLInputElement>('#auto-ai-heal');
    if (aiHealEl && !aiHealEl.checked) draft.aiHeal = false;
    else delete draft.aiHeal;
    const kind = get<HTMLSelectElement>('#auto-schedule').value;
    const value = get<HTMLInputElement>('#auto-at')?.value || '';
    draft.schedule = kind === 'once' ? { kind, at: Date.parse(value) } : kind === 'interval' ? { kind, minutes: Number(value) }
      : kind === 'daily' || kind === 'weekdays' ? { kind, time:value } : { kind:'manual' };
    content.querySelectorAll<HTMLInputElement>('[data-index]').forEach(input => {
      const step = draft!.steps[Number(input.dataset.index)]!;
      if (step.kind === 'read') step.keyword = input.value.trim();
      else if ('value' in step) step.value = input.value.trim();
    });
    const saved = book.flows.find(f => f.id === draft!.id);
    if (!sameSignIn(draft.signIn,saved?.signIn) || JSON.stringify(draft.steps) !== JSON.stringify(saved?.steps)) {
      draft.verified = false;
      draft.schedule = { kind:'manual' };
    }
  }
  function runDetail(run: AutomationRun, { preserveScroll = false } = {}) {
    const prevScrollTop = preserveScroll ? content.scrollTop : 0;
    const flow = book.flows.find(f => f.id === run.flowId);
    top.innerHTML = `<div class="auto-detail-head">
      <div class="auto-row"><strong>${esc(run.name)}</strong><small class="auto-status is-${run.status}">${states[run.status]}</small></div>
      <p>${when(run.start)} · ${run.scheduled ? '定时执行' : '手动运行'} · 到达第 ${run.step} 步</p>
    </div>`;
    content.innerHTML = `<div class="auto-detail-card">
      <div class="auto-detail-label">执行结果</div>
      <p class="auto-detail-message">${esc(run.message || (run.status === 'running' ? '正在执行步骤，可切到任务页观看。' : '无附加说明。'))}</p>
    </div>
    ${run.heals?.length ? `<div class="auto-detail-section">
      <strong>AI 自愈记录 · ${run.heals.length}</strong>
      <ul class="auto-heals">${run.heals.map(item =>
        `<li>${esc(healLabel(item))}${item.reason ? ` · ${esc(item.reason)}` : ''}</li>`).join('')}</ul>
    </div>` : ''}
    ${run.excerpts.length ? `<div class="auto-detail-section">
      <strong>正文摘录 · ${run.excerpts.length}</strong>
      ${run.excerpts.map(item => `<div class="auto-excerpt-card">
        <div class="auto-row"><small>页 ${item.page} · ${esc(safeHost(item.url))}</small><small>${item.truncated ? '正文节选' : '完整摘录'}</small></div>
        <div class="auto-url">${esc(item.url)}</div>
        <div class="auto-excerpt-text">${esc(item.text)}</div>
      </div>`).join('')}
    </div>` : ''}
    ${flow ? `<div class="auto-detail-section">
      <strong>对应流程步骤 · ${flow.steps.length}</strong>
      <ol>${timeline(flow.steps, false, Boolean(flow.signIn), run.step, run.status)}</ol>
    </div>` : '<p>原流程已被删除，仅保留本次运行记录。</p>'}`;
    content.scrollTop = prevScrollTop;
    footer.innerHTML = button('back-history','返回')
      + (run.status === 'running'
        ? button('stop','停止','stop','danger',run.id)
        : (flow ? button('run-from-detail','重新运行','play','accent',flow.id) + button('edit','编辑流程','edit','',flow.id) : '')
          + button('delete-run','删除记录','trash','danger',run.id));
  }
  function leave() { recorder?.dispose(); recorder = undefined; draft = undefined; viewingRunId = null; }
  async function refresh(options?: { preserveScroll?: boolean; animateTab?: boolean }) {
    book = readBook((await wait(chrome.storage.local.get(BOOK)))[BOOK]);
    if (!dialog.open || draft) return;
    if (viewingRunId) {
      const target = book.runs.find(r => r.id === viewingRunId);
      if (target) { runDetail(target, { preserveScroll: options?.preserveScroll }); return; }
      viewingRunId = null;
      tab = 'history';
    }
    home(options);
  }
  async function handle(op: string, id: string) {
    notice();
    if (op === 'close') {
      if (!draft || await ask('未保存的步骤和修改将丢失。',undefined,'关闭自动化？','放弃并关闭')) dialog.close();
      return;
    }
    if (op === 'new') {
      draft = { id:'', name:'我的流程', revision:0, steps:[], verified:false, next:0, schedule:{kind:'manual'} };
      recorder = createRecorder(draft.steps,record,ask);
      record('');
      await recorder.add();
      return;
    }
    if (op === 'join' || op === 'read') { await recorder?.add(op === 'read'); return; }
    if (op === 'finish' && draft) {
      if (!draft.steps.length) throw new Error('请先加入一个页面。');
      recorder?.dispose(); recorder = undefined;
      editor(draft); content.scrollTop = 0; return;
    }
    if (op === 'view-run') {
      const target = book.runs.find(r => r.id === id);
      if (!target) throw new Error('运行记录不存在或已删除。');
      viewingRunId = target.id;
      runDetail(target);
      return;
    }
    if (op === 'back-history') {
      viewingRunId = null;
      tab = 'history';
      home();
      return;
    }
    if (op === 'edit') {
      const target = book.flows.find(f => f.id === id);
      if (!target) throw new Error('流程不存在或已删除。');
      viewingRunId = null;
      draft = structuredClone(target);
      editor(draft); content.scrollTop = 0; return;
    }
    if (op === 'start-here' && draft) {
      if (!await ask('将移除前面的步骤，并直接打开这个网址。其他页面若仍有后续步骤，请重新核对。', undefined, '从此页开始？','从此开始')) return;
      sync();
      draft.steps = stepsFromArrival(draft.steps,Number(id));
      draft.verified = false; draft.schedule = {kind:'manual'};
      editor(draft); content.scrollTop=0; return;
    }
    if (op === 'optimize' && draft) {
      sync();
      notice('正在用模型整理步骤并补充意图…');
      const result = await command<FlowOptimizeResult>('optimize', '', draft);
      if (result) {
        draft.name = result.name;
        draft.steps = result.steps;
        if (result.changed) { draft.verified = false; draft.schedule = { kind: 'manual' }; }
        editor(draft);
        notice(result.summary);
      }
      return;
    }
    if (op === 'remove' && draft) {
      sync();
      const index = Number(id), step = draft.steps[index]!;
      if (step.kind === 'open') draft.steps = draft.steps.filter(s => s.page !== step.page);
      else {
        const next = draft.steps.findIndex((item,i)=>i>index && item.page===step.page);
        if (draft.steps[next]?.kind === 'arrive') draft.steps.splice(next,1);
        draft.steps.splice(index,1);
      }
      draft.verified = false; draft.schedule = { kind:'manual' };
      editor(draft); return;
    }
    if (op === 'save' && draft) {
      sync();
      const plan = checkedSignIn(draft.steps,draft.signIn);
      const saved = book.flows.find(f => f.id === draft!.id);
      const confirmSignIn = Boolean(plan && (!sameSignIn(saved?.signIn,draft.signIn) || JSON.stringify(saved?.steps)!==JSON.stringify(draft.steps)));
      if (plan && confirmSignIn && !await ask(`允许此流程在试跑和定时执行时退出 ${plan.origin} 的 ${plan.account.name}，并在本站点击「使用 GitHub 继续」？会核对返回地址 ${plan.returnUrl} 和原账号。若需重新验证，你可能会保持退出状态。`,
        undefined,'允许此流程重新登录？','允许并保存')) return;
      await command('save', draft.id, draft, confirmSignIn);
      tab = 'flows';
    } else if (op === 'delete' && draft) {
      if (!await ask(draft.name + ' 和本机运行记录将一并删除。',undefined,'删除流程？','删除','danger')) return;
      await command('delete', draft.id, draft);
    } else if (op === 'delete-flow') {
      const target = book.flows.find(f => f.id === id);
      if (!target) throw new Error('流程不存在或已删除。');
      if (!await ask(target.name + ' 和本机运行记录将一并删除。',undefined,'删除流程？','删除','danger')) return;
      await command('delete', target.id);
    } else if (op === 'delete-run') {
      const target = book.runs.find(r => r.id === id);
      if (!target) throw new Error('运行记录不存在或已删除。');
      await command('delete-run', target.id);
      if (viewingRunId === target.id) viewingRunId = null;
      tab = 'history';
      notice('已删除运行记录。');
    } else if (op === 'clear-runs') {
      if (!await ask('将删除全部已结束的运行记录和正文摘录，正在运行的任务不受影响。', undefined, '清空运行记录？', '清空', 'danger')) return;
      await command('clear-runs');
      viewingRunId = null;
      tab = 'history';
      notice('已清空运行记录。');
    } else if (op === 'run-from-detail') {
      await command('run', id);
      viewingRunId = null;
      tab = 'history';
      await refresh();
      return;
    } else if (op === 'revert-ai') {
      await command('revert-ai', id);
      notice('已撤销上次 AI 步骤优化。');
    } else if (['run','stop','pause'].includes(op)) {
      await command(op, id);
      if (op === 'stop' && viewingRunId === id) {
        await refresh({ preserveScroll: true });
        return;
      }
    } else if (op !== 'back') {
      viewingRunId = null;
      tab = op;
      home({ animateTab: true });
      await refresh({ preserveScroll: true });
      return;
    }
    leave();
    await refresh({ preserveScroll: op !== 'back' });
  }
  dialog.onclick = event => {
    const btn = (event.target as Element).closest<HTMLButtonElement>('[data-op]');
    if (!btn || busy) return;
    const isInstantView = ['flows', 'scheduled', 'history', 'view-run', 'back-history'].includes(btn.dataset.op || '');
    busy = true;
    if (!isInstantView) {
      dialog.classList.add('is-busy');
      btn.disabled = true;
      btn.setAttribute('aria-busy', 'true');
    }
    void handle(btn.dataset.op!, btn.dataset.id || '')
      .catch(e => notice(e.message))
      .finally(() => {
        busy = false;
        dialog.classList.remove('is-busy');
        if (btn.isConnected) {
          btn.disabled = false;
          btn.removeAttribute('aria-busy');
        }
      });
  };
  const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (changes[BOOK] && area === 'local' && !draft) void refresh({ preserveScroll: true }).catch(e => notice(e.message));
  };
  chrome.storage.onChanged.addListener(changed);
  dialog.oncancel = e => { e.preventDefault(); get('button[data-op="close"]').click(); };
  const dispose = () => {
    lifetime.abort(); leave(); chrome.storage.onChanged.removeListener(changed);
    window.removeEventListener('pagehide',dispose);
    dialog.remove();
  };
  dialog.onclose = dispose;
  window.addEventListener('pagehide',dispose);
  dialog.showModal();
  await refresh().catch(e => notice(e.message));
}
