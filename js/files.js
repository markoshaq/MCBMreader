// files.js - book open/close lifecycle, folder queues, cover thumbs
import { actions } from './actions.js';
import { ARCHIVE_EXT, openArchive } from './archive.js';
import { archive, clearBook, clearRecentHandle, comicTitle, fileKey, pages, setBook, setDirPos, setDirQueue, setLastThumb, setRecent, writeRecent } from './book.js';
import { decodeAt, drawRotated, resetDecode } from './decode.js';
import { enterFlow, exitFlow, resetFlow } from './flow.js';
import { resetPairs } from './layout.js';
import { rememberRecent, renderRecents } from './recents.js';
import { S } from './settings.js';
import { V, bumpShowGen, setBmarks } from './state.js';
import { closeGrid, drawTicks, hideThumb, prefetchThumbs, resetThumbs } from './thumbs.js';
import { syncPanel, wake } from './ui.js';
import { $, ls, natcmp, niceTitle, pglabel, slider, stage, titleEl, toast } from './util.js';
import { applySlideshow, renderBookmarks, resetFlip, show } from './view.js';
import { syncBmk } from './hud.js';
import { idb } from './idb.js';
import { loupeOff } from './zoom.js';

// archive handles in a directory tree, name-sorted, capped so a huge
// folder does not freeze the tab
export async function collectArchives(dir, depth = 3, cap = 4000) {
  const found = [];
  const walk = async (d, lvl) => {
    for await (const h of d.values()) {
      if (found.length >= cap) return;
      if (h.kind === 'file') { if (ARCHIVE_EXT.test(h.name)) found.push(h); }
      else if (h.kind === 'directory' && lvl < depth) await walk(h, lvl + 1);
    }
  };
  await walk(dir, 0);
  return found.sort((a, b) => natcmp(a.name, b.name));
}

actions.openFile = openFile; actions.openHandle = openHandle; actions.openDir = openDir;
actions.openQueue = openQueue;
actions.closeFile = closeFile; actions.pickFile = pickFile; actions.pickFolder = pickFolder;
actions.repickRecent = repickRecent;

let openSeq = 0;
const LAYOUTS = ['single', 'double', 'flow'], FITS = ['contain', 'width', 'height', 'orig'];

async function makeCoverThumb(fk) {
  try {
    const bmp = await decodeAt(0, 360, false, 0);   // decodeAt ensures dims itself
    const cv = drawRotated(bmp, 0);
    if (bmp.close) bmp.close();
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
  const seq = ++openSeq;   // latest pick wins even if an older parse finishes last
  try {
    // parse first: a failed open leaves the current book untouched
    const arc = await openArchive(file);
    if (seq !== openSeq) { arc.close(); return; }
    bumpShowGen();
    setRecent(h);
    clearBookState();
    // size+mtime keeps same-name files and replaced versions from colliding;
    // remote and shared opens pass a stable key because File.lastModified is now
    setBook(arc, arc.names, opts.fk || `${file.name}:${file.size}:${file.lastModified}`,
      arc.comicTitle || null, arc.comicInfo, file);
    setDirPos(opts.qitem || h);
    titleEl.textContent = comicTitle || niceTitle(file.name);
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
    V.idx = Math.min(pages.length - 1, Math.max(0, +ls.get('mreader.pos.' + fileKey, 0) || 0));
    if (opts.toEnd) V.idx = pages.length - 1;
    if (Number.isInteger(opts.start)) V.idx = Math.max(0, Math.min(pages.length - 1, opts.start));
    V.rot = ((+ls.get('mreader.rot.' + fileKey, 0) || 0) % 360 + 360) % 360;
    const sd = ls.get('mreader.dir.' + fileKey, '');
    if (sd === 'rtl' || sd === 'ltr') S.dir = sd;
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
    toast(e.message || 'Failed to open file');
  }
}

function firstRunHint() {
  if (!matchMedia('(pointer: coarse)').matches) return;
  if (ls.get('mreader.touchhint', '')) return;
  ls.set('mreader.touchhint', '1');
  toast('Tap the edges to turn pages. Press and hold for the magnifier.', 6000);
}

export function closeFile() {
  openSeq++;   // cancel any open still parsing in the background
  if (!pages.length) return;
  writeRecent();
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

// a recent without a stored handle re-picks through a plain file input; a
// matching fileKey restores all per-file state on the normal open path
export function repickRecent(it) {
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.accept = $('filepick').accept;
  inp.onchange = () => {
    const f = inp.files && inp.files[0];
    if (!f) return;
    const fk = `${f.name}:${f.size}:${f.lastModified}`;
    if (it.fk && fk !== it.fk) toast(`That is not ${it.name}; opening it anyway`);
    openFile(f);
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
// a folder handle, from the picker or a drop; persisted so the queue survives restarts
export async function openDir(dir) {
  const list = await collectArchives(dir);
  if (!list.length) return toast('No comic archives in that folder');
  const q = setDirQueue(list);
  try { await idb.put('dirqueue', { dir, ts: Date.now() }); } catch { }
  openHandle(q[0]);
}
// a batch of dropped files: handles or loose { name, getFile } entries, opened in name order
export function openQueue(list) {
  if (!list.length) return toast('Not a comic archive');
  if (list.length === 1) return openHandle(list[0]);
  const q = setDirQueue([...list].sort((a, b) => natcmp(a.path || a.name, b.path || b.name)));
  toast(`${q.length} books queued`, 2000);
  openHandle(q[0]);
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
    const list = await collectArchives(dir);
    if (list.length) setDirQueue(list);
  } catch { }
}
export async function openHandle(h, toEnd) {
  try {
    const f = await h.getFile();
    // loose entries are not file handles: they land on the shelf as nohandle
    // records and come back through the repick flow
    openFile(f, h.loose ? null : h, { toEnd: !!toEnd, qitem: h });
  } catch (e) { toast(e.message); }
}
