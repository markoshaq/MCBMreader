// app.js - boot
import { pages, writeRecent } from './book.js';
import { openFile, pickFolder, restoreQueue } from './files.js';
import { applyFlowCol } from './flow.js';
import { getPresets, renderPresets, syncPresetBtn } from './presets.js';
import { pruneRecents, renderRecents, reopenLast } from './recents.js';
import { S, applyBg, applyContrast, applyDim, applyProg, saveSettings } from './settings.js';
import { V } from './state.js';
import { rotateBy, setFit, setLayout, syncFxLabels, syncPanel, wake } from './ui.js';
import { slider, toast } from './util.js';
import { gotoPage, next, prev, show, toggleBookmark } from './view.js';


// ---------- boot ----------

if (!window.DecompressionStream)
  toast('This browser is too old: no DecompressionStream (need Chrome 80+, Firefox 113+, Safari 16.4+)');
applyBg();
applyDim();
applyContrast();
applyFlowCol();
applyProg();
syncPanel();
syncFxLabels();
slider.disabled = true;
const srcParam = new URLSearchParams(location.search).get('src');
renderRecents();
renderPresets();
if (S.preset && !getPresets()[S.preset]) { S.preset = ''; saveSettings(); }
syncPresetBtn();
pruneRecents();
restoreQueue();
if (!srcParam) reopenLast();   // a ?src= link wins over the recent file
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
if (srcParam) {
  fetch(srcParam)
    .then(r => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.blob();
    })
    .then(b => openFile(new File([b], decodeURIComponent(srcParam.split('/').pop() || 'remote.cbz'))))
    .catch(e => toast(`Could not load remote file: ${e.message}`));
}

// tiny hook for automated testing
window.__reader = {
  openBlob: (b, name) => openFile(new File([b], name || 'debug.cbz')),
  S, V,
  get pages() { return pages; },
  show, next, prev, setLayout, setFit, rotateBy,
  toggleBookmark, gotoPage, pickFolder, writeRecent,
};
