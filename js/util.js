// util.js - dom refs, storage, sorting, toast

export const $ = id => document.getElementById(id);
export const stage = $('stage'), flow = $('flow'), flowcol = $('flowcol'), viewport = $('viewport');
export const slider = $('slider'), pglabel = $('pglabel'), titleEl = $('title'), btnBmk = $('btnBmk');

export const ls = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { } },
};

export function toast(msg, ms = 4000) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('on');
  clearTimeout(t._h);
  t._h = setTimeout(() => t.classList.remove('on'), ms);
}

export function natcmp(a, b) {
  const x = a.split(/(\d+)/), y = b.split(/(\d+)/);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const p = x[i], q = y[i];
    if (p === q) continue;
    const pn = +p, qn = +q;
    if (!Number.isNaN(pn) && !Number.isNaN(qn) && p !== '' && q !== '') return pn - qn;
    return p.toLowerCase() < q.toLowerCase() ? -1 : 1;
  }
  return x.length - y.length;
}
export function extOf(name) {
  const i = name.lastIndexOf('.');
  return i < 0 ? '' : name.slice(i).toLowerCase();
}
export const MAX_DECODE_SIDE = 8192;     // bitmap cap, keeps canvas memory sane
export const X_ICON = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12"/></svg>';
