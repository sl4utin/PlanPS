import { styleFrame } from './styles.js';

export function layerMatrix(layer) {
  const radians = layer.rotation * Math.PI / 180;
  const cosine = Math.cos(radians);
  const sine = Math.sin(radians);
  const sx = layer.scale * (layer.flipX ? -1 : 1);
  const sy = (layer.scaleY ?? layer.scale) * (layer.flipY ? -1 : 1);
  const shear = Math.tan((layer.skew ?? 0) * Math.PI / 180);
  const a = sx * cosine;
  const b = sx * sine;
  const c = sy * (shear * cosine - sine);
  const d = sy * (shear * sine + cosine);
  const cx = layer.surface.width / 2;
  const cy = layer.surface.height / 2;
  return { a, b, c, d, e: layer.x + cx - a * cx - c * cy, f: layer.y + cy - b * cx - d * cy };
}

export function inverseMatrix({ a, b, c, d, e, f }) {
  const determinant = a * d - b * c;
  return {
    a: d / determinant, b: -b / determinant, c: -c / determinant, d: a / determinant,
    e: (c * f - d * e) / determinant, f: (b * e - a * f) / determinant,
  };
}

export function mapPoint(matrix, x, y) {
  return { x: matrix.a * x + matrix.c * y + matrix.e, y: matrix.b * x + matrix.d * y + matrix.f };
}

export function useMatrix(context, { a, b, c, d, e, f }) {
  context.transform(a, b, c, d, e, f);
}

export function layerBounds(layer, includeStyle = false) {
  const { a, b, c, d, e, f } = layerMatrix(layer);
  const { x, y, width, height } = styleFrame(layer.surface.width, layer.surface.height, includeStyle ? layer.style : null);
  const ox = e + a * x + c * y;
  const oy = f + b * x + d * y;
  return {
    left: ox + Math.min(0, a * width) + Math.min(0, c * height),
    right: ox + Math.max(0, a * width) + Math.max(0, c * height),
    top: oy + Math.min(0, b * width) + Math.min(0, d * height),
    bottom: oy + Math.max(0, b * width) + Math.max(0, d * height),
  };
}

export function boundsReference(bounds, mode) {
  if (mode === 'center-x') return (bounds.left + bounds.right) / 2;
  if (mode === 'center-y') return (bounds.top + bounds.bottom) / 2;
  return bounds[mode];
}

export function cropBox(start, end, ratio = null) {
  const width = Math.abs(end.x - start.x);
  const height = Math.abs(end.y - start.y);
  const step = ratio ? Math.floor(Math.min(width / ratio[0], height / ratio[1])) : null;
  const w = ratio ? ratio[0] * step : width;
  const h = ratio ? ratio[1] * step : height;
  if (!w || !h) return null;
  return { x: end.x < start.x ? start.x - w : start.x, y: end.y < start.y ? start.y - h : start.y, width: w, height: h };
}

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
  return { matrix, center, corners, top, handles: [rotate, ...corners.map(point => ({ ...point, kind: 'scale' })), ...sides] };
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
