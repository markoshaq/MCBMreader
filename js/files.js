// files.js - book open/close lifecycle, folder queues, cover thumbs
import { actions } from './actions.js';
import { ARCHIVE_EXT, openArchive } from './archive.js';
import { archive, clearBook, clearRecentHandle, comicTitle, fileKey, pages, setBook, setDirPos, setDirQueue, setLastThumb, setRecent, writeRecent } from './book.js';
import { decodeAt, drawRotated, resetDecode } from './decode.js';
import { enterFlow, exitFlow, resetFlow } from './flow.js';
import { resetPairs } from './layout.js';
import { bookRecs, forgetRecent, rememberRecent, renderRecents } from './recents.js';
import { FITS, LAYOUTS, S } from './settings.js';
import { V, bumpOpenSeq, bumpShowGen, openSeq, setBmarks } from './state.js';
import { closeGrid, drawTicks, hideThumb, prefetchThumbs, resetThumbs } from './thumbs.js';
import { syncPanel, wake } from './ui.js';
import { $, fileKeySize, ls, natcmp, niceTitle, pglabel, sameFileContent, sameFileVersion, slider, stage, titleEl, toast } from './util.js';
import { applySlideshow, renderBookmarks, resetFlip, show } from './view.js';
import { syncBmk } from './hud.js';
import { idb } from './idb.js';
import { loupeOff } from './zoom.js';

// archive handles in a directory tree, name-sorted, capped so a huge
// folder does not freeze the tab
export async function collectArchives(dir, depth = 3, cap = 4000) {
  const found = [];
  let seen = 0, stop = false;
  const walk = async (d, lvl, prefix = '') => {
    for await (const h of d.values()) {
      if (found.length >= cap || ++seen > 12000) { stop = true; return; }
      const path = prefix ? prefix + '/' + h.name : h.name;
      if (h.kind === 'file') { if (ARCHIVE_EXT.test(h.name)) found.push({ h, path }); }
      else if (h.kind === 'directory' && lvl < depth) {
        await walk(h, lvl + 1, path);
        if (stop) return;
      }
    }
  };
  await walk(dir, 0);
  found.sort((a, b) => natcmp(a.path, b.path));
  return { handles: found.map(x => x.h), paths: found.map(x => x.path) };
}

actions.openFile = openFile; actions.openHandle = openHandle; actions.openDir = openDir;
actions.collectArchives = collectArchives;
actions.openQueue = openQueue; actions.openMenu = openMenu;
actions.closeFile = closeFile; actions.pickFile = pickFile; actions.pickFolder = pickFolder;
actions.repickRecent = repickRecent;
actions.cachedIdbFile = cachedIdbFile;

// session-only File copies so nohandle recents reopen without a re-pick;
// the file input stays the fallback after a reload
const fileCache = new Map();
let fileCacheBytes = 0;
const FILE_CACHE_CAP = ((navigator.deviceMemory || 4) < 4 ? 128 : 256) * 1024 * 1024;
function cacheFile(fk, file, memoryBacked) {
  const old = fileCache.get(fk);
  if (old) fileCacheBytes -= old.cost || 0;
  fileCache.delete(fk);
  const cost = memoryBacked ? file.size : 0;
  if (cost > FILE_CACHE_CAP) return;
  fileCache.set(fk, { file, cost });
  fileCacheBytes += cost;
  while (fileCache.size > 8 || fileCacheBytes > FILE_CACHE_CAP) {
    const k = fileCache.keys().next().value;
    if (k == null) break;
    fileCacheBytes -= fileCache.get(k).cost || 0;
    fileCache.delete(k);
  }
  fileCacheBytes = Math.max(0, fileCacheBytes);
}
// handleless books also persist in idb so a recent still opens after a
// restart: blob under file:<fk>, small eviction record under fm:<fk> so a
// timestamp refresh never rewrites the bytes. bounded twice, any single
// book and then the whole shelf, oldest first. best-effort: a full or
// absent quota just skips the copy
const IDB_FILE_CAP = 250 * 1024 * 1024;
const IDB_CACHE_CAP = 2048 * 1024 * 1024;
export async function persistFile(fk, file) {
  if (!fk || !file || file.size > IDB_FILE_CAP) return;
  try {
    const bk = 'file:' + fk, mk = 'fm:' + fk;
    const [old, blob] = await Promise.all([idb.get(mk), idb.get(bk)]);
    // size matching is enough: the fileKey already carries size and mtime
    if (!old || old.size !== file.size || !(blob instanceof Blob))
      await idb.put(bk, file);
    await idb.put(mk, { size: file.size, ts: Date.now() });
    const ks = await idb.keys();
    const blobs = new Set(), metas = new Set();
    for (const k of ks) {
      if (typeof k !== 'string') continue;
      if (k.startsWith('file:')) blobs.add(k.slice(5));
      if (k.startsWith('fm:')) metas.add(k.slice(3));
    }
    // half-written pairs from a crashed put are pure waste
    for (const fk of [...blobs, ...metas]) {
      if (blobs.has(fk) && metas.has(fk)) continue;
      await idb.del('file:' + fk);
      await idb.del('fm:' + fk);
      blobs.delete(fk);
      metas.delete(fk);
    }
    const entries = [];
    let total = 0;
    for (const fk of metas) {
      if (!blobs.has(fk)) continue;
      const v = await idb.get('fm:' + fk);
      if (v && Number.isFinite(v.size)) {
        entries.push({ fk, ts: +v.ts || 0, size: v.size });
        total += v.size;
      }
    }
    entries.sort((a, b) => a.ts - b.ts);
    for (const e of entries) {
      if (total <= IDB_CACHE_CAP) break;
      await idb.del('file:' + e.fk);
      await idb.del('fm:' + e.fk);
      total -= e.size;
    }
  } catch { }
}
// reopening bytes already on the shelf: idb round-trips File objects with
// name and type, and the caller passes fk explicitly so identity is stable
export async function cachedIdbFile(fk) {
  try {
    const b = await idb.get('file:' + fk);
    if (b instanceof Blob) {
      await b.slice(0, 1).arrayBuffer();   // prove the blob backing survived
      return b;
    }
  } catch { }
  return null;
}
async function makeCoverThumb(fk) {
  try {
    const bmp = await decodeAt(0, 360, false, 0);   // decodeAt ensures dims itself
    const cv = drawRotated(bmp, 0);
    if (bmp.close && bmp !== cv) bmp.close();
    if (fk !== fileKey) return;
    const b = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.82));
    // the toBlob await is a gap: the book can change under us here
    if (fk !== fileKey) return;
    setLastThumb(b);
    writeRecent();
  } catch { }
}
// ---------- file opening ----------

// every per-book cache and queue resets together; openFile and closeFile
// share this so a book switch can never leak state into the next one
function clearBookState() {
  if (archive && archive.close) archive.close();
  resetDecode(); resetThumbs(); resetFlow(); resetPairs(); resetFlip(); loupeOff();
  actions.closeInfo();
}

// opts.toEnd lands on the last page, opts.start on a 0-based page,
// opts.qitem is the folder queue entry being opened
export async function openFile(file, h = null, opts = {}) {
  const seq = bumpOpenSeq();   // latest pick wins even if an older parse finishes last
  try {
    // parse first: a failed open leaves the current book untouched
    const arc = await openArchive(file);
    if (seq !== openSeq) { arc.close(); return; }
    bumpShowGen();
    setRecent(h);
    clearBookState();
    // size+mtime keeps same-name files and replaced versions from colliding;
    // remote and shared opens pass a stable key because File.lastModified is now
    const fk = opts.fk || `${file.name}:${file.size}:${file.lastModified}`;
    setBook(arc, arc.names, fk, arc.comicTitle || null, arc.comicInfo, file);
    if (opts.supersede) forgetRecent(opts.supersede);
    cacheFile(fk, file, fk.startsWith('remote:') || fk.startsWith('shared:'));
    // handle-backed books reopen from disk, everything else needs the copy
    if (!h) persistFile(fk, file);
    setDirPos(opts.qitem || h);
    titleEl.textContent = comicTitle || niceTitle(file.name);
    titleEl.title = file.name;
    document.title = `${titleEl.textContent} - MCBMreader`;
    // localStorage can be hand-edited or corrupt; a bad value must not kill the open
    try {
      const bm = JSON.parse(ls.get('mreader.bmk.' + fileKey, '[]'));
      setBmarks(Array.isArray(bm) ? bm.filter(n => Number.isInteger(n) && n >= 0 && n < pages.length) : []);
    } catch { setBmarks([]); }
    renderBookmarks();
    syncBmk();
    setLastThumb(null);
    makeCoverThumb(fileKey);
    document.body.classList.remove('nofile');
    document.body.classList.add('hasfile');
    // overlays from the previous book must not outlive it
    closeGrid(); hideThumb();
    slider.max = pages.length - 1;
    slider.disabled = false;
    drawTicks();
    const wasFlow = restorePerFile(arc, opts);
    if (wasFlow && S.layout !== 'flow') exitFlow();
    syncPanel();
    // stored zoom applies at open even when Zoom Reset is on: resets only
    // govern turns after that
    const sz = parseFloat(ls.get('mreader.zoom.' + fileKey, ''));
    const flo = S.layout === 'flow';
    V.zoom = Number.isFinite(sz)
      ? Math.min(flo ? 4 : 64, Math.max(flo ? 0.3 : 0.05, sz)) : 1;
    if (flo) enterFlow(); else show(V.idx);
    applySlideshow();
    rememberRecent();
    prefetchThumbs();
    wake();
    firstRunHint();
  } catch (e) {
    if (seq === openSeq) toast(e.message || 'Failed to open file');
  }
}

// per-file view state lives in localStorage under the file key; every read
// is defensive because the values can be hand-edited or from an older build
function restorePerFile(arc, opts) {
  V.idx = Math.min(pages.length - 1, Math.max(0, +ls.get('mreader.pos.' + fileKey, 0) || 0));
  if (opts.toEnd) V.idx = pages.length - 1;
  if (Number.isInteger(opts.start)) V.idx = Math.max(0, Math.min(pages.length - 1, opts.start));
  const rv = ((+ls.get('mreader.rot.' + fileKey, 0) || 0) % 360 + 360) % 360;
  V.rot = [0, 90, 180, 270].includes(rv) ? rv : 0;
  const sd = ls.get('mreader.dir.' + fileKey, '');
  if (sd === 'rtl' || sd === 'ltr') S.dir = sd;
  else if (arc.dirHint === 'rtl' || arc.dirHint === 'ltr') S.dir = arc.dirHint;
  // the last book may have been in scroll layout while this one is not
  const wasFlow = S.layout === 'flow';
  const sl = ls.get('mreader.layout.' + fileKey, '');
  if (LAYOUTS.includes(sl)) S.layout = sl;
  const sf = ls.get('mreader.fit.' + fileKey, '');
  if (FITS.includes(sf)) S.fit = sf;
  const so = ls.get('mreader.off.' + fileKey, '');
  if (so === 'on' || so === 'off') S.pairshift = so;
  const sc = ls.get('mreader.crop.' + fileKey, '');
  if (sc === 'on' || sc === 'off') S.crop = sc;
  const sw = ls.get('mreader.wtn.' + fileKey, '');
  if (sw === 'on' || sw === 'off') S.webtoon = sw;
  return wasFlow;
}

function firstRunHint() {
  if (!matchMedia('(pointer: coarse)').matches) return;
  if (ls.get('mreader.touchhint', '')) return;
  ls.set('mreader.touchhint', '1');
  toast('Tap the edges to turn pages. Press and hold for the magnifier.', 6000);
}

export function closeFile() {
  bumpOpenSeq();   // cancel any open still parsing in the background
  if (!pages.length) return;
  writeRecent();
  bumpShowGen();
  clearBookState();
  clearBook(); clearRecentHandle(); setDirQueue([]);
  exitFlow();
  stage.replaceChildren();
  setBmarks([]);
  titleEl.textContent = 'MCBMreader';
  titleEl.title = '';
  document.title = 'MCBMreader';
  pglabel.textContent = '';
  slider.max = 0; slider.value = 0; slider.disabled = true;
  $('progfill').style.width = '0';
  hideThumb(); closeGrid(); applySlideshow();
  renderBookmarks(); drawTicks(); syncBmk();
  document.body.classList.remove('hasfile');
  document.body.classList.add('nofile');
  syncPanel();
  renderRecents();
  wake();
}
$('btnHome').onclick = closeFile;
export async function pickFile() {
  if ('showOpenFilePicker' in window) {
    try {
      const [h] = await showOpenFilePicker({
        types: [{ description: 'comics', accept: { 'application/octet-stream': ['.cbz', '.cbr', '.cb7', '.cbt', '.zip', '.rar', '.7z', '.tar', '.pdf', '.epub'] } }],
        multiple: false,
      });
      openFile(await h.getFile(), h);
      return;
    } catch (e) {
      if (e.name === 'AbortError') return;
    }
  }
  $('filepick').click();
}

// ---------- folder open: queue of sibling archives, auto-advance at ends ----------

// a recent without a stored handle re-picks through a plain file input; a
// matching fileKey restores all per-file state on the normal open path
export async function repickRecent(it) {
  const hit = it.fk && fileCache.get(it.fk);
  const cached = hit && hit.file;
  if (cached) {
    try {
      await cached.slice(0, 1).arrayBuffer();
      openFile(cached, null, { fk: it.fk });
      return;
    } catch {
      fileCacheBytes -= hit.cost || 0;
      fileCache.delete(it.fk);
    }
  }
  if (it.fk) {
    const stored = await cachedIdbFile(it.fk);
    if (stored) {
      // idb may drop the File wrapper; the name drives title and archive sniffing
      const f = stored instanceof File && stored.name ? stored
        : new File([stored], it.name || 'book.cbz', { type: stored.type });
      openFile(f, null, { fk: it.fk });
      return;
    }
  }
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.accept = $('filepick').accept;
  inp.onchange = async () => {
    const f = inp.files && inp.files[0];
    if (!f) return;
    const fk = `${f.name}:${f.size}:${f.lastModified}`;
    const claimed = it.fk && (fk === it.fk || sameFileVersion(it.fk, f) || await sameFileContent(it.fk, f));
    if (it.fk && !claimed) toast(`That is not ${it.name}; opening it anyway`);
    openFile(f, null, { fk: claimed ? it.fk : undefined });
  };
  inp.click();
}

export async function pickFolder() {
  if (!('showDirectoryPicker' in window))
    return toast('Folder open needs Chrome/Edge, or Brave with the file-system flag');
  try {
    await openDir(await showDirectoryPicker());
  } catch (e) {
    if (e.name !== 'AbortError') toast(e.message);
  }
}

// one Open menu shared by the HUD button and the welcome screen
const omenu = $('openmenu');
const omenuBtns = [$('btnOpenMenu'), $('btnWelcomeOpen')].filter(Boolean);
let omenuAnchor = omenuBtns[0];
export function openMenu(open, anchor) {
  if (!omenu || !omenuAnchor) return;
  if (anchor) omenuAnchor = anchor;
  if (open === undefined) open = !omenu.classList.contains('on');
  if (!open && omenu.contains(document.activeElement)) omenuAnchor.focus();
  if (open) {
    omenu.replaceChildren();
    const mk = (label, fn) => {
      const b = document.createElement('button');
      b.setAttribute('role', 'menuitem');
      b.textContent = label;
      b.onclick = () => { openMenu(false); fn(); };
      omenu.appendChild(b);
    };
    mk('Open file', pickFile);
    if ('showDirectoryPicker' in window) mk('Open folder', pickFolder);
    const r = omenuAnchor.getBoundingClientRect(), w = omenu.offsetWidth || 190;
    omenu.style.top = r.bottom + 6 + 'px';
    omenu.style.left = Math.max(8, Math.min(r.left + r.width / 2 - w / 2, innerWidth - w - 8)) + 'px';
  }
  omenu.classList.toggle('on', open);
  for (const b of omenuBtns) {
    const on = open && b === omenuAnchor;
    b.classList.toggle('on', on);
    b.setAttribute('aria-expanded', String(on));
  }
  if (open) omenu.querySelector('button')?.focus();
}
for (const b of omenuBtns) b.onclick = () => {
  // no folder support means the menu holds one item; go straight to the picker
  if (!('showDirectoryPicker' in window)) return pickFile();
  openMenu(undefined, b);
};
window.addEventListener('pointerdown', e => {
  if (omenu.classList.contains('on') && e.target instanceof Node &&
    !omenu.contains(e.target) && !omenuBtns.some(b => b.contains(e.target)))
    openMenu(false);
}, { passive: true });
async function queueResumeIndex(q) {
  try {
    const recs = (await bookRecs()).filter(it => !it.hidden)
      .sort((a, b) => (+b.ts || 0) - (+a.ts || 0));
    if (!recs.length) return 0;
    let best = 0, bestTs = 0;
    const matchHandle = async h => {
      let rec = recs.find(r => r.handle === h) || null;
      if (rec) return rec;
      let f = null;
      try { f = await h.getFile(); } catch { }
      const named = recs.filter(r => r.name === h.name);
      const sized = f ? recs.filter(r => fileKeySize(r.fk) === f.size) : [];
      for (const pool of [named, sized]) {
        for (const r of pool) {
          if (!r.handle || typeof r.handle.isSameEntry !== 'function') continue;
          try {
            if (await r.handle.isSameEntry(h)) { rec = r; break; }
          } catch { }
        }
        if (rec) break;
      }
      if (!rec && f) rec = sized.find(r => sameFileVersion(r.fk, f)) || null;
      return rec;
    };
    const limit = Math.min(q.length, 500);
    // stat and compare handles in small parallel batches; serial scans stall
    // folder opening for hundreds of files
    for (let base = 0; base < limit; base += 8) {
      const matches = await Promise.all(q.slice(base, base + 8).map(matchHandle));
      matches.forEach((rec, j) => {
        if (rec && rec.ts > bestTs) { best = base + j; bestTs = rec.ts; }
      });
    }
    return best;
  } catch { return 0; }
}
// a folder handle, from the picker or a drop; persisted so the queue survives restarts
export async function openDir(dir) {
  const { handles, paths } = await collectArchives(dir);
  if (!handles.length) return toast('No comic archives in that folder');
  const q = setDirQueue(handles, paths);
  try { await idb.put('dirqueue', { dir, ts: Date.now() }); } catch { }
  openHandle(q[await queueResumeIndex(q)]);
}
// a batch of dropped files: handles, recursive { h, path } entries, or loose
// { name, getFile } entries, opened in path order
export async function openQueue(list) {
  if (!list.length) return toast('Not a comic archive');
  const qh = x => x.h || x, qp = x => x.path || x.name || (x.h && x.h.name) || '';
  if (list.length === 1) return openHandle(qh(list[0]));
  const sorted = [...list].sort((a, b) => natcmp(qp(a), qp(b)));
  const q = setDirQueue(sorted.map(qh), sorted.map(qp));
  toast(`${q.length} books queued`, 2000);
  openHandle(q[await queueResumeIndex(q)]);
}

// a picked folder's handle goes in IndexedDB so series navigation survives
// restarts, same rule as recents: silent unless the grant is still live
export async function restoreQueue() {
  if (!('showDirectoryPicker' in window)) return;
  const seq = openSeq;
  let rec;
  try { rec = await idb.get('dirqueue'); } catch { return; }
  const dir = rec && rec.dir;
  if (!dir || dir.kind !== 'directory') return;
  try {
    if (await dir.queryPermission({ mode: 'read' }) !== 'granted') return;
    const { handles, paths } = await collectArchives(dir);
    if (handles.length && openSeq === seq) setDirQueue(handles, paths);
  } catch { }
}
export async function openHandle(h, toEnd) {
  try {
    const f = await h.getFile();
    // loose entries are not file handles: they land on the shelf as nohandle
    // records and come back through the repick flow
    openFile(f, h.loose ? null : h, { toEnd: !!toEnd, qitem: h, fk: h.fk });
  } catch (e) { toast(e.message); }
}
