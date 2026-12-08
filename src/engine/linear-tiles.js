const defaultBudget = 64 * 1024 * 1024;
export const linearTileSide = 128;

export const linearTileOrigin = coordinate => Math.floor(coordinate / linearTileSide) * linearTileSide;

export function createLinearTileCache(budget = defaultBudget, sizeOf = value => value.byteLength, assetsOf) {
  const tiles = new Map();
  const owners = assetsOf ? new Map() : null;
  const ids = new WeakMap();
  let nextId = 0;
  let bytes = 0;
  let peakBytes = 0;
  let hits = 0;
  let misses = 0;
  const identity = input => {
    if (!ids.has(input)) ids.set(input, ++nextId);
    return ids.get(input);
  };
  const remove = key => {
    const value = tiles.get(key);
    if (!tiles.delete(key)) return;
    bytes -= sizeOf(value);
    const assets = assetsOf?.(value);
    if (!assets) return;
    for (const [asset, size] of assets) {
      const count = owners.get(asset) - 1;
      if (count) owners.set(asset, count);
      else {
        owners.delete(asset);
        bytes -= size;
      }
    }
  };
  const unownedSize = assets => {
    let bytes = 0;
    if (assets) for (const [asset, size] of assets) if (!owners.has(asset)) bytes += size;
    return bytes;
  };
  return {
    identity, remove,
    removeMatching(predicate) {
      for (const key of tiles.keys()) if (predicate(key)) remove(key);
    },
    read(key) {
      const tile = tiles.get(key);
      if (!tile) {
        misses++;
        return null;
      }
      hits++;
      tiles.delete(key);
      tiles.set(key, tile);
      return tile;
    },
    write(key, tile) {
      const size = sizeOf(tile);
      const assets = assetsOf?.(tile);
      remove(key);
      const fullSize = assets ? [...assets.values()].reduce((total, amount) => total + amount, size) : size;
      if (fullSize > budget) return;
      while (bytes + size + unownedSize(assets) > budget) {
        remove(tiles.keys().next().value);
      }
      tiles.set(key, tile);
      bytes += size;
      if (assets) for (const [asset, assetSize] of assets) {
        const count = owners.get(asset) ?? 0;
        if (!count) bytes += assetSize;
        owners.set(asset, count + 1);
      }
      peakBytes = Math.max(peakBytes, bytes);
    },
    clear() {
      tiles.clear();
      owners?.clear();
      bytes = 0;
    },
    stats: () => ({ hits, misses, bytes, peakBytes, entries: tiles.size }),
  };
}
