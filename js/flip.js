// flip.js - book-layout fold page turn

// book layout page turn: classic fold math (same technique StPageFlip et al
// use). the pulled corner travels across the spread; the fold is the
// perpendicular bisector of corner-to-pull, the page is clipped along it,
// and the folded region mirrors across it showing the sheet's back face.

// clip a convex polygon to the half-plane { x : (x-P)·n <= 0 }
import { renderPage } from './decode.js';
import { bookCellWidth, bookDims, bookHeight, isWide, neededDecodeWidth, pairOf, pairSide, scale } from './layout.js';
import { progTo } from './hud.js';
import { settings, animDur } from './settings.js';
import { viewState, showGeneration } from './state.js';
import { stage } from './util.js';

const clipPoly = (poly, pointX, pointY, normalX, normalY) => {
  const out = [];
  for (let idx = 0; idx < poly.length; idx++) {
    const [x1, y1] = poly[idx], [x2, y2] = poly[(idx + 1) % poly.length];
    const dist1 = (x1 - pointX) * normalX + (y1 - pointY) * normalY, dist2 = (x2 - pointX) * normalX + (y2 - pointY) * normalY;
    if (dist1 <= 0) out.push([x1, y1]);
    if ((dist1 <= 0) !== (dist2 <= 0)) {
      const ratio = dist1 / (dist1 - dist2);
      out.push([x1 + ratio * (x2 - x1), y1 + ratio * (y2 - y1)]);
    }
  }
  return out;
};

const toCss = (poly, offsetX, offsetY, fallback) => poly.length > 2
  ? `polygon(${poly.map(([x, y]) => `${(x - offsetX).toFixed(1)}px ${(y - offsetY).toFixed(1)}px`).join(',')})`
  : fallback;

// fromTransform is the stage transform the old spread rested at; the turn eases from
// there to the new spread's resting transform, so zoom never jumps
export async function bookFlip(oldIndices, newIndices, delta, generation, fromTransform) {
  const rtl = settings.dir === 'rtl';
  const sideOf = indices => indices.length === 1 && !isWide(indices[0])
    ? pairSide[pairOf[indices[0]]] : 'both';
  const oldSide = sideOf(oldIndices), newSide = sideOf(newIndices);
  // a lone leaf flips across the spine from the cell it rests on, so the
  // sheet never has to be repositioned; full spreads peel by direction
  const peelRight = oldSide !== 'both' ? oldSide === 'r'
    : newSide !== 'both' ? newSide === 'l' : (delta > 0) !== rtl;
  const oldOrder = rtl ? [...oldIndices].reverse() : oldIndices;
  const newOrder = rtl ? [...newIndices].reverse() : newIndices;
  const frontIndex = peelRight ? oldOrder[oldOrder.length - 1] : oldOrder[0];
  const backIndex = peelRight ? newOrder[0] : newOrder[newOrder.length - 1];
  // a wide solo page is a spread scan: its gutter sits at the image midline,
  // so it plays as two half slices. The turning sheet is one half, the other
  // half stays, and the flap's back is the next spread's facing half.
  const oldSolo = oldOrder.length === 1, newSolo = newOrder.length === 1;
  const frontHalf = oldSolo && isWide(frontIndex) ? (peelRight ? 'r' : 'l') : null;
  const backHalf = newSolo && isWide(backIndex) ? (peelRight ? 'l' : 'r') : null;
  const leftParts = peelRight
    ? (oldSolo ? (frontHalf ? [{ idx: frontIndex, half: 'l' }] : []) : oldOrder.slice(0, -1).map(idx => ({ idx })))
    : (newSolo ? (backHalf ? [{ idx: backIndex, half: 'l' }] : []) : newOrder.slice(0, -1).map(idx => ({ idx })));
  const rightParts = peelRight
    ? (newSolo ? (backHalf ? [{ idx: backIndex, half: 'r' }] : []) : newOrder.slice(1).map(idx => ({ idx })))
    : (oldSolo ? (frontHalf ? [{ idx: frontIndex, half: 'r' }] : []) : oldOrder.slice(1).map(idx => ({ idx })));
  const canvasFor = idx => renderPage(idx, neededDecodeWidth(idx));
  // all faces decode independently; awaiting them serially just delays the flip
  const partIndices = [...new Set([...leftParts, ...rightParts].map(part => part.idx))];
  const [frontCanvas, backCanvasSrc, ...partCanvasList] = await Promise.all(
    [canvasFor(frontIndex), canvasFor(backIndex), ...partIndices.map(canvasFor)]);
  const partCanvasMap = new Map(partIndices.map((idx, position) => [idx, partCanvasList[position]]));
  // the flap's back face is the incoming page's facing side; the fold
  // reflection shows it mirrored in flight, then the real spread lands it
  let backCanvas = backCanvasSrc;
  if (backCanvas === frontCanvas) {
    const copy = document.createElement('canvas');
    copy.width = frontCanvas.width; copy.height = frontCanvas.height;
    copy.getContext('2d').drawImage(frontCanvas, 0, 0);
    backCanvas = copy;
  }
  if (generation !== showGeneration) return;

  const frontDims = bookDims(frontIndex), backDims = bookDims(backIndex);
  // the sheet must fit both faces: the flap's back shows the incoming page,
  // so a taller or wider landing page would otherwise be clipped to the
  // departing page's size and pop when the real spread replaces the wrap
  const sheetWidth = Math.max(frontHalf ? frontDims.w / 2 : frontDims.w, backHalf ? backDims.w / 2 : backDims.w);
  const sheetHeight = Math.max(frontDims.h, backDims.h);
  const partWidth = part => part.half ? bookDims(part.idx).w / 2 : bookDims(part.idx).w;
  const totalWidth = parts => parts.reduce((total, part) => total + partWidth(part), 0);
  // the wrap's cells are the book's own cells, so the wrap is the same
  // frame the pages already rest in and nothing has to drift or rescale
  const leftWidth = Math.max(bookCellWidth, totalWidth(leftParts));
  const rightWidth = Math.max(bookCellWidth, totalWidth(rightParts));
  const wrapHeight = Math.max(bookHeight, sheetHeight,
    ...[...leftParts, ...rightParts].map(part => bookDims(part.idx).h));
  const wrapWidth = leftWidth + rightWidth;
  const wrap = document.createElement('div');
  wrap.className = 'bwrap';
  wrap.style.width = wrapWidth + 'px'; wrap.style.height = wrapHeight + 'px';
  // a slice of the same image may appear twice (staying half + turning
  // sheet), so shared cache canvases get a one-time bitmap copy
  const usedCanvases = new Set([frontCanvas, backCanvas]);
  const takeCanvas = canvas => {
    if (usedCanvases.has(canvas)) {
      const copy = document.createElement('canvas');
      copy.width = canvas.width; copy.height = canvas.height;
      copy.getContext('2d').drawImage(canvas, 0, 0);
      return copy;
    }
    usedCanvases.add(canvas);
    return canvas;
  };
  const makeSide = (parts, width, isLeft) => {
    const side = document.createElement('div');
    side.className = 'bhalf';
    side.style.cssText = `width:${width}px;height:${wrapHeight}px;` +
      `justify-content:${isLeft ? 'flex-end' : 'flex-start'}`;
    for (const part of parts) {
      const partDims = bookDims(part.idx);
      const canvas = takeCanvas(partCanvasMap.get(part.idx));
      canvas.className = 'page';
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', `Page ${part.idx + 1}`);
      canvas.dataset.i = part.idx;
      canvas.style.width = partDims.w + 'px'; canvas.style.height = partDims.h + 'px';
      if (part.half) {
        const sliceEl = document.createElement('div');
        sliceEl.style.cssText = `width:${partDims.w / 2}px;height:${partDims.h}px;overflow:hidden;flex:none`;
        if (part.half === 'r') canvas.style.marginLeft = -partDims.w / 2 + 'px';
        sliceEl.appendChild(canvas);
        side.appendChild(sliceEl);
      } else side.appendChild(canvas);
    }
    return side;
  };
  // the resting spread casts one shadow under both pages; the static halves
  // share a single layer so it stays up for the whole turn
  const pageLayer = document.createElement('div');
  pageLayer.className = 'bpages';
  pageLayer.append(makeSide(leftParts, leftWidth, true), makeSide(rightParts, rightWidth, false));
  wrap.appendChild(pageLayer);

  // pulled corner: bottom edge of the turning sheet, travels to the opposite
  // side's bottom edge (plus overshoot) with a slight lift for a peel look
  const cornerX = peelRight ? leftWidth : leftWidth - sheetWidth;
  const cornerY = (wrapHeight - sheetHeight) / 2;
  const sheetRect = [[cornerX, cornerY], [cornerX + sheetWidth, cornerY],
    [cornerX + sheetWidth, cornerY + sheetHeight], [cornerX, cornerY + sheetHeight]];
  const wrapRect = [[0, 0], [wrapWidth, 0], [wrapWidth, wrapHeight], [0, wrapHeight]];
  const corner = peelRight ? [cornerX + sheetWidth, cornerY + sheetHeight] : [cornerX, cornerY + sheetHeight];
  // landing point mirrors the corner across the spine: at completion the fold
  // line IS the spine, the flat remainder reaches zero, and the flap covers
  // the other side exactly, so the cut to the real spread is invisible
  const landing = [2 * leftWidth - corner[0], cornerY + sheetHeight];
  const stripLen = Math.hypot(wrapWidth, wrapHeight) * 1.3;
  const HIDE = 'polygon(0px 0px,0px 0px,0px 0px)';

  // zero raster per frame: clip-path lives on plain wrappers (clipping the
  // filtered canvases directly forces a repaint), the flap is placed by a
  // reflection matrix(), shadows are gradient strips clipped to their regions
  const makeFace = (canvas, half, faceDims) => {
    const element = document.createElement('div');
    element.className = 'bturn';
    element.style.cssText = `left:${cornerX}px;top:${cornerY}px;width:${sheetWidth}px;height:${sheetHeight}px`;
    // faces hug the spine edge of the sheet exactly like resting pages hug
    // the spine, so the first and last frames match the spreads at rest.
    // The verso's mirror image across the spine lands on its own cell
    canvas.className = 'page';
    canvas.style.width = faceDims.w + 'px'; canvas.style.height = faceDims.h + 'px';
    const sliceWidth = half ? faceDims.w / 2 : faceDims.w;
    canvas.style.marginLeft = ((peelRight ? 0 : sheetWidth - sliceWidth) - (half === 'r' ? sliceWidth : 0)) + 'px';
    canvas.style.marginTop = (sheetHeight - faceDims.h) / 2 + 'px';
    element.appendChild(canvas);
    return element;
  };
  const frontFace = makeFace(frontCanvas, frontHalf, frontDims);
  frontFace.style.overflow = 'hidden';
  const backFace = makeFace(backCanvas, backHalf, backDims);
  // the verso is mirrored about the sheet's midline in sheet space, so the
  // fold reflection faces the incoming page the right way while it turns
  // and lands it with no orientation pop
  backCanvas.style.transformOrigin = `${(backHalf ? (backHalf === 'r' ? .75 : .25) : .5) * 100}% 50%`;
  backCanvas.style.transform = 'scaleX(-1)';
  backFace.style.clipPath = HIDE;
  // the gutter's sheet-side half rides with the paper: a spine-edge gradient
  // keeps the gutter constant while the sheet peels. A spread scan has its
  // own baked midline, so strips only exist where the spread drew a spine
  const fromSpread = oldIndices.length > 1, toSpread = newIndices.length > 1;
  const makeGutterEdge = () => {
    const edge = document.createElement('i');
    edge.className = 'bshd';
    edge.style.cssText = (peelRight ? 'left:0' : 'right:0;left:auto') +
      ';top:0;bottom:0;width:9px;background:linear-gradient(90deg,' +
      (peelRight ? 'rgba(0,0,0,.35),transparent' : 'transparent,rgba(0,0,0,.35)') + ')';
    return edge;
  };
  // both faces carry the sheet-side half of the gutter, or it vanishes the
  // moment the sheet covers the wrap's own gutter strip
  if (fromSpread) frontFace.appendChild(makeGutterEdge());
  if (toSpread) backFace.appendChild(makeGutterEdge());
  const makeShadowStrip = (width, alpha) => {
    const strip = document.createElement('div');
    strip.className = 'bshd';
    strip.style.cssText = `width:${width}px;height:${stripLen}px;` +
      `background:linear-gradient(90deg,rgba(0,0,0,${alpha}),transparent)`;
    return strip;
  };
  const castShadow = document.createElement('div');
  castShadow.className = 'bturn';
  castShadow.style.cssText = `left:0;top:0;width:${wrapWidth}px;height:${wrapHeight}px`;
  castShadow.style.clipPath = HIDE;
  const castStrip = makeShadowStrip(46, .32);
  castShadow.appendChild(castStrip);
  const flapStrip = makeShadowStrip(30, .26);
  backFace.appendChild(flapStrip);
  // the gutter lives on the paper: whenever a real spread is involved the
  // wrap carries the same symmetric spine shading the resting .bspine
  // draws, so the gutter looks identical in flight and at rest. It sits
  // under the flap layers so the turning paper covers it mid-flight
  let gutter = null;
  if (fromSpread || toSpread) {
    gutter = document.createElement('i');
    gutter.className = 'bshd';
    gutter.style.cssText = `left:${leftWidth - 9}px;top:0;bottom:0;width:18px;` +
      'background:linear-gradient(90deg,transparent,rgba(0,0,0,.35),transparent)';
    wrap.appendChild(gutter);
  }
  wrap.append(castShadow, frontFace, backFace);
  stage.replaceChildren(wrap);

  // the wrap is the book frame itself, so the stage just eases from the old
  // resting transform to the new one (show() already set viewState for it)
  const restScale = scale();
  const startScale = fromTransform ? fromTransform.scale : restScale, endScale = restScale;
  const startX = fromTransform ? fromTransform.x : viewState.tx, startY = fromTransform ? fromTransform.y : viewState.ty;
  const endX = viewState.tx, endY = viewState.ty;
  stage.style.transform = `translate3d(${startX}px,${startY}px,0) scale(${startScale})`;

  const startTime = performance.now();
  const duration = animDur(620);
  progTo(newIndices, duration);
  const toCssOrHide = (poly, offsetX, offsetY) => toCss(poly, offsetX, offsetY, HIDE);
  await new Promise(resolve => {
    const step = now => {
      if (generation !== showGeneration || (now - startTime) / duration >= 1) { resolve(); return; }
      const linear = (now - startTime) / duration;
      const eased = linear < .5 ? 4 * linear * linear * linear : 1 - Math.pow(-2 * linear + 2, 3) / 2;
      // fold shadows peak mid-air and die out flat, or they stack on the
      // real gutter at landing and read as a double-thick spine
      const shadowOp = Math.sin(Math.PI * eased);
      castShadow.style.opacity = flapStrip.style.opacity = shadowOp;
      // spread-to-spread keeps the gutter constant; a turn to or from a
      // lone leaf fades it so it never pops against a spine-less landing
      if (gutter) gutter.style.opacity =
        fromSpread && toSpread ? 1 : toSpread ? eased : 1 - eased;
      const curScale = startScale + (endScale - startScale) * eased;
      stage.style.transform = `translate3d(${startX + (endX - startX) * eased}px,` +
        `${startY + (endY - startY) * eased}px,0) scale(${curScale})`;
      const goalX = corner[0] + (landing[0] - corner[0]) * eased;
      const goalY = corner[1] + (landing[1] - corner[1]) * eased - Math.sin(Math.PI * eased) * frontDims.h * .18;
      const foldX = (corner[0] + goalX) / 2, foldY = (corner[1] + goalY) / 2;
      let normalX = goalX - corner[0], normalY = goalY - corner[1];
      const normalLen = Math.hypot(normalX, normalY);
      if (normalLen < 1) { requestAnimationFrame(step); return; }
      normalX /= normalLen; normalY /= normalLen;
      frontFace.style.clipPath = toCssOrHide(clipPoly(sheetRect, foldX, foldY, -normalX, -normalY), cornerX, cornerY);
      const folded = clipPoly(sheetRect, foldX, foldY, normalX, normalY);
      backFace.style.clipPath = toCssOrHide(folded, cornerX, cornerY);
      // flap = folded region mirrored across the fold line; translation
      // T = 2n·(n·(M-P0)) places the wrapper's local origin accordingly
      const reflectXX = 1 - 2 * normalX * normalX, reflectXY = -2 * normalX * normalY, reflectYY = 1 - 2 * normalY * normalY;
      const dotProduct = normalX * (foldX - cornerX) + normalY * (foldY - cornerY);
      backFace.style.transform =
        `matrix(${reflectXX.toFixed(4)},${reflectXY.toFixed(4)},${reflectXY.toFixed(4)},${reflectYY.toFixed(4)},` +
        `${(2 * normalX * dotProduct).toFixed(1)},${(2 * normalY * dotProduct).toFixed(1)})`;
      castShadow.style.clipPath = toCssOrHide(clipPoly(wrapRect, foldX, foldY, normalX, normalY), 0, 0);
      const stripRot = Math.atan2(-normalY, -normalX) * 180 / Math.PI;
      const shadowTransform = ` rotate(${stripRot.toFixed(1)}deg) translate(0,${(-stripLen / 2).toFixed(0)}px)`;
      castStrip.style.transform =
        `translate(${foldX.toFixed(1)}px,${foldY.toFixed(1)}px)` + shadowTransform;
      flapStrip.style.transform =
        `translate(${(foldX - cornerX).toFixed(1)}px,${(foldY - cornerY).toFixed(1)}px)` + shadowTransform;
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}
