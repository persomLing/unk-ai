import type { ModelProfile, ModelRoute } from '../types/domain.ts';
import { icon } from '../sidepanel/icons.ts';
import { normalizeProfile, normalizeProviderConfig } from '../utils/profiles.ts';

function hostLabel(endpointUrl: string): string {
  try {
    return new URL(endpointUrl).host;
  } catch {
    return endpointUrl;
  }
}

export function bindProviderRoutes(
  add: (profile: ModelProfile) => void,
  dirty: () => void,
  remove?: (id: string) => void,
) {
  const root = document.querySelector<HTMLElement>('#providers-section')!;
  root.innerHTML = `<div class="section-heading">
      <span class="section-symbol">${icon('plug')}</span>
      <div>
        <h2 id="providers-title">其他模型服务 <span class="section-badge" data-save-mode>保存后生效</span></h2>
        <p>为单个模型绑定独立接口、密钥与远端模型 ID；所有模型均有独立服务时主服务地址可留空。</p>
      </div>
    </div>
    <fieldset class="routes-fieldset" style="border:0;padding:0;margin:0;min-width:0">
      <div class="routes-subblock">
        <div class="routes-subhead"><strong>已配置的独立服务</strong><span class="routes-count" data-route-count>0 项</span></div>
        <div class="route-list" data-route-list></div>
      </div>
      <div class="routes-subblock routes-form-card">
        <div class="routes-subhead"><strong>新增独立服务模型</strong><small>加入后会出现在模型库，保存设置后生效</small></div>
        <div class="field-row">
          <div class="field"><label for="route-name">服务简称</label><input id="route-name" maxlength="32" placeholder="例如 本地 Ollama" /></div>
          <div class="field"><label for="route-model">远端模型 ID</label><input id="route-model" maxlength="180" placeholder="服务商要求的模型名称" /></div>
        </div>
        <div class="field-row">
          <div class="field"><label for="route-url">服务地址 <span>API Base URL</span></label><input id="route-url" placeholder="https://…/v1" spellcheck="false" /></div>
          <div class="field"><label for="route-kind">模型类型</label><select id="route-kind"><option value="chat">对话模型</option><option value="image">生图模型</option></select></div>
        </div>
        <div class="field">
          <label for="route-key">独立 API Key <span>本地服务可留空</span></label>
          <div class="secret-field">
            <input id="route-key" type="password" autocomplete="off" spellcheck="false" placeholder="本机服务可留空" />
            <button class="icon-button" type="button" data-toggle-secret aria-label="显示独立 API Key" title="显示独立 API Key">${icon('eye')}</button>
          </div>
        </div>
        <div class="routes-form-actions">
          <output role="status"></output>
          <button type="button" class="button button-secondary" data-add-route>添加到模型库</button>
        </div>
      </div>
      <div class="routes-subblock">
        <div class="routes-subhead"><strong>辅助请求分流</strong><small>仅可选用上方已添加的独立对话服务；未指定时跟随当前对话模型</small></div>
        <div class="field-grid routes-aux-grid">
          <div class="field"><label for="route-purpose-compression">摘要整理</label><select id="route-purpose-compression" data-purpose="compression"></select></div>
          <div class="field"><label for="route-purpose-suggestions">建议问题</label><select id="route-purpose-suggestions" data-purpose="suggestions"></select></div>
          <div class="field"><label for="route-purpose-title">自动标题</label><select id="route-purpose-title" data-purpose="conversation-title"></select></div>
        </div>
      </div>
    </fieldset>`;

  const fields = root.querySelector<HTMLFieldSetElement>('fieldset.routes-fieldset')!;
  const [name, model, url, key] = root.querySelectorAll('input');
  const kind = root.querySelector<HTMLSelectElement>('#route-kind')!;
  const status = root.querySelector<HTMLOutputElement>('output')!;
  const controls = root.querySelectorAll<HTMLSelectElement>('[data-purpose]');
  const routeList = root.querySelector<HTMLElement>('[data-route-list]')!;
  const routeCount = root.querySelector<HTMLElement>('[data-route-count]')!;
  const toggleSecret = root.querySelector<HTMLButtonElement>('[data-toggle-secret]')!;
  const addButton = root.querySelector<HTMLButtonElement>('[data-add-route]')!;

  let routes: ModelRoute[] = [];
  let cachedModels: ModelProfile[] = [];
  let pendingDeleteId: string | null = null;

  toggleSecret.addEventListener('click', () => {
    const show = key!.type === 'password';
    key!.type = show ? 'text' : 'password';
    toggleSecret.innerHTML = icon(show ? 'eye-off' : 'eye');
    toggleSecret.setAttribute('aria-label', show ? '隐藏独立 API Key' : '显示独立 API Key');
    toggleSecret.title = show ? '隐藏独立 API Key' : '显示独立 API Key';
  });

  function renderRoutes() {
    routeCount.textContent = `${routes.length} 项`;
    routeList.replaceChildren();
    if (!routes.length) {
      const empty = document.createElement('p');
      empty.className = 'routes-empty-hint';
      empty.textContent = '尚未添加独立服务模型。如需为某个模型单独指定接口地址与密钥，可在下方新增。';
      routeList.append(empty);
      return;
    }
    for (const route of routes) {
      const profile = cachedModels.find(item => item.id === route.id);
      const card = document.createElement('div');
      card.className = 'route-card';
      const info = document.createElement('div');
      info.className = 'route-card-info';
      const titleRow = document.createElement('div');
      titleRow.className = 'route-card-title';
      const strong = document.createElement('strong');
      strong.textContent = profile?.name || route.remote;
      const badge = document.createElement('span');
      badge.className = `library-kind${profile?.kind === 'image' ? ' is-image' : ''}`;
      badge.textContent = profile?.kind === 'image' ? '生图' : '对话';
      titleRow.append(strong, badge);

      const meta = document.createElement('small');
      const purposeNames = (route.purposes || []).map(purpose =>
        purpose === 'compression' ? '摘要' : purpose === 'suggestions' ? '建议' : '标题',
      );
      const parts = [route.remote, hostLabel(route.endpointUrl), route.apiKey ? '已填密钥' : '无密钥'];
      if (purposeNames.length) parts.push(`辅助：${purposeNames.join('/')}`);
      meta.textContent = parts.join(' · ');
      info.append(titleRow, meta);

      const actions = document.createElement('div');
      actions.className = 'route-card-actions';
      if (pendingDeleteId === route.id) {
        const confirmBtn = document.createElement('button');
        confirmBtn.type = 'button';
        confirmBtn.className = 'inline-action is-danger is-compact';
        confirmBtn.textContent = '确认移除';
        confirmBtn.disabled = fields.disabled;
        confirmBtn.onclick = () => {
          pendingDeleteId = null;
          routes = routes.filter(item => item.id !== route.id);
          remove?.(route.id);
          status.textContent = '已移除独立服务，保存设置后生效。';
        };
        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'inline-action is-compact';
        cancelBtn.textContent = '取消';
        cancelBtn.onclick = () => { pendingDeleteId = null; renderRoutes(); };
        actions.append(cancelBtn, confirmBtn);
      } else {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'library-remove';
        delBtn.setAttribute('aria-label', `移除 ${profile?.name || route.remote}`);
        delBtn.title = '移除此独立服务';
        delBtn.disabled = fields.disabled;
        delBtn.innerHTML = icon('trash');
        delBtn.onclick = () => { pendingDeleteId = route.id; renderRoutes(); };
        actions.append(delBtn);
      }
      card.append(info, actions);
      routeList.append(card);
    }
  }

  function refresh(models: ModelProfile[]) {
    cachedModels = models.slice();
    routes = routes.filter(route => models.some(item => item.id === route.id));
    if (pendingDeleteId && !routes.some(route => route.id === pendingDeleteId)) {
      pendingDeleteId = null;
    }
    for (const select of controls) {
      const purpose = select.dataset.purpose!;
      select.replaceChildren(new Option('跟随对话模型', ''));
      for (const route of routes) {
        const profile = models.find(item => item.id === route.id && item.kind === 'chat');
        if (profile) select.add(new Option(profile.name, route.id, false, route.purposes?.includes(purpose)));
        else route.purposes = route.purposes?.filter(value => value !== purpose);
      }
    }
    renderRoutes();
  }

  controls.forEach(select => {
    select.onchange = () => {
      const purpose = select.dataset.purpose!;
      for (const route of routes) {
        route.purposes = (route.purposes || []).filter(value => value !== purpose);
        if (route.id === select.value) route.purposes.push(purpose);
      }
      renderRoutes();
      dirty();
    };
  });

  addButton.onclick = () => {
    if (fields.disabled) return;
    const id = 'unk-route:' + crypto.randomUUID();
    const route: ModelRoute = {
      version: 1,
      id,
      remote: model!.value.trim(),
      endpointUrl: url!.value.trim(),
      apiKey: key!.value.trim(),
    };
    const profile = normalizeProfile({
      id,
      kind: kind.value,
      name: name!.value.trim() + ' · ' + route.remote,
      endpointUrl: route.endpointUrl,
    });
    if (!profile || !name!.value.trim() || !normalizeProviderConfig({ models: [profile], routes: [route] })?.routes?.length) {
      status.className = 'inline-feedback error';
      status.textContent = '请输入服务简称、模型 ID 和有效的 HTTPS 地址（本机服务可用 HTTP）。';
      return;
    }
    routes.push(route);
    add(profile);
    name!.value = model!.value = url!.value = key!.value = '';
    key!.type = 'password';
    toggleSecret.innerHTML = icon('eye');
    status.className = 'inline-feedback success';
    status.textContent = `已加入 ${profile.name}，请点击底部「保存设置」。`;
  };

  return {
    refresh,
    reset(values: ModelRoute[] = []) {
      routes = structuredClone(values);
      pendingDeleteId = null;
    },
    managed(active: boolean) {
      fields.disabled = active;
      key!.value = '';
      renderRoutes();
    },
    values: () => structuredClone(routes),
  };
}
