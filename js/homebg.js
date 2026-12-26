// homebg.js - welcome screen backdrop: color, dim, saturation, custom image.
// chrome prefs, not reader settings: plain localStorage like the accent
// swatches, image blob in IndexedDB because it does not fit in a string
import { idb } from './idb.js';
import { $, local, toast } from './util.js';

const KEY = 'mreader.homebg';
const HEX = /^#[0-9a-f]{6}$/i;

export function homebg() {
  try {
    const parsed = JSON.parse(local.get(KEY, '{}'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
}
const clamp = (value, lo, hi, fallback) => Number.isFinite(+value) ? Math.min(hi, Math.max(lo, +value)) : fallback;
const dimLevel = prefs => clamp(prefs.dim, 20, 100, 100);
const satOf = prefs => clamp(prefs.sat, 0, 150, 100);
const luminanceOk = luma => Array.isArray(luma) && luma.length === 3 && luma.every(value => Number.isFinite(+value));

// WCAG relative luminance; channels arrive already scaled by the dim
// filter, which multiplies sRGB values before this runs
const toLinear = value => { value /= 255; return value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4); };
const relLuminance = (red, green, blue) => 0.2126 * toLinear(red) + 0.7152 * toLinear(green) + 0.0722 * toLinear(blue);
const hexLuminance = (hex, dimScale) => {
  const rgbValue = parseInt(hex.slice(1), 16);
  return relLuminance(((rgbValue >> 16) & 255) * dimScale, ((rgbValue >> 8) & 255) * dimScale, (rgbValue & 255) * dimScale);
};
// the welcome text palette keys off the backdrop, not the chrome theme:
// below this relative luminance light text wins, above it dark text does.
// boot.js runs the same math before first paint; keep the threshold in sync
function syncWelbright() {
  const prefs = homebg();
  const dimScale = dimLevel(prefs) / 100;
  let luminance = null;
  if (prefs.img) {
    if (luminanceOk(prefs.il)) luminance = relLuminance(+prefs.il[0] * dimScale, +prefs.il[1] * dimScale, +prefs.il[2] * dimScale);
  } else {
    const hex = HEX.test(prefs.c || '') ? prefs.c :
      (document.documentElement.dataset.theme === 'light' ? '#ececec' : '#000000');
    luminance = hexLuminance(hex, dimScale);
  }
  if (luminance != null) document.documentElement.classList.toggle('welbright', luminance > 0.17);
}

let imgUrl = null;
function setImgBlob(blob) {
  if (imgUrl) URL.revokeObjectURL(imgUrl);
  imgUrl = blob ? URL.createObjectURL(blob) : null;
  const element = $('welbg');
  if (element) element.style.backgroundImage = imgUrl ? `url("${imgUrl}")` : '';
}

export function applyHomeBg() {
  const prefs = homebg();
  const rootStyle = document.documentElement.style;
  if (HEX.test(prefs.c || '')) rootStyle.setProperty('--welbgc', prefs.c);
  else rootStyle.removeProperty('--welbgc');
  rootStyle.setProperty('--welbri', String(dimLevel(prefs) / 100));
  rootStyle.setProperty('--welsat', String(satOf(prefs) / 100));
  syncHomeBgUI();
  syncWelbright();
}

function syncHomeBgUI() {
  const prefs = homebg();
  const colorInput = $('homebgcol'), resetBtn = $('btnHomeBgColReset'), clearBtn = $('btnHomeBgImgClear');
  if (!colorInput) return;
  // the input always shows the effective backdrop color: the custom one,
  // or the theme color it falls back to, so reset never leaves a stale swatch
  let effective = '';
  if (HEX.test(prefs.c || '')) effective = prefs.c;
  else {
    const theme = getComputedStyle(document.documentElement).getPropertyValue('--welbg').trim().toLowerCase();
    if (HEX.test(theme)) effective = theme;
    else if (/^#[0-9a-f]{3}$/.test(theme)) effective = '#' + [...theme.slice(1)].map(char => char + char).join('');
  }
  if (effective) colorInput.value = effective;
  resetBtn.hidden = !HEX.test(prefs.c || '');
  clearBtn.hidden = !prefs.img;
  $('homebgdim').value = dimLevel(prefs);
  $('homebgsat').value = satOf(prefs);
  $('homebgdimval').textContent = dimLevel(prefs) + '%';
  $('homebgsatval').textContent = satOf(prefs) + '%';
}

export async function loadHomeImg() {
  try {
    const blob = await idb.get('homebg');
    setImgBlob(blob instanceof Blob ? blob : null);
    // records from before il existed get one measured once, small decode
    const prefs = homebg();
    if (blob instanceof Blob && prefs.img && !luminanceOk(prefs.il)) {
      const imageLuminance = await meanRgb(blob);
      if (imageLuminance) { prefs.il = imageLuminance; save(prefs); applyHomeBg(); }
    }
  } catch { }
}

const save = prefs => local.set(KEY, JSON.stringify(prefs));

function wire() {
  const colorInput = $('homebgcol');
  if (!colorInput) return;
  colorInput.addEventListener('input', () => {
    const prefs = homebg();
    prefs.c = colorInput.value;
    save(prefs);
    applyHomeBg();
  });
  $('btnHomeBgColReset').onclick = () => {
    const prefs = homebg();
    delete prefs.c;
    save(prefs);
    applyHomeBg();
  };
  $('homebgdim').addEventListener('input', event => {
    const prefs = homebg();
    prefs.dim = +event.target.value;
    save(prefs);
    applyHomeBg();
  });
  $('homebgsat').addEventListener('input', event => {
    const prefs = homebg();
    prefs.sat = +event.target.value;
    save(prefs);
    applyHomeBg();
  });
  $('btnHomeBgImg').onclick = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.onchange = async () => {
      const file = input.files && input.files[0];
      if (!file) return;
      try {
        const imageLuminance = await storeImage(file);
        const prefs = homebg();
        prefs.img = true;
        if (imageLuminance) prefs.il = imageLuminance;
        save(prefs);
        applyHomeBg();
        toast('Home background image set');
      } catch { toast('That image could not be used'); }
    };
    input.click();
  };
  $('btnHomeBgImgClear').onclick = async () => {
    const prefs = homebg();
    delete prefs.img;
    save(prefs);
    setImgBlob(null);
    try { await idb.remove('homebg'); } catch { }
    applyHomeBg();
  };
}

// mean sRGB of the pixels, transparent ones composited over the solid
// backdrop color so il reflects what the screen actually shows
function avgRgb(pixels, backdrop) {
  let hasAlpha = false, sumR = 0, sumG = 0, sumB = 0, count = 0;
  for (let offset = 0; offset < pixels.length; offset += 4) {
    const alpha = pixels[offset + 3] / 255;
    if (alpha < 1) hasAlpha = true;
    sumR += pixels[offset] * alpha + backdrop[0] * (1 - alpha);
    sumG += pixels[offset + 1] * alpha + backdrop[1] * (1 - alpha);
    sumB += pixels[offset + 2] * alpha + backdrop[2] * (1 - alpha);
    count++;
  }
  return { hasAlpha, channels: count ? [sumR / count, sumG / count, sumB / count].map(Math.round) : null };
}
function backdropRgb() {
  const prefs = homebg();
  let hex = HEX.test(prefs.c || '') ? prefs.c : null;
  if (!hex) {
    const theme = getComputedStyle(document.documentElement).getPropertyValue('--welbg').trim();
    hex = HEX.test(theme) ? theme :
      (document.documentElement.dataset.theme === 'light' ? '#ececec' : '#000000');
  }
  const rgbValue = parseInt(hex.slice(1), 16);
  return [(rgbValue >> 16) & 255, (rgbValue >> 8) & 255, rgbValue & 255];
}
// small decode for records saved before il existed
async function meanRgb(blob) {
  try {
    const bitmap = await createImageBitmap(blob);
    const fitScale = Math.min(1, 128 / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * fitScale));
    const height = Math.max(1, Math.round(bitmap.height * fitScale));
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0, width, height);
    if (bitmap.close) bitmap.close();
    return avgRgb(ctx.getImageData(0, 0, width, height).data, backdropRgb()).channels;
  } catch { return null; }
}

// re-encode bounded to 1920px: a raw phone photo would fill the idb quota
// for no visible gain, and the welcome color shows through any transparency
async function storeImage(file) {
  const bitmap = await createImageBitmap(file);
  const fitScale = Math.min(1, 1920 / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * fitScale));
  const height = Math.max(1, Math.round(bitmap.height * fitScale));
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bitmap, 0, 0, width, height);
  if (bitmap.close) bitmap.close();
  const { hasAlpha, channels } = avgRgb(ctx.getImageData(0, 0, width, height).data, backdropRgb());
  const blob = await new Promise(resolve => canvas.toBlob(resolve, hasAlpha ? 'image/png' : 'image/jpeg', 0.85));
  if (!blob) throw new Error('encode failed');
  await idb.put('homebg', blob);
  setImgBlob(blob);
  return channels;
}

wire();
