// ui.js - panel, settings controls, keyboard, hud, drag/drop

import { actions } from './actions.js';
import { fileKey, pages, recentHandle } from './book.js';
import { cvCache } from './decode.js';
import { applyFlowCol, enterFlow, exitFlow, flowKeyScroll, flowKeyStop, flowZoom, rebuildFlow, scheduleFlowWidths, scrollToPage } from './flow.js';
import { idb } from './idb.js';
import { applyTransform, resetPairs, spreadMode } from './layout.js';
import { renderRecents } from './recents.js';
import { S, applyBg, applyContrast, applyDim, applyProg, saveSettings } from './settings.js';
import { V } from './state.js';
import { closeGrid, drawTicks, gridEl, gridXPos, openGrid } from './thumbs.js';
import { $, ls, slider, toast, viewport } from './util.js';
import { applySlideshow, gotoPage, next, prev, show, toggleBookmark } from './view.js';
import { resetZoom, zoomAt } from './zoom.js';

const pmenu = $('presetmenu');
actions.setPanel = setPanel; actions.syncPanel = syncPanel; actions.toggleIdle = toggleIdle;

const LAYOUT_ICON = {
  single: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/></svg>',
  double: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>',
  flow: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M19 17V5a2 2 0 0 0-2-2H4"/><path d="M8 21h12a2 2 0 0 0 2-2v-1a1 1 0 0 0-1-1H11a1 1 0 0 0-1 1v1a2 2 0 1 1-4 0V5a2 2 0 1 0-4 0v2a1 1 0 0 0 1 1h3"/></svg>',
};
const FITS = ['contain', 'width', 'height', 'orig'];
const FIT_LABEL = { contain: 'Fit', width: 'Wide', height: 'Tall', orig: '1:1' };

export function syncPanel() {
  document.body.classList.toggle('rtl', S.dir === 'rtl');
  // sections that only apply to the active layout stay out of the way
  const onlyGrp = S.layout;
  document.querySelectorAll('#panel [data-only]').forEach(el =>
    el.classList.toggle('off', el.dataset.only !== onlyGrp));
  document.querySelectorAll('.seg').forEach(seg => {
    const k = seg.dataset.set;
    seg.querySelectorAll('button').forEach(b => {
      const cur = k === 'theme' ? document.documentElement.dataset.theme : S[k];
      const on = b.dataset.v === String(cur);
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    });
  });
  $('btnDir').querySelector('.lbl').textContent = S.dir === 'rtl' ? 'RTL' : 'LTR';
  const rtl = S.dir === 'rtl';
  $('btnPrev').setAttribute('aria-label', rtl ? 'Next Page' : 'Previous Page');
  $('btnPrev').title = rtl ? 'Next Page' : 'Previous Page';
  $('btnNext').setAttribute('aria-label', rtl ? 'Previous Page' : 'Next Page');
  $('btnNext').title = rtl ? 'Previous Page' : 'Next Page';
  $('btnSpread').innerHTML = LAYOUT_ICON[S.layout] || LAYOUT_ICON.single;
  $('btnFit').querySelector('.lbl').textContent = FIT_LABEL[S.fit] || FIT_LABEL.contain;
  // rot tracks V, not S, so the generic seg loop above cannot sync it
  document.querySelectorAll('[data-set=rot] button').forEach(b => {
    const on = +b.dataset.v === V.rot;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  });
  // tick x positions depend on dir; keep them from going stale
  drawTicks();
}
$('filepick').addEventListener('change', e => {
  if (e.target.files[0]) actions.openFile(e.target.files[0]);
  e.target.value = '';
});
$('btnOpen').onclick = () => actions.pickFile();
$('btnWelcomeOpen').onclick = () => actions.pickFile();
$('btnFolder').onclick = () => actions.pickFolder();
$('btnWelcomeFolder').onclick = () => actions.pickFolder();
if (!('showDirectoryPicker' in window)) {
  $('btnFolder').style.display = 'none';
  $('btnWelcomeFolder').style.display = 'none';
}
const themeBtn = $('btnTheme');
const syncThemeBtn = () => themeBtn.setAttribute('aria-pressed', document.documentElement.dataset.theme === 'light' ? 'true' : 'false');
syncThemeBtn();
// chrome theme is app-level, not part of S, so presets do not snapshot it
function setTheme(t) {
  document.documentElement.dataset.theme = t;
  ls.set('mreader.theme', t);
  syncThemeBtn();
  syncPanel();   // the welcome button can flip theme while the panel is open
}
themeBtn.onclick = () =>
  setTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light');
// beforeinstallprompt only fires in Chromium; the button stays hidden
// elsewhere and whenever the app is already installed
const btnInstall = $('btnInstall');
let installEvt = null;
window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault();
  installEvt = e;
  btnInstall.style.display = '';
});
window.addEventListener('appinstalled', () => {
  installEvt = null;
  btnInstall.style.display = 'none';
});
btnInstall.onclick = async () => {
  if (!installEvt) return;
  installEvt.prompt();
  try { await installEvt.userChoice; } catch { }
  installEvt = null;
  btnInstall.style.display = 'none';
};
$('btnClearRecents').onclick = async () => {
  try { await idb.clear(); } catch { }
  renderRecents();
};
// two-click confirm instead of a blocking dialog
$('btnReset').onclick = async () => {
  const b = $('btnReset');
  if (!b.dataset.armed) {
    b.dataset.armed = '1';
    b.textContent = 'Reset everything? Click again';
    setTimeout(() => { delete b.dataset.armed; b.textContent = 'Reset Everything'; }, 4000);
    return;
  }
  b.disabled = true;
  b.textContent = 'Resetting';
  try { await idb.clear(); } catch { }
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && k.startsWith('mreader')) localStorage.removeItem(k);
    }
  } catch { }
  try {
    const ks = await caches.keys();
    await Promise.all(ks.map(k => caches.delete(k)));
  } catch { }
  location.reload();
};
// chevrons point in the direction the page moves; in rtl forward is leftward,
// same mapping as the arrow keys and tap zones
$('btnPrev').onclick = () => S.dir === 'rtl' ? next() : prev();
$('btnNext').onclick = () => S.dir === 'rtl' ? prev() : next();
slider.addEventListener('input', () => {
  if (S.layout === 'flow') scrollToPage(+slider.value, true); else show(+slider.value);
});
export function setFit(f) {
  S.fit = f; saveSettings(); syncPanel();
  V.zoom = 1;
  if (S.layout === 'flow') { scheduleFlowWidths(); return; }
  resetZoom();
}
$('btnFit').onclick = () => setFit(FITS[(FITS.indexOf(S.fit) + 1) % FITS.length]);

export function rotateBy(d) {
  V.rot = (V.rot + d + 360) % 360;
  if (fileKey && recentHandle) ls.set('mreader.rot.' + fileKey, String(V.rot));   // per file, not global
  cvCache.forEach(r => r.cv.width = 0); cvCache.clear();
  resetPairs();   // rotating flips which pages count as wide
  syncPanel();
  if (S.layout === 'flow') { rebuildFlow(); return; }
  show(V.idx);
}
$('btnRot').onclick = () => rotateBy(90);

function setDir(d) {
  S.dir = d; saveSettings(); syncPanel();
  if (fileKey && recentHandle) ls.set('mreader.dir.' + fileKey, d);   // manga stays rtl, western stays ltr
  resetPairs();   // the cover's resting cell depends on reading direction
  if (S.layout !== 'flow') show(V.idx);
}
$('btnDir').onclick = () => setDir(S.dir === 'rtl' ? 'ltr' : 'rtl');

const LAYOUTS = ['single', 'double', 'flow'];
export function setLayout(l) {
  if (S.layout === 'flow' && l !== 'flow') { exitFlow(); V.zoom = 1; }
  S.layout = l; saveSettings(); syncPanel();
  if (l === 'flow') { V.zoom = 1; enterFlow(); }
  else show(V.idx);
}
$('btnSpread').onclick = () => setLayout(LAYOUTS[(LAYOUTS.indexOf(S.layout) + 1) % LAYOUTS.length]);

export const dimslider = $('dimslider'), contrastslider = $('contrastslider'), flowwInput = $('floww');
export const syncFxLabels = () => {
  dimslider.value = S.dim;
  contrastslider.value = S.contrast;
  flowwInput.value = S.floww;
  $('dimval').textContent = S.dim + '%';
  $('contrastval').textContent = S.contrast + '%';
  $('flowwval').textContent = S.floww + '%';
};
dimslider.addEventListener('input', () => {
  S.dim = +dimslider.value;
  applyDim();
  saveSettings();
  syncFxLabels();
});
contrastslider.addEventListener('input', () => {
  S.contrast = +contrastslider.value;
  applyContrast();
  saveSettings();
  syncFxLabels();
});
let flowBuildT = 0;
flowwInput.addEventListener('input', () => {
  S.floww = +flowwInput.value;
  saveSettings();
  syncFxLabels();
  if (S.layout === 'flow') {
    clearTimeout(flowBuildT);
    flowBuildT = setTimeout(rebuildFlow, 120);
  }
});

export function setPanel(open) {
  const p = $('panel');
  if (open === undefined) open = !p.classList.contains('on');
  p.classList.toggle('on', open);
  $('btnSet').classList.toggle('on', open);
  barsEval();
}
$('btnSet').onclick = () => setPanel();
$('btnFs').onclick = () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen().catch(() => {});
};
const FS_ICON = {
  enter: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/></svg>',
  exit: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M8 3v3a2 2 0 0 1-2 2H3"/><path d="M21 8h-3a2 2 0 0 1-2-2V3"/><path d="M3 16h3a2 2 0 0 1 2 2v3"/><path d="M16 21v-3a2 2 0 0 1 2-2h3"/></svg>',
};
document.addEventListener('fullscreenchange', () =>
  $('btnFs').innerHTML = document.fullscreenElement ? FS_ICON.exit : FS_ICON.enter);
if (!document.documentElement.requestFullscreen) $('btnFs').style.display = 'none';

function openHelp() { $('help').classList.add('on'); $('btnHelpX').focus(); }
function closeHelp() { $('help').classList.remove('on'); }
$('btnHelp').onclick = openHelp;
$('btnHelpX').onclick = closeHelp;
$('help').addEventListener('click', e => { if (e.target.id === 'help') closeHelp(); });
$('panel').addEventListener('click', e => e.stopPropagation());
viewport.addEventListener('pointerdown', () => setPanel(false));

document.querySelectorAll('.seg').forEach(seg => {
  seg.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    const k = seg.dataset.set, v = b.dataset.v;
    if (k === 'fit') return setFit(v);
    if (k === 'layout') return setLayout(v);
    if (k === 'dir') return setDir(v);
    if (k === 'bg') { S.bg = v; applyBg(); }
    else if (k === 'theme') setTheme(v);
    else if (k === 'flowgap') {
      S.flowgap = v; applyFlowCol();
      if (S.layout === 'flow') rebuildFlow();
    }
    else if (k === 'wheel') S.wheel = v;
    else if (k === 'anim') S.anim = v;
    else if (k === 'animspeed') S.animspeed = v;
    else if (k === 'keepzoom') S.keepzoom = v;
    else if (k === 'slideshow') { S.slideshow = v; applySlideshow(); }
    else if (k === 'prog') { S.prog = v; applyProg(); }
    else if (k === 'cover') { S.cover = v; resetPairs(); if (spreadMode()) show(V.idx); }
    else if (k === 'rot') {
      const d = (+v - V.rot + 360) % 360;
      if (d) rotateBy(d);
    }
    saveSettings(); syncPanel();
  });
});

// drag and drop
let dragDepth = 0;
window.addEventListener('dragenter', e => {
  e.preventDefault();
  if (++dragDepth === 1) $('drop').classList.add('on');
});
window.addEventListener('dragleave', () => {
  if (--dragDepth <= 0) { dragDepth = 0; $('drop').classList.remove('on'); }
});
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', e => {
  e.preventDefault();
  dragDepth = 0;
  $('drop').classList.remove('on');
  const f = e.dataTransfer.files[0];
  const item = e.dataTransfer.items && e.dataTransfer.items[0];
  const fallback = () => { if (f) actions.openFile(f); };
  if (!item || !item.getAsFileSystemHandle) return fallback();
  item.getAsFileSystemHandle()
    .then(h => {
      if (!h || h.kind !== 'file') return fallback();
      h.getFile().then(f => actions.openFile(f, h)).catch(err => toast(err.message));
    })
    .catch(fallback);
});

// hud auto-hide
const hudtop = $('hudtop'), hudbot = $('hudbot');
const EDGE = 72;   // px from an edge that reveals its bar
let idleTimer = 0, flashTimer = 0, flashUntil = 0, lastY = -1;

function unidle() {
  document.body.classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    document.body.classList.add('idle'); actions.presetMenu(false); barsEval();
  }, 2800);
}

function setBar(el, on) {
  clearTimeout(el._t);
  if (on) el.classList.add('show');
  else el._t = setTimeout(() => el.classList.remove('show'), 400);
}

function barsEval() {
  const flash = performance.now() < flashUntil;
  // open chrome keeps the bars up. idle hides both anyway
  const pOn = ($('panel').classList.contains('on') ||
    pmenu.classList.contains('on')) &&
    !document.body.classList.contains('idle');
  const topOn = pOn || flash || (lastY >= 0 && lastY < EDGE);
  setBar(hudtop, topOn);
  setBar(hudbot, pOn || flash || (lastY > innerHeight - EDGE));
  if (!topOn && pmenu.classList.contains('on')) actions.presetMenu(false);
}

// brief reveal for feedback events: keys, page turns, file open
export function wake() {
  unidle();
  flashUntil = performance.now() + 2800;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(barsEval, 2850);
  barsEval();
}

export function toggleIdle() {
  if (hudtop.classList.contains('show')) {
    flashUntil = 0;
    clearTimeout(flashTimer);
    hudtop.classList.remove('show');
    hudbot.classList.remove('show');
    document.body.classList.add('idle');
    actions.presetMenu(false);
  } else wake();
}

window.addEventListener('pointermove', e => {
  lastY = e.clientY;
  unidle();
  barsEval();
}, { passive: true });
window.addEventListener('pointerdown', unidle, { passive: true });
// scrolling extends a visible cursor's timer but never resurrects a hidden one,
// so trackpad/momentum scroll doesn't keep flashing the cursor back in
window.addEventListener('wheel', () => {
  if (!document.body.classList.contains('idle')) unidle();
}, { passive: true });
window.addEventListener('pointerleave', () => { lastY = -1; barsEval(); });
const NAV_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown',
  'PageUp', 'PageDown', ' ', 'Home', 'End']);
window.addEventListener('keydown', e => {
  if (!NAV_KEYS.has(e.key) && e.key !== 'b' && e.key !== 'B') wake();
});

// pointer clicks shouldn't trap keyboard focus; detail 0 means keyboard activation
window.addEventListener('click', e => {
  if (e.detail === 0 || !e.target.closest) return;
  const el = e.target.closest('button, a, select, input');
  if (!el) return;
  const texty = el.tagName === 'INPUT' &&
    !/^(range|button|checkbox|radio|submit|file|color)$/.test(el.type);
  if (!texty) el.blur();
});

// keyboard
window.addEventListener('keydown', e => {
  const tag = e.target && e.target.tagName;
  // real text fields keep every key; range/buttons still get page nav
  if (tag === 'TEXTAREA' || tag === 'SELECT' ||
      (tag === 'INPUT' && !/^(range|button|checkbox|radio|submit|file|color)$/.test(e.target.type))) return;
  // cmd/ctrl/alt combos belong to the browser or os (cmd+R refresh rotated the book)
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key;
  // a focused control keeps its own activation; space must not also turn the page
  if (k === ' ' && (tag === 'BUTTON' || tag === 'A')) return;
  if (NAV_KEYS.has(k)) e.preventDefault();   // in flow layout the column would scroll twice
  if (k === 'ArrowLeft') S.dir === 'rtl' ? next() : prev();
  else if (k === 'ArrowRight') S.dir === 'rtl' ? prev() : next();
  else if (k === 'ArrowUp') S.layout === 'flow' ? flowKeyScroll(-1) : prev();
  else if (k === 'ArrowDown') S.layout === 'flow' ? flowKeyScroll(1) : next();
  else if (k === 'PageUp') prev();
  else if (k === 'PageDown' || k === ' ') next();
  else if (k === 'Home') S.layout === 'flow' ? scrollToPage(0) : show(0);
  else if (k === 'End') S.layout === 'flow' ? scrollToPage(pages.length - 1) : show(pages.length - 1);
  else if (k === 'v') $('btnFit').onclick();
  else if (k === 'r') rotateBy(90);
  else if (k === 'R') rotateBy(-90);
  else if (k === 'm') $('btnSpread').onclick();
  else if (k === 'd') $('btnDir').onclick();
  else if (k === 'f') $('btnFs').onclick();
  else if (k === 's') setPanel();
  else if (k === 'o') actions.pickFile();
  else if (k === 'O') actions.pickFolder();
  else if (k === '?' || k === 'h') $('help').classList.contains('on') ? closeHelp() : openHelp();
  else if (k === 'Escape') { closeHelp(); closeGrid(); setPanel(false); actions.presetMenu(false); }
  else if (k === '+' || k === '=') {
    if (S.layout === 'flow') flowZoom(-140);
    else zoomAt(viewport.clientWidth / 2, viewport.clientHeight / 2, 1.25);
  }
  else if (k === '-') {
    if (S.layout === 'flow') flowZoom(140);
    else zoomAt(viewport.clientWidth / 2, viewport.clientHeight / 2, 0.8);
  }
  else if (k === '0') {
    if (S.layout === 'flow') { V.zoom = 1; rebuildFlow(); }
    else resetZoom();
  }
  else if (k === 'g') gotoPage();
  else if (k === 'p') actions.presetMenu();
  else if (k === 'b') toggleBookmark();
  else if (k === 'q') actions.closeFile();
  else if (k === 't') gridEl.classList.contains('on') ? closeGrid() : openGrid();
});
window.addEventListener('keyup', e => {
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') flowKeyStop();
});
window.addEventListener('blur', flowKeyStop);

// resize
new ResizeObserver(() => {
  if (!pages.length) return;
  if (S.layout === 'flow') { scheduleFlowWidths(); return; }
  applyTransform();
}).observe(viewport);

// panel sits below the top bar even when the bar wraps to two rows
new ResizeObserver(() =>
  document.documentElement.style.setProperty('--hudh', $('hudtop').getBoundingClientRect().bottom + 'px')
).observe($('hudtop'));
// and stops above the bottom bar; a hidden bar (nofile) reports a 0 rect
new ResizeObserver(() => {
  const t = $('hudbot').getBoundingClientRect().top;
  document.documentElement.style.setProperty('--hudbh', (t > 0 ? innerHeight - t : 0) + 'px');
}).observe($('hudbot'));
new ResizeObserver(() => {
  if ($('grid').classList.contains('on')) gridXPos();
}).observe($('grid'));
