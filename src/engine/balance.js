export const neutralBalance = Object.freeze({
  temperature: 0, tint: 0, range: 'midtones', red: 0, green: 0, blue: 0, preserve: true,
});

const ranges = ['shadows', 'midtones', 'highlights'];
export const balanceNumbers = ['temperature', 'tint', 'red', 'green', 'blue'];

export function validBalance(value) {
  return Boolean(value && ranges.includes(value.range) && typeof value.preserve === 'boolean' &&
    balanceNumbers.every(key => Number.isInteger(value[key]) && Math.abs(value[key]) <= 100));
}

export function hasBalance(value) {
  return Boolean(value && balanceNumbers.some(key => value[key] !== 0));
}

const clamp = value => Math.max(0, Math.min(255, value));

export function balanceOperation(value) {
  const { temperature, tint, red, green, blue, range, preserve } = value;
  const warm = temperature / 250;
  const greenTint = tint / 330;
  const redGain = 2 ** (warm - greenTint);
  const greenGain = 2 ** (greenTint * 2);
  const blueGain = 2 ** (-warm - greenTint);
  return (color) => {
    const r = color[0];
    const g = color[1];
    const b = color[2];
    const light = r * .2126 + g * .7152 + b * .0722;
    const normalized = light / 255;
    const width = range === 'shadows' ? (1 - normalized) ** 2 :
      range === 'highlights' ? normalized ** 2 : 4 * normalized * (1 - normalized);
    let outputR = r * redGain + red * width * .85;
    let outputG = g * greenGain + green * width * .85;
    let outputB = b * blueGain + blue * width * .85;
    if (preserve) {
      const difference = light - (outputR * .2126 + outputG * .7152 + outputB * .0722);
      outputR += difference;
      outputG += difference;
      outputB += difference;
    }
    color[0] = clamp(outputR);
    color[1] = clamp(outputG);
    color[2] = clamp(outputB);
  };
}
