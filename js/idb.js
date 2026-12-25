// idb.js - indexeddb handle + thumbnail stores

export const idb = {
  db: null,
  opening: null,
  open() {
    if (this.db) return Promise.resolve(this.db);
    if (this.opening) return this.opening;
    this.opening = new Promise((res, rej) => {
      const r = indexedDB.open('mreader', 2);
      r.onupgradeneeded = e => {
        const db = r.result;
        if (!db.objectStoreNames.contains('handles'))
          db.createObjectStore('handles');
        if (!db.objectStoreNames.contains('thumbs'))
          db.createObjectStore('thumbs');
        // v1 kept page thumbs as t: blobs inside handles; move them into
        // the dedicated store inside the versionchange transaction
        const tx = e.target.transaction;
        if (tx && db.objectStoreNames.contains('handles')) {
          const os = tx.objectStore('handles');
          const ts = tx.objectStore('thumbs');
          const req = os.getAllKeys();
          req.onsuccess = () => {
            for (const k of req.result || []) {
              if (typeof k !== 'string' || !k.startsWith('t:')) continue;
              const got = os.get(k);
              got.onsuccess = () => {
                if (got.result instanceof Blob) ts.put(got.result, k);
                os.delete(k);
              };
            }
          };
        }
      };
      r.onsuccess = () => {
        const db = r.result;
        // if another tab upgrades first we must not block it in turn
        db.onversionchange = () => { db.close(); if (this.db === db) this.db = null; };
        this.db = db;
        res(db);
      };
      r.onerror = () => rej(r.error);
      // a tab holding an old version blocks the upgrade indefinitely; fail
      // the open so callers degrade instead of hanging every idb consumer
      r.onblocked = () => setTimeout(() => rej(new Error('idb open blocked')), 4000);
    });
    this.opening.then(() => { this.opening = null; }, () => { this.opening = null; });
    return this.opening;
  },
  async put(k, v, store = 'handles') {
    const db = await this.open();
    return new Promise((res, rej) => {
      const t = db.transaction(store, 'readwrite');
      t.objectStore(store).put(v, k);
      t.oncomplete = res; t.onerror = () => rej(t.error);
    });
  },
  async get(k, store = 'handles') {
    const db = await this.open();
    return new Promise((res, rej) => {
      const req = db.transaction(store, 'readonly').objectStore(store).get(k);
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
  },
  async clear(store = 'handles') {
    const db = await this.open();
    return new Promise((res, rej) => {
      const t = db.transaction(store, 'readwrite');
      t.objectStore(store).clear();
      t.oncomplete = res; t.onerror = () => rej(t.error);
    });
  },
  async del(k, store = 'handles') {
    const db = await this.open();
    return new Promise((res, rej) => {
      const t = db.transaction(store, 'readwrite');
      t.objectStore(store).delete(k);
      t.oncomplete = res; t.onerror = () => rej(t.error);
    });
  },
  async keys(store = 'handles') {
    const db = await this.open();
    return new Promise((res, rej) => {
      const req = db.transaction(store, 'readonly').objectStore(store).getAllKeys();
      req.onsuccess = () => res(req.result || []);
      req.onerror = () => rej(req.error);
    });
  },
  async all(store = 'handles') {
    const db = await this.open();
    return new Promise((res, rej) => {
      const req = db.transaction(store, 'readonly').objectStore(store).getAll();
      req.onsuccess = () => res(req.result || []);
      req.onerror = () => rej(req.error);
    });
  },
};
