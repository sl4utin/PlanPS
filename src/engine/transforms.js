import { inverseMatrix, layerMatrix, mapPoint } from './geometry.js';
import { canvas } from './raster.js';

export function transformHandles(layer, gap) {
  const matrix = layerMatrix(layer);
  const { width, height } = layer.surface;
  const center = mapPoint(matrix, width / 2, height / 2);
  const corners = [[0, 0], [width, 0], [width, height], [0, height]].map(([x, y]) => mapPoint(matrix, x, y));
  const sides = [
    { ...mapPoint(matrix, width / 2, 0), kind: 'scale-y', sign: -1 },
    { ...mapPoint(matrix, width, height / 2), kind: 'scale-x', sign: 1 },
    { ...mapPoint(matrix, width / 2, height), kind: 'scale-y', sign: 1 },
    { ...mapPoint(matrix, 0, height / 2), kind: 'scale-x', sign: -1 },
  ];
  const top = sides[0];
  const length = Math.hypot(top.x - center.x, top.y - center.y);
  const rotate = { x: top.x + gap * (top.x - center.x) / length,
    y: top.y + gap * (top.y - center.y) / length, kind: 'rotate' };
  const handles = [rotate, ...corners.map(point => ({ ...point, kind: 'scale' })), ...sides];
  return { matrix, center, corners, top, handles };
}

export function handleTransform(layer, frame, handle, start, end, snap) {
  const { center, matrix } = frame;
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  if (!dx && !dy) return {};
  if (handle.kind === 'rotate') {
    const angle = point => Math.atan2(point.y - center.y, point.x - center.x);
    if (Math.hypot(end.x - center.x, end.y - center.y) < 1e-6) return {};
    const degrees = layer.rotation + (angle(end) - angle(start)) * 180 / Math.PI;
    const step = snap ? 15 : 1;
    const rotation = ((Math.round(degrees / step) * step + 180) % 360 + 360) % 360 - 180;
    return { rotation };
  }
  const oldX = layer.scale;
  const oldY = layer.scaleY ?? oldX;
  const clamp = value => Math.max(.1, Math.min(4, value));
  const rounded = value => Math.round(clamp(value) * 100) / 100;
  let scale = oldX;
  let scaleY = oldY;
  if (handle.kind === 'scale') {
    const x = handle.x - center.x;
    const y = handle.y - center.y;
    const amount = 1 + (dx * x + dy * y) / (x * x + y * y);
    const ratio = Math.max(.1 / Math.min(oldX, oldY), Math.min(4 / Math.max(oldX, oldY), amount));
    scale = rounded(oldX * ratio);
    scaleY = rounded(oldY * ratio);
  } else {
    const inverse = inverseMatrix(matrix);
    const x = inverse.a * dx + inverse.c * dy;
    const y = inverse.b * dx + inverse.d * dy;
    if (handle.kind === 'scale-x') scale = rounded(oldX * (1 + handle.sign * 2 * x / layer.surface.width));
    else scaleY = rounded(oldY * (1 + handle.sign * 2 * y / layer.surface.height));
  }
  return { scale, scaleY: scaleY === scale ? null : scaleY };
}

export function warpCorners() {
  return [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
}

export function changedWarpCorners(corners) {
  return corners.some(({ x, y }, index) => x !== Number(index === 1 || index === 2) || y !== Number(index >= 2));
}

export function moveWarpCorner(corners, active, point) {
  const clamp = value => Math.max(0, Math.min(1, value));
  const next = corners.map((corner, index) => index === active ? { x: clamp(point.x), y: clamp(point.y) } : corner);
  return validWarpCorners(next) ? next : corners;
}

function validWarpCorners(points) {
  return points.every(({ x, y }, index) => {
    const next = points[(index + 1) % 4];
    const after = points[(index + 2) % 4];
    return (next.x - x) * (after.y - y) - (next.y - y) * (after.x - x) > 1e-4;
  });
}

export function warpProjection(corners) {
  const [p, q, r, s] = corners;
  const dx1 = q.x - r.x;
  const dx2 = s.x - r.x;
  const dx = p.x - q.x + r.x - s.x;
  const dy1 = q.y - r.y;
  const dy2 = s.y - r.y;
  const dy = p.y - q.y + r.y - s.y;
  const divisor = dx1 * dy2 - dx2 * dy1;
  const u = (dx * dy2 - dx2 * dy) / divisor;
  const v = (dx1 * dy - dx * dy1) / divisor;
  return [q.x - p.x + u * q.x, s.x - p.x + v * s.x, p.x,
    q.y - p.y + u * q.y, s.y - p.y + v * s.y, p.y, u, v, 1];
}

export function inverseProjection([a, b, c, d, e, f, g, h, i]) {
  // The common determinant cancels in homogeneous coordinates.
  return [e * i - f * h, c * h - b * i, b * f - c * e,
    f * g - d * i, a * i - c * g, c * d - a * f,
    d * h - e * g, b * g - a * h, a * e - b * d];
}

export function projectPoint([a, b, c, d, e, f, g, h, i], x, y) {
  const w = g * x + h * y + i;
  return { x: (a * x + b * y + c) / w, y: (d * x + e * y + f) / w };
}

function warpBuffer(source) {
  const { width, height } = source;
  const surface = canvas(width, height);
  const context = surface.getContext('2d');
  const image = context.createImageData(width, height);
  return {
    surface, context, image, output: image.data,
    source: source.getContext('2d').getImageData(0, 0, width, height).data,
  };
}

function sampleWarp({ source, output: data }, offset, topLeft, topRight, bottomLeft, bottomRight, dx, dy, coverage) {
  const a = source[topLeft + 3] * (1 - dx) * (1 - dy);
  const b = source[topRight + 3] * dx * (1 - dy);
  const c = source[bottomLeft + 3] * (1 - dx) * dy;
  const d = source[bottomRight + 3] * dx * dy;
  const total = a + b + c + d;
  if (!total) return;
  for (let channel = 0; channel < 3; channel++) {
    data[offset + channel] = (source[topLeft + channel] * a + source[topRight + channel] * b +
      source[bottomLeft + channel] * c + source[bottomRight + channel] * d) / total;
  }
  data[offset + 3] = total * coverage;
}

function warpSamples({ width, height }, corners, pixels, mask) {
  const [a, b, c, d, e, f, g, h, i] = inverseProjection(warpProjection(corners));
  const points = corners.map(point => ({ x: point.x * width, y: point.y * height }));
  const edges = points.map(({ x, y }, index) => {
    const next = points[(index + 1) % 4];
    const length = Math.hypot(next.x - x, next.y - y);
    const nx = (y - next.y) / length;
    const ny = (next.x - x) / length;
    return { nx, ny, offset: -nx * x - ny * y };
  });
  const left = Math.floor(Math.min(...points.map(point => point.x)));
  const top = Math.floor(Math.min(...points.map(point => point.y)));
  const right = Math.ceil(Math.max(...points.map(point => point.x)));
  const bottom = Math.ceil(Math.max(...points.map(point => point.y)));
  for (let row = top; row < bottom; row++) {
    const y = (row + .5) / height;
    for (let column = left; column < right; column++) {
      let coverage = 1;
      for (const { nx, ny, offset } of edges) {
        coverage = Math.min(coverage, nx * (column + .5) + ny * (row + .5) + offset + .5);
      }
      if (coverage <= 0) continue;
      const x = (column + .5) / width;
      const w = g * x + h * y + i;
      const sx = Math.max(0, Math.min(width - 1, (a * x + b * y + c) / w * width - .5));
      const sy = Math.max(0, Math.min(height - 1, (d * x + e * y + f) / w * height - .5));
      const sx0 = Math.floor(sx);
      const sy0 = Math.floor(sy);
      const sx1 = Math.min(sx0 + 1, width - 1);
      const sy1 = Math.min(sy0 + 1, height - 1);
      const tl = (sy0 * width + sx0) * 4;
      const tr = (sy0 * width + sx1) * 4;
      const bl = (sy1 * width + sx0) * 4;
      const br = (sy1 * width + sx1) * 4;
      const offset = (row * width + column) * 4;
      const dx = sx - sx0;
      const dy = sy - sy0;
      sampleWarp(pixels, offset, tl, tr, bl, br, dx, dy, coverage);
      // The color raster carries the new outline. Keep mask strength independent of that outline.
      if (mask) sampleWarp(mask, offset, tl, tr, bl, br, dx, dy, 1);
    }
  }
}

export function warpLayerRasters(layer, corners) {
  const pixels = warpBuffer(layer.surface);
  const mask = layer.mask ? warpBuffer(layer.mask) : null;
  warpSamples(layer.surface, corners, pixels, mask);
  pixels.context.putImageData(pixels.image, 0, 0);
  if (mask) mask.context.putImageData(mask.image, 0, 0);
  return { surface: pixels.surface, mask: mask?.surface ?? null };
}

export function warpLinearRasters(raster, layerMask, corners) {
  const data = new Float32Array(raster.data.length);
  const mask = layerMask ? warpBuffer(layerMask) : null;
  warpSamples(raster, corners, { source: raster.data, output: data }, mask);
  if (mask) mask.context.putImageData(mask.image, 0, 0);
  return { raster: { ...raster, data }, mask: mask?.surface ?? null };
}
