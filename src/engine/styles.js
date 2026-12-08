export const styleDefaults = Object.freeze({
  shadow: { enabled: false, color: '#000000', opacity: 55, blur: 16, offsetX: 9, offsetY: 12 },
  glow: { enabled: false, color: '#a3f1dd', opacity: 55, blur: 16 },
  color: { enabled: false, color: '#42b79b', opacity: 50 },
  gradient: { enabled: false, color: '#305888', endColor: '#a3f1dd', opacity: 70, angle: 45 },
  inner: { enabled: false, color: '#000000', opacity: 55, blur: 12, offsetX: 6, offsetY: 8 },
  stroke: { enabled: false, color: '#f1f5ef', opacity: 100, size: 4, position: 'outside' },
  bevel: { enabled: false, color: '#ffffff', endColor: '#171b26', opacity: 80,
    size: 8, depth: 100, mode: 'raised', angle: -135, elevation: 40 },
});

const isColor = value => typeof value === 'string' && /^#[\da-f]{6}$/i.test(value);
const integerIn = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
const validOpacity = value => integerIn(value, 0, 100);
const validBlur = value => integerIn(value, 0, 48);
const validOffset = value => integerIn(value, -128, 128);

export function validLegacyStyle(style) {
  return Boolean(style && ['shadow', 'glow'].includes(style.type) && isColor(style.color) && validOpacity(style.opacity) &&
    validBlur(style.blur) && validOffset(style.offsetX) && validOffset(style.offsetY));
}

export function upgradeLegacyStyle({ type, color, opacity, blur, offsetX, offsetY }) {
  return { [type]: { enabled: true, color, opacity, blur, ...(type === 'shadow' ? { offsetX, offsetY } : {}) } };
}

export function validStyle(stack) {
  if (!stack || typeof stack !== 'object' || Array.isArray(stack)) return false;
  const names = Object.keys(stack);
  return Boolean(names.length && names.every(name => {
    const effect = stack[name];
    if (!Object.hasOwn(styleDefaults, name) || !effect || typeof effect !== 'object' || Array.isArray(effect) ||
        Object.keys(effect).some(key => !Object.hasOwn(styleDefaults[name], key)) || typeof effect.enabled !== 'boolean' ||
        !isColor(effect.color) || !validOpacity(effect.opacity)) return false;
    if (name === 'gradient') return isColor(effect.endColor) && integerIn(effect.angle, -180, 180);
    if (name === 'stroke') return integerIn(effect.size, 1, 64) && ['outside', 'inside', 'center'].includes(effect.position);
    if (name === 'bevel') return isColor(effect.endColor) && integerIn(effect.size, 1, 64) && integerIn(effect.depth, 1, 200) &&
      ['raised', 'recessed'].includes(effect.mode) && integerIn(effect.angle, -180, 180) && integerIn(effect.elevation, 0, 90);
    if (name === 'shadow' || name === 'inner') return validBlur(effect.blur) && validOffset(effect.offsetX) && validOffset(effect.offsetY);
    return name !== 'glow' || validBlur(effect.blur);
  }));
}

export const activeStyle = effect => Boolean(effect?.enabled && effect.opacity);

export function strokeRadius(stroke, side) {
  if (!activeStyle(stroke)) return 0;
  if (stroke.position === 'center') return stroke.size / 2;
  return stroke.position === side ? stroke.size : 0;
}

export const hasForegroundStyle = style =>
  [style?.color, style?.gradient, style?.inner, style?.bevel].some(activeStyle) || strokeRadius(style?.stroke, 'inside') > 0;
export const hasOuterStyle = style =>
  [style?.shadow, style?.glow].some(activeStyle) || strokeRadius(style?.stroke, 'outside') > 0;

export function styleFrame(width, height, stack) {
  const stroke = Math.ceil(strokeRadius(stack?.stroke, 'outside'));
  let x = -stroke;
  let y = -stroke;
  let right = width + stroke;
  let bottom = height + stroke;
  for (const effect of [stack?.shadow, stack?.glow]) {
    if (!activeStyle(effect)) continue;
    const pad = effect.blur * 2 + 2;
    const dx = effect.offsetX ?? 0;
    const dy = effect.offsetY ?? 0;
    x = Math.min(x, dx - pad);
    y = Math.min(y, dy - pad);
    right = Math.max(right, width + dx + pad);
    bottom = Math.max(bottom, height + dy + pad);
  }
  return { x, y, width: right - x, height: bottom - y };
}
