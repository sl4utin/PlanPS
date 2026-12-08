const block = 0x6000;

export function encodeBase64(bytes) {
  if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
  const parts = [];
  for (let offset = 0; offset < bytes.length; offset += block) {
    parts.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + block))));
  }
  return parts.join('');
}

export function decodeBase64(text) {
  if (text.length % 4) throw new Error('Повреждены данные Base64.');
  if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(text);
  const padding = text.endsWith('==') ? 2 : Number(text.endsWith('='));
  const bytes = new Uint8Array(text.length * 3 / 4 - padding);
  let offset = 0;
  for (let index = 0; index < text.length; index += block) {
    const chunk = atob(text.slice(index, index + block));
    for (let char = 0; char < chunk.length; char++) bytes[offset++] = chunk.charCodeAt(char);
  }
  if (offset !== bytes.length) throw new Error('Повреждены данные Base64.');
  return bytes;
}
