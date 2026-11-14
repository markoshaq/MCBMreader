// settings.js - persisted reader settings, css effects, anim timing

// ---------- settings ----------

import { $, ls } from './util.js';

// a truncated or hand-edited cfg must not keep the app from booting
let savedCfg = {};
try { savedCfg = JSON.parse(ls.get('mreader.cfg', '{}')) || {}; } catch { }
export const S = Object.assign({
  fit: 'contain', layout: 'single', dir: 'rtl', wheel: 'zoom',
  bg: 'black', cover: 'yes', anim: 'on', animspeed: 'normal', keepzoom: 'reset',
  dim: 100, contrast: 100, floww: 96, flowgap: 'gap', slideshow: '0', preset: '',
  prog: 'on',
}, savedCfg);
normalizeSettings();

// localStorage can be hand-edited or come from an older build; anything
// outside the known values falls back to its default
export function normalizeSettings() {
  for (const [k, vs, d] of [
    ['fit', ['contain', 'width', 'height', 'orig'], 'contain'],
    ['layout', ['single', 'double', 'flow'], 'single'],
    ['dir', ['ltr', 'rtl'], 'rtl'],
    ['wheel', ['zoom', 'page'], 'zoom'],
    ['bg', ['black', 'dark', 'white'], 'black'],
    ['cover', ['yes', 'no'], 'yes'],
    ['anim', ['on', 'off'], 'on'],
    ['animspeed', ['slow', 'normal', 'fast'], 'normal'],
    ['keepzoom', ['reset', 'keep'], 'reset'],
    ['flowgap', ['gap', 'gapless'], 'gap'],
    ['prog', ['on', 'off'], 'on'],
  ]) if (!vs.includes(S[k])) S[k] = d;
  for (const [k, d, lo, hi] of [['dim', 100, 40, 100],
    ['contrast', 100, 50, 150], ['floww', 96, 50, 100]])
    S[k] = Math.min(hi, Math.max(lo, +S[k] || d));
}

export function saveSettings() { ls.set('mreader.cfg', JSON.stringify(S)); }

export function applyBg() {
  document.body.classList.toggle('bg-white', S.bg === 'white');
  const bg = S.bg === 'white' ? '#fff' : S.bg === 'dark' ? '#161616' : '#000';
  document.body.style.setProperty('--bg', bg);
  document.querySelector('meta[name=theme-color]').content = bg;
}

export function applyDim() {
  document.documentElement.style.setProperty('--pagefx', S.dim / 100);
}
export function applyContrast() {
  document.documentElement.style.setProperty('--pagefxc', S.contrast / 100);
}
export function applyProg() {
  $('prog').hidden = S.prog === 'off';
}
export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const ANIM_F = { slow: 1.6, normal: 1, fast: .55 };
export const animDur = ms => ms * (ANIM_F[S.animspeed] || 1);
