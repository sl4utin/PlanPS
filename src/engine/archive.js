const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
  return value;
});

export function updateCrc(crc, bytes) {
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  return crc;
}

function applyCrcMatrix(matrix, crc) {
  let result = 0;
  for (let bit = 0; crc; bit++, crc >>>= 1) {
    if (crc & 1) result ^= matrix[bit];
  }
  return result;
}

const crcZeroPowers = [Uint32Array.from({ length: 32 }, (_, bit) => {
  const word = 1 << bit;
  return (word >>> 8) ^ crcTable[word & 255];
})];

// Appending bytes advances the old CRC by their length and adds the suffix's zero-seeded CRC.
export function appendCrc(crc, suffixCrc, byteLength) {
  for (let bit = 0; byteLength; bit++, byteLength = Math.floor(byteLength / 2)) {
    if (!crcZeroPowers[bit]) {
      const previous = crcZeroPowers[bit - 1];
      crcZeroPowers.push(previous.map(word => applyCrcMatrix(previous, word)));
    }
    if (byteLength % 2) crc = applyCrcMatrix(crcZeroPowers[bit], crc);
  }
  return crc ^ suffixCrc;
}

async function checksum(blob) {
  let crc = 0xffffffff;
  const reader = blob.stream().getReader();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      crc = updateCrc(crc, value);
    }
  } finally {
    reader.releaseLock();
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export async function storedZip(entries) {
  const output = [];
  const directory = [];
  const checksums = new WeakMap();
  let offset = 0;
  let directorySize = 0;
  const encoder = new TextEncoder();
  for (const { name, blob } of entries) {
    const title = encoder.encode(name);
    let crc = checksums.get(blob);
    if (crc === undefined) {
      crc = await checksum(blob);
      if (blob instanceof Blob) checksums.set(blob, crc);
    }
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true);
    local.setUint16(12, 33, true); // 1980-01-01 in DOS date format
    local.setUint32(14, crc, true);
    local.setUint32(18, blob.size, true);
    local.setUint32(22, blob.size, true);
    local.setUint16(26, title.length, true);
    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 20, true);
    central.setUint16(6, 20, true);
    central.setUint16(8, 0x0800, true);
    central.setUint16(14, 33, true);
    central.setUint32(16, crc, true);
    central.setUint32(20, blob.size, true);
    central.setUint32(24, blob.size, true);
    central.setUint16(28, title.length, true);
    central.setUint32(42, offset, true);
    output.push(local.buffer, title, blob);
    directory.push(central.buffer, title);
    offset += local.byteLength + title.length + blob.size;
    directorySize += central.byteLength + title.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, directorySize, true);
  end.setUint32(16, offset, true);
  return new Blob([...output, ...directory, end.buffer], { type: 'application/zip' });
}

function sameZipBytes(view, left, right, size) {
  let index = 0;
  for (; index + 4 <= size; index += 4) {
    if (view.getUint32(left + index) !== view.getUint32(right + index)) return false;
  }
  for (; index < size; index++) {
    if (view.getUint8(left + index) !== view.getUint8(right + index)) return false;
  }
  return true;
}

export async function readStoredZip(file, limit) {
  const invalid = () => new Error('Выберите ZIP с кадрами, экспортированный из План PS.');
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const files = new Map();
  const contents = new Map();
  let offset = 0;
  while (offset + 30 <= bytes.length && view.getUint32(offset, true) === 0x04034b50) {
    if (files.size >= limit) throw invalid();
    const flags = view.getUint16(offset + 6, true);
    const crc = view.getUint32(offset + 14, true);
    const size = view.getUint32(offset + 18, true);
    const nameLength = view.getUint16(offset + 26, true);
    const extra = view.getUint16(offset + 28, true);
    const nameStart = offset + 30;
    const start = nameStart + nameLength + extra;
    const end = start + size;
    if (flags & ~0x0800 || view.getUint16(offset + 8, true) || size !== view.getUint32(offset + 22, true) ||
        !nameLength || end > bytes.length) throw invalid();
    let name;
    try {
      name = decoder.decode(bytes.subarray(nameStart, nameStart + nameLength));
    } catch {
      throw invalid();
    }
    if (files.has(name) || /[\/\\]/.test(name)) throw invalid();
    const key = `${size}:${crc}`;
    const candidates = contents.get(key) ?? [];
    let blob = candidates.find(entry => sameZipBytes(view, entry.start, start, size))?.blob;
    if (!blob) {
      if (((updateCrc(0xffffffff, bytes.subarray(start, end)) ^ 0xffffffff) >>> 0) !== crc) throw invalid();
      blob = file.slice(start, end);
      candidates.push({ start, blob });
      contents.set(key, candidates);
    }
    files.set(name, blob);
    offset = end;
  }
  const directory = bytes.length - 22;
  if (!files.size || directory < offset || view.getUint32(directory, true) !== 0x06054b50 ||
      view.getUint16(directory + 10, true) !== files.size || view.getUint32(directory + 16, true) !== offset ||
      view.getUint32(directory + 12, true) !== directory - offset) throw invalid();
  return files;
}
