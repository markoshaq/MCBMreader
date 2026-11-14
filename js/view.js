// view.js - page navigation, bookmarks, slideshow, page rendering
import { actions } from './actions.js';
import { fileKey, nextFileHandle, pages, recentHandle, savePos } from './book.js';
import { ensureAllDims, ensureDims, fillCanvas, preloadAround, rotatedDims } from './decode.js';
import { ask } from './dialog.js';
import { bookFlip } from './flip.js';
import { scrollToPage } from './flow.js';
import { applyTransform, bookCW, bookDims, bookH, buildPairs, isWide, neededDecodeW, pairOf, pairs, scale, soloSide, spreadDims, spreadIdxs, spreadMode } from './layout.js';
import { pageLabel, progTo, syncBmk } from './hud.js';
import { S, animDur, reducedMotion, saveSettings } from './settings.js';
import { V, bmarks, bumpShowGen, showGen } from './state.js';
import { drawTicks, thumbFor } from './thumbs.js';
import { $, X_ICON, btnBmk, ls, pglabel, stage, toast, viewport } from './util.js';

actions.show = show;

let slideT = 0;
export function applySlideshow() {
  clearInterval(slideT); slideT = 0;
  const secs = +S.slideshow;
  if (!secs || !pages.length) return;
  slideT = setInterval(() => {
    const last = S.layout === 'flow' ? V.idx >= pages.length - 1
      : Math.max(...spreadIdxs(V.idx)) >= pages.length - 1;
    if (!pages.length || (last && !nextFileHandle(1))) {
      S.slideshow = '0'; applySlideshow(); actions.syncPanel(); saveSettings(); toast('End of book');
      return;
    }
    next();
  }, secs * 1000);
}

export async function gotoPage() {
  if (!pages.length) return;
  const n = await ask({
    title: 'Go to page', hint: `1 to ${pages.length}`,
    value: String(Math.min(...spreadIdxs(V.idx)) + 1), type: 'tel', ok: 'Go',
  });
  if (n == null) return;
  const p = Math.max(1, Math.min(pages.length, parseInt(n, 10) || 1)) - 1;
  S.layout === 'flow' ? scrollToPage(p) : show(p);
}
pglabel.onclick = gotoPage;

export function toggleBookmark() {
  if (!fileKey || !pages.length) return;
  const p = Math.min(...spreadIdxs(V.idx));
  const i = bmarks.indexOf(p);
  if (i < 0) {
    bmarks.push(p);
    bmarks.sort((a, b) => a - b);
    toast(`Bookmarked page ${p + 1}.`, 1200);
  } else {
    bmarks.splice(i, 1);
    toast(`Removed bookmark on page ${p + 1}.`, 1200);
  }
  if (recentHandle) ls.set('mreader.bmk.' + fileKey, JSON.stringify(bmarks));
  renderBookmarks();
  drawTicks();
  syncBmk();
}
btnBmk.onclick = toggleBookmark;

export function renderBookmarks() {
  const w = $('bookmarks');
  w.replaceChildren();
  if (!bmarks.length) {
    const h = document.createElement('div');
    h.className = 'hint';
    h.textContent = 'No bookmarks. Press B on a page to save it.';
    w.appendChild(h);
    return;
  }
  for (const p of bmarks) {
    const row = document.createElement('div');
    row.className = 'lrow';
    const b = document.createElement('button');
    const t = document.createElement('canvas');
    t.className = 'bmthumb';
    t.width = 40; t.height = 54;
    thumbFor(p).then(cv => {
      if (!t.isConnected) return;
      const s = Math.min(40 / cv.width, 54 / cv.height);
      const w = cv.width * s, h = cv.height * s;
      t.getContext('2d').drawImage(cv, (40 - w) / 2, (54 - h) / 2, w, h);
    }).catch(() => {});
    b.append(t, 'Page ' + (p + 1));
    b.onclick = () => { actions.setPanel(false); S.layout === 'flow' ? scrollToPage(p) : show(p); };
    const x = document.createElement('button');
    x.className = 'bmx icon';
    x.setAttribute('aria-label', `Remove bookmark on page ${p + 1}`);
    x.innerHTML = X_ICON;
    x.onclick = () => {
      bmarks.splice(bmarks.indexOf(p), 1);
      if (recentHandle) ls.set('mreader.bmk.' + fileKey, JSON.stringify(bmarks));
      renderBookmarks();
      drawTicks();
      syncBmk();
    };
    row.append(b, x);
    w.appendChild(row);
  }
}

export async function show(idx, dir = 0) {
  if (!pages.length) return;
  const gen = bumpShowGen();
  const oldIdxs = spreadIdxs(V.idx);

  // remember where the view is anchored, in content fractions, for keep-zoom
  let anchor = null;
  if (S.keepzoom === 'keep' && stage.firstChild) {
    const { w, h } = spreadDims();
    const s = scale();
    anchor = {
      fx: (viewport.clientWidth / 2 - V.tx) / (w * s),
      fy: (viewport.clientHeight / 2 - V.ty) / (h * s),
      zoom: V.zoom,
    };
  }
  V.idx = Math.max(0, Math.min(pages.length - 1, idx));

  // keep V.idx as the requested member page so toggling pairing (cover alone
  // on/off) anchors on the same page instead of walking backward each flip
  if (spreadMode() && !pairs) {
    try { await ensureAllDims(); buildPairs(); } catch { }
    if (gen !== showGen) return;
  }
  const idxs = spreadIdxs(V.idx);
  try { await Promise.all(idxs.map(ensureDims)); } catch { }
  if (gen !== showGen) return;

  const had = !!stage.firstChild;
  const bookMode = spreadMode() && !!pairs;
  const ordered = S.dir === 'rtl' ? [...idxs].reverse() : idxs;
  const div = document.createElement('div');
  div.className = 'spread' + (bookMode ? ' book' : '');
  div.style.gap = bookMode ? '0' : '8px';
  const pdims = i => bookMode ? bookDims(i) : rotatedDims(i);
  const mkCv = i => {
    const d = pdims(i);
    const cv = document.createElement('canvas');
    cv.className = 'page';
    cv.style.width = d.w + 'px';
    cv.style.height = d.h + 'px';
    cv.dataset.i = i;
    return cv;
  };
  // book spreads sit in the volume's fixed cells: pages hug the spine edge
  // of their cell and solos leave the facing cell empty, so the frame is
  // identical for every spread and a turn only ever moves the leaf
  if (bookMode) {
    const cell = (i, left) => {
      const c = document.createElement('div');
      c.style.cssText = `width:${bookCW}px;height:${bookH}px;flex:none;` +
        `display:flex;align-items:center;justify-content:${left ? 'flex-end' : 'flex-start'}`;
      if (i != null) {
        const cv = mkCv(i);
        cv.style.borderRadius = ordered.length === 1 ? '7px'
          : left ? '7px 0 0 7px' : '0 7px 7px 0';
        c.appendChild(cv);
      }
      return c;
    };
    const one = ordered.length === 1;
    if (one && isWide(ordered[0])) {
      const d0 = bookDims(ordered[0]);
      div.style.width = Math.max(2 * bookCW, d0.w) + 'px';
      div.style.justifyContent = 'center';
      const cv = mkCv(ordered[0]);
      cv.style.borderRadius = '7px';
      div.appendChild(cv);
    } else if (one) {
      const side = soloSide(idxs);
      div.append(side === 'r' ? cell(null) : cell(ordered[0], true),
                 side === 'r' ? cell(ordered[0], false) : cell(null));
    } else {
      ordered.forEach((i, k) => div.appendChild(cell(i, k === 0)));
      const sp = document.createElement('i');
      sp.className = 'bspine';
      sp.style.left = bookCW + 'px';
      div.appendChild(sp);
    }
  } else {
    for (const i of ordered) div.appendChild(mkCv(i));
  }

  if (anchor) {
    V.zoom = anchor.zoom;
    const s = scale();
    const { w, h } = spreadDims();
    V.tx = viewport.clientWidth / 2 - anchor.fx * w * s;
    V.ty = viewport.clientHeight / 2 - anchor.fy * h * s;
  } else {
    V.zoom = 1;
    const s = scale();
    V.tx = (viewport.clientWidth - spreadDims().w * s) / 2;
    V.ty = (viewport.clientHeight - spreadDims().h * s) / 2;
  }

  const doFlip = bookMode && dir && had && S.anim === 'on' && !reducedMotion();
  if (doFlip) {
    try { await bookFlip(oldIdxs, idxs, dir, gen); } catch { }
    if (gen !== showGen) return;
  }
  stage.replaceChildren(div);

  if (!doFlip && dir && had && S.anim === 'on' && !reducedMotion()) {
    // new page enters from the side the reader is moving toward
    const side = (dir > 0) !== (S.dir === 'rtl') ? 1 : -1;
    const ms = animDur(220);
    div.style.transition = 'none';
    div.style.transform = `translateX(${side * Math.min(viewport.clientWidth * 0.4, 640)}px)`;
    div.style.opacity = '0';
    requestAnimationFrame(() => requestAnimationFrame(() => {
      div.style.transition = `transform ${ms}ms ease-out, opacity ${ms}ms ease-out`;
      div.style.transform = '';
      div.style.opacity = '';
    }));
    progTo(idxs, ms);
  }

  applyTransform();
  pageLabel();
  savePos();

  for (const el of div.querySelectorAll('canvas.page')) {
    const i = +el.dataset.i;
    fillCanvas(el, i, neededDecodeW(i), gen);
  }
  preloadAround(V.idx);
}
let flipBusy = false, flipPending = 0;
function go(dIdx) {
  if (!pages.length) return;
  if (S.layout === 'double' && flipBusy) { flipPending = dIdx; return; }
  if (S.layout === 'flow') {
    const t = V.idx + dIdx;
    if (dIdx > 0 && t > pages.length - 1) {
      const nh = nextFileHandle(1);
      if (nh) { actions.openHandle(nh); return; }
    } else if (dIdx < 0 && t < 0) {
      const ph = nextFileHandle(-1);
      if (ph) { actions.openHandle(ph, true); return; }
    }
    scrollToPage(t);
    return;
  }
  const idxs = spreadIdxs(V.idx);
  const prs = spreadMode() ? pairs : null;
  const g = prs ? pairOf[V.idx] : 0;
  if (dIdx > 0 && (prs ? g >= prs.length - 1 : Math.max(...idxs) >= pages.length - 1)) {
    const nh = nextFileHandle(1);
    if (nh) actions.openHandle(nh);
    else edgeNudge(dIdx);
    return;
  }
  if (dIdx < 0 && (prs ? g <= 0 : Math.min(...idxs) <= 0)) {
    const ph = nextFileHandle(-1);
    if (ph) actions.openHandle(ph, true);
    else edgeNudge(dIdx);
    return;
  }
  const target = prs ? prs[g + dIdx][0] : V.idx + dIdx;
  if (S.layout !== 'double') { show(target, Math.sign(dIdx)); return; }
  // flag the turn synchronously so a rapid second turn queues instead of
  // starting an overlapping flip while show() is still in its awaits
  flipBusy = true;
  show(target, Math.sign(dIdx)).finally(() => {
    flipBusy = false;
    if (flipPending) { const d = flipPending; flipPending = 0; go(d); }
  });
}

// hit the bookend: the page pulls toward its exit side and springs back.
// translate animates independently of transform, so this works mid-zoom too
function edgeNudge(dir) {
  if (reducedMotion() || !stage.firstChild) {
    toast(dir > 0 ? 'This is the last page.' : 'This is the first page.', 1200);
    return;
  }
  const side = (dir > 0) !== (S.dir === 'rtl') ? -1 : 1;
  stage.style.setProperty('--nudgex', side * 44 + 'px');
  stage.classList.remove('edge');
  void stage.offsetWidth;
  stage.classList.add('edge');
  stage.onanimationend = () => stage.classList.remove('edge');
}

// next/prev mean forward/back in reading order. dir only changes which
// gestures map to them (handled at the call sites).
export function next() { go(1); }
export function prev() { go(-1); }

export function resetFlip() { flipBusy = false; flipPending = 0; }
