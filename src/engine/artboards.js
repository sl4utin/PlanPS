import { MAX_LAYER_OFFSET } from './document.js';
import { groupMap, isolatedGroup, withGroup } from './groups.js';
import { MAX_SIDE } from './raster.js';
import { validRegion } from './regions.js';

export const MAX_ARTBOARDS = 16;

export function validArtboards(artboards, groups) {
  if (!Array.isArray(artboards) || artboards.length > MAX_ARTBOARDS) return false;
  const byId = groupMap(groups);
  return artboards.every(board => {
    if (!board || ![board.x, board.y].every(offset =>
      Number.isInteger(offset) && Math.abs(offset) <= MAX_LAYER_OFFSET) ||
        !validRegion({ ...board, x: 0, y: 0 }, MAX_SIDE, MAX_SIDE)) return false;
    const group = byId.get(board.groupId);
    return group && group.parentId == null && isolatedGroup(group);
  }) && new Set(artboards.map(board => board.id)).size === artboards.length &&
    new Set(artboards.map(board => board.groupId)).size === artboards.length;
}

export function withArtboard(state, board) {
  const group = state.groups.find(item => item.id === board.groupId);
  if (!group || group.parentId != null) return null;
  const next = isolatedGroup(group) ? state : withGroup(state, group.id, { blend: 'source-over', opacity: 1 });
  const boards = state.artboards ?? [];
  const artboards = boards.some(entry => entry.id === board.id) ?
    boards.map(entry => entry.id === board.id ? board : entry) : [...boards, board];
  return validArtboards(artboards, next.groups) ? { ...next, artboards } : null;
}

export function moveArtboards(artboards, dx, dy) {
  return dx || dy ? artboards.map(board => ({ ...board, x: board.x + dx, y: board.y + dy })) : artboards;
}
