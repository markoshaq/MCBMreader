// ui.js - panel, settings controls, keyboard, hud, drag/drop

import { actions } from './actions.js';
import { ARCHIVE_EXT } from './archive.js';
import { currentArchive, bookFile, comicInfo, dirQueueIndex, dirQueueItems, dirQueuePath, dropPerFileKeys, fileKey, nextFileHandle, pages } from './book.js';
import { resetCanvases } from './decode.js';
import { applyFlowCol, applyFlowSb, enterFlow, exitFlow, flowKeyScroll, flowKeyStop, flowZoom, flowZoomAt, rebuildFlow, scheduleFlowWidths, scrollToPage } from './flow.js';
import { idb } from './idb.js';
import { applyTransform, resetPairs, spreadMode } from './layout.js';
import { applyHomeBg } from './homebg.js';
import { syncNavEdges } from './hud.js';
import { bookRecords, forgetRecent, renderRecents } from './recents.js';
import { FITS, LAYOUTS, settings, applyBg, applyContrast, applyDim, applyProg, applySat, saveSettings, scrollSpeedMul } from './settings.js';
import { viewState } from './state.js';
import { closeGrid, drawTicks, gridEl, gridKey, placeGridXButton, openGrid, prefetchThumbs, resetThumbs } from './thumbs.js';
import { $, extOf, local, modalInert, slider, toast, trapTab, viewport } from './util.js';
import { applySlideshow, gotoPage, historyBack, jump, next, openSibling, prev, saveOriginalPages, savePages, show, toggleBookmark } from './view.js';
import { loupeOff, loupeToggle, resetZoom, settleDecode, zoomAt } from './zoom.js';

const presetMenuEl = $('presetmenu'), openMenuEl = $('openmenu');
actions.setPanel = setPanel; actions.syncPanel = syncPanel; actions.toggleIdle = toggleIdle;
actions.closeInfo = closeInfo;
// per-file state only pays off for books that can be reopened
const perFile = (key, value) => { if (fileKey) local.set(`mreader.${key}.${fileKey}`, value); };

const LAYOUT_ICON = {
  single: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/></svg>',
  double: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>',
  flow: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M19 17V5a2 2 0 0 0-2-2H4"/><path d="M8 21h12a2 2 0 0 0 2-2v-1a1 1 0 0 0-1-1H11a1 1 0 0 0-1 1v1a2 2 0 1 1-4 0V5a2 2 0 1 0-4 0v2a1 1 0 0 0 1 1h3"/></svg>',
};
const FIT_LABEL = { contain: 'Fit', width: 'Wide', height: 'Tall', orig: '1:1' };

const queueSel = $('queueselect'), queueHead = $('queuehead');
let queueFor = null, queueGeneration = 0;
const queueLabel = (option, base, percent) => {
  option.textContent = (percent == null ? '' : `[${percent}%] `) + base;
};
async function renderQueue() {
  const queue = dirQueueItems();
  const hasQueue = queue.length > 1;
  queueHead.hidden = !hasQueue;
  queueSel.hidden = !hasQueue;
  if (!hasQueue) { queueFor = null; queueSel.replaceChildren(); return; }
  const currentIdx = dirQueueIndex();
  if (queueFor === queue) {
    queueSel.value = String(currentIdx);
    const option = queueSel.children[currentIdx];
    if (option && pages.length)
      queueLabel(option, option.dataset.base, Math.round((viewState.idx + 1) / pages.length * 100));
    return;
  }
  queueFor = queue;
  const generation = ++queueGeneration;
  queueSel.replaceChildren();
  queue.forEach((handle, idx) => {
    const option = document.createElement('option');
    option.value = String(idx);
    option.dataset.base = dirQueuePath(handle);
    queueLabel(option, option.dataset.base, null);
    queueSel.appendChild(option);
  });
  queueSel.value = String(currentIdx);
  try {
    const records = await bookRecords();
    if (generation !== queueGeneration || queueFor !== queue) return;
    const unique = new Map();
    for (const record of records) {
      if (unique.has(record.name)) unique.set(record.name, null);
      else unique.set(record.name, record);
    }
    queue.forEach((handle, idx) => {
      const option = queueSel.children[idx];
      if (!option) return;
      let percent = null;
      if (idx === currentIdx && pages.length) percent = Math.round((viewState.idx + 1) / pages.length * 100);
      else {
        const record = unique.get(handle.name);
        if (record && Number.isFinite(record.pos) && Number.isFinite(record.total) && record.total > 0)
          percent = Math.max(0, Math.min(100, Math.round((record.pos + 1) / record.total * 100)));
      }
      queueLabel(option, option.dataset.base, percent);
    });
  } catch { }
}
queueSel.addEventListener('change', () => {
  const queue = dirQueueItems(), handle = queue[+queueSel.value];
  if (!handle || +queueSel.value === dirQueueIndex()) return;
  setPanel(false);
  actions.openHandle(handle);
});

export function syncPanel() {
  renderQueue();
  document.body.classList.toggle('rtl', settings.dir === 'rtl');
  // book-to-book buttons are the touch equivalent of [ and ]
  $('btnPrevBook').hidden = !nextFileHandle(-1);
  $('btnNextBook').hidden = !nextFileHandle(1);
  $('btnSaveOrig').hidden = !currentArchive || !currentArchive.getBlob;
  // sections that only apply to the active layout stay out of the way,
  // and webtoon hides the controls that no longer mean anything
  const activeLayout = settings.layout, isWebtoon = settings.layout === 'flow' && settings.webtoon === 'on';
  document.querySelectorAll('#panel [data-only], #panel [data-nowtn]').forEach(element =>
    element.classList.toggle('off',
      (element.dataset.only && element.dataset.only !== activeLayout) || (isWebtoon && 'nowtn' in element.dataset)));
  document.querySelectorAll('.seg').forEach(segment => {
    const key = segment.dataset.set;
    segment.querySelectorAll('button').forEach(btn => {
      const current = key === 'theme' ? document.documentElement.dataset.theme : settings[key];
      const isOn = btn.dataset.v === String(current);
      btn.classList.toggle('on', isOn);
      btn.setAttribute('aria-pressed', String(isOn));
    });
  });
  $('btnDir').querySelector('.lbl').textContent = settings.dir === 'rtl' ? 'RTL' : 'LTR';
  const rtl = settings.dir === 'rtl';
  $('btnPrev').setAttribute('aria-label', rtl ? 'Next page' : 'Previous page');
  $('btnPrev').title = rtl ? 'Next page' : 'Previous page';
  $('btnNext').setAttribute('aria-label', rtl ? 'Previous page' : 'Next page');
  $('btnNext').title = rtl ? 'Previous page' : 'Next page';
  $('btnSpread').innerHTML = LAYOUT_ICON[settings.layout] || LAYOUT_ICON.single;
  $('btnFit').querySelector('.lbl').textContent = FIT_LABEL[settings.fit] || FIT_LABEL.contain;
  // the icon buttons carry their state in the tooltip and accessible name
  const dirLabel = rtl ? 'Right to Left' : 'Left to Right';
  const layoutLabel = { single: 'Single', double: 'Double', flow: 'Scroll' }[settings.layout] || 'Single';
  $('btnFit').title = `Fit mode: ${FIT_LABEL[settings.fit] || 'Fit'} (V)`;
  $('btnFit').setAttribute('aria-label', `Fit mode: ${FIT_LABEL[settings.fit] || 'Fit'}`);
  $('btnDir').title = `Direction: ${dirLabel} (D)`;
  $('btnDir').setAttribute('aria-label', `Reading direction: ${dirLabel}`);
  $('btnSpread').title = `Layout: ${layoutLabel} (M)`;
  $('btnSpread').setAttribute('aria-label', `Page layout: ${layoutLabel}`);
  $('btnRot').title = `Rotate ${viewState.rot}° (R)`;
  $('btnRot').setAttribute('aria-label', `Rotate ${viewState.rot} degrees`);
  // rot tracks viewState, not settings, so the generic segment loop above cannot sync it
  document.querySelectorAll('[data-set=rot] button').forEach(btn => {
    const isOn = +btn.dataset.v === viewState.rot;
    btn.classList.toggle('on', isOn);
    btn.setAttribute('aria-pressed', String(isOn));
  });
  // tick x positions depend on dir; keep them from going stale
  drawTicks();
  syncNavEdges();
}
$('filepick').addEventListener('change', event => {
  if (event.target.files[0]) actions.openFile(event.target.files[0]);
  event.target.value = '';
});
const themeBtn = $('btnTheme');
const syncThemeBtn = () => themeBtn.setAttribute('aria-pressed', document.documentElement.dataset.theme === 'light' ? 'true' : 'false');
syncThemeBtn();
// chrome theme is app-level, not part of settings, so presets do not snapshot it
function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name=theme-color]').content = theme === 'light' ? '#ececec' : '#000000';
  local.set('mreader.theme', theme);
  syncThemeBtn();
  applyHomeBg();
  syncPanel();   // the welcome button can flip theme while the panel is open
}
themeBtn.onclick = () =>
  setTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light');
// accent swatches live in the panel's Display group
const accentSwatches = $('accswatches');
const ACCENTS = [
  ['', 'Default'], ['#a78bfa', 'Violet'], ['#34d399', 'Green'], ['#fb923c', 'Orange'],
  ['#f472b6', 'Pink'], ['#ef4444', 'Red'], ['#22d3ee', 'Cyan'], ['#eab308', 'Gold'],
];
const currentAccent = () => { try { return JSON.parse(local.get('mreader.acc', 'null') || 'null')?.a || ''; } catch { return ''; } };
for (const [accent, label] of ACCENTS) {
  const btn = document.createElement('button');
  btn.style.setProperty('--sw', accent || 'var(--acc)');
  btn.title = `${label} accent`;
  btn.setAttribute('aria-label', `${label} accent`);
  btn.dataset.a = accent;
  btn.classList.toggle('on', accent === currentAccent());
  btn.onclick = () => {
    const rootStyle = document.documentElement.style;
    if (accent) {
      rootStyle.setProperty('--acc', accent); rootStyle.setProperty('--onacc', '#101014');
      local.set('mreader.acc', JSON.stringify({ a: accent, o: '#101014' }));
    } else {
      rootStyle.removeProperty('--acc'); rootStyle.removeProperty('--onacc'); local.set('mreader.acc', '');
    }
    for (const swatch of accentSwatches.children) swatch.classList.toggle('on', swatch.dataset.a === accent);
  };
  accentSwatches.appendChild(btn);
}
// beforeinstallprompt only fires in Chromium; the button stays hidden
// elsewhere and whenever the app is already installed
const btnInstall = $('btnInstall');
let installPrompt = null;
window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  installPrompt = event;
  btnInstall.style.display = '';
});
window.addEventListener('appinstalled', () => {
  installPrompt = null;
  btnInstall.style.display = 'none';
});
btnInstall.onclick = async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  try { await installPrompt.userChoice; } catch { }
  installPrompt = null;
  btnInstall.style.display = 'none';
};
$('btnClearRecents').onclick = async () => {
  try {
    for (const item of await bookRecords()) await forgetRecent(item);
  } catch { }
  renderRecents();
};
// two-click confirm instead of a blocking dialog
$('btnReset').onclick = async () => {
  const btn = $('btnReset');
  if (!btn.dataset.armed) {
    btn.dataset.armed = '1';
    btn.textContent = 'Reset everything? Click again';
    setTimeout(() => { delete btn.dataset.armed; btn.textContent = 'Reset Everything'; }, 4000);
    return;
  }
  btn.disabled = true;
  btn.textContent = 'Resetting';
  try { await idb.clear(); await idb.clear('thumbs'); } catch { }
  try {
    for (let idx = localStorage.length - 1; idx >= 0; idx--) {
      const key = localStorage.key(idx);
      if (key && key.startsWith('mreader')) localStorage.removeItem(key);
    }
  } catch { }
  try {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith('mreader-'))
      .map(key => caches.delete(key)));
  } catch { }
  try {
    const registration = await navigator.serviceWorker?.ready;
    if (registration && registration.active) await new Promise(resolve => {
      const channel = new MessageChannel();
      const timer = setTimeout(resolve, 2500);
      channel.port1.onmessage = () => { clearTimeout(timer); resolve(); };
      registration.active.postMessage('recache', [channel.port2]);
    });
  } catch { }
  location.reload();
};
// chevrons point in the direction the page moves; in rtl forward is leftward,
// same mapping as the arrow keys and tap zones
$('btnPrev').onclick = () => settings.dir === 'rtl' ? next() : prev();
$('btnNext').onclick = () => settings.dir === 'rtl' ? prev() : next();
// pointer drags dispatch input per move; each show() decodes, so collapse
// the burst to the latest position once the hand pauses
let slideTimer = 0;
slider.addEventListener('input', () => {
  clearTimeout(slideTimer);
  slideTimer = setTimeout(() => {
    if (settings.layout === 'flow') scrollToPage(+slider.value, true); else show(+slider.value);
  }, 60);
});
export function setFit(fit) {
  settings.fit = fit; saveSettings(); syncPanel();
  perFile('fit', fit);
  viewState.zoom = 1;
  if (settings.layout === 'flow') { scheduleFlowWidths(); return; }
  resetZoom();
}
$('btnFit').onclick = () => setFit(FITS[(FITS.indexOf(settings.fit) + 1) % FITS.length]);

export function rotateBy(delta) {
  viewState.rot = (viewState.rot + delta + 360) % 360;
  perFile('rot', String(viewState.rot));   // per file, not global
  resetCanvases();
  resetThumbs();
  if (pages.length) prefetchThumbs();
  resetPairs();   // rotating flips which pages count as wide
  syncPanel();
  if (settings.layout === 'flow') { rebuildFlow(); return; }
  show(viewState.idx);
}
$('btnRot').onclick = () => rotateBy(90);

function setDir(dir) {
  settings.dir = dir; saveSettings(); syncPanel();
  perFile('dir', dir);   // manga stays rtl, western stays ltr
  resetPairs();   // the cover's resting cell depends on reading direction
  if (settings.layout !== 'flow') show(viewState.idx);
}
$('btnDir').onclick = () => setDir(settings.dir === 'rtl' ? 'ltr' : 'rtl');

export function setLayout(layout) {
  if (settings.layout === 'flow' && layout !== 'flow') { exitFlow(); viewState.zoom = 1; }
  settings.layout = layout; saveSettings(); syncPanel();
  perFile('layout', layout);
  if (layout === 'flow') { viewState.zoom = 1; enterFlow(); }
  else show(viewState.idx);
}
$('btnSpread').onclick = () => setLayout(LAYOUTS[(LAYOUTS.indexOf(settings.layout) + 1) % LAYOUTS.length]);

export const dimslider = $('dimslider'), contrastslider = $('contrastslider'), flowwInput = $('floww');
export const satslider = $('satslider'), fkeyspeedInput = $('fkeyspeed');
export const syncFxLabels = () => {
  dimslider.value = settings.dim;
  contrastslider.value = settings.contrast;
  satslider.value = settings.sat;
  flowwInput.value = settings.floww;
  fkeyspeedInput.value = settings.fkeyspeed;
  $('dimval').textContent = settings.dim + '%';
  $('contrastval').textContent = settings.contrast + '%';
  $('satval').textContent = settings.sat + '%';
  $('flowwval').textContent = settings.floww + '%';
  $('fkeyspeedval').textContent = Math.round(scrollSpeedMul() * 100) + '%';
};
satslider.addEventListener('input', () => {
  settings.sat = +satslider.value;
  applySat();
  saveSettings();
  syncFxLabels();
});
// trimmed and full pages differ in size: every cached frame and thumb is stale
export function applyCrop() {
  resetCanvases(); resetPairs(); resetThumbs();
  if (!pages.length) return;
  prefetchThumbs();
  if (settings.layout === 'flow') enterFlow(); else show(viewState.idx);
}
$('btnSavePage').onclick = savePages;
$('btnSaveOrig').onclick = saveOriginalPages;
// per-book reset drops the saved reading state and the measured caches;
// the live book rewinds to a fresh-open state so nothing stale survives
$('btnResetBook').onclick = async () => {
  const btn = $('btnResetBook');
  if (!pages.length) return;
  if (!btn.dataset.armed) {
    btn.dataset.armed = '1';
    btn.textContent = 'Reset this book? Click again';
    setTimeout(() => { delete btn.dataset.armed; btn.textContent = 'Reset Book State'; }, 4000);
    return;
  }
  delete btn.dataset.armed;
  btn.textContent = 'Reset Book State';
  const bookFileKey = fileKey;
  if (bookFileKey) {
    dropPerFileKeys(bookFileKey);
    try {
      await idb.remove('dim:' + bookFileKey);
      await idb.remove('crop:' + bookFileKey);
      const keys = await idb.keys('thumbs');
      const prefix = 't:' + bookFileKey + ':';
      for (const key of keys) if (typeof key === 'string' && key.startsWith(prefix)) await idb.remove(key, 'thumbs');
    } catch { }
  }
  actions.resetBookRuntime();
  toast('Book state reset');
};
$('btnPrevBook').onclick = () => { setPanel(false); openSibling(-1, true); };
$('btnNextBook').onclick = () => { setPanel(false); openSibling(1); };
dimslider.addEventListener('input', () => {
  settings.dim = +dimslider.value;
  applyDim();
  saveSettings();
  syncFxLabels();
});
contrastslider.addEventListener('input', () => {
  settings.contrast = +contrastslider.value;
  applyContrast();
  saveSettings();
  syncFxLabels();
});
let flowBuildTimer = 0;
flowwInput.addEventListener('input', () => {
  settings.floww = +flowwInput.value;
  saveSettings();
  syncFxLabels();
  if (settings.layout === 'flow') {
    clearTimeout(flowBuildTimer);
    flowBuildTimer = setTimeout(rebuildFlow, 120);
  }
});
fkeyspeedInput.addEventListener('input', () => {
  settings.fkeyspeed = +fkeyspeedInput.value;
  saveSettings();
  syncFxLabels();
});

export function setPanel(open) {
  const panel = $('panel');
  if (open === undefined) open = !panel.classList.contains('on');
  if (!open && panel.contains(document.activeElement))
    (document.body.classList.contains('nofile') ? $('btnWelSet') : $('btnSet')).focus();
  panel.classList.toggle('on', open);
  $('btnSet').classList.toggle('on', open);
  for (const btn of [$('btnSet'), $('btnWelSet')])
    if (btn) btn.setAttribute('aria-expanded', String(open));
  updateBars();
}
$('btnSet').onclick = () => setPanel();
$('btnPanelX').onclick = () => setPanel(false);
if ($('btnWelSet')) $('btnWelSet').onclick = () => setPanel();
// the welcome screen covers the viewport, so the usual outside-click
// close never fires there; any tap off the panel closes it instead
$('welcome').addEventListener('pointerdown', event => {
  if (!event.target.closest('#btnWelSet')) setPanel(false);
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

let helpOpener = null;
function openHelp() {
  helpOpener = document.activeElement;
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
  if (helpOpener && helpOpener.isConnected) helpOpener.focus();
  helpOpener = null;
}
trapTab($('help'));
$('btnHelp').onclick = openHelp;
$('btnHelpX').onclick = closeHelp;
$('help').addEventListener('click', event => { if (event.target.id === 'help') closeHelp(); });
$('panel').addEventListener('click', event => event.stopPropagation());
viewport.addEventListener('pointerdown', () => setPanel(false));

document.querySelectorAll('.seg').forEach(segment => {
  segment.addEventListener('click', event => {
    const btn = event.target.closest('button');
    if (!btn) return;
    const key = segment.dataset.set, value = btn.dataset.v;
    if (key === 'fit') return setFit(value);
    if (key === 'layout') return setLayout(value);
    if (key === 'dir') return setDir(value);
    if (key === 'bg') { settings.bg = value; applyBg(); }
    else if (key === 'theme') setTheme(value);
    else if (key === 'flowgap') { settings.flowgap = value; applyFlowCol(); }
    else if (key === 'flowsb') { settings.flowsb = value; applyFlowSb(); }
    else if (key === 'wheel') settings.wheel = value;
    else if (key === 'anim') settings.anim = value;
    else if (key === 'animspeed') settings.animspeed = value;
    else if (key === 'keepzoom') settings.keepzoom = value;
    else if (key === 'slideshow') { settings.slideshow = value; applySlideshow(); }
    else if (key === 'prog') { settings.prog = value; applyProg(); }
    else if (key === 'cover') { settings.cover = value; resetPairs(); if (spreadMode()) show(viewState.idx); }
    else if (key === 'pairshift') {
      settings.pairshift = value; perFile('off', value);
      resetPairs(); if (spreadMode()) show(viewState.idx);
    }
    else if (key === 'stretch') { settings.stretch = value; resetPairs(); if (spreadMode()) show(viewState.idx); }
    else if (key === 'tapzone') settings.tapzone = value;
    else if (key === 'crop') { if (settings.crop !== value) { settings.crop = value; perFile('crop', value); applyCrop(); } }
    else if (key === 'webtoon') {
      if (settings.webtoon !== value) {
        settings.webtoon = value; perFile('wtn', value); applyFlowCol();
        if (settings.layout === 'flow') rebuildFlow();
      }
    }
    else if (key === 'rot') {
      const delta = (+value - viewState.rot + 360) % 360;
      if (delta) rotateBy(delta);
    }
    saveSettings(); syncPanel();
  });
});

// panel groups remember open/closed; chrome state like the theme, not part of settings
let groupState = {};
try { groupState = JSON.parse(local.get('mreader.grp', '{}')) || {}; } catch { }
document.querySelectorAll('#panel details.grp').forEach(details => {
  const group = details.dataset.grp;
  if (typeof groupState[group] === 'boolean') details.open = groupState[group];
  details.addEventListener('toggle', () => {
    groupState[group] = details.open;
    local.set('mreader.grp', JSON.stringify(groupState));
  });
});

// book info: comicinfo.xml or pdf metadata, then the file itself
const infoEl = $('info');
let infoOpener = null;
const fmtSize = bytes => bytes >= 1e9 ? (bytes / 1e9).toFixed(2) + ' GB'
  : bytes >= 1e6 ? (bytes / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(bytes / 1e3)) + ' KB';
function openInfo() {
  if (!pages.length) return;
  const rows = [...(Array.isArray(comicInfo) ? comicInfo : [])];
  if (bookFile) rows.push(['File', bookFile.name], ['Size', fmtSize(bookFile.size)]);
  const ext = bookFile ? extOf(bookFile.name).slice(1) : '';
  if (ext) rows.push(['Format', ext.toUpperCase()]);
  rows.push(['Pages', String(pages.length)]);
  const table = $('infotable');
  table.replaceChildren();
  for (const [label, value] of rows) {
    const rowEl = document.createElement('tr');
    const labelCell = document.createElement('td'), valueCell = document.createElement('td');
    labelCell.textContent = label; valueCell.textContent = value;
    if (label === 'Summary') valueCell.className = 'sum';
    rowEl.append(labelCell, valueCell);
    table.appendChild(rowEl);
  }
  infoOpener = document.activeElement;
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
  if (infoOpener && infoOpener.isConnected) infoOpener.focus();
  infoOpener = null;
}
trapTab(infoEl);
$('btnInfo').onclick = openInfo;
$('btnInfoX').onclick = closeInfo;
infoEl.addEventListener('click', event => { if (event.target === infoEl) closeInfo(); });

// drag and drop
let dragDepth = 0;
window.addEventListener('dragenter', event => {
  event.preventDefault();
  if (++dragDepth === 1) $('drop').classList.add('on');
});
window.addEventListener('dragleave', () => {
  if (--dragDepth <= 0) { dragDepth = 0; $('drop').classList.remove('on'); }
});
window.addEventListener('dragover', event => event.preventDefault());
window.addEventListener('drop', event => {
  event.preventDefault();
  dragDepth = 0;
  $('drop').classList.remove('on');
  const data = event.dataTransfer;
  const fileList = [...data.files];
  const transferItems = [...(data.items || [])].filter(item => item.kind === 'file');
  // items go stale once the event returns, so every lookup starts here
  const entryList = transferItems.map(item => item.webkitGetAsEntry ? item.webkitGetAsEntry() : null);
  const dropLegacy = () => {
    if (entryList.some(entry => entry && entry.isDirectory)) {
      collectEntries(entryList).then(actions.openQueue).catch(error => toast(error.message));
      return;
    }
    dropFiles(fileList);
  };
  if (transferItems.length && transferItems[0].getAsFileSystemHandle) {
    Promise.all(transferItems.map(item => item.getAsFileSystemHandle().catch(() => null)))
      .then(handles => dropHandles(handles, dropLegacy))
      .catch(error => toast(error.message));
    return;
  }
  dropLegacy();
});
const looseFile = (file, path) => ({ name: file.name, path: path || file.name, loose: true, getFile: async () => file });
const isComic = name => ARCHIVE_EXT.test(name);
function dropFiles(files) {
  actions.openQueue(files.filter(file => isComic(file.name)).map(file => looseFile(file)));
}
// real handles keep recents and the folder queue working across restarts
async function dropHandles(handles, fallback) {
  if (!handles.length || handles.some(handle => !handle)) return fallback();
  if (handles.length === 1 && handles[0].kind === 'directory') return actions.openDir(handles[0]);
  const list = [];
  for (const handle of handles) {
    if (handle.kind === 'file') { if (isComic(handle.name)) list.push(handle); continue; }
    const collected = await actions.collectArchives(handle);
    const prefix = handles.length > 1 ? handle.name + '/' : '';
    for (let idx = 0; idx < collected.handles.length; idx++)
      list.push({ handle: collected.handles[idx], path: prefix + collected.paths[idx] });
  }
  actions.openQueue(list);
}
async function collectEntries(entryList) {
  const results = [];
  let seen = 0, stop = false;
  const walk = async (entry, depth) => {
    if (!entry || stop) return;
    if (++seen > 12000 || results.length >= 4000) { stop = true; return; }
    if (entry.isFile) {
      if (isComic(entry.name)) results.push(looseFile(await new Promise((resolve, reject) => entry.file(resolve, reject)), entry.fullPath.replace(/^\/+/, '')));
    } else if (entry.isDirectory && depth < 3) {
      const reader = entry.createReader();
      for (;;) {
        const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
        if (!batch.length || stop) break;
        for (const child of batch) {
          await walk(child, depth + 1);
          if (stop) break;
        }
      }
    }
  };
  for (const entry of entryList) await walk(entry, 0);
  return results;
}

// hud auto-hide
const hudTop = $('hudtop'), hudBot = $('hudbot');
const EDGE = 72;   // px from an edge that reveals its bar
let idleTimer = 0, flashTimer = 0, flashUntil = 0, lastPointerY = -1;

// on phones the page controls leave the top bar for the bottom bar, within
// thumb reach; same elements either way, so no sync logic duplicates
const pageNavEl = $('pagenav'), pageNavMedia = matchMedia('(max-width: 700px), (pointer: coarse) and (max-height: 500px)');
function placePagenav() {
  const onTop = !pageNavMedia.matches;
  if (onTop) {
    if (pageNavEl.parentElement !== hudTop)
      hudTop.insertBefore(pageNavEl, hudTop.querySelectorAll('.sp')[1] || null);
  } else if (pageNavEl.parentElement !== hudBot) hudBot.appendChild(pageNavEl);
  hudTop.classList.toggle('hasnav', onTop);
}
pageNavMedia.addEventListener('change', placePagenav);
placePagenav();

function markActivity() {
  document.body.classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    actions.presetMenu(false); actions.openMenu(false);
    const busy = $('panel').classList.contains('on') || $('ask').classList.contains('on') ||
      $('help').classList.contains('on') || infoEl.classList.contains('on') || gridEl.classList.contains('on');
    // idle is a reading state; on the welcome screen it would only slide
    // the settings panel away from someone using it
    if (!busy && document.body.classList.contains('hasfile')) document.body.classList.add('idle');
    updateBars();
  }, 2800);
}

function setBar(bar, show) {
  clearTimeout(bar._hideTimer);
  if (show) bar.classList.add('show');
  else bar._hideTimer = setTimeout(() => bar.classList.remove('show'), 400);
}

function updateBars() {
  const flash = performance.now() < flashUntil;
  // open chrome keeps the bars up. idle hides both anyway
  const chromeOn = (($('panel').classList.contains('on') ||
    presetMenuEl.classList.contains('on') || openMenuEl.classList.contains('on'))) &&
    !document.body.classList.contains('idle');
  const topOn = chromeOn || flash || (lastPointerY >= 0 && lastPointerY < EDGE);
  setBar(hudTop, topOn);
  setBar(hudBot, chromeOn || flash || (lastPointerY > innerHeight - EDGE));
  if (!topOn && presetMenuEl.classList.contains('on')) actions.presetMenu(false);
  if (!topOn && openMenuEl.classList.contains('on')) actions.openMenu(false);
}

// brief reveal for feedback events: keys, page turns, file open
export function wake() {
  markActivity();
  flashUntil = performance.now() + 2800;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(updateBars, 2850);
  updateBars();
}

export function toggleIdle() {
  if (hudTop.classList.contains('show')) {
    flashUntil = 0;
    clearTimeout(flashTimer);
    hudTop.classList.remove('show');
    hudBot.classList.remove('show');
    document.body.classList.add('idle');
    actions.presetMenu(false);
    actions.openMenu(false);
  } else wake();
}

window.addEventListener('pointermove', event => {
  lastPointerY = event.clientY;
  markActivity();
  updateBars();
}, { passive: true });
window.addEventListener('pointerdown', markActivity, { passive: true });
// wheel wakes the cursor but does not flash the bars, so trackpad/momentum
// scroll does not keep retriggering a reveal
window.addEventListener('wheel', markActivity, { passive: true });
window.addEventListener('pointerleave', () => { lastPointerY = -1; updateBars(); });
const NAV_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown',
  'PageUp', 'PageDown', ' ', 'Home', 'End']);
window.addEventListener('keydown', event => {
  if (!NAV_KEYS.has(event.key) && event.key !== 'b' && event.key !== 'B') wake();
});

// pointer clicks shouldn't trap keyboard focus; detail 0 means keyboard activation
window.addEventListener('click', event => {
  if (event.detail === 0 || !event.target.closest) return;
  const target = event.target.closest('button, a, select, input, summary');
  if (!target) return;
  const texty = target.tagName === 'INPUT' &&
    !/^(range|button|checkbox|radio|submit|file|color)$/.test(target.type);
  if (!texty) target.blur();
});

// keyboard
function menuKeys(event, menu) {
  const items = [...menu.querySelectorAll('button')]
    .filter(btn => !btn.disabled && btn.getClientRects().length);
  if (!items.length) return;
  const current = items.indexOf(document.activeElement);
  const key = event.key;
  let nextIdx = -1;
  if (key === 'ArrowDown' || key === 'ArrowRight') nextIdx = current < 0 ? 0 : (current + 1) % items.length;
  else if (key === 'ArrowUp' || key === 'ArrowLeft') nextIdx = current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length;
  else if (key === 'Home') nextIdx = 0;
  else if (key === 'End') nextIdx = items.length - 1;
  else if (key.length === 1 && key.trim()) {
    const char = key.toLowerCase();
    for (let offset = 1; offset <= items.length; offset++) {
      const idx = (current + offset + items.length) % items.length;
      if (items[idx].textContent.trim().toLowerCase().startsWith(char)) { nextIdx = idx; break; }
    }
  } else if (key === 'Escape' || key === 'Tab') {
    // tab dismisses like escape; closing hands focus back to the anchor
    (menu.id === 'presetmenu' ? actions.presetMenu : actions.openMenu)(false);
  }
  if (nextIdx >= 0) items[nextIdx].focus();
  if (key !== 'Enter' && key !== ' ') event.preventDefault();
}
window.addEventListener('keydown', event => {
  const tag = event.target && event.target.tagName;
  // real text fields keep every key
  if (tag === 'TEXTAREA' || tag === 'SELECT' ||
      (tag === 'INPUT' && !/^(range|button|checkbox|radio|submit|file|color)$/.test(event.target.type))) return;
  // cmd/ctrl/alt combos belong to the browser or os (cmd+R refresh rotated the book)
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  const key = event.key;
  const menu = (event.target && event.target.closest ? event.target.closest('#presetmenu,#openmenu') : null) ||
    (presetMenuEl.classList.contains('on') ? presetMenuEl : openMenuEl.classList.contains('on') ? openMenuEl : null);
  if (menu) { menuKeys(event, menu); return; }
  const modal = $('ask').classList.contains('on') || $('help').classList.contains('on') ||
    infoEl.classList.contains('on') || gridEl.classList.contains('on');
  if (modal) {
    if (key === 'Escape') { closeHelp(); closeInfo(); closeGrid(); }
    else if (gridEl.classList.contains('on')) gridKey(event);
    return;
  }
  if (tag === 'INPUT' && event.target.type === 'range' && NAV_KEYS.has(key)) return;
  // a focused control keeps its own activation; space must not also turn the page
  if (key === ' ' && (tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY')) return;
  if (NAV_KEYS.has(key)) event.preventDefault();   // in flow layout the column would scroll twice
  // held keys must not machine-gun: page turns, toggles (bookmark flicker,
  // fullscreen strobing, export spam). flow's arrows scroll on their own raf
  // and zoom steps are the only autorepeat that should keep working
  if (event.repeat && (settings.layout !== 'flow' || !NAV_KEYS.has(key)) &&
      !(key === '+' || key === '=' || key === '-')) return;
  // while the loupe is up only l (toggle off) and Escape (close) do anything
  if ($('loupe').classList.contains('on') && key !== 'l' && key !== 'Escape') return;
  if (key === 'ArrowLeft') settings.dir === 'rtl' ? next() : prev();
  else if (key === 'ArrowRight') settings.dir === 'rtl' ? prev() : next();
  else if (key === 'ArrowUp') settings.layout === 'flow' ? flowKeyScroll(-1) : prev();
  else if (key === 'ArrowDown') settings.layout === 'flow' ? flowKeyScroll(1) : next();
  else if (key === 'PageUp') prev();
  else if (key === 'PageDown' || key === ' ') next();
  else if (key === 'Home') jump(0);
  else if (key === 'End') jump(pages.length - 1);
  else if (key === 'Backspace') { if (pages.length) { event.preventDefault(); historyBack(); } }
  else if (key === '[' || key === ']') {
    if (pages.length && !openSibling(key === ']' ? 1 : -1))
      toast(key === ']' ? 'No next book in this folder' : 'No previous book in this folder', 1600);
  }
  else if (key === 'i') infoEl.classList.contains('on') ? closeInfo() : openInfo();
  else if (key === 'e') savePages();
  else if (key === 'l') { if (pages.length) loupeToggle(); }
  else if (key === 'L') { if (pages.length) actions.closeFile(); }
  else if (key === 'v') $('btnFit').onclick();
  else if (key === 'r') rotateBy(90);
  else if (key === 'R') rotateBy(-90);
  else if (key === 'm') $('btnSpread').onclick();
  else if (key === 'd') $('btnDir').onclick();
  else if (key === 'f') $('btnFs').onclick();
  else if (key === 's') setPanel();
  else if (key === 'o') actions.pickFile();
  else if (key === 'O') actions.pickFolder();
  else if (key === '?' || key === 'h') $('help').classList.contains('on') ? closeHelp() : openHelp();
  else if (key === 'Escape') { closeHelp(); closeInfo(); closeGrid(); setPanel(false); actions.presetMenu(false); actions.openMenu(false); loupeOff(); }
  else if (key === '+' || key === '=') {
    if (settings.layout === 'flow') flowZoom(-140);
    else zoomAt(viewport.clientWidth / 2, viewport.clientHeight / 2, 1.25);
  }
  else if (key === '-') {
    if (settings.layout === 'flow') flowZoom(140);
    else zoomAt(viewport.clientWidth / 2, viewport.clientHeight / 2, 0.8);
  }
  else if (key === '0') {
    if (settings.layout === 'flow') flowZoomAt(1);
    else resetZoom();
  }
  else if (key === 'g') gotoPage();
  else if (key === 'p') actions.presetMenu();
  else if (key === 'b') toggleBookmark();
  else if (key === 'q') actions.closeFile();
  else if (key === 't') gridEl.classList.contains('on') ? closeGrid() : openGrid();
});
window.addEventListener('keyup', event => {
  if (event.key === 'ArrowUp' || event.key === 'ArrowDown') flowKeyStop();
});
window.addEventListener('blur', flowKeyStop);

// menus are placed once at open; a resize leaves them hanging off their anchor
window.addEventListener('resize', () => {
  actions.presetMenu(false); actions.openMenu(false);
});
// same for the welcome screen scrolling its anchors out from under them
$('welcome').addEventListener('scroll', () => {
  actions.presetMenu(false); actions.openMenu(false);
}, { passive: true });
// resize
new ResizeObserver(() => {
  if (!pages.length) return;
  if (settings.layout === 'flow') { scheduleFlowWidths(); return; }
  applyTransform();
  settleDecode();
}).observe(viewport);

// panel sits below the top bar even when the bar wraps to two rows
new ResizeObserver(() =>
  document.documentElement.style.setProperty('--hudh', $('hudtop').getBoundingClientRect().bottom + 'px')
).observe($('hudtop'));
// and stops above the bottom bar; a hidden bar (nofile) reports a 0 rect
new ResizeObserver(() => {
  const top = $('hudbot').getBoundingClientRect().top;
  document.documentElement.style.setProperty('--hudbh', (top > 0 ? innerHeight - top : 0) + 'px');
}).observe($('hudbot'));
new ResizeObserver(() => {
  if ($('grid').classList.contains('on')) placeGridXButton();
}).observe($('grid'));
