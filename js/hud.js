// hud.js - page label, progress bar, zoom badge, bookmark indicator
import { nextFileHandle, pages } from './book.js';
import { pairOf, pairs, scale, spreadIdxs, spreadMode } from './layout.js';
import { S } from './settings.js';
import { V, bmarks } from './state.js';
import { $, btnBmk, pglabel, slider } from './util.js';

let progTweenId = 0;
export function progTo(idxs, ms) {
  const el = $('progfill'), t = ++progTweenId;
  el.style.transition = `width ${ms}ms linear`;
  el.style.width = (Math.max(...idxs) + 1) / pages.length * 100 + '%';
  setTimeout(() => { if (t === progTweenId) el.style.transition = ''; }, ms + 60);
}
// a turn button at the bookend only does something when the folder queue
// continues that way; otherwise it sits disabled instead of nudging thin air
export function syncNavEdges() {
  const bp = $('btnPrev'), bn = $('btnNext');
  if (!pages.length) { bp.disabled = bn.disabled = false; return; }
  let atStart, atEnd;
  if (spreadMode() && pairs) {
    const g = pairOf[V.idx];
    atStart = g <= 0; atEnd = g >= pairs.length - 1;
  } else {
    const idxs = spreadIdxs(V.idx);
    atStart = Math.min(...idxs) <= 0;
    atEnd = Math.max(...idxs) >= pages.length - 1;
  }
  const back = !atStart || !!nextFileHandle(-1);
  const fwd = !atEnd || !!nextFileHandle(1);
  const rtl = S.dir === 'rtl';
  bp.disabled = !(rtl ? fwd : back);
  bn.disabled = !(rtl ? back : fwd);
}
export function pageLabel() {
  if (!pages.length) return;
  const idxs = spreadIdxs(V.idx);
  const lo = Math.min(...idxs) + 1, hi = Math.max(...idxs) + 1;
  pglabel.textContent = lo === hi ? `${lo}/${pages.length}` : `${lo}-${hi}/${pages.length}`;
  const where = (lo === hi ? `Page ${lo}` : `Pages ${lo} to ${hi}`) + ` of ${pages.length}`;
  pglabel.setAttribute('aria-label', `${where}. Go to page`);
  slider.value = Math.min(...idxs);
  slider.setAttribute('aria-valuetext', where);
  $('progfill').style.width = (hi / pages.length * 100) + '%';
  syncBmk();
  syncNavEdges();
}

export function syncBmk() {
  const on = pages.length > 0 && bmarks.includes(Math.min(...spreadIdxs(V.idx)));
  btnBmk.classList.toggle('on', on);
  btnBmk.setAttribute('aria-pressed', String(on));
  btnBmk.title = on ? 'Remove bookmark (B)' : 'Bookmark page (B)';
}

let badgeTimer = 0;
export function zoomBadge() {
  const b = $('zoombadge');
  const pct = S.layout === 'flow' ? V.zoom * 100 : scale() * 100;
  b.textContent = `${Math.round(pct)}%`;
  b.classList.add('on');
  clearTimeout(badgeTimer);
  badgeTimer = setTimeout(() => b.classList.remove('on'), 900);
}
