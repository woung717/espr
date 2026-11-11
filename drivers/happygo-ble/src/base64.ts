// React Native/Hermes compatible: no Node Buffer, atob, or btoa required.
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
export function toBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const v = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out +=
      alphabet[(v >>> 18) & 63] +
      alphabet[(v >>> 12) & 63] +
      (i + 1 < bytes.length ? alphabet[(v >>> 6) & 63] : '=') +
      (i + 2 < bytes.length ? alphabet[v & 63] : '=');
  }
  return out;
}
export function fromBase64(value: string): Uint8Array {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new TypeError('Invalid base64');
  }
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  const out = new Uint8Array((value.length / 4) * 3 - padding);
  let offset = 0;
  for (let i = 0; i < value.length; i += 4) {
    const v =
      (alphabet.indexOf(value[i]) << 18) |
      (alphabet.indexOf(value[i + 1]) << 12) |
      ((value[i + 2] === '=' ? 0 : alphabet.indexOf(value[i + 2])) << 6) |
      (value[i + 3] === '=' ? 0 : alphabet.indexOf(value[i + 3]));
    if (offset < out.length) {
      out[offset++] = (v >>> 16) & 255;
    }
    if (offset < out.length) {
      out[offset++] = (v >>> 8) & 255;
    }
    if (offset < out.length) {
      out[offset++] = v & 255;
    }
  }
  return out;
}
