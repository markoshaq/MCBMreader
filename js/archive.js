// archive.js - cbz/zip via worker, rar/7z/tar via libarchive, pdf via pdf.js

import { ask } from './dialog.js';
import { MAX_DECODE_SIDE, extOf, natcmp } from './util.js';
import { IMG_EXTS, isJunk, isUnsafe } from './zipcore.js';

const LIBARCHIVE_CDN = 'https://cdn.jsdelivr.net/npm/libarchive.js@2.0.2/dist';
const PDFJS_CDN = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build';
const BLOB_LRU = 40;
export const ARCHIVE_EXT = /\.(cbz|cbr|cb7|cbt|zip|rar|7z|tar|pdf)$/i;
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
      ['Summary', 'Summary']]) {
      const v = k === 'Volume' ? vol : t(k);
      if (v) rows.push([label, v]);
    }
    return { title: out.join(' ') || null, rows };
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
};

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
    let o = 2;
    while (o + 9 < head.length) {
      if (head[o] !== 0xff) { o++; continue; }
      const m = head[o + 1];
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { o += 2; continue; }
      const len = be16(o + 2);
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc)
        return { w: be16(o + 7), h: be16(o + 5) };
      o += 2 + len;
    }
  }
  return null;  // avif, tiff, oddballs: caller falls back to a full decode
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
    if (this.openRej) { const rej = this.openRej; this.openRej = null; rej(e); }
  }
  recv(m) {
    if (m.type === 'ready') {
      if (this.openRes) { const res = this.openRes; this.openRes = null; this.openRej = null; res(m); }
    } else if (m.type === 'password') {
      if (this.openRej) { const rej = this.openRej; this.openRes = null; this.openRej = null; rej(Object.assign(new Error('NEED_PASSWORD'), { needPassword: true })); }
    } else if (m.type === 'data') {
      const p = this.pending.get(m.id);
      if (p) { this.pending.delete(m.id); p.res(new Blob([m.buf])); }
    } else if (m.type === 'error') {
      if (m.id == null) { this.fail(new Error(m.message)); return; }
      const p = this.pending.get(m.id);
      if (p) { this.pending.delete(m.id); p.rej(new Error(m.message)); }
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
  close() { this.w.terminate(); }
}

async function openZip(file) {
  const zw = new ZipWorker();
  let ready;
  try {
    ready = await zw.open(file);
  } catch (e) {
    if (!e.needPassword) { zw.close(); throw e; }
    const pw = await ask({
      title: 'Password protected', hint: 'This archive needs a password',
      type: 'password', ok: 'Unlock',
    });
    if (pw == null) { zw.close(); throw new Error('Password required'); }
    try { ready = await zw.password(pw); }
    catch (e2) {
      zw.close();
      throw /wrong password/i.test(e2.message) ? new Error('Wrong password') : e2;
    }
  }
  const facade = makeFacade(ready.names, i => zw.blob(i), () => zw.close(),
    (i, n) => zw.head(i, n));
  if (ready.infoText) setInfo(facade, comicInfoFromText(ready.infoText));
  return facade;
}

// ---------- rar/7z/tar via libarchive.js wasm (lazy, runs in a worker) ----------

class RarArchive {
  constructor(reader, items) {
    this.reader = reader;
    this.items = items;
    this.names = items.map(it => it.name);
  }
  async blob(i) { return await this.items[i].cf.extract(); }
  close() { this.reader.close(); }
}

let _libarchive = null;
async function openRar(file) {
  if (!_libarchive) {
    const p = (async () => {
      const { Archive } = await import(`${LIBARCHIVE_CDN}/libarchive.js`);
      // workers cannot load cross-origin scripts, so host the bundle on a
      // blob url; its wasm reference is rewritten absolute so it still
      // resolves back to the CDN
      const src = await (await fetch(`${LIBARCHIVE_CDN}/worker-bundle.js`)).text();
      const workerUrl = URL.createObjectURL(new Blob(
        [src.replaceAll('"libarchive.wasm"', `"${LIBARCHIVE_CDN}/libarchive.wasm"`)],
        { type: 'text/javascript' }));
      Archive.init({ workerUrl });
      return Archive;
    })();
    _libarchive = p;
    // a cached rejection would fail every later archive until reload
    p.catch(() => { if (_libarchive === p) _libarchive = null; });
  }
  const Archive = await _libarchive;
  const reader = await Archive.open(file);
  if (await reader.hasEncryptedData()) {
    const pw = await ask({
      title: 'Password protected', hint: 'This archive needs a password',
      type: 'password', ok: 'Unlock',
    });
    if (pw == null) throw new Error('Password required');
    try { await reader.usePassword(pw); }
    catch { throw new Error('Could not unlock archive'); }
  }
  const all = (await reader.getFilesArray())
    .map(it => ({ name: (it.path + it.file.name).replace(/\\/g, '/'), cf: it.file }));
  const info = all.find(it => /(^|\/)comicinfo\.xml$/i.test(it.name));
  const items = all
    .filter(it => !isJunk(it.name) && !isUnsafe(it.name) && IMG_EXTS.has(extOf(it.name)))
    .sort((a, b) => natcmp(a.name, b.name));
  const arc = new RarArchive(reader, items);
  if (info) arc.info = info.cf;
  return arc;
}

// ---------- archive facade ----------


export async function openArchive(file) {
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
    // password failures are user-facing; anything else means the file
    // was never a rar/7z/tar to begin with
    throw /password|unlock/i.test(e.message)
      ? e : new Error('Not a zip, rar, 7z, tar, or pdf archive');
  }
  if (!r.names.length) { r.close(); throw new Error('No images found in archive'); }
  const facade = makeFacade(r.names, i => r.blob(i), () => r.close());
  if (r.info) setInfo(facade, await r.info.extract().then(readComicInfo).catch(() => null));
  return facade;
}

// ---------- pdf via pdf.js (lazy, range-reads the blob url) ----------

let _pdfjs = null;
async function openPdf(file) {
  if (!_pdfjs) {
    const p = (async () => {
      const lib = await import(`${PDFJS_CDN}/pdf.min.mjs`);
      lib.GlobalWorkerOptions.workerSrc = `${PDFJS_CDN}/pdf.worker.min.mjs`;
      return lib;
    })();
    _pdfjs = p;
    p.catch(() => { if (_pdfjs === p) _pdfjs = null; });
  }
  const lib = await _pdfjs;
  const url = URL.createObjectURL(file);
  let doc;
  try {
    doc = await lib.getDocument({ url }).promise;
  } catch (e) {
    URL.revokeObjectURL(url);
    throw e;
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
  // page dicts are expensive to re-fetch; cache the Page objects themselves
  const pageCache = new Map();
  const getPage = i => {
    if (!pageCache.has(i)) pageCache.set(i, doc.getPage(i + 1));
    return pageCache.get(i);
  };
  return {
    names, comicInfo,
    pageDims: async i => {
      if (!dimsCache.has(i)) {
        const p = await getPage(i);
        const v = p.getViewport({ scale: 1 });
        dimsCache.set(i, { w: Math.round(v.width), h: Math.round(v.height) });
      }
      return dimsCache.get(i);
    },
    bitmap: async (i, targetW) => {
      const p = await getPage(i);
      const v = p.getViewport({ scale: 1 });
      const s = Math.max(0.05,
        Math.min(8, targetW / v.width, MAX_DECODE_SIDE / v.width, MAX_DECODE_SIDE / v.height));
      const vp = p.getViewport({ scale: s });
      const cv = document.createElement('canvas');
      cv.width = Math.round(vp.width); cv.height = Math.round(vp.height);
      await p.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise;
      p.cleanup();
      return cv;
    },
    close() { doc.destroy(); URL.revokeObjectURL(url); },
  };
}

function makeFacade(names, blobFn, close, headFn) {
  if (!names.length) throw new Error('No images found in archive');
  const lru = new Map();
  const getBlob = i => {
    let p = lru.get(i);
    if (!p) {
      p = blobFn(i);
      lru.set(i, p);
      // a cached rejection would stick forever; evict so the next call retries
      p.catch(() => { if (lru.get(i) === p) lru.delete(i); });
      if (lru.size > BLOB_LRU) lru.delete(lru.keys().next().value);
    } else {
      lru.delete(i); lru.set(i, p);
    }
    return p;
  };
  return { names, getBlob, close, head: headFn || null };
}
