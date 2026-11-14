// decode.js - page dimensions, bitmap decode, canvas/blob caches
import { imageSize } from './archive.js';
import { archive, pages } from './book.js';
import { S } from './settings.js';
import { V, showGen } from './state.js';
import { MAX_DECODE_SIDE, toast } from './util.js';

const CANVAS_LRU = 14;

// ---------- decode + canvas cache ----------

const dims = [];           // natural {w,h} per page
export const cvCache = new Map(); // idx -> {cv, bmpW}
const inflight = new Map();

export async function ensureDims(i) {
  if (dims[i]) return dims[i];
  // a book switch mid-await must not let the old book write stale dims
  const arc = archive;
  let d;
  if (arc.pageDims) d = await arc.pageDims(i);
  else {
    const blob = arc.head ? await arc.head(i) : await arc.getBlob(i);
    d = await imageSize(blob);
    if (!d) {
      const bmp = await createImageBitmap(blob);
      d = { w: bmp.width, h: bmp.height };
      bmp.close();
    }
  }
  if (!d.w || !d.h) throw new Error('Bad image');
  if (arc === archive) dims[i] = d;
  return d;
}

export function rotatedDims(i) {
  const d = dims[i] || { w: 1200, h: 1800 };
  return (V.rot % 180) ? { w: d.h, h: d.w } : d;
}

export async function decodeAt(i, targetW, fast) {
  if (archive.bitmap) return await archive.bitmap(i, targetW);
  const d = dims[i] || { w: targetW, h: targetW };
  const scale = Math.min(1, targetW / d.w, MAX_DECODE_SIDE / d.w, MAX_DECODE_SIDE / d.h);
  const rw = Math.max(8, Math.round(d.w * scale));
  const rh = Math.max(8, Math.round(d.h * scale));
  const blob = await archive.getBlob(i);
  try {
    return await createImageBitmap(blob,
      { resizeWidth: rw, resizeHeight: rh, resizeQuality: fast ? 'low' : 'high' });
  } catch {
    return await createImageBitmap(blob);   // browsers that lack resize opts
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
  if (useCache) {
    const hit = cvCache.get(i);
    if (hit && hit.bmpW >= targetW * 0.9) {
      cvCache.delete(i); cvCache.set(i, hit);
      return Promise.resolve(hit.cv);
    }
  }
  const key = `${i}:${Math.round(targetW)}:${V.rot}`;
  if (inflight.has(key)) return inflight.get(key);
  const p = (async () => {
    // cache writes must land on the book that asked for the decode
    const arc = archive;
    const bmp = await decodeAt(i, targetW);
    const cv = drawRotated(bmp, V.rot);
    if (bmp.close) bmp.close();
    if (useCache && arc === archive) {
      cvCache.delete(i);
      cvCache.set(i, { cv, bmpW: cv.width });
      while (cvCache.size > CANVAS_LRU) {
        // never blank a canvas that is still on screen
        let k = null;
        for (const key of cvCache.keys())
          if (!cvCache.get(key).cv.isConnected) { k = key; break; }
        if (k == null) k = cvCache.keys().next().value;
        cvCache.get(k).cv.width = 0;      // free the pixels
        cvCache.delete(k);
      }
    }
    return cv;
  })();
  inflight.set(key, p);
  // .finally would surface an unhandled rejection whenever a decode fails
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

export function preloadAround(idx) {
  if (S.layout === 'flow') return;
  for (const i of [idx + 1, idx + 2, idx - 1]) {
    if (i < 0 || i >= pages.length) continue;
    if (archive.getBlob) archive.getBlob(i).catch(() => {});
    ensureDims(i).then(() => renderPage(i, neededDecodeW(i))).catch(() => {});
  }
}
export async function ensureAllDims() {
  for (let i = 0; i < pages.length; i += 16)
    await Promise.all(
      Array.from({ length: Math.min(16, pages.length - i) }, (_, k) =>
        ensureDims(i + k).catch(() => {})));
}


export function resetDecode() {
  cvCache.forEach(r => r.cv.width = 0); cvCache.clear();
  dims.length = 0; inflight.clear();
}
