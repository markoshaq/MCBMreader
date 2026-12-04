// recents.js - recent books list; handles and presets live elsewhere
import { actions } from './actions.js';
import { fileKey, writeRecent } from './book.js';
import { idb } from './idb.js';
import { $, EYE_OFF_ICON, X_ICON, nameHue, niceTitle, toast } from './util.js';

export async function rememberRecent() {
  try { await writeRecent(); renderRecents(); } catch { }
}

// books are records with a file handle, or nohandle records from browsers
// with no File System Access API (a re-pick matches them by fileKey)
export const isBookRec = it => it && it.name &&
  (it.nohandle || (it.handle && it.handle.kind === 'file'));

// recents and their persisted page thumbs grow forever otherwise;
// keep the newest 50 books and drop their t: thumb keys with them
export async function pruneRecents() {
  try {
    const books = (await idb.all()).filter(it => isBookRec(it) && !it.scanned)
      .sort((a, b) => b.ts - a.ts);
    const stale = books.slice(50);
    if (!stale.length) return;
    const keys = await idb.keys('thumbs');
    for (const it of stale) await forgetRecent(it, keys);
  } catch { }
}

// drop one book and everything stored for it
export async function forgetRecent(it, thumbKeys) {
  try {
    await idb.del(it.k || it.name);
    // records from before fileKey have no fk; rebuild it from the handle
    // so their dim:/t: keys do not orphan
    let fk = it.fk;
    if (!fk && it.handle && it.handle.getFile) {
      try {
        const f = await it.handle.getFile();
        fk = `${it.name}:${f.size}:${f.lastModified}`;
      } catch { }
    }
    const key = fk || it.name;
    await idb.del('dim:' + key);
    await idb.del('crop:' + key);
    const keys = thumbKeys || await idb.keys('thumbs');
    const pfx = 't:' + key + ':';
    for (const k of keys) if (typeof k === 'string' && k.startsWith(pfx)) await idb.del(k, 'thumbs');
    if (fk) try {
      for (const k of ['pos', 'rot', 'dir', 'bmk', 'layout', 'fit', 'off', 'crop', 'zoom', 'wtn'])
        localStorage.removeItem('mreader.' + k + '.' + fk);
    } catch { }
  } catch { }
}

// comicTitle wins; otherwise the filename gets cleaned up for display
const dispName = it => it.title || niceTitle(it.name);

function recLabel(it) {
  const pct = it.total ? ` · ${Math.round((it.pos + 1) / it.total * 100)}%` : '';
  return dispName(it) + pct;
}

// open a stored book record: grant flow for handle records, file re-pick
// for nohandle ones
export async function openRecentItem(it) {
  try {
    if (!it.handle) return actions.repickRecent(it);
    if (it.handle.requestPermission &&
        await it.handle.requestPermission({ mode: 'read' }) !== 'granted')
      return toast('Permission to the file was not granted');
    actions.openFile(await it.handle.getFile(), it.handle);
  } catch (e) { toast(e.message); }
}

// cover card for the continue-reading strip: thumb if the book was
// opened, a spine-marked title placeholder otherwise
export function bookCard(it) {
  const card = document.createElement('button');
  card.className = 'libcard';
  card.title = it.name;
  if (it.thumb) {
    const img = document.createElement('img');
    img.alt = '';
    const u = URL.createObjectURL(it.thumb);
    img.src = u;
    img.onload = img.onerror = () => URL.revokeObjectURL(u);
    card.appendChild(img);
  } else {
    const ph = document.createElement('div');
    ph.className = 'libph';
    ph.style.setProperty('--spineh', nameHue(dispName(it)) + 'deg');
    const s = document.createElement('span');
    s.textContent = dispName(it);
    ph.appendChild(s);
    card.appendChild(ph);
  }
  const t = document.createElement('div');
  t.className = 't';
  t.textContent = dispName(it);
  const bar = document.createElement('div');
  bar.className = 'pbar';
  const fill = document.createElement('i');
  fill.style.width = (it.total ? Math.round((it.pos + 1) / it.total * 100) : 0) + '%';
  bar.appendChild(fill);
  card.append(t, bar);
  card.onclick = () => openRecentItem(it);
  return card;
}

export async function renderRecents() {
  const pr = $('panelrecents');
  pr.replaceChildren();
  let items = [];
  try { items = await idb.all(); } catch { return; }
  items = items.filter(it => isBookRec(it) && !it.scanned && !it.hidden)
    .sort((a, b) => b.ts - a.ts).slice(0, 8);
  const lib = $('recents').querySelector('.lib');
  lib.replaceChildren();
  $('recents').classList.toggle('on', items.length > 0);
  $('welcome').classList.toggle('haslib', items.length > 0);
  if (!items.length) {
    pr.innerHTML = '<div class="hint">Files you open will show up here.</div>';
    return;
  }
  for (const it of items) {
    const open = () => openRecentItem(it);
    const pb = document.createElement('button');
    if (it.thumb) {
      const im = document.createElement('img');
      im.className = 'rthumb';
      im.alt = '';
      const u = URL.createObjectURL(it.thumb);
      im.src = u;
      im.onload = im.onerror = () => URL.revokeObjectURL(u);
      pb.appendChild(im);
    }
    const rn = document.createElement('span');
    rn.className = 'rn';
    rn.textContent = recLabel(it);
    pb.appendChild(rn);
    pb.title = it.title || it.name;
    pb.onclick = open;
    const row = document.createElement('div');
    row.className = 'lrow';
    row.appendChild(pb);
    // the open book would write itself straight back on the next page turn
    if ((it.fk || it.k) !== fileKey) {
      const x = document.createElement('button');
      x.className = 'bmx icon';
      x.setAttribute('aria-label', `Remove ${dispName(it)} from recent files`);
      x.title = 'Remove from recent files';
      x.innerHTML = X_ICON;
      x.onclick = async () => { await forgetRecent(it); renderRecents(); };
      row.appendChild(x);
    }
    pr.appendChild(row);

    const cell = document.createElement('div');
    cell.className = 'libcell';
    cell.appendChild(bookCard(it));
    const hb = document.createElement('button');
    hb.className = 'bmx icon';
    hb.setAttribute('aria-label', `Hide ${dispName(it)} from continue reading`);
    hb.title = 'Hide from continue reading';
    hb.innerHTML = EYE_OFF_ICON;
    hb.onclick = async () => { await idb.put(it.k, { ...it, hidden: true }); renderRecents(); };
    cell.appendChild(hb);
    lib.appendChild(cell);
  }
}


// touch has no hover: a long press on a card reveals its actions, tapping
// outside puts them away again. delegated so cells rendered later are covered
let lpT = 0, lpCell = null, lpX = 0, lpY = 0, lpShown = false, lpSwallow = null;
const lpStop = () => { clearTimeout(lpT); lpCell = null; lpShown = false; };
document.addEventListener('pointerdown', e => {
  lpSwallow = null;
  if (e.pointerType !== 'touch') return;
  lpStop();
  const cell = e.target.closest && e.target.closest('.libcell');
  if (!cell) {
    for (const c of document.querySelectorAll('.libcell.bmxshow')) c.classList.remove('bmxshow');
    return;
  }
  lpCell = cell; lpX = e.clientX; lpY = e.clientY;
  lpT = setTimeout(() => { if (lpCell) { lpCell.classList.add('bmxshow'); lpShown = true; } }, 400);
}, { passive: true });
document.addEventListener('pointermove', e => {
  if (lpCell && Math.hypot(e.clientX - lpX, e.clientY - lpY) > 10) lpStop();
}, { passive: true });
// lifting the finger after a reveal fires a click on the card, which would
// open the book right under the actions. swallow that one click
document.addEventListener('pointerup', () => {
  if (lpCell && lpShown) lpSwallow = lpCell;
  lpStop();
});
document.addEventListener('pointercancel', lpStop);
document.addEventListener('click', e => {
  const sw = lpSwallow; lpSwallow = null;
  if (sw && sw.contains(e.target)) { e.preventDefault(); e.stopPropagation(); }
}, true);

// silent reopen of the newest recent at boot: only fires when the browser
// still has a live grant for the handle, otherwise it is a no-op
export async function reopenLast() {
  if (!('showOpenFilePicker' in window)) return;
  let items = [];
  try { items = await idb.all(); } catch { return; }
  const it = items.filter(it => it && !it.scanned && !it.hidden && it.handle && it.handle.kind === 'file')
    .sort((a, b) => b.ts - a.ts)[0];
  if (!it) return;
  try {
    if (await it.handle.queryPermission({ mode: 'read' }) !== 'granted') return;
    actions.openFile(await it.handle.getFile(), it.handle);
  } catch { }
}
