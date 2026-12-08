import { canvas, rasterMask } from './raster.js';
import { layerMatrix } from './geometry.js';
import { hasTone, toneOperation } from './tone.js';
import { hasHsl, hslOperation } from './hsl.js';
import { balanceOperation, hasBalance } from './balance.js';

const clamp = value => Math.max(0, Math.min(1, value));

export function prepareLinearAdjustment(layer) {
  const { brightness, contrast, saturation, balance, hsl } = layer.adjustment;
  const tone = hasTone(layer.adjustment) ? toneOperation(layer.adjustment) : null;
  const colorize = hasHsl(hsl) ? hslOperation(hsl) : null;
  const rebalance = hasBalance(balance) ? balanceOperation(balance) : null;
  if (!brightness && !contrast && !saturation && !tone && !colorize && !rebalance) return () => {};
  const mask = (layer.mask && layer.maskEnabled) || layer.vectorMask?.enabled ? rasterMask(layer) : null;
  const matrix = mask ? layerMatrix(layer) : null;
  const colored = [0, 0, 0];
  const clipped = [0, 0, 0];
  const factor = (100 + contrast) / (100 - contrast * .8);
  const offset = brightness / 100;
  const pivot = 128 / 255;
  const chroma = 1 + saturation / 100;
  let surface;
  return (output, plan) => {
    let coverage;
    if (mask) {
      surface ??= canvas(1, 1);
      if (surface.width !== plan.width) surface.width = plan.width;
      if (surface.height !== plan.height) surface.height = plan.height;
      const paint = surface.getContext('2d', { willReadFrequently: true });
      paint.clearRect(0, 0, plan.width, plan.height);
      const { a, b, c, d, e, f } = matrix;
      paint.setTransform(a, b, c, d, e - plan.x, f - plan.y);
      paint.drawImage(mask, 0, 0);
      paint.resetTransform();
      coverage = paint.getImageData(0, 0, plan.width, plan.height).data;
    }
    for (let index = 0; index < plan.width * plan.height * 4; index += 4) {
      if (!output[index + 3]) continue;
      const weight = layer.opacity * (coverage ? coverage[index + 3] / 255 : 1);
      if (!weight) continue;
      for (let channel = 0; channel < 3; channel++) colored[channel] = output[index + channel];
      if (colorize || rebalance) {
        for (let channel = 0; channel < 3; channel++) clipped[channel] = clamp(colored[channel]) * 255;
        const [red, green, blue] = clipped;
        if (colorize) colorize(red, green, blue, clipped);
        if (rebalance) rebalance(clipped);
        for (let channel = 0; channel < 3; channel++) {
          colored[channel] += clipped[channel] / 255 - clamp(colored[channel]);
        }
      }
      const light = colored[0] * .2126 + colored[1] * .7152 + colored[2] * .0722;
      for (let channel = 0; channel < 3; channel++) {
        let value = ((colored[channel] - light) * chroma + light - pivot) * factor + pivot + offset;
        if (tone) {
          const range = clamp(value);
          value += tone(range * 255, channel) / 255 - range;
        }
        const original = output[index + channel];
        output[index + channel] = Math.fround(original + (value - original) * weight);
        if (!Number.isFinite(output[index + channel])) {
          throw new Error('Коррекция превышает диапазон Float32.');
        }
      }
    }
  };
}
