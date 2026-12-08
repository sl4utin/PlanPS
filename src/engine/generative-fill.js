import { activeLayer } from './document.js';
import { renderLinearDocument } from './formats.js';
import { canvas, compositeLayer, compositeRegion, selectionMask, validSize } from './raster.js';

export const maxFillContext = 128;
const yieldTask = () => new Promise(resolve => setTimeout(resolve, 0));

function png(surface) {
  return new Promise((resolve, reject) => surface.toBlob(blob => {
    if (blob) resolve(blob);
    else reject(new Error('Не удалось подготовить PNG для заполнения.'));
  }, 'image/png'));
}

function rectangle(state, selection, padding) {
  const x = Math.max(0, selection.x - padding);
  const y = Math.max(0, selection.y - padding);
  const width = Math.min(state.width, selection.x + selection.width + padding) - x;
  const height = Math.min(state.height, selection.y + selection.height + padding) - y;
  if (!validSize(width, height)) throw new Error('Выделите область внутри холста.');
  return { x, y, width, height };
}

export async function captureFillFrame(state, selection, source, context, signal) {
  if (!Number.isInteger(context) || context < 0 || context > maxFillContext ||
      !['active', 'visible'].includes(source)) throw new Error('Проверьте источник и поле контекста.');
  signal?.throwIfAborted();
  const region = rectangle(state, selection, context);
  const selected = rectangle(state, selection, 0);
  const image = canvas(region.width, region.height);
  if (source === 'active') compositeLayer(state, image, activeLayer(state), region);
  else if (!await renderLinearDocument(state, image, () => !signal?.aborted, { region, yieldFrame: yieldTask })) {
    signal?.throwIfAborted();
    compositeRegion(state, image, region);
  }
  const mask = canvas(region.width, region.height);
  mask.getContext('2d').drawImage(selectionMask(selection), selection.x - region.x, selection.y - region.y);
  if (!context) {
    const paint = image.getContext('2d');
    paint.globalCompositeOperation = 'destination-in';
    paint.drawImage(mask, 0, 0);
    paint.globalCompositeOperation = 'source-over';
  }
  signal?.throwIfAborted();
  return { region, selected, image, mask, context };
}

async function decodePng(blob, width, height, signal) {
  if (!(blob instanceof Blob) || blob.type !== 'image/png' || blob.size < 24) {
    throw new Error('Адаптер должен вернуть PNG.');
  }
  const header = new DataView(await blob.slice(0, 24).arrayBuffer());
  if (header.getUint32(0) !== 0x89504e47 || header.getUint32(4) !== 0x0d0a1a0a ||
      header.getUint32(12) !== 0x49484452 || header.getUint32(16) !== width || header.getUint32(20) !== height) {
    throw new Error('Размер PNG не соответствует выделенной области.');
  }
  signal?.throwIfAborted();
  const bitmap = await createImageBitmap(blob);
  try {
    signal?.throwIfAborted();
    if (bitmap.width !== width || bitmap.height !== height) throw new Error('Адаптер вернул неподходящий размер.');
    const surface = canvas(width, height);
    surface.getContext('2d', { willReadFrequently: true }).drawImage(bitmap, 0, 0);
    return surface;
  } finally {
    bitmap.close();
  }
}

function hash(value) {
  value = Math.imul(value ^ (value >>> 16), 0x7feb352d);
  value = Math.imul(value ^ (value >>> 15), 0x846ca68b);
  return (value ^ (value >>> 16)) >>> 0;
}

function samplePixels(source, mask, outside) {
  const values = [];
  const limit = 32768;
  let count = 0;
  for (let index = 0; index < source.length; index += 4) {
    if (!source[index + 3] || (outside && mask[index + 3])) continue;
    count++;
    if (values.length < limit) values.push(index / 4);
    else {
      const slot = hash(count) % count;
      if (slot < limit) values[slot] = index / 4;
    }
  }
  return values;
}

const localTextureAdapter = {
  async generate({ image, mask, width, height, context, seed }, signal) {
    const sourceSurface = await decodePng(image, width, height, signal);
    const maskSurface = await decodePng(mask, width, height, signal);
    const pixels = sourceSurface.getContext('2d').getImageData(0, 0, width, height).data;
    const coverage = maskSurface.getContext('2d').getImageData(0, 0, width, height).data;
    let candidates = context ? samplePixels(pixels, coverage, true) : [];
    const outside = candidates.length > 0;
    if (!outside) candidates = samplePixels(pixels, coverage, false);
    if (!candidates.length) throw new Error('В исходнике нет видимых пикселей. Увеличьте поле контекста.');
    const patch = 12;
    const columns = Math.ceil(width / patch) + 1;
    const anchors = new Uint32Array(columns * (Math.ceil(height / patch) + 1));
    for (let i = 0; i < anchors.length; i++) anchors[i] = candidates[hash(i ^ hash(seed)) % candidates.length];
    const output = canvas(width, height);
    const paint = output.getContext('2d');
    const result = paint.createImageData(width, height);
    for (let y = 0; y < height; y++) {
      if (y && y % 32 === 0) {
        await yieldTask();
        signal?.throwIfAborted();
      }
      const row = Math.floor(y / patch);
      for (let x = 0; x < width; x++) {
        const index = (y * width + x) * 4;
        if (!coverage[index + 3]) continue;
        const column = Math.floor(x / patch);
        let red = 0, green = 0, blue = 0, total = 0;
        for (let dy = 0; dy <= 1; dy++) {
          const offsetY = y - (row + dy) * patch;
          for (let dx = 0; dx <= 1; dx++) {
            const offsetX = x - (column + dx) * patch;
            const anchor = anchors[(row + dy) * columns + column + dx];
            const sx = Math.max(0, Math.min(width - 1, anchor % width + offsetX));
            const sy = Math.max(0, Math.min(height - 1, Math.floor(anchor / width) + offsetY));
            let sample = (sy * width + sx) * 4;
            if (!pixels[sample + 3] || (outside && coverage[sample + 3])) sample = anchor * 4;
            const weight = (patch - Math.abs(offsetX)) * (patch - Math.abs(offsetY)) * pixels[sample + 3];
            red += pixels[sample] * weight;
            green += pixels[sample + 1] * weight;
            blue += pixels[sample + 2] * weight;
            total += weight;
          }
        }
        result.data[index] = red / total;
        result.data[index + 1] = green / total;
        result.data[index + 2] = blue / total;
        result.data[index + 3] = 255;
      }
    }
    signal?.throwIfAborted();
    paint.putImageData(result, 0, 0);
    return png(output);
  },
};

export async function generateFill(frame, seed, signal, adapter = localTextureAdapter) {
  const { width, height } = frame.region;
  const [image, mask] = await Promise.all([png(frame.image), png(frame.mask)]);
  signal?.throwIfAborted();
  const result = await adapter.generate({ image, mask, width, height, context: frame.context, seed }, signal);
  return decodePng(result, width, height, signal);
}

export function maskFill(frame, candidate, area = frame.selected) {
  const output = canvas(area.width, area.height);
  const paint = output.getContext('2d');
  const x = frame.region.x - area.x;
  const y = frame.region.y - area.y;
  paint.drawImage(candidate, x, y);
  paint.globalCompositeOperation = 'destination-in';
  paint.drawImage(frame.mask, x, y);
  paint.globalCompositeOperation = 'source-over';
  return output;
}
