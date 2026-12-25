// files.js - book open/close lifecycle, folder queues, cover thumbs
import { actions } from './actions.js';
import { ARCHIVE_EXT, openArchive } from './archive.js';
import { currentArchive, clearBook, clearRecentHandle, comicTitle, fileKey as currentFileKey, pages, setBook, setDirPos, setDirQueue, setLastThumb, setRecent, writeRecent } from './book.js';
import { decodeAt, drawRotated, resetDecode } from './decode.js';
import { enterFlow, exitFlow, resetFlow } from './flow.js';
import { resetPairs } from './layout.js';
import { bookRecords, forgetRecent, rememberRecent, renderRecents } from './recents.js';
import { FITS, LAYOUTS, settings } from './settings.js';
import { viewState, bumpOpenSequence, bumpShowGeneration, openSequence, setBookmarks } from './state.js';
import { closeGrid, drawTicks, hideThumb, prefetchThumbs, resetThumbs } from './thumbs.js';
import { syncPanel, wake } from './ui.js';
import { $, clampMenuTop, fileKeySize, local, natcmp, niceTitle, pageLabelEl, sameFileContent, sameFileVersion, slider, stage, titleEl, toast } from './util.js';
import { applySlideshow, renderBookmarks, resetFlip, show } from './view.js';
import { syncBookmark } from './hud.js';
import { idb } from './idb.js';
import { loupeOff } from './zoom.js';

// archive handles in a directory tree, name-sorted, capped so a huge
// folder does not freeze the tab
export async function collectArchives(directory, depth = 3, maxEntries = 4000) {
  const found = [];
  let seen = 0, stop = false;
  const walk = async (dirHandle, level, prefix = '') => {
    for await (const handle of dirHandle.values()) {
      if (found.length >= maxEntries || ++seen > 12000) { stop = true; return; }
      const path = prefix ? prefix + '/' + handle.name : handle.name;
      if (handle.kind === 'file') { if (ARCHIVE_EXT.test(handle.name)) found.push({ handle, path }); }
      else if (handle.kind === 'directory' && level < depth) {
        await walk(handle, level + 1, path);
        if (stop) return;
      }
    }
  };
  await walk(directory, 0);
  found.sort((a, b) => natcmp(a.path, b.path));
  return { handles: found.map(entry => entry.handle), paths: found.map(entry => entry.path) };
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
function cacheFile(fileKey, file, memoryBacked) {
  const prev = fileCache.get(fileKey);
  if (prev) fileCacheBytes -= prev.cost || 0;
  fileCache.delete(fileKey);
  const cost = memoryBacked ? file.size : 0;
  if (cost > FILE_CACHE_CAP) return;
  fileCache.set(fileKey, { file, cost });
  fileCacheBytes += cost;
  while (fileCache.size > 8 || fileCacheBytes > FILE_CACHE_CAP) {
    const key = fileCache.keys().next().value;
    if (key == null) break;
    fileCacheBytes -= fileCache.get(key).cost || 0;
    fileCache.delete(key);
  }
  fileCacheBytes = Math.max(0, fileCacheBytes);
}
// handleless books also persist in idb so a recent still opens after a
// restart: blob under file:<fileKey>, small eviction record under fm:<fileKey> so a
// timestamp refresh never rewrites the bytes. bounded twice, any single
// book and then the whole shelf, oldest first. best-effort: a full or
// absent quota just skips the copy
const IDB_FILE_CAP = 250 * 1024 * 1024;
const IDB_CACHE_CAP = 2048 * 1024 * 1024;
export async function persistFile(fileKey, file) {
  if (!fileKey || !file || file.size > IDB_FILE_CAP) return;
  try {
    const blobKey = 'file:' + fileKey, metaKey = 'fm:' + fileKey;
    const [meta, blob] = await Promise.all([idb.get(metaKey), idb.get(blobKey)]);
    // size matching is enough: the currentFileKey already carries size and mtime
    if (!meta || meta.size !== file.size || !(blob instanceof Blob))
      await idb.put(blobKey, file);
    await idb.put(metaKey, { size: file.size, ts: Date.now() });
    const keys = await idb.keys();
    const blobFileKeys = new Set(), metaFileKeys = new Set();
    for (const key of keys) {
      if (typeof key !== 'string') continue;
      if (key.startsWith('file:')) blobFileKeys.add(key.slice(5));
      if (key.startsWith('fm:')) metaFileKeys.add(key.slice(3));
    }
    // half-written pairs from a crashed put are pure waste
    for (const orphan of [...blobFileKeys, ...metaFileKeys]) {
      if (blobFileKeys.has(orphan) && metaFileKeys.has(orphan)) continue;
      await idb.remove('file:' + orphan);
      await idb.remove('fm:' + orphan);
      blobFileKeys.delete(orphan);
      metaFileKeys.delete(orphan);
    }
    const candidates = [];
    let total = 0;
    for (const entryFileKey of metaFileKeys) {
      if (!blobFileKeys.has(entryFileKey)) continue;
      const value = await idb.get('fm:' + entryFileKey);
      if (value && Number.isFinite(value.size)) {
        candidates.push({ fileKey: entryFileKey, ts: +value.ts || 0, size: value.size });
        total += value.size;
      }
    }
    candidates.sort((a, b) => a.ts - b.ts);
    for (const entry of candidates) {
      if (total <= IDB_CACHE_CAP) break;
      await idb.remove('file:' + entry.fileKey);
      await idb.remove('fm:' + entry.fileKey);
      total -= entry.size;
    }
  } catch { }
}
// reopening bytes already on the shelf: idb round-trips File objects with
// name and type, and the caller passes fileKey explicitly so identity is stable
export async function cachedIdbFile(fileKey) {
  try {
    const blob = await idb.get('file:' + fileKey);
    if (blob instanceof Blob) {
      await blob.slice(0, 1).arrayBuffer();   // prove the blob backing survived
      return blob;
    }
  } catch { }
  return null;
}
async function makeCoverThumb(fileKey) {
  try {
    const bitmap = await decodeAt(0, 360, false, 0);   // decodeAt ensures dims itself
    const canvas = drawRotated(bitmap, 0);
    if (bitmap.close && bitmap !== canvas) bitmap.close();
    if (fileKey !== currentFileKey) return;
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.82));
    // the toBlob await is a gap: the book can change under us here
    if (fileKey !== currentFileKey) return;
    setLastThumb(blob);
    writeRecent();
  } catch { }
}
// ---------- file opening ----------

// every per-book cache and queue resets together; openFile and closeFile
// share this so a book switch can never leak state into the next one
function clearBookState() {
  if (currentArchive && currentArchive.close) currentArchive.close();
  resetDecode(); resetThumbs(); resetFlow(); resetPairs(); resetFlip(); loupeOff();
  actions.closeInfo();
}

// options.toEnd lands on the last page, options.start on a 0-based page,
// options.queueItem is the folder queue entry being opened
export async function openFile(file, handle = null, options = {}) {
  const openId = bumpOpenSequence();   // latest pick wins even if an older parse finishes last
  try {
    // parse first: a failed open leaves the current book untouched
    const archive = await openArchive(file);
    if (openId !== openSequence) { archive.close(); return; }
    bumpShowGeneration();
    setRecent(handle);
    clearBookState();
    // size+mtime keeps same-name files and replaced versions from colliding;
    // remote and shared opens pass a stable key because File.lastModified is now
    const fileKey = options.fk || `${file.name}:${file.size}:${file.lastModified}`;
    setBook(archive, archive.names, fileKey, archive.comicTitle || null, archive.comicInfo, file);
    if (options.supersede) forgetRecent(options.supersede);
    cacheFile(fileKey, file, fileKey.startsWith('remote:') || fileKey.startsWith('shared:'));
    // handle-backed books reopen from disk, everything else needs the copy
    if (!handle) persistFile(fileKey, file);
    setDirPos(options.queueItem || handle);
    titleEl.textContent = comicTitle || niceTitle(file.name);
    titleEl.title = file.name;
    document.title = `${titleEl.textContent} - MCBMreader`;
    // localStorage can be hand-edited or corrupt; a bad value must not kill the open
    try {
      const marks = JSON.parse(local.get('mreader.bmk.' + currentFileKey, '[]'));
      setBookmarks(Array.isArray(marks) ? marks.filter(page => Number.isInteger(page) && page >= 0 && page < pages.length) : []);
    } catch { setBookmarks([]); }
    renderBookmarks();
    syncBookmark();
    setLastThumb(null);
    makeCoverThumb(currentFileKey);
    document.body.classList.remove('nofile');
    document.body.classList.add('hasfile');
    // overlays from the previous book must not outlive it
    closeGrid(); hideThumb();
    actions.presetMenu(false); openMenu(false);
    slider.max = pages.length - 1;
    slider.disabled = false;
    drawTicks();
    const wasFlow = restorePerFile(archive, options);
    if (wasFlow && settings.layout !== 'flow') exitFlow();
    syncPanel();
    // stored zoom applies at open even when Zoom Reset is on: resets only
    // govern turns after that
    const storedZoom = parseFloat(local.get('mreader.zoom.' + currentFileKey, ''));
    const isFlow = settings.layout === 'flow';
    viewState.zoom = Number.isFinite(storedZoom)
      ? Math.min(isFlow ? 4 : 64, Math.max(isFlow ? 0.3 : 0.05, storedZoom)) : 1;
    if (isFlow) enterFlow(); else show(viewState.idx);
    applySlideshow();
    rememberRecent();
    prefetchThumbs();
    wake();
    firstRunHint();
  } catch (error) {
    if (openId === openSequence) toast(error.message || 'Failed to open file');
  }
}

// per-file view state lives in localStorage under the file key; every read
// is defensive because the values can be hand-edited or from an older build
function restorePerFile(archive, options) {
  viewState.idx = Math.min(pages.length - 1, Math.max(0, +local.get('mreader.pos.' + currentFileKey, 0) || 0));
  if (options.toEnd) viewState.idx = pages.length - 1;
  if (Number.isInteger(options.start)) viewState.idx = Math.max(0, Math.min(pages.length - 1, options.start));
  const rotVal = ((+local.get('mreader.rot.' + currentFileKey, 0) || 0) % 360 + 360) % 360;
  viewState.rot = [0, 90, 180, 270].includes(rotVal) ? rotVal : 0;
  const dirVal = local.get('mreader.dir.' + currentFileKey, '');
  if (dirVal === 'rtl' || dirVal === 'ltr') settings.dir = dirVal;
  else if (archive.dirHint === 'rtl' || archive.dirHint === 'ltr') settings.dir = archive.dirHint;
  // the last book may have been in scroll layout while this one is not
  const wasFlow = settings.layout === 'flow';
  const layoutVal = local.get('mreader.layout.' + currentFileKey, '');
  if (LAYOUTS.includes(layoutVal)) settings.layout = layoutVal;
  const fitVal = local.get('mreader.fit.' + currentFileKey, '');
  if (FITS.includes(fitVal)) settings.fit = fitVal;
  const offVal = local.get('mreader.off.' + currentFileKey, '');
  if (offVal === 'on' || offVal === 'off') settings.pairshift = offVal;
  const cropVal = local.get('mreader.crop.' + currentFileKey, '');
  if (cropVal === 'on' || cropVal === 'off') settings.crop = cropVal;
  const wtnVal = local.get('mreader.wtn.' + currentFileKey, '');
  if (wtnVal === 'on' || wtnVal === 'off') settings.webtoon = wtnVal;
  return wasFlow;
}

function firstRunHint() {
  if (!matchMedia('(pointer: coarse)').matches) return;
  if (local.get('mreader.touchhint', '')) return;
  local.set('mreader.touchhint', '1');
  toast('Tap the edges to turn pages. Press and hold for the magnifier.', 6000);
}

export function closeFile() {
  bumpOpenSequence();   // cancel any open still parsing in the background
  if (!pages.length) return;
  writeRecent();
  bumpShowGeneration();
  clearBookState();
  clearBook(); clearRecentHandle(); setDirQueue([]);
  exitFlow();
  stage.replaceChildren();
  setBookmarks([]);
  titleEl.textContent = 'MCBMreader';
  titleEl.title = '';
  document.title = 'MCBMreader';
  pageLabelEl.textContent = '';
  $('srpage').textContent = '';
  slider.max = 0; slider.value = 0; slider.disabled = true;
  $('progfill').style.width = '0';
  hideThumb(); closeGrid(); applySlideshow();
  renderBookmarks(); drawTicks(); syncBookmark();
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
      const [handle] = await showOpenFilePicker({
        types: [{ description: 'comics', accept: { 'application/octet-stream': ['.cbz', '.cbr', '.cb7', '.cbt', '.zip', '.rar', '.7z', '.tar', '.pdf', '.epub'] } }],
        multiple: false,
      });
      openFile(await handle.getFile(), handle);
      return;
    } catch (error) {
      if (error.name === 'AbortError') return;
    }
  }
  $('filepick').click();
}

// ---------- folder open: queue of sibling archives, auto-advance at ends ----------

// a recent without a stored handle re-picks through a plain file input; a
// matching currentFileKey restores all per-file state on the normal open path
export async function repickRecent(item) {
  const entry = item.fk && fileCache.get(item.fk);
  const cachedFile = entry && entry.file;
  if (cachedFile) {
    try {
      await cachedFile.slice(0, 1).arrayBuffer();
      openFile(cachedFile, null, { fk: item.fk });
      return;
    } catch {
      fileCacheBytes -= entry.cost || 0;
      fileCache.delete(item.fk);
    }
  }
  if (item.fk) {
    const stored = await cachedIdbFile(item.fk);
    if (stored) {
      // idb may drop the File wrapper; the name drives title and archive sniffing
      const file = stored instanceof File && stored.name ? stored
        : new File([stored], item.name || 'book.cbz', { type: stored.type });
      openFile(file, null, { fk: item.fk });
      return;
    }
  }
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = $('filepick').accept;
  input.onchange = async () => {
    const file = input.files && input.files[0];
    if (!file) return;
    const fileKey = `${file.name}:${file.size}:${file.lastModified}`;
    const claimed = item.fk && (fileKey === item.fk || sameFileVersion(item.fk, file) || await sameFileContent(item.fk, file));
    if (item.fk && !claimed) toast(`That is not ${item.name}; opening it anyway`);
    openFile(file, null, { fk: claimed ? item.fk : undefined });
  };
  input.click();
}

export async function pickFolder() {
  if (!('showDirectoryPicker' in window))
    return toast('Folder open needs Chrome/Edge, or Brave with the file-system flag');
  try {
    await openDir(await showDirectoryPicker());
  } catch (error) {
    if (error.name !== 'AbortError') toast(error.message);
  }
}

// one Open menu shared by the HUD button and the welcome screen
const openMenuEl = $('openmenu');
const omenuBtns = [$('btnOpenMenu'), $('btnWelcomeOpen')].filter(Boolean);
let omenuAnchor = omenuBtns[0];
export function openMenu(open, anchor) {
  if (!openMenuEl || !omenuAnchor) return;
  if (anchor) omenuAnchor = anchor;
  if (open === undefined) open = !openMenuEl.classList.contains('on');
  if (!open && openMenuEl.contains(document.activeElement)) omenuAnchor.focus();
  if (open) {
    openMenuEl.replaceChildren();
    const addItem = (label, onSelect) => {
      const btn = document.createElement('button');
      btn.setAttribute('role', 'menuitem');
      btn.textContent = label;
      btn.onclick = () => { openMenu(false); onSelect(); };
      openMenuEl.appendChild(btn);
    };
    addItem('Open file', pickFile);
    if ('showDirectoryPicker' in window) addItem('Open folder', pickFolder);
    const rect = omenuAnchor.getBoundingClientRect(), menuWidth = openMenuEl.offsetWidth || 190;
    openMenuEl.style.top = rect.bottom + 6 + 'px';
    openMenuEl.style.left = Math.max(8, Math.min(rect.left + rect.width / 2 - menuWidth / 2, innerWidth - menuWidth - 8)) + 'px';
    clampMenuTop(openMenuEl, rect.bottom + 6);
  }
  openMenuEl.classList.toggle('on', open);
  for (const btn of omenuBtns) {
    const on = open && btn === omenuAnchor;
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-expanded', String(on));
  }
  if (open) openMenuEl.querySelector('button')?.focus();
}
for (const btn of omenuBtns) btn.onclick = () => {
  // no folder support means the menu holds one item; go straight to the picker
  if (!('showDirectoryPicker' in window)) return pickFile();
  openMenu(undefined, btn);
};
window.addEventListener('pointerdown', event => {
  if (openMenuEl.classList.contains('on') && event.target instanceof Node &&
    !openMenuEl.contains(event.target) && !omenuBtns.some(btn => btn.contains(event.target)))
    openMenu(false);
}, { passive: true });
async function queueResumeIndex(queue) {
  try {
    const records = (await bookRecords()).filter(item => !item.hidden)
      .sort((a, b) => (+b.ts || 0) - (+a.ts || 0));
    if (!records.length) return 0;
    let bestIdx = 0, bestTime = 0;
    const matchRecent = async handle => {
      let record = records.find(item => item.handle === handle) || null;
      if (record) return record;
      let file = null;
      try { file = await handle.getFile(); } catch { }
      const byName = records.filter(item => item.name === handle.name);
      const bySize = file ? records.filter(item => fileKeySize(item.fk) === file.size) : [];
      for (const group of [byName, bySize]) {
        for (const item of group) {
          if (!item.handle || typeof item.handle.isSameEntry !== 'function') continue;
          try {
            if (await item.handle.isSameEntry(handle)) { record = item; break; }
          } catch { }
        }
        if (record) break;
      }
      if (!record && file) record = bySize.find(item => sameFileVersion(item.fk, file)) || null;
      return record;
    };
    const limit = Math.min(queue.length, 500);
    // stat and compare handles in small parallel batches; serial scans stall
    // folder opening for hundreds of files
    for (let start = 0; start < limit; start += 8) {
      const matches = await Promise.all(queue.slice(start, start + 8).map(matchRecent));
      matches.forEach((record, offset) => {
        if (record && record.ts > bestTime) { bestIdx = start + offset; bestTime = record.ts; }
      });
    }
    return bestIdx;
  } catch { return 0; }
}
// a folder handle, from the picker or a drop; persisted so the queue survives restarts
export async function openDir(directory) {
  const { handles, paths } = await collectArchives(directory);
  if (!handles.length) return toast('No comic archives in that folder');
  const queue = setDirQueue(handles, paths);
  try { await idb.put('dirqueue', { dir: directory, ts: Date.now() }); } catch { }
  openHandle(queue[await queueResumeIndex(queue)]);
}
// a batch of dropped files: handles, recursive { handle, path } entries, or loose
// { name, getFile } entries, opened in path order
export async function openQueue(list) {
  if (!list.length) return toast('Not a comic archive');
  const asHandle = entry => entry.handle || entry, asPath = entry => entry.path || entry.name || (entry.handle && entry.handle.name) || '';
  if (list.length === 1) return openHandle(asHandle(list[0]));
  const sorted = [...list].sort((a, b) => natcmp(asPath(a), asPath(b)));
  const queue = setDirQueue(sorted.map(asHandle), sorted.map(asPath));
  toast(`${queue.length} books queued`, 2000);
  openHandle(queue[await queueResumeIndex(queue)]);
}

// a picked folder's handle goes in IndexedDB so series navigation survives
// restarts, same rule as recents: silent unless the grant is still live
export async function restoreQueue() {
  if (!('showDirectoryPicker' in window)) return;
  const openId = openSequence;
  let record;
  try { record = await idb.get('dirqueue'); } catch { return; }
  const directory = record && record.dir;
  if (!directory || directory.kind !== 'directory') return;
  try {
    if (await directory.queryPermission({ mode: 'read' }) !== 'granted') return;
    const { handles, paths } = await collectArchives(directory);
    if (handles.length && openSequence === openId) setDirQueue(handles, paths);
  } catch { }
}
export async function openHandle(handle, toEnd) {
  try {
    const file = await handle.getFile();
    // loose entries are not file handles: they land on the shelf as nohandle
    // records and come back through the repick flow
    openFile(file, handle.loose ? null : handle, { toEnd: !!toEnd, queueItem: handle, fk: handle.fk });
  } catch (error) { toast(error.message); }
}
