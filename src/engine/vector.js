export const VECTOR_CONTOUR_LIMIT = 16;
export const VECTOR_POINT_LIMIT = 256;

function inRange(value, min, max) {
  return Number.isFinite(value) && value >= min && value <= max;
}

export function validVectorMask(mask) {
  if (!mask || typeof mask.enabled !== 'boolean' || typeof mask.inverted !== 'boolean' ||
      !Array.isArray(mask.contours) || !mask.contours.length || mask.contours.length > VECTOR_CONTOUR_LIMIT) return false;
  let count = 0;
  for (const contour of mask.contours) {
    if (!Array.isArray(contour) || contour.length < 3) return false;
    count += contour.length;
    if (count > VECTOR_POINT_LIMIT || !contour.every(point => point && inRange(point.x, 0, 1) && inRange(point.y, 0, 1) &&
      [point.inX, point.inY, point.outX, point.outY].every(value => inRange(value, -2, 3)))) return false;
  }
  return true;
}

export function vectorAnchor(x, y, dx = 0, dy = 0) {
  return { x, y, inX: x - dx, inY: y - dy, outX: x + dx, outY: y + dy };
}

export function vectorPath(contours, width, height, inverted = false) {
  const path = new Path2D();
  if (inverted) path.rect(0, 0, width, height);
  function segment(from, to) {
    path.bezierCurveTo(from.outX * width, from.outY * height, to.inX * width, to.inY * height, to.x * width, to.y * height);
  }
  for (const points of contours) {
    if (!points.length) continue;
    const first = points[0];
    path.moveTo(first.x * width, first.y * height);
    for (let index = 1; index < points.length; index++) segment(points[index - 1], points[index]);
    if (points.length >= 3) {
      segment(points.at(-1), first);
      path.closePath();
    }
  }
  return path;
}
