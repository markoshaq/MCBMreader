// homebg.js - welcome screen backdrop: color, dim, saturation, custom image.
// chrome prefs, not reader settings: plain localStorage like the accent
// swatches, image blob in IndexedDB because it does not fit in a string
import { idb } from './idb.js';
import { $, ls, toast } from './util.js';

const KEY = 'mreader.homebg';
const HEX = /^#[0-9a-f]{6}$/i;

export function homebg() {
  try {
    const v = JSON.parse(ls.get(KEY, '{}'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}
const clamp = (n, lo, hi, d) => Number.isFinite(+n) ? Math.min(hi, Math.max(lo, +n)) : d;
const dimOf = v => clamp(v.dim, 20, 100, 100);
const satOf = v => clamp(v.sat, 0, 150, 100);

let imgUrl = null;
function setImgBlob(blob) {
  if (imgUrl) URL.revokeObjectURL(imgUrl);
  imgUrl = blob ? URL.createObjectURL(blob) : null;
  const el = $('welbg');
  if (el) el.style.backgroundImage = imgUrl ? `url("${imgUrl}")` : '';
}

export function applyHomeBg() {
  const v = homebg();
  const r = document.documentElement.style;
  if (HEX.test(v.c || '')) r.setProperty('--welbgc', v.c);
  else r.removeProperty('--welbgc');
  r.setProperty('--welbri', String(dimOf(v) / 100));
  r.setProperty('--welsat', String(satOf(v) / 100));
  syncHomeBgUI();
}

function syncHomeBgUI() {
  const v = homebg();
  const col = $('homebgcol'), rst = $('btnHomeBgColReset'), clr = $('btnHomeBgImgClear');
  if (!col) return;
  // the input always shows the effective backdrop color: the custom one,
  // or the theme color it falls back to, so reset never leaves a stale swatch
  let eff = '';
  if (HEX.test(v.c || '')) eff = v.c;
  else {
    const theme = getComputedStyle(document.documentElement).getPropertyValue('--welbg').trim().toLowerCase();
    if (HEX.test(theme)) eff = theme;
    else if (/^#[0-9a-f]{3}$/.test(theme)) eff = '#' + [...theme.slice(1)].map(c => c + c).join('');
  }
  if (eff) col.value = eff;
  rst.hidden = !HEX.test(v.c || '');
  clr.hidden = !v.img;
  $('homebgdim').value = dimOf(v);
  $('homebgsat').value = satOf(v);
  $('homebgdimval').textContent = dimOf(v) + '%';
  $('homebgsatval').textContent = satOf(v) + '%';
}

export async function loadHomeImg() {
  try {
    const blob = await idb.get('homebg');
    setImgBlob(blob instanceof Blob ? blob : null);
  } catch { }
}

const save = v => ls.set(KEY, JSON.stringify(v));

function wire() {
  const col = $('homebgcol');
  if (!col) return;
  col.addEventListener('input', () => {
    const v = homebg();
    v.c = col.value;
    save(v);
    applyHomeBg();
  });
  $('btnHomeBgColReset').onclick = () => {
    const v = homebg();
    delete v.c;
    save(v);
    applyHomeBg();
  };
  $('homebgdim').addEventListener('input', e => {
    const v = homebg();
    v.dim = +e.target.value;
    save(v);
    applyHomeBg();
  });
  $('homebgsat').addEventListener('input', e => {
    const v = homebg();
    v.sat = +e.target.value;
    save(v);
    applyHomeBg();
  });
  $('btnHomeBgImg').onclick = () => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = 'image/*';
    inp.onchange = async () => {
      const f = inp.files && inp.files[0];
      if (!f) return;
      try {
        await storeImage(f);
        const v = homebg();
        v.img = true;
        save(v);
        applyHomeBg();
        toast('Home background image set');
      } catch { toast('That image could not be used'); }
    };
    inp.click();
  };
  $('btnHomeBgImgClear').onclick = async () => {
    const v = homebg();
    delete v.img;
    save(v);
    setImgBlob(null);
    try { await idb.del('homebg'); } catch { }
    applyHomeBg();
  };
}

// re-encode bounded to 1920px: a raw phone photo would fill the idb quota
// for no visible gain, and the welcome color shows through any transparency
async function storeImage(f) {
  const bmp = await createImageBitmap(f);
  const scale = Math.min(1, 1920 / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * scale));
  const h = Math.max(1, Math.round(bmp.height * scale));
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d');
  const v = homebg();
  ctx.fillStyle = HEX.test(v.c || '') ? v.c :
    getComputedStyle(document.documentElement).getPropertyValue('--welbg').trim() || '#000';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bmp, 0, 0, w, h);
  if (bmp.close) bmp.close();
  const blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.85));
  if (!blob) throw new Error('encode failed');
  await idb.put('homebg', blob);
  setImgBlob(blob);
}

wire();
