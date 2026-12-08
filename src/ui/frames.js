const previewWidth = 192;
const previewHeight = 120;
const previewLimit = 32;
const frameSteps = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 };

function previewKey({ compositionId, mix }) {
  return JSON.stringify(mix ? [compositionId, mix.compositionId, mix.weight, mix.kind ?? 'blend'] : [compositionId]);
}

function createCard() {
  const card = document.createElement('button');
  card.type = 'button';
  card.className = 'frame-card';
  card.draggable = true;
  card.tabIndex = -1;
  card.setAttribute('role', 'option');
  card.setAttribute('aria-selected', 'false');
  const preview = document.createElement('canvas');
  preview.width = previewWidth;
  preview.height = previewHeight;
  preview.setAttribute('aria-hidden', 'true');
  const caption = document.createElement('span');
  caption.className = 'frame-caption';
  const time = document.createElement('span');
  time.className = 'frame-time';
  card.append(preview, caption, time);
  return { card, preview, caption, time, ready: false };
}

function updateCard(entry, frame, index, name) {
  entry.frame = frame;
  entry.card.dataset.index = index;
  entry.card.title = name;
  entry.caption.textContent = name;
  entry.time.textContent = (index + 1) + ' · ' + frame.delay + ' мс';
}

export function createFrameStrip(strip, { render, onRenderError, onSelect, onSelectAll, onDragStart, onMove }) {
  let entries = [];
  let dragged = -1;
  let destination = -1;
  let playing = -1;
  let paused = false;
  let drawing = false;
  let revision = 0;
  let timer = 0;
  const pending = new Map();
  const previews = new Map();
  const indexOf = target => Number(target.closest('.frame-card')?.dataset.index ?? -1);

  function schedule() {
    if (!drawing && !timer && !paused && pending.size) timer = requestAnimationFrame(draw);
  }

  function cancelDraw() {
    revision++;
    cancelAnimationFrame(timer);
    timer = 0;
  }

  async function draw() {
    timer = 0;
    if (paused || !pending.size) return;
    const [entry, request] = pending.entries().next().value;
    const currentRevision = revision;
    const isCurrent = () => currentRevision === revision && !paused && pending.get(entry) === request;
    const key = previewKey(entry.frame);
    const cached = previews.get(key);
    drawing = true;
    try {
      const image = cached ?? await render(entry.frame, isCurrent);
      if (!isCurrent()) return;
      if (!image) {
        pending.delete(entry);
        return;
      }
      const context = entry.preview.getContext('2d');
      if (cached) {
        context.drawImage(cached, 0, 0);
      } else {
        const scale = Math.min(previewWidth / image.width, previewHeight / image.height);
        const width = Math.max(1, Math.round(image.width * scale));
        const height = Math.max(1, Math.round(image.height * scale));
        context.imageSmoothingQuality = 'high';
        context.drawImage(image, (previewWidth - width) / 2, (previewHeight - height) / 2, width, height);
      }
      previews.delete(key);
      previews.set(key, cached ?? entry.preview);
      if (previews.size > previewLimit) previews.delete(previews.keys().next().value);
      entry.ready = true;
      observer.unobserve(entry.card);
      pending.delete(entry);
    } catch (error) {
      if (isCurrent()) {
        pending.delete(entry);
        onRenderError(error);
      }
    } finally {
      drawing = false;
      schedule();
    }
  }

  const observer = new IntersectionObserver(changes => {
    for (const { target, isIntersecting } of changes) {
      const entry = entries[indexOf(target)];
      if (!entry || entry.card !== target || entry.ready) continue;
      if (isIntersecting) {
        if (!pending.has(entry)) pending.set(entry, {});
      } else {
        pending.delete(entry);
      }
    }
    schedule();
  }, { root: strip });

  function markDestination(index) {
    if (index === destination) return;
    entries[destination]?.card.classList.remove('frame-drop-target');
    destination = index;
    entries[destination]?.card.classList.add('frame-drop-target');
  }

  function endDrag() {
    dragged = -1;
    markDestination(-1);
  }

  function reveal(index) {
    const left = strip.getBoundingClientRect().left + strip.clientLeft;
    const { left: start, right: end } = entries[index].card.getBoundingClientRect();
    strip.scrollLeft += Math.min(0, start - left) + Math.max(0, end - left - strip.clientWidth);
  }

  function setTabStop(index, focus) {
    for (const [position, { card }] of entries.entries()) card.tabIndex = position === index ? 0 : -1;
    if (index < 0) return;
    reveal(index);
    if (focus) entries[index].card.focus({ preventScroll: true });
  }

  strip.addEventListener('click', event => {
    const index = indexOf(event.target);
    if (index >= 0) onSelect(index, event);
  });
  strip.addEventListener('keydown', event => {
    const index = indexOf(event.target);
    if (index < 0) return;
    const command = event.ctrlKey || event.metaKey;
    if (command && event.key.toLowerCase() === 'a') {
      event.preventDefault();
      onSelectAll(index);
      return;
    }
    if (command && event.code === 'Space') {
      event.preventDefault();
      onSelect(index, event);
      return;
    }
    const last = entries.length - 1;
    const target = event.key === 'Home' ? 0 : event.key === 'End' ? last :
      Object.hasOwn(frameSteps, event.key) ? Math.min(last, Math.max(0, index + frameSteps[event.key])) : -1;
    if (target < 0) return;
    event.preventDefault();
    if (command && !event.shiftKey) setTabStop(target, true);
    else onSelect(target, event);
  });
  strip.addEventListener('dragstart', event => {
    const index = indexOf(event.target);
    if (index < 0 || entries[index].card.matches(':disabled')) {
      event.preventDefault();
      return;
    }
    dragged = index;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', entries[index].caption.textContent);
    onDragStart(index);
  });
  strip.addEventListener('dragover', event => {
    const index = indexOf(event.target);
    if (dragged < 0 || index < 0 || entries[index].card.getAttribute('aria-selected') === 'true') {
      markDestination(-1);
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    markDestination(index);
  });
  strip.addEventListener('dragleave', event => {
    if (!strip.contains(event.relatedTarget)) markDestination(-1);
  });
  strip.addEventListener('drop', event => {
    if (dragged < 0) return;
    event.preventDefault();
    const from = dragged;
    const to = indexOf(event.target);
    endDrag();
    onMove(from, to);
  });
  strip.addEventListener('dragend', endDrag);

  return {
    setFrames(frames, nameOf) {
      const focused = strip.contains(document.activeElement);
      endDrag();
      observer.disconnect();
      observer.takeRecords();
      pending.clear();
      cancelDraw();
      const previous = new Map(entries.map(entry => [entry.frame, entry]));
      entries = frames.map((frame, index) => {
        const entry = previous.get(frame) ?? createCard();
        previous.delete(frame);
        updateCard(entry, frame, index, nameOf(frame));
        return entry;
      });
      strip.replaceChildren(...entries.map(entry => entry.card));
      for (const entry of entries) if (!entry.ready) observer.observe(entry.card);
      return focused;
    },
    select(index, chosen, focus = -1) {
      for (const [position, { card }] of entries.entries()) {
        card.setAttribute('aria-selected', String(chosen.has(position)));
        card.classList.toggle('frame-active', position === index);
      }
      setTabStop(focus >= 0 ? focus : index, focus >= 0);
    },
    playhead(index) {
      entries[playing]?.card.classList.remove('frame-playing');
      playing = index;
      if (index < 0) return;
      entries[index].card.classList.add('frame-playing');
      reveal(index);
    },
    update(index, frame, name) {
      updateCard(entries[index], frame, index, name);
    },
    clearPreviews() {
      cancelDraw();
      previews.clear();
      for (const entry of entries) {
        if (!entry.ready) continue;
        entry.preview.getContext('2d').clearRect(0, 0, previewWidth, previewHeight);
        entry.ready = false;
        observer.observe(entry.card);
      }
      schedule();
    },
    pause(value) {
      if (value === paused) return;
      paused = value;
      cancelDraw();
      schedule();
    },
  };
}
