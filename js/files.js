// files.js - book open/close lifecycle, folder queues, cover thumbs
import { actions } from './actions.js';
import { ARCHIVE_EXT, openArchive } from './archive.js';
import { archive, clearBook, clearRecentHandle, comicTitle, fileKey, pages, recentHandle, setBook, setDirQueue, setLastThumb, setRecent, writeRecent } from './book.js';
import { decodeAt, drawRotated, ensureDims, resetDecode } from './decode.js';
import { enterFlow, exitFlow, resetFlow } from './flow.js';
import { resetPairs } from './layout.js';
import { rememberRecent, renderRecents } from './recents.js';
import { S } from './settings.js';
import { V, bumpShowGen, setBmarks } from './state.js';
import { closeGrid, drawTicks, hideThumb, prefetchThumbs, resetThumbs } from './thumbs.js';
import { syncPanel, wake } from './ui.js';
import { $, ls, natcmp, pglabel, slider, stage, titleEl, toast } from './util.js';
import { applySlideshow, renderBookmarks, resetFlip, show } from './view.js';
import { syncBmk } from './hud.js';
import { idb } from './idb.js';

actions.openFile = openFile; actions.openHandle = openHandle;
actions.closeFile = closeFile; actions.pickFile = pickFile; actions.pickFolder = pickFolder;

let jumpToEnd = false;

async function makeCoverThumb(fk) {
  try {
    await ensureDims(0);   // decodeAt assumes square dims when they are missing
    const bmp = await decodeAt(0, 360);
    const cv = drawRotated(bmp, 0);
    if (bmp.close) bmp.close();
    if (fk !== fileKey) return;
    const b = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.82));
    // the toBlob await is a gap: the book can change under us here
    if (fk !== fileKey) return;
    setLastThumb(b);
    if (recentHandle) writeRecent();
  } catch { }
}
// ---------- file opening ----------

// every per-book cache and queue resets together; openFile and closeFile
// share this so a book switch can never leak state into the next one
function clearBookState() {
  if (archive && archive.close) archive.close();
  resetDecode(); resetThumbs(); resetFlow(); resetPairs(); resetFlip();
}

export async function openFile(file, h = null) {
  const jte = jumpToEnd;
  jumpToEnd = false;
  try {
    // parse first: a failed open leaves the current book untouched
    const arc = await openArchive(file);
    bumpShowGen();
    setRecent(h);
    clearBookState();
    // size+mtime keeps same-name files and replaced versions from colliding
    setBook(arc, arc.names, `${file.name}:${file.size}:${file.lastModified}`,
      arc.comicTitle || null);
    titleEl.textContent = comicTitle || file.name;
    titleEl.title = file.name;
    // localStorage can be hand-edited or corrupt; a bad value must not kill the open
    try {
      const bm = JSON.parse(ls.get('mreader.bmk.' + fileKey, '[]'));
      setBmarks(Array.isArray(bm) ? bm.filter(n => Number.isInteger(n)) : []);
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
    V.idx = Math.max(0, +ls.get('mreader.pos.' + fileKey, 0) || 0);
    if (jte) V.idx = pages.length - 1;
    V.rot = ((+ls.get('mreader.rot.' + fileKey, 0) || 0) % 360 + 360) % 360;
    const sd = ls.get('mreader.dir.' + fileKey, '');
    if (sd === 'rtl' || sd === 'ltr') S.dir = sd;
    syncPanel();
    V.zoom = 1;
    if (S.layout === 'flow') enterFlow(); else show(V.idx);
    applySlideshow();
    rememberRecent();
    prefetchThumbs();
    wake();
  } catch (e) {
    toast(e.message || 'Failed to open file');
  }
}

export function closeFile() {
  if (!pages.length) return;
  if (recentHandle) writeRecent();
  bumpShowGen();
  clearBookState();
  clearBook(); clearRecentHandle(); setDirQueue([]);
  exitFlow();
  stage.replaceChildren();
  setBmarks([]);
  titleEl.textContent = "Marko's Comic Book & Manga Reader";
  titleEl.title = '';
  pglabel.textContent = '';
  slider.max = 0; slider.value = 0; slider.disabled = true;
  $('progfill').style.width = '0';
  hideThumb(); closeGrid(); applySlideshow();
  renderBookmarks(); drawTicks(); syncBmk();
  document.body.classList.remove('hasfile');
  document.body.classList.add('nofile');
  renderRecents();
  wake();
}
$('btnHome').onclick = closeFile;
export async function pickFile() {
  if ('showOpenFilePicker' in window) {
    try {
      const [h] = await showOpenFilePicker({
        types: [{ description: 'comics', accept: { 'application/octet-stream': ['.cbz', '.cbr', '.cb7', '.cbt', '.zip', '.rar', '.7z', '.tar', '.pdf'] } }],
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

export async function pickFolder() {
  if (!('showDirectoryPicker' in window))
    return toast('Folder open needs Chrome/Edge, or Brave with the file-system flag');
  try {
    const dir = await showDirectoryPicker();
    const list = [];
    for await (const h of dir.values())
      if (h.kind === 'file' && ARCHIVE_EXT.test(h.name)) list.push(h);
    if (!list.length) return toast('No comic archives in that folder');
    const q = setDirQueue(list.sort((a, b) => natcmp(a.name, b.name)));
    try { await idb.put('dirqueue', { dir, ts: Date.now() }); } catch { }
    openHandle(q[0]);
  } catch (e) {
    if (e.name !== 'AbortError') toast(e.message);
  }
}

// a picked folder's handle goes in IndexedDB so series navigation survives
// restarts, same rule as recents: silent unless the grant is still live
export async function restoreQueue() {
  if (!('showDirectoryPicker' in window)) return;
  let rec;
  try { rec = await idb.get('dirqueue'); } catch { return; }
  const dir = rec && rec.dir;
  if (!dir || dir.kind !== 'directory') return;
  try {
    if (await dir.queryPermission({ mode: 'read' }) !== 'granted') return;
    const list = [];
    for await (const h of dir.values())
      if (h.kind === 'file' && ARCHIVE_EXT.test(h.name)) list.push(h);
    if (list.length) {
      setDirQueue(list.sort((a, b) => natcmp(a.name, b.name)));
    }
  } catch { }
}
export async function openHandle(h, toEnd) {
  jumpToEnd = !!toEnd;
  try {
    openFile(await h.getFile(), h);
  } catch (e) { toast(e.message); }
}
