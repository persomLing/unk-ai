import type { VideoNotesScope } from './transcript-context.ts';

import { escapeHtml } from '../../core/dom.js';

export function videoNotesDetailsMarkup(scope: VideoNotesScope | null | undefined) {
  if (!scope) return '';
  return `<details class="video-notes-source-details"><summary>资料与范围</summary>
    ${scope.lines.map(line => `<p>${escapeHtml(line)}</p>`).join('')}
    <p><a href="${escapeHtml(scope.url)}" target="_blank" rel="noopener noreferrer">原视频</a></p></details>`;
}
