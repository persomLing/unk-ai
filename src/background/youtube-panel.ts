// Scripting serializes this function into the extension's isolated world.
// Only the fixed YouTube transcript endpoint can be contacted.
type PanelScope = { unkYouTubeReads?: Map<string, AbortController> };
type PanelInput = { requestId: string; url: string; deadlineAt: number; body: string; maxBytes: number };
type PanelResponse = { text: string } | { error: 'changed' | 'denied' | 'network' | 'budget' | 'timeout' };

export async function fetchYouTubePanel(input: PanelInput): Promise<PanelResponse> {
  if (location.href !== input.url || !['https://www.youtube.com', 'https://m.youtube.com', 'https://youtube.com'].includes(location.origin)) {
    return { error: 'changed' };
  }
  const remaining = input.deadlineAt - Date.now();
  if (remaining <= 0) return { error: 'timeout' };
  const reads = (globalThis as PanelScope).unkYouTubeReads ??= new Map();
  const controller = new AbortController();
  reads.set(input.requestId, controller);
  const timer = setTimeout(() => controller.abort(), remaining);
  try {
    const response = await fetch('/youtubei/v1/get_panel?prettyPrint=false', {
      method: 'POST', credentials: 'omit', redirect: 'error', signal: controller.signal,
      headers: { 'Content-Type': 'application/json' }, body: input.body,
    });
    if (response.status === 401 || response.status === 403) return { error: 'denied' };
    if (!response.ok || !response.body) return { error: 'network' };
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const chunks: string[] = [];
    let bytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (location.href !== input.url) return { error: 'changed' };
      if (done) break;
      bytes += value.byteLength;
      if (bytes > input.maxBytes) return { error: 'budget' };
      chunks.push(decoder.decode(value, { stream: true }));
    }
    chunks.push(decoder.decode());
    return { text: chunks.join('') };
  } catch {
    return { error: controller.signal.aborted ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
    controller.abort();
    reads.delete(input.requestId);
  }
}

export function cancelYouTubePanel(requestId: string) {
  (globalThis as PanelScope).unkYouTubeReads?.get(requestId)?.abort();
}
