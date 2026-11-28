import { canvas, validSize } from './raster.js';

const colorPattern = /^#[\da-f]{6}$/i;

export function validFigure(figure) {
  return figure && ['rectangle', 'ellipse'].includes(figure.kind) &&
    validSize(figure.width, figure.height) && (figure.fill !== null || figure.stroke !== null) &&
    [figure.fill, figure.stroke].every(color => color === null || (typeof color === 'string' && colorPattern.test(color))) &&
    Number.isInteger(figure.strokeWidth) && figure.strokeWidth >= 1 && figure.strokeWidth <= 256;
}

function outline(context, kind, x, y, width, height) {
  context.beginPath();
  if (kind === 'rectangle') context.rect(x, y, width, height);
  else context.ellipse(x + width / 2, y + height / 2, width / 2, height / 2, 0, 0, 2 * Math.PI);
}

export function drawFigure(context, { kind, width, height, fill, stroke, strokeWidth }, x = 0, y = 0) {
  if (width <= 0 || height <= 0) return;
  const edge = stroke ? Math.min(strokeWidth, width / 2, height / 2) : 0;
  const fullyStroked = edge * 2 === Math.min(width, height);
  if (fill || fullyStroked) {
    outline(context, kind, x, y, width, height);
    context.fillStyle = fullyStroked ? stroke : fill;
    context.fill();
  }
  if (stroke && !fullyStroked) {
    // Clip the centered stroke to the outer contour so it stays inside the layer.
    context.save();
    outline(context, kind, x, y, width, height);
    context.clip();
    outline(context, kind, x + edge / 2, y + edge / 2, width - edge, height - edge);
    context.lineWidth = edge;
    context.strokeStyle = stroke;
    context.stroke();
    context.restore();
  }
}

export function renderFigure(figure) {
  const surface = canvas(figure.width, figure.height);
  drawFigure(surface.getContext('2d'), figure);
  return surface;
}
