// settings.js - persisted reader settings, css effects, anim timing

// ---------- settings ----------

import { $, local } from './util.js';

// a truncated or hand-edited cfg must not keep the app from booting
let savedCfg = {};
try { savedCfg = JSON.parse(local.get('mreader.cfg', '{}')) || {}; } catch { }
const DEFAULTS = {
  fit: 'contain', layout: 'single', dir: 'ltr', wheel: 'page',
  bg: 'black', cover: 'yes', anim: 'on', animspeed: 'normal', keepzoom: 'reset',
  dim: 100, contrast: 100, floww: 96, flowgap: 'gap', flowsb: 'on', slideshow: '0', preset: '',
  prog: 'on', sat: 100, tapzone: 'normal', pairshift: 'off', crop: 'off',
  webtoon: 'off', fkeyspeed: 5, stretch: 'off',
};
export const LAYOUTS = ['single', 'double', 'flow'], FITS = ['contain', 'width', 'height', 'orig'];
export function copySettings(target, source) {
  if (!source || typeof source !== 'object') return;
  for (const [key, value] of Object.entries(source))
    if (Object.hasOwn(DEFAULTS, key)) target[key] = value;
}
export const settings = { ...DEFAULTS };
copySettings(settings, savedCfg);
normalizeSettings();

// localStorage can be hand-edited or come from an older build; anything
// outside the known values falls back to its default
export function normalizeSettings() {
  for (const [key, allowed, fallback] of [
    ['fit', FITS, 'contain'],
    ['layout', LAYOUTS, 'single'],
    ['dir', ['ltr', 'rtl'], 'ltr'],
    ['wheel', ['zoom', 'page'], 'page'],
    ['bg', ['black', 'dark', 'white'], 'black'],
    ['cover', ['yes', 'no'], 'yes'],
    ['anim', ['on', 'off'], 'on'],
    ['animspeed', ['slow', 'normal', 'fast'], 'normal'],
    ['keepzoom', ['reset', 'keep'], 'reset'],
    ['flowgap', ['gap', 'gapless'], 'gap'],
    ['flowsb', ['on', 'off'], 'on'],
    ['prog', ['on', 'off'], 'on'],
    ['tapzone', ['normal', 'narrow', 'off'], 'normal'],
    ['pairshift', ['off', 'on'], 'off'],
    ['crop', ['off', 'on'], 'off'],
    ['webtoon', ['off', 'on'], 'off'],
    ['stretch', ['off', 'on'], 'off'],
  ]) if (!allowed.includes(settings[key])) settings[key] = fallback;
  for (const [key, fallback, min, max] of [['dim', 100, 40, 100],
    ['contrast', 100, 50, 150], ['floww', 96, 50, 100], ['sat', 100, 0, 150],
    ['fkeyspeed', 5, 1, 9]])
    settings[key] = Math.min(max, Math.max(min, Number.isFinite(+settings[key]) && settings[key] !== '' && settings[key] != null ? +settings[key] : fallback));
  // slideshow feeds setInterval directly; a hand-edited negative would strobe
  settings.slideshow = String(Math.min(3600, Math.max(0, +settings.slideshow || 0)));
}

export function saveSettings() { local.set('mreader.cfg', JSON.stringify(settings)); }

export function applyBg() {
  document.body.classList.toggle('bg-white', settings.bg === 'white');
  const bg = settings.bg === 'white' ? '#fff' : settings.bg === 'dark' ? '#161616' : '#000';
  document.body.style.setProperty('--bg', bg);
}

export function applyDim() {
  document.documentElement.style.setProperty('--pagefx', settings.dim / 100);
}
export function applyContrast() {
  document.documentElement.style.setProperty('--pagefxc', settings.contrast / 100);
}
export function applySat() {
  document.documentElement.style.setProperty('--pagefxs', settings.sat / 100);
}
export function applyProg() {
  $('prog').hidden = settings.prog === 'off';
}
export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const ANIM_FACTOR = { slow: 1.6, normal: 1, fast: .55 };
export const animDur = ms => ms * (ANIM_FACTOR[settings.animspeed] || 1);
// 9-step arrow scroll speed: step 5 is 1x, each step a quarter octave
export const scrollSpeedMul = () => Math.pow(2, (settings.fkeyspeed - 5) / 4);
