const CACHE = 'mreader-v6', SHARE = 'mreader-share';
const PDF_CMAPS = `78-EUC-H.bcmap 78-EUC-V.bcmap 78-H.bcmap 78-RKSJ-H.bcmap 78-RKSJ-V.bcmap 78-V.bcmap 78ms-RKSJ-H.bcmap 78ms-RKSJ-V.bcmap 83pv-RKSJ-H.bcmap 90ms-RKSJ-H.bcmap 90ms-RKSJ-V.bcmap 90msp-RKSJ-H.bcmap 90msp-RKSJ-V.bcmap 90pv-RKSJ-H.bcmap 90pv-RKSJ-V.bcmap Add-H.bcmap Add-RKSJ-H.bcmap Add-RKSJ-V.bcmap Add-V.bcmap Adobe-CNS1-0.bcmap Adobe-CNS1-1.bcmap Adobe-CNS1-2.bcmap Adobe-CNS1-3.bcmap Adobe-CNS1-4.bcmap Adobe-CNS1-5.bcmap Adobe-CNS1-6.bcmap Adobe-CNS1-UCS2.bcmap Adobe-GB1-0.bcmap Adobe-GB1-1.bcmap Adobe-GB1-2.bcmap Adobe-GB1-3.bcmap Adobe-GB1-4.bcmap Adobe-GB1-5.bcmap Adobe-GB1-UCS2.bcmap Adobe-Japan1-0.bcmap Adobe-Japan1-1.bcmap Adobe-Japan1-2.bcmap Adobe-Japan1-3.bcmap Adobe-Japan1-4.bcmap Adobe-Japan1-5.bcmap Adobe-Japan1-6.bcmap Adobe-Japan1-UCS2.bcmap Adobe-Korea1-0.bcmap Adobe-Korea1-1.bcmap Adobe-Korea1-2.bcmap Adobe-Korea1-UCS2.bcmap B5-H.bcmap B5-V.bcmap B5pc-H.bcmap B5pc-V.bcmap CNS-EUC-H.bcmap CNS-EUC-V.bcmap CNS1-H.bcmap CNS1-V.bcmap CNS2-H.bcmap CNS2-V.bcmap ETHK-B5-H.bcmap ETHK-B5-V.bcmap ETen-B5-H.bcmap ETen-B5-V.bcmap ETenms-B5-H.bcmap ETenms-B5-V.bcmap EUC-H.bcmap EUC-V.bcmap Ext-H.bcmap Ext-RKSJ-H.bcmap Ext-RKSJ-V.bcmap Ext-V.bcmap GB-EUC-H.bcmap GB-EUC-V.bcmap GB-H.bcmap GB-V.bcmap GBK-EUC-H.bcmap GBK-EUC-V.bcmap GBK2K-H.bcmap GBK2K-V.bcmap GBKp-EUC-H.bcmap GBKp-EUC-V.bcmap GBT-EUC-H.bcmap GBT-EUC-V.bcmap GBT-H.bcmap GBT-V.bcmap GBTpc-EUC-H.bcmap GBTpc-EUC-V.bcmap GBpc-EUC-H.bcmap GBpc-EUC-V.bcmap H.bcmap HKdla-B5-H.bcmap HKdla-B5-V.bcmap HKdlb-B5-H.bcmap HKdlb-B5-V.bcmap HKgccs-B5-H.bcmap HKgccs-B5-V.bcmap HKm314-B5-H.bcmap HKm314-B5-V.bcmap HKm471-B5-H.bcmap HKm471-B5-V.bcmap HKscs-B5-H.bcmap HKscs-B5-V.bcmap Hankaku.bcmap Hiragana.bcmap KSC-EUC-H.bcmap KSC-EUC-V.bcmap KSC-H.bcmap KSC-Johab-H.bcmap KSC-Johab-V.bcmap KSC-V.bcmap KSCms-UHC-H.bcmap KSCms-UHC-HW-H.bcmap KSCms-UHC-HW-V.bcmap KSCms-UHC-V.bcmap KSCpc-EUC-H.bcmap KSCpc-EUC-V.bcmap Katakana.bcmap LICENSE NWP-H.bcmap NWP-V.bcmap RKSJ-H.bcmap RKSJ-V.bcmap Roman.bcmap UniCNS-UCS2-H.bcmap UniCNS-UCS2-V.bcmap UniCNS-UTF16-H.bcmap UniCNS-UTF16-V.bcmap UniCNS-UTF32-H.bcmap UniCNS-UTF32-V.bcmap UniCNS-UTF8-H.bcmap UniCNS-UTF8-V.bcmap UniGB-UCS2-H.bcmap UniGB-UCS2-V.bcmap UniGB-UTF16-H.bcmap UniGB-UTF16-V.bcmap UniGB-UTF32-H.bcmap UniGB-UTF32-V.bcmap UniGB-UTF8-H.bcmap UniGB-UTF8-V.bcmap UniJIS-UCS2-H.bcmap UniJIS-UCS2-HW-H.bcmap UniJIS-UCS2-HW-V.bcmap UniJIS-UCS2-V.bcmap UniJIS-UTF16-H.bcmap UniJIS-UTF16-V.bcmap UniJIS-UTF32-H.bcmap UniJIS-UTF32-V.bcmap UniJIS-UTF8-H.bcmap UniJIS-UTF8-V.bcmap UniJIS2004-UTF16-H.bcmap UniJIS2004-UTF16-V.bcmap UniJIS2004-UTF32-H.bcmap UniJIS2004-UTF32-V.bcmap UniJIS2004-UTF8-H.bcmap UniJIS2004-UTF8-V.bcmap UniJISPro-UCS2-HW-V.bcmap UniJISPro-UCS2-V.bcmap UniJISPro-UTF8-V.bcmap UniJISX0213-UTF32-H.bcmap UniJISX0213-UTF32-V.bcmap UniJISX02132004-UTF32-H.bcmap UniJISX02132004-UTF32-V.bcmap UniKS-UCS2-H.bcmap UniKS-UCS2-V.bcmap UniKS-UTF16-H.bcmap UniKS-UTF16-V.bcmap UniKS-UTF32-H.bcmap UniKS-UTF32-V.bcmap UniKS-UTF8-H.bcmap UniKS-UTF8-V.bcmap V.bcmap WP-Symbol.bcmap`.split(' ');
const PDF_FONTS = `FoxitDingbats.pfb FoxitFixed.pfb FoxitFixedBold.pfb FoxitFixedBoldItalic.pfb FoxitFixedItalic.pfb FoxitSerif.pfb FoxitSerifBold.pfb FoxitSerifBoldItalic.pfb FoxitSerifItalic.pfb FoxitSymbol.pfb LICENSE_FOXIT LICENSE_LIBERATION LiberationSans-Bold.ttf LiberationSans-BoldItalic.ttf LiberationSans-Italic.ttf LiberationSans-Regular.ttf`.split(' ');
// every file in js/ must be listed here; index.html modulepreloads the modules
const SHELL = [
  './', 'index.html', 'style.css', 'manifest.webmanifest',
  'icon-192.png', 'icon-512.png', 'icon-maskable.png',
  ...['actions', 'app', 'archive', 'book', 'boot', 'decode', 'dialog', 'files', 'flip',
    'flow', 'homebg', 'hud', 'idb', 'layout', 'presets', 'recents', 'settings',
    'state', 'thumbs', 'ui', 'util', 'view', 'zoom', 'zipcore', 'zipworker'].map(n => `js/${n}.js`),
  'vendor/pdfjs/pdf.min.mjs', 'vendor/pdfjs/pdf.worker.min.mjs',
  ...PDF_CMAPS.map(n => `vendor/pdfjs/cmaps/${n}`),
  ...PDF_FONTS.map(n => `vendor/pdfjs/standard_fonts/${n}`),
  'vendor/libarchive/libarchive.js', 'vendor/libarchive/worker-bundle.js', 'vendor/libarchive/libarchive.wasm',
];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE)
      .then(c => c.addAll(SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => e.waitUntil(
  caches.keys()
    // CacheStorage is per-origin: only drop our own namespace so sibling
    // apps on a shared host (github.io project sites) keep their caches
    .then(keys => Promise.all(
      keys.filter(k => k.startsWith('mreader-') && k !== CACHE && k !== SHARE)
        .map(k => caches.delete(k))))
    .then(() => sweepShare())
    .then(() => self.clients.claim())
));

// Reset Everything clears the shell cache first; the page asks for a refill
// before reloading so the reset does not break offline use
self.addEventListener('message', e => {
  if (e.data !== 'recache') return;
  e.waitUntil(
    caches.open(CACHE)
      .then(c => c.addAll(SHELL))
      .then(() => e.ports[0] && e.ports[0].postMessage(true))
      .catch(() => e.ports[0] && e.ports[0].postMessage(false))
  );
});

// share target: park the file where the page can pick it up, then load the app
async function sweepShare() {
  try {
    const c = await caches.open(SHARE);
    for (const req of await c.keys()) {
      const r = await c.match(req), ts = +(r.headers.get('x-ts') || 0);
      if (!ts || Date.now() - ts > 3600000) await c.delete(req);
    }
  } catch { }
}
async function receiveShare(req) {
  const home = new URL('./', self.registration.scope).href;
  try {
    const fd = await req.formData();
    const files = fd.getAll('file').filter(v => v && typeof v === 'object' && 'name' in v);
    if (files.length) {
      const c = await caches.open(SHARE);
      for (const old of await c.keys()) await c.delete(old);
      const ts = String(Date.now());
      const entries = [];
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        entries.push({ name: f.name, type: f.type, size: f.size });
        await c.put(new URL(`shared-file-${i}`, self.registration.scope).href,
          new Response(f, { headers: { 'x-ts': ts } }));
      }
      await c.put(new URL('shared-manifest', self.registration.scope).href,
        new Response(JSON.stringify(entries), { headers: { 'x-ts': ts } }));
    }
  } catch { }
  return Response.redirect(home + '?shared=1', 303);
}

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method === 'POST' && url.href === new URL('share', self.registration.scope).href) {
    e.respondWith(receiveShare(e.request));
    return;
  }
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (e.request.mode === 'navigate') {
    e.waitUntil(sweepShare());
    // query strings carry book parameters, not separate app shells
    const shell = url.pathname.endsWith('test-nofsa.html') ? './test-nofsa.html' : './';
    e.respondWith(
      fetch(e.request).then(resp => {
        if (resp.ok) {
          const cp = resp.clone();
          e.waitUntil(caches.open(CACHE).then(c => c.put(shell, cp)));
        }
        return resp;
      }).catch(() => caches.match(shell))
    );
    return;
  }
  const asset = (/\/(?:js|vendor)\//.test(url.pathname) &&
      /\.(?:js|mjs|wasm|bcmap|pfb|ttf)$/.test(url.pathname)) ||
    /\/(?:index\.html|test-nofsa\.html|test-nofsa\.js|style\.css|manifest\.webmanifest|icon-(?:192|512|maskable)\.png)$/.test(url.pathname);
  if (!asset) return;
  // network-first so app updates ship without a cache bump; no-cache
  // revalidates, or the http cache can serve stale modules
  const req = new Request(e.request, { cache: 'no-cache' });
  e.respondWith(
    fetch(req).then(resp => {
      if (resp.ok) {
        const cp = resp.clone();
        e.waitUntil(caches.open(CACHE).then(c => c.put(e.request, cp)));
      }
      return resp;
    }).catch(() => caches.match(e.request))
  );
});
