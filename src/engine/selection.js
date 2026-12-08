export function matchesColor(data, index, sample, threshold) {
  return Math.abs(data[index] - sample[0]) <= threshold &&
    Math.abs(data[index + 1] - sample[1]) <= threshold &&
    Math.abs(data[index + 2] - sample[2]) <= threshold &&
    Math.abs(data[index + 3] - sample[3]) <= threshold;
}

export function colorCoverage({ data, width, height }, x, y, tolerance, contiguous) {
  const first = y * width + x;
  const sample = data.subarray(first * 4, first * 4 + 4);
  const threshold = tolerance * 255 / 100;
  const coverage = new Uint8Array(width * height);
  const matches = pixel => matchesColor(data, pixel * 4, sample, threshold);
  if (!contiguous) {
    for (let pixel = 0; pixel < coverage.length; pixel++) coverage[pixel] = Number(matches(pixel));
    return coverage;
  }
  return connectedCoverage(coverage, width, first, matches);
}

export function connectedCoverage(coverage, width, first, matches) {
  const queue = new Uint32Array(coverage.length);
  let last = 1;
  queue[0] = first;
  coverage[first] = 1;
  function visit(pixel) {
    if (coverage[pixel]) return;
    if (matches(pixel)) {
      coverage[pixel] = 1;
      queue[last++] = pixel;
    } else coverage[pixel] = 2;
  }
  for (let cursor = 0; cursor < last; cursor++) {
    const pixel = queue[cursor];
    const column = pixel % width;
    if (column) visit(pixel - 1);
    if (column + 1 < width) visit(pixel + 1);
    if (pixel >= width) visit(pixel - width);
    if (pixel + width < coverage.length) visit(pixel + width);
  }
  return coverage;
}

export function coverageBounds(data, width, height) {
  let left = width;
  let top = height;
  let right = 0;
  let bottom = 0;
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      if (!data[(row * width + column) * 4 + 3]) continue;
      left = Math.min(left, column);
      right = Math.max(right, column + 1);
      top = Math.min(top, row);
      bottom = row + 1;
    }
  }
  return right > left ? { left, top, right, bottom } : null;
}

export function selectionFromCoverage(x, y, width, height, includes) {
  let runs = new Uint16Array(256);
  let length = 0;
  let prior = new Map();
  let current = new Map();
  let left = width;
  let top = height;
  let right = 0;
  let bottom = 0;
  for (let row = 0; row < height; row++) {
    current.clear();
    let start = -1;
    for (let column = 0; column <= width; column++) {
      if (column < width && includes(row * width + column)) {
        if (start < 0) start = column;
      } else if (start >= 0) {
        const key = start * (width + 1) + column;
        let index = prior.get(key);
        if (index === undefined) {
          if (length === runs.length) {
            const expanded = new Uint16Array(runs.length * 2);
            expanded.set(runs);
            runs = expanded;
          }
          index = length;
          length += 4;
          runs[index] = start;
          runs[index + 1] = row;
          runs[index + 2] = column - start;
        }
        runs[index + 3]++;
        current.set(key, index);
        left = Math.min(left, start);
        top = Math.min(top, row);
        right = Math.max(right, column);
        bottom = row + 1;
        start = -1;
      }
    }
    [current, prior] = [prior, current];
  }
  return length ? { x: x + left, y: y + top, width: right - left, height: bottom - top,
    kind: 'combined', runX: x, runY: y, runs: runs.subarray(0, length) } : null;
}
