import { showPrintDialog } from './platform.js';

const papers = { A4: [210, 297], A3: [297, 420], letter: [215.9, 279.4] };

export function printLayout(width, height, paper, orientation, margin) {
  if (!Object.hasOwn(papers, paper) || !['portrait', 'landscape'].includes(orientation) ||
      !Number.isInteger(margin) || margin < 0 || margin > 40 || width <= 0 || height <= 0) return null;
  const size = papers[paper];
  const [pageWidth, pageHeight] = orientation === 'landscape' ? [...size].reverse() : size;
  const fit = Math.min((pageWidth - margin * 2) / width, (pageHeight - margin * 2) / height);
  return { pageWidth, pageHeight, width: width * fit, height: height * fit };
}

export function setupPrint(dialog, render) {
  const form = dialog.querySelector('form');
  const sheet = dialog.querySelector('.print-sheet');
  const preview = sheet.querySelector('canvas');
  const output = document.getElementById('print-output');
  const result = output.querySelector('canvas');
  const pageStyle = document.getElementById('print-page-size');
  const note = dialog.querySelector('output');
  const submit = form.querySelector('button[type="submit"]');
  let state;
  let ready = false;
  let revision = 0;
  const field = name => form.elements.namedItem(name);
  const settings = () => printLayout(state.width, state.height, field('paper').value,
    field('orientation').value, field('margin').valueAsNumber);

  function sync() {
    const layout = settings();
    submit.disabled = !ready || !layout;
    if (!layout) return;
    const { pageWidth, pageHeight, width, height } = layout;
    sheet.style.aspectRatio = `${pageWidth} / ${pageHeight}`;
    preview.style.width = `${width / pageWidth * 100}%`;
    preview.style.height = `${height / pageHeight * 100}%`;
    if (ready) note.textContent = `${Math.round(width)} × ${Math.round(height)} мм`;
    pageStyle.textContent = `@page { size: ${pageWidth}mm ${pageHeight}mm; margin: 0; }`;
    output.style.setProperty('--paper-width', `${pageWidth}mm`);
    output.style.setProperty('--paper-height', `${pageHeight}mm`);
    result.style.width = `${width}mm`;
    result.style.height = `${height}mm`;
  }

  form.addEventListener('input', sync);
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (ready && settings()) showPrintDialog();
  });

  return async documentState => {
    const request = ++revision;
    const isCurrent = () => dialog.open && request === revision;
    state = documentState;
    ready = false;
    preview.width = preview.height = 1;
    result.width = state.width;
    result.height = state.height;
    note.textContent = 'Расчёт изображения для печати…';
    if (!dialog.open) dialog.showModal();
    sync();
    try {
      if (!await render(documentState, result, isCurrent) || !isCurrent()) return;
    } catch (error) {
      if (isCurrent()) note.textContent = error.message || 'Не удалось подготовить изображение для печати.';
      return;
    }
    const context = result.getContext('2d');
    context.save();
    context.globalCompositeOperation = 'destination-over';
    context.fillStyle = '#fff';
    context.fillRect(0, 0, result.width, result.height);
    context.restore();
    const scale = Math.min(1, 420 / Math.max(state.width, state.height));
    preview.width = Math.max(1, Math.round(state.width * scale));
    preview.height = Math.max(1, Math.round(state.height * scale));
    preview.getContext('2d').drawImage(result, 0, 0, preview.width, preview.height);
    ready = true;
    sync();
  };
}
