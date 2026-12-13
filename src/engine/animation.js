import { createCompositionResolver, interpolateCompositionScenes } from './compositions.js';
import { canvas, cloneCanvas, composite } from './raster.js';

export const MAX_FRAMES = 120;
export const DEFAULT_FRAME_DELAY = 500;
export const MIN_FRAME_DELAY = 20;
export const MAX_FRAME_DELAY = 60000;
export const MAX_TRANSITION_FRAMES = 24;
const decodedRepeatBudget = 16 * 1024 * 1024;
const mixScale = 1000;

export const validFrameDelay = delay =>
  Number.isInteger(delay) && delay >= MIN_FRAME_DELAY && delay <= MAX_FRAME_DELAY;

export const normalizeFrameDelay = delay => Math.min(MAX_FRAME_DELAY, Math.max(MIN_FRAME_DELAY, Math.round(delay)));

export const animationPlayCount = animation => animation.loop ? 0 : animation.plays ?? 1;

export function readAnimation(animation, compositions, { allowEmpty = false, allowMotion = false } = {}) {
  if (typeof animation?.loop !== 'boolean' || !Array.isArray(animation.frames) ||
      (!allowEmpty && !animation.frames.length) || animation.frames.length > MAX_FRAMES) return null;
  const ids = new Set(compositions.map(item => item.id));
  if (animation.frames.some(frame => {
    if (!frame || !ids.has(frame.compositionId) || !validFrameDelay(frame.delay)) return true;
    const mix = frame.mix;
    return mix !== undefined && (!mix || !ids.has(mix.compositionId) || !Number.isInteger(mix.weight) ||
      mix.weight < 1 || mix.weight >= mixScale || (mix.kind !== undefined && (!allowMotion || mix.kind !== 'motion')));
  })) return null;
  const plays = animation.plays ?? 1;
  if (!Number.isInteger(plays) || plays < 1 || plays > 0xffffffff) return null;
  return { loop: animation.loop, ...(animation.loop || plays === 1 ? {} : { plays }),
    frames: animation.frames.map(({ compositionId, delay, mix }) => ({
      compositionId, delay, ...(mix ? { mix: {
        compositionId: mix.compositionId, weight: mix.weight, ...(mix.kind ? { kind: mix.kind } : {}),
      } } : {}),
    })) };
}

export function removeAnimationSource(animation, compositionId) {
  if (!animation) return null;
  const frames = animation.frames.filter(frame =>
    frame.compositionId !== compositionId && frame.mix?.compositionId !== compositionId);
  if (frames.length === animation.frames.length) return animation;
  return { ...animation, frames };
}

export function frameEndTimes(frames) {
  let time = 0;
  return frames.map(frame => time += frame.delay);
}

export function frameAtTime(ends, time) {
  const index = ends.findIndex(end => time < end);
  return index < 0 ? ends.length - 1 : index;
}

export function animationPlaybackTime(elapsed, duration, plays) {
  if (!duration || (plays > 0 && elapsed >= duration * plays)) return duration;
  return Math.floor(elapsed % duration);
}

export function retimeFrameDelays(delays, total) {
  const count = delays.length;
  if (!count || !delays.every(validFrameDelay) || !Number.isInteger(total) ||
      total < count * MIN_FRAME_DELAY || total > count * MAX_FRAME_DELAY) return null;
  const limit = value => Math.min(MAX_FRAME_DELAY, Math.max(MIN_FRAME_DELAY, value));
  let low = 0;
  let high = MAX_FRAME_DELAY / Math.min(...delays);
  // Find a shared scale while allowing frames to reach their individual limits.
  for (let attempt = 0; attempt < 48; attempt++) {
    const scale = (low + high) / 2;
    const duration = delays.reduce((sum, delay) => sum + limit(delay * scale), 0);
    if (duration > total) high = scale;
    else low = scale;
  }
  const timed = delays.map(delay => limit(delay * low));
  const rounded = timed.map(Math.floor);
  const remainder = total - rounded.reduce((sum, delay) => sum + delay, 0);
  const fractions = timed.map((delay, index) => ({ index, fraction: delay - rounded[index] }))
    .filter(({ index }) => rounded[index] < MAX_FRAME_DELAY)
    .sort((a, b) => b.fraction - a.fraction);
  for (const { index } of fractions.slice(0, remainder)) rounded[index]++;
  return rounded;
}

export function frameInterval(frames, first, last) {
  if (!Number.isInteger(first) || !Number.isInteger(last) || first < 1 || last < first ||
      last > frames.length) return null;
  return frames.slice(first - 1, last);
}

export function selectedFrameSequence(frames, indices) {
  const chosen = new Set(indices);
  const selected = [];
  const numbers = [];
  for (const [index, frame] of frames.entries()) {
    if (!chosen.has(index)) continue;
    selected.push(frame);
    numbers.push(index + 1);
  }
  return { frames: selected, numbers };
}

export function formatFrameNumbers(numbers) {
  const ranges = [];
  for (let first = 0; first < numbers.length;) {
    let last = first;
    while (numbers[last + 1] === numbers[last] + 1) last++;
    ranges.push(first === last ? String(numbers[first]) : `${numbers[first]}–${numbers[last]}`);
    first = last + 1;
  }
  return ranges.join(', ');
}

const transitionCurves = {
  linear: progress => progress,
  'ease-in': progress => progress ** 2,
  'ease-out': progress => 1 - (1 - progress) ** 2,
  smooth: progress => progress ** 2 * (3 - 2 * progress),
};

export function createFrameTransition(from, to, count,
  { easing = 'linear', keepDuration = false, kind = 'blend' } = {}) {
  if (!from || !to || from.mix || to.mix || from.compositionId === to.compositionId ||
      !Number.isInteger(count) || count < 1 || count > MAX_TRANSITION_FRAMES ||
      !Object.hasOwn(transitionCurves, easing) || (kind !== 'blend' && kind !== 'motion')) return null;
  const ease = transitionCurves[easing];
  const delay = Math.max(MIN_FRAME_DELAY, Math.round(from.delay / (count + 1)));
  const times = keepDuration ? retimeFrameDelays(Array(count + 1).fill(DEFAULT_FRAME_DELAY), from.delay) : null;
  if (keepDuration && !times) return null;
  const frames = Array.from({ length: count }, (_, index) => ({
    compositionId: from.compositionId, delay: times?.[index + 1] ?? delay,
    mix: {
      compositionId: to.compositionId, weight: Math.round(ease((index + 1) / (count + 1)) * mixScale),
      ...(kind === 'motion' ? { kind } : {}),
    },
  }));
  return { start: times ? { ...from, delay: times[0] } : from, frames };
}

export function animationFrameName(frame, names) {
  const name = names.get(frame.compositionId);
  if (!frame.mix) return name;
  const position = Math.round(frame.mix.weight / 10) + '%';
  const type = frame.mix.kind === 'motion' ? 'движение ' : '';
  return name + ' → ' + names.get(frame.mix.compositionId) + ' · ' + type + position;
}

const sameEntries = (first, second) => first === second ||
  (first.length === second.length && first.every((entry, index) => entry === second[index]));

export function createFrameScenes(state) {
  const variants = new Map(state.compositions.map(item => [item.id, item]));
  const apply = createCompositionResolver(state);
  const compositions = new Map();
  const motions = [];
  const frames = new WeakMap();
  function scene(id) {
    const cached = compositions.get(id);
    if (cached) return cached;
    let resolved = apply(variants.get(id));
    for (const known of compositions.values()) {
      if (!sameEntries(resolved.layers, known.layers) || !sameEntries(resolved.groups, known.groups)) continue;
      resolved = known;
      break;
    }
    compositions.set(id, resolved);
    return resolved;
  }
  function motionScene(from, to, weight) {
    const cached = motions.find(motion => motion.from === from && motion.to === to && motion.weight === weight);
    if (cached) return cached.scene;
    const scene = interpolateCompositionScenes(state, from, to, weight);
    if (motions.length === MAX_FRAMES) motions.shift();
    motions.push({ from, to, weight, scene });
    return scene;
  }
  return frame => {
    const cached = frames.get(frame);
    if (cached) return cached;
    const { compositionId, mix } = frame;
    const weight = mix ? mix.weight / mixScale : 0;
    const first = scene(compositionId);
    const second = mix ? scene(mix.compositionId) : null;
    const resolved = mix?.kind === 'motion' ?
      { first: motionScene(first, second, weight) } : { first, second, weight };
    frames.set(frame, resolved);
    return resolved;
  };
}

export function createFrameRenderer(state, render = composite) {
  const resolve = createFrameScenes(state);
  let output;
  let blendSurface;
  return (frame, target = output ??= canvas(state.width, state.height)) => {
    const { first, second, weight } = resolve(frame);
    render(first, target);
    if (!second || second === first) return target;
    blendSurface ??= canvas(state.width, state.height);
    render(second, blendSurface);
    const context = target.getContext('2d');
    context.save();
    // Add the weighted premultiplied colors and alpha of both frames.
    context.globalCompositeOperation = 'destination-in';
    context.globalAlpha = 1 - weight;
    context.fillStyle = '#fff';
    context.fillRect(0, 0, target.width, target.height);
    context.globalCompositeOperation = 'lighter';
    context.globalAlpha = weight;
    context.drawImage(blendSurface, 0, 0);
    context.restore();
    return target;
  };
}

function sampledPartsKey(parts) {
  const size = parts.reduce((total, bytes) => total + bytes.length, 0);
  if (!size) return '0';
  const samples = [];
  let part = 0;
  let start = 0;
  for (let probe = 0; probe <= 8; probe++) {
    const offset = Math.floor((size - 1) * probe / 8);
    while (offset >= start + parts[part].length) start += parts[part++].length;
    samples.push(parts[part][offset - start]);
  }
  return `${size}:${samples.join(':')}`;
}

function sameImageParts(left, right) {
  let part = 0;
  let rightOffset = 0;
  // The key includes the total length, while part boundaries can differ.
  for (const data of left) {
    for (let leftOffset = 0; leftOffset < data.length;) {
      while (right[part]?.length === rightOffset) {
        part++;
        rightOffset = 0;
      }
      const other = right[part];
      if (!other) return false;
      const length = Math.min(data.length - leftOffset, other.length - rightOffset);
      for (let byte = 0; byte < length; byte++) {
        if (data[leftOffset + byte] !== other[rightOffset + byte]) return false;
      }
      leftOffset += length;
      rightOffset += length;
    }
  }
  return true;
}

export function sharedImageKeys(frames, describe) {
  const candidates = new Map();
  for (const [index, frame] of frames.entries()) {
    if (frame.width * frame.height * 4 > decodedRepeatBudget) continue;
    const { parts, key = sampledPartsKey(parts), variant = '' } = describe(frame);
    const signature = `${frame.width}:${frame.height}:${variant}:${key}`;
    let groups = candidates.get(signature);
    if (!groups) {
      groups = [];
      candidates.set(signature, groups);
    }
    // Samples narrow the search and exact bytes establish identity.
    const repeat = groups.find(group => sameImageParts(group.parts, parts));
    if (repeat) repeat.indices.push(index);
    else groups.push({ parts, indices: [index] });
  }
  return reserveSharedImages(frames, [...candidates.values()].flatMap(groups => groups.map(group => group.indices)));
}

export function sharedBlobKeys(frames, source) {
  const groups = new Map();
  for (const [index, frame] of frames.entries()) {
    const blob = source(frame);
    const indices = groups.get(blob);
    if (indices) indices.push(index);
    else groups.set(blob, [index]);
  }
  return reserveSharedImages(frames, groups.values());
}

function reserveSharedImages(frames, groups) {
  const shared = new Map();
  const reserved = new Uint32Array(frames.length);
  for (const indices of groups) {
    if (indices.length < 2) continue;
    const start = indices[0], end = indices.at(-1);
    const { width, height } = frames[start];
    const bytes = width * height * 4;
    const interval = reserved.subarray(start, end + 1);
    if (interval.some(used => used + bytes > decodedRepeatBudget)) continue;
    for (let index = 0; index < interval.length; index++) interval[index] += bytes;
    const source = { lastFrame: frames[end] };
    for (const index of indices) shared.set(frames[index], source);
  }
  return shared;
}

export function animationFilePart(file, bytes) {
  return file instanceof Blob ? file.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) : bytes;
}

export async function drawFrameBitmaps(frames, source, draw, sharedImages) {
  const retained = new Map();
  try {
    for (const frame of frames) {
      const key = sharedImages?.get(frame);
      let bitmap = retained.get(key);
      try {
        bitmap ??= await createImageBitmap(source(frame));
        if (key) retained.set(key, bitmap);
        draw(frame, bitmap);
      } finally {
        if (key?.lastFrame === frame) retained.delete(key);
        if (!retained.has(key)) bitmap?.close();
      }
    }
  } finally {
    for (const bitmap of retained.values()) bitmap.close();
  }
}

export async function decodeRasterFrames(width, height, frames, source, invalid, background = null, sharedImages) {
  let stage;
  let context;
  let afterFrame = null;
  const output = [];

  function clear(x, y, w, h) {
    context.clearRect(x, y, w, h);
    if (background) {
      context.fillStyle = background;
      context.fillRect(x, y, w, h);
    }
  }

  function prepareStage() {
    if (!stage) {
      stage = canvas(width, height);
      context = stage.getContext('2d', { willReadFrequently: true });
    }
    if (afterFrame === stage) return;
    if (afterFrame) {
      context.clearRect(0, 0, width, height);
      context.drawImage(afterFrame, 0, 0);
    } else {
      clear(0, 0, width, height);
    }
  }

  try {
    await drawFrameBitmaps(frames, source, ({ x, y, width: w, height: h, dispose, blend, delay }, bitmap) => {
      if (bitmap.width !== w || bitmap.height !== h) throw invalid();
      const full = x === 0 && y === 0 && w === width && h === height;
      if (full && (!blend || (!afterFrame && !background))) {
        const surface = canvas(width, height);
        surface.getContext('2d', { willReadFrequently: true }).drawImage(bitmap, 0, 0);
        output.push({ surface, delay });
        // Keep the output read-only until decoding ends. Composed frames copy it only when needed.
        if (dispose !== 2) afterFrame = dispose === 1 ? null : surface;
        return;
      }

      prepareStage();
      const previous = dispose === 2 ? context.getImageData(x, y, w, h) : null;
      if (!blend) context.clearRect(x, y, w, h);
      context.drawImage(bitmap, x, y);
      output.push({ surface: cloneCanvas(stage), delay });
      if (previous) context.putImageData(previous, x, y);
      else if (dispose === 1 && !full) clear(x, y, w, h);
      afterFrame = dispose === 1 && full ? null : stage;
    }, sharedImages);
  } catch {
    throw invalid();
  }
  return output;
}

export const MAX_FRAME_GAP = 128;

export function frameSheetLayout(width, height, count, columns, gap) {
  if (!Number.isInteger(count) || count < 1 || !Number.isInteger(columns) || columns < 1 || columns > count ||
      !Number.isInteger(gap) || gap < 0 || gap > MAX_FRAME_GAP) return null;
  const rows = Math.ceil(count / columns);
  return {
    width: columns * width + (columns - 1) * gap,
    height: rows * height + (rows - 1) * gap,
    cells: Array.from({ length: count }, (_, index) => ({
      x: (index % columns) * (width + gap), y: Math.floor(index / columns) * (height + gap), width, height,
    })),
  };
}

export function suggestFrameColumns(width, height, count) {
  let score = Infinity;
  let result = 1;
  for (let columns = 1; columns <= count; columns++) {
    const side = Math.max(columns * width, Math.ceil(count / columns) * height);
    if (side < score) {
      score = side;
      result = columns;
    }
  }
  return result;
}

