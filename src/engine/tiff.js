import { validSize } from './raster.js';

const types = { 3: 2, 4: 4 };

export function decodeTiff(buffer) {
  const view = new DataView(buffer);
  const invalid = () => new Error('Поддерживается TIFF с 8-битным RGB/RGBA или серым цветом, без сжатия или с PackBits.');
  if (view.byteLength < 8) throw invalid();
  const order = view.getUint16(0);
  if (order !== 0x4949 && order !== 0x4d4d) throw invalid();
  const little = order === 0x4949;
  const short = offset => view.getUint16(offset, little);
  const long = offset => view.getUint32(offset, little);
  if (short(2) !== 42) throw invalid();
  const directory = long(4);
  if (directory + 2 > view.byteLength) throw invalid();
  const count = short(directory);
  const directoryEnd = directory + 2 + count * 12;
  if (directoryEnd + 4 > view.byteLength) throw invalid();
  const tag = new Map();
  const known = new Set([256, 257, 258, 259, 262, 273, 274, 277, 278, 279, 284, 338, 339]);
  for (let index = 0; index < count; index++) {
    const entry = directory + 2 + index * 12;
    const key = short(entry);
    if (!known.has(key)) continue;
    const type = short(entry + 2);
    const size = types[type];
    const length = long(entry + 4);
    if (!size || !length || length > 4096 || tag.has(key)) throw invalid();
    const offset = size * length <= 4 ? entry + 8 : long(entry + 8);
    if (offset + size * length > view.byteLength) throw invalid();
    tag.set(key, Array.from({ length }, (_, i) => (type === 3 ? short : long)(offset + i * size)));
  }
  const get = (key, fallback) => tag.get(key)?.[0] ?? fallback;
  const width = get(256);
  const height = get(257);
  const channels = get(277, 1);
  const color = get(262);
  const compression = get(259, 1);
  const rgb = color === 2 && (channels === 3 || channels === 4);
  const gray = (color === 0 || color === 1) && (channels === 1 || channels === 2);
  const hasAlpha = rgb ? channels === 4 : channels === 2;
  const bits = tag.get(258);
  const alpha = get(338, 2);
  if (!validSize(width, height) || (!rgb && !gray) || ![1, 32773].includes(compression) ||
      get(274, 1) !== 1 || get(284, 1) !== 1 || tag.get(339)?.some(value => value !== 1) ||
      !bits || (bits.length !== 1 && bits.length !== channels) || bits.some(value => value !== 8) ||
      (hasAlpha && ![1, 2].includes(alpha))) throw invalid();

  const rows = get(278, height);
  const starts = tag.get(273) ?? [];
  const sizes = tag.get(279) ?? [];
  if (!rows || starts.length !== Math.ceil(height / rows) || starts.length !== sizes.length) throw invalid();
  const output = new Uint8ClampedArray(width * height * 4);
  for (let strip = 0; strip < starts.length; strip++) {
    const firstRow = strip * rows;
    const expected = width * Math.min(rows, height - firstRow) * channels;
    const start = starts[strip];
    const size = sizes[strip];
    if (start + size > view.byteLength) throw invalid();
    const input = new Uint8Array(buffer, start, size);
    const data = compression === 1 ? input : unpackBits(input, expected, invalid);
    if (data.length !== expected) throw invalid();
    for (let index = 0; index < expected; index += channels) {
      const pixel = (firstRow * width + index / channels) * 4;
      const coverage = hasAlpha ? data[index + channels - 1] : 255;
      const value = color === 0 ? 255 - data[index] : data[index];
      const factor = hasAlpha && alpha === 1 ? (coverage ? 255 / coverage : 0) : 1;
      output[pixel] = value * factor;
      output[pixel + 1] = (rgb ? data[index + 1] : value) * factor;
      output[pixel + 2] = (rgb ? data[index + 2] : value) * factor;
      output[pixel + 3] = coverage;
    }
  }
  return { data: output, width, height, morePages: long(directoryEnd) !== 0 };
}

function unpackBits(input, length, invalid) {
  const output = new Uint8Array(length);
  let source = 0;
  let target = 0;
  while (source < input.length && target < length) {
    const command = input[source++];
    if (command === 128) continue;
    const repeat = command > 128;
    const count = repeat ? 257 - command : command + 1;
    if (target + count > length || source + (repeat ? 1 : count) > input.length) throw invalid();
    if (repeat) output.fill(input[source++], target, target + count);
    else {
      output.set(input.subarray(source, source + count), target);
      source += count;
    }
    target += count;
  }
  if (target !== length) throw invalid();
  return output;
}

export function encodeTiff({ data, width, height }) {
  if (!validSize(width, height) || data.length !== width * height * 4) throw new Error('Некорректный растр TIFF.');
  const tags = [
    [256, 4, 1, width], [257, 4, 1, height], [258, 3, 4, 0], [259, 3, 1, 1], [262, 3, 1, 2],
    [273, 4, 1, 0], [274, 3, 1, 1], [277, 3, 1, 4], [278, 4, 1, height], [279, 4, 1, data.length],
    [284, 3, 1, 1], [338, 3, 1, 2],
  ];
  const bits = 8 + 2 + tags.length * 12 + 4;
  const pixels = bits + 8;
  const buffer = new ArrayBuffer(pixels + data.length);
  const view = new DataView(buffer);
  const short = (offset, value) => view.setUint16(offset, value, true);
  const long = (offset, value) => view.setUint32(offset, value, true);
  short(0, 0x4949);
  short(2, 42);
  long(4, 8);
  short(8, tags.length);
  tags.forEach(([key, type, count, value], i) => {
    const entry = 10 + 12 * i;
    short(entry, key);
    short(entry + 2, type);
    long(entry + 4, count);
    if (key === 258) long(entry + 8, bits);
    else if (key === 273) long(entry + 8, pixels);
    else if (type === 3) short(entry + 8, value);
    else long(entry + 8, value);
  });
  for (let i = 0; i < 4; i++) short(bits + 2 * i, 8);
  new Uint8Array(buffer, pixels).set(data);
  return buffer;
}
