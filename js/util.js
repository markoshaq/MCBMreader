// util.js - dom refs, storage, sorting, toast

export const $ = id => document.getElementById(id);
export const stage = $('stage'), flow = $('flow'), flowColumn = $('flowcol'), viewport = $('viewport');
export const slider = $('slider'), pageLabelEl = $('pglabel'), titleEl = $('title'), btnBookmark = $('btnBmk');

export const local = {
  get(key, fallback) { try { const stored = localStorage.getItem(key); return stored == null ? fallback : stored; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch { } },
};

let toastTimer = 0;
export function toast(message, duration = 4000, action = null) {
  const element = $('toast');
  element.replaceChildren(document.createTextNode(message));
  if (action) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = action.label;
    btn.onclick = () => { element.classList.remove('on'); action.run(); };
    element.appendChild(btn);
    setTimeout(() => { if (element.classList.contains('on')) btn.focus(); }, 0);
  }
  element.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => element.classList.remove('on'), duration);
}

// fixed dropdowns can outgrow the space below their anchor; pull the top
// up so the list stays reachable (max-height caps whatever still overflows)
export function clampMenuTop(element, top) {
  const over = element.offsetHeight + top + 8 - innerHeight;
  if (over > 0) element.style.top = Math.max(8, top - over) + 'px';
}

export function modalInert(on) {
  for (const id of ['viewport', 'hudtop', 'hudbot', 'panel', 'welcome']) {
    const element = $(id);
    if (element) element.inert = on;
  }
}

// keep Tab cycling inside a modal instead of escaping to the page behind it
export function trapTab(container) {
  container.addEventListener('keydown', event => {
    if (event.key !== 'Tab') return;
    const tabbable = [...container.querySelectorAll(
      'button, [href], input, select, textarea, [tabindex]')]
      .filter(element => !element.disabled && element.tabIndex >= 0 && element.getClientRects().length);
    if (!tabbable.length) return;
    const first = tabbable[0], last = tabbable[tabbable.length - 1], current = document.activeElement;
    if (event.shiftKey ? current === first : current === last) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  });
}

export function natcmp(left, right) {
  const leftParts = left.split(/(\d+)/), rightParts = right.split(/(\d+)/);
  let tiebreak = 0;
  for (let idx = 0; idx < Math.min(leftParts.length, rightParts.length); idx++) {
    const leftPart = leftParts[idx], rightPart = rightParts[idx];
    if (leftPart === rightPart) continue;
    const leftNum = +leftPart, rightNum = +rightPart;
    if (!Number.isNaN(leftNum) && !Number.isNaN(rightNum) && leftPart !== '' && rightPart !== '') {
      const diff = leftNum - rightNum;
      if (diff) return diff;
      if (leftPart.length !== rightPart.length) return leftPart.length - rightPart.length;
    }
    const leftLower = leftPart.toLowerCase(), rightLower = rightPart.toLowerCase();
    if (leftLower !== rightLower) return leftLower < rightLower ? -1 : 1;
    if (!tiebreak) tiebreak = leftPart < rightPart ? -1 : 1;
  }
  return leftParts.length - rightParts.length || tiebreak;
}
export function extOf(name) {
  const dotIndex = name.lastIndexOf('.');
  return dotIndex < 0 ? '' : name.slice(dotIndex).toLowerCase();
}
export function fileKeySize(fileKey) {
  const parts = String(fileKey || '').split(':');
  return parts.length < 2 ? NaN : +parts[parts.length - 2];
}
export function sameFileVersion(fileKey, file) {
  if (!fileKey || !file) return false;
  const parts = String(fileKey).split(':');
  if (parts.length < 3) return false;
  const mtime = parts.pop(), size = parts.pop();
  return +size === file.size && +mtime === file.lastModified;
}
// small byte validator for remote/shared keys and renamed local files:
// size plus the first and last 64K, not the whole archive
export async function fileContentHash(file) {
  try {
    if (!crypto.subtle) return '';
    const CHUNK = 65536;
    const first = new Uint8Array(await file.slice(0, CHUNK).arrayBuffer());
    const last = file.size > CHUNK
      ? new Uint8Array(await file.slice(Math.max(CHUNK, file.size - CHUNK)).arrayBuffer())
      : new Uint8Array(0);
    const prefix = new TextEncoder().encode(file.size + ':');
    const buffer = new Uint8Array(prefix.length + first.length + last.length);
    buffer.set(prefix); buffer.set(first, prefix.length); buffer.set(last, prefix.length + first.length);
    return [...new Uint8Array(await crypto.subtle.digest('SHA-256', buffer))]
      .map(byte => byte.toString(16).padStart(2, '0')).join('');
  } catch { return ''; }
}
export async function sameFileContent(fileKey, file) {
  const hash = String(fileKey || '').split(':').pop();
  return /^[0-9a-f]{64}$/.test(hash) && hash === await fileContentHash(file);
}

const STOPWORDS = new Set('a an and as at but by de di do for from in no of on or the to vs with'.split(' '));
// turn a filename into a shelf title: "solo_leveling.ch.110.[Asura].cbz"
// becomes "Solo Leveling #110"; c/ch numbers become issues, v/vol volumes
export function niceTitle(name) {
  let title = (name || '').replace(/\.[^.]+$/, '');
  title = title.replace(/\s*[\[(][^\])]*[\])]/g, ' ');
  title = title.replace(/[_.-]+/g, ' ');
  title = title.replace(/\b(?:c|ch|chapter)[\s#-]*0*(\d+(?:\.\d+)?)/gi, ' #$1');
  title = title.replace(/\b(?:v|vol|volume)\s*0*(\d+)\b/gi, ' Vol. $1');
  title = title.replace(/#0*(\d+)/g, '#$1');
  title = title.replace(/\s{2,}/g, ' ').trim();
  if (!title) return name || '';
  const words = title.split(' ');
  return words.map((word, idx) =>
    STOPWORDS.has(word.toLowerCase()) && idx > 0 && idx < words.length - 1
      ? word.toLowerCase()
      : word.replace(/^([a-z])/, (match, char) => char.toUpperCase())
  ).join(' ').replace(/([A-Za-z]) (S|T)\b/g, (match, letter, suffix) => `${letter}'${suffix.toLowerCase()}`);
}
// stable hue per title so placeholder spines get a consistent color
export function nameHue(name) {
  let hash = 0;
  for (let idx = 0; idx < name.length; idx++) hash = (hash * 31 + name.charCodeAt(idx)) >>> 0;
  return hash % 360;
}

export const MAX_DECODE_SIDE = 8192;     // bitmap cap, keeps canvas memory sane
export const X_ICON = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12"/></svg>';
export const PIN_ICON = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V17a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1z"/></svg>';
