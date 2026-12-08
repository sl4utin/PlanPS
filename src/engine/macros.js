import { activeLayer, editableCopy, withLayer } from './document.js';
import { editLinearRaster } from './formats.js';
import { hiddenGroups } from './groups.js';
import { canEditLinearPixels } from './linear-edit.js';
import { adjust, editLinearCommand, filterPixels } from './raster.js';

export const MAX_MACRO_STEPS = 64;
const commands = new Map();

export function registerMacroCommand(id, command) {
  if (typeof id !== 'string' || !/^[a-z][a-z0-9.-]{0,63}$/.test(id) || commands.has(id) ||
      typeof command?.label !== 'string' || !command.label ||
      typeof command.parameters !== 'function' || typeof command.apply !== 'function' ||
      (command.applyLinear !== undefined && typeof command.applyLinear !== 'function')) {
    throw new Error('Некорректная команда макроса.');
  }
  const { label, parameters, apply, applyLinear } = command;
  commands.set(id, { label, parameters, apply, applyLinear });
}

function registerRasterCommand(id, command) {
  registerMacroCommand(id, {
    ...command,
    applyLinear: (raster, layer, parameters, selection) =>
      editLinearCommand(raster, layer, id, parameters, selection),
  });
}

function percent(value) {
  return Number.isInteger(value) && value >= -100 && value <= 100;
}

for (const [id, label] of [['invert', 'Инверсия'], ['grayscale', 'Чёрно-белое']]) {
  registerRasterCommand(id, {
    label,
    parameters: () => ({}),
    apply: (layer, _parameters, selection) => adjust(layer.surface, id, 0, 0, selection, layer),
  });
}
registerRasterCommand('tone', {
  label: 'Яркость и контраст',
  parameters: ({ brightness, contrast }) =>
    percent(brightness) && percent(contrast) ? { brightness, contrast } : null,
  apply: (layer, { brightness, contrast }, selection) =>
    adjust(layer.surface, 'tone', brightness, contrast, selection, layer),
});
for (const [id, label] of [['blur', 'Размытие'], ['sharpen', 'Резкость']]) {
  registerRasterCommand(id, {
    label,
    parameters: () => ({}),
    apply: (layer, _parameters, selection) => filterPixels(layer.surface, id, 0, selection, layer),
  });
}
registerRasterCommand('saturation', {
  label: 'Насыщенность',
  parameters: ({ amount }) => percent(amount) ? { amount } : null,
  apply: (layer, { amount }, selection) => filterPixels(layer.surface, 'saturation', amount, selection, layer),
});

export function normalizeMacroStep(step) {
  const command = commands.get(step?.command);
  if (!command || !step.parameters || typeof step.parameters !== 'object' ||
      Array.isArray(step.parameters)) return null;
  const parameters = command.parameters(step.parameters);
  return parameters ? { command: step.command, parameters } : null;
}

export function readMacro(value) {
  if (value?.version !== 1 || !Array.isArray(value.steps) ||
      !value.steps.length || value.steps.length > MAX_MACRO_STEPS) {
    throw new Error('Макрос должен содержать от 1 до 64 команд версии 1.');
  }
  const steps = Array.from(value.steps, normalizeMacroStep);
  if (steps.some(step => !step)) throw new Error('Макрос содержит неизвестную команду или некорректные параметры.');
  return { version: 1, steps };
}

export function macroLabel(step) {
  const label = commands.get(step.command).label;
  const values = Object.values(step.parameters);
  return values.length ? label + ' · ' + values.join(' / ') : label;
}

export function applyMacroStep(layer, step, selection = null) {
  const normalized = normalizeMacroStep(step);
  if (!normalized) return false;
  return commands.get(normalized.command).apply(layer, normalized.parameters, selection);
}

export function applyLinearMacroStep(raster, layer, step, selection = null) {
  const normalized = normalizeMacroStep(step);
  if (!normalized) return false;
  const command = commands.get(normalized.command);
  if (!command.applyLinear) throw new Error('Команда «' + command.label + '» не поддерживает Float32.');
  return command.applyLinear(raster, layer, normalized.parameters, selection);
}

export function applyMacro(state, value, yieldFrame) {
  const macro = readMacro(value);
  const layer = activeLayer(state);
  if (!layer || layer.locked || !layer.visible || hiddenGroups(state.groups).has(layer.groupId) ||
      layer.text || layer.figure || layer.adjustment || layer.embedded) {
    throw new Error('Выберите видимый разблокированный растровый слой в документе «' + state.name + '».');
  }
  if (canEditLinearPixels(state, layer)) {
    for (const step of macro.steps) {
      const command = commands.get(step.command);
      if (!command.applyLinear) throw new Error('Команда «' + command.label + '» не поддерживает Float32.');
    }
    return editLinearRaster(state, layer, async raster => {
      let changed = false;
      let deadline = performance.now() + 12;
      for (const { command, parameters } of macro.steps) {
        changed = commands.get(command).applyLinear(raster, layer, parameters, null) !== false || changed;
        if (yieldFrame && performance.now() > deadline) {
          await yieldFrame();
          deadline = performance.now() + 12;
        }
      }
      return changed;
    }, yieldFrame);
  }
  const copy = editableCopy(state);
  let changed = false;
  for (const step of macro.steps) changed = applyMacroStep(copy, step) !== false || changed;
  return changed ? withLayer(state, layer.id, { surface: copy.surface }) : state;
}
