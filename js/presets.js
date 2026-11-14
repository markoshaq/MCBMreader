// presets.js - named settings snapshots and the quick-swap menu
import { actions } from './actions.js';
import { fileKey, pages } from './book.js';
import { ask } from './dialog.js';
import { applyFlowCol, enterFlow, exitFlow, rebuildFlow } from './flow.js';
import { resetPairs } from './layout.js';
import { S, applyBg, applyContrast, applyDim, applyProg, normalizeSettings, saveSettings } from './settings.js';
import { V } from './state.js';
import { contrastslider, dimslider, flowwInput, syncFxLabels, syncPanel } from './ui.js';
import { $, X_ICON, ls, toast } from './util.js';
import { show } from './view.js';

// presets are named snapshots of S; slideshow is runtime state, not a look
export function getPresets() {
  try { return JSON.parse(ls.get('mreader.presets', '{}')) || {}; } catch { return {}; }
}
export function renderPresets() {
  const w = $('presetlist');
  w.replaceChildren();
  const names = Object.keys(getPresets());
  if (!names.length) {
    w.innerHTML = '<div class="hint">Save the current settings to reuse them later.</div>';
    return;
  }
  for (const name of names) {
    const row = document.createElement('div');
    row.className = 'lrow';
    const b = document.createElement('button');
    b.textContent = name;
    b.classList.toggle('on', name === S.preset);
    b.onclick = () => applyPreset(name);
    const x = document.createElement('button');
    x.className = 'bmx icon';
    x.setAttribute('aria-label', `Delete preset ${name}`);
    x.innerHTML = X_ICON;
    x.onclick = () => {
      const p = getPresets();
      delete p[name];
      ls.set('mreader.presets', JSON.stringify(p));
      if (S.preset === name) { S.preset = ''; saveSettings(); syncPresetBtn(); }
      renderPresets();
    };
    row.append(b, x);
    w.appendChild(row);
  }
}
function applyPreset(name) {
  const snap = getPresets()[name];
  if (!snap) return;
  const wasFlow = S.layout === 'flow';
  Object.assign(S, snap);
  normalizeSettings();
  S.preset = name;
  resetPairs();
  saveSettings();
  applyBg(); applyDim(); applyContrast(); applyFlowCol(); applyProg();
  dimslider.value = S.dim;
  contrastslider.value = S.contrast;
  flowwInput.value = S.floww;
  syncFxLabels();
  if (fileKey) ls.set('mreader.dir.' + fileKey, S.dir);
  syncPanel();
  syncPresetBtn();
  renderPresets();
  toast(`"${name}" preset applied.`);
  if (!pages.length) return;
  if (S.layout === 'flow' && !wasFlow) { V.zoom = 1; enterFlow(); return; }
  if (wasFlow && S.layout !== 'flow') exitFlow();
  if (S.layout === 'flow') rebuildFlow();
  else show(V.idx);
}
async function savePreset() {
  const name = await ask({ title: 'Preset name', hint: 'Saves every setting in this panel.', ok: 'Save' });
  if (!name || !name.trim()) return;
  const p = getPresets();
  const { slideshow, preset, ...snap } = S;
  p[name.trim()] = snap;
  ls.set('mreader.presets', JSON.stringify(p));
  renderPresets();
  toast('Preset saved');
}
$('btnPresetSave').onclick = savePreset;

export function syncPresetBtn() {
  $('btnPreset').querySelector('.lbl').textContent = S.preset || 'Preset';
}

// top-bar dropdown for quick preset swaps
export const pmenu = $('presetmenu'), btnPreset = $('btnPreset');
export function presetMenu(open) {
  if (open === undefined) open = !pmenu.classList.contains('on');
  if (!open && pmenu.contains(document.activeElement)) btnPreset.focus();
  if (open) {
    buildPresetMenu();
    const r = btnPreset.getBoundingClientRect();
    pmenu.style.top = r.bottom + 6 + 'px';
    pmenu.style.right = (innerWidth - r.right) + 'px';
  }
  pmenu.classList.toggle('on', open);
  btnPreset.classList.toggle('on', open);
  btnPreset.setAttribute('aria-expanded', String(open));
  if (open) pmenu.querySelector('button')?.focus();
}
actions.presetMenu = presetMenu;
function buildPresetMenu() {
  pmenu.replaceChildren();
  const names = Object.keys(getPresets());
  if (!names.length) {
    const h = document.createElement('div');
    h.className = 'mhint';
    h.textContent = 'No presets saved.';
    pmenu.appendChild(h);
  }
  for (const n of names) {
    const b = document.createElement('button');
    b.textContent = n;
    b.classList.toggle('on', n === S.preset);
    b.onclick = () => { presetMenu(false); applyPreset(n); };
    pmenu.appendChild(b);
  }
  const div = document.createElement('div');
  div.className = 'mdiv';
  const s = document.createElement('button');
  s.textContent = 'Save current settings';
  s.onclick = () => { presetMenu(false); savePreset(); };
  pmenu.append(div, s);
}
btnPreset.onclick = () => presetMenu();
window.addEventListener('pointerdown', e => {
  if (pmenu.classList.contains('on') && e.target instanceof Node &&
    !pmenu.contains(e.target) && !btnPreset.contains(e.target))
    presetMenu(false);
}, { passive: true });
