const CACHE = 'mreader-v4', SHARE = 'mreader-share';
const SHELL = [
  './', 'index.html', 'style.css', 'manifest.webmanifest',
  'icon-192.png', 'icon-512.png', 'icon-maskable.png',
  ...['actions', 'app', 'archive', 'book', 'decode', 'dialog', 'files', 'flip',
    'flow', 'hud', 'idb', 'layout', 'presets', 'recents', 'settings',
    'state', 'thumbs', 'ui', 'util', 'view', 'zoom', 'zipcore', 'zipworker'].map(n => `js/${n}.js`),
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
    .then(() => self.clients.claim())
));

// share target: park the file where the page can pick it up, then load the app
async function receiveShare(req) {
  const home = new URL('./', self.registration.scope).href;
  try {
    const fd = await req.formData();
    const f = fd.getAll('file').find(v => v && typeof v === 'object' && 'name' in v);
    if (f) {
      const c = await caches.open(SHARE);
      await c.put(new URL('shared-file', self.registration.scope).href,
        new Response(f, { headers: { 'x-name': encodeURIComponent(f.name) } }));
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
  if (e.request.method !== 'GET') return;
  if (url.origin === location.origin) {
    // network-first so index.html updates ship without a cache bump;
    // no-cache revalidates, or the http cache serves stale modules
    const req = e.request.mode === 'navigate' ? e.request : new Request(e.request, { cache: 'no-cache' });
    e.respondWith(
      fetch(req).then(resp => {
        if (resp.ok) {
          const cp = resp.clone();
          caches.open(CACHE).then(c => c.put(e.request, cp));
        }
        return resp;
      }).catch(() => caches.match(e.request))
    );
    return;
  }
  // pinned CDN assets are immutable: cache-first
  e.respondWith(
    caches.match(e.request).then(hit => hit || fetch(e.request).then(resp => {
      if (resp.ok && url.hostname === 'cdn.jsdelivr.net') {
        const cp = resp.clone();
        caches.open(CACHE).then(c => c.put(e.request, cp));
      }
      return resp;
    }))
  );
});
