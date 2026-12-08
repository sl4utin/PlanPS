import { MAX_ARTBOARDS, withArtboard } from '../engine/artboards.js';

const fields = ['x', 'y', 'width', 'height'];

export function setupArtboards(dialog, { getState, selection, commit, exportBoard }) {
  const form = dialog.querySelector('form');
  const field = name => form.elements.namedItem(name);
  const button = value => form.querySelector(`button[value="${value}"]`);
  const note = form.querySelector('[role="status"]');
  const selected = () => getState().artboards.find(board => board.id === field('board').value);
  let exporting = false;

  function rectangle(value) {
    for (const key of fields) field(key).value = value[key];
  }

  function sync() {
    const current = getState();
    const board = selected();
    const occupied = new Set(current.artboards.filter(item => item !== board).map(item => item.groupId));
    const groups = current.groups.filter(group => group.parentId == null && !occupied.has(group.id));
    field('group').replaceChildren(...groups.map(group => new Option(group.name, group.id)));
    field('group').value = board?.groupId ?? groups[0]?.id ?? '';
    field('name').value = board?.name ?? 'Монтажная область ' + (current.artboards.length + 1);
    rectangle(board ?? selection() ?? { x: 0, y: 0, width: current.width, height: current.height });
    button('from-selection').disabled = !selection();
    button('save').disabled = !groups.length || (!board && current.artboards.length >= MAX_ARTBOARDS);
    button('remove').disabled = !board;
    button('export').disabled = exporting || !board;
    note.textContent = groups.length ? '' : 'Создайте свободную группу верхнего уровня.';
  }

  field('board').addEventListener('change', sync);
  button('from-selection').addEventListener('click', () => {
    if (selection()) rectangle(selection());
  });
  button('remove').addEventListener('click', () => {
    const board = selected();
    if (!board) return;
    const current = getState();
    dialog.close();
    commit({ ...current, artboards: current.artboards.filter(item => item !== board) }, 'Монтажная область удалена');
  });
  button('export').addEventListener('click', async () => {
    const board = selected();
    if (!board || exporting) return;
    const format = field('format').value;
    exporting = true;
    button('export').disabled = true;
    note.textContent = 'Экспортирую…';
    try {
      note.textContent = await exportBoard(board, format) ? 'Монтажная область экспортирована.' : 'Экспорт отменён.';
    } catch (error) {
      note.textContent = error.message;
    } finally {
      exporting = false;
      button('export').disabled = !selected();
    }
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const board = {
      id: selected()?.id ?? crypto.randomUUID(), name: field('name').value.trim(), groupId: field('group').value,
      ...Object.fromEntries(fields.map(key => [key, field(key).valueAsNumber])),
    };
    const next = withArtboard(getState(), board);
    if (!next) {
      note.textContent = 'Выберите свободную группу и укажите размеры области до 4096 px по стороне.';
      return;
    }
    dialog.close();
    commit(next, 'Монтажная область сохранена');
  });

  return () => {
    const { artboards: boards, linearRgb } = getState();
    field('format').value = 'png';
    field('format').querySelector('[value="tiff-linear"]').disabled = !linearRgb;
    field('board').replaceChildren(new Option('Новая область', ''),
      ...boards.map(board => new Option(board.name, board.id)));
    if (boards.length) field('board').value = boards[0].id;
    sync();
    dialog.showModal();
  };
}
