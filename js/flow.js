// flow.js - continuous scroll layout

import { ensureAllDims, renderPage, rotatedDims } from './decode.js';
import { archive, pages, savePos } from './book.js';
import { pageLabel, zoomBadge } from './hud.js';
import { S } from './settings.js';
import { V } from './state.js';
import { MAX_DECODE_SIDE, flow, flowcol, stage, toast, viewport } from './util.js';

export function applyFlowCol() {
  flowcol.classList.toggle('gapless', S.flowgap === 'gapless');
}
// ---------- continuous scroll mode ----------

const flowState = { built: 0, io: null };
let flowDecodeT = 0, flowBuildGen = 0;

function flowWidthPx() {
  return Math.round(Math.min(viewport.clientWidth * S.floww / 100, 1400) * V.zoom);
}

function buildFlow(done) {
  flowcol.replaceChildren();
  flowState.io && flowState.io.disconnect();
  const io = new IntersectionObserver(es => {
    for (const en of es) {
      const holder = en.target;
      const i = +holder.dataset.i;
      if (!en.isIntersecting) {
        // out of view: free the pixels, the holder keeps the layout space
        if (holder.dataset.done) {
          const cv = holder.querySelector('canvas');
          if (cv) cv.width = 0;
          holder.replaceChildren();
          delete holder.dataset.done;
        }
        continue;
      }
      if (holder.dataset.done) continue;
      holder.dataset.done = '1';
      const d = rotatedDims(i);
      const target = Math.min(holder.clientWidth * devicePixelRatio * 1.5, MAX_DECODE_SIDE, d.w);
      renderPage(i, target, false).then(cv => {
        if (!holder.isConnected || !holder.dataset.done) return;
        cv.className = 'flowpage';
        holder.replaceChildren(cv);
      }).catch(e => toast(`Page ${i + 1}: ${e.message}`));
    }
  }, { root: flow, rootMargin: '150% 0px' });
  flowState.io = io;

  const colW = flowWidthPx();
  // thousands of holders in one frame janks; append in batches instead
  const gen = ++flowBuildGen;
  let i = 0;
  const step = () => {
    if (gen !== flowBuildGen) return;
    const end = Math.min(pages.length, i + 250);
    for (; i < end; i++) {
      const holder = document.createElement('div');
      holder.className = 'flowholder';
      holder.dataset.i = i;
      const d = rotatedDims(i);
      holder.style.width = colW + 'px';
      holder.style.height = Math.round(colW * d.h / d.w) + 'px';
      flowcol.appendChild(holder);
      io.observe(holder);
    }
    if (i < pages.length) { setTimeout(step, 0); return; }
    flowState.built = pages.length;
    done && done();
  };
  step();
}

export function enterFlow() {
  stage.style.display = 'none';
  flow.classList.add('on');
  const arc = archive;
  ensureAllDims().then(() => {
    if (S.layout !== 'flow' || archive !== arc) return;
    buildFlow(() => scrollToPage(V.idx, true));
  });
}

export function exitFlow() {
  flowKeyStop();
  flow.classList.remove('on');
  stage.style.display = '';
}

export const rebuildFlow = () => buildFlow(() => scrollToPage(V.idx, true));

export function scrollToPage(i, instant) {
  i = Math.max(0, Math.min(pages.length - 1, i));
  flowKeyStop();
  const el = flowcol.children[i];
  if (el) {
    // smooth only for single page turns; a long smooth jump whips through the book
    const smooth = !instant && S.anim === 'on' && Math.abs(i - V.idx) <= 1;
    flow.scrollTo({ top: el.offsetTop - (S.flowgap === 'gapless' ? 0 : 12), behavior: smooth ? 'smooth' : 'auto' });
  }
  V.idx = i;
  pageLabel();
  savePos();
}

// arrow keys scroll at a fixed pace the moment the key goes down and stop
// the frame it comes up; any other scroll input takes over immediately
let fkeyV = 0, fkeyRAF = 0, fkeyT = 0;
export function flowKeyStop() {
  fkeyV = 0;
  if (fkeyRAF) { cancelAnimationFrame(fkeyRAF); fkeyRAF = 0; }
}
export function flowKeyScroll(v) {
  fkeyV = v;
  if (!v || fkeyRAF) { if (!v) flowKeyStop(); return; }
  fkeyT = performance.now();
  const step = now => {
    const dt = Math.min(0.1, (now - fkeyT) / 1000);
    fkeyT = now;
    const max = flow.scrollHeight - flow.clientHeight;
    const nt = Math.max(0, Math.min(max, flow.scrollTop + fkeyV * 620 * dt));
    if ((fkeyV > 0 && nt >= max) || (fkeyV < 0 && nt <= 0)) fkeyV = 0;
    flow.scrollTop = nt;
    fkeyRAF = fkeyV ? requestAnimationFrame(step) : 0;
  };
  fkeyRAF = requestAnimationFrame(step);
}
flow.addEventListener('wheel', flowKeyStop, { passive: true });
flow.addEventListener('touchstart', flowKeyStop, { passive: true });
flow.addEventListener('pointerdown', flowKeyStop, { passive: true });

let flowWRAF = 0;
function applyFlowWidths() {
  const colW = flowWidthPx();
  for (const holder of flowcol.children) {
    const d = rotatedDims(+holder.dataset.i);
    holder.style.width = colW + 'px';
    holder.style.height = Math.round(colW * d.h / d.w) + 'px';
  }
}
function redecodeVisible() {
  flowcol.querySelectorAll('.flowholder[data-done]').forEach(holder => {
    const i = +holder.dataset.i;
    const want = Math.min(holder.clientWidth * devicePixelRatio * 1.5, MAX_DECODE_SIDE, rotatedDims(i).w);
    const cv = holder.querySelector('canvas');
    if (!cv || cv.width < want * 0.7 || cv.width > want * 3) {
      delete holder.dataset.done;
      holder.replaceChildren();
      holder.dataset.done = '1';
      renderPage(i, want, false).then(nc => {
        if (!holder.isConnected || !holder.dataset.done) return;
        nc.className = 'flowpage';
        holder.replaceChildren(nc);
      }).catch(() => { delete holder.dataset.done; });   // let the observer retry on next pass
    }
  });
}
// wheel ticks and pinch moves arrive faster than frames; relayout once per frame
export function scheduleFlowWidths() {
  if (flowWRAF) return;
  flowWRAF = requestAnimationFrame(() => {
    flowWRAF = 0;
    if (S.layout !== 'flow' || !flowState.built) return;
    applyFlowWidths();
    scrollToPage(V.idx, true);
    clearTimeout(flowDecodeT);
    flowDecodeT = setTimeout(redecodeVisible, 250);
  });
}
export function flowZoomAt(z) {
  V.zoom = Math.min(4, Math.max(0.3, z));
  zoomBadge();
  scheduleFlowWidths();
}
export function flowZoom(dy) { flowZoomAt(V.zoom * Math.exp(-dy * 0.0018)); }

flow.addEventListener('scroll', () => {
  if (S.layout !== 'flow') return;
  const top = flow.scrollTop + flow.clientHeight / 3;
  const kids = flowcol.children;
  let lo = 0, hi = kids.length - 1, cur = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (kids[mid].offsetTop <= top) { cur = mid; lo = mid + 1; } else hi = mid - 1;
  }
  if (cur !== V.idx) { V.idx = cur; pageLabel(); savePos(); }
});

export function resetFlow() {
  flowState.built = 0; flowBuildGen++;
  flowState.io && flowState.io.disconnect();
  flowcol.replaceChildren();
}
