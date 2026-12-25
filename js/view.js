// view.js - page navigation, bookmarks, slideshow, page rendering
import { actions } from './actions.js';
import { currentArchive, bookFile, fileKey, nextFileHandle, pages, savePos } from './book.js';
import { ensureAllDims, ensureCrop, ensureDims, fillCanvas, preloadAround, renderPage, resetCanvases, rotatedDims } from './decode.js';
import { ask } from './dialog.js';
import { bookFlip } from './flip.js';
import { flowZoomAt, scrollToPage } from './flow.js';
import { applyTransform, bookCellWidth, bookDims, bookHeight, buildPairs, isWide, neededDecodeWidth, pairOf, pairs, resetPairs, scale, soloSide, spreadDims, spreadIndices, spreadMode } from './layout.js';
import { pageLabel, progTo, syncBookmark } from './hud.js';
import { settings, animDur, reducedMotion, saveSettings } from './settings.js';
import { viewState, bookmarks, bumpShowGeneration, showGeneration } from './state.js';
import { drawTicks, prefetchThumbs, resetThumbs, thumbFor } from './thumbs.js';
import { $, X_ICON, btnBookmark, extOf, local, pageLabelEl, stage, toast, viewport } from './util.js';

actions.show = show; actions.jump = jump;
// live half of the panel's per-book reset: position, rotation, zoom,
// bookmarks. stored keys are wiped by the caller; settings is the user's global
// default and must not move
export function resetBookRuntime() {
  if (!pages.length) return;
  const rotated = viewState.rot !== 0;
  viewState.idx = 0;
  viewState.rot = 0;
  viewState.zoom = 1;
  if (rotated) {
    resetCanvases();
    resetThumbs();
    resetPairs();
    prefetchThumbs();
  }
  bookmarks.length = 0;
  renderBookmarks();
  drawTicks();
  syncBookmark();
  clearBackStack();
  if (settings.layout === 'flow') {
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

const backStack = [];
const btnBack = $('btnBack');
function syncBack() {
  btnBack.hidden = !backStack.length;
  if (backStack.length) btnBack.title = `Back to page ${backStack[backStack.length - 1] + 1} (Backspace)`;
}
const stepDist = (from, to) => spreadMode() && pairs ? Math.abs(pairOf[from] - pairOf[to]) : Math.abs(from - to);
export function pushHist(from = viewState.idx, to = null) {
  if (!pages.length || (to != null && stepDist(from, to) <= 1)) return;
  if (backStack[backStack.length - 1] === from) return;
  backStack.push(from);
  if (backStack.length > 20) backStack.shift();
  syncBack();
}
actions.pushHist = pushHist;
export function jump(page) {
  if (slideTimer) applySlideshow();   // a manual jump restarts the countdown
  page = Math.max(0, Math.min(pages.length - 1, page));
  pushHist(viewState.idx, page);
  settings.layout === 'flow' ? scrollToPage(page) : show(page);
}
export function historyBack() {
  if (!backStack.length || !pages.length) return;
  if (slideTimer) applySlideshow();
  const page = Math.min(backStack.pop(), pages.length - 1);
  syncBack();
  settings.layout === 'flow' ? scrollToPage(page) : show(page);
}
btnBack.onclick = historyBack;
function clearBackStack() { backStack.length = 0; syncBack(); }

// folder queue neighbours; backward auto-advance lands on the last page
export function openSibling(step, toEnd = false) {
  const handle = nextFileHandle(step);
  if (!handle) return false;
  toast(`Opening ${handle.name}${toEnd ? ' (last page)' : ''}`, 2000);
  actions.openHandle(handle, toEnd);
  return true;
}

function downloadBlob(blob, name) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  document.body.appendChild(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 4000);
}
const saveBase = () => ((bookFile && bookFile.name) || 'page').replace(/\.[^.]+$/, '');
const savePad = () => String(pages.length).length;
// full-resolution copy of what is on screen, one file per page
export async function savePages() {
  if (!pages.length) return;
  const indices = spreadIndices(viewState.idx);
  const base = saveBase(), pad = savePad();
  try {
    for (const idx of indices) {
      await ensureDims(idx);
      const canvas = await renderPage(idx, rotatedDims(idx).w, false);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('Could not encode the page');
      downloadBlob(blob, `${base}-p${String(idx + 1).padStart(pad, '0')}.png`);
    }
    const first = Math.min(...indices) + 1, last = Math.max(...indices) + 1;
    toast(first === last ? `Saved page ${first}` : `Saved pages ${first}-${last}`, 1600);
  } catch (error) { toast(error.message || 'Could not save the page'); }
}

const ORIG_MIME = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
  '.gif': 'image/gif', '.bmp': 'image/bmp', '.avif': 'image/avif', '.tif': 'image/tiff', '.tiff': 'image/tiff',
};
export async function saveOriginalPages() {
  if (!pages.length || !currentArchive || !currentArchive.getBlob) return toast('No original page file to save');
  const indices = spreadIndices(viewState.idx);
  const base = saveBase(), pad = savePad();
  try {
    for (const idx of indices) {
      const ext = extOf(pages[idx]) || '.img';
      const original = await currentArchive.getBlob(idx);
      const blob = original.type ? original : new Blob([original], { type: ORIG_MIME[ext] || 'application/octet-stream' });
      downloadBlob(blob, `${base}-p${String(idx + 1).padStart(pad, '0')}${ext}`);
    }
    const first = Math.min(...indices) + 1, last = Math.max(...indices) + 1;
    toast(first === last ? `Saved original page ${first}` : `Saved original pages ${first}-${last}`, 1600);
  } catch (error) { toast(error.message || 'Could not save the page'); }
}

let slideTimer = 0, shownIndices = null;
export function applySlideshow() {
  clearInterval(slideTimer); slideTimer = 0;
  const secs = +settings.slideshow;
  if (!secs || !pages.length) return;
  slideTimer = setInterval(() => {
    const last = settings.layout === 'flow' ? viewState.idx >= pages.length - 1
      : Math.max(...spreadIndices(viewState.idx)) >= pages.length - 1;
    if (!pages.length || (last && !nextFileHandle(1))) {
      settings.slideshow = '0'; applySlideshow(); actions.syncPanel(); saveSettings(); toast('End of book');
      return;
    }
    next();
  }, secs * 1000);
}

export async function gotoPage() {
  if (!pages.length) return;
  const answer = await ask({
    title: 'Go to page', hint: `1 to ${pages.length}`,
    value: String(Math.min(...spreadIndices(viewState.idx)) + 1), type: 'tel', ok: 'Go',
  });
  if (answer == null) return;
  jump(Math.max(1, Math.min(pages.length, parseInt(answer, 10) || 1)) - 1);
}
pageLabelEl.onclick = gotoPage;

export function toggleBookmark() {
  if (!fileKey || !pages.length) return;
  const pageIdx = Math.min(...spreadIndices(viewState.idx));
  const idx = bookmarks.indexOf(pageIdx);
  if (idx < 0) {
    bookmarks.push(pageIdx);
    bookmarks.sort((a, b) => a - b);
    toast(`Bookmarked page ${pageIdx + 1}`, 1200);
  } else {
    bookmarks.splice(idx, 1);
    toast(`Removed bookmark on page ${pageIdx + 1}`, 1200);
  }
  if (fileKey) local.set('mreader.bmk.' + fileKey, JSON.stringify(bookmarks));
  renderBookmarks();
  drawTicks();
  syncBookmark();
}
btnBookmark.onclick = toggleBookmark;

export function renderBookmarks() {
  const bookmarksEl = $('bookmarks');
  bookmarksEl.replaceChildren();
  if (!bookmarks.length) {
    const hint = document.createElement('div');
    hint.className = 'hint';
    hint.textContent = 'No bookmarks. Press B on a page to save it.';
    bookmarksEl.appendChild(hint);
    return;
  }
  for (const pageIdx of bookmarks) {
    const rowEl = document.createElement('div');
    rowEl.className = 'lrow';
    const btn = document.createElement('button');
    const thumb = document.createElement('canvas');
    thumb.className = 'bmthumb';
    thumb.width = 40; thumb.height = 54;
    thumbFor(pageIdx).then(canvas => {
      if (!thumb.isConnected) return;
      const fit = Math.min(40 / canvas.width, 54 / canvas.height);
      const drawW = canvas.width * fit, drawH = canvas.height * fit;
      thumb.getContext('2d').drawImage(canvas, (40 - drawW) / 2, (54 - drawH) / 2, drawW, drawH);
    }).catch(() => {});
    btn.append(thumb, 'Page ' + (pageIdx + 1));
    btn.onclick = () => { actions.setPanel(false); jump(pageIdx); };
    const remove = document.createElement('button');
    remove.className = 'bmx icon';
    remove.setAttribute('aria-label', `Remove bookmark on page ${pageIdx + 1}`);
    remove.innerHTML = X_ICON;
    remove.onclick = () => {
      bookmarks.splice(bookmarks.indexOf(pageIdx), 1);
      if (fileKey) local.set('mreader.bmk.' + fileKey, JSON.stringify(bookmarks));
      renderBookmarks();
      drawTicks();
      syncBookmark();
    };
    rowEl.append(btn, remove);
    bookmarksEl.appendChild(rowEl);
  }
}

export async function show(pageIdx, dir = 0) {
  if (!pages.length) return;
  const generation = bumpShowGeneration();
  let provisionalFrame = null;
  // the spread really on stage: pairs may have been rebuilt (rotate,
  // direction, cover) since it was rendered, so re-deriving is wrong
  const prevIndices = shownIndices || spreadIndices(viewState.idx);
  // where the old spread sits on screen, before viewState moves to the new one
  const oldTransform = stage.firstChild ? { scale: scale(), x: viewState.tx, y: viewState.ty } : null;

  // remember where the view is anchored, in content fractions, for keep-zoom
  let anchor = null;
  if (settings.keepzoom === 'keep' && stage.firstChild) {
    const { w: spreadWidth, h: spreadHeight } = spreadDims();
    const stageScale = scale();
    anchor = {
      fx: (viewport.clientWidth / 2 - viewState.tx) / (spreadWidth * stageScale),
      fy: (viewport.clientHeight / 2 - viewState.ty) / (spreadHeight * stageScale),
      zoom: viewState.zoom,
    };
  }
  viewState.idx = Math.max(0, Math.min(pages.length - 1, pageIdx));

  // keep viewState.idx as the requested member page so toggling pairing (cover alone
  // on/off) anchors on the same page instead of walking backward each flip
  if (spreadMode() && !pairs) {
    // paint from the spread's own dims on a provisional frame instead of
    // waiting for the full index; the background pass below corrects
    // pairing and cell size once every page is measured
    try { await ensureDims(viewState.idx); buildPairs(); } catch { }
    if (generation !== showGeneration) return;
    provisionalFrame = pairs.join('|') + bookCellWidth + 'x' + bookHeight;
  }
  const indices = spreadIndices(viewState.idx);
  // trimmed frames must be known before the placeholders get their size
  try { await Promise.all(indices.map(idx => ensureDims(idx).then(() => settings.crop === 'on' && ensureCrop(idx)))); } catch { }
  if (generation !== showGeneration) return;

  const hadSpread = !!stage.firstChild;
  const bookMode = spreadMode() && !!pairs;
  const ordered = settings.dir === 'rtl' ? [...indices].reverse() : indices;
  const spreadEl = document.createElement('div');
  spreadEl.className = 'spread' + (bookMode ? ' book' : '');
  spreadEl.style.gap = bookMode ? '0' : '8px';
  const dimsFor = idx => bookMode ? bookDims(idx) : rotatedDims(idx);
  const makeCanvas = idx => {
    const pageDims = dimsFor(idx);
    const canvas = document.createElement('canvas');
    canvas.className = 'page';
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', `Page ${idx + 1}`);
    canvas.style.width = pageDims.w + 'px';
    canvas.style.height = pageDims.h + 'px';
    canvas.dataset.i = idx;
    return canvas;
  };
  // book spreads sit in the volume's fixed cells: pages hug the spine edge
  // of their cell and solos leave the facing cell empty, so the frame is
  // identical for every spread and a turn only ever moves the leaf
  if (bookMode) {
    const makeCell = (idx, left) => {
      const cell = document.createElement('div');
      cell.style.cssText = `width:${bookCellWidth}px;height:${bookHeight}px;flex:none;` +
        `display:flex;align-items:center;justify-content:${left ? 'flex-end' : 'flex-start'}`;
      if (idx != null) {
        const canvas = makeCanvas(idx);
        canvas.style.borderRadius = ordered.length === 1 ? '7px'
          : left ? '7px 0 0 7px' : '0 7px 7px 0';
        cell.appendChild(canvas);
      }
      return cell;
    };
    const solo = ordered.length === 1;
    if (solo && isWide(ordered[0])) {
      const dims = bookDims(ordered[0]);
      spreadEl.style.width = Math.max(2 * bookCellWidth, dims.w) + 'px';
      spreadEl.style.justifyContent = 'center';
      const canvas = makeCanvas(ordered[0]);
      canvas.style.borderRadius = '7px';
      spreadEl.appendChild(canvas);
    } else if (solo) {
      const side = soloSide(indices);
      spreadEl.append(side === 'r' ? makeCell(null) : makeCell(ordered[0], true),
                 side === 'r' ? makeCell(ordered[0], false) : makeCell(null));
    } else {
      ordered.forEach((idx, colIdx) => spreadEl.appendChild(makeCell(idx, colIdx === 0)));
      const spine = document.createElement('i');
      spine.className = 'bspine';
      spine.style.left = bookCellWidth + 'px';
      spreadEl.appendChild(spine);
    }
  } else {
    for (const idx of ordered) spreadEl.appendChild(makeCanvas(idx));
  }

  if (anchor) {
    viewState.zoom = anchor.zoom;
    const stageScale = scale();
    const { w: spreadWidth, h: spreadHeight } = spreadDims();
    viewState.tx = viewport.clientWidth / 2 - anchor.fx * spreadWidth * stageScale;
    viewState.ty = viewport.clientHeight / 2 - anchor.fy * spreadHeight * stageScale;
  } else {
    // the first show after an open keeps the zoom openFile restored;
    // every later spread lands reset to fit
    if (shownIndices) viewState.zoom = 1;
    const stageScale = scale();
    viewState.tx = (viewport.clientWidth - spreadDims().w * stageScale) / 2;
    viewState.ty = (viewport.clientHeight - spreadDims().h * stageScale) / 2;
  }

  const doFlip = bookMode && dir && hadSpread && settings.anim === 'on' && !reducedMotion();
  if (doFlip) {
    try { await bookFlip(prevIndices, indices, dir, generation, oldTransform); } catch { }
    if (generation !== showGeneration) return;
  }
  stage.replaceChildren(spreadEl);

  if (!doFlip && dir && hadSpread && settings.anim === 'on' && !reducedMotion()) {
    // new page enters from the side the reader is moving toward
    const side = (dir > 0) !== (settings.dir === 'rtl') ? 1 : -1;
    const duration = animDur(220);
    spreadEl.style.transition = 'none';
    spreadEl.style.transform = `translateX(${side * Math.min(viewport.clientWidth * 0.4, 640)}px)`;
    spreadEl.style.opacity = '0';
    requestAnimationFrame(() => requestAnimationFrame(() => {
      spreadEl.style.transition = `transform ${duration}ms ease-out, opacity ${duration}ms ease-out`;
      spreadEl.style.transform = '';
      spreadEl.style.opacity = '';
    }));
    progTo(indices, duration);
  } else if (dir && hadSpread) {
    // the swap is instant but the bar still slides
    progTo(indices, animDur(180));
  }

  applyTransform();
  pageLabel();
  savePos();

  for (const canvas of spreadEl.querySelectorAll('canvas.page')) {
    const idx = +canvas.dataset.i;
    fillCanvas(canvas, idx, neededDecodeWidth(idx), generation);
  }
  preloadAround(viewState.idx, neededDecodeWidth);
  shownIndices = indices;
  if (provisionalFrame !== null) {
    // let the first paint settle, then index the rest and re-render once
    // if the real dims changed the frame or the pairing
    const expected = provisionalFrame;
    setTimeout(() => {
      ensureAllDims().then(() => {
        if (!spreadMode() || !pairs) return;
        buildPairs();
        if (pairs.join('|') + bookCellWidth + 'x' + bookHeight !== expected && !flipBusy) show(viewState.idx);
      }).catch(() => { });
    }, 150);
  }
}
let flipBusy = false, flipPending = 0;
function go(delta) {
  if (!pages.length) return;
  if (slideTimer) applySlideshow();   // any turn, manual or timed, restarts the countdown
  if (settings.layout === 'double' && flipBusy) { flipPending = delta; return; }
  if (settings.layout === 'flow') {
    const probe = viewState.idx + delta;
    if (delta > 0 && probe > pages.length - 1) {
      if (openSibling(1)) return;
    } else if (delta < 0 && probe < 0) {
      if (openSibling(-1, true)) return;
    }
    scrollToPage(probe);
    return;
  }
  const indices = spreadIndices(viewState.idx);
  const pairList = spreadMode() ? pairs : null;
  const pairIdx = pairList ? pairOf[viewState.idx] : 0;
  if (delta > 0 && (pairList ? pairIdx >= pairList.length - 1 : Math.max(...indices) >= pages.length - 1)) {
    if (!openSibling(1)) edgeNudge(delta);
    return;
  }
  if (delta < 0 && (pairList ? pairIdx <= 0 : Math.min(...indices) <= 0)) {
    if (!openSibling(-1, true)) edgeNudge(delta);
    return;
  }
  const target = pairList ? pairList[pairIdx + delta][0] : viewState.idx + delta;
  if (settings.layout !== 'double') { show(target, Math.sign(delta)); return; }
  // flag the turn synchronously so a rapid second turn queues instead of
  // starting an overlapping flip while show() is still in its awaits
  flipBusy = true;
  show(target, Math.sign(delta)).finally(() => {
    flipBusy = false;
    if (flipPending) { const pending = flipPending; flipPending = 0; go(pending); }
  });
}

// hit the bookend: the page pulls toward its exit side and springs back.
// translate animates independently of transform, so this works mid-zoom too
function edgeNudge(dir) {
  if (reducedMotion() || !stage.firstChild) {
    toast(dir > 0 ? 'This is the last page' : 'This is the first page', 1200);
    return;
  }
  const side = (dir > 0) !== (settings.dir === 'rtl') ? -1 : 1;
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

export function resetFlip() { flipBusy = false; flipPending = 0; shownIndices = null; clearBackStack(); }
