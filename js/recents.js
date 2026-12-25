// recents.js - recent books list; handles and presets live elsewhere
import { actions } from './actions.js';
import { dropPerFileKeys, fileKey, writeRecent } from './book.js';
import { idb } from './idb.js';
import { openSeq } from './state.js';
import { $, PIN_ICON, X_ICON, nameHue, niceTitle, sameFileContent, sameFileVersion, toast } from './util.js';

export async function rememberRecent() {
  try { await writeRecent(); renderRecents(); } catch { }
}

// books are records with a file handle, or nohandle records from browsers
// with no File System Access API (a re-pick matches them by fileKey)
export const isBookRec = it => it && typeof it.name === 'string' && it.name &&
  (it.nohandle === true || (it.handle && it.handle.kind === 'file'));

// idb.all() would also pull dim:/crop: JSON and the homebg blob; recents
// only ever need book records, so fetch keys and get the plausible ones.
// file: keys are whole-book blobs and must never be fetched here at all
const BOOK_SKIP = /^(dim:|crop:|file:|fm:)/;
export async function bookRecs() {
  const ks = await idb.keys();
  const out = [];
  await Promise.all(ks.map(async k => {
    if (typeof k !== 'string' || BOOK_SKIP.test(k) || k === 'homebg' || k === 'dirqueue') return;
    try {
      const v = await idb.get(k);
      if (isBookRec(v)) out.push(v);
    } catch { }
  }));
  return out;
}

// recents and their persisted page thumbs grow forever otherwise;
// keep the newest 50 unpinned books and drop their t: thumb keys with them.
// pinned books are the user's explicit keep-list and never age out
export async function pruneRecents() {
  try {
    const books = (await bookRecs())
      .sort((a, b) => (+b.ts || 0) - (+a.ts || 0));
    const stale = books.filter(it => !it.pinned).slice(50);
    const keys = await idb.keys('thumbs');
    for (const it of stale) await forgetRecent(it, keys);
    // cached book blobs whose record is gone (a persist write landing after
    // a forget, or a crashed cleanup) have no way back in; drop them
    const dead = new Set(stale);
    const live = new Set(books.filter(it => !dead.has(it)).map(it => it.fk).filter(Boolean));
    const ks = await idb.keys();
    for (const k of ks) {
      if (typeof k !== 'string' || !k.startsWith('fm:')) continue;
      const fk = k.slice(3);
      if (live.has(fk)) continue;
      await idb.del('file:' + fk);
      await idb.del('fm:' + fk);
    }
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
    await idb.del('file:' + key);
    await idb.del('fm:' + key);
    const keys = thumbKeys || await idb.keys('thumbs');
    const pfx = 't:' + key + ':';
    for (const k of keys) if (typeof k === 'string' && k.startsWith(pfx)) await idb.del(k, 'thumbs');
    if (fk) dropPerFileKeys(fk);
  } catch { }
}

// comicTitle wins; otherwise the filename gets cleaned up for display
const dispName = it => typeof it.title === 'string' && it.title ? it.title : niceTitle(it.name);
const recPct = it => Number.isFinite(it.pos) && Number.isFinite(it.total) && it.total > 0
  ? Math.max(0, Math.min(100, Math.round((it.pos + 1) / it.total * 100))) : null;

function recLabel(it) {
  const pct = recPct(it);
  return (pct == null ? '' : `[${pct}%] `) + dispName(it);
}

// open a stored book record: grant flow for handle records, file re-pick
// for nohandle ones
export async function openRecentItem(it) {
  try {
    if (!it.handle) return actions.repickRecent(it);
    if (it.handle.requestPermission &&
        await it.handle.requestPermission({ mode: 'read' }) !== 'granted')
      return toast('Permission to the file was not granted');
    const f = await it.handle.getFile();
    const same = sameFileVersion(it.fk, f) || await sameFileContent(it.fk, f);
    actions.openFile(f, it.handle, {
      fk: same ? it.fk : undefined,
      supersede: same ? null : it,
    });
  } catch (e) { toast(e.message); }
}

// pinned books sort ahead of everything else and never age out in pruneRecents
const byPinThenRecency = (a, b) =>
  ((b.pinned ? 1 : 0) - (a.pinned ? 1 : 0)) || ((+b.ts || 0) - (+a.ts || 0));

async function togglePin(it) {
  try {
    await idb.put(it.k || it.name, { ...it, pinned: !it.pinned });
    renderRecents();
  } catch { }
}

function pinButton(it, what) {
  const b = document.createElement('button');
  b.className = 'pinb icon' + (it.pinned ? ' on' : '');
  b.setAttribute('aria-label', `${it.pinned ? 'Unpin' : 'Pin'} ${dispName(it)}${what ? ' ' + what : ''}`);
  b.setAttribute('aria-pressed', it.pinned ? 'true' : 'false');
  b.title = it.pinned ? 'Unpin' : 'Pin';
  b.innerHTML = PIN_ICON;
  b.onclick = () => togglePin(it);
  return b;
}

function thumbUrl(img, blob) {
  const u = URL.createObjectURL(blob);
  const timer = setTimeout(() => URL.revokeObjectURL(u), 10000);
  const done = () => { clearTimeout(timer); URL.revokeObjectURL(u); };
  img.onload = img.onerror = done;
  img.src = u;
}
// cover card for the continue-reading strip: thumb if the book was
// opened, a spine-marked title placeholder otherwise
export function bookCard(it) {
  const card = document.createElement('button');
  card.className = 'libcard';
  card.title = it.name;
  if (it.thumb instanceof Blob) {
    const img = document.createElement('img');
    img.alt = '';
    thumbUrl(img, it.thumb);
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
  fill.style.width = (recPct(it) || 0) + '%';
  bar.appendChild(fill);
  card.append(t, bar);
  card.onclick = () => openRecentItem(it);
  return card;
}

let renderGen = 0;
export async function renderRecents() {
  const gen = ++renderGen;
  const pr = $('panelrecents'), hr = $('hiddenrecents');
  let all = [];
  try { all = await bookRecs(); } catch { return; }
  if (gen !== renderGen) return;
  pr.replaceChildren();
  hr.replaceChildren();
  const hidden = all.filter(it => it.hidden)
    .sort((a, b) => (+b.ts || 0) - (+a.ts || 0)).slice(0, 20);
  if (hidden.length) {
    const h = document.createElement('div');
    h.className = 'hint';
    h.textContent = 'Hidden files';
    hr.appendChild(h);
    for (const it of hidden) {
      const row = document.createElement('div');
      row.className = 'lrow';
      const b = document.createElement('button');
      b.textContent = `Unhide ${dispName(it)}`;
      b.title = it.name;
      b.onclick = async () => {
        try { await idb.put(it.k || it.name, { ...it, hidden: false }); renderRecents(); } catch { }
      };
      row.appendChild(b);
      hr.appendChild(row);
    }
  }
  const items = all.filter(it => !it.hidden)
    .sort(byPinThenRecency).slice(0, 50);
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
    if (it.thumb instanceof Blob) {
      const im = document.createElement('img');
      im.className = 'rthumb';
      im.alt = '';
      thumbUrl(im, it.thumb);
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
    row.append(pb, pinButton(it, 'in recent files'));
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
    const pn = pinButton(it, 'in continue reading');
    pn.classList.add('cardpin');
    cell.appendChild(pn);
    const hb = document.createElement('button');
    hb.className = 'bmx icon';
    hb.setAttribute('aria-label', `Hide ${dispName(it)} from continue reading`);
    hb.title = 'Hide from continue reading';
    hb.innerHTML = X_ICON;
    hb.onclick = async () => {
      try {
        await idb.put(it.k || it.name, { ...it, hidden: true });
        renderRecents();
        toast(`Hidden ${dispName(it)}`, 6000, {
          label: 'Undo',
          fn: async () => {
            try { await idb.put(it.k || it.name, { ...it, hidden: false }); renderRecents(); } catch { }
          },
        });
      } catch { }
    };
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

// silent reopen of the newest recent at boot. with a handle it only fires
// when the browser still has a live grant; without one it needs the book
// bytes in idb, which never touch the user's disk again
export async function reopenLast() {
  const seq = openSeq;
  let items = [];
  try { items = await bookRecs(); } catch { return; }
  const visible = items.filter(it => !it.hidden)
    .sort((a, b) => (+b.ts || 0) - (+a.ts || 0));
  if ('showOpenFilePicker' in window) {
    const it = visible.filter(it => it.handle && it.handle.kind === 'file')[0];
    if (!it) return;
    try {
      if (await it.handle.queryPermission({ mode: 'read' }) !== 'granted') return;
      const f = await it.handle.getFile();
      const same = sameFileVersion(it.fk, f) || await sameFileContent(it.fk, f);
      if (openSeq !== seq) return;
      actions.openFile(f, it.handle, {
        fk: same ? it.fk : undefined,
        supersede: same ? null : it,
      });
    } catch { }
    return;
  }
  // same rule as the handle path: only the newest recent is eligible,
  // falling through to older books would reopen something long finished
  const it = visible[0];
  if (!it || !it.fk) return;
  const b = await actions.cachedIdbFile(it.fk);
  if (!b || openSeq !== seq) return;
  const f = b instanceof File && b.name ? b
    : new File([b], it.name || 'book.cbz', { type: b.type });
  actions.openFile(f, null, { fk: it.fk });
}
