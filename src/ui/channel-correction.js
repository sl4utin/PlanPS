const names = {
  rgb: ['Красный', 'Зелёный', 'Синий'],
  cmyk: ['Голубой', 'Пурпурный', 'Жёлтый', 'Чёрный'],
};

export function setupChannelCorrection(dialog, apply) {
  const form = dialog.querySelector('form');
  const fields = [...form.querySelectorAll('input')];
  const description = dialog.querySelector('#channel-description');
  const applyButton = form.querySelector('[value="layer"]');
  const applyNote = dialog.querySelector('#channel-apply-note');
  let layer;
  form.addEventListener('submit', event => {
    event.preventDefault();
    const gains = fields.filter(field => !field.disabled).map(field => field.valueAsNumber / 100);
    dialog.close();
    void apply(layer, gains, event.submitter === applyButton);
  });

  return (target, canApply) => {
    if (!target?.sourceRaster) return;
    layer = target;
    const { model, depth } = layer.sourceRaster;
    description.textContent = `${model.toUpperCase()} ${depth} бит. Коэффициенты применяются к сохранённым каналам.`;
    applyButton.hidden = applyNote.hidden = !canApply;
    applyButton.disabled = !canApply;
    const labels = names[model];
    fields.forEach((field, index) => {
      field.disabled = index >= labels.length;
      field.parentElement.hidden = field.disabled;
      field.previousElementSibling.textContent = field.disabled ? '' : labels[index] + ', %';
      field.value = 100;
    });
    dialog.showModal();
  };
}
