export const MAX_CHANNEL_CORRECTIONS = 40;

export function validChannelGains(gains, model) {
  return Array.isArray(gains) && gains.length === (model === 'cmyk' ? 4 : 3) &&
    gains.every(gain => Number.isFinite(gain) && gain >= 0 && gain <= 4);
}

function applyGains(raster, gains) {
  const { data, channels, alpha, model, depth } = raster;
  const wideFloat = depth === 32;
  const maximum = depth === 8 ? 255 : 65535;
  const withAlpha = model === 'rgb' && channels === 4;
  for (let offset = 0; offset < data.length; offset += channels) {
    const coverage = withAlpha ? data[offset + 3] : maximum;
    if (!coverage) continue;
    const limit = withAlpha && alpha === 1 ? coverage : maximum;
    for (let channel = 0; channel < gains.length; channel++) {
      const gain = gains[channel];
      if (gain === 1) continue;
      const index = offset + channel;
      const value = data[index] * gain;
      if (wideFloat) {
        const sample = Math.fround(value);
        if (!Number.isFinite(sample)) throw new Error('Коэффициент выводит отсчёт за пределы Float32.');
        data[index] = sample;
      } else data[index] = Math.min(limit, Math.round(value));
    }
  }
}

export function prepareSourceChannelCorrection(raster, corrections) {
  if (!Array.isArray(corrections) || !corrections.every(gains => validChannelGains(gains, raster.model))) {
    throw new Error('Коэффициент каждого канала должен быть от 0 до 400%.');
  }
  return data => {
    const block = { ...raster, data };
    for (const gains of corrections) applyGains(block, gains);
    return data;
  };
}

export function correctSourceChannels(raster, corrections) {
  const correct = prepareSourceChannelCorrection(raster, corrections);
  return { ...raster, data: correct(raster.data.slice()) };
}
