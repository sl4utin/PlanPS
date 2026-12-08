import { prepareSourceChannelCorrection } from './channel-correction.js';
import { inverseMatrix, layerBounds, layerMatrix, mapPoint } from './geometry.js';
import { linearChannel, linearHexColor, withLinearRgbProfile } from './icc.js';
import {
  canvas, compositeRegion, drawInnerEffects, drawOuterEffects, maskedGroupBounds, MAX_SIDE, rasterInnerStyle,
  rasterMask, rasterOuterStyle, styleHalo,
} from './raster.js';
import { activeFilters, applyFilters } from './filters.js';
import { ancestors, groupMap, hiddenGroups, isolatedGroup, orderedGroupContents } from './groups.js';
import { activeStyle, hasOuterStyle, strokeRadius, styleFrame } from './styles.js';
import { hasNativeSurface, workingRaster } from './native-surfaces.js';
import { prepareLinearAdjustment } from './linear-adjustment.js';
import { createLinearTileCache, linearTileOrigin, linearTileSide as groupTileSide } from './linear-tiles.js';
import {
  getNestedRasterHold, hasNestedRaster, nestedRasterIdentity, nestedRasterRevision, readNestedRaster,
} from './nested-surfaces.js';
import { clippingBase } from './clipping.js';

function pixelAlignedMatrix(layer) {
  if (layer.rotation % 90 || layer.skew || layer.scale !== 1 || (layer.scaleY ?? 1) !== 1) return null;
  const matrix = layerMatrix(layer);
  const aligned = {};
  for (const [key, value] of Object.entries(matrix)) {
    const rounded = Math.round(value);
    if (!Number.isFinite(value) || Math.abs(value - rounded) > 1e-8) return null;
    aligned[key] = rounded;
  }
  return aligned;
}

function colorBlock(source, { x, y, width, height }, maximum, convert) {
  if (source.readBlock) return source.readBlock({ x, y, width, height });
  const pixels = source.surface?.getContext('2d').getImageData(x, y, width, height).data;
  const { channels, alpha, model, correctSamples } = source;
  let data = source.data ?? pixels;
  let stride = pixels ? width : source.width;
  let origin = pixels ? 0 : (y * stride + x) * channels;
  if (correctSamples || model === 'cmyk') {
    const input = new data.constructor(width * height * channels);
    for (let row = 0; row < height; row++) {
      const from = origin + row * stride * channels;
      input.set(data.subarray(from, from + width * channels), row * width * channels);
    }
    correctSamples?.(input);
    if (model === 'cmyk') return convert(input);
    data = input;
    stride = width;
    origin = 0;
  }
  const input = new Float32Array(width * height * 4);
  for (let row = 0, to = 0; row < height; row++) {
    let from = origin + row * stride * channels;
    for (let column = 0; column < width; column++, from += channels, to += 4) {
      const coverage = channels === 4 ? data[from + 3] / maximum : 1;
      if (coverage <= 0) continue;
      const divisor = channels === 4 && alpha === 1 ? coverage * maximum : maximum;
      for (let channel = 0; channel < 3; channel++) {
        const value = data[from + channel] / divisor;
        input[to + channel] = !convert && maximum > 1 ? linearChannel(Math.min(1, value)) : value;
      }
      input[to + 3] = Math.min(1, coverage);
    }
  }
  return convert ? convert(input) : input;
}

const sampleMaximum = depth => depth === 32 ? 1 : (2 ** depth) - 1;
const filterHalo = filters => activeFilters(filters) ? filters.blur + Number(Boolean(filters.sharpen)) : 0;

function blockReader(source, convert, filters) {
  const maximum = sampleMaximum(source.depth);
  if (!activeFilters(filters)) return rect => colorBlock(source, rect, maximum, convert);
  const halo = filterHalo(filters);
  return rect => {
    const x = Math.max(0, rect.x - halo);
    const y = Math.max(0, rect.y - halo);
    const width = Math.min(source.width, rect.x + rect.width + halo) - x;
    const height = Math.min(source.height, rect.y + rect.height + halo) - y;
    const data = colorBlock(source, { x, y, width, height }, maximum, convert);
    applyFilters({ data, width, height }, filters, { x, y, stride: source.width });
    if (width === rect.width && height === rect.height) return data;
    const output = new Float32Array(rect.width * rect.height * 4);
    for (let row = 0; row < rect.height; row++) {
      const start = ((rect.y - y + row) * width + rect.x - x) * 4;
      output.set(data.subarray(start, start + rect.width * 4), row * rect.width * 4);
    }
    return output;
  };
}

const blendChannels = {
  multiply: (below, above) => below * above,
  screen: (below, above) => below + above - below * above,
  overlay: (below, above) => below <= .5 ? 2 * below * above : 1 - 2 * (1 - below) * (1 - above),
  darken: Math.min,
  lighten: Math.max,
  difference: (below, above) => Math.abs(below - above),
};
const hasStyle = item => Object.values(item.style ?? {}).some(activeStyle);

function storePixel(output, target, coverage, red, green, blue, blend) {
  const backdrop = output[target + 3];
  const below = backdrop * (1 - coverage);
  const alpha = coverage + below;
  if (blend && backdrop) {
    const overlap = coverage * backdrop;
    const uncovered = 1 - backdrop;
    red = red * uncovered + overlap * blend(output[target], red / coverage);
    green = green * uncovered + overlap * blend(output[target + 1], green / coverage);
    blue = blue * uncovered + overlap * blend(output[target + 2], blue / coverage);
  }
  output[target] = Math.fround((red + output[target] * below) / alpha);
  output[target + 1] = Math.fround((green + output[target + 1] * below) / alpha);
  output[target + 2] = Math.fround((blue + output[target + 2] * below) / alpha);
  if (!Number.isFinite(output[target]) ||
      !Number.isFinite(output[target + 1]) || !Number.isFinite(output[target + 2])) {
    throw new Error('Результат наложения превышает диапазон Float32.');
  }
  output[target + 3] = alpha;
}

function visibleInterval(origin, direction, extent, length) {
  return direction > 0 ? [Math.max(0, -origin), Math.min(length, extent - origin)] :
    [Math.max(0, origin - extent + 1), Math.min(length, origin + 1)];
}

function blendAligned(output, { x, y, width, height }, entry) {
  const { layer, source, readBlock, matte, aligned: { a, b, c, d, e, f }, blend } = entry;
  const xOffset = e + Math.floor((a + c) / 2) - x;
  const yOffset = f + Math.floor((b + d) / 2) - y;
  const [columnStart, columnEnd] = a ? visibleInterval(xOffset, a, width, source.width) :
    visibleInterval(yOffset, b, height, source.width);
  const [rowStart, rowEnd] = c ? visibleInterval(xOffset, c, width, source.height) :
    visibleInterval(yOffset, d, height, source.height);
  const columns = columnEnd - columnStart;
  if (columns <= 0 || rowStart >= rowEnd) return;
  const maskRows = 64;
  let maskPixels;
  let linearPixels;
  for (let row = rowStart; row < rowEnd; row++) {
    const tx = c * row + xOffset;
    const ty = d * row + yOffset;
    const maskRow = (row - rowStart) % maskRows;
    if (!maskRow) {
      const rows = Math.min(maskRows, rowEnd - row);
      if (matte) maskPixels = matte.getImageData(columnStart, row, columns, rows).data;
      linearPixels = readBlock({ x: columnStart, y: row, width: columns, height: rows });
    }
    for (let column = columnStart; column < columnEnd; column++) {
      const px = tx + a * column;
      const py = ty + b * column;
      const local = (maskRow * columns + column - columnStart) * 4;
      const masked = maskPixels ? maskPixels[local + 3] / 255 : 1;
      const upperAlpha = layer.opacity * linearPixels[local + 3] * masked;
      if (!upperAlpha) continue;
      storePixel(output, (py * width + px) * 4, upperAlpha, linearPixels[local] * upperAlpha,
        linearPixels[local + 1] * upperAlpha, linearPixels[local + 2] * upperAlpha, blend);
    }
  }
}

const blockSide = 64;
const maxBlocks = 64;

function sourceSampler(source, matte, readBlock, cache, layerIndex) {
  const blocks = cache.blocks;
  const columns = Math.ceil(source.width / blockSide);
  const start = layerIndex * Math.ceil(MAX_SIDE / blockSide) ** 2;
  return (x, y, weight, sum) => {
    if (!weight || x < 0 || y < 0 || x >= source.width || y >= source.height) return;
    const column = Math.floor(x / blockSide);
    const row = Math.floor(y / blockSide);
    const key = start + row * columns + column;
    if (key !== cache.key) {
      let block = blocks.get(key);
      if (block) blocks.delete(key);
      else {
        const left = column * blockSide;
        const top = row * blockSide;
        const width = Math.min(blockSide, source.width - left);
        const height = Math.min(blockSide, source.height - top);
        const colors = readBlock({ x: left, y: top, width, height });
        const mask = matte?.getImageData(left, top, width, height).data;
        if (mask) for (let i = 3; i < colors.length; i += 4) colors[i] *= mask[i] / 255;
        if (blocks.size === maxBlocks) blocks.delete(blocks.keys().next().value);
        block = { colors, width, left, top };
      }
      blocks.set(key, block);
      cache.key = key;
      cache.block = block;
    }
    const { colors, width, left, top } = cache.block;
    const at = ((y - top) * width + x - left) * 4;
    const opacity = colors[at + 3] * weight;
    if (!opacity) return;
    sum[0] += colors[at] * opacity;
    sum[1] += colors[at + 1] * opacity;
    sum[2] += colors[at + 2] * opacity;
    sum[3] += opacity;
  };
}

function blendAffine(output, plan, { layer, sample, bounds, inverse: { a, b, c, d, e, f }, blend }) {
  const { x, y, width, height } = plan;
  const left = Math.max(0, Math.floor(bounds.left) - x);
  const top = Math.max(0, Math.floor(bounds.top) - y);
  const right = Math.min(width, Math.ceil(bounds.right) - x);
  const bottom = Math.min(height, Math.ceil(bounds.bottom) - y);
  const xOrigin = a * (x + .5) + c * (y + .5) + e - .5;
  const yOrigin = b * (x + .5) + d * (y + .5) + f - .5;
  const sum = new Float64Array(4);
  for (let topBlock = top; topBlock < bottom; topBlock += blockSide) {
    for (let leftBlock = left; leftBlock < right; leftBlock += blockSide) {
      for (let row = topBlock; row < Math.min(bottom, topBlock + blockSide); row++) {
        for (let column = leftBlock; column < Math.min(right, leftBlock + blockSide); column++) {
          const sx = xOrigin + a * column + c * row;
          const sy = yOrigin + b * column + d * row;
          const ix = Math.floor(sx);
          const iy = Math.floor(sy);
          const fx = sx - ix;
          const fy = sy - iy;
          sum.fill(0);
          sample(ix, iy, (1 - fx) * (1 - fy), sum);
          sample(ix + 1, iy, fx * (1 - fy), sum);
          sample(ix, iy + 1, (1 - fx) * fy, sum);
          sample(ix + 1, iy + 1, fx * fy, sum);
          const coverage = sum[3] * layer.opacity;
          if (coverage) {
            storePixel(output, (row * width + column) * 4, coverage,
              sum[0] * layer.opacity, sum[1] * layer.opacity, sum[2] * layer.opacity, blend);
          }
        }
      }
    }
  }
}

function prepareColorStyle(style, layerWidth, layerHeight, inverse = null) {
  const color = style?.color;
  const gradient = style?.gradient;
  const solid = activeStyle(color) ? linearHexColor(color.color) : null;
  const grad = activeStyle(gradient);
  if (!solid && !grad) return null;
  const opacity = solid ? color.opacity / 100 : 0;
  const strength = grad ? gradient.opacity / 100 : 0;
  const first = grad ? linearHexColor(gradient.color) : null;
  const last = grad ? linearHexColor(gradient.endColor) : null;
  const angle = grad ? gradient.angle * Math.PI / 180 : 0;
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  const span = Math.abs(dx) * layerWidth + Math.abs(dy) * layerHeight;
  const sx = inverse ? inverse.a * dx + inverse.b * dy : dx;
  const sy = inverse ? inverse.c * dx + inverse.d * dy : dy;
  return (data, { x, y, width, height }) => {
    const origin = inverse ? mapPoint(inverse, x + .5, y + .5) : { x: x + .5, y: y + .5 };
    const start = .5 + ((origin.x - layerWidth / 2) * dx + (origin.y - layerHeight / 2) * dy) / span;
    for (let row = 0; row < height; row++) {
      for (let column = 0; column < width; column++) {
        const index = (row * width + column) * 4;
        if (!data[index + 3]) continue;
        const t = grad ? Math.min(1, Math.max(0, start + (column * sx + row * sy) / span)) : 0;
        for (let channel = 0; channel < 3; channel++) {
          let value = data[index + channel];
          if (solid) value = value * (1 - opacity) + solid[channel] * opacity;
          if (grad) {
            const shade = first[channel] * (1 - t) + last[channel] * t;
            value = value * (1 - strength) + shade * strength;
          }
          data[index + channel] = value;
        }
      }
    }
  };
}

const linearByte = Float64Array.from({ length: 256 }, (_, value) => linearChannel(value / 255));

const hasInnerRasterStyle = style =>
  [style?.inner, style?.bevel].some(activeStyle) || strokeRadius(style?.stroke, 'inside') > 0;

function applyEncodedForeground(data, rgba) {
  for (let index = 0; index < rgba.length; index += 4) {
    const opacity = rgba[index + 3] / 255;
    if (!opacity || !data[index + 3]) continue;
    for (let channel = 0; channel < 3; channel++) {
      const at = index + channel;
      data[at] = data[at] * (1 - opacity) + linearByte[rgba[at]] * opacity;
    }
  }
}

function prepareInnerStyle(layer) {
  const { width, height } = layer.surface;
  const style = layer.style;
  const colors = prepareColorStyle(style, width, height);
  if (!hasInnerRasterStyle(style)) return colors;
  let context;
  return (data, rect) => {
    colors?.(data, rect);
    context ??= rasterInnerStyle(layer).getContext('2d');
    applyEncodedForeground(data, context.getImageData(rect.x, rect.y, rect.width, rect.height).data);
  };
}

function prepareLayer(layer, source, convert, sourceCache, layerIndex, innerStyle) {
  const mask = (layer.mask && layer.maskEnabled) || layer.vectorMask?.enabled ? rasterMask(layer) : null;
  const matte = mask?.getContext('2d');
  const aligned = pixelAlignedMatrix(layer);
  const blend = blendChannels[layer.blend];
  const bounds = layerBounds(layer);
  const read = blockReader(source, convert, layer.filters);
  const readBlock = innerStyle ? rect => {
    const samples = read(rect);
    innerStyle(samples, rect);
    return samples;
  } : read;
  if (aligned) return { layer, source, readBlock, matte, aligned, blend, bounds };
  const sample = sourceSampler(source, matte, readBlock, sourceCache, layerIndex);
  return { layer, sample, inverse: inverseMatrix(layerMatrix(layer)), blend, bounds };
}

function compatibilityGroup(node, artboards, deferredLayers) {
  const groups = [];
  const layers = [];
  function collect(entry, root) {
    if (!entry.group) {
      layers.push(entry);
      return;
    }
    groups.push(root ? { ...entry.group, parentId: null, opacity: 1, blend: 'source-over' } : entry.group);
    for (const child of entry.content) collect(child, false);
  }
  collect(node, true);
  return { groups, layers, artboards, deferredLayers };
}

function prepareGroups(tree, prepared, artboards, deferredLayers) {
  return tree.map(node => {
    if (!node.group) return prepared.get(node);
    const content = prepareGroups(node.content, prepared, artboards, deferredLayers);
    const precise = content.some(entry => entry.precise);
    const children = content.filter(entry => entry.bounds);
    const bounds = {
      left: Math.min(...children.map(entry => entry.bounds.left)),
      top: Math.min(...children.map(entry => entry.bounds.top)),
      right: Math.max(...children.map(entry => entry.bounds.right)),
      bottom: Math.max(...children.map(entry => entry.bounds.bottom)),
    };
    if (hasStyle(node.group) && bounds.right > bounds.left && bounds.bottom > bounds.top) {
      const style = node.group.style;
      if (precise && isolatedGroup(node.group)) {
        const masked = maskedGroupBounds(bounds, node.group);
        const width = masked.right - masked.left;
        const height = masked.bottom - masked.top;
        if (width > 0 && height > 0) {
          const colorStyle = prepareColorStyle(style, width, height);
          const inner = hasInnerRasterStyle(style);
          const outer = hasOuterStyle(style);
          if (!outer && !inner) return { ...node, content, bounds: masked, precise, colorStyle };
          const frame = styleFrame(width, height, style);
          const left = masked.left + frame.x;
          const top = masked.top + frame.y;
          return { ...node, content, precise, colorStyle,
            bounds: { left, top, right: left + frame.width, bottom: top + frame.height },
            silhouetteStyle: { bounds: masked, pad: styleHalo(style), inner, outer } };
        }
      }
      const frame = styleFrame(bounds.right - bounds.left, bounds.bottom - bounds.top, node.group.style);
      const left = bounds.left + frame.x;
      const top = bounds.top + frame.y;
      return { ...node, content, bounds: { left, top, right: left + frame.width, bottom: top + frame.height },
        compatibility: compatibilityGroup(node, artboards, deferredLayers) };
    }
    return { ...node, content, bounds, precise };
  });
}

function blendStack(output, plan, content, boards, buffers, depth = 0) {
  for (let index = 0; index < content.length; index++) {
    const entry = content[index];
    if (entry.group) {
      if (entry.group.opacity === 0) continue;
      if (entry.compatibility) {
        drawCompatibility(output, plan, entry.bounds, entry.compatibility, entry.group.opacity ?? 1,
          blendChannels[entry.group.blend]);
      } else if (entry.silhouetteStyle) blendStyledGroup(output, plan, entry, boards, buffers, depth);
      else if (isolatedGroup(entry.group)) blendGroup(output, plan, entry, boards, buffers, depth);
      else blendStack(output, plan, entry.content, boards, buffers, depth);
      continue;
    }
    const first = index + 1;
    if (!entry.adjust) while (content[index + 1]?.layer?.clipped) index++;
    if (entry.deferred) continue;
    if (index >= first) blendClipped(output, plan, entry, content.slice(first, index + 1), buffers, depth);
    else if (entry.outer) blendOuterStyle(output, plan, entry, buffers, depth);
    else drawEntry(output, plan, entry);
  }
}

function drawEntry(output, plan, entry) {
  if (entry.deferred) return;
  if (entry.adjust) entry.adjust(output, plan);
  else if (entry.compatibility) {
    drawCompatibility(output, plan, entry.bounds, entry.compatibility, entry.layer.opacity, entry.blend);
  } else if (entry.aligned) blendAligned(output, plan, entry);
  else blendAffine(output, plan, entry);
}

const tilePixels = groupTileSide * groupTileSide;
const haloCacheBudget = 8 * 1024 * 1024;
const nestedTileBatchSize = 32;

export function linearTileAt(plan, column, row) {
  const x = plan.x + Math.floor((column - plan.x) / groupTileSide) * groupTileSide;
  const y = plan.y + Math.floor((row - plan.y) / groupTileSide) * groupTileSide;
  return { x, y, width: Math.min(groupTileSide, plan.x + plan.width - x),
    height: Math.min(groupTileSide, plan.y + plan.height - y) };
}

function localScene(base, entries = []) {
  const layers = [{ ...base, groupId: null, opacity: 1, blend: 'source-over', clipped: false }];
  let deferredLayers;
  for (const entry of entries) {
    const layer = { ...entry.layer, groupId: null };
    layers.push(layer);
    if (entry.deferred) (deferredLayers ??= new Set()).add(layer);
  }
  return { layers, groups: [], artboards: [], deferredLayers };
}

function drawCompatibility(output, plan, bounds, scene, opacity, blend) {
  const x = Math.max(plan.x, Math.floor(bounds.left));
  const y = Math.max(plan.y, Math.floor(bounds.top));
  const width = Math.min(plan.x + plan.width, Math.ceil(bounds.right)) - x;
  const height = Math.min(plan.y + plan.height, Math.ceil(bounds.bottom)) - y;
  if (width <= 0 || height <= 0) return;
  const surface = canvas(width, height);
  compositeRegion(scene, surface, { x, y });
  blendEncodedSurface(output, plan, { x, y, width, height }, surface, opacity, blend);
}

function blendEncodedSurface(output, plan, { x, y, width, height }, surface, opacity, blend) {
  const context = surface.getContext('2d');
  for (let row = 0; row < height; row += 64) {
    const rows = Math.min(64, height - row);
    const rgba = context.getImageData(0, row, width, rows).data;
    for (let offset = 0, from = 0; offset < rows; offset++) {
      let target = ((y + row + offset - plan.y) * plan.width + x - plan.x) * 4;
      for (let column = 0; column < width; column++, from += 4, target += 4) {
        const alpha = rgba[from + 3] * opacity / 255;
        if (alpha) {
          storePixel(output, target, alpha, linearByte[rgba[from]] * alpha,
            linearByte[rgba[from + 1]] * alpha, linearByte[rgba[from + 2]] * alpha, blend);
        }
      }
    }
  }
}

function layerStyleTile({ width, height }, buffers, depth) {
  const { surface, pixels } = buffers.styles[depth] ??= {
    surface: canvas(1, 1), pixels: new Float32Array(tilePixels * 4),
  };
  if (surface.width !== width) surface.width = width;
  if (surface.height !== height) surface.height = height;
  const context = surface.getContext('2d', { willReadFrequently: true });
  context.clearRect(0, 0, width, height);
  return { context, surface, pixels };
}

function drawStyleRaster(context, tile, { a, b, c, d, e, f }, surface, x = 0, y = 0) {
  context.setTransform(a, b, c, d, e - tile.x, f - tile.y);
  context.drawImage(surface, x, y);
  context.resetTransform();
}

function blendOuterStyle(output, plan, entry, buffers, depth) {
  if (!overlaps(entry.bounds, plan)) return;
  const { context, surface, pixels } = layerStyleTile(plan, buffers, depth);
  const outer = entry.outer.raster ??= rasterOuterStyle(entry.layer);
  drawStyleRaster(context, plan, entry.outer.matrix, outer.surface, outer.frame.x, outer.frame.y);
  pixels.fill(0, 0, plan.width * plan.height * 4);
  blendEncodedSurface(pixels, plan, plan, surface, 1, null);
  drawEntry(pixels, plan, entry.body);
  blendTile(output, plan, plan, pixels, entry.layer.opacity, entry.blend);
}

function blendTile(output, plan, tile, buffer, opacity, blend, mask = null, coverage = null) {
  const { x, y, width, height } = tile;
  for (let row = 0, from = 0; row < height; row++) {
    let target = ((y + row - plan.y) * plan.width + x - plan.x) * 4;
    for (let column = 0; column < width; column++, from += 4, target += 4) {
      const alpha = (coverage ? coverage[from / 4] : buffer[from + 3]) * opacity * (mask ? mask[from + 3] / 255 : 1);
      if (alpha) {
        storePixel(output, target, alpha, buffer[from] * alpha,
          buffer[from + 1] * alpha, buffer[from + 2] * alpha, blend);
      }
    }
  }
}

function blendClipped(output, plan, base, entries, buffers, depth) {
  const { bounds } = base;
  if (base.compatibility || base.outer || entries.some(entry => entry.compatibility)) {
    drawCompatibility(output, plan, bounds, localScene(base.layer, entries), base.layer.opacity, base.blend);
    return;
  }
  const left = Math.max(plan.x, Math.floor(bounds.left));
  const top = Math.max(plan.y, Math.floor(bounds.top));
  const right = Math.min(plan.x + plan.width, Math.ceil(bounds.right));
  const bottom = Math.min(plan.y + plan.height, Math.ceil(bounds.bottom));
  if (left >= right || top >= bottom) return;
  const { pixels, coverage } = buffers.clippings[depth] ??= {
    pixels: new Float32Array(tilePixels * 4),
    coverage: new Float32Array(tilePixels),
  };
  const source = { ...base, layer: { ...base.layer, opacity: 1 }, blend: null };
  for (let y = top; y < bottom; y += groupTileSide) {
    for (let x = left; x < right; x += groupTileSide) {
      const tile = { x, y, width: Math.min(right - x, groupTileSide), height: Math.min(bottom - y, groupTileSide) };
      const count = tile.width * tile.height;
      pixels.fill(0, 0, count * 4);
      drawEntry(pixels, tile, source);
      for (let i = 0; i < count; i++) {
        coverage[i] = pixels[i * 4 + 3];
        pixels[i * 4 + 3] = 1;
      }
      for (const layer of entries) {
        if (layer.outer) blendOuterStyle(pixels, tile, layer, buffers, depth);
        else drawEntry(pixels, tile, layer);
      }
      if (base.clippingStyle) blendClippingStyle(output, plan, tile, base, pixels, coverage, buffers, depth);
      else blendTile(output, plan, tile, pixels, base.layer.opacity, base.blend, null, coverage);
    }
  }
}

function blendClippingStyle(output, plan, tile, base, body, coverage, buffers, depth) {
  const style = base.clippingStyle;
  const count = tile.width * tile.height;
  for (let pixel = 0; pixel < count; pixel++) body[pixel * 4 + 3] = coverage[pixel];
  style.color?.(body, tile);
  if (!style.inner && !style.outer) {
    blendTile(output, plan, tile, body, base.layer.opacity, base.blend);
    return;
  }
  const { context, surface, pixels } = layerStyleTile(tile, buffers, depth);
  if (style.inner) {
    const inner = style.innerRaster ??= rasterInnerStyle(base.layer);
    drawStyleRaster(context, tile, style.matrix, inner);
    applyEncodedForeground(body, context.getImageData(0, 0, tile.width, tile.height).data);
  }
  if (style.outer) {
    context.clearRect(0, 0, tile.width, tile.height);
    const outer = style.outerRaster ??= rasterOuterStyle(base.layer);
    drawStyleRaster(context, tile, style.matrix, outer.surface, outer.frame.x, outer.frame.y);
    pixels.fill(0, 0, count * 4);
    blendEncodedSurface(pixels, tile, tile, surface, 1, null);
    blendTile(pixels, tile, tile, body, 1, null);
  }
  blendTile(output, plan, tile, style.outer ? pixels : body, base.layer.opacity, base.blend);
}

function blendGroup(output, plan, { group, content, bounds, colorStyle }, boards, buffers, depth) {
  const mask = group.mask?.enabled ? group.mask : null;
  const board = boards.get(group.id);
  const left = Math.max(plan.x, Math.floor(bounds.left), mask?.x ?? -Infinity, board?.x ?? -Infinity);
  const top = Math.max(plan.y, Math.floor(bounds.top), mask?.y ?? -Infinity, board?.y ?? -Infinity);
  const right = Math.min(plan.x + plan.width, Math.ceil(bounds.right),
    mask ? mask.x + mask.surface.width : Infinity, board ? board.x + board.width : Infinity);
  const bottom = Math.min(plan.y + plan.height, Math.ceil(bounds.bottom),
    mask ? mask.y + mask.surface.height : Infinity, board ? board.y + board.height : Infinity);
  if (left >= right || top >= bottom) return;
  const matte = mask?.surface.getContext('2d');
  const buffer = buffers.groups[depth] ??= new Float32Array(tilePixels * 4);
  const blend = blendChannels[group.blend];
  const opacity = group.opacity ?? 1;
  for (let y = top; y < bottom; y += groupTileSide) {
    for (let x = left; x < right; x += groupTileSide) {
      const width = Math.min(right - x, groupTileSide);
      const height = Math.min(bottom - y, groupTileSide);
      buffer.fill(0, 0, width * height * 4);
      const tile = { x, y, width, height };
      blendStack(buffer, tile, content, boards, buffers, depth + 1);
      colorStyle?.(buffer, { x: x - bounds.left, y: y - bounds.top, width, height });
      const coverage = matte?.getImageData(x - mask.x, y - mask.y, width, height).data;
      blendTile(output, plan, tile, buffer, opacity, blend, coverage);
    }
  }
}

function paddedTile({ x, y, width, height }, pad) {
  return { x: x - pad, y: y - pad, width: width + 2 * pad, height: height + 2 * pad };
}

function silhouetteBuffer(width, height, buffers, depth) {
  const scratch = buffers.silhouettes[depth] ??= { surface: canvas(1, 1), image: null };
  const { surface } = scratch;
  if (surface.width !== width) surface.width = width;
  if (surface.height !== height) surface.height = height;
  const context = surface.getContext('2d');
  const image = scratch.image;
  if (!image || image.width < width || image.height < height) {
    scratch.image = context.createImageData(Math.max(width, image?.width ?? 0), Math.max(height, image?.height ?? 0));
  } else {
    for (let row = 0; row < height; row++) {
      const start = row * image.width * 4;
      image.data.fill(0, start, start + width * 4);
    }
  }
  return { surface, context, image: scratch.image };
}

function groupHaloSamples(entry, block, boards, buffers, depth) {
  const cache = buffers.haloTiles ??= createLinearTileCache(haloCacheBudget);
  const { x, y, width, height } = block;
  const key = [cache.identity(entry), x, y, width, height].join(':');
  const retained = cache.read(key);
  if (retained) return retained;
  const samples = new Float32Array(width * height * 4);
  blendStack(samples, block, entry.content, boards, buffers, depth + 1);
  cache.write(key, samples);
  return samples;
}

function groupStyleSilhouette(entry, tile, boards, buffers, depth, body) {
  const { bounds, pad } = entry.silhouetteStyle;
  const { x, y, width, height } = paddedTile(tile, pad);
  const { surface, context, image } = silhouetteBuffer(width, height, buffers, depth);
  const mask = entry.group.mask?.enabled ? entry.group.mask : null;
  const bodyLeft = Math.floor(bounds.left);
  const bodyTop = Math.floor(bounds.top);
  const bodyRight = Math.ceil(bounds.right);
  const bodyBottom = Math.ceil(bounds.bottom);
  const left = Math.max(x, bodyLeft);
  const top = Math.max(y, bodyTop);
  const right = Math.min(x + width, bodyRight);
  const bottom = Math.min(y + height, bodyBottom);
  if (left >= right || top >= bottom) {
    context.clearRect(0, 0, width, height);
    return surface;
  }
  const matte = mask?.surface.getContext('2d');
  // Document-aligned blocks let adjacent halos share the same Float32 group samples.
  for (let row = linearTileOrigin(top); row < bottom; row += groupTileSide) {
    for (let column = linearTileOrigin(left); column < right; column += groupTileSide) {
      const bx = Math.max(column, bodyLeft);
      const by = Math.max(row, bodyTop);
      const endX = Math.min(column + groupTileSide, bodyRight);
      const endY = Math.min(row + groupTileSide, bodyBottom);
      const block = { x: bx, y: by, width: endX - bx, height: endY - by };
      const samples = groupHaloSamples(entry, block, boards, buffers, depth);
      const firstX = Math.max(bx, left);
      const firstY = Math.max(by, top);
      const copyWidth = Math.min(endX, right) - firstX;
      const copyHeight = Math.min(endY, bottom) - firstY;
      const coverage = matte?.getImageData(firstX - mask.x, firstY - mask.y, copyWidth, copyHeight).data;
      for (let j = 0, matteIndex = 3; j < copyHeight; j++) {
        const cy = firstY + j - tile.y;
        const inRow = cy >= 0 && cy < tile.height;
        let from = ((firstY - by + j) * block.width + firstX - bx) * 4;
        let at = ((firstY + j - y) * image.width + firstX - x) * 4 + 3;
        for (let i = 0; i < copyWidth; i++, from += 4, at += 4, matteIndex += 4) {
          const alpha = samples[from + 3] * (coverage ? coverage[matteIndex] / 255 : 1);
          image.data[at] = alpha * 255;
          const cx = firstX + i - tile.x;
          if (!alpha || !inRow || cx < 0 || cx >= tile.width) continue;
          const target = (cy * tile.width + cx) * 4;
          body[target] = samples[from];
          body[target + 1] = samples[from + 1];
          body[target + 2] = samples[from + 2];
          body[target + 3] = alpha;
        }
      }
    }
  }
  context.putImageData(image, 0, 0, 0, 0, width, height);
  return surface;
}

function blendStyledGroup(output, plan, entry, boards, buffers, depth) {
  const { bounds, group, silhouetteStyle, colorStyle } = entry;
  const board = boards.get(group.id);
  const x = Math.max(plan.x, Math.floor(bounds.left), board?.x ?? -Infinity);
  const y = Math.max(plan.y, Math.floor(bounds.top), board?.y ?? -Infinity);
  const right = Math.min(plan.x + plan.width, Math.ceil(bounds.right), board ? board.x + board.width : Infinity);
  const bottom = Math.min(plan.y + plan.height, Math.ceil(bounds.bottom), board ? board.y + board.height : Infinity);
  if (right <= x || bottom <= y) return;
  const tile = { x, y, width: right - x, height: bottom - y };
  const { pad, bounds: bodyBounds, inner, outer } = silhouetteStyle;
  const { body, pixels, surface } = buffers.groupStyles[depth] ??= {
    body: new Float32Array(tilePixels * 4), pixels: new Float32Array(tilePixels * 4), surface: canvas(1, 1),
  };
  const count = tile.width * tile.height * 4;
  body.fill(0, 0, count);
  const silhouette = groupStyleSilhouette(entry, tile, boards, buffers, depth, body);
  colorStyle?.(body, { ...tile, x: x - bodyBounds.left, y: y - bodyBounds.top });
  if (surface.width !== tile.width) surface.width = tile.width;
  if (surface.height !== tile.height) surface.height = tile.height;
  const context = surface.getContext('2d', { willReadFrequently: true });
  context.clearRect(0, 0, tile.width, tile.height);
  if (inner) {
    context.save();
    context.translate(-pad, -pad);
    drawInnerEffects(context, silhouette, group.style);
    context.restore();
    applyEncodedForeground(body, context.getImageData(0, 0, tile.width, tile.height).data);
  }
  if (outer) {
    context.clearRect(0, 0, tile.width, tile.height);
    drawOuterEffects(context, silhouette, group.style, -pad, -pad);
    pixels.fill(0, 0, count);
    blendEncodedSurface(pixels, tile, tile, surface, 1, null);
    blendTile(pixels, tile, tile, body, 1, null);
  }
  blendTile(output, plan, tile, outer ? pixels : body, group.opacity ?? 1, blendChannels[group.blend]);
}

function intersectRegions(a, b) {
  if (!b) return a;
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const width = Math.min(a.x + a.width, b.x + b.width) - x;
  const height = Math.min(a.y + a.height, b.y + b.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

function groupInputRegion(groupId, plan, groups, boards) {
  let region = plan;
  for (const id of ancestors(groups, groupId).reverse()) {
    const group = groups.get(id);
    if (!group || !isolatedGroup(group)) continue;
    // The board clips the finished effect, while the mask clips the body that casts the shadow.
    region = intersectRegions(region, boards.get(id));
    if (!region) return null;
    const style = group.style;
    if (hasOuterStyle(style) || hasInnerRasterStyle(style)) {
      const padded = paddedTile(region, styleHalo(style));
      const x = linearTileOrigin(padded.x);
      const y = linearTileOrigin(padded.y);
      region = { x, y, width: linearTileOrigin(padded.x + padded.width - 1) + groupTileSide - x,
        height: linearTileOrigin(padded.y + padded.height - 1) + groupTileSide - y };
    }
    if (group.mask?.enabled) {
      const { x, y, surface } = group.mask;
      region = intersectRegions(region, { x, y, width: surface.width, height: surface.height });
      if (!region) return null;
    }
  }
  return region;
}

function nestedLayerRegion(layer, plan, groups, boards) {
  const region = groupInputRegion(layer.groupId, plan, groups, boards);
  if (!region) return null;
  const { x, y, width, height } = region;
  const aligned = pixelAlignedMatrix(layer);
  const inverse = inverseMatrix(aligned ?? layerMatrix(layer));
  const points = [mapPoint(inverse, x, y), mapPoint(inverse, x + width, y),
    mapPoint(inverse, x, y + height), mapPoint(inverse, x + width, y + height)];
  const xs = points.map(point => point.x);
  const ys = points.map(point => point.y);
  const { width: sourceWidth, height: sourceHeight } = layer.surface;
  const margin = aligned ? 0 : 1;
  const left = Math.max(0, Math.floor(Math.min(...xs)) - margin);
  const top = Math.max(0, Math.floor(Math.min(...ys)) - margin);
  const right = Math.min(sourceWidth, Math.ceil(Math.max(...xs)) + margin);
  const bottom = Math.min(sourceHeight, Math.ceil(Math.max(...ys)) + margin);
  if (right <= left || bottom <= top) return null;
  const step = aligned ? 1 : blockSide;
  const halo = filterHalo(layer.filters);
  const startX = Math.max(0, Math.floor(left / step) * step - halo);
  const startY = Math.max(0, Math.floor(top / step) * step - halo);
  return { x: startX, y: startY,
    width: Math.min(sourceWidth, Math.ceil(right / step) * step + halo) - startX,
    height: Math.min(sourceHeight, Math.ceil(bottom / step) * step + halo) - startY };
}

async function withPreparedStack(layers, options, profileConverters, apply) {
  const { useCurrentPixels = false, isCurrent = () => true, groups = [], artboards = [],
    deferredLayers } = options;
  const visible = layers.filter(layer => layer.opacity);
  const clipping = new Map();
  const preciseBases = new Set();
  const hasPrecise = layer => useCurrentPixels ?
    deferredLayers?.get(layer) || workingRaster(layer) || hasNativeSurface(layer) || hasNestedRaster(layer) :
    layer.sourceRaster;
  for (const [index, layer] of visible.entries()) {
    const base = layer.clipped && clippingBase(visible, index);
    if (!base) continue;
    clipping.set(layer, base);
    if (hasPrecise(layer) || hasPrecise(base)) preciseBases.add(base);
  }
  const prepared = new Map();
  const byGroup = groupMap(groups);
  const boards = new Map(artboards.map(board => [board.groupId, board]));
  const nestedInputs = [];
  const sourceCache = { blocks: new Map(), key: -1, block: null };
  async function render(index) {
    if (!isCurrent()) return false;
    const layer = visible[index];
    if (!layer) {
      const content = prepareGroups(orderedGroupContents(groups, visible), prepared, artboards, deferredLayers);
      return apply({ content, boards, nestedInputs });
    }
    if (layer.adjustment) {
      prepared.set(layer, { layer, adjust: prepareLinearAdjustment(layer) });
      return render(index + 1);
    }
    const deferred = deferredLayers?.has(layer);
    const edited = useCurrentPixels && !deferred ? workingRaster(layer) : null;
    const { surface } = layer;
    const sourceId = useCurrentPixels && !deferred && !edited ? nestedRasterIdentity(layer) : null;
    let nested = null;
    if (sourceId !== null) {
      let raster;
      const project = region => nestedLayerRegion(layer, region, byGroup, boards);
      const projection = [];
      for (const id of ancestors(byGroup, layer.groupId)) {
        const group = byGroup.get(id);
        if (group && isolatedGroup(group)) projection.push(group, boards.get(id));
      }
      nested = { width: surface.width, height: surface.height, depth: 32, readBlock: rect => raster.readBlock(rect) };
      nestedInputs.push({
        layer,
        sourceId,
        projection,
        areaScale: layer.scale * (layer.scaleY ?? layer.scale),
        revision: () => nestedRasterRevision(layer),
        hold: getNestedRasterHold(layer),
        project,
        setRaster(value) { raster = value; },
        release() { raster = null; },
      });
    }
    const native = !deferred && !edited && !nested && (!useCurrentPixels || hasNativeSurface(layer));
    const precise = deferred ? deferredLayers.get(layer) : Boolean(edited || nested || native);
    const style = layer.style;
    const styled = hasStyle(layer);
    const base = clipping.get(layer);
    const styledBase = preciseBases.has(layer) && styled;
    const preciseStyle = base ? preciseBases.has(base) : precise || styledBase;
    const compatibility = styled && !preciseStyle;
    if (deferred) {
      prepared.set(layer, { layer, precise: precise && !compatibility, compatibility, deferred,
        bounds: layerBounds(layer, true) });
      return render(index + 1);
    }
    if (compatibility) {
      prepared.set(layer, { layer, compatibility: localScene(layer),
        blend: blendChannels[layer.blend], bounds: layerBounds(layer, true) });
      return render(index + 1);
    }
    const raw = layer.sourceRaster;
    const source = edited ?? nested ?? (!native ? { surface, width: surface.width, height: surface.height,
      channels: 4, depth: 8 } : layer.channelCorrections?.length ?
      { ...raw, correctSamples: prepareSourceChannelCorrection(raw, layer.channelCorrections) } : raw);
    const innerStyle = preciseStyle && !styledBase && prepareInnerStyle(layer);
    const preciseOuter = preciseStyle && hasOuterStyle(style);
    function prepare(convert) {
      if (styledBase) {
        const entry = prepareLayer(layer, source, convert, sourceCache, index);
        const matrix = layerMatrix(layer);
        const color = prepareColorStyle(style, surface.width, surface.height, inverseMatrix(matrix));
        return { ...entry, precise, bounds: layerBounds(layer, true),
          clippingStyle: { matrix, color, inner: hasInnerRasterStyle(style), outer: preciseOuter } };
      }
      if (!preciseOuter) return { ...prepareLayer(layer, source, convert, sourceCache, index, innerStyle), precise };
      const local = { ...layer, opacity: 1, blend: 'source-over' };
      const body = prepareLayer(local, source, convert, sourceCache, index, innerStyle);
      return { layer, body, precise, blend: blendChannels[layer.blend], bounds: layerBounds(layer, true),
        outer: { matrix: layerMatrix(layer) } };
    }
    if (native && layer.sourceProfile) {
      const cmykDepth = source.model === 'cmyk' ? source.depth : 0;
      const { base64 } = layer.sourceProfile;
      if (!profileConverters.has(base64)) profileConverters.set(base64, new Map());
      const converters = profileConverters.get(base64);
      const existing = converters.get(cmykDepth);
      if (existing) {
        prepared.set(layer, prepare(existing));
        return render(index + 1);
      }
      return withLinearRgbProfile(layer.sourceProfile, convert => {
        if (!isCurrent()) return false;
        converters.set(cmykDepth, convert);
        prepared.set(layer, prepare(convert));
        return render(index + 1);
      }, cmykDepth);
    }
    prepared.set(layer, prepare(null));
    return render(index + 1);
  }
  return render(0);
}

function overlaps(bounds, tile) {
  return !bounds || (bounds.left < tile.x + tile.width && bounds.right > tile.x &&
    bounds.top < tile.y + tile.height && bounds.bottom > tile.y);
}

function tileKey(content, tile, boards, cache, revisions) {
  const key = [tile.x, tile.y, tile.width, tile.height];
  function addLayer({ layer, precise }) {
    key.push(cache.identity(layer), Number(Boolean(precise)));
    const revision = revisions?.get(layer);
    if (revision !== undefined) key.push('n', revision);
  }
  function add(entries, region) {
    for (let index = 0; index < entries.length; index++) {
      const entry = entries[index];
      if (entry.group) {
        const isolated = isolatedGroup(entry.group);
        if (region && isolated && !overlaps(entry.bounds, region)) continue;
        const start = key.length;
        const board = boards.get(entry.group.id);
        key.push('g', cache.identity(entry.group), board ? cache.identity(board) : 0);
        if (entry.colorStyle && activeStyle(entry.group.style.gradient)) {
          const { left, top, right, bottom } = entry.silhouetteStyle?.bounds ?? entry.bounds;
          key.push('f', left, top, right, bottom);
        }
        const source = region && entry.silhouetteStyle ? paddedTile(region, entry.silhouetteStyle.pad) : region;
        const childStart = key.length;
        add(entry.content, entry.compatibility ? null : source);
        if (!isolated && !entry.compatibility && key.length === childStart) {
          key.length = start;
          continue;
        }
        key.push('/');
        continue;
      }
      const first = index + 1;
      if (!entry.adjust) while (entries[index + 1]?.layer?.clipped) index++;
      if (region && !overlaps(entry.bounds, region)) continue;
      addLayer(entry);
      if (first <= index) key.push('c', index - first + 1);
      for (let clipped = first; clipped <= index; clipped++) addLayer(entries[clipped]);
    }
  }
  add(content, tile);
  return key.join(':');
}

function* planTiles(plan, side = groupTileSide) {
  const right = plan.x + plan.width;
  const bottom = plan.y + plan.height;
  for (let y = plan.y; y < bottom; y += side) {
    for (let x = plan.x; x < right; x += side) {
      yield { x, y, width: Math.min(side, right - x), height: Math.min(side, bottom - y) };
    }
  }
}

function requestedRegions(plan, tiles) {
  if (!tiles || tiles.reduce((area, tile) => area + tile.width * tile.height, 0) === plan.width * plan.height) {
    return [plan];
  }
  // Keep gaps between cached output tiles while joining adjacent misses on a row.
  const regions = [];
  for (const { x, y, width, height } of tiles) {
    const last = regions.at(-1);
    if (last?.y === y && last.height === height && last.x + last.width === x) last.width += width;
    else regions.push({ x, y, width, height });
  }
  return regions;
}

async function drawLinearTileBatch(stacks, plan, tiles, options, buffers, receive) {
  const { cache, isCurrent = () => true, yieldFrame } = options;
  const identities = cache ?? (stacks.length > 1 ? createLinearTileCache(0) : null);
  const versions = stacks.map(stack => inputRevisions(stack.nestedInputs));
  const revisions = identities && versions.some(Boolean) ? new Map(stacks.flatMap(({ nestedInputs }) =>
    nestedInputs.map(input => [input.layer, input.revision()]))) : null;
  const jobs = [];
  const missing = stacks.map(() => []);
  let deadline = performance.now() + 12;
  for (const tile of tiles) {
    if (!isCurrent()) return false;
    const inputs = [];
    for (const [index, { content, boards, nestedInputs }] of stacks.entries()) {
      const key = identities && tileKey(content, tile, boards, identities, revisions);
      const first = inputs[0];
      if (key && key === first?.key) {
        inputs.push(first);
        continue;
      }
      const data = cache?.read(key);
      if (!data && nestedInputs.length) missing[index].push(tile);
      inputs.push({ key, data, content, boards });
    }
    jobs.push({ tile, inputs });
    if (yieldFrame && performance.now() > deadline) {
      await yieldFrame();
      deadline = performance.now() + 12;
    }
  }
  const requests = new Map();
  for (const [index, tilesToLoad] of missing.entries()) {
    if (!tilesToLoad.length) continue;
    const regions = requestedRegions(plan, tilesToLoad);
    for (const input of stacks[index].nestedInputs) {
      if (!isCurrent()) return false;
      let request = requests.get(input.sourceId);
      if (!request) {
        request = { layer: input.layer, regions: [], inputs: [] };
        requests.set(input.sourceId, request);
      }
      request.regions.push(...regions.map(input.project).filter(Boolean));
      request.inputs.push(input);
    }
  }
  let incompatible = false;
  for (const { layer, regions, inputs } of requests.values()) {
    if (!isCurrent()) return false;
    const raster = await readNestedRaster(layer, regions, yieldFrame, isCurrent);
    if (!isCurrent()) return false;
    if (raster) for (const input of inputs) input.setRaster(raster);
    else incompatible = true;
  }
  if (incompatible || stacks.some((stack, index) =>
    versions[index] !== inputRevisions(stack.nestedInputs))) return null;
  for (const entry of jobs) {
    if (!isCurrent()) return false;
    const { tile, inputs } = entry;
    for (const input of inputs) {
      if (input.data) continue;
      input.data = new Float32Array(tile.width * tile.height * 4);
      blendStack(input.data, tile, input.content, input.boards, buffers);
      cache?.write(input.key, input.data);
    }
    receive(tile, inputs);
    entry.inputs = null;
    if (yieldFrame && performance.now() > deadline) {
      await yieldFrame();
      deadline = performance.now() + 12;
    }
  }
  return isCurrent();
}

function* splitTileBatches(tiles, size) {
  let batch = [];
  for (const tile of tiles) {
    batch.push(tile);
    if (batch.length !== size) continue;
    yield batch;
    batch = [];
  }
  if (batch.length) yield batch;
}

function copyTilePixels(output, target, tile, pixels) {
  const rowSize = tile.width * 4;
  for (let row = 0, from = 0; row < tile.height; row++, from += rowSize) {
    const to = ((tile.y + row - target.y) * target.width + tile.x - target.x) * 4;
    output.set(pixels.subarray(from, from + rowSize), to);
  }
}

function* splitRequestedTiles(tiles, side) {
  for (const target of tiles) {
    if (target.width <= side && target.height <= side) {
      yield target;
      continue;
    }
    for (const part of planTiles(target, side)) {
      const last = part.x + part.width === target.x + target.width &&
        part.y + part.height === target.y + target.height;
      yield { ...part, target, last };
    }
  }
}

function assembleRequestedTiles(receive) {
  let combined;
  return (part, inputs) => {
    const { target, last } = part;
    if (!target) {
      receive(part, inputs);
      return;
    }
    combined ??= inputs.map(() => ({ data: new Float32Array(target.width * target.height * 4) }));
    for (const [index, input] of inputs.entries()) copyTilePixels(combined[index].data, target, part, input.data);
    if (last) {
      receive(target, combined);
      combined = null;
    }
  };
}

const inputRevisions = inputs => inputs.map(input => input.revision()).join(',');

function nestedSourceArea(inputs) {
  const projections = new Map();
  let total = 0;
  for (const { layer, projection, areaScale } of inputs) {
    const previous = projections.get(layer);
    if (previous?.length === projection.length && projection.every((node, index) => node === previous[index])) {
      continue;
    }
    projections.set(layer, projection);
    total += 1 / Math.min(1, areaScale);
  }
  return total;
}

async function drawLinearTiles(stacks, plan, options, receive) {
  const buffers = { groups: [], clippings: [], styles: [], silhouettes: [], groupStyles: [] };
  const nested = stacks.flatMap(({ nestedInputs }) => nestedInputs);
  if (!options.allowTileReplay || !nested.length) {
    const tiles = options.tiles ?? planTiles(plan);
    return drawLinearTileBatch(stacks, plan, tiles, options, buffers, receive);
  }
  // Estimate the combined source area covered by an output tile across both scenes.
  const sourceArea = nestedSourceArea(nested);
  let side = groupTileSide;
  if (sourceArea > nestedTileBatchSize) {
    side /= sourceArea <= 4 * nestedTileBatchSize ? 2 : 4;
  }
  const split = options.tiles && side < groupTileSide;
  const tiles = split ? splitRequestedTiles(options.tiles, side) : options.tiles ?? planTiles(plan, side);
  const emit = split ? assembleRequestedTiles(receive) : receive;
  const area = sourceArea * (side / groupTileSide) ** 2;
  const size = Math.max(1, Math.floor(nestedTileBatchSize / area));
  const version = inputRevisions(nested);
  const heldInputs = nested.filter(input => input.hold);
  const regions = heldInputs.length > 1 ? requestedRegions(plan, options.tiles) : null;
  const holds = new Set();
  for (const input of heldInputs) {
    if (!regions || regions.some(input.project)) holds.add(input.hold);
  }
  const [hold] = holds;
  const release = holds.size === 1 ? hold() : null;
  try {
    for (const batch of splitTileBatches(tiles, size)) {
      const done = await drawLinearTileBatch(stacks, plan, batch, options, buffers, emit);
      for (const input of nested) input.release();
      if (!done) return done;
      if (version !== inputRevisions(nested)) return null;
    }
    return options.isCurrent?.() ?? true;
  } finally {
    release?.();
  }
}

function crossfadeTile(first, second, weight) {
  const output = new Float32Array(first.length);
  for (let pixel = 0; pixel < first.length; pixel += 4) {
    const left = first[pixel + 3] * (1 - weight);
    const right = second[pixel + 3] * weight;
    const alpha = left + right;
    if (!alpha) continue;
    for (let channel = pixel; channel < pixel + 3; channel++) {
      output[channel] = (first[channel] * left + second[channel] * right) / alpha;
    }
    output[pixel + 3] = alpha;
  }
  return output;
}

export async function renderLinearTiles(layers, plan, options, receive) {
  const profileConverters = new Map();
  const complete = await withPreparedStack(layers, options, profileConverters, first => {
    const fade = options.fade;
    if (!fade) return drawLinearTiles([first], plan, options, (tile, [input]) => receive(tile, input.data));
    const fadeOptions = { ...options, groups: fade.groups, artboards: fade.artboards };
    return withPreparedStack(fade.layers, fadeOptions, profileConverters,
      second => drawLinearTiles([first, second], plan, options, (tile, [a, b]) =>
        receive(tile, a.data === b.data ? a.data : crossfadeTile(a.data, b.data, fade.weight))));
  });
  // A retry rebuilds the current inputs. Streaming destinations replace pixels at the tile coordinates.
  return complete === null ? renderLinearTiles(layers, plan, options, receive) : complete;
}

export async function linearlyMergeLayers(layers, plan, options = {}) {
  const { width, height } = plan;
  const data = new Float32Array(width * height * 4);
  const complete = await renderLinearTiles(layers, plan, { ...options, allowTileReplay: true }, (tile, pixels) => {
    copyTilePixels(data, plan, tile, pixels);
  });
  return complete ? { data, width, height, depth: 32, model: 'rgb', channels: 4, alpha: 2 } : null;
}

export function linearDocumentLayers(state) {
  const hidden = hiddenGroups(state.groups.map(group => group.opacity === 0 ? { ...group, visible: false } : group));
  return state.layers.filter((layer, index) => {
    if (!layer.visible || !layer.opacity || hidden.has(layer.groupId)) return false;
    if (!layer.clipped) return true;
    const base = clippingBase(state.layers, index);
    return base?.visible && base.opacity;
  });
}

export function regionalDocumentLayers(state, tiles) {
  const layers = linearDocumentLayers(state);
  let plan = null;
  if (tiles.length) {
    const x = Math.min(...tiles.map(tile => tile.x));
    const y = Math.min(...tiles.map(tile => tile.y));
    const right = Math.max(...tiles.map(tile => tile.x + tile.width));
    const bottom = Math.max(...tiles.map(tile => tile.y + tile.height));
    plan = { x, y, width: right - x, height: bottom - y };
  }
  const regions = plan ? requestedRegions(plan, tiles) : tiles;
  const groups = groupMap(state.groups);
  const boards = new Map((state.artboards ?? []).map(board => [board.groupId, board]));
  const needed = new Set();
  const clipping = new Map();
  const groupRegions = new Map();
  for (const [index, layer] of layers.entries()) {
    if (layer.adjustment) continue;
    const bounds = layerBounds(layer, true);
    let projected = groupRegions.get(layer.groupId);
    if (!projected) {
      projected = [];
      groupRegions.set(layer.groupId, projected);
    }
    if (regions.some((tile, tileIndex) => {
      if (projected[tileIndex] === undefined) {
        projected[tileIndex] = groupInputRegion(layer.groupId, paddedTile(tile, 1), groups, boards);
      }
      const input = projected[tileIndex];
      return input && overlaps(bounds, input);
    })) needed.add(layer);
    const base = layer.clipped && clippingBase(layers, index);
    if (base) clipping.set(layer, base);
  }
  for (const [layer, base] of clipping) if (!needed.has(base)) needed.delete(layer);
  const neededGroups = new Set();
  for (const layer of needed) for (const id of ancestors(groups, layer.groupId)) neededGroups.add(id);
  return { layers, needed, neededGroups, plan };
}
