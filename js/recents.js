// recents.js - recent books list; handles and presets live elsewhere
import { actions } from './actions.js';
import { dropPerFileKeys, fileKey, writeRecent } from './book.js';
import { idb } from './idb.js';
import { openSequence } from './state.js';
import { $, PIN_ICON, X_ICON, nameHue, niceTitle, sameFileContent, sameFileVersion, toast } from './util.js';

export async function rememberRecent() {
  try { await writeRecent(); renderRecents(); } catch { }
}

// books are records with a file handle, or nohandle records from browsers
// with no File System Access API (a re-pick matches them by fileKey)
export const isBookRec = item => item && typeof item.name === 'string' && item.name &&
  (item.nohandle === true || (item.handle && item.handle.kind === 'file'));

// idb.all() would also pull dim:/crop: JSON and the homebg blob; recents
// only ever need book records, so fetch keys and get the plausible ones.
// file: keys are whole-book blobs and must never be fetched here at all
const BOOK_SKIP = /^(dim:|crop:|file:|fm:)/;
export async function bookRecords() {
  const keys = await idb.keys();
  const records = [];
  await Promise.all(keys.map(async key => {
    if (typeof key !== 'string' || BOOK_SKIP.test(key) || key === 'homebg' || key === 'dirqueue') return;
    try {
      const record = await idb.get(key);
      if (isBookRec(record)) records.push(record);
    } catch { }
  }));
  return records;
}

// recents and their persisted page thumbs grow forever otherwise;
// keep the newest 50 unpinned books and drop their t: thumb keys with them.
// pinned books are the user's explicit keep-list and never age out
export async function pruneRecents() {
  try {
    const records = (await bookRecords())
      .sort((a, b) => (+b.ts || 0) - (+a.ts || 0));
    const stale = records.filter(item => !item.pinned).slice(50);
    const thumbKeys = await idb.keys('thumbs');
    for (const item of stale) await forgetRecent(item, thumbKeys);
    // cached book blobs whose record is gone (a persist write landing after
    // a forget, or a crashed cleanup) have no way back in; drop them
    const forgotten = new Set(stale);
    const liveFileKeys = new Set(records.filter(item => !forgotten.has(item)).map(item => item.fk).filter(Boolean));
    const keys = await idb.keys();
    for (const key of keys) {
      if (typeof key !== 'string' || !key.startsWith('fm:')) continue;
      let storedFileKey = key.slice(3);
      if (liveFileKeys.has(storedFileKey)) continue;
      await idb.remove('file:' + storedFileKey);
      await idb.remove('fm:' + storedFileKey);
    }
  } catch { }
}

// drop one book and everything stored for it
export async function forgetRecent(item, thumbKeys) {
  try {
    await idb.remove(item.k || item.name);
    // records from before fileKey have no fkey; rebuild it from the handle
    // so their dim:/t: keys do not orphan
    let storedFileKey = item.fk;
    if (!storedFileKey && item.handle && item.handle.getFile) {
      try {
        const file = await item.handle.getFile();
        storedFileKey = `${item.name}:${file.size}:${file.lastModified}`;
      } catch { }
    }
    const key = storedFileKey || item.name;
    await idb.remove('dim:' + key);
    await idb.remove('crop:' + key);
    await idb.remove('file:' + key);
    await idb.remove('fm:' + key);
    const keys = thumbKeys || await idb.keys('thumbs');
    const prefix = 't:' + key + ':';
    for (const thumbKey of keys) if (typeof thumbKey === 'string' && thumbKey.startsWith(prefix)) await idb.remove(thumbKey, 'thumbs');
    if (storedFileKey) dropPerFileKeys(storedFileKey);
  } catch { }
}

// comicTitle wins; otherwise the filename gets cleaned up for display
const dispName = item => typeof item.title === 'string' && item.title ? item.title : niceTitle(item.name);
const recentPercent = item => Number.isFinite(item.pos) && Number.isFinite(item.total) && item.total > 0
  ? Math.max(0, Math.min(100, Math.round((item.pos + 1) / item.total * 100))) : null;

function recLabel(item) {
  const percent = recentPercent(item);
  return (percent == null ? '' : `[${percent}%] `) + dispName(item);
}

// open a stored book record: grant flow for handle records, file re-pick
// for nohandle ones
export async function openRecentItem(item) {
  try {
    if (!item.handle) return actions.repickRecent(item);
    if (item.handle.requestPermission &&
        await item.handle.requestPermission({ mode: 'read' }) !== 'granted')
      return toast('Permission to the file was not granted');
    const file = await item.handle.getFile();
    const same = sameFileVersion(item.fk, file) || await sameFileContent(item.fk, file);
    actions.openFile(file, item.handle, {
      fk: same ? item.fk : undefined,
      supersede: same ? null : item,
    });
  } catch (error) { toast(error.message); }
}

// pinned books sort ahead of everything else and never age out in pruneRecents
const byPinThenRecency = (a, b) =>
  ((b.pinned ? 1 : 0) - (a.pinned ? 1 : 0)) || ((+b.ts || 0) - (+a.ts || 0));

async function togglePin(item) {
  try {
    await idb.put(item.k || item.name, { ...item, pinned: !item.pinned });
    renderRecents();
  } catch { }
}

function pinButton(item, where) {
  const btn = document.createElement('button');
  btn.className = 'pinb icon' + (item.pinned ? ' on' : '');
  btn.setAttribute('aria-label', `${item.pinned ? 'Unpin' : 'Pin'} ${dispName(item)}${where ? ' ' + where : ''}`);
  btn.setAttribute('aria-pressed', item.pinned ? 'true' : 'false');
  btn.title = item.pinned ? 'Unpin' : 'Pin';
  btn.innerHTML = PIN_ICON;
  btn.onclick = () => togglePin(item);
  return btn;
}

function thumbUrl(image, blob) {
  const url = URL.createObjectURL(blob);
  const timer = setTimeout(() => URL.revokeObjectURL(url), 10000);
  const done = () => { clearTimeout(timer); URL.revokeObjectURL(url); };
  image.onload = image.onerror = done;
  image.src = url;
}
// cover card for the continue-reading strip: thumb if the book was
// opened, a spine-marked title placeholder otherwise
export function bookCard(item) {
  const card = document.createElement('button');
  card.className = 'libcard';
  card.title = item.name;
  if (item.thumb instanceof Blob) {
    const image = document.createElement('img');
    image.alt = '';
    thumbUrl(image, item.thumb);
    card.appendChild(image);
  } else {
    const placeholder = document.createElement('div');
    placeholder.className = 'libph';
    placeholder.style.setProperty('--spineh', nameHue(dispName(item)) + 'deg');
    const caption = document.createElement('span');
    caption.textContent = dispName(item);
    placeholder.appendChild(caption);
    card.appendChild(placeholder);
  }
  const title = document.createElement('div');
  title.className = 't';
  title.textContent = dispName(item);
  const progressBar = document.createElement('div');
  progressBar.className = 'pbar';
  const progressFill = document.createElement('i');
  progressFill.style.width = (recentPercent(item) || 0) + '%';
  progressBar.appendChild(progressFill);
  card.append(title, progressBar);
  card.onclick = () => openRecentItem(item);
  return card;
}

let renderGeneration = 0;
export async function renderRecents() {
  const generation = ++renderGeneration;
  const panelList = $('panelrecents'), hiddenPanel = $('hiddenrecents');
  let records = [];
  try { records = await bookRecords(); } catch { return; }
  if (generation !== renderGeneration) return;
  panelList.replaceChildren();
  hiddenPanel.replaceChildren();
  const hidden = records.filter(item => item.hidden)
    .sort((a, b) => (+b.ts || 0) - (+a.ts || 0)).slice(0, 20);
  if (hidden.length) {
    const hint = document.createElement('div');
    hint.className = 'hint';
    hint.textContent = 'Hidden files';
    hiddenPanel.appendChild(hint);
    for (const item of hidden) {
      const rowEl = document.createElement('div');
      rowEl.className = 'lrow';
      const btn = document.createElement('button');
      btn.textContent = `Unhide ${dispName(item)}`;
      btn.title = item.name;
      btn.onclick = async () => {
        try { await idb.put(item.k || item.name, { ...item, hidden: false }); renderRecents(); } catch { }
      };
      rowEl.appendChild(btn);
      hiddenPanel.appendChild(rowEl);
    }
  }
  const items = records.filter(item => !item.hidden)
    .sort(byPinThenRecency).slice(0, 50);
  const libraryEl = $('recents').querySelector('.lib');
  libraryEl.replaceChildren();
  $('recents').classList.toggle('on', items.length > 0);
  $('welcome').classList.toggle('haslib', items.length > 0);
  if (!items.length) {
    panelList.innerHTML = '<div class="hint">Files you open will show up here</div>';
    return;
  }
  for (const item of items) {
    const openItem = () => openRecentItem(item);
    const openBtn = document.createElement('button');
    if (item.thumb instanceof Blob) {
      const image = document.createElement('img');
      image.className = 'rthumb';
      image.alt = '';
      thumbUrl(image, item.thumb);
      openBtn.appendChild(image);
    }
    const nameEl = document.createElement('span');
    nameEl.className = 'rn';
    nameEl.textContent = recLabel(item);
    openBtn.appendChild(nameEl);
    openBtn.title = item.title || item.name;
    openBtn.onclick = openItem;
    const rowEl = document.createElement('div');
    rowEl.className = 'lrow';
    rowEl.append(openBtn, pinButton(item, 'in recent files'));
    // the open book would write itself straight back on the next page turn
    if ((item.fk || item.k) !== fileKey) {
      const remove = document.createElement('button');
      remove.className = 'bmx icon';
      remove.setAttribute('aria-label', `Remove ${dispName(item)} from recent files`);
      remove.title = 'Remove from recent files';
      remove.innerHTML = X_ICON;
      remove.onclick = async () => { await forgetRecent(item); renderRecents(); };
      rowEl.appendChild(remove);
    }
    panelList.appendChild(rowEl);

    const cell = document.createElement('div');
    cell.className = 'libcell';
    cell.appendChild(bookCard(item));
    const cardPin = pinButton(item, 'in continue reading');
    cardPin.classList.add('cardpin');
    cell.appendChild(cardPin);
    const hide = document.createElement('button');
    hide.className = 'bmx icon';
    hide.setAttribute('aria-label', `Hide ${dispName(item)} from continue reading`);
    hide.title = 'Hide from continue reading';
    hide.innerHTML = X_ICON;
    hide.onclick = async () => {
      try {
        await idb.put(item.k || item.name, { ...item, hidden: true });
        renderRecents();
        toast(`Hidden ${dispName(item)}`, 6000, {
          label: 'Undo',
          run: async () => {
            try { await idb.put(item.k || item.name, { ...item, hidden: false }); renderRecents(); } catch { }
          },
        });
      } catch { }
    };
    cell.appendChild(hide);
    libraryEl.appendChild(cell);
  }
}


// touch has no hover: a long press on a card reveals its actions, tapping
// outside puts them away again. delegated so cells rendered later are covered
let longPressTimer = 0, longPressCell = null, longPressStartX = 0, longPressStartY = 0, longPressShown = false, longPressSwallow = null;
const longPressCancel = () => { clearTimeout(longPressTimer); longPressCell = null; longPressShown = false; };
document.addEventListener('pointerdown', event => {
  longPressSwallow = null;
  if (event.pointerType !== 'touch') return;
  longPressCancel();
  const cell = event.target.closest && event.target.closest('.libcell');
  if (!cell) {
    for (const shown of document.querySelectorAll('.libcell.bmxshow')) shown.classList.remove('bmxshow');
    return;
  }
  longPressCell = cell; longPressStartX = event.clientX; longPressStartY = event.clientY;
  longPressTimer = setTimeout(() => { if (longPressCell) { longPressCell.classList.add('bmxshow'); longPressShown = true; } }, 400);
}, { passive: true });
document.addEventListener('pointermove', event => {
  if (longPressCell && Math.hypot(event.clientX - longPressStartX, event.clientY - longPressStartY) > 10) longPressCancel();
}, { passive: true });
// lifting the finger after a reveal fires a click on the card, which would
// open the book right under the actions. swallow that one click
document.addEventListener('pointerup', () => {
  if (longPressCell && longPressShown) longPressSwallow = longPressCell;
  longPressCancel();
});
document.addEventListener('pointercancel', longPressCancel);
document.addEventListener('click', event => {
  const swallowed = longPressSwallow; longPressSwallow = null;
  if (swallowed && swallowed.contains(event.target)) { event.preventDefault(); event.stopPropagation(); }
}, true);

// silent reopen of the newest recent at boot. with a handle it only fires
// when the browser still has a live grant; without one it needs the book
// bytes in idb, which never touch the user's disk again
export async function reopenLast() {
  const openId = openSequence;
  let records = [];
  try { records = await bookRecords(); } catch { return; }
  const visible = records.filter(item => !item.hidden)
    .sort((a, b) => (+b.ts || 0) - (+a.ts || 0));
  if ('showOpenFilePicker' in window) {
    const item = visible.filter(item => item.handle && item.handle.kind === 'file')[0];
    if (!item) return;
    try {
      if (await item.handle.queryPermission({ mode: 'read' }) !== 'granted') return;
      const file = await item.handle.getFile();
      const same = sameFileVersion(item.fk, file) || await sameFileContent(item.fk, file);
      if (openSequence !== openId) return;
      actions.openFile(file, item.handle, {
        fk: same ? item.fk : undefined,
        supersede: same ? null : item,
      });
    } catch { }
    return;
  }
  // same rule as the handle path: only the newest recent is eligible,
  // falling through to older books would reopen something long finished
  const item = visible[0];
  if (!item || !item.fk) return;
  const blob = await actions.cachedIdbFile(item.fk);
  if (!blob || openSequence !== openId) return;
  const file = blob instanceof File && blob.name ? blob
    : new File([blob], item.name || 'book.cbz', { type: blob.type });
  actions.openFile(file, null, { fk: item.fk });
}
