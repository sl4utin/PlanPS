function smoothHeight(input, output, width, height, radius, horizontal) {
  const length = horizontal ? width : height;
  const count = horizontal ? height : width;
  const step = horizontal ? 1 : width;
  const stride = horizontal ? width : 1;
  const weight = (radius + 1) ** 2;

  for (let line = 0; line < count; line++) {
    const start = line * stride;
    const sample = index => index >= 0 && index < length ? input[start + index * step] : 0;
    let left = sample(0);
    let right = 0;
    let total = left * (radius + 1);
    for (let index = 1; index <= radius + 1; index++) {
      const value = sample(index);
      total += value * (radius + 1 - index);
      right += value;
    }
    // The difference between adjacent triangular sums is the difference of two box sums.
    for (let index = 0; index < length; index++) {
      output[start + index * step] = Math.round(total / weight);
      const next = sample(index + 1);
      total += right - left;
      left += next - sample(index - radius);
      right += sample(index + radius + 2) - next;
    }
  }
}

export function paintBevel({ data, width, height }, { size, depth, mode, angle, elevation, color, endColor }) {
  // The caller leaves a one-pixel transparent border for the central differences.
  const heights = new Uint16Array(width * height);
  const temporary = new Uint16Array(heights.length);
  for (let pixel = 0; pixel < heights.length; pixel++) heights[pixel] = data[pixel * 4 + 3] * 257;
  smoothHeight(heights, temporary, width, height, size, true);
  smoothHeight(temporary, heights, width, height, size, false);

  const direction = angle * Math.PI / 180;
  const altitude = elevation * Math.PI / 180;
  const lightX = Math.cos(direction) * Math.cos(altitude);
  const lightY = Math.sin(direction) * Math.cos(altitude);
  const lightZ = Math.sin(altitude);
  const rise = size * depth * 1.5 / (2 * 65535 * 100) * (mode === 'raised' ? 1 : -1);
  const highlight = Number.parseInt(color.slice(1), 16);
  const shadow = Number.parseInt(endColor.slice(1), 16);

  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const pixel = y * width + x;
      const index = pixel * 4;
      if (!data[index + 3]) continue;
      const nx = (heights[pixel - 1] - heights[pixel + 1]) * rise;
      const ny = (heights[pixel - width] - heights[pixel + width]) * rise;
      const diffuse = Math.max(0, (nx * lightX + ny * lightY + lightZ) / Math.sqrt(1 + nx * nx + ny * ny));
      const shade = diffuse - lightZ;
      const rgb = shade >= 0 ? highlight : shadow;
      data[index] = rgb >> 16;
      data[index + 1] = (rgb >> 8) & 255;
      data[index + 2] = rgb & 255;
      data[index + 3] = Math.abs(shade) * (shade >= 0 ? 2.2 : 1.1) * 255;
    }
  }
}
