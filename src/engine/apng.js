import {
  animationFilePart, decodeRasterFrames, normalizeFrameDelay, sharedImageKeys, validFrameDelay,
} from './animation.js';
import { appendCrc, updateCrc } from './archive.js';
import { MAX_LAYER_PIXELS, validSize } from './raster.js';

const pngSignature = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const maxFileSize = 256 * 1024 * 1024;
const scanlineBudget = 256 * 1024;
const sharedChunks = new Set(['PLTE', 'tRNS', 'sRGB', 'iCCP', 'gAMA', 'cHRM', 'cICP', 'mDCV', 'cLLI', 'sBIT']);

function integers(...values) {
  const buffer = new Uint8Array(values.length * 4);
  const view = new DataView(buffer.buffer);
  values.forEach((value, index) => view.setUint32(index * 4, value));
  return buffer;
}

function pngChunk(type, ...parts) {
  const key = encoder.encode(type);
  const crc = parts.reduce((value, part) => updateCrc(value, part), updateCrc(0xffffffff, key));
  return writePngChunk(key, parts, crc);
}

function writePngChunk(key, parts, crc) {
  const size = parts.reduce((total, part) => total + (part.size ?? part.byteLength), 0);
  return new Blob([integers(size), key, ...parts, integers(crc ^ 0xffffffff)]);
}

function frameDataChunk(payload, crc, sequence) {
  const key = encoder.encode(sequence === undefined ? 'IDAT' : 'fdAT');
  const parts = sequence === undefined ? [] : [integers(sequence)];
  const start = parts.reduce((value, part) => updateCrc(value, part), updateCrc(0xffffffff, key));
  parts.push(payload);
  return writePngChunk(key, parts, appendCrc(start, crc, payload.size ?? payload.byteLength));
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
  const lineSize = stride + 1;
  const rowsPerBatch = Math.max(1, Math.floor(scanlineBudget / lineSize));
  let row = 0;
  const scanlines = new ReadableStream({
    pull(controller) {
      if (row >= height) {
        controller.close();
        return;
      }
      const batch = new Uint8Array(Math.min(height - row, rowsPerBatch) * lineSize);
      for (let offset = 0; offset < batch.length; offset += lineSize, row++) {
        const start = row * stride;
        // The PNG Sub filter uses the previous pixel's matching channel.
        batch[offset] = 1;
        batch.set(data.subarray(start, start + 4), offset + 1);
        for (let index = 4; index < stride; index++) {
          batch[offset + index + 1] = data[start + index] - data[start + index - 4];
        }
      }
      controller.enqueue(batch);
    },
  });
  const compressed = scanlines.pipeThrough(new CompressionStream('deflate'));
  let crc = 0;
  const checksummed = compressed.pipeThrough(new TransformStream({
    transform(bytes, controller) {
      crc = updateCrc(crc, bytes);
      controller.enqueue(bytes);
    },
  }));
  const blob = await new Response(checksummed).blob();
  return { blob, crc };
}

export function encodeApng(width, height, frames, plays, renderFrame) {
  return encodeApngWithFrameReader(width, height, frames, plays,
    prepare => async frame => prepare(await renderFrame(frame)));
}

export async function encodeApngWithFrameReader(width, height, frames, plays, createReader) {
  if (typeof CompressionStream !== 'function') throw new Error('Этот режим запуска не поддерживает экспорт APNG.');
  if (!frames.length || frames.some(frame => !validFrameDelay(frame.delay))) {
    throw new Error('Проверьте длительность кадров.');
  }
  const header = pngChunk('IHDR', integers(width, height), Uint8Array.of(8, 6, 0, 0, 0));
  const parts = [
    pngSignature, header, pngChunk('sRGB', Uint8Array.of(0)), pngChunk('acTL', integers(frames.length, plays)),
  ];
  let size = parts.reduce((sum, part) => sum + (part.size ?? part.byteLength), 12);
  let sequence = 0;
  const readPayload = createReader(surface => {
    if (surface.width !== width || surface.height !== height) throw new Error('Размеры кадров APNG различаются.');
    return compressFrame(surface);
  }, ({ blob }) => blob.size);
  for (const [index, frame] of frames.entries()) {
    const payload = await readPayload(frame);
    const control = frameControl(width, height, sequence++, frame.delay);
    const body = frameDataChunk(payload.blob, payload.crc, index === 0 ? undefined : sequence++);
    size += control.size + body.size;
    if (size > maxFileSize) throw new Error('Анимация превышает 256 МБ. Уменьшите масштаб экспорта.');
    parts.push(control, body);
  }
  return new Blob([...parts, pngChunk('IEND')], { type: 'image/png' });
}

export async function hasAnimatedPng(file) {
  let start = 0;
  let bytes = new Uint8Array(await file.slice(0, 256).arrayBuffer());
  if (!pngSignature.every((byte, index) => bytes[index] === byte)) return false;
  let offset = pngSignature.length;
  for (let count = 0; offset + 12 <= file.size && count < 4096; count++) {
    if (offset + 8 > start + bytes.length) {
      start = offset;
      bytes = new Uint8Array(await file.slice(start, start + 4096).arrayBuffer());
    }
    const header = bytes.subarray(offset - start, offset - start + 8);
    if (header.length !== 8) return false;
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
  return { width: w, height: h, x, y, dispose, blend, delay, usesDefaultImage,
    payloads: [], payloadCrc: 0, payloadSize: 0 };
}

function addPayload(frame, chunk, prefixLength, checksum) {
  const data = chunk.subarray(prefixLength);
  const prefixCrc = updateCrc(0xffffffff, chunk.subarray(0, prefixLength));
  const crc = checksum ^ appendCrc(prefixCrc, 0, data.length);
  frame.payloads.push({ data, crc });
  frame.payloadCrc = appendCrc(frame.payloadCrc, crc, data.length);
  frame.payloadSize += data.length;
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
    let checksum;
    if (!header && type !== 'IHDR') throw brokenAnimation();
    if (type === 'IHDR' || type === 'acTL' || type === 'fcTL' || type === 'fdAT' || type === 'IDAT' ||
        type === 'IEND' || sharedChunks.has(type)) {
      checksum = updateCrc(0xffffffff, bytes.subarray(offset + 4, end));
      const expected = (checksum ^ 0xffffffff) >>> 0;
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
      if (frameCount > maxFrames) {
        throw new Error('Для редактирования можно открыть APNG с числом кадров до ' + maxFrames + '.');
      }
      if (frameCount * width * height > MAX_LAYER_PIXELS) {
        throw new Error('Кадры APNG превышают общий размер слоёв проекта.');
      }
    } else if (type === 'fcTL') {
      if (!frameCount || length !== 26 || data.getUint32(0) !== sequence++) throw brokenAnimation();
      finishFrame();
      frame = decodeFrameControl(data, width, height, !sawDefault && !frames.length);
    } else if (type === 'IDAT') {
      if (frame && !frame.usesDefaultImage) throw brokenAnimation();
      if (frame) addPayload(frame, bytes.subarray(offset + 4, end), 4, checksum);
      sawDefault = true;
    } else if (type === 'fdAT') {
      if (!sawDefault || !frame || frame.usesDefaultImage || length < 4 || data.getUint32(0) !== sequence++) {
        throw brokenAnimation();
      }
      addPayload(frame, bytes.subarray(offset + 4, end), 8, checksum);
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
  const repeats = sharedImageKeys(frames, ({ payloads, payloadSize, payloadCrc }) => ({
    parts: payloads.map(({ data }) => data), key: `${payloadSize}:${payloadCrc}`,
  }));
  const filePart = bytes => animationFilePart(file, bytes);
  const commonChunks = shared.map(filePart);
  const footer = pngChunk('IEND');
  const output = await decodeRasterFrames(width, height, frames, frame => {
    const payload = frame.payloads.map(({ data, crc }) => frameDataChunk(filePart(data), crc));
    const info = pngChunk('IHDR', integers(frame.width, frame.height), header.subarray(8));
    return new Blob([pngSignature, info, ...commonChunks, ...payload, footer], { type: 'image/png' });
  }, brokenAnimation, null, repeats);
  return { width, height, frames: output, plays };
}
