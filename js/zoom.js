// zoom.js - zoom, pan, pinch, swipe, wheel, tap gestures
import { actions } from './actions.js';
import { cvCache, fillCanvas } from './decode.js';
import { flowZoom, flowZoomAt } from './flow.js';
import { zoomBadge } from './hud.js';
import { applyTransform, neededDecodeW, scale, spreadDims } from './layout.js';
import { S, reducedMotion } from './settings.js';
import { V } from './state.js';
import { stage, viewport } from './util.js';
import { next, prev } from './view.js';

function animStage(ms = 180) {
  if (reducedMotion()) return;
  stage.style.transition = `transform ${ms}ms ease-out`;
  stage.addEventListener('transitionend', () => { stage.style.transition = ''; }, { once: true });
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
}

let decodeTimer = 0;
function settleDecode() {
  clearTimeout(decodeTimer);
  decodeTimer = setTimeout(() => {
    stage.querySelectorAll('canvas.page').forEach(el => {
      const i = +el.dataset.i;
      const rec = cvCache.get(i);
      if (!rec) return;
      const want = neededDecodeW(i);
      if (rec.bmpW < want * 0.75 || rec.bmpW > want * 3)
        fillCanvas(el, i, want, null);
    });
  }, 180);
}

const pointers = new Map();
let gesture = null;
let tapTimer = 0, lastTapT = 0, lastTapX = 0, lastTapY = 0;

viewport.addEventListener('pointerdown', e => {
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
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
    };
    viewport.style.cursor = gesture.mode === 'pan' ? 'grabbing' : '';
  }
});

viewport.addEventListener('pointermove', e => {
  if (!pointers.has(e.pointerId)) return;
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (!gesture) return;
  if (gesture.mode === 'pinch' && pointers.size >= 2) {
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
    if (S.layout === 'flow') flowZoomAt(gesture.z0 * d / gesture.d0);
    else zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, (gesture.s0 * d / gesture.d0) / scale());
  } else if (gesture.mode === 'pan') {
    V.tx = gesture.tx0 + e.clientX - gesture.x0;
    V.ty = gesture.ty0 + e.clientY - gesture.y0;
    gesture.moved += Math.abs(e.movementX) + Math.abs(e.movementY);
    applyTransform();
  } else if (gesture.mode === 'swipe') {
    gesture.moved += Math.abs(e.movementX) + Math.abs(e.movementY);
    gesture.dx = e.clientX - gesture.x0;
    gesture.dy = e.clientY - gesture.y0;
  }
});

viewport.addEventListener('pointerup', e => {
  pointers.delete(e.pointerId);
  viewport.style.cursor = '';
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
  if (g.moved < 12) {
    const near = Math.hypot(e.clientX - lastTapX, e.clientY - lastTapY) <= 40;
    if (now - lastTapT > 280 || !near) {
      lastTapT = now; lastTapX = e.clientX; lastTapY = e.clientY;
      const x = e.clientX / viewport.clientWidth;
      const zone = S.layout === 'flow' ? 'mid' : x < 0.3 ? 'back' : x > 0.7 ? 'fwd' : 'mid';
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
viewport.addEventListener('pointercancel', e => { pointers.delete(e.pointerId); gesture = null; });

viewport.addEventListener('wheel', e => {
  if (S.layout === 'flow') {
    if (S.wheel === 'zoom' || e.ctrlKey) { e.preventDefault(); flowZoom(e.deltaY); }
    return;   // otherwise let the column scroll natively
  }
  e.preventDefault();
  if (S.wheel === 'zoom' || e.ctrlKey) {   // ctrl+wheel is how trackpad pinch arrives
    zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.0018));
  } else {
    const now = performance.now();
    // cooldown keeps trackpad momentum from flipping several pages per flick
    if (now - wheelTurnT < 350) return;
    wheelAccum += e.deltaY;
    clearTimeout(wheelTimer);
    wheelTimer = setTimeout(() => wheelAccum = 0, 250);
    if (Math.abs(wheelAccum) > 120) {
      wheelTurnT = now;
      (wheelAccum > 0) ? next() : prev();
      wheelAccum = 0;
    }
  }
}, { passive: false });
let wheelAccum = 0, wheelTimer = 0, wheelTurnT = 0;

export function resetZoom() {
  V.zoom = 1;
  const s = scale();
  V.tx = (viewport.clientWidth - spreadDims().w * s) / 2;
  V.ty = (viewport.clientHeight - spreadDims().h * s) / 2;
  animStage();
  applyTransform(); settleDecode(); zoomBadge();
}

function zoomToggleAt(x, y) {
  if (V.zoom < 1.5) {
    animStage();
    zoomAt(x, y, 2.5 / V.zoom);
  } else resetZoom();
}
