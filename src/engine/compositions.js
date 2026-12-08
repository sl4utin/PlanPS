import { BLENDS, MAX_LAYER_OFFSET } from './document.js';
import { hiddenGroups } from './groups.js';

export const MAX_COMPOSITIONS = 32;

const layerFields = [
  'visible', 'opacity', 'blend', 'x', 'y', 'rotation', 'scale', 'scaleY', 'skew', 'flipX', 'flipY',
];

const layerProperties = layer => Object.fromEntries(layerFields.map(key => [key, layer[key]]));
const sameLayerSettings = (layer, settings, rendering) => layerFields.every(key =>
  rendering && key === 'scaleY' ? (layer.scaleY ?? layer.scale) === (settings.scaleY ?? settings.scale) :
    layer[key] === settings[key]);
const validOffset = value => Number.isInteger(value) && Math.abs(value) <= MAX_LAYER_OFFSET;
const validScale = value => Number.isFinite(value) && value >= .1 && value <= 4;

export function captureComposition(state, id, name) {
  return {
    id, name,
    layers: state.layers.map(layer => ({ layerId: layer.id, ...layerProperties(layer) })),
    groups: state.groups.map(({ id, visible }) => ({ groupId: id, visible })),
  };
}

export function withHiddenLayers(compositions, layers) {
  const entries = layers.map(layer => ({ layerId: layer.id, ...layerProperties(layer), visible: false }));
  return compositions.map(composition => ({ ...composition, layers: [...composition.layers, ...entries] }));
}

function resolveComposition(state, composition, copies) {
  const savedLayers = new Map(composition.layers.map(item => [item.layerId, item]));
  const savedGroups = new Map(composition.groups.map(item => [item.groupId, item.visible]));
  const layers = state.layers.map(layer => {
    const settings = savedLayers.get(layer.id);
    if (!settings || sameLayerSettings(layer, settings, Boolean(copies))) return layer;
    const versions = copies?.layers.get(layer);
    const previous = versions?.find(version => sameLayerSettings(version, settings, true));
    if (previous) return previous;
    const updated = { ...layer, ...layerProperties(settings) };
    if (versions) versions.push(updated);
    else copies?.layers.set(layer, [updated]);
    return updated;
  });
  const groups = state.groups.map(group => {
    const visible = savedGroups.get(group.id) ?? group.visible;
    if (visible === group.visible) return group;
    const previous = copies?.groups.get(group);
    if (previous?.visible === visible) return previous;
    const updated = { ...group, visible };
    copies?.groups.set(group, updated);
    return updated;
  });
  const changedLayers = layers.some((layer, index) => layer !== state.layers[index]);
  const changedGroups = groups.some((group, index) => group !== state.groups[index]);
  if (!changedLayers && !changedGroups) return state;
  return { ...state, layers: changedLayers ? layers : state.layers, groups: changedGroups ? groups : state.groups };
}

export function applyComposition(state, composition) {
  return resolveComposition(state, composition);
}

export function createCompositionResolver(state) {
  const copies = { layers: new WeakMap(), groups: new WeakMap() };
  return composition => resolveComposition(state, composition, copies);
}

export function interpolateCompositions(state, from, to, amount) {
  const start = applyComposition(state, from);
  const end = applyComposition(state, to);
  return interpolateCompositionScenes(state, start, end, amount);
}

export function interpolateCompositionScenes(state, start, end, amount) {
  if (amount <= 0 || start === end) return start;
  if (amount >= 1) return end;
  const hiddenStart = hiddenGroups(start.groups);
  const hiddenEnd = hiddenGroups(end.groups);
  const groups = start.groups.map((group, index) =>
    group.visible || !end.groups[index].visible ? group : { ...group, visible: true });
  const between = (a, b) => a + (b - a) * amount;
  const layers = start.layers.map((layer, index) => {
    const target = end.layers[index];
    const visibleA = layer.visible && !hiddenStart.has(layer.groupId);
    const visibleB = target.visible && !hiddenEnd.has(target.groupId);
    if (target === layer && visibleA === layer.visible && visibleB === layer.visible) return layer;
    const nearest = amount < .5 ? layer : target;
    const rotationDelta = (target.rotation - layer.rotation + 540) % 360 - 180;
    return {
      ...nearest,
      visible: visibleA || visibleB,
      opacity: between(visibleA ? layer.opacity : 0, visibleB ? target.opacity : 0),
      x: between(layer.x, target.x), y: between(layer.y, target.y),
      rotation: layer.rotation + rotationDelta * amount, skew: between(layer.skew, target.skew),
      scale: between(layer.scale, target.scale),
      scaleY: layer.scaleY === null && target.scaleY === null ? null :
        between(layer.scaleY ?? layer.scale, target.scaleY ?? target.scale),
    };
  });
  return { ...state, layers, groups };
}

export function shiftCompositions(state, dx, dy) {
  const { compositions } = state;
  if ((!dx && !dy) || !compositions.length) return compositions;
  const live = new Set(state.layers.map(layer => layer.id));
  const shifted = compositions.map(composition => ({
    ...composition, layers: composition.layers.filter(item => live.has(item.layerId))
      .map(item => ({ ...item, x: item.x + dx, y: item.y + dy })),
  }));
  return shifted.some(composition => composition.layers.some(item => !validOffset(item.x) || !validOffset(item.y))) ? null : shifted;
}

export function writeCompositions(compositions, layers, groups) {
  const indices = new Map(layers.map((layer, index) => [layer.id, index]));
  const ids = new Set(groups.map(group => group.id));
  return compositions.map(composition => ({
    id: composition.id, name: composition.name,
    layers: composition.layers.filter(item => indices.has(item.layerId)).map(({ layerId, ...settings }) =>
      ({ index: indices.get(layerId), ...settings })),
    groups: composition.groups.filter(item => ids.has(item.groupId)),
  }));
}

export function readCompositions(compositions, layers, groups) {
  if (!Array.isArray(compositions) || compositions.length > MAX_COMPOSITIONS) return null;
  const groupIds = new Set(groups.map(group => group.id));
  const ids = new Set();
  const result = [];
  for (const composition of compositions) {
    if (!composition) return null;
    const { id, name, layers: entries, groups: groupEntries } = composition;
    if (typeof id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id) || ids.has(id) ||
        typeof name !== 'string' || !name.trim() || name.length > 100 ||
        !Array.isArray(entries) || entries.length > layers.length ||
        !Array.isArray(groupEntries) || groupEntries.length > groups.length) return null;
    const layerStates = new Map();
    for (const item of entries) {
      if (!item || !Number.isInteger(item.index) || !layers[item.index] || layerStates.has(item.index) ||
          !validOffset(item.x) || !validOffset(item.y) ||
          typeof item.visible !== 'boolean' || typeof item.flipX !== 'boolean' || typeof item.flipY !== 'boolean' ||
          !BLENDS.includes(item.blend) || !Number.isFinite(item.opacity) || item.opacity < 0 || item.opacity > 1 ||
          !Number.isInteger(item.rotation) || Math.abs(item.rotation) > 180 || !validScale(item.scale) ||
          (item.scaleY !== null && !validScale(item.scaleY)) || !Number.isInteger(item.skew) || Math.abs(item.skew) > 60) return null;
      layerStates.set(item.index, { layerId: layers[item.index].id, ...layerProperties(item) });
    }
    const groupStates = new Map();
    for (const item of groupEntries) {
      if (!item || !groupIds.has(item.groupId) || groupStates.has(item.groupId) || typeof item.visible !== 'boolean') return null;
      groupStates.set(item.groupId, { groupId: item.groupId, visible: item.visible });
    }
    ids.add(id);
    result.push({ id, name, layers: [...layerStates.values()], groups: [...groupStates.values()] });
  }
  return result;
}
