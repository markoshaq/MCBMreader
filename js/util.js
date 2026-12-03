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

// keep Tab cycling inside a modal instead of escaping to the page behind it
export function trapTab(container) {
  container.addEventListener('keydown', e => {
    if (e.key !== 'Tab') return;
    const els = [...container.querySelectorAll(
      'button, [href], input, select, textarea, [tabindex]')]
      .filter(el => !el.disabled && el.tabIndex >= 0 && el.getClientRects().length);
    if (!els.length) return;
    const first = els[0], last = els[els.length - 1], cur = document.activeElement;
    if (e.shiftKey ? cur === first : cur === last) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    }
  });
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

const STOPWORDS = new Set('a an and as at but by de di do for from in no of on or the to vs with'.split(' '));
// turn a filename into a shelf title: "solo_leveling.ch.110.[Asura].cbz"
// becomes "Solo Leveling #110"; c/ch numbers become issues, v/vol volumes
export function niceTitle(name) {
  let s = (name || '').replace(/\.[^.]+$/, '');
  s = s.replace(/\s*[\[(][^\])]*[\])]/g, ' ');
  s = s.replace(/[_.-]+/g, ' ');
  s = s.replace(/\b(?:c|ch|chapter)[\s#-]*0*(\d+(?:\.\d+)?)/gi, ' #$1');
  s = s.replace(/\b(?:v|vol|volume)\s*0*(\d+)\b/gi, ' Vol. $1');
  s = s.replace(/#0*(\d+)/g, '#$1');
  s = s.replace(/\s{2,}/g, ' ').trim();
  if (!s) return name || '';
  const w = s.split(' ');
  return w.map((x, i) =>
    STOPWORDS.has(x.toLowerCase()) && i > 0 && i < w.length - 1
      ? x.toLowerCase()
      : x.replace(/^([a-z])/, (m, c) => c.toUpperCase())
  ).join(' ').replace(/([A-Za-z]) (S|T)\b/g, (m, a, b) => `${a}'${b.toLowerCase()}`);
}
// display title minus issue/volume markers: "One Piece - Vol. 104 #1050"
// becomes "One Piece", used to group the shelf by series. cuts at the
// first marker anywhere, since subtitles after the marker are per-issue
export function seriesName(name) {
  let t = niceTitle(name);
  t = t.replace(/^\d{1,3}[\s.-]+/, '');
  let m = t.match(/\s(?:Vol\.?\s*\d+|Tome\s*\d+|Part\s*\d+|Ch(?:apter|ap)?\.?\s*\d+|Issue\s*\d+|Ep(?:isode)?\.?\s*\d+|Book\s*\d+|#\d+)\b/i);
  if (!m) m = t.match(/\s+\d+\s*$/) || t.match(/(?<=[a-zA-Z])\d+\s*$/);
  if (m) t = t.slice(0, m.index);
  t = t.replace(/[\s:,.-]+$/, '').trim();
  return t || niceTitle(name);
}

// stable hue per title so placeholder spines get a consistent color
export function nameHue(name) {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return h % 360;
}

export const MAX_DECODE_SIDE = 8192;     // bitmap cap, keeps canvas memory sane
export const X_ICON = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12"/></svg>';
export const EYE_ICON = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';
export const EYE_OFF_ICON = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><path d="m1 1 22 22"/></svg>';
export const LIST_ICON = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"/></svg>';
