import { macroLabel, MAX_MACRO_STEPS, normalizeMacroStep, readMacro } from '../engine/macros.js';
import { writeFile } from './platform.js';

export function setupMacros(dialog, { apply, status }) {
  const list = dialog.querySelector('ol');
  const note = dialog.querySelector('[role="status"]');
  const source = dialog.querySelector('input[type="file"]');
  const form = dialog.querySelector('form');
  const button = value => dialog.querySelector(`button[value="${value}"]`);
  let steps = [];
  let recording = false;
  let running = false;

  function refresh() {
    list.replaceChildren(...steps.map(step => {
      const item = document.createElement('li');
      item.textContent = macroLabel(step);
      return item;
    }));
    button('record').disabled = recording || running;
    button('stop').disabled = !recording;
    button('save').disabled = button('run').disabled = recording || running || !steps.length;
    source.disabled = recording || running;
    note.textContent = recording ? 'Идёт запись. Примените команды обработки целого растрового слоя.' :
      steps.length ? `Шагов в макросе: ${steps.length}` : 'Запишите команды обработки или загрузите макрос JSON.';
  }

  button('record').addEventListener('click', () => {
    steps = [];
    recording = true;
    dialog.close();
    status('Запись макроса началась. Вернитесь в окно «Макросы», чтобы остановить её.');
  });

  button('stop').addEventListener('click', () => {
    recording = false;
    refresh();
  });

  source.addEventListener('change', async () => {
    const [file] = source.files;
    source.value = '';
    if (!file || recording) return;
    try {
      if (file.size > 128 * 1024) throw new Error('Файл макроса слишком большой.');
      const value = readMacro(JSON.parse(await file.text()));
      if (!dialog.open || recording) return;
      steps = value.steps;
      refresh();
    } catch (error) {
      if (dialog.open) note.textContent = error.message;
    }
  });

  button('save').addEventListener('click', async () => {
    if (recording || !steps.length) return;
    try {
      const blob = new Blob([JSON.stringify({ version: 1, steps }, null, 2)], { type: 'application/json' });
      if (await writeFile(blob, 'PlanPS-macro.json')) note.textContent = 'Макрос сохранён.';
    } catch (error) {
      note.textContent = error.message;
    }
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (recording || running || !steps.length) return;
    running = true;
    refresh();
    note.textContent = 'Выполняю макрос…';
    let message;
    try {
      const count = await apply({ version: 1, steps }, form.elements.scope.value === 'all');
      message = count ? `Обработано документов: ${count}` : 'Пиксели остались прежними.';
    } catch (error) {
      message = error.message;
    } finally {
      running = false;
      refresh();
      note.textContent = message;
    }
  });

  return {
    open() {
      refresh();
      dialog.showModal();
    },
    capture(value, selected) {
      if (!recording) return;
      if (selected) {
        status('Операция с выделением пропущена при записи макроса.');
        return;
      }
      const step = normalizeMacroStep(value);
      if (!step) return;
      steps.push(step);
      if (steps.length < MAX_MACRO_STEPS) status(`Макрос записывает шаг ${steps.length}.`);
      else {
        recording = false;
        status('Запись макроса завершена. Достигнут предел в 64 шага.');
      }
    },
  };
}
