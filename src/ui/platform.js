const desktop = window.chrome?.webview;
const pending = new Map();

export function showPrintDialog() {
  if (desktop) desktop.postMessage('print');
  else window.print();
}

desktop?.addEventListener('message', ({ data }) => {
  if (data?.type === 'file-result') pending.get(data.url)?.(data.result);
});

export function protectUnsavedDocument(isDirty) {
  if (desktop) {
    window.planHasUnsavedChanges = isDirty;
    return;
  }
  window.addEventListener('beforeunload', event => {
    if (isDirty()) {
      event.preventDefault();
      event.returnValue = true;
    }
  });
}

export async function writeFile(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;

  if (!desktop) {
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    return true;
  }

  try {
    const result = await new Promise((resolve, reject) => {
      pending.set(url, resolve);
      try {
        link.click();
      } catch (error) {
        reject(error);
      }
    });
    if (result === 'error') throw new Error('Не удалось записать файл.');
    return result === 'saved';
  } finally {
    pending.delete(url);
    URL.revokeObjectURL(url);
  }
}
