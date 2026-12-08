import { createLinearTileCache, linearTileOrigin, linearTileSide } from './linear-tiles.js';

const sources = new WeakMap();
const cache = createLinearTileCache();

export const createNestedRasterScope = () => ({ revision: 0, damagedProjects: new Set() });

export function bindNestedRaster(surface, project, render, scope = createNestedRasterScope(), hold) {
  sources.set(surface, { project, render, scope, hold, pending: new Map() });
}

function attachedSource(layer) {
  const source = sources.get(layer.surface);
  return source && source.project === layer.embedded?.project ? source : null;
}

export const nestedRasterRevision = layer => attachedSource(layer)?.scope.revision ?? 0;

function sourceUsable(source) {
  return Boolean(source && !source.scope.damagedProjects.has(source.project));
}

export function hasNestedRaster(layer) {
  return sourceUsable(attachedSource(layer));
}

export function nestedRasterIdentity(layer) {
  const source = attachedSource(layer);
  return sourceUsable(source) ? cache.identity(source) : null;
}

export function getNestedRasterHold(layer) {
  const source = attachedSource(layer);
  return sourceUsable(source) ? source.hold : null;
}

const tileId = (x, y) => `${x}:${y}`;
const scopePrefix = scope => `${cache.identity(scope)}:`;

function* blocks({ x, y, width, height }) {
  if (width <= 0 || height <= 0) return;
  for (let top = linearTileOrigin(y); top < y + height; top += linearTileSide) {
    for (let left = linearTileOrigin(x); left < x + width; left += linearTileSide) yield [left, top];
  }
}

async function renderMissing(source, id, tiles, yieldFrame, job) {
  const rendered = new Map();
  const needed = () => {
    if (job.cancelled) return false;
    for (const current of job.consumers) if (current()) return true;
    job.cancelled = true;
    return false;
  };
  try {
    if (!needed()) return null;
    const complete = await source.render(tiles, yieldFrame, (tile, data) => {
      if (!(data instanceof Float32Array) || data.length !== tile.width * tile.height * 4) {
        throw new Error('Невозможно прочитать фрагмент вложенного проекта.');
      }
      rendered.set(tileId(tile.x, tile.y), data);
    }, needed);
    if (job.cancelled || (complete && tiles.every(tile => rendered.has(tile.key)))) {
      if (job.revision !== source.scope.revision) return null;
      for (const { key } of tiles) {
        const data = rendered.get(key);
        if (data) cache.write(`${id}:${key}`, data);
      }
      return job.cancelled ? null : rendered;
    }
  } catch {
    // The stored PNG is still available when the source project cannot be composited.
  } finally {
    for (const tile of tiles) if (source.pending.get(tile.key) === job) source.pending.delete(tile.key);
  }
  if (!job.cancelled && sourceUsable(source)) {
    source.scope.damagedProjects.add(source.project);
    source.scope.revision++;
    const prefix = scopePrefix(source.scope);
    cache.removeMatching(key => key.startsWith(prefix));
  }
  return null;
}

function blockReader(tiles, sourceWidth) {
  return rect => {
    const { x, y, width, height } = rect;
    const output = new Float32Array(width * height * 4);
    for (const [left, top] of blocks(rect)) {
      const tile = tiles.get(tileId(left, top));
      if (!tile) throw new Error('Фрагмент вложенного проекта отсутствует.');
      const stride = Math.min(linearTileSide, sourceWidth - left);
      const first = Math.max(left, x);
      const span = (Math.min(left + stride, x + width) - first) * 4;
      const bottom = Math.min(top + linearTileSide, y + height);
      for (let row = Math.max(top, y); row < bottom; row++) {
        const from = ((row - top) * stride + first - left) * 4;
        const to = ((row - y) * width + first - x) * 4;
        output.set(tile.subarray(from, from + span), to);
      }
    }
    return output;
  };
}

export async function readNestedRaster(layer, regions, yieldFrame, isCurrent = () => true) {
  const source = attachedSource(layer);
  if (!sourceUsable(source) || !isCurrent()) return null;
  const requestedRevision = source.scope.revision;
  const { width, height } = layer.surface;
  const id = `${scopePrefix(source.scope)}${requestedRevision}:${cache.identity(source)}`;
  const retained = new Map();
  const pending = [];
  const missing = [];
  const seen = new Set();
  for (const region of regions) {
    for (const [x, y] of blocks(region)) {
      const key = tileId(x, y);
      if (seen.has(key)) continue;
      seen.add(key);
      const data = cache.read(`${id}:${key}`);
      const waiting = source.pending.get(key);
      if (data) retained.set(key, data);
      else if (waiting && !waiting.cancelled && waiting.revision === requestedRevision) {
        waiting.consumers.add(isCurrent);
        pending.push([key, waiting.result]);
      }
      else missing.push({ key, x, y, width: Math.min(linearTileSide, width - x),
        height: Math.min(linearTileSide, height - y) });
    }
  }
  if (missing.length) {
    const job = { revision: requestedRevision, cancelled: false, consumers: new Set([isCurrent]), result: null };
    job.result = Promise.resolve().then(() => renderMissing(source, id, missing, yieldFrame, job));
    for (const tile of missing) source.pending.set(tile.key, job);
    const rendered = await job.result;
    if (!rendered || !isCurrent()) return null;
    for (const [key, data] of rendered) retained.set(key, data);
  }
  for (const [key, render] of pending) {
    const data = (await render)?.get(key);
    if (!data || !isCurrent()) return null;
    retained.set(key, data);
  }
  return !sourceUsable(source) || requestedRevision !== source.scope.revision ? null :
    { width, height, depth: 32, readBlock: blockReader(retained, width) };
}

export const nestedRasterCacheStats = cache.stats;
