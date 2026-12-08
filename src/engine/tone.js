export const neutralLevels = Object.freeze({ black: 0, white: 255, gamma: 1 });
export const neutralCurve = Object.freeze([64, 128, 192]);
export const rgbChannels = ['red', 'green', 'blue'];

export function tonalCoverageWeight(range, luminance) {
  const value = Math.min(1, Math.max(0, luminance));
  if (range === 'shadows') return (1 - value) ** 2;
  if (range === 'highlights') return value ** 2;
  if (range === 'midtones') return 4 * value * (1 - value);
  return 1;
}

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
const positions = [0, 64, 128, 192, 255];
function sampleCurve(value, curve) {
  const segment = value < 64 ? 0 : value < 128 ? 1 : value < 192 ? 2 : 3;
  const amount = (value - positions[segment]) / (positions[segment + 1] - positions[segment]);
  const bottom = segment === 0 ? 0 : curve[segment - 1];
  const top = segment === 3 ? 255 : curve[segment];
  return bottom + amount * (top - bottom);
}

export function toneOperation(adjustment) {
  const { levels = neutralLevels, curve = neutralCurve, channels } = adjustment;
  const curves = rgbChannels.map(key => channels?.[key] ?? neutralCurve);
  const range = levels.white - levels.black;
  const inverseGamma = 1 / levels.gamma;
  return (input, channel) => {
    const normalized = Math.max(0, Math.min(1, (input - levels.black) / range));
    const master = sampleCurve(255 * normalized ** inverseGamma, curve);
    return sampleCurve(master, curves[channel]);
  };
}

export function toneTable(adjustment) {
  if (tables.has(adjustment)) return tables.get(adjustment);
  const mapTone = toneOperation(adjustment);
  const table = rgbChannels.map(() => new Float32Array(256));
  for (let input = 0; input < 256; input++) {
    for (let channel = 0; channel < table.length; channel++) table[channel][input] = mapTone(input, channel);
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
