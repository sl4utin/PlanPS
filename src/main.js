import {
  activeLayer, alignLayers, canAddLayer, createDocument, createLayer, distributeLayers, DocumentHistory,
  editableCopy, expandGroupMask, hasRasterBudget, insertLayer, MAX_LAYER_OFFSET, MAX_SAVED_SELECTIONS,
  mergeLayers, moveLayers, rasterPixels, replaceImageSource, replaceNestedSource, resizedMask, withLayer,
} from './engine/document.js';
import { ancestors, dissolveGroup, groupMap, hiddenGroups, isolatedGroup, moveGroup, PASS_THROUGH, placeInGroup, shiftGroupMasks, updateGroupTree, withGroup } from './engine/groups.js';
import {
  applyBrushCoverage, applyTonalBrush, brushCoverage, brushSelectionMatte, canvas, clearSelectedPixels,
  cloneCanvas, cloneStroke, combineSelections, createHealingBrush, drawSelectionMask, featherSelection,
  fillFromSurroundings, fillLinearFromSurroundings, flood, healStroke, invertMask, maskFromSelection, opaqueMask,
  paintSelection, resizeSelection,
  selectionFromMask, selectionMask, selectionPath, shiftSelectionMasks, stroke, validSize,
} from './engine/raster.js';
import {
  correctChannelLayer, createAnimationRenderer, createChannelCopy, createLinearMerge,
  developRawDocument, editLinearRaster, exportArtboard, exportBatch, exportDimensions, exportImage, exportRegion,
  mergeLinearLayers, planDocumentMerge, planLinearMerge, renderDocumentRaster,
  renderLinearDocument,
  frameExportFormats, frameImageTypes, insertClipboardRaster, loadDocument,
  loadImageLayer, loadImageSequence, nestedSource, openNestedSource, prepareClipboardCopy, projectBlob,
  saveProject, warpLinearLayer,
} from './engine/formats.js';
import {
  applyLinearBrush, applyLinearGradient, applyLinearLine, canEditLinearPixels, clearLinearSelection, floodLinearPixels,
} from './engine/linear-edit.js';
import { applyLinearHealing, applyLinearPatch, applyLinearStamp } from './engine/linear-retouch.js';
import { workingRaster } from './engine/native-surfaces.js';
import { orbitalPoster } from './engine/sample.js';
import { layoutText, renderText, TEXT_FONTS, validText } from './engine/text.js';
import { drawFigure, renderFigure, validFigure } from './engine/figure.js';
import { icon } from './ui/icons.js';
import { matchesClipboardToken, protectUnsavedDocument, writeClipboardPng } from './ui/platform.js';
import { readDrafts, readWorkspace, readWorkspaceInfo, storeDraft, storeWorkspace } from './ui/recovery.js';
import { pickLinkedImage, readLinkedImage, rememberLinkedImage } from './ui/links.js';
import { createVectorEditor } from './ui/vector.js';
import { setupPrint } from './ui/print.js';
import { setupArtboards } from './ui/artboards.js';
import { setupMacros } from './ui/macros.js';
import { setupProof } from './ui/proof.js';
import { setupGenerativeFill } from './ui/generative-fill.js';
import { maskFill } from './engine/generative-fill.js';
import { setupChannelCorrection } from './ui/channel-correction.js';
import { createTimeline } from './ui/timeline.js';
import { neutralCurve, neutralLevels, rgbChannels } from './engine/tone.js';
import { neutralHsl } from './engine/hsl.js';
import { balanceNumbers, neutralBalance } from './engine/balance.js';
import { activeStyle, styleDefaults, validStyle } from './engine/styles.js';
import { defaultFilters, validFilters } from './engine/filters.js';
import { createPreviewCache } from './engine/preview-cache.js';
import { createLinearTileCache } from './engine/linear-tiles.js';
import { retouchSources, sampleColor, sampleLinearSelection, sampleSelection } from './engine/sampling.js';
import { applyLinearMacroStep, applyMacro, applyMacroStep } from './engine/macros.js';
import { MAX_REGIONS, shiftRegions, validRegion } from './engine/regions.js';
import { moveArtboards } from './engine/artboards.js';
import { applyComposition, captureComposition, MAX_COMPOSITIONS, shiftCompositions } from './engine/compositions.js';
import {
  formatFrameNumbers, frameInterval, frameSheetLayout, removeAnimationSource, suggestFrameColumns,
} from './engine/animation.js';
import { guideAnchors, guideKey, guideSnap, MAX_GUIDES, moveGuides, validGuides } from './engine/guides.js';
import { clippingBase, normalizeClipping } from './engine/clipping.js';
import { cropBox, inverseMatrix, layerBounds, layerMatrix, mapPoint } from './engine/geometry.js';
import {
  changedWarpCorners, handleTransform, moveWarpCorner, projectPoint, transformHandles, warpCorners,
  warpLayerRasters, warpProjection,
} from './engine/transforms.js';

const get = id => document.getElementById(id);
const query = selector => document.querySelector(selector);
const action = name => query(`[data-action="${name}"]`);
const viewport = get('viewport');
const surface = get('surface');
const overlay = get('overlay');
const layerList = get('layers');
const fileInput = get('file');
const frameFiles = get('frame-files');
frameFiles.accept = frameImageTypes;
const color = get('color');
const endColor = get('end-color');
const groupSelect = get('layer-group');
const size = get('brush-size');
const brushForm = get('brush-form');
const tonalRange = get('tonal-brush-range');
const tonalStrength = get('tonal-brush-strength');
const brushDefaults = { hardness: 100, opacity: 100, pressure: false };
const brushSettings = { brush: { ...brushDefaults }, eraser: { ...brushDefaults } };
const layerName = get('layer-name');
const opacity = get('opacity');
const blend = get('blend');
const textDialog = get('text-dialog');
const textForm = get('text-form');
const figureDialog = get('figure-dialog');
const figureForm = get('figure-form');
const adjustmentDialog = get('adjustment-dialog');
const adjustmentForm = get('adjustment-form');
const styleDialog = get('style-dialog');
const styleForm = get('style-form');
const styleField = name => styleForm.elements.namedItem(name);
const styleSelect = styleField('effect');
const styleNames = Object.keys(styleDefaults);
const filtersDialog = get('filters-dialog');
const filtersForm = get('filters-form');
const filterKeys = ['blur', 'sharpen', 'noise'];
const adjustmentKeys = ['brightness', 'contrast', 'saturation'];
const levelKeys = ['black', 'white', 'gamma'];
const curveKeys = ['curve1', 'curve2', 'curve3'];
const hslKeys = ['hue', 'saturation', 'lightness'];
const selectionMode = get('selection-mode');
const cropRatio = get('crop-ratio');
const transformMode = get('transform-mode');
const cloneMode = get('clone-mode');
const preciseForm = get('precise-form');
const preciseKeys = ['x', 'y', 'rotation', 'scale', 'scaleY', 'skew'];
const channelNames = ['Красный', 'Зелёный', 'Синий'];
const tonalNames = ['Тени', 'Полутона', 'Света'];
const channelFields = Object.fromEntries(rgbChannels.map((key, channel) => {
  const section = document.createElement('details');
  const summary = document.createElement('summary');
  summary.textContent = channelNames[channel];
  section.append(summary);
  const fields = neutralCurve.map((value, index) => {
    const label = document.createElement('label');
    label.textContent = tonalNames[index];
    const output = document.createElement('output');
    const input = document.createElement('input');
    Object.assign(input, { type: 'range', min: '0', max: '255', value: String(value) });
    input.setAttribute('aria-label', `${channelNames[channel]} · ${tonalNames[index]}`);
    label.append(output, input);
    section.append(label);
    return { input, output };
  });
  get('channel-controls').append(section);
  return [key, fields];
}));
const transforms = [
  { field: get('layer-rotation'), output: get('rotation-value'), property: 'rotation', factor: 1, unit: '°' },
  { field: get('layer-scale'), output: get('scale-value'), property: 'scale', factor: 100, unit: '%' },
];

const tools = {
  move: { label: 'Сдвиг', key: 'V', cursor: 'move', hint: 'Перетащите активный слой' },
  transform: { label: 'Рамка', key: 'F', cursor: 'default', hint: 'Углы меняют общий масштаб, стороны — одну ось' },
  marquee: { label: 'Область', key: 'M', cursor: 'crosshair', selection: true, hint: 'Протяните рамку выделения' },
  oval: { label: 'Овал', key: 'J', cursor: 'crosshair', selection: true, hint: 'Протяните овал выделения' },
  lasso: { label: 'Лассо', key: 'Q', cursor: 'crosshair', selection: true, hint: 'Обведите область от руки' },
  polygon: { label: 'Полигон', title: 'Многоугольное лассо', key: 'K', cursor: 'crosshair', selection: true, hint: 'Укажите вершины · Enter замыкает контур' },
  wand: { label: 'По цвету', title: 'Выделение по цвету', key: 'W', cursor: 'crosshair', selection: true, hint: 'Щёлкните по видимому цвету на холсте' },
  crop: { label: 'Кадр', key: 'C', cursor: 'crosshair', hint: 'Протяните рамку и нажмите Enter' },
  brush: { label: 'Кисть', key: 'B', cursor: 'crosshair', color: true, size: true },
  clone: { label: 'Штамп', key: 'S', cursor: 'crosshair', size: true, sampled: true, hint: 'Alt + щелчок задаёт точку-источник' },
  heal: { label: 'Ретушь', title: 'Восстанавливающая кисть', key: 'R', cursor: 'crosshair', size: true, sampled: true, hint: 'Alt + щелчок задаёт образец текстуры' },
  spot: { label: 'Пятно', title: 'Точечная ретушь', key: 'P', cursor: 'crosshair', size: true, hint: 'Щёлкните по пятну или проведите по дефекту' },
  dodge: { label: 'Осветл.', title: 'Осветлитель', key: 'X', cursor: 'crosshair', size: true, tonal: true },
  burn: { label: 'Затемн.', title: 'Затемнитель', key: 'Z', cursor: 'crosshair', size: true, tonal: true },
  eraser: { label: 'Ластик', key: 'E', cursor: 'crosshair', size: true },
  fill: { label: 'Заливка', key: 'G', cursor: 'crosshair', color: true, hint: 'Заливка связной области' },
  picker: { label: 'Пипетка', key: 'I', cursor: 'crosshair', hint: 'Выберите цвет на холсте' },
  rectangle: { label: 'Прямоуг.', title: 'Прямоугольник', key: 'U', cursor: 'crosshair', color: true, figure: true },
  ellipse: { label: 'Эллипс', key: 'O', cursor: 'crosshair', color: true, figure: true },
  line: { label: 'Линия', key: 'L', cursor: 'crosshair', color: true, size: true, hint: 'Проведите прямую на растровом слое' },
  gradient: { label: 'Градиент', key: 'D', cursor: 'crosshair', color: true, hint: 'Протяните от начального цвета к конечному' },
  text: { label: 'Текст', key: 'T', cursor: 'text', hint: 'Щёлкните на холсте, чтобы добавить текст' },
  hand: { label: 'Панорама', key: 'H', cursor: 'grab', hint: 'Перетащите холст' },
};

let history = new DocumentHistory(orbitalPoster());
let selectedLayerIds = new Set([history.state.activeId]);
let selectionAnchor = history.state.activeId;
let saved = history.state;
let currentTool = 'move';
let maskTargetId = null;
let groupMaskTargetId = null;
let previewGroupMask = false;
let maskPaint = 'hide';
let selection = null;
let polygonDraft = null;
const selectionTints = new WeakMap();
let selectionPreview = null;
let warpDraft = null;
let cropDraft = null;
let grid = { visible: false, snap: false, step: 64, rulers: false, guidesVisible: true, guidesSnap: true };
const rulerSize = 22;
let gesture = null;
let spaceHeld = false;
let fileMode = 'open';
let replacementId = null;
let busy = false;
let view = { scale: 1, x: 0, y: 0 };
let viewFitted = true;
let cursorPoint = null;
let cloneOrigin = null;
let pickingCloneSource = false;
let textDraft = null;
let editedGroupId = null;
let groupPreviewFrame = 0;
let groupMaskDraft = null;
let groupSelectionMask = null;
let adjustmentDraft = null;
let adjustmentFrame = 0;
let stylePreviewFrame = 0;
let styleDraft = null;
let styledGroupId = null;
let filtersPreviewFrame = 0;
let draftId = crypto.randomUUID();
const startupDraftId = draftId;
let draftTimer = 0;
let workspaceTimer = 0;
let workspaceWrite = Promise.resolve();
let workspaceRevision = 0;
let storedTabStates = new Map();
let recoveredDocument = false;
let nestedTarget = null;
const documents = [null];
const maxDocuments = 8;
let documentIndex = 0;
let internalClipboard = null;

const state = () => history.state;
const previewCache = createPreviewCache();
const linearPreview = {
  cache: createLinearTileCache(), yieldFrame: () => new Promise(resolve => setTimeout(resolve, 0)),
};
let linearFrame = 0;
let linearRevision = 0;
const linearToggle = action('linear-rgb');

function renderPreview(next, target = surface, transient = null) {
  previewCache.render(next, target, transient);
  if (target !== surface) return;
  cancelAnimationFrame(linearFrame);
  const revision = ++linearRevision;
  linearToggle.textContent = next.linearRgb ? 'RGB Float32' : 'Линейный RGB';
  linearToggle.title = 'Переключить линейное сведение документа';
  if (!next.linearRgb || transient) return;
  const isCurrent = () => revision === linearRevision;
  linearFrame = requestAnimationFrame(() => {
    void renderLinearDocument(next, target, isCurrent, linearPreview).catch(error => {
      if (!isCurrent()) return;
      linearToggle.textContent = 'RGB · 8 бит';
      linearToggle.title = error.message;
    });
  });
}
const renderSnapshot = (next, target, isCurrent) => renderDocumentRaster(next, target, isCurrent,
  { ...linearPreview, stage: false });
const previewPrint = setupPrint(get('print-dialog'), renderSnapshot);
const previewProof = setupProof(get('proof-dialog'), renderSnapshot);
const showFillGenerator = setupGenerativeFill(get('fill-generator-dialog'), applyGeneratedFill);
const editSourceChannels = setupChannelCorrection(get('channel-dialog'), applySourceChannels);
const macroEditor = setupMacros(get('macro-dialog'), { apply: runWorkspaceMacro, status: message => status(message) });
const currentLayer = () => activeLayer(state());
const editArtboards = setupArtboards(get('artboard-dialog'), {
  getState: state, selection: () => selection, commit,
  exportBoard: (board, format) => exportArtboard(state(), board, format),
});
const editVectorMask = createVectorEditor(get('vector-dialog'), {
  preview: (layer, vectorMask) => renderPreview(withLayer(state(), layer.id, { vectorMask }), surface, vectorMask),
  apply: (layer, vectorMask, contours) => {
    if (layer !== currentLayer() || layer.locked) return;
    const maskChanged = JSON.stringify(vectorMask) !== JSON.stringify(layer.vectorMask);
    const current = state();
    const sameContours = contours.length === current.contours.length &&
      contours.every((entry, index) => entry === current.contours[index]);
    if (!maskChanged && sameContours) return;
    const next = maskChanged ? withLayer(current, layer.id, { vectorMask }) : current;
    const message = maskChanged ? (vectorMask ? 'Векторная маска обновлена' : 'Векторная маска удалена') :
      'Библиотека контуров обновлена';
    commit({ ...next, contours: sameContours ? current.contours : contours }, message);
  },
  restore: drawSurface,
});
const visibleLayer = layer => layer.visible && !hiddenGroups(state().groups).has(layer.groupId);
const selectedLayers = () => state().layers.filter(layer => selectedLayerIds.has(layer.id));
const movableLayers = () => selectedLayers().filter(layer =>
  !layer.locked && visibleLayer(layer) &&
  (!layer.adjustment || (layer.mask && layer.maskEnabled) || layer.vectorMask?.enabled));
const paintingMask = () => Boolean(currentLayer().mask && state().activeId === maskTargetId);
const groupMaskTarget = () => state().groups.find(group => group.id === groupMaskTargetId && group.mask);
const status = message => { get('status').textContent = message; };

for (const element of document.querySelectorAll('[data-icon]')) {
  element.innerHTML = icon(element.dataset.icon);
}
for (const font of TEXT_FONTS) {
  textForm.elements.namedItem('font').append(new Option(font, font));
}

function makeIconButton(iconName, label) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'icon-button';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.innerHTML = icon(iconName);
  return button;
}

function toolOptions() {
  const tool = tools[currentTool];
  const group = groupMaskTarget();
  const groupMaskAvailable = group?.mask.enabled && !hiddenGroups(state().groups).has(group.id);
  const mask = !['text', 'crop', 'transform', 'spot'].includes(currentTool) &&
    !tool.sampled && !tool.figure && !tool.tonal && (group || paintingMask());
  get('active-icon').innerHTML = icon(currentTool);
  get('active-tool').textContent = (tool.title || tool.label) + (group ? ' · маска группы' : mask ? ' · маска' : '');
  get('color-control').hidden = !tool.color || mask;
  action('preview-group-mask').hidden = !group;
  action('preview-group-mask').setAttribute('aria-pressed', String(Boolean(group && previewGroupMask)));
  action('finish-group-mask').hidden = !group;
  action('finish-group-mask').title = group?.name ?? '';
  get('end-color-control').hidden = currentTool !== 'gradient';
  get('clone-options').hidden = !tool.sampled;
  get('tonal-brush-options').hidden = !tool.tonal;
  action('clone-source').setAttribute('aria-pressed', String(pickingCloneSource));
  get('mask-paint').hidden = !mask || currentTool !== 'brush';
  action('mask-hide').setAttribute('aria-pressed', String(maskPaint === 'hide'));
  action('mask-reveal').setAttribute('aria-pressed', String(maskPaint === 'reveal'));
  get('color-value').textContent = color.value.toUpperCase();
  get('size-control').hidden = !tool.size;
  const settingsButton = action('brush-settings');
  const settingsLabel = currentTool === 'eraser' ? 'Настройки ластика' : 'Настройки кисти';
  settingsButton.hidden = !brushSettings[currentTool];
  settingsButton.textContent = group ? 'Настройки' : settingsLabel;
  settingsButton.title = settingsLabel;
  settingsButton.setAttribute('aria-label', settingsLabel);
  get('size-value').textContent = size.value + ' px';
  get('selection-actions').hidden = !tool.selection || !selection;
  selectionMode.hidden = !tool.selection;
  action('saved-selections').hidden = !tool.selection;
  get('wand-options').hidden = currentTool !== 'wand';
  get('crop-tools').hidden = currentTool !== 'crop';
  get('transform-options').hidden = currentTool !== 'transform';
  const warping = currentTool === 'transform' && transformMode.value === 'warp';
  const canWarp = warping && warpableLayer();
  const hasWarpDraft = Boolean(canWarp && warpDraft?.layer === canWarp && changedWarpCorners(warpDraft.corners));
  action('warp-apply').hidden = action('warp-cancel').hidden = !warping;
  action('warp-apply').disabled = action('warp-cancel').disabled = !hasWarpDraft;
  const layer = currentLayer();
  action('clear').disabled = group ? !groupMaskAvailable : layer.locked || !visibleLayer(layer) ||
    (mask ? !layer.maskEnabled : Boolean(layer.text || layer.figure || layer.adjustment || layer.embedded));
  action('selection-mask').disabled = Boolean(group) || !canCreateSelectionMask();
  action('fill-surroundings').disabled = Boolean(group || paintingMask() || layer.locked || !visibleLayer(layer) ||
    layer.text || layer.figure || layer.adjustment || layer.embedded);
  action('fill-generator').disabled = !selection;
  const hint = warping ? (canWarp ? 'Перетащите углы внутрь рамки · Enter применяет' :
    'Выберите видимый разблокированный растровый слой без векторной маски') :
    group && !groupMaskAvailable ? groupMaskUnavailable(group) :
    mask && !group && !layer.maskEnabled ? 'Маска выключена' : tool.hint;
  const toolHint = get('tool-hint');
  toolHint.hidden = Boolean(group && !hint);
  toolHint.textContent = hint || 'Пробел · панорама';
  viewport.style.cursor = gesture?.type === 'guide' ? (gesture.axis === 'x' ? 'ew-resize' : 'ns-resize') :
    gesture?.type === 'hand' ? 'grabbing' : spaceHeld ? 'grab' : tool.cursor;
  for (const button of get('tools').children) {
    button.setAttribute('aria-pressed', String(button.dataset.tool === currentTool));
  }
}

for (const [name, tool] of Object.entries(tools)) {
  const button = makeIconButton(name, `${tool.title || tool.label} (${tool.key})`);
  button.className = 'tool-button';
  button.dataset.tool = name;
  const label = document.createElement('span');
  label.textContent = tool.label;
  button.append(label);
  button.addEventListener('click', () => selectTool(name));
  get('tools').append(button);
}

function selectTool(name) {
  if (gesture) return;
  if (name !== 'transform') warpDraft = null;
  if (name !== 'polygon') polygonDraft = null;
  if (name !== 'crop') cropDraft = null;
  if (!tools[name].sampled) pickingCloneSource = false;
  currentTool = name;
  if (groupMaskTargetId !== null && !canUseToolOnGroupMask(name)) {
    finishGroupMask();
    return;
  }
  toolOptions();
  drawOverlay();
}

function syncProperties() {
  const layer = currentLayer();
  get('multi-layer').hidden = selectedLayerIds.size < 2;
  get('multi-layer-count').textContent = 'Выбрано слоёв: ' + selectedLayerIds.size;
  const movableCount = movableLayers().length;
  action('align-layers').disabled = movableCount < 2;
  action('distribute-x').disabled = movableCount < 3;
  action('distribute-y').disabled = movableCount < 3;
  const selected = selectedLayers();
  const merge = planDocumentMerge(state(), selected);
  action('merge-layers').disabled = Boolean(merge.reason);
  action('linear-merge').hidden = !planLinearMerge(state(), selected);
  const mergeReason = get('merge-reason');
  mergeReason.hidden = !merge.reason;
  mergeReason.textContent = merge.reason ?? '';
  const percent = Math.round(layer.opacity * 100);
  layerName.value = layer.name;
  opacity.value = percent;
  get('opacity-value').textContent = percent + '%';
  blend.value = layer.blend;
  for (const key of preciseKeys) {
    const field = preciseForm.elements.namedItem(key);
    field.value = key === 'scale' || key === 'scaleY' ? Math.round((layer[key] ?? layer.scale) * 100) : layer[key];
    field.disabled = layer.locked || !visibleLayer(layer);
  }
  preciseForm.querySelector('button').disabled = layer.locked || !visibleLayer(layer);
  blend.disabled = Boolean(layer.adjustment);
  get('adjustment-properties').hidden = !layer.adjustment;
  action('edit-adjustment').disabled = layer.locked;
  action('add-adjustment').disabled = !canAddLayer(state(), state().width * state().height);
  const groups = groupMap(state().groups);
  groupSelect.replaceChildren(new Option('Без группы', ''), ...state().groups.map(group =>
    new Option(groupPath(groups, group.id), group.id)));
  groupSelect.value = layer.groupId ?? '';
  groupSelect.disabled = layer.locked;
  action('add-group').disabled = layer.locked || state().groups.length >= 100;
  for (const { field, output, property, factor, unit } of transforms) {
    field.value = Math.round(layer[property] * factor);
    output.textContent = field.value + unit;
    if (property === 'scale' && layer.scaleY !== null) {
      output.textContent = field.value + '% × ' + Math.round(layer.scaleY * 100) + '%';
    }
    field.disabled = layer.locked || !visibleLayer(layer);
  }
  action('reset-transform').disabled = layer.locked || !visibleLayer(layer) ||
    (layer.rotation === 0 && layer.scale === 1 && layer.scaleY === null && layer.skew === 0);
  for (const [axis, key] of [['x', 'flipX'], ['y', 'flipY']]) {
    const button = action('flip-' + axis);
    button.disabled = layer.locked || !visibleLayer(layer);
    button.setAttribute('aria-pressed', String(layer[key]));
  }
  const index = state().layers.indexOf(layer);
  const base = clippingBase(state().layers, index);
  const clipping = action('toggle-clipping');
  clipping.disabled = layer.locked || !base;
  clipping.setAttribute('aria-pressed', String(layer.clipped));
  clipping.title = base ? 'Ограничить слой силуэтом основы' : 'Поместите слой над растровой основой на том же уровне';
  const baseLabel = get('clipping-base');
  baseLabel.hidden = !layer.clipped;
  baseLabel.textContent = layer.clipped ? `Основа — ${base?.name ?? ''}` : '';
  action('up').disabled = state().layers[index + 1]?.groupId !== layer.groupId;
  action('down').disabled = state().layers[index - 1]?.groupId !== layer.groupId;
  action('delete').disabled = layer.locked || state().layers.length === 1;
  action('duplicate').disabled = !canAddLayer(state(), rasterPixels(layer));
  action('add').disabled = !canAddLayer(state(), state().width * state().height);
  get('text-properties').hidden = !layer.text;
  action('edit-text').disabled = layer.locked;
  action('rasterize-text').disabled = layer.locked;
  get('figure-properties').hidden = !layer.figure;
  action('edit-figure').disabled = layer.locked;
  action('rasterize-figure').disabled = layer.locked;
  get('embedded-properties').hidden = !layer.embedded;
  const linked = Boolean(layer.embedded?.linkId);
  const nested = Boolean(layer.embedded?.project);
  get('embedded-title').textContent = nested ? 'Вложенный проект' : (linked ? 'Связанное изображение' : 'Встроенное изображение');
  get('embedded-source').textContent = layer.embedded?.name ?? '';
  action('open-nested').hidden = !nested;
  action('replace-embedded').textContent = nested ? 'Заменить проект' : 'Заменить источник';
  action('replace-embedded').disabled = layer.locked;
  for (const name of ['refresh-linked', 'detach-linked']) {
    action(name).hidden = !linked;
    action(name).disabled = layer.locked;
  }
  action('rasterize-embedded').disabled = layer.locked;
  action('layer-style').disabled = layer.locked || Boolean(layer.adjustment);
  action('layer-style').textContent = layer.style ? 'Изменить стиль слоя' : 'Стиль слоя';
  action('layer-filters').disabled = layer.locked || Boolean(layer.adjustment);
  action('layer-filters').textContent = layer.filters ? 'Изменить фильтры слоя' : 'Фильтры слоя';
  action('source-channels').disabled = !layer.sourceRaster;
  for (const name of ['apply-adjust', 'grayscale', 'invert', 'blur', 'sharpen', 'apply-saturation']) {
    action(name).disabled = layer.locked || !visibleLayer(layer) || paintingMask() ||
      Boolean(layer.text || layer.figure || layer.adjustment || layer.embedded);
  }
  const hasMask = Boolean(layer.mask);
  action('vector-mask').textContent = layer.vectorMask ?
    (layer.vectorMask.enabled ? 'Изменить векторную маску' : 'Векторная маска выключена') : 'Векторная маска';
  action('vector-mask').disabled = layer.locked;
  action('mask-add').hidden = hasMask;
  action('mask-add').disabled = layer.locked || !hasRasterBudget(state(), layer.surface.width * layer.surface.height);
  get('mask-controls').hidden = !hasMask;
  if (!hasMask) return;
  action('target-pixels').setAttribute('aria-pressed', String(!paintingMask()));
  action('target-mask').setAttribute('aria-pressed', String(paintingMask()));
  action('mask-toggle').textContent = layer.maskEnabled ? 'Выключить' : 'Включить';
  for (const name of ['mask-remove', 'mask-toggle', 'mask-invert']) {
    action(name).disabled = layer.locked;
  }
  const preview = get('mask-preview');
  const context = preview.getContext('2d');
  context.clearRect(0, 0, preview.width, preview.height);
  context.drawImage(layer.mask, 0, 0, preview.width, preview.height);
  preview.classList.toggle('disabled', !layer.maskEnabled);
}

function chooseLayer(id, event) {
  if (busy || gesture) return;
  const { layers, activeId } = state();
  let active = id;
  if (event.shiftKey) {
    const anchor = layers.findIndex(layer => layer.id === selectionAnchor);
    const end = layers.findIndex(layer => layer.id === id);
    const from = anchor < 0 ? end : anchor;
    const range = layers.slice(Math.min(from, end), Math.max(from, end) + 1).map(layer => layer.id);
    selectedLayerIds = new Set(event.ctrlKey || event.metaKey ? [...selectedLayerIds, ...range] : range);
  } else if (event.ctrlKey || event.metaKey) {
    if (selectedLayerIds.has(id)) {
      if (selectedLayerIds.size === 1) return;
      selectedLayerIds.delete(id);
      active = id === activeId ? [...selectedLayerIds].at(-1) : activeId;
    } else {
      selectedLayerIds.add(id);
    }
    selectionAnchor = active;
  } else {
    selectedLayerIds = new Set([id]);
    selectionAnchor = id;
  }
  if (active !== activeId) maskTargetId = null;
  groupMaskTargetId = null;
  previewGroupMask = false;
  history.state = { ...state(), activeId: active };
  renderLayers();
  toolOptions();
  drawOverlay();
}

function renderLayers() {
  if (!selectedLayerIds.has(state().activeId)) {
    selectedLayerIds = new Set([state().activeId]);
    selectionAnchor = state().activeId;
  } else {
    selectedLayerIds = new Set(state().layers.filter(layer => selectedLayerIds.has(layer.id)).map(layer => layer.id));
  }
  const focused = document.activeElement?.closest('[data-layer-control]');
  const focusKey = focused ? focused.dataset.layerControl : null;
  const groups = groupMap(state().groups);
  const occupied = new Set(state().layers.flatMap(layer => ancestors(groups, layer.groupId)));
  const shown = new Set();
  const groupHeader = id => {
    if (shown.has(id)) return [];
    shown.add(id);
    const group = groups.get(id);
    const row = renderGroup(group);
    row.style.setProperty('--group-indent', Math.min(5, ancestors(groups, id).length - 1));
    return [row, ...emptyChildren(id)];
  };
  const emptyChildren = parent => state().groups
    .filter(group => (group.parentId ?? null) === parent && !occupied.has(group.id))
    .flatMap(group => groupHeader(group.id));
  const rows = state().layers.toReversed().flatMap(layer => {
    const row = document.createElement('div');
    row.className = 'layer-row';
    row.classList.toggle('active', layer.id === state().activeId);
    row.classList.toggle('selected', selectedLayerIds.has(layer.id));
    row.classList.toggle('clipped', layer.clipped);
    const path = ancestors(groups, layer.groupId);
    row.style.setProperty('--group-indent', Math.min(5, path.length));

    const select = document.createElement('button');
    select.type = 'button';
    select.className = 'layer-select';
    select.dataset.layerControl = layer.id + '-select';
    select.title = layer.name;
    select.setAttribute('aria-pressed', String(selectedLayerIds.has(layer.id)));
    if (layer.id === state().activeId) select.setAttribute('aria-current', 'true');
    select.addEventListener('click', event => chooseLayer(layer.id, event));

    const thumbnail = canvas(56, 44);
    const ratio = Math.min(56 / layer.surface.width, 44 / layer.surface.height);
    const width = layer.surface.width * ratio;
    const height = layer.surface.height * ratio;
    if (!layer.adjustment) {
      thumbnail.getContext('2d').drawImage(layer.surface, (56 - width) / 2, (44 - height) / 2, width, height);
    }
    const label = document.createElement('span');
    label.textContent = layer.name;
    if (layer.clipped) select.setAttribute('aria-description', 'Слой обтравочной маски');
    if (layer.adjustment) {
      const mark = document.createElement('span');
      mark.className = 'adjustment-mark';
      mark.innerHTML = icon('adjustment');
      select.append(mark, label);
    } else select.append(thumbnail, label);

    const visibility = makeIconButton(layer.visible ? 'eye' : 'eyeOff', layer.visible ? 'Скрыть слой' : 'Показать слой');
    visibility.dataset.layerControl = layer.id + '-visible';
    visibility.setAttribute('aria-pressed', String(layer.visible));
    visibility.addEventListener('click', () => commitLayer(layer.id, { visible: !layer.visible }));

    const lock = makeIconButton(layer.locked ? 'lock' : 'unlock', layer.locked ? 'Разблокировать слой' : 'Заблокировать слой');
    lock.dataset.layerControl = layer.id + '-locked';
    lock.setAttribute('aria-pressed', String(layer.locked));
    lock.classList.toggle('lock-off', !layer.locked);
    lock.addEventListener('click', () => commitLayer(layer.id, { locked: !layer.locked }));
    row.append(select, visibility, lock);
    return [...path.toReversed().flatMap(groupHeader), row];
  });
  layerList.replaceChildren(...emptyChildren(null), ...rows);
  if (focusKey) layerList.querySelector(`[data-layer-control="${focusKey}"]`)?.focus({ preventScroll: true });
  syncProperties();
}

function groupPath(groups, id) {
  return ancestors(groups, id).toReversed().map(parent => groups.get(parent).name).join(' / ');
}

function showGroupDialog(group = null) {
  cancelAnimationFrame(groupPreviewFrame);
  drawSurface();
  editedGroupId = group?.id ?? null;
  get('group-title').textContent = group ? 'Свойства группы' : 'Новая группа';
  const form = get('group-form');
  form.elements.namedItem('name').value = group?.name ?? 'Группа ' + (state().groups.length + 1);
  const parent = form.elements.namedItem('parent');
  const groups = groupMap(state().groups);
  parent.replaceChildren(new Option('Верхний уровень', ''), ...state().groups
    .filter(item => !group || !ancestors(groups, item.id).includes(group.id))
    .map(item => new Option(groupPath(groups, item.id), item.id)));
  parent.value = (group ? group.parentId : currentLayer().groupId) ?? '';
  parent.disabled = state().artboards.some(board => board.groupId === group?.id);
  form.elements.namedItem('blend').value = group?.blend ?? PASS_THROUGH;
  form.elements.namedItem('opacity').value = Math.round((group?.opacity ?? 1) * 100);
  const masks = form.elements.namedItem('mask-source');
  masks.replaceChildren(new Option('Без маски', 'none'));
  if (group?.mask) masks.add(new Option('Оставить текущую маску', 'keep'));
  if (selection) masks.add(new Option('Из выделения на холсте', 'selection'));
  for (const entry of state().selections) masks.add(new Option('Из выделения «' + entry.name + '»', entry.id));
  masks.value = group?.mask ? 'keep' : 'none';
  groupSelectionMask = null;
  syncGroupMask();
  syncGroupCompositing();
  get('group-dialog').showModal();
}

function groupCompositing() {
  const fields = get('group-form').elements;
  const blend = fields.namedItem('blend').value;
  const enabled = fields.namedItem('mask-enabled').checked;
  const mask = groupMaskDraft && enabled !== groupMaskDraft.enabled ? { ...groupMaskDraft, enabled } : groupMaskDraft;
  return { blend, opacity: blend === PASS_THROUGH ? 1 : fields.namedItem('opacity').valueAsNumber / 100, mask };
}

function syncGroupMask() {
  const form = get('group-form');
  const fields = form.elements;
  const source = fields.namedItem('mask-source').value;
  const group = state().groups.find(item => item.id === editedGroupId);
  const previous = group?.mask ?? null;
  const saved = state().selections.find(entry => entry.id === source);
  const bounds = source === 'selection' ? selection : saved?.mask;
  const previousPixels = previous ? previous.surface.width * previous.surface.height : 0;
  const fits = !bounds || hasRasterBudget(state(), bounds.width * bounds.height - previousPixels);
  const note = get('group-mask-error');
  note.hidden = fits;
  note.textContent = fits ? '' : 'Для этой маски недостаточно памяти проекта.';
  form.querySelector('button[type="submit"]').disabled = !fits;
  groupMaskDraft = source === 'keep' ? previous : null;
  if (fits && saved) groupMaskDraft = { x: saved.x, y: saved.y, surface: saved.mask, enabled: true };
  if (fits && source === 'selection' && selection) {
    groupSelectionMask ??= { x: selection.x, y: selection.y, surface: selectionMask(selection), enabled: true };
    groupMaskDraft = groupSelectionMask;
  }
  fields.namedItem('mask-enabled').checked = groupMaskDraft?.enabled ?? true;
  get('group-mask-toggle').hidden = !groupMaskDraft;
  const blendField = fields.namedItem('blend');
  const passThrough = Array.from(blendField.options).find(option => option.value === PASS_THROUGH);
  const artboard = state().artboards.some(board => board.groupId === group?.id);
  passThrough.disabled = Boolean(groupMaskDraft || group?.style || artboard);
  if (passThrough.disabled && blendField.value === PASS_THROUGH) blendField.value = 'source-over';
}

function syncGroupCompositing() {
  const { blend, opacity } = groupCompositing();
  const isolated = blend !== PASS_THROUGH;
  get('group-opacity-control').hidden = !isolated;
  get('group-opacity-value').textContent = Math.round(opacity * 100) + '%';
  get('group-scope').textContent = isolated ? 'Коррекции внутри группы действуют на её содержимое.' :
    'Коррекции могут действовать и на слои под группой.';
}

function updateGroup(id, changes) {
  commit(withGroup(state(), id, changes), 'Изменена группа слоёв');
}

function groupMaskUnavailable(group) {
  return group.mask.enabled ? 'Сначала покажите группу' : 'Сначала включите маску группы в её свойствах';
}

function requireGroupMask(group) {
  if (group.mask.enabled && !hiddenGroups(state().groups).has(group.id)) return true;
  status(groupMaskUnavailable(group));
  return false;
}

function finishGroupMask() {
  groupMaskTargetId = null;
  previewGroupMask = false;
  renderLayers();
  toolOptions();
  drawOverlay();
  status('Активный слой выбран для редактирования');
}

function selectGroupMask(group) {
  if (busy || gesture) return;
  if (group.id === groupMaskTargetId) {
    finishGroupMask();
    return;
  }
  const { width, height } = state();
  if (!group.mask && !hasRasterBudget(state(), width * height)) {
    status('Для маски группы недостаточно памяти проекта');
    return;
  }
  maskTargetId = null;
  groupMaskTargetId = group.id;
  previewGroupMask = false;
  currentTool = 'brush';
  maskPaint = 'hide';
  polygonDraft = null;
  cropDraft = null;
  if (group.mask) {
    renderLayers();
    toolOptions();
    drawOverlay();
    status(group.mask.enabled && !hiddenGroups(state().groups).has(group.id) ?
      'Редактирование маски группы «' + group.name + '»' : groupMaskUnavailable(group));
    return;
  }
  const mask = { x: 0, y: 0, surface: opaqueMask({ width, height }), enabled: true };
  const blend = isolatedGroup(group) ? group.blend : 'source-over';
  commit(withGroup(state(), group.id, { mask, blend }), 'Добавлена маска группы');
}

function renderGroup(group) {
  const row = document.createElement('div');
  row.className = 'group-row';
  row.classList.toggle('isolated', isolatedGroup(group));
  const title = document.createElement('span');
  title.className = 'group-title';
  title.textContent = group.name;
  title.title = isolatedGroup(group) ? `${group.name} · изолированная группа · ${Math.round(group.opacity * 100)}%` : group.name;
  const visibility = makeIconButton(group.visible ? 'eye' : 'eyeOff', group.visible ? 'Скрыть группу' : 'Показать группу');
  visibility.addEventListener('click', () => updateGroup(group.id, { visible: !group.visible }));
  const rename = makeIconButton('text', 'Свойства группы');
  rename.addEventListener('click', () => showGroupDialog(group));
  const style = makeIconButton('adjustment', 'Стиль группы');
  style.dataset.layerControl = 'group-style-' + group.id;
  style.classList.toggle('group-style-present', Object.values(group.style ?? {}).some(activeStyle));
  style.addEventListener('click', () => {
    if (!busy && !gesture) showStyle(group.style, group.id);
  });
  const mask = makeIconButton('mask', group.mask ? 'Рисовать по маске группы' : 'Добавить маску группы');
  mask.dataset.layerControl = 'group-mask-' + group.id;
  mask.classList.toggle('group-mask-present', Boolean(group.mask?.enabled));
  mask.setAttribute('aria-pressed', String(group.id === groupMaskTargetId));
  mask.addEventListener('click', () => selectGroupMask(group));
  const ungroup = makeIconButton('group', 'Разгруппировать слои');
  ungroup.addEventListener('click', () => {
    commit(dissolveGroup(state(), group), 'Группа раскрыта');
  });
  const orderButtons = [-1, 1].map(direction => {
    const next = moveGroup(state(), group.id, direction);
    const button = makeIconButton(direction > 0 ? 'up' : 'down',
      direction > 0 ? 'Поднять группу' : 'Опустить группу');
    button.disabled = next === state();
    button.addEventListener('click', () => {
      if (!busy && !gesture) commit(moveGroup(state(), group.id, direction), 'Группа перемещена');
    });
    return button;
  });
  row.append(title, ...orderButtons, mask, style, visibility, rename, ungroup);
  return row;
}

get('group-form').addEventListener('input', event => {
  if (!['blend', 'opacity', 'mask-source', 'mask-enabled'].includes(event.target.name)) return;
  if (event.target.name === 'mask-source') syncGroupMask();
  syncGroupCompositing();
  if (editedGroupId === null) return;
  cancelAnimationFrame(groupPreviewFrame);
  groupPreviewFrame = requestAnimationFrame(() => {
    if (!get('group-dialog').open) return;
    const options = groupCompositing();
    renderPreview({ ...state(), groups: state().groups.map(group =>
      group.id === editedGroupId ? { ...group, ...options } : group) });
  });
});

get('group-dialog').addEventListener('close', () => {
  if (get('group-dialog').open) return;
  cancelAnimationFrame(groupPreviewFrame);
  groupMaskDraft = null;
  groupSelectionMask = null;
  drawSurface();
});

get('group-form').addEventListener('submit', event => {
  event.preventDefault();
  const { groups, activeId } = state();
  const data = new FormData(event.target);
  const name = data.get('name').trim();
  const parentId = data.get('parent') || null;
  if (!name) return;
  const settings = groupCompositing();
  get('group-dialog').close();
  if (editedGroupId !== null) {
    commit(updateGroupTree(state(), editedGroupId, name, parentId, settings), 'Изменены свойства группы');
    return;
  }
  if (groups.length >= 100 || currentLayer().locked) return;
  let number = 1;
  while (groups.some(group => group.id === String(number))) number++;
  const id = String(number);
  const next = placeInGroup({ ...state(), groups: [...groups, { id, name, visible: true, parentId, ...settings }] }, activeId, id);
  commit(next, 'Создана группа слоёв');
});

function center(scale) {
  const { width, height } = state();
  view = { scale, x: (viewport.clientWidth - width * scale) / 2, y: (viewport.clientHeight - height * scale) / 2 };
}

function fit() {
  const { width, height } = state();
  const roomX = Math.max(1, viewport.clientWidth - 64);
  const roomY = Math.max(1, viewport.clientHeight - 64);
  center(Math.min(1, roomX / width, roomY / height));
  viewFitted = true;
  positionCanvas();
}

function zoom(factor, x = viewport.clientWidth / 2, y = viewport.clientHeight / 2) {
  const scale = Math.max(Math.min(.025, view.scale), Math.min(16, view.scale * factor));
  const ratio = scale / view.scale;
  view = { scale, x: x - (x - view.x) * ratio, y: y - (y - view.y) * ratio };
  viewFitted = false;
  positionCanvas();
}

function positionCanvas() {
  surface.style.width = state().width * view.scale + 'px';
  surface.style.height = state().height * view.scale + 'px';
  surface.style.left = view.x + 'px';
  surface.style.top = view.y + 'px';
  const percent = view.scale * 100;
  get('zoom-value').textContent = (percent < 10 ? Number(percent.toFixed(1)) : Math.round(percent)) + '%';
  drawOverlay();
}

function drawSurface() {
  if (surface.width !== state().width) surface.width = state().width;
  if (surface.height !== state().height) surface.height = state().height;
  const liveRaster = gesture?.type === 'stroke' ? gesture.raster :
    gesture?.type === 'clone' ? gesture.layer.surface : null;
  renderPreview(state(), surface, liveRaster);
}

function boxBetween(a, b) {
  const x = Math.floor(Math.min(a.x, b.x));
  const y = Math.floor(Math.min(a.y, b.y));
  return { x, y, width: Math.ceil(Math.max(a.x, b.x)) - x, height: Math.ceil(Math.max(a.y, b.y)) - y };
}

function drawOverlay() {
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  const width = Math.max(1, Math.round(viewport.clientWidth * dpr));
  const height = Math.max(1, Math.round(viewport.clientHeight * dpr));
  if (overlay.width !== width) overlay.width = width;
  if (overlay.height !== height) overlay.height = height;
  const context = overlay.getContext('2d');
  context.setTransform(dpr, 0, 0, dpr, 0, 0);
  context.clearRect(0, 0, width / dpr, height / dpr);
  if (get('timeline-dialog').open) return;
  context.translate(view.x, view.y);
  context.scale(view.scale, view.scale);
  context.save();
  context.beginPath();
  context.rect(0, 0, state().width, state().height);
  context.clip();
  const group = previewGroupMask && !compositionDialog.hasAttribute('data-preview') ? groupMaskTarget() : null;
  if (group) drawGroupMaskPreview(context, group.mask);
  if (grid.visible && grid.step * view.scale >= 6) drawGrid(context);
  if ((grid.guidesVisible && state().guides.length) || gesture?.type === 'guide') drawGuides(context);
  if (state().artboards.length) {
    context.save();
    context.strokeStyle = '#b1c8f4';
    context.lineWidth = 1 / view.scale;
    context.setLineDash([4 / view.scale, 4 / view.scale]);
    for (const { x, y, width, height } of state().artboards) context.strokeRect(x, y, width, height);
    context.restore();
  }
  if (['shape', 'raster-drag'].includes(gesture?.type)) {
    context.globalAlpha = .58;
    const draw = paint => {
      if (gesture.type === 'shape') {
        const box = boxBetween(gesture.start, gesture.last);
        drawFigure(paint, newFigure(box), box.x, box.y);
      } else {
        drawRasterDrag(paint, gesture.start, gesture.last);
      }
    };
    if (selection?.mask) {
      selectionPreview ??= canvas(width, height);
      if (selectionPreview.width !== width) selectionPreview.width = width;
      if (selectionPreview.height !== height) selectionPreview.height = height;
      const paint = selectionPreview.getContext('2d');
      paint.clearRect(0, 0, width, height);
      paint.save();
      paint.setTransform(context.getTransform());
      draw(paint);
      paint.globalCompositeOperation = 'destination-in';
      drawSelectionMask(paint, selection);
      paint.restore();
      context.resetTransform();
      context.drawImage(selectionPreview, 0, 0);
    } else {
      if (selection) {
        selectionPath(context, selection);
        context.clip();
      }
      draw(context);
    }
  }
  context.restore();
  const frame = currentTool === 'crop' ? pendingCropFrame() : null;
  const sizeLabel = get('crop-dimensions');
  sizeLabel.textContent = frame ? `${frame.width} × ${frame.height} px` : '';
  action('crop-apply').disabled = !frame;
  if (frame) {
    context.beginPath();
    context.rect(0, 0, state().width, state().height);
    context.rect(frame.x, frame.y, frame.width, frame.height);
    context.fillStyle = '#101317b3';
    context.fill('evenodd');
    context.strokeStyle = '#a1f4da';
    context.lineWidth = 1 / view.scale;
    context.strokeRect(frame.x, frame.y, frame.width, frame.height);
  }
  if (gesture?.type === 'move' && gesture.layers.length > 1) {
    const moved = new Set(gesture.layers.map(layer => layer.id));
    context.lineWidth = 1 / view.scale;
    context.strokeStyle = '#a1f4da';
    for (const layer of state().layers) {
      if (!moved.has(layer.id)) continue;
      const { left, top, right, bottom } = layerBounds(layer);
      context.strokeRect(left, top, right - left, bottom - top);
    }
  }
  if (currentTool === 'transform') {
    if (transformMode.value === 'warp') {
      const layer = warpableLayer();
      if (layer) drawWarpFrame(context, layer);
    } else if (transformableLayer()) drawTransformFrame(context);
  }
  const box = gesture?.type === 'marquee' ? gestureSelection(gesture) : selection;
  if (box?.width && box.height) {
    if (box.kind === 'combined' || box.mask) {
      if (!selectionTints.has(box)) {
        const tint = canvas(box.width, box.height);
        const paint = tint.getContext('2d');
        paint.save();
        paint.translate(-box.x, -box.y);
        drawSelectionMask(paint, box);
        paint.restore();
        paint.globalCompositeOperation = 'source-in';
        paint.fillStyle = '#63e8c344';
        paint.fillRect(0, 0, box.width, box.height);
        selectionTints.set(box, tint);
      }
      context.drawImage(selectionTints.get(box), box.x, box.y);
    } else {
      selectionPath(context, box);
      context.lineWidth = 1 / view.scale;
      context.strokeStyle = '#1b2327';
      context.stroke();
      context.strokeStyle = '#e5fff5';
      context.setLineDash([4 / view.scale, 4 / view.scale]);
      context.stroke();
      context.setLineDash([]);
    }
  }
  if (polygonDraft?.length) {
    context.beginPath();
    context.moveTo(polygonDraft[0].x, polygonDraft[0].y);
    for (const point of polygonDraft.slice(1)) context.lineTo(point.x, point.y);
    if (cursorPoint) {
      const point = clampPoint(cursorPoint);
      context.lineTo(point.x, point.y);
    }
    context.lineWidth = 2 / view.scale;
    context.strokeStyle = '#152725';
    context.stroke();
    context.lineWidth = 1 / view.scale;
    context.strokeStyle = '#d0ffef';
    context.stroke();
    context.fillStyle = '#a1f4da';
    for (const point of polygonDraft) context.fillRect(point.x - 2 / view.scale, point.y - 2 / view.scale, 4 / view.scale, 4 / view.scale);
  }
  if (tools[currentTool].sampled && cloneOrigin) {
    const origin = gesture?.type === 'clone' && cursorPoint ?
      { x: cursorPoint.x - gesture.offset.x, y: cursorPoint.y - gesture.offset.y } : cloneOrigin;
    const radius = 6 / view.scale;
    context.beginPath();
    context.moveTo(origin.x - radius, origin.y);
    context.lineTo(origin.x + radius, origin.y);
    context.moveTo(origin.x, origin.y - radius);
    context.lineTo(origin.x, origin.y + radius);
    context.lineWidth = 1.5 / view.scale;
    context.strokeStyle = '#a1f4da';
    context.stroke();
  }
  if (cursorPoint && !spaceHeld && (!gesture || ['stroke', 'clone'].includes(gesture.type)) &&
      (['brush', 'eraser', 'spot'].includes(currentTool) || tools[currentTool].sampled || tools[currentTool].tonal) &&
      inDocument(cursorPoint)) {
    context.beginPath();
    const diameter = gesture?.type === 'stroke' ? gesture.settings.size * gesture.last.pressure : Number(size.value);
    context.arc(cursorPoint.x, cursorPoint.y, diameter / 2, 0, Math.PI * 2);
    context.lineWidth = 2 / view.scale;
    context.strokeStyle = '#111b';
    context.stroke();
    context.lineWidth = 1 / view.scale;
    context.strokeStyle = '#fff';
    context.stroke();
  }
  if (grid.rulers) {
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawRulers(context, width / dpr, height / dpr);
  }
}

function drawGroupMaskPreview(context, mask) {
  const { width, height } = state();
  context.save();
  context.drawImage(mask.surface, mask.x, mask.y);
  context.globalCompositeOperation = 'source-in';
  context.fillStyle = '#fff';
  context.fillRect(0, 0, width, height);
  context.globalCompositeOperation = 'destination-over';
  context.fillStyle = '#000';
  context.fillRect(0, 0, width, height);
  context.restore();
}

function drawGrid(context) {
  const { width, height } = state();
  context.beginPath();
  for (let x = grid.step; x < width; x += grid.step) {
    context.moveTo(x, 0);
    context.lineTo(x, height);
  }
  for (let y = grid.step; y < height; y += grid.step) {
    context.moveTo(0, y);
    context.lineTo(width, y);
  }
  context.strokeStyle = '#b5eaff6b';
  context.lineWidth = 1 / view.scale;
  context.stroke();
}

function drawGuides(context) {
  const { width, height, guides } = state();
  const dragging = gesture?.type === 'guide' ? gesture : null;
  context.beginPath();
  function path({ axis, position }) {
    const vertical = axis === 'x';
    context.moveTo(vertical ? position : 0, vertical ? 0 : position);
    context.lineTo(vertical ? position : width, vertical ? height : position);
  }
  if (grid.guidesVisible) for (const line of guides) if (line !== dragging?.original) path(line);
  context.lineWidth = 1 / view.scale;
  context.strokeStyle = '#56d9ff';
  context.stroke();
  if (dragging?.position != null) {
    context.beginPath();
    path(dragging);
    context.lineWidth = 2 / view.scale;
    context.stroke();
  }
}

function drawRulers(context, width, height) {
  context.fillStyle = '#272d35';
  context.fillRect(0, 0, width, rulerSize);
  context.fillRect(0, rulerSize, rulerSize, height - rulerSize);
  context.strokeStyle = '#626c76';
  context.fillStyle = '#e0e9ef';
  context.font = '10px "Segoe UI", sans-serif';
  context.lineWidth = 1;
  const interval = 8 / view.scale;
  const decade = 10 ** Math.floor(Math.log10(interval));
  const step = [1, 2, 5, 10].find(factor => factor * decade >= interval) * decade;
  function ticks(axis, length, canvasLength) {
    const origin = view[axis];
    const first = Math.max(0, Math.ceil((rulerSize - origin) / (step * view.scale)));
    const last = Math.min(Math.floor(canvasLength / step), Math.floor((length - origin) / (step * view.scale)));
    context.save();
    if (axis === 'y') {
      context.translate(0, length);
      context.rotate(-Math.PI / 2);
    }
    context.beginPath();
    for (let index = first; index <= last; index++) {
      const location = origin + index * step * view.scale;
      const position = Math.round(axis === 'x' ? location : length - location) + .5;
      const major = index % 5 === 0;
      context.moveTo(position, rulerSize);
      context.lineTo(position, rulerSize - (major ? 8 : 4));
      if (major) context.fillText(String(index * step), position + 2, 11);
    }
    context.stroke();
    context.restore();
  }
  ticks('x', width, state().width);
  ticks('y', height, state().height);
  context.fillStyle = '#303942';
  context.fillRect(0, 0, rulerSize, rulerSize);
}

function transformableLayer() {
  const layer = currentLayer();
  return !layer.locked && visibleLayer(layer) &&
    (!layer.adjustment || (layer.mask && layer.maskEnabled) || layer.vectorMask?.enabled) ? layer : null;
}

function warpableLayer() {
  const layer = transformableLayer();
  return layer && !layer.adjustment && !layer.text && !layer.figure && !layer.embedded && !layer.vectorMask ?
    layer : null;
}

function drawWarpFrame(context, layer) {
  const corners = warpDraft?.layer === layer ? warpDraft.corners : warpCorners();
  const projection = warpProjection(corners);
  const matrix = layerMatrix(layer);
  const { width, height } = layer.surface;
  const display = ({ x, y }) => mapPoint(matrix, x * width, y * height);
  const project = (x, y) => display(projectPoint(projection, x, y));
  const handles = corners.map(display);
  context.strokeStyle = '#a1f4da';
  context.lineWidth = 1 / view.scale;
  context.beginPath();
  const segment = (first, last) => {
    context.moveTo(first.x, first.y);
    context.lineTo(last.x, last.y);
  };
  for (let index = 0; index < 4; index++) segment(handles[index], handles[(index + 1) % 4]);
  for (const part of [1 / 3, 2 / 3]) {
    segment(project(part, 0), project(part, 1));
    segment(project(0, part), project(1, part));
  }
  context.stroke();
  for (const { x, y } of handles) {
    const radius = 4.5 / view.scale;
    context.fillStyle = '#21282e';
    context.fillRect(x - radius, y - radius, radius * 2, radius * 2);
    context.strokeRect(x - radius, y - radius, radius * 2, radius * 2);
  }
}

function startWarp(point) {
  const layer = warpableLayer();
  if (!layer) return;
  const corners = warpDraft?.layer === layer ? warpDraft.corners : warpCorners();
  const matrix = layerMatrix(layer);
  const { width, height } = layer.surface;
  let corner = -1;
  let distance = 9 / view.scale;
  for (const [index, { x, y }] of corners.entries()) {
    const handle = mapPoint(matrix, x * width, y * height);
    const next = Math.hypot(handle.x - point.x, handle.y - point.y);
    if (next <= distance) {
      corner = index;
      distance = next;
    }
  }
  if (corner < 0) return;
  const inverse = inverseMatrix(matrix);
  const start = mapPoint(inverse, point.x, point.y);
  gesture = { type: 'warp', layer, corner, inverse, start, corners, previousDraft: warpDraft };
}

function moveWarp(point) {
  const { layer, corner, inverse, start, corners } = gesture;
  const next = mapPoint(inverse, point.x, point.y);
  const origin = corners[corner];
  const updated = moveWarpCorner(warpDraft?.layer === layer ? warpDraft.corners : corners, corner, {
    x: origin.x + (next.x - start.x) / layer.surface.width,
    y: origin.y + (next.y - start.y) / layer.surface.height,
  });
  warpDraft = { layer, corners: updated };
}

function resetWarp() {
  warpDraft = null;
  toolOptions();
  drawOverlay();
}

async function applyWarp() {
  const layer = warpableLayer();
  if (!layer || warpDraft?.layer !== layer || !changedWarpCorners(warpDraft.corners)) return;
  const previous = state();
  const draft = warpDraft;
  if (!canEditLinearPixels(previous, layer)) {
    const pixels = warpLayerRasters(layer, draft.corners);
    warpDraft = null;
    commit(withLayer(previous, layer.id, pixels), 'Деформация слоя');
    return;
  }
  busy = true;
  try {
    const next = await warpLinearLayer(previous, layer, draft.corners, linearPreview.yieldFrame);
    if (state() !== previous || warpDraft !== draft || next === previous) return;
    warpDraft = null;
    commit(next, 'Деформация слоя');
  } catch (error) {
    status(error.message);
  } finally {
    busy = false;
  }
}

transformMode.addEventListener('change', resetWarp);

function drawTransformFrame(context) {
  const { corners, handles, top } = transformHandles(currentLayer(), 25 / view.scale);
  const rotate = handles[0];
  const radius = 4.5 / view.scale;
  context.lineWidth = 1 / view.scale;
  context.strokeStyle = '#a1f4da';
  context.fillStyle = '#21282e';
  context.beginPath();
  context.moveTo(corners[0].x, corners[0].y);
  for (const corner of corners.slice(1)) context.lineTo(corner.x, corner.y);
  context.closePath();
  context.moveTo(top.x, top.y);
  context.lineTo(rotate.x, rotate.y);
  context.stroke();
  for (const handle of handles) {
    context.beginPath();
    if (handle.kind === 'rotate') context.arc(handle.x, handle.y, radius + 1 / view.scale, 0, 2 * Math.PI);
    else context.rect(handle.x - radius, handle.y - radius, radius * 2, radius * 2);
    context.fill();
    context.stroke();
  }
}

function startTransform(point) {
  const layer = transformableLayer();
  if (!layer) {
    status('Для рамки выберите видимый незаблокированный слой');
    return;
  }
  const frame = transformHandles(layer, 25 / view.scale);
  const radius = 9 / view.scale;
  const handle = frame.handles.find(item => Math.hypot(item.x - point.x, item.y - point.y) <= radius);
  if (handle) {
    gesture = { type: 'transform', layer, frame, handle, start: point, previous: state() };
  } else {
    const local = mapPoint(inverseMatrix(frame.matrix), point.x, point.y);
    if (local.x >= 0 && local.y >= 0 && local.x <= layer.surface.width && local.y <= layer.surface.height) {
      beginLayerMove([layer], point);
    }
  }
}

let viewFrame = 0;
function resize() {
  cancelAnimationFrame(viewFrame);
  viewFrame = requestAnimationFrame(() => {
    if (viewFitted) fit();
    else positionCanvas();
  });
}
new ResizeObserver(resize).observe(viewport);

function refresh() {
  if (warpDraft?.layer !== currentLayer()) warpDraft = null;
  if (!groupMaskTarget()) {
    groupMaskTargetId = null;
    previewGroupMask = false;
  }
  get('document-name').textContent = state().name;
  action('update-nested').hidden = !nestedTarget;
  get('document-size').textContent = `${state().width} × ${state().height} px`;
  linearToggle.setAttribute('aria-pressed', String(Boolean(state().linearRgb)));
  syncGridButton();
  renderDocumentTabs();
  action('undo').disabled = !history.past.length;
  action('redo').disabled = !history.future.length;
  renderHistory();
  renderLayers();
  toolOptions();
  drawSurface();
  positionCanvas();
}

function commit(next, message) {
  if (gesture) return;
  history.commit(normalizeClipping(next), state(), message);
  refresh();
  scheduleDraft();
  if (message) status(message);
}

function commitLayer(id, changes) {
  commit(withLayer(state(), id, changes));
}

function requireEditable(target = 'surface') {
  if (currentLayer().locked) {
    status('Слой заблокирован');
    return false;
  }
  if (!visibleLayer(currentLayer())) {
    status('Сначала покажите активный слой');
    return false;
  }
  if (target === 'surface' && (currentLayer().text || currentLayer().figure || currentLayer().adjustment || currentLayer().embedded)) {
    status(currentLayer().adjustment ? 'Для рисования выберите маску или растровый слой' :
      'Для работы с пикселями растеризуйте активный слой');
    return false;
  }
  if (target === 'mask' && !currentLayer().maskEnabled) {
    status('Сначала включите маску');
    return false;
  }
  return true;
}

function newLayer() {
  const { width, height, layers } = state();
  if (!canAddLayer(state(), width * height)) return;
  let number = layers.length + 1;
  while (layers.some(layer => layer.name === `Слой ${number}`)) number++;
  const layer = createLayer(`Слой ${number}`, canvas(width, height));
  commit(insertLayer(state(), layer), 'Добавлен слой');
}

function duplicateLayer() {
  const layer = currentLayer();
  if (!canAddLayer(state(), rasterPixels(layer))) return;
  // The backing canvas can be shared until either layer receives a pixel edit.
  const copy = createLayer(layer.name.slice(0, 92) + ' (копия)', layer.surface, {
    x: layer.x, y: layer.y, opacity: layer.opacity, visible: layer.visible, blend: layer.blend,
    mask: layer.mask, maskEnabled: layer.maskEnabled, vectorMask: layer.vectorMask,
    clipped: layer.clipped,
    rotation: layer.rotation, scale: layer.scale, scaleY: layer.scaleY, skew: layer.skew,
    text: layer.text,
    figure: layer.figure,
    flipX: layer.flipX, flipY: layer.flipY,
    adjustment: layer.adjustment,
    embedded: layer.embedded,
    sourceProfile: layer.sourceProfile,
    sourceRaster: layer.sourceRaster,
    channelCorrections: layer.channelCorrections,
    style: layer.style,
    filters: layer.filters,
  });
  const next = insertLayer(state(), copy);
  if (copy.embedded?.project) {
    try { projectBlob(next); } catch (error) { status(error.message); return; }
  }
  commit(next, 'Слой дублирован');
}

function deleteLayer() {
  const layer = currentLayer();
  if (state().layers.length <= 1 || layer.locked) return;
  const index = state().layers.indexOf(layer);
  const layers = state().layers.filter(item => item !== layer);
  commit({ ...state(), layers, activeId: layers[Math.min(index, layers.length - 1)].id }, 'Слой удалён');
}

function reorder(delta) {
  const layer = currentLayer();
  const layers = [...state().layers];
  const index = layers.indexOf(layer);
  const target = index + delta;
  if (layers[target]?.groupId !== layer.groupId) return;
  [layers[index], layers[target]] = [layers[target], layers[index]];
  commit({ ...state(), layers }, 'Порядок слоёв обновлён');
}

function historyStep(direction) {
  if (gesture || action(direction).disabled) return;
  jumpHistory(history.past.length + (direction === 'undo' ? -1 : 1));
}

function jumpHistory(index) {
  if (gesture || busy || index === history.past.length) return;
  const { width, height } = state();
  while (history.past.length > index) history.undo();
  while (history.past.length < index) history.redo();
  selection = null;
  polygonDraft = null;
  cropDraft = null;
  if (!paintingMask()) maskTargetId = null;
  if (width !== state().width || height !== state().height) fit();
  if (width !== state().width || height !== state().height) cloneOrigin = null;
  refresh();
  scheduleDraft();
  status('Восстановлено состояние: ' + history.labels[index]);
}

function renderHistory() {
  const buttons = history.labels.map((label, index) => {
    const button = document.createElement('button');
    button.textContent = label;
    if (index === history.past.length) button.setAttribute('aria-current', 'step');
    button.addEventListener('click', () => jumpHistory(index));
    return button;
  });
  get('history-list').replaceChildren(...buttons);
}

function editPixels(operation, message, target = 'surface') {
  if (!requireEditable(target)) return false;
  const layer = editableCopy(state(), target);
  if (operation(layer) === false) return false;
  commit(withLayer(state(), layer.id, { [target]: layer[target] }), message);
  return true;
}

function readAdjustment() {
  const value = key => Number(adjustmentForm.elements.namedItem(key).value);
  return {
    ...Object.fromEntries(adjustmentKeys.map(key => [key, value(key)])),
    levels: Object.fromEntries(levelKeys.map(key => [key, value(key)])),
    curve: curveKeys.map(value),
    channels: Object.fromEntries(rgbChannels.map(key =>
      [key, channelFields[key].map(({ input }) => Number(input.value))])),
    hsl: {
      range: adjustmentForm.elements.namedItem('hsl-range').value,
      ...Object.fromEntries(hslKeys.map(key => [key, value('hsl-' + key)])),
    },
    balance: {
      range: adjustmentForm.elements.namedItem('balance-range').value,
      preserve: adjustmentForm.elements.namedItem('balance-preserve').checked,
      ...Object.fromEntries(balanceNumbers.map(key => [key, value('balance-' + key)])),
    },
  };
}

function previewAdjustment() {
  if (!adjustmentDialog.open || !adjustmentDraft) return;
  const adjustment = readAdjustment();
  for (const key of hslKeys) get('hsl-' + key + '-value').textContent =
    String(adjustment.hsl[key]) + (key === 'hue' ? '°' : '');
  for (const key of balanceNumbers) get('balance-' + key + '-value').textContent = adjustment.balance[key];
  for (const key of [...adjustmentKeys, ...levelKeys, ...curveKeys]) {
    get('adjust-' + key + '-value').textContent = adjustmentForm.elements.namedItem(key).value;
  }
  for (const fields of Object.values(channelFields)) {
    for (const { input, output } of fields) output.textContent = input.value;
  }
  const [shadows, midtones, highlights] = adjustment.curve;
  get('curve-preview').setAttribute('points',
    `0,255 64,${255 - shadows} 128,${255 - midtones} 192,${255 - highlights} 255,0`);
  cancelAnimationFrame(adjustmentFrame);
  adjustmentFrame = requestAnimationFrame(() => {
    if (!adjustmentDialog.open || !adjustmentDraft) return;
    const { layer, creating } = adjustmentDraft;
    const preview = creating ? insertLayer(state(), { ...layer, adjustment }) :
      withLayer(state(), layer.id, { adjustment });
    renderPreview(preview);
  });
}

function showAdjustmentDialog(creating) {
  const { width, height } = state();
  if (creating ? !canAddLayer(state(), width * height) : (!currentLayer().adjustment || currentLayer().locked)) return;
  const adjustment = { brightness: 0, contrast: 0, saturation: 0 };
  const layer = creating ? createLayer('Цветокоррекция', canvas(width, height), { adjustment }) : currentLayer();
  adjustmentDraft = { creating, layer };
  for (const key of adjustmentKeys) adjustmentForm.elements.namedItem(key).value = layer.adjustment[key];
  const { levels = neutralLevels, curve = neutralCurve } = layer.adjustment;
  for (const key of levelKeys) adjustmentForm.elements.namedItem(key).value = levels[key];
  curveKeys.forEach((key, index) => { adjustmentForm.elements.namedItem(key).value = curve[index]; });
  for (const key of rgbChannels) {
    channelFields[key].forEach(({ input }, index) => {
      input.value = (layer.adjustment.channels?.[key] ?? neutralCurve)[index];
    });
  }
  const hsl = layer.adjustment.hsl ?? neutralHsl;
  for (const key of ['range', ...hslKeys]) adjustmentForm.elements.namedItem('hsl-' + key).value = hsl[key];
  const balance = layer.adjustment.balance ?? neutralBalance;
  for (const key of ['range', ...balanceNumbers]) adjustmentForm.elements.namedItem('balance-' + key).value = balance[key];
  adjustmentForm.elements.namedItem('balance-preserve').checked = balance.preserve;
  adjustmentDialog.showModal();
  previewAdjustment();
}

adjustmentForm.addEventListener('input', event => {
  const black = adjustmentForm.elements.namedItem('black');
  const white = adjustmentForm.elements.namedItem('white');
  if (Number(black.value) >= Number(white.value)) {
    if (event.target === black) black.value = Number(white.value) - 1;
    else white.value = Number(black.value) + 1;
  }
  previewAdjustment();
});
adjustmentForm.addEventListener('submit', event => {
  event.preventDefault();
  if (!adjustmentDraft) return;
  const { layer, creating } = adjustmentDraft;
  const adjustment = readAdjustment();
  adjustmentDialog.close();
  if (creating) {
    commit(insertLayer(state(), { ...layer, adjustment }), 'Добавлен корректирующий слой');
  } else if (adjustmentKeys.some(key => adjustment[key] !== layer.adjustment[key]) ||
      levelKeys.some(key => adjustment.levels[key] !== (layer.adjustment.levels ?? neutralLevels)[key]) ||
      adjustment.curve.some((value, index) => value !== (layer.adjustment.curve ?? neutralCurve)[index]) ||
      rgbChannels.some(key => adjustment.channels[key].some((value, index) =>
        value !== (layer.adjustment.channels?.[key] ?? neutralCurve)[index])) ||
      ['range', ...hslKeys].some(key => adjustment.hsl[key] !== (layer.adjustment.hsl ?? neutralHsl)[key]) ||
      Object.keys(neutralBalance).some(key => adjustment.balance[key] !== (layer.adjustment.balance ?? neutralBalance)[key])) {
    commit(withLayer(state(), layer.id, { adjustment }), 'Коррекция слоя обновлена');
  }
});
adjustmentDialog.addEventListener('close', () => {
  if (adjustmentDialog.open) return;
  adjustmentDraft = null;
  cancelAnimationFrame(adjustmentFrame);
  drawSurface();
});

function showTextDialog(point) {
  const layer = point ? null : currentLayer();
  if (layer && (!layer.text || layer.locked)) return;
  textDraft = point ? { point } : { id: layer.id };
  const text = layer?.text ?? { content: '', font: TEXT_FONTS[0], size: 48, color: '#ffffff', bold: false };
  for (const key of ['content', 'font', 'size', 'color']) {
    textForm.elements.namedItem(key).value = text[key];
  }
  textForm.elements.namedItem('bold').checked = text.bold;
  get('text-title').textContent = point ? 'Новый текстовый слой' : 'Изменить текстовый слой';
  get('submit-text').textContent = point ? 'Добавить' : 'Применить';
  get('text-error').hidden = true;
  textDialog.showModal();
}

function textError(message) {
  const error = get('text-error');
  error.textContent = message;
  error.hidden = false;
}

function readFilters() {
  return {
    enabled: filtersForm.elements.namedItem('enabled').checked,
    ...Object.fromEntries(filterKeys.map(name => [name, Number(filtersForm.elements.namedItem(name).value)])),
  };
}

function previewFilters() {
  const filters = readFilters();
  for (const key of filterKeys) get('filter-' + key).textContent = filters[key];
  cancelAnimationFrame(filtersPreviewFrame);
  filtersPreviewFrame = requestAnimationFrame(() => {
    if (filtersDialog.open) renderPreview(withLayer(state(), state().activeId, { filters }), surface, filters);
  });
}

function showLayerFilters() {
  const layer = currentLayer();
  if (layer.locked || layer.adjustment) return;
  const filters = layer.filters ?? defaultFilters;
  filtersForm.elements.namedItem('enabled').checked = filters.enabled;
  for (const key of filterKeys) filtersForm.elements.namedItem(key).value = filters[key];
  filtersDialog.showModal();
  previewFilters();
}

filtersForm.addEventListener('input', previewFilters);
filtersForm.addEventListener('submit', event => {
  event.preventDefault();
  const layer = currentLayer();
  const values = readFilters();
  if (layer.locked || layer.adjustment || !validFilters(values)) return;
  const filters = filterKeys.some(key => values[key]) ? values : null;
  filtersDialog.close();
  if (JSON.stringify(filters) !== JSON.stringify(layer.filters)) {
    commit(withLayer(state(), layer.id, { filters }), filters ? 'Фильтры слоя обновлены' : 'Фильтры слоя удалены');
  }
});
filtersDialog.addEventListener('close', () => {
  if (filtersDialog.open) return;
  cancelAnimationFrame(filtersPreviewFrame);
  drawSurface();
});

function setStyleFields() {
  const type = styleSelect.value;
  const effect = styleDraft[type] ?? styleDefaults[type];
  for (const section of styleForm.querySelectorAll('[data-style-field]')) {
    section.hidden = !Object.hasOwn(effect, section.dataset.styleField);
  }
  const bevel = type === 'bevel';
  get('style-color-label').textContent = bevel ? 'Цвет света' : (type === 'gradient' ? 'Начальный цвет' : 'Цвет');
  get('style-end-color-label').textContent = bevel ? 'Цвет тени' : 'Конечный цвет';
  get('style-angle-label').textContent = bevel ? 'Направление света' : 'Угол';
  get('style-size-label').textContent = bevel ? 'Ширина скоса' : 'Толщина';
  for (const [key, value] of Object.entries(effect)) {
    if (key === 'enabled') styleField(key).checked = value;
    else styleField(key).value = value;
  }
}

function stylesMatch(original, current) {
  return styleNames.every(type => {
    const defaults = styleDefaults[type];
    const first = original?.[type] ?? defaults;
    const second = current?.[type] ?? defaults;
    return Object.keys(defaults).every(key => first[key] === second[key]);
  });
}

function previewStyle() {
  const effect = styleDraft[styleSelect.value] ?? styleDefaults[styleSelect.value];
  const units = { opacity: '%', blur: ' px', angle: '°', size: ' px', depth: '%', elevation: '°', offsetX: ' px', offsetY: ' px' };
  for (const [key, unit] of Object.entries(units)) {
    if (effect[key] !== undefined) get('style-' + key).textContent = effect[key] + unit;
  }
  const enabled = Array.from(styleSelect.options).filter(option => activeStyle(styleDraft[option.value])).map(option => option.text);
  get('style-active').textContent = enabled.length ? 'Применяются: ' + enabled.join(', ') : 'Эффекты выключены';
  cancelAnimationFrame(stylePreviewFrame);
  stylePreviewFrame = requestAnimationFrame(() => {
    if (!styleDialog.open) return;
    const style = Object.keys(styleDraft).length ? styleDraft : null;
    renderPreview(installedStyle(style), surface, style);
  });
}

function styledGroup() {
  return state().groups.find(group => group.id === styledGroupId);
}

function installedStyle(style) {
  const group = styledGroup();
  if (!group) return withLayer(state(), state().activeId, { style });
  const blend = style && !isolatedGroup(group) ? 'source-over' : group.blend;
  return withGroup(state(), group.id, { style, blend });
}

function showStyle(style, groupId = null) {
  styledGroupId = groupId;
  styleDraft = { ...style };
  get('style-title').textContent = groupId === null ? 'Стиль слоя' : 'Стиль группы';
  get('group-style-note').hidden = groupId === null || isolatedGroup(styledGroup());
  styleSelect.value = styleNames.find(type => styleDraft[type]?.enabled) ??
    styleNames.find(type => styleDraft[type]) ?? styleNames[0];
  setStyleFields();
  styleDialog.showModal();
  previewStyle();
}

function showLayerStyle() {
  const layer = currentLayer();
  if (!layer.locked && !layer.adjustment) showStyle(layer.style);
}

styleForm.addEventListener('input', event => {
  const type = styleSelect.value;
  if (event.target === styleSelect) setStyleFields();
  else {
    const defaults = styleDefaults[type];
    const effect = Object.fromEntries(Object.entries(defaults).map(([key, value]) => {
      const field = styleField(key);
      return [key, typeof value === 'boolean' ? field.checked :
        typeof value === 'number' ? field.valueAsNumber : field.value];
    }));
    if (Object.entries(defaults).every(([key, value]) => effect[key] === value)) delete styleDraft[type];
    else styleDraft[type] = effect;
  }
  previewStyle();
});
styleForm.addEventListener('submit', event => {
  event.preventDefault();
  const group = styledGroup();
  const target = styledGroupId === null ? currentLayer() : group;
  const style = Object.keys(styleDraft).length ? styleDraft : null;
  if (!target || target.locked || target.adjustment || (style && !validStyle(style))) return;
  styleDialog.close();
  if (!stylesMatch(target.style, style)) {
    const subject = group ? 'Стиль группы' : 'Стиль слоя';
    commit(installedStyle(style), subject + (style ? ' обновлён' : ' удалён'));
  }
});
styleDialog.addEventListener('close', () => {
  if (styleDialog.open) return;
  cancelAnimationFrame(stylePreviewFrame);
  styleDraft = null;
  styledGroupId = null;
  drawSurface();
});

function rasterizeEmbedded() {
  const layer = currentLayer();
  if (!layer.embedded || layer.locked) return;
  commit(withLayer(state(), layer.id, { embedded: null }), 'Встроенный слой растеризован');
}

textForm.addEventListener('submit', event => {
  event.preventDefault();
  if (!textDraft) return;
  const data = new FormData(textForm);
  const text = {
    content: data.get('content'), font: data.get('font'), size: Number(data.get('size')),
    color: data.get('color'), bold: data.has('bold'),
  };
  if (!validText(text)) {
    textError('Введите текст и проверьте размер шрифта.');
    return;
  }
  const layer = textDraft.id ? currentLayer() : null;
  if (layer && (layer.id !== textDraft.id || !layer.text || layer.locked)) return;
  if (layer && Object.keys(text).every(key => text[key] === layer.text[key])) {
    textDialog.close();
    return;
  }

  const layout = layoutText(text);
  if (!layout) {
    textError('Текст не помещается в слой размером до 4096 px. Уменьшите кегль или добавьте переносы.');
    return;
  }
  const pixels = layout.width * layout.height;
  const fits = layer
    ? hasRasterBudget(state(), pixels * (layer.mask ? 2 : 1) - rasterPixels(layer))
    : canAddLayer(state(), pixels);
  if (!fits) {
    textError('Достигнут лимит количества или размера слоёв.');
    return;
  }

  const surface = renderText(text, layout);
  if (layer) {
    commitLayer(layer.id, { text, surface, mask: resizedMask(layer, surface) });
    status('Текст обновлён');
  } else {
    const point = textDraft.point;
    const name = text.content.trim().split(/\r?\n/, 1)[0].slice(0, 100);
    const next = createLayer(name, surface, { text, x: Math.floor(point.x), y: Math.floor(point.y) });
    commit(insertLayer(state(), next), 'Текстовый слой добавлен');
  }
  textDialog.close();
});

textDialog.addEventListener('close', () => {
  if (!textDialog.open) textDraft = null;
});

function rasterizeTextLayer() {
  const layer = currentLayer();
  if (!layer.text || layer.locked) return;
  commitLayer(layer.id, { text: null });
  status('Текстовый слой растеризован');
}

function newFigure({ width, height }) {
  return { kind: currentTool, width, height, fill: color.value, stroke: null, strokeWidth: 3 };
}

function addFigure(box) {
  const figure = newFigure(box);
  if (!validFigure(figure)) return;
  const { x, y, width, height } = box;
  let clip = null;
  if (selection) {
    const left = Math.max(0, selection.x - x);
    const top = Math.max(0, selection.y - y);
    const right = Math.min(width, selection.x + selection.width - x);
    const bottom = Math.min(height, selection.y + selection.height - y);
    if (right <= left || bottom <= top) {
      status('Фигура вне выделенной области');
      return;
    }
    if (selection.kind || selection.mask || left || top || right !== width || bottom !== height) clip = selection;
  }
  if (!canAddLayer(state(), width * height * (clip ? 2 : 1))) {
    status('Достигнут лимит количества или размера слоёв');
    return;
  }
  const surface = renderFigure(figure);
  const mask = clip ? canvas(width, height) : null;
  if (mask) {
    const context = mask.getContext('2d');
    context.save();
    context.translate(-x, -y);
    drawSelectionMask(context, clip);
    context.restore();
  }
  const name = tools[figure.kind].title || tools[figure.kind].label;
  commit(insertLayer(state(), createLayer(name, surface, { x, y, figure, mask })), 'Слой фигуры добавлен');
}

function showFigureDialog() {
  const { figure, locked } = currentLayer();
  if (!figure || locked) return;
  for (const key of ['width', 'height', 'strokeWidth']) figureForm.elements.namedItem(key).value = figure[key];
  figureForm.elements.namedItem('fill').value = figure.fill ?? color.value;
  figureForm.elements.namedItem('stroke').value = figure.stroke ?? '#ffffff';
  figureForm.elements.namedItem('hasFill').checked = Boolean(figure.fill);
  figureForm.elements.namedItem('hasStroke').checked = Boolean(figure.stroke);
  get('figure-error').hidden = true;
  figureDialog.showModal();
}

figureForm.addEventListener('submit', event => {
  event.preventDefault();
  const layer = currentLayer();
  if (!layer.figure || layer.locked) return;
  const data = new FormData(figureForm);
  const figure = {
    kind: layer.figure.kind, width: Number(data.get('width')), height: Number(data.get('height')),
    fill: data.has('hasFill') ? data.get('fill') : null,
    stroke: data.has('hasStroke') ? data.get('stroke') : null, strokeWidth: Number(data.get('strokeWidth')),
  };
  const error = get('figure-error');
  if (!validFigure(figure)) {
    error.textContent = 'Выберите заливку или обводку и проверьте размеры фигуры.';
    error.hidden = false;
    return;
  }
  const pixels = figure.width * figure.height * (layer.mask ? 2 : 1);
  if (!hasRasterBudget(state(), pixels - rasterPixels(layer))) {
    error.textContent = 'Достигнут лимит общего размера слоёв.';
    error.hidden = false;
    return;
  }
  if (Object.keys(figure).some(key => figure[key] !== layer.figure[key])) {
    const surface = renderFigure(figure);
    commitLayer(layer.id, { figure, surface, mask: resizedMask(layer, surface) });
    status('Фигура обновлена');
  }
  figureDialog.close();
});

function rasterizeFigureLayer() {
  const layer = currentLayer();
  if (!layer.figure || layer.locked) return;
  commitLayer(layer.id, { figure: null });
  status('Фигура растеризована');
}

function addMask() {
  const layer = currentLayer();
  if (layer.locked || layer.mask || !hasRasterBudget(state(), layer.surface.width * layer.surface.height)) return;
  maskTargetId = layer.id;
  groupMaskTargetId = null;
  previewGroupMask = false;
  currentTool = 'brush';
  maskPaint = 'hide';
  commit(withLayer(state(), layer.id, { mask: opaqueMask(layer.surface), maskEnabled: true }), 'Маска добавлена');
}

function selectPaintTarget(mask) {
  if (mask && !currentLayer().mask) return;
  maskTargetId = mask ? state().activeId : null;
  const group = groupMaskTarget();
  groupMaskTargetId = null;
  previewGroupMask = false;
  if (mask && !tools[currentTool].selection && !['brush', 'eraser', 'hand', 'move'].includes(currentTool)) currentTool = 'brush';
  if (group) renderLayers();
  else syncProperties();
  toolOptions();
  drawOverlay();
}

function updateMask(action) {
  const layer = currentLayer();
  if (layer.locked || !layer.mask) return;
  if (action === 'toggle') {
    commit(withLayer(state(), layer.id, { maskEnabled: !layer.maskEnabled }), layer.maskEnabled ? 'Маска выключена' : 'Маска включена');
  } else if (action === 'invert') {
    const copy = editableCopy(state(), 'mask');
    invertMask(copy.mask);
    commit(withLayer(state(), layer.id, { mask: copy.mask }), 'Маска инвертирована');
  } else {
    maskTargetId = null;
    commit(withLayer(state(), layer.id, { mask: null, maskEnabled: true }), 'Маска удалена');
  }
}

function selectMaskPaint(mode) {
  maskPaint = mode;
  toolOptions();
}

function crop() {
  if (selection) cropTo(selection);
}

function pendingCropFrame() {
  const draft = gesture?.type === 'crop' ? gesture : cropDraft;
  if (!draft) return null;
  const point = ({ x, y }) => ({ x: Math.round(x), y: Math.round(y) });
  const ratio = cropRatio.value ? cropRatio.value.split(':').map(Number) : null;
  return cropBox(point(draft.start), point(draft.last), ratio);
}

function cropTo(frame) {
  const { x, y, width, height } = frame;
  const layers = state().layers.map(layer => ({ ...layer, x: layer.x - x, y: layer.y - y }));
  const groups = shiftGroupMasks(state().groups, -x, -y);
  const compositions = shiftCompositions(state(), -x, -y);
  const artboards = moveArtboards(state().artboards, -x, -y);
  if (!compositions || [...layers, ...artboards, ...groups.flatMap(group => group.mask ? [group.mask] : [])]
    .some(item => Math.abs(item.x) > MAX_LAYER_OFFSET || Math.abs(item.y) > MAX_LAYER_OFFSET)) {
    status('Новые координаты выходят за допустимые пределы');
    return;
  }
  selection = null;
  polygonDraft = null;
  cropDraft = null;
  cloneOrigin = null;
  const regions = shiftRegions(state().regions, -x, -y, width, height);
  const selections = shiftSelectionMasks(state().selections, -x, -y, width, height);
  const guides = moveGuides(state().guides, -x, -y, width, height);
  commit({ ...state(), width, height, layers, groups, regions, artboards, selections, compositions, guides },
    'Холст кадрирован');
  fit();
}

function applyCropFrame() {
  const frame = pendingCropFrame();
  if (frame) cropTo(frame);
}

cropRatio.addEventListener('change', drawOverlay);
preciseForm.addEventListener('submit', event => {
  event.preventDefault();
  const layer = currentLayer();
  if (busy || gesture || layer.locked || !visibleLayer(layer)) return;
  const data = new FormData(preciseForm);
  const changes = Object.fromEntries(preciseKeys.map(key => [key, Number(data.get(key))]));
  changes.scale /= 100;
  changes.scaleY = changes.scaleY / 100 === changes.scale ? null : changes.scaleY / 100;
  if (preciseKeys.some(key => changes[key] !== layer[key])) {
    commit(withLayer(state(), layer.id, changes), 'Параметры трансформации применены');
  }
});

async function editPrecisePixels(previous, layer, operation, message, unchanged = 'Пиксели слоя не изменились') {
  if (busy || gesture || state() !== previous) return;
  busy = true;
  try {
    const next = await editLinearRaster(previous, layer, operation, linearPreview.yieldFrame);
    if (state() !== previous) return;
    if (next === previous) {
      status(unchanged);
      return false;
    }
    commit(next, message);
    return true;
  } catch (error) {
    status(error.message);
  } finally {
    busy = false;
    if (state() === previous) drawSurface();
  }
}

function clearSelection() {
  if (!selection) return;
  const group = groupMaskTarget();
  if (group) {
    if (!requireGroupMask(group)) return;
    const mask = { ...group.mask, surface: cloneCanvas(group.mask.surface) };
    clearSelectedPixels(mask.surface, groupMaskGeometry(mask), selection);
    commit(withGroup(state(), group.id, { mask }), 'Область скрыта маской группы');
    return;
  }
  const target = paintingMask() ? 'mask' : 'surface';
  const layer = currentLayer();
  if (target === 'surface' && canEditLinearPixels(state(), layer)) {
    const clip = selection;
    if (requireEditable(target)) {
      void editPrecisePixels(state(), layer, raster => clearLinearSelection(raster, layer, clip), 'Область очищена');
    }
    return;
  }
  editPixels(layer => clearSelectedPixels(layer[target], layer, selection),
    target === 'mask' ? 'Область скрыта маской' : 'Область очищена', target);
}

function canCreateSelectionMask() {
  const layer = currentLayer();
  return selection && !layer.mask && !layer.locked &&
    hasRasterBudget(state(), layer.surface.width * layer.surface.height);
}

function fillSelectedFromSurroundings() {
  if (!selection) return;
  const previous = state();
  const layer = currentLayer();
  const unchanged = 'Окружающие пиксели не дали изменений в выделении';
  if (canEditLinearPixels(previous, layer)) {
    if (!requireEditable()) return;
    const clip = selection;
    void editPrecisePixels(previous, layer,
      raster => fillLinearFromSurroundings(raster, clip, layer), 'Заполнено по окружению', unchanged);
    return;
  }
  if (!editPixels(layer => fillFromSurroundings(layer.surface, selection, layer), 'Заполнено по окружению')) {
    status(unchanged);
  }
}

async function applyFillToPreciseLayer(snapshot, layer, area, candidate, isCurrent) {
  const previous = snapshot.state;
  busy = true;
  try {
    const next = await editLinearRaster(previous, layer,
      raster => applyLinearPatch(raster, layer, candidate, area, snapshot.selection), linearPreview.yieldFrame);
    if (!isCurrent()) return '';
    if (state() !== previous || selection !== snapshot.selection) return 'Исходник изменился. Постройте новый вариант.';
    if (next === previous) return 'Вариант не изменил пиксели слоя.';
    commit(next, 'Вариант нанесён на слой');
    return '';
  } catch (error) {
    return error.message;
  } finally {
    busy = false;
  }
}

function applyGeneratedFill(snapshot, frame, candidate, mode, isCurrent) {
  if (draftId !== snapshot.documentId || busy || gesture) return 'Вернитесь к документу, где создан вариант.';
  const current = state();
  if (mode === 'active') {
    if (current !== snapshot.state || selection !== snapshot.selection) {
      return 'Исходник изменился. Выберите новый слой для этого варианта.';
    }
    const layer = currentLayer();
    if (canEditLinearPixels(current, layer)) {
      if (!requireEditable()) return 'Выберите видимый разблокированный растровый слой.';
      return applyFillToPreciseLayer(snapshot, layer, frame.region, candidate, isCurrent);
    }
    const { x, y } = frame.region;
    const changed = editPixels(layer => {
      paintSelection(layer.surface, layer, snapshot.selection, paint => paint.drawImage(candidate, x, y));
    }, 'Вариант нанесён на слой');
    return changed ? '' : 'Выберите видимый разблокированный растровый слой.';
  }
  const { x, y, width, height } = frame.selected;
  if (x + width > current.width || y + height > current.height) return 'Холст изменился. Постройте новый вариант.';
  if (!canAddLayer(current, width * height)) return 'Достигнут предел количества или размера слоёв.';
  const layer = createLayer('Вариант заполнения', maskFill(frame, candidate), { x, y });
  commit(insertLayer(current, layer), 'Добавлен вариант заполнения');
  return '';
}

get('selection-mask-form').addEventListener('submit', event => {
  event.preventDefault();
  if (!canCreateSelectionMask()) return;
  const radius = Number(new FormData(event.target).get('radius'));
  if (!Number.isInteger(radius) || radius < 0 || radius > 64) return;
  const layer = currentLayer();
  const mask = maskFromSelection(layer, selection, radius);
  get('selection-mask-dialog').close();
  commit(withLayer(state(), layer.id, { mask, maskEnabled: true }), 'Создана маска из выделения');
});

function applyEffect(effect) {
  const brightness = Number(get('brightness').value);
  const contrast = Number(get('contrast').value);
  if (effect === 'tone' && !brightness && !contrast) return;
  const parameters = effect === 'tone' ? { brightness, contrast } : {};
  editWithMacroCommand({ command: effect, parameters }, 'Коррекция применена');
  if (effect === 'tone') {
    for (const name of ['brightness', 'contrast']) {
      get(name).value = 0;
      get(name + '-value').textContent = '0';
    }
  }
}

function applyFilter(effect) {
  const amount = Number(get('saturation').value);
  if (effect === 'saturation' && !amount) return;
  const message = { blur: 'Применено размытие', sharpen: 'Резкость усилена', saturation: 'Насыщенность изменена' }[effect];
  const parameters = effect === 'saturation' ? { amount } : {};
  editWithMacroCommand({ command: effect, parameters }, message);
  if (effect === 'saturation') {
    get('saturation').value = 0;
    get('saturation-value').textContent = '0';
  }
}

async function editWithMacroCommand(step, message) {
  const previous = state();
  const layer = currentLayer();
  const clip = selection;
  const changed = canEditLinearPixels(previous, layer) ?
    requireEditable() && await editPrecisePixels(previous, layer,
      raster => applyLinearMacroStep(raster, layer, step, clip), message) :
    editPixels(copy => applyMacroStep(copy, step, clip), message);
  if (changed) macroEditor.capture(step, Boolean(clip));
}

for (const control of [color, endColor, size]) {
  control.addEventListener('input', () => {
    toolOptions();
    drawOverlay();
  });
}
for (const name of ['brightness', 'contrast', 'saturation']) {
  get(name).addEventListener('input', event => {
    get(name + '-value').textContent = event.target.value;
  });
}
groupSelect.addEventListener('change', () => {
  if (busy || gesture || currentLayer().locked) return;
  commit(placeInGroup(state(), state().activeId, groupSelect.value || null), 'Слой перемещён между группами');
});
layerName.addEventListener('change', () => {
  const layer = currentLayer();
  const name = layerName.value.trim();
  if (name && name !== layer.name) commitLayer(layer.id, { name });
  else layerName.value = layer.name;
});
blend.addEventListener('change', () => commitLayer(state().activeId, { blend: blend.value }));
opacity.addEventListener('input', () => {
  const percent = Number(opacity.value);
  get('opacity-value').textContent = percent + '%';
  renderPreview(withLayer(state(), state().activeId, { opacity: percent / 100 }));
});
opacity.addEventListener('change', () => {
  const next = Number(opacity.value) / 100;
  if (next !== currentLayer().opacity) commitLayer(state().activeId, { opacity: next });
});
opacity.addEventListener('pointercancel', () => {
  syncProperties();
  drawSurface();
});

for (const { field, output, property, factor, unit } of transforms) {
  const changes = () => ({
    [property]: Number(field.value) / factor,
    ...(property === 'scale' ? { scaleY: null } : {}),
  });
  field.addEventListener('input', () => {
    if (gesture || busy) return;
    output.textContent = field.value + unit;
    renderPreview(withLayer(state(), state().activeId, changes()));
  });
  field.addEventListener('change', () => {
    if (gesture || busy) {
      syncProperties();
      drawSurface();
      return;
    }
    const update = changes();
    if (Object.entries(update).some(([key, value]) => value !== currentLayer()[key])) commitLayer(state().activeId, update);
    else drawSurface();
  });
  field.addEventListener('pointercancel', () => {
    syncProperties();
    drawSurface();
  });
}

for (const button of document.querySelectorAll('[data-panel]')) {
  button.addEventListener('click', () => {
    for (const tab of document.querySelectorAll('[data-panel]')) {
      const active = tab === button;
      tab.setAttribute('aria-pressed', String(active));
      get(tab.dataset.panel + '-panel').hidden = !active;
    }
  });
}

function viewportPoint(event) {
  const rect = viewport.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}

function documentPoint(point) {
  return { x: (point.x - view.x) / view.scale, y: (point.y - view.y) / view.scale };
}

function inDocument(point) {
  return point.x >= 0 && point.y >= 0 && point.x < state().width && point.y < state().height;
}

function clampPoint(point) {
  return { x: Math.max(0, Math.min(state().width, point.x)), y: Math.max(0, Math.min(state().height, point.y)) };
}

function gestureSelection(operation) {
  if (operation.points) {
    const points = operation.points;
    const xs = points.map(point => point.x);
    const ys = points.map(point => point.y);
    return { ...boxBetween({ x: Math.min(...xs), y: Math.min(...ys) },
      { x: Math.max(...xs), y: Math.max(...ys) }), kind: 'lasso', points };
  }
  const box = boxBetween(operation.start, operation.last);
  return currentTool === 'oval' ? { ...box, kind: 'ellipse' } : box;
}

function showSelection(next) {
  selection = next;
  toolOptions();
  drawOverlay();
  status(next ? `Выделено ${next.width} × ${next.height} px` : 'Выделение снято');
}

const wholeSelection = () => ({ x: 0, y: 0, width: state().width, height: state().height });

function invertSelection() {
  polygonDraft = null;
  showSelection(selection ? combineSelections(wholeSelection(), selection, 'subtract') : wholeSelection());
}

const selectionResizeForm = get('selection-resize-form');
const selectionRadius = selectionResizeForm.elements.namedItem('radius');
selectionResizeForm.elements.namedItem('change').addEventListener('change', event => {
  selectionRadius.min = event.target.value === 'feather' ? '0' : '1';
  if (selectionRadius.value === '0' && selectionRadius.min === '1') selectionRadius.value = '1';
});

selectionResizeForm.addEventListener('submit', event => {
  event.preventDefault();
  if (!selection) return;
  const data = new FormData(event.target);
  const radius = Number(data.get('radius'));
  const change = data.get('change');
  if (!Number.isInteger(radius) || radius < Number(selectionRadius.min) || radius > 64) return;
  get('selection-resize-dialog').close();
  polygonDraft = null;
  const { width, height } = state();
  showSelection(change === 'feather' ? featherSelection(selection, width, height, radius) :
    resizeSelection(selection, width, height, radius, change === 'grow'));
});

async function selectColor(point) {
  const tolerance = get('wand-tolerance').valueAsNumber;
  const contiguous = get('wand-contiguous').checked;
  const previous = state();
  if (!previous.linearRgb) {
    const next = sampleSelection(surface, point, tolerance, contiguous);
    showSelection(combineSelections(selection, next, selectionMode.value));
    return;
  }
  const clip = selection;
  const mode = selectionMode.value;
  busy = true;
  try {
    const isCurrent = () => state() === previous && selection === clip;
    const next = await sampleLinearSelection(previous, point, tolerance, contiguous, { ...linearPreview, isCurrent });
    if (isCurrent()) showSelection(combineSelections(clip, next, mode));
  } catch (error) {
    status(error.message);
  } finally {
    busy = false;
  }
}

function finishPolygon() {
  if (!polygonDraft || polygonDraft.length < 3) return;
  const shape = gestureSelection({ points: polygonDraft });
  polygonDraft = null;
  showSelection(combineSelections(selection, shape.width && shape.height ? shape : null, selectionMode.value));
}

function addPolygonPoint(point) {
  polygonDraft ??= [];
  const distance = other => Math.hypot(point.x - other.x, point.y - other.y) * view.scale;
  if (polygonDraft.length >= 3 && distance(polygonDraft[0]) <= 6) finishPolygon();
  else if (!polygonDraft.length || distance(polygonDraft.at(-1)) >= 2) {
    polygonDraft.push(point);
    if (polygonDraft.length === 4096) finishPolygon();
    else drawOverlay();
  }
}

function drawStroke(from, to) {
  const { layer, raster, settings, coverage, original, clip, matte } = gesture;
  if (!coverage) {
    stroke(raster, from, to, { ...settings, selection: clip, layer });
    return;
  }
  brushCoverage(coverage, layer, from, to, settings, clip);
  if (settings.tonal) {
    gesture.painted = applyTonalBrush(layer, original, coverage, from, to, settings, matte) || gesture.painted;
  } else {
    applyBrushCoverage(raster, original, coverage, settings.opacity, settings.erase, matte);
  }
}

function groupMaskGeometry(mask) {
  return { surface: mask.surface, x: mask.x, y: mask.y, rotation: 0, scale: 1 };
}

function canUseToolOnGroupMask(name) {
  return tools[name].selection || ['brush', 'eraser', 'hand'].includes(name);
}

function startStroke(event, point, target, group = null) {
  const previous = state();
  const tonal = tools[currentTool].tonal ? currentTool : null;
  const active = currentLayer();
  const preciseLayer = target === 'surface' && canEditLinearPixels(previous, active) ? active : null;
  const settings = {
    ...(tonal ? brushSettings.brush : brushSettings[currentTool]),
    color: target === 'surface' && !tonal ? color.value : '#ffffff',
    size: Number(size.value),
    erase: currentTool === 'eraser' || (target !== 'surface' && maskPaint === 'hide'),
    tonal,
    range: tonalRange.value,
    strength: Number(tonalStrength.value),
  };
  let layer;
  let original;
  let raster;
  let next;
  let clip = selection;
  if (group) {
    if (!requireGroupMask(group)) return;
    clip ??= wholeSelection();
    const expanded = settings.erase ? group.mask : expandGroupMask(previous, group.mask, clip);
    const mask = expanded ?? group.mask;
    if (!expanded && (point.x < mask.x || point.y < mask.y ||
        point.x >= mask.x + mask.surface.width || point.y >= mask.y + mask.surface.height)) {
      status('Маску группы нельзя расширить на всю область. Выделите меньший участок.');
      return;
    }
    original = mask.surface;
    raster = cloneCanvas(original);
    layer = groupMaskGeometry(mask);
    next = withGroup(previous, group.id, { mask: { ...mask, surface: raster } });
  } else {
    original = currentLayer()[target];
    layer = editableCopy(previous, target);
    raster = layer[target];
    next = withLayer(previous, layer.id, { [target]: raster });
  }
  const matte = brushSelectionMatte(raster, layer, clip, Boolean(tonal || preciseLayer));
  const needsCoverage = matte || tonal || preciseLayer || settings.hardness < 100 || settings.opacity < 100 ||
    (settings.pressure && event.pointerType === 'pen');
  const coverage = needsCoverage ? canvas(raster.width, raster.height) : null;
  if (tonal || preciseLayer) coverage.getContext('2d', { willReadFrequently: true });
  const last = brushPoint(point, event, settings);
  history.state = next;
  gesture = { type: 'stroke', previous, last, target, settings, coverage, original, layer, raster, clip, matte,
    preciseLayer, painted: false };
  drawStroke(last, last);
  drawSurface();
}

tonalStrength.addEventListener('input', () => {
  get('tonal-brush-value').textContent = tonalStrength.value + '%';
});

function brushPoint(point, event, settings, fallback = 1) {
  if (!settings.pressure || event.pointerType !== 'pen') return { ...point, pressure: 1 };
  return { ...point, pressure: event.type === 'pointerup' && event.pressure === 0 ?
    fallback : Math.max(.05, Math.min(1, event.pressure)) };
}

function showBrushSettings() {
  const settings = brushSettings[currentTool];
  if (!settings) return;
  get('brush-title').textContent = currentTool === 'eraser' ? 'Настройки ластика' : 'Настройки кисти';
  brushForm.elements.namedItem('hardness').value = settings.hardness;
  brushForm.elements.namedItem('opacity').value = settings.opacity;
  brushForm.elements.namedItem('pressure').checked = settings.pressure;
  get('brush-dialog').showModal();
}

brushForm.addEventListener('submit', event => {
  event.preventDefault();
  const data = new FormData(brushForm);
  const hardness = Number(data.get('hardness'));
  const opacity = Number(data.get('opacity'));
  if (!brushSettings[currentTool] || !Number.isInteger(hardness) || hardness < 0 || hardness > 100 ||
      !Number.isInteger(opacity) || opacity < 1 || opacity > 100) return;
  brushSettings[currentTool] = { hardness, opacity, pressure: data.has('pressure') };
  get('brush-dialog').close();
});

function setCloneOrigin(point) {
  const layer = currentLayer();
  if (cloneMode.value === 'active' && (layer.adjustment || !visibleLayer(layer))) {
    status('Выберите видимый слой с пикселями или режим «Видимое изображение»');
    return;
  }
  cloneOrigin = { ...point, layerId: cloneMode.value === 'active' ? layer.id : null };
  pickingCloneSource = false;
  toolOptions();
  drawOverlay();
  status('Точка-источник задана');
}

function startRetouch(point) {
  const automatic = currentTool === 'spot';
  if (!automatic && !cloneOrigin) {
    status('Укажите точку-источник через Alt + щелчок');
    return;
  }
  if (paintingMask()) {
    status('Для ретуши выберите «Пиксели»');
    return;
  }
  if (!requireEditable()) return;
  const previous = state();
  const healing = currentTool === 'heal' || automatic;
  const sizePx = Number(size.value);
  const samples = retouchSources(previous, surface, automatic ? null : cloneOrigin.layerId, healing);
  if (!samples) {
    status('Исходный слой недоступен. Укажите новую точку');
    return;
  }
  const { source, backdrop } = samples;
  const active = currentLayer();
  const preciseRetouch = canEditLinearPixels(previous, active) ?
    { points: [], sourceId: automatic ? null : cloneOrigin.layerId, selection, layer: active } : null;
  const layer = editableCopy(previous);
  const offset = automatic ? null : { x: point.x - cloneOrigin.x, y: point.y - cloneOrigin.y };
  history.state = withLayer(previous, layer.id, { surface: layer.surface });
  const healingBrush = healing ? createHealingBrush(source, backdrop, sizePx) : null;
  gesture = {
    type: 'clone', previous, layer, source, offset, last: point, size: sizePx, healingBrush, automatic,
    preciseRetouch, painted: false,
  };
  drawRetouch(gesture, point, point);
  drawSurface();
}

function drawRetouch(operation, from, to) {
  const { layer, source, offset, size, healingBrush } = operation;
  operation.preciseRetouch?.points.push(to);
  if (healingBrush) {
    if (healStroke(layer, healingBrush, offset, from, to, selection)) operation.painted = true;
  } else {
    cloneStroke(layer, source, offset, from, to, size, selection);
  }
}

cloneMode.addEventListener('change', () => {
  cloneOrigin = null;
  drawOverlay();
});

function drawRasterDrag(context, from, to) {
  if (from.x === to.x && from.y === to.y) return;
  if (currentTool === 'line') {
    context.beginPath();
    context.moveTo(from.x, from.y);
    context.lineTo(to.x, to.y);
    context.strokeStyle = color.value;
    context.lineCap = 'round';
    context.lineWidth = Number(size.value);
    context.stroke();
    return;
  }
  const gradient = context.createLinearGradient(from.x, from.y, to.x, to.y);
  gradient.addColorStop(0, color.value);
  gradient.addColorStop(1, endColor.value);
  context.fillStyle = gradient;
  context.fillRect(0, 0, state().width, state().height);
}

function applyRasterDrag({ start, last }) {
  const current = state();
  const layer = currentLayer();
  const isLine = currentTool === 'line';
  const message = isLine ? 'Линия нарисована' : 'Градиент нанесён';
  if (canEditLinearPixels(current, layer)) {
    if (!requireEditable()) return;
    const movement = { from: start, to: last, selection };
    const options = isLine ? { ...movement, color: color.value, size: Number(size.value) } :
      { ...movement, startColor: color.value, endColor: endColor.value,
      frame: { x: 0, y: 0, width: current.width, height: current.height } };
    const apply = isLine ? applyLinearLine : applyLinearGradient;
    void editPrecisePixels(current, layer, raster => apply(raster, layer, options), message);
    return;
  }
  editPixels(copy => {
    paintSelection(copy.surface, copy, selection, context => drawRasterDrag(context, start, last));
  }, message);
}

function beginLayerMove(layers, point) {
  const previous = state();
  const anchors = grid.guidesVisible && grid.guidesSnap && previous.guides.length ? guideAnchors(layers) : null;
  const gridAnchor = layers.find(layer => layer.id === previous.activeId) ?? layers[0];
  gesture = { type: 'move', previous, layers, start: point, anchors, gridAnchor };
}

function beginGuideDrag(event, raw, point) {
  if (event.button !== 0 || spaceHeld) return false;
  if (grid.rulers && (raw.x < rulerSize || raw.y < rulerSize)) {
    if (raw.x >= rulerSize || raw.y >= rulerSize) {
      gesture = { type: 'guide', axis: raw.x < rulerSize ? 'x' : 'y', position: null };
    }
    return true;
  }
  if (currentTool !== 'move' || !event.ctrlKey || !grid.guidesVisible || !inDocument(point)) return false;
  const radius = 6 / view.scale;
  let closest;
  let distance = radius;
  for (const line of state().guides) {
    const gap = Math.abs(point[line.axis] - line.position);
    if (gap < distance) {
      distance = gap;
      closest = line;
    }
  }
  if (!closest) return false;
  gesture = { type: 'guide', axis: closest.axis, position: closest.position, original: closest };
  return true;
}

function commitGuideDrag({ axis, position, original }) {
  if (position === original?.position || (position === null && !original)) return;
  const lines = state().guides.filter(line => line !== original);
  if (position !== null) {
    const next = { axis, position };
    if (lines.some(line => guideKey(line) === guideKey(next))) {
      status('Такая направляющая уже есть');
      return;
    }
    if (lines.length >= MAX_GUIDES) {
      status('Достигнут предел количества направляющих');
      return;
    }
    lines.push(next);
    grid = { ...grid, guidesVisible: true };
  }
  commit({ ...state(), guides: lines }, position === null ? 'Направляющая удалена' :
    original ? 'Направляющая перемещена' : 'Направляющая добавлена');
}

function snapMove(movement, axis, delta) {
  if (Math.abs(delta) * view.scale < 1) return delta;
  const guideDelta = movement.anchors ?
    guideSnap(movement.previous.guides, axis, movement.anchors[axis], delta, 7 / view.scale) : null;
  if (guideDelta !== null) return guideDelta;
  if (!grid.snap) return delta;
  const origin = movement.gridAnchor[axis];
  return Math.round((origin + delta) / grid.step) * grid.step - origin;
}

function pointerStart(event) {
  if (busy || gesture || ![0, 1].includes(event.button)) return;
  const raw = viewportPoint(event);
  const point = documentPoint(raw);
  viewport.focus({ preventScroll: true });
  if (beginGuideDrag(event, raw, point)) {
    event.preventDefault();
    if (!gesture) return;
  } else if (event.button === 1 || spaceHeld || currentTool === 'hand') {
    gesture = { type: 'hand', start: raw, view };
  } else if (currentTool === 'polygon') {
    if (inDocument(point)) addPolygonPoint(point);
    event.preventDefault();
    return;
  } else if (currentTool === 'transform') {
    if (transformMode.value === 'warp') startWarp(point);
    else startTransform(point);
    if (!gesture) return;
  } else {
    if (!inDocument(point)) {
      if (currentTool === 'crop') {
        cropDraft = null;
        drawOverlay();
      }
      if (tools[currentTool].selection && selectionMode.value === 'replace') {
        selection = null;
        toolOptions();
        drawOverlay();
      }
      return;
    }
    if (currentTool === 'wand') {
      selectColor(point);
      event.preventDefault();
      return;
    }
    if (currentTool === 'picker') {
      const sampled = sampleColor(surface, point);
      if (sampled) color.value = sampled;
      toolOptions();
      status(sampled ? 'Цвет выбран' : 'Прозрачный пиксель');
      return;
    }
    if (tools[currentTool].sampled || currentTool === 'spot') {
      if (currentTool !== 'spot' && (event.altKey || pickingCloneSource)) {
        event.preventDefault();
        setCloneOrigin(point);
        return;
      }
      startRetouch(point);
      if (!gesture) return;
    } else if (currentTool === 'text') {
      showTextDialog(point);
      return;
    } else if (currentTool === 'crop') {
      gesture = { type: 'crop', start: point, last: point };
    } else if (tools[currentTool].selection) {
      gesture = { type: 'marquee', start: point, last: point };
      if (currentTool === 'lasso') gesture.points = [point];
    } else if (tools[currentTool].figure) {
      gesture = { type: 'shape', start: point, last: point };
    } else if (currentTool === 'move') {
      const layers = movableLayers();
      if (!layers.length) {
        status('Выберите видимый незаблокированный слой для перемещения');
        return;
      }
      beginLayerMove(layers, point);
    } else if (groupMaskTargetId !== null) {
      const group = groupMaskTarget();
      if (!group) return;
      startStroke(event, point, 'group-mask', group);
      if (!gesture) return;
    } else {
      const target = paintingMask() ? 'mask' : 'surface';
      if (target === 'mask' && !['brush', 'eraser'].includes(currentTool)) {
        status('Для этого инструмента выберите «Пиксели» в свойствах маски');
        return;
      }
      if (!requireEditable(target)) return;
      if (currentTool === 'fill') {
        const layer = currentLayer();
        if (canEditLinearPixels(state(), layer)) {
          const fill = color.value;
          const clip = selection;
          void editPrecisePixels(state(), layer,
            raster => floodLinearPixels(raster, layer, point, fill, clip), 'Область залита');
        } else {
          editPixels(copy => flood(copy.surface, point, color.value, selection, copy), 'Область залита');
        }
        return;
      }
      if (currentTool === 'brush' || currentTool === 'eraser' || tools[currentTool].tonal) {
        startStroke(event, point, target);
      } else {
        gesture = { type: 'raster-drag', start: point, last: point };
      }
    }
  }
  event.preventDefault();
  gesture.pointerId = event.pointerId;
  viewport.setPointerCapture(event.pointerId);
  toolOptions();
  drawOverlay();
}

function pointerMove(event) {
  if (gesture && gesture.pointerId !== event.pointerId) return;
  const raw = viewportPoint(event);
  const point = documentPoint(raw);
  cursorPoint = point;
  if (gesture?.type === 'hand') {
    view = {
      scale: gesture.view.scale,
      x: gesture.view.x + raw.x - gesture.start.x,
      y: gesture.view.y + raw.y - gesture.start.y,
    };
    viewFitted = false;
    positionCanvas();
    return;
  }
  if (gesture?.type === 'guide') {
    const onRuler = grid.rulers && (raw.x < rulerSize || raw.y < rulerSize);
    gesture.position = !onRuler && inDocument(point) ? Math.round(point[gesture.axis]) : null;
  } else if (gesture?.type === 'stroke') {
    const sample = brushPoint(point, event, gesture.settings, gesture.last.pressure);
    if (sample.x !== gesture.last.x || sample.y !== gesture.last.y || sample.pressure !== gesture.last.pressure) {
      drawStroke(gesture.last, sample);
    }
    gesture.last = sample;
    drawSurface();
  } else if (gesture?.type === 'clone') {
    const { last } = gesture;
    if (point.x !== last.x || point.y !== last.y) {
      drawRetouch(gesture, last, point);
      gesture.last = point;
      drawSurface();
    }
  } else if (gesture?.type === 'move') {
    const { layers, start, previous } = gesture;
    let dx = point.x - start.x;
    let dy = point.y - start.y;
    if (!event.altKey) {
      dx = snapMove(gesture, 'x', dx);
      dy = snapMove(gesture, 'y', dy);
    }
    history.state = moveLayers(previous, layers, dx, dy);
    drawSurface();
  } else if (gesture?.type === 'warp') {
    moveWarp(point);
  } else if (gesture?.type === 'transform') {
    const { layer, frame, handle, start, previous } = gesture;
    const changes = handleTransform(layer, frame, handle, start, point, event.shiftKey);
    history.state = Object.entries(changes).some(([key, value]) => value !== layer[key]) ?
      withLayer(previous, layer.id, changes) : previous;
    drawSurface();
  } else if (gesture) {
    gesture.last = clampPoint(point);
    if (gesture.points) {
      const last = gesture.points.at(-1);
      if (Math.hypot(last.x - gesture.last.x, last.y - gesture.last.y) * view.scale >= 1) {
        if (gesture.points.length >= 4096) gesture.points = gesture.points.filter((_, index) => index % 2 === 0);
        gesture.points.push(gesture.last);
      }
    }
  }
  drawOverlay();
}

function pointerFinish(event, cancelled = false) {
  if (!gesture || event.pointerId !== gesture.pointerId) return;
  if (!cancelled) pointerMove(event);
  const finished = gesture;
  gesture = null;
  if (viewport.hasPointerCapture(event.pointerId)) viewport.releasePointerCapture(event.pointerId);
  if (cancelled && finished.previous) history.state = finished.previous;
  if (cancelled && finished.type === 'warp') warpDraft = finished.previousDraft;
  if (!cancelled) {
    if (finished.type === 'guide') commitGuideDrag(finished);
    if (finished.settings?.tonal && !finished.preciseLayer && !finished.painted) {
      history.state = finished.previous;
      status('В области мазка цвет не изменился');
    }
    if (finished.automatic && !finished.preciseRetouch && !finished.painted) {
      history.state = finished.previous;
      status('Вокруг пятна не найден достаточно плотный образец');
    }
    if (finished.type === 'crop') {
      cropDraft = { start: finished.start, last: finished.last };
      status(pendingCropFrame() ? 'Кадр готов к применению' : 'Протяните рамку нужного размера');
    }
    if (finished.preciseRetouch) {
      history.state = finished.previous;
      const { previous, offset, size, preciseRetouch, healingBrush, automatic } = finished;
      const apply = healingBrush ? applyLinearHealing : applyLinearStamp;
      const message = automatic ? 'Точечная ретушь' : healingBrush ? 'Восстанавливающая кисть' : 'Мазок штампа';
      void editPrecisePixels(previous, preciseRetouch.layer, (raster, yieldFrame) =>
        apply(raster, previous, preciseRetouch.layer, { ...preciseRetouch, offset, size }, yieldFrame), message);
    } else if (finished.preciseLayer) {
      history.state = finished.previous;
      const { tonal, erase } = finished.settings;
      const message = tonal === 'dodge' ? 'Осветление' : tonal === 'burn' ? 'Затемнение' :
        erase ? 'Мазок ластика' : 'Мазок кисти';
      void editPrecisePixels(finished.previous, finished.preciseLayer,
        raster => applyLinearBrush(raster, finished), message);
    } else if (finished.previous && state() !== finished.previous) {
      const next = state();
      history.state = finished.previous;
      const message = finished.settings?.tonal ? (finished.settings.tonal === 'dodge' ? 'Осветление' : 'Затемнение') :
        finished.type === 'clone' ? (finished.automatic ? 'Точечная ретушь' :
        finished.healingBrush ? 'Восстанавливающая кисть' : 'Мазок штампа') :
        finished.type === 'transform' ? 'Слой трансформирован' :
        finished.target === 'group-mask' ? 'Маска группы изменена' :
        finished.target === 'mask' ? 'Маска изменена' : finished.type === 'move' ?
        (finished.layers.length > 1 ? 'Слои перемещены' : 'Слой перемещён') : 'Слой изменён';
      commit(next, message);
    }
    if (['marquee', 'shape', 'raster-drag'].includes(finished.type)) {
      const dragged = Math.hypot(finished.last.x - finished.start.x, finished.last.y - finished.start.y) * view.scale > 2;
      const box = boxBetween(finished.start, finished.last);
      if (finished.type === 'marquee') {
        const region = gestureSelection(finished);
        const valid = finished.points ? finished.points.length >= 3 : dragged;
        const next = valid && region.width && region.height ? region : null;
        selection = combineSelections(selection, next, selectionMode.value);
        status(selection ? `Выделено ${region.width} × ${region.height} px` : 'Выделение снято');
      } else if (dragged && finished.type === 'shape') {
        addFigure(box);
      } else if (dragged) {
        applyRasterDrag(finished);
      }
    }
  }
  toolOptions();
  if (cancelled) drawSurface();
  drawOverlay();
}

viewport.addEventListener('pointerdown', pointerStart);
viewport.addEventListener('pointermove', pointerMove);
viewport.addEventListener('pointerup', pointerFinishEvent => pointerFinish(pointerFinishEvent));
viewport.addEventListener('pointercancel', event => pointerFinish(event, true));
viewport.addEventListener('lostpointercapture', event => pointerFinish(event, true));
viewport.addEventListener('pointerleave', () => {
  cursorPoint = null;
  drawOverlay();
});
viewport.addEventListener('wheel', event => {
  event.preventDefault();
  if (gesture) return;
  const point = viewportPoint(event);
  zoom(event.deltaY < 0 ? 1.15 : 1 / 1.15, point.x, point.y);
}, { passive: false });

function differsFromSaved(document, baseline) {
  return document.layers !== baseline.layers || document.groups !== baseline.groups || document.regions !== baseline.regions ||
    document.selections !== baseline.selections || document.compositions !== baseline.compositions ||
    document.animation !== baseline.animation || document.guides !== baseline.guides ||
    document.contours !== baseline.contours || document.artboards !== baseline.artboards ||
    document.linearRgb !== baseline.linearRgb ||
    document.width !== baseline.width || document.height !== baseline.height;
}

function hasUnsavedChanges() {
  return recoveredDocument || differsFromSaved(state(), saved);
}

function sessionDirty(session) {
  return session.recoveredDocument || differsFromSaved(session.history.state, session.saved);
}

function hasUnsavedDocuments() {
  return hasUnsavedChanges() || documents.some((item, index) => index !== documentIndex && item && sessionDirty(item));
}

function roomForDocument() {
  if (documents.length < maxDocuments) return true;
  status('Открыто восемь документов. Закройте одну из вкладок.');
  return false;
}

function parkDocument() {
  flushDraft();
  documents[documentIndex] = { history, saved, recoveredDocument, draftId, selection, view, viewFitted, maskTargetId, groupMaskTargetId, nestedTarget };
}

function activeDocument(session, message) {
  previewCache.clear();
  linearPreview.cache.clear();
  ({ history, saved, recoveredDocument, draftId, selection, view, viewFitted, maskTargetId, groupMaskTargetId, nestedTarget } = session);
  if (!canUseToolOnGroupMask(currentTool)) groupMaskTargetId = null;
  previewGroupMask = false;
  cropDraft = null;
  polygonDraft = null;
  cloneOrigin = null;
  pickingCloneSource = false;
  cursorPoint = null;
  if (viewFitted) fit();
  refresh();
  scheduleWorkspace();
  status(message);
}

function createSession(next, recovered, id = crypto.randomUUID(), target = null) {
  return {
    history: new DocumentHistory(next), saved: next, recoveredDocument: recovered, draftId: id,
    selection: null, view: { scale: 1, x: 0, y: 0 }, viewFitted: true, maskTargetId: null, groupMaskTargetId: null, nestedTarget: target,
  };
}

function openDocument(next, message, recovered = false, id, target) {
  if (!roomForDocument()) return;
  parkDocument();
  const session = createSession(next, recovered, id, target);
  documentIndex = documents.length;
  documents.push(session);
  activeDocument(session, message);
}

function canCorrectChannelLayer(layer) {
  const source = layer.sourceRaster;
  return source && !layer.locked && !layer.embedded &&
    source.width === layer.surface.width && source.height === layer.surface.height;
}

async function applySourceChannels(layer, gains, sameLayer) {
  if (busy || gesture || currentLayer() !== layer) return;
  if (sameLayer ? !canCorrectChannelLayer(layer) : !roomForDocument()) return;
  if (sameLayer && gains.every(gain => gain === 1)) return;
  busy = true;
  status('Обрабатываю исходные каналы…');
  try {
    if (sameLayer) {
      const changes = await correctChannelLayer(layer, gains);
      commit(withLayer(state(), layer.id, changes), 'Каналы TIFF скорректированы');
    } else {
      const next = await createChannelCopy(layer, gains);
      openDocument(next, 'Коррекция каналов открыта в новом документе', true);
      scheduleDraft();
    }
  } catch (error) {
    status(error.message);
  } finally {
    busy = false;
  }
}

async function openLinearMerge() {
  if (busy || gesture || !roomForDocument()) return;
  busy = true;
  status('Вычисляю линейную композицию…');
  try {
    const next = await createLinearMerge(state(), selectedLayers());
    openDocument(next, 'Линейная композиция Float32 открыта в новом документе', true);
    scheduleDraft();
  } catch (error) {
    status(error.message);
  } finally {
    busy = false;
  }
}

async function mergeSelectedLayers() {
  const current = state();
  const selected = selectedLayers();
  if (!current.linearRgb) {
    commit(mergeLayers(current, selected), 'Слои объединены');
    return;
  }
  if (busy || gesture || planDocumentMerge(current, selected).reason) return;
  busy = true;
  status('Объединяю слои Float32…');
  try {
    const next = await mergeLinearLayers(current, selected, linearPreview.yieldFrame);
    if (current === state() && next !== current) commit(next, 'Слои объединены в Float32');
  } catch (error) {
    status(error.message);
  } finally {
    busy = false;
  }
}

function switchDocument(index) {
  if (busy || gesture || documentIndex === index) return;
  parkDocument();
  documentIndex = index;
  activeDocument(documents[index], 'Документ активирован');
}

function closeDocument(index) {
  if (busy || gesture) return;
  const active = index === documentIndex;
  const dirty = active ? hasUnsavedChanges() : sessionDirty(documents[index]);
  if (dirty && !window.confirm('Закрыть документ с несохранёнными изменениями?')) return;
  if (active) flushDraft();
  documents.splice(index, 1);
  if (!documents.length) documents.push(createSession(createDocument('Без названия', 1200, 840), false));
  if (active) {
    documentIndex = Math.min(index, documents.length - 1);
    activeDocument(documents[documentIndex], 'Документ закрыт');
  } else {
    if (index < documentIndex) documentIndex--;
    renderDocumentTabs();
    scheduleWorkspace();
  }
}

function renderDocumentTabs() {
  const nav = get('documents');
  const focused = document.activeElement?.dataset.documentControl;
  const rows = documents.map((session, index) => {
    const active = index === documentIndex;
    const item = active ? state() : session.history.state;
    const dirty = active ? hasUnsavedChanges() : sessionDirty(session);
    const row = document.createElement('div');
    row.className = 'document-tab';
    row.classList.toggle('current', active);
    const title = document.createElement('button');
    title.type = 'button';
    title.title = item.name;
    title.textContent = item.name + (dirty ? ' *' : '');
    title.dataset.documentControl = 'tab-' + index;
    if (active) title.setAttribute('aria-current', 'true');
    title.addEventListener('click', () => switchDocument(index));
    const close = makeIconButton('close', 'Закрыть «' + item.name + '»');
    close.dataset.documentControl = 'close-' + index;
    close.addEventListener('click', () => closeDocument(index));
    row.append(title, close);
    return row;
  });
  nav.replaceChildren(...rows);
  if (focused) nav.querySelector(`[data-document-control="${focused}"]`)?.focus({ preventScroll: true });
}

function scheduleDraft() {
  clearTimeout(draftTimer);
  draftTimer = hasUnsavedChanges() ? setTimeout(flushDraft, 1800) : 0;
  scheduleWorkspace();
}

function flushDraft() {
  if (!draftTimer) return;
  clearTimeout(draftTimer);
  draftTimer = 0;
  if (!hasUnsavedChanges()) return;
  const id = draftId;
  const snapshot = state();
  return Promise.resolve().then(() => storeDraft({
    id, name: snapshot.name, width: snapshot.width, height: snapshot.height,
    updated: Date.now(), blob: projectBlob(snapshot),
  })).catch(() => {
    if (id === draftId && hasUnsavedChanges()) status('Черновик не записан. Сохраните проект вручную.');
  });
}

function scheduleWorkspace() {
  workspaceRevision++;
  clearTimeout(workspaceTimer);
  workspaceTimer = setTimeout(flushWorkspace, 1800);
}

function flushWorkspace() {
  if (!workspaceTimer) return workspaceWrite;
  clearTimeout(workspaceTimer);
  workspaceTimer = 0;
  if (gesture) {
    workspaceTimer = setTimeout(flushWorkspace, 1800);
    return workspaceWrite;
  }
  const revision = workspaceRevision;
  const tabs = documents.map((entry, index) => index === documentIndex ?
    { id: draftId, state: state(), dirty: hasUnsavedChanges() } :
    { id: entry.draftId, state: entry.history.state, dirty: sessionDirty(entry) });
  const workspace = { version: 1, owner: startupDraftId, active: draftId, updated: Date.now(),
    tabs: tabs.map(({ id, dirty }) => ({ id, dirty })) };
  workspaceWrite = workspaceWrite.then(async () => {
    const serialize = list => list.map(tab => ({ id: tab.id, blob: projectBlob(tab.state) }));
    const changed = tabs.filter(tab => storedTabStates.get(tab.id) !== tab.state);
    const written = await storeWorkspace(workspace, serialize(changed), changed.length !== tabs.length);
    if (!written) await storeWorkspace(workspace, serialize(tabs));
    storedTabStates = new Map(tabs.map(tab => [tab.id, tab.state]));
  }).catch(() => {
    if (workspaceRevision === revision) status('Сеанс не записан. Сохраните важные документы вручную.');
  });
  return workspaceWrite;
}

const restoreWorkspaceButton = get('restore-workspace');

function restorableWorkspace(workspace) {
  return workspace?.version === 1 && Array.isArray(workspace.tabs) && workspace.tabs.length > 0 &&
    workspace.tabs.length <= maxDocuments && workspace.tabs.every(tab => typeof tab?.id === 'string') &&
    new Set(workspace.tabs.map(tab => tab.id)).size === workspace.tabs.length &&
    workspace.tabs.some(tab => tab.id === workspace.active);
}

function openTabIds() {
  return new Set(documents.map((entry, index) => index === documentIndex ? draftId : entry.draftId));
}

async function runWorkspaceMacro(macro, all) {
  if (busy || gesture) return 0;
  const activeIndex = documentIndex;
  const activeHistory = history;
  const targets = all ? documents.map((entry, index) => index === activeIndex ? history : entry.history) : [history];
  const snapshots = targets.map(history => ({ history, state: history.state }));
  const updates = [];
  busy = true;
  try {
    for (const target of snapshots) {
      const next = await applyMacro(target.state, macro, linearPreview.yieldFrame);
      if (next !== target.state) updates.push({ ...target, next });
    }
    if (documentIndex !== activeIndex || history !== activeHistory ||
        snapshots.some(target => target.history.state !== target.state)) {
      throw new Error('Один из документов изменился. Запустите макрос заново.');
    }
    if (!updates.length) return 0;
    const label = 'Выполнен макрос';
    for (const target of updates) {
      if (target.history !== activeHistory) target.history.commit(target.next, target.state, label);
    }
    const active = updates.find(target => target.history === activeHistory);
    if (active) commit(active.next, label);
    else {
      renderDocumentTabs();
      scheduleWorkspace();
    }
    return updates.length;
  } finally {
    busy = false;
  }
}

restoreWorkspaceButton.addEventListener('click', async () => {
  if (busy || gesture) return;
  const dialog = get('draft-dialog');
  const message = get('draft-message');
  busy = true;
  restoreWorkspaceButton.disabled = true;
  try {
    const workspace = await readWorkspace();
    if (!restorableWorkspace(workspace)) throw new Error('Не удалось прочитать сохранённый сеанс.');
    const opened = openTabIds();
    const missing = workspace.tabs.filter(tab => !opened.has(tab.id));
    if (!missing.length) throw new Error('Вкладки этого сеанса уже открыты.');
    const replaceStartup = documents.length === 1 && draftId === startupDraftId && !hasUnsavedChanges();
    if (missing.length + (replaceStartup ? 0 : documents.length) > maxDocuments) {
      throw new Error('Для восстановления сеанса освободите место в списке вкладок.');
    }
    const restored = [];
    for (const tab of missing) {
      if (!(tab.blob instanceof Blob)) throw new Error('В сеансе отсутствуют данные одной из вкладок.');
      const next = await loadDocument(new File([tab.blob], 'workspace.plan'));
      restored.push(createSession(next, Boolean(tab.dirty), tab.id));
    }
    if (!dialog.open) return;
    if (replaceStartup) documents.splice(0, 1);
    else parkDocument();
    documents.push(...restored);
    documentIndex = documents.findIndex(item => item.draftId === workspace.active);
    dialog.close();
    activeDocument(documents[documentIndex], 'Сеанс восстановлен');
  } catch (error) {
    if (dialog.open) message.textContent = error.message || 'Не удалось восстановить сеанс.';
  } finally {
    restoreWorkspaceButton.disabled = false;
    busy = false;
  }
});

async function showDrafts() {
  const pending = flushDraft();
  const dialog = get('draft-dialog');
  const list = get('draft-list');
  const message = get('draft-message');
  list.replaceChildren();
  restoreWorkspaceButton.hidden = true;
  message.textContent = 'Загружаю черновики…';
  dialog.showModal();
  try {
    await pending;
    const [drafts, workspace] = await Promise.all([readDrafts(), readWorkspaceInfo()]);
    const opened = openTabIds();
    restoreWorkspaceButton.hidden = !restorableWorkspace(workspace) || workspace.tabs.every(tab => opened.has(tab.id));
    if (!restoreWorkspaceButton.hidden) restoreWorkspaceButton.textContent =
      `Восстановить сеанс · вкладок: ${workspace.tabs.length}`;
    message.textContent = drafts.length ? 'Выберите версию для восстановления.' : 'Черновиков пока нет.';
    const timeFormat = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'short' });
    for (const { id, name, width, height, updated, blob } of drafts) {
      const button = document.createElement('button');
      button.type = 'button';
      button.disabled = opened.has(id);
      button.textContent = `${name} · ${width} × ${height} · ${timeFormat.format(updated)}`;
      button.addEventListener('click', async () => {
        if (busy || !roomForDocument()) return;
        busy = true;
        try {
          const next = await loadDocument(new File([blob], 'draft.plan'));
          if (!dialog.open) return;
          dialog.close();
          openDocument(next, 'Черновик восстановлен. Сохраните проект, чтобы создать файл .plan.', true, id);
        } catch {
          message.textContent = 'Не удалось восстановить выбранный черновик.';
        } finally {
          busy = false;
        }
      });
      list.append(button);
    }
  } catch {
    message.textContent = 'Хранилище черновиков недоступно в этом режиме.';
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && !gesture) {
    flushDraft();
    void flushWorkspace();
  }
});

function chooseFile(mode) {
  if (busy || gesture) return;
  if (['open', 'develop'].includes(mode) && !roomForDocument()) return;
  fileMode = mode;
  replacementId = ['replace', 'refresh', 'replace-project'].includes(mode) ? state().activeId : null;
  fileInput.accept = mode === 'develop' ? '.dng' : ['embed-project', 'replace-project'].includes(mode) ? '.plan' :
    'image/png,image/jpeg,image/webp,image/gif,image/bmp,image/avif,.tif,.tiff,.dng' +
    (mode === 'open' ? ',.plan,.psd,.psb,.apng,image/apng,.zip' : '');
  fileInput.click();
}

async function attachProject(file, mode) {
  if (!/\.plan$/i.test(file.name)) throw new Error('Выберите проект План PS в формате .plan.');
  const source = await loadDocument(file);
  const current = state();
  const asset = await nestedSource(source, file.name);
  if (mode === 'replace-project') {
    const existing = current.layers.find(layer => layer.id === replacementId);
    if (!existing?.embedded?.project || existing.locked) throw new Error('Выберите разблокированный слой с вложенным проектом.');
    const next = replaceNestedSource(current, existing.id, existing.embedded.project, asset);
    projectBlob(next);
    commit(next, 'Вложенный проект заменён');
    return;
  }
  if (!canAddLayer(current, source.width * source.height)) throw new Error('Достигнут предел количества или общего размера слоёв.');
  const x = Math.round((current.width - source.width) / 2);
  const y = Math.round((current.height - source.height) / 2);
  const layer = createLayer(source.name, asset.surface, { x, y, embedded: asset.embedded });
  const next = insertLayer(current, layer);
  projectBlob(next);
  commit(next, 'Проект вложен слоем');
}

async function openNestedProject() {
  const layer = currentLayer();
  if (!layer.embedded?.project) return;
  const target = { parent: history, layerId: layer.id, project: layer.embedded.project };
  const existing = documents.findIndex((session, index) => {
    const current = index === documentIndex ? nestedTarget : session?.nestedTarget;
    return current?.parent === target.parent && current.layerId === target.layerId && current.project === target.project;
  });
  if (existing >= 0) {
    switchDocument(existing);
    return;
  }
  if (!roomForDocument()) return;
  busy = true;
  try {
    const document = await openNestedSource(layer.embedded);
    openDocument(document, 'Содержимое вложенного проекта открыто', false, undefined, target);
  } catch (error) {
    status(error.message);
  } finally { busy = false; }
}

async function applyNestedProject() {
  if (!nestedTarget) return;
  const parentIndex = documents.findIndex((session, index) => index !== documentIndex && session?.history === nestedTarget.parent);
  if (parentIndex < 0) {
    status('Родительская вкладка закрыта. Эта вкладка сохраняется как отдельный проект.');
    return;
  }
  const parent = documents[parentIndex].history.state;
  const layer = parent.layers.find(item => item.id === nestedTarget.layerId);
  if (layer?.embedded?.project !== nestedTarget.project) {
    status('Источник родительского слоя изменился. Откройте его содержимое заново.');
    return;
  }
  const snapshot = state();
  let next;
  busy = true;
  try {
    const asset = await nestedSource(snapshot, layer.embedded.name);
    if (asset.embedded.project === nestedTarget.project) {
      status('Вложенный проект уже актуален');
      return;
    }
    next = replaceNestedSource(parent, layer.id, nestedTarget.project, asset);
    projectBlob(next);
    nestedTarget = { ...nestedTarget, project: asset.embedded.project };
    saved = snapshot;
    recoveredDocument = false;
  } catch (error) {
    status(error.message);
    return;
  } finally { busy = false; }
  switchDocument(parentIndex);
  commit(next, 'Содержимое вложения применено');
}

async function chooseLinked(mode) {
  let choice = null;
  const layerId = state().activeId;
  busy = true;
  try {
    choice = await pickLinkedImage();
  } catch (error) {
    if (error.name === 'AbortError') return;
  } finally {
    busy = false;
  }
  if (choice) await readFile(choice.file, mode, { layerId, handle: choice.handle });
  else chooseFile(mode);
}

async function refreshLinked() {
  const layer = currentLayer();
  if (!layer.embedded?.linkId || layer.locked) return;
  let file;
  busy = true;
  try {
    file = await readLinkedImage(layer.embedded.linkId);
  } catch {
    // An unavailable file or expired permission can be resolved by selecting the file again.
  } finally {
    busy = false;
  }
  if (file) await readFile(file, 'refresh', { layerId: layer.id, fromLink: true });
  else {
    status('Выберите актуальный файл «' + layer.embedded.name + '»');
    void chooseLinked('refresh');
  }
}

async function readFile(file, mode, options = {}) {
  if (!file || busy || gesture) return;
  if (['open', 'develop'].includes(mode) && !roomForDocument()) return;
  busy = true;
  status('Открываю файл…');
  try {
    if (mode === 'embed-project' || mode === 'replace-project') {
      await attachProject(file, mode);
    } else if (mode === 'open' || mode === 'develop') {
      const next = mode === 'develop' ? await developRawDocument(file) : await loadDocument(file);
      openDocument(next, next.importNotice ?? 'Документ открыт');
    } else {
      const layer = await loadImageLayer(file);
      const name = file.name.slice(0, 160);
      if (mode === 'replace' || mode === 'refresh') {
        const existing = state().layers.find(item => item.id === (options.layerId ?? replacementId));
        if (!existing?.embedded || existing.locked) throw new Error('Выберите разблокированный слой с изображением.');
        const previousId = existing.embedded.linkId;
        if (mode === 'refresh' && (!previousId || (!options.fromLink && name !== existing.embedded.name))) {
          throw new Error('Выберите исходный файл или воспользуйтесь командой «Заменить источник».');
        }
        const linkId = previousId ? (mode === 'refresh' ? previousId : crypto.randomUUID()) : null;
        const embedded = linkId ? { name, linkId } : { name };
        const next = replaceImageSource(state(), existing.id, layer.surface, embedded, layer);
        if (linkId && options.handle) await rememberLinkedImage(linkId, options.handle).catch(() => {});
        const label = mode === 'refresh' ? 'Связанные слои обновлены' : 'Источник заменён';
        commit(next, label + (layer.colorNotice ?? ''));
        return;
      }
      const { width, height } = state();
      if (!canAddLayer(state(), layer.surface.width * layer.surface.height)) {
        throw new Error('Достигнут предел количества или общего размера слоёв.');
      }
      layer.x = Math.round((width - layer.surface.width) / 2);
      layer.y = Math.round((height - layer.surface.height) / 2);
      if (mode === 'embed') layer.embedded = { name };
      if (mode === 'linked') {
        const linkId = crypto.randomUUID();
        layer.embedded = { name, linkId };
        if (options.handle) await rememberLinkedImage(linkId, options.handle).catch(() => {});
      }
      const label = { embed: 'Изображение встроено', linked: 'Изображение связано с файлом' }[mode] ?? 'Изображение добавлено слоем';
      commit(insertLayer(state(), layer), label + (layer.colorNotice ?? ''));
    }
  } catch (error) {
    status(error instanceof DOMException ? 'Не удалось открыть изображение' : error.message);
  } finally {
    busy = false;
  }
}

fileInput.addEventListener('change', () => {
  const [file] = fileInput.files;
  fileInput.value = '';
  void readFile(file, fileMode);
});

function sequenceMessage(message) {
  const note = get('new-sequence-message');
  note.hidden = !message;
  note.textContent = message;
}

async function openImageSequence(files, dialog = null) {
  if (busy || gesture || !files.length || !roomForDocument()) return;
  const name = dialog?.querySelector('[name="name"]').value.trim();
  const message = 'Загружаю кадры…';
  busy = true;
  if (dialog) sequenceMessage(message);
  status(message);
  try {
    const next = await loadImageSequence(files, name === 'Без названия' ? undefined : name);
    if (dialog && !dialog.open) {
      status('Импорт кадров отменён');
      return;
    }
    dialog?.close();
    openDocument(next, next.importNotice, true);
    scheduleDraft();
    showTimeline();
  } catch (error) {
    if (dialog?.open) sequenceMessage(error.message);
    status(dialog && !dialog.open ? 'Импорт кадров отменён' : error.message);
  } finally {
    busy = false;
  }
}

frameFiles.addEventListener('change', () => {
  const files = Array.from(frameFiles.files);
  frameFiles.value = '';
  const dialog = get('new-dialog');
  if (dialog.open) void openImageSequence(files, dialog);
});

viewport.addEventListener('dragover', event => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  viewport.classList.add('drag-over');
});
viewport.addEventListener('dragleave', () => viewport.classList.remove('drag-over'));
viewport.addEventListener('drop', event => {
  event.preventDefault();
  viewport.classList.remove('drag-over');
  const files = Array.from(event.dataTransfer.files);
  if (files.length > 1) void openImageSequence(files);
  else void readFile(files[0], 'open');
});

function newDialog() {
  if (!roomForDocument()) return;
  sequenceMessage('');
  get('new-dialog').showModal();
}

function resizeDialog() {
  const form = get('resize-form');
  form.elements.namedItem('width').value = state().width;
  form.elements.namedItem('height').value = state().height;
  get('resize-dialog').showModal();
}

const gridForm = get('grid-form');
const gridField = name => gridForm.elements.namedItem(name);
let guideDraft = [];

function syncGridButton() {
  const activeGuides = grid.guidesVisible && state().guides.length > 0;
  action('grid-settings').setAttribute('aria-pressed', String(grid.visible || grid.snap || grid.rulers || activeGuides));
}

function showGuideMessage(message) {
  get('guide-message').textContent = message;
  get('guide-message').hidden = !message;
}

function activeGuide() {
  return guideDraft.find(line => guideKey(line) === gridField('guide').value);
}

function updateGuideInput() {
  gridField('position').max = gridField('axis').value === 'x' ? state().width : state().height;
}

function syncGuideFields() {
  const selected = activeGuide();
  gridField('axis').value = selected?.axis ?? 'x';
  gridField('position').value = selected?.position ?? '';
  updateGuideInput();
  action('save-guide').textContent = selected ? 'Изменить направляющую' : 'Добавить направляющую';
  action('remove-guide').hidden = !selected;
  showGuideMessage('');
}

function renderGuideDraft(key = '') {
  const select = gridField('guide');
  select.replaceChildren(new Option('Новая направляющая', ''), ...guideDraft.map(line =>
    new Option((line.axis === 'x' ? 'Вертикальная · X ' : 'Горизонтальная · Y ') + line.position + ' px', guideKey(line))));
  select.value = key;
  syncGuideFields();
}

function stageGuide() {
  const selected = activeGuide();
  const next = { axis: gridField('axis').value, position: gridField('position').valueAsNumber };
  if (!validGuides([next], state().width, state().height)) {
    showGuideMessage('Укажите целую координату в пределах холста.');
    return false;
  }
  const key = guideKey(next);
  if (guideDraft.some(line => line !== selected && guideKey(line) === key)) {
    showGuideMessage('Такая направляющая уже есть.');
    return false;
  }
  if (!selected && guideDraft.length >= MAX_GUIDES) {
    showGuideMessage('В проекте может быть до ' + MAX_GUIDES + ' направляющих.');
    return false;
  }
  guideDraft = selected ? guideDraft.map(line => line === selected ? next : line) : [...guideDraft, next];
  renderGuideDraft(key);
  return true;
}

function guidesFromSelection() {
  if (!selection) return;
  const { x, y, width, height } = selection;
  const edges = [
    { axis: 'x', position: x }, { axis: 'x', position: x + width },
    { axis: 'y', position: y }, { axis: 'y', position: y + height },
  ];
  const keys = new Set(guideDraft.map(guideKey));
  const added = edges.filter(line => !keys.has(guideKey(line)));
  if (guideDraft.length + added.length > MAX_GUIDES) {
    showGuideMessage('В проекте может быть до ' + MAX_GUIDES + ' направляющих.');
    return;
  }
  guideDraft = [...guideDraft, ...added];
  renderGuideDraft();
  showGuideMessage(added.length ? 'Направляющие добавлены по границам выделения.' : 'Направляющие по этим границам уже есть.');
}

function showGridSettings() {
  gridField('visible').checked = grid.visible;
  gridField('snap').checked = grid.snap;
  gridField('step').value = grid.step;
  gridField('rulers').checked = grid.rulers;
  gridField('guides-visible').checked = grid.guidesVisible;
  gridField('guides-snap').checked = grid.guidesSnap;
  guideDraft = state().guides;
  action('guides-from-selection').disabled = !selection;
  renderGuideDraft();
  get('grid-dialog').showModal();
}

gridField('axis').addEventListener('change', updateGuideInput);
gridField('guide').addEventListener('change', syncGuideFields);
gridForm.addEventListener('submit', event => {
  event.preventDefault();
  const position = gridField('position').valueAsNumber;
  const selected = activeGuide();
  if (Number.isFinite(position) && (position !== selected?.position || gridField('axis').value !== selected?.axis) && !stageGuide()) return;
  const data = new FormData(event.target);
  const step = Number(data.get('step'));
  if (!Number.isInteger(step) || step < 4 || step > 1024) return;
  grid = { step, visible: data.has('visible'), snap: data.has('snap'),
    rulers: data.has('rulers'), guidesVisible: data.has('guides-visible'), guidesSnap: data.has('guides-snap') };
  get('grid-dialog').close();
  if (guideDraft.length !== state().guides.length ||
      guideDraft.some((line, index) => guideKey(line) !== guideKey(state().guides[index]))) {
    commit({ ...state(), guides: guideDraft }, 'Направляющие обновлены');
  } else {
    syncGridButton();
    drawOverlay();
  }
});

get('resize-form').addEventListener('submit', event => {
  event.preventDefault();
  const data = new FormData(event.target);
  const width = Number(data.get('width'));
  const height = Number(data.get('height'));
  if (!validSize(width, height)) return;
  get('resize-dialog').close();
  if (width === state().width && height === state().height) return;
  const center = data.get('anchor') === 'center';
  const dx = center ? Math.floor((width - state().width) / 2) : 0;
  const dy = center ? Math.floor((height - state().height) / 2) : 0;
  const layers = state().layers.map(layer => ({ ...layer, x: layer.x + dx, y: layer.y + dy }));
  const groups = shiftGroupMasks(state().groups, dx, dy);
  const compositions = shiftCompositions(state(), dx, dy);
  const artboards = moveArtboards(state().artboards, dx, dy);
  if (!compositions || [...layers, ...artboards, ...groups.flatMap(group => group.mask ? [group.mask] : [])]
    .some(item => Math.abs(item.x) > MAX_LAYER_OFFSET || Math.abs(item.y) > MAX_LAYER_OFFSET)) {
    status('Новые координаты выходят за допустимые пределы');
    return;
  }
  selection = null;
  polygonDraft = null;
  cloneOrigin = null;
  const regions = shiftRegions(state().regions, dx, dy, width, height);
  const selections = shiftSelectionMasks(state().selections, dx, dy, width, height);
  const guides = moveGuides(state().guides, dx, dy, width, height);
  commit({ ...state(), width, height, layers, groups, regions, artboards, selections, compositions, guides },
    'Размер холста изменён');
  fit();
});

get('new-form').addEventListener('submit', event => {
  event.preventDefault();
  if (busy || gesture) return;
  const data = new FormData(event.target);
  const width = Number(data.get('width'));
  const height = Number(data.get('height'));
  const name = data.get('name').trim() || 'Без названия';
  if (!validSize(width, height) || !roomForDocument()) return;
  get('new-dialog').close();
  openDocument(createDocument(name, width, height), 'Новый документ');
});

const exportForm = get('export-form');
const exportDialog = get('export-dialog');
let exportScope = null;
const timelineDialog = get('timeline-dialog');
let pendingFrame;
let paintingFrame = false;

function frameRenderError(error) {
  status('Не удалось показать кадр. ' + error.message);
}

async function paintPendingFrames() {
  paintingFrame = true;
  try {
    while (pendingFrame) {
      const { frame, render, revision } = pendingFrame;
      pendingFrame = null;
      const isCurrent = () => timelineDialog.open && revision === linearRevision;
      if (!isCurrent()) continue;
      try {
        await render(frame, surface, isCurrent);
      } catch (error) {
        if (isCurrent()) frameRenderError(error);
      }
    }
  } finally {
    paintingFrame = false;
  }
}

const showTimeline = createTimeline(timelineDialog, {
  getState: state,
  createRenderer: next => createAnimationRenderer(next,
    (scene, target) => previewCache.render(scene, target), linearPreview),
  onRenderError: frameRenderError,
  paint: (frame, render, playback = false) => {
    cancelAnimationFrame(linearFrame);
    if (!playback) linearRevision++;
    pendingFrame = frame ? { frame, render, revision: linearRevision } : null;
    if (!frame) drawSurface();
    else if (!paintingFrame) void paintPendingFrames();
    drawOverlay();
  },
  restore: () => {
    pendingFrame = null;
    drawSurface();
    drawOverlay();
  },
  exportSelection: (current, numbers, notify) => showExportDialog({ current, numbers, notify }),
  save: next => {
    const current = state();
    if (next.layers === current.layers && next.compositions === current.compositions &&
        JSON.stringify(next.animation) === JSON.stringify(current.animation)) return;
    commit(next, next.animation?.frames.length ? 'Кадры анимации сохранены' : 'Кадры анимации удалены');
  },
});
const compositionDialog = get('composition-dialog');
const compositionForm = get('composition-form');
const compositionField = name => compositionForm.elements.namedItem(name);
let compositionPreviewFrame = 0;

function selectedComposition() {
  return state().compositions.find(item => item.id === compositionField('entry').value);
}

function syncCompositionForm() {
  const selected = selectedComposition();
  const names = new Set(state().compositions.map(item => item.name));
  let number = names.size + 1;
  while (names.has('Вариант ' + number)) number++;
  compositionField('name').value = selected?.name ?? 'Вариант ' + number;
  compositionField('name').setCustomValidity('');
  get('composition-actions').hidden = !selected;
  get('composition-preview-field').hidden = !selected;
  get('save-composition').textContent = selected ? 'Сохранить имя' : 'Сохранить вариант';
  renderCompositionPreview();
}

function showCompositions() {
  cancelAnimationFrame(compositionPreviewFrame);
  compositionDialog.removeAttribute('data-preview');
  compositionField('preview').checked = false;
  drawSurface();
  drawOverlay();
  const current = state();
  const entries = current.compositions;
  const choices = entries.map(item => new Option(item.name, item.id));
  if (entries.length < MAX_COMPOSITIONS) choices.unshift(new Option('Новый вариант', ''));
  const select = compositionField('entry');
  select.replaceChildren(...choices);
  const match = entries.find(item => applyComposition(current, item) === current);
  if (match) select.value = match.id;
  syncCompositionForm();
  compositionDialog.showModal();
}

compositionField('entry').addEventListener('change', syncCompositionForm);
compositionField('name').addEventListener('input', event => event.target.setCustomValidity(''));
compositionField('preview').addEventListener('change', renderCompositionPreview);

function renderCompositionPreview() {
  cancelAnimationFrame(compositionPreviewFrame);
  const entry = compositionField('preview').checked ? selectedComposition() : null;
  compositionDialog.toggleAttribute('data-preview', Boolean(entry));
  compositionPreviewFrame = requestAnimationFrame(() => {
    if (!compositionDialog.open) return;
    if (entry) renderPreview(applyComposition(state(), entry));
    else drawSurface();
    drawOverlay();
  });
}

compositionDialog.addEventListener('close', () => {
  if (compositionDialog.open) return;
  cancelAnimationFrame(compositionPreviewFrame);
  if (!compositionDialog.hasAttribute('data-preview')) return;
  compositionDialog.removeAttribute('data-preview');
  drawSurface();
  drawOverlay();
});

function saveComposition(recapture = false) {
  const current = state();
  const field = compositionField('name');
  const name = field.value.trim();
  const old = selectedComposition();
  const used = current.compositions.some(item => item.id !== old?.id && item.name.toLowerCase() === name.toLowerCase());
  field.setCustomValidity(!name ? 'Введите имя варианта.' : used ? 'Вариант с таким именем уже есть.' : '');
  if (!field.reportValidity() || (!old && current.compositions.length >= MAX_COMPOSITIONS)) return;
  const capture = !old || recapture;
  const entry = capture ? captureComposition(current, old?.id ?? crypto.randomUUID(), name) : { ...old, name };
  compositionDialog.close();
  if (!capture && name === old.name) return;
  const compositions = old ? current.compositions.map(item => item.id === old.id ? entry : item) : [...current.compositions, entry];
  commit({ ...current, compositions }, capture ? 'Вариант монтажа сохранён' : 'Вариант монтажа переименован');
}

compositionForm.addEventListener('submit', event => {
  event.preventDefault();
  saveComposition();
});

const savedSelectionDialog = get('saved-selection-dialog');
const savedSelectionForm = get('saved-selection-form');
const selectionField = name => savedSelectionForm.elements.namedItem(name);

function selectedSavedMask() {
  return state().selections.find(item => item.id === selectionField('entry').value);
}

function selectionNote(message) {
  get('saved-selection-note').hidden = !message;
  get('saved-selection-note').textContent = message;
}

function syncSavedSelections() {
  const entry = selectedSavedMask();
  selectionField('name').value = entry?.name ?? 'Выделение ' + (state().selections.length + 1);
  action('load-selection').disabled = !entry;
  action('remove-selection').disabled = !entry;
  const submit = savedSelectionForm.querySelector('button[type="submit"]');
  submit.textContent = entry ? 'Обновить из текущего' : 'Сохранить текущее';
  submit.disabled = !selection || (!entry && state().selections.length >= MAX_SAVED_SELECTIONS);
  selectionNote(!selection && !entry ? 'Создайте выделение на холсте или выберите сохранённое.' : '');
}

function showSavedSelections() {
  const entries = state().selections;
  const choices = entries.map(entry => new Option(entry.name, entry.id));
  const select = selectionField('entry');
  select.replaceChildren(new Option('Новое выделение', ''), ...choices);
  if ((!selection || entries.length >= MAX_SAVED_SELECTIONS) && entries.length) select.value = entries[0].id;
  syncSavedSelections();
  savedSelectionDialog.showModal();
}

selectionField('entry').addEventListener('change', syncSavedSelections);
savedSelectionForm.addEventListener('submit', event => {
  event.preventDefault();
  const current = state();
  const previous = selectedSavedMask();
  const name = selectionField('name').value.trim();
  if (!name || !selection || (!previous && current.selections.length >= MAX_SAVED_SELECTIONS)) return;
  const previousSize = previous ? previous.mask.width * previous.mask.height : 0;
  if (!hasRasterBudget(current, selection.width * selection.height - previousSize)) {
    selectionNote('Для этого выделения недостаточно памяти проекта.');
    return;
  }
  const { x, y } = selection;
  const entry = { id: previous?.id ?? crypto.randomUUID(), name, x, y, mask: selectionMask(selection),
    ...(selection.mask ? { soft: true } : {}) };
  const selections = previous ? current.selections.map(item => item.id === previous.id ? entry : item) : [...current.selections, entry];
  savedSelectionDialog.close();
  commit({ ...current, selections }, 'Выделение сохранено в проекте');
});

const regionForm = get('region-form');
const regionDialog = get('region-dialog');
const regionField = name => regionForm.elements.namedItem(name);
const regionFields = ['x', 'y', 'width', 'height'];

function setRegionRectangle(rectangle) {
  for (const key of regionFields) regionField(key).value = rectangle[key];
}

function readRegion(id) {
  return { id, name: regionField('name').value.trim(),
    ...Object.fromEntries(regionFields.map(key => [key, regionField(key).valueAsNumber])) };
}

function showRegionError(message) {
  get('region-error').hidden = !message;
  get('region-error').textContent = message;
}

function syncRegion() {
  const active = state().regions.find(region => region.id === regionField('region').value);
  regionField('name').value = active?.name ?? 'Область ' + (state().regions.length + 1);
  setRegionRectangle(active ?? selection ?? wholeSelection());
  action('region-selection').disabled = !selection;
  action('region-remove').hidden = !active;
  regionForm.querySelector('button[type="submit"]').disabled = !active && state().regions.length >= MAX_REGIONS;
  showRegionError('');
}

function showRegions() {
  const choices = state().regions.map(region => new Option(region.name, region.id));
  regionField('region').replaceChildren(new Option('Новая область', ''), ...choices);
  if (state().regions.length >= MAX_REGIONS) regionField('region').value = state().regions[0].id;
  regionField('format').value = 'png';
  regionField('format').querySelector('[value="tiff-linear"]').disabled = !state().linearRgb;
  syncRegion();
  regionDialog.showModal();
}

regionField('region').addEventListener('change', syncRegion);
regionForm.addEventListener('submit', event => {
  event.preventDefault();
  const current = state();
  const id = regionField('region').value;
  const region = readRegion(id || crypto.randomUUID());
  if (!validRegion(region, current.width, current.height)) {
    showRegionError('Введите имя и размеры области в пределах холста.');
    return;
  }
  if (!id && current.regions.length >= MAX_REGIONS) return;
  const regions = id ? current.regions.map(item => item.id === id ? region : item) : [...current.regions, region];
  regionDialog.close();
  commit({ ...current, regions }, 'Область экспорта сохранена');
});

function exportOptions() {
  const format = exportForm.elements.namedItem('format').value;
  const photoshop = /^ps[db]/.test(format);
  const scaleInput = exportForm.elements.namedItem('scale');
  const fixedScale = photoshop || [
    'tiff-source', 'tiff-channels', 'tiff-working', 'tiff-linear', 'tiff-srgb16', 'tiff-selection', 'zip-linear-regions',
  ].includes(format);
  const scale = fixedScale ? 100 : Number(scaleInput.value) || 100;
  const range = !exportScope && frameExportFormats.includes(format) ? {
    first: exportForm.elements.namedItem('first-frame').valueAsNumber,
    last: exportForm.elements.namedItem('last-frame').valueAsNumber,
  } : undefined;
  return {
    format, photoshop, fixedScale, scale, range, quality: Number(exportForm.elements.namedItem('quality').value),
    columns: exportForm.elements.namedItem('columns').valueAsNumber,
    gap: exportForm.elements.namedItem('gap').valueAsNumber,
    manifest: exportForm.elements.namedItem('manifest').checked,
  };
}

function syncExportDialog() {
  const formatSelect = exportForm.elements.namedItem('format');
  const current = exportScope?.current ?? state();
  const areas = current.regions;
  const linearAreas = areas.length + current.artboards.length;
  const variants = current.compositions;
  const frames = current.animation?.frames ?? [];
  const layer = activeLayer(current);
  const originalTiff = layer.sourceRaster;
  const workingTiff = workingRaster(layer);
  for (const option of formatSelect.options) {
    const frameFormat = frameExportFormats.includes(option.value);
    option.hidden = Boolean(exportScope) && !frameFormat;
    option.disabled = option.hidden || (frameFormat && !frames.length);
  }
  if (!exportScope) {
    const sourceOption = formatSelect.querySelector('[value="tiff-source"]');
    sourceOption.disabled = !originalTiff;
    const sourceModel = originalTiff?.model === 'cmyk' ? ' CMYK' : '';
    sourceOption.textContent = originalTiff ?
      `TIFF · исходник${sourceModel} ${originalTiff.depth} бит` : 'TIFF · исходник';
    formatSelect.querySelector('[value="tiff-channels"]').disabled = !layer.channelCorrections?.length;
    formatSelect.querySelector('[value="tiff-working"]').disabled = !workingTiff;
    formatSelect.querySelector('[value="tiff-linear"]').disabled = !current.linearRgb;
    formatSelect.querySelector('[value="tiff-srgb16"]').disabled = !current.linearRgb;
    formatSelect.querySelector('[value="tiff-selection"]').disabled = !current.linearRgb || !selection;
    formatSelect.querySelector('[value="zip-regions"]').disabled = !areas.length;
    formatSelect.querySelector('[value="zip-linear-regions"]').disabled = !current.linearRgb || !linearAreas;
    formatSelect.querySelector('[value="zip-compositions"]').disabled = !variants.length;
  }
  if (!formatSelect.value || formatSelect.selectedOptions[0]?.disabled) {
    formatSelect.value = exportScope ? 'apng' : 'png';
  }
  get('export-title').textContent = exportScope ? 'Экспорт выбранных кадров' : 'Экспорт изображения';
  const frameSelection = get('export-frame-selection');
  frameSelection.hidden = !exportScope;
  frameSelection.textContent = exportScope ? 'Кадры на шкале ' + formatFrameNumbers(exportScope.numbers) : '';
  const { format, photoshop, fixedScale, scale, quality, range } = exportOptions();
  const firstFrame = exportForm.elements.namedItem('first-frame');
  const lastFrame = exportForm.elements.namedItem('last-frame');
  get('export-frame-range').hidden = !range;
  firstFrame.disabled = lastFrame.disabled = !range;
  firstFrame.max = lastFrame.max = frames.length;
  lastFrame.min = range?.first || 1;
  const interval = range && frameInterval(frames, range.first, range.last);
  const frameCount = exportScope ? frames.length : (interval?.length ?? 0);
  const maxPlays = format === 'animated-webp' ? 65535 : format === 'gif' ? 65536 : Infinity;
  formatSelect.setCustomValidity(current.animation?.plays > maxPlays ?
    'Для этого формата выберите до ' + maxPlays + ' проигрываний.' : '');
  const layerTiff = format === 'tiff-working' ? workingTiff :
    ['tiff-source', 'tiff-channels'].includes(format) ? originalTiff : null;
  const { width, height } = layerTiff ?? (format === 'tiff-selection' ? selection : exportDimensions(current, scale));
  const qualityField = get('export-quality-control');
  const scaleInput = exportForm.elements.namedItem('scale');
  const columnsInput = exportForm.elements.namedItem('columns');
  const gapInput = exportForm.elements.namedItem('gap');
  const sheet = format === 'sprite-sheet';
  const enteringSheet = sheet && columnsInput.disabled;
  get('sheet-controls').hidden = !sheet;
  columnsInput.disabled = gapInput.disabled = !sheet;
  columnsInput.max = Math.max(1, frameCount);
  if (sheet && frameCount && ((enteringSheet && !columnsInput.value) || columnsInput.valueAsNumber > frameCount)) {
    columnsInput.value = suggestFrameColumns(width, height, frameCount);
  }
  const layout = sheet ? frameSheetLayout(width, height, frameCount, columnsInput.valueAsNumber, gapInput.valueAsNumber) : null;
  scaleInput.disabled = fixedScale;
  const oversized = format === 'zip-regions' ? areas.some(area => {
    const size = exportDimensions(area, scale);
    return !validSize(size.width, size.height);
  }) : layout ? !validSize(layout.width, layout.height) : !validSize(width, height);
  scaleInput.setCustomValidity(!fixedScale && oversized ? 'Допустимый размер — до 4096 px по стороне.' : '');
  get('export-scale-control').hidden = fixedScale;
  qualityField.hidden = !['jpeg', 'webp', 'animated-webp'].includes(format);
  qualityField.firstChild.textContent = `Качество, ${quality}% `;
  const note = get('export-note');
  const description = format === 'tiff-linear' ?
    'Сохраняется композиция холста в линейном RGB Float32 с профилем ICC.' :
    format === 'tiff-srgb16' ?
    'Композиция преобразуется в 16-битный sRGB. Значения за пределами SDR ограничиваются.' :
    format === 'tiff-selection' ?
    'Сохраняется выделенная часть композиции Float32. Граница выделения определяет прозрачность.' :
    format === 'tiff-channels' ?
    'Сохраняется результат поканальной коррекции TIFF в исходной глубине.' :
    format === 'tiff-working' ?
    'Сохраняются рабочие пиксели слоя с линейным ICC. Маски, эффекты и трансформация остаются в проекте.' :
    format === 'tiff-source' ? 'Сохраняются каналы исходного слоя до правок и трансформаций.' :
    format === 'zip-documents' ? 'Каждый открытый документ будет сохранён отдельным PNG.' :
    format === 'zip-regions' ? 'Каждая именованная область видимого изображения будет сохранена отдельным PNG.' :
    format === 'zip-linear-regions' ?
    'Каждая сохранённая и монтажная область будет записана в отдельный TIFF Float32.' :
    format === 'zip-compositions' ? 'Каждый вариант монтажа будет сохранён отдельным PNG на весь холст.' :
    format === 'apng' ? 'APNG сохраняет прозрачность и длительность выбранных кадров.' :
    format === 'animated-webp' ? 'WebP сохраняет прозрачность и использует выбранное качество сжатия.' :
    format === 'gif' ? 'GIF использует до 256 цветов на кадр. Полупрозрачные пиксели округляются до прозрачных или непрозрачных.' :
    format === 'zip-frames' ? 'Каждый кадр будет сохранён как отдельный PNG. В ZIP также войдёт список с длительностью кадров.' :
    format === 'sprite-sheet' ? 'Кадры располагаются слева направо и сверху вниз. Промежутки остаются прозрачными.' :
    format === 'zip-layers' ? 'Каждый видимый обычный слой будет сохранён отдельным PNG в границах холста. Корректирующие слои пропускаются.' :
    photoshop && !format.endsWith('-flat') ? 'Текст, фигуры, встроенные изображения и трансформации записываются как растры. Для корректирующих слоёв, стилей и фильтров доступен сведённый экспорт.' : '';
  note.textContent = description;
  note.hidden = !description;
  get('export-dimensions').textContent = format === 'zip-regions' ? `${areas.length} PNG` :
    format === 'zip-linear-regions' ? `${linearAreas} TIFF` :
    format === 'zip-compositions' ? `${variants.length} PNG` :
    sheet ? (layout ? `${layout.width} × ${layout.height} px · Кадров ${frameCount}` : '') :
    (range || exportScope) ? (frameCount ? `Кадров ${frameCount} · ${width} × ${height} px` : '') :
    (format === 'zip-documents' ? '' : `${width} × ${height} px`);
}

function clearExportScope() {
  const scope = exportScope;
  if (!scope) return;
  exportScope = null;
  exportForm.elements.namedItem('format').value = scope.previousFormat;
  return scope;
}

function showExportDialog(scope) {
  if (busy || exportDialog.open) return false;
  clearExportScope();
  const format = exportForm.elements.namedItem('format');
  exportScope = scope ? { ...scope, previousFormat: format.value } : null;
  const current = exportScope?.current ?? state();
  const count = current.animation?.frames.length ?? 0;
  const columns = exportForm.elements.namedItem('columns');
  if (columns.valueAsNumber > count) columns.value = '';
  exportForm.elements.namedItem('first-frame').value = 1;
  exportForm.elements.namedItem('last-frame').value = Math.max(1, count);
  columns.disabled = true;
  syncExportDialog();
  exportDialog.showModal();
  return true;
}

exportDialog.addEventListener('close', () => {
  if (!exportDialog.open) clearExportScope()?.notify('');
});
exportForm.addEventListener('input', syncExportDialog);
exportForm.addEventListener('submit', async event => {
  event.preventDefault();
  const { format, scale, quality, columns, gap, manifest, range } = exportOptions();
  if (busy || (exportScope && !frameExportFormats.includes(format))) return;
  const scope = clearExportScope();
  const current = scope?.current ?? state();
  busy = true;
  exportDialog.close();
  const report = (message, running = false) => {
    status(message);
    scope?.notify(message, running);
  };
  report('Экспортирую…', true);
  try {
    const options = { scale, quality, columns, gap, manifest, range, selection: scope ? null : selection };
    const exportDocuments = format === 'zip-documents' ?
      documents.map((item, index) => index === documentIndex ? current : item.history.state) : [];
    const output = format.startsWith('zip-') ?
      await exportBatch(current, exportDocuments, format, scale, { range }) :
      await exportImage(current, format, options);
    report(output ? 'Экспорт готов' : 'Экспорт отменён');
  } catch (error) {
    report(error.message);
  } finally {
    busy = false;
  }
});

async function save() {
  busy = true;
  const snapshot = state();
  try {
    if (await saveProject(snapshot)) {
      saved = snapshot;
      recoveredDocument = false;
      renderDocumentTabs();
      scheduleWorkspace();
      status('Проект .plan сохранён');
    } else {
      status('Сохранение отменено');
    }
  } catch (error) {
    status(error.message);
  } finally {
    busy = false;
  }
}

async function copyPixels(merged) {
  const document = state();
  const copy = { ...prepareClipboardCopy(document, selection, merged, linearPreview.yieldFrame), token: null };
  const { image } = copy;
  internalClipboard = copy;
  try {
    copy.token = await writeClipboardPng(image, document.linearRgb ? crypto.randomUUID?.() : null);
    if (internalClipboard === copy) status('Изображение скопировано в буфер Windows');
  } catch {
    try {
      await image;
      if (internalClipboard === copy) status('Изображение скопировано во внутренний буфер План PS');
    } catch (error) {
      if (internalClipboard === copy) internalClipboard = null;
      status(error.message);
    }
  }
}

function pasteBlob(blob) {
  return readFile(new File([blob], 'Вставка.png', { type: blob.type }), 'import');
}

async function pasteInternalCopy(copy, destination) {
  try {
    const raster = await copy.raster;
    if (history !== destination || busy || gesture) return;
    if (raster) {
      commit(insertClipboardRaster(state(), raster), 'Вставлен слой Float32');
      return;
    }
    const blob = await copy.image;
    if (history === destination) await pasteBlob(blob);
  } catch (error) {
    if (history === destination) status(error.message);
  }
}

async function pastePixels(eventImage = null) {
  const destination = history;
  const copy = internalClipboard;
  if (navigator.clipboard?.read && (!eventImage || (eventImage.type === 'image/png' && copy?.token))) {
    try {
      const items = await navigator.clipboard.read();
      const image = items.find(item => item.types.includes('image/png'));
      if (image && await matchesClipboardToken(image, copy?.token)) {
        await pasteInternalCopy(copy, destination);
        return;
      }
      if (image && !eventImage) {
        const blob = await image.getType('image/png');
        if (history === destination) await pasteBlob(blob);
        return;
      }
    } catch {
      // The editor clipboard remains available when OS access is restricted.
    }
  }
  if (history !== destination) return;
  if (eventImage) {
    await readFile(eventImage, 'import');
    return;
  }
  if (!copy) {
    status('В буфере обмена нет изображения');
    return;
  }
  await pasteInternalCopy(copy, destination);
}

document.addEventListener('paste', event => {
  if (busy || gesture || query('dialog[open]') || event.target.matches?.('input, textarea, [contenteditable="true"]')) return;
  const image = Array.from(event.clipboardData?.files ?? []).find(file => file.type.startsWith('image/') && file.type !== 'image/svg+xml');
  if (image) {
    event.preventDefault();
    void pastePixels(image);
  } else if (internalClipboard) {
    event.preventDefault();
    void pasteInternalCopy(internalClipboard, history);
  }
});

const actions = {
  compositions: showCompositions,
  timeline: showTimeline,
  'recapture-composition': () => saveComposition(true),
  'apply-composition': () => {
    const entry = selectedComposition();
    if (!entry) return;
    compositionDialog.close();
    const next = applyComposition(state(), entry);
    const message = 'Применён вариант «' + entry.name + '»';
    if (next === state()) status(message);
    else commit(next, message);
  },
  'remove-composition': () => {
    const entry = selectedComposition();
    if (!entry) return;
    compositionDialog.close();
    const current = state();
    const compositions = current.compositions.filter(item => item.id !== entry.id);
    const animation = removeAnimationSource(current.animation, entry.id);
    commit({ ...current, compositions, animation }, animation === current.animation ?
      'Вариант монтажа удалён' : 'Вариант и связанные кадры удалены');
  },
  'saved-selections': showSavedSelections,
  'load-selection': () => {
    const entry = selectedSavedMask();
    if (!entry) return;
    savedSelectionDialog.close();
    polygonDraft = null;
    showSelection(combineSelections(selection, selectionFromMask(entry), selectionMode.value));
  },
  'remove-selection': () => {
    const entry = selectedSavedMask();
    if (!entry) return;
    savedSelectionDialog.close();
    commit({ ...state(), selections: state().selections.filter(item => item.id !== entry.id) }, 'Сохранённое выделение удалено');
  },
  regions: showRegions,
  artboards: editArtboards,
  'region-selection': () => { if (selection) setRegionRectangle(selection); },
  'region-export': async () => {
    const region = readRegion(crypto.randomUUID());
    if (!validRegion(region, state().width, state().height)) {
      showRegionError('Введите имя и размеры области в пределах холста.');
      return;
    }
    busy = true;
    showRegionError('');
    try {
      const saved = await exportRegion(state(), region, regionField('format').value);
      const message = saved ? 'Файл области готов' : 'Экспорт отменён';
      showRegionError(message);
      status(message);
    } catch (error) {
      showRegionError(error.message);
    } finally { busy = false; }
  },
  'region-show': () => {
    const region = readRegion(crypto.randomUUID());
    if (!validRegion({ ...region, name: 'Предпросмотр' }, state().width, state().height)) {
      showRegionError('Введите размеры области в пределах холста.');
      return;
    }
    regionDialog.close();
    polygonDraft = null;
    selectTool('marquee');
    showSelection(Object.fromEntries(regionFields.map(key => [key, region[key]])));
  },
  'region-remove': () => {
    const id = regionField('region').value;
    if (!id) return;
    regionDialog.close();
    commit({ ...state(), regions: state().regions.filter(region => region.id !== id) }, 'Область экспорта удалена');
  },
  'warp-apply': applyWarp,
  'warp-cancel': resetWarp,
  'selection-invert': invertSelection,
  'selection-resize': () => get('selection-resize-dialog').showModal(),
  print: () => previewPrint(state()),
  'vector-mask': () => {
    const layer = currentLayer();
    if (!layer.locked) editVectorMask(layer, state().contours);
  },
  'toggle-clipping': () => {
    const layer = currentLayer();
    const { layers } = state();
    if (layer.locked || !clippingBase(layers, layers.indexOf(layer))) return;
    const clipped = !layer.clipped;
    commit(withLayer(state(), layer.id, { clipped }), clipped ? 'Обтравочная маска включена' : 'Обтравочная маска выключена');
  },
  'layer-filters': showLayerFilters,
  'source-channels': () => editSourceChannels(currentLayer(), canCorrectChannelLayer(currentLayer())),
  'layer-style': showLayerStyle,
  macros: macroEditor.open,
  'soft-proof': () => previewProof(state()),
  'develop-raw': () => chooseFile('develop'),
  'embed-image': () => chooseFile('embed'),
  'embed-project': () => chooseFile('embed-project'),
  'open-nested': () => void openNestedProject(),
  'update-nested': () => void applyNestedProject(),
  'link-image': () => void chooseLinked('linked'),
  'replace-embedded': () => {
    const embedded = currentLayer().embedded;
    if (embedded?.project) chooseFile('replace-project');
    else if (embedded?.linkId) void chooseLinked('replace');
    else chooseFile('replace');
  },
  'refresh-linked': () => void refreshLinked(),
  'detach-linked': () => {
    const layer = currentLayer();
    if (layer.embedded?.linkId && !layer.locked) {
      commit(withLayer(state(), layer.id, { embedded: { name: layer.embedded.name } }), 'Создана независимая встроенная копия');
    }
  },
  'rasterize-embedded': rasterizeEmbedded,
  'copy-pixels': () => copyPixels(false),
  'paste-pixels': pastePixels,
  'brush-settings': showBrushSettings,
  'clone-source': () => {
    pickingCloneSource = !pickingCloneSource;
    toolOptions();
    if (pickingCloneSource) status('Щёлкните на холсте, чтобы указать источник');
  },
  'grid-settings': showGridSettings,
  'save-guide': stageGuide,
  'guides-from-selection': guidesFromSelection,
  'remove-guide': () => {
    guideDraft = guideDraft.filter(line => line !== activeGuide());
    renderGuideDraft();
  },
  'crop-apply': applyCropFrame,
  'distribute-x': () => distribute('x'),
  'distribute-y': () => distribute('y'),
  'merge-layers': mergeSelectedLayers,
  'linear-merge': openLinearMerge,
  'linear-rgb': () => {
    const linearRgb = !state().linearRgb;
    commit({ ...state(), linearRgb }, linearRgb ? 'Линейное сведение включено' : 'Совместимое сведение включено');
  },
  'align-layers': () => commit(alignLayers(state(), movableLayers(), get('align-mode').value), 'Слои выровнены'),
  'selection-mask': () => get('selection-mask-dialog').showModal(),
  drafts: showDrafts,
  'add-adjustment': () => showAdjustmentDialog(true),
  'edit-adjustment': () => showAdjustmentDialog(false),
  'add-group': () => showGroupDialog(),
  'resize-canvas': resizeDialog,
  'flip-x': () => commit(withLayer(state(), state().activeId, { flipX: !currentLayer().flipX }), 'Горизонтальное отражение'),
  'flip-y': () => commit(withLayer(state(), state().activeId, { flipY: !currentLayer().flipY }), 'Вертикальное отражение'),
  blur: () => applyFilter('blur'),
  sharpen: () => applyFilter('sharpen'),
  'apply-saturation': () => applyFilter('saturation'),
  'edit-figure': showFigureDialog,
  'rasterize-figure': rasterizeFigureLayer,
  'edit-text': () => showTextDialog(),
  'rasterize-text': rasterizeTextLayer,
  'reset-transform': () => commitLayer(state().activeId, { rotation: 0, scale: 1, scaleY: null, skew: 0 }),
  new: newDialog,
  'open-image-sequence': () => {
    sequenceMessage('');
    frameFiles.click();
  },
  open: () => chooseFile('open'),
  import: () => chooseFile('import'),
  save,
  export: () => showExportDialog(),
  undo: () => historyStep('undo'),
  redo: () => historyStep('redo'),
  fit,
  actual: () => {
    center(1);
    viewFitted = false;
    positionCanvas();
  },
  'zoom-in': () => zoom(1.25),
  'zoom-out': () => zoom(.8),
  add: newLayer,
  duplicate: duplicateLayer,
  delete: deleteLayer,
  up: () => reorder(1),
  down: () => reorder(-1),
  crop,
  clear: clearSelection,
  'fill-surroundings': fillSelectedFromSurroundings,
  'fill-generator': () => {
    if (selection) {
      showFillGenerator({ state: state(), selection, documentId: draftId,
        canReplace: !action('fill-surroundings').disabled });
    }
  },
  'apply-adjust': () => applyEffect('tone'),
  grayscale: () => applyEffect('grayscale'),
  invert: () => applyEffect('invert'),
  'mask-add': addMask,
  'target-pixels': () => selectPaintTarget(false),
  'target-mask': () => selectPaintTarget(true),
  'mask-toggle': () => updateMask('toggle'),
  'mask-invert': () => updateMask('invert'),
  'mask-remove': () => updateMask('remove'),
  'mask-hide': () => selectMaskPaint('hide'),
  'mask-reveal': () => selectMaskPaint('reveal'),
  'preview-group-mask': () => {
    previewGroupMask = !previewGroupMask;
    toolOptions();
    drawOverlay();
  },
  'finish-group-mask': finishGroupMask,
};

function distribute(axis) {
  const next = distributeLayers(state(), movableLayers(), axis);
  if (next === state()) {
    status('Промежутки не изменились');
    return;
  }
  commit(next, 'Слои распределены');
}

for (const button of document.querySelectorAll('[data-action]')) {
  button.addEventListener('click', () => {
    if (button.dataset.action === 'close') {
      button.closest('dialog').close();
      return;
    }
    if (!busy && !gesture) actions[button.dataset.action]();
  });
}

const shortcutTools = Object.fromEntries(Object.entries(tools).map(([name, { key }]) => ['Key' + key, name]));
get('wand-tolerance').addEventListener('input', event => { get('wand-value').textContent = event.target.value + '%'; });
viewport.addEventListener('dblclick', () => {
  if (!busy && !gesture && currentTool === 'polygon') finishPolygon();
});
document.addEventListener('keydown', event => {
  if (query('dialog[open]')) return;
  const isField = event.target.matches?.('input, textarea, select, [contenteditable="true"]');
  const isCommand = event.ctrlKey || event.metaKey;
  if (isCommand && ['KeyS', 'KeyO'].includes(event.code)) {
    event.preventDefault();
    if (!gesture && !busy) {
      if (event.code === 'KeyS') {
        if (document.activeElement === layerName) layerName.blur();
        save();
      } else chooseFile('open');
    }
    return;
  }
  if (isField || busy) return;
  if (isCommand && event.code === 'KeyP' && !gesture) {
    event.preventDefault();
    actions.print();
    return;
  }
  if (isCommand && event.code === 'KeyC' && !gesture) {
    event.preventDefault();
    void copyPixels(event.shiftKey);
    return;
  }
  if (isCommand && ['KeyZ', 'KeyY'].includes(event.code)) {
    event.preventDefault();
    historyStep(event.shiftKey || event.code === 'KeyY' ? 'redo' : 'undo');
    return;
  }
  if (isCommand && event.code === 'KeyD') {
    event.preventDefault();
    if (!gesture) {
      polygonDraft = null;
      showSelection(null);
    }
    return;
  }
  if (isCommand && !gesture && (event.code === 'KeyA' || (event.shiftKey && event.code === 'KeyI'))) {
    event.preventDefault();
    polygonDraft = null;
    if (event.code === 'KeyA') showSelection(wholeSelection());
    else invertSelection();
    return;
  }
  if (gesture) {
    const cancellable = ['transform', 'warp', 'move', 'guide'].includes(gesture.type) || gesture.preciseRetouch ||
      gesture.target === 'group-mask';
    if (event.code === 'Escape' && cancellable) {
      pointerFinish({ pointerId: gesture.pointerId }, true);
    }
    return;
  }
  if (polygonDraft?.length && ['Enter', 'Backspace', 'Escape'].includes(event.code) && !isCommand) {
    event.preventDefault();
    if (event.code === 'Enter') finishPolygon();
    else {
      if (event.code === 'Escape') polygonDraft = null;
      else polygonDraft.pop();
      drawOverlay();
    }
  } else if (event.code === 'Space' && !event.target.closest?.('button')) {
    event.preventDefault();
    spaceHeld = true;
    toolOptions();
  } else if (currentTool === 'transform' && transformMode.value === 'warp' &&
      (event.code === 'Escape' || (event.code === 'Enter' && event.target === viewport))) {
    event.preventDefault();
    if (event.code === 'Escape') resetWarp();
    else applyWarp();
  } else if (event.code === 'Escape' && groupMaskTargetId !== null && !selection) {
    finishGroupMask();
  } else if (event.code === 'Escape') {
    cropDraft = null;
    selection = null;
    toolOptions();
    drawOverlay();
  } else if (event.code === 'Enter' && currentTool === 'crop' && pendingCropFrame() && event.target === viewport) {
    event.preventDefault();
    applyCropFrame();
  } else if (event.code === 'Delete' && selection) {
    event.preventDefault();
    clearSelection();
  } else if (!isCommand && !event.altKey && event.code in shortcutTools) {
    selectTool(shortcutTools[event.code]);
  }
});
function releaseSpace() {
  if (!spaceHeld) return;
  spaceHeld = false;
  toolOptions();
  drawOverlay();
}
document.addEventListener('keyup', event => {
  if (event.code === 'Space') releaseSpace();
});
window.addEventListener('blur', releaseSpace);
protectUnsavedDocument(hasUnsavedDocuments);

fit();
refresh();
