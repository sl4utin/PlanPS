const databaseName = 'plan-ps-recovery';
const storeName = 'drafts';
const workspaceStore = 'workspace';
const workspaceKey = 'latest';
const maxDrafts = 12;
let connection;

function database() {
  if (!connection) {
    connection = new Promise((resolve, reject) => {
      const request = indexedDB.open(databaseName, 2);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(storeName)) {
          const drafts = db.createObjectStore(storeName, { keyPath: 'id' });
          drafts.createIndex('updated', 'updated');
        }
        if (!db.objectStoreNames.contains(workspaceStore)) db.createObjectStore(workspaceStore, { keyPath: 'id' });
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

async function transaction(mode, operation, name = storeName) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const task = db.transaction(name, mode);
    const request = operation(task.objectStore(name));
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

export function storeWorkspace(workspace, changed, preserveExisting = false) {
  return transaction('readwrite', store => {
    const previous = store.get(workspaceKey);
    previous.onsuccess = () => {
      if (preserveExisting && previous.result?.owner !== workspace.owner) return;
      const expected = new Set([workspaceKey, ...workspace.tabs.map(tab => tab.id)]);
      for (const entry of changed) store.put(entry);
      store.put({ ...workspace, id: workspaceKey });
      const request = store.openKeyCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        if (!expected.has(cursor.primaryKey)) store.delete(cursor.primaryKey);
        cursor.continue();
      };
    };
    return previous;
  }, workspaceStore).then(previous => !preserveExisting || previous?.owner === workspace.owner);
}

export function readWorkspaceInfo() {
  return transaction('readonly', store => store.get(workspaceKey), workspaceStore);
}

export async function readWorkspace() {
  const entries = await transaction('readonly', store => store.getAll(), workspaceStore);
  const indexed = new Map(entries.map(entry => [entry.id, entry]));
  const workspace = indexed.get(workspaceKey);
  if (!workspace) return null;
  return { ...workspace, tabs: workspace.tabs.map(tab => ({ ...tab, blob: indexed.get(tab.id)?.blob })) };
}
