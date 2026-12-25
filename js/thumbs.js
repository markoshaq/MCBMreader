// thumbs.js - page slider, hover preview, all-pages grid

// Chromium animates the thumb gliding to a rail click. Handle seeks ourselves
// so the thumb snaps, and keep press-drag working since native handling is off.
import { actions } from './actions.js';
import { archive, fileKey, pages } from './book.js';
import { cropCanvas, cvCache, decodeAt, drawRotated, ensureCrop, ensureDims, rotatedDims } from './decode.js';
import { idb } from './idb.js';
import { pairOf, pairs, spreadIdxs, spreadMode } from './layout.js';
import { S } from './settings.js';
import { V, bmarks } from './state.js';
import { $, modalInert, slider, trapTab } from './util.js';

function sliderSeek(e) {
  const r = slider.getBoundingClientRect();
  let f = (e.clientX - r.left) / r.width;
  if (S.dir === 'rtl') f = 1 - f;
  f = Math.max(0, Math.min(1, f));
  let i = Math.round(f * (pages.length - 1));
  // double layout turns spreads, not pages: snap the seek to a spread's
  // first page so adjacent stops do not land on the same spread
  if (spreadMode() && pairs) i = pairs[pairOf[i]][0];
  if (+slider.value !== i) {
    slider.value = i;
    slider.dispatchEvent(new Event('input'));
  }
}
slider.addEventListener('pointerdown', e => {
  if (!pages.length || slider.disabled || e.button !== 0) return;
  e.preventDefault();
  try { slider.setPointerCapture(e.pointerId); } catch { }
  slider.focus({ focusVisible: false });
  const from = V.idx;
  sliderSeek(e);
  const move = ev => sliderSeek(ev);
  const up = ev => {
    actions.pushHist(from, V.idx);
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', up);
    removeEventListener('pointercancel', up);
    // touch has no pointerleave: drop the preview on release
    if (ev.pointerType === 'touch') { hideThumb(); hoverTick = -1; drawTicks(); }
    slider.blur();   // a focused slider swallows letter shortcuts and mis-steps RTL arrows
  };
  addEventListener('pointermove', move);
  addEventListener('pointerup', up);
  addEventListener('pointercancel', up);
});

// per-page tick marks on the slider rail
const ticksCv = $('ticks');
let hoverTick = -1;
function paintTicks() {
  const w = slider.clientWidth;
  const ctx = ticksCv.getContext('2d');
  const dpr = devicePixelRatio || 1;
  ticksCv.width = Math.max(1, Math.round(w * dpr));
  ticksCv.height = 8 * dpr;
  ctx.scale(dpr, dpr);
  const n = pages.length;
  if (!w) return;
  const cs = getComputedStyle(document.body);
  // the input's own track is transparent; the rail lives here so the
  // thumb, painted above this canvas, covers whatever it passes
  ctx.fillStyle = cs.getPropertyValue('--line').trim() || '#6e6e6e';
  ctx.fillRect(0, 2, w, 4);
  if (n < 2) return;
  const inset = 5, span = w - inset * 2;   // matches thumb travel range
  const tx = i => inset + (S.dir === 'rtl' ? 1 - i / (n - 1) : i / (n - 1)) * span;
  ctx.fillStyle = cs.getPropertyValue('--dim').trim() || '#8a8a8a';
  const step = Math.max(1, Math.ceil(n / span));
  for (let i = 0; i < n; i += step)
    ctx.fillRect(Math.round(tx(i)) - .5, 1, 1, 6);
  ctx.fillRect(2, 0, 3, 8);
  ctx.fillRect(w - 5, 0, 3, 8);
  ctx.fillStyle = cs.getPropertyValue('--acc').trim() || '#ef4444';
  for (const p of bmarks) {
    if (p >= n) continue;
    ctx.fillRect(tx(p) - 1.5, 0, 3, 8);
  }
  if (hoverTick >= 0 && hoverTick < n) {
    ctx.fillRect(tx(hoverTick) - 1.5, 0, 3, 8);
  }
}
let ticksRAF = 0;
export function drawTicks() {
  if (ticksRAF) return;
  ticksRAF = requestAnimationFrame(() => { ticksRAF = 0; paintTicks(); });
}
new ResizeObserver(drawTicks).observe(slider);

// thumbnail preview while hovering the page slider
const thumbEl = $('thumb'), thumbCv = thumbEl.querySelector('canvas');
const thumbLabel = thumbEl.querySelector('.tl');
const thumbCache = new Map();
let thumbReq = 0;
export function hideThumb() { thumbEl.classList.remove('on'); }
function placeThumb(x) {
  const w = thumbEl.offsetWidth;
  thumbEl.style.left = Math.max(4, Math.min(innerWidth - w - 4, x - w / 2)) + 'px';
}
function drawThumbGrp(cvs) {
  const ord = S.dir === 'rtl' && cvs.length > 1 ? [...cvs].reverse() : cvs;
  const h = Math.min(160, Math.max(...ord.map(c => c.height)));
  thumbCv.height = h;
  thumbCv.width = ord.reduce((s, c) => s + Math.round(c.width * h / c.height), 0);
  const g = thumbCv.getContext('2d');
  let x = 0;
  for (const c of ord) {
    const w = c.width * h / c.height;
    g.drawImage(c, x, 0, w, h);
    x += w;
  }
}
// size the placeholder exactly like drawThumbGrp will: cached pages use
// their real canvas dims, cold pages decode ~96px wide so 96 x 96*h/w
function blankThumb(grp) {
  const cs = grp.map(p => {
    const hit = thumbCache.get(p) || cvCache.get(p);
    const cv = hit && (hit.cv || (hit.width ? hit : null));
    if (cv && cv.width) return { w: cv.width, h: cv.height };
    const d = rotatedDims(p), s = Math.min(1, 96 / d.w);
    return { w: Math.max(8, Math.round(d.w * s)), h: Math.max(8, Math.round(d.h * s)) };
  });
  const h = Math.min(160, Math.max(...cs.map(c => c.h)));
  const w = Math.max(8, cs.reduce((s, c) => s + Math.round(c.w * h / c.h), 0));
  thumbCv.width = w; thumbCv.height = h;
  const c = thumbCv.getContext('2d');
  c.fillStyle = getComputedStyle(document.body).getPropertyValue('--cardbg').trim() || '#111';
  c.fillRect(0, 0, w, h);
}
const thumbPending = new Map();
// a few decodes at a time: the first thumbs land fast and the grid fills
// progressively, instead of 40 jobs competing and finishing in one pile
let thumbActive = 0;
const thumbQ = [];
function pumpThumbs() {
  while (thumbActive < 6 && thumbQ.length) {
    thumbActive++;
    thumbQ.shift().run();
  }
}
function cancelThumbs() {
  ++prefetchGen;
  for (const j of thumbQ.splice(0)) j.cancel();
}
const tKey = i => `t:${fileKey}:${i}`;
let prefetchGen = 0;
const PREFETCH_THUMBS = 160, PERSIST_THUMBS = 240;
const idleTick = () => new Promise(r => {
  if ('requestIdleCallback' in window) requestIdleCallback(() => r(), { timeout: 220 });
  else setTimeout(r, 60);
});
// warm nearby thumbs in idle time; far pages still decode when the grid needs them
export async function prefetchThumbs() {
  const gen = ++prefetchGen, arc = archive, center = V.idx;
  await new Promise(r => setTimeout(r, 2500));
  const order = Array.from({ length: pages.length }, (_, i) => i)
    .sort((a, b) => Math.abs(a - center) - Math.abs(b - center))
    .slice(0, PREFETCH_THUMBS);
  for (const i of order) {
    if (gen !== prefetchGen || archive !== arc) return;
    while (thumbQ.length || thumbActive) {
      await new Promise(r => setTimeout(r, 400));
      if (gen !== prefetchGen || archive !== arc) return;
    }
    try { await thumbFor(i); } catch { }
    await idleTick();
  }
}
let quotaOk = true, quotaAt = 0;
async function thumbStorageOk() {
  if (!navigator.storage || !navigator.storage.estimate) return true;
  const now = Date.now();
  if (now - quotaAt < 30000) return quotaOk;
  try {
    const e = await navigator.storage.estimate();
    quotaAt = now;
    quotaOk = !e.quota || (e.usage / e.quota < .85 && e.usage < 120 * 1024 * 1024);
  } catch { }
  return quotaOk;
}
export function thumbFor(i) {
  const hit = thumbCache.get(i) || cvCache.get(i);
  const hcv = hit && (hit.cv || (hit.width ? hit : null));
  if (hcv) return Promise.resolve(hcv);
  if (thumbPending.has(i)) return thumbPending.get(i);
  // bind the job to the book that enqueued it: fileKey decides staleness,
  // not showGen, so page turns under an open grid don't zero out decodes
  const fk = fileKey, key = tKey(i);
  const p = new Promise((res, rej) => {
    thumbQ.push({
      cancel: () => rej(new Error('cancelled')),
      run: async () => {
        const rot = V.rot;
        try {
          // persisted thumbs make the grid instant on revisits
          let bmp = null, persisted = false;
          try {
            const b = await idb.get(key, 'thumbs');
            if (b) { bmp = await createImageBitmap(b); persisted = true; }
          } catch { }
          if (!bmp) {
            await ensureDims(i);
            // thumbs decode tiny and fast-quality; they only preview, never display full
            bmp = await decodeAt(i, 96, true, 0);
          }
          let cv = drawRotated(bmp, 0);
          if (bmp.close) bmp.close();
          // the stored thumb is always the full page; trimming happens per view
          if (!persisted) cv.toBlob(async b => {
            // thumbs are only worth persisting for books that can be reopened
            if (b && fk === fileKey && i < PERSIST_THUMBS && await thumbStorageOk())
              idb.put(key, b, 'thumbs').catch(() => { });
          }, 'image/jpeg', .75);
          if (S.crop === 'on' && fk === fileKey) {
            const c = await ensureCrop(i);
            if (c.l || c.t || c.r || c.b) cv = cropCanvas(cv, c);
          }
          if (rot) cv = drawRotated(cv, rot);
          if (rot !== V.rot) throw new Error('stale rotation');
          if (fk === fileKey) {
            thumbCache.set(i, cv);
            while (thumbCache.size > 24) {
              const k = thumbCache.keys().next().value;
              thumbCache.get(k).width = 0;
              thumbCache.delete(k);
            }
          } else cv.width = 0;   // book changed mid-decode; index now points elsewhere
          res(cv);
        } catch (e) { rej(e); }
        finally { thumbActive--; pumpThumbs(); }
      },
    });
    pumpThumbs();
  });
  thumbPending.set(i, p);
  // .finally would surface an unhandled rejection on cancel; only drop the
  // entry if it is still this job's, a newer book may have queued its own
  const done = () => { if (thumbPending.get(i) === p) thumbPending.delete(i); };
  p.then(done, done);
  return p;
}
async function showThumb(i, clientX) {
  const req = ++thumbReq;
  try {
    const cvs = await Promise.all(spreadIdxs(i).map(thumbFor));
    if (req !== thumbReq) return;
    drawThumbGrp(cvs);
    placeThumb(clientX);
  } catch {
    if (req === thumbReq) hideThumb();
  }
}
let thumbT = 0, thumbX = 0;
slider.addEventListener('pointermove', e => {
  if (!pages.length) return;
  thumbX = e.clientX;
  const r = slider.getBoundingClientRect();
  let fx = (thumbX - r.left) / r.width;
  if (S.dir === 'rtl') fx = 1 - fx;
  const i = Math.max(0, Math.min(pages.length - 1,
    Math.round(fx * (pages.length - 1))));
  // instant feedback: cached thumb or black placeholder, decode debounces
  ++thumbReq;
  thumbEl.classList.add('on');
  const grp = spreadIdxs(i);
  thumbLabel.textContent = grp.length > 1
    ? `Pages ${Math.min(...grp) + 1}-${Math.max(...grp) + 1}`
    : 'Page ' + (i + 1);
  const hit = grp.every(p => thumbCache.has(p));
  if (hit) drawThumbGrp(grp.map(p => thumbCache.get(p))); else blankThumb(grp);
  placeThumb(thumbX);
  hoverTick = i;
  drawTicks();
  clearTimeout(thumbT);
  if (!hit)
    thumbT = setTimeout(() => showThumb(i, thumbX), 60);
});
slider.addEventListener('pointerleave', () => {
  clearTimeout(thumbT);
  hideThumb();
  hoverTick = -1;
  drawTicks();
});

// all-pages grid: one grid per row of spreads, but only rows near the
// viewport are mounted; spacer divs keep the scroll height honest so a
// 2000-page book does not mean 2000 live buttons
export const gridEl = $('grid'), gridWrap = gridEl.querySelector('.gridwrap');
const gridXBtn = $('btnGridX');
const topSp = document.createElement('div'), botSp = document.createElement('div');
const gridState = { items: [], rows: [], ncols: 0, m0: -1, m1: -1, ro: null, focusGi: -1 };
let gridIO = null, gridPrev = null, gridScrollRAF = 0;
let gridRowH = 0, gridPitch = 0, gridColW = 0, gridWrapW = 0;
const GRID_COL_MIN = 110, GRID_GAP = 10, GRID_ROWGAP = 14, GRID_OVERSCAN = 8;
// the close button is fixed to the viewport; push it clear of the grid's
// scrollbar, which only takes layout space on non-overlay scrollbars
export function gridXPos() {
  gridXBtn.style.right =
    `calc(max(12px, env(safe-area-inset-right)) + ${gridEl.offsetWidth - gridEl.clientWidth}px)`;
}
const gridColCount = w => Math.max(1, Math.floor((w + GRID_GAP) / (GRID_COL_MIN + GRID_GAP)));

// css grid sparse flow packs rows left to right and never backtracks, so a
// span-2 cell that does not fit closes the row and leaves at most one hole
function buildGrid() {
  const cur = spreadIdxs(V.idx);
  const grpMode = spreadMode() && pairs;
  const w = gridWrap.clientWidth || Math.max(0, gridEl.clientWidth - 32) || 800;
  const ncols = gridColCount(w);
  const items = [], rows = [];
  let row = null, col = 0;
  for (let i = 0; i < pages.length;) {
    const grp = grpMode ? pairs[pairOf[i]] : [i];
    const d = rotatedDims(grp[0]);
    const multi = grp.length > 1;
    const span = Math.min(multi || (grpMode && d.w > d.h) ? 2 : 1, ncols);
    if (!row || span > ncols - col) { row = []; rows.push(row); col = 0; }
    const it = { grp, multi, wide: span === 2, span, gi: items.length,
      cur: grp.some(p => cur.includes(p)), r: rows.length - 1, c: col };
    row.push(it); items.push(it); col += span;
    i += grp.length;
  }
  gridState.items = items; gridState.rows = rows; gridState.ncols = ncols;
  gridWrapW = gridWrap.clientWidth || w;
  gridColW = (gridWrapW - (ncols - 1) * GRID_GAP) / ncols;
}

function buildCell(it) {
  const grp = it.grp;
  const b = document.createElement('button');
  b.className = 'gcell' + (it.wide ? ' wide' : '') + (it.multi ? ' multi' : '') +
    (it.cur ? ' cur' : '');
  b.dataset.i = grp.join(',');
  b.dataset.gi = it.gi;
  b.title = grp.map(p => pages[p]).join(', ');
  const lo = Math.min(...grp) + 1, hi = Math.max(...grp) + 1;
  b.innerHTML = `<span class="gt"></span><span class="gl">${lo === hi ? 'Page ' + lo : `Pages ${lo}-${hi}`}</span>`;
  b.onclick = () => {
    closeGrid();
    actions.jump(grp[0]);
  };
  return b;
}

function setSpacers(r0, r1) {
  topSp.style.height = r0 * gridPitch + 'px';
  botSp.style.height = (gridState.rows.length - r1) * gridPitch + 'px';
}
function mountWindow(r0, r1) {
  r0 = Math.max(0, Math.min(r0, gridState.rows.length));
  r1 = Math.max(r0, Math.min(r1, gridState.rows.length));
  const same = r0 === gridState.m0 && r1 === gridState.m1;
  gridState.m0 = r0; gridState.m1 = r1;
  setSpacers(r0, r1);
  if (same) return;
  const els = [];
  for (let r = r0; r < r1; r++) {
    const rowEl = document.createElement('div');
    rowEl.className = 'grow';
    for (const it of gridState.rows[r]) rowEl.appendChild(buildCell(it));
    els.push(rowEl);
  }
  gridWrap.replaceChildren(topSp, ...els, botSp);
  gridIO.disconnect();
  gridWrap.querySelectorAll('.gcell').forEach(b => gridIO.observe(b));
  // a rebuild drops the focused button; hand focus back to the same page
  const fgi = gridState.focusGi;
  if (fgi >= 0 && fgi < gridState.items.length && !gridEl.contains(document.activeElement)) {
    const fb = gridWrap.querySelector(`.gcell[data-gi="${fgi}"]`);
    if (fb) fb.focus({ preventScroll: true });
  }
}
function visibleRows() {
  const r0 = Math.max(0, Math.floor(gridEl.scrollTop / gridPitch) - GRID_OVERSCAN);
  const r1 = Math.min(gridState.rows.length,
    Math.ceil((gridEl.scrollTop + gridEl.clientHeight) / gridPitch) + GRID_OVERSCAN);
  return [r0, r1];
}
function syncWindow(force) {
  if (!gridPitch || !gridState.rows.length) return;
  const [r0, r1] = visibleRows();
  if (!force && r0 >= gridState.m0 + 2 && r1 <= gridState.m1 - 2) return;
  mountWindow(r0, r1);
}
function onGridScroll() {
  if (gridScrollRAF) return;
  gridScrollRAF = requestAnimationFrame(() => { gridScrollRAF = 0; syncWindow(); });
}
function measureGrid() {
  const rowEl = gridWrap.querySelector('.grow');
  if (rowEl) {
    gridRowH = rowEl.offsetHeight;
    gridPitch = gridRowH + GRID_ROWGAP;
  }
  gridWrapW = gridWrap.clientWidth || gridWrapW;
  gridColW = (gridWrapW - (gridState.ncols - 1) * GRID_GAP) / gridState.ncols;
  setSpacers(gridState.m0, gridState.m1);
}
function rebuildGrid() {
  buildGrid();
  gridState.m0 = gridState.m1 = -1;
  syncWindow(true);
  measureGrid();
}
function onGridResize() {
  const n = gridColCount(gridWrap.clientWidth || Math.max(0, gridEl.clientWidth - 32) || 800);
  if (n === gridState.ncols) { measureGrid(); return; }
  rebuildGrid();
}
// virtual geometry for arrow-key nav: same scoring as before but computed
// from row/col instead of reading rects, so unmounted cells still navigate
function cellGeom(it) {
  const w = it.span * gridColW + (it.span - 1) * GRID_GAP;
  return { x: it.c * (gridColW + GRID_GAP) + w / 2, y: it.r * gridPitch + gridRowH / 2 };
}
function gridFocus(gi) {
  const it = gridState.items[gi];
  if (!it || !gridPitch) return;
  const target = Math.max(0, it.r * gridPitch - (gridEl.clientHeight - gridRowH) / 2);
  if (Math.abs(gridEl.scrollTop - target) > 1) gridEl.scrollTop = target;
  syncWindow(true);
  const b = gridEl.querySelector(`.gcell[data-gi="${gi}"]`);
  if (b) b.focus({ preventScroll: true });
}
export function gridKey(e) {
  const items = gridState.items;
  if (!items.length) return;
  const k = e.key;
  let pick = -1;
  if (k === 'Home') pick = 0;
  else if (k === 'End') pick = items.length - 1;
  else if (k === 'PageDown' || k === 'PageUp') {
    gridEl.scrollBy({ top: (k === 'PageDown' ? 1 : -1) * gridEl.clientHeight * .85 });
  } else if (/^Arrow/.test(k)) {
    const ae = document.activeElement;
    let gi = NaN;
    if (ae && ae.dataset && ae.dataset.gi !== undefined) gi = +ae.dataset.gi;
    if (!Number.isInteger(gi) || gi < 0 || gi >= items.length) gi = gridState.focusGi;
    const cur = Number.isInteger(gi) && gi >= 0 && gi < items.length ? gi : -1;
    if (cur < 0) pick = 0;
    else {
      const r = cellGeom(items[cur]);
      const cx = r.x, cy = r.y;
      const dx = k === 'ArrowLeft' ? -1 : k === 'ArrowRight' ? 1 : 0;
      const dy = k === 'ArrowUp' ? -1 : k === 'ArrowDown' ? 1 : 0;
      let best = Infinity;
      for (let j = 0; j < items.length; j++) {
        if (j === cur) continue;
        const q = cellGeom(items[j]);
        const x = q.x, y = q.y;
        if (dx < 0 && x >= cx - 2) continue;
        if (dx > 0 && x <= cx + 2) continue;
        if (dy < 0 && y >= cy - 2) continue;
        if (dy > 0 && y <= cy + 2) continue;
        const major = dx ? Math.abs(x - cx) : Math.abs(y - cy);
        const minor = dx ? Math.abs(y - cy) : Math.abs(x - cx);
        const score = major + minor * 3;
        if (score < best) { best = score; pick = j; }
      }
    }
  }
  if (pick >= 0) gridFocus(pick);
  if (k !== 'Enter' && k !== ' ') e.preventDefault();
}
export function openGrid() {
  if (!pages.length || gridEl.classList.contains('on')) return;
  gridPrev = document.activeElement;
  gridEl.classList.add('on');
  $('btnGrid').setAttribute('aria-expanded', 'true');
  modalInert(true);
  gridXPos();
  gridEl.scrollTop = 0;
  gridIO && gridIO.disconnect();
  gridIO = new IntersectionObserver(es => {
    for (const en of es) {
      const cell = en.target;
      cell.dataset.on = en.isIntersecting ? '1' : '';
      if (!en.isIntersecting) {
        // hidden grid canvases are backing-store memory, not just DOM nodes
        for (const cv of cell.querySelectorAll('.gt canvas')) cv.width = 0;
        cell.querySelector('.gt').replaceChildren();
        continue;
      }
      const grp = cell.dataset.i.split(',').map(Number);
      Promise.all(grp.map(thumbFor)).then(cvs => {
        if (!cell.isConnected || cell.dataset.on !== '1') return;
        if (cvs.length > 1 && S.dir === 'rtl') cvs.reverse();
        const frag = document.createDocumentFragment();
        for (const cv of cvs) {
          const tc = document.createElement('canvas');
          tc.height = 340;
          tc.width = Math.max(8, Math.round(340 * cv.width / cv.height));
          tc.getContext('2d').drawImage(cv, 0, 0, tc.width, tc.height);
          frag.appendChild(tc);
        }
        cell.querySelector('.gt').replaceChildren(frag);
      }).catch(() => {});
    }
  }, { root: gridEl, rootMargin: '100%' });
  buildGrid();
  // spacer math needs a pitch before the first row is measured
  gridPitch = 204; gridRowH = 190;
  const curIt = gridState.items.find(it => it.cur);
  const r0 = curIt ? curIt.r : 0;
  mountWindow(Math.max(0, r0 - 4), Math.min(gridState.rows.length, r0 + 16));
  measureGrid();
  const target = Math.max(0, r0 * gridPitch - (gridEl.clientHeight - gridRowH) / 2);
  if (Math.abs(gridEl.scrollTop - target) > 1) gridEl.scrollTop = target;
  syncWindow(true);
  const b = gridEl.querySelector(curIt ? `.gcell[data-gi="${curIt.gi}"]` : '.gcell');
  if (b) b.focus({ preventScroll: true });
  gridEl.addEventListener('scroll', onGridScroll);
  gridState.ro = new ResizeObserver(onGridResize);
  gridState.ro.observe(gridEl);
}
export function closeGrid() {
  if (!gridEl.classList.contains('on')) return;
  gridEl.classList.remove('on');
  $('btnGrid').setAttribute('aria-expanded', 'false');
  modalInert(false);
  gridIO && gridIO.disconnect();
  gridIO = null;
  gridState.ro && gridState.ro.disconnect();
  gridState.ro = null;
  gridEl.removeEventListener('scroll', onGridScroll);
  cancelAnimationFrame(gridScrollRAF); gridScrollRAF = 0;
  gridWrap.replaceChildren();
  gridState.items = []; gridState.rows = [];
  gridState.m0 = gridState.m1 = -1;
  gridState.focusGi = -1;
  gridXBtn.style.right = '';
  if (gridPrev && gridPrev.isConnected) gridPrev.focus();
  gridPrev = null;
}
trapTab(gridEl);
gridEl.addEventListener('focusin', e => {
  const b = e.target.closest && e.target.closest('.gcell');
  if (b) gridState.focusGi = +b.dataset.gi;
});
$('btnGrid').onclick = openGrid;
$('btnGridX').onclick = closeGrid;


export function resetThumbs() {
  thumbCache.forEach(c => c.width = 0); thumbCache.clear(); ++thumbReq;
  thumbPending.clear();
  cancelThumbs();
  hoverTick = -1;
}
