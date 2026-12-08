import { linearDocumentLayers, linearTileAt, renderLinearTiles } from './linear-composite.js';
import { canvas, composite } from './raster.js';
import { colorCoverage, connectedCoverage, matchesColor, selectionFromCoverage } from './selection.js';

function snapshotVisible(rendered, readOften) {
  const copy = canvas(rendered.width, rendered.height);
  copy.getContext('2d', { willReadFrequently: readOften }).drawImage(rendered, 0, 0);
  return copy;
}

export function retouchSources(state, rendered, layerId, healing) {
  const layer = layerId === null ? null : state.layers.find(item => item.id === layerId);
  if (layerId !== null && (!layer || layer.adjustment)) return null;
  const backdrop = healing ? snapshotVisible(rendered, true) : null;
  if (!layer) return { source: backdrop ?? snapshotVisible(rendered, false), backdrop };

  const source = canvas(state.width, state.height);
  if (healing) source.getContext('2d', { willReadFrequently: true });
  composite({ groups: [], layers: [{ ...layer, visible: true, opacity: 1, blend: 'source-over' }] }, source);
  return { source, backdrop };
}

export function sampleColor(rendered, point) {
  const pixel = rendered.getContext('2d').getImageData(Math.floor(point.x), Math.floor(point.y), 1, 1).data;
  return pixel[3] ? '#' + [...pixel.slice(0, 3)].map(value => value.toString(16).padStart(2, '0')).join('') : null;
}

export function sampleSelection(rendered, point, tolerance, contiguous) {
  const { width, height } = rendered;
  const image = rendered.getContext('2d').getImageData(0, 0, width, height);
  const coverage = colorCoverage(image, Math.floor(point.x), Math.floor(point.y), tolerance, contiguous);
  return selectionFromCoverage(0, 0, width, height, pixel => coverage[pixel] === 1);
}

export async function sampleLinearSelection(state, point, tolerance, contiguous, renderOptions) {
  const { width, height, groups, artboards } = state;
  const x = Math.floor(point.x);
  const y = Math.floor(point.y);
  if (x < 0 || y < 0 || x >= width || y >= height) return null;
  const layers = linearDocumentLayers(state);
  const plan = { x: 0, y: 0, width, height };
  const options = { ...renderOptions, groups, artboards, useCurrentPixels: true };
  let sample;
  await renderLinearTiles(layers, linearTileAt(plan, x, y), options, (tile, pixels) => {
    const index = ((y - tile.y) * tile.width + x - tile.x) * 4;
    sample = pixels.slice(index, index + 4);
  });
  if (!sample) return null;
  const threshold = tolerance / 100;
  const matches = new Uint8Array(width * height);
  const complete = await renderLinearTiles(layers, plan, options, (tile, pixels) => {
    for (let row = 0; row < tile.height; row++) {
      const target = (tile.y + row) * width + tile.x;
      const source = row * tile.width * 4;
      for (let column = 0; column < tile.width; column++) {
        matches[target + column] = Number(matchesColor(pixels, source + column * 4, sample, threshold));
      }
    }
  });
  if (!complete) return null;
  const coverage = contiguous ?
    connectedCoverage(new Uint8Array(matches.length), width, y * width + x, pixel => matches[pixel]) : matches;
  return selectionFromCoverage(0, 0, width, height, pixel => coverage[pixel] === 1);
}
