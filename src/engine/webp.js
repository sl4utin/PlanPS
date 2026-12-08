import {
  animationFilePart, decodeRasterFrames, normalizeFrameDelay, sharedImageKeys, validFrameDelay,
} from './animation.js';
import { MAX_LAYER_PIXELS, validSize } from './raster.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const maxFileSize = 256 * 1024 * 1024;

function uint24(buffer, offset, value) {
  buffer[offset] = value & 255;
  buffer[offset + 1] = value >>> 8 & 255;
  buffer[offset + 2] = value >>> 16 & 255;
}

const readUint24 = (bytes, offset) => bytes[offset] + (bytes[offset + 1] << 8) + (bytes[offset + 2] << 16);
const typeAt = (bytes, offset) => decoder.decode(bytes.subarray(offset, offset + 4));
const brokenWebp = () => new Error('Не удалось прочитать кадры WebP.');

function riffChunk(type, parts) {
  const size = parts.reduce((total, part) => total + (part.size ?? part.byteLength), 0);
  const header = new Uint8Array(8);
  header.set(encoder.encode(type));
  new DataView(header.buffer).setUint32(4, size, true);
  return new Blob([header, ...parts, ...(size % 2 ? [Uint8Array.of(0)] : [])]);
}

function riffBounds(buffer) {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  if (bytes.length < 12 || typeAt(bytes, 0) !== 'RIFF' || typeAt(bytes, 8) !== 'WEBP' ||
      view.getUint32(4, true) + 8 !== bytes.length) throw brokenWebp();
  return bytes.length;
}

function* riffChunks(buffer, offset, end) {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  while (offset < end) {
    if (offset + 8 > end) throw brokenWebp();
    const size = view.getUint32(offset + 4, true);
    const start = offset + 8;
    const next = start + size + (size % 2);
    if (next > end) throw brokenWebp();
    yield {
      type: typeAt(bytes, offset), data: bytes.subarray(start, start + size), raw: bytes.subarray(offset, next),
    };
    offset = next;
  }
}

function frameBitstream(parts) {
  let image;
  let alpha;
  let usesAlpha = false;
  for (const { type, data, raw } of parts) {
    if (type === 'ALPH') alpha = raw;
    if (type === 'VP8 ' || type === 'VP8L') {
      if (image || !data.length) throw brokenWebp();
      if (type === 'VP8L') {
        if (data.length < 5 || data[0] !== 0x2f) throw brokenWebp();
        usesAlpha = Boolean(data[4] & 0x10);
      }
      image = raw;
    }
  }
  if (!image) throw brokenWebp();
  return { chunks: alpha ? [alpha, image] : [image], usesAlpha: Boolean(alpha) || usesAlpha };
}

function extendedChunk(width, height, flags) {
  const data = new Uint8Array(10);
  data[0] = flags;
  uint24(data, 4, width - 1);
  uint24(data, 7, height - 1);
  return riffChunk('VP8X', [data]);
}

function webpFile(chunks) {
  const tag = encoder.encode('WEBP');
  const size = chunks.reduce((total, chunk) => total + (chunk.size ?? chunk.byteLength), tag.byteLength);
  const header = new Uint8Array(8);
  header.set(encoder.encode('RIFF'));
  new DataView(header.buffer).setUint32(4, size, true);
  return new Blob([header, tag, ...chunks], { type: 'image/webp' });
}

export async function encodeAnimatedWebp(width, height, frames, playCount, encodeFrame) {
  if (!Number.isInteger(playCount) || playCount < 0 || playCount > 65535) {
    throw new Error('WebP поддерживает до 65535 проигрываний. Уменьшите их число или выберите APNG.');
  }
  if (!frames.length || frames.some(frame => !validFrameDelay(frame.delay))) {
    throw new Error('Проверьте длительность кадров.');
  }
  const animation = new Uint8Array(6);
  new DataView(animation.buffer).setUint16(4, playCount, true);
  const payload = [riffChunk('ANIM', [animation])];
  let size = extendedChunk(width, height, 0).size + 12 + payload[0].size;
  let hasAlpha = false;
  const parsed = new WeakMap();
  for (const frame of frames) {
    const blob = await encodeFrame(frame);
    let bitstream = parsed.get(blob);
    if (!bitstream) {
      const buffer = await blob.arrayBuffer();
      bitstream = frameBitstream(riffChunks(buffer, 12, riffBounds(buffer)));
      if (blob instanceof Blob) {
        bitstream.chunks = bitstream.chunks.map(({ byteOffset, byteLength }) =>
          blob.slice(byteOffset, byteOffset + byteLength));
        parsed.set(blob, bitstream);
      }
    }
    const { chunks, usesAlpha } = bitstream;
    hasAlpha ||= usesAlpha;
    const header = new Uint8Array(16);
    uint24(header, 6, width - 1);
    uint24(header, 9, height - 1);
    uint24(header, 12, frame.delay);
    header[15] = 2; // Replace the full frame, including transparent pixels.
    const chunk = riffChunk('ANMF', [header, ...chunks]);
    size += chunk.size;
    if (size > maxFileSize) throw new Error('Анимация превышает 256 МБ. Уменьшите масштаб или качество экспорта.');
    payload.push(chunk);
  }
  return webpFile([extendedChunk(width, height, 0x02 | (hasAlpha ? 0x10 : 0)), ...payload]);
}

export async function hasAnimatedWebp(file) {
  const header = new Uint8Array(await file.slice(0, 30).arrayBuffer());
  return header.length === 30 && typeAt(header, 0) === 'RIFF' && typeAt(header, 8) === 'WEBP' &&
    typeAt(header, 12) === 'VP8X' && Boolean(header[20] & 0x02);
}

function animatedWebp(buffer, maxFrames) {
  const end = riffBounds(buffer);
  const frames = [];
  let width;
  let height;
  let plays;
  let background = null;
  let profile;
  for (const { type, data, raw } of riffChunks(buffer, 12, end)) {
    if (!width && type !== 'VP8X') throw brokenWebp();
    if (type === 'VP8X') {
      if (width || data.length !== 10 || !(data[0] & 0x02)) throw brokenWebp();
      width = readUint24(data, 4) + 1;
      height = readUint24(data, 7) + 1;
      if (!validSize(width, height)) throw new Error('Размер кадра WebP не должен превышать 4096 px по стороне.');
    } else if (type === 'ANIM') {
      if (plays !== undefined || data.length !== 6) throw brokenWebp();
      plays = new DataView(data.buffer, data.byteOffset, 6).getUint16(4, true);
      if (data[3]) background = `rgba(${data[2]}, ${data[1]}, ${data[0]}, ${data[3] / 255})`;
    } else if (type === 'ANMF') {
      if (plays === undefined || data.length < 24) throw brokenWebp();
      if (frames.length >= maxFrames) {
        throw new Error('Для редактирования можно открыть WebP с числом кадров до ' + maxFrames + '.');
      }
      if ((frames.length + 1) * width * height > MAX_LAYER_PIXELS) {
        throw new Error('Кадры WebP превышают общий размер слоёв проекта.');
      }
      const x = readUint24(data, 0) * 2;
      const y = readUint24(data, 3) * 2;
      const w = readUint24(data, 6) + 1;
      const h = readUint24(data, 9) + 1;
      if (x + w > width || y + h > height) throw brokenWebp();
      const flags = data[15];
      frames.push({
        x, y, width: w, height: h, dispose: flags & 1, blend: !(flags & 2),
        delay: normalizeFrameDelay(readUint24(data, 12)),
        ...frameBitstream(riffChunks(buffer, data.byteOffset + 16, data.byteOffset + data.byteLength)),
      });
    } else if (type === 'ICCP') {
      profile = raw;
    }
  }
  if (!frames.length) throw brokenWebp();
  return { width, height, plays, frames, profile, background };
}

export async function decodeAnimatedWebp(file, maxFrames) {
  const { width, height, plays, frames, profile, background } = animatedWebp(await file.arrayBuffer(), maxFrames);
  const repeats = sharedImageKeys(frames, ({ chunks }) => ({ parts: chunks }));
  const filePart = bytes => animationFilePart(file, bytes);
  const colorProfile = profile ? filePart(profile) : null;
  const output = await decodeRasterFrames(width, height, frames, frame => {
    const flags = (frame.usesAlpha ? 0x10 : 0) | (colorProfile ? 0x20 : 0);
    const chunks = flags ? [extendedChunk(frame.width, frame.height, flags)] : [];
    if (colorProfile) chunks.push(colorProfile);
    return webpFile([...chunks, ...frame.chunks.map(filePart)]);
  }, brokenWebp, background, repeats);
  return { width, height, plays, frames: output };
}
