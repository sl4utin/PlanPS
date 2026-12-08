import { layerMatrix, mapPoint } from './geometry.js';
import { linearHexColor } from './icc.js';
import { linearlyMergeLayers } from './linear-composite.js';
import { hasNativeSurface, workingRaster } from './native-surfaces.js';
import {
  brushSelectionMatte, canvas, contiguousPixels, floodRegion, layerSelectionMatte, paintSelection, stroke,
} from './raster.js';
import { tonalCoverageWeight } from './tone.js';

export function canEditLinearPixels(state, layer) {
  return Boolean(state.linearRgb && (workingRaster(layer) || hasNativeSurface(layer)));
}

export async function editableLinearRaster(layer, yieldFrame) {
  const working = workingRaster(layer);
  if (working) return { ...working, data: working.data.slice() };
  const { width, height } = layer.surface;
  const local = {
    ...layer, x: 0, y: 0, rotation: 0, scale: 1, scaleY: null, skew: 0, flipX: false, flipY: false,
    opacity: 1, blend: 'source-over', groupId: null, clipped: false, visible: true,
    mask: null, vectorMask: null, style: null, filters: null,
  };
  return linearlyMergeLayers([local], { x: 0, y: 0, width, height }, { useCurrentPixels: true, yieldFrame });
}

function erasePixel(data, index, amount) {
  const alpha = Math.fround(data[index + 3] * (1 - amount));
  if (alpha === data[index + 3]) return false;
  if (alpha === 0) data.fill(0, index, index + 3);
  data[index + 3] = alpha;
  return true;
}

export function clearLinearSelection(raster, layer, selection) {
  const { x, y, surface } = layerSelectionMatte(layer.surface, layer, selection, true);
  const { width, height } = surface;
  const coverage = surface.getContext('2d').getImageData(0, 0, width, height).data;
  let changed = false;
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      const amount = coverage[(row * width + column) * 4 + 3] / 255;
      if (!amount) continue;
      const index = ((y + row) * raster.width + x + column) * 4;
      changed = erasePixel(raster.data, index, amount) || changed;
    }
  }
  return changed;
}

export function paintLinearPixel(data, index, amount, color) {
  const backdrop = data[index + 3] * (1 - amount);
  const alpha = amount + backdrop;
  const storedAlpha = Math.fround(alpha);
  let changed = storedAlpha !== data[index + 3];
  data[index + 3] = storedAlpha;
  for (let channel = 0; channel < 3; channel++) {
    const at = index + channel;
    const sample = Math.fround((color[channel] * amount + data[at] * backdrop) / alpha);
    changed ||= sample !== data[at];
    data[at] = sample;
  }
  return changed;
}

function tonePixel(data, index, coverage, { tonal, range }) {
  if (!data[index + 3]) return false;
  const luminance = data[index] * .2126 + data[index + 1] * .7152 + data[index + 2] * .0722;
  const amount = coverage * tonalCoverageWeight(range, luminance);
  if (!amount) return false;
  let changed = false;
  for (let at = index; at < index + 3; at++) {
    const value = data[at];
    const limit = tonal === 'dodge' ? Math.max(1, value) : 0;
    const sample = Math.fround(value + (limit - value) * amount);
    if (sample !== value) {
      data[at] = sample;
      changed = true;
    }
  }
  return changed;
}

export function applyLinearBrush(raster, { coverage, matte, settings }) {
  const { x, y, surface } = matte ?? { x: 0, y: 0, surface: coverage };
  const { width, height } = surface;
  const paint = coverage.getContext('2d').getImageData(x, y, width, height).data;
  const clip = matte && surface.getContext('2d').getImageData(0, 0, width, height).data;
  const opacity = (settings.tonal ? settings.strength : settings.opacity) / 100;
  let update = erasePixel;
  if (settings.tonal) {
    update = (data, index, amount) => tonePixel(data, index, amount, settings);
  } else if (!settings.erase) {
    const color = linearHexColor(settings.color);
    update = (data, index, amount) => paintLinearPixel(data, index, amount, color);
  }
  let changed = false;
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      const pixel = (row * width + column) * 4;
      const amount = (paint[pixel + 3] / 255) * (clip ? clip[pixel + 3] / 255 : 1) * opacity;
      if (!amount) continue;
      const index = ((y + row) * raster.width + x + column) * 4;
      changed = update(raster.data, index, amount) || changed;
    }
  }
  return changed;
}

export function applyLinearLine(raster, layer, { from, to, size, color, selection }) {
  if (from.x === to.x && from.y === to.y) return false;
  const coverage = canvas(raster.width, raster.height);
  coverage.getContext('2d', { willReadFrequently: true });
  stroke(coverage, from, to, { color: '#ffffff', size, selection, layer });
  const matte = brushSelectionMatte(coverage, layer, selection, true);
  return applyLinearBrush(raster, { coverage, matte, settings: { color, opacity: 100, erase: false } });
}

export function floodLinearPixels(raster, layer, position, color, selection) {
  const region = floodRegion(layer.surface, position, selection, layer);
  if (!region) return false;
  const { first, left, right, top, bottom, weight } = region;
  const { data, width } = raster;
  const paint = linearHexColor(color);
  const target = data.subarray(first * 4, first * 4 + 4).slice();
  if (target[3] === 1 && paint.every((value, channel) => Math.fround(value) === target[channel])) return false;

  const columns = right - left;
  const visited = new Uint8Array(columns * (bottom - top));
  let changed = false;
  contiguousPixels(width, region, pixel => {
    const x = pixel % width;
    const y = Math.floor(pixel / width);
    const local = (y - top) * columns + x - left;
    if (visited[local]) return false;
    visited[local] = 1;
    const index = pixel * 4;
    if (!target.every((value, channel) => data[index + channel] === value)) return false;
    const amount = weight ? weight(x, y) : 1;
    if (!amount) return false;
    changed = paintLinearPixel(data, index, amount, paint) || changed;
    return true;
  });
  return changed;
}

export function applyLinearGradient(raster, layer, { from, to, startColor, endColor, frame, selection }) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const distance = dx * dx + dy * dy;
  if (!distance) return false;
  const { data, width, height } = raster;
  const coverage = canvas(width, height);
  const context = coverage.getContext('2d', { willReadFrequently: true });
  paintSelection(coverage, layer, selection, target => target.fillRect(frame.x, frame.y, frame.width, frame.height),
    'source-over', frame);
  const mask = context.getImageData(0, 0, width, height).data;
  const matrix = layerMatrix(layer);
  const origin = mapPoint(matrix, .5, .5);
  const offset = ((origin.x - from.x) * dx + (origin.y - from.y) * dy) / distance;
  const stepX = (matrix.a * dx + matrix.b * dy) / distance;
  const stepY = (matrix.c * dx + matrix.d * dy) / distance;
  const first = linearHexColor(startColor);
  const last = linearHexColor(endColor);
  const color = new Float64Array(3);
  let changed = false;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = (y * width + x) * 4;
      const alpha = mask[index + 3] / 255;
      if (!alpha) continue;
      const ratio = Math.min(1, Math.max(0, offset + x * stepX + y * stepY));
      for (let channel = 0; channel < 3; channel++) {
        color[channel] = first[channel] + (last[channel] - first[channel]) * ratio;
      }
      changed = paintLinearPixel(data, index, alpha, color) || changed;
    }
  }
  return changed;
}
