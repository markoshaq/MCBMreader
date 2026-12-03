// layout.js - spread pairing, book frame geometry, stage transform

import { rotatedDims } from './decode.js';
import { pages } from './book.js';
import { S } from './settings.js';
import { V } from './state.js';
import { MAX_DECODE_SIDE, stage, viewport } from './util.js';

export let pairs = null, pairOf = [], pairSide = [], bookCW = 0, bookH = 0;
export function buildPairs() {
  pairs = [];
  pairOf = new Array(pages.length);
  pairSide = [];
  // the shift adds one more lone page up front, for scans whose spreads are off by one
  const alone = (S.cover === 'yes' ? 1 : 0) + (S.pairshift === 'on' ? 1 : 0);
  const lead = S.dir === 'ltr' ? 'r' : 'l';   // cell a forward turn peels from
  let sheet = lead;   // cell holding the leaf the next turn flips
  bookCW = 0; bookH = 0;
  let i = 0;
  while (i < pages.length) {
    const j = i + 1;
    const group = (i >= alone && j < pages.length && !isWide(i) && !isWide(j)) ? [i, j] : [i];
    const k = pairs.length;
    if (group.length === 2 || isWide(i)) {
      pairSide[k] = 'both';
      sheet = lead;
    } else {
      // the cover is a recto in both reading directions: always right cell
      pairSide[k] = k === 0 ? 'r' : (sheet === 'r' ? 'l' : 'r');
      sheet = pairSide[k];
    }
    for (const m of group) {
      pairOf[m] = k;
      const d = rotatedDims(m);
      // the book's cells are sized once for the whole volume so the frame
      // never changes between spreads and turns only move the leaf
      bookCW = Math.max(bookCW, isWide(m) ? d.w / 2 : d.w);
      bookH = Math.max(bookH, d.h);
    }
    pairs.push(group);
    i += group.length;
  }
}

export const spreadMode = () => S.layout === 'double';
export function spreadIdxs(idx) {
  if (!spreadMode() || !pairs) return [idx];
  return pairs[pairOf[idx]] || [idx];
}

export const isWide = i => { const d = rotatedDims(i); return d.w > d.h; };

// every leaf fills its cell: pages close to the cell aspect stretch the last
// few percent to fit exactly, so the volume is one uniform object and turns
// never resize; only real aspect mismatches keep their letterbox
export const bookDims = i => {
  const d = rotatedDims(i);
  const cw = isWide(i) ? 2 * bookCW : bookCW;
  const s = Math.min(cw / d.w, bookH / d.h);
  const w = d.w * s, h = d.h * s;
  if (Math.abs(w / h - cw / bookH) / (cw / bookH) < 0.08) return { w: cw, h: bookH };
  return { w, h };
};

// a lone leaf rests on its book cell with the facing cell left empty, like
// a cover or an inside-out leaf, so the frame is always a full spread wide
export function soloSide(idxs) {
  if (S.layout !== 'double' || !pairs || idxs.length !== 1) return null;
  const d = rotatedDims(idxs[0]);
  if (d.w > d.h) return null;   // spread scans span both cells
  const s = pairSide[pairOf[idxs[0]]];
  return s === 'l' || s === 'r' ? s : null;
}

export function spreadDims() {
  const idxs = spreadIdxs(V.idx);
  // in double layout the frame is the volume's fixed size for every spread
  if (spreadMode() && pairs) return { w: 2 * bookCW, h: bookH };
  let w = 0, h = 0;
  for (const i of idxs) {
    const d = rotatedDims(i);
    w += d.w; h = Math.max(h, d.h);
  }
  return { w, h };
}

function fits() {
  const { w, h } = spreadDims();
  const vw = viewport.clientWidth, vh = viewport.clientHeight;
  if (S.fit === 'orig') return 1;
  if (S.fit === 'width') return vw / w;
  if (S.fit === 'height') return vh / h;
  return Math.min(vw / w, vh / h);
}

export function scale() { return fits() * V.zoom; }

export function neededDecodeW(i = V.idx) {
  const d = rotatedDims(i);
  return Math.min(d.w * scale() * devicePixelRatio * 1.25, MAX_DECODE_SIDE);
}

function clampPan() {
  const { w, h } = spreadDims();
  const s = scale();
  const vw = viewport.clientWidth, vh = viewport.clientHeight;
  const cw = w * s, ch = h * s;
  V.tx = cw <= vw ? (vw - cw) / 2 : Math.min(0, Math.max(vw - cw, V.tx));
  V.ty = ch <= vh ? (vh - ch) / 2 : Math.min(0, Math.max(vh - ch, V.ty));
}

export function applyTransform() {
  clampPan();
  stage.style.transform = `translate3d(${V.tx}px,${V.ty}px,0) scale(${scale()})`;
}

export function resetPairs() {
  pairs = null; pairOf = []; pairSide = [];
  bookCW = 0; bookH = 0;
}
