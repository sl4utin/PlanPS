export const neutralLevels = Object.freeze({ black: 0, white: 255, gamma: 1 });
export const neutralCurve = Object.freeze([64, 128, 192]);
export const rgbChannels = ['red', 'green', 'blue'];
const curveValid = curve => Array.isArray(curve) && curve.length === 3 &&
  curve.every(point => Number.isInteger(point) && point >= 0 && point <= 255);
const curveChanged = curve => curve.some((point, index) => point !== neutralCurve[index]);

export function validTone(value) {
  const { levels = neutralLevels, curve = neutralCurve, channels } = value;
  return levels && Number.isInteger(levels.black) && Number.isInteger(levels.white) &&
    levels.black >= 0 && levels.black < levels.white && levels.white <= 255 &&
    Number.isFinite(levels.gamma) && levels.gamma >= .1 && levels.gamma <= 3 &&
    curveValid(curve) && (channels === undefined ||
      Boolean(channels && rgbChannels.every(key => curveValid(channels[key]))));
}

const tables = new WeakMap();
function sampleCurve(value, curve) {
  const xs = [0, 64, 128, 192, 255];
  const ys = [0, ...curve, 255];
  const segment = value < 64 ? 0 : value < 128 ? 1 : value < 192 ? 2 : 3;
  const amount = (value - xs[segment]) / (xs[segment + 1] - xs[segment]);
  return ys[segment] + amount * (ys[segment + 1] - ys[segment]);
}

export function toneTable(adjustment) {
  if (tables.has(adjustment)) return tables.get(adjustment);
  const { levels = neutralLevels, curve = neutralCurve, channels } = adjustment;
  const table = rgbChannels.map(() => new Float32Array(256));
  for (let input = 0; input < 256; input++) {
    const normalized = Math.max(0, Math.min(1, (input - levels.black) / (levels.white - levels.black)));
    const value = 255 * normalized ** (1 / levels.gamma);
    const master = sampleCurve(value, curve);
    rgbChannels.forEach((key, index) => {
      table[index][input] = sampleCurve(master, channels?.[key] ?? neutralCurve);
    });
  }
  tables.set(adjustment, table);
  return table;
}

export function hasChannelCurves({ channels }) {
  return Boolean(channels && rgbChannels.some(key => curveChanged(channels[key])));
}

export function hasTone(adjustment) {
  const { levels = neutralLevels, curve = neutralCurve } = adjustment;
  return levels.black !== 0 || levels.white !== 255 || levels.gamma !== 1 ||
    curveChanged(curve) || hasChannelCurves(adjustment);
}
