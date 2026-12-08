import { MAX_SIDE, validSize } from './raster.js';
import { MAX_PROFILE_BYTES, srgbChannel } from './icc.js';

const types = { 3: 2, 4: 4 };
const isDeflate = compression => compression === 8 || compression === 32946;
const tileTags = [322, 323, 324, 325];
const maxTiles = Math.ceil(MAX_SIDE / 16) ** 2;
const tagLimits = { 273: 4 * MAX_SIDE, 279: 4 * MAX_SIDE, 324: 4 * maxTiles, 325: 4 * maxTiles };

function tiffDecoder(buffer, directoryOffset, { wideRgb = true, projectRaster = false, deferOrientation = false },
  allowDeflate) {
  const view = new DataView(buffer);
  const invalid = () => new Error(
    'Поддерживаются полосы и плитки TIFF RGB(A) 8/16 бит и Float32, серый 8 бит и CMYK 8/16 бит.',
  );
  if (view.byteLength < 8) throw invalid();
  const order = view.getUint16(0);
  if (order !== 0x4949 && order !== 0x4d4d) throw invalid();
  const little = order === 0x4949;
  const short = offset => view.getUint16(offset, little);
  const long = offset => view.getUint32(offset, little);
  if (short(2) !== 42) throw invalid();
  const directory = directoryOffset ?? long(4);
  if (!Number.isInteger(directory) || directory < 8 || directory + 2 > view.byteLength) throw invalid();
  const count = short(directory);
  const directoryEnd = directory + 2 + count * 12;
  if (directoryEnd + 4 > view.byteLength) throw invalid();
  const tag = new Map();
  let hasIccProfile = false;
  let iccProfile = null;
  const known = new Set([256, 257, 258, 259, 262, 273, 274, 277, 278, 279, 284, 317, 332, 334, 338, 339, ...tileTags]);
  for (let index = 0; index < count; index++) {
    const entry = directory + 2 + index * 12;
    const key = short(entry);
    if (key === 34675 && short(entry + 2) === 7) {
      const length = long(entry + 4);
      const offset = length <= 4 ? entry + 8 : long(entry + 8);
      hasIccProfile = true;
      if (length >= 132 && length <= MAX_PROFILE_BYTES && offset >= 8 && offset + length <= view.byteLength) {
        iccProfile ??= new Uint8Array(buffer, offset, length);
      }
    }
    if (!known.has(key)) continue;
    const type = short(entry + 2);
    const size = types[type];
    const length = long(entry + 4);
    const limit = tagLimits[key] ?? MAX_SIDE;
    if (!size || !length || length > limit || tag.has(key)) throw invalid();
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
  const orientation = get(274, 1);
  const predictor = get(317, 1);
  const planar = get(284, 1);
  const separate = planar === 2;
  const rgb = color === 2 && (channels === 3 || channels === 4);
  const gray = (color === 0 || color === 1) && (channels === 1 || channels === 2);
  const cmyk = color === 5 && channels === 4 && get(332, 1) === 1 && get(334, 4) === 4 && !tag.has(338);
  const hasAlpha = rgb ? channels === 4 : gray && channels === 2;
  const bits = tag.get(258);
  const depth = bits?.[0];
  const floating = depth === 32;
  const native = depth !== 8 || cmyk;
  const format = tag.get(339);
  const validFormat = floating ? format && (format.length === 1 || format.length === channels) &&
    format.every(value => value === 3) : !format?.some(value => value !== 1);
  const alpha = get(338, 2);
  const deflate = isDeflate(compression);
  const supportedCompression = [1, 5, 32773].includes(compression) || (deflate && allowDeflate);
  const supportedPredictor = predictor === 1 || ((compression === 5 || deflate) && predictor === (floating ? 3 : 2));
  if (!validSize(width, height) || (!rgb && !gray && !cmyk) || !supportedCompression ||
      (projectRaster && (compression !== 1 || separate)) || !supportedPredictor ||
      (orientation !== 1 && (!deferOrientation || orientation < 1 || orientation > 8)) ||
      ![1, 2].includes(planar) || !validFormat ||
      ![8, 16, 32].includes(depth) || (native && (!wideRgb || gray)) || (cmyk && floating) ||
      (bits.length !== 1 && bits.length !== channels) || bits.some(value => value !== depth) ||
      (hasAlpha && ![1, 2].includes(alpha))) throw invalid();

  const tiled = tileTags.some(key => tag.has(key));
  const columns = tiled ? get(322) : width;
  const lines = tiled ? get(323) : Math.min(get(278, height), height);
  if (!validSize(columns, lines) || (tiled && (projectRaster || columns % 16 || lines % 16 ||
      [273, 278, 279].some(key => tag.has(key)) || tag.get(322)?.length !== 1 || tag.get(323)?.length !== 1))) {
    throw invalid();
  }
  const starts = tag.get(tiled ? 324 : 273) ?? [];
  const sizes = tag.get(tiled ? 325 : 279) ?? [];
  const across = Math.ceil(width / columns);
  const blocksPerPlane = across * Math.ceil(height / lines);
  if (starts.length !== blocksPerPlane * (separate ? channels : 1) || starts.length !== sizes.length) throw invalid();
  const sampleBytes = depth / 8;
  const blockChannels = separate ? 1 : channels;
  const rowSamples = columns * blockChannels;
  const rowBytes = rowSamples * sampleBytes;
  const blockRows = y => tiled ? lines : Math.min(lines, height - y);
  const blockY = index => Math.floor(index % blocksPerPlane / across) * lines;
  if (starts.some((start, index) => start < 8 || !sizes[index] || start + sizes[index] > view.byteLength ||
      (compression === 1 && sizes[index] !== rowBytes * blockRows(blockY(index))))) throw invalid();
  const Output = floating ? Float32Array : depth === 16 ? Uint16Array : Uint8ClampedArray;
  const outputChannels = native ? channels : 4;
  const sampleStep = separate ? outputChannels : 1;
  const output = new Output(width * height * outputChannels);
  const words = predictor === 3 ? new Uint32Array(output.buffer) : null;
  function writeRgba(at, first, green, blue, coverage) {
    const value = color === 0 ? 255 - first : first;
    const factor = hasAlpha && alpha === 1 ? (coverage ? 255 / coverage : 0) : 1;
    output[at] = value * factor;
    output[at + 1] = (rgb ? green : value) * factor;
    output[at + 2] = (rgb ? blue : value) * factor;
    output[at + 3] = coverage;
  }
  function writeBlock(data, { x, y, plane }) {
    if (words || (depth === 8 && predictor === 2)) undoDifferencing(data, rowBytes, blockChannels);
    const samples = depth > 8 && !words ? new DataView(data.buffer, data.byteOffset, data.byteLength) : null;
    const visibleRows = Math.min(lines, height - y);
    const visibleSamples = Math.min(columns, width - x) * blockChannels;
    const planeOffset = gray && plane === 1 ? 3 : plane;
    for (let row = 0; row < visibleRows; row++) {
      const first = row * rowBytes;
      const pixel = (y + row) * width + x;
      const target = pixel * outputChannels + planeOffset;
      if (words) {
        for (let i = 0; i < visibleSamples; i++) {
          words[target + i * sampleStep] = predictedFloatWord(data, first + i, rowSamples, invalid);
        }
      } else if (samples) {
        for (let i = 0; i < visibleSamples; i++) {
          const at = first + i * sampleBytes;
          const value = floating ? samples.getFloat32(at, little) : samples.getUint16(at, little);
          if (floating && !Number.isFinite(value)) throw invalid();
          const destination = target + i * sampleStep;
          output[destination] = predictor === 2 && i >= blockChannels ?
            value + output[destination - blockChannels * sampleStep] : value;
        }
      } else if (separate) {
        for (let i = 0; i < visibleSamples; i++) output[target + i * sampleStep] = data[first + i];
      } else if (cmyk) {
        output.set(data.subarray(first, first + visibleSamples), target);
      } else {
        for (let i = first, at = pixel * 4; i < first + visibleSamples; i += channels, at += 4) {
          const coverage = hasAlpha ? data[i + channels - 1] : 255;
          writeRgba(at, data[i], data[i + 1], data[i + 2], coverage);
        }
      }
    }
  }
  const model = rgb ? 'rgb' : cmyk ? 'cmyk' : 'gray';
  const image = { data: output, width, height, depth, channels, alpha, model, hasIccProfile, iccProfile,
    morePages: long(directoryEnd) !== 0 };
  function* blocks() {
    for (const [index, start] of starts.entries()) {
      const data = new Uint8Array(buffer, start, sizes[index]);
      const y = blockY(index);
      const x = index % blocksPerPlane % across * columns;
      const plane = separate ? Math.floor(index / blocksPerPlane) : 0;
      yield { data, x, y, plane, expected: blockRows(y) * rowBytes };
    }
  }
  function finish() {
    if (separate && !native) {
      for (let i = 0; i < output.length; i += 4) {
        writeRgba(i, output[i], output[i + 1], output[i + 2], hasAlpha ? output[i + 3] : 255);
      }
    }
    return image;
  }
  return { compression, blocks, writeBlock, finish, invalid };
}

function decodeBlocks({ compression, blocks, writeBlock, finish, invalid }) {
  for (const block of blocks()) {
    const { data, expected } = block;
    const unpacked = compression === 5 ? unpackLzw(data, expected, invalid) :
      compression === 32773 ? unpackBits(data, expected, invalid) : data;
    writeBlock(unpacked, block);
  }
  return finish();
}

export function decodeTiff(buffer, directoryOffset, options = {}) {
  return decodeBlocks(tiffDecoder(buffer, directoryOffset, options, false));
}

export async function decodeTiffFile(buffer, directoryOffset, options = {}) {
  const decoder = tiffDecoder(buffer, directoryOffset, options, true);
  if (!isDeflate(decoder.compression)) return decodeBlocks(decoder);
  if (typeof DecompressionStream !== 'function') throw new Error('Этот режим запуска не поддерживает TIFF Deflate.');
  for (const block of decoder.blocks()) {
    decoder.writeBlock(await inflateBlock(block.data, block.expected, decoder.invalid), block);
  }
  return decoder.finish();
}

async function inflateBlock(input, expected, invalid) {
  let offset = 0;
  const source = new ReadableStream({
    pull(controller) {
      if (offset >= input.length) {
        controller.close();
        return;
      }
      // Feed bounded chunks so an oversized stream is rejected before the entire block is inflated.
      const end = Math.min(input.length, offset + 4096);
      controller.enqueue(input.subarray(offset, end));
      offset = end;
    },
  });
  const reader = source.pipeThrough(new DecompressionStream('deflate')).getReader();
  const output = new Uint8Array(expected);
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value.length > expected - length) throw invalid();
      output.set(value, length);
      length += value.length;
    }
    if (length !== expected) throw invalid();
    return output;
  } catch {
    throw invalid();
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function previewWideTiff({ data, width, height, channels, alpha }, convert, linear = false) {
  const length = width * height * 4;
  const output = new Uint8ClampedArray(length);
  const block = 256 * 1024;
  const floating = data instanceof Float32Array;
  const max = floating ? 1 : 65535;
  const Scratch = floating ? Float32Array : Uint16Array;
  const scratch = floating || channels === 3 || alpha === 1 ? new Scratch(Math.min(length, block)) : null;
  for (let start = 0; start < length; start += block) {
    const count = Math.min(block, length - start);
    const first = start / 4 * channels;
    const straight = scratch ? scratch.subarray(0, count) : data.subarray(first, first + count);
    for (let from = first, to = 0; scratch && to < count; from += channels, to += 4) {
      const coverage = channels === 4 ? data[from + 3] : max;
      const factor = channels === 4 && alpha === 1 ? (coverage > 0 ? max / coverage : 0) : 1;
      for (let channel = 0; channel < 3; channel++) {
        const value = Math.max(0, Math.min(max, data[from + channel] * factor));
        straight[to + channel] = floating ? value : Math.round(value);
      }
      straight[to + 3] = Math.max(0, Math.min(max, coverage));
    }
    if (convert) output.set(convert(straight), start);
    else {
      for (let index = 0; index < count; index++) {
        const value = straight[index];
        output[start + index] = linear && index % 4 !== 3 ? srgbChannel(value) : value * 255 / max;
      }
    }
  }
  return output;
}

function undoDifferencing(data, rowLength, channels) {
  for (let row = 0; row < data.length; row += rowLength) {
    for (let index = row + channels; index < row + rowLength; index++) {
      data[index] += data[index - channels];
    }
  }
}

function predictedFloatWord(data, sample, stride, invalid) {
  // Float predictor stores byte planes most significant first, independent of the directory byte order.
  const word = (data[sample] << 24) | (data[sample + stride] << 16) |
    (data[sample + 2 * stride] << 8) | data[sample + 3 * stride];
  if ((word & 0x7f800000) === 0x7f800000) throw invalid();
  return word;
}

function unpackLzw(input, expected, invalid) {
  const output = new Uint8Array(expected);
  const prefixes = new Uint16Array(4096);
  const suffixes = new Uint8Array(4096);
  const lengths = new Uint16Array(4096);
  lengths.fill(1, 0, 256);
  let size = 9;
  let nextCode = 258;
  let previous = -1;
  let source = 0;
  let target = 0;
  let available = 0;
  let bits = 0;
  while (source < input.length || available >= size) {
    while (available < size && source < input.length) {
      bits = (bits << 8) | input[source++];
      available += 8;
    }
    if (available < size) break;
    available -= size;
    const code = bits >> available;
    bits &= (1 << available) - 1;
    if (code === 257) {
      if (target !== expected) throw invalid();
      return output;
    }
    if (code === 256) {
      nextCode = 258;
      previous = -1;
      size = 9;
      continue;
    }
    if (code > nextCode || (code >= 256 && previous < 0)) throw invalid();
    const repeat = code === nextCode;
    let entry = repeat ? previous : code;
    const length = lengths[entry];
    if (!length || target + length + Number(repeat) > expected) throw invalid();
    for (let end = target + length - 1; entry >= 256; end--) {
      output[end] = suffixes[entry];
      entry = prefixes[entry];
    }
    output[target] = entry;
    if (repeat) output[target + length] = entry;
    target += length + Number(repeat);
    if (previous >= 0 && nextCode < prefixes.length) {
      prefixes[nextCode] = previous;
      suffixes[nextCode] = entry;
      lengths[nextCode++] = lengths[previous] + 1;
      // TIFF switches widths one entry earlier than GIF does.
      if (size < 12 && nextCode === (1 << size) - 1) size++;
    }
    previous = code;
  }
  throw invalid();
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

function tiffLayout({ data, width, height, channels = 4, alpha = 2, model = 'rgb' }, iccProfile) {
  const floating = data instanceof Float32Array;
  const wide = floating || data instanceof Uint16Array;
  const depth = floating ? 32 : wide ? 16 : 8;
  const cmyk = model === 'cmyk';
  const supported = cmyk ? channels === 4 && !floating :
    model === 'rgb' && (channels === 4 ? [1, 2].includes(alpha) : wide && channels === 3);
  if ((!wide && !(data instanceof Uint8Array || data instanceof Uint8ClampedArray)) ||
      !validSize(width, height) || data.length !== width * height * channels || !supported) {
    throw new Error('Некорректный растр TIFF.');
  }
  const tags = [
    [256, 4, 1, width], [257, 4, 1, height], [258, 3, channels, 0], [259, 3, 1, 1], [262, 3, 1, cmyk ? 5 : 2],
    [273, 4, 1, 0], [274, 3, 1, 1], [277, 3, 1, channels], [278, 4, 1, height], [279, 4, 1, data.byteLength],
    [284, 3, 1, 1],
  ];
  if (cmyk) tags.push([332, 3, 1, 1], [334, 3, 1, 4]);
  else if (channels === 4) tags.push([338, 3, 1, alpha]);
  if (floating) tags.push([339, 3, channels, 0]);
  if (iccProfile) tags.push([34675, 7, iccProfile.length, 0]);
  const bits = 8 + 2 + tags.length * 12 + 4;
  const sampleFormat = bits + 2 * channels;
  const profileOffset = floating ? sampleFormat + 2 * channels : sampleFormat;
  const pixels = profileOffset + (iccProfile ? Math.ceil(iccProfile.length / 2) * 2 : 0);
  return { depth, floating, tags, bits, sampleFormat, profileOffset, pixels };
}

export function tiffFileSize(raster, iccProfile = null) {
  const { pixels, floating } = tiffLayout(raster, iccProfile);
  const { data } = raster;
  if (floating) {
    for (let index = 0; index < data.length; index++) {
      if (!Number.isFinite(data[index])) throw new Error('Отсчёт TIFF Float32 должен быть конечным.');
    }
  }
  return pixels + data.byteLength;
}

export function encodeTiff(raster, iccProfile = null) {
  const { data, channels = 4 } = raster;
  const { depth, floating, tags, bits, sampleFormat, profileOffset, pixels } = tiffLayout(raster, iccProfile);
  const buffer = new ArrayBuffer(pixels + data.byteLength);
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
    else if (key === 339) long(entry + 8, sampleFormat);
    else if (key === 273) long(entry + 8, pixels);
    else if (key === 34675) long(entry + 8, profileOffset);
    else if (type === 3) short(entry + 8, value);
    else long(entry + 8, value);
  });
  for (let i = 0; i < channels; i++) {
    short(bits + 2 * i, depth);
    if (floating) short(sampleFormat + 2 * i, 3);
  }
  if (iccProfile) new Uint8Array(buffer, profileOffset, iccProfile.length).set(iccProfile);
  if (floating) {
    for (let index = 0; index < data.length; index++) {
      const value = data[index];
      if (!Number.isFinite(value)) throw new Error('Отсчёт TIFF Float32 должен быть конечным.');
      view.setFloat32(pixels + 4 * index, value, true);
    }
  } else if (depth === 16) {
    for (let index = 0; index < data.length; index++) short(pixels + 2 * index, data[index]);
  } else new Uint8Array(buffer, pixels).set(data);
  return buffer;
}
