import { inverseMatrix, layerBounds, layerMatrix, mapPoint, useMatrix } from './geometry.js';
import { hasTone, tonalCoverageWeight, toneTable, validTone } from './tone.js';
import { isolatedGroup, orderedGroupContents } from './groups.js';
import { hasHsl, hslOperation, validHsl } from './hsl.js';
import { balanceOperation, hasBalance, validBalance } from './balance.js';
import { activeStyle, hasForegroundStyle, hasOuterStyle, strokeRadius, styleFrame } from './styles.js';
import { changeCoverage, paintStroke } from './stroke.js';
import { paintBevel } from './bevel.js';
import { activeFilters, applyFilters } from './filters.js';
import { clippingBase } from './clipping.js';
import { vectorPath } from './vector.js';
import { coverageBounds, selectionFromCoverage } from './selection.js';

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

function maskedSurface(layer, target, source, output = null) {
  let buffer = output ?? compositeBuffers.get(target);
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

function filteredSurface(layer, target, output = null) {
  const source = layer.surface;
  let buffer = output ?? filterBuffers.get(target);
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

function styleBuffer(target, key, width, height, options, output = null) {
  let surface = output;
  if (!surface) {
    let buffers = styleBuffers.get(target);
    if (!buffers) styleBuffers.set(target, buffers = {});
    surface = buffers[key] ??= canvas(width, height);
  }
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

export function drawOuterEffects(context, source, style, x, y, target = context.canvas) {
  for (const effect of [style?.shadow, style?.glow]) {
    if (activeStyle(effect)) drawShadow(context, source, effect, x, y, true);
  }
  const radius = strokeRadius(style?.stroke, 'outside');
  if (radius) drawLayerStroke(context, target, source, style.stroke, radius, true, x, y);
}

function drawStyleForeground(context, target, source, style, gradientFrame = null) {
  const { width, height } = source;
  const { color, gradient } = style;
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
    const frame = gradientFrame ?? { x: 0, y: 0, width, height };
    const span = (Math.abs(dx) * frame.width + Math.abs(dy) * frame.height) / 2;
    const cx = frame.x + frame.width / 2;
    const cy = frame.y + frame.height / 2;
    const paint = context.createLinearGradient(cx - span * dx, cy - span * dy, cx + span * dx, cy + span * dy);
    paint.addColorStop(0, gradient.color);
    paint.addColorStop(1, gradient.endColor);
    context.save();
    context.globalAlpha = gradient.opacity / 100;
    context.fillStyle = paint;
    context.fillRect(0, 0, width, height);
    context.restore();
  }
  drawInnerEffects(context, source, style, target);
}

export function drawInnerEffects(context, source, { inner, stroke, bevel }, target = context.canvas) {
  const { width, height } = source;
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

function drawStyled(context, target, source, style, mode, gradientFrame = null, cache = null, inputs = null) {
  if (mode === 'foreground') {
    drawStyleForeground(context, target, source, style);
    return;
  }
  const hasBody = mode === 'full' && hasForegroundStyle(style);
  const renderBody = output => {
    if (!hasBody) return source;
    const foreground = styleBuffer(target, 'body', source.width, source.height, undefined, output);
    foreground.drawImage(source, 0, 0);
    foreground.save();
    foreground.globalCompositeOperation = 'source-atop';
    drawStyleForeground(foreground, target, source, style, gradientFrame);
    foreground.restore();
    return foreground.canvas;
  };
  const outer = [style?.shadow, style?.glow].filter(activeStyle);
  const strokeWidth = strokeRadius(style?.stroke, 'outside');
  if (!outer.length && !strokeWidth) {
    if (mode !== 'full') return;
    const body = cache && hasBody ? cache.read('style-body', inputs, source.width, source.height, renderBody) :
      renderBody(null);
    context.drawImage(body, 0, 0);
    return;
  }
  const { x, y, width, height } = styleFrame(source.width, source.height, style);
  const renderFrame = output => {
    const frame = styleBuffer(target, 'frame', width, height, undefined, output);
    if (outer.length === 1 && !strokeWidth && mode === 'full' && !hasBody) {
      drawShadow(frame, source, outer[0], -x, -y, false);
    } else {
      drawOuterEffects(frame, source, style, -x, -y, target);
      if (mode === 'full') frame.drawImage(renderBody(null), -x, -y);
    }
    return frame.canvas;
  };
  const result = cache ? cache.read(`style-${mode}`, inputs, width, height, renderFrame) : renderFrame(null);
  context.drawImage(result, x, y);
}

function drawRasterLayer(context, target, layer, cache, alpha = layer.opacity, mode = layer.blend, style = 'full') {
  if (!alpha) return;
  context.save();
  context.globalAlpha = alpha;
  context.globalCompositeOperation = mode;
  const { surface } = layer;
  const filters = activeFilters(layer.filters) ? layer.filters : null;
  const mask = layer.maskEnabled ? layer.mask : null;
  const vector = layer.vectorMask?.enabled ? layer.vectorMask : null;
  const { width, height } = surface;
  let filtered = surface;
  if (filters) {
    filtered = cache ? cache.read('filter', [surface, filters], width, height,
      output => filteredSurface(layer, target, output)) : filteredSurface(layer, target);
  }
  let source = filtered;
  if (mask || vector) {
    source = cache ? cache.read('mask', [surface, filters, mask, vector], width, height,
      output => maskedSurface(layer, target, filtered, output)) : maskedSurface(layer, target, filtered);
  }
  useMatrix(context, layerMatrix(layer));
  if (style === 'none' || !layer.style) context.drawImage(source, 0, 0);
  else drawStyled(context, target, source, layer.style, style, null, cache,
    cache ? [surface, filters, mask, vector, layer.style] : null);
  context.restore();
}

function rasterStylePart(layer, frame, mode) {
  const surface = canvas(frame.width, frame.height);
  const local = { ...layer, x: -frame.x, y: -frame.y, rotation: 0, scale: 1, scaleY: null,
    skew: 0, flipX: false, flipY: false };
  const context = surface.getContext('2d', { willReadFrequently: mode === 'foreground' });
  drawRasterLayer(context, surface, local, null, 1, 'source-over', mode);
  return surface;
}

export function rasterOuterStyle(layer) {
  const frame = styleFrame(layer.surface.width, layer.surface.height, layer.style);
  return { frame, surface: rasterStylePart(layer, frame, 'outer') };
}

export function rasterInnerStyle(layer) {
  const { inner, bevel, stroke } = layer.style;
  const { width, height } = layer.surface;
  return rasterStylePart({ ...layer, style: { inner, bevel, stroke } }, { x: 0, y: 0, width, height }, 'foreground');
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

function drawClippingGroup(context, target, base, clipped, workspace, local) {
  const { cache, deferredLayers } = workspace;
  const content = clippingBuffer(target, 'content');
  drawRasterLayer(content, target, base, cache, 1, 'source-over', 'none');
  const blendColors = clipped.some(layer => layer.blend !== 'source-over');
  if (blendColors) {
    const matte = clippingBuffer(target, 'matte');
    matte.drawImage(content.canvas, 0, 0);
    // Blend on opaque colors and restore the base alpha once after the stack.
    const image = content.getImageData(0, 0, target.width, target.height);
    for (let index = 3; index < image.data.length; index += 4) image.data[index] = 255;
    content.putImageData(image, 0, 0);
  }
  for (const entry of clipped) {
    if (deferredLayers?.has(entry)) continue;
    const layer = local(entry);
    if (layer.adjustment) adjustComposite(content, target, layer);
    else drawRasterLayer(content, target, layer, cache, layer.opacity, blendColors ? layer.blend : 'source-atop');
  }
  const matte = clippingBuffers.get(target).matte;
  if (blendColors) maskWith(content, matte);
  if (hasForegroundStyle(base.style)) drawRasterLayer(content, target, base, cache, 1, 'source-atop', 'foreground');
  let result = content.canvas;
  if (hasOuterStyle(base.style)) {
    const styled = clippingBuffer(target, 'matte');
    drawRasterLayer(styled, target, base, cache, 1, 'source-over', 'background');
    styled.drawImage(result, 0, 0);
    result = styled.canvas;
  }
  context.save();
  context.globalAlpha = base.opacity;
  context.globalCompositeOperation = base.blend;
  context.drawImage(result, 0, 0);
  context.restore();
}

export function maskedGroupBounds(bounds, group) {
  const mask = group.mask?.enabled ? group.mask : null;
  return !mask ? bounds : {
    left: Math.max(bounds.left, mask.x), top: Math.max(bounds.top, mask.y),
    right: Math.min(bounds.right, mask.x + mask.surface.width),
    bottom: Math.min(bounds.bottom, mask.y + mask.surface.height),
  };
}

function expandedGroupBounds(bounds, style) {
  const frame = styleFrame(bounds.right - bounds.left, bounds.bottom - bounds.top, style);
  const left = bounds.left + frame.x;
  const top = bounds.top + frame.y;
  return { left, top, right: left + frame.width, bottom: top + frame.height };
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
      const group = entry.group;
      if (!group.visible || group.opacity === 0) continue;
      bounds = measureGroups(entry.content);
      entry.bounds = bounds;
      if (bounds.right > bounds.left && bounds.bottom > bounds.top) {
        depth = Math.max(depth, bounds.depth + Number(isolatedGroup(group)));
        if (hasForegroundStyle(group.style) || hasOuterStyle(group.style)) {
          const masked = maskedGroupBounds(bounds, group);
          if (masked.left >= masked.right || masked.top >= masked.bottom) continue;
          entry.styleBounds = masked;
          bounds = expandedGroupBounds(masked, group.style);
        }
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

export function styleHalo(style) {
  const outer = styleFrame(0, 0, style);
  const inner = activeStyle(style.inner) ? style.inner : null;
  const innerRadius = inner ? inner.blur * 2 + Math.max(Math.abs(inner.offsetX), Math.abs(inner.offsetY)) + 2 : 0;
  const bevelRadius = activeStyle(style.bevel) ? style.bevel.size + 1 : 0;
  return Math.ceil(Math.max(-outer.x, -outer.y, outer.x + outer.width, outer.y + outer.height,
    innerRadius, bevelRadius, strokeRadius(style.stroke, 'inside'))) + 1;
}

function drawStyledGroup(context, node, frame, workspace, depth) {
  const { group, styleBounds } = node;
  const style = group.style;
  const mask = group.mask?.enabled ? group.mask : null;
  const bounds = expandedGroupBounds(styleBounds, style);
  const viewport = groupViewport(context, frame, workspace.artboards.get(group.id));
  const x = Math.max(viewport.left, Math.floor(bounds.left) - 1);
  const y = Math.max(viewport.top, Math.floor(bounds.top) - 1);
  const right = Math.min(viewport.right, Math.ceil(bounds.right) + 1);
  const bottom = Math.min(viewport.bottom, Math.ceil(bounds.bottom) + 1);
  if (x >= right || y >= bottom) return;
  const pad = styleHalo(style);
  const step = Math.max(32, Math.min(1024, Math.floor(Math.sqrt(workspace.maxPixels)) - 2 * pad));
  const buffer = workspace.buffers[depth] ??= canvas(1, 1);
  context.save();
  context.globalAlpha = group.opacity ?? 1;
  context.globalCompositeOperation = group.blend;
  for (let top = y; top < bottom; top += step) {
    for (let left = x; left < right; left += step) {
      const width = Math.min(step, right - left);
      const height = Math.min(step, bottom - top);
      const tile = { x: left - pad, y: top - pad };
      if (buffer.width !== width + 2 * pad) buffer.width = width + 2 * pad;
      if (buffer.height !== height + 2 * pad) buffer.height = height + 2 * pad;
      const paint = buffer.getContext('2d');
      paint.clearRect(0, 0, buffer.width, buffer.height);
      drawStack(paint, node.content, tile, workspace, depth + 1);
      if (mask) {
        paint.save();
        paint.globalCompositeOperation = 'destination-in';
        paint.drawImage(mask.surface, mask.x - tile.x, mask.y - tile.y);
        paint.restore();
      }
      const result = styleBuffer(buffer, 'group-style', buffer.width, buffer.height);
      const gradientFrame = {
        x: styleBounds.left - tile.x, y: styleBounds.top - tile.y,
        width: styleBounds.right - styleBounds.left, height: styleBounds.bottom - styleBounds.top,
      };
      drawStyled(result, buffer, buffer, style, 'full', gradientFrame);
      context.drawImage(result.canvas, pad, pad, width, height, left - frame.x, top - frame.y, width, height);
    }
  }
  context.restore();
}

function groupViewport(context, frame, board) {
  const right = frame.x + context.canvas.width;
  const bottom = frame.y + context.canvas.height;
  return board ? {
    left: Math.max(frame.x, board.x), top: Math.max(frame.y, board.y),
    right: Math.min(right, board.x + board.width), bottom: Math.min(bottom, board.y + board.height),
  } : { left: frame.x, top: frame.y, right, bottom };
}

function drawIsolatedGroup(context, node, frame, workspace, depth) {
  if (node.styleBounds) {
    drawStyledGroup(context, node, frame, workspace, depth);
    return;
  }
  const bounds = node.bounds;
  if (!bounds || bounds.left >= bounds.right || bounds.top >= bounds.bottom) return;
  const mask = node.group.mask?.enabled ? node.group.mask : null;
  const viewport = groupViewport(context, frame, workspace.artboards.get(node.group.id));
  const x = Math.max(viewport.left, Math.floor(bounds.left) - 1, mask?.x ?? -Infinity);
  const y = Math.max(viewport.top, Math.floor(bounds.top) - 1, mask?.y ?? -Infinity);
  const right = Math.min(viewport.right, Math.ceil(bounds.right) + 1, mask ? mask.x + mask.surface.width : Infinity);
  const bottom = Math.min(viewport.bottom, Math.ceil(bounds.bottom) + 1,
    mask ? mask.y + mask.surface.height : Infinity);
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
    if (!layer.visible || workspace.deferredLayers?.has(entry)) continue;
    if (layer.adjustment) {
      adjustComposite(context, target, layer);
      continue;
    }
    if (!layer.opacity) continue;
    const clipped = index >= firstClipped ? content.slice(firstClipped, index + 1)
      .filter(item => item.visible && item.opacity) : [];
    if (clipped.length) drawClippingGroup(context, target, layer, clipped, workspace, local);
    else drawRasterLayer(context, target, layer, workspace.cache);
  }
}

export function composite(state, target, cache = null) {
  compositeRegion(state, target, { x: 0, y: 0 }, cache);
}

export function compositeRegion(state, target, frame, cache = null) {
  const context = target.getContext('2d');
  context.clearRect(0, 0, target.width, target.height);
  const content = state.groups.length ? orderedGroupContents(state.groups, state.layers) : state.layers;
  const workspace = { cache, deferredLayers: state.deferredLayers };
  if (state.groups.some(isolatedGroup)) {
    const { depth } = measureGroups(content);
    const buffers = isolatedBuffers.get(target) ?? [];
    buffers.length = Math.min(buffers.length, depth);
    isolatedBuffers.set(target, buffers);
    workspace.buffers = buffers;
    workspace.maxPixels = Math.floor(MAX_LAYER_PIXELS / Math.max(1, depth));
    workspace.artboards = new Map((state.artboards ?? []).map(board => [board.groupId, board]));
  } else isolatedBuffers.delete(target);
  drawStack(context, content, frame, workspace, 0);
  context.globalAlpha = 1;
  context.globalCompositeOperation = 'source-over';
}

export function compositeLayer(state, target, layer, frame = { x: 0, y: 0 }) {
  compositeRegion({ ...state, layers: [layer] }, target, frame);
  if (!layer.clipped) return;
  const base = clippingBase(state.layers, state.layers.indexOf(layer));
  const matte = clippingBuffer(target, 'matte');
  if (base?.visible) {
    const local = { ...base, x: base.x - frame.x, y: base.y - frame.y };
    drawRasterLayer(matte, target, local, null, base.opacity, 'source-over', 'none');
  }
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

function cloneDabPath(context, from, to, radius) {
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
}

export function cloneStroke(layer, source, offset, from, to, size, selection) {
  const radius = size / 2;
  paintSelection(layer.surface, layer, selection, context => {
    context.save();
    cloneDabPath(context, from, to, radius);
    context.clip();
    context.drawImage(source, offset.x, offset.y);
    context.restore();
  }, 'source-over', strokeArea(from, to, radius + 1));
}

export function cloneCoverage(layer, from, to, size, selection) {
  const radius = size / 2;
  const area = strokeArea(from, to, radius + 1);
  return retouchCoverage(layer, area, selection, context => {
    cloneDabPath(context, from, to, radius);
    context.fill();
  });
}

export function retouchCoverage(layer, area, selection, draw) {
  const { left: x, top: y, right, bottom } = layerRasterBounds(layer, area);
  const width = right - x;
  const height = bottom - y;
  if (width <= 0 || height <= 0) return null;
  const context = canvas(width, height).getContext('2d', { willReadFrequently: true });
  context.translate(-x, -y);
  useDocumentCoordinates(context, layer, selection);
  draw(context);
  if (selection?.mask) {
    context.globalCompositeOperation = 'destination-in';
    drawSelectionMask(context, selection);
  }
  return { x, y, width, height, data: context.getImageData(0, 0, width, height).data };
}

export function weightedRingColor(data, ring) {
  const channels = [0, 0, 0];
  let total = 0;
  for (const index of ring) {
    const alpha = data[index + 3];
    total += alpha;
    for (let channel = 0; channel < 3; channel++) channels[channel] += data[index + channel] * alpha;
  }
  return total ? channels.map(value => value / total) : null;
}

export function healingFootprint(size) {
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
  return { side, margin, ring, weights, radius, spacing: Math.max(1, radius * .65) };
}

export function createHealingBrush(source, backdrop, size) {
  const footprint = healingFootprint(size);
  return { ...footprint, source: source.getContext('2d'), backdrop: backdrop.getContext('2d'),
    patch: canvas(footprint.side, footprint.side) };
}

export function* healingDabs(from, to, spacing) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / spacing));
  for (let step = 1; step <= steps; step++) {
    yield { x: from.x + dx * step / steps, y: from.y + dy * step / steps };
  }
}

const spotDirections = Array.from({ length: 12 }, (_, index) => {
  const angle = index * Math.PI / 6;
  return [Math.cos(angle), Math.sin(angle)];
});
const spotRing = spotDirections.filter((_, index) => index % 2 === 0);

export function spotSearchMargin(radius) {
  return Math.ceil(radius * 4.6) + 2;
}

export function findSpotOffset({ data, width, height }, cx, cy, radius) {
  const floating = data instanceof Float32Array;
  const threshold = floating ? .5 : 128;
  const distancePenalty = floating ? 12 / (255 * 255) : 12;
  const read = (x, y) => {
    const column = cx + Math.round(x);
    const row = cy + Math.round(y);
    if (column < 0 || row < 0 || column >= width || row >= height) return -1;
    return (row * width + column) * 4;
  };
  const opaque = index => index >= 0 && data[index + 3] >= threshold;
  const reference = spotDirections.map(([x, y]) => read(x * radius * 1.15, y * radius * 1.15)).filter(opaque);
  if (reference.length < 4) return null;
  const color = [0, 1, 2].map(channel => reference.reduce((sum, i) => sum + data[i + channel], 0) / reference.length);
  // Prefer nearby patches whose center and immediate neighborhood resemble the target perimeter.
  let best = null;
  let lowest = Infinity;
  for (const distance of [2.25, 3.5]) {
    for (const [dx, dy] of spotDirections) {
      const x = Math.round(dx * radius * distance);
      const y = Math.round(dy * radius * distance);
      const indices = [read(x, y), ...spotRing
        .map(([px, py]) => read(x + px * radius * .72, y + py * radius * .72))];
      if (!indices.every(opaque)) continue;
      let score = distance * distancePenalty;
      for (const index of indices) {
        for (let channel = 0; channel < 3; channel++) score += (data[index + channel] - color[channel]) ** 2;
      }
      if (score < lowest) {
        lowest = score;
        best = { x, y };
      }
    }
  }
  return best;
}

function spotSource(context, cx, cy, radius) {
  const margin = spotSearchMargin(radius);
  const side = margin * 2 + 1;
  const patch = context.getImageData(cx - margin, cy - margin, side, side);
  const offset = findSpotOffset(patch, margin, margin, radius);
  return offset && { x: cx + offset.x, y: cy + offset.y };
}

export function healStroke(layer, brush, offset, from, to, selection) {
  const { source, backdrop, patch, side, margin, ring, weights, spacing } = brush;
  const patchContext = patch.getContext('2d');
  let painted = false;
  paintSelection(layer.surface, layer, selection, target => {
    for (const { x: cx, y: cy } of healingDabs(from, to, spacing)) {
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
  }, 'source-over', strokeArea(from, to, margin + 1));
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

export function applyBrushCoverage(target, original, buffer, opacity, erase, matte) {
  if (matte) {
    const { x, y, surface } = matte;
    const masked = matte.buffer ??= canvas(surface.width, surface.height);
    const paint = masked.getContext('2d');
    paint.clearRect(0, 0, masked.width, masked.height);
    paint.drawImage(buffer, -x, -y);
    maskWith(paint, surface);
    buffer = masked;
  }
  const context = target.getContext('2d');
  context.clearRect(0, 0, target.width, target.height);
  context.drawImage(original, 0, 0);
  context.save();
  context.globalAlpha = opacity / 100;
  context.globalCompositeOperation = erase ? 'destination-out' : 'source-over';
  context.drawImage(buffer, matte?.x ?? 0, matte?.y ?? 0);
  context.restore();
}

export function applyTonalBrush(layer, original, coverage, from, to, settings, matte) {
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
  const selectionAlpha = matte?.surface.getContext('2d')
    .getImageData(x - matte.x, y - matte.y, right - x, bottom - y).data;
  const { data } = image;
  const exposure = settings.strength / 100;
  let changed = false;
  for (let index = 0; index < data.length; index += 4) {
    if (!data[index + 3] || !mask[index + 3]) continue;
    const luminance = (data[index] * .2126 + data[index + 1] * .7152 + data[index + 2] * .0722) / 255;
    const weight = tonalCoverageWeight(settings.range, luminance);
    const amount = exposure * weight * mask[index + 3] / 255 *
      (selectionAlpha ? selectionAlpha[index + 3] / 255 : 1);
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
  if (!selection || selection.mask) return;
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

export function drawSelectionMask(context, selection) {
  if (selection.mask) {
    context.drawImage(selection.mask, selection.x, selection.y);
  } else {
    selectionPath(context, selection);
    context.fillStyle = '#fff';
    context.fill();
  }
}

export function strokeArea(from, to, radius) {
  return {
    x: Math.min(from.x, to.x) - radius, y: Math.min(from.y, to.y) - radius,
    width: Math.abs(to.x - from.x) + 2 * radius, height: Math.abs(to.y - from.y) + 2 * radius,
  };
}

export function paintSelection(surface, layer, selection, paint, operation = 'source-over', area = selection) {
  const target = surface.getContext('2d');
  if (!selection?.mask) {
    target.save();
    useDocumentCoordinates(target, layer, selection);
    target.globalCompositeOperation = operation;
    paint(target);
    target.restore();
    return;
  }
  const x = Math.max(selection.x, area.x);
  const y = Math.max(selection.y, area.y);
  const width = Math.min(selection.x + selection.width, area.x + area.width) - x;
  const height = Math.min(selection.y + selection.height, area.y + area.height) - y;
  if (width <= 0 || height <= 0) return;
  const bounds = selectionBounds(surface, { x, y, width, height }, layerMatrix(layer));
  const { left, top, right, bottom } = bounds;
  if (right <= left || bottom <= top) return;
  const buffer = canvas(right - left, bottom - top);
  const context = buffer.getContext('2d');
  context.translate(-left, -top);
  useDocumentCoordinates(context, layer);
  paint(context);
  context.globalCompositeOperation = 'destination-in';
  drawSelectionMask(context, selection);
  target.save();
  target.globalCompositeOperation = operation;
  target.drawImage(buffer, left, top);
  target.restore();
}

export function clearSelectedPixels(surface, layer, selection) {
  if (selection.mask) {
    const matte = brushSelectionMatte(surface, layer, selection, false);
    const context = surface.getContext('2d');
    context.save();
    context.globalCompositeOperation = 'destination-out';
    context.drawImage(matte.surface, matte.x, matte.y);
    context.restore();
  } else {
    paintSelection(surface, layer, selection, context => {
      context.clearRect(selection.x, selection.y, selection.width, selection.height);
    });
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
    drawSelectionMask(context, shape);
    context.resetTransform();
  }
  const context = first.getContext('2d');
  context.globalCompositeOperation = { add: 'source-over', subtract: 'destination-out', intersect: 'destination-in' }[mode];
  context.drawImage(second, 0, 0);
  return selectionFromMask({ x, y, mask: first, soft: Boolean(previous.mask || next.mask) });
}

export function featherSelection(selection, documentWidth, documentHeight, radius) {
  if (!radius) return selection;
  const x = Math.max(0, selection.x - radius);
  const y = Math.max(0, selection.y - radius);
  const width = Math.min(documentWidth, selection.x + selection.width + radius) - x;
  const height = Math.min(documentHeight, selection.y + selection.height + radius) - y;
  const mask = canvas(width, height);
  const context = mask.getContext('2d', { willReadFrequently: true });
  context.translate(-x, -y);
  drawSelectionMask(context, selection);
  blurMask(mask, radius, radius, true);
  return selectionFromMask({ x, y, mask, soft: true });
}

export function resizeSelection(selection, documentWidth, documentHeight, radius, grows) {
  const x = Math.max(0, selection.x - radius);
  const y = Math.max(0, selection.y - radius);
  const width = Math.min(documentWidth, selection.x + selection.width + radius) - x;
  const height = Math.min(documentHeight, selection.y + selection.height + radius) - y;
  const mask = canvas(width, height);
  const context = mask.getContext('2d', { willReadFrequently: true });
  context.translate(-x, -y);
  drawSelectionMask(context, selection);
  const image = context.getImageData(0, 0, width, height);
  const { data } = image;
  const coverage = new Uint8Array(width * height);
  const soft = Boolean(selection.mask);
  for (let index = 0; index < coverage.length; index++) {
    const alpha = data[index * 4 + 3];
    coverage[index] = soft ? alpha : alpha >= 128 ? 255 : 0;
  }
  const changed = changeCoverage(coverage, width, height, radius, grows);
  if (!soft) return selectionFromCoverage(x, y, width, height, index => changed[index] !== 0);
  writeMaskAlpha(image, index => changed[index]);
  context.putImageData(image, 0, 0);
  return selectionFromMask({ x, y, mask, soft });
}

function writeMaskAlpha({ data }, alpha) {
  for (let pixel = 0; pixel < data.length; pixel += 4) {
    data[pixel] = data[pixel + 1] = data[pixel + 2] = 255;
    data[pixel + 3] = alpha(pixel / 4);
  }
}

export function selectionMask(selection) {
  if (selection.mask) return selection.mask;
  const mask = canvas(selection.width, selection.height);
  const context = mask.getContext('2d', { willReadFrequently: true });
  context.translate(-selection.x, -selection.y);
  drawSelectionMask(context, selection);
  return mask;
}

export function selectionFromMask({ x, y, mask, soft }) {
  const { width, height } = mask;
  const { data } = mask.getContext('2d').getImageData(0, 0, width, height);
  if (!soft) return selectionFromCoverage(x, y, width, height, index => data[index * 4 + 3] >= 128);
  const bounds = coverageBounds(data, width, height);
  if (!bounds) return null;
  const { left, top, right, bottom } = bounds;
  if (left === 0 && top === 0 && right === width && bottom === height) return { x, y, width, height, mask };
  const trimmed = canvas(right - left, bottom - top);
  trimmed.getContext('2d').drawImage(mask, -left, -top);
  return { x: x + left, y: y + top, width: trimmed.width, height: trimmed.height, mask: trimmed };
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

function selectionBounds(surface, selection, matrix) {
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
  return { left, top, right, bottom };
}

export function layerRasterBounds(layer, region) {
  return selectionBounds(layer.surface, region, layerMatrix(layer));
}

function localSelectionMask(selection, matrix, { left, top, right, bottom }, readOften) {
  if (right <= left || bottom <= top) return canvas(1, 1);
  const mask = canvas(right - left, bottom - top);
  const context = mask.getContext('2d', { willReadFrequently: readOften });
  context.translate(-left, -top);
  useMatrix(context, inverseMatrix(matrix));
  drawSelectionMask(context, selection);
  return mask;
}

export function brushSelectionMatte(surface, layer, selection, readOften) {
  return selection?.mask ? layerSelectionMatte(surface, layer, selection, readOften) : null;
}

export function layerSelectionMatte(surface, layer, selection, readOften) {
  const matrix = layerMatrix(layer);
  const bounds = selectionBounds(surface, selection, matrix);
  return { x: bounds.left, y: bounds.top, surface: localSelectionMask(selection, matrix, bounds, readOften) };
}

function selectionRegion(surface, selection, matrix) {
  const bounds = selectionBounds(surface, selection, matrix);
  const { left, top, right, bottom } = bounds;
  if (!selection || right <= left || bottom <= top) return bounds;
  if (selection.kind || selection.mask) {
    const mask = localSelectionMask(selection, matrix, bounds, true);
    const alpha = mask.getContext('2d').getImageData(0, 0, mask.width, mask.height).data;
    return {
      ...bounds,
      weight(column, row) {
        const coverage = alpha[((row - top) * mask.width + column - left) * 4 + 3];
        return selection.mask ? coverage / 255 : Number(coverage >= 128);
      },
    };
  }
  const { x, y, width, height } = selection;
  return {
    ...bounds,
    weight(column, row) {
      const centerX = column + .5;
      const centerY = row + .5;
      const px = matrix.a * centerX + matrix.c * centerY + matrix.e;
      const py = matrix.b * centerX + matrix.d * centerY + matrix.f;
      return Number(px >= x && px < x + width && py >= y && py < y + height);
    },
  };
}

export function floodRegion(surface, position, selection, layer) {
  const matrix = layerMatrix(layer);
  const point = mapPoint(inverseMatrix(matrix), position.x, position.y);
  const x = Math.floor(point.x);
  const y = Math.floor(point.y);
  const region = selectionRegion(surface, selection, matrix);
  const { left, top, right, bottom, weight } = region;
  if (x < left || x >= right || y < top || y >= bottom || (weight && !weight(x, y))) return null;
  return { ...region, first: y * surface.width + x };
}

export function contiguousPixels(width, { left, top, right, bottom, first }, visit) {
  const queue = new Uint32Array((right - left) * (bottom - top));
  let tail = 0;
  function push(index) {
    if (visit(index)) queue[tail++] = index;
  }
  push(first);
  for (let head = 0; head < tail; head++) {
    const index = queue[head];
    const column = index % width;
    const row = Math.floor(index / width);
    if (column > left) push(index - 1);
    if (column + 1 < right) push(index + 1);
    if (row > top) push(index - width);
    if (row + 1 < bottom) push(index + width);
  }
  return queue.subarray(0, tail);
}

export function flood(surface, position, color, selection, layer) {
  const region = floodRegion(surface, position, selection, layer);
  if (!region) return false;
  const { first, weight } = region;
  const { width, height } = surface;
  const context = surface.getContext('2d');
  const image = context.getImageData(0, 0, width, height);
  const pixels = new Uint32Array(image.data.buffer);
  const rgb = Number.parseInt(color.slice(1), 16);
  const replacement = new Uint32Array(new Uint8Array([rgb >> 16, rgb >> 8, rgb, 255]).buffer)[0];
  const target = pixels[first];
  if (target === replacement) return false;
  const pixelsFilled = contiguousPixels(width, region, index => {
    if (pixels[index] !== target || (weight && !weight(index % width, Math.floor(index / width)))) return false;
    pixels[index] = replacement;
    return true;
  });
  if (selection?.mask) {
    const original = new Uint8Array(new Uint32Array([target]).buffer);
    const paint = new Uint8Array(new Uint32Array([replacement]).buffer);
    const { data } = image;
    for (const index of pixelsFilled) {
      const amount = weight(index % width, Math.floor(index / width));
      if (amount === 1) continue;
      const before = original[3] / 255 * (1 - amount);
      const alpha = before + amount;
      for (let channel = 0; channel < 3; channel++) {
        data[index * 4 + channel] = (original[channel] * before + paint[channel] * amount) / alpha;
      }
      data[index * 4 + 3] = alpha * 255;
    }
  }
  context.putImageData(image, 0, 0);
  return true;
}

function verticalSourceDistances(width, height, isSource, down) {
  const result = new Uint16Array(width * height);
  for (let x = 0; x < width; x++) {
    let source = -1;
    for (let step = 0; step < height; step++) {
      const y = down ? step : height - 1 - step;
      const index = y * width + x;
      if (isSource(index)) source = step;
      if (source >= 0) result[index] = step - source;
    }
  }
  return result;
}

function surroundingsRegion(surface, selection, layer) {
  if (!selection) return null;
  const { left, top, right, bottom, weight } = selectionRegion(surface, selection, layerMatrix(layer));
  if (right <= left || bottom <= top) return null;
  const margin = 32;
  const x = Math.max(0, left - margin);
  const y = Math.max(0, top - margin);
  const width = Math.min(surface.width, right + margin) - x;
  const height = Math.min(surface.height, bottom + margin) - y;
  const coverage = new Uint8Array(width * height);
  for (let row = top; row < bottom; row++) {
    for (let column = left; column < right; column++) {
      coverage[(row - y) * width + column - x] = Math.round(255 * weight(column, row));
    }
  }
  return { x, y, width, height, firstRow: top - y, lastRow: bottom - y, coverage };
}

function fillSurroundingPixels(data, { width, height, firstRow, lastRow, coverage }) {
  const floating = data instanceof Float32Array;
  const isSource = index => coverage[index] === 0 && data[index * 4 + 3] > 0;
  if (!coverage.some((_value, index) => isSource(index))) return false;
  const upper = verticalSourceDistances(width, height, isSource, true);
  const lower = verticalSourceDistances(width, height, isSource, false);
  const rightward = new Uint16Array(width);
  const distances = [0, 0, 0, 0];
  const strides = [-1, 1, -width, width];
  const color = new Float64Array(3);
  let painted = false;
  for (let row = firstRow; row < lastRow; row++) {
    const offset = row * width;
    let previous = -1;
    for (let column = width - 1; column >= 0; column--) {
      if (isSource(offset + column)) previous = column;
      rightward[column] = previous < 0 ? 0 : previous - column;
    }
    previous = -1;
    for (let column = 0; column < width; column++) {
      const index = offset + column;
      if (!coverage[index]) {
        if (isSource(index)) previous = column;
        continue;
      }
      distances[0] = previous < 0 ? 0 : column - previous;
      distances[1] = rightward[column];
      distances[2] = upper[index];
      distances[3] = lower[index];
      let weightSum = 0;
      let alphaSum = 0;
      color.fill(0);
      for (let side = 0; side < distances.length; side++) {
        const distance = distances[side];
        if (!distance) continue;
        const source = (index + distance * strides[side]) * 4;
        const inverseDistance = 1 / distance;
        const alpha = data[source + 3] * inverseDistance;
        weightSum += inverseDistance;
        alphaSum += alpha;
        for (let channel = 0; channel < 3; channel++) color[channel] += data[source + channel] * alpha;
      }
      if (!weightSum) continue;
      const pixel = index * 4;
      const amount = coverage[index] / 255;
      const before = data[pixel + 3] * (1 - amount);
      const after = alphaSum / weightSum * amount;
      for (let channel = 0; channel < 3; channel++) {
        const value = data[pixel + channel];
        data[pixel + channel] = (value * before + color[channel] / weightSum * amount) / (before + after);
        painted ||= data[pixel + channel] !== value;
      }
      const oldAlpha = data[pixel + 3];
      data[pixel + 3] = before + after;
      painted ||= (floating ? data[pixel + 3] : Math.round(before + after)) !== oldAlpha;
    }
  }
  return painted;
}

export function fillFromSurroundings(surface, selection, layer) {
  const region = surroundingsRegion(surface, selection, layer);
  if (!region) return false;
  const { x, y, width, height } = region;
  const context = surface.getContext('2d');
  const image = context.getImageData(x, y, width, height);
  if (!fillSurroundingPixels(image.data, region)) return false;
  context.putImageData(image, x, y);
  return true;
}

export function fillLinearFromSurroundings(raster, selection, layer) {
  const region = surroundingsRegion(layer.surface, selection, layer);
  if (!region) return false;
  const { x, y, width, height } = region;
  if (width === raster.width && height === raster.height) return fillSurroundingPixels(raster.data, region);
  const data = new Float32Array(width * height * 4);
  for (let row = 0; row < height; row++) {
    const source = ((y + row) * raster.width + x) * 4;
    data.set(raster.data.subarray(source, source + width * 4), row * width * 4);
  }
  if (!fillSurroundingPixels(data, region)) return false;
  for (let row = region.firstRow; row < region.lastRow; row++) {
    const source = row * width * 4;
    const target = ((y + row) * raster.width + x) * 4;
    raster.data.set(data.subarray(source, source + width * 4), target);
  }
  return true;
}

function mixCommandColor(value, result, weight, maximum) {
  const adjusted = maximum === 1 ? result : Math.max(0, Math.min(maximum, result));
  return value + (adjusted - value) * weight;
}

function colorCommand(effect, { brightness = 0, contrast = 0, amount = 0 }, maximum) {
  if (effect === 'grayscale') return (_value, light) => light;
  if (effect === 'invert') return value => maximum - value;
  if (effect === 'saturation') return (value, light) => light + (value - light) * (1 + amount / 100);
  const factor = (100 + contrast) / (100 - contrast * 0.8);
  const pivot = 128 * maximum / 255;
  const offset = maximum === 1 ? brightness / 100 : brightness * 2.55;
  return value => (value - pivot) * factor + pivot + offset;
}

function neighborhoodCommand(effect, source, frame, maximum) {
  const blur = effect === 'blur';
  const weights = blur ? [1, 2, 1, 2, 4, 2, 1, 2, 1] : [0, -1, 0, -1, 5, -1, 0, -1, 0];
  const channels = new Float64Array(3);
  return (data, index, x, y, strength) => {
    if (!blur && !data[index + 3]) return false;
    channels.fill(0);
    let alpha = 0;
    for (let row = -1; row <= 1; row++) {
      const sy = Math.max(0, Math.min(frame.height - 1, y + row)) - source.y;
      for (let column = -1; column <= 1; column++) {
        const sx = Math.max(0, Math.min(frame.width - 1, x + column)) - source.x;
        const i = (sy * source.width + sx) * 4;
        const weight = weights[(row + 1) * 3 + column + 1];
        const coverage = source.data[i + 3] / maximum;
        if (blur) alpha += weight * coverage;
        for (let channel = 0; channel < 3; channel++) {
          const center = data[index + channel];
          channels[channel] += weight * (source.data[i + channel] * coverage + (blur ? 0 : center * (1 - coverage)));
        }
      }
    }
    const oldAlpha = data[index + 3];
    const before = oldAlpha / maximum * (1 - strength);
    const combined = before + alpha / 16 * strength;
    let changed = false;
    for (let channel = 0; channel < 3; channel++) {
      const value = data[index + channel];
      data[index + channel] = blur ?
        (combined ? (value * before + channels[channel] / 16 * strength) / combined : 0) :
        mixCommandColor(value, channels[channel], strength, maximum);
      changed ||= data[index + channel] !== value;
    }
    if (blur) data[index + 3] = combined * maximum;
    return changed || data[index + 3] !== oldAlpha;
  };
}

function applyPixelCommand(output, region, effect, parameters, frame, source) {
  const { left, top, right, bottom, weight } = region;
  const { data } = output;
  const maximum = data instanceof Float32Array ? 1 : 255;
  const filter = source && neighborhoodCommand(effect, source, frame, maximum);
  const color = !filter && colorCommand(effect, parameters, maximum);
  let changed = false;
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      const strength = weight ? weight(x, y) : 1;
      if (!strength) continue;
      const index = ((y - output.y) * output.width + x - output.x) * 4;
      if (filter) {
        changed = filter(data, index, x, y, strength) || changed;
        continue;
      }
      if (maximum === 1 && !data[index + 3]) continue;
      const light = data[index] * .2126 + data[index + 1] * .7152 + data[index + 2] * .0722;
      for (let channel = 0; channel < 3; channel++) {
        const value = data[index + channel];
        data[index + channel] = mixCommandColor(value, color(value, light), strength, maximum);
        changed ||= data[index + channel] !== value;
      }
    }
  }
  return changed;
}

function neighborhoodBounds({ left, top, right, bottom }, frame, effect) {
  if (effect !== 'blur' && effect !== 'sharpen') return null;
  const x = Math.max(0, left - 1);
  const y = Math.max(0, top - 1);
  return { x, y, width: Math.min(frame.width, right + 1) - x, height: Math.min(frame.height, bottom + 1) - y };
}

function canvasPixelCommand(surface, layer, effect, parameters, selection) {
  const region = selectionRegion(surface, selection, layerMatrix(layer));
  const { left: x, top: y, right, bottom } = region;
  if (right <= x || bottom <= y) return false;
  const context = surface.getContext('2d');
  const output = context.getImageData(x, y, right - x, bottom - y);
  const area = neighborhoodBounds(region, surface, effect);
  const source = area && { ...area, data: context.getImageData(area.x, area.y, area.width, area.height).data };
  applyPixelCommand({ x, y, width: output.width, data: output.data }, region, effect, parameters, surface, source);
  context.putImageData(output, x, y);
  return true;
}

export function adjust(surface, effect, brightness, contrast, selection, layer) {
  return canvasPixelCommand(surface, layer, effect, { brightness, contrast }, selection);
}

export function filterPixels(surface, effect, amount, selection, layer) {
  return canvasPixelCommand(surface, layer, effect, { amount }, selection);
}

export function editLinearCommand(raster, layer, effect, parameters, selection) {
  const region = selectionRegion(layer.surface, selection, layerMatrix(layer));
  if (region.right <= region.left || region.bottom <= region.top) return false;
  const area = neighborhoodBounds(region, raster, effect);
  let source = null;
  if (area) {
    const data = new Float32Array(area.width * area.height * 4);
    for (let row = 0; row < area.height; row++) {
      const from = ((area.y + row) * raster.width + area.x) * 4;
      data.set(raster.data.subarray(from, from + area.width * 4), row * area.width * 4);
    }
    source = { ...area, data };
  }
  return applyPixelCommand({ ...raster, x: 0, y: 0 }, region, effect, parameters, raster, source);
}

export function maskFromSelection(layer, selection, radius) {
  const mask = canvas(layer.surface.width, layer.surface.height);
  const context = mask.getContext('2d', { willReadFrequently: Boolean(radius) });
  context.save();
  useDocumentCoordinates(context, layer);
  drawSelectionMask(context, selection);
  context.restore();
  const horizontalRadius = Math.round(radius / layer.scale);
  const verticalRadius = Math.round(radius / (layer.scaleY ?? layer.scale));
  blurMask(mask, horizontalRadius, verticalRadius);
  return mask;
}

function blurMask(mask, horizontalRadius, verticalRadius, preserveFaint = false) {
  if (!horizontalRadius && !verticalRadius) return;
  const context = mask.getContext('2d');
  const { width, height } = mask;
  const image = context.getImageData(0, 0, width, height);
  const { data } = image;
  const horizontal = new Uint32Array(width * height);
  const horizontalSpan = 2 * horizontalRadius + 1;
  const verticalSpan = 2 * verticalRadius + 1;
  for (let y = 0; y < height; y++) {
    const offset = y * width;
    let sum = 0;
    for (let x = 0; x <= horizontalRadius && x < width; x++) sum += data[(offset + x) * 4 + 3];
    for (let x = 0; x < width; x++) {
      horizontal[offset + x] = sum;
      if (x >= horizontalRadius) sum -= data[(offset + x - horizontalRadius) * 4 + 3];
      if (x + horizontalRadius + 1 < width) sum += data[(offset + x + horizontalRadius + 1) * 4 + 3];
    }
  }
  const samples = horizontalSpan * verticalSpan;
  for (let x = 0; x < width; x++) {
    let sum = 0;
    for (let y = 0; y <= verticalRadius && y < height; y++) sum += horizontal[y * width + x];
    for (let y = 0; y < height; y++) {
      const index = (y * width + x) * 4;
      data[index] = data[index + 1] = data[index + 2] = 255;
      data[index + 3] = preserveFaint && sum ? Math.max(1, sum / samples) : sum / samples;
      if (y >= verticalRadius) sum -= horizontal[(y - verticalRadius) * width + x];
      if (y + verticalRadius + 1 < height) sum += horizontal[(y + verticalRadius + 1) * width + x];
    }
  }
  context.putImageData(image, 0, 0);
}
