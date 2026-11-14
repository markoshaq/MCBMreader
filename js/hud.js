// hud.js - page label, progress bar, zoom badge, bookmark indicator
import { pages } from './book.js';
import { scale, spreadIdxs } from './layout.js';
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
export function pageLabel() {
  if (!pages.length) return;
  const idxs = spreadIdxs(V.idx);
  const lo = Math.min(...idxs) + 1, hi = Math.max(...idxs) + 1;
  pglabel.textContent = lo === hi ? `${lo}/${pages.length}` : `${lo}-${hi}/${pages.length}`;
  pglabel.setAttribute('aria-label', `Page ${hi} of ${pages.length}. Go to page`);
  slider.value = Math.min(...idxs);
  slider.setAttribute('aria-valuetext', `Page ${hi} of ${pages.length}`);
  $('progfill').style.width = (hi / pages.length * 100) + '%';
  syncBmk();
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
