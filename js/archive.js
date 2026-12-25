// archive.js - cbz/zip via worker, rar/7z/tar via libarchive, pdf via pdf.js

import { ask } from './dialog.js';
import { MAX_DECODE_SIDE, extOf, natcmp } from './util.js';
import { IMG_EXTS, ZipArchive, isJunk, isUnsafe, zipEntries } from './zipcore.js';

const LIBARCHIVE_URL = new URL('../vendor/libarchive/libarchive.js', import.meta.url).href;
const PDFJS_URL = new URL('../vendor/pdfjs/pdf.min.mjs', import.meta.url).href;
const PDFWORKER_URL = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
const PDFRES_URL = new URL('../vendor/pdfjs/', import.meta.url).href;
const BLOB_LRU = 40;
export const ARCHIVE_EXT = /\.(cbz|cbr|cb7|cbt|zip|rar|7z|tar|pdf|epub)$/i;
// ---------- comic metadata: ComicInfo.xml inside the archive ----------

function comicInfoFromText(text) {
  try {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    const t = tag => { const el = doc.getElementsByTagName(tag)[0]; return el ? el.textContent.trim() : ''; };
    const out = [];
    const series = t('Series'), volume = t('Volume'), number = t('Number'), title = t('Title');
    const vol = volume.replace(/^0+/, '');
    if (series) out.push(series);
    if (vol) out.push('v' + vol);   // '00' and '0' mean no volume, not v0
    if (number) out.push('#' + number);
    if (title) out.push(title);
    const rows = [];
    for (const [k, label] of [['Series', 'Series'], ['Volume', 'Volume'], ['Number', 'Number'],
      ['Title', 'Title'], ['Writer', 'Writer'], ['Penciller', 'Art'], ['Inker', 'Inks'],
      ['Colorist', 'Colors'], ['Publisher', 'Publisher'], ['Year', 'Year'], ['Genre', 'Genre'],
      ['Manga', 'Manga'], ['Summary', 'Summary']]) {
      const v = k === 'Volume' ? vol : t(k);
      if (v) rows.push([label, v]);
    }
    const mv = t('Manga').toLowerCase();
    return { title: out.join(' ') || null, rows,
      dirHint: mv.startsWith('yes') ? 'rtl' : mv === 'no' ? 'ltr' : null };
  } catch { return null; }
}

async function readComicInfo(blob) {
  try { return comicInfoFromText(await blob.text()); }
  catch { return null; }
}
const setInfo = (facade, ci) => {
  if (!ci) return;
  facade.comicTitle = ci.title;
  facade.comicInfo = ci.rows;
  facade.dirHint = ci.dirHint || null;
};

// ---------- epub page order: spine order beats central-directory order ----------

const dirName = p => p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '';
function epubPath(base, href) {
  href = (href || '').split('#')[0].split('?')[0];
  try { href = decodeURIComponent(href); } catch { }
  const out = [];
  for (const part of ((base ? base + '/' : '') + href).split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') out.pop(); else out.push(part);
  }
  return out.join('/');
}
const localEls = (root, name) => {
  const out = [];
  for (const el of root.getElementsByTagName('*')) if (el.localName === name) out.push(el);
  return out;
};
const metaText = (root, name) => {
  const el = localEls(root, name)[0];
  return el ? el.textContent.trim() : '';
};
async function epubOrder(file, names) {
  try {
    const entries = await zipEntries(file);
    const pos = new Map();
    entries.forEach((e, i) => { if (!pos.has(e.name)) pos.set(e.name, i); });
    const z = new ZipArchive(file, entries);
    const read = async name => {
      const i = pos.get(name);
      return i == null ? '' : await z.blob(i).then(b => b.text());
    };
    if ((await read('mimetype')).trim() !== 'application/epub+zip') return null;
    const container = new DOMParser().parseFromString(await read('META-INF/container.xml'), 'application/xml');
    const rootfile = localEls(container, 'rootfile')[0];
    const opfPath = rootfile ? epubPath('', rootfile.getAttribute('full-path')) : '';
    if (!opfPath) return null;
    const opf = new DOMParser().parseFromString(await read(opfPath), 'application/xml');
    const opfDir = dirName(opfPath);
    const manifest = new Map();
    for (const it of localEls(opf, 'item')) {
      const id = it.getAttribute('id'), href = it.getAttribute('href');
      if (id && href) manifest.set(id, {
        path: epubPath(opfDir, href),
        type: it.getAttribute('media-type') || '',
      });
    }
    const imgPos = new Map();
    names.forEach((n, i) => { if (!imgPos.has(n)) imgPos.set(n, i); });
    const order = [], used = new Set();
    const addPath = path => {
      const i = imgPos.get(path);
      if (i != null && !used.has(i)) { used.add(i); order.push(i); }
    };
    const spine = localEls(opf, 'spine')[0];
    if (!spine) return null;
    for (const ref of localEls(spine, 'itemref')) {
      if ((ref.getAttribute('linear') || 'yes').toLowerCase() === 'no') continue;
      const it = manifest.get(ref.getAttribute('idref'));
      if (!it) continue;
      const ext = extOf(it.path);
      if (it.type.startsWith('image/') || IMG_EXTS.has(ext)) { addPath(it.path); continue; }
      if (!/html|xml/.test(it.type) && !/\.x?html?$/.test(ext)) continue;
      const text = await read(it.path);
      if (!text) continue;
      const doc = new DOMParser().parseFromString(text, 'text/html');
      const dir = dirName(it.path);
      for (const im of doc.querySelectorAll('img[src], image')) {
        const href = im.localName === 'img' ? im.getAttribute('src') :
          im.getAttribute('href') || im.getAttribute('xlink:href') ||
          (im.getAttributeNS ? im.getAttributeNS('http://www.w3.org/1999/xlink', 'href') : '');
        if (href) addPath(epubPath(dir, href));
      }
    }
    if (!order.length) return null;
    const title = metaText(opf, 'title'), creator = metaText(opf, 'creator');
    const rows = [];
    if (title) rows.push(['Title', title]);
    if (creator) rows.push(['Creator', creator]);
    const ppd = (spine.getAttribute('page-progression-direction') || '').toLowerCase();
    return { order, title: title || null, rows,
      dirHint: ppd === 'rtl' ? 'rtl' : ppd === 'ltr' ? 'ltr' : null };
  } catch { return null; }
}
function reorderFacade(base, order, meta) {
  const out = {
    names: order.map(i => base.names[i]),
    getBlob: i => base.getBlob(order[i]),
    close: base.close,
    head: base.head ? (i, n) => base.head(order[i], n) : null,
    decodeBitmap: base.decodeBitmap ? (i, o) => base.decodeBitmap(order[i], o) : null,
  };
  for (const k of ['comicTitle', 'comicInfo', 'dirHint', 'indexConcurrency']) if (base[k]) out[k] = base[k];
  if (meta.title) out.comicTitle = meta.title;
  if (meta.rows.length) out.comicInfo = meta.rows;
  if (meta.dirHint) out.dirHint = meta.dirHint;
  return out;
}

// ---------- image header sniffing: w/h without decoding the whole page ----------

export async function imageSize(blob) {
  const head = new Uint8Array(await blob.slice(0, 262144).arrayBuffer());
  const dv = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const be16 = o => dv.getUint16(o), be32 = o => dv.getUint32(o);
  const le16 = o => dv.getUint16(o, true), le32 = o => dv.getUint32(o, true);
  if (head.length < 32) return null;
  if (be32(0) === 0x89504e47) return { w: be32(16), h: be32(20) };                  // png
  if (be32(0) === 0x47494638) return { w: le16(6), h: le16(8) };                  // gif
  if (be16(0) === 0x424d) return { w: le32(18), h: Math.abs(dv.getInt32(22, true)) }; // bmp
  if (be32(0) === 0x52494646 && be32(8) === 0x57454250) {                          // webp
    const c = be32(12);
    if (c === 0x56503820) return { w: le16(26) & 0x3fff, h: le16(28) & 0x3fff };
    if (c === 0x5650384c) {
      const b = head;
      return { w: 1 + (((b[22] & 0x3f) << 8) | b[21]),
               h: 1 + (((b[24] & 0xf) << 10) | (b[23] << 2) | ((b[22] & 0xc0) >> 6)) };
    }
    if (c === 0x56503858) return {
      w: 1 + (head[24] | head[25] << 8 | head[26] << 16),
      h: 1 + (head[27] | head[28] << 8 | head[29] << 16) };
  }
  if (be16(0) === 0xffd8) {                                                        // jpeg
    let o = 2, exif = 1;
    const exifOrientation = pos => {
      try {
        if (be32(pos) !== 0x45786966 || head[pos + 4] || head[pos + 5]) return 1;
        const t = pos + 6;
        if (t + 8 > head.length) return 1;
        const le = head[t] === 0x49;
        if (!(le || head[t] === 0x4d) || dv.getUint16(t + 2, le) !== 42) return 1;
        const ifd = t + dv.getUint32(t + 4, le);
        if (ifd + 2 > head.length) return 1;
        const n = dv.getUint16(ifd, le);
        for (let j = 0; j < n; j++) {
          const en = ifd + 2 + j * 12;
          if (en + 12 > head.length) break;
          if (dv.getUint16(en, le) === 274 && dv.getUint16(en + 2, le) === 3 &&
              dv.getUint32(en + 4, le) >= 1) {
            const v = dv.getUint16(en + 8, le);
            return v >= 1 && v <= 8 ? v : 1;
          }
        }
      } catch { }
      return 1;
    };
    let sof = null;
    while (o + 9 < head.length) {
      if (head[o] !== 0xff) { o++; continue; }
      while (o + 1 < head.length && head[o + 1] === 0xff) o++;
      const m = head[o + 1];
      if (m === 0xda) break;
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { o += 2; continue; }
      const len = be16(o + 2);
      if (len < 2 || o + 2 + len > head.length) break;
      if (m === 0xe1 && len >= 8 && be32(o + 4) === 0x45786966 &&
          !head[o + 8] && !head[o + 9]) exif = exifOrientation(o + 4);
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc && len >= 7 && !sof)
        sof = { w: be16(o + 7), h: be16(o + 5) };
      o += 2 + len;
    }
    if (sof) {
      let { w, h } = sof;
      if (exif >= 5 && exif <= 8) [w, h] = [h, w];
      return { w, h, exif };
    }
  }
  const av = isobmffDims(head, dv);
  if (av) return av;
  const tf = tiffDims(head, dv);
  if (tf) return tf;
  return null;  // oddballs: caller falls back to a full decode
}

// ISOBMFF (avif, heic): meta > iprp > ipco > ispe carries the stored pixel
// dims, so avif pages do not need a full decode just to measure them
function isobmffDims(head, dv) {
  if (head.length < 16 || dv.getUint32(4) !== 0x66747970) return null;   // 'ftyp'
  const be32 = o => dv.getUint32(o);
  let best = null;
  const walk = (s, e, fn) => {
    let o = s;
    while (o + 8 <= e) {
      let size = be32(o), hdr = 8;
      if (size === 1) { if (o + 16 > e) return; size = Number(dv.getBigUint64(o + 8)); hdr = 16; }
      else if (size === 0) size = e - o;
      if (size < hdr || o + size > e) return;
      fn(be32(o + 4), o + hdr, o + size);
      o += size;
    }
  };
  const ispe = (s, e) => {
    if (e - s < 12) return;
    const w = be32(s + 4), h = be32(s + 8);
    if (w > 0 && h > 0 && w < 100000 && h < 100000 && (!best || w * h > best.w * best.h))
      best = { w, h };
  };
  walk(0, head.length, (t, s, e) => {
    if (t !== 0x6d657461) return;                    // 'meta' is a FullBox
    walk(s + 4, e, (t2, s2, e2) => {
      if (t2 !== 0x69707270) return;                // 'iprp'
      walk(s2, e2, (t3, s3, e3) => {
        if (t3 === 0x6970636f) walk(s3, e3, ispe);  // 'ipco'
      });
    });
  });
  return best;
}

// TIFF: II*/MM* magic, then the IFD's ImageWidth (256) / ImageLength (257)
// entries; single SHORT or LONG values only, anything else falls through
function tiffDims(head, dv) {
  const little = head[0] === 0x49 && head[1] === 0x49;   // 'II'
  if (!(little || (head[0] === 0x4d && head[1] === 0x4d))) return null;  // 'MM'
  if (head.length < 8 || dv.getUint16(2, little) !== 42) return null;
  const ifd = dv.getUint32(4, little);
  if (ifd + 2 > head.length) return null;
  const n = dv.getUint16(ifd, little);
  let w = 0, h = 0;
  for (let j = 0; j < n && j < 512; j++) {
    const en = ifd + 2 + j * 12;
    if (en + 12 > head.length) break;
    if (dv.getUint32(en + 4, little) !== 1) continue;    // single value only
    const type = dv.getUint16(en + 2, little);
    const v = type === 3 ? dv.getUint16(en + 8, little)
      : type === 4 ? dv.getUint32(en + 8, little) : 0;
    if (!v) continue;
    if (dv.getUint16(en, little) === 256) w = v;
    else if (dv.getUint16(en, little) === 257) h = v;
    if (w && h) break;
  }
  return w > 0 && h > 0 ? { w, h } : null;
}

// ---------- zip: a module worker owns the file so inflate and ZipCrypto
// decryption never run on the main thread ----------

class ZipWorker {
  constructor() {
    this.w = new Worker('js/zipworker.js', { type: 'module' });
    this.seq = 0;
    this.pending = new Map();
    this.openRes = this.openRej = null;
    this.w.onmessage = ({ data: m }) => this.recv(m);
    this.w.onerror = () => this.fail(new Error('Zip worker failed'));
  }
  fail(e) {
    for (const p of this.pending.values()) p.rej(e);
    this.pending.clear();
    if (this.openRej) { const rej = this.openRej; this.openRes = null; this.openRej = null; rej(e); }
  }
  recv(m) {
    if (m.type === 'ready') {
      if (this.openRes) { const res = this.openRes; this.openRes = null; this.openRej = null; res(m); }
    } else if (m.type === 'password') {
      if (this.openRej) { const rej = this.openRej; this.openRes = null; this.openRej = null; rej(Object.assign(new Error('NEED_PASSWORD'), { needPassword: true })); }
    } else if (m.type === 'data') {
      const p = this.pending.get(m.id);
      if (p) { this.pending.delete(m.id); p.res(m.blob || new Blob([m.buf])); }
    } else if (m.type === 'bitmap') {
      const p = this.pending.get(m.id);
      if (p) { this.pending.delete(m.id); p.res(m.bitmap); }
    } else if (m.type === 'error') {
      if (m.id == null) { this.fail(new Error(m.message)); return; }
      const p = this.pending.get(m.id);
      if (p) {
        this.pending.delete(m.id);
        p.rej(Object.assign(new Error(m.message), {
          workerUnsupported: !!m.unsupported, workerCapability: !!m.capability,
        }));
      }
    }
  }
  open(file) {
    return new Promise((res, rej) => {
      this.openRes = res; this.openRej = rej;
      this.w.postMessage({ type: 'open', file });
    });
  }
  password(pw) {
    return new Promise((res, rej) => {
      this.openRes = res; this.openRej = rej;
      this.w.postMessage({ type: 'password', pw });
    });
  }
  call(msg) {
    return new Promise((res, rej) => {
      const id = ++this.seq;
      this.pending.set(id, { res, rej });
      this.w.postMessage({ ...msg, id });
    });
  }
  head(i, n) { return this.call({ type: 'head', i, n }); }
  blob(i) { return this.call({ type: 'blob', i }); }
  bitmap(i, o) { return this.call({ type: 'bitmap', i, ...o }); }
  close() {
    this.fail(new Error('Archive closed'));
    this.w.terminate();
  }
}

async function openZip(file) {
  const zw = new ZipWorker();
  let ready;
  try {
    ready = await zw.open(file);
  } catch (e) {
    if (!e.needPassword) { zw.close(); throw e; }
    let wrong = false;
    for (;;) {
      const pw = await ask({
        title: 'Password protected',
        hint: wrong ? 'Wrong password. Try again' : 'This archive needs a password',
        type: 'password', ok: 'Unlock',
      });
      if (pw == null) { zw.close(); throw new Error('Password required'); }
      try { ready = await zw.password(pw); break; }
      catch (e2) {
        if (!/wrong password/i.test(e2.message)) { zw.close(); throw e2; }
        wrong = true;
      }
    }
  }
  const facade = makeFacade(ready.names, i => zw.blob(i), () => zw.close(),
    (i, n) => zw.head(i, n));
  let bitmapOk = true;
  facade.decodeBitmap = async (i, o) => {
    if (!bitmapOk) throw Object.assign(new Error('Worker bitmap decode unsupported'), { workerUnsupported: true });
    try { return await zw.bitmap(i, o); }
    catch (e) {
      if (e.workerCapability) bitmapOk = false;
      throw e;
    }
  };
  facade.indexConcurrency = 4;
  if (ready.infoText) setInfo(facade, comicInfoFromText(ready.infoText));
  const ep = /\.epub$/i.test(file.name || '') ? await epubOrder(file, facade.names) : null;
  return ep ? reorderFacade(facade, ep.order, ep) : facade;
}

// ---------- rar/7z/tar via libarchive.js wasm (lazy, runs in a worker) ----------

class RarArchive {
  constructor(reader, items) {
    this.reader = reader;
    this.items = items;
    this.names = items.map(it => it.name);
    this.closed = false;
    this.closeRejects = new Set();
  }
  async blob(i) {
    if (this.closed) throw new Error('Archive closed');
    let rejectClose = null;
    const closing = new Promise((_, rej) => { rejectClose = rej; });
    this.closeRejects.add(rejectClose);
    try { return await Promise.race([this.items[i].cf.extract(), closing]); }
    finally { this.closeRejects.delete(rejectClose); }
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    for (const rej of this.closeRejects) rej(new Error('Archive closed'));
    this.closeRejects.clear();
    const p = this.reader.close();
    if (p && p.catch) p.catch(() => { });
  }
}

let _libarchive = null;
async function openRar(file) {
  if (!_libarchive) {
    const p = (async () => {
      const { Archive } = await import(LIBARCHIVE_URL);
      Archive.init();
      return Archive;
    })();
    _libarchive = p;
    // a cached rejection would fail every later archive until reload
    p.catch(() => { if (_libarchive === p) _libarchive = null; });
  }
  const Archive = await _libarchive;
  const reader = await Archive.open(file);
  try {
    if (await reader.hasEncryptedData())
      throw new Error('Encrypted rar and 7z archives are not supported');
    const all = (await reader.getFilesArray())
      .map(it => ({ name: (it.path + it.file.name).replace(/\\/g, '/'), cf: it.file }));
    const info = all.find(it => /(^|\/)comicinfo\.xml$/i.test(it.name));
    const items = all
      .filter(it => !isJunk(it.name) && !isUnsafe(it.name) && IMG_EXTS.has(extOf(it.name)))
      .sort((a, b) => natcmp(a.name, b.name));
    const arc = new RarArchive(reader, items);
    if (info) arc.info = info.cf;
    return arc;
  } catch (e) {
    reader.close().catch(() => { });
    throw e;
  }
}

// ---------- archive facade ----------


export async function openArchive(file) {
  if (!file.size) throw new Error('Not a supported comic archive');
  const head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  if (head[0] === 0x50 && head[1] === 0x4b) {              // PK
    return await openZip(file);
  } else if (head[0] === 0x25 && head[1] === 0x50 && head[2] === 0x44 && head[3] === 0x46) { // %PDF
    const arc = await openPdf(file);
    if (!arc.names.length) { arc.close(); throw new Error('No pages in this PDF'); }
    return arc;
  }
  // rar, 7z, tar and friends: libarchive sniffs the real format itself
  let r;
  try { r = await openRar(file); }
  catch (e) {
    // encryption errors are user-facing; anything else means the file
    // was never a rar/7z/tar to begin with
    throw /password|unlock|encrypted rar/i.test(e.message)
      ? e : new Error('Not a supported comic archive');
  }
  if (!r.names.length) { r.close(); throw new Error('No images found in archive'); }
  const facade = makeFacade(r.names, i => r.blob(i), () => r.close());
  facade.indexConcurrency = 2;
  if (r.info) setInfo(facade, await r.info.extract().then(readComicInfo).catch(() => null));
  return facade;
}

// ---------- pdf via pdf.js (lazy, range-reads the blob url) ----------

let _pdfjs = null;
const PDF_MAX_SCALE = 8;
async function openPdf(file) {
  if (!_pdfjs) {
    const p = (async () => {
      const lib = await import(PDFJS_URL);
      lib.GlobalWorkerOptions.workerSrc = PDFWORKER_URL;
      return lib;
    })();
    _pdfjs = p;
    p.catch(() => { if (_pdfjs === p) _pdfjs = null; });
  }
  const lib = await _pdfjs;
  const url = URL.createObjectURL(file);
  let doc, pwCancel = false;
  try {
    const task = lib.getDocument({
      url,
      cMapUrl: PDFRES_URL + 'cmaps/',
      cMapPacked: true,
      standardFontDataUrl: PDFRES_URL + 'standard_fonts/',
    });
    task.onPassword = (update, reason) => {
      const wrong = lib.PasswordResponses && reason === lib.PasswordResponses.INCORRECT_PASSWORD;
      ask({
        title: 'Password protected',
        hint: wrong ? 'Wrong password. Try again' : 'This PDF needs a password',
        type: 'password', ok: 'Unlock',
      }).then(pw => {
        if (pw == null) { pwCancel = true; task.destroy().catch(() => { }); }
        else update(pw);
      });
    };
    doc = await task.promise;
  } catch (e) {
    URL.revokeObjectURL(url);
    throw pwCancel ? new Error('Password required') : e;
  }
  const names = Array.from({ length: doc.numPages }, (_, i) => `page ${i + 1}`);
  const comicInfo = [];
  try {
    const { info } = await doc.getMetadata();
    for (const [k, label] of [['Title', 'Title'], ['Author', 'Author'], ['Subject', 'Subject']]) {
      const v = info && typeof info[k] === 'string' ? info[k].trim() : '';
      if (v) comicInfo.push([label, v]);
    }
  } catch { }
  const dimsCache = new Map();
  // Page proxies pin worker-side resources, so keep a small LRU and destroy
  // evicted pages; a page with a render or measure in flight is never evicted
  const pageCache = new Map(), inflight = new Set(), PAGE_CACHE_CAP = 16;
  const getPage = i => {
    let p = pageCache.get(i);
    if (p) { pageCache.delete(i); pageCache.set(i, p); return p; }
    p = doc.getPage(i + 1);
    pageCache.set(i, p);
    for (const k of pageCache.keys()) {
      if (pageCache.size <= PAGE_CACHE_CAP) break;
      if (k === i || inflight.has(k)) continue;
      const old = pageCache.get(k);
      pageCache.delete(k);
      old.then(pg => pg.destroy && pg.destroy()).catch(() => { });
    }
    return p;
  };
  return {
    names, comicInfo, vector: true, vectorMaxScale: PDF_MAX_SCALE,
    pageDims: async i => {
      if (!dimsCache.has(i)) {
        inflight.add(i);
        try {
          const p = await getPage(i);
          const v = p.getViewport({ scale: 1 });
          dimsCache.set(i, { w: Math.round(v.width), h: Math.round(v.height) });
        } finally { inflight.delete(i); }
      }
      return dimsCache.get(i);
    },
    bitmap: async (i, targetW) => {
      inflight.add(i);
      try {
        const p = await getPage(i);
        const v = p.getViewport({ scale: 1 });
        const s = Math.min(PDF_MAX_SCALE, targetW / v.width,
          MAX_DECODE_SIDE / v.width, MAX_DECODE_SIDE / v.height);
        const vp = p.getViewport({ scale: s });
        const cv = document.createElement('canvas');
        cv.width = Math.round(vp.width); cv.height = Math.round(vp.height);
        await p.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise;
        p.cleanup();
        return cv;
      } finally { inflight.delete(i); }
    },
    close() { doc.destroy(); URL.revokeObjectURL(url); },
  };
}

function makeFacade(names, blobFn, close, headFn) {
  if (!names.length) throw new Error('No images found in archive');
  const lru = new Map();
  let blobBytes = 0;
  const lowMem = (navigator.deviceMemory || 4) < 4;
  const byteCap = (lowMem ? 48 : 96) * 1024 * 1024;
  const countCap = lowMem ? 16 : BLOB_LRU;
  const drop = k => {
    const p = lru.get(k);
    if (p && p.counted) blobBytes = Math.max(0, blobBytes - (p.size || 0));
    lru.delete(k);
  };
  const enforce = () => {
    while (lru.size > countCap || blobBytes > byteCap) {
      const k = lru.keys().next().value;
      if (k == null) break;
      drop(k);
    }
  };
  const getBlob = i => {
    let p = lru.get(i);
    if (!p) {
      p = blobFn(i);
      lru.set(i, p);
      p.then(b => {
        if (lru.get(i) !== p) return;
        p.size = b && b.size || 0;
        p.counted = true;
        blobBytes += p.size;
        enforce();
      }, () => { if (lru.get(i) === p) drop(i); });
      enforce();
    } else {
      lru.delete(i); lru.set(i, p);
    }
    return p;
  };
  return { names, getBlob, close, head: headFn || null };
}
