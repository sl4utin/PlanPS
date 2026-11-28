import { canvas, MAX_SIDE } from './raster.js';

export const TEXT_FONTS = ['Segoe UI', 'Arial', 'Georgia', 'Courier New'];
export const MIN_TEXT_SIZE = 6;
export const MAX_TEXT_SIZE = 256;
export const MAX_TEXT_LENGTH = 1000;

export function validText(value) {
  return value && typeof value.content === 'string' && value.content.trim().length > 0 &&
    value.content.length <= MAX_TEXT_LENGTH && TEXT_FONTS.includes(value.font) &&
    Number.isInteger(value.size) && value.size >= MIN_TEXT_SIZE && value.size <= MAX_TEXT_SIZE &&
    typeof value.bold === 'boolean' && typeof value.color === 'string' && /^#[\da-f]{6}$/i.test(value.color);
}

export function layoutText(text) {
  const measure = canvas(1, 1).getContext('2d');
  const font = `${text.bold ? '700' : '400'} ${text.size}px "${text.font}", sans-serif`;
  measure.font = font;
  const lines = text.content.split(/\r?\n/);
  let left = 0;
  let right = 0;
  let ascent = text.size;
  let descent = Math.ceil(text.size / 4);
  const lineHeight = Math.ceil(text.size * 1.3);
  if ((lines.length - 1) * lineHeight > MAX_SIDE) return null;
  for (const line of lines) {
    const metrics = measure.measureText(line);
    left = Math.max(left, metrics.actualBoundingBoxLeft);
    right = Math.max(right, metrics.width, metrics.actualBoundingBoxRight);
    ascent = Math.max(ascent, metrics.actualBoundingBoxAscent);
    descent = Math.max(descent, metrics.actualBoundingBoxDescent);
  }
  const width = Math.ceil(left) + Math.ceil(right) + 2;
  const height = Math.ceil(ascent) + Math.ceil(descent) + (lines.length - 1) * lineHeight + 2;
  if (width > MAX_SIDE || height > MAX_SIDE) return null;
  return { width, height, font, lines, lineHeight, x: Math.ceil(left) + 1, baseline: Math.ceil(ascent) + 1 };
}

export function renderText(text, layout) {
  const surface = canvas(layout.width, layout.height);
  const context = surface.getContext('2d');
  context.font = layout.font;
  context.fillStyle = text.color;
  context.textBaseline = 'alphabetic';
  for (const [index, line] of layout.lines.entries()) {
    context.fillText(line, layout.x, layout.baseline + index * layout.lineHeight);
  }
  return surface;
}
