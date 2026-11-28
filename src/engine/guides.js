import { layerBounds } from './geometry.js';

export const MAX_GUIDES = 128;

export const guideKey = ({ axis, position }) => axis + ':' + position;

export function validGuides(guides, width, height) {
  return Array.isArray(guides) && guides.length <= MAX_GUIDES &&
    guides.every(line => line && (line.axis === 'x' || line.axis === 'y') &&
      Number.isInteger(line.position) && line.position >= 0 && line.position <= (line.axis === 'x' ? width : height)) &&
    new Set(guides.map(guideKey)).size === guides.length;
}

export function moveGuides(guides, dx, dy, width, height) {
  if (!guides.length) return guides;
  return guides.map(line => ({ axis: line.axis, position: line.position + (line.axis === 'x' ? dx : dy) }))
    .filter(line => line.position >= 0 && line.position <= (line.axis === 'x' ? width : height));
}

export function guideAnchors(layers) {
  const boxes = layers.map(layer => layerBounds(layer));
  const left = Math.min(...boxes.map(box => box.left));
  const right = Math.max(...boxes.map(box => box.right));
  const top = Math.min(...boxes.map(box => box.top));
  const bottom = Math.max(...boxes.map(box => box.bottom));
  return { x: [left, (left + right) / 2, right], y: [top, (top + bottom) / 2, bottom] };
}

export function guideSnap(guides, axis, anchors, delta, radius) {
  let nearest = radius;
  let best = null;
  for (const line of guides) {
    if (line.axis !== axis) continue;
    for (const anchor of anchors) {
      const target = line.position - anchor;
      const distance = Math.abs(delta - target);
      if (distance <= nearest && (distance < nearest || best === null)) {
        nearest = distance;
        best = target;
      }
    }
  }
  return best;
}
