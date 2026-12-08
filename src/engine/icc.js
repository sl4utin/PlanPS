import { decodeBase64, encodeBase64 } from './base64.js';

export const MAX_PROFILE_BYTES = 8 * 1024 * 1024;

export function srgbChannel(value) {
  return 255 * (value <= .0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - .055);
}

export function linearChannel(value) {
  return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
}

export function linearHexColor(hex) {
  return [1, 3, 5].map(offset => linearChannel(Number.parseInt(hex.slice(offset, offset + 2), 16) / 255));
}

export function checkedProfile(input) {
  const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
  if (view.byteLength < 132 || view.byteLength > MAX_PROFILE_BYTES || view.getUint32(36) !== 0x61637370 ||
      ![2, 4].includes(view.getUint8(8))) throw new Error('Выберите действительный профиль ICC v2/v4 до 8 МиБ.');
  const length = view.getUint32(0);
  const end = 132 + 12 * view.getUint32(128);
  if (length > view.byteLength || length < end) throw new Error('Повреждена таблица тегов профиля ICC.');
  for (let offset = 132; offset < end; offset += 12) {
    const start = view.getUint32(offset + 4);
    const size = view.getUint32(offset + 8);
    if (start < end || start + size > length) throw new Error('Повреждена таблица тегов профиля ICC.');
  }
  return input.subarray(0, length);
}

function colorSpace(bytes) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(16);
}

export const cmykSignature = 0x434d594b;
export const rgbSignature = 0x52474220;

let runtime;
export function colorEngine() {
  runtime ??= import('../vendor/lcms.js').then(async api => ({ api, engine: await api.instantiate() }))
    .catch(error => { runtime = undefined; throw error; });
  return runtime;
}

function bundledProfile(name) {
  let profile;
  return () => {
    profile ??= fetch(new URL(`../vendor/${name}`, import.meta.url)).then(async response => {
      if (!response.ok) throw new Error('Не удалось загрузить профиль sRGB.');
      return checkedProfile(new Uint8Array(await response.arrayBuffer()));
    }).catch(error => { profile = undefined; throw error; });
    return profile;
  };
}

export const srgbProfile = bundledProfile('sRGB2014.icc');
export const linearRgbProfile = bundledProfile('sRGB-elle-V4-g10.icc');

async function profileId(bytes) {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, '0')).join('');
}

async function sourceRecord(bytes) {
  return { id: await profileId(bytes), base64: encodeBase64(bytes), colorSpace: colorSpace(bytes) };
}

export function sourceProfileReader(records, limit) {
  if (!records || typeof records !== 'object' || Array.isArray(records)) throw new Error('Повреждены профили ICC.');
  const entries = Object.entries(records);
  if (entries.length > limit) throw new Error('Повреждены профили ICC.');
  const readers = new Map();
  for (const [id, base64] of entries) {
    if (!/^[a-f0-9]{64}$/.test(id) || typeof base64 !== 'string' ||
        base64.length > 4 * Math.ceil(MAX_PROFILE_BYTES / 3)) throw new Error('Повреждён профиль ICC.');
    let pending;
    async function read() {
      const bytes = decodeBase64(base64);
      if (checkedProfile(bytes).length !== bytes.length || await profileId(bytes) !== id) {
        throw new Error('Повреждён профиль ICC.');
      }
      return { id, base64, colorSpace: colorSpace(bytes) };
    }
    readers.set(id, () => pending ??= read());
  }
  return {
    has: id => readers.has(id),
    read: id => readers.get(id)?.() ?? null,
    async validateAll() {
      for (const read of readers.values()) await read();
    },
  };
}

export async function withImportedProfile(input, model, importRaster, depth = 8) {
  const cmyk = model === 'cmyk';
  const required = () => new Error('Для TIFF CMYK нужен действительный встроенный профиль печати ICC.');
  if (!input) {
    if (cmyk) throw required();
    return importRaster(null, '', null);
  }
  let bytes;
  try {
    bytes = checkedProfile(input);
  } catch {
    if (cmyk) throw required();
    return importRaster(null, ' Повреждённый или неподдерживаемый ICC пропущен.', null);
  }
  const source = await sourceRecord(bytes);
  const fallback = ' Исходный ICC сохранён. Цвета открыты как sRGB без преобразования.';
  if (cmyk) {
    const profileClass = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(12);
    if (source.colorSpace !== cmykSignature || profileClass !== 0x70727472) throw required();
  } else if (model !== 'rgb' || source.colorSpace !== rgbSignature) return importRaster(source, fallback, null);
  const target = await srgbProfile();
  if (bytes.length === target.length && bytes.every((value, index) => value === target[index])) {
    return importRaster(source, ' Встроенный ICC подтверждает sRGB.', null);
  }
  return withTransform(bytes, target, { cmyk, depth }, convert => {
    if (!convert && cmyk) throw required();
    if (!convert) return importRaster(source, fallback, null);
    return importRaster(source, ' Цвета преобразованы в sRGB по встроенному ICC.', convert);
  });
}

export async function withLinearRgbProfile(source, apply, cmykDepth = 0) {
  const bytes = decodeBase64(source.base64);
  const target = await linearRgbProfile();
  if (bytes.length === target.length && bytes.every((value, index) => value === target[index])) {
    return apply(data => data);
  }
  return withTransform(bytes, target, { cmyk: Boolean(cmykDepth), depth: cmykDepth || 32, linear: true }, convert => {
    if (!convert) throw new Error('Профиль TIFF не поддерживает преобразование в линейный sRGB.');
    return apply(convert);
  });
}

async function withTransform(bytes, target, { cmyk = false, depth, linear = false }, apply) {
  const { api, engine } = await colorEngine();
  const inputHandle = engine.cmsOpenProfileFromMem(bytes, bytes.length);
  let targetHandle = 0;
  let transform = 0;
  try {
    targetHandle = engine.cmsOpenProfileFromMem(target, target.length);
    if (inputHandle && targetHandle) {
      const rgbaFloat = api.FLOAT_SH(1) | api.COLORSPACE_SH(api.PT_RGB) | api.EXTRA_SH(1) |
        api.CHANNELS_SH(3) | api.BYTES_SH(4);
      const inputFormat = cmyk ? (depth === 16 ? api.TYPE_CMYK_16 : api.TYPE_CMYK_8) :
        depth === 32 ? rgbaFloat : depth === 16 ? api.TYPE_RGBA_16 : api.TYPE_RGBA_8;
      const flags = (linear ? 0 : api.cmsFLAGS_BLACKPOINTCOMPENSATION) | (cmyk ? 0 : api.cmsFLAGS_COPY_ALPHA);
      const outputFormat = linear ? rgbaFloat : api.TYPE_RGBA_8;
      transform = engine.cmsCreateTransform(inputHandle, inputFormat, targetHandle, outputFormat,
        api.INTENT_RELATIVE_COLORIMETRIC, flags);
    }
    if (!transform) return apply(null);
    function convert(data) {
      const block = 1024 * 1024;
      const output = linear ? new Float32Array(data.length) :
        !cmyk && depth === 8 ? data : new Uint8ClampedArray(data.length);
      for (let offset = 0; offset < data.length; offset += block) {
        const chunk = data.subarray(offset, offset + block);
        output.set(engine.cmsDoTransform(transform, chunk, chunk.length / 4), offset);
      }
      if (cmyk) {
        const alpha = linear ? 1 : 255;
        for (let index = 3; index < output.length; index += 4) output[index] = alpha;
      }
      return output;
    }
    return await apply(convert);
  } finally {
    if (transform) engine.cmsDeleteTransform(transform);
    if (targetHandle) engine.cmsCloseProfile(targetHandle);
    if (inputHandle) engine.cmsCloseProfile(inputHandle);
  }
}
