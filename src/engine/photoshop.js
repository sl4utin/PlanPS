import { createDocument, createLayer, MAX_LAYERS, MAX_LAYER_OFFSET } from './document.js';
import { layerBounds, layerMatrix, useMatrix } from './geometry.js';
import { ancestors, groupMap, isolatedGroup, PASS_THROUGH } from './groups.js';
import { guideKey, MAX_GUIDES } from './guides.js';
import { activeFilters } from './filters.js';
import { activeStyle } from './styles.js';
import { canvas, composite, MAX_LAYER_PIXELS, rasterMask, validSize } from './raster.js';

const modes = {
  'source-over': 'normal', multiply: 'multiply', screen: 'screen', overlay: 'overlay',
  darken: 'darken', lighten: 'lighten', difference: 'difference',
};
const fromPsdMode = new Map(Object.entries(modes).map(([key, value]) => [value, key]));
let codec;

function psdCodec() {
  if (!codec) codec = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = new URL('../vendor/agpsd.js', import.meta.url).href;
    script.onload = () => window.agPsd ? resolve(window.agPsd) : reject(new Error('Библиотека PSD недоступна.'));
    script.onerror = () => reject(new Error('Не удалось загрузить локальную библиотеку PSD.'));
    document.head.append(script);
  }).catch(error => { codec = undefined; throw error; });
  return codec;
}

function pixelsToCanvas({ data, width, height }) {
  const surface = canvas(width, height);
  surface.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(data), width, height), 0, 0);
  return surface;
}

function importMask(mask, width, height, x, y) {
  const surface = canvas(width, height);
  const context = surface.getContext('2d');
  const pixels = context.createImageData(width, height);
  const source = mask.imageData;
  const relative = mask.positionRelativeToLayer;
  const offsetX = (mask.left ?? 0) - (relative ? 0 : x);
  const offsetY = (mask.top ?? 0) - (relative ? 0 : y);
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      const index = (row * width + column) * 4;
      const sx = column - offsetX;
      const sy = row - offsetY;
      pixels.data[index] = pixels.data[index + 1] = pixels.data[index + 2] = 255;
      pixels.data[index + 3] = source && sx >= 0 && sy >= 0 && sx < source.width && sy < source.height ?
        source.data[(sy * source.width + sx) * 4] : mask.defaultColor ?? 0;
    }
  }
  context.putImageData(pixels, 0, 0);
  return surface;
}

function importGuides(resources, width, height) {
  const lines = new Map();
  for (const { location, direction } of resources?.gridAndGuidesInformation?.guides ?? []) {
    const axis = direction === 'horizontal' ? 'y' : 'x';
    if (!Number.isFinite(location) || location < 0 || location > (axis === 'x' ? width : height)) continue;
    const line = { axis, position: Math.round(location) };
    lines.set(guideKey(line), line);
    if (lines.size === MAX_GUIDES) break;
  }
  return [...lines.values()];
}

export async function readPhotoshop(file, name) {
  const bytes = await file.arrayBuffer();
  const header = new DataView(bytes);
  if (bytes.byteLength < 26 || header.getUint32(0) !== 0x38425053 ||
      ![1, 2].includes(header.getUint16(4))) throw new Error('Некорректный файл PSD/PSB.');
  const width = header.getUint32(18);
  const height = header.getUint32(14);
  if (!validSize(width, height)) throw new Error('PSD/PSB должен помещаться в предел 4096 × 4096 px.');
  if (header.getUint16(22) !== 8 || header.getUint16(24) !== 3) {
    throw new Error('Импорт PSD/PSB поддерживает 8-битные документы RGB.');
  }
  const library = await psdCodec();
  const psd = library.readPsd(bytes, {
    useImageData: true, skipThumbnail: true, skipLinkedFilesData: true,
    imageResourcesWhitelist: ['gridAndGuidesInformation'], totalMemoryLimit: 256 * 1024 * 1024,
  });
  const guides = importGuides(psd.imageResources, width, height);
  const groups = [];
  const layers = [];
  let rasterized = false;
  let fallback = false;
  let pixels = 0;
  function visit(children, parentId) {
    let canClip = false;
    for (const child of children) {
      const group = Boolean(child.children);
      const blend = child.blendMode ?? (group ? 'pass through' : 'normal');
      const opacity = child.opacity ?? 1;
      const simple = (!child.clipping || (!group && canClip)) && !child.effects && !child.adjustment && !child.vectorMask &&
        !child.realMask && (child.fillOpacity === undefined || child.fillOpacity === 1) &&
        !child.mask?.userMaskFeather && (child.mask?.userMaskDensity ?? 1) === 1;
      if (!simple || (group ? (blend === 'pass through' ? opacity !== 1 || Boolean(child.mask) : !fromPsdMode.has(blend)) :
          !fromPsdMode.has(blend))) {
        fallback = true;
        return;
      }
      if (group) {
        canClip = false;
        if (groups.length >= MAX_LAYERS) { fallback = true; return; }
        let mask = null;
        if (child.mask) {
          const { imageData, left: x = 0, top: y = 0, defaultColor = 0, disabled, positionRelativeToLayer } = child.mask;
          if (!imageData || defaultColor !== 0 || positionRelativeToLayer || !validSize(imageData.width, imageData.height) ||
              Math.abs(x) > MAX_LAYER_OFFSET || Math.abs(y) > MAX_LAYER_OFFSET) { fallback = true; return; }
          pixels += imageData.width * imageData.height;
          if (pixels > MAX_LAYER_PIXELS) { fallback = true; return; }
          mask = { x, y, enabled: !disabled, surface: importMask(child.mask, imageData.width, imageData.height, x, y) };
        }
        const id = String(groups.length + 1);
        groups.push({ id, parentId, name: (child.name || 'Группа').slice(0, 100), visible: !child.hidden,
          blend: blend === 'pass through' ? PASS_THROUGH : fromPsdMode.get(blend), opacity, mask });
        visit(child.children, id);
        if (fallback) return;
      } else {
        const image = child.imageData;
        if (!image && (child.text || child.placedLayer || child.vectorFill)) { fallback = true; return; }
        const w = image?.width ?? 1;
        const h = image?.height ?? 1;
        const x = child.left ?? 0;
        const y = child.top ?? 0;
        pixels += w * h * (child.mask ? 2 : 1);
        if (!validSize(w, h) || Math.abs(x) > MAX_LAYER_OFFSET || Math.abs(y) > MAX_LAYER_OFFSET ||
            pixels > MAX_LAYER_PIXELS || layers.length >= MAX_LAYERS) { fallback = true; return; }
        rasterized ||= Boolean(child.text || child.placedLayer || child.vectorFill || child.vectorStroke);
        layers.push(createLayer((child.name || 'Слой').slice(0, 100), image ? pixelsToCanvas(image) : canvas(1, 1), {
          x, y, groupId: parentId, visible: !child.hidden, opacity: child.opacity ?? 1, blend: fromPsdMode.get(blend),
          locked: Boolean(child.transparencyProtected || child.protected?.position || child.protected?.composite),
          mask: child.mask ? importMask(child.mask, w, h, x, y) : null, maskEnabled: !child.mask?.disabled,
          clipped: Boolean(child.clipping),
        }));
        if (!child.clipping) canClip = child.blendClippendElements !== false && child.blendClippedElements !== false;
      }
    }
  }
  visit(psd.children ?? [], null);
  if (!fallback && layers.length) return {
    ...createDocument(name, width, height, layers), groups, guides,
    importNotice: rasterized ? 'PSD открыт. Текст, фигуры и связанные объекты импортированы как растры.' : 'PSD/PSB открыт со слоями',
  };
  if (!psd.imageData) throw new Error('В файле нет доступного сведённого изображения для импорта.');
  const layer = createLayer('Сведённое изображение', pixelsToCanvas(psd.imageData));
  return {
    ...createDocument(name, width, height, [layer]), guides,
    importNotice: fallback ? 'Открыто сведённое изображение PSD/PSB: в стеке есть неподдерживаемые свойства.' : 'Открыто сведённое изображение PSD/PSB.',
  };
}

function rasterizeForPsd(layer) {
  const transformed = layer.rotation || layer.scale !== 1 || layer.scaleY !== null || layer.skew || layer.flipX || layer.flipY;
  if (!transformed) return { x: layer.x, y: layer.y, surface: layer.surface, mask: rasterMask(layer) };
  const bounds = layerBounds(layer);
  const x = Math.floor(bounds.left + 1e-8);
  const y = Math.floor(bounds.top + 1e-8);
  const width = Math.ceil(bounds.right - 1e-8) - x;
  const height = Math.ceil(bounds.bottom - 1e-8) - y;
  if (!validSize(width, height)) throw new Error('Растр трансформированного слоя слишком велик. Выберите сведённый PSD/PSB.');
  const matrix = layerMatrix({ ...layer, x: layer.x - x, y: layer.y - y });
  function draw(source) {
    const surface = canvas(width, height);
    const context = surface.getContext('2d');
    useMatrix(context, matrix);
    context.drawImage(source, 0, 0);
    return surface;
  }
  const mask = rasterMask(layer);
  return { x, y, surface: draw(layer.surface), mask: mask ? draw(mask) : null };
}

function exportMask(mask, x, y, enabled) {
  const { width, height } = mask;
  const imageData = mask.getContext('2d').getImageData(0, 0, width, height);
  const { data } = imageData;
  for (let i = 0; i < data.length; i += 4) {
    data[i] = data[i + 1] = data[i + 2] = data[i + 3];
    data[i + 3] = 255;
  }
  return { imageData, left: x, top: y, right: x + width, bottom: y + height, defaultColor: 0, disabled: !enabled };
}

export async function encodePhotoshop(state, flat, large) {
  if (!flat && state.layers.some(layer => layer.adjustment || Object.values(layer.style ?? {}).some(activeStyle) || activeFilters(layer.filters))) {
    throw new Error('В проекте есть корректирующие слои, стили или фильтры. Выберите сведённый PSD/PSB или сохраните .plan.');
  }
  const library = await psdCodec();
  const { width, height } = state;
  const output = canvas(width, height);
  composite(state, output);
  const psd = { width, height, canvas: output };
  if (state.guides?.length) {
    psd.imageResources = { gridAndGuidesInformation: { guides: state.guides.map(({ axis, position }) => ({
      direction: axis === 'x' ? 'vertical' : 'horizontal', location: position,
    })) } };
  }
  if (flat) {
    psd.children = [{ name: 'Сведённое изображение', canvas: output }];
  } else {
    psd.children = [];
    const groups = groupMap(state.groups);
    const folders = new Map();
    const occupied = new Set(state.layers.flatMap(layer => ancestors(groups, layer.groupId)));
    const childrenOf = id => id === null ? psd.children : folders.get(id).children;
    let pixels = 0;
    function countPixels(surface) {
      pixels += surface.width * surface.height;
      if (pixels > MAX_LAYER_PIXELS) throw new Error('Суммарный размер растров слишком велик. Выберите сведённый PSD/PSB.');
    }
    function folder(id) {
      if (folders.has(id)) return folders.get(id);
      const group = groups.get(id);
      const parent = group.parentId ?? null;
      if (parent !== null) folder(parent);
      const record = { name: group.name, hidden: !group.visible,
        blendMode: isolatedGroup(group) ? modes[group.blend] : 'pass through', opacity: group.opacity ?? 1, children: [] };
      if (group.mask) {
        const { surface, x, y, enabled } = group.mask;
        countPixels(surface);
        record.mask = exportMask(surface, x, y, enabled);
      }
      childrenOf(parent).push(record);
      folders.set(id, record);
      return record;
    }
    for (const [index, layer] of state.layers.entries()) {
      if (layer.groupId !== null) folder(layer.groupId);
      const { x, y, surface, mask } = rasterizeForPsd(layer);
      countPixels(surface);
      if (mask) countPixels(mask);
      const upper = state.layers[index + 1];
      childrenOf(layer.groupId).push({
        name: layer.name, left: x, top: y, right: x + surface.width, bottom: y + surface.height,
        canvas: surface, opacity: layer.opacity, hidden: !layer.visible, blendMode: modes[layer.blend],
        ...(layer.clipped ? { clipping: true } :
          (upper?.clipped && upper.groupId === layer.groupId ? { blendClippendElements: true } : {})),
        ...(layer.locked ? { protected: { position: true, composite: true } } : {}),
        ...(mask ? { mask: exportMask(mask, x, y, layer.vectorMask?.enabled || layer.maskEnabled) } : {}),
      });
    }
    for (const { id } of state.groups) if (!occupied.has(id)) folder(id);
  }
  return library.writePsdUint8Array(psd, { noBackground: true, psb: large });
}
