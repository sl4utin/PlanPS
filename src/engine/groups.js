export function groupMap(groups) {
  return new Map(groups.map(group => [group.id, group]));
}

export const PASS_THROUGH = 'pass-through';
export const isolatedGroup = group => Boolean(group.blend && group.blend !== PASS_THROUGH);

export function withGroup(state, id, changes) {
  return { ...state, groups: state.groups.map(group => group.id === id ? { ...group, ...changes } : group) };
}

export function shiftGroupMasks(groups, dx, dy) {
  if (!dx && !dy) return groups;
  return groups.map(group => group.mask ? {
    ...group, mask: { ...group.mask, x: group.mask.x + dx, y: group.mask.y + dy },
  } : group);
}

export function orderedGroupContents(groups, layers) {
  const root = [];
  const map = groupMap(groups);
  const nodes = new Map();
  for (const layer of layers) {
    let content = root;
    for (const id of ancestors(map, layer.groupId).reverse()) {
      const group = map.get(id);
      if (!group) continue;
      if (!nodes.has(id)) {
        const node = { group, content: [], bounds: null };
        nodes.set(id, node);
        content.push(node);
      }
      content = nodes.get(id).content;
    }
    content.push(layer);
  }
  return root;
}

export function ancestors(groups, id) {
  const path = [];
  while (id != null) {
    path.push(id);
    id = groups.get(id)?.parentId;
  }
  return path;
}

export function validGroupTree(groups, layers) {
  for (const group of groups.values()) {
    const seen = new Set();
    let current = group;
    while (current?.parentId != null) {
      if (seen.has(current.id)) return false;
      seen.add(current.id);
      current = groups.get(current.parentId);
      if (!current) return false;
    }
  }
  const previous = new Map();
  return layers.every(({ groupId }, index) => ancestors(groups, groupId).every(id => {
    const last = previous.get(id);
    previous.set(id, index);
    return last === undefined || last === index - 1;
  }));
}

function inGroup(groups, layer, id) {
  return ancestors(groups, layer.groupId).includes(id);
}

function appendToGroup(layers, groups, groupId, added) {
  for (const id of ancestors(groups, groupId)) {
    const last = layers.findLastIndex(layer => inGroup(groups, layer, id));
    if (last !== -1) {
      layers.splice(last + 1, 0, ...added);
      return;
    }
  }
  layers.push(...added);
}

export function placeInGroup(state, id, groupId) {
  const layer = state.layers.find(item => item.id === id);
  if (!layer || layer.groupId === groupId) return state;
  const groups = groupMap(state.groups);
  if (groupId !== null && !groups.has(groupId)) return state;
  const layers = state.layers.filter(item => item.id !== id);
  appendToGroup(layers, groups, groupId, [{ ...layer, groupId }]);
  return { ...state, layers };
}

export function updateGroupTree(state, id, name, parentId, settings = {}) {
  const old = groupMap(state.groups);
  const group = old.get(id);
  const blend = settings.blend ?? group?.blend ?? PASS_THROUGH;
  const opacity = blend === PASS_THROUGH ? 1 : settings.opacity ?? group?.opacity ?? 1;
  const mask = settings.mask === undefined ? group?.mask ?? null : settings.mask;
  const artboard = state.artboards?.some(board => board.groupId === id);
  if (!group || (group.name === name && (group.parentId ?? null) === parentId &&
        (group.blend ?? PASS_THROUGH) === blend && (group.opacity ?? 1) === opacity && (group.mask ?? null) === mask) ||
      ((mask || group.style || artboard) && blend === PASS_THROUGH) || (artboard && parentId !== null) ||
      (parentId !== null && !old.has(parentId)) || ancestors(old, parentId).includes(id)) return state;
  const groups = state.groups.map(item => item.id === id ? { ...item, name, parentId, blend, opacity, mask } : item);
  if ((group.parentId ?? null) === parentId) return { ...state, groups };
  const block = state.layers.filter(layer => inGroup(old, layer, id));
  const layers = state.layers.filter(layer => !inGroup(old, layer, id));
  appendToGroup(layers, groupMap(groups), parentId, block);
  return { ...state, groups, layers };
}

export function moveGroup(state, id, direction) {
  const { layers } = state;
  const groups = groupMap(state.groups);
  const parent = groups.get(id)?.parentId ?? null;
  const start = layers.findIndex(layer => inGroup(groups, layer, id));
  if (start < 0) return state;
  const end = layers.findLastIndex(layer => inGroup(groups, layer, id)) + 1;
  const adjacent = layers[direction < 0 ? start - 1 : end];
  if (!adjacent) return state;
  const path = ancestors(groups, adjacent.groupId);
  const parentIndex = parent === null ? path.length : path.indexOf(parent);
  if (parentIndex < 0) return state;
  const sibling = path[parentIndex - 1];
  const block = layers.slice(start, end);
  const rest = layers.filter(layer => !inGroup(groups, layer, id));
  const destination = sibling ? (direction < 0 ? rest.findIndex(layer => inGroup(groups, layer, sibling)) :
    rest.findLastIndex(layer => inGroup(groups, layer, sibling)) + 1) :
    rest.indexOf(adjacent) + (direction > 0 ? 1 : 0);
  rest.splice(destination, 0, ...block);
  return { ...state, layers: rest };
}

export function dissolveGroup(state, group) {
  const parentId = group.parentId ?? null;
  const groups = state.groups.filter(item => item.id !== group.id).map(item =>
    item.parentId === group.id ? { ...item, parentId } : item);
  const layers = state.layers.map(layer => layer.groupId === group.id ? { ...layer, groupId: parentId } : layer);
  const compositions = (state.compositions ?? []).map(composition => ({
    ...composition, groups: composition.groups.filter(item => item.groupId !== group.id),
  }));
  const artboards = (state.artboards ?? []).filter(board => board.groupId !== group.id);
  return { ...state, groups, layers, compositions, artboards };
}

export function hiddenGroups(groups) {
  const map = groupMap(groups);
  return new Set(groups.filter(group => ancestors(map, group.id).some(id => !map.get(id).visible)).map(group => group.id));
}
