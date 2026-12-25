// app.js - boot
import { pages, writeRecent } from './book.js';
import { ask } from './dialog.js';
import { openFile, openQueue, pickFolder, restoreQueue } from './files.js';
import { applyFlowCol, applyFlowSb } from './flow.js';
import { applyHomeBg, loadHomeImg } from './homebg.js';
import { getPresets, syncPresetBtn } from './presets.js';
import { pruneRecents, renderRecents, reopenLast } from './recents.js';
import { settings, applyBg, applyContrast, applyDim, applyProg, applySat, saveSettings } from './settings.js';
import { viewState, openSequence } from './state.js';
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
const searchParams = new URLSearchParams(location.search);
const srcParam = searchParams.get('src'), sharedParam = searchParams.has('shared');
// ?page= is 1-based like the page label
const startPage = (() => { const pageNum = parseInt(searchParams.get('page') || searchParams.get('p'), 10); return pageNum > 0 ? pageNum - 1 : null; })();
renderRecents();
if (settings.preset && !getPresets()[settings.preset]) { settings.preset = ''; saveSettings(); }
syncPresetBtn();
pruneRecents();
restoreQueue();
if (!srcParam && !sharedParam) reopenLast();   // a ?src= link or a share wins over the recent file
wake();

// pwa: offline cache + os file-open integration
if ('serviceWorker' in navigator)
  navigator.serviceWorker.register('sw.js').catch(() => {});
if ('launchQueue' in window)
  launchQueue.setConsumer(async params => {
    const handles = [...(params.files || [])];
    if (!handles.length) return;
    if (handles.length > 1) return openQueue(handles);
    openFile(await handles[0].getFile(), handles[0]);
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
    return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    let hash = 2166136261;
    for (const char of text) {
      hash ^= char.codePointAt(0);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16);
  }
}
if (srcParam) {
  const openId = openSequence;
  // bound the wait for response headers; once they arrive the body streams
  // unbounded so big files on slow links are not cut off mid-download
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000);
  fetch(srcParam, { signal: controller.signal })
    .then(async resp => {
      clearTimeout(timeout);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      // content-length warns before the body is buffered; chunked
      // responses fall back to checking the blob size after
      const contentLen = +resp.headers.get('content-length') || 0;
      if (contentLen && !(await confirmBig(contentLen))) return null;
      const blob = await resp.blob();
      if (blob.size !== contentLen && !(await confirmBig(blob.size))) return null;
      // the URL, not File.lastModified, identifies a remote book. Hash it:
      // signed URLs can carry tokens that should not persist in plain text
      const parsed = new URL(srcParam, location.href);
      const urlHash = await remoteHash(`${parsed.origin}${parsed.pathname}${parsed.search}`);
      const contentHash = await fileContentHash(blob);
      return { blob, fk: `remote:${urlHash}:${blob.size}:${contentHash}` };
    })
    .then(async loaded => {
      if (!loaded) return toast('Remote file not loaded');
      if (openSequence !== openId) return;
      const { blob, fk } = loaded;
      let name = 'remote.cbz';
      try { name = decodeURIComponent(new URL(srcParam, location.href).pathname.split('/').pop()) || name; } catch { }
      openFile(new File([blob], name), null, { start: startPage, fk });
    })
    .catch(error => {
      clearTimeout(timeout);
      toast(error.name === 'AbortError' ? 'Remote file timed out' :
        `Could not load remote file: ${error.message}`);
    });
}

// share target: the service worker parks the shared file(s) in a cache and
// redirects here; a manifest lists them so multi-file shares are not dropped
if (sharedParam) {
  history.replaceState(null, '', location.pathname);
  const openId = openSequence;
  (async () => {
    const cache = await caches.open('mreader-share');
    const manifestUrl = new URL('shared-manifest', location.href).href;
    const manifest = await cache.match(manifestUrl);
    let entries = null;
    if (manifest) {
      await cache.delete(manifestUrl);
      try { entries = await manifest.json(); } catch { }
    }
    if (Array.isArray(entries) && entries.length) {
      const files = [];
      for (let idx = 0; idx < entries.length; idx++) {
        const entry = entries[idx] || {};
        const fileUrl = new URL(`shared-file-${idx}`, location.href).href;
        const resp = await cache.match(fileUrl);
        if (!resp) continue;
        await cache.delete(fileUrl);
        const blob = await resp.blob();
        const name = typeof entry.name === 'string' && entry.name ? entry.name : `shared-${idx}.cbz`;
        const hash = await fileContentHash(blob);
        files.push({ name, blob, hash });
      }
      if (!files.length) return toast('The shared file was not received');
      if (openSequence !== openId) return;
      if (files.length === 1) {
        const { name, blob, hash } = files[0];
        openFile(new File([blob], name), null, { fk: `shared:${name}:${blob.size}:${hash}` });
      } else {
        openQueue(files.map(({ name, blob, hash }) => ({
          name, path: name, loose: true,
          getFile: () => Promise.resolve(new File([blob], name)),
          fk: `shared:${name}:${blob.size}:${hash}`,
        })));
      }
      return;
    }
    // shares parked before the manifest format held a single blob
    const fileUrl = new URL('shared-file', location.href).href;
    const resp = await cache.match(fileUrl);
    if (!resp) return toast('The shared file was not received');
    await cache.delete(fileUrl);
    let name = 'shared.cbz';
    try { name = decodeURIComponent(resp.headers.get('x-name') || '') || name; } catch { }
    const blob = await resp.blob();
    const hash = await fileContentHash(blob);
    if (openSequence !== openId) return;
    openFile(new File([blob], name), null, { fk: `shared:${name}:${blob.size}:${hash}` });
  })().catch(error => toast(`Could not open the shared file: ${error.message}`));
}

// tiny hook for automated testing
window.__reader = {
  openBlob: (blob, name) => openFile(new File([blob], name || 'debug.cbz')),
  S: settings, V: viewState,
  get pages() { return pages; },
  show, next, prev, setLayout, setFit, rotateBy,
  toggleBookmark, gotoPage, pickFolder, writeRecent, loupeHiResWidths,
};
