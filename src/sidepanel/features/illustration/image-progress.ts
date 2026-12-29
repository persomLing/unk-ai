// The image endpoints return a finished image, not a stream of render steps.
// Keep estimates local to the view and reserve completion for the actual result.
export function estimatedImagePercent(elapsedMs: number): number {
  // A visual estimate only. Reach the midpoint after 30s, then slow down.
  const seconds = Math.max(0, elapsedMs) / 1000;
  return Math.min(95, Math.floor(3 + 94 * seconds / (seconds + 30)));
}

// Generated illustration IDs are unique per slot. Queued video illustrations
// have a placeholder before they acquire one of the generation slots.
const active = new Map<string, { startedAt: number }>();

export function beginIllustrationProgress(id: string, startedAt = Date.now()) {
  const request = { startedAt };
  active.set(id, request);
  return () => {
    if (active.get(id) === request) active.delete(id);
  };
}

export function refreshImageProgress(root: ParentNode, now = Date.now()) {
  const meters = root.querySelectorAll<HTMLElement>('.generated-image-placeholder .image-progress-meter[data-image-progress]');
  for (const meter of meters) {
    const id = meter.closest<HTMLElement>('figure.generated-image')?.dataset.illustrationId;
    const start = id ? active.get(id)?.startedAt : Number(meter.dataset.imageProgress);
    const pending = start === undefined || !Number.isFinite(start);
    const percent = pending ? 0 : Math.max(Number(meter.getAttribute('aria-valuenow')) || 0, estimatedImagePercent(now - start));
    const state = pending ? 'queued' : 'active';
    if (meter.dataset.imageState !== state) meter.dataset.imageState = state;
    if (id) {
      const label = meter.querySelector('.image-progress-caption');
      const text = pending ? '等待生成' : '正在绘制';
      if (label && label.textContent !== text) label.textContent = text;
    }
    if (meter.getAttribute('aria-valuenow') === String(percent)) continue;
    const value = meter.querySelector('.image-progress-value b');
    if (!value) continue;
    meter.setAttribute('aria-valuenow', String(percent));
    meter.style.setProperty('--image-percent', String(percent));
    value.textContent = String(percent);
  }
  return meters.length > 0;
}
