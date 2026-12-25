// ui.js - panel, settings controls, keyboard, hud, drag/drop

import { actions } from './actions.js';
import { ARCHIVE_EXT } from './archive.js';
import { archive, bookFile, comicInfo, dirQueueIndex, dirQueueItems, dirQueuePath, fileKey, nextFileHandle, pages } from './book.js';
import { resetCanvases } from './decode.js';
import { applyFlowCol, applyFlowSb, enterFlow, exitFlow, flowKeyScroll, flowKeyStop, flowZoom, flowZoomAt, rebuildFlow, scheduleFlowWidths, scrollToPage } from './flow.js';
import { idb } from './idb.js';
import { applyTransform, resetPairs, spreadMode } from './layout.js';
import { applyHomeBg } from './homebg.js';
import { syncNavEdges } from './hud.js';
import { forgetRecent, isBookRec, renderRecents } from './recents.js';
import { S, applyBg, applyContrast, applyDim, applyProg, applySat, fkeyMul, saveSettings } from './settings.js';
import { V } from './state.js';
import { closeGrid, drawTicks, gridEl, gridXPos, openGrid, prefetchThumbs, resetThumbs } from './thumbs.js';
import { $, extOf, ls, modalInert, slider, toast, trapTab, viewport } from './util.js';
import { applySlideshow, gotoPage, histBack, jump, next, openSibling, prev, saveOriginalPages, savePages, show, toggleBookmark } from './view.js';
import { loupeOff, loupeToggle, resetZoom, settleDecode, zoomAt } from './zoom.js';

const pmenu = $('presetmenu'), omenu = $('openmenu');
actions.setPanel = setPanel; actions.syncPanel = syncPanel; actions.toggleIdle = toggleIdle;
actions.closeInfo = closeInfo;
// per-file state only pays off for books that can be reopened
const perFile = (k, v) => { if (fileKey) ls.set(`mreader.${k}.${fileKey}`, v); };

const LAYOUT_ICON = {
  single: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/></svg>',
  double: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>',
  flow: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M19 17V5a2 2 0 0 0-2-2H4"/><path d="M8 21h12a2 2 0 0 0 2-2v-1a1 1 0 0 0-1-1H11a1 1 0 0 0-1 1v1a2 2 0 1 1-4 0V5a2 2 0 1 0-4 0v2a1 1 0 0 0 1 1h3"/></svg>',
};
const FITS = ['contain', 'width', 'height', 'orig'];
const FIT_LABEL = { contain: 'Fit', width: 'Wide', height: 'Tall', orig: '1:1' };

const queueSel = $('queueselect'), queueHead = $('queuehead');
let queueFor = null, queueGen = 0;
const queueLabel = (opt, base, pct) => {
  opt.textContent = (pct == null ? '' : `[${pct}%] `) + base;
};
async function renderQueue() {
  const q = dirQueueItems();
  const on = q.length > 1;
  queueHead.hidden = !on;
  queueSel.hidden = !on;
  if (!on) { queueFor = null; queueSel.replaceChildren(); return; }
  const cur = dirQueueIndex();
  if (queueFor === q) {
    queueSel.value = String(cur);
    const opt = queueSel.children[cur];
    if (opt && pages.length)
      queueLabel(opt, opt.dataset.base, Math.round((V.idx + 1) / pages.length * 100));
    return;
  }
  queueFor = q;
  const gen = ++queueGen;
  queueSel.replaceChildren();
  q.forEach((h, i) => {
    const opt = document.createElement('option');
    opt.value = String(i);
    opt.dataset.base = dirQueuePath(h);
    queueLabel(opt, opt.dataset.base, null);
    queueSel.appendChild(opt);
  });
  queueSel.value = String(cur);
  try {
    const recs = (await idb.all()).filter(it => isBookRec(it));
    if (gen !== queueGen || queueFor !== q) return;
    const unique = new Map();
    for (const r of recs) {
      if (unique.has(r.name)) unique.set(r.name, null);
      else unique.set(r.name, r);
    }
    q.forEach((h, i) => {
      const opt = queueSel.children[i];
      if (!opt) return;
      let pct = null;
      if (i === cur && pages.length) pct = Math.round((V.idx + 1) / pages.length * 100);
      else {
        const r = unique.get(h.name);
        if (r && Number.isFinite(r.pos) && Number.isFinite(r.total) && r.total > 0)
          pct = Math.max(0, Math.min(100, Math.round((r.pos + 1) / r.total * 100)));
      }
      queueLabel(opt, opt.dataset.base, pct);
    });
  } catch { }
}
queueSel.addEventListener('change', () => {
  const q = dirQueueItems(), h = q[+queueSel.value];
  if (!h || +queueSel.value === dirQueueIndex()) return;
  setPanel(false);
  actions.openHandle(h);
});

export function syncPanel() {
  renderQueue();
  document.body.classList.toggle('rtl', S.dir === 'rtl');
  // book-to-book buttons are the touch equivalent of [ and ]
  $('btnPrevBook').hidden = !nextFileHandle(-1);
  $('btnNextBook').hidden = !nextFileHandle(1);
  $('btnSaveOrig').hidden = !archive || !archive.getBlob;
  // sections that only apply to the active layout stay out of the way,
  // and webtoon hides the controls that no longer mean anything
  const onlyGrp = S.layout, wtn = S.layout === 'flow' && S.webtoon === 'on';
  document.querySelectorAll('#panel [data-only], #panel [data-nowtn]').forEach(el =>
    el.classList.toggle('off',
      (el.dataset.only && el.dataset.only !== onlyGrp) || (wtn && 'nowtn' in el.dataset)));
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
  $('btnPrev').setAttribute('aria-label', rtl ? 'Next page' : 'Previous page');
  $('btnPrev').title = rtl ? 'Next page' : 'Previous page';
  $('btnNext').setAttribute('aria-label', rtl ? 'Previous page' : 'Next page');
  $('btnNext').title = rtl ? 'Previous page' : 'Next page';
  $('btnSpread').innerHTML = LAYOUT_ICON[S.layout] || LAYOUT_ICON.single;
  $('btnFit').querySelector('.lbl').textContent = FIT_LABEL[S.fit] || FIT_LABEL.contain;
  // the icon buttons carry their state in the tooltip and accessible name
  const dirLabel = rtl ? 'Right to Left' : 'Left to Right';
  const layoutLabel = { single: 'Single', double: 'Double', flow: 'Scroll' }[S.layout] || 'Single';
  $('btnFit').title = `Fit mode: ${FIT_LABEL[S.fit] || 'Fit'} (V)`;
  $('btnFit').setAttribute('aria-label', `Fit mode: ${FIT_LABEL[S.fit] || 'Fit'}`);
  $('btnDir').title = `Direction: ${dirLabel} (D)`;
  $('btnDir').setAttribute('aria-label', `Reading direction: ${dirLabel}`);
  $('btnSpread').title = `Layout: ${layoutLabel} (M)`;
  $('btnSpread').setAttribute('aria-label', `Page layout: ${layoutLabel}`);
  $('btnRot').title = `Rotate ${V.rot}° (R)`;
  $('btnRot').setAttribute('aria-label', `Rotate ${V.rot} degrees`);
  // rot tracks V, not S, so the generic seg loop above cannot sync it
  document.querySelectorAll('[data-set=rot] button').forEach(b => {
    const on = +b.dataset.v === V.rot;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  });
  // tick x positions depend on dir; keep them from going stale
  drawTicks();
  syncNavEdges();
}
$('filepick').addEventListener('change', e => {
  if (e.target.files[0]) actions.openFile(e.target.files[0]);
  e.target.value = '';
});
const themeBtn = $('btnTheme');
const syncThemeBtn = () => themeBtn.setAttribute('aria-pressed', document.documentElement.dataset.theme === 'light' ? 'true' : 'false');
syncThemeBtn();
// chrome theme is app-level, not part of S, so presets do not snapshot it
function setTheme(t) {
  document.documentElement.dataset.theme = t;
  document.querySelector('meta[name=theme-color]').content = t === 'light' ? '#ececec' : '#000000';
  ls.set('mreader.theme', t);
  syncThemeBtn();
  applyHomeBg();
  syncPanel();   // the welcome button can flip theme while the panel is open
}
themeBtn.onclick = () =>
  setTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light');
// accent swatches live in the panel's Display group
const accSw = $('accswatches');
const ACCENTS = [
  ['', 'Default'], ['#a78bfa', 'Violet'], ['#34d399', 'Green'], ['#fb923c', 'Orange'],
  ['#f472b6', 'Pink'], ['#ef4444', 'Red'], ['#22d3ee', 'Cyan'], ['#eab308', 'Gold'],
];
const accCur = () => { try { return JSON.parse(ls.get('mreader.acc', 'null') || 'null')?.a || ''; } catch { return ''; } };
for (const [a, label] of ACCENTS) {
  const b = document.createElement('button');
  b.style.setProperty('--sw', a || 'var(--acc)');
  b.title = `${label} accent`;
  b.setAttribute('aria-label', `${label} accent`);
  b.dataset.a = a;
  b.classList.toggle('on', a === accCur());
  b.onclick = () => {
    const r = document.documentElement.style;
    if (a) {
      r.setProperty('--acc', a); r.setProperty('--onacc', '#101014');
      ls.set('mreader.acc', JSON.stringify({ a, o: '#101014' }));
    } else {
      r.removeProperty('--acc'); r.removeProperty('--onacc'); ls.set('mreader.acc', '');
    }
    for (const x of accSw.children) x.classList.toggle('on', x.dataset.a === a);
  };
  accSw.appendChild(b);
}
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
  try {
    const items = await idb.all();
    for (const it of items.filter(x => isBookRec(x))) await forgetRecent(it);
  } catch { }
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
  try { await idb.clear(); await idb.clear('thumbs'); } catch { }
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && k.startsWith('mreader')) localStorage.removeItem(k);
    }
  } catch { }
  try {
    const ks = await caches.keys();
    await Promise.all(ks.filter(k => k.startsWith('mreader-'))
      .map(k => caches.delete(k)));
  } catch { }
  try {
    const reg = await navigator.serviceWorker?.ready;
    if (reg && reg.active) await new Promise(res => {
      const ch = new MessageChannel();
      const t = setTimeout(res, 2500);
      ch.port1.onmessage = () => { clearTimeout(t); res(); };
      reg.active.postMessage('recache', [ch.port2]);
    });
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
  perFile('fit', f);
  V.zoom = 1;
  if (S.layout === 'flow') { scheduleFlowWidths(); return; }
  resetZoom();
}
$('btnFit').onclick = () => setFit(FITS[(FITS.indexOf(S.fit) + 1) % FITS.length]);

export function rotateBy(d) {
  V.rot = (V.rot + d + 360) % 360;
  perFile('rot', String(V.rot));   // per file, not global
  resetCanvases();
  resetThumbs();
  if (pages.length) prefetchThumbs();
  resetPairs();   // rotating flips which pages count as wide
  syncPanel();
  if (S.layout === 'flow') { rebuildFlow(); return; }
  show(V.idx);
}
$('btnRot').onclick = () => rotateBy(90);

function setDir(d) {
  S.dir = d; saveSettings(); syncPanel();
  perFile('dir', d);   // manga stays rtl, western stays ltr
  resetPairs();   // the cover's resting cell depends on reading direction
  if (S.layout !== 'flow') show(V.idx);
}
$('btnDir').onclick = () => setDir(S.dir === 'rtl' ? 'ltr' : 'rtl');

const LAYOUTS = ['single', 'double', 'flow'];
export function setLayout(l) {
  if (S.layout === 'flow' && l !== 'flow') { exitFlow(); V.zoom = 1; }
  S.layout = l; saveSettings(); syncPanel();
  perFile('layout', l);
  if (l === 'flow') { V.zoom = 1; enterFlow(); }
  else show(V.idx);
}
$('btnSpread').onclick = () => setLayout(LAYOUTS[(LAYOUTS.indexOf(S.layout) + 1) % LAYOUTS.length]);

export const dimslider = $('dimslider'), contrastslider = $('contrastslider'), flowwInput = $('floww');
export const satslider = $('satslider'), fkeyspeedInput = $('fkeyspeed');
export const syncFxLabels = () => {
  dimslider.value = S.dim;
  contrastslider.value = S.contrast;
  satslider.value = S.sat;
  flowwInput.value = S.floww;
  fkeyspeedInput.value = S.fkeyspeed;
  $('dimval').textContent = S.dim + '%';
  $('contrastval').textContent = S.contrast + '%';
  $('satval').textContent = S.sat + '%';
  $('flowwval').textContent = S.floww + '%';
  $('fkeyspeedval').textContent = Math.round(fkeyMul() * 100) + '%';
};
satslider.addEventListener('input', () => {
  S.sat = +satslider.value;
  applySat();
  saveSettings();
  syncFxLabels();
});
// trimmed and full pages differ in size: every cached frame and thumb is stale
export function applyCrop() {
  resetCanvases(); resetPairs(); resetThumbs();
  if (!pages.length) return;
  prefetchThumbs();
  if (S.layout === 'flow') enterFlow(); else show(V.idx);
}
$('btnSavePage').onclick = savePages;
$('btnSaveOrig').onclick = saveOriginalPages;
$('btnPrevBook').onclick = () => { setPanel(false); openSibling(-1, true); };
$('btnNextBook').onclick = () => { setPanel(false); openSibling(1); };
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
fkeyspeedInput.addEventListener('input', () => {
  S.fkeyspeed = +fkeyspeedInput.value;
  saveSettings();
  syncFxLabels();
});

export function setPanel(open) {
  const p = $('panel');
  if (open === undefined) open = !p.classList.contains('on');
  if (!open && p.contains(document.activeElement))
    (document.body.classList.contains('nofile') ? $('btnWelSet') : $('btnSet')).focus();
  p.classList.toggle('on', open);
  $('btnSet').classList.toggle('on', open);
  for (const b of [$('btnSet'), $('btnWelSet')])
    if (b) b.setAttribute('aria-expanded', String(open));
  barsEval();
}
$('btnSet').onclick = () => setPanel();
$('btnPanelX').onclick = () => setPanel(false);
if ($('btnWelSet')) $('btnWelSet').onclick = () => setPanel();
// the welcome screen covers the viewport, so the usual outside-click
// close never fires there; any tap off the panel closes it instead
$('welcome').addEventListener('pointerdown', e => {
  if (!e.target.closest('#btnWelSet')) setPanel(false);
});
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

let helpPrev = null;
function openHelp() {
  helpPrev = document.activeElement;
  $('help').classList.add('on');
  $('btnHelp').setAttribute('aria-expanded', 'true');
  modalInert(true);
  $('btnHelpX').focus({ preventScroll: true });
}
function closeHelp() {
  if (!$('help').classList.contains('on')) return;
  $('help').classList.remove('on');
  $('btnHelp').setAttribute('aria-expanded', 'false');
  modalInert(false);
  if (helpPrev && helpPrev.isConnected) helpPrev.focus();
  helpPrev = null;
}
trapTab($('help'));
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
    else if (k === 'flowgap') { S.flowgap = v; applyFlowCol(); }
    else if (k === 'flowsb') { S.flowsb = v; applyFlowSb(); }
    else if (k === 'wheel') S.wheel = v;
    else if (k === 'anim') S.anim = v;
    else if (k === 'animspeed') S.animspeed = v;
    else if (k === 'keepzoom') S.keepzoom = v;
    else if (k === 'slideshow') { S.slideshow = v; applySlideshow(); }
    else if (k === 'prog') { S.prog = v; applyProg(); }
    else if (k === 'cover') { S.cover = v; resetPairs(); if (spreadMode()) show(V.idx); }
    else if (k === 'pairshift') {
      S.pairshift = v; perFile('off', v);
      resetPairs(); if (spreadMode()) show(V.idx);
    }
    else if (k === 'stretch') { S.stretch = v; resetPairs(); if (spreadMode()) show(V.idx); }
    else if (k === 'tapzone') S.tapzone = v;
    else if (k === 'crop') { if (S.crop !== v) { S.crop = v; perFile('crop', v); applyCrop(); } }
    else if (k === 'webtoon') {
      if (S.webtoon !== v) {
        S.webtoon = v; perFile('wtn', v); applyFlowCol();
        if (S.layout === 'flow') rebuildFlow();
      }
    }
    else if (k === 'rot') {
      const d = (+v - V.rot + 360) % 360;
      if (d) rotateBy(d);
    }
    saveSettings(); syncPanel();
  });
});

// panel groups remember open/closed; chrome state like the theme, not part of S
let grpState = {};
try { grpState = JSON.parse(ls.get('mreader.grp', '{}')) || {}; } catch { }
document.querySelectorAll('#panel details.grp').forEach(d => {
  const g = d.dataset.grp;
  if (typeof grpState[g] === 'boolean') d.open = grpState[g];
  d.addEventListener('toggle', () => {
    grpState[g] = d.open;
    ls.set('mreader.grp', JSON.stringify(grpState));
  });
});

// book info: comicinfo.xml or pdf metadata, then the file itself
const infoEl = $('info');
let infoPrev = null;
const fmtSize = n => n >= 1e9 ? (n / 1e9).toFixed(2) + ' GB'
  : n >= 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1e3)) + ' KB';
function openInfo() {
  if (!pages.length) return;
  const rows = [...(Array.isArray(comicInfo) ? comicInfo : [])];
  if (bookFile) rows.push(['File', bookFile.name], ['Size', fmtSize(bookFile.size)]);
  const ext = bookFile ? extOf(bookFile.name).slice(1) : '';
  if (ext) rows.push(['Format', ext.toUpperCase()]);
  rows.push(['Pages', String(pages.length)]);
  const t = $('infotable');
  t.replaceChildren();
  for (const [k, v] of rows) {
    const tr = document.createElement('tr');
    const a = document.createElement('td'), b = document.createElement('td');
    a.textContent = k; b.textContent = v;
    if (k === 'Summary') b.className = 'sum';
    tr.append(a, b);
    t.appendChild(tr);
  }
  infoPrev = document.activeElement;
  infoEl.classList.add('on');
  $('btnInfo').setAttribute('aria-expanded', 'true');
  modalInert(true);
  $('btnInfoX').focus({ preventScroll: true });
}
export function closeInfo() {
  if (!infoEl.classList.contains('on')) return;
  infoEl.classList.remove('on');
  $('btnInfo').setAttribute('aria-expanded', 'false');
  modalInert(false);
  if (infoPrev && infoPrev.isConnected) infoPrev.focus();
  infoPrev = null;
}
trapTab(infoEl);
$('btnInfo').onclick = openInfo;
$('btnInfoX').onclick = closeInfo;
infoEl.addEventListener('click', e => { if (e.target === infoEl) closeInfo(); });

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
  const dt = e.dataTransfer;
  const files = [...dt.files];
  const items = [...(dt.items || [])].filter(it => it.kind === 'file');
  // items go stale once the event returns, so every lookup starts here
  const entries = items.map(it => it.webkitGetAsEntry ? it.webkitGetAsEntry() : null);
  const dropLegacy = () => {
    if (entries.some(en => en && en.isDirectory)) {
      collectEntries(entries).then(actions.openQueue).catch(err => toast(err.message));
      return;
    }
    dropFiles(files);
  };
  if (items.length && items[0].getAsFileSystemHandle) {
    Promise.all(items.map(it => it.getAsFileSystemHandle().catch(() => null)))
      .then(hs => dropHandles(hs, dropLegacy))
      .catch(err => toast(err.message));
    return;
  }
  dropLegacy();
});
const looseFile = (f, path) => ({ name: f.name, path: path || f.name, loose: true, getFile: async () => f });
const isComic = n => ARCHIVE_EXT.test(n);
function dropFiles(files) {
  actions.openQueue(files.filter(f => isComic(f.name)).map(f => looseFile(f)));
}
// real handles keep recents and the folder queue working across restarts
async function dropHandles(hs, fallback) {
  if (!hs.length || hs.some(h => !h)) return fallback();
  if (hs.length === 1 && hs[0].kind === 'directory') return actions.openDir(hs[0]);
  const list = [];
  for (const h of hs) {
    if (h.kind === 'file') { if (isComic(h.name)) list.push(h); continue; }
    const got = await actions.collectArchives(h);
    const prefix = hs.length > 1 ? h.name + '/' : '';
    for (let i = 0; i < got.handles.length; i++)
      list.push({ h: got.handles[i], path: prefix + got.paths[i] });
  }
  actions.openQueue(list);
}
async function collectEntries(entries) {
  const out = [];
  let seen = 0, stop = false;
  const walk = async (en, depth) => {
    if (!en || stop) return;
    if (++seen > 12000 || out.length >= 4000) { stop = true; return; }
    if (en.isFile) {
      if (isComic(en.name)) out.push(looseFile(await new Promise((res, rej) => en.file(res, rej)), en.fullPath.replace(/^\/+/, '')));
    } else if (en.isDirectory && depth < 3) {
      const rd = en.createReader();
      for (;;) {
        const batch = await new Promise((res, rej) => rd.readEntries(res, rej));
        if (!batch.length || stop) break;
        for (const c of batch) {
          await walk(c, depth + 1);
          if (stop) break;
        }
      }
    }
  };
  for (const en of entries) await walk(en, 0);
  return out;
}

// hud auto-hide
const hudtop = $('hudtop'), hudbot = $('hudbot');
const EDGE = 72;   // px from an edge that reveals its bar
let idleTimer = 0, flashTimer = 0, flashUntil = 0, lastY = -1;

// on phones the page controls leave the top bar for the bottom bar, within
// thumb reach; same elements either way, so no sync logic duplicates
const pagenavEl = $('pagenav'), mqNav = matchMedia('(max-width: 700px), (pointer: coarse) and (max-height: 500px)');
function placePagenav() {
  const top = !mqNav.matches;
  if (top) {
    if (pagenavEl.parentElement !== hudtop)
      hudtop.insertBefore(pagenavEl, hudtop.querySelectorAll('.sp')[1] || null);
  } else if (pagenavEl.parentElement !== hudbot) hudbot.appendChild(pagenavEl);
  hudtop.classList.toggle('hasnav', top);
}
mqNav.addEventListener('change', placePagenav);
placePagenav();

function unidle() {
  document.body.classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    actions.presetMenu(false); actions.openMenu(false);
    const busy = $('panel').classList.contains('on') || $('ask').classList.contains('on') ||
      $('help').classList.contains('on') || infoEl.classList.contains('on') || gridEl.classList.contains('on');
    // idle is a reading state; on the welcome screen it would only slide
    // the settings panel away from someone using it
    if (!busy && document.body.classList.contains('hasfile')) document.body.classList.add('idle');
    barsEval();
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
  const pOn = (($('panel').classList.contains('on') ||
    pmenu.classList.contains('on') || omenu.classList.contains('on'))) &&
    !document.body.classList.contains('idle');
  const topOn = pOn || flash || (lastY >= 0 && lastY < EDGE);
  setBar(hudtop, topOn);
  setBar(hudbot, pOn || flash || (lastY > innerHeight - EDGE));
  if (!topOn && pmenu.classList.contains('on')) actions.presetMenu(false);
  if (!topOn && omenu.classList.contains('on')) actions.openMenu(false);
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
    actions.openMenu(false);
  } else wake();
}

window.addEventListener('pointermove', e => {
  lastY = e.clientY;
  unidle();
  barsEval();
}, { passive: true });
window.addEventListener('pointerdown', unidle, { passive: true });
// wheel wakes the cursor but does not flash the bars, so trackpad/momentum
// scroll does not keep retriggering a reveal
window.addEventListener('wheel', unidle, { passive: true });
window.addEventListener('pointerleave', () => { lastY = -1; barsEval(); });
const NAV_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown',
  'PageUp', 'PageDown', ' ', 'Home', 'End']);
window.addEventListener('keydown', e => {
  if (!NAV_KEYS.has(e.key) && e.key !== 'b' && e.key !== 'B') wake();
});

// pointer clicks shouldn't trap keyboard focus; detail 0 means keyboard activation
window.addEventListener('click', e => {
  if (e.detail === 0 || !e.target.closest) return;
  const el = e.target.closest('button, a, select, input, summary');
  if (!el) return;
  const texty = el.tagName === 'INPUT' &&
    !/^(range|button|checkbox|radio|submit|file|color)$/.test(el.type);
  if (!texty) el.blur();
});

// keyboard
function menuKeys(e, menu) {
  const items = [...menu.querySelectorAll('button')]
    .filter(b => !b.disabled && b.getClientRects().length);
  if (!items.length) return;
  const cur = items.indexOf(document.activeElement);
  const k = e.key;
  let nextIdx = -1;
  if (k === 'ArrowDown' || k === 'ArrowRight') nextIdx = cur < 0 ? 0 : (cur + 1) % items.length;
  else if (k === 'ArrowUp' || k === 'ArrowLeft') nextIdx = cur < 0 ? items.length - 1 : (cur - 1 + items.length) % items.length;
  else if (k === 'Home') nextIdx = 0;
  else if (k === 'End') nextIdx = items.length - 1;
  else if (k.length === 1 && k.trim()) {
    const ch = k.toLowerCase();
    for (let n = 1; n <= items.length; n++) {
      const j = (cur + n + items.length) % items.length;
      if (items[j].textContent.trim().toLowerCase().startsWith(ch)) { nextIdx = j; break; }
    }
  } else if (k === 'Escape') {
    (menu.id === 'presetmenu' ? actions.presetMenu : actions.openMenu)(false);
  }
  if (nextIdx >= 0) items[nextIdx].focus();
  if (k !== 'Enter' && k !== ' ') e.preventDefault();
}
function gridKeys(e) {
  const cells = [...gridEl.querySelectorAll('.gcell')].filter(b => b.getClientRects().length);
  if (!cells.length) return;
  const curEl = document.activeElement && document.activeElement.closest
    ? document.activeElement.closest('.gcell') : null;
  const cur = cells.indexOf(curEl);
  const k = e.key;
  let pick = -1;
  if (k === 'Home') pick = 0;
  else if (k === 'End') pick = cells.length - 1;
  else if (k === 'PageDown' || k === 'PageUp') {
    gridEl.scrollBy({ top: (k === 'PageDown' ? 1 : -1) * gridEl.clientHeight * .85 });
  } else if (/^Arrow/.test(k)) {
    if (cur < 0) pick = 0;
    else {
      const r = cells[cur].getBoundingClientRect();
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const dx = k === 'ArrowLeft' ? -1 : k === 'ArrowRight' ? 1 : 0;
      const dy = k === 'ArrowUp' ? -1 : k === 'ArrowDown' ? 1 : 0;
      let best = Infinity;
      cells.forEach((cell, j) => {
        if (j === cur) return;
        const q = cell.getBoundingClientRect();
        const x = q.left + q.width / 2, y = q.top + q.height / 2;
        if (dx < 0 && x >= cx - 2) return;
        if (dx > 0 && x <= cx + 2) return;
        if (dy < 0 && y >= cy - 2) return;
        if (dy > 0 && y <= cy + 2) return;
        const major = dx ? Math.abs(x - cx) : Math.abs(y - cy);
        const minor = dx ? Math.abs(y - cy) : Math.abs(x - cx);
        const score = major + minor * 3;
        if (score < best) { best = score; pick = j; }
      });
    }
  }
  if (pick >= 0) cells[pick].focus();
  if (k !== 'Enter' && k !== ' ') e.preventDefault();
}
window.addEventListener('keydown', e => {
  const tag = e.target && e.target.tagName;
  // real text fields keep every key
  if (tag === 'TEXTAREA' || tag === 'SELECT' ||
      (tag === 'INPUT' && !/^(range|button|checkbox|radio|submit|file|color)$/.test(e.target.type))) return;
  // cmd/ctrl/alt combos belong to the browser or os (cmd+R refresh rotated the book)
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key;
  const menu = (e.target && e.target.closest ? e.target.closest('#presetmenu,#openmenu') : null) ||
    (pmenu.classList.contains('on') ? pmenu : omenu.classList.contains('on') ? omenu : null);
  if (menu) { menuKeys(e, menu); return; }
  const modal = $('ask').classList.contains('on') || $('help').classList.contains('on') ||
    infoEl.classList.contains('on') || gridEl.classList.contains('on');
  if (modal) {
    if (k === 'Escape') { closeHelp(); closeInfo(); closeGrid(); }
    else if (gridEl.classList.contains('on')) gridKeys(e);
    return;
  }
  if (tag === 'INPUT' && e.target.type === 'range' && NAV_KEYS.has(k)) return;
  // a focused control keeps its own activation; space must not also turn the page
  if (k === ' ' && (tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY')) return;
  if (NAV_KEYS.has(k)) e.preventDefault();   // in flow layout the column would scroll twice
  // a held key should not machine-gun page turns; flow's arrows scroll on their own raf
  if (e.repeat && S.layout !== 'flow' && NAV_KEYS.has(k)) return;
  // while the loupe is up only l (toggle off) and Escape (close) do anything
  if ($('loupe').classList.contains('on') && k !== 'l' && k !== 'Escape') return;
  if (k === 'ArrowLeft') S.dir === 'rtl' ? next() : prev();
  else if (k === 'ArrowRight') S.dir === 'rtl' ? prev() : next();
  else if (k === 'ArrowUp') S.layout === 'flow' ? flowKeyScroll(-1) : prev();
  else if (k === 'ArrowDown') S.layout === 'flow' ? flowKeyScroll(1) : next();
  else if (k === 'PageUp') prev();
  else if (k === 'PageDown' || k === ' ') next();
  else if (k === 'Home') jump(0);
  else if (k === 'End') jump(pages.length - 1);
  else if (k === 'Backspace') { if (pages.length) { e.preventDefault(); histBack(); } }
  else if (k === '[' || k === ']') {
    if (pages.length && !openSibling(k === ']' ? 1 : -1))
      toast(k === ']' ? 'No next book in this folder' : 'No previous book in this folder', 1600);
  }
  else if (k === 'i') infoEl.classList.contains('on') ? closeInfo() : openInfo();
  else if (k === 'e') savePages();
  else if (k === 'l') { if (pages.length) loupeToggle(); }
  else if (k === 'L') { if (pages.length) actions.closeFile(); }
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
  else if (k === 'Escape') { closeHelp(); closeInfo(); closeGrid(); setPanel(false); actions.presetMenu(false); actions.openMenu(false); loupeOff(); }
  else if (k === '+' || k === '=') {
    if (S.layout === 'flow') flowZoom(-140);
    else zoomAt(viewport.clientWidth / 2, viewport.clientHeight / 2, 1.25);
  }
  else if (k === '-') {
    if (S.layout === 'flow') flowZoom(140);
    else zoomAt(viewport.clientWidth / 2, viewport.clientHeight / 2, 0.8);
  }
  else if (k === '0') {
    if (S.layout === 'flow') flowZoomAt(1);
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
  settleDecode();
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
