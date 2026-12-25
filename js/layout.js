// layout.js - spread pairing, book frame geometry, stage transform

import { rotatedDims } from './decode.js';
import { pages } from './book.js';
import { settings } from './settings.js';
import { viewState } from './state.js';
import { MAX_DECODE_SIDE, stage, viewport } from './util.js';

export let pairs = null, pairOf = [], pairSide = [], bookCellWidth = 0, bookHeight = 0;
export function buildPairs() {
  pairs = [];
  pairOf = new Array(pages.length);
  pairSide = [];
  // the shift adds one more lone page up front, for scans whose spreads are off by one
  const loneCount = (settings.cover === 'yes' ? 1 : 0) + (settings.pairshift === 'on' ? 1 : 0);
  const leadCell = settings.dir === 'ltr' ? 'r' : 'l';   // cell a forward turn peels from
  let turnCell = leadCell;   // cell holding the leaf the next turn flips
  bookCellWidth = 0; bookHeight = 0;
  let pageIdx = 0;
  while (pageIdx < pages.length) {
    const nextIdx = pageIdx + 1;
    const spread = (pageIdx >= loneCount && nextIdx < pages.length && !isWide(pageIdx) && !isWide(nextIdx)) ? [pageIdx, nextIdx] : [pageIdx];
    const pairIdx = pairs.length;
    if (spread.length === 2 || isWide(pageIdx)) {
      pairSide[pairIdx] = 'both';
      turnCell = leadCell;
    } else {
      // the cover is a recto in both reading directions: always right cell
      pairSide[pairIdx] = pairIdx === 0 ? 'r' : (turnCell === 'r' ? 'l' : 'r');
      turnCell = pairSide[pairIdx];
    }
    for (const page of spread) {
      pairOf[page] = pairIdx;
      const dims = rotatedDims(page);
      // the book's cells are sized once for the whole volume so the frame
      // never changes between spreads and turns only move the leaf
      bookCellWidth = Math.max(bookCellWidth, isWide(page) ? dims.w / 2 : dims.w);
      bookHeight = Math.max(bookHeight, dims.h);
    }
    pairs.push(spread);
    pageIdx += spread.length;
  }
}

export const spreadMode = () => settings.layout === 'double';
export function spreadIndices(idx) {
  if (!spreadMode() || !pairs) return [idx];
  return pairs[pairOf[idx]] || [idx];
}

export const isWide = idx => { const dims = rotatedDims(idx); return dims.w > dims.h; };

// pages keep their own aspect by default; optional uniform mode stretches
// near-matches so the volume is one fixed object and turns never resize
export const bookDims = idx => {
  const dims = rotatedDims(idx);
  const cellWidth = isWide(idx) ? 2 * bookCellWidth : bookCellWidth;
  const fitScale = Math.min(cellWidth / dims.w, bookHeight / dims.h);
  const fitWidth = dims.w * fitScale, fitHeight = dims.h * fitScale;
  if (settings.stretch === 'on' && Math.abs(fitWidth / fitHeight - cellWidth / bookHeight) / (cellWidth / bookHeight) < 0.08)
    return { w: cellWidth, h: bookHeight };
  return { w: fitWidth, h: fitHeight };
};

// a lone leaf rests on its book cell with the facing cell left empty, like
// a cover or an inside-out leaf, so the frame is always a full spread wide
export function soloSide(indices) {
  if (settings.layout !== 'double' || !pairs || indices.length !== 1) return null;
  const dims = rotatedDims(indices[0]);
  if (dims.w > dims.h) return null;   // spread scans span both cells
  const side = pairSide[pairOf[indices[0]]];
  return side === 'l' || side === 'r' ? side : null;
}

export function spreadDims() {
  const indices = spreadIndices(viewState.idx);
  // in double layout the frame is the volume's fixed size for every spread
  if (spreadMode() && pairs) return { w: 2 * bookCellWidth, h: bookHeight };
  let width = 0, height = 0;
  for (const idx of indices) {
    const dims = rotatedDims(idx);
    width += dims.w; height = Math.max(height, dims.h);
  }
  return { w: width, h: height };
}

function fits() {
  const { w: spreadWidth, h: spreadHeight } = spreadDims();
  const viewWidth = viewport.clientWidth, viewHeight = viewport.clientHeight;
  if (settings.fit === 'orig') return 1;
  if (settings.fit === 'width') return viewWidth / spreadWidth;
  if (settings.fit === 'height') return viewHeight / spreadHeight;
  return Math.min(viewWidth / spreadWidth, viewHeight / spreadHeight);
}

export function scale() { return fits() * viewState.zoom; }

export function neededDecodeWidth(idx = viewState.idx) {
  const dims = rotatedDims(idx);
  return Math.min(dims.w * scale() * devicePixelRatio * 1.25, MAX_DECODE_SIDE);
}

function clampPan() {
  const { w: spreadWidth, h: spreadHeight } = spreadDims();
  const stageScale = scale();
  const viewWidth = viewport.clientWidth, viewHeight = viewport.clientHeight;
  const drawWidth = spreadWidth * stageScale, drawHeight = spreadHeight * stageScale;
  viewState.tx = drawWidth <= viewWidth ? (viewWidth - drawWidth) / 2 : Math.min(0, Math.max(viewWidth - drawWidth, viewState.tx));
  viewState.ty = drawHeight <= viewHeight ? (viewHeight - drawHeight) / 2 : Math.min(0, Math.max(viewHeight - drawHeight, viewState.ty));
}

export function applyTransform() {
  clampPan();
  stage.style.transform = `translate3d(${viewState.tx}px,${viewState.ty}px,0) scale(${scale()})`;
}

export function resetPairs() {
  pairs = null; pairOf = []; pairSide = [];
  bookCellWidth = 0; bookHeight = 0;
}
