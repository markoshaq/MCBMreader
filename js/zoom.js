// zoom.js - zoom, pan, pinch, swipe, wheel, tap gestures
import { actions } from './actions.js';
import { fileKey, savePos } from './book.js';
import { cvCache, fillCanvas, renderPage } from './decode.js';
import { flowZoom, flowZoomAt } from './flow.js';
import { zoomBadge } from './hud.js';
import { applyTransform, neededDecodeW, scale, spreadDims } from './layout.js';
import { S, reducedMotion } from './settings.js';
import { V } from './state.js';
import { $, MAX_DECODE_SIDE, flow, stage, viewport } from './util.js';
import { next, prev } from './view.js';

let animSeq = 0;
function animStage(ms = 180) {
  if (reducedMotion()) return;
  stage.style.transition = `transform ${ms}ms ease-out`;
  // a transform that does not change fires no transitionend; without the
  // timeout fallback the style would stick and animate the next turn
  const seq = ++animSeq;
  const done = () => { if (seq === animSeq) stage.style.transition = ''; };
  stage.addEventListener('transitionend', done, { once: true });
  setTimeout(done, ms + 80);
}

export function zoomAt(cx, cy, factor) {
  const s0 = scale();
  const s1 = Math.max(0.05, Math.min(64, s0 * factor));
  const k = s1 / s0;
  V.tx = cx - (cx - V.tx) * k;
  V.ty = cy - (cy - V.ty) * k;
  V.zoom *= k;
  applyTransform();
  zoomBadge();
  settleDecode();
  savePos();
}

let decodeTimer = 0;
export function settleDecode() {
  clearTimeout(decodeTimer);
  decodeTimer = setTimeout(() => {
    stage.querySelectorAll('canvas.page').forEach(el => {
      const i = +el.dataset.i;
      const rec = cvCache.get(i);
      const want = neededDecodeW(i);
      if (!rec || rec.bmpW < want * 0.75 || rec.bmpW > want * 3)
        fillCanvas(el, i, want, null);
    });
  }, 180);
}

const pointers = new Map();
let gesture = null;
let tapTimer = 0, lastTapT = 0, lastTapX = 0, lastTapY = 0;

viewport.addEventListener('pointerdown', e => {
  // a click while the mouse magnifier is up just puts it away
  if (loupeOn && e.pointerType === 'mouse') { loupeOff(); return; }
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  clearTimeout(pressT);
  if (pointers.size === 1 && e.pointerType !== 'mouse') {
    const id = e.pointerId, x0 = e.clientX, y0 = e.clientY;
    pressT = setTimeout(() => {
      const p = pointers.get(id);
      if (!p || pointers.size !== 1 || Math.hypot(p.x - x0, p.y - y0) > 10) return;
      clearTimeout(tapTimer);
      gesture = { mode: 'loupe' };
      loupeShow(true, p.x, p.y);
    }, 500);
  }
  try { viewport.setPointerCapture(e.pointerId); } catch { }
  stage.style.transition = '';   // kill any in-flight transform animation
  if (pointers.size === 1) clearTimeout(tapTimer);   // a second tap kills the pending single tap
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    gesture = { mode: 'pinch', d0: Math.hypot(a.x - b.x, a.y - b.y) || 1,
      s0: scale(), z0: V.zoom };
  } else if (pointers.size === 1) {
    const { w, h } = spreadDims();
    const s = scale();
    const overflow = S.layout !== 'flow' &&
      (w * s > viewport.clientWidth + 2 || h * s > viewport.clientHeight + 2);
    gesture = {
      mode: overflow ? 'pan' : 'swipe',
      x0: e.clientX, y0: e.clientY, tx0: V.tx, ty0: V.ty, moved: 0, dx: 0, dy: 0,
      // a tap that dismisses the panel or a menu must not also act on the page
      chrome: $('panel').classList.contains('on') ||
        $('presetmenu').classList.contains('on') || $('openmenu').classList.contains('on'),
    };
    viewport.style.cursor = gesture.mode === 'pan' ? 'grabbing' : '';
  }
});

viewport.addEventListener('pointermove', e => {
  if (!pointers.has(e.pointerId)) return;
  const last = pointers.get(e.pointerId);
  const moved = Math.abs(e.clientX - last.x) + Math.abs(e.clientY - last.y);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (!gesture) return;
  if (gesture.mode === 'loupe') { loupeX = e.clientX; loupeY = e.clientY - LOUPE_LIFT; return; }
  if (gesture.mode === 'pinch' && pointers.size >= 2) {
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
    if (S.layout === 'flow') flowZoomAt(gesture.z0 * d / gesture.d0);
    else zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, (gesture.s0 * d / gesture.d0) / scale());
  } else if (gesture.mode === 'pan') {
    V.tx = gesture.tx0 + e.clientX - gesture.x0;
    V.ty = gesture.ty0 + e.clientY - gesture.y0;
    gesture.moved += moved;
    applyTransform();
  } else if (gesture.mode === 'swipe') {
    gesture.moved += moved;
    gesture.dx = e.clientX - gesture.x0;
    gesture.dy = e.clientY - gesture.y0;
  }
});

viewport.addEventListener('pointerup', e => {
  pointers.delete(e.pointerId);
  viewport.style.cursor = '';
  clearTimeout(pressT);
  if (gesture && gesture.mode === 'loupe') {
    if (!pointers.size) { gesture = null; loupeOff(); }
    return;
  }
  if (gesture && gesture.mode === 'pinch' && pointers.size === 1) {
    // pinch done but one finger is still down: keep dragging, no re-touch needed
    if (S.layout === 'flow') { gesture = null; return; }
    const p = pointers.values().next().value;
    gesture = { mode: 'pan', x0: p.x, y0: p.y, tx0: V.tx, ty0: V.ty,
      moved: 999, dx: 0, dy: 0 };
    return;
  }
  if (pointers.size < 2 && gesture && gesture.mode === 'pinch') gesture = null;
  if (!gesture || pointers.size) return;
  const g = gesture; gesture = null;
  const now = performance.now();
  if (g.moved < 12 && !g.chrome) {
    const near = Math.hypot(e.clientX - lastTapX, e.clientY - lastTapY) <= 40;
    if (now - lastTapT > 280 || !near) {
      lastTapT = now; lastTapX = e.clientX; lastTapY = e.clientY;
      const x = e.clientX / viewport.clientWidth;
      const edge = S.tapzone === 'narrow' ? 0.2 : 0.3;
      const zone = S.layout === 'flow' || S.tapzone === 'off' ? 'mid'
        : x < edge ? 'back' : x > 1 - edge ? 'fwd' : 'mid';
      tapTimer = setTimeout(() => {
        if (zone === 'mid') actions.toggleIdle();
        else ((zone === 'fwd') !== (S.dir === 'rtl')) ? next() : prev();
      }, 300);
    } else {
      lastTapT = 0;
      clearTimeout(tapTimer);   // double tap: zoom, don't turn
      if (S.layout !== 'flow') zoomToggleAt(e.clientX, e.clientY);
    }
  } else if (g.mode === 'swipe' && S.layout !== 'flow' &&
             Math.abs(g.dx) > 60 && Math.abs(g.dx) > Math.abs(g.dy) * 1.4) {
    ((g.dx < 0) !== (S.dir === 'rtl')) ? next() : prev();
  }
});
viewport.addEventListener('pointercancel', e => {
  pointers.delete(e.pointerId);
  clearTimeout(pressT);
  if (gesture && gesture.mode === 'loupe') loupeOff();
  gesture = null;
});
viewport.addEventListener('contextmenu', e => { if (loupeOn || e.pointerType === 'touch') e.preventDefault(); });
// a touch magnifier in scroll layout must not also scroll the column
flow.addEventListener('touchmove', e => { if (loupeOn && e.cancelable) e.preventDefault(); }, { passive: false });

const wheelDy = e => e.deltaY *
  (e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? viewport.clientHeight : 1);
viewport.addEventListener('wheel', e => {
  const dy = wheelDy(e);
  if (S.layout === 'flow') {
    if (S.wheel === 'zoom' || e.ctrlKey) { e.preventDefault(); flowZoom(dy); }
    return;   // otherwise let the column scroll natively
  }
  e.preventDefault();
  if (S.wheel === 'zoom' || e.ctrlKey) {   // ctrl+wheel is how trackpad pinch arrives
    zoomAt(e.clientX, e.clientY, Math.exp(-dy * 0.0018));
  } else {
    const now = performance.now();
    // cooldown keeps trackpad momentum from flipping several pages per flick
    if (now - wheelTurnT < 350) return;
    wheelAccum += dy;
    clearTimeout(wheelTimer);
    wheelTimer = setTimeout(() => wheelAccum = 0, 250);
    if (Math.abs(wheelAccum) > 120) {
      wheelTurnT = now;
      (wheelAccum > 0) ? next() : prev();
      wheelAccum = 0;
    }
  }
}, { passive: false });
let wheelAccum = 0, wheelTimer = 0, wheelTurnT = -Infinity;

export function resetZoom() {
  V.zoom = 1;
  const s = scale();
  V.tx = (viewport.clientWidth - spreadDims().w * s) / 2;
  V.ty = (viewport.clientHeight - spreadDims().h * s) / 2;
  animStage();
  applyTransform(); settleDecode(); zoomBadge();
  savePos();
}

function zoomToggleAt(x, y) {
  if (V.zoom < 1.5) {
    animStage();
    zoomAt(x, y, 2.5 / V.zoom);
  } else resetZoom();
}

// ---------- magnifier ----------

const loupeEl = $('loupe'), loupeCv = loupeEl.querySelector('canvas');
const LOUPE = 180, LOUPE_ZOOM = 2.5;
let loupeOn = false, loupeX = 0, loupeY = 0, loupeRAF = 0, pressT = 0, mouseX = -1, mouseY = -1;
// on touch the lens sits above the finger so the finger does not cover it
let LOUPE_LIFT = 0;
window.addEventListener('pointermove', e => {
  if (e.pointerType !== 'mouse') return;
  mouseX = e.clientX; mouseY = e.clientY;
  if (loupeOn && !gesture) { loupeX = mouseX; loupeY = mouseY; }
}, { passive: true });

function loupeShow(on, x, y, touch = true) {
  loupeOn = on;
  loupeEl.classList.toggle('on', on);
  if (!on) { cancelAnimationFrame(loupeRAF); loupeRAF = 0; return; }
  LOUPE_LIFT = touch ? LOUPE * .7 : 0;
  loupeX = x; loupeY = y - LOUPE_LIFT;
  if (!loupeRAF) loupeRAF = requestAnimationFrame(drawLoupe);
}
export function loupeToggle() {
  if (loupeOn) return loupeOff();
  const x = mouseX >= 0 ? mouseX : innerWidth / 2, y = mouseY >= 0 ? mouseY : innerHeight / 2;
  loupeShow(true, x, y, false);
}
export function loupeOff() {
  if (gesture && gesture.mode === 'loupe') gesture = null;
  clearHiLoupe();
  loupeShow(false);
}

const hiLoupe = new Map();
let hiLoupeBytes = 0;
function dropHiLoupe(key) {
  const rec = hiLoupe.get(key);
  if (!rec) return;
  if (rec.cv) hiLoupeBytes -= rec.cv.width * rec.cv.height * 4;
  if (rec.cv) rec.cv.width = 0;
  hiLoupe.delete(key);
}
function clearHiLoupe() {
  for (const k of [...hiLoupe.keys()]) dropHiLoupe(k);
  hiLoupeBytes = 0;
}
export function loupeHiResWidths() {
  return [...hiLoupe.values()].map(rec => rec.cv ? rec.cv.width : 0);
}
function loupePage(cv, cssW, dpr, sliced) {
  if (sliced) return cv;
  const holder = cv.closest('.flowholder');
  const i = cv.dataset.i != null ? +cv.dataset.i : holder ? +holder.dataset.i : NaN;
  if (!Number.isInteger(i)) return cv;
  const want = Math.min(3200, MAX_DECODE_SIDE, Math.max(1, Math.round(cssW * LOUPE_ZOOM * dpr)));
  if (cv.width >= want * .9) return cv;
  const key = `${fileKey}:${i}:${want}:${V.rot}:${S.crop}`;
  let rec = hiLoupe.get(key);
  if (rec && rec.cv) return rec.cv;
  if (!rec) {
    rec = { cv: null };
    hiLoupe.set(key, rec);
    while (hiLoupe.size > 3) dropHiLoupe(hiLoupe.keys().next().value);
    renderPage(i, want, false).then(out => {
      if (hiLoupe.get(key) !== rec) { out.width = 0; return; }
      rec.cv = out;
      hiLoupeBytes += out.width * out.height * 4;
      while (hiLoupe.size > 3 || hiLoupeBytes > 72 * 1024 * 1024) {
        const k = hiLoupe.keys().next().value;
        if (k == null) break;
        dropHiLoupe(k);
      }
    }).catch(() => { if (hiLoupe.get(key) === rec) dropHiLoupe(key); });
  }
  return cv;
}

// redrawn every frame so page turns, scrolling and decodes show up live
function drawLoupe() {
  loupeRAF = 0;
  if (!loupeOn) return;
  const dpr = devicePixelRatio || 1, n = Math.round(LOUPE * dpr);
  if (loupeCv.width !== n) { loupeCv.width = n; loupeCv.height = n; }
  const g = loupeCv.getContext('2d');
  g.clearRect(0, 0, n, n);
  const cx = Math.max(LOUPE / 2, Math.min(innerWidth - LOUPE / 2, loupeX));
  const cy = Math.max(LOUPE / 2, Math.min(innerHeight - LOUPE / 2, loupeY));
  loupeEl.style.transform = `translate(${cx - LOUPE / 2}px,${cy - LOUPE / 2}px)`;
  // the point under the finger or cursor, not the clamped lens centre
  const px = loupeX, py = loupeY + LOUPE_LIFT, half = LOUPE / 2 / LOUPE_ZOOM;
  g.filter = `brightness(${S.dim / 100}) contrast(${S.contrast / 100}) saturate(${S.sat / 100})`;
  g.imageSmoothingQuality = 'high';
  const sel = S.layout === 'flow' ? '#flowcol canvas.flowpage' : '#stage canvas.page';
  for (const cv of document.querySelectorAll(sel)) {
    if (!cv.width) continue;
    const r = cv.getBoundingClientRect();
    if (r.right < px - half || r.left > px + half || r.bottom < py - half || r.top > py + half) continue;
    const holder = cv.closest('.flowholder');
    const sliced = holder && holder.querySelectorAll('canvas').length > 1;
    const src = loupePage(cv, r.width, dpr, sliced);
    g.drawImage(src, ((r.left - px) * LOUPE_ZOOM + LOUPE / 2) * dpr, ((r.top - py) * LOUPE_ZOOM + LOUPE / 2) * dpr,
      r.width * LOUPE_ZOOM * dpr, r.height * LOUPE_ZOOM * dpr);
  }
  loupeRAF = requestAnimationFrame(drawLoupe);
}
