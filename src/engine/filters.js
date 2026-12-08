export const defaultFilters = Object.freeze({ enabled: true, blur: 0, sharpen: 0, noise: 0 });

export function validFilters(filters) {
  return Boolean(filters && typeof filters.enabled === 'boolean' &&
    Number.isInteger(filters.blur) && filters.blur >= 0 && filters.blur <= 24 &&
    [filters.sharpen, filters.noise].every(value => Number.isInteger(value) && value >= 0 && value <= 100));
}

export function activeFilters(filters) {
  return Boolean(filters?.enabled && (filters.blur || filters.sharpen || filters.noise));
}

function boxPass(input, output, width, height, radius, horizontal, alphaScale) {
  const length = horizontal ? width : height;
  const scans = horizontal ? height : width;
  const advance = horizontal ? 4 : width * 4;
  const stride = horizontal ? width * 4 : 4;
  const size = 2 * radius + 1;
  const sums = new Float64Array(4);
  for (let scan = 0; scan < scans; scan++) {
    const start = scan * stride;
    sums.fill(0);
    const pixel = place => start + Math.min(length - 1, Math.max(0, place)) * advance;
    for (let spot = -radius; spot <= radius; spot++) {
      const index = pixel(spot);
      for (let channel = 0; channel < 4; channel++) {
        const value = input[index + channel];
        sums[channel] += horizontal && channel < 3 ? value * input[index + 3] / alphaScale : value;
      }
    }
    for (let spot = 0; spot < length; spot++) {
      const index = start + spot * advance;
      const remove = pixel(spot - radius);
      const add = pixel(spot + radius + 1);
      for (let channel = 0; channel < 4; channel++) {
        output[index + channel] = !horizontal && channel < 3 ?
          (sums[3] ? sums[channel] * alphaScale / sums[3] : 0) : sums[channel] / size;
        const delta = horizontal && channel < 3 ?
          (input[add + channel] * input[add + 3] - input[remove + channel] * input[remove + 3]) / alphaScale :
          input[add + channel] - input[remove + channel];
        sums[channel] += delta;
      }
    }
  }
}

function noiseSeed(index) {
  let seed = 0x71b34d23;
  let factor = 1664525;
  let increment = 1013904223;
  while (index) {
    if (index % 2) seed = (Math.imul(seed, factor) + increment) >>> 0;
    increment = Math.imul(increment, factor + 1);
    factor = Math.imul(factor, factor);
    index = Math.floor(index / 2);
  }
  return seed;
}

export function applyFilters(image, settings, origin = null) {
  const { data, width, height } = image;
  const { blur, sharpen, noise } = settings;
  const alphaScale = data instanceof Float32Array ? 1 : 255;
  if (blur) {
    const temporary = new data.constructor(data.length);
    boxPass(data, temporary, width, height, blur, true, alphaScale);
    boxPass(temporary, data, width, height, blur, false, alphaScale);
  }
  if (sharpen) {
    const source = data.slice();
    const strength = sharpen / 100;
    for (let y = 0; y < height; y++) {
      const row = y * width;
      const up = Math.max(0, y - 1) * width;
      const down = Math.min(height - 1, y + 1) * width;
      for (let x = 0; x < width; x++) {
        const index = (row + x) * 4;
        if (!source[index + 3]) continue;
        const left = x ? index - 4 : index;
        const right = x < width - 1 ? index + 4 : index;
        const above = (up + x) * 4;
        const below = (down + x) * 4;
        for (let channel = 0; channel < 3; channel++) {
          const value = source[index + channel];
          const difference = (value - source[left + channel]) * source[left + 3] +
            (value - source[right + channel]) * source[right + 3] +
            (value - source[above + channel]) * source[above + 3] +
            (value - source[below + channel]) * source[below + 3];
          data[index + channel] = value + difference * strength / alphaScale;
        }
      }
    }
  }
  if (noise) {
    let seed = 0x71b34d23;
    for (let row = 0, index = 0; row < height; row++) {
      if (origin) seed = noiseSeed((origin.y + row) * origin.stride + origin.x);
      for (let column = 0; column < width; column++, index += 4) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        if (!data[index + 3]) continue;
        const grain = (seed / 0x100000000 - .5) * noise * 2 * alphaScale / 255;
        for (let channel = 0; channel < 3; channel++) data[index + channel] += grain;
      }
    }
  }
  return image;
}
