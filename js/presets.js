// presets.js - named settings snapshots and the quick-swap menu
import { actions } from './actions.js';
import { fileKey, pages } from './book.js';
import { ask } from './dialog.js';
import { applyFlowCol, applyFlowSb, enterFlow, exitFlow, rebuildFlow } from './flow.js';
import { resetPairs } from './layout.js';
import { settings, applyBg, applyContrast, applyDim, applyProg, applySat, copySettings, normalizeSettings, saveSettings } from './settings.js';
import { viewState } from './state.js';
import { applyCrop, syncFxLabels, syncPanel } from './ui.js';
import { $, X_ICON, clampMenuTop, local, toast } from './util.js';
import { show } from './view.js';

// presets are named snapshots of settings; slideshow is runtime state, not a look
export function getPresets() {
  try {
    const parsed = JSON.parse(local.get('mreader.presets', '{}'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
}
function applyPreset(name) {
  const snapshot = getPresets()[name];
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return;
  const wasFlow = settings.layout === 'flow', cropWas = settings.crop;
  copySettings(settings, snapshot);
  normalizeSettings();
  settings.preset = name;
  resetPairs();
  saveSettings();
  applyBg(); applyDim(); applyContrast(); applySat(); applyFlowCol(); applyFlowSb(); applyProg();
  syncFxLabels();
  // a preset applied to an open book becomes that book's look, like picking each by hand
  if (fileKey)
    for (const [suffix, value] of [['dir', settings.dir], ['layout', settings.layout], ['fit', settings.fit], ['off', settings.pairshift], ['crop', settings.crop], ['wtn', settings.webtoon]])
      local.set(`mreader.${suffix}.${fileKey}`, value);
  syncPanel();
  syncPresetBtn();
  toast(`"${name}" preset applied`);
  if (!pages.length) return;
  if (wasFlow && settings.layout !== 'flow') { exitFlow(); viewState.zoom = 1; }
  if (settings.layout === 'flow' && !wasFlow) viewState.zoom = 1;
  if (settings.crop !== cropWas) return applyCrop();
  if (settings.layout === 'flow' && !wasFlow) { enterFlow(); return; }
  if (settings.layout === 'flow') rebuildFlow();
  else show(viewState.idx);
}
async function savePreset() {
  const name = await ask({ title: 'Preset name', hint: 'Saves every setting in this panel', ok: 'Save' });
  if (!name || !name.trim()) return;
  const presets = getPresets();
  const { slideshow, preset, ...snapshot } = settings;
  presets[name.trim()] = snapshot;
  local.set('mreader.presets', JSON.stringify(presets));
  toast('Preset saved');
}

export function syncPresetBtn() {
  $('btnPreset').querySelector('.lbl').textContent = settings.preset || 'Preset';
}

// top-bar dropdown for quick preset swaps
export const presetMenuEl = $('presetmenu'), btnPreset = $('btnPreset');
export function presetMenu(open) {
  if (open === undefined) open = !presetMenuEl.classList.contains('on');
  if (!open && presetMenuEl.contains(document.activeElement)) btnPreset.focus();
  if (open) {
    buildPresetMenu();
    // the hud is display:none on the welcome screen, so its Preset button
    // has no rect; the welcome settings gear is the nearest top-right anchor
    let rect = btnPreset.getBoundingClientRect();
    if (!rect.height) {
      const fallback = $('btnWelSet');
      const fallbackRect = fallback ? fallback.getBoundingClientRect() : null;
      rect = fallbackRect && fallbackRect.height ? fallbackRect : { bottom: 6, right: innerWidth - 12 };
    }
    presetMenuEl.style.top = rect.bottom + 6 + 'px';
    presetMenuEl.style.right = (innerWidth - rect.right) + 'px';
    clampMenuTop(presetMenuEl, rect.bottom + 6);
  }
  presetMenuEl.classList.toggle('on', open);
  btnPreset.classList.toggle('on', open);
  btnPreset.setAttribute('aria-expanded', String(open));
  if (open) presetMenuEl.querySelector('button')?.focus();
}
actions.presetMenu = presetMenu;
function buildPresetMenu() {
  presetMenuEl.replaceChildren();
  const names = Object.keys(getPresets());
  if (!names.length) {
    const hint = document.createElement('div');
    hint.className = 'mhint';
    hint.textContent = 'No presets saved';
    presetMenuEl.appendChild(hint);
  }
  for (const name of names) {
    const rowEl = document.createElement('div');
    rowEl.className = 'mrow';
    const btn = document.createElement('button');
    btn.setAttribute('role', 'menuitem');
    btn.textContent = name;
    btn.classList.toggle('on', name === settings.preset);
    btn.onclick = () => { presetMenu(false); applyPreset(name); };
    const deleteBtn = document.createElement('button');
    deleteBtn.className = 'mx';
    deleteBtn.setAttribute('role', 'menuitem');
    deleteBtn.title = `Delete preset ${name}`;
    deleteBtn.setAttribute('aria-label', `Delete preset ${name}`);
    deleteBtn.innerHTML = X_ICON;
    deleteBtn.onclick = () => {
      const presets = getPresets();
      delete presets[name];
      local.set('mreader.presets', JSON.stringify(presets));
      if (settings.preset === name) { settings.preset = ''; saveSettings(); syncPresetBtn(); }
      // rebuild drops the focused button; keep the caret on the same row's
      // delete affordance, or whatever is left of the list
      const presetRows = [...presetMenuEl.querySelectorAll('.mrow')];
      const idx = presetRows.findIndex(rowEl => rowEl.contains(deleteBtn));
      buildPresetMenu();
      const deleteBtns = presetMenuEl.querySelectorAll('.mrow .mx');
      (deleteBtns[Math.min(Math.max(idx, 0), deleteBtns.length - 1)] ||
        presetMenuEl.querySelector('button'))?.focus();
    };
    rowEl.append(btn, deleteBtn);
    presetMenuEl.appendChild(rowEl);
  }
  const divider = document.createElement('div');
  divider.className = 'mdiv';
  const save = document.createElement('button');
  save.setAttribute('role', 'menuitem');
  save.textContent = 'Save current settings';
  save.onclick = () => { presetMenu(false); savePreset(); };
  presetMenuEl.append(divider, save);
}
btnPreset.onclick = () => presetMenu();
window.addEventListener('pointerdown', event => {
  if (presetMenuEl.classList.contains('on') && event.target instanceof Node &&
    !presetMenuEl.contains(event.target) && !btnPreset.contains(event.target))
    presetMenu(false);
}, { passive: true });
