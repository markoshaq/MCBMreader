// settings.js - persisted reader settings, css effects, anim timing

// ---------- settings ----------

import { $, ls } from './util.js';

// a truncated or hand-edited cfg must not keep the app from booting
let savedCfg = {};
try { savedCfg = JSON.parse(ls.get('mreader.cfg', '{}')) || {}; } catch { }
const DEFAULTS = {
  fit: 'contain', layout: 'single', dir: 'ltr', wheel: 'page',
  bg: 'black', cover: 'yes', anim: 'on', animspeed: 'normal', keepzoom: 'reset',
  dim: 100, contrast: 100, floww: 96, flowgap: 'gap', flowsb: 'on', slideshow: '0', preset: '',
  prog: 'on', sat: 100, tapzone: 'normal', pairshift: 'off', crop: 'off',
  webtoon: 'off', fkeyspeed: 5, stretch: 'off',
};
export const LAYOUTS = ['single', 'double', 'flow'], FITS = ['contain', 'width', 'height', 'orig'];
export function copySettings(dst, src) {
  if (!src || typeof src !== 'object') return;
  for (const [k, v] of Object.entries(src))
    if (Object.hasOwn(DEFAULTS, k)) dst[k] = v;
}
export const S = { ...DEFAULTS };
copySettings(S, savedCfg);
normalizeSettings();

// localStorage can be hand-edited or come from an older build; anything
// outside the known values falls back to its default
export function normalizeSettings() {
  for (const [k, vs, d] of [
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
  ]) if (!vs.includes(S[k])) S[k] = d;
  for (const [k, d, lo, hi] of [['dim', 100, 40, 100],
    ['contrast', 100, 50, 150], ['floww', 96, 50, 100], ['sat', 100, 0, 150],
    ['fkeyspeed', 5, 1, 9]])
    S[k] = Math.min(hi, Math.max(lo, Number.isFinite(+S[k]) && S[k] !== '' && S[k] != null ? +S[k] : d));
  // slideshow feeds setInterval directly; a hand-edited negative would strobe
  S.slideshow = String(Math.min(3600, Math.max(0, +S.slideshow || 0)));
}

export function saveSettings() { ls.set('mreader.cfg', JSON.stringify(S)); }

export function applyBg() {
  document.body.classList.toggle('bg-white', S.bg === 'white');
  const bg = S.bg === 'white' ? '#fff' : S.bg === 'dark' ? '#161616' : '#000';
  document.body.style.setProperty('--bg', bg);
}

export function applyDim() {
  document.documentElement.style.setProperty('--pagefx', S.dim / 100);
}
export function applyContrast() {
  document.documentElement.style.setProperty('--pagefxc', S.contrast / 100);
}
export function applySat() {
  document.documentElement.style.setProperty('--pagefxs', S.sat / 100);
}
export function applyProg() {
  $('prog').hidden = S.prog === 'off';
}
export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const ANIM_F = { slow: 1.6, normal: 1, fast: .55 };
export const animDur = ms => ms * (ANIM_F[S.animspeed] || 1);
// 9-step arrow scroll speed: step 5 is 1x, each step a quarter octave
export const fkeyMul = () => Math.pow(2, (S.fkeyspeed - 5) / 4);
