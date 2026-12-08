export const VECTOR_CONTOUR_LIMIT = 16;
export const VECTOR_POINT_LIMIT = 256;
export const SAVED_CONTOUR_LIMIT = 32;

function inRange(value, min, max) {
  return Number.isFinite(value) && value >= min && value <= max;
}

function validContour(points) {
  return Array.isArray(points) && points.length >= 3 && points.length <= VECTOR_POINT_LIMIT &&
    points.every(point => point && inRange(point.x, 0, 1) && inRange(point.y, 0, 1) &&
      [point.inX, point.inY, point.outX, point.outY].every(value => inRange(value, -2, 3)));
}

export function validSavedContours(entries) {
  const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
  return Array.isArray(entries) && entries.length <= SAVED_CONTOUR_LIMIT &&
    entries.every(entry => entry && typeof entry.id === 'string' && uuid.test(entry.id) &&
      typeof entry.name === 'string' && entry.name.trim() && entry.name.length <= 100 && validContour(entry.points)) &&
    new Set(entries.map(entry => entry.id)).size === entries.length;
}

export function validVectorMask(mask) {
  if (!mask || typeof mask.enabled !== 'boolean' || typeof mask.inverted !== 'boolean' ||
      !Array.isArray(mask.contours) || !mask.contours.length || mask.contours.length > VECTOR_CONTOUR_LIMIT) return false;
  let count = 0;
  for (const contour of mask.contours) {
    if (!validContour(contour)) return false;
    count += contour.length;
    if (count > VECTOR_POINT_LIMIT) return false;
  }
  return true;
}

export function vectorAnchor(x, y, dx = 0, dy = 0) {
  return { x, y, inX: x - dx, inY: y - dy, outX: x + dx, outY: y + dy };
}

export function splitVectorSegment(points, index) {
  if (!points || points.length < 3 || index < 0 || index >= points.length) return null;
  const nextIndex = (index + 1) % points.length;
  const start = points[index];
  const end = points[nextIndex];
  const first = { x: (start.x + start.outX) / 2, y: (start.y + start.outY) / 2 };
  const control = { x: (start.outX + end.inX) / 2, y: (start.outY + end.inY) / 2 };
  const last = { x: (end.inX + end.x) / 2, y: (end.inY + end.y) / 2 };
  const incoming = { x: (first.x + control.x) / 2, y: (first.y + control.y) / 2 };
  const outgoing = { x: (control.x + last.x) / 2, y: (control.y + last.y) / 2 };
  const x = (incoming.x + outgoing.x) / 2;
  const y = (incoming.y + outgoing.y) / 2;
  if (!inRange(x, 0, 1) || !inRange(y, 0, 1)) return null;
  const next = [...points];
  next[index] = { ...start, outX: first.x, outY: first.y };
  next[nextIndex] = { ...end, inX: last.x, inY: last.y };
  next.splice(index + 1, 0, { x, y, inX: incoming.x, inY: incoming.y, outX: outgoing.x, outY: outgoing.y });
  return next;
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
