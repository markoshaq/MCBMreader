// thumbs.js - page slider, hover preview, all-pages grid

// Chromium animates the thumb gliding to a rail click. Handle seeks ourselves
// so the thumb snaps, and keep press-drag working since native handling is off.
import { actions } from './actions.js';
import { currentArchive, fileKey, pages } from './book.js';
import { cropCanvas, canvasCache, decodeAt, drawRotated, ensureCrop, ensureDims, rotatedDims } from './decode.js';
import { idb } from './idb.js';
import { pairOf, pairs, spreadIndices, spreadMode } from './layout.js';
import { settings } from './settings.js';
import { viewState, bookmarks } from './state.js';
import { $, modalInert, slider, trapTab } from './util.js';

function sliderSeek(event) {
  const rect = slider.getBoundingClientRect();
  let frac = (event.clientX - rect.left) / rect.width;
  if (settings.dir === 'rtl') frac = 1 - frac;
  frac = Math.max(0, Math.min(1, frac));
  let idx = Math.round(frac * (pages.length - 1));
  // double layout turns spreads, not pages: snap the seek to a spread's
  // first page so adjacent stops do not land on the same spread
  if (spreadMode() && pairs) idx = pairs[pairOf[idx]][0];
  if (+slider.value !== idx) {
    slider.value = idx;
    slider.dispatchEvent(new Event('input'));
  }
}
slider.addEventListener('pointerdown', event => {
  if (!pages.length || slider.disabled || event.button !== 0) return;
  event.preventDefault();
  try { slider.setPointerCapture(event.pointerId); } catch { }
  slider.focus({ focusVisible: false });
  const fromIdx = viewState.idx;
  sliderSeek(event);
  const handleMove = event => sliderSeek(event);
  const handleUp = event => {
    actions.pushHist(fromIdx, viewState.idx);
    removeEventListener('pointermove', handleMove);
    removeEventListener('pointerup', handleUp);
    removeEventListener('pointercancel', handleUp);
    // touch has no pointerleave: drop the preview on release
    if (event.pointerType === 'touch') { hideThumb(); hoverTick = -1; drawTicks(); }
    slider.blur();   // a focused slider swallows letter shortcuts and mis-steps RTL arrows
  };
  addEventListener('pointermove', handleMove);
  addEventListener('pointerup', handleUp);
  addEventListener('pointercancel', handleUp);
});

// per-page tick marks on the slider rail
const ticksCv = $('ticks');
let hoverTick = -1;
function paintTicks() {
  const railWidth = slider.clientWidth;
  const ctx = ticksCv.getContext('2d');
  const pixelRatio = devicePixelRatio || 1;
  ticksCv.width = Math.max(1, Math.round(railWidth * pixelRatio));
  ticksCv.height = 8 * pixelRatio;
  ctx.scale(pixelRatio, pixelRatio);
  const pageCount = pages.length;
  if (!railWidth) return;
  const bodyCss = getComputedStyle(document.body);
  // the input's own track is transparent; the rail lives here so the
  // thumb, painted above this canvas, covers whatever it passes
  ctx.fillStyle = bodyCss.getPropertyValue('--line').trim() || '#6e6e6e';
  ctx.fillRect(0, 2, railWidth, 4);
  if (pageCount < 2) return;
  const inset = 5, span = railWidth - inset * 2;   // matches thumb travel range
  const tickXPos = idx => inset + (settings.dir === 'rtl' ? 1 - idx / (pageCount - 1) : idx / (pageCount - 1)) * span;
  ctx.fillStyle = bodyCss.getPropertyValue('--dim').trim() || '#8a8a8a';
  const tickStep = Math.max(1, Math.ceil(pageCount / span));
  for (let idx = 0; idx < pageCount; idx += tickStep)
    ctx.fillRect(Math.round(tickXPos(idx)) - .5, 1, 1, 6);
  ctx.fillRect(2, 0, 3, 8);
  ctx.fillRect(railWidth - 5, 0, 3, 8);
  ctx.fillStyle = bodyCss.getPropertyValue('--acc').trim() || '#ef4444';
  for (const pageIdx of bookmarks) {
    if (pageIdx >= pageCount) continue;
    ctx.fillRect(tickXPos(pageIdx) - 1.5, 0, 3, 8);
  }
  if (hoverTick >= 0 && hoverTick < pageCount) {
    ctx.fillRect(tickXPos(hoverTick) - 1.5, 0, 3, 8);
  }
}
let ticksFrame = 0;
export function drawTicks() {
  if (ticksFrame) return;
  ticksFrame = requestAnimationFrame(() => { ticksFrame = 0; paintTicks(); });
}
new ResizeObserver(drawTicks).observe(slider);

// thumbnail preview while hovering the page slider
const thumbEl = $('thumb'), thumbCanvas = thumbEl.querySelector('canvas');
const thumbLabel = thumbEl.querySelector('.tl');
const thumbCache = new Map();
let thumbReq = 0;
export function hideThumb() { thumbEl.classList.remove('on'); }
function placeThumb(clientX) {
  const thumbW = thumbEl.offsetWidth;
  thumbEl.style.left = Math.max(4, Math.min(innerWidth - thumbW - 4, clientX - thumbW / 2)) + 'px';
}
function drawThumbGrp(canvasList) {
  const ordered = settings.dir === 'rtl' && canvasList.length > 1 ? [...canvasList].reverse() : canvasList;
  const drawHeight = Math.min(THUMB_MAX_HEIGHT, Math.max(...ordered.map(canvas => canvas.height)));
  thumbCanvas.height = drawHeight;
  thumbCanvas.width = ordered.reduce((total, canvas) => total + Math.round(canvas.width * drawHeight / canvas.height), 0);
  const ctx = thumbCanvas.getContext('2d');
  let xOffset = 0;
  for (const canvas of ordered) {
    const drawWidth = canvas.width * drawHeight / canvas.height;
    ctx.drawImage(canvas, xOffset, 0, drawWidth, drawHeight);
    xOffset += drawWidth;
  }
}
// size the placeholder exactly like drawThumbGrp will: cached pages use
// their real canvas dims, cold pages decode at THUMB_DECODE_WIDTH so width x THUMB_DECODE_WIDTH*h/w
function blankThumb(spreadPages) {
  const placeholderSizes = spreadPages.map(idx => {
    const cached = thumbCache.get(idx) || canvasCache.get(idx);
    const usableCanvas = cached && (cached.canvas || (cached.width ? cached : null));
    if (usableCanvas && usableCanvas.width) return { w: usableCanvas.width, h: usableCanvas.height };
    const dims = rotatedDims(idx), fitScale = Math.min(1, THUMB_DECODE_WIDTH / dims.w);
    return { w: Math.max(8, Math.round(dims.w * fitScale)), h: Math.max(8, Math.round(dims.h * fitScale)) };
  });
  const drawHeight = Math.min(THUMB_MAX_HEIGHT, Math.max(...placeholderSizes.map(size => size.h)));
  const drawWidth = Math.max(8, placeholderSizes.reduce((total, size) => total + Math.round(size.w * drawHeight / size.h), 0));
  thumbCanvas.width = drawWidth; thumbCanvas.height = drawHeight;
  const ctx = thumbCanvas.getContext('2d');
  ctx.fillStyle = getComputedStyle(document.body).getPropertyValue('--cardbg').trim() || '#111';
  ctx.fillRect(0, 0, drawWidth, drawHeight);
}
const thumbPending = new Map();
// a few decodes at a time: the first thumbs land fast and the grid fills
// progressively, instead of 40 jobs competing and finishing in one pile
let thumbActive = 0;
const thumbQueue = [];
function pumpThumbs() {
  while (thumbActive < THUMB_PARALLEL && thumbQueue.length) {
    thumbActive++;
    thumbQueue.shift().run();
  }
}
function cancelThumbs() {
  ++prefetchGeneration;
  for (const job of thumbQueue.splice(0)) job.cancel();
}
const thumbKey = idx => `t:${fileKey}:${idx}`;
let prefetchGeneration = 0;
const PREFETCH_THUMBS = 160, PERSIST_THUMBS = 240;
const THUMB_DECODE_WIDTH = 96, THUMB_MAX_HEIGHT = 160, THUMB_CACHE_MAX = 24, THUMB_PARALLEL = 6, THUMB_DEBOUNCE_MS = 60;
const idleTick = () => new Promise(resolve => {
  if ('requestIdleCallback' in window) requestIdleCallback(() => resolve(), { timeout: 220 });
  else setTimeout(resolve, 60);
});
// warm nearby thumbs in idle time; far pages still decode when the grid needs them
export async function prefetchThumbs() {
  const generation = ++prefetchGeneration, archive = currentArchive, centerIdx = viewState.idx;
  await new Promise(resolve => setTimeout(resolve, 2500));
  const order = Array.from({ length: pages.length }, (_, idx) => idx)
    .sort((a, b) => Math.abs(a - centerIdx) - Math.abs(b - centerIdx))
    .slice(0, PREFETCH_THUMBS);
  for (const idx of order) {
    if (generation !== prefetchGeneration || currentArchive !== archive) return;
    while (thumbQueue.length || thumbActive) {
      await new Promise(resolve => setTimeout(resolve, 400));
      if (generation !== prefetchGeneration || currentArchive !== archive) return;
    }
    try { await thumbFor(idx); } catch { }
    await idleTick();
  }
}
let quotaOk = true, quotaAt = 0;
async function thumbStorageOk() {
  if (!navigator.storage || !navigator.storage.estimate) return true;
  const now = Date.now();
  if (now - quotaAt < 30000) return quotaOk;
  try {
    const estimate = await navigator.storage.estimate();
    quotaAt = now;
    quotaOk = !estimate.quota || (estimate.usage / estimate.quota < .85 && estimate.usage < 120 * 1024 * 1024);
  } catch { }
  return quotaOk;
}
export function thumbFor(idx) {
  const cached = thumbCache.get(idx) || canvasCache.get(idx);
  const usableCanvas = cached && (cached.canvas || (cached.width ? cached : null));
  if (usableCanvas) return Promise.resolve(usableCanvas);
  if (thumbPending.has(idx)) return thumbPending.get(idx);
  // bind the job to the book that enqueued it: fileKey decides staleness,
  // not showGeneration, so page turns under an open grid don't zero out decodes
  const bookFileKey = fileKey, key = thumbKey(idx);
  const job = new Promise((resolve, reject) => {
    thumbQueue.push({
      cancel: () => reject(new Error('cancelled')),
      run: async () => {
        const rotation = viewState.rot;
        try {
          // persisted thumbs make the grid instant on revisits
          let bitmap = null, persisted = false;
          try {
            const blob = await idb.get(key, 'thumbs');
            if (blob) { bitmap = await createImageBitmap(blob); persisted = true; }
          } catch { }
          if (!bitmap) {
            await ensureDims(idx);
            // thumbs decode tiny and fast-quality; they only preview, never display full
            bitmap = await decodeAt(idx, THUMB_DECODE_WIDTH, true, 0);
          }
          let canvas = drawRotated(bitmap, 0);
          if (bitmap.close) bitmap.close();
          // the stored thumb is always the full page; trimming happens per view
          if (!persisted) canvas.toBlob(async blob => {
            // thumbs are only worth persisting for books that can be reopened
            if (blob && bookFileKey === fileKey && idx < PERSIST_THUMBS && await thumbStorageOk())
              idb.put(key, blob, 'thumbs').catch(() => { });
          }, 'image/jpeg', .75);
          if (settings.crop === 'on' && bookFileKey === fileKey) {
            const crop = await ensureCrop(idx);
            if (crop.l || crop.t || crop.r || crop.b) canvas = cropCanvas(canvas, crop);
          }
          if (rotation) canvas = drawRotated(canvas, rotation);
          if (rotation !== viewState.rot) throw new Error('stale rotation');
          if (bookFileKey === fileKey) {
            thumbCache.set(idx, canvas);
            while (thumbCache.size > THUMB_CACHE_MAX) {
              const oldestKey = thumbCache.keys().next().value;
              thumbCache.get(oldestKey).width = 0;
              thumbCache.delete(oldestKey);
            }
          } else canvas.width = 0;   // book changed mid-decode; index now points elsewhere
          resolve(canvas);
        } catch (error) { reject(error); }
        finally { thumbActive--; pumpThumbs(); }
      },
    });
    pumpThumbs();
  });
  thumbPending.set(idx, job);
  // .finally would surface an unhandled rejection on cancel; only drop the
  // entry if it is still this job's, a newer book may have queued its own
  const cleanup = () => { if (thumbPending.get(idx) === job) thumbPending.delete(idx); };
  job.then(cleanup, cleanup);
  return job;
}
async function showThumb(idx, clientX) {
  const reqId = ++thumbReq;
  try {
    const canvasList = await Promise.all(spreadIndices(idx).map(thumbFor));
    if (reqId !== thumbReq) return;
    drawThumbGrp(canvasList);
    placeThumb(clientX);
  } catch {
    if (reqId === thumbReq) hideThumb();
  }
}
let thumbTimer = 0, thumbX = 0;
slider.addEventListener('pointermove', event => {
  if (!pages.length) return;
  thumbX = event.clientX;
  const rect = slider.getBoundingClientRect();
  let frac = (thumbX - rect.left) / rect.width;
  if (settings.dir === 'rtl') frac = 1 - frac;
  const idx = Math.max(0, Math.min(pages.length - 1,
    Math.round(frac * (pages.length - 1))));
  // instant feedback: cached thumb or black placeholder, decode debounces
  ++thumbReq;
  thumbEl.classList.add('on');
  const spreadPages = spreadIndices(idx);
  thumbLabel.textContent = spreadPages.length > 1
    ? `Pages ${Math.min(...spreadPages) + 1}-${Math.max(...spreadPages) + 1}`
    : 'Page ' + (idx + 1);
  const allCached = spreadPages.every(pageIdx => thumbCache.has(pageIdx));
  if (allCached) drawThumbGrp(spreadPages.map(pageIdx => thumbCache.get(pageIdx))); else blankThumb(spreadPages);
  placeThumb(thumbX);
  hoverTick = idx;
  drawTicks();
  clearTimeout(thumbTimer);
  if (!allCached)
    thumbTimer = setTimeout(() => showThumb(idx, thumbX), THUMB_DEBOUNCE_MS);
});
slider.addEventListener('pointerleave', () => {
  clearTimeout(thumbTimer);
  hideThumb();
  hoverTick = -1;
  drawTicks();
});

// all-pages grid: one grid per row of spreads, but only rows near the
// viewport are mounted; spacer divs keep the scroll height honest so a
// 2000-page book does not mean 2000 live buttons
export const gridEl = $('grid'), gridWrap = gridEl.querySelector('.gridwrap');
const gridXButton = $('btnGridX');
const topSpacer = document.createElement('div'), botSpacer = document.createElement('div');
const gridState = { items: [], rows: [], columnCount: 0, fromRow: -1, toRow: -1, resizer: null, focusIdx: -1 };
let gridIO = null, gridPrevFocus = null, gridScrollFrame = 0;
let gridRowHeight = 0, gridPitch = 0, gridColWidth = 0, gridWrapWidth = 0;
const GRID_COL_MIN = 110, GRID_GAP = 12, GRID_ROWGAP = 16, GRID_OVERSCAN = 8;
// the close button is fixed to the viewport; push it clear of the grid's
// scrollbar, which only takes layout space on non-overlay scrollbars
export function placeGridXButton() {
  gridXButton.style.right =
    `calc(max(12px, env(safe-area-inset-right)) + ${gridEl.offsetWidth - gridEl.clientWidth}px)`;
}
const gridColCount = width => Math.max(1, Math.floor((width + GRID_GAP) / (GRID_COL_MIN + GRID_GAP)));

// css grid sparse flow packs rows left to right and never backtracks, so a
// span-2 cell that does not fit closes the row and leaves at most one hole
function buildGrid() {
  const currentSpreadIndices = spreadIndices(viewState.idx);
  const grouped = spreadMode() && pairs;
  const wrapWidth = gridWrap.clientWidth || Math.max(0, gridEl.clientWidth - 32) || 800;
  const columnCount = gridColCount(wrapWidth);
  const items = [], rows = [];
  let currentRow = null, column = 0;
  for (let idx = 0; idx < pages.length;) {
    const spread = grouped ? pairs[pairOf[idx]] : [idx];
    const dims = rotatedDims(spread[0]);
    const isPair = spread.length > 1;
    const colSpan = Math.min(isPair || (grouped && dims.w > dims.h) ? 2 : 1, columnCount);
    if (!currentRow || colSpan > columnCount - column) { currentRow = []; rows.push(currentRow); column = 0; }
    const item = { spread, isPair, wide: colSpan === 2, colSpan, idx: items.length,
      isCurrent: spread.some(pageIdx => currentSpreadIndices.includes(pageIdx)), rowIdx: rows.length - 1, colIdx: column };
    currentRow.push(item); items.push(item); column += colSpan;
    idx += spread.length;
  }
  gridState.items = items; gridState.rows = rows; gridState.columnCount = columnCount;
  gridWrapWidth = gridWrap.clientWidth || wrapWidth;
  gridColWidth = (gridWrapWidth - (columnCount - 1) * GRID_GAP) / columnCount;
}

function buildCell(item) {
  const spread = item.spread;
  const btn = document.createElement('button');
  btn.className = 'gcell' + (item.wide ? ' wide' : '') + (item.isPair ? ' multi' : '') +
    (item.isCurrent ? ' cur' : '');
  btn.dataset.i = spread.join(',');
  btn.dataset.idx = item.idx;
  btn.title = spread.map(idx => pages[idx]).join(', ');
  const first = Math.min(...spread) + 1, last = Math.max(...spread) + 1;
  btn.innerHTML = `<span class="gt"></span><span class="gl">${first === last ? 'Page ' + first : `Pages ${first}-${last}`}</span>`;
  btn.onclick = () => {
    closeGrid();
    actions.jump(spread[0]);
  };
  return btn;
}

function setSpacers(fromRow, toRow) {
  topSpacer.style.height = fromRow * gridPitch + 'px';
  botSpacer.style.height = (gridState.rows.length - toRow) * gridPitch + 'px';
}
function mountWindow(fromRow, toRow) {
  fromRow = Math.max(0, Math.min(fromRow, gridState.rows.length));
  toRow = Math.max(fromRow, Math.min(toRow, gridState.rows.length));
  const same = fromRow === gridState.fromRow && toRow === gridState.toRow;
  gridState.fromRow = fromRow; gridState.toRow = toRow;
  setSpacers(fromRow, toRow);
  if (same) return;
  const rowEls = [];
  for (let rowIdx = fromRow; rowIdx < toRow; rowIdx++) {
    const rowEl = document.createElement('div');
    rowEl.className = 'grow';
    for (const item of gridState.rows[rowIdx]) rowEl.appendChild(buildCell(item));
    rowEls.push(rowEl);
  }
  gridWrap.replaceChildren(topSpacer, ...rowEls, botSpacer);
  gridIO.disconnect();
  gridWrap.querySelectorAll('.gcell').forEach(btn => gridIO.observe(btn));
  // a rebuild drops the focused button; hand focus back to the same page
  const focusIdx = gridState.focusIdx;
  if (focusIdx >= 0 && focusIdx < gridState.items.length && !gridEl.contains(document.activeElement)) {
    const focusBtn = gridWrap.querySelector(`.gcell[data-idx="${focusIdx}"]`);
    if (focusBtn) focusBtn.focus({ preventScroll: true });
  }
}
function visibleRows() {
  const fromRow = Math.max(0, Math.floor(gridEl.scrollTop / gridPitch) - GRID_OVERSCAN);
  const toRow = Math.min(gridState.rows.length,
    Math.ceil((gridEl.scrollTop + gridEl.clientHeight) / gridPitch) + GRID_OVERSCAN);
  return [fromRow, toRow];
}
function syncWindow(force) {
  if (!gridPitch || !gridState.rows.length) return;
  const [fromRow, toRow] = visibleRows();
  if (!force && fromRow >= gridState.fromRow + 2 && toRow <= gridState.toRow - 2) return;
  mountWindow(fromRow, toRow);
}
function onGridScroll() {
  if (gridScrollFrame) return;
  gridScrollFrame = requestAnimationFrame(() => { gridScrollFrame = 0; syncWindow(); });
}
function measureGrid() {
  const rowEl = gridWrap.querySelector('.grow');
  if (rowEl) {
    gridRowHeight = rowEl.offsetHeight;
    gridPitch = gridRowHeight + GRID_ROWGAP;
  }
  gridWrapWidth = gridWrap.clientWidth || gridWrapWidth;
  gridColWidth = (gridWrapWidth - (gridState.columnCount - 1) * GRID_GAP) / gridState.columnCount;
  setSpacers(gridState.fromRow, gridState.toRow);
}
function rebuildGrid() {
  buildGrid();
  gridState.fromRow = gridState.toRow = -1;
  syncWindow(true);
  measureGrid();
}
function onGridResize() {
  const cols = gridColCount(gridWrap.clientWidth || Math.max(0, gridEl.clientWidth - 32) || 800);
  if (cols === gridState.columnCount) { measureGrid(); return; }
  rebuildGrid();
}
// virtual geometry for arrow-key nav: same scoring as before but computed
// from row/col instead of reading rects, so unmounted cells still navigate
function cellCenter(item) {
  const cellWidth = item.colSpan * gridColWidth + (item.colSpan - 1) * GRID_GAP;
  return { x: item.colIdx * (gridColWidth + GRID_GAP) + cellWidth / 2, y: item.rowIdx * gridPitch + gridRowHeight / 2 };
}
function gridFocus(idx) {
  const item = gridState.items[idx];
  if (!item || !gridPitch) return;
  const targetTop = Math.max(0, item.rowIdx * gridPitch - (gridEl.clientHeight - gridRowHeight) / 2);
  if (Math.abs(gridEl.scrollTop - targetTop) > 1) gridEl.scrollTop = targetTop;
  syncWindow(true);
  const btn = gridEl.querySelector(`.gcell[data-idx="${idx}"]`);
  if (btn) btn.focus({ preventScroll: true });
}
export function gridKey(event) {
  const items = gridState.items;
  if (!items.length) return;
  const key = event.key;
  let target = -1;
  if (key === 'Home') target = 0;
  else if (key === 'End') target = items.length - 1;
  else if (key === 'PageDown' || key === 'PageUp') {
    gridEl.scrollBy({ top: (key === 'PageDown' ? 1 : -1) * gridEl.clientHeight * .85 });
  } else if (/^Arrow/.test(key)) {
    const activeEl = document.activeElement;
    let idx = NaN;
    if (activeEl && activeEl.dataset && activeEl.dataset.idx !== undefined) idx = +activeEl.dataset.idx;
    if (!Number.isInteger(idx) || idx < 0 || idx >= items.length) idx = gridState.focusIdx;
    const curIdx = Number.isInteger(idx) && idx >= 0 && idx < items.length ? idx : -1;
    if (curIdx < 0) target = 0;
    else {
      const center = cellCenter(items[curIdx]);
      const centerX = center.x, centerY = center.y;
      const dirX = key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0;
      const dirY = key === 'ArrowUp' ? -1 : key === 'ArrowDown' ? 1 : 0;
      let bestScore = Infinity;
      for (let candidateIdx = 0; candidateIdx < items.length; candidateIdx++) {
        if (candidateIdx === curIdx) continue;
        const otherCenter = cellCenter(items[candidateIdx]);
        const otherX = otherCenter.x, otherY = otherCenter.y;
        if (dirX < 0 && otherX >= centerX - 2) continue;
        if (dirX > 0 && otherX <= centerX + 2) continue;
        if (dirY < 0 && otherY >= centerY - 2) continue;
        if (dirY > 0 && otherY <= centerY + 2) continue;
        const major = dirX ? Math.abs(otherX - centerX) : Math.abs(otherY - centerY);
        const minor = dirX ? Math.abs(otherY - centerY) : Math.abs(otherX - centerX);
        const score = major + minor * 3;
        if (score < bestScore) { bestScore = score; target = candidateIdx; }
      }
    }
  }
  if (target >= 0) gridFocus(target);
  if (key !== 'Enter' && key !== ' ') event.preventDefault();
}
export function openGrid() {
  if (!pages.length || gridEl.classList.contains('on')) return;
  gridPrevFocus = document.activeElement;
  gridEl.classList.add('on');
  $('btnGrid').setAttribute('aria-expanded', 'true');
  modalInert(true);
  placeGridXButton();
  gridEl.scrollTop = 0;
  gridIO && gridIO.disconnect();
  gridIO = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const cell = entry.target;
      cell.dataset.on = entry.isIntersecting ? '1' : '';
      if (!entry.isIntersecting) {
        // hidden grid canvases are backing-store memory, not just DOM nodes
        for (const canvas of cell.querySelectorAll('.gt canvas')) canvas.width = 0;
        cell.querySelector('.gt').replaceChildren();
        continue;
      }
      const spread = cell.dataset.i.split(',').map(Number);
      Promise.all(spread.map(thumbFor)).then(canvasList => {
        if (!cell.isConnected || cell.dataset.on !== '1') return;
        if (canvasList.length > 1 && settings.dir === 'rtl') canvasList.reverse();
        const frag = document.createDocumentFragment();
        for (const canvas of canvasList) {
          const thumb = document.createElement('canvas');
          thumb.height = 340;
          thumb.width = Math.max(8, Math.round(340 * canvas.width / canvas.height));
          thumb.getContext('2d').drawImage(canvas, 0, 0, thumb.width, thumb.height);
          frag.appendChild(thumb);
        }
        cell.querySelector('.gt').replaceChildren(frag);
      }).catch(() => {});
    }
  }, { root: gridEl, rootMargin: '100%' });
  buildGrid();
  // spacer math needs a pitch before the first row is measured
  gridPitch = 204; gridRowHeight = 190;
  const curItem = gridState.items.find(item => item.isCurrent);
  const curRow = curItem ? curItem.rowIdx : 0;
  mountWindow(Math.max(0, curRow - 4), Math.min(gridState.rows.length, curRow + 16));
  measureGrid();
  const targetTop = Math.max(0, curRow * gridPitch - (gridEl.clientHeight - gridRowHeight) / 2);
  if (Math.abs(gridEl.scrollTop - targetTop) > 1) gridEl.scrollTop = targetTop;
  syncWindow(true);
  const btn = gridEl.querySelector(curItem ? `.gcell[data-idx="${curItem.idx}"]` : '.gcell');
  if (btn) btn.focus({ preventScroll: true });
  gridEl.addEventListener('scroll', onGridScroll);
  gridState.resizer = new ResizeObserver(onGridResize);
  gridState.resizer.observe(gridEl);
}
export function closeGrid() {
  if (!gridEl.classList.contains('on')) return;
  gridEl.classList.remove('on');
  $('btnGrid').setAttribute('aria-expanded', 'false');
  modalInert(false);
  gridIO && gridIO.disconnect();
  gridIO = null;
  gridState.resizer && gridState.resizer.disconnect();
  gridState.resizer = null;
  gridEl.removeEventListener('scroll', onGridScroll);
  cancelAnimationFrame(gridScrollFrame); gridScrollFrame = 0;
  gridWrap.replaceChildren();
  gridState.items = []; gridState.rows = [];
  gridState.fromRow = gridState.toRow = -1;
  gridState.focusIdx = -1;
  gridXButton.style.right = '';
  if (gridPrevFocus && gridPrevFocus.isConnected) gridPrevFocus.focus();
  gridPrevFocus = null;
}
trapTab(gridEl);
gridEl.addEventListener('focusin', event => {
  const btn = event.target.closest && event.target.closest('.gcell');
  if (btn) gridState.focusIdx = +btn.dataset.idx;
});
$('btnGrid').onclick = openGrid;
$('btnGridX').onclick = closeGrid;


export function resetThumbs() {
  thumbCache.forEach(canvas => canvas.width = 0); thumbCache.clear(); ++thumbReq;
  thumbPending.clear();
  cancelThumbs();
  hoverTick = -1;
}
