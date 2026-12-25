// flow.js - continuous scroll layout

import { canvasCache, ensureAllDims, renderPage, rotatedDims, slicePage } from './decode.js';
import { currentArchive, pages, savePos } from './book.js';
import { pageLabel, zoomBadge } from './hud.js';
import { settings, scrollSpeedMul } from './settings.js';
import { viewState } from './state.js';
import { MAX_DECODE_SIDE, flow, flowColumn, stage, toast, viewport } from './util.js';

export function applyFlowCol() {
  flowColumn.classList.toggle('gapless', settings.flowgap === 'gapless');
  flowColumn.classList.toggle('webtoon', settings.webtoon === 'on');
}
export function applyFlowSb() {
  flow.classList.toggle('nosb', settings.flowsb === 'off');
}
// ---------- continuous scroll mode ----------

const flowState = { built: 0, observer: null };
let flowDecodeTimer = 0, flowBuildGen = 0, flowWPass = 0;

function flowWidthPx() {
  // only width fit maps onto a column; the rest stay on the width slider.
  // webtoon is always full bleed
  const base = settings.webtoon === 'on' || settings.fit === 'width' ? flow.clientWidth
    : Math.min(viewport.clientWidth * settings.floww / 100, 1400);
  return Math.round(base * viewState.zoom);
}

function buildFlow(done) {
  flowWPass++;   // stop a chunked width pass still walking the old holders
  flowColumn.replaceChildren();
  flowState.built = 0;
  flowState.observer && flowState.observer.disconnect();
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const holder = entry.target;
      const idx = +holder.dataset.i;
      if (!entry.isIntersecting) {
        // out of view: free the pixels, the holder keeps the layout space.
        // a canvas still owned by canvasCache keeps its pixels so re-entry is free
        if (holder.dataset.done) {
          const cached = canvasCache.get(idx);
          const kept = cached && (cached.canvasList || [cached.canvas]);
          holder.querySelectorAll('canvas').forEach(canvas => {
            if (!kept || !kept.includes(canvas)) canvas.width = 0;
          });
          holder.replaceChildren();
          delete holder.dataset.done;
        }
        continue;
      }
      if (holder.dataset.done) continue;
      holder.dataset.done = '1';
      fillHolder(holder, idx, error => toast(`Page ${idx + 1}: ${error.message}`));
    }
  }, { root: flow, rootMargin: '150% 0px' });
  flowState.observer = observer;

  const colWidth = flowWidthPx();
  // thousands of holders in one frame janks; append in batches instead
  const generation = ++flowBuildGen;
  let idx = 0;
  const step = () => {
    if (generation !== flowBuildGen) return;
    const end = Math.min(pages.length, idx + 250);
    for (; idx < end; idx++) {
      const holder = document.createElement('div');
      holder.className = 'flowholder';
      holder.dataset.i = idx;
      const dims = rotatedDims(idx);
      holder.style.width = colWidth + 'px';
      holder.style.height = Math.round(colWidth * dims.h / dims.w) + 'px';
      flowColumn.appendChild(holder);
      observer.observe(holder);
    }
    if (idx < pages.length) { setTimeout(step, 0); return; }
    flowState.built = pages.length;
    done && done();
  };
  step();
}

function flowTargetW(idx, cssWidth) {
  const dims = rotatedDims(idx);
  const srcCap = currentArchive && currentArchive.vector ? Infinity : dims.w;
  return Math.min(cssWidth * devicePixelRatio * 1.5, MAX_DECODE_SIDE, srcCap);
}

// tall pages decode as stacked slices in webtoon, one canvas otherwise
function fillHolder(holder, idx, onError) {
  const dims = rotatedDims(idx);
  const targetW = flowTargetW(idx, holder.clientWidth);
  const job = settings.webtoon === 'on' && dims.h > MAX_DECODE_SIDE
    ? slicePage(idx, targetW) : renderPage(idx, targetW, true).then(canvas => [canvas]);
  job.then(canvasList => {
    if (!holder.isConnected || !holder.dataset.done) return;
    for (const canvas of canvasList) {
      canvas.className = 'flowpage';
      canvas.removeAttribute('style');
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', `Page ${idx + 1}`);
      holder.appendChild(canvas);
    }
  }).catch(onError);
}

export function enterFlow() {
  stage.style.display = 'none';
  flow.classList.add('on');
  applyFlowCol();
  const archive = currentArchive;
  // build on provisional heights right away; once the full index lands,
  // correct the holder sizes and snap back to the target page unless the
  // reader has scrolled somewhere else in the meantime
  const target = viewState.idx;
  let topBefore = 0;
  buildFlow(() => { scrollToPage(target, true); topBefore = flow.scrollTop; });
  // 400ms: let the first viewport decodes finish before the index competes
  setTimeout(() => {
    if (settings.layout !== 'flow' || currentArchive !== archive) return;
    ensureAllDims().then(() => {
      if (settings.layout !== 'flow' || currentArchive !== archive) return;
      if (Math.abs(flow.scrollTop - topBefore) < 4) scrollToPage(target, true);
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

export const rebuildFlow = () => buildFlow(() => scrollToPage(viewState.idx, true));

export function scrollToPage(idx, instant) {
  idx = Math.max(0, Math.min(pages.length - 1, idx));
  flowKeyStop();
  const element = flowColumn.children[idx];
  if (element) {
    // smooth only for single page turns; a long smooth jump whips through the book
    const smooth = !instant && settings.anim === 'on' && Math.abs(idx - viewState.idx) <= 1;
    flow.scrollTo({ top: element.offsetTop - (settings.flowgap === 'gapless' || settings.webtoon === 'on' ? 0 : 12), behavior: smooth ? 'smooth' : 'auto' });
  }
  viewState.idx = idx;
  pageLabel();
  savePos();
}

// arrow keys scroll at the configured pace the moment the key goes down and
// stop the frame it comes up; any other scroll input takes over immediately
let keyVel = 0, keyFrame = 0, keyTime = 0;
export function flowKeyStop() {
  keyVel = 0;
  if (keyFrame) { cancelAnimationFrame(keyFrame); keyFrame = 0; }
}
export function flowKeyScroll(direction) {
  keyVel = direction;
  if (!direction || keyFrame) { if (!direction) flowKeyStop(); return; }
  keyTime = performance.now();
  const step = now => {
    const dt = Math.min(0.1, (now - keyTime) / 1000);
    keyTime = now;
    const max = flow.scrollHeight - flow.clientHeight;
    const nextScrollTop = Math.max(0, Math.min(max, flow.scrollTop + keyVel * 620 * scrollSpeedMul() * dt));
    if ((keyVel > 0 && nextScrollTop >= max) || (keyVel < 0 && nextScrollTop <= 0)) keyVel = 0;
    flow.scrollTop = nextScrollTop;
    keyFrame = keyVel ? requestAnimationFrame(step) : 0;
  };
  keyFrame = requestAnimationFrame(step);
}
flow.addEventListener('wheel', flowKeyStop, { passive: true });
flow.addEventListener('touchstart', flowKeyStop, { passive: true });
flow.addEventListener('pointerdown', flowKeyStop, { passive: true });

let flowWRAF = 0;
// style writes on every holder jank when done in one frame; chunk like buildFlow
function applyFlowWidths(done) {
  const passId = ++flowWPass;
  const colWidth = flowWidthPx();
  const holders = flowColumn.children;
  let idx = 0;
  const step = () => {
    if (passId !== flowWPass) return;
    const end = Math.min(holders.length, idx + 250);
    for (; idx < end; idx++) {
      const holder = holders[idx];
      if (!holder) return;
      const dims = rotatedDims(+holder.dataset.i);
      holder.style.width = colWidth + 'px';
      holder.style.height = Math.round(colWidth * dims.h / dims.w) + 'px';
    }
    if (idx < holders.length) { requestAnimationFrame(step); return; }
    done && done();
  };
  step();
}
function redecodeVisible() {
  if (settings.layout !== 'flow' || !flowState.built) return;
  flowColumn.querySelectorAll('.flowholder[data-done]').forEach(holder => {
    const idx = +holder.dataset.i;
    const wantedWidth = flowTargetW(idx, holder.clientWidth);
    const cached = canvasCache.get(idx);
    const canvas = holder.querySelector('canvas');
    const currentWidth = cached ? cached.bitmapWidth : (canvas ? canvas.width : 0);
    if (!currentWidth || currentWidth < wantedWidth * 0.7 || currentWidth > wantedWidth * 3) {
      delete holder.dataset.done;
      holder.replaceChildren();
      holder.dataset.done = '1';
      // let the observer retry on next pass if the decode fails
      fillHolder(holder, idx, () => { delete holder.dataset.done; });
    }
  });
}
// wheel ticks and pinch moves arrive faster than frames; relayout once per frame
export function scheduleFlowWidths() {
  if (flowWRAF) return;
  flowWRAF = requestAnimationFrame(() => {
    flowWRAF = 0;
    if (settings.layout !== 'flow' || !flowState.built) return;
    // anchor the page under the viewport top so relayout does not snap scroll
    const idx = viewState.idx, holder = flowColumn.children[idx];
    const scrollOff = holder ? flow.scrollTop - holder.offsetTop : 0;
    applyFlowWidths(() => {
      if (holder && holder.isConnected) {
        const max = flow.scrollHeight - flow.clientHeight;
        flow.scrollTop = Math.max(0, Math.min(max,
          flowColumn.children[idx].offsetTop + scrollOff));
      }
      clearTimeout(flowDecodeTimer);
      flowDecodeTimer = setTimeout(redecodeVisible, 250);
    });
  });
}
export function flowZoomAt(zoom) {
  viewState.zoom = Math.min(4, Math.max(0.3, zoom));
  zoomBadge();
  scheduleFlowWidths();
  savePos();
}
export function flowZoom(deltaY) { flowZoomAt(viewState.zoom * Math.exp(-deltaY * 0.0018)); }

// a fling crosses pages faster than frames; savePos writes localStorage
// twice per call, so persist at most every 400ms plus once at scroll end
let flowSaveAt = 0, flowSaveTimer = 0;
function flowSavePos() {
  const now = performance.now();
  if (now - flowSaveAt >= 400) { flowSaveAt = now; savePos(); return; }
  clearTimeout(flowSaveTimer);
  flowSaveTimer = setTimeout(() => { flowSaveAt = performance.now(); savePos(); },
    400 - (now - flowSaveAt));
}

flow.addEventListener('scroll', () => {
  if (settings.layout !== 'flow' || flowState.built !== pages.length) return;
  const probeY = flow.scrollTop + flow.clientHeight / 3;
  const holders = flowColumn.children;
  let low = 0, high = holders.length - 1, found = 0;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (holders[middle].offsetTop <= probeY) { found = middle; low = middle + 1; } else high = middle - 1;
  }
  if (found !== viewState.idx) { viewState.idx = found; pageLabel(); flowSavePos(); }
});

export function resetFlow() {
  flowState.built = 0; flowBuildGen++; flowWPass++;
  flowState.observer && flowState.observer.disconnect();
  flowColumn.replaceChildren();
  clearTimeout(flowSaveTimer);
}
