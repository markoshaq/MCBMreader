// hud.js - page label, progress bar, zoom badge, bookmark indicator
import { nextFileHandle, pages } from './book.js';
import { pairOf, pairs, scale, spreadIndices, spreadMode } from './layout.js';
import { settings } from './settings.js';
import { viewState, bookmarks } from './state.js';
import { $, btnBookmark, pageLabelEl, slider } from './util.js';

let progTweenId = 0;
export function progTo(indices, ms) {
  const element = $('progfill'), token = ++progTweenId;
  element.style.transition = `width ${ms}ms linear`;
  element.style.width = (Math.max(...indices) + 1) / pages.length * 100 + '%';
  setTimeout(() => { if (token === progTweenId) element.style.transition = ''; }, ms + 60);
}
// a turn button at the bookend only does something when the folder queue
// continues that way; otherwise it sits disabled instead of nudging thin air.
// with no book open the buttons stay enabled; the hud is hidden then anyway
export function syncNavEdges() {
  const prevBtn = $('btnPrev'), nextBtn = $('btnNext');
  if (!pages.length) { prevBtn.disabled = nextBtn.disabled = false; return; }
  let atStart, atEnd;
  if (spreadMode() && pairs) {
    const pairIdx = pairOf[viewState.idx];
    atStart = pairIdx <= 0; atEnd = pairIdx >= pairs.length - 1;
  } else {
    const indices = spreadIndices(viewState.idx);
    atStart = Math.min(...indices) <= 0;
    atEnd = Math.max(...indices) >= pages.length - 1;
  }
  const canBack = !atStart || !!nextFileHandle(-1);
  const canForward = !atEnd || !!nextFileHandle(1);
  const rtl = settings.dir === 'rtl';
  prevBtn.disabled = !(rtl ? canForward : canBack);
  nextBtn.disabled = !(rtl ? canBack : canForward);
}
export function pageLabel() {
  if (!pages.length) return;
  const indices = spreadIndices(viewState.idx);
  const first = Math.min(...indices) + 1, last = Math.max(...indices) + 1;
  pageLabelEl.textContent = first === last ? `${first}/${pages.length}` : `${first}-${last}/${pages.length}`;
  const where = (first === last ? `Page ${first}` : `Pages ${first} to ${last}`) + ` of ${pages.length}`;
  pageLabelEl.setAttribute('aria-label', `${where}. Go to page`);
  slider.value = Math.min(...indices);
  slider.setAttribute('aria-valuetext', where);
  srPage(where);
  $('progfill').style.width = (last / pages.length * 100) + '%';
  syncBookmark();
  syncNavEdges();
}

export function syncBookmark() {
  const on = pages.length > 0 && bookmarks.includes(Math.min(...spreadIndices(viewState.idx)));
  btnBookmark.classList.toggle('on', on);
  btnBookmark.setAttribute('aria-pressed', String(on));
  btnBookmark.title = on ? 'Remove bookmark (B)' : 'Bookmark page (B)';
}

let badgeTimer = 0;
export function zoomBadge() {
  const badge = $('zoombadge');
  const percent = settings.layout === 'flow' ? viewState.zoom * 100 : scale() * 100;
  badge.textContent = `${Math.round(percent)}%`;
  badge.classList.add('on');
  clearTimeout(badgeTimer);
  badgeTimer = setTimeout(() => badge.classList.remove('on'), 900);
}

// page turns would flood a live region; announce the settled position once
let srTimer = 0;
function srPage(text) {
  clearTimeout(srTimer);
  srTimer = setTimeout(() => { if (pages.length) $('srpage').textContent = text; }, 500);
}
