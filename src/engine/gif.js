import {
  animationFilePart, decodeRasterFrames, normalizeFrameDelay, sharedImageKeys, validFrameDelay,
} from './animation.js';
import { MAX_LAYER_PIXELS, validSize } from './raster.js';

const textDecoder = new TextDecoder();
const gifSignature = new TextEncoder().encode('GIF89a');
const invalidGif = () => new Error('Не удалось прочитать кадры GIF.');
const comparisonBlockLimit = 8192;

function parseGif(bytes, maxFrames) {
  const signature = textDecoder.decode(bytes.subarray(0, 6));
  if (signature !== 'GIF87a' && signature !== 'GIF89a') throw invalidGif();
  let offset = 6;
  function read(length) {
    const end = offset + length;
    if (end > bytes.length) throw invalidGif();
    const result = bytes.subarray(offset, end);
    offset = end;
    return result;
  }
  const word = (part, start) => part[start] | part[start + 1] << 8;
  const sizeOfTable = flags => 3 * (2 << (flags & 7));
  function readBlocks(parts) {
    let data = read(read(1)[0]);
    const first = data;
    while (data.length) {
      if (parts && parts.length <= comparisonBlockLimit) parts.push(data);
      data = read(read(1)[0]);
    }
    return first;
  }

  const screen = read(7);
  const width = word(screen, 0);
  const height = word(screen, 2);
  if (!validSize(width, height)) throw new Error('Размер кадра GIF не должен превышать 4096 px по стороне.');
  const globalPalette = screen[4] & 0x80 ? read(sizeOfTable(screen[4])) : null;
  const frames = [];
  let control;
  let plays = 1;
  while (offset < bytes.length) {
    const block = read(1)[0];
    if (block === 0x3b) {
      const index = screen[5] * 3;
      const hasBackground = globalPalette && index + 2 < globalPalette.length &&
        frames.every(frame => frame.transparent === undefined);
      const background = hasBackground ?
        'rgb(' + [...globalPalette.subarray(index, index + 3)].join(', ') + ')' : null;
      return { width, height, plays, frames, background };
    }
    if (block === 0x21) {
      const label = read(1)[0];
      if (label === 0xf9) {
        if (read(1)[0] !== 4) throw invalidGif();
        control = read(4);
        if (read(1)[0] !== 0) throw invalidGif();
      } else if (label === 0xff) {
        const application = textDecoder.decode(read(read(1)[0]));
        const data = readBlocks();
        if (['NETSCAPE2.0', 'ANIMEXTS1.0'].includes(application) && data.length >= 3 && data[0] === 1) {
          const repetitions = word(data, 1);
          plays = repetitions ? repetitions + 1 : 0;
        }
      } else {
        readBlocks();
        if (label === 0x01) control = undefined;
      }
      continue;
    }
    if (block !== 0x2c) throw invalidGif();
    if (frames.length >= maxFrames) {
      throw new Error('Для редактирования можно открыть GIF с числом кадров до ' + maxFrames + '.');
    }
    if ((frames.length + 1) * width * height > MAX_LAYER_PIXELS) {
      throw new Error('Кадры GIF превышают общий размер слоёв проекта.');
    }
    const descriptor = read(9);
    const x = word(descriptor, 0);
    const y = word(descriptor, 2);
    const w = word(descriptor, 4);
    const h = word(descriptor, 6);
    const flags = descriptor[8];
    if (!w || !h || x + w > width || y + h > height) throw invalidGif();
    const palette = flags & 0x80 ? read(sizeOfTable(flags)) : globalPalette;
    if (!palette) throw invalidGif();
    const start = offset;
    const codeSize = read(1)[0];
    const blocks = [];
    readBlocks(blocks);
    const directive = control ? control[0] >> 2 & 7 : 0;
    frames.push({
      x, y, width: w, height: h, blend: true, dispose: directive === 2 ? 1 : directive === 3 ? 2 : 0,
      delay: normalizeFrameDelay(control ? word(control, 1) * 10 : 100),
      transparent: control && (control[0] & 1) ? control[3] : undefined,
      interlaced: flags & 0x40, palette, payload: bytes.subarray(start, offset), codeSize,
      blocks: blocks.length <= comparisonBlockLimit ? blocks : null,
    });
    control = undefined;
  }
  throw invalidGif();
}

function standaloneFrame(frame, file) {
  const { width, height, palette, interlaced, transparent, payload } = frame;
  const size = Uint8Array.of(width & 255, width >>> 8, height & 255, height >>> 8);
  const colors = Math.log2(palette.length / 3) - 1;
  const header = Uint8Array.of(...size, 0x80 | colors, transparent ?? 0, 0);
  const control = transparent === undefined ? [] : [Uint8Array.of(0x21, 0xf9, 4, 1, 0, 0, transparent, 0)];
  const image = Uint8Array.of(0x2c, 0, 0, 0, 0, ...size, interlaced);
  return new Blob([
    gifSignature, header, animationFilePart(file, palette), ...control, image,
    animationFilePart(file, payload), Uint8Array.of(0x3b),
  ], { type: 'image/gif' });
}

export async function decodeAnimatedGif(file, maxFrames) {
  const { width, height, frames, plays, background } = parseGif(new Uint8Array(await file.arrayBuffer()), maxFrames);
  if (frames.length < 2) return null;
  const repeats = sharedImageKeys(frames, ({ palette, payload, blocks, codeSize, interlaced, transparent }) => ({
    parts: blocks ? [palette, ...blocks] : [palette, payload],
    variant: `${palette.length}:${interlaced}:${transparent ?? -1}:${codeSize}:${Boolean(blocks)}`,
  }));
  const output = await decodeRasterFrames(width, height, frames, frame => standaloneFrame(frame, file),
    invalidGif, background, repeats);
  return { width, height, frames: output, plays };
}

const maxGifSize = 256 * 1024 * 1024;
const colorBucket = (red, green, blue) => (red >> 3) << 10 | (green >> 3) << 5 | blue >> 3;
const exactKey = (red, green, blue) => red << 16 | green << 8 | blue;

function colorSamples(data) {
  const count = new Uint32Array(32768);
  const red = new Uint32Array(count.length);
  const green = new Uint32Array(count.length);
  const blue = new Uint32Array(count.length);
  let exact = new Map();
  for (let index = 0; index < data.length; index += 4) {
    if (data[index + 3] < 128) continue;
    const r = data[index], g = data[index + 1], b = data[index + 2];
    const bucket = colorBucket(r, g, b);
    count[bucket]++;
    red[bucket] += r;
    green[bucket] += g;
    blue[bucket] += b;
    if (exact) {
      const key = exactKey(r, g, b);
      exact.set(key, (exact.get(key) ?? 0) + 1);
      if (exact.size > 255) exact = null;
    }
  }
  if (exact) return {
    keyFor: exactKey,
    samples: [...exact].map(([key, weight]) => ({ key, weight, rgb: [key >>> 16, key >>> 8 & 255, key & 255] })),
  };
  const samples = [];
  count.forEach((weight, key) => {
    if (weight) samples.push({ key, weight, rgb: [red[key] / weight, green[key] / weight, blue[key] / weight] });
  });
  return { keyFor: colorBucket, samples };
}

function colorBox(samples) {
  const high = [0, 0, 0];
  const low = [255, 255, 255];
  let weight = 0;
  for (const sample of samples) {
    weight += sample.weight;
    for (let index = 0; index < 3; index++) {
      high[index] = Math.max(high[index], sample.rgb[index]);
      low[index] = Math.min(low[index], sample.rgb[index]);
    }
  }
  const ranges = high.map((value, index) => value - low[index]);
  const range = Math.max(...ranges);
  return {
    samples, weight, axis: ranges.indexOf(range), score: samples.length > 1 ? (range + 1) * Math.sqrt(weight) : 0,
  };
}

function quantizedPalette(surface) {
  const { width, height } = surface;
  const { data } = surface.getContext('2d').getImageData(0, 0, width, height);
  const { keyFor, samples } = colorSamples(data);
  const boxes = samples.length <= 255 ? samples.map(sample => colorBox([sample])) : [colorBox(samples)];
  while (boxes.length < 255) {
    let position = -1;
    let best = 0;
    for (const [index, box] of boxes.entries()) {
      if (box.score > best) {
        best = box.score;
        position = index;
      }
    }
    if (position < 0) break;
    const { axis, samples: colors, weight } = boxes[position];
    colors.sort((a, b) => a.rgb[axis] - b.rgb[axis]);
    let middle = 1;
    let total = colors[0].weight;
    while (total < weight / 2 && middle < colors.length - 1) total += colors[middle++].weight;
    boxes.splice(position, 1, colorBox(colors.slice(0, middle)), colorBox(colors.slice(middle)));
  }
  const bits = Math.max(1, Math.ceil(Math.log2(boxes.length + 1)));
  const palette = new Uint8Array((1 << bits) * 3);
  const assigned = new Map();
  for (const [index, box] of boxes.entries()) {
    const entry = index + 1;
    for (const sample of box.samples) assigned.set(sample.key, entry);
    for (let channel = 0; channel < 3; channel++) {
      const sum = box.samples.reduce((total, sample) => total + sample.rgb[channel] * sample.weight, 0);
      palette[entry * 3 + channel] = Math.round(sum / box.weight);
    }
  }
  const indices = new Uint8Array(width * height);
  for (let index = 0; index < indices.length; index++) {
    const pixel = index * 4;
    if (data[pixel + 3] >= 128) indices[index] = assigned.get(keyFor(data[pixel], data[pixel + 1], data[pixel + 2]));
  }
  return { bits, palette, indices };
}

function gifLzw(indices, minimum) {
  const clear = 1 << minimum;
  const end = clear + 1;
  const codes = new Map();
  const output = [Uint8Array.of(minimum)];
  let block = new Uint8Array(256);
  let used = 0;
  let byte = 0;
  let pending = 0;
  let width = minimum + 1;
  let next = end + 1;

  function writeByte(value) {
    block[++used] = value;
    if (used < 255) return;
    block[0] = used;
    output.push(block);
    block = new Uint8Array(256);
    used = 0;
  }

  function writeCode(code) {
    byte |= code << pending;
    pending += width;
    while (pending >= 8) {
      writeByte(byte & 255);
      byte >>>= 8;
      pending -= 8;
    }
    // The decoder adds the entry associated with the preceding code.
    if (next === (1 << width) && width < 12) width++;
  }

  writeCode(clear);
  let prefix = indices[0];
  for (let index = 1; index < indices.length; index++) {
    const color = indices[index];
    const key = prefix << 8 | color;
    const match = codes.get(key);
    if (match !== undefined) {
      prefix = match;
      continue;
    }
    writeCode(prefix);
    if (next < 4096) codes.set(key, next++);
    else {
      writeCode(clear);
      codes.clear();
      next = end + 1;
      width = minimum + 1;
    }
    prefix = color;
  }
  writeCode(prefix);
  writeCode(end);
  if (pending) writeByte(byte);
  if (used) {
    block[0] = used;
    output.push(block.subarray(0, used + 1));
  }
  output.push(Uint8Array.of(0));
  return new Blob(output);
}

export function encodeGif(width, height, frames, playCount, renderFrame) {
  return encodeGifWithFrameReader(width, height, frames, playCount,
    prepare => async frame => prepare(await renderFrame(frame)));
}

export async function encodeGifWithFrameReader(width, height, frames, playCount, createReader) {
  if (!Number.isInteger(playCount) || playCount < 0 || playCount > 65536) {
    throw new Error('GIF поддерживает до 65536 проигрываний. Уменьшите их число или выберите APNG.');
  }
  if (!frames.length || frames.some(frame => !validFrameDelay(frame.delay))) {
    throw new Error('Проверьте длительность кадров.');
  }
  const dimensions = Uint8Array.of(width & 255, width >>> 8, height & 255, height >>> 8);
  const parts = [gifSignature, Uint8Array.of(...dimensions, 0x80, 0, 0), new Uint8Array(6)];
  if (playCount !== 1) {
    const repeats = playCount ? playCount - 1 : 0;
    parts.push(Uint8Array.of(0x21, 0xff, 11), new TextEncoder().encode('NETSCAPE2.0'),
      Uint8Array.of(3, 1, repeats & 255, repeats >>> 8, 0));
  }
  let bytes = parts.reduce((size, part) => size + part.byteLength, 1);
  const readFrame = createReader(surface => {
    const { bits, palette, indices } = quantizedPalette(surface);
    return { bits, palette, body: gifLzw(indices, Math.max(2, bits)) };
  }, ({ palette, body }) => palette.byteLength + body.size);
  for (const frame of frames) {
    const { bits, palette, body } = await readFrame(frame);
    const delay = Math.round(frame.delay / 10);
    const control = Uint8Array.of(0x21, 0xf9, 4, 9, delay & 255, delay >>> 8, 0, 0);
    const header = Uint8Array.of(0x2c, 0, 0, 0, 0, ...dimensions, 0x80 | (bits - 1));
    bytes += control.byteLength + header.byteLength + palette.byteLength + body.size;
    if (bytes > maxGifSize) throw new Error('Анимация превышает 256 МБ. Уменьшите масштаб экспорта.');
    parts.push(control, header, palette, body);
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  return new Blob([...parts, Uint8Array.of(0x3b)], { type: 'image/gif' });
}
