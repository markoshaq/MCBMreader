// idb.js - indexeddb handle store

export const idb = {
  db: null,
  open() {
    if (this.db) return Promise.resolve(this.db);
    return new Promise((res, rej) => {
      const r = indexedDB.open('mreader', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('handles');
      r.onsuccess = () => { this.db = r.result; res(this.db); };
      r.onerror = () => rej(r.error);
    });
  },
  async put(k, v) {
    const db = await this.open();
    return new Promise((res, rej) => {
      const t = db.transaction('handles', 'readwrite');
      t.objectStore('handles').put(v, k);
      t.oncomplete = res; t.onerror = () => rej(t.error);
    });
  },
  async get(k) {
    const db = await this.open();
    return new Promise((res, rej) => {
      const req = db.transaction('handles', 'readonly').objectStore('handles').get(k);
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
  },
  async clear() {
    const db = await this.open();
    return new Promise((res, rej) => {
      const t = db.transaction('handles', 'readwrite');
      t.objectStore('handles').clear();
      t.oncomplete = res; t.onerror = () => rej(t.error);
    });
  },
  async del(k) {
    const db = await this.open();
    return new Promise((res, rej) => {
      const t = db.transaction('handles', 'readwrite');
      t.objectStore('handles').delete(k);
      t.oncomplete = res; t.onerror = () => rej(t.error);
    });
  },
  async keys() {
    const db = await this.open();
    return new Promise((res, rej) => {
      const req = db.transaction('handles', 'readonly').objectStore('handles').getAllKeys();
      req.onsuccess = () => res(req.result || []);
      req.onerror = () => rej(req.error);
    });
  },
  async all() {
    const db = await this.open();
    return new Promise((res, rej) => {
      const req = db.transaction('handles', 'readonly').objectStore('handles').getAll();
      req.onsuccess = () => res(req.result || []);
      req.onerror = () => rej(req.error);
    });
  },
};
