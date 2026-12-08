import {
  applyMergedLayer, BLENDS, canAddLayer, canUndoChange, createDocument, createLayer, documentAssetSizes,
  hasRasterBudget, insertLayer,
  MAX_LAYERS, MAX_LAYER_OFFSET, MAX_SAVED_SELECTIONS, mergePlan, withLayer,
} from './document.js';
import {
  canvas, composite, compositeLayer, MAX_LAYER_PIXELS, selectionMask, selectionPath, validAdjustment, validSize,
} from './raster.js';
import { clippingBase } from './clipping.js';
import { validText } from './text.js';
import { validFigure } from './figure.js';
import { hasChannelCurves, hasTone } from './tone.js';
import { hasHsl } from './hsl.js';
import { hasBalance } from './balance.js';
import {
  ancestors, groupMap, hiddenGroups, isolatedGroup, PASS_THROUGH, shiftGroupMasks, validGroupTree,
} from './groups.js';
import { encodePhotoshop, readPhotoshop } from './photoshop.js';
import { decodeTiff, decodeTiffFile, encodeTiff, previewWideTiff, tiffFileSize } from './tiff.js';
import {
  cmykSignature, linearRgbProfile, rgbSignature, sourceProfileReader, srgbChannel, srgbProfile, withImportedProfile,
} from './icc.js';
import { developDng, readRawPreview } from './raw.js';
import { readStoredZip, storedZip } from './archive.js';
import { decodeBase64, encodeBase64 } from './base64.js';
import { correctSourceChannels, MAX_CHANNEL_CORRECTIONS, validChannelGains } from './channel-correction.js';
import { activeStyle, upgradeLegacyStyle, validLegacyStyle, validStyle } from './styles.js';
import { validFilters } from './filters.js';
import { linearDocumentLayers, linearlyMergeLayers, regionalDocumentLayers, renderLinearTiles } from './linear-composite.js';
import { createLinearTileCache } from './linear-tiles.js';
import { canEditLinearPixels, editableLinearRaster } from './linear-edit.js';
import { bindNativeSurface, bindWorkingRaster, hasNativeSurface, workingRaster } from './native-surfaces.js';
import { bindNestedRaster, createNestedRasterScope, nestedRasterRevision } from './nested-surfaces.js';
import { changedWarpCorners, warpLinearRasters } from './transforms.js';
import { validSavedContours, validVectorMask } from './vector.js';
import { MAX_REGIONS, validRegion } from './regions.js';
import { validArtboards } from './artboards.js';
import { applyComposition, captureComposition, MAX_COMPOSITIONS, readCompositions, withHiddenLayers, writeCompositions } from './compositions.js';
import { validGuides } from './guides.js';
import {
  animationFrameName, animationPlayCount, createFrameRenderer, createFrameScenes, DEFAULT_FRAME_DELAY, drawFrameBitmaps,
  frameInterval, frameSheetLayout, MAX_FRAMES, readAnimation, sharedBlobKeys, validFrameDelay,
} from './animation.js';
import { decodeApng, encodeApngWithFrameReader, hasAnimatedPng } from './apng.js';
import { decodeAnimatedWebp, encodeAnimatedWebp, hasAnimatedWebp } from './webp.js';
import { decodeAnimatedGif, encodeGifWithFrameReader } from './gif.js';
import { writeFile } from '../ui/platform.js';

const fileLimit = 185 * 1024 * 1024;
const zipLimit = 256 * 1024 * 1024;
const encodedFrameBudget = 16 * 1024 * 1024;
const blobSize = blob => blob.size;
const latestProjectVersion = 42;
const imageName = file => file.name.replace(/\.[^.]+$/, '').slice(0, 100) || 'Изображение';
const imageOrder = new Intl.Collator('ru', { numeric: true, sensitivity: 'base' });
const animatedFormats = ['apng', 'animated-webp', 'gif'];
const nestedResourceBudget = 32 * 1024 * 1024;
const nestedResources = createLinearTileCache(nestedResourceBudget, entry => entry.bytes ?? 0, entry => entry.assets);

export const decodedNestedDocumentStats = nestedResources.stats;

export const frameExportFormats = [...animatedFormats, 'sprite-sheet', 'zip-frames'];
export const frameImageTypes = 'image/png,image/jpeg,image/webp,image/gif,image/bmp,image/avif,image/tiff,image/apng,.tif,.tiff,.apng';
const isFrameImage = file => /\.(?:a?png|jpe?g|webp|gif|bmp|avif|tiff?)$/i.test(file.name) ||
  /^image\/(?:a?png|jpeg|webp|gif|bmp|avif|tiff?)$/i.test(file.type);

function dataError() {
  return new Error('Файл .plan повреждён или использует неподдерживаемый формат.');
}

function readStoredRaster(encoded) {
  if (typeof encoded !== 'string' || encoded.length > fileLimit) throw dataError();
  const { data, width, height, depth, channels, alpha, model, morePages, hasIccProfile } =
    decodeTiff(decodeBase64(encoded).buffer, undefined, { projectRaster: true });
  if (morePages || hasIccProfile) throw dataError();
  return { data, width, height, depth, channels, alpha, model };
}

async function decodeLayerPng(data, width, height, cache) {
  if (!isLayerPng(data)) throw dataError();
  let image = cache?.get(data);
  if (!image) {
    image = new Image();
    image.src = data;
    await image.decode();
  }
  if (image.naturalWidth !== width || image.naturalHeight !== height) throw dataError();
  cache?.use(data, image, width * height * 4);
  const surface = canvas(width, height);
  surface.getContext('2d').drawImage(image, 0, 0);
  return surface;
}

const isLayerPng = data => typeof data === 'string' && data.startsWith('data:image/png;base64,');

function projectPngCache(sources) {
  const limit = 16 * 1024 * 1024;
  const remaining = new Map();
  const images = new Map();
  let bytes = 0;
  for (const data of sources) {
    if (isLayerPng(data)) remaining.set(data, (remaining.get(data) ?? 0) + 1);
  }
  return {
    get: data => images.get(data),
    use(data, image, size) {
      const count = remaining.get(data);
      if (count > 1) {
        remaining.set(data, count - 1);
        if (!images.has(data) && bytes + size <= limit) {
          images.set(data, image);
          bytes += size;
        }
      } else {
        remaining.delete(data);
        if (images.delete(data)) bytes -= size;
      }
    },
  };
}

function validateNestedHeader(source, layer, key) {
  const cached = key && nestedResources.read(key);
  if (cached) return cached.value;
  const header = JSON.parse(source);
  if (!Number.isInteger(header?.version) || header.version < 1 || header.version > latestProjectVersion ||
      header.width !== layer.width || header.height !== layer.height || !Array.isArray(header.layers) ||
      !header.layers.length || header.layers.length > MAX_LAYERS) throw dataError();
  const linear = header.version >= 41 && header.linearRgb === true;
  if (key) nestedResources.write(key, { value: linear, bytes: 64 });
  return linear;
}

async function projectSourceProfile(profiles, id, prefix) {
  if (id === undefined || prefix === undefined) return profiles.read(id);
  const key = `${prefix}:profile:${id}`;
  const cached = nestedResources.read(key);
  if (cached) return cached.value;
  const value = await profiles.read(id);
  const assets = new Map([[value.base64, value.base64.length * 2]]);
  nestedResources.write(key, { value, assets });
  return value;
}

function projectRasterReader(stored, limit, validate, prefix, select) {
  if (!Array.isArray(stored) || stored.length > limit ||
      stored.some(encoded => typeof encoded !== 'string' || encoded.length > fileLimit)) throw dataError();
  const decoded = [];
  const owners = new Map();
  function read(index) {
    if (index === undefined) return null;
    if (decoded[index]) return decoded[index];
    for (const key of owners.get(index) ?? []) {
      const cached = nestedResources.read(`${prefix}:${key}`);
      const raster = cached && select(cached.value);
      if (raster) return decoded[index] = raster;
    }
    const raster = readStoredRaster(stored[index]);
    if (!validate(raster)) throw dataError();
    decoded[index] = raster;
    return raster;
  }
  if (prefix === undefined) stored.forEach((_, index) => read(index));
  return {
    read,
    has: index => Number.isInteger(index) && index >= 0 && index < stored.length,
    addOwner(index, key) {
      if (index === undefined) return;
      if (!owners.has(index)) owners.set(index, []);
      owners.get(index).push(key);
    },
    release() { decoded.length = 0; },
  };
}

async function readProject(text, renderAssets) {
  const deferredLayers = renderAssets?.layers;
  const project = JSON.parse(text);
  if (!Number.isInteger(project?.version) || project.version < 1 || project.version > latestProjectVersion ||
      !validSize(project.width, project.height) ||
      typeof project.name !== 'string' || !Array.isArray(project.layers) ||
      !project.layers.length || project.layers.length > MAX_LAYERS ||
      !Number.isInteger(project.active) || project.active < 0 || project.active >= project.layers.length) {
    throw dataError();
  }
  const linearRgb = project.version >= 41 ? project.linearRgb ?? false : false;
  if (typeof linearRgb !== 'boolean') throw dataError();

  const regions = project.version >= 22 ? project.regions : [];
  if (!Array.isArray(regions) || regions.length > MAX_REGIONS ||
      regions.some(region => !validRegion(region, project.width, project.height)) ||
      new Set(regions.map(region => region.id)).size !== regions.length) throw dataError();
  const guides = project.version >= 28 ? project.guides : [];
  if (!validGuides(guides, project.width, project.height)) throw dataError();
  const contours = project.version >= 33 ? project.contours : [];
  if (!validSavedContours(contours)) throw dataError();
  const profiles = sourceProfileReader(project.version >= 36 ? project.sourceProfiles : {}, MAX_LAYERS);
  if (!renderAssets) await profiles.validateAll();
  const sourceRasters = projectRasterReader(project.version >= 37 ? project.sourceRasters : [], project.layers.length,
    ({ depth, model }) => model === 'cmyk' ? project.version >= 39 :
      model === 'rgb' && (depth === 16 || (depth === 32 && project.version >= 38)),
    renderAssets?.prefix, layer => layer.sourceRaster);
  const storedWorking = project.version >= 42 ? project.workingRasters : [];
  const workingRasters = projectRasterReader(storedWorking, project.layers.length,
    ({ depth, channels, model, alpha }) => depth === 32 && channels === 4 && model === 'rgb' && alpha === 2,
    renderAssets?.prefix, workingRaster);
  if (renderAssets) renderAssets.rasters = [sourceRasters, workingRasters];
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
    const style = project.version >= 34 ? group.style ?? null : null;
    if (style !== null && (blend === PASS_THROUGH || !validStyle(style))) throw dataError();
    if (mask) {
      if (blend === PASS_THROUGH || !validSize(mask.width, mask.height) || typeof mask.enabled !== 'boolean' ||
          ![mask.x, mask.y].every(offset => Number.isInteger(offset) && Math.abs(offset) <= MAX_LAYER_OFFSET)) throw dataError();
      pixels += mask.width * mask.height;
      if (pixels > MAX_LAYER_PIXELS) throw dataError();
    }
    groups.push({ id: group.id, name: group.name, visible: group.visible, parentId, blend, opacity, mask, style });
  }
  const tree = groupMap(groups);
  if (!validGroupTree(tree, [])) throw dataError();
  const artboards = project.version >= 35 ? project.artboards : [];
  if (!validArtboards(artboards, groups)) throw dataError();
  const storedSelections = project.version >= 25 ? project.selections : [];
  if (!Array.isArray(storedSelections) || storedSelections.length > MAX_SAVED_SELECTIONS ||
      storedSelections.some(entry => !validRegion(entry, project.width, project.height)) ||
      new Set(storedSelections.map(entry => entry.id)).size !== storedSelections.length ||
      (project.version >= 32 && storedSelections.some(({ soft }) => soft !== undefined && typeof soft !== 'boolean'))) {
    throw dataError();
  }
  pixels += storedSelections.reduce((sum, entry) => sum + entry.width * entry.height, 0);
  if (pixels > MAX_LAYER_PIXELS) throw dataError();
  const pngCache = deferredLayers ? undefined : projectPngCache([
    ...project.layers.flatMap(layer => [layer?.png, project.version >= 2 ? layer?.mask : undefined]),
    ...groups.map(group => group.mask?.png),
    ...storedSelections.map(selection => selection.png),
  ]);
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
    let linearEmbedded = false;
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
        const key = renderAssets && `${renderAssets.prefix}:header:${layers.length}`;
        linearEmbedded = validateNestedHeader(source, layer, key);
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
    const sourceId = project.version >= 36 ? layer.sourceProfile : undefined;
    if (sourceId !== undefined && !profiles.has(sourceId)) throw dataError();
    const rasterId = project.version >= 37 ? layer.sourceRaster : undefined;
    if (rasterId !== undefined && !sourceRasters.has(rasterId)) throw dataError();
    const workingId = project.version >= 42 ? layer.workingRaster : undefined;
    if (workingId !== undefined && (!workingRasters.has(workingId) || layer.nativeSurface !== undefined)) {
      throw dataError();
    }
    const native = project.version >= 41 && Object.hasOwn(layer, 'nativeSurface');
    if (native && (layer.nativeSurface !== true || rasterId === undefined)) throw dataError();
    const corrections = project.version >= 40 ? layer.channelCorrections ?? [] : [];
    if (!Array.isArray(corrections) || corrections.length > MAX_CHANNEL_CORRECTIONS ||
        (corrections.length && rasterId === undefined) || !isLayerPng(layer.png) ||
        (hasMask && !isLayerPng(layer.mask))) throw dataError();

    const { width, height } = layer;
    const parsed = createLayer(layer.name.slice(0, 100), { width, height }, {
      x: layer.x, y: layer.y, opacity: layer.opacity, blend: layer.blend,
      visible: layer.visible, locked: layer.locked, maskEnabled: hasMask ? layer.maskEnabled : true, vectorMask, clipped,
      rotation, scale, scaleY: scaleY === scale ? null : scaleY, skew, text, figure, groupId, flipX, flipY,
      adjustment, embedded, style, filters,
      channelCorrections: corrections,
    });
    async function decode() {
      const sourceRaster = deferredLayers && !native ? null : sourceRasters.read(rasterId);
      const working = workingRasters.read(workingId);
      const sourceProfile = deferredLayers && !native ? null :
        await projectSourceProfile(profiles, sourceId, renderAssets?.prefix);
      if ((sourceRaster?.model === 'cmyk' && sourceProfile?.colorSpace !== cmykSignature) ||
          (sourceRaster && corrections.length && !corrections.every(gains => validChannelGains(gains, sourceRaster.model))) ||
          (native && (sourceRaster.width !== width || sourceRaster.height !== height)) ||
          (working && (working.width !== width || working.height !== height))) throw dataError();
      const surface = await decodeLayerPng(layer.png, width, height, pngCache);
      const mask = hasMask && (!deferredLayers || layer.maskEnabled) ?
        await decodeLayerPng(layer.mask, width, height, pngCache) : null;
      const decoded = { ...parsed, surface, mask, sourceRaster, sourceProfile };
      if (native) bindNativeSurface(decoded);
      if (working) bindWorkingRaster(surface, working);
      if (linearEmbedded) retainNestedRaster(surface, embedded, renderAssets?.scope);
      return decoded;
    }
    if (deferredLayers) {
      const key = `layer:${layers.length}`;
      const precise = () => native || workingId !== undefined ||
        (linearEmbedded && !renderAssets.scope.damagedProjects.has(embedded.project));
      deferredLayers.set(parsed, { key, decode, precise });
      if (native) sourceRasters.addOwner(rasterId, key);
      workingRasters.addOwner(workingId, key);
      layers.push(parsed);
    } else {
      layers.push(await decode());
    }
  }

  if (!validGroupTree(tree, layers) || layers.some((layer, index) => layer.clipped && !clippingBase(layers, index))) throw dataError();
  for (const group of groups) {
    if (!group.mask) continue;
    const { x, y, width, height, enabled, png } = group.mask;
    if (!isLayerPng(png)) throw dataError();
    const mask = { x, y, enabled };
    if (renderAssets) {
      group.mask = { ...mask, surface: canvas(width, height) };
      renderAssets.groups.set(group, {
        key: `group:${group.id}`,
        async decode() {
          return { ...group, mask: { ...mask, surface: await decodeLayerPng(png, width, height) } };
        },
      });
    } else group.mask = { ...mask, surface: await decodeLayerPng(png, width, height, pngCache) };
  }
  const selections = [];
  for (const { id, name, x, y, width, height, png, soft } of storedSelections) {
    if (!isLayerPng(png)) throw dataError();
    if (deferredLayers) continue;
    selections.push({ id, name, x, y, mask: await decodeLayerPng(png, width, height, pngCache),
      ...(project.version >= 32 && soft ? { soft } : {}) });
  }
  const state = createDocument(project.name.slice(0, 100), project.width, project.height, layers);
  const compositions = project.version >= 27 ? readCompositions(project.compositions, layers, groups) : [];
  if (!compositions) throw dataError();
  const hasAnimation = project.version >= 29 && (project.version < 32 || project.animation !== undefined);
  const animation = hasAnimation ? readAnimation(project.animation, compositions, {
    allowEmpty: project.version >= 30, allowMotion: project.version >= 31,
  }) : null;
  if (hasAnimation && !animation) throw dataError();
  return { ...state, groups, regions, selections, compositions, animation, contours, artboards, linearRgb,
    guides: guides.map(({ axis, position }) => ({ axis, position })),
    activeId: layers[project.active].id };
}

function tiffLayer(name, image, profile, opened = '') {
  const { data, width, height, channels, alpha, depth, model } = image;
  const cmyk = model === 'cmyk';
  const sourceRaster = !cmyk && depth === 8 ? null : { data, width, height, depth, channels, alpha, model };
  const precisionNotice = cmyk ? ` Сепарации CMYK сохранены в ${depth} бит.` :
    sourceRaster ? ` Исходные каналы сохранены в ${depth} бит, рабочий растр — 8 бит.` : '';
  return withImportedProfile(profile, model, (sourceProfile, notice, convert) => {
    const linear = depth === 32 && !sourceProfile;
    const rgba = cmyk ? convert(data) :
      sourceRaster ? previewWideTiff(sourceRaster, convert, linear) : convert?.(data) ?? data;
    const surface = canvas(width, height);
    surface.getContext('2d').putImageData(new ImageData(rgba, width, height), 0, 0);
    const colorNotice = precisionNotice + notice + (linear ? ' Для предпросмотра принят линейный sRGB.' : '');
    return bindNativeSurface(createLayer(name, surface, {
      sourceProfile, sourceRaster, importNotice: opened + colorNotice, colorNotice,
    }));
  }, depth);
}

async function correctedChannelLayer(layer, gains, name) {
  if (!layer?.sourceRaster) throw new Error('У активного слоя нет сохранённых исходных каналов TIFF.');
  const adjusted = correctSourceChannels(layer.sourceRaster, [...(layer.channelCorrections ?? []), gains]);
  const profile = layer.sourceProfile ? decodeBase64(layer.sourceProfile.base64) : null;
  return tiffLayer(name, adjusted, profile);
}

export async function createChannelCopy(layer, gains) {
  const name = layer.name.slice(0, 90) + ' · каналы';
  const corrected = await correctedChannelLayer(layer, gains, name);
  return createDocument(name, corrected.surface.width, corrected.surface.height, [corrected]);
}

export async function correctChannelLayer(layer, gains) {
  const previous = layer.channelCorrections ?? [];
  if (previous.length >= MAX_CHANNEL_CORRECTIONS) {
    throw new Error('Откройте копию, чтобы продолжить поканальную коррекцию.');
  }
  const corrected = await correctedChannelLayer(layer, gains, layer.name);
  const changes = { surface: corrected.surface, channelCorrections: [...previous, gains] };
  bindNativeSurface({ ...layer, ...changes });
  return changes;
}

export function planLinearMerge(state, layers) {
  if (layers.length < 2 || layers.some(layer => {
    const source = layer.sourceRaster;
    return source?.model !== 'rgb' || (layer.sourceProfile && layer.sourceProfile.colorSpace !== rgbSignature) ||
      layer.embedded || layer.clipped ||
      Object.values(layer.style ?? {}).some(activeStyle) ||
      source.width !== layer.surface.width ||
      source.height !== layer.surface.height;
  })) return null;
  const plan = mergePlan(state, layers, { copy: true });
  if (plan.reason || 4 * Math.ceil(plan.width * plan.height * 16 / 3) > fileLimit) return null;
  return plan;
}

export async function createLinearMerge(state, selected) {
  const plan = planLinearMerge(state, selected);
  if (!plan) throw new Error('Выберите соседние исходные RGB TIFF с обычным наложением.');
  const source = await linearlyMergeLayers(selected, plan);
  const name = 'Линейная композиция RGB';
  const layer = await tiffLayer(name, source, await linearRgbProfile());
  return createDocument(name, source.width, source.height, [layer]);
}

export function planDocumentMerge(state, selected) {
  const plan = mergePlan(state, selected);
  if (!state.linearRgb || plan.reason) return plan;
  const { start, width, height } = plan;
  const remaining = state.layers.slice(0, start).concat(state.layers.slice(start + selected.length));
  if (4 * Math.ceil(width * height * 16 / 3) > fileLimit || !canUndoChange(state, { ...state, layers: remaining })) {
    return { reason: 'Размер растров Float32 превышает лимит проекта или истории.' };
  }
  return plan;
}

export async function mergeLinearLayers(state, selected, yieldFrame) {
  const plan = planDocumentMerge(state, selected);
  if (!state.linearRgb || plan.reason) return state;
  const source = await linearlyMergeLayers(selected, plan, { useCurrentPixels: true, yieldFrame });
  const layer = await tiffLayer('Объединённый слой', source, await linearRgbProfile());
  const next = applyMergedLayer(state, plan, selected.length, layer);
  projectBlob(next);
  return next;
}

function checkWorkingReplacement(state, layer, replacesMask = false) {
  const { width, height } = layer.surface;
  const resources = projectResources(state.layers, layer.id);
  const workingBytes = encodedRasterSize(width * height * 4 * Float32Array.BYTES_PER_ELEMENT);
  if (projectResourceBytes(resources) + workingBytes > fileLimit) {
    throw new Error('Ресурсы вместе с рабочим растром Float32 превышают максимальный размер проекта.');
  }
  const withoutSurface = withLayer(state, layer.id, { surface: null, mask: replacesMask ? null : layer.mask });
  if (!canUndoChange(state, withoutSurface)) {
    throw new Error('Предыдущая версия растра Float32 превышает лимит истории.');
  }
}

function linearPreviewSurface(raster) {
  const { width, height } = raster;
  const surface = canvas(width, height);
  const rgba = previewWideTiff(raster, null, true);
  surface.getContext('2d').putImageData(new ImageData(rgba, width, height), 0, 0);
  return surface;
}

function workingSurface(raster) {
  const surface = linearPreviewSurface(raster);
  bindWorkingRaster(surface, raster);
  return surface;
}

function replaceWorkingRaster(state, layer, raster, changes = {}) {
  const next = withLayer(state, layer.id, { ...changes, surface: workingSurface(raster) });
  measureProjectSize(next);
  return next;
}

export async function editLinearRaster(state, layer, operation, yieldFrame) {
  if (!canEditLinearPixels(state, layer)) return state;
  checkWorkingReplacement(state, layer);
  const raster = await editableLinearRaster(layer, yieldFrame);
  if (!await operation(raster, yieldFrame)) return state;
  return replaceWorkingRaster(state, layer, raster);
}

export async function warpLinearLayer(state, layer, corners, yieldFrame) {
  if (!canEditLinearPixels(state, layer) || !changedWarpCorners(corners)) return state;
  checkWorkingReplacement(state, layer, true);
  const input = workingRaster(layer) ?? await editableLinearRaster(layer, yieldFrame);
  const { raster, mask } = warpLinearRasters(input, layer.mask, corners);
  return replaceWorkingRaster(state, layer, raster, { mask });
}

async function linearDocumentRaster(state, region = { x: 0, y: 0, width: state.width, height: state.height }, yieldFrame) {
  const layers = linearDocumentLayers(state);
  return linearlyMergeLayers(layers, region,
    { useCurrentPixels: true, groups: state.groups, artboards: state.artboards ?? [], yieldFrame });
}

export async function renderLinearDocument(state, target, isCurrent = () => true, preview = null) {
  if (!state.linearRgb || !isCurrent()) return false;
  const region = preview?.region ?? { x: 0, y: 0, width: state.width, height: state.height };
  const { width, height } = region;
  const layers = linearDocumentLayers(state);
  const staged = preview?.stage ?? Boolean(preview?.cache);
  const destination = staged ? canvas(width, height) : target;
  const context = destination.getContext('2d');
  const options = {
    ...preview, useCurrentPixels: true, allowTileReplay: true, isCurrent,
    groups: state.groups, artboards: state.artboards ?? [],
  };
  const done = await renderLinearTiles(layers, region, options, (tile, data) => {
    const { x, y, width, height } = tile;
    const rgba = previewWideTiff({ data, width, height, channels: 4, alpha: 2 }, null, true);
    context.putImageData(new ImageData(rgba, width, height), x - region.x, y - region.y);
  });
  if (!done || !isCurrent()) return false;
  if (staged) {
    const paint = target.getContext('2d');
    paint.clearRect(0, 0, width, height);
    paint.drawImage(destination, 0, 0);
  }
  return true;
}

export async function renderDocumentRaster(state, target, isCurrent = () => true, preview = null) {
  if (state.linearRgb) return renderLinearDocument(state, target, isCurrent, preview);
  if (!isCurrent()) return false;
  composite(state, target);
  return true;
}

export function createAnimationRenderer(state, render = composite, preview) {
  if (!state.linearRgb) return createFrameRenderer(state, render);
  const resolve = createFrameScenes(state);
  const draw = createLinearAnimationRenderer(state, preview);
  return async (frame, target, isCurrent) => draw(resolve(frame), target, isCurrent);
}

const fadeTarget = ({ first, second }) => second && second !== first ? second : null;

function createLinearAnimationRenderer(state, preview) {
  let scratch;
  return async (scene, target, isCurrent) => {
    const { first, weight } = scene;
    const second = fadeTarget(scene);
    const output = target ?? (scratch ??= canvas(state.width, state.height));
    const fade = second ?
      { layers: linearDocumentLayers(second), groups: second.groups, artboards: second.artboards ?? [], weight } : null;
    const complete = await renderLinearDocument(first, output, isCurrent, { ...preview, fade, stage: Boolean(target) });
    return complete ? output : null;
  };
}

export async function loadImageLayer(file) {
  if (file.size > fileLimit) throw new Error('Файл слишком большой.');
  if (/\.svgz?$/i.test(file.name) || file.type === 'image/svg+xml') {
    throw new Error('Выберите растровое изображение.');
  }
  if (/\.dng$/i.test(file.name)) {
    const surface = await readRawPreview(file);
    return createLayer(imageName(file), surface, { importNotice: 'Открыто встроенное изображение DNG.' });
  }
  if (/\.tiff?$/i.test(file.name) || /^image\/tiff?$/i.test(file.type)) {
    const image = await decodeTiffFile(await file.arrayBuffer());
    const opened = image.morePages ? 'Импортирована первая страница TIFF.' : 'TIFF открыт.';
    const profile = image.hasIccProfile ? image.iccProfile ?? new Uint8Array(0) : null;
    return tiffLayer(imageName(file), image, profile, opened);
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

export async function developRawDocument(file) {
  if (file.size > fileLimit) throw new Error('Файл слишком большой.');
  if (!/\.dng$/i.test(file.name)) throw new Error('Выберите RAW-файл с расширением .dng.');
  const surface = developDng(await file.arrayBuffer());
  const name = imageName(file);
  const state = createDocument(name, surface.width, surface.height, [createLayer(name, surface)]);
  return { ...state, importNotice: 'Данные сенсора DNG преобразованы в 8-битный растр sRGB.' };
}

export async function loadDocument(file) {
  if (file.size > fileLimit) throw new Error('Файл слишком большой.');
  if (/\.ps[db]$/i.test(file.name)) return readPhotoshop(file, imageName(file));
  if (/\.zip$/i.test(file.name)) return animationDocument(imageName(file), await loadFrameArchive(file), 'ZIP');
  if (/\.plan$/i.test(file.name)) {
    try {
      return await readProject(await file.text());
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
  return frames.map(({ name, surface, sourceProfile, sourceRaster }, index) => {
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
      sourceProfile: sourceProfile ?? null, sourceRaster: sourceRaster ?? null,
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
    frames.push({ name: layer.name, surface, sourceProfile: layer.sourceProfile, sourceRaster: layer.sourceRaster,
      delay: DEFAULT_FRAME_DELAY });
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
  function draw({ x = 0, y = 0, durationMs }, bitmap) {
    const pixels = canvas(width, height);
    pixels.getContext('2d').drawImage(bitmap, x, y, width, height, 0, 0, width, height);
    frames.push({ surface: pixels, delay: durationMs });
  }
  if (sheet) {
    const texture = await createImageBitmap(files.get(metadata.image));
    try {
      if (texture.width !== metadata.width || texture.height !== metadata.height) throw invalid();
      for (const frame of metadata.frames) draw(frame, texture);
    } finally {
      texture.close();
    }
  } else {
    const sequence = metadata.frames.map(({ file, durationMs }) => ({ file, durationMs, width, height }));
    const source = frame => files.get(frame.file);
    await drawFrameBitmaps(sequence, source, (frame, bitmap) => {
      if (bitmap.width !== width || bitmap.height !== height) throw invalid();
      draw(frame, bitmap);
    }, sharedBlobKeys(sequence, source));
  }
  return { width, height, frames, plays: metadata.playCount };
}

function fileStem(name) {
  const stem = name.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').replace(/[. ]+$/, '') || 'Изображение';
  return /^(?:aux|con|prn|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(stem) ? '_' + stem : stem;
}

function projectResources(layers, omitWorkingLayer = null) {
  const sourceProfiles = new Map();
  const sourceRasters = new Map();
  const workingRasters = new Map();
  const workingIds = new Map();
  let attachmentSize = 0;
  for (const layer of layers) {
    const { sourceProfile, sourceRaster } = layer;
    attachmentSize += layer.embedded?.project?.length ?? 0;
    if (sourceProfile) sourceProfiles.set(sourceProfile.id, sourceProfile.base64);
    if (sourceRaster && !sourceRasters.has(sourceRaster)) sourceRasters.set(sourceRaster, sourceRasters.size);
    const working = layer.id === omitWorkingLayer ? null : workingRaster(layer);
    if (working) {
      if (!workingRasters.has(working)) workingRasters.set(working, workingRasters.size);
      workingIds.set(layer.id, workingRasters.get(working));
    }
  }
  return { attachmentSize, sourceProfiles, sourceRasters, workingRasters, workingIds };
}

function encodedRasterSize(bytes) {
  return 4 * Math.ceil(bytes / 3);
}

function projectResourceBytes({ attachmentSize, sourceProfiles, sourceRasters, workingRasters }) {
  let bytes = attachmentSize;
  for (const profile of sourceProfiles.values()) bytes += profile.length;
  for (const source of sourceRasters.keys()) bytes += encodedRasterSize(source.data.byteLength);
  for (const working of workingRasters.keys()) bytes += encodedRasterSize(working.data.byteLength);
  return bytes;
}

function projectData(state, storeRaster) {
  const { name, width, height, layers, activeId, groups, regions = [], selections = [], compositions = [],
    guides = [], contours = [], artboards = [], animation, linearRgb } = state;
  const resources = projectResources(layers);
  const { attachmentSize, sourceProfiles, sourceRasters, workingRasters, workingIds } = resources;
  if (attachmentSize > fileLimit) throw new Error('Вложения превышают максимальный размер проекта.');
  if (projectResourceBytes(resources) > fileLimit) {
    throw new Error('Хранимые ресурсы превышают максимальный размер проекта.');
  }
  const sources = [...sourceRasters.keys()];
  const working = [...workingRasters.keys()];
  const nativeSurfaces = new Set(layers.filter(hasNativeSurface).map(layer => layer.id));
  const version = working.length ? 42 :
    linearRgb || nativeSurfaces.size ? 41 :
    layers.some(layer => layer.channelCorrections?.length) ? 40 :
    sources.some(source => source.model === 'cmyk') ? 39 :
    sources.some(source => source.depth === 32) ? 38 :
    sourceRasters.size ? 37 :
    sourceProfiles.size ? 36 :
    artboards.length ? 35 :
    groups.some(group => group.style) ? 34 :
    contours.length ? 33 :
    selections.some(entry => entry.soft) ? 32 :
    animation?.frames.some(frame => frame.mix?.kind === 'motion') ? 31 :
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
  return {
    version,
    ...(version >= 6 ? { groups: groups.map(({ id, name, visible, parentId, blend, opacity, mask, style }) => ({
      id, name, visible, parentId, ...(version >= 23 && blend && blend !== PASS_THROUGH ? { blend, opacity } : {}),
      ...(mask ? { mask: { x: mask.x, y: mask.y, enabled: mask.enabled,
        width: mask.surface.width, height: mask.surface.height, png: mask.surface.toDataURL('image/png') } } : {}),
      ...(style ? { style } : {}),
    })) } : {}),
    ...(version >= 22 ? { regions } : {}),
    ...(version >= 25 ? { selections: selections.map(({ id, name, x, y, mask, soft }) => ({
      id, name, x, y, width: mask.width, height: mask.height, png: mask.toDataURL('image/png'),
      ...(soft ? { soft } : {}),
    })) } : {}),
    ...(version >= 27 ? { compositions: writeCompositions(compositions, layers, groups) } : {}),
    ...(version >= 28 ? { guides } : {}),
    ...(version >= 33 ? { contours } : {}),
    ...(version >= 35 ? { artboards } : {}),
    ...(version >= 36 ? { sourceProfiles: Object.fromEntries(sourceProfiles) } : {}),
    ...(version >= 37 ? { sourceRasters: sources.map(storeRaster) } : {}),
    ...(version >= 42 ? { workingRasters: working.map(storeRaster) } : {}),
    ...(linearRgb ? { linearRgb } : {}),
    ...(animation ? { animation } : {}),
    name, width, height, active: layers.findIndex(layer => layer.id === activeId),
    layers: layers.map(({ id, name, x, y, opacity, blend, locked, visible, surface, mask, maskEnabled, vectorMask,
      rotation, scale, scaleY, skew, text, figure, groupId, flipX, flipY, adjustment, embedded, style, filters,
      clipped, sourceProfile, sourceRaster, channelCorrections = [] }) => ({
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
      ...(sourceProfile ? { sourceProfile: sourceProfile.id } : {}),
      ...(sourceRaster ? { sourceRaster: sourceRasters.get(sourceRaster) } : {}),
      ...(workingIds.has(id) ? { workingRaster: workingIds.get(id) } : {}),
      ...(nativeSurfaces.has(id) ? { nativeSurface: true } : {}),
      ...(channelCorrections.length ? { channelCorrections } : {}),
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
}

function projectJsonBlob(data, omittedBytes = 0) {
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  if (blob.size + omittedBytes > fileLimit) throw new Error('Размер проекта превышает 185 МБ.');
  return blob;
}

export function measureProjectSize(state) {
  let rasterBytes = 0;
  const data = projectData(state, raster => {
    rasterBytes += encodedRasterSize(tiffFileSize(raster));
    // Base64 is ASCII and needs no JSON escaping, so account for its bytes after encoding the metadata.
    return '';
  });
  return projectJsonBlob(data, rasterBytes).size + rasterBytes;
}

export function projectBlob(state) {
  return projectJsonBlob(projectData(state, source => encodeBase64(new Uint8Array(encodeTiff(source)))));
}

export async function nestedSource(state, name) {
  const project = await projectBlob(state).text();
  const surface = canvas(state.width, state.height);
  await renderDocumentRaster(state, surface);
  const embedded = { name: name.slice(0, 160), project };
  if (state.linearRgb) retainNestedRaster(surface, embedded);
  return { surface, embedded };
}

function embeddedProjectTooLarge(text) {
  if (text.length > fileLimit) return true;
  if (text.length <= fileLimit / 3) return false;
  // Count UTF-8 bytes without encoding an extra copy of the attachment.
  let bytes = text.length;
  for (let index = 0; index < text.length; index++) {
    const code = text.codePointAt(index);
    if (code < 0x80) continue;
    bytes += code < 0x800 ? 1 : 2;
    if (bytes > fileLimit) return true;
    if (code > 0xffff) index++;
  }
  return false;
}

async function readNestedProject(embedded, renderAssets) {
  const text = embedded?.project;
  if (typeof text !== 'string') throw dataError();
  if (embeddedProjectTooLarge(text)) throw new Error('Файл слишком большой.');
  try {
    return await readProject(text.replace(/^\uFEFF/, ''), renderAssets);
  } catch {
    throw dataError();
  }
}

export function openNestedSource(embedded) {
  return readNestedProject(embedded);
}

function materializeRaster(asset, prefix, pending, isGroup) {
  const key = `${prefix}:${asset.key}`;
  if (pending.has(key)) return pending.get(key);
  const existing = nestedResources.read(key);
  const load = existing?.value ?? asset.decode().then(value => {
    const assets = documentAssetSizes({ layers: isGroup ? [] : [value], groups: isGroup ? [value] : [] });
    nestedResources.write(key, { value, assets });
    return value;
  });
  pending.set(key, load);
  return load;
}

async function regionalNestedScene({ state, assets }, prefix, pending, tiles, isCurrent) {
  const { layers, needed, neededGroups, plan } = regionalDocumentLayers(state, tiles);
  const renderedLayers = [];
  const renderedGroups = [];
  const deferredLayers = new Map();
  for (const layer of layers) {
    if (!isCurrent()) return null;
    const asset = assets.layers.get(layer);
    const decoded = needed.has(layer) ? await materializeRaster(asset, prefix, pending, false) : null;
    if (!decoded && !layer.adjustment) deferredLayers.set(layer, asset.precise());
    renderedLayers.push(decoded ?? layer);
  }
  for (const group of state.groups) {
    if (!isCurrent()) return null;
    const asset = assets.groups.get(group);
    const decoded = asset && group.mask.enabled && neededGroups.has(group.id) ?
      await materializeRaster(asset, prefix, pending, true) : null;
    renderedGroups.push(decoded ?? group);
  }
  return { layers: renderedLayers, groups: renderedGroups, deferredLayers, plan };
}

function retainNestedRaster(surface, embedded, scope = createNestedRasterScope()) {
  if (scope.damagedProjects.has(embedded.project)) return;
  const prefix = nestedResources.identity(surface);
  const key = `scene:${prefix}`;
  const textBytes = embedded.project.length * 2;
  let active;
  let held = 0;
  function hold() {
    held++;
    return () => {
      held--;
      if (!held && !active?.count) active = null;
    };
  }
  async function load() {
    const existing = nestedResources.read(key);
    if (existing) return existing.value;
    const assets = { layers: new Map(), groups: new Map(), prefix, scope };
    const state = await readNestedProject(embedded, assets);
    if (!state.linearRgb || state.width !== surface.width || state.height !== surface.height) return null;
    const scene = { state, assets };
    nestedResources.write(key, { value: scene, bytes: textBytes });
    return scene;
  }
  bindNestedRaster(surface, embedded.project, async (tiles, yieldFrame, receive, isCurrent) => {
    const request = active ??= { loading: load(), pending: new Map(), count: 0, failed: false };
    request.count++;
    let scene;
    try {
      scene = await request.loading;
      if (!scene || request.failed) return false;
      const ready = await regionalNestedScene(scene, prefix, request.pending, tiles, isCurrent);
      if (!ready || request.failed) return false;
      const { state } = scene;
      const { layers, groups, deferredLayers, plan } = ready;
      const complete = await renderLinearTiles(layers, plan, {
        tiles, yieldFrame, isCurrent, useCurrentPixels: true, allowTileReplay: true, deferredLayers,
        groups, artboards: state.artboards ?? [],
      }, receive);
      return complete && !request.failed;
    } catch (error) {
      request.failed = true;
      throw error;
    } finally {
      if (--request.count === 0) {
        scene?.assets.rasters.forEach(reader => reader.release());
        request.pending.clear();
        if (!held || request.failed) active = null;
        if (request.failed) {
          nestedResources.remove(key);
          const namespace = `${prefix}:`;
          nestedResources.removeMatching(assetKey => assetKey.startsWith(namespace));
        }
      }
    }
  }, scope, textBytes > nestedResourceBudget ? hold : undefined);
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

function applyExportSelection(raster, selection) {
  const { width, height, data } = raster;
  const mask = selectionMask(selection).getContext('2d').getImageData(0, 0, width, height).data;
  for (let i = 0; i < data.length; i += 4) {
    multiplyRasterAlpha(data, i, mask[i + 3] / 255);
  }
}

function multiplyRasterAlpha(data, index, weight) {
  const alpha = Math.fround(data[index + 3] * weight);
  if (alpha) data[index + 3] = alpha;
  else data.fill(0, index, index + 4);
}

async function linearTiffBlob(state, region, selection) {
  if (!state.linearRgb) throw new Error('Для экспорта Float32 включите линейный RGB.');
  const raster = await linearDocumentRaster(state, region);
  if (selection) applyExportSelection(raster, selection);
  return encodeLinearTiff(raster);
}

async function encodeLinearTiff(raster) {
  const data = encodeTiff(raster, await linearRgbProfile());
  return new Blob([data], { type: 'image/tiff' });
}

async function writeLinearTiff(state, stem, region, selection) {
  return writeFile(await linearTiffBlob(state, region, selection), stem + '.tiff');
}

async function exportSrgb16(state) {
  if (!state.linearRgb) throw new Error('Для экспорта TIFF sRGB 16 бит включите линейный RGB.');
  const { width, height } = state;
  const data = new Uint16Array(width * height * 4);
  const region = { x: 0, y: 0, width, height };
  const options = {
    useCurrentPixels: true, allowTileReplay: true, groups: state.groups, artboards: state.artboards ?? [],
  };
  await renderLinearTiles(linearDocumentLayers(state), region, options, (tile, pixels) => {
    for (let y = 0, source = 0; y < tile.height; y++) {
      let target = ((tile.y + y) * width + tile.x) * 4;
      for (let x = 0; x < tile.width; x++, source += 4, target += 4) {
        const coverage = Math.round(pixels[source + 3] * 65535);
        if (!coverage) {
          if (data[target + 3]) data.fill(0, target, target + 4);
          continue;
        }
        for (let channel = 0; channel < 3; channel++) {
          const linear = Math.min(1, Math.max(0, pixels[source + channel]));
          data[target + channel] = Math.round(srgbChannel(linear) * 257);
        }
        data[target + 3] = coverage;
      }
    }
  });
  const bytes = encodeTiff({ data, width, height }, await srgbProfile());
  return writeFile(new Blob([bytes], { type: 'image/tiff' }), fileStem(state.name) + ' — sRGB 16 бит.tiff');
}

export async function exportImage(state, format,
  { scale = 100, quality = 92, columns, gap, manifest, range, selection } = {}) {
  if (format === 'tiff-linear') return writeLinearTiff(state, fileStem(state.name) + ' — линейный RGB');
  if (format === 'tiff-srgb16') return exportSrgb16(state);
  if (format === 'tiff-selection') {
    const { x, y, width, height, mask } = selection ?? {};
    if (!validSize(width, height) || ![x, y].every(Number.isInteger) || x < 0 || y < 0 ||
        x + width > state.width || y + height > state.height ||
        (mask && (mask.width !== width || mask.height !== height))) {
      throw new Error('Выделите область на холсте для экспорта Float32.');
    }
    return writeLinearTiff(state, fileStem(state.name) + ' — выделение', selection, selection);
  }
  if (format === 'tiff-working') {
    const layer = state.layers.find(item => item.id === state.activeId);
    const raster = layer && workingRaster(layer);
    if (!raster) throw new Error('Для активного слоя нет рабочего растра Float32.');
    return writeFile(await encodeLinearTiff(raster), fileStem(layer.name) + ' — рабочий слой Float32.tiff');
  }
  if (format === 'tiff-source' || format === 'tiff-channels') {
    const layer = state.layers.find(item => item.id === state.activeId);
    if (!layer?.sourceRaster) throw new Error('Для активного слоя нет исходных каналов TIFF.');
    const corrected = format === 'tiff-channels';
    if (corrected && !layer.channelCorrections?.length) {
      throw new Error('Для активного слоя нет поканальной коррекции.');
    }
    const raster = corrected ? correctSourceChannels(layer.sourceRaster, layer.channelCorrections) : layer.sourceRaster;
    const profile = layer.sourceProfile ? decodeBase64(layer.sourceProfile.base64) : null;
    const blob = new Blob([encodeTiff(raster, profile)], { type: 'image/tiff' });
    const model = raster.model === 'cmyk' ? ' CMYK' : '';
    const kind = corrected ? 'каналы после коррекции' : 'исходник';
    return writeFile(blob, fileStem(layer.name) + ` — ${kind}${model} ${raster.depth} бит.tiff`);
  }
  if (animatedFormats.includes(format)) return exportAnimation(forFrameExport(state, range), format, scale, quality);
  if (format === 'sprite-sheet') return exportFrameSheet(forFrameExport(state, range), scale, columns, gap, manifest);
  if (/^ps[db](?:-flat)?$/.test(format)) {
    const large = format.startsWith('psb');
    const bytes = await encodePhotoshop(state, format.endsWith('-flat'), large, renderDocumentRaster);
    return writeFile(new Blob([bytes], { type: 'application/octet-stream' }), fileStem(state.name) + (large ? '.psb' : '.psd'));
  }
  const blob = await rasterBlob(state, format, scale, quality);
  return writeFile(blob, fileStem(state.name) + (format === 'jpeg' ? '.jpg' : '.' + format));
}

function encodedFrameKey(cache, scene, target) {
  const first = cache.identity(scene.first);
  if (!target) return String(first);
  const second = cache.identity(target);
  const firstWeight = 1 - scene.weight;
  const secondWeight = scene.weight;
  return first < second ? `${first}:${second}:${firstWeight}:${secondWeight}` :
    `${second}:${first}:${secondWeight}:${firstWeight}`;
}

function createFrameExportReader(state, width = state.width, height = state.height,
  prepare = surface => surface, sizeOf) {
  if (!state.linearRgb || state.animation.frames.length < 2) {
    const render = createAnimationRenderer(state);
    return async frame => prepare(resizeRaster(await render(frame), width, height));
  }
  const resolve = createFrameScenes(state);
  const render = createLinearAnimationRenderer(state, { cache: createLinearTileCache() });
  const encoded = sizeOf && state.animation.frames.length > 2 ? createLinearTileCache(encodedFrameBudget, sizeOf) : null;
  const attachments = state.layers.filter(layer => layer.embedded?.project);
  let previous;
  return async frame => {
    const revisions = attachments.map(nestedRasterRevision);
    const sameRevisions = previous && revisions.every((revision, index) => revision === previous.revisions[index]);
    const last = previous?.frame;
    if (sameRevisions && last.compositionId === frame.compositionId &&
        last.mix?.compositionId === frame.mix?.compositionId && last.mix?.kind === frame.mix?.kind &&
        last.mix?.weight === frame.mix?.weight) return previous.output;
    const scene = resolve(frame);
    const target = fadeTarget(scene);
    if (sameRevisions && previous.scene.first === scene.first) {
      if (target === fadeTarget(previous.scene) && (!target || scene.weight === previous.scene.weight)) {
        return previous.output;
      }
    }
    if (previous && !sameRevisions) encoded?.clear();
    const key = encoded ? encodedFrameKey(encoded, scene, target) : '';
    const cached = encoded?.read(key);
    const output = cached ?? await prepare(resizeRaster(await render(scene), width, height));
    if (!cached) encoded?.write(key, output);
    previous = { frame, scene, output, revisions };
    return output;
  };
}

async function exportAnimation(state, format, scale, quality) {
  const { width, height } = exportDimensions(state, scale);
  if (!validSize(width, height)) throw new Error('Размер кадра не должен превышать 4096 px по стороне.');
  const { frames } = state.animation;
  const plays = animationPlayCount(state.animation);
  const stem = fileStem(state.name);
  const createReader = (prepare, sizeOf) => createFrameExportReader(state, width, height, prepare, sizeOf);
  if (format === 'apng') {
    return writeFile(await encodeApngWithFrameReader(width, height, frames, plays, createReader), stem + '.apng');
  }
  if (format === 'gif') {
    return writeFile(await encodeGifWithFrameReader(width, height, frames, plays, createReader), stem + '.gif');
  }
  const readFrame = createReader(surface => encodeRaster(surface, 'webp', quality), blobSize);
  const blob = await encodeAnimatedWebp(width, height, frames, plays, readFrame);
  return writeFile(blob, stem + ' — анимация.webp');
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
  const render = createFrameExportReader(state);
  for (const [index, frame] of frames.entries()) {
    const cell = layout.cells[index];
    context.drawImage(await render(frame), cell.x, cell.y, cell.width, cell.height);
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
  else await renderDocumentRaster(state, original);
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
    return new Blob([encodeTiff(pixels, await srgbProfile())], { type: 'image/tiff' });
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

export async function exportRegion(state, region, format = 'png') {
  if (format === 'tiff-linear') return writeLinearTiff(state, fileStem(region.name), region);
  let output;
  if (state.linearRgb) {
    output = canvas(region.width, region.height);
    await renderLinearDocument(state, output, undefined, { region });
  } else {
    const scene = canvas(state.width, state.height);
    composite(state, scene);
    output = regionSurface(scene, region);
  }
  return writeFile(await encodeRaster(output, 'png', 100), fileStem(region.name) + '.png');
}

function artboardScene(state, board) {
  const groups = groupMap(state.groups);
  const layers = state.layers.filter(layer => ancestors(groups, layer.groupId).includes(board.groupId))
    .map(layer => ({ ...layer, x: layer.x - board.x, y: layer.y - board.y }));
  const frame = { ...board, x: 0, y: 0 };
  return { ...state, layers, width: board.width, height: board.height,
    groups: shiftGroupMasks(state.groups, -board.x, -board.y), artboards: [frame] };
}

export function exportArtboard(state, board, format) {
  const scene = artboardScene(state, board);
  return exportRegion(scene, scene.artboards[0], format);
}

function reserveExportName(name, extension, used) {
  const stem = fileStem(name);
  let suffix = 1;
  let output = stem + extension;
  while (used.has(output.toLowerCase())) output = stem + ' (' + ++suffix + ')' + extension;
  used.add(output.toLowerCase());
  return output;
}

async function exportLinearRegions(state) {
  if (!state.linearRgb) throw new Error('Для экспорта Float32 включите линейный RGB.');
  const regions = state.regions;
  const boards = state.artboards ?? [];
  const inputs = [...regions, ...boards];
  if (!inputs.length) throw new Error('Для пакетного экспорта нет областей.');
  const tooLarge = () => new Error('Архив TIFF Float32 превышает 256 МБ.');
  const minimumBytes = inputs.reduce((size, input) => size + input.width * input.height * 16, 0);
  if (minimumBytes >= zipLimit) throw tooLarge();
  const entries = [];
  const names = new Set();
  let bytes = 0;
  for (const [index, input] of inputs.entries()) {
    const scene = index < regions.length ? state : artboardScene(state, input);
    const area = index < regions.length ? input : scene.artboards[0];
    const name = reserveExportName(input.name, '.tiff', names);
    const blob = await linearTiffBlob(scene, area);
    bytes += blob.size;
    if (bytes > zipLimit) throw tooLarge();
    entries.push({ name, blob });
  }
  const archive = await storedZip(entries);
  if (archive.size > zipLimit) throw tooLarge();
  return writeFile(archive, fileStem(state.name) + ' — области Float32.zip');
}

export async function exportBatch(current, documents, format, scale, { range } = {}) {
  if (format === 'zip-frames') return exportFrameSequence(forFrameExport(current, range), scale);
  if (format === 'zip-linear-regions') return exportLinearRegions(current);
  const layersOnly = format === 'zip-layers';
  const regionsOnly = format === 'zip-regions';
  const compositionsOnly = format === 'zip-compositions';
  const hidden = layersOnly ? hiddenGroups(current.groups) : null;
  const inputs = layersOnly ? current.layers.filter((layer, index) => layer.visible && !layer.adjustment &&
    !hidden.has(layer.groupId) && (!layer.clipped || clippingBase(current.layers, index)?.visible)) :
    regionsOnly ? current.regions : compositionsOnly ? current.compositions : documents;
  if (!inputs.length) throw new Error('Для пакетного экспорта нет изображений.');
  const scene = regionsOnly ? canvas(current.width, current.height) : null;
  if (scene) await renderDocumentRaster(current, scene);
  let size = 0;
  const used = new Set();
  const entries = [];
  for (const input of inputs) {
    const state = layersOnly ? current : compositionsOnly ? applyComposition(current, input) : input;
    const name = reserveExportName(input.name, '.png', used);
    const { width, height } = exportDimensions(state, scale);
    if (!validSize(width, height)) throw new Error(`«${input.name}» превышает допустимый размер при этом масштабе.`);
    let blob;
    if (scene) {
      blob = await encodeRaster(resizeRaster(regionSurface(scene, input), width, height), 'png', 100);
    } else blob = await rasterBlob(state, 'png', scale, 100, layersOnly ? input : undefined);
    size += blob.size;
    if (size > zipLimit) throw new Error('Архив превышает 256 МБ. Уменьшите масштаб экспорта.');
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
  const readFrame = createFrameExportReader(state, width, height, surface => encodeRaster(surface, 'png', 100), blobSize);
  const entries = [];
  const { frames } = state.animation;
  let bytes = 0;
  for (const [index, frame] of frames.entries()) {
    const name = 'кадр-' + String(index + 1).padStart(3, '0') + '.png';
    const blob = await readFrame(frame);
    bytes += blob.size;
    if (bytes > zipLimit) throw new Error('Архив превышает 256 МБ. Уменьшите масштаб экспорта.');
    entries.push({ name, blob });
  }
  const info = {
    version: 1, width, height, playCount: animationPlayCount(state.animation),
    frames: entries.map(({ name }, index) => ({ file: name, durationMs: frames[index].delay })),
  };
  entries.push({ name: 'кадры.json', blob: new Blob([JSON.stringify(info, null, 2)], { type: 'application/json' }) });
  return writeFile(await storedZip(entries), fileStem(state.name) + ' — последовательность.zip');
}

export async function clipboardImage(state, selection, merged) {
  const full = canvas(state.width, state.height);
  if (merged) await renderDocumentRaster(state, full);
  else compositeLayer(state, full, state.layers.find(layer => layer.id === state.activeId));
  if (!selection) return canvasBlob(full);
  const { x, y, width, height } = selection;
  const cropped = canvas(width, height);
  const context = cropped.getContext('2d');
  if (selection.mask) {
    context.drawImage(full, -x, -y);
    context.globalCompositeOperation = 'destination-in';
    context.drawImage(selection.mask, 0, 0);
  } else {
    context.translate(-x, -y);
    selectionPath(context, selection);
    context.clip();
    context.drawImage(full, 0, 0);
  }
  return canvasBlob(cropped);
}

export async function clipboardLinearRaster(state, selection, merged, yieldFrame) {
  if (!state.linearRgb) return null;
  const region = selection ?? { x: 0, y: 0, width: state.width, height: state.height };
  const { x, y, width, height } = region;
  if (!validSize(width, height) || ![x, y].every(Number.isInteger) || x < 0 || y < 0 ||
      x + width > state.width || y + height > state.height ||
      encodedRasterSize(width * height * 4 * Float32Array.BYTES_PER_ELEMENT) > fileLimit) return null;
  const active = state.layers.find(layer => layer.id === state.activeId);
  const layers = merged ? linearDocumentLayers(state) :
    linearDocumentLayers({ ...state, layers: [{ ...active, clipped: false }] });
  const options = { useCurrentPixels: true, groups: state.groups, artboards: state.artboards ?? [], yieldFrame };
  const raster = await linearlyMergeLayers(layers, region, options);
  if (!merged && active.clipped) {
    const base = clippingBase(state.layers, state.layers.indexOf(active));
    if (!base?.visible) raster.data.fill(0);
    else {
      const matte = { ...base, groupId: null, clipped: false, style: null };
      await renderLinearTiles([matte], region, { useCurrentPixels: true, yieldFrame }, (tile, pixels) => {
        for (let row = 0; row < tile.height; row++) {
          const start = ((tile.y - y + row) * width + tile.x - x) * 4;
          for (let column = 0; column < tile.width; column++) {
            const mask = pixels[(row * tile.width + column) * 4 + 3];
            multiplyRasterAlpha(raster.data, start + column * 4, mask);
          }
        }
      });
    }
  }
  if (selection) applyExportSelection(raster, selection);
  return raster;
}

export function insertClipboardRaster(state, raster) {
  const { width, height, data } = raster;
  if (!canAddLayer(state, width * height)) throw new Error('Достигнут предел количества или общего размера слоёв.');
  const resources = projectResources(state.layers);
  const addedBytes = resources.workingRasters.has(raster) ? 0 : encodedRasterSize(data.byteLength);
  if (projectResourceBytes(resources) + addedBytes > fileLimit) {
    throw new Error('Копия Float32 превышает оставшийся размер проекта.');
  }
  const layer = createLayer('Вставка', workingSurface(raster),
    { x: Math.round((state.width - width) / 2), y: Math.round((state.height - height) / 2) });
  const next = insertLayer(state, layer);
  measureProjectSize(next);
  return next;
}

export function prepareClipboardCopy(state, selection, merged, yieldFrame) {
  const raster = clipboardLinearRaster(state, selection, merged, yieldFrame).catch(() => null);
  const image = raster.then(source => source ?
    canvasBlob(linearPreviewSurface(source)) : clipboardImage(state, selection, merged));
  return { image, raster };
}

function canvasBlob(surface) {
  return new Promise((resolve, reject) => surface.toBlob(blob => {
    if (blob) resolve(blob);
    else reject(new Error('Не удалось подготовить PNG для буфера обмена.'));
  }, 'image/png'));
}
