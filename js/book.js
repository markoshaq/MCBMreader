// book.js - current book model and its persisted per-file state
import { idb } from './idb.js';
import { V } from './state.js';
import { ls } from './util.js';

export let archive = null;
export let pages = [];
export let fileKey = '';
export let comicTitle = null, lastThumb = null;
export let recentHandle = null;
let dirQueue = [];

export function setBook(a, pgs, fk, title) {
  archive = a; pages = pgs; fileKey = fk; comicTitle = title;
}
export function clearBook() {
  archive = null; pages = []; fileKey = ''; comicTitle = null;
}
export function setLastThumb(b) { lastThumb = b; }
export function setDirQueue(list) { dirQueue = list || []; return dirQueue; }

let recentSaveT = 0;
export async function writeRecent() {
  if (!recentHandle) return;
  // capture now: the awaits below can straddle a book switch
  const rec = { name: recentHandle.name, fk: fileKey, k: fileKey, handle: recentHandle,
    ts: Date.now(), title: comicTitle || '', pos: V.idx, total: pages.length };
  const thumb = lastThumb;
  try {
    // keyed by file identity, not name: same-name files must not overwrite
    const old = (await idb.get(rec.k)) || (await idb.get(rec.name)) || {};
    await idb.put(rec.k, { ...rec, title: rec.title || old.title || '', thumb: thumb || old.thumb });
    if (rec.k !== rec.name) await idb.del(rec.name);   // drop the legacy name-keyed entry
  } catch { }
}
export function savePos() {
  if (!fileKey) return;
  // per-file keys only pay off for books that can be reopened
  if (recentHandle) ls.set('mreader.pos.' + fileKey, String(V.idx));
  if (recentHandle) {
    clearTimeout(recentSaveT);
    recentSaveT = setTimeout(writeRecent, 800);
  }
}
// swapping the active handle must flush the closing book first, or its
// debounced position write lands on the new handle
export function setRecent(h) {
  clearTimeout(recentSaveT);
  if (recentHandle && pages.length) writeRecent();
  recentHandle = h;
}
// the 800ms debounce can outlive a tab close
addEventListener('pagehide', () => { clearTimeout(recentSaveT); writeRecent(); });
export function clearRecentHandle() { recentHandle = null; }

// folder queue: sibling archives in pick order, matched by handle name
export function nextFileHandle(step) {
  if (!dirQueue.length || !recentHandle) return null;
  const i = dirQueue.findIndex(h => h.name === recentHandle.name);
  return i >= 0 ? dirQueue[i + step] || null : null;
}
