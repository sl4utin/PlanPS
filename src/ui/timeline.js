import {
  animationFrameName, animationPlaybackTime, createFrameTransition, DEFAULT_FRAME_DELAY, frameAtTime, frameEndTimes,
  MAX_FRAME_DELAY, MAX_FRAMES, MIN_FRAME_DELAY, retimeFrameDelays, selectedFrameSequence, validFrameDelay,
} from '../engine/animation.js';
import { captureComposition, MAX_COMPOSITIONS } from '../engine/compositions.js';
import { DocumentHistory } from '../engine/document.js';
import { availableImageFrames, frameImageTypes, insertImageFrames } from '../engine/formats.js';
import { createFrameStrip } from './frames.js';

const frameRange = (first, last) => Array.from({ length: last - first + 1 }, (_, index) => first + index);

function formatTime(time) {
  const seconds = Math.floor(time / 1000);
  const withinMinute = String(seconds % 60).padStart(2, '0');
  const milliseconds = String(time % 1000).padStart(3, '0');
  return Math.floor(seconds / 60) + ':' + withinMinute + '.' + milliseconds;
}

export function createTimeline(dialog, {
  getState, paint, createRenderer, onRenderError, restore, save, exportSelection,
}) {
  const form = dialog.querySelector('form');
  const field = name => form.elements.namedItem(name);
  const button = name => form.querySelector('[data-timeline="' + name + '"]');
  const source = field('source');
  const delay = field('delay');
  const position = field('position');
  const clock = dialog.querySelector('#timeline-clock');
  const readout = dialog.querySelector('#timeline-time');
  const rewind = button('rewind');
  const previous = button('previous');
  const next = button('next');
  const finish = button('finish');
  const retime = dialog.querySelector('#timeline-retime');
  const retimeTotal = field('retime-total');
  const retimeMode = field('retime-mode');
  const loop = field('loop');
  const plays = field('plays');
  const transitionCount = field('transition-count');
  const transitionKind = field('transition-kind');
  const transitionEasing = field('transition-easing');
  const transitionTiming = field('transition-timing');
  const transitionNote = dialog.querySelector('#timeline-transition-note');
  const images = field('images');
  const inputs = dialog.querySelector('#timeline-inputs');
  const importNote = dialog.querySelector('#timeline-import-note');
  const selectionNote = dialog.querySelector('#timeline-selection');
  const submit = form.querySelector('button[type="submit"]');
  const undo = button('undo');
  const redo = button('redo');
  const exportSelected = button('export-selected');
  images.accept = frameImageTypes;
  let draft;
  let history;
  let editingField = null;
  let historicalLoop = true;
  let historicalPlays = 1;
  let pendingImport;
  let exportRequest;
  let frames = [];
  let ends = [];
  let total = 0;
  let selected = -1;
  let anchor = -1;
  let chosen = new Set();
  let names = new Map();
  let render;
  let timer = 0;
  let playing = false;
  let playhead = -1;
  let playbackTime = 0;

  const frameName = frame => animationFrameName(frame, names);
  const selectionEnd = () => Math.max(-1, ...chosen);
  const selectionOrder = () => [...chosen].sort((a, b) => a - b);
  const strip = createFrameStrip(dialog.querySelector('#timeline-frames'), {
    render: (frame, isCurrent) => render(frame, undefined, isCurrent),
    onRenderError,
    onSelect: selectFrame,
    onSelectAll: index => {
      stop();
      chosen = new Set(frameRange(0, frames.length - 1));
      selected = anchor = index;
      showFrame(index);
    },
    onDragStart: index => {
      stop();
      if (!chosen.has(index)) {
        chosen = new Set([index]);
        anchor = index;
      }
      selected = index;
      showFrame();
    },
    onMove: dropFrames,
  });

  function selectFrame(index, event) {
    stop();
    const command = event.ctrlKey || event.metaKey;
    if (event.shiftKey) {
      const range = frameRange(Math.min(anchor, index), Math.max(anchor, index));
      chosen = new Set(command ? [...chosen, ...range] : range);
      selected = index;
    } else if (command) {
      if (!chosen.has(index)) {
        chosen.add(index);
        selected = index;
      } else if (chosen.size > 1) {
        chosen.delete(index);
        if (selected === index) selected = [...chosen].at(-1);
      }
      anchor = selected;
    } else {
      chosen = new Set([index]);
      selected = anchor = index;
    }
    showFrame(index);
  }

  function showTransitionNote(message) {
    transitionNote.hidden = !message;
    transitionNote.textContent = message;
  }

  function showOperationNote(message) {
    importNote.hidden = !message;
    importNote.textContent = message;
  }

  function syncSources(preferred) {
    names = new Map(draft.compositions.map(item => [item.id, item.name]));
    source.replaceChildren(...draft.compositions.map(({ name, id }) => new Option(name, id)));
    if (preferred) source.value = preferred;
    render = createRenderer(draft);
    strip.clearPreviews();
  }

  function lockImport(loading) {
    inputs.disabled = loading;
    submit.disabled = loading;
    button('play').disabled = loading || !frames.length;
    syncExportAction();
    syncHistory();
  }

  function syncExportAction() {
    exportSelected.disabled = !exportSelection || !chosen.size || Boolean(pendingImport);
  }

  function snapshot() {
    return { ...draft, draft, frames: [...frames], selected, anchor, chosen: [...chosen],
      sourceId: source.value, loop: historicalLoop, plays: historicalPlays };
  }

  function beginChange() {
    stop();
    return snapshot();
  }

  function syncHistory() {
    undo.disabled = Boolean(pendingImport) || !history?.past.length;
    redo.disabled = Boolean(pendingImport) || !history?.future.length;
  }

  function recordChange(previous, field = null) {
    const next = snapshot();
    if (field && field === editingField) history.state = next;
    else history.commit(next, previous);
    editingField = field;
    syncHistory();
  }

  function historyStep(direction) {
    if (pendingImport || !history || !(direction === 'undo' ? history.past.length : history.future.length)) return;
    stop();
    editingField = null;
    history[direction]();
    const next = history.state;
    const changedSources = draft !== next.draft;
    draft = next.draft;
    frames = [...next.frames];
    historicalLoop = loop.checked = next.loop;
    historicalPlays = next.plays;
    plays.value = next.plays;
    syncLoop();
    if (changedSources) syncSources(next.sourceId);
    else source.value = next.sourceId;
    if (!exportRequest) showOperationNote('');
    renderList(next.selected, next.chosen);
    anchor = next.anchor;
    syncHistory();
  }

  function setTime(time, index) {
    position.value = time;
    const current = formatTime(time);
    const duration = formatTime(total);
    readout.textContent = current + ' / ' + duration;
    const frame = index < 0 ? '' : 'Кадр ' + (index + 1) + ' из ' + frames.length + ', ';
    position.setAttribute('aria-valuetext', frame + current + ' из ' + duration);
    rewind.disabled = time <= 0;
    previous.disabled = index <= 0;
    next.disabled = index < 0 || index >= frames.length - 1;
    finish.disabled = time >= total;
  }

  function updateTiming() {
    ends = frameEndTimes(frames);
    total = ends.at(-1) ?? 0;
    position.max = total;
    clock.hidden = !total;
  }

  function previewAt(time) {
    const index = frameAtTime(ends, time);
    setTime(time, index);
    if (index === playhead) return;
    playhead = index;
    strip.playhead(index);
    paint(frames[index], render, playing);
  }

  function restoreSelectedTime() {
    const showSelection = playhead >= 0;
    playhead = -1;
    strip.playhead(-1);
    playbackTime = ends[selected - 1] ?? 0;
    setTime(playbackTime, selected);
    return showSelection;
  }

  function syncRetime() {
    const count = chosen.size;
    retime.hidden = count < 2;
    retimeTotal.disabled = retime.hidden || !retime.open;
    retimeTotal.min = count * MIN_FRAME_DELAY;
    retimeTotal.max = count * MAX_FRAME_DELAY;
    retimeTotal.value = [...chosen].reduce((elapsed, index) => elapsed + frames[index].delay, 0);
  }

  function updateSourceActions() {
    const hasSource = names.has(source.value);
    button('add').disabled = !hasSource || frames.length >= MAX_FRAMES;
    button('replace').disabled = !hasSource || ![...chosen].some(index =>
      frames[index].compositionId !== source.value || frames[index].mix);
  }

  function canAppendReturn() {
    const count = chosen.size;
    return count >= 3 && selectionEnd() - Math.min(...chosen) + 1 === count &&
      frames.length + count - 2 <= MAX_FRAMES;
  }

  function canCapture() {
    return frames.length < MAX_FRAMES && draft.compositions.length < MAX_COMPOSITIONS;
  }

  function showFrame(focus = -1) {
    const index = selected;
    const frame = frames[index];
    strip.select(index, chosen, focus);
    const count = chosen.size;
    const mixed = frame && [...chosen].some(position => frames[position].delay !== frame.delay);
    delay.disabled = !frame;
    delay.required = Boolean(frame) && !mixed;
    delay.placeholder = mixed ? 'Разная длительность' : '';
    delay.value = mixed ? '' : frame?.delay ?? '';
    selectionNote.hidden = count < 2;
    selectionNote.textContent = count > 1 ? 'Выбрано ' + count + ' из ' + frames.length : '';
    syncRetime();
    syncExportAction();
    button('earlier').disabled = !frame || chosen.has(0);
    button('later').disabled = !frame || chosen.has(frames.length - 1);
    button('duplicate').disabled = !frame || frames.length + count > MAX_FRAMES;
    button('remove').disabled = !frame;
    button('reverse').disabled = count < 2;
    button('return').disabled = !canAppendReturn();
    button('return').title = button('return').disabled ?
      'Выберите непрерывный диапазон из трёх или более кадров. Предел ленты — ' + MAX_FRAMES + ' кадров.' :
      'Добавить обратный ход между крайними кадрами диапазона';
    button('capture').disabled = !canCapture();
    button('play').disabled = !frames.length;
    updateSourceActions();
    const slots = availableImageFrames(draft, frames.length);
    button('import').disabled = !slots;
    button('import').title = slots ? 'Вставить изображения после выделения' : 'Достигнут предел числа слоёв, вариантов или кадров';
    const next = frames[index + 1];
    button('transition').disabled = count !== 1 || !next || Boolean(frame.mix || next.mix) || frame.compositionId === next.compositionId;
    showTransitionNote(button('transition').disabled ? 'Выберите один кадр перед соседним кадром с другим вариантом монтажа.' : '');
    restoreSelectedTime();
    paint(frame ?? null, render);
  }

  function renderList(index, indices) {
    const focus = strip.setFrames(frames, frameName);
    selected = frames.length ? Math.max(0, Math.min(index, frames.length - 1)) : -1;
    anchor = selected;
    chosen = new Set(selected < 0 ? [] : indices ?? [selected]);
    updateTiming();
    showFrame(focus ? selected : -1);
    if (focus && selected < 0 && !button('import').disabled) button('import').focus();
  }

  function stop() {
    cancelAnimationFrame(timer);
    playing = false;
    strip.pause(false);
    button('play').textContent = 'Воспроизвести';
  }

  function seek(time) {
    if (!total) return;
    stop();
    playbackTime = time;
    previewAt(time);
  }

  function stepFrame(step) {
    const target = frameAtTime(ends, position.valueAsNumber) + step;
    if (target < 0 || target >= frames.length) return;
    seek(ends[target - 1] ?? 0);
  }

  function play() {
    if (playing) {
      stop();
      return;
    }
    if (!frames.length || !plays.reportValidity()) return;
    const offset = position.valueAsNumber < total ? playbackTime : 0;
    playbackTime = offset;
    const start = performance.now();
    const repetitions = loop.checked ? 0 : plays.valueAsNumber;
    playing = true;
    strip.pause(true);
    button('play').textContent = 'Пауза';
    previewAt(animationPlaybackTime(offset, total, repetitions));
    function tick(now) {
      if (!dialog.open) return;
      const elapsed = offset + Math.max(0, now - start);
      playbackTime = elapsed;
      const time = animationPlaybackTime(elapsed, total, repetitions);
      previewAt(time);
      if (time === total) {
        stop();
        return;
      }
      timer = requestAnimationFrame(tick);
    }
    timer = requestAnimationFrame(tick);
  }

  function dropFrames(index, target) {
    if (index < 0 || target < 0 || chosen.has(target) || pendingImport) return;
    const previous = beginChange();
    const moving = frames.filter((_, position) => chosen.has(position));
    const remaining = frames.filter((_, position) => !chosen.has(position));
    const at = remaining.indexOf(frames[target]) + Number(index < target);
    const active = at + moving.indexOf(frames[index]);
    remaining.splice(at, 0, ...moving);
    frames = remaining;
    renderList(active, frameRange(at, at + moving.length - 1));
    recordChange(previous);
  }

  function nudgeFrames(step) {
    if (!chosen.size || chosen.has(step < 0 ? 0 : frames.length - 1)) return;
    const previous = beginChange();
    const indices = selectionOrder();
    if (step > 0) indices.reverse();
    for (const index of indices) {
      const target = index + step;
      [frames[index], frames[target]] = [frames[target], frames[index]];
    }
    renderList(selected + step, indices.map(index => index + step));
    recordChange(previous);
  }

  button('add').addEventListener('click', () => {
    if (!names.has(source.value) || frames.length >= MAX_FRAMES) return;
    const previous = beginChange();
    const index = selectionEnd() + 1;
    frames.splice(index, 0, { compositionId: source.value, delay: DEFAULT_FRAME_DELAY });
    renderList(index);
    recordChange(previous);
  });
  button('capture').addEventListener('click', () => {
    if (!canCapture()) return;
    const previous = beginChange();
    const usedNames = new Set([...names.values()].map(name => name.toLowerCase()));
    let number = draft.compositions.length + 1;
    while (usedNames.has('снимок ' + number)) number++;
    const composition = captureComposition(draft, crypto.randomUUID(), 'Снимок ' + number);
    draft = { ...draft, compositions: [...draft.compositions, composition] };
    const index = selectionEnd() + 1;
    frames.splice(index, 0, { compositionId: composition.id, delay: DEFAULT_FRAME_DELAY });
    syncSources(composition.id);
    renderList(index);
    recordChange(previous);
  });
  source.addEventListener('change', updateSourceActions);
  button('replace').addEventListener('click', () => {
    if (button('replace').disabled) return;
    const previous = beginChange();
    for (const index of chosen) {
      const frame = frames[index];
      if (frame.compositionId === source.value && !frame.mix) continue;
      frames[index] = { compositionId: source.value, delay: frame.delay };
    }
    renderList(selected, chosen);
    recordChange(previous);
  });
  button('remove').addEventListener('click', () => {
    if (!chosen.size) return;
    const previous = beginChange();
    const index = Math.min(...chosen);
    frames = frames.filter((_, position) => !chosen.has(position));
    renderList(index);
    recordChange(previous);
  });
  button('duplicate').addEventListener('click', () => {
    if (!chosen.size || frames.length + chosen.size > MAX_FRAMES) return;
    const previous = beginChange();
    const index = selectionEnd() + 1;
    const copies = frames.filter((_, position) => chosen.has(position)).map(frame => ({ ...frame }));
    frames.splice(index, 0, ...copies);
    renderList(index, frameRange(index, index + copies.length - 1));
    recordChange(previous);
  });
  button('reverse').addEventListener('click', () => {
    if (chosen.size < 2) return;
    const previous = beginChange();
    const indices = selectionOrder();
    const active = frames[selected];
    const reversed = indices.map(index => frames[index]).reverse();
    for (const [offset, index] of indices.entries()) frames[index] = reversed[offset];
    renderList(frames.indexOf(active), indices);
    recordChange(previous);
  });
  button('return').addEventListener('click', () => {
    if (!canAppendReturn()) return;
    const previous = beginChange();
    const start = Math.min(...chosen);
    const end = selectionEnd();
    const copies = frames.slice(start + 1, end).reverse().map(frame => ({ ...frame }));
    frames.splice(end + 1, 0, ...copies);
    renderList(end + 1, frameRange(start, end + copies.length));
    recordChange(previous);
  });
  button('earlier').addEventListener('click', () => nudgeFrames(-1));
  button('later').addEventListener('click', () => nudgeFrames(1));
  button('play').addEventListener('click', play);
  exportSelected.addEventListener('click', () => {
    if (exportSelected.disabled || !delay.reportValidity() || !plays.reportValidity()) return;
    const sequence = selectedFrameSequence(frames, chosen);
    if (!sequence.frames.length) return;
    stop();
    const request = {};
    const report = (message, running) => {
      if (!dialog.open || exportRequest !== request) return;
      showOperationNote(message);
      if (!running) exportRequest = null;
    };
    if (!exportSelection(draftWithAnimation(sequence.frames), sequence.numbers, report)) return;
    exportRequest = request;
    showOperationNote('');
  });
  undo.addEventListener('click', () => historyStep('undo'));
  redo.addEventListener('click', () => historyStep('redo'));
  dialog.addEventListener('keydown', event => {
    if (event.altKey || event.isComposing || !(event.ctrlKey || event.metaKey) ||
        (event.code !== 'KeyZ' && event.code !== 'KeyY') ||
        event.target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
    event.preventDefault();
    historyStep(event.shiftKey || event.code === 'KeyY' ? 'redo' : 'undo');
  });
  rewind.addEventListener('click', () => seek(0));
  previous.addEventListener('click', () => stepFrame(-1));
  next.addEventListener('click', () => stepFrame(1));
  finish.addEventListener('click', () => seek(total));
  position.addEventListener('input', () => seek(position.valueAsNumber));
  position.addEventListener('keydown', event => {
    if (event.key !== 'PageUp' && event.key !== 'PageDown') return;
    event.preventDefault();
    stepFrame(event.key === 'PageUp' ? -1 : 1);
  });
  button('import').addEventListener('click', () => {
    stop();
    images.click();
  });
  images.addEventListener('change', async () => {
    const files = Array.from(images.files);
    images.value = '';
    if (!files.length || pendingImport || !dialog.open) return;
    const previous = beginChange();
    const request = {};
    pendingImport = request;
    exportRequest = null;
    const index = selectionEnd() + 1;
    lockImport(true);
    showOperationNote('Загружаю изображения…');
    try {
      const imported = await insertImageFrames(draft, files, frames.length);
      if (pendingImport !== request || !dialog.open) return;
      draft = imported.state;
      frames.splice(index, 0, ...imported.frames);
      syncSources(imported.frames[0].compositionId);
      renderList(index);
      showOperationNote('');
      recordChange(previous);
    } catch (error) {
      if (pendingImport === request && dialog.open) showOperationNote(error.message);
    } finally {
      if (pendingImport === request) {
        pendingImport = null;
        lockImport(false);
      }
    }
  });
  button('transition').addEventListener('click', () => {
    if (chosen.size !== 1) return;
    stop();
    const index = selected;
    if (!transitionCount.reportValidity()) return;
    const count = transitionCount.valueAsNumber;
    if (!Number.isInteger(count)) {
      showTransitionNote('Укажите число промежуточных кадров от 1 до 24.');
      return;
    }
    if (frames.length + count > MAX_FRAMES) {
      showTransitionNote('В анимации может быть до ' + MAX_FRAMES + ' кадров.');
      return;
    }
    const keepDuration = transitionTiming.value === 'preserve';
    const transition = createFrameTransition(frames[index], frames[index + 1], count, {
      easing: transitionEasing.value, keepDuration, kind: transitionKind.value,
    });
    if (!transition) {
      if (keepDuration) showTransitionNote('Для этого перехода исходному кадру нужно не менее ' + (count + 1) * MIN_FRAME_DELAY + ' мс.');
      return;
    }
    const previous = snapshot();
    frames.splice(index, 1, transition.start, ...transition.frames);
    renderList(index + 1);
    recordChange(previous);
  });
  function syncLoop() {
    plays.disabled = loop.checked;
    dialog.querySelector('#timeline-plays').hidden = loop.checked;
  }
  loop.addEventListener('change', () => {
    if (loop.checked === historicalLoop) return;
    const previous = beginChange();
    historicalLoop = loop.checked;
    playbackTime = position.valueAsNumber;
    syncLoop();
    recordChange(previous);
  });
  plays.addEventListener('input', () => {
    stop();
    playbackTime = position.valueAsNumber;
    if (plays.disabled || !plays.validity.valid || plays.valueAsNumber === historicalPlays) return;
    const previous = snapshot();
    historicalPlays = plays.valueAsNumber;
    recordChange(previous, plays);
  });

  function updateDelays(indices, values) {
    for (const [offset, index] of indices.entries()) {
      frames[index] = { ...frames[index], delay: values[offset] };
      strip.update(index, frames[index], frameName(frames[index]));
    }
    updateTiming();
  }

  retime.addEventListener('toggle', () => {
    retimeTotal.disabled = retime.hidden || !retime.open;
  });
  button('retime').addEventListener('click', () => {
    if (chosen.size < 2 || !retimeTotal.reportValidity()) return;
    const indices = selectionOrder();
    const proportional = retimeMode.value === 'proportional';
    const weights = indices.map(index => proportional ? frames[index].delay : MIN_FRAME_DELAY);
    const delays = retimeFrameDelays(weights, retimeTotal.valueAsNumber);
    if (!delays || delays.every((value, index) => value === frames[indices[index]].delay)) return;
    const previous = beginChange();
    updateDelays(indices, delays);
    showFrame();
    recordChange(previous);
  });
  delay.addEventListener('input', () => {
    if (!chosen.size) return;
    stop();
    const value = delay.valueAsNumber;
    if (!validFrameDelay(value) || [...chosen].every(index => frames[index].delay === value)) return;
    const previous = snapshot();
    delay.required = true;
    delay.placeholder = '';
    updateDelays([...chosen], Array(chosen.size).fill(value));
    syncRetime();
    if (restoreSelectedTime()) {
      strip.select(selected, chosen);
      paint(frames[selected], render);
    }
    recordChange(previous, delay);
  });
  for (const field of [delay, plays]) {
    field.addEventListener('blur', () => { if (editingField === field) editingField = null; });
  }
  function draftWithAnimation(frameList) {
    const count = plays.valueAsNumber;
    const hasTimeline = frameList.length || draft.animation || draft.compositions.length;
    const animation = hasTimeline ?
      { loop: loop.checked, ...(loop.checked || count === 1 ? {} : { plays: count }), frames: frameList } : null;
    return { ...draft, animation };
  }
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (pendingImport || !delay.reportValidity() || !plays.reportValidity()) return;
    const next = draftWithAnimation([...frames]);
    dialog.close();
    save(next);
  });
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    stop();
    pendingImport = null;
    exportRequest = null;
    draft = null;
    history = null;
    editingField = null;
    render = null;
    names.clear();
    frames = [];
    selected = anchor = -1;
    chosen.clear();
    playhead = -1;
    strip.playhead(-1);
    strip.setFrames(frames, frameName);
    strip.clearPreviews();
    restore();
  });

  return () => {
    stop();
    pendingImport = null;
    draft = getState();
    const { animation, compositions } = draft;
    syncSources();
    frames = animation ? [...animation.frames] : compositions.map(({ id }) => ({ compositionId: id, delay: DEFAULT_FRAME_DELAY }));
    historicalLoop = loop.checked = animation?.loop ?? true;
    historicalPlays = animation?.plays ?? 1;
    plays.value = historicalPlays;
    history = new DocumentHistory(snapshot());
    editingField = null;
    syncLoop();
    lockImport(false);
    showOperationNote('');
    dialog.showModal();
    renderList(0);
  };
}
