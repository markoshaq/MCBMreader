// recents.js - recent books list; handles and presets live elsewhere
import { actions } from './actions.js';
import { recentHandle, writeRecent } from './book.js';
import { idb } from './idb.js';
import { $, toast } from './util.js';

export async function rememberRecent() {
  if (!recentHandle) return;
  try { await writeRecent(); renderRecents(); } catch { }
}

// recents and their persisted page thumbs grow forever otherwise;
// keep the newest 50 books and drop their t: thumb keys with them
export async function pruneRecents() {
  try {
    const books = (await idb.all()).filter(it => it && it.handle && it.handle.kind === 'file')
      .sort((a, b) => b.ts - a.ts);
    const stale = books.slice(50);
    if (!stale.length) return;
    const keys = await idb.keys();
    for (const it of stale) {
      await idb.del(it.k || it.name);
      const pfx = 't:' + (it.fk || it.name) + ':';
      for (const k of keys) if (k.startsWith(pfx)) await idb.del(k);
      if (it.fk) try {
        for (const k of ['pos', 'rot', 'dir', 'bmk'])
          localStorage.removeItem('mreader.' + k + '.' + it.fk);
      } catch { }
    }
  } catch { }
}

function recLabel(it) {
  const pct = it.total ? ` · ${Math.round((it.pos + 1) / it.total * 100)}%` : '';
  return (it.title || it.name) + pct;
}

export async function renderRecents() {
  const pr = $('panelrecents');
  pr.replaceChildren();
  if (!('showOpenFilePicker' in window)) {
    pr.innerHTML = '<div class="hint">Needs the File System Access API: ' +
      'Chrome/Edge, or Brave with brave://flags/#file-system-access-api enabled</div>';
    return;
  }
  let items = [];
  try { items = await idb.all(); } catch { return; }
  // the dirqueue record lives in the same store but is not a book
  items = items.filter(it => it && it.handle && it.handle.kind === 'file')
    .sort((a, b) => b.ts - a.ts).slice(0, 8);
  const lib = $('recents').querySelector('.lib');
  lib.replaceChildren();
  $('recents').classList.toggle('on', items.length > 0);
  if (!items.length) {
    pr.innerHTML = '<div class="hint">Files you open will show up here.</div>';
    return;
  }
  for (const it of items) {
    const open = async () => {
      try {
        if (it.handle.requestPermission &&
            await it.handle.requestPermission({ mode: 'read' }) !== 'granted')
          return toast('Permission to the file was not granted');
        actions.openFile(await it.handle.getFile(), it.handle);
      } catch (e) { toast(e.message); }
    };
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
    pr.appendChild(pb);

    const card = document.createElement('button');
    card.className = 'libcard';
    card.onclick = open;
    const img = document.createElement('img');
    img.alt = '';
    if (it.thumb) {
      const u = URL.createObjectURL(it.thumb);
      img.src = u;
      img.onload = img.onerror = () => URL.revokeObjectURL(u);
    }
    const t = document.createElement('div');
    t.className = 't';
    t.textContent = it.title || it.name;
    const bar = document.createElement('div');
    bar.className = 'pbar';
    const fill = document.createElement('i');
    fill.style.width = (it.total ? Math.round((it.pos + 1) / it.total * 100) : 0) + '%';
    bar.appendChild(fill);
    card.append(img, t, bar);
    lib.appendChild(card);
  }
}

// silent reopen of the newest recent at boot: only fires when the browser
// still has a live grant for the handle, otherwise it is a no-op
export async function reopenLast() {
  if (!('showOpenFilePicker' in window)) return;
  let items = [];
  try { items = await idb.all(); } catch { return; }
  const it = items.filter(it => it && it.handle && it.handle.kind === 'file')
    .sort((a, b) => b.ts - a.ts)[0];
  if (!it) return;
  try {
    if (await it.handle.queryPermission({ mode: 'read' }) !== 'granted') return;
    actions.openFile(await it.handle.getFile(), it.handle);
  } catch { }
}
