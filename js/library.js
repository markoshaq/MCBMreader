// library.js - home-screen bookshelf plus folder scanning
import { actions } from './actions.js';
import { ARCHIVE_EXT, openArchive } from './archive.js';
import { fileKey } from './book.js';
import { idb } from './idb.js';
import { bookCard, forgetRecent, isBookRec, renderRecents } from './recents.js';
import { $, EYE_ICON, EYE_OFF_ICON, X_ICON, ls, natcmp, niceTitle, seriesName, toast } from './util.js';

const homeLib = $('homelib'), homeGrid = homeLib.querySelector('.libgrid'),
  homeH2 = homeLib.querySelector('h2'), sortSeg = $('libsortseg'),
  grpSeg = $('libgrpseg'), filterBar = $('libfilters');
const cardByKey = new Map();

// page 1 still unread, page 2+ reading, last page finished
const libStatus = it =>
  !it.pos ? 'unread'
    : (it.total && it.pos >= it.total - 1) ? 'finished' : 'reading';
const FILTERS = [['all', 'All'], ['reading', 'Reading'], ['unread', 'Unread'], ['finished', 'Finished']];
const SORTS = {
  title: (a, b) => natcmp(a.title || niceTitle(a.name), b.title || niceTitle(b.name)),
  recent: (a, b) => (b.ts || 0) - (a.ts || 0) || natcmp(a.title || a.name, b.title || b.name),
};

sortSeg.onclick = e => {
  const b = e.target.closest('button[data-s]');
  if (b) { ls.set('mreader.libsort', b.dataset.s); renderShelf(); }
};
grpSeg.onclick = e => {
  const b = e.target.closest('button[data-g]');
  if (b) { ls.set('mreader.libgrp', ls.get('mreader.libgrp', '') === b.dataset.g ? '' : b.dataset.g); renderShelf(); }
};
filterBar.onclick = e => {
  const b = e.target.closest('button[data-f]');
  if (b) { ls.set('mreader.libfilter', b.dataset.f); renderShelf(); }
};

// every known book goes on the shelf in title order; the continue-reading
// strip above it is the recency view, so the grid stays alphabetical
export async function renderShelf() {
  let items = [];
  try { items = await idb.all(); } catch { }
  items = items.filter(isBookRec);
  $('welcome').classList.toggle('haslib', items.length > 0);
  homeGrid.replaceChildren();
  cardByKey.clear();
  if (!items.length) return;

  const sort = ls.get('mreader.libsort', 'title'), grp = ls.get('mreader.libgrp', '');
  for (const b of sortSeg.children) b.classList.toggle('on', b.dataset.s === sort);
  for (const b of grpSeg.children) {
    b.classList.toggle('on', grp === b.dataset.g);
    b.setAttribute('aria-pressed', String(grp === b.dataset.g));
  }

  const stored = ls.get('mreader.libfilter', 'all');
  const want = FILTERS.some(([f]) => f === stored) ? stored : 'all';
  const counts = { all: items.length, reading: 0, unread: 0, finished: 0 };
  for (const it of items) { if (!it.hidden) counts[libStatus(it)]++; }
  filterBar.replaceChildren(...FILTERS.map(([f, label]) => {
    const b = document.createElement('button');
    b.dataset.f = f;
    b.textContent = counts[f] ? `${label} ${counts[f]}` : label;
    b.classList.toggle('on', f === want);
    return b;
  }));
  const shown = want === 'all' ? items : items.filter(it => !it.hidden && libStatus(it) === want);
  shown.sort(SORTS[sort] || SORTS.title);

  homeH2.textContent = `Library (${shown.length}${shown.length === items.length ? '' : ` of ${items.length}`})`;
  if (!shown.length) {
    const hint = document.createElement('div');
    hint.className = 'hint';
    hint.textContent = 'No books in this view.';
    homeGrid.appendChild(hint);
    return;
  }
  if (grp === 'series') {
    const groups = new Map();
    for (const it of shown) {
      const s = seriesName(it.title || it.name);
      // case and punctuation must not split a series: "JoJo's" and
      // "jojos_bizarre_adventure" are the same shelf group
      const k = s.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (!groups.has(k)) groups.set(k, { name: s, books: [] });
      groups.get(k).books.push(it);
    }
    // groups take the shelf's sort; inside a group volumes stay in
    // natural order, since that is how the series is read
    const ordered = [...groups.values()];
    if (sort === 'title') ordered.sort((a, b) => natcmp(a.name, b.name));
    else ordered.sort((a, b) => SORTS[sort](a.books[0], b.books[0]));
    for (const { name, books } of ordered) {
      const h = document.createElement('h3');
      h.className = 'libgroup';
      h.textContent = name;
      homeGrid.appendChild(h);
      books.sort((a, b) => natcmp(a.title || niceTitle(a.name), b.title || niceTitle(b.name)));
      for (const it of books) homeGrid.appendChild(shelfCell(it));
    }
  } else {
    for (const it of shown) homeGrid.appendChild(shelfCell(it));
  }
  // a fresh session may hold scanned books that never got a cover
  if (!coversTried && items.some(it => it.handle && !it.thumb)) loadCovers();
}

function shelfCell(it) {
  const cell = document.createElement('div');
  cell.className = 'libcell';
  if (it.hidden) cell.classList.add('ishidden');
  const card = bookCard(it);
  cardByKey.set(it.k, card);
  cell.appendChild(card);
  if (it.hidden) {
    const badge = document.createElement('span');
    badge.className = 'libbadge dim';
    badge.textContent = 'Hidden';
    cell.appendChild(badge);
  } else if (it.scanned) {
    const badge = document.createElement('span');
    badge.className = 'libbadge';
    badge.textContent = 'New';
    cell.appendChild(badge);
  }
  // hide toggles membership in the continue-reading strip, which only
  // lists non-scanned books; there is nothing to hide on a scanned card
  if (!it.scanned) {
    cell.classList.add('hashide');
    const hb = document.createElement('button');
    hb.className = 'bmx icon libhide';
    const what = it.hidden ? 'Show' : 'Hide';
    hb.setAttribute('aria-label', `${what} ${it.title || niceTitle(it.name)} in continue reading`);
    hb.title = `${what} in continue reading`;
    hb.innerHTML = it.hidden ? EYE_ICON : EYE_OFF_ICON;
    hb.onclick = async () => { await idb.put(it.k, { ...it, hidden: !it.hidden }); renderRecents(); };
    cell.appendChild(hb);
  }
  // the open book would write itself straight back on the next page turn
  if ((it.fk || it.k) !== fileKey) {
    cell.classList.add('hasx');
    const x = document.createElement('button');
    x.className = 'bmx icon';
    x.setAttribute('aria-label', `Remove ${it.title || niceTitle(it.name)} from the library`);
    x.title = 'Remove from library';
    x.innerHTML = X_ICON;
    x.onclick = async () => { await forgetRecent(it); renderRecents(); };
    cell.appendChild(x);
  }
  return cell;
}
actions.renderShelf = renderShelf;

// decode page 1 of an archive to a cover jpeg; pdf facades expose bitmap(),
// everything else yields an image Blob
async function coverThumb(arc) {
  const bmp = arc.bitmap
    ? await arc.bitmap(0, 360)
    : await createImageBitmap(await arc.getBlob(0));
  const s = Math.min(1, 360 / bmp.width);
  const cv = document.createElement('canvas');
  cv.width = Math.max(1, Math.round(bmp.width * s));
  cv.height = Math.max(1, Math.round(bmp.height * s));
  cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
  if (bmp.close) bmp.close();
  return new Promise(r => cv.toBlob(r, 'image/jpeg', 0.82));
}

async function coverFor(file) {
  const arc = await openArchive(file);
  try { return await coverThumb(arc); }
  finally { arc.close(); }
}

// swap a placeholder cover for the real thing on a rendered card
function patchCard(fk, thumb) {
  const card = cardByKey.get(fk);
  const ph = card && card.isConnected && card.querySelector('.libph');
  if (!ph) return;
  const img = document.createElement('img');
  img.alt = '';
  const u = URL.createObjectURL(thumb);
  img.src = u;
  img.onload = img.onerror = () => URL.revokeObjectURL(u);
  ph.replaceWith(img);
}

let coversTried = false, coversInflight = false;
// fill in covers for books that have a handle but no thumb. runs once per
// session from the shelf, and always after a scan; cards update in place
export async function loadCovers() {
  if (coversInflight) return;
  coversInflight = coversTried = true;
  const badge = $('idxbadge');
  let items = [];
  try { items = await idb.all(); } catch { }
  const missing = items.filter(it => isBookRec(it) && it.handle && !it.thumb);
  let n = 0;
  try {
    for (const it of missing) {
      badge.textContent = `Loading covers ${++n}/${missing.length}`;
      badge.classList.add('on');
      try {
        const f = await it.handle.getFile();
        const thumb = await coverFor(f);
        if (!thumb) continue;
        const cur = await idb.get(it.k);
        if (cur && cur.k) await idb.put(it.k, { ...cur, thumb });
        patchCard(it.k, thumb);
      } catch { }
    }
  } finally {
    badge.classList.remove('on');
    coversInflight = false;
  }
}

// archive handles in a directory tree, name-sorted, capped so a huge
// library does not freeze the tab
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

// shelve a batch of handles or loose { name, getFile, loose } entries by
// their real fileKey, so a scanned file can never duplicate a record. an
// existing record keeps its position and cover; a rescan is a refresh
export async function shelveEntries(list, onProgress) {
  let n = 0;
  for (const h of list) {
    try {
      // getFile gives size and mtime without reading any bytes
      const f = await h.getFile();
      const fk = `${f.name}:${f.size}:${f.lastModified}`;
      const old = await idb.get(fk);
      const rec = old && old.k
        ? { ...old, name: f.name }
        : { name: f.name, fk, k: fk, ts: 0, scanned: true, added: Date.now() };
      if (h.loose) { delete rec.handle; rec.nohandle = true; }
      else { rec.handle = h; delete rec.nohandle; }
      // the File is in hand now; a loose entry has no handle to re-read
      // later, so the cover must come out of this pass
      if (!rec.thumb) {
        try { const t = await coverFor(f); if (t) rec.thumb = t; } catch { }
      }
      await idb.put(fk, rec);
      if (rec.thumb) patchCard(fk, rec.thumb);
      if (onProgress) onProgress(++n, list.length);
    } catch { }
  }
}

// walk a picked directory for archives and shelve each one by its real
// fileKey, so a scanned file can never duplicate an existing record
export async function scanFolder() {
  if (!('showDirectoryPicker' in window))
    return toast('Folder scan needs Chrome/Edge, or Brave with the file-system flag');
  let dir;
  try { dir = await showDirectoryPicker(); }
  catch (e) { if (e.name !== 'AbortError') toast(e.message); return; }
  const badge = $('idxbadge');
  try {
    badge.textContent = 'Scanning folder';
    badge.classList.add('on');
    const found = await collectArchives(dir);
    if (!found.length) return toast('No comic archives in that folder');
    await shelveEntries(found,
      (n, total) => { badge.textContent = `Scanning folder ${n}/${total}`; });
    toast(`Added ${found.length} book${found.length === 1 ? '' : 's'} to the library`);
    renderRecents();
    loadCovers();
  } catch (e) { toast(e.message); }
  finally { badge.classList.remove('on'); }
}
