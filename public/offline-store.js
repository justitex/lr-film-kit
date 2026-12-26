const DATABASE_NAME = 'lr-film-offline-v1';
const DATABASE_VERSION = 2;

let databasePromise;

function database() {
  if (!databasePromise) {
    databasePromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
      request.addEventListener('upgradeneeded', () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('outbox')) db.createObjectStore('outbox', { keyPath: 'key' });
        if (!db.objectStoreNames.contains('conflicts')) db.createObjectStore('conflicts', { keyPath: 'operationId' });
        if (!db.objectStoreNames.contains('markers')) db.createObjectStore('markers', { keyPath: 'mediaId' });
        if (!db.objectStoreNames.contains('settings')) db.createObjectStore('settings', { keyPath: 'key' });
      });
      request.addEventListener('success', () => resolve(request.result));
      request.addEventListener('error', () => reject(request.error));
    });
  }
  return databasePromise;
}

async function transaction(storeName, mode, work) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    let result;
    try {
      result = work(store);
    } catch (error) {
      reject(error);
      return;
    }
    tx.addEventListener('complete', () => resolve(result));
    tx.addEventListener('error', () => reject(tx.error));
    tx.addEventListener('abort', () => reject(tx.error));
  });
}

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.addEventListener('success', () => resolve(request.result));
    request.addEventListener('error', () => reject(request.error));
  });
}

export function putOutbox(operation) {
  return transaction('outbox', 'readwrite', (store) => store.put(operation));
}

export async function allOutbox() {
  const db = await database();
  const tx = db.transaction('outbox', 'readonly');
  const records = await requestResult(tx.objectStore('outbox').getAll());
  return records.sort((left, right) => left.queuedAt.localeCompare(right.queuedAt));
}

export async function deleteOutboxIf(key, operationId) {
  const db = await database();
  const tx = db.transaction('outbox', 'readwrite');
  const store = tx.objectStore('outbox');
  const current = await requestResult(store.get(key));
  if (current?.operationId === operationId) store.delete(key);
  return new Promise((resolve, reject) => {
    tx.addEventListener('complete', () => resolve(Boolean(current?.operationId === operationId)));
    tx.addEventListener('error', () => reject(tx.error));
  });
}

export async function rebasePending(key, completedOperationId, baseVersion) {
  const db = await database();
  const tx = db.transaction('outbox', 'readwrite');
  const store = tx.objectStore('outbox');
  const current = await requestResult(store.get(key));
  if (current && current.operationId !== completedOperationId) {
    store.put({ ...current, baseVersion });
  }
  return new Promise((resolve, reject) => {
    tx.addEventListener('complete', () => resolve());
    tx.addEventListener('error', () => reject(tx.error));
  });
}

export function putConflict(conflict) {
  return transaction('conflicts', 'readwrite', (store) => store.put(conflict));
}

export async function conflictsFor(mediaId) {
  const db = await database();
  const records = await requestResult(db.transaction('conflicts', 'readonly').objectStore('conflicts').getAll());
  return records.filter((record) => record.mediaId === mediaId);
}

export function deleteConflict(operationId) {
  return transaction('conflicts', 'readwrite', (store) => store.delete(operationId));
}

export function putMarker(marker) {
  return transaction('markers', 'readwrite', (store) => store.put(marker));
}

export async function getMarker(mediaId) {
  const db = await database();
  return requestResult(db.transaction('markers', 'readonly').objectStore('markers').get(mediaId));
}

export async function offlineCounts() {
  const db = await database();
  const [pending, conflicts] = await Promise.all([
    requestResult(db.transaction('outbox', 'readonly').objectStore('outbox').count()),
    requestResult(db.transaction('conflicts', 'readonly').objectStore('conflicts').count()),
  ]);
  return { pending, conflicts };
}

export function putNavigation(value) {
  return transaction('settings', 'readwrite', (store) => store.put({ key: 'navigation', ...value }));
}

export async function getNavigation() {
  const db = await database();
  return requestResult(db.transaction('settings', 'readonly').objectStore('settings').get('navigation'));
}
