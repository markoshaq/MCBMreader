// book.js - current book model and its persisted per-file state
import { idb } from './idb.js';
import { V } from './state.js';
import { ls } from './util.js';

export let archive = null;
export let pages = [];
export let fileKey = '';
export let comicTitle = null, lastThumb = null, comicInfo = null, bookFile = null;
export let recentHandle = null;
let dirQueue = [], dirIdx = -1;

export function setBook(a, pgs, fk, title, info, file) {
  archive = a; pages = pgs; fileKey = fk; comicTitle = title;
  comicInfo = info || null;
  bookFile = file ? { name: file.name, size: file.size } : null;
}
export function clearBook() {
  archive = null; pages = []; fileKey = ''; comicTitle = null; comicInfo = null; bookFile = null;
}
export function setLastThumb(b) { lastThumb = b; }
export function setDirQueue(list) { dirQueue = list || []; dirIdx = -1; return dirQueue; }
// the open book's slot in the queue; loose dropped files have no handle to match by name
export function setDirPos(item) { dirIdx = item ? dirQueue.indexOf(item) : -1; }

// every opened book goes on the shelf: a handle-backed record reopens
// directly, a nohandle one re-picks the file and matches by fileKey
let recentSaveT = 0;
export async function writeRecent() {
  if (!fileKey) return;
  // capture now: the awaits below can straddle a book switch
  const rec = { name: recentHandle ? recentHandle.name : (bookFile ? bookFile.name : ''),
    fk: fileKey, k: fileKey, ts: Date.now(), title: comicTitle || '', pos: V.idx, total: pages.length };
  if (recentHandle) rec.handle = recentHandle; else rec.nohandle = true;
  const thumb = lastThumb;
  try {
    // keyed by file identity, not name: same-name files must not overwrite
    const old = (await idb.get(rec.k)) || (await idb.get(rec.name)) || {};
    await idb.put(rec.k, { ...rec, title: rec.title || old.title || '',
      thumb: thumb || old.thumb, added: old.added || rec.ts,
      ...(old.hidden ? { hidden: true } : {}) });
    if (rec.k !== rec.name && rec.name) await idb.del(rec.name);   // drop the legacy name-keyed entry
  } catch { }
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
  let i = dirIdx;
  // a restored queue holds fresh handles, so the reopened recent matches by name
  if (i < 0 && recentHandle) i = dirQueue.findIndex(h => h.name === recentHandle.name);
  return i >= 0 ? dirQueue[i + step] || null : null;
}
