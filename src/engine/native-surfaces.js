const bindings = new WeakMap();
const workingRasters = new WeakMap();

export function bindWorkingRaster(surface, raster) {
  bindings.delete(surface);
  workingRasters.set(surface, raster);
}

export function workingRaster(layer) {
  return workingRasters.get(layer.surface) ?? null;
}

export function bindNativeSurface(layer) {
  if (layer.sourceRaster) {
    bindings.set(layer.surface, {
      raster: layer.sourceRaster,
      profile: layer.sourceProfile,
      corrections: layer.channelCorrections,
    });
  }
  return layer;
}

export function hasNativeSurface(layer) {
  const binding = bindings.get(layer.surface);
  return Boolean(binding && binding.raster === layer.sourceRaster && binding.profile === layer.sourceProfile &&
    (binding.corrections === layer.channelCorrections ||
      (!binding.corrections?.length && !layer.channelCorrections?.length)));
}
