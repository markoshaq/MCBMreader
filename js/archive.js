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
    const xmlDoc = new DOMParser().parseFromString(text, 'application/xml');
    const tagText = tag => { const element = xmlDoc.getElementsByTagName(tag)[0]; return element ? element.textContent.trim() : ''; };
    const out = [];
    const series = tagText('Series'), volume = tagText('Volume'), number = tagText('Number'), title = tagText('Title');
    const volumeNum = volume.replace(/^0+/, '');
    if (series) out.push(series);
    if (volumeNum) out.push('v' + volumeNum);   // '00' and '0' mean no volume, not v0
    if (number) out.push('#' + number);
    if (title) out.push(title);
    const rows = [];
    for (const [tag, label] of [['Series', 'Series'], ['Volume', 'Volume'], ['Number', 'Number'],
      ['Title', 'Title'], ['Writer', 'Writer'], ['Penciller', 'Art'], ['Inker', 'Inks'],
      ['Colorist', 'Colors'], ['Publisher', 'Publisher'], ['Year', 'Year'], ['Genre', 'Genre'],
      ['Manga', 'Manga'], ['Summary', 'Summary']]) {
      const value = tag === 'Volume' ? volumeNum : tagText(tag);
      if (value) rows.push([label, value]);
    }
    const mangaValue = tagText('Manga').toLowerCase();
    return { title: out.join(' ') || null, rows,
      dirHint: mangaValue.startsWith('yes') ? 'rtl' : mangaValue === 'no' ? 'ltr' : null };
  } catch { return null; }
}

async function readComicInfo(blob) {
  try { return comicInfoFromText(await blob.text()); }
  catch { return null; }
}
const setInfo = (facade, info) => {
  if (!info) return;
  facade.comicTitle = info.title;
  facade.comicInfo = info.rows;
  facade.dirHint = info.dirHint || null;
};

// ---------- epub page order: spine order beats central-directory order ----------

const dirName = path => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
function epubPath(base, href) {
  href = (href || '').split('#')[0].split('?')[0];
  try { href = decodeURIComponent(href); } catch { }
  const parts = [];
  for (const part of ((base ? base + '/' : '') + href).split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') parts.pop(); else parts.push(part);
  }
  return parts.join('/');
}
const localEls = (root, name) => {
  const out = [];
  for (const element of root.getElementsByTagName('*')) if (element.localName === name) out.push(element);
  return out;
};
const metaText = (root, name) => {
  const element = localEls(root, name)[0];
  return element ? element.textContent.trim() : '';
};
async function epubOrder(file, names) {
  try {
    const entries = await zipEntries(file);
    const entryIndex = new Map();
    entries.forEach((entry, idx) => { if (!entryIndex.has(entry.name)) entryIndex.set(entry.name, idx); });
    const zip = new ZipArchive(file, entries);
    const read = async name => {
      const idx = entryIndex.get(name);
      return idx == null ? '' : await zip.blob(idx).then(blob => blob.text());
    };
    if ((await read('mimetype')).trim() !== 'application/epub+zip') return null;
    const container = new DOMParser().parseFromString(await read('META-INF/container.xml'), 'application/xml');
    const rootfile = localEls(container, 'rootfile')[0];
    const opfPath = rootfile ? epubPath('', rootfile.getAttribute('full-path')) : '';
    if (!opfPath) return null;
    const opf = new DOMParser().parseFromString(await read(opfPath), 'application/xml');
    const opfDir = dirName(opfPath);
    const manifest = new Map();
    for (const item of localEls(opf, 'item')) {
      const id = item.getAttribute('id'), href = item.getAttribute('href');
      if (id && href) manifest.set(id, {
        path: epubPath(opfDir, href),
        type: item.getAttribute('media-type') || '',
      });
    }
    const imgIndex = new Map();
    names.forEach((name, idx) => { if (!imgIndex.has(name)) imgIndex.set(name, idx); });
    const order = [], used = new Set();
    const addPath = path => {
      const idx = imgIndex.get(path);
      if (idx != null && !used.has(idx)) { used.add(idx); order.push(idx); }
    };
    const spine = localEls(opf, 'spine')[0];
    if (!spine) return null;
    for (const itemRef of localEls(spine, 'itemref')) {
      if ((itemRef.getAttribute('linear') || 'yes').toLowerCase() === 'no') continue;
      const item = manifest.get(itemRef.getAttribute('idref'));
      if (!item) continue;
      const ext = extOf(item.path);
      if (item.type.startsWith('image/') || IMG_EXTS.has(ext)) { addPath(item.path); continue; }
      if (!/html|xml/.test(item.type) && !/\.x?html?$/.test(ext)) continue;
      const text = await read(item.path);
      if (!text) continue;
      const htmlDoc = new DOMParser().parseFromString(text, 'text/html');
      const directory = dirName(item.path);
      for (const imgEl of htmlDoc.querySelectorAll('img[src], image')) {
        const href = imgEl.localName === 'img' ? imgEl.getAttribute('src') :
          imgEl.getAttribute('href') || imgEl.getAttribute('xlink:href') ||
          (imgEl.getAttributeNS ? imgEl.getAttributeNS('http://www.w3.org/1999/xlink', 'href') : '');
        if (href) addPath(epubPath(directory, href));
      }
    }
    if (!order.length) return null;
    const title = metaText(opf, 'title'), creator = metaText(opf, 'creator');
    const rows = [];
    if (title) rows.push(['Title', title]);
    if (creator) rows.push(['Creator', creator]);
    const progression = (spine.getAttribute('page-progression-direction') || '').toLowerCase();
    return { order, title: title || null, rows,
      dirHint: progression === 'rtl' ? 'rtl' : progression === 'ltr' ? 'ltr' : null };
  } catch { return null; }
}
function reorderFacade(base, order, meta) {
  const out = {
    names: order.map(idx => base.names[idx]),
    getBlob: idx => base.getBlob(order[idx]),
    close: base.close,
    head: base.head ? (idx, limit) => base.head(order[idx], limit) : null,
    decodeBitmap: base.decodeBitmap ? (idx, options) => base.decodeBitmap(order[idx], options) : null,
  };
  for (const key of ['comicTitle', 'comicInfo', 'dirHint', 'indexConcurrency']) if (base[key]) out[key] = base[key];
  if (meta.title) out.comicTitle = meta.title;
  if (meta.rows.length) out.comicInfo = meta.rows;
  if (meta.dirHint) out.dirHint = meta.dirHint;
  return out;
}

// ---------- image header sniffing: w/h without decoding the whole page ----------

export async function imageSize(blob) {
  const head = new Uint8Array(await blob.slice(0, 262144).arrayBuffer());
  const dataView = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const readBE16 = offset => dataView.getUint16(offset), readBE32 = offset => dataView.getUint32(offset);
  const readLE16 = offset => dataView.getUint16(offset, true), readLE32 = offset => dataView.getUint32(offset, true);
  if (head.length < 32) return null;
  if (readBE32(0) === 0x89504e47) return { w: readBE32(16), h: readBE32(20) };                  // png
  if (readBE32(0) === 0x47494638) return { w: readLE16(6), h: readLE16(8) };                  // gif
  if (readBE16(0) === 0x424d) return { w: readLE32(18), h: Math.abs(dataView.getInt32(22, true)) }; // bmp
  if (readBE32(0) === 0x52494646 && readBE32(8) === 0x57454250) {                          // webp
    const chunkType = readBE32(12);
    if (chunkType === 0x56503820) return { w: readLE16(26) & 0x3fff, h: readLE16(28) & 0x3fff };
    if (chunkType === 0x5650384c) {
      return { w: 1 + (((head[22] & 0x3f) << 8) | head[21]),
               h: 1 + (((head[24] & 0xf) << 10) | (head[23] << 2) | ((head[22] & 0xc0) >> 6)) };
    }
    if (chunkType === 0x56503858) return {
      w: 1 + (head[24] | head[25] << 8 | head[26] << 16),
      h: 1 + (head[27] | head[28] << 8 | head[29] << 16) };
  }
  if (readBE16(0) === 0xffd8) {                                                        // jpeg
    let offset = 2, orientation = 1;
    const exifOrientation = exifOffset => {
      try {
        if (readBE32(exifOffset) !== 0x45786966 || head[exifOffset + 4] || head[exifOffset + 5]) return 1;
        const tiffPos = exifOffset + 6;
        if (tiffPos + 8 > head.length) return 1;
        const littleEndian = head[tiffPos] === 0x49;
        if (!(littleEndian || head[tiffPos] === 0x4d) || dataView.getUint16(tiffPos + 2, littleEndian) !== 42) return 1;
        const ifdPos = tiffPos + dataView.getUint32(tiffPos + 4, littleEndian);
        if (ifdPos + 2 > head.length) return 1;
        const count = dataView.getUint16(ifdPos, littleEndian);
        for (let idx = 0; idx < count; idx++) {
          const entryPos = ifdPos + 2 + idx * 12;
          if (entryPos + 12 > head.length) break;
          if (dataView.getUint16(entryPos, littleEndian) === 274 && dataView.getUint16(entryPos + 2, littleEndian) === 3 &&
              dataView.getUint32(entryPos + 4, littleEndian) >= 1) {
            const value = dataView.getUint16(entryPos + 8, littleEndian);
            return value >= 1 && value <= 8 ? value : 1;
          }
        }
      } catch { }
      return 1;
    };
    let frame = null;
    while (offset + 9 < head.length) {
      if (head[offset] !== 0xff) { offset++; continue; }
      while (offset + 1 < head.length && head[offset + 1] === 0xff) offset++;
      const marker = head[offset + 1];
      if (marker === 0xda) break;
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue; }
      const segLen = readBE16(offset + 2);
      if (segLen < 2 || offset + 2 + segLen > head.length) break;
      if (marker === 0xe1 && segLen >= 8 && readBE32(offset + 4) === 0x45786966 &&
          !head[offset + 8] && !head[offset + 9]) orientation = exifOrientation(offset + 4);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc && segLen >= 7 && !frame)
        frame = { w: readBE16(offset + 7), h: readBE16(offset + 5) };
      offset += 2 + segLen;
    }
    if (frame) {
      let { w: width, h: height } = frame;
      if (orientation >= 5 && orientation <= 8) [width, height] = [height, width];
      return { w: width, h: height, exif: orientation };
    }
  }
  const isoDims = isobmffDims(head, dataView);
  if (isoDims) return isoDims;
  const tiff = tiffDims(head, dataView);
  if (tiff) return tiff;
  return null;  // oddballs: caller falls back to a full decode
}

// ISOBMFF (avif, heic): meta > iprp > ipco > ispe carries the stored pixel
// dims, so avif pages do not need a full decode just to measure them
function isobmffDims(head, dataView) {
  if (head.length < 16 || dataView.getUint32(4) !== 0x66747970) return null;   // 'ftyp'
  const readBE32 = offset => dataView.getUint32(offset);
  let largestDims = null;
  const walk = (start, end, visitBox) => {
    let offset = start;
    while (offset + 8 <= end) {
      let size = readBE32(offset), headerLen = 8;
      if (size === 1) { if (offset + 16 > end) return; size = Number(dataView.getBigUint64(offset + 8)); headerLen = 16; }
      else if (size === 0) size = end - offset;
      if (size < headerLen || offset + size > end) return;
      visitBox(readBE32(offset + 4), offset + headerLen, offset + size);
      offset += size;
    }
  };
  const ispeBox = (boxType, contentStart, contentEnd) => {
    if (contentEnd - contentStart < 12) return;
    const width = readBE32(contentStart + 4), height = readBE32(contentStart + 8);
    if (width > 0 && height > 0 && width < 100000 && height < 100000 && (!largestDims || width * height > largestDims.w * largestDims.h))
      largestDims = { w: width, h: height };
  };
  walk(0, head.length, (boxType, contentStart, contentEnd) => {
    if (boxType !== 0x6d657461) return;                    // 'meta' is a FullBox
    walk(contentStart + 4, contentEnd, (innerType, innerStart, innerEnd) => {
      if (innerType !== 0x69707270) return;                // 'iprp'
      walk(innerStart, innerEnd, (deepType, deepStart, deepEnd) => {
        if (deepType === 0x6970636f) walk(deepStart, deepEnd, ispeBox);  // 'ipco'
      });
    });
  });
  return largestDims;
}

// TIFF: II*/MM* magic, then the IFD's ImageWidth (256) / ImageLength (257)
// entries; single SHORT or LONG values only, anything else falls through
function tiffDims(head, dataView) {
  const littleEndian = head[0] === 0x49 && head[1] === 0x49;   // 'II'
  if (!(littleEndian || (head[0] === 0x4d && head[1] === 0x4d))) return null;  // 'MM'
  if (head.length < 8 || dataView.getUint16(2, littleEndian) !== 42) return null;
  const ifdPos = dataView.getUint32(4, littleEndian);
  if (ifdPos + 2 > head.length) return null;
  const count = dataView.getUint16(ifdPos, littleEndian);
  let width = 0, height = 0;
  for (let idx = 0; idx < count && idx < 512; idx++) {
    const entryPos = ifdPos + 2 + idx * 12;
    if (entryPos + 12 > head.length) break;
    if (dataView.getUint32(entryPos + 4, littleEndian) !== 1) continue;    // single value only
    const type = dataView.getUint16(entryPos + 2, littleEndian);
    const value = type === 3 ? dataView.getUint16(entryPos + 8, littleEndian)
      : type === 4 ? dataView.getUint32(entryPos + 8, littleEndian) : 0;
    if (!value) continue;
    if (dataView.getUint16(entryPos, littleEndian) === 256) width = value;
    else if (dataView.getUint16(entryPos, littleEndian) === 257) height = value;
    if (width && height) break;
  }
  return width > 0 && height > 0 ? { w: width, h: height } : null;
}

// ---------- zip: a module worker owns the file so inflate and ZipCrypto
// decryption never run on the main thread ----------

class ZipWorker {
  constructor() {
    this.worker = new Worker('js/zipworker.js', { type: 'module' });
    this.nextId = 0;
    this.pending = new Map();
    this.openResolve = this.openReject = null;
    this.worker.onmessage = ({ data: message }) => this.recv(message);
    this.worker.onerror = () => this.fail(new Error('Zip worker failed'));
  }
  fail(error) {
    for (const request of this.pending.values()) request.reject(error);
    this.pending.clear();
    if (this.openReject) { const reject = this.openReject; this.openResolve = null; this.openReject = null; reject(error); }
  }
  recv(message) {
    if (message.type === 'ready') {
      if (this.openResolve) { const resolve = this.openResolve; this.openResolve = null; this.openReject = null; resolve(message); }
    } else if (message.type === 'password') {
      if (this.openReject) { const reject = this.openReject; this.openResolve = null; this.openReject = null; reject(Object.assign(new Error('NEED_PASSWORD'), { needPassword: true })); }
    } else if (message.type === 'data') {
      const request = this.pending.get(message.requestId);
      if (request) { this.pending.delete(message.requestId); request.resolve(message.blob || new Blob([message.buffer])); }
    } else if (message.type === 'bitmap') {
      const request = this.pending.get(message.requestId);
      if (request) { this.pending.delete(message.requestId); request.resolve(message.bitmap); }
    } else if (message.type === 'error') {
      if (message.requestId == null) { this.fail(new Error(message.message)); return; }
      const request = this.pending.get(message.requestId);
      if (request) {
        this.pending.delete(message.requestId);
        request.reject(Object.assign(new Error(message.message), {
          workerUnsupported: !!message.unsupported, workerCapability: !!message.capability,
        }));
      }
    }
  }
  open(file) {
    return new Promise((resolve, reject) => {
      this.openResolve = resolve; this.openReject = reject;
      this.worker.postMessage({ type: 'open', file });
    });
  }
  password(password) {
    return new Promise((resolve, reject) => {
      this.openResolve = resolve; this.openReject = reject;
      this.worker.postMessage({ type: 'password', password });
    });
  }
  call(message) {
    return new Promise((resolve, reject) => {
      const requestId = ++this.nextId;
      this.pending.set(requestId, { resolve, reject });
      this.worker.postMessage({ ...message, requestId });
    });
  }
  head(idx, limit) { return this.call({ type: 'head', index: idx, limit }); }
  blob(idx) { return this.call({ type: 'blob', index: idx }); }
  bitmap(idx, options) { return this.call({ type: 'bitmap', index: idx, ...options }); }
  close() {
    this.fail(new Error('Archive closed'));
    this.worker.terminate();
  }
}

async function openZip(file) {
  const worker = new ZipWorker();
  let ready;
  try {
    ready = await worker.open(file);
  } catch (error) {
    if (!error.needPassword) { worker.close(); throw error; }
    let badPassword = false;
    for (;;) {
      const password = await ask({
        title: 'Password protected',
        hint: badPassword ? 'Wrong password. Try again' : 'This archive needs a password',
        type: 'password', ok: 'Unlock',
      });
      if (password == null) { worker.close(); throw new Error('Password required'); }
      try { ready = await worker.password(password); break; }
      catch (passwordError) {
        if (!/wrong password/i.test(passwordError.message)) { worker.close(); throw passwordError; }
        badPassword = true;
      }
    }
  }
  const facade = makeFacade(ready.names, idx => worker.blob(idx), () => worker.close(),
    (idx, limit) => worker.head(idx, limit));
  let bitmapOk = true;
  facade.decodeBitmap = async (idx, options) => {
    if (!bitmapOk) throw Object.assign(new Error('Worker bitmap decode unsupported'), { workerUnsupported: true });
    try { return await worker.bitmap(idx, options); }
    catch (error) {
      if (error.workerCapability) bitmapOk = false;
      throw error;
    }
  };
  facade.indexConcurrency = 4;
  if (ready.infoText) setInfo(facade, comicInfoFromText(ready.infoText));
  const epub = /\.epub$/i.test(file.name || '') ? await epubOrder(file, facade.names) : null;
  return epub ? reorderFacade(facade, epub.order, epub) : facade;
}

// ---------- rar/7z/tar via libarchive.js wasm (lazy, runs in a worker) ----------

class RarArchive {
  constructor(reader, items) {
    this.reader = reader;
    this.items = items;
    this.names = items.map(item => item.name);
    this.closed = false;
    this.closeRejects = new Set();
  }
  async blob(idx) {
    if (this.closed) throw new Error('Archive closed');
    let rejectPending = null;
    const closing = new Promise((_, reject) => { rejectPending = reject; });
    this.closeRejects.add(rejectPending);
    try { return await Promise.race([this.items[idx].contentFile.extract(), closing]); }
    finally { this.closeRejects.delete(rejectPending); }
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    for (const reject of this.closeRejects) reject(new Error('Archive closed'));
    this.closeRejects.clear();
    const result = this.reader.close();
    if (result && result.catch) result.catch(() => { });
  }
}

let _libarchive = null;
async function openRar(file) {
  if (!_libarchive) {
    const loading = (async () => {
      const { Archive } = await import(LIBARCHIVE_URL);
      Archive.init();
      return Archive;
    })();
    _libarchive = loading;
    // a cached rejection would fail every later archive until reload
    loading.catch(() => { if (_libarchive === loading) _libarchive = null; });
  }
  const Archive = await _libarchive;
  const reader = await Archive.open(file);
  try {
    if (await reader.hasEncryptedData())
      throw new Error('Encrypted rar and 7z archives are not supported');
    const files = (await reader.getFilesArray())
      .map(item => ({ name: (item.path + item.file.name).replace(/\\/g, '/'), contentFile: item.file }));
    const infoItem = files.find(item => /(^|\/)comicinfo\.xml$/i.test(item.name));
    const items = files
      .filter(item => !isJunk(item.name) && !isUnsafe(item.name) && IMG_EXTS.has(extOf(item.name)))
      .sort((a, b) => natcmp(a.name, b.name));
    const archive = new RarArchive(reader, items);
    if (infoItem) archive.info = infoItem.contentFile;
    return archive;
  } catch (error) {
    reader.close().catch(() => { });
    throw error;
  }
}

// ---------- archive facade ----------


export async function openArchive(file) {
  if (!file.size) throw new Error('Not a supported comic archive');
  const headBytes = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  if (headBytes[0] === 0x50 && headBytes[1] === 0x4b) {              // PK
    return await openZip(file);
  } else if (headBytes[0] === 0x25 && headBytes[1] === 0x50 && headBytes[2] === 0x44 && headBytes[3] === 0x46) { // %PDF
    const archive = await openPdf(file);
    if (!archive.names.length) { archive.close(); throw new Error('No pages in this PDF'); }
    return archive;
  }
  // rar, 7z, tar and friends: libarchive sniffs the real format itself
  let rar;
  try { rar = await openRar(file); }
  catch (error) {
    // encryption errors are user-facing; anything else means the file
    // was never a rar/7z/tar to begin with
    throw /password|unlock|encrypted rar/i.test(error.message)
      ? error : new Error('Not a supported comic archive');
  }
  if (!rar.names.length) { rar.close(); throw new Error('No images found in archive'); }
  const facade = makeFacade(rar.names, idx => rar.blob(idx), () => rar.close());
  facade.indexConcurrency = 2;
  if (rar.info) setInfo(facade, await rar.info.extract().then(readComicInfo).catch(() => null));
  return facade;
}

// ---------- pdf via pdf.js (lazy, range-reads the blob url) ----------

let _pdfjs = null;
const PDF_MAX_SCALE = 8;
async function openPdf(file) {
  if (!_pdfjs) {
    const loading = (async () => {
      const lib = await import(PDFJS_URL);
      lib.GlobalWorkerOptions.workerSrc = PDFWORKER_URL;
      return lib;
    })();
    _pdfjs = loading;
    loading.catch(() => { if (_pdfjs === loading) _pdfjs = null; });
  }
  const lib = await _pdfjs;
  const url = URL.createObjectURL(file);
  let pdfDoc, passwordCancelled = false;
  try {
    const task = lib.getDocument({
      url,
      cMapUrl: PDFRES_URL + 'cmaps/',
      cMapPacked: true,
      standardFontDataUrl: PDFRES_URL + 'standard_fonts/',
    });
    task.onPassword = (update, reason) => {
      const badPassword = lib.PasswordResponses && reason === lib.PasswordResponses.INCORRECT_PASSWORD;
      ask({
        title: 'Password protected',
        hint: badPassword ? 'Wrong password. Try again' : 'This PDF needs a password',
        type: 'password', ok: 'Unlock',
      }).then(password => {
        if (password == null) { passwordCancelled = true; task.destroy().catch(() => { }); }
        else update(password);
      });
    };
    pdfDoc = await task.promise;
  } catch (error) {
    URL.revokeObjectURL(url);
    throw passwordCancelled ? new Error('Password required') : error;
  }
  const names = Array.from({ length: pdfDoc.numPages }, (_, idx) => `page ${idx + 1}`);
  const comicInfo = [];
  try {
    const { info } = await pdfDoc.getMetadata();
    for (const [key, label] of [['Title', 'Title'], ['Author', 'Author'], ['Subject', 'Subject']]) {
      const value = info && typeof info[key] === 'string' ? info[key].trim() : '';
      if (value) comicInfo.push([label, value]);
    }
  } catch { }
  const dimsCache = new Map();
  // Page proxies pin worker-side resources, so keep a small LRU and destroy
  // evicted pages; a page with a render or measure in flight is never evicted
  const pageCache = new Map(), inflight = new Set(), PAGE_CACHE_CAP = 16;
  const getPage = idx => {
    let pageProxy = pageCache.get(idx);
    if (pageProxy) { pageCache.delete(idx); pageCache.set(idx, pageProxy); return pageProxy; }
    pageProxy = pdfDoc.getPage(idx + 1);
    pageCache.set(idx, pageProxy);
    for (const key of pageCache.keys()) {
      if (pageCache.size <= PAGE_CACHE_CAP) break;
      if (key === idx || inflight.has(key)) continue;
      const evicted = pageCache.get(key);
      pageCache.delete(key);
      evicted.then(page => page.destroy && page.destroy()).catch(() => { });
    }
    return pageProxy;
  };
  return {
    names, comicInfo, vector: true, vectorMaxScale: PDF_MAX_SCALE,
    pageDims: async idx => {
      if (!dimsCache.has(idx)) {
        inflight.add(idx);
        try {
          const pageProxy = await getPage(idx);
          const viewport = pageProxy.getViewport({ scale: 1 });
          dimsCache.set(idx, { w: Math.round(viewport.width), h: Math.round(viewport.height) });
        } finally { inflight.delete(idx); }
      }
      return dimsCache.get(idx);
    },
    bitmap: async (idx, targetWidth) => {
      inflight.add(idx);
      try {
        const pageProxy = await getPage(idx);
        const viewport = pageProxy.getViewport({ scale: 1 });
        const scale = Math.min(PDF_MAX_SCALE, targetWidth / viewport.width,
          MAX_DECODE_SIDE / viewport.width, MAX_DECODE_SIDE / viewport.height);
        const scaledViewport = pageProxy.getViewport({ scale });
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(scaledViewport.width); canvas.height = Math.round(scaledViewport.height);
        await pageProxy.render({ canvasContext: canvas.getContext('2d'), viewport: scaledViewport }).promise;
        pageProxy.cleanup();
        return canvas;
      } finally { inflight.delete(idx); }
    },
    close() { pdfDoc.destroy(); URL.revokeObjectURL(url); },
  };
}

function makeFacade(names, blobFn, close, headFn) {
  if (!names.length) throw new Error('No images found in archive');
  const blobCache = new Map();
  let blobBytes = 0;
  const lowMem = (navigator.deviceMemory || 4) < 4;
  const byteCap = (lowMem ? 48 : 96) * 1024 * 1024;
  const countCap = lowMem ? 16 : BLOB_LRU;
  const drop = key => {
    const promise = blobCache.get(key);
    if (promise && promise.counted) blobBytes = Math.max(0, blobBytes - (promise.size || 0));
    blobCache.delete(key);
  };
  const enforce = () => {
    while (blobCache.size > countCap || blobBytes > byteCap) {
      const key = blobCache.keys().next().value;
      if (key == null) break;
      drop(key);
    }
  };
  const getBlob = idx => {
    let promise = blobCache.get(idx);
    if (!promise) {
      promise = blobFn(idx);
      blobCache.set(idx, promise);
      promise.then(blob => {
        if (blobCache.get(idx) !== promise) return;
        promise.size = blob && blob.size || 0;
        promise.counted = true;
        blobBytes += promise.size;
        enforce();
      }, () => { if (blobCache.get(idx) === promise) drop(idx); });
      enforce();
    } else {
      blobCache.delete(idx); blobCache.set(idx, promise);
    }
    return promise;
  };
  return { names, getBlob, close, head: headFn || null };
}
