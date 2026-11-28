function sweep(input, output, width, height, radius, direction, grows, queue) {
  const advance = [1, width, width + 1, width - 1][direction];
  const ordered = grows ? (value, previous) => value >= previous : (value, previous) => value <= previous;

  function line(start, length) {
    let head = 0;
    let tail = 0;
    let right = 0;
    for (let position = 0; position < length; position++) {
      const end = Math.min(length, position + radius + 1);
      while (head < tail && queue[head] < position - radius) head++;
      while (right < end) {
        const value = input[start + right * advance];
        while (head < tail && ordered(value, input[start + queue[tail - 1] * advance])) tail--;
        queue[tail++] = right++;
      }
      output[start + position * advance] = !grows && (position < radius || position + radius >= length) ?
        0 : input[start + queue[head] * advance];
    }
  }

  if (direction === 0) {
    for (let y = 0; y < height; y++) line(y * width, width);
  } else if (direction === 1) {
    for (let x = 0; x < width; x++) line(x, height);
  } else {
    const downRight = direction === 2;
    for (let x = 0; x < width; x++) line(x, Math.min(height, downRight ? width - x : x + 1));
    const edge = downRight ? 0 : width - 1;
    for (let y = 1; y < height; y++) line(y * width + edge, Math.min(height - y, width));
  }
}

function smallDisk(alpha, output, width, height, radius, grows) {
  const extreme = grows ? Math.max : Math.min;
  const offsets = [];
  for (let y = -radius; y <= radius; y++) {
    for (let x = -radius; x <= radius; x++) {
      if ((x || y) && x * x + y * y <= radius * radius) offsets.push(x, y);
    }
  }
  const limit = grows ? 255 : 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = y * width + x;
      let value = alpha[index];
      for (let offset = 0; offset < offsets.length && value !== limit; offset += 2) {
        const sx = x + offsets[offset];
        const sy = y + offsets[offset + 1];
        const sample = sx >= 0 && sx < width && sy >= 0 && sy < height ? alpha[sy * width + sx] : 0;
        value = extreme(value, sample);
      }
      output[index] = value;
    }
  }
}

export function changeCoverage(alpha, width, height, radius, grows) {
  if (!radius) return alpha;
  const first = new Uint8Array(alpha.length);
  if (radius <= 2) {
    smallDisk(alpha, first, width, height, radius, grows);
    return first;
  }
  // Four directional windows give a rounded, eight-sided footprint in linear time.
  const diagonal = Math.round(radius * (1 - Math.SQRT1_2));
  const axis = radius - 2 * diagonal;
  const second = new Uint8Array(alpha.length);
  const queue = new Int32Array(Math.max(width, height));
  sweep(alpha, first, width, height, axis, 0, grows, queue);
  sweep(first, second, width, height, axis, 1, grows, queue);
  sweep(second, first, width, height, diagonal, 2, grows, queue);
  sweep(first, second, width, height, diagonal, 3, grows, queue);
  return second;
}

export function paintStroke({ data, width, height }, radius, outside, color) {
  const alpha = new Uint8Array(width * height);
  for (let pixel = 0; pixel < alpha.length; pixel++) alpha[pixel] = data[pixel * 4 + 3];
  const whole = Math.floor(radius);
  const fraction = radius - whole;
  const near = changeCoverage(alpha, width, height, whole, outside);
  const far = fraction ? changeCoverage(alpha, width, height, whole + 1, outside) : near;
  const rgb = Number.parseInt(color.slice(1), 16);
  for (let pixel = 0; pixel < alpha.length; pixel++) {
    const index = pixel * 4;
    const base = alpha[pixel];
    const edge = near[pixel] + (far[pixel] - near[pixel]) * fraction;
    // Source-over and source-atop multiply the stroke by the uncovered or covered fraction.
    const coverage = outside ? (base < 255 ? (edge - base) / (255 - base) : 0) :
      (base > 0 ? (base - edge) / base : 0);
    data[index] = rgb >> 16;
    data[index + 1] = (rgb >> 8) & 255;
    data[index + 2] = rgb & 255;
    data[index + 3] = 255 * coverage;
  }
}
