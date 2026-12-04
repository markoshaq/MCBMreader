// decode.js - page dimensions, bitmap decode, canvas/blob caches
import { imageSize } from './archive.js';
import { archive, fileKey, pages } from './book.js';
import { idb } from './idb.js';
import { S } from './settings.js';
import { V, showGen } from './state.js';
import { $, MAX_DECODE_SIDE, toast } from './util.js';

const dims = [];           // natural {w,h} per page
const crops = [];          // trimmed margin per page as fractions {l,t,r,b}
export const cvCache = new Map(); // idx -> {cv, bmpW} or {cvs, bmpW} for sliced pages
const inflight = new Map();
const recCvs = r => r.cvs || [r.cv];
const recLive = r => recCvs(r).some(c => c && c.isConnected);
const recFree = r => recCvs(r).forEach(c => { if (c) c.width = 0; });
function cachePut(i, rec) {
  cvCache.delete(i);
  cvCache.set(i, rec);
  const cap = S.layout === 'flow' ? 36 : 14;
  while (cvCache.size > cap) {
    // never blank a canvas that is still on screen
    let k = null;
    for (const key of cvCache.keys())
      if (!recLive(cvCache.get(key))) { k = key; break; }
    if (k == null) k = cvCache.keys().next().value;
    recFree(cvCache.get(k));
    cvCache.delete(k);
  }
}

// dims persist per file in idb: sniffing a big cbr means a full decompress
// per page, so pay it once ever instead of once per session
let dimsLoaded = null, dimsDirty = false;
function loadDims() {
  if (!dimsLoaded) {
    const fk = fileKey, arc = archive;
    dimsLoaded = (async () => {
      try {
        const arr = JSON.parse(await idb.get('dim:' + fk) || 'null');
        if (arc !== archive || fk !== fileKey || !Array.isArray(arr)) return;
        for (let i = 0; i < Math.min(arr.length, pages.length); i++) {
          const d = arr[i];
          if (d && d.w && d.h) dims[i] = d;
        }
      } catch { }
    })();
  }
  return dimsLoaded;
}
export async function flushDims() {
  if (!dimsDirty || !fileKey) return;
  dimsDirty = false;
  try {
    await idb.put('dim:' + fileKey,
      JSON.stringify(dims.map(d => d || null)));
  } catch { }
}
addEventListener('pagehide', () => { flushDims(); flushCrops(); });

// ---------- margin trim ----------

const NOCROP = { l: 0, t: 0, r: 0, b: 0 };
const cropOn = () => S.crop === 'on';
let cropsLoaded = null, cropsDirty = false, cropFlushT = 0;
const cropInflight = new Map();
function loadCrops() {
  if (!cropsLoaded) {
    const fk = fileKey, arc = archive;
    cropsLoaded = (async () => {
      try {
        const rec = JSON.parse(await idb.get('crop:' + fk) || 'null');
        if (arc !== archive || fk !== fileKey || !rec || rec.v !== 1 || !Array.isArray(rec.a)) return;
        for (let i = 0; i < Math.min(rec.a.length, pages.length); i++) {
          const c = rec.a[i];
          if (c && [c.l, c.t, c.r, c.b].every(v => Number.isFinite(v) && v >= 0 && v < .4)) crops[i] = c;
        }
      } catch { }
    })();
  }
  return cropsLoaded;
}
export async function flushCrops() {
  if (!cropsDirty || !fileKey) return;
  cropsDirty = false;
  try {
    await idb.put('crop:' + fileKey, JSON.stringify({ v: 1, a: crops.map(c => c || null) }));
  } catch { }
}
// a margin is a run of rows or columns that all match the page's edge tone
function detectCrop(src) {
  const w = src.width, h = src.height;
  if (w < 16 || h < 16) return NOCROP;
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(src, 0, 0);
  const px = ctx.getImageData(0, 0, w, h).data;
  cv.width = 0;
  const lum = (x, y) => { const o = (y * w + x) * 4; return px[o] * .299 + px[o + 1] * .587 + px[o + 2] * .114; };
  const edge = [];
  for (let x = 0; x < w; x++) edge.push(lum(x, 0), lum(x, h - 1));
  for (let y = 0; y < h; y++) edge.push(lum(0, y), lum(w - 1, y));
  edge.sort((a, b) => a - b);
  const bg = edge[edge.length >> 1], TOL = 28;
  const near = v => Math.abs(v - bg) <= TOL;
  // art that runs off the edge has no margin to find
  if (edge.filter(near).length < edge.length * .6) return NOCROP;
  const rowBg = (y, x0, x1) => { let n = 0; for (let x = x0; x < x1; x++) if (near(lum(x, y))) n++; return n >= (x1 - x0) * .985; };
  const colBg = (x, y0, y1) => { let n = 0; for (let y = y0; y < y1; y++) if (near(lum(x, y))) n++; return n >= (y1 - y0) * .985; };
  const maxY = Math.floor(h * .35), maxX = Math.floor(w * .35);
  let t = 0, b = 0, l = 0, r = 0;
  while (t < maxY && rowBg(t, 0, w)) t++;
  while (b < maxY && rowBg(h - 1 - b, 0, w)) b++;
  while (l < maxX && colBg(l, t, h - b)) l++;
  while (r < maxX && colBg(w - 1 - r, t, h - b)) r++;
  const f = (n, d) => { const v = n / d; return v < .01 ? 0 : +v.toFixed(4); };
  return { l: f(l, w), t: f(t, h), r: f(r, w), b: f(b, h) };
}
export async function ensureCrop(i) {
  await loadCrops();
  if (crops[i]) return crops[i];
  if (cropInflight.has(i)) return cropInflight.get(i);
  const arc = archive;
  const p = (async () => {
    let c = NOCROP;
    try {
      const bmp = arc.bitmap ? await arc.bitmap(i, 400) : await decodeAt(i, 400, true, 0);
      c = detectCrop(bmp);
      if (bmp.close) bmp.close();
    } catch { }
    if (arc === archive) {
      crops[i] = c; cropsDirty = true;
      clearTimeout(cropFlushT); cropFlushT = setTimeout(flushCrops, 1500);
    }
    return c;
  })();
  cropInflight.set(i, p);
  p.then(() => cropInflight.delete(i), () => cropInflight.delete(i));
  return p;
}
const activeCrop = i => {
  const c = cropOn() && crops[i];
  return c && (c.l || c.t || c.r || c.b) ? c : null;
};
export function cropCanvas(src, c) {
  const sx = Math.round(src.width * c.l), sy = Math.round(src.height * c.t);
  const sw = Math.max(1, Math.round(src.width * (1 - c.l - c.r)));
  const sh = Math.max(1, Math.round(src.height * (1 - c.t - c.b)));
  const cv = document.createElement('canvas');
  cv.width = sw; cv.height = sh;
  cv.getContext('2d').drawImage(src, sx, sy, sw, sh, 0, 0, sw, sh);
  if (src.close) src.close();
  return cv;
}

export async function ensureDims(i) {
  await loadDims();
  if (dims[i]) return dims[i];
  // a book switch mid-await must not let the old book write stale dims
  const arc = archive;
  let d;
  if (arc.pageDims) d = await arc.pageDims(i);
  else {
    let blob = arc.head ? await arc.head(i, 65536) : await arc.getBlob(i);
    d = await imageSize(blob);
    if (!d && arc.head) {
      // a 64KB slice can miss odd headers; retry with the full head window
      d = await imageSize(await arc.head(i, 262144));
    }
    if (!d) {
      // imageSize cannot parse every format (avif, tiff) and a head slice
      // can be truncated mid-image; the bitmap fallback needs the full blob
      if (arc.head) blob = await arc.getBlob(i);
      const bmp = await createImageBitmap(blob);
      d = { w: bmp.width, h: bmp.height };
      bmp.close();
    }
  }
  if (!d.w || !d.h) throw new Error('Bad image');
  if (arc === archive) { dims[i] = d; dimsDirty = true; }
  return d;
}

export function rotatedDims(i) {
  let d = dims[i] || { w: 1200, h: 1800 };
  const c = activeCrop(i);
  if (c) d = { w: Math.max(1, Math.round(d.w * (1 - c.l - c.r))), h: Math.max(1, Math.round(d.h * (1 - c.t - c.b))) };
  return (V.rot % 180) ? { w: d.h, h: d.w } : d;
}

export async function decodeAt(i, targetW, fast, rot = V.rot, c = null) {
  if (archive.bitmap) {
    if (!c) return await archive.bitmap(i, targetW);
    // render the full page wide enough that the kept part lands at targetW
    const keep = (rot % 180) ? 1 - c.t - c.b : 1 - c.l - c.r;
    return cropCanvas(await archive.bitmap(i, targetW / keep), c);
  }
  const d = dims[i] || await ensureDims(i);
  const sx = c ? Math.round(d.w * c.l) : 0, sy = c ? Math.round(d.h * c.t) : 0;
  const sw = c ? Math.max(1, Math.round(d.w * (1 - c.l - c.r))) : d.w;
  const sh = c ? Math.max(1, Math.round(d.h * (1 - c.t - c.b))) : d.h;
  // targetW is on-screen (rotated) space; scale against the rotated dims so
  // a quarter-turned page still decodes to the width it will display at
  const rd = (rot % 180) ? { w: sh, h: sw } : { w: sw, h: sh };
  const scale = Math.min(1, targetW / rd.w, MAX_DECODE_SIDE / rd.w, MAX_DECODE_SIDE / rd.h);
  const rw = Math.max(8, Math.round(sw * scale));
  const rh = Math.max(8, Math.round(sh * scale));
  const blob = await archive.getBlob(i);
  const opts = { resizeWidth: rw, resizeHeight: rh, resizeQuality: fast ? 'low' : 'high' };
  try {
    return c ? await createImageBitmap(blob, sx, sy, sw, sh, opts) : await createImageBitmap(blob, opts);
  } catch {
    const bmp = await createImageBitmap(blob);   // browsers that lack resize opts
    return c ? cropCanvas(bmp, c) : bmp;
  }
}

export function drawRotated(bmp, rot) {
  if (!rot && bmp instanceof HTMLCanvasElement) return bmp;
  const swap = rot % 180 !== 0;
  const cv = document.createElement('canvas');
  cv.width = swap ? bmp.height : bmp.width;
  cv.height = swap ? bmp.width : bmp.height;
  const ctx = cv.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.translate(cv.width / 2, cv.height / 2);
  ctx.rotate(rot * Math.PI / 180);
  ctx.drawImage(bmp, -bmp.width / 2, -bmp.height / 2);
  return cv;
}

export function renderPage(i, targetW, useCache = true) {
  // capture rot up front: the inflight key and the drawn pixels must agree,
  // and a mid-decode rotation must not write a stale-rot canvas to the cache
  const rot = V.rot;
  // raster pages top out at native res, so a request past that can never
  // hit; compare and key against what a decode could actually produce
  const want = archive && !archive.bitmap && dims[i]
    ? Math.min(targetW, rotatedDims(i).w, MAX_DECODE_SIDE) : targetW;
  const trim = cropOn();
  if (useCache) {
    const hit = cvCache.get(i);
    if (hit && hit.cv && hit.trim === trim && hit.bmpW >= want * 0.9 && hit.bmpW <= want * 3) {
      cvCache.delete(i); cvCache.set(i, hit);
      return Promise.resolve(hit.cv);
    }
  }
  const key = `${i}:${Math.round(want)}:${rot}:${trim ? 1 : 0}`;
  if (inflight.has(key)) return inflight.get(key);
  const p = (async () => {
    // cache writes must land on the book that asked for the decode
    const arc = archive;
    const c = trim ? await ensureCrop(i) : null;
    const bmp = await decodeAt(i, want, false, rot, c && (c.l || c.t || c.r || c.b) ? c : null);
    const cv = drawRotated(bmp, rot);
    if (bmp.close) bmp.close();
    if (useCache && arc === archive && V.rot === rot && cropOn() === trim)
      cachePut(i, { cv, bmpW: cv.width, trim });
    return cv;
  })();
  inflight.set(key, p);
  // .finally would surface an unhandled rejection whenever a decode fails
  p.then(() => inflight.delete(key), () => inflight.delete(key));
  return p;
}

// webtoon: a page taller than the bitmap cap decodes as horizontal bands
// at display width, each band rotated on its own so the slices stack in
// order. returns a list of canvases, cached as one entry per page
export function slicePage(i, targetW) {
  const rot = V.rot, trim = cropOn();
  const rd = rotatedDims(i);
  const want = Math.min(targetW, rd.w, MAX_DECODE_SIDE);
  const hit = cvCache.get(i);
  if (hit && hit.cvs && hit.rot === rot && hit.trim === trim &&
      hit.bmpW >= want * 0.9 && hit.bmpW <= want * 3) {
    cvCache.delete(i); cvCache.set(i, hit);
    return Promise.resolve(hit.cvs);
  }
  const key = `s${i}:${Math.round(want)}:${rot}:${trim ? 1 : 0}`;
  if (inflight.has(key)) return inflight.get(key);
  const p = (async () => {
    const arc = archive;
    // pdf and other bitmap sources arrive already scaled and cannot be
    // source-cropped; a tall page there stays a single capped decode
    if (arc.bitmap) return [await renderPage(i, want)];
    const d0 = dims[i] || await ensureDims(i);
    const c = trim ? await ensureCrop(i) : null;
    const cc = c && (c.l || c.t || c.r || c.b) ? c : null;
    const sx = cc ? Math.round(d0.w * cc.l) : 0, sy = cc ? Math.round(d0.h * cc.t) : 0;
    const sw = cc ? Math.max(1, Math.round(d0.w * (1 - cc.l - cc.r))) : d0.w;
    const sh = cc ? Math.max(1, Math.round(d0.h * (1 - cc.t - cc.b))) : d0.h;
    const swap = rot % 180 !== 0;
    const rw = swap ? sh : sw, rh = swap ? sw : sh;
    const sc = Math.min(1, want / rw);
    const blob = await arc.getBlob(i);
    const cvs = [];
    for (let y0 = 0; y0 < rh; y0 += MAX_DECODE_SIDE) {
      const hh = Math.min(rh - y0, MAX_DECODE_SIDE);
      // the display-space band mapped back into the cropped source box
      let bx, by, bw, bh;
      if (!swap) { bx = sx; by = sy + (rot === 180 ? rh - y0 - hh : y0); bw = sw; bh = hh; }
      else if (rot === 90) { bx = sx + y0; by = sy; bw = hh; bh = sh; }
      else { bx = sx + rw - y0 - hh; by = sy; bw = hh; bh = sh; }
      const ow = Math.max(8, Math.round(bw * sc)), oh = Math.max(8, Math.round(bh * sc));
      let bmp;
      try {
        bmp = await createImageBitmap(blob, bx, by, bw, bh,
          { resizeWidth: ow, resizeHeight: oh, resizeQuality: 'high' });
      } catch {
        bmp = await createImageBitmap(blob, bx, by, bw, bh);
      }
      const cv = drawRotated(bmp, rot);
      if (bmp.close) bmp.close();
      cvs.push(cv);
      // a book switch mid-decode must not cache pixels under the new book
      if (arc !== archive) { cvs.forEach(x => x.width = 0); return cvs; }
    }
    if (arc === archive && V.rot === rot && cropOn() === trim)
      cachePut(i, { cvs, bmpW: cvs[0].width, trim, rot });
    return cvs;
  })();
  inflight.set(key, p);
  p.then(() => inflight.delete(key), () => inflight.delete(key));
  return p;
}

export function fillCanvas(el, i, want, gen) {
  renderPage(i, want).then(cv => {
    if ((gen != null && gen !== showGen) || !el.isConnected) return;
    el.replaceWith(cv);
    cv.className = 'page';
    cv.style.width = el.style.width;
    cv.style.height = el.style.height;
    cv.style.borderRadius = el.style.borderRadius;
    // flip layers can hand us a reused canvas with leftover inline styles
    cv.style.transform = cv.style.transformOrigin =
      cv.style.marginLeft = cv.style.marginTop = '';
    cv.dataset.i = i;
  }).catch(e => {
    if (gen != null && gen !== showGen) return;
    toast(`Page ${i + 1}: ${e.message}`);
    // draw a visible failure marker so the stage is not left blank
    const ctx = el.getContext('2d');
    el.width = 480; el.height = 640;
    const cs = getComputedStyle(document.body);
    ctx.fillStyle = cs.getPropertyValue('--cardbg').trim() || '#181818';
    ctx.fillRect(0, 0, 480, 640);
    ctx.fillStyle = cs.getPropertyValue('--dim').trim() || '#999';
    ctx.font = '20px system-ui';
    ctx.textAlign = 'center';
    ctx.fillText(`Page ${i + 1} failed`, 240, 320);
  });
}

export function preloadAround(idx, want) {
  if (S.layout === 'flow') return;
  for (const i of [idx + 1, idx + 2, idx - 1]) {
    if (i < 0 || i >= pages.length) continue;
    if (archive.getBlob) archive.getBlob(i).catch(() => {});
    ensureDims(i).then(() => renderPage(i, want(i))).catch(() => {});
  }
}
// a full pass over a big cbr is slow; say so instead of looking frozen
const idxBadge = $('idxbadge');
let idxRuns = 0, idxShowT = 0;
export async function ensureAllDims() {
  const arc = archive, n = pages.length, trim = cropOn();
  const run = ++idxRuns;
  let done = 0;
  const paint = () => { if (run === idxRuns) idxBadge.textContent = `Indexing pages ${done}/${n}`; };
  clearTimeout(idxShowT);
  idxShowT = setTimeout(() => { if (run === idxRuns && archive === arc) { paint(); idxBadge.classList.add('on'); } }, 300);
  try {
    // a worker pool with a yield between pages: the head inflates run on
    // the main thread, so without the gap they starve page decodes
    let next = 0;
    const workers = Array.from({ length: Math.min(16, n) }, async () => {
      while (next < n) {
        if (archive !== arc) return;
        const i = next++;
        await ensureDims(i).then(() => trim && ensureCrop(i)).catch(() => {})
          .then(() => { done++; paint(); });
        await new Promise(r => setTimeout(r, 0));
      }
    });
    await Promise.all(workers);
    await flushDims();
    if (trim) await flushCrops();
  } finally {
    if (run === idxRuns) { clearTimeout(idxShowT); idxBadge.classList.remove('on'); }
  }
}


export function resetDecode() {
  cvCache.forEach(recFree); cvCache.clear();
  dims.length = 0; inflight.clear();
  dimsLoaded = null; dimsDirty = false;
  crops.length = 0; cropInflight.clear();
  cropsLoaded = null; cropsDirty = false; clearTimeout(cropFlushT);
  idxRuns++; clearTimeout(idxShowT); idxBadge.classList.remove('on');
}

// cached canvases hold the old framing; drop them before relayout
export function resetCanvases() {
  cvCache.forEach(recFree); cvCache.clear();
}
