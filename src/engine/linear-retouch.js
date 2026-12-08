import { layerMatrix, mapPoint } from './geometry.js';
import { linearChannel } from './icc.js';
import { linearDocumentLayers, linearlyMergeLayers } from './linear-composite.js';
import { paintLinearPixel } from './linear-edit.js';
import {
  cloneCoverage, findSpotOffset, healingDabs, healingFootprint, layerRasterBounds, retouchCoverage,
  spotSearchMargin, strokeArea, weightedRingColor,
} from './raster.js';

export function renderRetouchRaster(state, layerId, region, yieldFrame) {
  const layer = layerId === null ? null : state.layers.find(item => item.id === layerId);
  if (layerId !== null && (!layer || layer.adjustment)) return null;
  const layers = layer ? [
    { ...layer, visible: true, opacity: 1, blend: 'source-over', groupId: null, clipped: false },
  ] : linearDocumentLayers(state);
  return linearlyMergeLayers(layers, region, {
    useCurrentPixels: true,
    groups: layer ? [] : state.groups,
    artboards: layer ? [] : state.artboards,
    yieldFrame,
  });
}

function retouchRegion(state, points, offset, padding) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const point of points) {
    const x = point.x - offset.x;
    const y = point.y - offset.y;
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }
  const x = Math.max(0, Math.floor(left - padding));
  const y = Math.max(0, Math.floor(top - padding));
  const width = Math.min(state.width, Math.ceil(right + padding)) - x;
  const height = Math.min(state.height, Math.ceil(bottom + padding)) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

function samplePixel(raster, x, y, out) {
  const left = Math.floor(x);
  const top = Math.floor(y);
  const fx = x - left;
  const fy = y - top;
  out.fill(0);
  for (let dy = 0; dy <= 1; dy++) {
    const row = top + dy;
    if (row < 0 || row >= raster.height) continue;
    const wy = dy ? fy : 1 - fy;
    for (let dx = 0; dx <= 1; dx++) {
      const column = left + dx;
      if (column < 0 || column >= raster.width) continue;
      const index = (row * raster.width + column) * 4;
      const alpha = raster.data[index + 3] * wy * (dx ? fx : 1 - fx);
      if (!alpha) continue;
      for (let channel = 0; channel < 3; channel++) out[channel] += raster.data[index + channel] * alpha;
      out[3] += alpha;
    }
  }
  if (out[3]) {
    for (let channel = 0; channel < 3; channel++) out[channel] /= out[3];
  }
}

function paintSampledRegion(raster, source, coverage, matrix, color) {
  const origin = mapPoint(matrix, coverage.x + .5, coverage.y + .5);
  const startX = origin.x - source.x - .5;
  const startY = origin.y - source.y - .5;
  const target = (coverage.y - (raster.y ?? 0)) * raster.width + coverage.x - (raster.x ?? 0);
  let changed = false;
  for (let y = 0; y < coverage.height; y++) {
    const rowX = startX + matrix.c * y;
    const rowY = startY + matrix.d * y;
    for (let x = 0; x < coverage.width; x++) {
      const mask = coverage.data ? coverage.data[(y * coverage.width + x) * 4 + 3] / 255 : 1;
      if (!mask) continue;
      samplePixel(source, rowX + matrix.a * x, rowY + matrix.b * x, color);
      if (!color[3]) continue;
      const index = (target + y * raster.width + x) * 4;
      changed = paintLinearPixel(raster.data, index, mask * color[3], color) || changed;
    }
  }
  return changed;
}

const linearByte = Float32Array.from({ length: 256 }, (_, value) => linearChannel(value / 255));

export function applyLinearPatch(raster, layer, patch, area, selection) {
  const clip = retouchCoverage(layer, area, selection, ctx => ctx.fillRect(area.x, area.y, area.width, area.height));
  if (!clip) return false;
  const { x, y, width, height } = area;
  const rgba = patch.getContext('2d').getImageData(0, 0, width, height).data;
  const data = new Float32Array(rgba.length);
  for (let index = 0; index < rgba.length; index += 4) {
    if (!rgba[index + 3]) continue;
    for (let channel = 0; channel < 3; channel++) data[index + channel] = linearByte[rgba[index + channel]];
    data[index + 3] = rgba[index + 3] / 255;
  }
  return paintSampledRegion(raster, { x, y, width, height, data }, clip, layerMatrix(layer), new Float64Array(4));
}

export async function applyLinearStamp(raster, state, layer, gesture, yieldFrame) {
  const { points, size, offset, selection, sourceId } = gesture;
  const matrix = layerMatrix(layer);
  const reach = size / 2 + Math.max(Math.abs(matrix.a) + Math.abs(matrix.c),
    Math.abs(matrix.b) + Math.abs(matrix.d)) / 2 + 2;
  const region = retouchRegion(state, points, offset, reach);
  if (!region) return false;
  const source = await renderRetouchRaster(state, sourceId, region, yieldFrame);
  if (!source) return false;
  const shifted = { ...source, x: region.x + offset.x, y: region.y + offset.y };
  const color = new Float64Array(4);
  let changed = false;
  let deadline = performance.now() + 12;
  for (let index = 0; index < points.length; index++) {
    const to = points[index];
    const coverage = cloneCoverage(layer, points[index - 1] ?? to, to, size, selection);
    if (coverage) changed = paintSampledRegion(raster, shifted, coverage, matrix, color) || changed;
    if (yieldFrame && performance.now() > deadline) {
      await yieldFrame();
      deadline = performance.now() + 12;
    }
  }
  return changed;
}

function copyPatch(source, x, y, side) {
  const data = new Float32Array(side * side * 4);
  if (!source) return data;
  const left = Math.max(x, source.x);
  const right = Math.min(x + side, source.x + source.width);
  if (right <= left) return data;
  const top = Math.max(y, source.y);
  const bottom = Math.min(y + side, source.y + source.height);
  for (let row = top; row < bottom; row++) {
    const start = ((row - source.y) * source.width + left - source.x) * 4;
    const target = ((row - y) * side + left - x) * 4;
    data.set(source.data.subarray(start, start + (right - left) * 4), target);
  }
  return data;
}

function healingPatch(source, backdrop, origin, position, { side, margin, ring, weights }) {
  const x = Math.floor(position.x) - margin;
  const y = Math.floor(position.y) - margin;
  const data = copyPatch(source, origin.x - margin, origin.y - margin, side);
  const before = weightedRingColor(data, ring);
  const after = weightedRingColor(copyPatch(backdrop, x, y, side), ring);
  const shift = before && after ? after.map((value, index) => value - before[index]) : [0, 0, 0];
  for (let index = 0; index < weights.length; index++) {
    const target = index * 4;
    data[target + 3] *= weights[index];
    if (!data[target + 3]) continue;
    for (let channel = 0; channel < 3; channel++) data[target + channel] += shift[channel];
  }
  return { x, y, width: side, height: side, data };
}

function patchCoverage(layer, patch, segment) {
  const bounds = layerRasterBounds(layer, patch);
  const x = Math.max(bounds.left, segment.x);
  const y = Math.max(bounds.top, segment.y);
  const width = Math.min(bounds.right, segment.x + segment.width) - x;
  const height = Math.min(bounds.bottom, segment.y + segment.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

function mergeHealingPaint(raster, paint, mask) {
  let changed = false;
  for (let y = 0; y < paint.height; y++) {
    for (let x = 0; x < paint.width; x++) {
      const from = (y * paint.width + x) * 4;
      const amount = paint.data[from + 3] * (mask[from + 3] / 255);
      if (!amount) continue;
      const target = ((paint.y + y) * raster.width + paint.x + x) * 4;
      changed = paintLinearPixel(raster.data, target, amount, paint.data.subarray(from, from + 3)) || changed;
    }
  }
  return changed;
}

async function retouchSnapshot(state, sourceId, region, yieldFrame) {
  if (!region) return null;
  const raster = await renderRetouchRaster(state, sourceId, region, yieldFrame);
  return raster && { ...raster, x: region.x, y: region.y };
}

function findHealingOrigin(source, point, offset, radius) {
  if (offset) return { x: Math.floor(point.x - offset.x), y: Math.floor(point.y - offset.y) };
  const cx = Math.floor(point.x);
  const cy = Math.floor(point.y);
  const found = findSpotOffset(source, cx - source.x, cy - source.y, radius);
  return found && { x: cx + found.x, y: cy + found.y };
}

export async function applyLinearHealing(raster, state, layer, gesture, yieldFrame) {
  const { points, size, offset, selection, sourceId } = gesture;
  const footprint = healingFootprint(size);
  const patchReach = footprint.margin + 2;
  const searchReach = Math.ceil(footprint.radius * 3.5) + patchReach;
  const reach = offset ? patchReach : Math.max(spotSearchMargin(footprint.radius), searchReach);
  const backdropRegion = retouchRegion(state, points, { x: 0, y: 0 }, reach);
  const backdrop = await retouchSnapshot(state, null, backdropRegion, yieldFrame);
  const source = offset ?
    await retouchSnapshot(state, sourceId, retouchRegion(state, points, offset, patchReach), yieldFrame) : backdrop;
  if (!source) return false;
  const matrix = layerMatrix(layer);
  const color = new Float64Array(4);
  let changed = false;
  let deadline = performance.now() + 12;
  for (let index = 0; index < points.length; index++) {
    const to = points[index];
    const from = points[index - 1] ?? to;
    const area = strokeArea(from, to, footprint.margin + 1);
    const clip = retouchCoverage(layer, area, selection, ctx => ctx.fillRect(area.x, area.y, area.width, area.height));
    if (!clip) continue;
    const paint = { x: clip.x, y: clip.y, width: clip.width, height: clip.height,
      data: new Float32Array(clip.width * clip.height * 4) };
    for (const point of healingDabs(from, to, footprint.spacing)) {
      const origin = findHealingOrigin(source, point, offset, footprint.radius);
      if (origin) {
        const patch = healingPatch(source, backdrop, origin, point, footprint);
        const coverage = patchCoverage(layer, patch, paint);
        if (coverage) paintSampledRegion(paint, patch, coverage, matrix, color);
      }
      if (yieldFrame && performance.now() > deadline) {
        await yieldFrame();
        deadline = performance.now() + 12;
      }
    }
    changed = mergeHealingPaint(raster, paint, clip.data) || changed;
  }
  return changed;
}
