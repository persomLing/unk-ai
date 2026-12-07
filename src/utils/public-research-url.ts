export function publicResearchUrl(value: unknown): string {
  if (typeof value !== 'string' || value.length > 2048) return '';
  try {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return '';
    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    if (!host || host === 'localhost' || /\.(?:localhost|local|internal|lan|home)$/.test(host)) return '';
    if (host.startsWith('[')) {
      // Permit global unicast literals only; excludes loopback, link-local,
      // unique-local, multicast and IPv4-mapped addresses without a DNS lookup.
      const raw = host.slice(1, -1);
      const first = parseInt(raw.split(':')[0]!, 16);
      if (!Number.isFinite(first) || first < 0x2000 || first >= 0x4000 || /^2001:db8(?::|$)/.test(raw)) return '';
    } else if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
      const [a, b, c] = host.split('.').map(Number) as [number, number, number, number];
      if (a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127)
        || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
        || (a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99)))
        || (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100)))
        || (a === 203 && b === 0 && c === 113)) return '';
    } else if (!host.includes('.') || !/^[a-z0-9.-]+$/.test(host) || /^\d+$/.test(host.split('.').at(-1)!)) return '';
    url.hash = '';
    return url.href;
  } catch { return ''; }
}
