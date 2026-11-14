// archive.js - cbz/zip parsing, rar/7z/tar via libarchive, pdf via pdf.js

import { ask } from './dialog.js';
import { MAX_DECODE_SIDE, extOf, natcmp } from './util.js';

const IMG_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.avif', '.tif', '.tiff']);
const JUNK_NAMES = new Set(['.DS_Store', 'Thumbs.db', 'ehthumbs.db', 'desktop.ini']);
export const ARCHIVE_EXT = /\.(cbz|cbr|cb7|cbt|zip|rar|7z|tar|pdf)$/i;
const U32_MAX = 0xFFFFFFFF;
const LIBARCHIVE_CDN = 'https://cdn.jsdelivr.net/npm/libarchive.js@2.0.2/dist';
const PDFJS_CDN = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build';
const BLOB_LRU = 20;
function isJunk(name) {
  const parts = name.split('/');
  const base = parts[parts.length - 1];
  return JUNK_NAMES.has(base) || base.startsWith('._') || parts.includes('__MACOSX');
}
function isUnsafe(name) {
  return name.startsWith('/') || name.split('/').includes('..');
}
// ---------- comic metadata: ComicInfo.xml inside the archive ----------

async function readComicInfo(blob) {
  try {
    const doc = new DOMParser().parseFromString(await blob.text(), 'application/xml');
    const t = tag => { const el = doc.getElementsByTagName(tag)[0]; return el ? el.textContent.trim() : ''; };
    const out = [];
    const series = t('Series'), volume = t('Volume'), number = t('Number'), title = t('Title');
    if (series) out.push(series);
    if (volume && volume !== '0') out.push('v' + (volume.replace(/^0+/, '') || '0'));
    if (number) out.push('#' + number);
    else if (title) out.push(title);
    return out.join(' ') || null;
  } catch { return null; }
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

// ---------- zip ----------

async function zipEntries(file) {
  const tailLen = Math.min(file.size, 65558);
  const tail = new Uint8Array(await file.slice(file.size - tailLen).arrayBuffer());
  const dv = new DataView(tail.buffer);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    // a real EOCD is the last record: its comment runs exactly to end of file
    if (dv.getUint32(i, true) === 0x06054b50 &&
        i + 22 + dv.getUint16(i + 20, true) === tail.length) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Not a zip archive');
  if (dv.getUint16(eocd + 4, true) || dv.getUint16(eocd + 6, true))
    throw new Error('Multi-disk archives not supported');
  let count = dv.getUint16(eocd + 10, true);
  let cdSize = dv.getUint32(eocd + 12, true);
  let cdOff = dv.getUint32(eocd + 16, true);
  if (count === 0xffff || cdSize === U32_MAX || cdOff === U32_MAX) {
    // zip64: locator is the 20 bytes right before the eocd
    const loc = eocd - 20;
    if (loc < 0 || dv.getUint32(loc, true) !== 0x07064b50)
      throw new Error('Bad zip64 locator');
    const zoff = Number(dv.getBigUint64(loc + 8, true));
    const zb = new DataView(await file.slice(zoff, zoff + 56).arrayBuffer());
    if (zb.getUint32(0, true) !== 0x06064b50) throw new Error('Bad zip64 record');
    count = Number(zb.getBigUint64(32, true));
    cdSize = Number(zb.getBigUint64(40, true));
    cdOff = Number(zb.getBigUint64(48, true));
  }
  const cd = new Uint8Array(await file.slice(cdOff, cdOff + cdSize).arrayBuffer());
  const cv = new DataView(cd.buffer);
  const entries = [];
  let o = 0;
  for (let i = 0; i < count && o + 46 <= cd.length; i++) {
    if (cv.getUint32(o, true) !== 0x02014b50) break;
    const flags = cv.getUint16(o + 8, true);
    const method = cv.getUint16(o + 10, true);
    let csize = cv.getUint32(o + 20, true);
    let usize = cv.getUint32(o + 24, true);
    const nlen = cv.getUint16(o + 28, true);
    const elen = cv.getUint16(o + 30, true);
    const clen = cv.getUint16(o + 32, true);
    let lho = cv.getUint32(o + 42, true);
    const rawName = cd.subarray(o + 46, o + 46 + nlen);
    // zip64 extra: 8-byte values in order usize, csize, lho, disk
    if (usize === U32_MAX || csize === U32_MAX || lho === U32_MAX) {
      let p = o + 46 + nlen;
      const end = p + elen;
      while (p + 4 <= end) {
        const tag = cv.getUint16(p, true), sz = cv.getUint16(p + 2, true);
        if (tag === 0x0001) {
          let q = p + 4;
          if (usize === U32_MAX) { usize = Number(cv.getBigUint64(q, true)); q += 8; }
          if (csize === U32_MAX) { csize = Number(cv.getBigUint64(q, true)); q += 8; }
          if (lho === U32_MAX) { lho = Number(cv.getBigUint64(q, true)); q += 8; }
          break;
        }
        p += 4 + sz;
      }
    }
    const name = new TextDecoder(flags & 0x800 ? 'utf-8' : 'windows-1252')
      .decode(rawName).replace(/\\/g, '/');
    entries.push({ name, flags, method, csize, lho });
    o += 46 + nlen + elen + clen;
  }
  return entries;
}

class ZipArchive {
  constructor(file, entries) { this.file = file; this.entries = entries; }
  async dataRange(i) {
    const e = this.entries[i];
    if (e.flags & 1) throw new Error('Page is encrypted');
    const lh = new DataView(await this.file.slice(e.lho, e.lho + 30).arrayBuffer());
    if (lh.getUint32(0, true) !== 0x04034b50) throw new Error('Corrupt zip entry');
    const off = e.lho + 30 + lh.getUint16(26, true) + lh.getUint16(28, true);
    return { e, raw: this.file.slice(off, off + e.csize) };
  }
  async blob(i) {
    const { e, raw } = await this.dataRange(i);
    if (e.method === 0) return raw;                       // stored: zero copy read
    if (e.method === 8) {                                 // deflate
      const ds = raw.stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return await new Response(ds).blob();
    }
    throw new Error(`Unsupported compression method ${e.method}`);
  }
  // first n decompressed bytes: cancels the stream early instead of
  // inflating the whole page just to sniff its header
  async head(i, n) {
    const { e, raw } = await this.dataRange(i);
    if (e.method === 0) return raw.slice(0, n);
    if (e.method === 8) {
      const ds = raw.stream().pipeThrough(new DecompressionStream('deflate-raw'));
      const reader = ds.getReader();
      const chunks = [];
      let got = 0;
      while (got < n) {
        const { value, done } = await reader.read();
        if (done) break;
        chunks.push(value); got += value.length;
      }
      try { await reader.cancel(); } catch { }
      return new Blob(chunks).slice(0, n);
    }
    throw new Error(`Unsupported compression method ${e.method}`);
  }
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
  try {
    if (await reader.hasEncryptedData()) {
      const pw = await ask({
        title: 'Password protected', hint: 'This archive needs a password',
        type: 'password', ok: 'Unlock',
      });
      if (pw == null) throw new Error('Password required');
      await reader.usePassword(pw);
    }
  } catch (e) {
    if (e.message === 'Password required') throw e;
    throw new Error('Could not unlock archive');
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
    const entries = await zipEntries(file);
    const imgs = entries.filter(e =>
      !isJunk(e.name) && !isUnsafe(e.name) && IMG_EXTS.has(extOf(e.name)));
    imgs.sort((a, b) => natcmp(a.name, b.name));
    const z = new ZipArchive(file, imgs);
    const facade = makeFacade(imgs.map(e => e.name), i => z.blob(i), () => {},
      i => z.head(i, 262144));
    const infoE = entries.find(e => /(^|\/)comicinfo\.xml$/i.test(e.name));
    if (infoE)
      facade.comicTitle = await new ZipArchive(file, [infoE]).blob(0)
        .then(readComicInfo).catch(() => null);
    return facade;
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
      ? e : new Error('Not a zip, rar, or pdf archive');
  }
  if (!r.names.length) { r.close(); throw new Error('No images found in archive'); }
  const facade = makeFacade(r.names, i => r.blob(i), () => r.close());
  if (r.info) facade.comicTitle = await r.info.extract().then(readComicInfo).catch(() => null);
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
  const dimsCache = new Map();
  return {
    names,
    pageDims: async i => {
      if (!dimsCache.has(i)) {
        const p = await doc.getPage(i + 1);
        const v = p.getViewport({ scale: 1 });
        dimsCache.set(i, { w: Math.round(v.width), h: Math.round(v.height) });
      }
      return dimsCache.get(i);
    },
    bitmap: async (i, targetW) => {
      const p = await doc.getPage(i + 1);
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
