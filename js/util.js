// util.js - dom refs, storage, sorting, toast

export const $ = id => document.getElementById(id);
export const stage = $('stage'), flow = $('flow'), flowcol = $('flowcol'), viewport = $('viewport');
export const slider = $('slider'), pglabel = $('pglabel'), titleEl = $('title'), btnBmk = $('btnBmk');

export const ls = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { } },
};

export function toast(msg, ms = 4000, action = null) {
  const t = $('toast');
  t.replaceChildren(document.createTextNode(msg));
  if (action) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = action.label;
    b.onclick = () => { t.classList.remove('on'); action.fn(); };
    t.appendChild(b);
    setTimeout(() => { if (t.classList.contains('on')) b.focus(); }, 0);
  }
  t.classList.add('on');
  clearTimeout(t._h);
  t._h = setTimeout(() => t.classList.remove('on'), ms);
}

export function modalInert(on) {
  for (const id of ['viewport', 'hudtop', 'hudbot', 'panel', 'welcome']) {
    const el = $(id);
    if (el) el.inert = on;
  }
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
  let tie = 0;
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const p = x[i], q = y[i];
    if (p === q) continue;
    const pn = +p, qn = +q;
    if (!Number.isNaN(pn) && !Number.isNaN(qn) && p !== '' && q !== '') {
      const d = pn - qn;
      if (d) return d;
      if (p.length !== q.length) return p.length - q.length;
    }
    const lp = p.toLowerCase(), lq = q.toLowerCase();
    if (lp !== lq) return lp < lq ? -1 : 1;
    if (!tie) tie = p < q ? -1 : 1;
  }
  return x.length - y.length || tie;
}
export function extOf(name) {
  const i = name.lastIndexOf('.');
  return i < 0 ? '' : name.slice(i).toLowerCase();
}
export function fileKeySize(fk) {
  const parts = String(fk || '').split(':');
  return parts.length < 2 ? NaN : +parts[parts.length - 2];
}
export function sameFileVersion(fk, file) {
  if (!fk || !file) return false;
  const parts = String(fk).split(':');
  if (parts.length < 3) return false;
  const mtime = parts.pop(), size = parts.pop();
  return +size === file.size && +mtime === file.lastModified;
}
// small byte validator for remote/shared keys and renamed local files:
// size plus the first and last 64K, not the whole archive
export async function fileContentHash(file) {
  try {
    if (!crypto.subtle) return '';
    const n = 65536;
    const first = new Uint8Array(await file.slice(0, n).arrayBuffer());
    const last = file.size > n
      ? new Uint8Array(await file.slice(Math.max(n, file.size - n)).arrayBuffer())
      : new Uint8Array(0);
    const pre = new TextEncoder().encode(file.size + ':');
    const all = new Uint8Array(pre.length + first.length + last.length);
    all.set(pre); all.set(first, pre.length); all.set(last, pre.length + first.length);
    return [...new Uint8Array(await crypto.subtle.digest('SHA-256', all))]
      .map(b => b.toString(16).padStart(2, '0')).join('');
  } catch { return ''; }
}
export async function sameFileContent(fk, file) {
  const ch = String(fk || '').split(':').pop();
  return /^[0-9a-f]{64}$/.test(ch) && ch === await fileContentHash(file);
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
// stable hue per title so placeholder spines get a consistent color
export function nameHue(name) {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return h % 360;
}

export const MAX_DECODE_SIDE = 8192;     // bitmap cap, keeps canvas memory sane
export const X_ICON = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12"/></svg>';
export const PIN_ICON = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V17a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1z"/></svg>';
