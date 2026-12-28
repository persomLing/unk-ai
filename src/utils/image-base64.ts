// Flush only multiples of three so padding occurs once, at the end of the
// image. Network chunks can end anywhere, even in the middle of a triple.
type Base64Bytes = Uint8Array & { toBase64?: () => string };
type Base64Constructor = typeof Uint8Array & { fromBase64?: (value: string) => Uint8Array<ArrayBuffer> };

export function createImageEncoder() {
  const block = new Uint8Array(3 * 8192);
  const pieces: string[] = [];
  let used = 0;
  function flush() {
    const bytes = block.subarray(0, used) as Base64Bytes;
    pieces.push(typeof bytes.toBase64 === 'function'
      ? bytes.toBase64()
      : btoa(String.fromCharCode(...bytes)));
    used = 0;
  }
  return {
    append(bytes: Uint8Array) {
      for (let offset = 0; offset < bytes.length;) {
        const count = Math.min(block.length - used, bytes.length - offset);
        block.set(bytes.subarray(offset, offset + count), used);
        offset += count;
        used += count;
        if (used === block.length) flush();
      }
    },
    finish() {
      if (used) flush();
      return pieces.join('');
    },
  };
}

export function encodeImageBase64(bytes: Uint8Array): string {
  const native = bytes as Base64Bytes;
  if (typeof native.toBase64 === 'function') return native.toBase64();
  const encoder = createImageEncoder();
  encoder.append(bytes);
  return encoder.finish();
}

export function decodeImageBase64(encoded: string): Uint8Array<ArrayBuffer> {
  const fromBase64 = (Uint8Array as Base64Constructor).fromBase64;
  if (typeof fromBase64 === 'function') {
    const decoded = fromBase64.call(Uint8Array, encoded);
    return decoded.buffer instanceof ArrayBuffer ? decoded : new Uint8Array(decoded);
  }
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
