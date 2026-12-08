import { SAVED_CONTOUR_LIMIT, splitVectorSegment, validVectorMask, vectorAnchor, vectorPath,
  VECTOR_CONTOUR_LIMIT, VECTOR_POINT_LIMIT } from '../engine/vector.js';

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

function preset(kind) {
  if (kind === 'rectangle') {
    return [[.12, .12], [.88, .12], [.88, .88], [.12, .88]].map(([x, y]) => vectorAnchor(x, y));
  }
  const k = .38 * .5522847498;
  return [vectorAnchor(.5, .12, k, 0), vectorAnchor(.88, .5, 0, k),
    vectorAnchor(.5, .88, -k, 0), vectorAnchor(.12, .5, 0, -k)];
}

export function createVectorEditor(dialog, { preview, apply, restore }) {
  const form = dialog.querySelector('form');
  const surface = dialog.querySelector('canvas');
  const context = surface.getContext('2d');
  const field = name => form.elements.namedItem(name);
  const button = name => form.querySelector(`button[value="${name}"]`);
  const contourSelect = field('contour');
  const savedSelect = field('savedContour');
  const minDistance = 8;
  let layer, contours, library, box, drag;
  let contourIndex = 0;
  let selectedIndex = -1;
  let frame = 0;

  const active = () => contours[contourIndex];
  const selected = () => active()?.[selectedIndex];
  const pointCount = () => contours.reduce((count, points) => count + points.length, 0);
  const settings = paths => ({ enabled: field('enabled').checked, inverted: field('inverted').checked, contours: paths });
  const draftMask = () => pointCount() ? settings(contours.filter(points => points.length)) : null;
  const onCanvas = (x, y) => [box.x + x * box.width, box.y + y * box.height];
  const savedContour = () => library.find(entry => entry.id === savedSelect.value);

  function renderLibrary(selectedId = '') {
    savedSelect.replaceChildren(new Option('Выберите контур', ''),
      ...library.map(entry => new Option(entry.name, entry.id)));
    savedSelect.value = selectedId;
  }

  function canInsert(entry, total) {
    return Boolean(entry && (active()?.length === 0 || contours.length < VECTOR_CONTOUR_LIMIT) &&
      total + entry.points.length <= VECTOR_POINT_LIMIT);
  }

  function node(x, y, radius, color) {
    context.beginPath();
    context.arc(...onCanvas(x, y), radius, 0, 2 * Math.PI);
    context.fillStyle = color;
    context.fill();
    context.strokeStyle = '#13201e';
    context.stroke();
  }

  function draw() {
    context.clearRect(0, 0, surface.width, surface.height);
    context.save();
    context.translate(box.x, box.y);
    if (!layer.adjustment) context.drawImage(layer.surface, 0, 0, box.width, box.height);
    context.strokeStyle = '#c6d5df';
    context.strokeRect(0, 0, box.width, box.height);
    const complete = contours.filter(points => points.length >= 3);
    if (field('enabled').checked && complete.length) {
      context.fillStyle = '#0c1420ba';
      context.fill(vectorPath(complete, box.width, box.height, !field('inverted').checked), 'evenodd');
    }
    context.strokeStyle = '#93edd8';
    context.lineWidth = 2;
    context.stroke(vectorPath(contours, box.width, box.height));
    context.restore();

    const point = selected();
    if (point) {
      context.strokeStyle = '#e7e4a3';
      for (const [x, y] of [[point.inX, point.inY], [point.outX, point.outY]]) {
        if (x === point.x && y === point.y) continue;
        context.beginPath();
        context.moveTo(...onCanvas(point.x, point.y));
        context.lineTo(...onCanvas(x, y));
        context.stroke();
      }
      if (point.inX !== point.x || point.inY !== point.y) node(point.inX, point.inY, 4, '#e7e4a3');
      if (point.outX !== point.x || point.outY !== point.y) node(point.outX, point.outY, 4, '#e7e4a3');
    }
    for (const [index, vertex] of (active() ?? []).entries()) {
      node(vertex.x, vertex.y, index === selectedIndex ? 6 : 4, index === selectedIndex ? '#ffffff' : '#93edd8');
    }
    preview(layer, complete.length ? settings(complete) : null);
  }

  function update() {
    if (contourSelect.options.length !== contours.length) {
      contourSelect.replaceChildren(...contours.map((_, index) => new Option(`Контур ${index + 1}`, index)));
    }
    contourSelect.disabled = contours.length < 2;
    contourSelect.value = contourIndex;
    const length = active()?.length ?? 0;
    const total = pointCount();
    const point = selected();
    const smooth = point && (point.inX !== point.x || point.inY !== point.y ||
      point.outX !== point.x || point.outY !== point.y);
    button('smooth').textContent = smooth ? 'Сделать угловым' : 'Сгладить узел';
    button('smooth').disabled = !point || length < 3;
    button('new').disabled = contours.length >= VECTOR_CONTOUR_LIMIT || total >= VECTOR_POINT_LIMIT - 2 ||
      contours.some(points => points.length < 3);
    button('remove-contour').disabled = !active();
    button('remove-anchor').disabled = !point;
    button('rectangle').disabled = button('ellipse').disabled = length > 0 || total + 4 > VECTOR_POINT_LIMIT;
    button('split-segment').disabled = total >= VECTOR_POINT_LIMIT || !splitVectorSegment(active(), selectedIndex);
    const saved = savedContour();
    button('save-contour').disabled = length < 3 || !field('contourName').value.trim() ||
      library.length >= SAVED_CONTOUR_LIMIT;
    button('insert-contour').disabled = !canInsert(saved, total);
    button('delete-saved-contour').disabled = !saved;
    const mask = draftMask();
    button('apply').disabled = Boolean(mask && !validVectorMask(mask));
    if (!frame) frame = requestAnimationFrame(() => {
      frame = 0;
      if (dialog.open) draw();
    });
  }

  function pointer(event) {
    const rect = surface.getBoundingClientRect();
    const px = (event.clientX - rect.left) * surface.width / rect.width;
    const py = (event.clientY - rect.top) * surface.height / rect.height;
    return { px, py, x: (px - box.x) / box.width, y: (py - box.y) / box.height };
  }

  surface.addEventListener('pointerdown', event => {
    if (event.button !== 0 || drag) return;
    const { px, py, x, y } = pointer(event);
    const hit = (ax, ay) => {
      const [cx, cy] = onCanvas(ax, ay);
      return Math.hypot(px - cx, py - cy) <= minDistance;
    };
    const point = selected();
    let handle = point ? ['in', 'out'].find(key =>
      (point[key + 'X'] !== point.x || point[key + 'Y'] !== point.y) && hit(point[key + 'X'], point[key + 'Y'])) : null;
    if (!hit(point?.x, point?.y) && !handle && (x < 0 || x > 1 || y < 0 || y > 1)) return;
    if (!handle) {
      const index = active()?.findIndex(node => hit(node.x, node.y)) ?? -1;
      if (index >= 0) selectedIndex = index;
      else {
        if (pointCount() >= VECTOR_POINT_LIMIT) return;
        if (!active()) { contours.push([]); contourIndex = contours.length - 1; }
        const points = active();
        selectedIndex = points.push(vectorAnchor(clamp(x, 0, 1), clamp(y, 0, 1))) - 1;
        handle = 'new';
      }
    }
    drag = { id: event.pointerId, handle, point: { ...selected() }, x, y };
    surface.focus({ preventScroll: true });
    surface.setPointerCapture(event.pointerId);
    update();
  });

  function move(node, dx, dy) {
    const x = clamp(node.x + dx, 0, 1);
    const y = clamp(node.y + dy, 0, 1);
    const translate = (value, before, after) => clamp(value + after - before, -2, 3);
    return { x, y, inX: translate(node.inX, node.x, x), inY: translate(node.inY, node.y, y),
      outX: translate(node.outX, node.x, x), outY: translate(node.outY, node.y, y) };
  }

  surface.addEventListener('pointermove', event => {
    if (event.pointerId !== drag?.id) return;
    const { x, y } = pointer(event);
    const point = drag.point;
    if (drag.handle === 'new') {
      active()[selectedIndex] = vectorAnchor(point.x, point.y, clamp(x - drag.x, -1, 1), clamp(y - drag.y, -1, 1));
    } else if (drag.handle) {
      active()[selectedIndex] = { ...point, [drag.handle + 'X']: clamp(x, -2, 3), [drag.handle + 'Y']: clamp(y, -2, 3) };
    } else {
      active()[selectedIndex] = move(point, x - drag.x, y - drag.y);
    }
    update();
  });
  surface.addEventListener('lostpointercapture', () => { drag = null; });
  surface.addEventListener('keydown', event => {
    const offsets = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (!selected() || !offsets[event.key] || drag) return;
    event.preventDefault();
    const [dx, dy] = offsets[event.key];
    const distance = event.shiftKey ? .01 : .001;
    active()[selectedIndex] = move(selected(), dx * distance, dy * distance);
    update();
  });

  form.addEventListener('input', event => {
    if (event.target === contourSelect) { contourIndex = Number(contourSelect.value); selectedIndex = -1; }
    update();
  });
  form.addEventListener('click', event => {
    const action = event.target.closest('button[type="button"][value]')?.value;
    if (!action || drag) return;
    if (action === 'new') {
      contourIndex = contours.push([]) - 1;
      selectedIndex = -1;
    } else if (action === 'split-segment') {
      const split = pointCount() < VECTOR_POINT_LIMIT && splitVectorSegment(active(), selectedIndex);
      if (!split) return;
      contours[contourIndex] = split;
      selectedIndex++;
    } else if (action === 'save-contour') {
      const name = field('contourName').value.trim();
      const points = active();
      if (!name || !points || points.length < 3 || library.length >= SAVED_CONTOUR_LIMIT) return;
      const entry = { id: crypto.randomUUID(), name, points: structuredClone(points) };
      library = [...library, entry];
      field('contourName').value = '';
      renderLibrary(entry.id);
    } else if (action === 'insert-contour') {
      const entry = savedContour();
      if (!canInsert(entry, pointCount())) return;
      const points = structuredClone(entry.points);
      if (active()?.length === 0) contours[contourIndex] = points;
      else contourIndex = contours.push(points) - 1;
      selectedIndex = -1;
    } else if (action === 'delete-saved-contour') {
      const entry = savedContour();
      if (!entry) return;
      library = library.filter(item => item !== entry);
      renderLibrary();
    } else if (action === 'remove-contour') {
      contours.splice(contourIndex, 1);
      contourIndex = Math.min(contourIndex, contours.length - 1);
      selectedIndex = -1;
    } else if (action === 'remove-anchor') {
      active().splice(selectedIndex, 1);
      selectedIndex = -1;
    } else if (action === 'smooth') {
      const points = active();
      const { x, y, inX, inY, outX, outY } = selected();
      const before = points[(selectedIndex + points.length - 1) % points.length];
      const after = points[(selectedIndex + 1) % points.length];
      points[selectedIndex] = inX === x && inY === y && outX === x && outY === y ?
        vectorAnchor(x, y, (after.x - before.x) / 6, (after.y - before.y) / 6) : vectorAnchor(x, y);
    } else if (action === 'rectangle' || action === 'ellipse') {
      if (contourIndex < 0) contourIndex = 0;
      contours[contourIndex] = preset(action);
    }
    update();
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const mask = draftMask();
    if (drag || (mask && !validVectorMask(mask))) return;
    dialog.close();
    apply(layer, mask, library);
  });
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    cancelAnimationFrame(frame);
    frame = 0;
    drag = null;
    layer = null;
    library = null;
    restore();
  });

  return (target, savedContours) => {
    layer = target;
    library = savedContours;
    const mask = layer.vectorMask;
    contours = mask ? structuredClone(mask.contours) : [[]];
    contourIndex = 0;
    selectedIndex = -1;
    field('enabled').checked = mask?.enabled ?? true;
    field('inverted').checked = mask?.inverted ?? false;
    field('contourName').value = '';
    dialog.querySelector('#contour-library').open = false;
    renderLibrary();
    const ratio = Math.min((surface.width - 48) / layer.surface.width, (surface.height - 48) / layer.surface.height);
    const width = layer.surface.width * ratio;
    const height = layer.surface.height * ratio;
    box = { x: (surface.width - width) / 2, y: (surface.height - height) / 2, width, height };
    dialog.showModal();
    update();
  };
}
