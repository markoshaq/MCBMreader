// view.js - page navigation, bookmarks, slideshow, page rendering
import { actions } from './actions.js';
import { archive, bookFile, fileKey, nextFileHandle, pages, savePos } from './book.js';
import { ensureAllDims, ensureCrop, ensureDims, fillCanvas, preloadAround, renderPage, resetCanvases, rotatedDims } from './decode.js';
import { ask } from './dialog.js';
import { bookFlip } from './flip.js';
import { flowZoomAt, scrollToPage } from './flow.js';
import { applyTransform, bookCW, bookDims, bookH, buildPairs, isWide, neededDecodeW, pairOf, pairs, resetPairs, scale, soloSide, spreadDims, spreadIdxs, spreadMode } from './layout.js';
import { pageLabel, progTo, syncBmk } from './hud.js';
import { S, animDur, reducedMotion, saveSettings } from './settings.js';
import { V, bmarks, bumpShowGen, showGen } from './state.js';
import { drawTicks, prefetchThumbs, resetThumbs, thumbFor } from './thumbs.js';
import { $, X_ICON, btnBmk, extOf, ls, pglabel, stage, toast, viewport } from './util.js';

actions.show = show; actions.jump = jump;
// live half of the panel's per-book reset: position, rotation, zoom,
// bookmarks. stored keys are wiped by the caller; S is the user's global
// default and must not move
export function resetBookRuntime() {
  if (!pages.length) return;
  const rotated = V.rot !== 0;
  V.idx = 0;
  V.rot = 0;
  V.zoom = 1;
  if (rotated) {
    resetCanvases();
    resetThumbs();
    resetPairs();
    prefetchThumbs();
  }
  bmarks.length = 0;
  renderBookmarks();
  drawTicks();
  syncBmk();
  clearHist();
  if (S.layout === 'flow') {
    flowZoomAt(1);
    scrollToPage(0, true);
  } else {
    // an empty stage skips the keep-zoom anchor and the enter animation,
    // so the reset spread lands clean instead of inheriting the old view
    stage.replaceChildren();
    show(0);
  }
}
actions.resetBookRuntime = resetBookRuntime;

// ---------- back stack: big jumps can be undone, page turns are not recorded ----------

const hist = [];
const btnBack = $('btnBack');
function syncBack() {
  btnBack.hidden = !hist.length;
  if (hist.length) btnBack.title = `Back to page ${hist[hist.length - 1] + 1} (Backspace)`;
}
const stepDist = (a, b) => spreadMode() && pairs ? Math.abs(pairOf[a] - pairOf[b]) : Math.abs(a - b);
export function pushHist(from = V.idx, to = null) {
  if (!pages.length || (to != null && stepDist(from, to) <= 1)) return;
  if (hist[hist.length - 1] === from) return;
  hist.push(from);
  if (hist.length > 20) hist.shift();
  syncBack();
}
actions.pushHist = pushHist;
export function jump(p) {
  if (slideT) applySlideshow();   // a manual jump restarts the countdown
  p = Math.max(0, Math.min(pages.length - 1, p));
  pushHist(V.idx, p);
  S.layout === 'flow' ? scrollToPage(p) : show(p);
}
export function histBack() {
  if (!hist.length || !pages.length) return;
  if (slideT) applySlideshow();
  const p = Math.min(hist.pop(), pages.length - 1);
  syncBack();
  S.layout === 'flow' ? scrollToPage(p) : show(p);
}
btnBack.onclick = histBack;
function clearHist() { hist.length = 0; syncBack(); }

// folder queue neighbours; backward auto-advance lands on the last page
export function openSibling(step, toEnd = false) {
  const h = nextFileHandle(step);
  if (!h) return false;
  toast(`Opening ${h.name}${toEnd ? ' (last page)' : ''}`, 2000);
  actions.openHandle(h, toEnd);
  return true;
}

function downloadBlob(b, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(b);
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
const saveBase = () => ((bookFile && bookFile.name) || 'page').replace(/\.[^.]+$/, '');
const savePad = () => String(pages.length).length;
// full-resolution copy of what is on screen, one file per page
export async function savePages() {
  if (!pages.length) return;
  const idxs = spreadIdxs(V.idx);
  const base = saveBase(), pad = savePad();
  try {
    for (const i of idxs) {
      await ensureDims(i);
      const cv = await renderPage(i, rotatedDims(i).w, false);
      const b = await new Promise(r => cv.toBlob(r, 'image/png'));
      if (!b) throw new Error('Could not encode the page');
      downloadBlob(b, `${base}-p${String(i + 1).padStart(pad, '0')}.png`);
    }
    const lo = Math.min(...idxs) + 1, hi = Math.max(...idxs) + 1;
    toast(lo === hi ? `Saved page ${lo}` : `Saved pages ${lo}-${hi}`, 1600);
  } catch (e) { toast(e.message || 'Could not save the page'); }
}

const ORIG_MIME = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
  '.gif': 'image/gif', '.bmp': 'image/bmp', '.avif': 'image/avif', '.tif': 'image/tiff', '.tiff': 'image/tiff',
};
export async function saveOriginalPages() {
  if (!pages.length || !archive || !archive.getBlob) return toast('No original page file to save');
  const idxs = spreadIdxs(V.idx);
  const base = saveBase(), pad = savePad();
  try {
    for (const i of idxs) {
      const ext = extOf(pages[i]) || '.img';
      const raw = await archive.getBlob(i);
      const b = raw.type ? raw : new Blob([raw], { type: ORIG_MIME[ext] || 'application/octet-stream' });
      downloadBlob(b, `${base}-p${String(i + 1).padStart(pad, '0')}${ext}`);
    }
    const lo = Math.min(...idxs) + 1, hi = Math.max(...idxs) + 1;
    toast(lo === hi ? `Saved original page ${lo}` : `Saved original pages ${lo}-${hi}`, 1600);
  } catch (e) { toast(e.message || 'Could not save the page'); }
}

let slideT = 0, shownIdxs = null;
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
  jump(Math.max(1, Math.min(pages.length, parseInt(n, 10) || 1)) - 1);
}
pglabel.onclick = gotoPage;

export function toggleBookmark() {
  if (!fileKey || !pages.length) return;
  const p = Math.min(...spreadIdxs(V.idx));
  const i = bmarks.indexOf(p);
  if (i < 0) {
    bmarks.push(p);
    bmarks.sort((a, b) => a - b);
    toast(`Bookmarked page ${p + 1}`, 1200);
  } else {
    bmarks.splice(i, 1);
    toast(`Removed bookmark on page ${p + 1}`, 1200);
  }
  if (fileKey) ls.set('mreader.bmk.' + fileKey, JSON.stringify(bmarks));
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
    b.onclick = () => { actions.setPanel(false); jump(p); };
    const x = document.createElement('button');
    x.className = 'bmx icon';
    x.setAttribute('aria-label', `Remove bookmark on page ${p + 1}`);
    x.innerHTML = X_ICON;
    x.onclick = () => {
      bmarks.splice(bmarks.indexOf(p), 1);
      if (fileKey) ls.set('mreader.bmk.' + fileKey, JSON.stringify(bmarks));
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
  let provFrame = null;
  // the spread really on stage: pairs may have been rebuilt (rotate,
  // direction, cover) since it was rendered, so re-deriving is wrong
  const oldIdxs = shownIdxs || spreadIdxs(V.idx);
  // where the old spread sits on screen, before V moves to the new one
  const from = stage.firstChild ? { s: scale(), tx: V.tx, ty: V.ty } : null;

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
    // paint from the spread's own dims on a provisional frame instead of
    // waiting for the full index; the background pass below corrects
    // pairing and cell size once every page is measured
    try { await ensureDims(V.idx); buildPairs(); } catch { }
    if (gen !== showGen) return;
    provFrame = pairs.join('|') + bookCW + 'x' + bookH;
  }
  const idxs = spreadIdxs(V.idx);
  // trimmed frames must be known before the placeholders get their size
  try { await Promise.all(idxs.map(i => ensureDims(i).then(() => S.crop === 'on' && ensureCrop(i)))); } catch { }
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
    cv.setAttribute('role', 'img');
    cv.setAttribute('aria-label', `Page ${i + 1}`);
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
    // the first show after an open keeps the zoom openFile restored;
    // every later spread lands reset to fit
    if (shownIdxs) V.zoom = 1;
    const s = scale();
    V.tx = (viewport.clientWidth - spreadDims().w * s) / 2;
    V.ty = (viewport.clientHeight - spreadDims().h * s) / 2;
  }

  const doFlip = bookMode && dir && had && S.anim === 'on' && !reducedMotion();
  if (doFlip) {
    try { await bookFlip(oldIdxs, idxs, dir, gen, from); } catch { }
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
  } else if (dir && had) {
    // the swap is instant but the bar still slides
    progTo(idxs, animDur(180));
  }

  applyTransform();
  pageLabel();
  savePos();

  for (const el of div.querySelectorAll('canvas.page')) {
    const i = +el.dataset.i;
    fillCanvas(el, i, neededDecodeW(i), gen);
  }
  preloadAround(V.idx, neededDecodeW);
  shownIdxs = idxs;
  if (provFrame !== null) {
    // let the first paint settle, then index the rest and re-render once
    // if the real dims changed the frame or the pairing
    const want = provFrame;
    setTimeout(() => {
      ensureAllDims().then(() => {
        if (!spreadMode() || !pairs) return;
        buildPairs();
        if (pairs.join('|') + bookCW + 'x' + bookH !== want && !flipBusy) show(V.idx);
      }).catch(() => { });
    }, 150);
  }
}
let flipBusy = false, flipPending = 0;
function go(dIdx) {
  if (!pages.length) return;
  if (slideT) applySlideshow();   // any turn, manual or timed, restarts the countdown
  if (S.layout === 'double' && flipBusy) { flipPending = dIdx; return; }
  if (S.layout === 'flow') {
    const t = V.idx + dIdx;
    if (dIdx > 0 && t > pages.length - 1) {
      if (openSibling(1)) return;
    } else if (dIdx < 0 && t < 0) {
      if (openSibling(-1, true)) return;
    }
    scrollToPage(t);
    return;
  }
  const idxs = spreadIdxs(V.idx);
  const prs = spreadMode() ? pairs : null;
  const g = prs ? pairOf[V.idx] : 0;
  if (dIdx > 0 && (prs ? g >= prs.length - 1 : Math.max(...idxs) >= pages.length - 1)) {
    if (!openSibling(1)) edgeNudge(dIdx);
    return;
  }
  if (dIdx < 0 && (prs ? g <= 0 : Math.min(...idxs) <= 0)) {
    if (!openSibling(-1, true)) edgeNudge(dIdx);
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
    toast(dir > 0 ? 'This is the last page' : 'This is the first page', 1200);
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

export function resetFlip() { flipBusy = false; flipPending = 0; shownIdxs = null; clearHist(); }
