// flip.js - book-layout fold page turn

// book layout page turn: classic fold math (same technique StPageFlip et al
// use). the pulled corner travels across the spread; the fold is the
// perpendicular bisector of corner-to-pull, the page is clipped along it,
// and the folded region mirrors across it showing the sheet's back face.

// clip a convex polygon to the half-plane { x : (x-A)·n <= 0 }
import { renderPage } from './decode.js';
import { bookCW, bookDims, bookH, isWide, neededDecodeW, pairOf, pairSide, scale } from './layout.js';
import { progTo } from './hud.js';
import { S, animDur } from './settings.js';
import { V, showGen } from './state.js';
import { stage, viewport } from './util.js';

const clipPoly = (pts, ax, ay, nx, ny) => {
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % pts.length];
    const d1 = (x1 - ax) * nx + (y1 - ay) * ny, d2 = (x2 - ax) * nx + (y2 - ay) * ny;
    if (d1 <= 0) out.push([x1, y1]);
    if ((d1 <= 0) !== (d2 <= 0)) {
      const t = d1 / (d1 - d2);
      out.push([x1 + t * (x2 - x1), y1 + t * (y2 - y1)]);
    }
  }
  return out;
};

const toCss = (pts, ox, oy, hide) => pts.length > 2
  ? `polygon(${pts.map(([x, y]) => `${(x - ox).toFixed(1)}px ${(y - oy).toFixed(1)}px`).join(',')})`
  : hide;

export async function bookFlip(oldIdxs, newIdxs, dir, gen) {
  const rtl = S.dir === 'rtl';
  const sideOf = idxs => idxs.length === 1 && !isWide(idxs[0])
    ? pairSide[pairOf[idxs[0]]] : 'both';
  const sOld = sideOf(oldIdxs), sNew = sideOf(newIdxs);
  // a lone leaf flips across the spine from the cell it rests on, so the
  // sheet never has to be repositioned; full spreads peel by direction
  const peelRight = sOld !== 'both' ? sOld === 'r'
    : sNew !== 'both' ? sNew === 'l' : (dir > 0) !== rtl;
  const visOld = rtl ? [...oldIdxs].reverse() : oldIdxs;
  const visNew = rtl ? [...newIdxs].reverse() : newIdxs;
  const frontI = peelRight ? visOld[visOld.length - 1] : visOld[0];
  const backI = peelRight ? visNew[0] : visNew[visNew.length - 1];
  // a wide solo page is a spread scan: its gutter sits at the image midline,
  // so it plays as two half slices. The turning sheet is one half, the other
  // half stays, and the flap's back is the next spread's facing half.
  const soloOld = visOld.length === 1, soloNew = visNew.length === 1;
  const fHalf = soloOld && isWide(frontI) ? (peelRight ? 'r' : 'l') : null;
  const bHalf = soloNew && isWide(backI) ? (peelRight ? 'l' : 'r') : null;
  const leftParts = peelRight
    ? (soloOld ? (fHalf ? [{ i: frontI, h: 'l' }] : []) : visOld.slice(0, -1).map(i => ({ i })))
    : (soloNew ? (bHalf ? [{ i: backI, h: 'l' }] : []) : visNew.slice(0, -1).map(i => ({ i })));
  const rightParts = peelRight
    ? (soloNew ? (bHalf ? [{ i: backI, h: 'r' }] : []) : visNew.slice(1).map(i => ({ i })))
    : (soloOld ? (fHalf ? [{ i: frontI, h: 'r' }] : []) : visOld.slice(1).map(i => ({ i })));
  const need = i => renderPage(i, neededDecodeW(i));
  // all faces decode independently; awaiting them serially just delays the flip
  const partIds = [...new Set([...leftParts, ...rightParts].map(p => p.i))];
  const [srcF, srcB0, ...partSrcs] = await Promise.all(
    [need(frontI), need(backI), ...partIds.map(need)]);
  const partCvs = new Map(partIds.map((i, k) => [i, partSrcs[k]]));
  // the flap's back face is the incoming page's facing side; the fold
  // reflection shows it mirrored in flight, then the real spread lands it
  let srcB = srcB0;
  if (srcB === srcF) {
    const c = document.createElement('canvas');
    c.width = srcF.width; c.height = srcF.height;
    c.getContext('2d').drawImage(srcF, 0, 0);
    srcB = c;
  }
  if (gen !== showGen) return;

  const fd = bookDims(frontI), bd = bookDims(backI);
  // the sheet must fit both faces: the flap's back shows the incoming page,
  // so a taller or wider landing page would otherwise be clipped to the
  // departing page's size and pop when the real spread replaces the wrap
  const sheetW = Math.max(fHalf ? fd.w / 2 : fd.w, bHalf ? bd.w / 2 : bd.w);
  const sheetH = Math.max(fd.h, bd.h);
  const partW = p => p.h ? bookDims(p.i).w / 2 : bookDims(p.i).w;
  const wsum = a => a.reduce((x, p) => x + partW(p), 0);
  // the wrap's cells are the book's own cells, so the wrap is the same
  // frame the pages already rest in and nothing has to drift or rescale
  const lW = Math.max(bookCW, wsum(leftParts));
  const rW = Math.max(bookCW, wsum(rightParts));
  const H = Math.max(bookH, sheetH,
    ...[...leftParts, ...rightParts].map(p => bookDims(p.i).h));
  const W = lW + rW;
  const wrap = document.createElement('div');
  wrap.className = 'bwrap';
  wrap.style.width = W + 'px'; wrap.style.height = H + 'px';
  // a slice of the same image may appear twice (staying half + turning
  // sheet), so shared cache canvases get a one-time bitmap copy
  const used = new Set([srcF, srcB]);
  const take = cv => {
    if (used.has(cv)) {
      const c = document.createElement('canvas');
      c.width = cv.width; c.height = cv.height;
      c.getContext('2d').drawImage(cv, 0, 0);
      return c;
    }
    used.add(cv);
    return cv;
  };
  const mkHalf = (parts, w, left) => {
    const h = document.createElement('div');
    h.className = 'bhalf';
    h.style.cssText = `width:${w}px;height:${H}px;` +
      `justify-content:${left ? 'flex-end' : 'flex-start'}`;
    for (const p of parts) {
      const d = bookDims(p.i);
      const cv = take(partCvs.get(p.i));
      cv.className = 'page';
      cv.dataset.i = p.i;
      cv.style.width = d.w + 'px'; cv.style.height = d.h + 'px';
      if (p.h) {
        const sl = document.createElement('div');
        sl.style.cssText = `width:${d.w / 2}px;height:${d.h}px;overflow:hidden;flex:none`;
        if (p.h === 'r') cv.style.marginLeft = -d.w / 2 + 'px';
        sl.appendChild(cv);
        h.appendChild(sl);
      } else h.appendChild(cv);
    }
    return h;
  };
  wrap.append(mkHalf(leftParts, lW, true), mkHalf(rightParts, rW, false));

  // pulled corner: bottom edge of the turning sheet, travels to the opposite
  // side's bottom edge (plus overshoot) with a slight lift for a peel look
  const px = peelRight ? lW : lW - sheetW;
  const py = (H - sheetH) / 2;
  const rect = [[px, py], [px + sheetW, py], [px + sheetW, py + sheetH], [px, py + sheetH]];
  const spread = [[0, 0], [W, 0], [W, H], [0, H]];
  const C = peelRight ? [px + sheetW, py + sheetH] : [px, py + sheetH];
  // landing point mirrors the corner across the spine: at completion the fold
  // line IS the spine, the flat remainder reaches zero, and the flap covers
  // the other side exactly, so the cut to the real spread is seamless
  const E = [2 * lW - C[0], py + sheetH];
  const L = Math.hypot(W, H) * 1.3;
  const HIDE = 'polygon(0px 0px,0px 0px,0px 0px)';

  // zero raster per frame: clip-path lives on plain wrappers (clipping the
  // filtered canvases directly forces a repaint), the flap is placed by a
  // reflection matrix(), shadows are gradient strips clipped to their regions
  const mkClip = (cv, half, d) => {
    const el = document.createElement('div');
    el.className = 'bturn';
    el.style.cssText = `left:${px}px;top:${py}px;width:${sheetW}px;height:${sheetH}px`;
    // each face draws at its own book size, centered in the sheet, so the
    // face that defines the sheet fills it edge to edge
    cv.className = 'page';
    cv.style.width = d.w + 'px'; cv.style.height = d.h + 'px';
    const sl = half ? d.w / 2 : d.w;
    cv.style.marginLeft = (half === 'r' ? (sheetW - sl) / 2 - sl
      : (sheetW - sl) / 2) + 'px';
    cv.style.marginTop = (sheetH - d.h) / 2 + 'px';
    el.appendChild(cv);
    return el;
  };
  const fwF = mkClip(srcF, fHalf, fd);
  fwF.style.overflow = 'hidden';
  const fwB = mkClip(srcB, bHalf, bd);
  // the verso is mirrored about the sheet's midline in sheet space, so the
  // fold reflection faces the incoming page the right way while it turns
  // and lands it with no orientation pop
  srcB.style.transformOrigin = `${(bHalf ? (bHalf === 'r' ? .75 : .25) : .5) * 100}% 50%`;
  srcB.style.transform = 'scaleX(-1)';
  fwB.style.clipPath = HIDE;
  // the gutter's sheet-side half rides with the paper: a spine-edge gradient
  // keeps the gutter constant while the sheet peels. A spread scan has its
  // own baked midline, so strips only exist where the spread drew a spine
  const spFrom = oldIdxs.length > 1, spTo = newIdxs.length > 1;
  const mkEdge = () => {
    const eg = document.createElement('i');
    eg.className = 'bshd';
    eg.style.cssText = (peelRight ? 'left:0' : 'right:0;left:auto') +
      ';top:0;bottom:0;width:9px;background:linear-gradient(90deg,' +
      (peelRight ? 'rgba(0,0,0,.35),transparent' : 'transparent,rgba(0,0,0,.35)') + ')';
    return eg;
  };
  if (spFrom && !spTo) fwF.appendChild(mkEdge());
  if (spTo) fwB.appendChild(mkEdge());
  const mkStrip = (w, a) => {
    const s = document.createElement('div');
    s.className = 'bshd';
    s.style.cssText = `width:${w}px;height:${L}px;` +
      `background:linear-gradient(90deg,rgba(0,0,0,${a}),transparent)`;
    return s;
  };
  const cast = document.createElement('div');
  cast.className = 'bturn';
  cast.style.cssText = `left:0;top:0;width:${W}px;height:${H}px`;
  cast.style.clipPath = HIDE;
  const shC = mkStrip(46, .32);
  cast.appendChild(shC);
  const shF = mkStrip(30, .26);
  fwB.appendChild(shF);
  // the gutter lives on the paper: whenever a real spread is involved the
  // wrap carries the same symmetric spine shading the resting .bspine
  // draws, so the gutter looks identical in flight and at rest. It sits
  // under the flap layers so the turning paper covers it mid-flight
  let gutter = null;
  if (spFrom || spTo) {
    gutter = document.createElement('i');
    gutter.className = 'bshd';
    gutter.style.cssText = `left:${lW - 9}px;top:0;bottom:0;width:18px;` +
      'background:linear-gradient(90deg,transparent,rgba(0,0,0,.35),transparent)';
    wrap.appendChild(gutter);
  }
  wrap.append(cast, fwF, fwB);
  stage.replaceChildren(wrap);

  // frame 0 maps the turning sheet's wrap rect onto the old spread's landed
  // rect, the last frame maps the flap's covered rect onto the incoming
  // spread's real landing rect (show() already set V.tx/ty for it). Solos
  // rest on their cell inside a book-wide frame, so the wrap's halves line
  // up with the resting halves and the sheet never jumps sides
  const vw = viewport.clientWidth, vh = viewport.clientHeight;
  const fitW = (w, h) => (S.fit === 'orig' ? 1 : S.fit === 'width' ? vw / w
    : S.fit === 'height' ? vh / h : Math.min(vw / w, vh / h)) * V.zoom;
  // every spread rests in the same book frame, so the frame math just
  // places each piece inside its cell: left cell hugs the spine, right
  // cell starts at it, solos leave the other cell empty
  const pieceMap = idxs => {
    const m = new Map();
    const vis = rtl ? [...idxs].reverse() : idxs;
    for (const i of vis) {
      const d = bookDims(i);
      m.set(i, { w: d.w, h: d.h });
    }
    if (vis.length === 1) {
      const p = m.get(vis[0]);
      p.x = isWide(vis[0]) ? bookCW - p.w / 2
        : sideOf(idxs) === 'r' ? bookCW : bookCW - p.w;
    } else {
      m.get(vis[0]).x = bookCW - m.get(vis[0]).w;
      m.get(vis[1]).x = bookCW;
    }
    return { m, w: 2 * bookCW, h: bookH };
  };
  const r0 = pieceMap(oldIdxs), r1 = pieceMap(newIdxs);
  const f0 = fitW(r0.w, r0.h), sc = scale();
  const p0 = r0.m.get(frontI), p1 = r1.m.get(backI);
  const p0x = p0.x + (fHalf === 'r' ? p0.w / 2 : 0);
  const p1x = p1.x + (bHalf === 'r' ? p1.w / 2 : 0), p1w = bHalf ? p1.w / 2 : p1.w;
  const frX = peelRight ? lW - sheetW : lW;
  const s0 = f0, s1 = p1w * sc / sheetW;
  const tx0 = (vw - r0.w * f0) / 2 + p0x * f0 - px * s0;
  const ty0 = (vh - r0.h * f0) / 2 + (r0.h - p0.h) / 2 * f0 - py * s0;
  const tx1 = V.tx + p1x * sc - frX * s1;
  const ty1 = V.ty + (r1.h - p1.h) / 2 * sc - py * s1;
  stage.style.transform = `translate3d(${tx0}px,${ty0}px,0) scale(${s0})`;

  const t0 = performance.now();
  const DUR = animDur(620);
  progTo(newIdxs, DUR);
  const toCssH = (pts, ox, oy) => toCss(pts, ox, oy, HIDE);
  await new Promise(res => {
    const step = now => {
      if (gen !== showGen || (now - t0) / DUR >= 1) { res(); return; }
      const p = (now - t0) / DUR;
      const e = p < .5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
      // fold shadows peak mid-air and die out flat, or they stack on the
      // real gutter at landing and read as a double-thick spine
      const shOp = Math.sin(Math.PI * e);
      cast.style.opacity = shF.style.opacity = shOp;
      // spread-to-spread keeps the gutter constant; a turn to or from a
      // lone leaf fades it so it never pops against a spine-less landing
      if (gutter) gutter.style.opacity =
        spFrom && spTo ? 1 : spTo ? e : 1 - e;
      const s = s0 + (s1 - s0) * e;
      stage.style.transform = `translate3d(${tx0 + (tx1 - tx0) * e}px,` +
        `${ty0 + (ty1 - ty0) * e}px,0) scale(${s})`;
      const gx = C[0] + (E[0] - C[0]) * e;
      const gy = C[1] + (E[1] - C[1]) * e - Math.sin(Math.PI * e) * fd.h * .18;
      const mx = (C[0] + gx) / 2, my = (C[1] + gy) / 2;
      let nx = gx - C[0], ny = gy - C[1];
      const nl = Math.hypot(nx, ny);
      if (nl < 1) { requestAnimationFrame(step); return; }
      nx /= nl; ny /= nl;
      fwF.style.clipPath = toCssH(clipPoly(rect, mx, my, -nx, -ny), px, py);
      const folded = clipPoly(rect, mx, my, nx, ny);
      fwB.style.clipPath = toCssH(folded, px, py);
      // flap = folded region mirrored across the fold line; translation
      // T = 2n·(n·(M-P0)) places the wrapper's local origin accordingly
      const a = 1 - 2 * nx * nx, b = -2 * nx * ny, d = 1 - 2 * ny * ny;
      const dd = nx * (mx - px) + ny * (my - py);
      fwB.style.transform =
        `matrix(${a.toFixed(4)},${b.toFixed(4)},${b.toFixed(4)},${d.toFixed(4)},` +
        `${(2 * nx * dd).toFixed(1)},${(2 * ny * dd).toFixed(1)})`;
      cast.style.clipPath = toCssH(clipPoly(spread, mx, my, nx, ny), 0, 0);
      const rot = Math.atan2(-ny, -nx) * 180 / Math.PI;
      const shT = ` rotate(${rot.toFixed(1)}deg) translate(0,${(-L / 2).toFixed(0)}px)`;
      shC.style.transform =
        `translate(${mx.toFixed(1)}px,${my.toFixed(1)}px)` + shT;
      shF.style.transform =
        `translate(${(mx - px).toFixed(1)}px,${(my - py).toFixed(1)}px)` + shT;
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}
