// book.js - current book model and its persisted per-file state
import { idb } from './idb.js';
import { viewState } from './state.js';
import { local } from './util.js';

export let currentArchive = null;
export let pages = [];
export let fileKey = '';
export let comicTitle = null, lastThumb = null, comicInfo = null, bookFile = null;
export let recentHandle = null;
let dirQueue = [], dirIndex = -1, dirPaths = new WeakMap();

// every per-file localStorage suffix; forgetRecent and the panel's
// per-book reset both wipe exactly this set
export const PERFILE_KEYS = ['pos', 'rot', 'dir', 'bmk', 'layout', 'fit', 'off', 'crop', 'zoom', 'wtn'];
export function dropPerFileKeys(key) {
  try {
    for (const suffix of PERFILE_KEYS) localStorage.removeItem('mreader.' + suffix + '.' + key);
  } catch { }
}

export function setBook(archive, pageList, newFileKey, title, info, file) {
  currentArchive = archive; pages = pageList; fileKey = newFileKey; comicTitle = title;
  comicInfo = info || null; lastThumb = null;
  bookFile = file ? { name: file.name, size: file.size } : null;
}
export function clearBook() {
  currentArchive = null; pages = []; fileKey = ''; comicTitle = null; comicInfo = null;
  bookFile = null; lastThumb = null;
}
export function setLastThumb(blob) { lastThumb = blob; }
export function setDirQueue(list, paths = null) {
  dirQueue = list || [];
  dirIndex = -1;
  dirPaths = new WeakMap();
  if (paths) dirQueue.forEach((handle, idx) => { if (paths[idx]) dirPaths.set(handle, paths[idx]); });
  return dirQueue;
}
export const dirQueueItems = () => dirQueue;
export const dirQueuePath = handle => (handle && (handle.path || dirPaths.get(handle) || handle.name)) || '';
// the open book's slot in the queue; loose dropped files have no handle to match by name
export function setDirPos(item) { dirIndex = item ? dirQueue.indexOf(item) : -1; }
export function dirQueueIndex() {
  if (dirIndex >= 0) return dirIndex;
  // a restored queue holds fresh handles, so the reopened recent matches by name
  return recentHandle ? dirQueue.findIndex(handle => handle.name === recentHandle.name) : -1;
}

// every opened book goes on the shelf: a handle-backed record reopens
// directly, a nohandle one re-picks the file and matches by fileKey
let recentSaveTimer = 0;
const recentWriteQueue = new Map();
export function writeRecent() {
  if (!fileKey) return Promise.resolve();
  // capture now: the awaits below can straddle a book switch
  const record = { name: recentHandle ? recentHandle.name : (bookFile ? bookFile.name : ''),
    fk: fileKey, k: fileKey, ts: Date.now(), title: comicTitle || '', pos: viewState.idx, total: pages.length };
  if (recentHandle) record.handle = recentHandle; else record.nohandle = true;
  const thumb = lastThumb;
  // same-book writes overlap when a cover finishes right after the open write;
  // serialize them or the slower one can erase the newer cover or position
  const job = (recentWriteQueue.get(record.k) || Promise.resolve()).then(async () => {
    try {
      // keyed by file identity, not name: same-name files must not overwrite
      const prev = (await idb.get(record.k)) || (await idb.get(record.name)) || {};
      await idb.put(record.k, { ...record, title: record.title || prev.title || '',
        thumb: thumb || (prev.thumb instanceof Blob ? prev.thumb : null), added: +prev.added || record.ts,
        ...(prev.hidden ? { hidden: true } : {}),
        ...(prev.pinned ? { pinned: true } : {}) });
      if (record.k !== record.name && record.name) await idb.remove(record.name);   // drop the legacy name-keyed entry
    } catch { }
  });
  recentWriteQueue.set(record.k, job);
  const cleanup = () => { if (recentWriteQueue.get(record.k) === job) recentWriteQueue.delete(record.k); };
  job.then(cleanup, cleanup);
  return job;
}
export function savePos() {
  if (!fileKey) return;
  local.set('mreader.pos.' + fileKey, String(viewState.idx));
  local.set('mreader.zoom.' + fileKey, String(viewState.zoom));
  clearTimeout(recentSaveTimer);
  recentSaveTimer = setTimeout(writeRecent, 800);
}
// swapping the active handle must flush the closing book first, or its
// debounced position write lands on the new handle
export function setRecent(handle) {
  clearTimeout(recentSaveTimer);
  if (pages.length) writeRecent();
  recentHandle = handle;
}
// the 800ms debounce can outlive a tab close
addEventListener('pagehide', () => { clearTimeout(recentSaveTimer); writeRecent(); });
export function clearRecentHandle() { recentHandle = null; }

// folder queue: sibling archives in pick order, matched by handle name
export function nextFileHandle(step) {
  if (!dirQueue.length) return null;
  const queueIdx = dirQueueIndex();
  return queueIdx >= 0 ? dirQueue[queueIdx + step] || null : null;
}
