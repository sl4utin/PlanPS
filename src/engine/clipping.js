export function clippingBase(layers, index) {
  const { groupId } = layers[index];
  for (let lower = index - 1; lower >= 0; lower--) {
    const layer = layers[lower];
    if (layer.groupId !== groupId) break;
    if (!layer.clipped) return layer.adjustment ? null : layer;
  }
  return null;
}

export function normalizeClipping(state) {
  const { layers } = state;
  if (!layers.some((layer, index) => layer.clipped && !clippingBase(layers, index))) return state;
  return { ...state, layers: layers.map((layer, index) =>
    layer.clipped && !clippingBase(layers, index) ? { ...layer, clipped: false } : layer) };
}
