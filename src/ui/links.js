const imageTypes = {
  'image/png': ['.png'], 'image/jpeg': ['.jpg', '.jpeg'], 'image/webp': ['.webp'],
  'image/gif': ['.gif'], 'image/bmp': ['.bmp'], 'image/avif': ['.avif'], 'image/tiff': ['.tif', '.tiff'],
};

let connection;
function database() {
  if (!connection) connection = new Promise((resolve, reject) => {
    const request = indexedDB.open('plan-ps-linked-images', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('files');
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); connection = undefined; };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  }).catch(error => { connection = undefined; throw error; });
  return connection;
}

async function access(mode, operation) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('files', mode);
    const request = operation(transaction.objectStore('files'));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error);
  });
}

export async function pickLinkedImage() {
  if (!window.showOpenFilePicker) return null;
  const [handle] = await window.showOpenFilePicker({ types: [{ description: 'Растровые изображения', accept: imageTypes }] });
  return { handle, file: await handle.getFile() };
}

export function rememberLinkedImage(id, handle) {
  return access('readwrite', store => store.put(handle, id));
}

export async function readLinkedImage(id) {
  const handle = await access('readonly', store => store.get(id));
  if (!handle) return null;
  const options = { mode: 'read' };
  const permission = await handle.queryPermission(options);
  if (permission !== 'granted' && await handle.requestPermission(options) !== 'granted') return null;
  return handle.getFile();
}
