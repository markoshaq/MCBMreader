// flow.js - continuous scroll layout

import { cvCache, ensureAllDims, renderPage, rotatedDims, slicePage } from './decode.js';
import { archive, pages, savePos } from './book.js';
import { pageLabel, zoomBadge } from './hud.js';
import { S, fkeyMul } from './settings.js';
import { V } from './state.js';
import { MAX_DECODE_SIDE, flow, flowcol, stage, toast, viewport } from './util.js';

export function applyFlowCol() {
  flowcol.classList.toggle('gapless', S.flowgap === 'gapless');
  flowcol.classList.toggle('webtoon', S.webtoon === 'on');
}
export function applyFlowSb() {
  flow.classList.toggle('nosb', S.flowsb === 'off');
}
// ---------- continuous scroll mode ----------

const flowState = { built: 0, io: null };
let flowDecodeT = 0, flowBuildGen = 0, flowWPass = 0;

function flowWidthPx() {
  // only width fit maps onto a column; the rest stay on the width slider.
  // webtoon is always full bleed
  const base = S.webtoon === 'on' || S.fit === 'width' ? flow.clientWidth
    : Math.min(viewport.clientWidth * S.floww / 100, 1400);
  return Math.round(base * V.zoom);
}

function buildFlow(done) {
  flowWPass++;   // stop a chunked width pass still walking the old holders
  flowcol.replaceChildren();
  flowState.built = 0;
  flowState.io && flowState.io.disconnect();
  const io = new IntersectionObserver(es => {
    for (const en of es) {
      const holder = en.target;
      const i = +holder.dataset.i;
      if (!en.isIntersecting) {
        // out of view: free the pixels, the holder keeps the layout space.
        // a canvas still owned by cvCache keeps its pixels so re-entry is free
        if (holder.dataset.done) {
          const rec = cvCache.get(i);
          const kept = rec && (rec.cvs || [rec.cv]);
          holder.querySelectorAll('canvas').forEach(cv => {
            if (!kept || !kept.includes(cv)) cv.width = 0;
          });
          holder.replaceChildren();
          delete holder.dataset.done;
        }
        continue;
      }
      if (holder.dataset.done) continue;
      holder.dataset.done = '1';
      fillHolder(holder, i, e => toast(`Page ${i + 1}: ${e.message}`));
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

function flowTargetW(i, cssW) {
  const d = rotatedDims(i);
  const srcCap = archive && archive.vector ? Infinity : d.w;
  return Math.min(cssW * devicePixelRatio * 1.5, MAX_DECODE_SIDE, srcCap);
}

// tall pages decode as stacked slices in webtoon, one canvas otherwise
function fillHolder(holder, i, onerr) {
  const d = rotatedDims(i);
  const target = flowTargetW(i, holder.clientWidth);
  const job = S.webtoon === 'on' && d.h > MAX_DECODE_SIDE
    ? slicePage(i, target) : renderPage(i, target, true).then(cv => [cv]);
  job.then(cvs => {
    if (!holder.isConnected || !holder.dataset.done) return;
    for (const cv of cvs) {
      cv.className = 'flowpage';
      cv.removeAttribute('style');
      cv.setAttribute('role', 'img');
      cv.setAttribute('aria-label', `Page ${i + 1}`);
      holder.appendChild(cv);
    }
  }).catch(onerr);
}

export function enterFlow() {
  stage.style.display = 'none';
  flow.classList.add('on');
  applyFlowCol();
  const arc = archive;
  // build on provisional heights right away; once the full index lands,
  // correct the holder sizes and snap back to the target page unless the
  // reader has scrolled somewhere else in the meantime
  const target = V.idx;
  let top0 = 0;
  buildFlow(() => { scrollToPage(target, true); top0 = flow.scrollTop; });
  // 400ms: let the first viewport decodes finish before the index competes
  setTimeout(() => {
    if (S.layout !== 'flow' || archive !== arc) return;
    ensureAllDims().then(() => {
      if (S.layout !== 'flow' || archive !== arc) return;
      if (Math.abs(flow.scrollTop - top0) < 4) scrollToPage(target, true);
      scheduleFlowWidths();
    }).catch(() => { });
  }, 400);
}

export function exitFlow() {
  flowKeyStop();
  clearTimeout(flowSaveTimer);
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
    flow.scrollTo({ top: el.offsetTop - (S.flowgap === 'gapless' || S.webtoon === 'on' ? 0 : 12), behavior: smooth ? 'smooth' : 'auto' });
  }
  V.idx = i;
  pageLabel();
  savePos();
}

// arrow keys scroll at the configured pace the moment the key goes down and
// stop the frame it comes up; any other scroll input takes over immediately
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
    const nt = Math.max(0, Math.min(max, flow.scrollTop + fkeyV * 620 * fkeyMul() * dt));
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
// style writes on every holder jank when done in one frame; chunk like buildFlow
function applyFlowWidths(done) {
  const pass = ++flowWPass;
  const colW = flowWidthPx();
  const kids = flowcol.children;
  let i = 0;
  const step = () => {
    if (pass !== flowWPass) return;
    const end = Math.min(kids.length, i + 250);
    for (; i < end; i++) {
      const holder = kids[i];
      if (!holder) return;
      const d = rotatedDims(+holder.dataset.i);
      holder.style.width = colW + 'px';
      holder.style.height = Math.round(colW * d.h / d.w) + 'px';
    }
    if (i < kids.length) { requestAnimationFrame(step); return; }
    done && done();
  };
  step();
}
function redecodeVisible() {
  flowcol.querySelectorAll('.flowholder[data-done]').forEach(holder => {
    const i = +holder.dataset.i;
    const want = flowTargetW(i, holder.clientWidth);
    const rec = cvCache.get(i);
    const cv = holder.querySelector('canvas');
    const cur = rec ? rec.bmpW : (cv ? cv.width : 0);
    if (!cur || cur < want * 0.7 || cur > want * 3) {
      delete holder.dataset.done;
      holder.replaceChildren();
      holder.dataset.done = '1';
      // let the observer retry on next pass if the decode fails
      fillHolder(holder, i, () => { delete holder.dataset.done; });
    }
  });
}
// wheel ticks and pinch moves arrive faster than frames; relayout once per frame
export function scheduleFlowWidths() {
  if (flowWRAF) return;
  flowWRAF = requestAnimationFrame(() => {
    flowWRAF = 0;
    if (S.layout !== 'flow' || !flowState.built) return;
    // anchor the page under the viewport top so relayout does not snap scroll
    const i = V.idx, kid = flowcol.children[i];
    const off = kid ? flow.scrollTop - kid.offsetTop : 0;
    applyFlowWidths(() => {
      if (kid && kid.isConnected) {
        const max = flow.scrollHeight - flow.clientHeight;
        flow.scrollTop = Math.max(0, Math.min(max,
          flowcol.children[i].offsetTop + off));
      }
      clearTimeout(flowDecodeT);
      flowDecodeT = setTimeout(redecodeVisible, 250);
    });
  });
}
export function flowZoomAt(z) {
  V.zoom = Math.min(4, Math.max(0.3, z));
  zoomBadge();
  scheduleFlowWidths();
  savePos();
}
export function flowZoom(dy) { flowZoomAt(V.zoom * Math.exp(-dy * 0.0018)); }

// a fling crosses pages faster than frames; savePos writes localStorage
// twice per call, so persist at most every 400ms plus once at scroll end
let flowSaveT = 0, flowSaveTimer = 0;
function flowSavePos() {
  const now = performance.now();
  if (now - flowSaveT >= 400) { flowSaveT = now; savePos(); return; }
  clearTimeout(flowSaveTimer);
  flowSaveTimer = setTimeout(() => { flowSaveT = performance.now(); savePos(); },
    400 - (now - flowSaveT));
}

flow.addEventListener('scroll', () => {
  if (S.layout !== 'flow' || flowState.built !== pages.length) return;
  const top = flow.scrollTop + flow.clientHeight / 3;
  const kids = flowcol.children;
  let lo = 0, hi = kids.length - 1, cur = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (kids[mid].offsetTop <= top) { cur = mid; lo = mid + 1; } else hi = mid - 1;
  }
  if (cur !== V.idx) { V.idx = cur; pageLabel(); flowSavePos(); }
});

export function resetFlow() {
  flowState.built = 0; flowBuildGen++; flowWPass++;
  flowState.io && flowState.io.disconnect();
  flowcol.replaceChildren();
  clearTimeout(flowSaveTimer);
}
