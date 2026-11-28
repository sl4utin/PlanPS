import { decodeRasterFrames, normalizeFrameDelay, validFrameDelay } from './animation.js';
import { updateCrc } from './archive.js';
import { MAX_LAYER_PIXELS, validSize } from './raster.js';

const pngSignature = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const maxFileSize = 256 * 1024 * 1024;
const sharedChunks = new Set(['PLTE', 'tRNS', 'sRGB', 'iCCP', 'gAMA', 'cHRM', 'cICP', 'mDCV', 'cLLI', 'sBIT']);

function integers(...values) {
  const buffer = new Uint8Array(values.length * 4);
  const view = new DataView(buffer.buffer);
  values.forEach((value, index) => view.setUint32(index * 4, value));
  return buffer;
}

function pngChunk(type, ...parts) {
  const key = encoder.encode(type);
  const size = parts.reduce((total, part) => total + part.byteLength, 0);
  const checksum = parts.reduce((crc, part) => updateCrc(crc, part), updateCrc(0xffffffff, key)) ^ 0xffffffff;
  return new Blob([integers(size), key, ...parts, integers(checksum)]);
}

function frameControl(width, height, sequence, delay) {
  const header = new Uint8Array(26);
  header.set(integers(sequence, width, height, 0, 0));
  const view = new DataView(header.buffer);
  view.setUint16(20, delay);
  view.setUint16(22, 1000);
  // Each frame replaces the full canvas, including transparent pixels.
  return pngChunk('fcTL', header);
}

async function compressFrame(surface) {
  const { width, height } = surface;
  const { data } = surface.getContext('2d').getImageData(0, 0, width, height);
  const stride = width * 4;
  let row = 0;
  const scanlines = new ReadableStream({
    pull(controller) {
      if (row >= height) {
        controller.close();
        return;
      }
      const line = new Uint8Array(stride + 1);
      const start = row * stride;
      // The PNG Sub filter uses the previous pixel's matching channel.
      line[0] = 1;
      line.set(data.subarray(start, start + 4), 1);
      for (let index = 4; index < stride; index++) {
        line[index + 1] = data[start + index] - data[start + index - 4];
      }
      row++;
      controller.enqueue(line);
    },
  });
  const compressed = scanlines.pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(compressed).arrayBuffer());
}

export async function encodeApng(width, height, frames, plays, renderFrame) {
  if (typeof CompressionStream !== 'function') throw new Error('Этот режим запуска не поддерживает экспорт APNG.');
  if (!frames.length || frames.some(frame => !validFrameDelay(frame.delay))) throw new Error('Проверьте длительность кадров.');
  const header = pngChunk('IHDR', integers(width, height), Uint8Array.of(8, 6, 0, 0, 0));
  const parts = [pngSignature, header, pngChunk('sRGB', Uint8Array.of(0)), pngChunk('acTL', integers(frames.length, plays))];
  let size = parts.reduce((sum, part) => sum + (part.size ?? part.byteLength), 12);
  let sequence = 0;
  for (const [index, frame] of frames.entries()) {
    const surface = renderFrame(frame);
    if (surface.width !== width || surface.height !== height) throw new Error('Размеры кадров APNG различаются.');
    const payload = await compressFrame(surface);
    const control = frameControl(width, height, sequence++, frame.delay);
    const body = index === 0 ? pngChunk('IDAT', payload) : pngChunk('fdAT', integers(sequence++), payload);
    size += control.size + body.size;
    if (size > maxFileSize) throw new Error('Анимация превышает 256 МБ. Уменьшите масштаб экспорта.');
    parts.push(control, body);
  }
  return new Blob([...parts, pngChunk('IEND')], { type: 'image/png' });
}

export async function hasAnimatedPng(file) {
  const prefix = new Uint8Array(await file.slice(0, 65536).arrayBuffer());
  if (!pngSignature.every((byte, index) => prefix[index] === byte)) return false;
  let offset = pngSignature.length;
  for (let count = 0; offset + 12 <= file.size && count < 4096; count++) {
    const header = offset + 8 <= prefix.length ? prefix.subarray(offset, offset + 8) :
      new Uint8Array(await file.slice(offset, offset + 8).arrayBuffer());
    const type = decoder.decode(header.subarray(4, 8));
    if (type === 'IDAT' || type === 'IEND') return false;
    const length = new DataView(header.buffer, header.byteOffset, 8).getUint32(0);
    offset += length + 12;
    if (offset > file.size) return false;
    if (type === 'acTL') return length === 8;
  }
  return false;
}

function brokenAnimation() {
  return new Error('Не удалось прочитать кадры APNG. Проверьте исходный файл.');
}

function decodeFrameControl(data, width, height, usesDefaultImage) {
  const w = data.getUint32(4);
  const h = data.getUint32(8);
  const x = data.getUint32(12);
  const y = data.getUint32(16);
  const dispose = data.getUint8(24);
  const blend = data.getUint8(25);
  if (!w || !h || x + w > width || y + h > height || dispose > 2 || blend > 1 ||
      (usesDefaultImage && (x || y || w !== width || h !== height))) throw brokenAnimation();
  const delay = normalizeFrameDelay(data.getUint16(20) * 1000 / (data.getUint16(22) || 100));
  return { width: w, height: h, x, y, dispose, blend, delay, usesDefaultImage, payloads: [] };
}

function animationChunks(buffer, maxFrames) {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  if (!pngSignature.every((byte, index) => bytes[index] === byte)) throw brokenAnimation();
  let header;
  let width;
  let height;
  let sequence = 0;
  let frame;
  let frameCount = 0;
  let plays = 0;
  let sawDefault = false;
  const shared = [];
  const frames = [];

  function finishFrame() {
    if (!frame) return;
    if (!frame.payloads.length || frames.length >= frameCount) throw brokenAnimation();
    frames.push(frame);
  }

  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = view.getUint32(offset);
    const start = offset + 8;
    const end = start + length;
    if (end + 4 > bytes.length) throw brokenAnimation();
    const type = decoder.decode(bytes.subarray(offset + 4, start));
    const data = new DataView(buffer, start, length);
    if (!header && type !== 'IHDR') throw brokenAnimation();
    if (type === 'IHDR' || type === 'acTL' || type === 'fcTL' || type === 'fdAT' || type === 'IDAT' ||
        type === 'IEND' || sharedChunks.has(type)) {
      const expected = (updateCrc(0xffffffff, bytes.subarray(offset + 4, end)) ^ 0xffffffff) >>> 0;
      if (expected !== view.getUint32(end)) throw brokenAnimation();
    }
    if (type === 'IHDR') {
      if (header || length !== 13) throw brokenAnimation();
      width = data.getUint32(0);
      height = data.getUint32(4);
      if (!validSize(width, height)) throw new Error('Размер кадра APNG не должен превышать 4096 px по стороне.');
      header = bytes.subarray(start, end);
    } else if (type === 'acTL') {
      if (sawDefault || frameCount || length !== 8) throw brokenAnimation();
      frameCount = data.getUint32(0);
      plays = data.getUint32(4);
      if (!frameCount) throw brokenAnimation();
      if (frameCount > maxFrames) throw new Error('Для редактирования можно открыть APNG с числом кадров до ' + maxFrames + '.');
      if (frameCount * width * height > MAX_LAYER_PIXELS) throw new Error('Кадры APNG превышают общий размер слоёв проекта.');
    } else if (type === 'fcTL') {
      if (!frameCount || length !== 26 || data.getUint32(0) !== sequence++) throw brokenAnimation();
      finishFrame();
      frame = decodeFrameControl(data, width, height, !sawDefault && !frames.length);
    } else if (type === 'IDAT') {
      if (frame && !frame.usesDefaultImage) throw brokenAnimation();
      if (frame) frame.payloads.push(bytes.subarray(start, end));
      sawDefault = true;
    } else if (type === 'fdAT') {
      if (!sawDefault || !frame || frame.usesDefaultImage || length < 4 || data.getUint32(0) !== sequence++) throw brokenAnimation();
      frame.payloads.push(bytes.subarray(start + 4, end));
    } else if (type === 'IEND') {
      finishFrame();
      if (!frameCount || frames.length !== frameCount || !sawDefault || length) throw brokenAnimation();
      return { header, width, height, plays, shared, frames };
    } else if (!sawDefault && sharedChunks.has(type)) {
      shared.push(bytes.subarray(offset, end + 4));
    }
    offset = end + 4;
  }
  throw brokenAnimation();
}

export async function decodeApng(file, maxFrames) {
  const { header, width, height, shared, frames, plays } = animationChunks(await file.arrayBuffer(), maxFrames);
  const output = await decodeRasterFrames(width, height, frames, frame => {
    const payload = frame.payloads.map(data => pngChunk('IDAT', data));
    const info = pngChunk('IHDR', integers(frame.width, frame.height), header.subarray(8));
    return new Blob([pngSignature, info, ...shared, ...payload, pngChunk('IEND')], { type: 'image/png' });
  }, brokenAnimation);
  return { width, height, frames: output, plays };
}
