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
