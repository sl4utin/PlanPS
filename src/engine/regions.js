export const MAX_REGIONS = 64;

export function validRegion(region, width, height) {
  return Boolean(region && typeof region.id === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(region.id) &&
    typeof region.name === 'string' && region.name.trim() && region.name.length <= 100 &&
    [region.x, region.y, region.width, region.height].every(Number.isInteger) &&
    region.x >= 0 && region.y >= 0 && region.width >= 1 && region.height >= 1 &&
    region.x + region.width <= width && region.y + region.height <= height);
}

export function shiftRegions(regions, dx, dy, width, height) {
  return regions.flatMap(region => {
    const x = Math.max(0, region.x + dx);
    const y = Math.max(0, region.y + dy);
    const right = Math.min(width, region.x + dx + region.width);
    const bottom = Math.min(height, region.y + dy + region.height);
    return right > x && bottom > y ? [{ ...region, x, y, width: right - x, height: bottom - y }] : [];
  });
}
