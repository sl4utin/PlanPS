import { captureFillFrame, generateFill, maskFill, maxFillContext } from '../engine/generative-fill.js';

export function setupGenerativeFill(dialog, apply) {
  const form = dialog.querySelector('form');
  const field = name => form.elements.namedItem(name);
  const source = field('source');
  const margin = field('context');
  const original = field('original');
  const mode = field('target');
  const generate = dialog.querySelector('[data-fill-generate]');
  const confirm = dialog.querySelector('[data-fill-apply]');
  const preview = dialog.querySelector('canvas');
  const note = dialog.querySelector('[role="status"]');
  const geometry = dialog.querySelector('output');
  margin.max = maxFillContext;
  let snapshot;
  let frame;
  let result;
  let task;
  let seed = 0;

  function update() {
    generate.disabled = !frame || Boolean(task);
    generate.textContent = seed ? 'Следующий вариант' : 'Сгенерировать';
    confirm.disabled = !result || Boolean(task);
    original.disabled = !result;
  }

  function draw() {
    if (!frame) {
      preview.width = preview.height = 1;
      geometry.textContent = '';
      return;
    }
    const { region, selected } = frame;
    const scale = Math.min(1, 440 / region.width, 290 / region.height);
    preview.width = Math.max(1, Math.round(region.width * scale));
    preview.height = Math.max(1, Math.round(region.height * scale));
    const paint = preview.getContext('2d');
    paint.drawImage(frame.image, 0, 0, preview.width, preview.height);
    if (!original.checked) {
      const overlay = result ? maskFill(frame, result, region) : frame.mask;
      if (!result) paint.globalAlpha = .32;
      paint.drawImage(overlay, 0, 0, preview.width, preview.height);
      paint.globalAlpha = 1;
    }
    geometry.textContent = `${selected.width} × ${selected.height} px · рамка ${region.width} × ${region.height} px`;
  }

  async function refreshInput() {
    task?.abort();
    task = null;
    frame = result = null;
    seed = 0;
    original.checked = false;
    draw();
    update();
    if (!snapshot || !margin.reportValidity()) return;
    const current = new AbortController();
    task = current;
    note.textContent = 'Готовлю исходник…';
    try {
      const next = await captureFillFrame(snapshot.state, snapshot.selection, source.value, margin.valueAsNumber,
        current.signal);
      if (current !== task) return;
      frame = next;
      note.textContent = '';
      draw();
    } catch (error) {
      if (current === task) note.textContent = error.message;
    } finally {
      if (current === task) {
        task = null;
        update();
      }
    }
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!frame || task) return;
    const current = new AbortController();
    task = current;
    update();
    note.textContent = 'Строю вариант по выбранным пикселям…';
    try {
      const next = await generateFill(frame, seed + 1, current.signal);
      if (current !== task) return;
      seed++;
      result = next;
      original.checked = false;
      note.textContent = 'Вариант ' + seed;
      draw();
    } catch (error) {
      if (current === task) note.textContent = error.message;
    } finally {
      if (current === task) {
        task = null;
        update();
      }
    }
  });

  confirm.addEventListener('click', async () => {
    if (!result || task) return;
    const current = new AbortController();
    task = current;
    const isCurrent = () => current === task && dialog.open && !current.signal.aborted;
    update();
    try {
      const error = await apply(snapshot, frame, result, mode.value, isCurrent);
      if (!isCurrent()) return;
      if (error) note.textContent = error;
      else dialog.close();
    } catch (error) {
      if (isCurrent()) note.textContent = error.message;
    } finally {
      if (current === task) {
        task = null;
        update();
      }
    }
  });
  source.addEventListener('change', refreshInput);
  margin.addEventListener('change', refreshInput);
  original.addEventListener('change', draw);
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    task?.abort();
    task = snapshot = frame = result = null;
    draw();
  });

  return input => {
    snapshot = input;
    form.reset();
    mode.querySelector('[value="active"]').disabled = !input.canReplace;
    dialog.showModal();
    void refreshInput();
  };
}
