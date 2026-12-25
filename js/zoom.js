// zoom.js - zoom, pan, pinch, swipe, wheel, tap gestures
import { actions } from './actions.js';
import { fileKey, savePos } from './book.js';
import { canvasCache, fillCanvas, renderPage } from './decode.js';
import { flowZoom, flowZoomAt } from './flow.js';
import { zoomBadge } from './hud.js';
import { applyTransform, neededDecodeWidth, scale, spreadDims } from './layout.js';
import { settings, reducedMotion } from './settings.js';
import { viewState } from './state.js';
import { $, MAX_DECODE_SIDE, flow, stage, viewport } from './util.js';
import { next, prev } from './view.js';

let animSeq = 0;
function animStage(ms = 180) {
  if (reducedMotion()) return;
  stage.style.transition = `transform ${ms}ms ease-out`;
  // a transform that does not change fires no transitionend; without the
  // timeout fallback the style would stick and animate the next turn
  const openId = ++animSeq;
  const done = () => { if (openId === animSeq) stage.style.transition = ''; };
  stage.addEventListener('transitionend', done, { once: true });
  setTimeout(done, ms + 80);
}

export function zoomAt(cx, cy, factor) {
  const scaleBefore = scale();
  const scaleAfter = Math.max(0.05, Math.min(64, scaleBefore * factor));
  const ratio = scaleAfter / scaleBefore;
  viewState.tx = cx - (cx - viewState.tx) * ratio;
  viewState.ty = cy - (cy - viewState.ty) * ratio;
  viewState.zoom *= ratio;
  applyTransform();
  zoomBadge();
  settleDecode();
  savePos();
}

let decodeTimer = 0;
export function settleDecode() {
  clearTimeout(decodeTimer);
  decodeTimer = setTimeout(() => {
    stage.querySelectorAll('canvas.page').forEach(canvas => {
      const idx = +canvas.dataset.i;
      const cached = canvasCache.get(idx);
      const wantWidth = neededDecodeWidth(idx);
      if (!cached || cached.bitmapWidth < wantWidth * 0.75 || cached.bitmapWidth > wantWidth * 3)
        fillCanvas(canvas, idx, wantWidth, null);
    });
  }, 180);
}

const pointers = new Map();
let gesture = null;
let tapTimer = 0, lastTapTime = 0, lastTapX = 0, lastTapY = 0, pressTimer = 0;

viewport.addEventListener('pointerdown', event => {
  // a click while the mouse magnifier is up just puts it away
  if (loupeOn && event.pointerType === 'mouse') { loupeOff(); return; }
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  clearTimeout(pressTimer);
  if (pointers.size === 1 && event.pointerType !== 'mouse') {
    const id = event.pointerId, startX = event.clientX, startY = event.clientY;
    pressTimer = setTimeout(() => {
      const point = pointers.get(id);
      if (!point || pointers.size !== 1 || Math.hypot(point.x - startX, point.y - startY) > 10) return;
      clearTimeout(tapTimer);
      gesture = { mode: 'loupe' };
      loupeShow(true, point.x, point.y);
    }, 500);
  }
  try { viewport.setPointerCapture(event.pointerId); } catch { }
  stage.style.transition = '';   // kill any in-flight transform animation
  if (pointers.size === 1) clearTimeout(tapTimer);   // a second tap kills the pending single tap
  if (pointers.size === 2) {
    // a second finger ends a touch loupe; without this the gesture flips to
    // pinch and nothing ever calls loupeOff, leaving the lens stuck on
    if (loupeOn) loupeOff();
    const [first, second] = [...pointers.values()];
    gesture = { mode: 'pinch', startDist: Math.hypot(first.x - second.x, first.y - second.y) || 1,
      startScale: scale(), startZoom: viewState.zoom };
  } else if (pointers.size === 1) {
    const { w: spreadWidth, h: spreadHeight } = spreadDims();
    const stageScale = scale();
    const overflow = settings.layout !== 'flow' &&
      (spreadWidth * stageScale > viewport.clientWidth + 2 || spreadHeight * stageScale > viewport.clientHeight + 2);
    gesture = {
      mode: overflow ? 'pan' : 'swipe',
      startX: event.clientX, startY: event.clientY, startTx: viewState.tx, startTy: viewState.ty,
      dragDist: 0, dx: 0, dy: 0,
      // a tap that dismisses the panel or a menu must not also act on the page
      chrome: $('panel').classList.contains('on') ||
        $('presetmenu').classList.contains('on') || $('openmenu').classList.contains('on'),
    };
    viewport.style.cursor = gesture.mode === 'pan' ? 'grabbing' : '';
  }
});

viewport.addEventListener('pointermove', event => {
  if (!pointers.has(event.pointerId)) return;
  const prev = pointers.get(event.pointerId);
  const stepDist = Math.abs(event.clientX - prev.x) + Math.abs(event.clientY - prev.y);
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  if (!gesture) return;
  if (gesture.mode === 'loupe') { loupeX = event.clientX; loupeY = event.clientY - LOUPE_LIFT; return; }
  if (gesture.mode === 'pinch' && pointers.size >= 2) {
    const [first, second] = [...pointers.values()];
    const pinchDist = Math.hypot(first.x - second.x, first.y - second.y) || 1;
    if (settings.layout === 'flow') flowZoomAt(gesture.startZoom * pinchDist / gesture.startDist);
    else zoomAt((first.x + second.x) / 2, (first.y + second.y) / 2, (gesture.startScale * pinchDist / gesture.startDist) / scale());
  } else if (gesture.mode === 'pan') {
    viewState.tx = gesture.startTx + event.clientX - gesture.startX;
    viewState.ty = gesture.startTy + event.clientY - gesture.startY;
    gesture.dragDist += stepDist;
    applyTransform();
  } else if (gesture.mode === 'swipe') {
    gesture.dragDist += stepDist;
    gesture.dx = event.clientX - gesture.startX;
    gesture.dy = event.clientY - gesture.startY;
  }
});

viewport.addEventListener('pointerup', event => {
  pointers.delete(event.pointerId);
  viewport.style.cursor = '';
  clearTimeout(pressTimer);
  if (gesture && gesture.mode === 'loupe') {
    if (!pointers.size) { gesture = null; loupeOff(); }
    return;
  }
  if (gesture && gesture.mode === 'pinch' && pointers.size === 1) {
    // pinch done but one finger is still down: keep dragging, no re-touch needed
    if (settings.layout === 'flow') { gesture = null; return; }
    const point = pointers.values().next().value;
    gesture = { mode: 'pan', startX: point.x, startY: point.y, startTx: viewState.tx, startTy: viewState.ty,
      dragDist: 999, dx: 0, dy: 0 };
    return;
  }
  if (pointers.size < 2 && gesture && gesture.mode === 'pinch') gesture = null;
  if (!gesture || pointers.size) return;
  const finished = gesture; gesture = null;
  const now = performance.now();
  if (finished.dragDist < 12 && !finished.chrome) {
    const near = Math.hypot(event.clientX - lastTapX, event.clientY - lastTapY) <= 40;
    if (now - lastTapTime > 280 || !near) {
      lastTapTime = now; lastTapX = event.clientX; lastTapY = event.clientY;
      const relX = event.clientX / viewport.clientWidth;
      const edge = settings.tapzone === 'narrow' ? 0.2 : 0.3;
      const zone = settings.layout === 'flow' || settings.tapzone === 'off' ? 'mid'
        : relX < edge ? 'back' : relX > 1 - edge ? 'fwd' : 'mid';
      tapTimer = setTimeout(() => {
        if (zone === 'mid') actions.toggleIdle();
        else ((zone === 'fwd') !== (settings.dir === 'rtl')) ? next() : prev();
      }, 300);
    } else {
      lastTapTime = 0;
      clearTimeout(tapTimer);   // double tap: zoom, don't turn
      if (settings.layout !== 'flow') zoomToggleAt(event.clientX, event.clientY);
    }
  } else if (finished.mode === 'swipe' && settings.layout !== 'flow' &&
             Math.abs(finished.dx) > 60 && Math.abs(finished.dx) > Math.abs(finished.dy) * 1.4) {
    ((finished.dx < 0) !== (settings.dir === 'rtl')) ? next() : prev();
  }
});
viewport.addEventListener('pointercancel', event => {
  pointers.delete(event.pointerId);
  clearTimeout(pressTimer);
  if (gesture && gesture.mode === 'loupe') loupeOff();
  gesture = null;
});
viewport.addEventListener('contextmenu', event => { if (loupeOn || event.pointerType === 'touch') event.preventDefault(); });
// a touch magnifier in scroll layout must not also scroll the column
flow.addEventListener('touchmove', event => { if (loupeOn && event.cancelable) event.preventDefault(); }, { passive: false });

const wheelDelta = event => event.deltaY *
  (event.deltaMode === 1 ? 32 : event.deltaMode === 2 ? viewport.clientHeight : 1);
viewport.addEventListener('wheel', event => {
  const deltaY = wheelDelta(event);
  if (settings.layout === 'flow') {
    if (settings.wheel === 'zoom' || event.ctrlKey) { event.preventDefault(); flowZoom(deltaY); }
    return;   // otherwise let the column scroll natively
  }
  event.preventDefault();
  if (settings.wheel === 'zoom' || event.ctrlKey) {   // ctrl+wheel is how trackpad pinch arrives
    zoomAt(event.clientX, event.clientY, Math.exp(-deltaY * 0.0018));
  } else {
    const now = performance.now();
    // cooldown keeps trackpad momentum from flipping several pages per flick
    if (now - wheelTurnTime < 350) return;
    wheelAccum += deltaY;
    clearTimeout(wheelTimer);
    wheelTimer = setTimeout(() => wheelAccum = 0, 250);
    if (Math.abs(wheelAccum) > 120) {
      wheelTurnTime = now;
      (wheelAccum > 0) ? next() : prev();
      wheelAccum = 0;
    }
  }
}, { passive: false });
let wheelAccum = 0, wheelTimer = 0, wheelTurnTime = -Infinity;

export function resetZoom() {
  viewState.zoom = 1;
  const stageScale = scale();
  viewState.tx = (viewport.clientWidth - spreadDims().w * stageScale) / 2;
  viewState.ty = (viewport.clientHeight - spreadDims().h * stageScale) / 2;
  animStage();
  applyTransform(); settleDecode(); zoomBadge();
  savePos();
}

function zoomToggleAt(clientX, clientY) {
  if (viewState.zoom < 1.5) {
    animStage();
    zoomAt(clientX, clientY, 2.5 / viewState.zoom);
  } else resetZoom();
}

// ---------- magnifier ----------

const loupeEl = $('loupe'), loupeCv = loupeEl.querySelector('canvas');
const LOUPE = 180, LOUPE_ZOOM = 2.5;
let loupeOn = false, loupeX = 0, loupeY = 0, loupeRAF = 0, mouseX = -1, mouseY = -1;
// on touch the lens sits above the finger so the finger does not cover it
let LOUPE_LIFT = 0;
window.addEventListener('pointermove', event => {
  if (event.pointerType !== 'mouse') return;
  mouseX = event.clientX; mouseY = event.clientY;
  if (loupeOn && !gesture) { loupeX = mouseX; loupeY = mouseY; }
}, { passive: true });

function loupeShow(show, clientX, clientY, isTouch = true) {
  loupeOn = show;
  loupeEl.classList.toggle('on', show);
  if (!show) { cancelAnimationFrame(loupeRAF); loupeRAF = 0; return; }
  LOUPE_LIFT = isTouch ? LOUPE * .7 : 0;
  loupeX = clientX; loupeY = clientY - LOUPE_LIFT;
  if (!loupeRAF) loupeRAF = requestAnimationFrame(drawLoupe);
}
export function loupeToggle() {
  if (loupeOn) return loupeOff();
  const focusX = mouseX >= 0 ? mouseX : innerWidth / 2, focusY = mouseY >= 0 ? mouseY : innerHeight / 2;
  loupeShow(true, focusX, focusY, false);
}
export function loupeOff() {
  if (gesture && gesture.mode === 'loupe') gesture = null;
  clearHiLoupe();
  loupeShow(false);
}

const hiResLoupe = new Map();
let hiResLoupeBytes = 0;
function dropHiResLoupe(key) {
  const cached = hiResLoupe.get(key);
  if (!cached) return;
  if (cached.canvas) hiResLoupeBytes -= cached.canvas.width * cached.canvas.height * 4;
  if (cached.canvas) cached.canvas.width = 0;
  hiResLoupe.delete(key);
}
function clearHiLoupe() {
  for (const key of [...hiResLoupe.keys()]) dropHiResLoupe(key);
  hiResLoupeBytes = 0;
}
export function loupeHiResWidths() {
  return [...hiResLoupe.values()].map(cached => cached.canvas ? cached.canvas.width : 0);
}
function loupePage(canvas, cssWidth, pixelRatio, sliced) {
  if (sliced) return canvas;
  const holder = canvas.closest('.flowholder');
  const idx = canvas.dataset.i != null ? +canvas.dataset.i : holder ? +holder.dataset.i : NaN;
  if (!Number.isInteger(idx)) return canvas;
  const wantWidth = Math.min(3200, MAX_DECODE_SIDE, Math.max(1, Math.round(cssWidth * LOUPE_ZOOM * pixelRatio)));
  if (canvas.width >= wantWidth * .9) return canvas;
  const key = `${fileKey}:${idx}:${wantWidth}:${viewState.rot}:${settings.crop}`;
  let cached = hiResLoupe.get(key);
  if (cached && cached.canvas) return cached.canvas;
  if (!cached) {
    cached = { canvas: null };
    hiResLoupe.set(key, cached);
    while (hiResLoupe.size > 3) dropHiResLoupe(hiResLoupe.keys().next().value);
    renderPage(idx, wantWidth, false).then(highRes => {
      if (hiResLoupe.get(key) !== cached) { highRes.width = 0; return; }
      cached.canvas = highRes;
      hiResLoupeBytes += highRes.width * highRes.height * 4;
      while (hiResLoupe.size > 3 || hiResLoupeBytes > 72 * 1024 * 1024) {
        const oldest = hiResLoupe.keys().next().value;
        if (oldest == null) break;
        dropHiResLoupe(oldest);
      }
    }).catch(() => { if (hiResLoupe.get(key) === cached) dropHiResLoupe(key); });
  }
  return canvas;
}

// redrawn every frame so page turns, scrolling and decodes show up live
function drawLoupe() {
  loupeRAF = 0;
  if (!loupeOn) return;
  const pixelRatio = devicePixelRatio || 1, size = Math.round(LOUPE * pixelRatio);
  if (loupeCv.width !== size) { loupeCv.width = size; loupeCv.height = size; }
  const ctx = loupeCv.getContext('2d');
  ctx.clearRect(0, 0, size, size);
  const centerX = Math.max(LOUPE / 2, Math.min(innerWidth - LOUPE / 2, loupeX));
  const centerY = Math.max(LOUPE / 2, Math.min(innerHeight - LOUPE / 2, loupeY));
  loupeEl.style.transform = `translate(${centerX - LOUPE / 2}px,${centerY - LOUPE / 2}px)`;
  // the point under the finger or cursor, not the clamped lens centre
  const focusX = loupeX, focusY = loupeY + LOUPE_LIFT, half = LOUPE / 2 / LOUPE_ZOOM;
  ctx.filter = `brightness(${settings.dim / 100}) contrast(${settings.contrast / 100}) saturate(${settings.sat / 100})`;
  ctx.imageSmoothingQuality = 'high';
  const selector = settings.layout === 'flow' ? '#flowColumn canvas.flowpage' : '#stage canvas.page';
  for (const canvas of document.querySelectorAll(selector)) {
    if (!canvas.width) continue;
    const rect = canvas.getBoundingClientRect();
    if (rect.right < focusX - half || rect.left > focusX + half || rect.bottom < focusY - half || rect.top > focusY + half) continue;
    const holder = canvas.closest('.flowholder');
    const sliced = holder && holder.querySelectorAll('canvas').length > 1;
    const source = loupePage(canvas, rect.width, pixelRatio, sliced);
    ctx.drawImage(source, ((rect.left - focusX) * LOUPE_ZOOM + LOUPE / 2) * pixelRatio, ((rect.top - focusY) * LOUPE_ZOOM + LOUPE / 2) * pixelRatio,
      rect.width * LOUPE_ZOOM * pixelRatio, rect.height * LOUPE_ZOOM * pixelRatio);
  }
  loupeRAF = requestAnimationFrame(drawLoupe);
}
