// idb.js - indexeddb handle + thumbnail stores

export const idb = {
  database: null,
  opening: null,
  open() {
    if (this.database) return Promise.resolve(this.database);
    if (this.opening) return this.opening;
    this.opening = new Promise((resolve, reject) => {
      const request = indexedDB.open('mreader', 2);
      request.onupgradeneeded = event => {
        const database = request.result;
        if (!database.objectStoreNames.contains('handles'))
          database.createObjectStore('handles');
        if (!database.objectStoreNames.contains('thumbs'))
          database.createObjectStore('thumbs');
        // v1 kept page thumbs as t: blobs inside handles; move them into
        // the dedicated store inside the versionchange transaction
        const transaction = event.target.transaction;
        if (transaction && database.objectStoreNames.contains('handles')) {
          const handles = transaction.objectStore('handles');
          const thumbs = transaction.objectStore('thumbs');
          const keysRequest = handles.getAllKeys();
          keysRequest.onsuccess = () => {
            for (const key of keysRequest.result || []) {
              if (typeof key !== 'string' || !key.startsWith('t:')) continue;
              const getRequest = handles.get(key);
              getRequest.onsuccess = () => {
                if (getRequest.result instanceof Blob) thumbs.put(getRequest.result, key);
                handles.delete(key);
              };
            }
          };
        }
      };
      request.onsuccess = () => {
        const database = request.result;
        // if another tab upgrades first we must not block it in turn
        database.onversionchange = () => { database.close(); if (this.database === database) this.database = null; };
        this.database = database;
        resolve(database);
      };
      request.onerror = () => reject(request.error);
      // a tab holding an old version blocks the upgrade indefinitely; fail
      // the open so callers degrade instead of hanging every idb consumer
      request.onblocked = () => setTimeout(() => reject(new Error('idb open blocked')), 4000);
    });
    this.opening.then(() => { this.opening = null; }, () => { this.opening = null; });
    return this.opening;
  },
  async put(key, value, store = 'handles') {
    const database = await this.open();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(store, 'readwrite');
      transaction.objectStore(store).put(value, key);
      transaction.oncomplete = resolve; transaction.onerror = () => reject(transaction.error);
    });
  },
  async get(key, store = 'handles') {
    const database = await this.open();
    return new Promise((resolve, reject) => {
      const request = database.transaction(store, 'readonly').objectStore(store).get(key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  },
  async clear(store = 'handles') {
    const database = await this.open();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(store, 'readwrite');
      transaction.objectStore(store).clear();
      transaction.oncomplete = resolve; transaction.onerror = () => reject(transaction.error);
    });
  },
  async remove(key, store = 'handles') {
    const database = await this.open();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(store, 'readwrite');
      transaction.objectStore(store).delete(key);
      transaction.oncomplete = resolve; transaction.onerror = () => reject(transaction.error);
    });
  },
  async keys(store = 'handles') {
    const database = await this.open();
    return new Promise((resolve, reject) => {
      const request = database.transaction(store, 'readonly').objectStore(store).getAllKeys();
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error);
    });
  },
  async all(store = 'handles') {
    const database = await this.open();
    return new Promise((resolve, reject) => {
      const request = database.transaction(store, 'readonly').objectStore(store).getAll();
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error);
    });
  },
};
