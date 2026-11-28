import { applyComposition, interpolateCompositions } from './compositions.js';
import { canvas, cloneCanvas, composite } from './raster.js';

export const MAX_FRAMES = 120;
export const DEFAULT_FRAME_DELAY = 500;
export const MIN_FRAME_DELAY = 20;
export const MAX_FRAME_DELAY = 60000;
export const MAX_TRANSITION_FRAMES = 24;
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
  const frames = animation.frames.filter(frame => frame.compositionId !== compositionId && frame.mix?.compositionId !== compositionId);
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
  if (!Number.isInteger(first) || !Number.isInteger(last) || first < 1 || last < first || last > frames.length) return null;
  return frames.slice(first - 1, last);
}

const transitionCurves = {
  linear: progress => progress,
  'ease-in': progress => progress ** 2,
  'ease-out': progress => 1 - (1 - progress) ** 2,
  smooth: progress => progress ** 2 * (3 - 2 * progress),
};

export function createFrameTransition(from, to, count, { easing = 'linear', keepDuration = false, kind = 'blend' } = {}) {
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

export function createFrameRenderer(state) {
  const variants = new Map(state.compositions.map(item => [item.id, item]));
  let output;
  let second;
  return (frame, target = output ??= canvas(state.width, state.height)) => {
    const start = variants.get(frame.compositionId);
    if (frame.mix?.kind === 'motion') {
      composite(interpolateCompositions(state, start, variants.get(frame.mix.compositionId), frame.mix.weight / mixScale), target);
      return target;
    }
    composite(applyComposition(state, start), target);
    if (!frame.mix) return target;
    second ??= canvas(state.width, state.height);
    composite(applyComposition(state, variants.get(frame.mix.compositionId)), second);
    const context = target.getContext('2d');
    const weight = frame.mix.weight / mixScale;
    context.save();
    // Add the weighted premultiplied colors and alpha of both frames.
    context.globalCompositeOperation = 'destination-in';
    context.globalAlpha = 1 - weight;
    context.fillStyle = '#fff';
    context.fillRect(0, 0, target.width, target.height);
    context.globalCompositeOperation = 'lighter';
    context.globalAlpha = weight;
    context.drawImage(second, 0, 0);
    context.restore();
    return target;
  };
}

export async function decodeRasterFrames(width, height, frames, source, invalid, background = null) {
  const stage = canvas(width, height);
  const context = stage.getContext('2d', { willReadFrequently: true });
  function clear(x, y, w, h) {
    context.clearRect(x, y, w, h);
    if (background) {
      context.fillStyle = background;
      context.fillRect(x, y, w, h);
    }
  }
  if (background) clear(0, 0, width, height);
  const output = [];
  for (const frame of frames) {
    const { x, y, width: w, height: h, dispose, blend, delay } = frame;
    let bitmap;
    try {
      bitmap = await createImageBitmap(source(frame));
      if (bitmap.width !== w || bitmap.height !== h) throw invalid();
      const previous = dispose === 2 ? context.getImageData(x, y, w, h) : null;
      if (!blend) context.clearRect(x, y, w, h);
      context.drawImage(bitmap, x, y);
      output.push({ surface: cloneCanvas(stage), delay });
      if (previous) context.putImageData(previous, x, y);
      else if (dispose === 1) clear(x, y, w, h);
    } catch {
      throw invalid();
    } finally {
      bitmap?.close();
    }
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

