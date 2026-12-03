// app.js - boot
import { pages, writeRecent } from './book.js';
import { ask } from './dialog.js';
import { openFile, pickFolder, restoreQueue } from './files.js';
import { applyFlowCol, applyFlowSb } from './flow.js';
import { getPresets, renderPresets, syncPresetBtn } from './presets.js';
import { pruneRecents, renderRecents, reopenLast } from './recents.js';
import { S, applyBg, applyContrast, applyDim, applyProg, applySat, saveSettings } from './settings.js';
import { V } from './state.js';
import { rotateBy, setFit, setLayout, syncFxLabels, syncPanel, wake } from './ui.js';
import { slider, toast } from './util.js';
import { gotoPage, next, prev, show, toggleBookmark } from './view.js';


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
syncPanel();
syncFxLabels();
slider.disabled = true;
const qs = new URLSearchParams(location.search);
const srcParam = qs.get('src'), sharedParam = qs.has('shared');
// ?page= is 1-based like the page label
const startPage = (() => { const n = parseInt(qs.get('page') || qs.get('p'), 10); return n > 0 ? n - 1 : null; })();
renderRecents();
renderPresets();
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
    const h = p.files && p.files[0];
    if (h) openFile(await h.getFile(), h);
  });

// ?src=url opens a remote archive directly (needs CORS on the host)
const confirmBig = async size => size <= 1.5e9 ||
  await ask({
    title: 'Large remote file',
    hint: `~${(size / 1e9).toFixed(1)} GB, loading may exhaust memory`,
    ok: 'Load',
  }) != null;
if (srcParam) {
  fetch(srcParam)
    .then(async r => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      // content-length warns before the body is buffered; chunked
      // responses fall back to checking the blob size after
      const len = +r.headers.get('content-length') || 0;
      if (len && !(await confirmBig(len))) return null;
      const b = await r.blob();
      if (!len && !(await confirmBig(b.size))) return null;
      // the URL, not File.lastModified, identifies a remote book
      const u = new URL(srcParam, location.href);
      const tag = r.headers.get('etag') || r.headers.get('last-modified') || '';
      return { b, fk: `remote:${u.pathname}:${b.size}${tag ? ':' + tag : ''}` };
    })
    .then(async x => {
      if (!x) return toast('Remote file not loaded');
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
  (async () => {
    const c = await caches.open('mreader-share');
    const url = new URL('shared-file', location.href).href;
    const r = await c.match(url);
    if (!r) return toast('The shared file was not received');
    await c.delete(url);
    let name = 'shared.cbz';
    try { name = decodeURIComponent(r.headers.get('x-name') || '') || name; } catch { }
    const b = await r.blob();
    openFile(new File([b], name), null, { fk: `shared:${name}:${b.size}` });
  })().catch(e => toast(`Could not open the shared file: ${e.message}`));
}

// tiny hook for automated testing
window.__reader = {
  openBlob: (b, name) => openFile(new File([b], name || 'debug.cbz')),
  S, V,
  get pages() { return pages; },
  show, next, prev, setLayout, setFit, rotateBy,
  toggleBookmark, gotoPage, pickFolder, writeRecent,
};
