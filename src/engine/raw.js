import { canvas, MAX_LAYER_PIXELS, MAX_SIDE } from './raster.js';
import { decodeTiffFile } from './tiff.js';
import { srgbChannel, withImportedProfile } from './icc.js';

// This product includes DNG technology under license by Adobe.
const directoryLimit = 64;
const previewTags = [254, 256, 257, 259, 262, 273, 274, 279, 324, 325, 513, 514];
const sensorTags = [
  254, 256, 257, 258, 259, 262, 266, 273, 274, 277, 278, 279, 284, 317, 322, 323, 324, 325, 339, 33421, 33422,
  50710, 50711, 50712, 50713, 50714, 50715, 50716, 50717, 50718, 50719, 50720, 50721, 50727, 50728, 50829,
];
const unsupportedTags = [50722, 50723, 50964, 51008, 51009, 51022];
const fieldSizes = { 1: 1, 3: 2, 4: 4, 5: 8, 9: 4, 10: 8, 13: 4 };
const tileFields = [322, 323, 324, 325];
const tileLimit = Math.ceil(MAX_LAYER_PIXELS / 256) + MAX_SIDE;
const strictTypes = { 254: [4], 274: [3], 50712: [3], 50713: [3], 50714: [3, 4, 5], 50715: [10], 50716: [10],
  50717: [3, 4] };
const fieldLimits = { 324: tileLimit, 325: tileLimit, 50712: 65536, 50715: 65536, 50716: 65536 };

function jpegSize(bytes) {
  if (bytes[0] !== 255 || bytes[1] !== 216) return null;
  let offset = 2;
  while (offset + 3 < bytes.length && bytes[offset++] === 255) {
    while (bytes[offset] === 255) offset++;
    const marker = bytes[offset++];
    if (marker === 218 || marker === 217 || offset + 2 > bytes.length) break;
    const length = bytes[offset] * 256 + bytes[offset + 1];
    if (length < 2 || offset + length > bytes.length) break;
    if (length >= 8 && [192, 193, 194].includes(marker) && bytes[offset + 2] === 8) {
      const height = bytes[offset + 3] * 256 + bytes[offset + 4];
      const width = bytes[offset + 5] * 256 + bytes[offset + 6];
      if (width && height && width * height <= MAX_LAYER_PIXELS) return { width, height };
    }
    offset += length;
  }
  return null;
}

function dngDirectories(buffer, requested) {
  const view = new DataView(buffer);
  if (view.byteLength < 8) return null;
  const order = view.getUint16(0);
  if (order !== 0x4949 && order !== 0x4d4d) return null;
  const little = order === 0x4949;
  const short = offset => view.getUint16(offset, little);
  const long = offset => view.getUint32(offset, little);
  if (short(2) !== 42) return null;
  const tagsToRead = new Set([330, 34665, 50706, ...requested]);
  const pending = [long(4)];
  const visited = new Set();
  const directories = [];

  for (let cursor = 0; cursor < pending.length && cursor < directoryLimit; cursor++) {
    const directory = pending[cursor];
    if (directory < 8 || directory + 2 > view.byteLength || visited.has(directory)) continue;
    visited.add(directory);
    const count = short(directory);
    const end = directory + 2 + count * 12;
    if (end + 4 > view.byteLength) continue;
    const tags = new Map();
    for (let index = 0; index < count; index++) {
      const entry = directory + 2 + index * 12;
      const tag = short(entry);
      if (!tagsToRead.has(tag) || tags.has(tag)) continue;
      if (unsupportedTags.includes(tag)) {
        tags.set(tag, []);
        continue;
      }
      const type = short(entry + 2);
      const size = fieldSizes[type];
      const count = long(entry + 4);
      const bytes = size * count;
      const offset = bytes <= 4 ? entry + 8 : long(entry + 8);
      const allowed = strictTypes[tag];
      if (!size || !count || count > (fieldLimits[tag] ?? MAX_SIDE) ||
          (allowed && !allowed.includes(type)) || offset + bytes > view.byteLength) {
        if (allowed) tags.set(tag, []);
        continue;
      }
      const signed = type === 9 || type === 10;
      const integer = signed ? position => view.getInt32(position, little) : long;
      const read = size === 1 ? position => view.getUint8(position) : size === 2 ? short :
        size === 4 ? integer : position => integer(position) / integer(position + 4);
      tags.set(tag, Array.from({ length: count }, (_, item) => read(offset + item * size)));
    }
    directories.push({ offset: directory, tags });
    pending.push(long(end), ...(tags.get(330) ?? []).slice(0, directoryLimit), ...(tags.get(34665) ?? []).slice(0, 1));
  }
  return directories[0]?.tags.get(50706)?.[0] === 1 ? { directories, view, little } : null;
}

function dngPreviews(buffer) {
  const source = dngDirectories(buffer, previewTags);
  const rootOrientation = source?.directories[0].tags.get(274);
  const previews = new Map();
  const tiff = [];
  function addPreview(offsets, lengths) {
    if (offsets?.length !== 1 || lengths?.length !== 1) return;
    const [offset] = offsets;
    const [length] = lengths;
    if (offset < 8 || length < 10 || offset + length > buffer.byteLength || previews.has(offset)) return;
    const bytes = new Uint8Array(buffer, offset, length);
    const size = jpegSize(bytes);
    if (size) previews.set(offset, { bytes, ...size });
  }
  for (const { tags, offset } of source?.directories ?? []) {
    const kind = tags.get(254);
    if (kind && (kind.length !== 1 || (kind[0] !== 0 && kind[0] !== 1))) continue;
    addPreview(tags.get(513), tags.get(514));
    const compression = tags.get(259)?.[0] ?? 1;
    const color = tags.get(262)?.[0];
    if ([6, 7].includes(compression) && [2, 6].includes(color)) {
      addPreview(tags.get(273), tags.get(279));
      addPreview(tags.get(324), tags.get(325));
    } else if ([1, 5, 8, 32773, 32946].includes(compression) && color === 2) {
      const width = tags.get(256)?.[0];
      const height = tags.get(257)?.[0];
      const orientation = dngOrientation(tags.get(274) ?? rootOrientation);
      if (orientation && [width, height].every(side => Number.isInteger(side) && side > 0 && side <= MAX_SIDE)) {
        tiff.push({ width, height, offset, orientation });
      }
    }
  }
  return [...previews.values(), ...tiff].sort((a, b) => b.width * b.height - a.width * a.height);
}

export async function readRawPreview(file) {
  const buffer = await file.arrayBuffer();
  for (const { bytes, offset, orientation } of dngPreviews(buffer)) {
    if (!bytes) {
      try {
        const image = await decodeTiffFile(buffer, offset, { wideRgb: false, deferOrientation: true });
        return await withImportedProfile(image.iccProfile, 'rgb', (_profile, _notice, convert) =>
          orientedPreview(convert ? convert(image.data) : image.data, image.width, image.height, orientation));
      } catch {
        continue;
      }
    }
    const jpeg = new Blob([bytes], { type: 'image/jpeg' });
    const image = await createImageBitmap(jpeg).catch(() => null);
    if (!image) continue;
    try {
      const [width, height] = fitRawSize(image.width, image.height);
      const surface = canvas(width, height);
      surface.getContext('2d').drawImage(image, 0, 0, surface.width, surface.height);
      return surface;
    } finally {
      image.close();
    }
  }
  throw new Error('В DNG нет доступного встроенного изображения. Откройте TIFF или JPEG из RAW-конвертера.');
}

const bradford = [
  [.8951, .2664, -.1614], [-.7502, 1.7135, .0367], [.0389, -.0685, 1.0296],
];
const xyzToSrgb = [
  [3.24097, -1.537383, -.498611], [-.969244, 1.875968, .041555], [.05563, -.203977, 1.056972],
];

function dot(row, vector) {
  return row[0] * vector[0] + row[1] * vector[1] + row[2] * vector[2];
}

function inverseColorMatrix([[a, b, c], [d, e, f], [g, h, i]]) {
  const adjugate = [[e * i - f * h, c * h - b * i, b * f - c * e],
    [f * g - d * i, a * i - c * g, c * d - a * f], [d * h - e * g, b * g - a * h, a * e - b * d]];
  const determinant = a * adjugate[0][0] + b * adjugate[1][0] + c * adjugate[2][0];
  return Math.abs(determinant) > 1e-8 ? adjugate.map(row => row.map(value => value / determinant)) : null;
}

function cameraToSrgb(tags) {
  const matrix = tags.get(50721);
  const neutral = tags.get(50728);
  const gains = tags.get(50727) ?? [1, 1, 1];
  if (matrix?.length !== 9 || !matrix.every(Number.isFinite) ||
      neutral?.length !== 3 || gains.length !== 3 ||
      ![...gains, ...neutral].every(value => Number.isFinite(value) && value > 0)) return null;
  const toXyz = inverseColorMatrix(gains.map((gain, index) =>
    matrix.slice(index * 3, index * 3 + 3).map(value => value * gain)));
  if (!toXyz) return null;
  const white = toXyz.map(row => dot(row, neutral));
  if (!white.every(value => value > 0)) return null;
  const [x, y, z] = white;
  const source = bradford.map(row => dot(row, [x / y, 1, z / y]));
  const dest = bradford.map(row => dot(row, [.950456, 1, 1.089058]));
  if (!source.every(value => value > 1e-6)) return null;
  const fromBradford = inverseColorMatrix(bradford);
  const columns = [0, 1, 2].map(channel => {
    const xyz = toXyz.map(row => row[channel] / y);
    const lms = bradford.map((row, index) => dot(row, xyz) * dest[index] / source[index]);
    const adapted = fromBradford.map(row => dot(row, lms));
    return xyzToSrgb.map(row => dot(row, adapted));
  });
  return [0, 1, 2].map(row => columns.map(column => column[row]));
}

function fitRawSize(width, height) {
  const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
  return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
}

function readSensorSample(view, little, depth) {
  if (depth === 16) return (line, x) => view.getUint16(line + x * 2, little);
  if (depth === 8) return (line, x) => view.getUint8(line + x);
  const mask = 2 ** depth - 1;
  return (line, x) => {
    const bit = x * depth;
    const offset = line + (bit >> 3);
    const span = (bit & 7) + depth;
    const first = view.getUint16(offset);
    const word = span <= 16 ? first : first * 256 + view.getUint8(offset + 2);
    return (word >>> ((span <= 16 ? 16 : 24) - span)) & mask;
  };
}

function sensorStorage(source, tags, width, height, depth, invalid) {
  const tiled = tileFields.some(tag => tags.has(tag));
  const columns = tiled ? tags.get(322)?.[0] : width;
  const rows = tiled ? tags.get(323)?.[0] : tags.get(278)?.[0] ?? height;
  const starts = tags.get(tiled ? 324 : 273);
  const counts = tags.get(tiled ? 325 : 279);
  if (![columns, rows].every(value => Number.isInteger(value) && value > 0) ||
      (tiled && (columns % 16 || rows % 16 || columns * rows > MAX_LAYER_PIXELS ||
        [273, 278, 279].some(tag => tags.has(tag))))) throw invalid();

  const across = Math.ceil(width / columns);
  const rowBytes = Math.ceil(columns * depth / 8);
  if (starts?.length !== across * Math.ceil(height / rows) || counts?.length !== starts.length ||
      starts.some((offset, index) => {
        const heightOfBlock = tiled ? rows : Math.min(rows, height - index * rows);
        const length = counts[index];
        return !Number.isInteger(offset) || !Number.isInteger(length) || offset < 8 ||
          length < heightOfBlock * rowBytes || offset + length > source.view.byteLength;
      })) throw invalid();
  const readSample = readSensorSample(source.view, source.little, depth);
  const sample = tiled ? (first, offset, x) => {
    const column = Math.floor(x / columns);
    return readSample(starts[first + column] + offset, x - column * columns);
  } : (first, offset, x) => readSample(starts[first] + offset, x);
  return { rows, across, rowBytes, sample };
}

function phaseMaxima(deltas, length, phases) {
  const maximum = new Float64Array(Math.min(length, phases)).fill(-Infinity);
  for (let i = 0; i < length; i++) {
    const phase = i % phases;
    maximum[phase] = Math.max(maximum[phase], deltas?.[i] ?? 0);
  }
  return maximum;
}

function sensorNormalizer(tags, depth, [top, left, bottom, right], invalid) {
  const dimensions = tags.get(50713) ?? [1, 1];
  const [rows, columns] = dimensions;
  const black = tags.get(50714) ?? [0];
  const white = tags.get(50717) ?? [2 ** depth - 1];
  const lookup = tags.get(50712);
  const horizontal = tags.get(50715);
  const vertical = tags.get(50716);
  const validDelta = (delta, length) => !delta || (delta.length === length && delta.every(Number.isFinite));
  if (dimensions.length !== 2 || rows < 1 || columns < 1 || black.length !== rows * columns ||
      !black.every(value => Number.isFinite(value) && value >= 0) ||
      white.length !== 1 || white[0] < 1 || white[0] > 65535 || lookup?.length === 0 ||
      !validDelta(horizontal, right - left) || !validDelta(vertical, bottom - top)) throw invalid();
  const hMax = phaseMaxima(horizontal, right - left, columns);
  const vMax = phaseMaxima(vertical, bottom - top, rows);
  let maximum = -Infinity;
  for (const [row, dy] of vMax.entries()) {
    for (const [column, dx] of hMax.entries()) {
      maximum = Math.max(maximum, black[row * columns + column] + dx + dy);
    }
  }
  const range = white[0] - maximum;
  if (!(range > 0)) throw invalid();
  return (value, x, y) => {
    const column = x - left;
    const row = y - top;
    const linear = lookup ? lookup[Math.min(lookup.length - 1, value)] : value;
    const base = black[(row % rows) * columns + column % columns];
    const level = base + (horizontal?.[column] ?? 0) + (vertical?.[row] ?? 0);
    return Math.max(0, Math.min(1, (linear - level) / range));
  };
}

function orientedRows(orientation, width, height) {
  const size = width * height;
  return [
    [0, 1, width], [width - 1, -1, width], [size - 1, -1, -width], [size - width, 1, -width],
    [0, height, 1], [height - 1, height, -1], [size - 1, -height, -1], [size - height, -height, 1],
  ][orientation - 1];
}

function dngOrientation(field = [1]) {
  return field.length === 1 && field[0] >= 1 && field[0] <= 8 ? field[0] : null;
}

function orientedPreview(data, width, height, orientation) {
  const surface = orientation >= 5 ? canvas(height, width) : canvas(width, height);
  const context = surface.getContext('2d');
  let pixels = data;
  if (orientation !== 1) {
    pixels = new Uint8ClampedArray(data.length);
    const original = new Uint32Array(data.buffer, data.byteOffset, width * height);
    const output = new Uint32Array(pixels.buffer);
    const [origin, columnStep, rowStep] = orientedRows(orientation, width, height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) output[origin + y * rowStep + x * columnStep] = original[y * width + x];
    }
  }
  context.putImageData(new ImageData(pixels, surface.width, surface.height), 0, 0);
  return surface;
}

function primarySensor(directories) {
  let unspecified;
  for (const { tags } of directories) {
    if (tags.get(262)?.[0] !== 32803) continue;
    const kind = tags.get(254);
    if (kind?.length === 1 && kind[0] === 0) return tags;
    if (!kind) unspecified ??= tags;
  }
  return unspecified;
}

export function developDng(buffer) {
  const invalid = () => new Error('Для проявки нужен несжатый Bayer DNG 8–16 бит с одной калибровкой камеры.');
  const source = dngDirectories(buffer, [...sensorTags, ...unsupportedTags]);
  const sensor = source && primarySensor(source.directories);
  if (!sensor) throw invalid();
  const metadata = [...source.directories[0].tags].filter(([tag]) => tag === 274 || tag >= 50700);
  const tags = new Map([...metadata, ...sensor]);
  const one = (tag, fallback) => tags.get(tag)?.[0] ?? fallback;
  const scale = tags.get(50718) ?? [1, 1];
  const depth = one(258);
  const orientation = dngOrientation(tags.get(274));
  if (unsupportedTags.some(tag => tags.has(tag)) ||
      !Number.isInteger(depth) || depth < 8 || depth > 16 || one(259, 1) !== 1 || one(266, 1) !== 1 ||
      !orientation ||
      one(277, 1) !== 1 || one(284, 1) !== 1 || one(317, 1) !== 1 ||
      one(339, 1) !== 1 || one(50711, 1) !== 1 || tags.get(33421)?.join() !== '2,2' ||
      scale.length !== 2 || scale[0] !== scale[1] || !(scale[0] > 0 && Number.isFinite(scale[0]))) {
    throw invalid();
  }
  const width = one(256);
  const height = one(257);
  if (![width, height].every(value => Number.isInteger(value) && value > 1) ||
      width * height > MAX_LAYER_PIXELS) throw invalid();
  const plane = tags.get(50710) ?? [0, 1, 2];
  const pattern = tags.get(33422)?.map(index => plane[index]);
  if (!pattern || [...pattern].sort().join() !== '0,1,1,2' ||
      (pattern[0] === 1) !== (pattern[3] === 1)) throw invalid();
  const matrix = cameraToSrgb(tags);
  if (!matrix) throw invalid();
  const active = tags.get(50829) ?? [0, 0, height, width];
  const [top, left, bottom, right] = active;
  if (active.length !== 4 || !active.every(Number.isInteger) ||
      top < 0 || left < 0 || bottom > height || right > width || bottom - top < 2 || right - left < 2) throw invalid();
  const [cropX, cropY] = tags.get(50719) ?? [0, 0];
  const [cropWidth, cropHeight] = tags.get(50720) ?? [right - left, bottom - top];
  if (![cropX, cropY, cropWidth, cropHeight].every(Number.isInteger) ||
      cropX < 0 || cropY < 0 || cropWidth < 1 || cropHeight < 1 ||
      cropX + cropWidth > right - left || cropY + cropHeight > bottom - top) throw invalid();
  const normalize = sensorNormalizer(tags, depth, active, invalid);
  const { rows, across, rowBytes, sample } = sensorStorage(source, tags, width, height, depth, invalid);
  const [outputWidth, outputHeight] = fitRawSize(cropWidth, cropHeight);
  const [origin, columnStep, rowStep] = orientedRows(orientation, outputWidth, outputHeight);
  const result = orientation >= 5 ? canvas(outputHeight, outputWidth) : canvas(outputWidth, outputHeight);
  const context = result.getContext('2d');
  const image = context.createImageData(result.width, result.height);
  const rgb = new Float64Array(3);
  const hits = new Uint8Array(3);
  const patternIndex = (x, y) => ((y - top) & 1) * 2 + ((x - left) & 1);
  for (let row = 0; row < outputHeight; row++) {
    const y = top + cropY + Math.floor((row + .5) * cropHeight / outputHeight);
    for (let column = 0; column < outputWidth; column++) {
      const x = left + cropX + Math.floor((column + .5) * cropWidth / outputWidth);
      const center = pattern[patternIndex(x, y)];
      rgb.fill(0);
      hits.fill(0);
      for (let py = Math.max(top, y - 1); py < Math.min(bottom, y + 2); py++) {
        const first = Math.floor(py / rows) * across;
        const rowOffset = py % rows * rowBytes;
        for (let px = Math.max(left, x - 1); px < Math.min(right, x + 2); px++) {
          const position = patternIndex(px, py);
          const channel = pattern[position];
          if (channel === center && (px !== x || py !== y)) continue;
          const value = sample(first, rowOffset, px);
          rgb[channel] += normalize(value, px, py);
          hits[channel]++;
        }
      }
      for (let channel = 0; channel < 3; channel++) rgb[channel] /= hits[channel];
      const pixel = (origin + row * rowStep + column * columnStep) * 4;
      for (let channel = 0; channel < 3; channel++) {
        image.data[pixel + channel] = srgbChannel(dot(matrix[channel], rgb));
      }
      image.data[pixel + 3] = 255;
    }
  }
  context.putImageData(image, 0, 0);
  return result;
}
