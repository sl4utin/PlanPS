import { BLENDS, MAX_LAYERS, MAX_LAYER_OFFSET, MAX_SAVED_SELECTIONS, createDocument, createLayer, hasRasterBudget } from './document.js';
import { canvas, composite, compositeLayer, MAX_LAYER_PIXELS, selectionPath, validAdjustment, validSize } from './raster.js';
import { clippingBase } from './clipping.js';
import { validText } from './text.js';
import { validFigure } from './figure.js';
import { hasChannelCurves, hasTone } from './tone.js';
import { hasHsl } from './hsl.js';
import { hasBalance } from './balance.js';
import { groupMap, hiddenGroups, isolatedGroup, PASS_THROUGH, validGroupTree } from './groups.js';
import { encodePhotoshop, readPhotoshop } from './photoshop.js';
import { decodeTiff, encodeTiff } from './tiff.js';
import { readStoredZip, storedZip } from './archive.js';
import { upgradeLegacyStyle, validLegacyStyle, validStyle } from './styles.js';
import { validFilters } from './filters.js';
import { validVectorMask } from './vector.js';
import { MAX_REGIONS, validRegion } from './regions.js';
import { applyComposition, captureComposition, MAX_COMPOSITIONS, readCompositions, withHiddenLayers, writeCompositions } from './compositions.js';
import { validGuides } from './guides.js';
import {
  animationFrameName, animationPlayCount, createFrameRenderer, DEFAULT_FRAME_DELAY, frameInterval, frameSheetLayout, MAX_FRAMES,
  readAnimation, validFrameDelay,
} from './animation.js';
import { decodeApng, encodeApng, hasAnimatedPng } from './apng.js';
import { decodeAnimatedWebp, encodeAnimatedWebp, hasAnimatedWebp } from './webp.js';
import { decodeAnimatedGif, encodeGif } from './gif.js';
import { writeFile } from '../ui/platform.js';

const fileLimit = 185 * 1024 * 1024;
const latestProjectVersion = 31;
const imageName = file => file.name.replace(/\.[^.]+$/, '').slice(0, 100) || 'Изображение';
const imageOrder = new Intl.Collator('ru', { numeric: true, sensitivity: 'base' });
const animatedFormats = ['apng', 'animated-webp', 'gif'];

export const frameExportFormats = [...animatedFormats, 'sprite-sheet', 'zip-frames'];
export const frameImageTypes = 'image/png,image/jpeg,image/webp,image/gif,image/bmp,image/avif,image/tiff,image/apng,.tif,.tiff,.apng';
const isFrameImage = file => /\.(?:a?png|jpe?g|webp|gif|bmp|avif|tiff?)$/i.test(file.name) ||
  /^image\/(?:a?png|jpeg|webp|gif|bmp|avif|tiff?)$/i.test(file.type);

function dataError() {
  return new Error('Файл .plan повреждён или использует неподдерживаемый формат.');
}

async function decodeLayerPng(data, width, height) {
  if (typeof data !== 'string' || !data.startsWith('data:image/png;base64,')) throw dataError();
  const image = new Image();
  image.src = data;
  await image.decode();
  if (image.naturalWidth !== width || image.naturalHeight !== height) throw dataError();
  const surface = canvas(width, height);
  surface.getContext('2d').drawImage(image, 0, 0);
  return surface;
}

async function readProject(file) {
  const project = JSON.parse(await file.text());
  if (!Number.isInteger(project?.version) || project.version < 1 || project.version > latestProjectVersion || !validSize(project.width, project.height) ||
      typeof project.name !== 'string' || !Array.isArray(project.layers) ||
      !project.layers.length || project.layers.length > MAX_LAYERS ||
      !Number.isInteger(project.active) || project.active < 0 || project.active >= project.layers.length) {
    throw dataError();
  }

  const regions = project.version >= 22 ? project.regions : [];
  if (!Array.isArray(regions) || regions.length > MAX_REGIONS ||
      regions.some(region => !validRegion(region, project.width, project.height)) ||
      new Set(regions.map(region => region.id)).size !== regions.length) throw dataError();
  const guides = project.version >= 28 ? project.guides : [];
  if (!validGuides(guides, project.width, project.height)) throw dataError();
  const storedGroups = project.version >= 6 ? project.groups : [];
  if (!Array.isArray(storedGroups) || storedGroups.length > MAX_LAYERS) throw dataError();
  const groups = [];
  const groupIds = new Set();
  let pixels = 0;
  for (const group of storedGroups) {
    if (!group || typeof group.id !== 'string' || !/^\d{1,6}$/.test(group.id) || groupIds.has(group.id) ||
        typeof group.name !== 'string' || group.name.length > 100 || typeof group.visible !== 'boolean') throw dataError();
    groupIds.add(group.id);
    const parentId = project.version >= 10 ? group.parentId ?? null : null;
    if (parentId !== null && typeof parentId !== 'string') throw dataError();
    const { blend = PASS_THROUGH, opacity = 1 } = project.version >= 23 ? group : {};
    if (blend === PASS_THROUGH ? opacity !== 1 :
      !BLENDS.includes(blend) || !Number.isFinite(opacity) || opacity < 0 || opacity > 1) throw dataError();
    const mask = project.version >= 26 ? group.mask ?? null : null;
    if (mask) {
      if (blend === PASS_THROUGH || !validSize(mask.width, mask.height) || typeof mask.enabled !== 'boolean' ||
          ![mask.x, mask.y].every(offset => Number.isInteger(offset) && Math.abs(offset) <= MAX_LAYER_OFFSET)) throw dataError();
      pixels += mask.width * mask.height;
      if (pixels > MAX_LAYER_PIXELS) throw dataError();
    }
    groups.push({ id: group.id, name: group.name, visible: group.visible, parentId, blend, opacity, mask });
  }
  const tree = groupMap(groups);
  if (!validGroupTree(tree, [])) throw dataError();
  const storedSelections = project.version >= 25 ? project.selections : [];
  if (!Array.isArray(storedSelections) || storedSelections.length > MAX_SAVED_SELECTIONS ||
      storedSelections.some(entry => !validRegion(entry, project.width, project.height)) ||
      new Set(storedSelections.map(entry => entry.id)).size !== storedSelections.length) throw dataError();
  pixels += storedSelections.reduce((sum, entry) => sum + entry.width * entry.height, 0);
  if (pixels > MAX_LAYER_PIXELS) throw dataError();
  const layers = [];
  for (const layer of project.layers) {
    if (!layer || !validSize(layer.width, layer.height) || typeof layer.name !== 'string' ||
        typeof layer.visible !== 'boolean' || typeof layer.locked !== 'boolean' ||
        !Number.isFinite(layer.opacity) || layer.opacity < 0 || layer.opacity > 1 ||
        !BLENDS.includes(layer.blend) ||
        ![layer.x, layer.y].every(offset => Number.isInteger(offset) && Math.abs(offset) <= MAX_LAYER_OFFSET)) {
      throw dataError();
    }
    const hasMask = project.version >= 2 && Object.hasOwn(layer, 'mask');
    if (hasMask && typeof layer.maskEnabled !== 'boolean') throw dataError();
    const rotation = project.version >= 3 ? layer.rotation : 0;
    const scale = project.version >= 3 ? layer.scale : 1;
    const scaleY = project.version >= 11 ? layer.scaleY ?? null : null;
    const skew = project.version >= 11 ? layer.skew ?? 0 : 0;
    if ((scaleY !== null && (!Number.isFinite(scaleY) || scaleY < .1 || scaleY > 4)) ||
        !Number.isInteger(skew) || Math.abs(skew) > 60) throw dataError();
    const hasText = project.version >= 4 && Object.hasOwn(layer, 'text');
    if (hasText && !validText(layer.text)) throw dataError();
    const text = hasText ? layer.text : null;
    const hasFigure = project.version >= 5 && Object.hasOwn(layer, 'figure');
    const figure = hasFigure ? layer.figure : null;
    if (hasFigure && (hasText || !validFigure(figure) || figure.width !== layer.width || figure.height !== layer.height)) {
      throw dataError();
    }
    const hasAdjustment = project.version >= 7 && Object.hasOwn(layer, 'adjustment');
    const adjustment = hasAdjustment ? layer.adjustment : null;
    let embedded = project.version >= 14 ? layer.embedded ?? null : null;
    let style = project.version >= 14 ? layer.style ?? null : null;
    const filters = project.version >= 15 ? layer.filters ?? null : null;
    const clipped = project.version >= 16 && Object.hasOwn(layer, 'clipped') ? layer.clipped : false;
    const vectorMask = project.version >= 17 ? layer.vectorMask ?? null : null;
    if (typeof clipped !== 'boolean') throw dataError();
    if (vectorMask !== null && !validVectorMask(vectorMask)) throw dataError();
    if (embedded !== null && (hasFigure || hasText || hasAdjustment || typeof embedded.name !== 'string' ||
        !embedded.name || embedded.name.length > 160)) throw dataError();
    if (embedded !== null) {
      const { name } = embedded;
      const linkId = project.version >= 21 ? embedded.linkId : undefined;
      const source = project.version >= 24 ? embedded.project : undefined;
      if (linkId !== undefined && (typeof linkId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(linkId))) {
        throw dataError();
      }
      embedded = linkId ? { name, linkId } : { name };
      if (source !== undefined) {
        if (linkId || typeof source !== 'string' || !source.length || source.length > fileLimit) throw dataError();
        const header = JSON.parse(source);
        if (!Number.isInteger(header?.version) || header.version < 1 || header.version > latestProjectVersion ||
            header.width !== layer.width || header.height !== layer.height || !Array.isArray(header.layers) ||
            !header.layers.length || header.layers.length > MAX_LAYERS) throw dataError();
        embedded.project = source;
      }
    }
    if (style !== null) {
      if (hasAdjustment || !(project.version >= 18 ? validStyle(style) : validLegacyStyle(style))) throw dataError();
      if (project.version === 18 && Object.hasOwn(style, 'stroke')) throw dataError();
      if (project.version >= 18 && project.version < 20 && Object.hasOwn(style, 'bevel')) throw dataError();
      if (project.version < 18) style = upgradeLegacyStyle(style);
    }
    if (filters !== null && (hasAdjustment || !validFilters(filters))) throw dataError();
    if (hasAdjustment && (hasText || hasFigure || !validAdjustment(adjustment))) throw dataError();
    if (hasAdjustment && project.version < 8 && hasTone(adjustment)) throw dataError();
    if (hasAdjustment && project.version < 9 && hasChannelCurves(adjustment)) throw dataError();
    if (hasAdjustment && project.version < 12 && hasHsl(adjustment.hsl)) throw dataError();
    if (hasAdjustment && project.version < 13 && hasBalance(adjustment.balance)) throw dataError();
    const { groupId = null, flipX = false, flipY = false } = project.version >= 6 ? layer : {};
    if (typeof flipX !== 'boolean' || typeof flipY !== 'boolean' || (groupId !== null && !groupIds.has(groupId))) throw dataError();
    if (!Number.isInteger(rotation) || rotation < -180 || rotation > 180 ||
        !Number.isFinite(scale) || scale < .1 || scale > 4) throw dataError();
    pixels += layer.width * layer.height * (hasMask ? 2 : 1);
    if (pixels > MAX_LAYER_PIXELS) throw dataError();

    const surface = await decodeLayerPng(layer.png, layer.width, layer.height);
    const mask = hasMask ? await decodeLayerPng(layer.mask, layer.width, layer.height) : null;
    layers.push(createLayer(layer.name.slice(0, 100), surface, {
      x: layer.x, y: layer.y, opacity: layer.opacity, blend: layer.blend,
      visible: layer.visible, locked: layer.locked, mask, maskEnabled: hasMask ? layer.maskEnabled : true, vectorMask, clipped,
      rotation, scale, scaleY: scaleY === scale ? null : scaleY, skew, text, figure, groupId, flipX, flipY, adjustment, embedded, style, filters,
    }));
  }

  if (!validGroupTree(tree, layers) || layers.some((layer, index) => layer.clipped && !clippingBase(layers, index))) throw dataError();
  for (const group of groups) {
    if (!group.mask) continue;
    const { x, y, width, height, enabled, png } = group.mask;
    group.mask = { x, y, enabled, surface: await decodeLayerPng(png, width, height) };
  }
  const selections = [];
  for (const { id, name, x, y, width, height, png } of storedSelections) {
    selections.push({ id, name, x, y, mask: await decodeLayerPng(png, width, height) });
  }
  const state = createDocument(project.name.slice(0, 100), project.width, project.height, layers);
  const compositions = project.version >= 27 ? readCompositions(project.compositions, layers, groups) : [];
  if (!compositions) throw dataError();
  const animation = project.version >= 29 ? readAnimation(project.animation, compositions, {
    allowEmpty: project.version >= 30, allowMotion: project.version >= 31,
  }) : null;
  if (project.version >= 29 && !animation) throw dataError();
  return { ...state, groups, regions, selections, compositions, animation, guides: guides.map(({ axis, position }) => ({ axis, position })),
    activeId: layers[project.active].id };
}

export async function loadImageLayer(file) {
  if (file.size > fileLimit) throw new Error('Файл слишком большой.');
  if (/\.svgz?$/i.test(file.name) || file.type === 'image/svg+xml') {
    throw new Error('Выберите растровое изображение.');
  }
  if (/\.tiff?$/i.test(file.name) || /^image\/tiff?$/i.test(file.type)) {
    const image = decodeTiff(await file.arrayBuffer());
    const surface = canvas(image.width, image.height);
    surface.getContext('2d').putImageData(new ImageData(image.data, image.width, image.height), 0, 0);
    return createLayer(imageName(file), surface, {
      importNotice: image.morePages ? 'Импортирована первая страница TIFF.' : 'TIFF открыт.',
    });
  }
  const bitmap = await createImageBitmap(file);
  try {
    if (!validSize(bitmap.width, bitmap.height)) throw new Error('Размер изображения должен быть от 1 до 4096 px по каждой стороне.');
    const surface = canvas(bitmap.width, bitmap.height);
    surface.getContext('2d').drawImage(bitmap, 0, 0);
    return createLayer(imageName(file), surface);
  } finally {
    bitmap.close();
  }
}

export async function loadDocument(file) {
  if (file.size > fileLimit) throw new Error('Файл слишком большой.');
  if (/\.ps[db]$/i.test(file.name)) return readPhotoshop(file, imageName(file));
  if (/\.zip$/i.test(file.name)) return animationDocument(imageName(file), await loadFrameArchive(file), 'ZIP');
  if (/\.plan$/i.test(file.name)) {
    try {
      return await readProject(file);
    } catch {
      throw dataError();
    }
  }
  if ((/\.(?:a?png)$/i.test(file.name) || /^image\/(?:a?png)$/i.test(file.type)) && await hasAnimatedPng(file)) {
    return animationDocument(imageName(file), await decodeApng(file, MAX_COMPOSITIONS), 'APNG');
  }
  if ((/\.webp$/i.test(file.name) || file.type === 'image/webp') && await hasAnimatedWebp(file)) {
    return animationDocument(imageName(file), await decodeAnimatedWebp(file, MAX_COMPOSITIONS), 'WebP');
  }
  if (/\.gif$/i.test(file.name) || file.type === 'image/gif') {
    const animation = await decodeAnimatedGif(file, MAX_COMPOSITIONS);
    if (animation) return animationDocument(imageName(file), animation, 'GIF');
  }
  const layer = await loadImageLayer(file);
  return { ...createDocument(layer.name, layer.surface.width, layer.surface.height, [layer]), importNotice: layer.importNotice };
}

function frameLayers(frames, width, height, reserved = []) {
  const names = new Set(reserved.map(name => name.toLowerCase()));
  return frames.map(({ name, surface }, index) => {
    const base = name ?? 'Кадр ' + (index + 1);
    let label = base;
    let suffix = 1;
    while (names.has(label.toLowerCase())) {
      const ending = ' (' + (++suffix) + ')';
      label = base.slice(0, 100 - ending.length) + ending;
    }
    names.add(label.toLowerCase());
    return createLayer(label, surface, {
      x: Math.floor((width - surface.width) / 2), y: Math.floor((height - surface.height) / 2), visible: false,
    });
  });
}

function frameCompositions(state, layers) {
  return layers.map(({ id, name }) => {
    const scene = { ...state, layers: state.layers.map(layer => ({ ...layer, visible: layer.id === id })) };
    return captureComposition(scene, crypto.randomUUID(), name);
  });
}

function animationDocument(name, { width, height, frames, plays }, format) {
  const layers = frameLayers(frames, width, height);
  layers[0].visible = true;
  const document = createDocument(name, width, height, layers);
  const compositions = frameCompositions(document, layers);
  const animation = { loop: plays === 0, ...(plays > 1 ? { plays } : {}),
    frames: compositions.map(({ id }, index) => ({ compositionId: id, delay: frames[index].delay })) };
  const importNotice = format ? format + ' открыт как редактируемые кадры' : 'Создана анимация из изображений';
  return { ...document, activeId: layers[0].id, compositions, animation, importNotice };
}

async function loadFrameImages(files, state = null) {
  if (files.some(file => !isFrameImage(file))) throw new Error('Для кадров выберите растровые изображения, например PNG или JPEG.');
  const ordered = [...files].sort((a, b) => imageOrder.compare(a.name, b.name));
  const frames = [];
  let width = 0;
  let height = 0;
  let pixels = 0;
  for (const file of ordered) {
    let layer;
    try {
      layer = await loadImageLayer(file);
    } catch (error) {
      const message = error instanceof DOMException ? 'Не удалось прочитать изображение.' : error.message;
      throw new Error('«' + file.name.slice(0, 160) + '» — ' + message);
    }
    let { surface } = layer;
    if (state) {
      const scale = Math.min(state.width / surface.width, state.height / surface.height, 1);
      surface = resizeRaster(surface, Math.max(1, Math.round(surface.width * scale)), Math.max(1, Math.round(surface.height * scale)));
    }
    pixels += surface.width * surface.height;
    if (state ? !hasRasterBudget(state, pixels) : pixels > MAX_LAYER_PIXELS) {
      throw new Error('Изображения превышают общий размер слоёв проекта.');
    }
    width = Math.max(width, surface.width);
    height = Math.max(height, surface.height);
    frames.push({ name: layer.name, surface, delay: DEFAULT_FRAME_DELAY });
  }
  return { width, height, frames };
}

export async function loadImageSequence(files, name) {
  if (files.length < 2 || files.length > MAX_COMPOSITIONS) {
    throw new Error('Выберите от 2 до ' + MAX_COMPOSITIONS + ' изображений.');
  }
  const images = await loadFrameImages(files);
  return animationDocument(name?.trim().slice(0, 100) || 'Анимация из изображений', { ...images, plays: 0 });
}

export function availableImageFrames(state, frameCount) {
  return Math.max(0, Math.min(MAX_COMPOSITIONS - state.compositions.length, MAX_LAYERS - state.layers.length, MAX_FRAMES - frameCount));
}

export async function insertImageFrames(state, files, frameCount) {
  const available = availableImageFrames(state, frameCount);
  if (!available) throw new Error('Достигнут предел числа слоёв, вариантов монтажа или кадров.');
  if (!files.length || files.length > available) throw new Error('Можно добавить от 1 до ' + available + ' изображений.');
  const { frames } = await loadFrameImages(files, state);
  const reserved = [...state.layers, ...state.compositions].map(item => item.name);
  const addedLayers = frameLayers(frames, state.width, state.height, reserved);
  const draft = { ...state, layers: [...state.layers, ...addedLayers] };
  const addedCompositions = frameCompositions(draft, addedLayers);
  const compositions = [...withHiddenLayers(state.compositions, addedLayers), ...addedCompositions];
  return {
    state: { ...draft, compositions },
    frames: addedCompositions.map(({ id }, index) => ({ compositionId: id, delay: frames[index].delay })),
  };
}

async function loadFrameArchive(file) {
  const files = await readStoredZip(file, MAX_FRAMES + 1);
  const manifestName = [...files.keys()].filter(name => name.endsWith('.json'));
  const invalid = () => new Error('В ZIP отсутствует описание листа или последовательности кадров План PS.');
  if (manifestName.length !== 1) throw invalid();
  let metadata;
  try {
    metadata = JSON.parse(await files.get(manifestName[0]).text());
  } catch {
    throw invalid();
  }
  if (metadata?.version !== 1 || !Array.isArray(metadata.frames) || !metadata.frames.length ||
      !Number.isInteger(metadata.playCount) || metadata.playCount < 0 || metadata.playCount > 0xffffffff ||
      !validSize(metadata.width, metadata.height)) throw invalid();
  if (metadata.frames.length > MAX_COMPOSITIONS) throw new Error('Для редактирования можно открыть ZIP с числом кадров до ' + MAX_COMPOSITIONS + '.');
  if (metadata.frames.some(frame => !frame || !validFrameDelay(frame.durationMs))) throw invalid();
  const sheet = typeof metadata.image === 'string';
  const { width, height } = sheet ? metadata.frames[0] : metadata;
  if (!validSize(width, height) || width * height * metadata.frames.length > MAX_LAYER_PIXELS) {
    throw new Error('Кадры в ZIP превышают допустимый размер проекта.');
  }
  if (sheet ? !files.has(metadata.image) || metadata.frames.some(frame =>
    frame.width !== width || frame.height !== height || !Number.isInteger(frame.x) || !Number.isInteger(frame.y) ||
    frame.x < 0 || frame.y < 0 || frame.x + width > metadata.width || frame.y + height > metadata.height) :
    metadata.frames.some(frame => typeof frame.file !== 'string' || !files.has(frame.file))) throw invalid();
  const frames = [];
  const texture = sheet ? await createImageBitmap(files.get(metadata.image)) : null;
  try {
    if (texture && (texture.width !== metadata.width || texture.height !== metadata.height)) throw invalid();
    for (const frame of metadata.frames) {
      const bitmap = texture ?? await createImageBitmap(files.get(frame.file));
      try {
        if (!sheet && (bitmap.width !== width || bitmap.height !== height)) throw invalid();
        const pixels = canvas(width, height);
        pixels.getContext('2d').drawImage(bitmap, sheet ? frame.x : 0, sheet ? frame.y : 0, width, height, 0, 0, width, height);
        frames.push({ surface: pixels, delay: frame.durationMs });
      } finally {
        if (!texture) bitmap.close();
      }
    }
  } finally {
    texture?.close();
  }
  return { width, height, frames, plays: metadata.playCount };
}

function fileStem(name) {
  const stem = name.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').replace(/[. ]+$/, '') || 'Изображение';
  return /^(?:aux|con|prn|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(stem) ? '_' + stem : stem;
}

export function projectBlob(state) {
  const { name, width, height, layers, activeId, groups, regions = [], selections = [], compositions = [], guides = [], animation } = state;
  const attachmentSize = layers.reduce((sum, layer) => sum + (layer.embedded?.project?.length ?? 0), 0);
  if (attachmentSize > fileLimit) throw new Error('Вложения превышают максимальный размер проекта.');
  const version = animation?.frames.some(frame => frame.mix?.kind === 'motion') ? 31 :
    animation && !animation.frames.length ? 30 :
    animation ? 29 :
    guides.length ? 28 :
    compositions.length ? 27 :
    groups.some(group => group.mask) ? 26 :
    selections.length ? 25 :
    attachmentSize ? 24 :
    groups.some(isolatedGroup) ? 23 :
    regions.length ? 22 :
    layers.some(layer => layer.embedded?.linkId) ? 21 :
    layers.some(layer => layer.style?.bevel) ? 20 :
    layers.some(layer => layer.style?.stroke) ? 19 :
    layers.some(layer => layer.style) ? 18 :
    layers.some(layer => layer.vectorMask) ? 17 :
    layers.some(layer => layer.clipped) ? 16 :
    layers.some(layer => layer.filters) ? 15 :
    layers.some(layer => layer.embedded) ? 14 :
    layers.some(layer => hasBalance(layer.adjustment?.balance)) ? 13 :
    layers.some(layer => hasHsl(layer.adjustment?.hsl)) ? 12 :
    layers.some(layer => layer.scaleY !== null || layer.skew !== 0) ? 11 :
    groups.some(group => group.parentId != null) ? 10 :
    layers.some(layer => layer.adjustment && hasChannelCurves(layer.adjustment)) ? 9 :
    layers.some(layer => layer.adjustment && hasTone(layer.adjustment)) ? 8 :
    layers.some(layer => layer.adjustment) ? 7 :
    groups.length || layers.some(layer => layer.flipX || layer.flipY) ? 6 :
    layers.some(layer => layer.figure) ? 5 :
    layers.some(layer => layer.text) ? 4 :
    layers.some(layer => layer.rotation !== 0 || layer.scale !== 1) ? 3 :
    layers.some(layer => layer.mask) ? 2 : 1;
  const data = {
    version,
    ...(version >= 6 ? { groups: groups.map(({ id, name, visible, parentId, blend, opacity, mask }) => ({
      id, name, visible, parentId, ...(version >= 23 && blend && blend !== PASS_THROUGH ? { blend, opacity } : {}),
      ...(mask ? { mask: { x: mask.x, y: mask.y, enabled: mask.enabled,
        width: mask.surface.width, height: mask.surface.height, png: mask.surface.toDataURL('image/png') } } : {}),
    })) } : {}),
    ...(version >= 22 ? { regions } : {}),
    ...(version >= 25 ? { selections: selections.map(({ id, name, x, y, mask }) => ({
      id, name, x, y, width: mask.width, height: mask.height, png: mask.toDataURL('image/png'),
    })) } : {}),
    ...(version >= 27 ? { compositions: writeCompositions(compositions, layers, groups) } : {}),
    ...(version >= 28 ? { guides } : {}),
    ...(animation ? { animation } : {}),
    name, width, height, active: layers.findIndex(layer => layer.id === activeId),
    layers: layers.map(({ name, x, y, opacity, blend, locked, visible, surface, mask, maskEnabled, vectorMask, rotation, scale, scaleY, skew, text, figure, groupId, flipX, flipY, adjustment, embedded, style, filters, clipped }) => ({
      name, x, y, opacity, blend, locked, visible, width: surface.width, height: surface.height,
      png: surface.toDataURL('image/png'),
      ...(mask ? { mask: mask.toDataURL('image/png'), maskEnabled } : {}),
      ...(vectorMask ? { vectorMask } : {}),
      ...(version >= 3 ? { rotation, scale } : {}),
      ...(version >= 11 ? { scaleY, skew } : {}),
      ...(text ? { text } : {}),
      ...(figure ? { figure } : {}),
      ...(embedded ? { embedded } : {}),
      ...(style ? { style } : {}),
      ...(filters ? { filters } : {}),
      ...(clipped ? { clipped } : {}),
      ...(version >= 6 ? { groupId, flipX, flipY } : {}),
      ...(adjustment ? { adjustment: {
        brightness: adjustment.brightness, contrast: adjustment.contrast, saturation: adjustment.saturation,
        ...(version >= 8 ? { levels: adjustment.levels, curve: adjustment.curve } : {}),
        ...(version >= 9 ? { channels: adjustment.channels } : {}),
        ...(version >= 12 ? { hsl: adjustment.hsl } : {}),
        ...(version >= 13 ? { balance: adjustment.balance } : {}),
      } } : {}),
    })),
  };
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  if (blob.size > fileLimit) throw new Error('Размер проекта превышает 185 МБ.');
  return blob;
}

export async function nestedSource(state, name) {
  const project = await projectBlob(state).text();
  const surface = canvas(state.width, state.height);
  composite(state, surface);
  return { surface, embedded: { name: name.slice(0, 160), project } };
}

export async function openNestedSource(embedded) {
  return loadDocument(new File([embedded.project], 'source.plan'));
}

export function saveProject(state) {
  return writeFile(projectBlob(state), fileStem(state.name) + '.plan');
}

export function exportDimensions(state, scale) {
  return {
    width: Math.max(1, Math.round(state.width * scale / 100)),
    height: Math.max(1, Math.round(state.height * scale / 100)),
  };
}

function forFrameExport(state, range) {
  if (!state.animation?.frames.length) throw new Error('Добавьте кадры и сохраните анимацию.');
  if (!range) return state;
  const { animation } = state;
  const frames = frameInterval(animation.frames, range.first, range.last);
  if (!frames) throw new Error('Проверьте номера первого и последнего кадров.');
  return { ...state, animation: { ...animation, frames } };
}

export async function exportImage(state, format, { scale = 100, quality = 92, columns, gap, manifest, range } = {}) {
  if (animatedFormats.includes(format)) return exportAnimation(forFrameExport(state, range), format, scale, quality);
  if (format === 'sprite-sheet') return exportFrameSheet(forFrameExport(state, range), scale, columns, gap, manifest);
  if (/^ps[db](?:-flat)?$/.test(format)) {
    const large = format.startsWith('psb');
    const bytes = await encodePhotoshop(state, format.endsWith('-flat'), large);
    return writeFile(new Blob([bytes], { type: 'application/octet-stream' }), fileStem(state.name) + (large ? '.psb' : '.psd'));
  }
  const blob = await rasterBlob(state, format, scale, quality);
  return writeFile(blob, fileStem(state.name) + (format === 'jpeg' ? '.jpg' : '.' + format));
}

async function exportAnimation(state, format, scale, quality) {
  const { width, height } = exportDimensions(state, scale);
  if (!validSize(width, height)) throw new Error('Размер кадра не должен превышать 4096 px по стороне.');
  const render = createFrameRenderer(state);
  const { frames } = state.animation;
  const plays = animationPlayCount(state.animation);
  const frameImage = frame => resizeRaster(render(frame), width, height);
  if (format === 'apng') return writeFile(await encodeApng(width, height, frames, plays, frameImage), fileStem(state.name) + '.apng');
  if (format === 'gif') return writeFile(await encodeGif(width, height, frames, plays, frameImage), fileStem(state.name) + '.gif');
  const blob = await encodeAnimatedWebp(width, height, frames, plays, frame => encodeRaster(frameImage(frame), 'webp', quality));
  return writeFile(blob, fileStem(state.name) + ' — анимация.webp');
}

async function exportFrameSheet(state, scale, columns, gap, includeManifest) {
  const { frames, loop } = state.animation;
  const { width, height } = exportDimensions(state, scale);
  const layout = frameSheetLayout(width, height, frames.length, columns, gap);
  if (!layout) throw new Error('Проверьте число столбцов и промежуток между кадрами.');
  if (!validSize(layout.width, layout.height)) throw new Error('Лист кадров превышает 4096 px по стороне. Уменьшите масштаб.');
  const sheet = canvas(layout.width, layout.height);
  const context = sheet.getContext('2d');
  context.imageSmoothingQuality = 'high';
  const render = createFrameRenderer(state);
  for (const [index, frame] of frames.entries()) {
    const cell = layout.cells[index];
    context.drawImage(render(frame), cell.x, cell.y, cell.width, cell.height);
  }
  const png = await encodeRaster(sheet, 'png', 100);
  const name = fileStem(state.name) + ' — кадры';
  if (!includeManifest) return writeFile(png, name + '.png');
  const names = new Map(state.compositions.map(item => [item.id, item.name]));
  const metadata = {
    version: 1,
    image: name + '.png',
    width: sheet.width, height: sheet.height, loop,
    playCount: animationPlayCount(state.animation),
    frames: frames.map((frame, index) => ({
      ...layout.cells[index], name: animationFrameName(frame, names), durationMs: frame.delay,
    })),
  };
  const json = new Blob([JSON.stringify(metadata, null, 2)], { type: 'application/json' });
  const zip = await storedZip([{ name: metadata.image, blob: png }, { name: name + '.json', blob: json }]);
  return writeFile(zip, name + '.zip');
}

async function rasterBlob(state, format, scale, quality, layer) {
  const { width, height } = exportDimensions(state, scale);
  if (!validSize(width, height)) throw new Error('Размер экспорта не должен превышать 4096 px по стороне.');
  const original = canvas(state.width, state.height);
  if (layer) compositeLayer(state, original, layer);
  else composite(state, original);
  return encodeRaster(resizeRaster(original, width, height), format, quality);
}

function resizeRaster(source, width, height) {
  if (width === source.width && height === source.height) return source;
  const output = canvas(width, height);
  const context = output.getContext('2d');
  context.imageSmoothingQuality = 'high';
  context.drawImage(source, 0, 0, width, height);
  return output;
}

async function encodeRaster(output, format, quality) {
  if (format === 'tiff') {
    const pixels = output.getContext('2d').getImageData(0, 0, output.width, output.height);
    return new Blob([encodeTiff(pixels)], { type: 'image/tiff' });
  }
  const mime = 'image/' + format;
  if (format === 'jpeg') {
    const context = output.getContext('2d');
    context.globalCompositeOperation = 'destination-over';
    context.fillStyle = '#fff';
    context.fillRect(0, 0, output.width, output.height);
  }
  const blob = await new Promise(resolve => output.toBlob(resolve, mime, quality / 100));
  if (!blob) throw new Error('Не удалось подготовить файл экспорта.');
  if (blob.type !== mime) throw new Error('Этот формат экспорта недоступен в текущем браузере.');
  return blob;
}

function regionSurface(scene, region) {
  const output = canvas(region.width, region.height);
  output.getContext('2d').drawImage(scene, -region.x, -region.y);
  return output;
}

export function exportRegion(state, region) {
  const scene = canvas(state.width, state.height);
  composite(state, scene);
  return encodeRaster(regionSurface(scene, region), 'png', 100).then(blob => writeFile(blob, fileStem(region.name) + '.png'));
}

export async function exportBatch(current, documents, format, scale, { range } = {}) {
  if (format === 'zip-frames') return exportFrameSequence(forFrameExport(current, range), scale);
  const layersOnly = format === 'zip-layers';
  const regionsOnly = format === 'zip-regions';
  const compositionsOnly = format === 'zip-compositions';
  const hidden = layersOnly ? hiddenGroups(current.groups) : null;
  const inputs = layersOnly ? current.layers.filter((layer, index) => layer.visible && !layer.adjustment &&
    !hidden.has(layer.groupId) && (!layer.clipped || clippingBase(current.layers, index)?.visible)) :
    regionsOnly ? current.regions : compositionsOnly ? current.compositions : documents;
  if (!inputs.length) throw new Error('Для пакетного экспорта нет изображений.');
  const scene = regionsOnly ? canvas(current.width, current.height) : null;
  if (scene) composite(current, scene);
  let size = 0;
  const used = new Set();
  const entries = [];
  for (const input of inputs) {
    const state = layersOnly ? current : compositionsOnly ? applyComposition(current, input) : input;
    const stem = fileStem(input.name);
    let suffix = 1;
    let name = stem + '.png';
    while (used.has(name.toLowerCase())) name = `${stem} (${++suffix}).png`;
    used.add(name.toLowerCase());
    const { width, height } = exportDimensions(state, scale);
    if (!validSize(width, height)) throw new Error(`«${input.name}» превышает допустимый размер при этом масштабе.`);
    let blob;
    if (scene) {
      blob = await encodeRaster(resizeRaster(regionSurface(scene, input), width, height), 'png', 100);
    } else blob = await rasterBlob(state, 'png', scale, 100, layersOnly ? input : undefined);
    size += blob.size;
    if (size > 256 * 1024 * 1024) throw new Error('Архив превышает 256 МБ. Уменьшите масштаб экспорта.');
    entries.push({ name, blob });
  }
  const projectName = fileStem(current.name);
  const output = layersOnly ? projectName + ' — слои.zip' : regionsOnly ? projectName + ' — области.zip' :
    compositionsOnly ? projectName + ' — варианты.zip' : 'Документы План PS.zip';
  return writeFile(await storedZip(entries), output);
}

async function exportFrameSequence(state, scale) {
  const { width, height } = exportDimensions(state, scale);
  if (!validSize(width, height)) throw new Error('Размер кадра не должен превышать 4096 px по стороне.');
  const render = createFrameRenderer(state);
  const entries = [];
  const { frames } = state.animation;
  let bytes = 0;
  for (const [index, frame] of frames.entries()) {
    const name = 'кадр-' + String(index + 1).padStart(3, '0') + '.png';
    const blob = await encodeRaster(resizeRaster(render(frame), width, height), 'png', 100);
    bytes += blob.size;
    if (bytes > 256 * 1024 * 1024) throw new Error('Архив превышает 256 МБ. Уменьшите масштаб экспорта.');
    entries.push({ name, blob });
  }
  const info = {
    version: 1, width, height, playCount: animationPlayCount(state.animation),
    frames: entries.map(({ name }, index) => ({ file: name, durationMs: frames[index].delay })),
  };
  entries.push({ name: 'кадры.json', blob: new Blob([JSON.stringify(info, null, 2)], { type: 'application/json' }) });
  return writeFile(await storedZip(entries), fileStem(state.name) + ' — последовательность.zip');
}

export function clipboardImage(state, selection, merged) {
  const full = canvas(state.width, state.height);
  if (merged) composite(state, full);
  else compositeLayer(state, full, state.layers.find(layer => layer.id === state.activeId));
  if (!selection) return canvasBlob(full);
  const { x, y, width, height } = selection;
  const cropped = canvas(width, height);
  const context = cropped.getContext('2d');
  context.translate(-x, -y);
  selectionPath(context, selection);
  context.clip();
  context.drawImage(full, 0, 0);
  return canvasBlob(cropped);
}

function canvasBlob(surface) {
  return new Promise((resolve, reject) => surface.toBlob(blob => {
    if (blob) resolve(blob);
    else reject(new Error('Не удалось подготовить PNG для буфера обмена.'));
  }, 'image/png'));
}
