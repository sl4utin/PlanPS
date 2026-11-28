const hueCenters = Object.freeze({ red: 0, yellow: 60, green: 120, cyan: 180, blue: 240, magenta: 300 });
export const neutralHsl = Object.freeze({ range: 'all', hue: 0, saturation: 0, lightness: 0 });

export function validHsl(value) {
  return Boolean(value && (value.range === 'all' || Object.hasOwn(hueCenters, value.range)) &&
    Number.isInteger(value.hue) && Math.abs(value.hue) <= 180 &&
    [value.saturation, value.lightness].every(channel => Number.isInteger(channel) && Math.abs(channel) <= 100));
}

export function hasHsl(value) {
  return Boolean(value && (value.hue || value.saturation || value.lightness));
}

function change(value, amount) {
  return amount < 0 ? value * (1 + amount) : value + (1 - value) * amount;
}

export function hslOperation(settings) {
  const { range, hue, saturation, lightness } = settings;
  const center = hueCenters[range];
  const saturationShift = saturation / 100;
  const lightnessShift = lightness / 100;
  return (r, g, b, out) => {
    out[0] = r;
    out[1] = g;
    out[2] = b;
    const high = Math.max(r, g, b);
    const low = Math.min(r, g, b);
    const delta = high - low;
    if (!delta && (range !== 'all' || !lightnessShift)) return;
    let h = 0;
    if (delta) {
      h = (high === r ? (g - b) / delta : high === g ? 2 + (b - r) / delta : 4 + (r - g) / delta) * 60;
      if (h < 0) h += 360;
    }
    let weight = 1;
    if (range !== 'all') {
      const distance = Math.abs(((h - center + 540) % 360) - 180);
      if (distance >= 45) return;
      if (distance > 20) {
        const fade = (45 - distance) / 25;
        weight = fade * fade * (3 - 2 * fade);
      }
    }
    let l = (high + low) / 510;
    let s = delta ? delta / (255 * (1 - Math.abs(2 * l - 1))) : 0;
    if (delta) s = change(s, saturationShift * weight);
    l = change(l, lightnessShift * weight);
    h = (h + hue * weight + 360) % 360 / 60;
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs(h % 2 - 1));
    const m = l - c / 2;
    out[0] = (m + (h < 1 || h >= 5 ? c : h < 2 || h >= 4 ? x : 0)) * 255;
    out[1] = (m + (h >= 1 && h < 3 ? c : h < 1 || (h >= 3 && h < 4) ? x : 0)) * 255;
    out[2] = (m + (h >= 3 && h < 5 ? c : (h >= 2 && h < 3) || h >= 5 ? x : 0)) * 255;
  };
}
