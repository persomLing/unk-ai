import type { Conversation, Message, Attachment } from '../types/domain.ts';
import { awaitWithTimeout } from '../utils/abortable.ts';
import { getConversationDirectoryHandle } from '../utils/local-directory.ts';
import { listSavedConversations, loadConversation, saveLocalConversation } from '../utils/conversation-store.ts';
import { decodeImage } from '../utils/conversation-images.ts';
import { isTurnScopedTabReference } from '../utils/tab-reference.ts';
import { sourceRangeLabel } from '../utils/source-document.ts';
import { copyIllustrationPlacement } from '../sidepanel/features/illustration/illustration-placement.ts';
import { copyIllustrationLayout } from '../sidepanel/features/illustration/illustration-layout.ts';
import { icon } from '../sidepanel/icons.ts';

const MAX = 48 * 1024 * 1024;
function plain(value: unknown, limit = 500000) {
  if (typeof value !== 'string' || value.length > limit) throw new Error('会话文字损坏或超过长度限制。');
  return value;
}
function portableAttachment(item: Attachment): Attachment | null {
  if ('ephemeralScope' in item || isTurnScopedTabReference(item)) return null;
  if (item.type === 'image' && (item.source === 'auto-visual-context' || item.source === 'page-selection'
    || item.scope === 'selection' || (item.capture && 'visual' in item.capture))) return null;
  const id = plain(item.id, 160), name = plain(item.name, 1024);
  if (!/^[\w:.-]+$/.test(id)) throw new Error('附件标识无效。');
  if (item.type === 'image') {
    if (!item.dataUrl) throw new Error('缺少图片 ' + name + '，请恢复原图片目录。');
    const { mime, bytes } = decodeImage(item.dataUrl, { verifyHeader: true });
    const width = Number.isSafeInteger(item.width) && item.width! > 0 && item.width! <= 32768 ? item.width : undefined;
    const height = Number.isSafeInteger(item.height) && item.height! > 0 && item.height! <= 32768 ? item.height : undefined;
    const placement = copyIllustrationPlacement(item.placement);
    const layout = copyIllustrationLayout(item.illustrationLayout);
    const videoFrame = item.videoFrame && typeof item.videoFrame.time === 'number' && Number.isFinite(item.videoFrame.time) && item.videoFrame.time >= 0
      ? {
          time: item.videoFrame.time,
          ...(typeof item.videoFrame.cueId === 'string' ? { cueId: item.videoFrame.cueId.slice(0, 160) } : {}),
          ...(typeof item.videoFrame.verified === 'boolean' ? { verified: item.videoFrame.verified } : {}),
        }
      : undefined;
    return {
      id,
      name,
      type: 'image',
      dataUrl: item.dataUrl,
      mime,
      size: bytes.length,
      generated: !!(item.generated || videoFrame || item.source === 'plugin'),
      ...(item.videoGenerated ? { videoGenerated: true } : {}),
      ...(videoFrame ? { videoFrame } : {}),
      ...(placement ? { placement } : {}),
      ...(layout ? { illustrationLayout: layout } : {}),
      ...(width ? { width } : {}),
      ...(height ? { height } : {}),
      ...(item.source === 'plugin' ? { source: 'plugin' } : {}),
    };
  }
  if (item.type === 'document' && !item.memoryRef && !item.templateSource) {
    const text = plain(item.text);
    const range = item.sourceRange;
    return {
      id,
      name,
      type: 'document',
      text,
      size: new Blob([text]).size,
      chars: text.length,
      ...(range && sourceRangeLabel(range) ? { sourceRange: { version: 1, start: range.start, end: range.end, lines: range.lines } } : {}),
    };
  }
  return null;
}
export function archiveRecord(c: Conversation) {
  if (!Array.isArray(c?.messages) || c.messages.length > 10000) throw new Error('会话记录异常。');
  const messages = c.messages.map((m): Message => {
    const id = plain(m.id, 160);
    if (!/^[\w:.-]+$/.test(id) || !['user', 'assistant'].includes(m.role)) throw new Error('消息身份无效。');
    const content = plain(m.role === 'user' ? m.displayContent ?? m.content : m.content);
    const attachments = (m.attachments || []).map(portableAttachment).filter((a): a is Attachment => !!a);
    return {
      id,
      role: m.role,
      content,
      createdAt: plain(m.createdAt || '', 64),
      ...(m.role === 'assistant' ? { status: m.status === 'error' ? 'error' : m.status === 'stopped' || m.status === 'streaming' ? 'stopped' : 'complete' } : {}),
      ...(m.reasoning ? { reasoning: plain(m.reasoning) } : {}),
      ...(attachments.length ? { attachments } : {}),
    };
  });
  if (new Set(messages.map(m => m.id)).size !== messages.length) throw new Error('重复消息。');
  return { id: plain(c.id, 160), title: plain(c.title || '未命名会话', 1024), messages };
}
async function digest(text: string) {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > MAX) throw new Error('文件超过 48 MB，请分批备份。');
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('');
}
export async function packArchive(records: ReturnType<typeof archiveRecord>[]) {
  const file = JSON.stringify({ format: 'unk-history', version: 1, records, sha256: await digest(JSON.stringify(records)) });
  if (new Blob([file]).size > MAX) throw new Error('文件超过 48 MB，请分批备份。');
  return file;
}
export async function unpackArchive(text: string) {
  if (text.length > MAX) throw new Error('文件超过 48 MB。');
  const file = JSON.parse(text) as { format: string; version: number; records: Conversation[]; sha256: string };
  if (file?.format !== 'unk-history' || file.version !== 1 || !Array.isArray(file.records) || !file.records.length || file.records.length > 100) {
    throw new Error('请选择 UNK AI 会话备份 v1。');
  }
  if (await digest(JSON.stringify(file.records)) !== file.sha256) throw new Error('文件不完整或校验失败。');
  // Early v1 exports could include a legacy tab document. Verify the original
  // bytes first, then omit only those documents before canonical validation.
  for (const record of file.records) {
    if (!Array.isArray(record?.messages)) throw new Error('会话记录异常。');
    for (const message of record.messages) {
      if (!Array.isArray(message?.attachments)) continue;
      const kept = message.attachments.filter(item => !isTurnScopedTabReference(item));
      if (kept.length === message.attachments.length) continue;
      if (kept.length) message.attachments = kept;
      else delete message.attachments;
    }
  }
  const data = file.records.map(archiveRecord);
  if (JSON.stringify(data) !== JSON.stringify(file.records)) {
    throw new Error('文件不完整或校验失败。');
  }
  return data;
}
export function bindArchive() {
  const root = document.querySelector<HTMLElement>('#archive-controls')!;
  root.innerHTML = `<fieldset class="backup-panel">
    <div class="backup-panel-head">
      <div><strong>会话与图片迁移</strong><small>每包最多 100 个会话、48 MB。含全部轮次的提问、回答、思考、普通文档与图片，排除单轮引用与执行状态。</small></div>
      <div class="backup-panel-actions">
        <button type="button" class="inline-action" data-archive-export>${icon('download')}选择会话导出</button>
        <button type="button" class="inline-action" data-archive-import>${icon('folder-input')}导入预览</button>
        <input type="file" accept=".json" hidden />
      </div>
    </div>
    <output class="inline-feedback" role="status" hidden></output>
    <div class="archive-items"></div>
  </fieldset>`;
  root.oninput = event => event.stopPropagation();
  const start = root.querySelector<HTMLButtonElement>('[data-archive-export]')!;
  const load = root.querySelector<HTMLButtonElement>('[data-archive-import]')!;
  const input = root.querySelector<HTMLInputElement>('input')!;
  const list = root.querySelector<HTMLElement>('.archive-items')!;
  const field = root.querySelector<HTMLFieldSetElement>('fieldset')!;
  const status = root.querySelector<HTMLOutputElement>('output')!;
  const wait = <T>(p: Promise<T>) => awaitWithTimeout(p, { timeoutMs: 15000, message: '操作等待超时，请核对本机记录后再继续。' });

  function setStatus(message: string, kind: '' | 'success' | 'error' = '') {
    status.textContent = message;
    status.className = `inline-feedback ${kind}`.trim();
    status.hidden = !message;
  }

  async function run(work: () => Promise<void>) {
    if (field.disabled) return;
    field.disabled = true;
    setStatus('正在读取…');
    try { await work(); }
    catch (error) { setStatus((error as Error).message, 'error'); }
    finally { field.disabled = false; }
  }

  function choices(
    labels: string[],
    action: string,
    submit: (rows: { box: HTMLInputElement; label: HTMLLabelElement; index: number }[]) => Promise<void>,
  ) {
    list.replaceChildren();
    if (!labels.length) {
      const empty = document.createElement('p');
      empty.className = 'routes-empty-hint';
      empty.textContent = '当前暂无可导出的本地会话。';
      list.append(empty);
      return;
    }

    const scrollBox = document.createElement('div');
    scrollBox.className = 'archive-list-scroll';

    const countSpan = document.createElement('span');
    countSpan.className = 'archive-selected-count';
    countSpan.textContent = '已选 0 项';

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'button button-primary';
    button.textContent = action;

    const updateSelectionCount = () => {
      const checked = rows.filter(row => row.box.checked && !row.box.disabled).length;
      countSpan.textContent = `已选 ${checked} / ${rows.length} 项`;
    };

    const rows = labels.map((text, index) => {
      const label = document.createElement('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.onchange = updateSelectionCount;
      label.className = 'archive-item-row';
      label.append(box, text);
      scrollBox.append(label);
      return { label, box, index };
    });

    const toolbar = document.createElement('div');
    toolbar.className = 'archive-toolbar';
    const all = document.createElement('button');
    all.type = 'button';
    all.className = 'inline-action is-compact';
    all.textContent = '全选 / 取消';
    all.onclick = () => {
      const value = rows.some(r => !r.box.disabled && !r.box.checked);
      for (const r of rows) if (!r.box.disabled) r.box.checked = value;
      updateSelectionCount();
    };
    toolbar.append(all, countSpan);

    const footer = document.createElement('div');
    footer.className = 'backup-preview-actions';
    footer.append(button);

    button.onclick = () => void run(async () => {
      const picked = rows.filter(row => row.box.checked && !row.box.disabled);
      if (!picked.length || picked.length > 100) throw new Error('请选择 1 至 100 个会话。');
      await submit(picked);
    });

    list.append(toolbar, scrollBox, footer);
  }

  start.onclick = () => void run(async () => {
    list.replaceChildren();
    const entries = await wait(listSavedConversations());
    const titles = (await wait(chrome.storage.local.get('conversationOrganization'))).conversationOrganization as { titles?: Record<string, string> } | undefined;
    setStatus(`本机历史共 ${entries.length} 个会话。`);
    choices(entries.map(e => titles?.titles?.[e.id] || e.title), '导出所选', async rows => {
      const records = [];
      let size = 0;
      for (const { index } of rows) {
        const record = await wait(loadConversation(entries[index]!.id));
        if (!record) throw new Error('会话已变化，请重新选择。');
        const item = archiveRecord({ ...record, title: titles?.titles?.[record.id] || record.title });
        size += new Blob([JSON.stringify(item)]).size;
        if (size > MAX) throw new Error('超过 48 MB，请分批备份。');
        records.push(item);
      }
      const link = document.createElement('a');
      link.download = 'UNK-AI-会话备份.json';
      link.href = URL.createObjectURL(new Blob([await packArchive(records)], { type: 'application/json' }));
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
      setStatus(`已请求下载 ${records.length} 个会话。`, 'success');
    });
  });

  load.onclick = () => input.click();
  input.onchange = () => void run(async () => {
    list.replaceChildren();
    const file = input.files?.[0];
    input.value = '';
    if (!file || file.size > MAX) throw new Error('请选择 48 MB 以内的备份。');
    const data = await unpackArchive(await wait(file.text()));
    const titles = new Set((await wait(listSavedConversations())).map(e => e.title));
    const target = await wait(getConversationDirectoryHandle());
    if (!target) throw new Error('请先授权目标文件夹。');
    setStatus(`导入至 ${target.name}。全部创建副本，不覆盖原会话。`);
    choices(
      data.map(c => `${c.title} · ${c.messages.length} 条 · ${c.messages.flatMap(m => m.attachments || []).filter(a => a.type === 'image').length} 张图片${titles.has(c.title) ? ' · 同名' : ''}`),
      '导入所选副本',
      async rows => {
        let pending = 0;
        for (const { label, box, index } of rows) {
          const dir = await wait(getConversationDirectoryHandle());
          if (!dir || !await wait(dir.isSameEntry(target))) throw new Error('目标目录已变化，请重新选择文件。');
          const now = new Date().toISOString();
          const item = data[index]!;
          const saved = await wait(saveLocalConversation(
            { ...item, title: item.title.slice(0, 110) + ' · 导入', version: 2, storage: 'local', id: crypto.randomUUID(), createdAt: now, updatedAt: now },
            { timeoutMs: 8000, directory: target },
          ));
          if (saved.syncStatus === 'pending') pending += 1;
          box.disabled = true;
          box.checked = false;
          label.textContent = (saved.syncStatus === 'pending' ? '待同步 · ' : '已导入 · ') + item.title;
        }
        setStatus(`已写入本机 ${rows.length} 个副本，待同步 ${pending} 个。`, 'success');
      },
    );
  });
}
