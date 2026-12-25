// decode.js - page dimensions, bitmap decode, canvas/blob caches
import { imageSize } from './archive.js';
import { currentArchive, fileKey, pages } from './book.js';
import { idb } from './idb.js';
import { settings } from './settings.js';
import { viewState, showGeneration } from './state.js';
import { $, MAX_DECODE_SIDE, toast } from './util.js';

const dims = [];           // natural {w,h} per page
const crops = [];          // trimmed margin per page as fractions {l,t,r,b}
export const canvasCache = new Map(); // idx -> {canvas, bitmapWidth} or {canvasList, bitmapWidth} for sliced pages
const decodeInflight = new Map();
const entryCanvases = entry => entry.canvasList || [entry.canvas];
const entryOnScreen = entry => entryCanvases(entry).some(canvas => canvas && canvas.isConnected);
const freeEntry = entry => entryCanvases(entry).forEach(canvas => { if (canvas) canvas.width = 0; });
const entryBytes = entry => entryCanvases(entry).reduce((total, canvas) => total + (canvas ? canvas.width * canvas.height * 4 : 0), 0);
let canvasBytes = 0;
function cacheDrop(key) {
  const entry = canvasCache.get(key);
  if (!entry) return;
  canvasBytes = Math.max(0, canvasBytes - (entry.bytes || entryBytes(entry)));
  freeEntry(entry);
  canvasCache.delete(key);
}
function cachePut(idx, entry) {
  if (canvasCache.has(idx)) cacheDrop(idx);
  entry.bytes = entryBytes(entry);
  canvasBytes += entry.bytes;
  canvasCache.set(idx, entry);
  const maxCanvases = settings.layout === 'flow' ? 36 : 14;
  const memScale = (navigator.deviceMemory || 4) < 4 ? 0.5 : 1;
  const capBytes = (settings.layout === 'flow' ? 160 : 80) * 1024 * 1024 * memScale;
  while (canvasCache.size > maxCanvases || canvasBytes > capBytes) {
    // never blank a canvas that is still on screen, and never free the
    // just-rendered entry before its caller has a chance to insert it
    let dropKey = null;
    for (const key of canvasCache.keys())
      if (key !== idx && !entryOnScreen(canvasCache.get(key))) { dropKey = key; break; }
    if (dropKey == null) break;
    cacheDrop(dropKey);
  }
}

// dims persist per file in idb: sniffing a big cbr means a full decompress
// per page, so pay it once ever instead of once per session
let dimsLoaded = null, dimsDirty = false;
function loadDims() {
  if (!dimsLoaded) {
    const bookFileKey = fileKey, archive = currentArchive;
    dimsLoaded = (async () => {
      try {
        const saved = JSON.parse(await idb.get('dim:' + bookFileKey) || 'null');
        if (archive !== currentArchive || bookFileKey !== fileKey || !Array.isArray(saved)) return;
        for (let idx = 0; idx < Math.min(saved.length, pages.length); idx++) {
          const pageDims = saved[idx];
          if (pageDims && Number.isFinite(pageDims.w) && Number.isFinite(pageDims.h) &&
              pageDims.w > 0 && pageDims.h > 0 && pageDims.w < 100000 && pageDims.h < 100000) {
            if (!Number.isInteger(pageDims.exif) || pageDims.exif < 1 || pageDims.exif > 8) delete pageDims.exif;
            dims[idx] = pageDims;
          }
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
      JSON.stringify(dims.map(pageDims => pageDims || null)));
  } catch { }
}
addEventListener('pagehide', () => { flushDims(); flushCrops(); });

// ---------- margin trim ----------

const NOCROP = { l: 0, t: 0, r: 0, b: 0 };
const cropOn = () => settings.crop === 'on';
let cropsLoaded = null, cropsDirty = false, cropFlushTimer = 0;
const cropInflight = new Map();
function loadCrops() {
  if (!cropsLoaded) {
    const bookFileKey = fileKey, archive = currentArchive;
    cropsLoaded = (async () => {
      try {
        const saved = JSON.parse(await idb.get('crop:' + bookFileKey) || 'null');
        if (archive !== currentArchive || bookFileKey !== fileKey || !saved || saved.v !== 1 || !Array.isArray(saved.a)) return;
        for (let idx = 0; idx < Math.min(saved.a.length, pages.length); idx++) {
          const crop = saved.a[idx];
          if (crop && [crop.l, crop.t, crop.r, crop.b].every(value => Number.isFinite(value) && value >= 0 && value < .4)) crops[idx] = crop;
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
    await idb.put('crop:' + fileKey, JSON.stringify({ v: 1, a: crops.map(crop => crop || null) }));
  } catch { }
}
// a margin is a run of rows or columns that all match the page's edge tone
function detectCropAt(source) {
  const width = source.width, height = source.height;
  if (width < 16 || height < 16) return NOCROP;
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(source, 0, 0);
  const pixels = ctx.getImageData(0, 0, width, height).data;
  canvas.width = 0;
  const luminance = (col, row) => { const offset = (row * width + col) * 4; return pixels[offset] * .299 + pixels[offset + 1] * .587 + pixels[offset + 2] * .114; };
  const edgeLums = [];
  for (let col = 0; col < width; col++) edgeLums.push(luminance(col, 0), luminance(col, height - 1));
  for (let row = 0; row < height; row++) edgeLums.push(luminance(0, row), luminance(width - 1, row));
  edgeLums.sort((a, b) => a - b);
  // the median edge tone stands in for the page's background color
  const bgLuminance = edgeLums[edgeLums.length >> 1], TOLERANCE = 28;
  const nearBg = value => Math.abs(value - bgLuminance) <= TOLERANCE;
  // art that runs off the edge has no margin to find
  if (edgeLums.filter(nearBg).length < edgeLums.length * .6) return NOCROP;
  const rowIsBg = (row, colStart, colEnd) => { let count = 0; for (let col = colStart; col < colEnd; col++) if (nearBg(luminance(col, row))) count++; return count >= (colEnd - colStart) * .985; };
  const colIsBg = (col, rowStart, rowEnd) => { let count = 0; for (let row = rowStart; row < rowEnd; row++) if (nearBg(luminance(col, row))) count++; return count >= (rowEnd - rowStart) * .985; };
  const maxRows = Math.floor(height * .35), maxCols = Math.floor(width * .35);
  let top = 0, bottom = 0, left = 0, right = 0;
  while (top < maxRows && rowIsBg(top, 0, width)) top++;
  while (bottom < maxRows && rowIsBg(height - 1 - bottom, 0, width)) bottom++;
  while (left < maxCols && colIsBg(left, top, height - bottom)) left++;
  while (right < maxCols && colIsBg(width - 1 - right, top, height - bottom)) right++;
  const toFrac = (px, total) => { const frac = px / total; return frac < .01 ? 0 : +frac.toFixed(4); };
  return { l: toFrac(left, width), t: toFrac(top, height), r: toFrac(right, width), b: toFrac(bottom, height) };
}
function detectCrop(source) {
  const longestSide = Math.max(source.width, source.height);
  if (longestSide <= 720) return detectCropAt(source);
  const downscale = 720 / longestSide;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(source.width * downscale));
  canvas.height = Math.max(1, Math.round(source.height * downscale));
  canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
  const detected = detectCropAt(canvas);
  canvas.width = 0;
  return detected;
}
export async function ensureCrop(idx) {
  const archive = currentArchive;
  await loadCrops();
  if (crops[idx]) return crops[idx];
  if (cropInflight.has(idx)) return cropInflight.get(idx);
  const job = (async () => {
    let crop = NOCROP;
    try {
      const bitmap = archive.bitmap ? await archive.bitmap(idx, 400) : await decodeAt(idx, 400, true, 0, null, archive);
      crop = detectCrop(bitmap);
      if (bitmap.close) bitmap.close();
    } catch { }
    if (archive === currentArchive) {
      crops[idx] = crop; cropsDirty = true;
      clearTimeout(cropFlushTimer); cropFlushTimer = setTimeout(flushCrops, 1500);
    }
    return crop;
  })();
  cropInflight.set(idx, job);
  const cleanup = () => { if (cropInflight.get(idx) === job) cropInflight.delete(idx); };
  job.then(cleanup, cleanup);
  return job;
}
const activeCrop = idx => {
  const crop = cropOn() && crops[idx];
  return crop && (crop.l || crop.t || crop.r || crop.b) ? crop : null;
};
export function cropCanvas(source, crop) {
  const srcX = Math.round(source.width * crop.l), srcY = Math.round(source.height * crop.t);
  const srcWidth = Math.max(1, Math.round(source.width * (1 - crop.l - crop.r)));
  const srcHeight = Math.max(1, Math.round(source.height * (1 - crop.t - crop.b)));
  const canvas = document.createElement('canvas');
  canvas.width = srcWidth; canvas.height = srcHeight;
  canvas.getContext('2d').drawImage(source, srcX, srcY, srcWidth, srcHeight, 0, 0, srcWidth, srcHeight);
  if (source.close) source.close();
  return canvas;
}

const dimInflight = new Map();
async function measureDims(idx, archive) {
  // a book switch mid-await must not let the old book write stale dims
  let measured;
  if (archive.pageDims) measured = await archive.pageDims(idx);
  else {
    let blob = archive.head ? await archive.head(idx, 65536) : await archive.getBlob(idx);
    measured = await imageSize(blob);
    if (!measured && archive.head) {
      // a 64KB slice can miss odd headers; retry with the full head window
      measured = await imageSize(await archive.head(idx, 262144));
    }
    if (!measured) {
      // imageSize cannot parse every format (avif, tiff) and a head slice
      // can be truncated mid-image; the bitmap fallback needs the full blob
      if (archive.head) blob = await archive.getBlob(idx);
      const bitmap = await createImageBitmap(blob);
      measured = { w: bitmap.width, h: bitmap.height };
      if (cropOn()) {
        await loadCrops();
        if (!crops[idx]) { crops[idx] = detectCrop(bitmap); cropsDirty = true; }
      }
      bitmap.close();
    }
  }
  if (!measured.w || !measured.h) throw new Error('Bad image');
  if (archive === currentArchive) { dims[idx] = measured; dimsDirty = true; }
  return measured;
}
export async function ensureDims(idx) {
  const archive = currentArchive;
  await loadDims();
  if (archive !== currentArchive) throw new Error('Book changed');
  if (dims[idx]) return dims[idx];
  if (dimInflight.has(idx)) return dimInflight.get(idx);
  const job = measureDims(idx, archive);
  dimInflight.set(idx, job);
  const cleanup = () => { if (dimInflight.get(idx) === job) dimInflight.delete(idx); };
  job.then(cleanup, cleanup);
  return job;
}

export function rotatedDims(idx) {
  let pageDims = dims[idx] || { w: 1200, h: 1800 };
  const crop = activeCrop(idx);
  if (crop) pageDims = { w: Math.max(1, Math.round(pageDims.w * (1 - crop.l - crop.r))), h: Math.max(1, Math.round(pageDims.h * (1 - crop.t - crop.b))) };
  return (viewState.rot % 180) ? { w: pageDims.h, h: pageDims.w } : pageDims;
}

function cropPixels(source, srcX, srcY, srcWidth, srcHeight) {
  srcX = Math.max(0, Math.min(source.width - 1, Math.round(srcX)));
  srcY = Math.max(0, Math.min(source.height - 1, Math.round(srcY)));
  srcWidth = Math.max(1, Math.min(source.width - srcX, Math.round(srcWidth)));
  srcHeight = Math.max(1, Math.min(source.height - srcY, Math.round(srcHeight)));
  const canvas = document.createElement('canvas');
  canvas.width = srcWidth; canvas.height = srcHeight;
  canvas.getContext('2d').drawImage(source, srcX, srcY, srcWidth, srcHeight, 0, 0, srcWidth, srcHeight);
  if (source.close) source.close();
  return canvas;
}
async function decodeSource(idx, spec, archive) {
  if (archive.decodeBitmap) {
    try { return await archive.decodeBitmap(idx, spec); }
    catch (error) { if (!error.workerUnsupported) throw error; }
  }
  const blob = await archive.getBlob(idx);
  const options = { resizeWidth: spec.renderWidth, resizeHeight: spec.renderHeight, resizeQuality: spec.lowQuality ? 'low' : 'high' };
  const scaleSource = source => {
    if (source.width === spec.renderWidth && source.height === spec.renderHeight) return source;
    const canvas = document.createElement('canvas');
    canvas.width = spec.renderWidth; canvas.height = spec.renderHeight;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = spec.lowQuality ? 'low' : 'high';
    let srcX = 0, srcY = 0, srcWidth = source.width, srcHeight = source.height;
    if (spec.hasCrop) {
      const alreadyCropped = source.width === spec.srcWidth && source.height === spec.srcHeight;
      if (!alreadyCropped) { srcX = spec.srcX; srcY = spec.srcY; }
      srcWidth = spec.srcWidth; srcHeight = spec.srcHeight;
    }
    ctx.drawImage(source, srcX, srcY, srcWidth, srcHeight, 0, 0, canvas.width, canvas.height);
    if (source.close) source.close(); else source.width = 0;
    return canvas;
  };
  try {
    const bitmap = spec.hasCrop ? await createImageBitmap(blob, spec.srcX, spec.srcY, spec.srcWidth, spec.srcHeight, options)
      : await createImageBitmap(blob, options);
    return scaleSource(bitmap);
  } catch {
    try {
      const bitmap = spec.hasCrop ? await createImageBitmap(blob, spec.srcX, spec.srcY, spec.srcWidth, spec.srcHeight)
        : await createImageBitmap(blob);
      return scaleSource(bitmap);
    } catch {
      const bitmap = await createImageBitmap(blob);   // browsers that lack resize opts
      return scaleSource(spec.hasCrop ? cropPixels(bitmap, spec.srcX, spec.srcY, spec.srcWidth, spec.srcHeight) : bitmap);
    }
  }
}

export async function decodeAt(idx, targetWidth, lowQuality, rotation = viewState.rot, crop = null, archive = currentArchive) {
  const naturalDims = dims[idx] || await ensureDims(idx);
  if (archive.bitmap) {
    const keptWidth = (rotation % 180)
      ? naturalDims.h * (crop ? 1 - crop.t - crop.b : 1)
      : naturalDims.w * (crop ? 1 - crop.l - crop.r : 1);
    // render the full page wide enough that the kept part lands at targetWidth
    const bitmap = await archive.bitmap(idx, targetWidth * naturalDims.w / keptWidth);
    return crop ? cropCanvas(bitmap, crop) : bitmap;
  }
  const srcX = crop ? Math.round(naturalDims.w * crop.l) : 0, srcY = crop ? Math.round(naturalDims.h * crop.t) : 0;
  const srcWidth = crop ? Math.max(1, Math.round(naturalDims.w * (1 - crop.l - crop.r))) : naturalDims.w;
  const srcHeight = crop ? Math.max(1, Math.round(naturalDims.h * (1 - crop.t - crop.b))) : naturalDims.h;
  // targetWidth is on-screen (rotated) space; scale against the rotated dims so
  // a quarter-turned page still decodes to the width it will display at
  const displayDims = (rotation % 180) ? { w: srcHeight, h: srcWidth } : { w: srcWidth, h: srcHeight };
  const decodeScale = Math.min(1, targetWidth / displayDims.w, MAX_DECODE_SIDE / displayDims.w, MAX_DECODE_SIDE / displayDims.h);
  // EXIF-oriented rasters reach the browser already transformed. Crop the
  // oriented bitmap here instead of sending pre-orientation crop rectangles
  // into createImageBitmap.
  if (crop && naturalDims.exif && naturalDims.exif !== 1) {
    const renderWidth = Math.max(8, Math.round(naturalDims.w * decodeScale));
    const renderHeight = Math.max(8, Math.round(naturalDims.h * decodeScale));
    const bitmap = await decodeSource(idx, { hasCrop: false, srcX: 0, srcY: 0, srcWidth: naturalDims.w, srcHeight: naturalDims.h, renderWidth, renderHeight, lowQuality }, archive);
    return cropPixels(bitmap, srcX * decodeScale, srcY * decodeScale, srcWidth * decodeScale, srcHeight * decodeScale);
  }
  const renderWidth = Math.max(8, Math.round(srcWidth * decodeScale));
  const renderHeight = Math.max(8, Math.round(srcHeight * decodeScale));
  return await decodeSource(idx, { hasCrop: !!crop, srcX, srcY, srcWidth: srcWidth, srcHeight: srcHeight, renderWidth, renderHeight, lowQuality }, archive);
}

export function drawRotated(bitmap, rotation) {
  if (!rotation && bitmap instanceof HTMLCanvasElement) return bitmap;
  const swap = rotation % 180 !== 0;
  const canvas = document.createElement('canvas');
  canvas.width = swap ? bitmap.height : bitmap.width;
  canvas.height = swap ? bitmap.width : bitmap.height;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate(rotation * Math.PI / 180);
  ctx.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2);
  return canvas;
}

function decodeWidthCap(idx, targetWidth, archive) {
  if (!dims[idx]) return targetWidth;
  const displayDims = rotatedDims(idx);
  if (!archive.vector) {
    const maxScale = Math.min(1, MAX_DECODE_SIDE / displayDims.w, MAX_DECODE_SIDE / displayDims.h);
    return Math.min(targetWidth, displayDims.w * maxScale, MAX_DECODE_SIDE);
  }
  const naturalDims = dims[idx];
  const maxScale = Math.min(archive.vectorMaxScale || 8, MAX_DECODE_SIDE / naturalDims.w, MAX_DECODE_SIDE / naturalDims.h);
  return Math.min(targetWidth, displayDims.w * maxScale, MAX_DECODE_SIDE);
}

export function renderPage(idx, targetWidth, useCache = true) {
  // capture rotation up front: the inflight key and the drawn pixels must agree,
  // and a mid-decode rotation must not write a stale-rotation canvas to the cache
  const rotation = viewState.rot, archive = currentArchive;
  // compare and key against what a decode could actually produce
  const wantWidth = archive ? decodeWidthCap(idx, targetWidth, archive) : targetWidth;
  const trimOn = cropOn();
  if (useCache) {
    const cached = canvasCache.get(idx);
    if (cached && cached.canvas && cached.trim === trimOn && cached.bitmapWidth >= wantWidth * 0.9 && cached.bitmapWidth <= wantWidth * 3) {
      canvasCache.delete(idx); canvasCache.set(idx, cached);
      return Promise.resolve(cached.canvas);
    }
  }
  const key = `${idx}:${Math.round(wantWidth)}:${rotation}:${trimOn ? 1 : 0}:${useCache ? 1 : 0}`;
  if (decodeInflight.has(key)) return decodeInflight.get(key);
  const job = (async () => {
    // cache writes must land on the book that asked for the decode
    const crop = trimOn ? await ensureCrop(idx) : null;
    const bitmap = await decodeAt(idx, wantWidth, false, rotation, crop && (crop.l || crop.t || crop.r || crop.b) ? crop : null, archive);
    const canvas = drawRotated(bitmap, rotation);
    if (bitmap.close && bitmap !== canvas) bitmap.close();
    if (useCache && archive === currentArchive && viewState.rot === rotation && cropOn() === trimOn)
      cachePut(idx, { canvas, bitmapWidth: canvas.width, trim: trimOn });
    return canvas;
  })();
  decodeInflight.set(key, job);
  // .finally would surface an unhandled rejection whenever a decode fails
  const cleanup = () => { if (decodeInflight.get(key) === job) decodeInflight.delete(key); };
  job.then(cleanup, cleanup);
  return job;
}

// webtoon: a page taller than the bitmap cap decodes as horizontal bands
// at display width, each band rotated on its own so the slices stack in
// order. returns a list of canvases, cached as one entry per page
export function slicePage(idx, targetWidth) {
  const rotation = viewState.rot, trimOn = cropOn();
  const wantWidth = currentArchive ? decodeWidthCap(idx, targetWidth, currentArchive) : targetWidth;
  const cached = canvasCache.get(idx);
  if (cached && cached.canvasList && cached.rotation === rotation && cached.trim === trimOn &&
      cached.bitmapWidth >= wantWidth * 0.9 && cached.bitmapWidth <= wantWidth * 3) {
    canvasCache.delete(idx); canvasCache.set(idx, cached);
    return Promise.resolve(cached.canvasList);
  }
  const key = `s${idx}:${Math.round(wantWidth)}:${rotation}:${trimOn ? 1 : 0}`;
  if (decodeInflight.has(key)) return decodeInflight.get(key);
  const job = (async () => {
    const archive = currentArchive;
    // pdf and other bitmap sources arrive already scaled and cannot be
    // source-cropped; a tall page there stays a single capped decode
    if (archive.bitmap) return [await renderPage(idx, wantWidth)];
    const naturalDims = dims[idx] || await ensureDims(idx);
    // EXIF rotation changes the source rectangle space, so band cropping is
    // not safe; one capped oriented render is better than reading the wrong bands
    if (naturalDims.exif && naturalDims.exif !== 1) return [await renderPage(idx, wantWidth)];
    const crop = trimOn ? await ensureCrop(idx) : null;
    const effectiveCrop = crop && (crop.l || crop.t || crop.r || crop.b) ? crop : null;
    const srcX = effectiveCrop ? Math.round(naturalDims.w * effectiveCrop.l) : 0, srcY = effectiveCrop ? Math.round(naturalDims.h * effectiveCrop.t) : 0;
    const srcWidth = effectiveCrop ? Math.max(1, Math.round(naturalDims.w * (1 - effectiveCrop.l - effectiveCrop.r))) : naturalDims.w;
    const srcHeight = effectiveCrop ? Math.max(1, Math.round(naturalDims.h * (1 - effectiveCrop.t - effectiveCrop.b))) : naturalDims.h;
    const swapAxes = rotation % 180 !== 0;
    const displayWidth = swapAxes ? srcHeight : srcWidth, displayHeight = swapAxes ? srcWidth : srcHeight;
    const decodeScale = Math.min(1, wantWidth / displayWidth);
    const bands = [];
    for (let bandTop = 0; bandTop < displayHeight; bandTop += MAX_DECODE_SIDE) {
      const bandHeight = Math.min(displayHeight - bandTop, MAX_DECODE_SIDE);
      // the display-space band mapped back into the cropped source box
      let bandSrcX, bandSrcY, bandSrcW, bandSrcH;
      if (!swapAxes) { bandSrcX = srcX; bandSrcY = srcY + (rotation === 180 ? displayHeight - bandTop - bandHeight : bandTop); bandSrcW = srcWidth; bandSrcH = bandHeight; }
      else if (rotation === 90) { bandSrcX = srcX + bandTop; bandSrcY = srcY; bandSrcW = bandHeight; bandSrcH = srcHeight; }
      else { bandSrcX = srcX + srcWidth - bandTop - bandHeight; bandSrcY = srcY; bandSrcW = bandHeight; bandSrcH = srcHeight; }
      const outWidth = Math.max(8, Math.round(bandSrcW * decodeScale)), outHeight = Math.max(8, Math.round(bandSrcH * decodeScale));
      const bitmap = await decodeSource(idx, { hasCrop: true, srcX: bandSrcX, srcY: bandSrcY, srcWidth: bandSrcW, srcHeight: bandSrcH,
        renderWidth: outWidth, renderHeight: outHeight, lowQuality: false }, archive);
      const canvas = drawRotated(bitmap, rotation);
      if (bitmap.close && bitmap !== canvas) bitmap.close();
      bands.push(canvas);
      // a book switch mid-decode must not cache pixels under the new book
      if (archive !== currentArchive) { bands.forEach(band => band.width = 0); return bands; }
    }
    if (archive === currentArchive && viewState.rot === rotation && cropOn() === trimOn)
      cachePut(idx, { canvasList: bands, bitmapWidth: bands[0].width, trim: trimOn, rotation });
    return bands;
  })();
  decodeInflight.set(key, job);
  const cleanup = () => { if (decodeInflight.get(key) === job) decodeInflight.delete(key); };
  job.then(cleanup, cleanup);
  return job;
}

export function fillCanvas(placeholder, idx, wantWidth, generation) {
  renderPage(idx, wantWidth).then(canvas => {
    if ((generation != null && generation !== showGeneration) || !placeholder.isConnected) return;
    placeholder.replaceWith(canvas);
    canvas.className = 'page';
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', `Page ${idx + 1}`);
    canvas.style.width = placeholder.style.width;
    canvas.style.height = placeholder.style.height;
    canvas.style.borderRadius = placeholder.style.borderRadius;
    // flip layers can hand us a reused canvas with leftover inline styles
    canvas.style.transform = canvas.style.transformOrigin =
      canvas.style.marginLeft = canvas.style.marginTop = '';
    canvas.dataset.i = idx;
  }).catch(error => {
    if ((generation != null && generation !== showGeneration) || !placeholder.isConnected) return;
    toast(`Page ${idx + 1}: ${error.message}`);
    // draw a visible failure marker so the stage is not left blank
    const ctx = placeholder.getContext('2d');
    placeholder.width = 480; placeholder.height = 640;
    const bodyCss = getComputedStyle(document.body);
    ctx.fillStyle = bodyCss.getPropertyValue('--cardbg').trim() || '#181818';
    ctx.fillRect(0, 0, 480, 640);
    ctx.fillStyle = bodyCss.getPropertyValue('--dim').trim() || '#999';
    ctx.font = '20px system-ui';
    ctx.textAlign = 'center';
    ctx.fillText(`Page ${idx + 1} failed`, 240, 320);
  });
}

export function preloadAround(idx, widthFor) {
  if (settings.layout === 'flow') return;
  for (const neighborIdx of [idx + 1, idx + 2, idx - 1]) {
    if (neighborIdx < 0 || neighborIdx >= pages.length) continue;
    if (currentArchive.getBlob && !currentArchive.decodeBitmap) currentArchive.getBlob(neighborIdx).catch(() => {});
    ensureDims(neighborIdx).then(() => renderPage(neighborIdx, widthFor(neighborIdx))).catch(() => {});
  }
}
// a full pass over a big cbr is slow; say so instead of looking frozen
const indexBadge = $('idxbadge');
let indexRuns = 0, indexShowTimer = 0;
export async function ensureAllDims() {
  const archive = currentArchive, pageCount = pages.length, trimOn = cropOn();
  const runId = ++indexRuns;
  const total = trimOn ? pageCount * 2 : pageCount;
  let done = 0;
  const updateBadge = () => { if (runId === indexRuns) indexBadge.textContent = `Indexing pages ${done}/${total}`; };
  const waitIdle = () => new Promise(resolve => {
    if ('requestIdleCallback' in window) requestIdleCallback(() => resolve(), { timeout: 160 });
    else setTimeout(resolve, 24);
  });
  clearTimeout(indexShowTimer);
  indexShowTimer = setTimeout(() => { if (runId === indexRuns && currentArchive === archive) { updateBadge(); indexBadge.classList.add('on'); } }, 300);
  try {
    // zip heads serialize in the worker; solid archives get a smaller pool
    // because every miss can mean a full extraction
    let next = 0;
    const concurrency = Math.max(1, Math.min(archive.indexConcurrency || 4, pageCount));
    const workers = Array.from({ length: concurrency }, async () => {
      while (next < pageCount) {
        if (currentArchive !== archive || runId !== indexRuns) return;
        const idx = next++;
        await ensureDims(idx).catch(() => {})
          .then(() => { done++; updateBadge(); if (done % 20 === 0) flushDims(); });
        await new Promise(resolve => setTimeout(resolve, 0));
      }
    });
    await Promise.all(workers);
    await flushDims();
    if (trimOn) {
      // crop detection is lower priority than dimensions: visible pages are
      // already done by show(), then the rest fills in one page at a time
      const currentIdx = viewState.idx;
      const order = Array.from({ length: pageCount }, (_, idx) => idx)
        .sort((a, b) => Math.abs(a - currentIdx) - Math.abs(b - currentIdx));
      for (const idx of order) {
        if (currentArchive !== archive || runId !== indexRuns || !cropOn()) return;
        await ensureCrop(idx).catch(() => {});
        done++; updateBadge();
        await waitIdle();
      }
      await flushCrops();
    }
  } finally {
    if (runId === indexRuns) { clearTimeout(indexShowTimer); indexBadge.classList.remove('on'); }
  }
}


export function resetDecode() {
  canvasCache.forEach(freeEntry); canvasCache.clear(); canvasBytes = 0;
  dims.length = 0; decodeInflight.clear(); dimInflight.clear();
  dimsLoaded = null; dimsDirty = false;
  crops.length = 0; cropInflight.clear();
  cropsLoaded = null; cropsDirty = false; clearTimeout(cropFlushTimer);
  indexRuns++; clearTimeout(indexShowTimer); indexBadge.classList.remove('on');
}

// cached canvases hold the old framing; drop them before relayout
export function resetCanvases() {
  canvasCache.forEach(freeEntry); canvasCache.clear(); canvasBytes = 0;
}
