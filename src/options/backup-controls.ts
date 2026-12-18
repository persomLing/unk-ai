import { awaitWithTimeout } from '../utils/abortable.ts';
import { withPreferenceLock } from '../utils/preference-lock.ts';
import { CONVERSATION_ORGANIZATION_KEY } from '../utils/conversation-organization.ts';
import { describePreferences, names, packPreferences, preferences, restoreSection, restoreOrganizationPreferences, sections, sizeLimit, unpackPreferences } from './preferences-backup.ts';

export function bindBackupControls() {
  const root = document.querySelector<HTMLFieldSetElement>('#preferences-backup')!;
  // These controls have their own immediate save path inside the model settings form.
  root.addEventListener('input', event => event.stopPropagation());
  const file = root.querySelector('input')!;
  const status = root.querySelector<HTMLOutputElement>('output')!;
  const preview = root.querySelector<HTMLElement>('[data-preview]')!;
  const storage = chrome.storage.local;

  function setStatus(message: string, kind: '' | 'success' | 'error' = '') {
    status.textContent = message;
    status.className = `inline-feedback ${kind}`.trim();
    status.hidden = !message;
  }

  async function run(action: () => Promise<void>) {
    if (root.disabled) return;
    root.disabled = true;
    setStatus('处理中…');
    try { await action(); }
    catch (error) { setStatus(error instanceof SyntaxError ? '文件不是有效的 JSON。' : (error as Error).message, 'error'); }
    finally { root.disabled = false; }
  }

  root.querySelector('[data-export]')!.addEventListener('click', () => void run(async () => {
    const includeSkills=root.querySelector<HTMLInputElement>('[data-export-skills]')!.checked;
    const keys=sections.filter(key=>includeSkills||key!=='importedSkills');
    const packed = await packPreferences(await awaitWithTimeout(storage.get(keys)),includeSkills);
    const link = document.createElement('a');
    link.download = 'UNK-AI-偏好-' + new Date().toISOString().slice(0, 10) + '.json';
    link.href = URL.createObjectURL(new Blob([packed], { type: 'application/json' }));
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    setStatus('已请求下载偏好文件。', 'success');
  }));

  root.querySelector('[data-import]')!.addEventListener('click', () => file.click());
  file.onchange = () => void run(async () => {
    preview.replaceChildren();
    const selected = file.files?.[0];
    file.value = '';
    if (!selected || selected.size > sizeLimit) throw new Error('请选择不超过 16 MB 的偏好备份。');
    const next = await unpackPreferences(await awaitWithTimeout(selected.text()));
    const keys=sections.filter(key=>key!=='importedSkills'||!!next.importedSkills);
    const before = preferences(await awaitWithTimeout(storage.get(keys)),!!next.importedSkills);

    const listWrap = document.createElement('div');
    listWrap.className = 'backup-preview-list';

    const apply = document.createElement('button');
    apply.type = 'button';
    apply.className = 'button button-primary';
    apply.textContent = '覆盖所选设置';
    apply.disabled = true;

    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'button button-secondary';
    cancel.textContent = '取消预览';
    cancel.onclick = () => {
      preview.replaceChildren();
      setStatus('');
    };

    const rows = keys.map(key => {
      const same = JSON.stringify(before[key]) === JSON.stringify(next[key]);
      const card = document.createElement('div');
      card.className = `backup-preview-row${same ? ' is-same' : ''}`;

      const label = document.createElement('label');
      label.className = 'backup-preview-check';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.disabled = same;
      box.onchange = () => { apply.disabled = !rows.some(row => row.box.checked); };
      const nameSpan = document.createElement('strong');
      nameSpan.textContent = names[key];
      const badge = document.createElement('span');
      badge.className = `backup-diff-badge${same ? '' : ' is-changed'}`;
      badge.textContent = same ? '相同' : '有变化';
      label.append(box, nameSpan, badge);

      const info = document.createElement('p');
      info.className = 'backup-preview-summary';
      info.textContent = `${describePreferences(before, key)} → ${describePreferences(next, key)}`;
      card.append(label, info);

      if (!same) {
        const details = document.createElement('details');
        details.className = 'backup-raw-details';
        const summary = document.createElement('summary');
        summary.textContent = '查看本地与备份内容';
        details.append(summary);
        for (const [side, data] of [['本地', before], ['备份', next]] as const) {
          const pre = document.createElement('pre');
          pre.textContent = `${side}\n${JSON.stringify(data[key], null, 2)}`;
          details.append(pre);
        }
        card.append(details);
      }
      listWrap.append(card);
      return { key, box, card, badge, info } as const;
    });

    const footer = document.createElement('div');
    footer.className = 'backup-preview-actions';
    footer.append(cancel, apply);
    preview.append(listWrap, footer);
    setStatus('左侧为本地，右侧为备份。勾选后将整项替换，数量相同也可能有内容变化。');

    apply.onclick = () => void run(async () => {
      const done: string[] = [];
      for (const { key, box, card, badge } of rows) {
        if (!box.checked || box.disabled) continue;
        try {
          if (key === CONVERSATION_ORGANIZATION_KEY) {
            await restoreOrganizationPreferences(before, next, storage);
          } else {
            await withPreferenceLock(key==='importedSkills'?'unk-ai-imported-skills':key,
              signal => restoreSection(key, before, next, storage, signal));
          }
          box.checked = false;
          box.disabled = true;
          card.classList.add('is-restored');
          badge.className = 'backup-diff-badge is-restored';
          badge.textContent = '✓ 已恢复';
          done.push(names[key]);
        } catch (error) {
          setStatus(`本次已恢复 ${done.join('、') || '0 项'}。请核对 ${names[key]} 后重试：${(error as Error).message}`, 'error');
          return;
        }
      }
      apply.disabled = true;
      setStatus(`已恢复 ${done.join('、')}。`, 'success');
    });
  });
}
