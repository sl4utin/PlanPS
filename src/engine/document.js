import { canvas, cloneCanvas, composite, MAX_LAYER_PIXELS, opaqueMask, validSize } from './raster.js';
import { boundsReference, layerBounds } from './geometry.js';
import { hiddenGroups } from './groups.js';
import { workingRaster } from './native-surfaces.js';

let lastLayerId = 0;
export const BLENDS = ['source-over', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'difference'];
export const MAX_LAYERS = 100;
export const MAX_SAVED_SELECTIONS = 32;
export const MAX_LAYER_OFFSET = 1000000;
const HISTORY_BUDGET = 96 * 1024 * 1024;

export function createLayer(name, surface, options = {}) {
  return {
    name, surface, x: 0, y: 0, opacity: 1, blend: 'source-over', visible: true, locked: false,
    mask: null, maskEnabled: true, vectorMask: null, clipped: false,
    rotation: 0, scale: 1, scaleY: null, skew: 0,
    text: null,
    figure: null,
    groupId: null, flipX: false, flipY: false,
    adjustment: null,
    embedded: null, style: null, filters: null, sourceProfile: null, sourceRaster: null, channelCorrections: [],
    ...options,
    id: String(++lastLayerId),
  };
}

export function createDocument(name, width, height, layers = [createLayer('Слой 1', canvas(width, height))]) {
  return { name, width, height, layers, groups: [], regions: [], selections: [], compositions: [], guides: [],
    contours: [], artboards: [], animation: null, linearRgb: false, activeId: layers.at(-1).id };
}

export function withLayer(state, id, changes) {
  return { ...state, layers: state.layers.map(layer => layer.id === id ? { ...layer, ...changes } : layer) };
}

function withOffsets(state, offsets) {
  if (!offsets.size) return state;
  return { ...state, layers: state.layers.map(layer =>
    offsets.has(layer.id) ? { ...layer, ...offsets.get(layer.id) } : layer) };
}

export function moveLayers(state, layers, dx, dy) {
  const clampDelta = (axis, amount) => Math.max(
    ...layers.map(layer => Math.min(0, -MAX_LAYER_OFFSET - layer[axis])),
    Math.min(Math.round(amount), ...layers.map(layer => Math.max(0, MAX_LAYER_OFFSET - layer[axis]))),
  );
  if (!layers.length) return state;
  const x = clampDelta('x', dx);
  const y = clampDelta('y', dy);
  if (!x && !y) return state;
  return withOffsets(state, new Map(layers.map(layer => [layer.id, { x: layer.x + x, y: layer.y + y }])));
}

export function alignLayers(state, layers, mode) {
  if (layers.length < 2) return state;
  const axis = ['left', 'right', 'center-x'].includes(mode) ? 'x' : 'y';
  const bounds = layers.map(layerBounds);
  const extent = {
    left: Math.min(...bounds.map(box => box.left)), right: Math.max(...bounds.map(box => box.right)),
    top: Math.min(...bounds.map(box => box.top)), bottom: Math.max(...bounds.map(box => box.bottom)),
  };
  const target = boundsReference(extent, mode);
  const offsets = new Map();
  layers.forEach((layer, index) => {
    const position = Math.max(-MAX_LAYER_OFFSET, Math.min(MAX_LAYER_OFFSET,
      Math.round(layer[axis] + target - boundsReference(bounds[index], mode))));
    if (position !== layer[axis]) offsets.set(layer.id, { [axis]: position });
  });
  return withOffsets(state, offsets);
}

export function distributeLayers(state, layers, axis) {
  if (layers.length < 3) return state;
  const [start, end] = axis === 'x' ? ['left', 'right'] : ['top', 'bottom'];
  const sorted = layers.map(layer => {
    const box = layerBounds(layer);
    return { layer, start: box[start], end: box[end] };
  }).sort((a, b) => (a.start + a.end) - (b.start + b.end));
  const length = sorted.reduce((sum, box) => sum + box.end - box.start, 0);
  const gap = (sorted.at(-1).end - sorted[0].start - length) / (sorted.length - 1);
  let next = sorted[0].end + gap;
  const offsets = new Map();
  for (const box of sorted.slice(1, -1)) {
    const position = Math.round(box.layer[axis] + next - box.start);
    if (Math.abs(position) > MAX_LAYER_OFFSET) return state;
    if (position !== box.layer[axis]) offsets.set(box.layer.id, { [axis]: position });
    next += box.end - box.start + gap;
  }
  return withOffsets(state, offsets);
}

export function mergePlan(state, selected, { copy = false } = {}) {
  const { layers, groups } = state;
  if (selected.length < 2) return { reason: 'Выберите два слоя или больше.' };
  const start = layers.indexOf(selected[0]);
  const groupId = selected[0].groupId;
  if (start === -1 || selected.some((layer, index) => layers[start + index] !== layer || layer.groupId !== groupId)) {
    return { reason: 'Для объединения выберите соседние слои одного уровня.' };
  }
  const next = layers[start + selected.length];
  if (selected[0].clipped || (next?.clipped && next.groupId === groupId)) {
    return { reason: 'Выберите основу и все слои её обтравочной маски.' };
  }
  if (hiddenGroups(groups).has(groupId) || selected.some(layer => layer.locked || !layer.visible)) {
    return { reason: 'Для объединения покажите и разблокируйте все выбранные слои.' };
  }
  if (selected.some(layer => layer.adjustment || layer.blend !== 'source-over')) {
    return { reason: 'Объединение доступно для слоёв с обычным наложением без цветокоррекции.' };
  }
  const bounds = selected.map(layer => layerBounds(layer, true));
  const x = Math.floor(Math.min(...bounds.map(box => box.left)) + 1e-8);
  const y = Math.floor(Math.min(...bounds.map(box => box.top)) + 1e-8);
  const width = Math.ceil(Math.max(...bounds.map(box => box.right)) - 1e-8) - x;
  const height = Math.ceil(Math.max(...bounds.map(box => box.bottom)) - 1e-8) - y;
  const removedPixels = selected.reduce((sum, layer) => sum + rasterPixels(layer), 0);
  const exceedsUndoBudget = !copy &&
    (!hasRasterBudget(state, width * height - removedPixels) || removedPixels * 4 > HISTORY_BUDGET);
  if (!validSize(width, height) || Math.abs(x) > MAX_LAYER_OFFSET || Math.abs(y) > MAX_LAYER_OFFSET ||
      exceedsUndoBudget) {
    return { reason: 'Размер результата или исходных слоёв превышает лимит объединения с отменой.' };
  }
  return { x, y, width, height, start, groupId };
}

export function mergeLayers(state, selected) {
  const plan = mergePlan(state, selected);
  if (plan.reason) return state;
  const { x, y, width, height } = plan;
  const surface = canvas(width, height);
  composite({ groups: [], layers: selected.map(layer => ({ ...layer, x: layer.x - x, y: layer.y - y })) }, surface);
  return applyMergedLayer(state, plan, selected.length, createLayer('Объединённый слой', surface));
}

export function applyMergedLayer(state, { x, y, start, groupId }, count, merged) {
  const layers = [...state.layers];
  layers.splice(start, count, { ...merged, x, y, groupId });
  return { ...state, layers, activeId: merged.id };
}

export function activeLayer(state) {
  return state.layers.find(layer => layer.id === state.activeId);
}

export function editableCopy(state, target = 'surface') {
  const layer = activeLayer(state);
  return { ...layer, [target]: cloneCanvas(layer[target]) };
}

export function rasterPixels(layer) {
  return layer.surface.width * layer.surface.height * (layer.mask ? 2 : 1);
}

export function hasRasterBudget(state, additionalPixels) {
  const selectionPixels = (state.selections ?? []).reduce((sum, { mask }) => sum + mask.width * mask.height, 0);
  const groupPixels = state.groups.reduce((sum, { mask }) => sum + (mask ? mask.surface.width * mask.surface.height : 0), 0);
  return state.layers.reduce((sum, layer) => sum + rasterPixels(layer), additionalPixels + selectionPixels + groupPixels) <= MAX_LAYER_PIXELS;
}

export function expandGroupMask(state, mask, area) {
  const x = Math.min(mask.x, area.x);
  const y = Math.min(mask.y, area.y);
  const width = Math.max(mask.x + mask.surface.width, area.x + area.width) - x;
  const height = Math.max(mask.y + mask.surface.height, area.y + area.height) - y;
  const extra = width * height - mask.surface.width * mask.surface.height;
  if (!extra) return mask;
  if (!validSize(width, height) || !hasRasterBudget(state, extra)) return null;
  const surface = canvas(width, height);
  surface.getContext('2d').drawImage(mask.surface, mask.x - x, mask.y - y);
  return { ...mask, x, y, surface };
}

export function resizedMask(layer, surface) {
  const { mask } = layer;
  if (!mask || (mask.width === surface.width && mask.height === surface.height)) return mask;
  const resized = opaqueMask(surface);
  const context = resized.getContext('2d');
  context.clearRect(0, 0, mask.width, mask.height);
  context.drawImage(mask, 0, 0);
  return resized;
}

export function replaceImageSource(state, id, surface, embedded, source = {}) {
  const target = state.layers.find(layer => layer.id === id);
  if (!target?.embedded || target.locked) throw new Error('Выберите разблокированный слой с изображением.');
  const linkId = target.embedded.linkId;
  const affected = linkId ? state.layers.filter(layer => layer.embedded?.linkId === linkId) : [target];
  if (affected.some(layer => layer.locked)) throw new Error('Разблокируйте все слои с этим источником.');
  const pixels = surface.width * surface.height;
  const extra = affected.reduce((total, layer) => total + pixels * (layer.mask ? 2 : 1) - rasterPixels(layer), 0);
  if (!hasRasterBudget(state, extra)) throw new Error('Новый источник превышает лимит размера слоёв.');
  const ids = new Set(affected.map(layer => layer.id));
  const { sourceProfile = null, sourceRaster = null } = source;
  return { ...state, layers: state.layers.map(layer => ids.has(layer.id) ?
    { ...layer, surface, embedded, sourceProfile, sourceRaster, channelCorrections: [],
      mask: resizedMask(layer, surface) } : layer) };
}

export function replaceNestedSource(state, id, previousProject, source) {
  const target = state.layers.find(layer => layer.id === id);
  if (typeof previousProject !== 'string' || target?.embedded?.project !== previousProject) {
    throw new Error('Источник слоя изменился. Откройте содержимое заново или сохраните эту вкладку отдельно.');
  }
  return replaceImageSource(state, id, source.surface, source.embedded);
}

export function canAddLayer(state, pixels) {
  return state.layers.length < MAX_LAYERS &&
    hasRasterBudget(state, pixels);
}

export function insertLayer(state, layer) {
  const layers = [...state.layers];
  const index = layers.findIndex(item => item.id === state.activeId);
  const inserted = { ...layer, groupId: layers[index]?.groupId ?? null };
  layers.splice(index + 1, 0, inserted);
  return { ...state, layers, activeId: layer.id };
}

function historyAssets(state) {
  return [
    ...state.layers.flatMap(layer => [
      layer.surface, layer.mask, layer.embedded?.project, layer.sourceProfile?.base64,
      layer.sourceRaster, workingRaster(layer),
    ].filter(Boolean)),
    ...state.groups.flatMap(({ mask }) => mask ? [mask.surface] : []),
    ...(state.selections ?? []).map(selection => selection.mask),
  ];
}

function retainAssets(state, retained) {
  let bytes = 0;
  for (const asset of historyAssets(state)) {
    if (retained.has(asset)) continue;
    retained.add(asset);
    bytes += assetByteSize(asset);
  }
  return bytes;
}

function assetByteSize(asset) {
  return typeof asset === 'string' ? asset.length * 2 : (asset.data?.byteLength ?? asset.width * asset.height * 4);
}

export function documentAssetSizes(state) {
  return new Map(historyAssets(state).map(asset => [asset, assetByteSize(asset)]));
}

export function canUndoChange(previous, next) {
  return retainAssets(previous, new Set(historyAssets(next))) <= HISTORY_BUDGET;
}

export class DocumentHistory {
  past = [];
  future = [];
  labels = ['Исходное состояние'];
  constructor(state) { this.state = state; }

  commit(next, previous = this.state, label = 'Изменение слоя') {
    if (next === previous) return;
    this.past.push(previous);
    this.future.length = 0;
    this.labels.splice(this.past.length, Infinity, label);
    this.state = next;
    this.trim();
  }

  trim() {
    const retained = new Set(historyAssets(this.state));
    let bytes = 0;
    for (let index = this.past.length - 1; index >= 0; index--) {
      bytes += retainAssets(this.past[index], retained);
      if (bytes > HISTORY_BUDGET || this.past.length - index > 40) {
        this.past.splice(0, index + 1);
        this.labels.splice(0, index + 1);
        break;
      }
    }
  }

  undo() {
    if (!this.past.length) return;
    this.future.push(this.state);
    this.state = this.past.pop();
  }

  redo() {
    if (!this.future.length) return;
    this.past.push(this.state);
    this.state = this.future.pop();
  }
}

