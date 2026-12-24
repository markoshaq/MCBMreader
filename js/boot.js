try {
  var t = localStorage.getItem('mreader.theme'), c = {};
  try { c = JSON.parse(localStorage.getItem('mreader.cfg') || '{}'); } catch { }
  if (!c || typeof c !== 'object') c = {};
  if (t !== 'light' && t !== 'dark') t = c.bg === 'white' ? 'light' : 'dark';
  document.documentElement.dataset.theme = t;
  var tm = document.querySelector('meta[name=theme-color]');
  if (tm) tm.content = t === 'light' ? '#ececec' : '#000000';
  var a = null;
  try { a = JSON.parse(localStorage.getItem('mreader.acc') || 'null'); } catch { }
  if (a && /^#[0-9a-f]{6}$/i.test(a.a || '')) {
    var r = document.documentElement.style;
    r.setProperty('--acc', a.a);
    r.setProperty('--onacc', /^#[0-9a-f]{6}$/i.test(a.o || '') ? a.o : '#101014');
  }
  var hb = null;
  try { hb = JSON.parse(localStorage.getItem('mreader.homebg') || 'null'); } catch { }
  if (hb && typeof hb === 'object') {
    var r2 = document.documentElement.style;
    if (/^#[0-9a-f]{6}$/i.test(hb.c || '')) r2.setProperty('--welbgc', hb.c);
    var dm = +hb.dim, st = +hb.sat;
    if (Number.isFinite(dm)) r2.setProperty('--welbri', String(Math.min(100, Math.max(20, dm)) / 100));
    if (Number.isFinite(st)) r2.setProperty('--welsat', String(Math.min(150, Math.max(0, st)) / 100));
  }
} catch { }

// iOS Safari pinch on the chrome zooms the whole page; the reader owns pinch
for (const ev of ['gesturestart', 'gesturechange'])
  document.addEventListener(ev, e => e.preventDefault(), { passive: false });
