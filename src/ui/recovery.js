const databaseName = 'plan-ps-recovery';
const storeName = 'drafts';
const maxDrafts = 12;
let connection;

function database() {
  if (!connection) {
    connection = new Promise((resolve, reject) => {
      const request = indexedDB.open(databaseName, 1);
      request.onupgradeneeded = () => {
        const drafts = request.result.createObjectStore(storeName, { keyPath: 'id' });
        drafts.createIndex('updated', 'updated');
      };
      request.onsuccess = () => {
        const result = request.result;
        result.onversionchange = () => {
          result.close();
          connection = undefined;
        };
        resolve(result);
      };
      request.onerror = () => reject(request.error);
    }).catch(error => {
      connection = undefined;
      throw error;
    });
  }
  return connection;
}

async function transaction(mode, operation) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const task = db.transaction(storeName, mode);
    const request = operation(task.objectStore(storeName));
    task.oncomplete = () => resolve(request?.result);
    task.onabort = () => reject(task.error);
  });
}

export function storeDraft(record) {
  return transaction('readwrite', store => {
    store.put(record);
    const request = store.index('updated').openCursor(null, 'prev');
    let count = 0;
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      if (++count > maxDrafts) cursor.delete();
      cursor.continue();
    };
  });
}

export function readDrafts() {
  return transaction('readonly', store => store.index('updated').getAll()).then(records => records.reverse());
}
