import { $, toast } from '../../core/dom.ts';

export function showPageReading(deep = false, quiet = false) {
  if (quiet) return;
  const titleElement = $('#page-title');
  const captionElement = $('#page-caption');
  if (titleElement) titleElement.textContent = deep ? '正在深度读取网页…' : '正在读取网页…';
  if (captionElement) {
    captionElement.textContent = deep
      ? '临时读取结构，完成后释放调试器'
      : '只读取一次，不持续监控';
  }
  const button = $('#summarize-page') as HTMLButtonElement | null;
  if (button) button.disabled = true;
}

export function showPdfReading(quiet = false) {
  if (quiet) return;
  const title = $('#page-title');
  const caption = $('#page-caption');
  if (title) title.textContent = '正在解析 PDF…';
  if (caption) caption.textContent = '本地提取文字，不上传原始文件';
  const button = $('#summarize-page') as HTMLButtonElement | null;
  if (button) button.disabled = true;
}

export function showPageReadFailure(quiet = false) {
  if (quiet) return;
  const title = $('#page-title');
  const caption = $('#page-caption');
  if (title) title.textContent = '暂时无法读取网页';
  if (caption) caption.textContent = '普通对话不受影响';
}

export function notifyPageReadFailure(error: { message?: string } | null | undefined): void {
  toast(error?.message || '网页读取失败，请稍后重试。', 'error');
}

