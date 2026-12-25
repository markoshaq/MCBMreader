// zipworker.js - module worker: owns the zip file so inflate and decrypt
// never touch the main thread. Protocol:
//   main -> {type:'open', file}            worker -> {type:'password'} or
//           {type:'password', pw}          {type:'ready', names, infoText}
//   main -> {type:'head', id, i, n}        worker -> {type:'data', id, buf}
//   main -> {type:'blob', id, i}           worker -> {type:'data', id, buf}
//   main -> {type:'bitmap', id, i, ...}    worker -> {type:'bitmap', id, bitmap}
//   any error                              worker -> {type:'error', id, message}
import { zipEntries, ZipArchive, ZipCipher, AesCipher, IMG_EXTS, extOf, isJunk, isUnsafe } from './zipcore.js';

let z = null, imgs = [], infoText = null, file = null;
// head requests serialize (they are background indexing); blob requests
// are page turns and run immediately, ahead of any queued heads
const headQ = [];
let headBusy = false;

function runHead(job) {
  return new Promise((res, rej) => {
    headQ.push({ job, res, rej });
    pumpHeads();
  });
}
async function pumpHeads() {
  if (headBusy) return;
  headBusy = true;
  while (headQ.length) {
    const { job, res, rej } = headQ.shift();
    try { res(await job()); } catch (e) { rej(e); }
  }
  headBusy = false;
}

async function open(f, pw) {
  file = f;
  const entries = await zipEntries(file);
  const images = entries.filter(e =>
    !isJunk(e.name) && !isUnsafe(e.name) && IMG_EXTS.has(extOf(e.name)));
  if (!images.length) throw new Error('No images found in archive');
  const bad = images.find(e => e.method !== 0 && e.method !== 8);
  if (bad) throw new Error(`Unsupported compression method ${bad.method}`);
  const enc = images.find(e => e.flags & 1);
  if (enc) {
    if (pw == null) return 'password';
    const pwBytes = new TextEncoder().encode(pw);
    // verify each encryption scheme present so a wrong password fails once
    // here instead of per page: ZipCrypto has a check byte, AES a verifier
    const probe = new ZipArchive(file, images);
    const aesCipher = new AesCipher(pwBytes), zipCipher = new ZipCipher(pwBytes);
    const { e, raw } = await probe.dataRange(images.indexOf(enc));
    if (e.aes) {
      const head = new Uint8Array(await raw.slice(0, 18).arrayBuffer());
      if (!(await aesCipher.verify(head, e.aes))) throw new Error('Wrong password');
    } else {
      const head12 = new Uint8Array(await raw.slice(0, 12).arrayBuffer());
      const { check } = zipCipher.decrypt(head12);
      const want = (e.flags & 8) ? (e.mtime >>> 8) & 0xff : (e.crc >>> 24) & 0xff;
      if (check !== want) throw new Error('Wrong password');
    }
    z = new ZipArchive(file, images, zipCipher, aesCipher);
  } else {
    z = new ZipArchive(file, images);
  }
  imgs = images;
  const infoE = entries.find(e => /(^|\/)comicinfo\.xml$/i.test(e.name));
  if (infoE) {
    const zi = new ZipArchive(file, [infoE], z.cipher);
    infoText = await zi.blob(0).then(b => b.text()).catch(() => null);
  }
  return 'ready';
}

self.onmessage = async ({ data: m }) => {
  const reply = (o, tr) => self.postMessage(o, tr || []);
  try {
    if (m.type === 'open') {
      const r = await open(m.file, m.pw);
      if (r === 'password') reply({ type: 'password' });
      else reply({ type: 'ready', names: imgs.map(e => e.name), infoText });
    } else if (m.type === 'password') {
      const r = await open(file, m.pw);
      if (r === 'password') reply({ type: 'password' });
      else reply({ type: 'ready', names: imgs.map(e => e.name), infoText });
    } else if (m.type === 'head') {
      runHead(async () => {
        const blob = await z.head(m.i, m.n);
        return await blob.slice(0, m.n).arrayBuffer();
      }).then(buf => reply({ type: 'data', id: m.id, buf }, [buf]))
        .catch(e => reply({ type: 'error', id: m.id, message: e.message }));
    } else if (m.type === 'blob') {
      const blob = await z.blob(m.i);
      reply({ type: 'data', id: m.id, blob });
    } else if (m.type === 'bitmap') {
      if (typeof createImageBitmap !== 'function') {
        reply({ type: 'error', id: m.id, message: 'Worker bitmap decode unsupported',
          unsupported: true, capability: true });
        return;
      }
      let blob;
      try { blob = await z.blob(m.i); }
      catch (e) { reply({ type: 'error', id: m.id, message: e.message }); return; }
      const opts = { resizeWidth: m.rw, resizeHeight: m.rh, resizeQuality: m.fast ? 'low' : 'high' };
      try {
        let bmp;
        try {
          bmp = m.crop ? await createImageBitmap(blob, m.sx, m.sy, m.sw, m.sh, opts)
            : await createImageBitmap(blob, opts);
        } catch {
          bmp = m.crop ? await createImageBitmap(blob, m.sx, m.sy, m.sw, m.sh)
            : await createImageBitmap(blob);
        }
        if (bmp.width !== m.rw || bmp.height !== m.rh) {
          if (typeof OffscreenCanvas !== 'function') {
            bmp.close();
            throw new Error('Worker bitmap resize unsupported');
          }
          const cv = new OffscreenCanvas(m.rw, m.rh);
          const ctx = cv.getContext('2d');
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = m.fast ? 'low' : 'high';
          let sx = 0, sy = 0, sw = bmp.width, sh = bmp.height;
          if (m.crop) {
            const cropped = bmp.width === m.sw && bmp.height === m.sh;
            if (!cropped) { sx = m.sx; sy = m.sy; }
            sw = m.sw; sh = m.sh;
          }
          ctx.drawImage(bmp, sx, sy, sw, sh, 0, 0, cv.width, cv.height);
          bmp.close();
          bmp = cv.transferToImageBitmap();
        }
        reply({ type: 'bitmap', id: m.id, bitmap: bmp }, [bmp]);
      } catch (e) {
        reply({ type: 'error', id: m.id, message: e.message, unsupported: true,
          capability: /^Worker bitmap/.test(e.message || '') });
      }
    }
  } catch (e) {
    reply({ type: 'error', id: m.id, message: e.message });
  }
};
