// book.js - current book model and its persisted per-file state
import { idb } from './idb.js';
import { V } from './state.js';
import { ls } from './util.js';

export let archive = null;
export let pages = [];
export let fileKey = '';
export let comicTitle = null, lastThumb = null, comicInfo = null, bookFile = null;
export let recentHandle = null;
let dirQueue = [], dirIdx = -1, dirPaths = new WeakMap();

// every per-file localStorage suffix; forgetRecent and the panel's
// per-book reset both wipe exactly this set
export const PERFILE_KEYS = ['pos', 'rot', 'dir', 'bmk', 'layout', 'fit', 'off', 'crop', 'zoom', 'wtn'];
export function dropPerFileKeys(fk) {
  try {
    for (const k of PERFILE_KEYS) localStorage.removeItem('mreader.' + k + '.' + fk);
  } catch { }
}

export function setBook(a, pgs, fk, title, info, file) {
  archive = a; pages = pgs; fileKey = fk; comicTitle = title;
  comicInfo = info || null; lastThumb = null;
  bookFile = file ? { name: file.name, size: file.size } : null;
}
export function clearBook() {
  archive = null; pages = []; fileKey = ''; comicTitle = null; comicInfo = null;
  bookFile = null; lastThumb = null;
}
export function setLastThumb(b) { lastThumb = b; }
export function setDirQueue(list, paths = null) {
  dirQueue = list || [];
  dirIdx = -1;
  dirPaths = new WeakMap();
  if (paths) dirQueue.forEach((h, i) => { if (paths[i]) dirPaths.set(h, paths[i]); });
  return dirQueue;
}
export const dirQueueItems = () => dirQueue;
export const dirQueuePath = h => (h && (h.path || dirPaths.get(h) || h.name)) || '';
// the open book's slot in the queue; loose dropped files have no handle to match by name
export function setDirPos(item) { dirIdx = item ? dirQueue.indexOf(item) : -1; }
export function dirQueueIndex() {
  if (dirIdx >= 0) return dirIdx;
  // a restored queue holds fresh handles, so the reopened recent matches by name
  return recentHandle ? dirQueue.findIndex(h => h.name === recentHandle.name) : -1;
}

// every opened book goes on the shelf: a handle-backed record reopens
// directly, a nohandle one re-picks the file and matches by fileKey
let recentSaveT = 0;
const recentWriteQ = new Map();
export function writeRecent() {
  if (!fileKey) return Promise.resolve();
  // capture now: the awaits below can straddle a book switch
  const rec = { name: recentHandle ? recentHandle.name : (bookFile ? bookFile.name : ''),
    fk: fileKey, k: fileKey, ts: Date.now(), title: comicTitle || '', pos: V.idx, total: pages.length };
  if (recentHandle) rec.handle = recentHandle; else rec.nohandle = true;
  const thumb = lastThumb;
  // same-book writes overlap when a cover finishes right after the open write;
  // serialize them or the slower one can erase the newer cover or position
  const p = (recentWriteQ.get(rec.k) || Promise.resolve()).then(async () => {
    try {
      // keyed by file identity, not name: same-name files must not overwrite
      const old = (await idb.get(rec.k)) || (await idb.get(rec.name)) || {};
      await idb.put(rec.k, { ...rec, title: rec.title || old.title || '',
        thumb: thumb || (old.thumb instanceof Blob ? old.thumb : null), added: +old.added || rec.ts,
        ...(old.hidden ? { hidden: true } : {}),
        ...(old.pinned ? { pinned: true } : {}) });
      if (rec.k !== rec.name && rec.name) await idb.del(rec.name);   // drop the legacy name-keyed entry
    } catch { }
  });
  recentWriteQ.set(rec.k, p);
  const done = () => { if (recentWriteQ.get(rec.k) === p) recentWriteQ.delete(rec.k); };
  p.then(done, done);
  return p;
}
export function savePos() {
  if (!fileKey) return;
  ls.set('mreader.pos.' + fileKey, String(V.idx));
  ls.set('mreader.zoom.' + fileKey, String(V.zoom));
  clearTimeout(recentSaveT);
  recentSaveT = setTimeout(writeRecent, 800);
}
// swapping the active handle must flush the closing book first, or its
// debounced position write lands on the new handle
export function setRecent(h) {
  clearTimeout(recentSaveT);
  if (pages.length) writeRecent();
  recentHandle = h;
}
// the 800ms debounce can outlive a tab close
addEventListener('pagehide', () => { clearTimeout(recentSaveT); writeRecent(); });
export function clearRecentHandle() { recentHandle = null; }

// folder queue: sibling archives in pick order, matched by handle name
export function nextFileHandle(step) {
  if (!dirQueue.length) return null;
  const i = dirQueueIndex();
  return i >= 0 ? dirQueue[i + step] || null : null;
}
