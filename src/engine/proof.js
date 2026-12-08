import { checkedProfile, colorEngine } from './icc.js';

export async function proofImage(image, buffer, { perceptual = false, paper = false } = {}) {
  const bytes = checkedProfile(new Uint8Array(buffer));
  if (new DataView(buffer).getUint32(12) !== 0x70727472) throw new Error('Для цветопробы выберите профиль печати.');
  const { api, engine } = await colorEngine();
  const output = engine.cmsCreate_sRGBProfile();
  let profile = 0;
  let transform = 0;
  try {
    profile = engine.cmsOpenProfileFromMem(bytes, bytes.length);
    if (!profile || !output) throw new Error('Не удалось открыть профиль печати.');
    const intent = perceptual ? api.INTENT_PERCEPTUAL : api.INTENT_RELATIVE_COLORIMETRIC;
    const proofing = paper ? api.INTENT_ABSOLUTE_COLORIMETRIC : api.INTENT_RELATIVE_COLORIMETRIC;
    const flags = api.cmsFLAGS_SOFTPROOFING | api.cmsFLAGS_COPY_ALPHA |
      (paper ? 0 : api.cmsFLAGS_BLACKPOINTCOMPENSATION);
    transform = engine.cmsCreateProofingTransform(output, api.TYPE_RGBA_8, output, api.TYPE_RGBA_8,
      profile, intent, proofing, flags);
    if (!transform) throw new Error('Профиль печати не поддерживает цветопробу в sRGB.');
    const rgba = engine.cmsDoTransform(transform, image.data, image.width * image.height);
    return new ImageData(new Uint8ClampedArray(rgba), image.width, image.height);
  } finally {
    if (transform) engine.cmsDeleteTransform(transform);
    if (profile) engine.cmsCloseProfile(profile);
    if (output) engine.cmsCloseProfile(output);
  }
}
