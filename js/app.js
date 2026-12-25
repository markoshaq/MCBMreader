// app.js - boot
import { pages, writeRecent } from './book.js';
import { ask } from './dialog.js';
import { openFile, openQueue, pickFolder, restoreQueue } from './files.js';
import { applyFlowCol, applyFlowSb } from './flow.js';
import { applyHomeBg, loadHomeImg } from './homebg.js';
import { getPresets, syncPresetBtn } from './presets.js';
import { pruneRecents, renderRecents, reopenLast } from './recents.js';
import { S, applyBg, applyContrast, applyDim, applyProg, applySat, saveSettings } from './settings.js';
import { V, openSeq } from './state.js';
import { rotateBy, setFit, setLayout, syncFxLabels, syncPanel, wake } from './ui.js';
import { fileContentHash, slider, toast } from './util.js';
import { gotoPage, next, prev, show, toggleBookmark } from './view.js';
import { loupeHiResWidths } from './zoom.js';


// ---------- boot ----------

if (!window.DecompressionStream)
  toast('This browser is too old (need Chrome 111+, Firefox 113+, or Safari 16.4+)');
applyBg();
applyDim();
applyContrast();
applySat();
applyFlowCol();
applyFlowSb();
applyProg();
applyHomeBg();
loadHomeImg();
syncPanel();
syncFxLabels();
slider.disabled = true;
const qs = new URLSearchParams(location.search);
const srcParam = qs.get('src'), sharedParam = qs.has('shared');
// ?page= is 1-based like the page label
const startPage = (() => { const n = parseInt(qs.get('page') || qs.get('p'), 10); return n > 0 ? n - 1 : null; })();
renderRecents();
if (S.preset && !getPresets()[S.preset]) { S.preset = ''; saveSettings(); }
syncPresetBtn();
pruneRecents();
restoreQueue();
if (!srcParam && !sharedParam) reopenLast();   // a ?src= link or a share wins over the recent file
wake();

// pwa: offline cache + os file-open integration
if ('serviceWorker' in navigator)
  navigator.serviceWorker.register('sw.js').catch(() => {});
if ('launchQueue' in window)
  launchQueue.setConsumer(async p => {
    const hs = [...(p.files || [])];
    if (!hs.length) return;
    if (hs.length > 1) return openQueue(hs);
    openFile(await hs[0].getFile(), hs[0]);
  });

// ?src=url opens a remote archive directly (needs CORS on the host)
const confirmBig = async size => size <= 1.5e9 ||
  await ask({
    title: 'Large remote file',
    hint: `~${(size / 1e9).toFixed(1)} GB, loading may exhaust memory`,
    ok: 'Load',
  }) != null;
async function remoteHash(text) {
  try {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
  } catch {
    let h = 2166136261;
    for (const ch of text) {
      h ^= ch.codePointAt(0);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16);
  }
}
if (srcParam) {
  const seq = openSeq;
  fetch(srcParam)
    .then(async r => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      // content-length warns before the body is buffered; chunked
      // responses fall back to checking the blob size after
      const len = +r.headers.get('content-length') || 0;
      if (len && !(await confirmBig(len))) return null;
      const b = await r.blob();
      if (b.size !== len && !(await confirmBig(b.size))) return null;
      // the URL, not File.lastModified, identifies a remote book. Hash it:
      // signed URLs can carry tokens that should not persist in plain text
      const u = new URL(srcParam, location.href);
      const uh = await remoteHash(`${u.origin}${u.pathname}${u.search}`);
      const ch = await fileContentHash(b);
      return { b, fk: `remote:${uh}:${b.size}:${ch}` };
    })
    .then(async x => {
      if (!x) return toast('Remote file not loaded');
      if (openSeq !== seq) return;
      const { b, fk } = x;
      let name = 'remote.cbz';
      try { name = decodeURIComponent(new URL(srcParam, location.href).pathname.split('/').pop()) || name; } catch { }
      openFile(new File([b], name), null, { start: startPage, fk });
    })
    .catch(e => toast(`Could not load remote file: ${e.message}`));
}

// share target: the service worker parks the shared file in a cache and redirects here
if (sharedParam) {
  history.replaceState(null, '', location.pathname);
  const seq = openSeq;
  (async () => {
    const c = await caches.open('mreader-share');
    const url = new URL('shared-file', location.href).href;
    const r = await c.match(url);
    if (!r) return toast('The shared file was not received');
    await c.delete(url);
    let name = 'shared.cbz';
    try { name = decodeURIComponent(r.headers.get('x-name') || '') || name; } catch { }
    const b = await r.blob();
    const hash = await fileContentHash(b);
    if (openSeq !== seq) return;
    openFile(new File([b], name), null, { fk: `shared:${name}:${b.size}:${hash}` });
  })().catch(e => toast(`Could not open the shared file: ${e.message}`));
}

// tiny hook for automated testing
window.__reader = {
  openBlob: (b, name) => openFile(new File([b], name || 'debug.cbz')),
  S, V,
  get pages() { return pages; },
  show, next, prev, setLayout, setFit, rotateBy,
  toggleBookmark, gotoPage, pickFolder, writeRecent, loupeHiResWidths,
};
