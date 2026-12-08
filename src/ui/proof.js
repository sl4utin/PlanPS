import { MAX_PROFILE_BYTES } from '../engine/icc.js';
import { proofImage } from '../engine/proof.js';
import { canvas as rasterCanvas } from '../engine/raster.js';

export function setupProof(dialog, render) {
  const form = dialog.querySelector('form');
  const canvas = dialog.querySelector('canvas');
  const preview = canvas.getContext('2d', { willReadFrequently: true });
  const note = dialog.querySelector('[role="status"]');
  const field = name => form.elements.namedItem(name);
  let source = null;
  let proof = null;
  let revision = 0;
  let sourceRevision = 0;

  function draw() {
    field('original').disabled = !proof;
    if (source) preview.putImageData(!field('original').checked && proof ? proof : source, 0, 0);
  }

  async function refresh() {
    const input = source;
    if (!input) return;
    const request = ++revision;
    const file = field('profile').files[0];
    proof = null;
    draw();
    if (!file) {
      note.textContent = 'Выберите профиль печати в формате ICC или ICM.';
      return;
    }
    if (file.size > MAX_PROFILE_BYTES) {
      note.textContent = 'Профиль ICC должен занимать не больше 8 МиБ.';
      return;
    }
    const options = { perceptual: field('intent').value === 'perceptual', paper: field('paper').checked };
    note.textContent = 'Расчёт цветопробы…';
    try {
      const converted = await proofImage(input, await file.arrayBuffer(), options);
      if (!dialog.open || request !== revision) return;
      proof = converted;
      note.textContent = 'Профиль печати · ' + file.name;
      draw();
    } catch (error) {
      if (dialog.open && request === revision) note.textContent = error.message || 'Не удалось рассчитать цветопробу.';
    }
  }

  form.addEventListener('change', event => {
    if (event.target === field('original')) draw();
    else void refresh();
  });
  form.addEventListener('submit', event => event.preventDefault());
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    revision++;
    sourceRevision++;
    source = proof = null;
    canvas.width = canvas.height = 1;
  });

  return async state => {
    const request = ++sourceRevision;
    revision++;
    form.reset();
    source = proof = null;
    const scale = Math.min(1, 960 / state.width, 600 / state.height);
    canvas.width = Math.max(1, Math.round(state.width * scale));
    canvas.height = Math.max(1, Math.round(state.height * scale));
    draw();
    note.textContent = 'Расчёт композиции…';
    if (!dialog.open) dialog.showModal();
    const isCurrent = () => dialog.open && request === sourceRevision;
    try {
      const surface = rasterCanvas(state.width, state.height);
      if (!await render(state, surface, isCurrent) || !isCurrent()) return;
      preview.drawImage(surface, 0, 0, canvas.width, canvas.height);
      source = preview.getImageData(0, 0, canvas.width, canvas.height);
    } catch (error) {
      if (isCurrent()) note.textContent = error.message || 'Не удалось подготовить композицию.';
      return;
    }
    void refresh();
  };
}
