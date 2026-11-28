import { inverseMatrix, layerBounds, layerMatrix, mapPoint, useMatrix } from './geometry.js';
import { hasTone, toneTable, validTone } from './tone.js';
import { isolatedGroup, orderedGroupContents } from './groups.js';
import { hasHsl, hslOperation, validHsl } from './hsl.js';
import { balanceOperation, hasBalance, validBalance } from './balance.js';
import { activeStyle, strokeRadius, styleFrame } from './styles.js';
import { changeCoverage, paintStroke } from './stroke.js';
import { paintBevel } from './bevel.js';
import { activeFilters, applyFilters } from './filters.js';
import { clippingBase } from './clipping.js';
import { vectorPath } from './vector.js';
import { selectionFromCoverage } from './selection.js';

export const MAX_SIDE = 4096;
export const MAX_LAYER_PIXELS = 32 * 1024 * 1024;

export function validSize(width, height) {
  return [width, height].every(side => Number.isInteger(side) && side >= 1 && side <= MAX_SIDE);
}

export function canvas(width, height) {
  const surface = document.createElement('canvas');
  surface.width = width;
  surface.height = height;
  return surface;
}

export function cloneCanvas(source) {
  const result = canvas(source.width, source.height);
  result.getContext('2d').drawImage(source, 0, 0);
  return result;
}

const compositeBuffers = new WeakMap();
const adjustmentBuffers = new WeakMap();
const styleBuffers = new WeakMap();
const filterBuffers = new WeakMap();
const clippingBuffers = new WeakMap();
const isolatedBuffers = new WeakMap();

export function validAdjustment(value) {
  return Boolean(value && ['brightness', 'contrast', 'saturation'].every(key =>
    Number.isInteger(value[key]) && Math.abs(value[key]) <= 100) && validTone(value) &&
    (value.hsl === undefined || validHsl(value.hsl)) &&
    (value.balance === undefined || validBalance(value.balance)));
}

function adjustComposite(context, target, layer) {
  const { brightness, contrast, saturation, hsl, balance } = layer.adjustment;
  const advanced = hasTone(layer.adjustment);
  const colorize = hasHsl(hsl) ? hslOperation(hsl) : null;
  const rebalance = hasBalance(balance) ? balanceOperation(balance) : null;
  if ((!brightness && !contrast && !saturation && !advanced && !colorize && !rebalance) || !layer.opacity) return;
  const table = advanced ? toneTable(layer.adjustment) : null;
  const colored = [0, 0, 0];
  const { width, height } = target;
  const image = context.getImageData(0, 0, width, height);
  let coverage = null;
  if ((layer.mask && layer.maskEnabled) || layer.vectorMask?.enabled) {
    let buffer = adjustmentBuffers.get(target);
    if (!buffer) {
      buffer = canvas(width, height);
      adjustmentBuffers.set(target, buffer);
    }
    if (buffer.width !== width) buffer.width = width;
    if (buffer.height !== height) buffer.height = height;
    const mask = buffer.getContext('2d', { willReadFrequently: true });
    mask.clearRect(0, 0, width, height);
    mask.save();
    useMatrix(mask, layerMatrix(layer));
    drawMaskCoverage(mask, layer);
    mask.restore();
    coverage = mask.getImageData(0, 0, width, height).data;
  }
  const { data } = image;
  const factor = (100 + contrast) / (100 - contrast * .8);
  const offset = 128 + brightness * 2.55;
  const chroma = 1 + saturation / 100;
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3]) continue;
    const weight = layer.opacity * (coverage ? coverage[i + 3] / 255 : 1);
    if (!weight) continue;
    if (colorize) colorize(data[i], data[i + 1], data[i + 2], colored);
    else {
      colored[0] = data[i];
      colored[1] = data[i + 1];
      colored[2] = data[i + 2];
    }
    if (rebalance) rebalance(colored);
    const light = colored[0] * .2126 + colored[1] * .7152 + colored[2] * .0722;
    for (let channel = i; channel < i + 3; channel++) {
      const value = data[channel];
      const corrected = ((colored[channel - i] - light) * chroma + light - 128) * factor + offset;
      const clamped = Math.max(0, Math.min(255, corrected));
      const mapped = table ? table[channel - i][Math.round(clamped)] : clamped;
      data[channel] = value + (mapped - value) * weight;
    }
  }
  context.putImageData(image, 0, 0);
}

function clipVectorMask(context, layer) {
  const { vectorMask, surface } = layer;
  if (vectorMask?.enabled) {
    context.clip(vectorPath(vectorMask.contours, surface.width, surface.height, vectorMask.inverted), 'evenodd');
  }
}

function drawMaskCoverage(context, layer) {
  context.save();
  clipVectorMask(context, layer);
  if (layer.mask && layer.maskEnabled) context.drawImage(layer.mask, 0, 0);
  else {
    context.fillStyle = '#fff';
    context.fillRect(0, 0, layer.surface.width, layer.surface.height);
  }
  context.restore();
}

export function rasterMask(layer) {
  if (!layer.vectorMask?.enabled) return layer.mask;
  const mask = canvas(layer.surface.width, layer.surface.height);
  drawMaskCoverage(mask.getContext('2d'), layer);
  return mask;
}

function maskedSurface(layer, target, source) {
  let buffer = compositeBuffers.get(target);
  if (!buffer) {
    buffer = canvas(source.width, source.height);
    compositeBuffers.set(target, buffer);
  }
  if (buffer.width !== source.width) buffer.width = source.width;
  if (buffer.height !== source.height) buffer.height = source.height;
  const context = buffer.getContext('2d');
  context.clearRect(0, 0, buffer.width, buffer.height);
  context.save();
  clipVectorMask(context, layer);
  context.drawImage(source, 0, 0);
  context.restore();
  if (layer.mask && layer.maskEnabled) maskWith(context, layer.mask);
  return buffer;
}

function filteredSurface(layer, target) {
  const source = layer.surface;
  if (!activeFilters(layer.filters)) return source;
  let buffer = filterBuffers.get(target);
  if (!buffer) {
    buffer = canvas(source.width, source.height);
    filterBuffers.set(target, buffer);
  }
  if (buffer.width !== source.width) buffer.width = source.width;
  if (buffer.height !== source.height) buffer.height = source.height;
  const context = buffer.getContext('2d', { willReadFrequently: true });
  context.clearRect(0, 0, buffer.width, buffer.height);
  context.drawImage(source, 0, 0);
  const image = context.getImageData(0, 0, buffer.width, buffer.height);
  context.putImageData(applyFilters(image, layer.filters), 0, 0);
  return buffer;
}

function styleBuffer(target, key, width, height, options) {
  let buffers = styleBuffers.get(target);
  if (!buffers) styleBuffers.set(target, buffers = {});
  const surface = buffers[key] ??= canvas(width, height);
  if (surface.width !== width) surface.width = width;
  if (surface.height !== height) surface.height = height;
  const context = surface.getContext('2d', options);
  context.clearRect(0, 0, width, height);
  return context;
}

function drawLayerStroke(context, target, source, effect, radius, outside, x = 0, y = 0) {
  const pad = Math.ceil(radius);
  const width = source.width + 2 * pad;
  const height = source.height + 2 * pad;
  const buffer = styleBuffer(target, 'stroke', width, height, { willReadFrequently: true });
  buffer.drawImage(source, pad, pad);
  const image = buffer.getImageData(0, 0, width, height);
  paintStroke(image, radius, outside, effect.color);
  buffer.putImageData(image, 0, 0);
  context.save();
  context.globalAlpha = effect.opacity / 100;
  context.drawImage(buffer.canvas, x - pad, y - pad);
  context.restore();
}

function drawShadow(context, source, { color, opacity, blur, offsetX = 0, offsetY = 0 }, x, y, silhouetteOnly) {
  if (silhouetteOnly && !blur && !offsetX && !offsetY) return;
  context.save();
  context.shadowColor = color + Math.round(opacity * 255 / 100).toString(16).padStart(2, '0');
  context.shadowBlur = blur;
  // Move the source beyond the buffer and compensate for that shift in its shadow.
  const shift = silhouetteOnly ? source.width + Math.max(0, x) + 1 : 0;
  context.shadowOffsetX = shift + offsetX;
  context.shadowOffsetY = offsetY;
  context.drawImage(source, x - shift, y);
  context.restore();
}

function drawStyleForeground(context, target, source, style) {
  const { width, height } = source;
  const { color, gradient, inner, stroke, bevel } = style;
  if (activeStyle(color)) {
    context.save();
    context.globalAlpha = color.opacity / 100;
    context.fillStyle = color.color;
    context.fillRect(0, 0, width, height);
    context.restore();
  }
  if (activeStyle(gradient)) {
    const radians = gradient.angle * Math.PI / 180;
    const dx = Math.cos(radians);
    const dy = Math.sin(radians);
    const span = (Math.abs(dx) * width + Math.abs(dy) * height) / 2;
    const paint = context.createLinearGradient(width / 2 - span * dx, height / 2 - span * dy,
      width / 2 + span * dx, height / 2 + span * dy);
    paint.addColorStop(0, gradient.color);
    paint.addColorStop(1, gradient.endColor);
    context.save();
    context.globalAlpha = gradient.opacity / 100;
    context.fillStyle = paint;
    context.fillRect(0, 0, width, height);
    context.restore();
  }
  if (activeStyle(inner) && (inner.blur || inner.offsetX || inner.offsetY)) {
    const pad = inner.blur * 2 + Math.max(Math.abs(inner.offsetX), Math.abs(inner.offsetY)) + 2;
    const inverse = styleBuffer(target, 'inverse', width + 2 * pad, height + 2 * pad);
    inverse.save();
    inverse.fillStyle = '#fff';
    inverse.fillRect(0, 0, inverse.canvas.width, inverse.canvas.height);
    inverse.globalCompositeOperation = 'destination-out';
    inverse.drawImage(source, pad, pad);
    inverse.restore();
    const shadow = styleBuffer(target, 'inner', width, height);
    drawShadow(shadow, inverse.canvas, inner, -pad, -pad, true);
    context.drawImage(shadow.canvas, 0, 0);
  }
  if (activeStyle(bevel)) {
    const buffer = styleBuffer(target, 'bevel', width + 2, height + 2, { willReadFrequently: true });
    buffer.drawImage(source, 1, 1);
    const image = buffer.getImageData(0, 0, width + 2, height + 2);
    paintBevel(image, bevel);
    buffer.putImageData(image, 0, 0);
    context.save();
    context.globalAlpha = bevel.opacity / 100;
    context.drawImage(buffer.canvas, -1, -1);
    context.restore();
  }
  const strokeWidth = strokeRadius(stroke, 'inside');
  if (strokeWidth) drawLayerStroke(context, target, source, stroke, strokeWidth, false);
}

const hasForegroundStyle = style => [style?.color, style?.gradient, style?.inner, style?.bevel].some(activeStyle) ||
  strokeRadius(style?.stroke, 'inside') > 0;
const hasOuterStyle = style => [style?.shadow, style?.glow].some(activeStyle) || strokeRadius(style?.stroke, 'outside') > 0;

function drawStyled(context, target, layer, source, mode) {
  const { style } = layer;
  if (mode === 'foreground') {
    drawStyleForeground(context, target, source, style);
    return;
  }
  let body = source;
  if (mode === 'full' && hasForegroundStyle(style)) {
    const foreground = styleBuffer(target, 'body', source.width, source.height);
    foreground.drawImage(source, 0, 0);
    foreground.save();
    foreground.globalCompositeOperation = 'source-atop';
    drawStyleForeground(foreground, target, source, style);
    foreground.restore();
    body = foreground.canvas;
  }
  const outer = [style?.shadow, style?.glow].filter(activeStyle);
  const strokeWidth = strokeRadius(style?.stroke, 'outside');
  if (!outer.length && !strokeWidth) {
    if (mode === 'full') context.drawImage(body, 0, 0);
    return;
  }
  const { x, y, width, height } = styleFrame(source.width, source.height, style);
  const frame = styleBuffer(target, 'frame', width, height);
  if (outer.length === 1 && !strokeWidth && mode === 'full' && body === source) {
    drawShadow(frame, source, outer[0], -x, -y, false);
  } else {
    for (const effect of outer) drawShadow(frame, source, effect, -x, -y, true);
    if (strokeWidth) drawLayerStroke(frame, target, source, style.stroke, strokeWidth, true, -x, -y);
    if (mode === 'full') frame.drawImage(body, -x, -y);
  }
  context.drawImage(frame.canvas, x, y);
}

function drawRasterLayer(context, target, layer, alpha = layer.opacity, mode = layer.blend, style = 'full') {
  if (!alpha) return;
  context.save();
  context.globalAlpha = alpha;
  context.globalCompositeOperation = mode;
  const filtered = filteredSurface(layer, target);
  const source = (layer.mask && layer.maskEnabled) || layer.vectorMask?.enabled ? maskedSurface(layer, target, filtered) : filtered;
  useMatrix(context, layerMatrix(layer));
  if (style === 'none') context.drawImage(source, 0, 0);
  else drawStyled(context, target, layer, source, style);
  context.restore();
}

function clippingBuffer(target, key) {
  let buffers = clippingBuffers.get(target);
  if (!buffers) clippingBuffers.set(target, buffers = {});
  const buffer = buffers[key] ??= canvas(target.width, target.height);
  if (buffer.width !== target.width) buffer.width = target.width;
  if (buffer.height !== target.height) buffer.height = target.height;
  const context = buffer.getContext('2d');
  context.clearRect(0, 0, buffer.width, buffer.height);
  return context;
}

function maskWith(context, matte) {
  context.save();
  context.globalCompositeOperation = 'destination-in';
  context.drawImage(matte, 0, 0);
  context.restore();
}

function drawClippingGroup(context, target, base, clipped) {
  const content = clippingBuffer(target, 'content');
  drawRasterLayer(content, target, base, 1, 'source-over', 'none');
  const blendColors = clipped.some(layer => layer.blend !== 'source-over');
  if (blendColors) {
    const matte = clippingBuffer(target, 'matte');
    matte.drawImage(content.canvas, 0, 0);
    // Blend on opaque colors and restore the base alpha once after the stack.
    const image = content.getImageData(0, 0, target.width, target.height);
    for (let index = 3; index < image.data.length; index += 4) image.data[index] = 255;
    content.putImageData(image, 0, 0);
  }
  for (const layer of clipped) {
    if (layer.adjustment) adjustComposite(content, target, layer);
    else drawRasterLayer(content, target, layer, layer.opacity, blendColors ? layer.blend : 'source-atop');
  }
  const matte = clippingBuffers.get(target).matte;
  if (blendColors) maskWith(content, matte);
  if (hasForegroundStyle(base.style)) drawRasterLayer(content, target, base, 1, 'source-atop', 'foreground');
  let result = content.canvas;
  if (hasOuterStyle(base.style)) {
    const styled = clippingBuffer(target, 'matte');
    drawRasterLayer(styled, target, base, 1, 'source-over', 'background');
    styled.drawImage(result, 0, 0);
    result = styled.canvas;
  }
  context.save();
  context.globalAlpha = base.opacity;
  context.globalCompositeOperation = base.blend;
  context.drawImage(result, 0, 0);
  context.restore();
}

function measureGroups(content) {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  let depth = 0;
  for (const entry of content) {
    let bounds;
    if (entry.group) {
      if (!entry.group.visible || entry.group.opacity === 0) continue;
      bounds = measureGroups(entry.content);
      entry.bounds = bounds;
      if (bounds.right > bounds.left && bounds.bottom > bounds.top) {
        depth = Math.max(depth, bounds.depth + Number(isolatedGroup(entry.group)));
      }
    } else if (entry.visible && entry.opacity && !entry.adjustment) bounds = layerBounds(entry, true);
    if (!bounds) continue;
    left = Math.min(left, bounds.left);
    top = Math.min(top, bounds.top);
    right = Math.max(right, bounds.right);
    bottom = Math.max(bottom, bounds.bottom);
  }
  return { left, top, right, bottom, depth };
}

function drawIsolatedGroup(context, node, frame, workspace, depth) {
  const bounds = node.bounds;
  if (!bounds || bounds.left >= bounds.right || bounds.top >= bounds.bottom) return;
  const mask = node.group.mask?.enabled ? node.group.mask : null;
  const x = Math.max(frame.x, Math.floor(bounds.left) - 1, mask?.x ?? -Infinity);
  const y = Math.max(frame.y, Math.floor(bounds.top) - 1, mask?.y ?? -Infinity);
  const right = Math.min(frame.x + context.canvas.width, Math.ceil(bounds.right) + 1, mask ? mask.x + mask.surface.width : Infinity);
  const bottom = Math.min(frame.y + context.canvas.height, Math.ceil(bounds.bottom) + 1, mask ? mask.y + mask.surface.height : Infinity);
  if (x >= right || y >= bottom) return;
  const width = right - x;
  const rows = Math.min(bottom - y, Math.max(1, Math.floor(workspace.maxPixels / width)));
  const buffer = workspace.buffers[depth] ??= canvas(width, rows);
  if (buffer.width !== width) buffer.width = width;
  // Render large nested groups in strips to bound the working set of intermediate canvases.
  for (let top = y; top < bottom; top += rows) {
    const height = Math.min(rows, bottom - top);
    if (buffer.height !== height) buffer.height = height;
    const paint = buffer.getContext('2d');
    paint.clearRect(0, 0, width, height);
    drawStack(paint, node.content, { x, y: top }, workspace, depth + 1);
    if (mask) {
      paint.globalCompositeOperation = 'destination-in';
      paint.drawImage(mask.surface, mask.x - x, mask.y - top);
      paint.globalCompositeOperation = 'source-over';
    }
    context.save();
    context.globalAlpha = node.group.opacity ?? 1;
    context.globalCompositeOperation = node.group.blend;
    context.drawImage(buffer, x - frame.x, top - frame.y);
    context.restore();
  }
}

function drawStack(context, content, frame, workspace, depth) {
  const translated = frame.x || frame.y;
  const local = layer => translated ? { ...layer, x: layer.x - frame.x, y: layer.y - frame.y } : layer;
  const target = context.canvas;
  for (let index = 0; index < content.length; index++) {
    const entry = content[index];
    if (entry.group) {
      if (!entry.group.visible) continue;
      if (!isolatedGroup(entry.group)) drawStack(context, entry.content, frame, workspace, depth);
      else if (entry.group.opacity !== 0) drawIsolatedGroup(context, entry, frame, workspace, depth);
      continue;
    }
    const layer = local(entry);
    const firstClipped = index + 1;
    if (!layer.adjustment) {
      while (content[index + 1]?.clipped && content[index + 1].groupId === layer.groupId) index++;
    }
    if (!layer.visible) continue;
    if (layer.adjustment) {
      adjustComposite(context, target, layer);
      continue;
    }
    if (!layer.opacity) continue;
    const clipped = index >= firstClipped ? content.slice(firstClipped, index + 1).filter(item => item.visible && item.opacity).map(local) : [];
    if (clipped.length) drawClippingGroup(context, target, layer, clipped);
    else drawRasterLayer(context, target, layer);
  }
}

export function composite(state, target) {
  const context = target.getContext('2d');
  context.clearRect(0, 0, target.width, target.height);
  const content = state.groups.length ? orderedGroupContents(state.groups, state.layers) : state.layers;
  let workspace;
  if (state.groups.some(isolatedGroup)) {
    const { depth } = measureGroups(content);
    const buffers = isolatedBuffers.get(target) ?? [];
    buffers.length = Math.min(buffers.length, depth);
    isolatedBuffers.set(target, buffers);
    workspace = { buffers, maxPixels: Math.floor(MAX_LAYER_PIXELS / Math.max(1, depth)) };
  } else isolatedBuffers.delete(target);
  drawStack(context, content, { x: 0, y: 0 }, workspace, 0);
  context.globalAlpha = 1;
  context.globalCompositeOperation = 'source-over';
}

export function compositeLayer(state, target, layer) {
  composite({ ...state, layers: [layer] }, target);
  if (!layer.clipped) return;
  const base = clippingBase(state.layers, state.layers.indexOf(layer));
  const matte = clippingBuffer(target, 'matte');
  if (base?.visible) drawRasterLayer(matte, target, base, base.opacity, 'source-over', 'none');
  maskWith(target.getContext('2d'), matte.canvas);
}

export function opaqueMask(surface) {
  const mask = canvas(surface.width, surface.height);
  const context = mask.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, mask.width, mask.height);
  return mask;
}

export function invertMask(mask) {
  const context = mask.getContext('2d');
  const image = context.getImageData(0, 0, mask.width, mask.height);
  for (let index = 0; index < image.data.length; index += 4) {
    image.data[index] = image.data[index + 1] = image.data[index + 2] = 255;
    image.data[index + 3] = 255 - image.data[index + 3];
  }
  context.putImageData(image, 0, 0);
}

export function stroke(surface, from, to, { color, size, erase, selection, layer }) {
  const context = surface.getContext('2d');
  context.save();
  useDocumentCoordinates(context, layer, selection);
  context.globalCompositeOperation = erase ? 'destination-out' : 'source-over';
  context.fillStyle = color;
  context.strokeStyle = color;
  context.lineWidth = size;
  context.lineCap = 'round';
  context.beginPath();
  if (from.x === to.x && from.y === to.y) {
    context.arc(to.x, to.y, size / 2, 0, Math.PI * 2);
    context.fill();
  } else {
    context.moveTo(from.x, from.y);
    context.lineTo(to.x, to.y);
    context.stroke();
  }
  context.restore();
}

export function cloneStroke(layer, source, offset, from, to, size, selection) {
  const context = layer.surface.getContext('2d');
  context.save();
  useDocumentCoordinates(context, layer, selection);
  const radius = size / 2;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const count = Math.max(1, Math.ceil(Math.hypot(dx, dy) / Math.max(1, radius * .4)));
  context.beginPath();
  for (let index = 1; index <= count; index++) {
    const x = from.x + dx * index / count;
    const y = from.y + dy * index / count;
    context.moveTo(x + radius, y);
    context.arc(x, y, radius, 0, Math.PI * 2);
  }
  context.clip();
  context.drawImage(source, offset.x, offset.y);
  context.restore();
}

function weightedRingColor(data, ring) {
  const channels = [0, 0, 0];
  let total = 0;
  for (const index of ring) {
    const alpha = data[index + 3];
    total += alpha;
    for (let channel = 0; channel < 3; channel++) channels[channel] += data[index + channel] * alpha;
  }
  return total ? channels.map(value => value / total) : null;
}

export function createHealingBrush(source, backdrop, size) {
  const radius = size / 2;
  const margin = Math.ceil(radius * 1.25) + 1;
  const side = margin * 2 + 1;
  const ring = [];
  const weights = new Float32Array(side * side);
  for (let y = -margin; y <= margin; y++) {
    for (let x = -margin; x <= margin; x++) {
      const distance = Math.hypot(x, y);
      const index = (y + margin) * side + x + margin;
      if (distance >= radius * .8 && distance <= radius * 1.25 + .5) ring.push(index * 4);
      weights[index] = Math.max(0, Math.min(1, (radius - distance + .5) / Math.max(1, radius * .4)));
    }
  }
  return {
    source: source.getContext('2d'), backdrop: backdrop.getContext('2d'),
    patch: canvas(side, side), side, margin, ring, weights, radius, spacing: Math.max(1, radius * .65),
  };
}

function spotSource(context, cx, cy, radius) {
  const margin = Math.ceil(radius * 4.6) + 2;
  const side = margin * 2 + 1;
  const patch = context.getImageData(cx - margin, cy - margin, side, side).data;
  const angle = Array.from({ length: 12 }, (_, index) => index * Math.PI / 6);
  const points = angle.map(value => [Math.cos(value), Math.sin(value)]);
  const read = (x, y) => 4 * ((Math.round(y) + margin) * side + Math.round(x) + margin);
  const reference = points.map(([x, y]) => read(x * radius * 1.15, y * radius * 1.15))
    .filter(index => patch[index + 3] >= 128);
  if (reference.length < 4) return null;
  const color = [0, 1, 2].map(channel => reference.reduce((sum, i) => sum + patch[i + channel], 0) / reference.length);
  // Prefer nearby patches whose center and immediate neighborhood resemble the target perimeter.
  let best = null;
  let lowest = Infinity;
  for (const distance of [2.25, 3.5]) {
    for (const [dx, dy] of points) {
      const x = Math.round(dx * radius * distance);
      const y = Math.round(dy * radius * distance);
      const indices = [read(x, y), ...points.filter((_, index) => index % 2 === 0)
        .map(([px, py]) => read(x + px * radius * .72, y + py * radius * .72))];
      if (indices.some(index => patch[index + 3] < 128)) continue;
      let score = distance * 12;
      for (const index of indices) {
        for (let channel = 0; channel < 3; channel++) score += (patch[index + channel] - color[channel]) ** 2;
      }
      if (score < lowest) {
        lowest = score;
        best = { x: cx + x, y: cy + y };
      }
    }
  }
  return best;
}

export function healStroke(layer, brush, offset, from, to, selection) {
  const { source, backdrop, patch, side, margin, ring, weights, spacing } = brush;
  const target = layer.surface.getContext('2d');
  const patchContext = patch.getContext('2d');
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / spacing));
  let painted = false;
  target.save();
  useDocumentCoordinates(target, layer, selection);
  for (let step = 1; step <= steps; step++) {
    const cx = from.x + dx * step / steps;
    const cy = from.y + dy * step / steps;
    const x = Math.floor(cx) - margin;
    const y = Math.floor(cy) - margin;
    const origin = offset ? { x: Math.floor(cx - offset.x), y: Math.floor(cy - offset.y) } :
      spotSource(backdrop, Math.floor(cx), Math.floor(cy), brush.radius);
    if (!origin) continue;
    const sample = source.getImageData(origin.x - margin, origin.y - margin, side, side);
    const destination = backdrop.getImageData(x, y, side, side);
    const fromColor = weightedRingColor(sample.data, ring);
    const toColor = weightedRingColor(destination.data, ring);
    const shift = fromColor && toColor ? toColor.map((value, index) => value - fromColor[index]) : [0, 0, 0];
    for (let index = 0; index < weights.length; index++) {
      const pixel = index * 4;
      sample.data[pixel + 3] *= weights[index];
      if (!sample.data[pixel + 3]) continue;
      for (let channel = 0; channel < 3; channel++) sample.data[pixel + channel] += shift[channel];
    }
    patchContext.putImageData(sample, 0, 0);
    target.drawImage(patch, x, y);
    painted = true;
  }
  target.restore();
  return painted;
}

export function brushCoverage(buffer, layer, from, to, settings, selection) {
  const { size, hardness, color } = settings;
  if (hardness === 100 && from.pressure === 1 && to.pressure === 1) {
    stroke(buffer, from, to, { color, size, erase: false, selection, layer });
    return;
  }
  const context = buffer.getContext('2d');
  context.save();
  useDocumentCoordinates(context, layer, selection);
  const distance = Math.hypot(to.x - from.x, to.y - from.y);
  const spacing = Math.max(.5, size * Math.min(from.pressure, to.pressure) * .16);
  const steps = Math.max(1, Math.ceil(distance / spacing));
  for (let step = 1; step <= steps; step++) {
    const ratio = step / steps;
    const x = from.x + (to.x - from.x) * ratio;
    const y = from.y + (to.y - from.y) * ratio;
    const radius = Math.max(.25, size * (from.pressure + (to.pressure - from.pressure) * ratio) / 2);
    if (hardness === 100) {
      context.fillStyle = color;
    } else {
      const gradient = context.createRadialGradient(x, y, 0, x, y, radius);
      gradient.addColorStop(hardness / 100, color);
      gradient.addColorStop(1, color + '00');
      context.fillStyle = gradient;
    }
    context.beginPath();
    context.arc(x, y, radius, 0, Math.PI * 2);
    context.fill();
  }
  context.restore();
}

export function applyBrushCoverage(target, original, buffer, opacity, erase) {
  const context = target.getContext('2d');
  context.clearRect(0, 0, target.width, target.height);
  context.drawImage(original, 0, 0);
  context.save();
  context.globalAlpha = opacity / 100;
  context.globalCompositeOperation = erase ? 'destination-out' : 'source-over';
  context.drawImage(buffer, 0, 0);
  context.restore();
}

export function applyTonalBrush(layer, original, coverage, from, to, settings) {
  const inverse = inverseMatrix(layerMatrix(layer));
  const begin = mapPoint(inverse, from.x, from.y);
  const end = mapPoint(inverse, to.x, to.y);
  const radius = settings.size / 2;
  const horizontal = radius * Math.hypot(inverse.a, inverse.c) + 2;
  const vertical = radius * Math.hypot(inverse.b, inverse.d) + 2;
  const x = Math.max(0, Math.floor(Math.min(begin.x, end.x) - horizontal));
  const y = Math.max(0, Math.floor(Math.min(begin.y, end.y) - vertical));
  const right = Math.min(original.width, Math.ceil(Math.max(begin.x, end.x) + horizontal));
  const bottom = Math.min(original.height, Math.ceil(Math.max(begin.y, end.y) + vertical));
  if (right <= x || bottom <= y) return false;

  const image = original.getContext('2d').getImageData(x, y, right - x, bottom - y);
  const mask = coverage.getContext('2d').getImageData(x, y, right - x, bottom - y).data;
  const { data } = image;
  const exposure = settings.strength / 100;
  let changed = false;
  for (let index = 0; index < data.length; index += 4) {
    if (!data[index + 3] || !mask[index + 3]) continue;
    const luminance = (data[index] * .2126 + data[index + 1] * .7152 + data[index + 2] * .0722) / 255;
    const weight = settings.range === 'shadows' ? (1 - luminance) ** 2 :
      settings.range === 'highlights' ? luminance ** 2 :
      settings.range === 'midtones' ? 4 * luminance * (1 - luminance) : 1;
    const amount = exposure * weight * mask[index + 3] / 255;
    for (let channel = index; channel < index + 3; channel++) {
      const value = data[channel];
      const destination = settings.tonal === 'dodge' ? 255 : 0;
      data[channel] = value + (destination - value) * amount;
      if (data[channel] !== value) changed = true;
    }
  }
  if (changed) layer.surface.getContext('2d').putImageData(image, x, y);
  return changed;
}

export function useDocumentCoordinates(context, layer, selection) {
  useMatrix(context, inverseMatrix(layerMatrix(layer)));
  if (!selection) return;
  selectionPath(context, selection);
  context.clip();
}

export function selectionPath(context, { x, y, width, height, kind, points, runs, runX, runY }) {
  context.beginPath();
  if (kind === 'ellipse') {
    context.ellipse(x + width / 2, y + height / 2, width / 2, height / 2, 0, 0, 2 * Math.PI);
  } else if (kind === 'lasso') {
    context.moveTo(points[0].x, points[0].y);
    for (const point of points.slice(1)) context.lineTo(point.x, point.y);
    context.closePath();
  } else if (kind === 'combined') {
    for (let index = 0; index < runs.length; index += 4) {
      context.rect(runX + runs[index], runY + runs[index + 1], runs[index + 2], runs[index + 3]);
    }
  } else {
    context.rect(x, y, width, height);
  }
}

export function combineSelections(previous, next, mode) {
  if (mode === 'replace' || !previous) return mode === 'subtract' || mode === 'intersect' ? null : next;
  if (!next) return mode === 'intersect' ? null : previous;
  const x = Math.min(previous.x, next.x);
  const y = Math.min(previous.y, next.y);
  const right = Math.max(previous.x + previous.width, next.x + next.width);
  const bottom = Math.max(previous.y + previous.height, next.y + next.height);
  const width = right - x;
  const height = bottom - y;
  const first = canvas(width, height);
  const second = canvas(width, height);
  for (const [mask, shape] of [[first, previous], [second, next]]) {
    const context = mask.getContext('2d', { willReadFrequently: mask === first });
    context.translate(-x, -y);
    selectionPath(context, shape);
    context.fill();
    context.setTransform(1, 0, 0, 1, 0, 0);
  }
  const context = first.getContext('2d');
  context.globalCompositeOperation = { add: 'source-over', subtract: 'destination-out', intersect: 'destination-in' }[mode];
  context.drawImage(second, 0, 0);
  const data = context.getImageData(0, 0, width, height).data;
  return selectionFromCoverage(x, y, width, height, pixel => data[pixel * 4 + 3] >= 128);
}

export function resizeSelection(selection, documentWidth, documentHeight, radius, grows) {
  const x = Math.max(0, selection.x - radius);
  const y = Math.max(0, selection.y - radius);
  const width = Math.min(documentWidth, selection.x + selection.width + radius) - x;
  const height = Math.min(documentHeight, selection.y + selection.height + radius) - y;
  const mask = canvas(width, height);
  const context = mask.getContext('2d', { willReadFrequently: true });
  context.translate(-x, -y);
  selectionPath(context, selection);
  context.fill();
  const { data } = context.getImageData(0, 0, width, height);
  const coverage = new Uint8Array(width * height);
  for (let index = 0; index < coverage.length; index++) coverage[index] = data[index * 4 + 3] >= 128 ? 255 : 0;
  const changed = changeCoverage(coverage, width, height, radius, grows);
  return selectionFromCoverage(x, y, width, height, index => changed[index] !== 0);
}

export function selectionMask(selection) {
  const mask = canvas(selection.width, selection.height);
  const context = mask.getContext('2d', { willReadFrequently: true });
  context.translate(-selection.x, -selection.y);
  selectionPath(context, selection);
  context.fill();
  return mask;
}

export function selectionFromMask({ x, y, mask }) {
  const { width, height } = mask;
  const { data } = mask.getContext('2d').getImageData(0, 0, width, height);
  return selectionFromCoverage(x, y, width, height, index => data[index * 4 + 3] >= 128);
}

export function shiftSelectionMasks(selections, dx, dy, width, height) {
  return selections.flatMap(entry => {
    const sourceX = entry.x + dx;
    const sourceY = entry.y + dy;
    const x = Math.max(0, sourceX);
    const y = Math.max(0, sourceY);
    const right = Math.min(width, sourceX + entry.mask.width);
    const bottom = Math.min(height, sourceY + entry.mask.height);
    if (x >= right || y >= bottom) return [];
    if (x === sourceX && y === sourceY && right - x === entry.mask.width && bottom - y === entry.mask.height) {
      return [{ ...entry, x, y }];
    }
    const mask = canvas(right - x, bottom - y);
    mask.getContext('2d', { willReadFrequently: true }).drawImage(entry.mask, sourceX - x, sourceY - y);
    return [{ ...entry, x, y, mask }];
  });
}

function selectionRegion(surface, selection, matrix) {
  const { width, height } = surface;
  if (!selection) return { left: 0, top: 0, right: width, bottom: height };
  const { x, y } = selection;
  const endX = x + selection.width;
  const endY = y + selection.height;
  const inverse = inverseMatrix(matrix);
  const corners = [mapPoint(inverse, x, y), mapPoint(inverse, endX, y),
    mapPoint(inverse, x, endY), mapPoint(inverse, endX, endY)];
  const xs = corners.map(point => point.x);
  const ys = corners.map(point => point.y);
  const left = Math.max(0, Math.floor(Math.min(...xs)));
  const top = Math.max(0, Math.floor(Math.min(...ys)));
  const right = Math.min(width, Math.ceil(Math.max(...xs)));
  const bottom = Math.min(height, Math.ceil(Math.max(...ys)));
  if (selection.kind && right > left && bottom > top) {
    const region = canvas(right - left, bottom - top);
    const context = region.getContext('2d', { willReadFrequently: true });
    context.translate(-left, -top);
    useMatrix(context, inverse);
    selectionPath(context, selection);
    context.fill();
    const alpha = context.getImageData(0, 0, region.width, region.height).data;
    return {
      left, top, right, bottom,
      contains: (column, row) => alpha[((row - top) * region.width + column - left) * 4 + 3] >= 128,
    };
  }
  return {
    left, top, right, bottom,
    contains(column, row) {
      const centerX = column + .5;
      const centerY = row + .5;
      const px = matrix.a * centerX + matrix.c * centerY + matrix.e;
      const py = matrix.b * centerX + matrix.d * centerY + matrix.f;
      return px >= x && px < endX && py >= y && py < endY;
    },
  };
}

export function flood(surface, position, color, selection, layer) {
  const { width, height } = surface;
  const matrix = layerMatrix(layer);
  const point = mapPoint(inverseMatrix(matrix), position.x, position.y);
  const x = Math.floor(point.x);
  const y = Math.floor(point.y);
  const { left, top, right, bottom, contains } = selectionRegion(surface, selection, matrix);
  if (x < left || x >= right || y < top || y >= bottom) return false;
  if (contains && !contains(x, y)) return false;
  const context = surface.getContext('2d');
  const image = context.getImageData(0, 0, width, height);
  const pixels = new Uint32Array(image.data.buffer);
  const rgb = Number.parseInt(color.slice(1), 16);
  const replacement = new Uint32Array(new Uint8Array([rgb >> 16, rgb >> 8, rgb, 255]).buffer)[0];
  const first = y * width + x;
  const target = pixels[first];
  if (target === replacement) return false;
  const queue = new Uint32Array((right - left) * (bottom - top));
  let tail = 0;
  function visit(index) {
    if (pixels[index] === target && (!contains || contains(index % width, Math.floor(index / width)))) {
      pixels[index] = replacement;
      queue[tail++] = index;
    }
  }
  visit(first);
  for (let head = 0; head < tail; head++) {
    const index = queue[head];
    const column = index % width;
    const row = Math.floor(index / width);
    if (column > left) visit(index - 1);
    if (column + 1 < right) visit(index + 1);
    if (row > top) visit(index - width);
    if (row + 1 < bottom) visit(index + width);
  }
  context.putImageData(image, 0, 0);
  return true;
}

export function adjust(surface, effect, brightness, contrast, selection, layer) {
  const { left: x, top: y, right, bottom, contains } = selectionRegion(surface, selection, layerMatrix(layer));
  if (right <= x || bottom <= y) return false;
  const context = surface.getContext('2d');
  const image = context.getImageData(x, y, right - x, bottom - y);
  const { data } = image;
  const factor = (100 + contrast) / (100 - contrast * 0.8);
  for (let index = 0; index < data.length; index += 4) {
    const pixel = index / 4;
    if (contains && !contains(x + pixel % image.width, y + Math.floor(pixel / image.width))) continue;
    if (effect === 'grayscale') {
      const value = data[index] * .2126 + data[index + 1] * .7152 + data[index + 2] * .0722;
      data[index] = data[index + 1] = data[index + 2] = value;
      continue;
    }
    for (let channel = index; channel < index + 3; channel++) {
      data[channel] = effect === 'invert' ? 255 - data[channel] : (data[channel] - 128) * factor + 128 + brightness * 2.55;
    }
  }
  context.putImageData(image, x, y);
  return true;
}

export function filterPixels(surface, effect, amount, selection, layer) {
  const { left, top, right, bottom, contains } = selectionRegion(surface, selection, layerMatrix(layer));
  if (right <= left || bottom <= top) return false;
  const context = surface.getContext('2d');
  const output = context.getImageData(left, top, right - left, bottom - top);
  const pad = effect === 'saturation' ? 0 : 1;
  const sourceX = Math.max(0, left - pad);
  const sourceY = Math.max(0, top - pad);
  const source = pad ? context.getImageData(sourceX, sourceY,
    Math.min(surface.width, right + pad) - sourceX, Math.min(surface.height, bottom + pad) - sourceY) : null;
  const weights = effect === 'blur' ? [1, 2, 1, 2, 4, 2, 1, 2, 1] : [0, -1, 0, -1, 5, -1, 0, -1, 0];
  const channels = new Float64Array(3);

  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      if (contains && !contains(x, y)) continue;
      const index = ((y - top) * output.width + x - left) * 4;
      const data = output.data;
      if (effect === 'saturation') {
        const light = data[index] * .2126 + data[index + 1] * .7152 + data[index + 2] * .0722;
        for (let channel = 0; channel < 3; channel++) {
          data[index + channel] = light + (data[index + channel] - light) * (1 + amount / 100);
        }
        continue;
      }
      if (effect === 'sharpen' && data[index + 3] === 0) continue;
      channels.fill(0);
      let alpha = 0;
      for (let row = -1; row <= 1; row++) {
        const sy = Math.max(0, Math.min(surface.height - 1, y + row)) - sourceY;
        for (let column = -1; column <= 1; column++) {
          const sx = Math.max(0, Math.min(surface.width - 1, x + column)) - sourceX;
          const i = (sy * source.width + sx) * 4;
          const weight = weights[(row + 1) * 3 + column + 1];
          const coverage = source.data[i + 3] / 255;
          if (effect === 'blur') alpha += weight * coverage;
          for (let channel = 0; channel < 3; channel++) {
            const center = data[index + channel];
            channels[channel] += weight * (source.data[i + channel] * coverage +
              (effect === 'sharpen' ? center * (1 - coverage) : 0));
          }
        }
      }
      for (let channel = 0; channel < 3; channel++) {
        data[index + channel] = effect === 'blur' ? (alpha > 0 ? channels[channel] / alpha : 0) : channels[channel];
      }
      if (effect === 'blur') data[index + 3] = alpha / 16 * 255;
    }
  }
  context.putImageData(output, left, top);
  return true;
}

export function maskFromSelection(layer, selection, radius) {
  const mask = canvas(layer.surface.width, layer.surface.height);
  const context = mask.getContext('2d', { willReadFrequently: Boolean(radius) });
  context.save();
  useDocumentCoordinates(context, layer);
  selectionPath(context, selection);
  context.fillStyle = '#fff';
  context.fill();
  context.restore();
  const horizontalRadius = Math.round(radius / layer.scale);
  const verticalRadius = Math.round(radius / (layer.scaleY ?? layer.scale));
  if (!horizontalRadius && !verticalRadius) return mask;

  const { width, height } = mask;
  const image = context.getImageData(0, 0, width, height);
  const { data } = image;
  const horizontal = new Float32Array(width * height);
  const horizontalSpan = 2 * horizontalRadius + 1;
  const verticalSpan = 2 * verticalRadius + 1;
  for (let y = 0; y < height; y++) {
    const offset = y * width;
    let sum = 0;
    for (let x = 0; x <= horizontalRadius && x < width; x++) sum += data[(offset + x) * 4 + 3];
    for (let x = 0; x < width; x++) {
      horizontal[offset + x] = sum / horizontalSpan;
      if (x >= horizontalRadius) sum -= data[(offset + x - horizontalRadius) * 4 + 3];
      if (x + horizontalRadius + 1 < width) sum += data[(offset + x + horizontalRadius + 1) * 4 + 3];
    }
  }
  for (let x = 0; x < width; x++) {
    let sum = 0;
    for (let y = 0; y <= verticalRadius && y < height; y++) sum += horizontal[y * width + x];
    for (let y = 0; y < height; y++) {
      const index = (y * width + x) * 4;
      data[index] = data[index + 1] = data[index + 2] = 255;
      data[index + 3] = sum / verticalSpan;
      if (y >= verticalRadius) sum -= horizontal[(y - verticalRadius) * width + x];
      if (y + verticalRadius + 1 < height) sum += horizontal[(y + verticalRadius + 1) * width + x];
    }
  }
  context.putImageData(image, 0, 0);
  return mask;
}
