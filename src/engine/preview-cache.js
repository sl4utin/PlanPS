import { canvas, composite } from './raster.js';

const defaultByteLimit = 64 * 1024 * 1024;

export function createPreviewCache(byteLimit = defaultByteLimit) {
  const entries = new Map();
  const ids = new WeakMap();
  const metrics = { hits: 0, misses: 0, bypassed: 0, bytes: 0, peakBytes: 0, frames: 0, milliseconds: 0 };
  let nextId = 0;
  let transient = null;

  // Committed canvases and settings are replaced on edit. Drafts can change in place.
  function id(input) {
    if (!input) return 0;
    if (!ids.has(input)) ids.set(input, ++nextId);
    return ids.get(input);
  }

  function read(stage, inputs, width, height, draw) {
    const bytes = width * height * 4;
    if (bytes > byteLimit || (transient && inputs.includes(transient))) {
      metrics.bypassed++;
      return draw(null);
    }
    const key = `${stage}:${width}:${height}:${inputs.map(id).join(':')}`;
    const entry = entries.get(key);
    if (entry) {
      metrics.hits++;
      entries.delete(key);
      entries.set(key, entry);
      return entry.surface;
    }
    metrics.misses++;
    while (metrics.bytes + bytes > byteLimit) {
      const oldest = entries.keys().next().value;
      metrics.bytes -= entries.get(oldest).bytes;
      entries.delete(oldest);
    }
    const surface = draw(canvas(width, height));
    entries.set(key, { surface, bytes });
    metrics.bytes += bytes;
    metrics.peakBytes = Math.max(metrics.peakBytes, metrics.bytes);
    return surface;
  }

  const cache = { read };
  function render(state, target, previewInput = null) {
    const previous = transient;
    transient = previewInput;
    const start = performance.now();
    try {
      composite(state, target, cache);
    } finally {
      transient = previous;
      metrics.frames++;
      metrics.milliseconds += performance.now() - start;
    }
  }

  return {
    render,
    stats: () => ({ ...metrics, entries: entries.size }),
    clear() {
      entries.clear();
      metrics.bytes = 0;
    },
  };
}
