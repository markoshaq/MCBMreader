// zipworker.js - module worker: owns the zip file so inflate and decrypt
// never touch the main thread. Protocol:
//   main -> {type:'open', file}            worker -> {type:'password'} or
//           {type:'password', pw}          {type:'ready', names, infoText}
//   main -> {type:'head', id, i, n}        worker -> {type:'data', id, buf}
//   main -> {type:'blob', id, i}           worker -> {type:'data', id, buf}
//   any error                              worker -> {type:'error', id, message}
import { zipEntries, ZipArchive, ZipCipher, IMG_EXTS, extOf, isJunk, isUnsafe } from './zipcore.js';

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
  if (images.some(e => e.aes))
    throw new Error('AES-encrypted archives are not supported');
  const bad = images.find(e => e.method !== 0 && e.method !== 8);
  if (bad) throw new Error(`Unsupported compression method ${bad.method}`);
  const enc = images.find(e => e.flags & 1);
  if (enc) {
    if (pw == null) return 'password';
    const cipher = new ZipCipher(new TextEncoder().encode(pw));
    // verify the check byte on the first encrypted entry so a wrong
    // password fails once here instead of per page
    const { e, raw } = await new ZipArchive(file, images).dataRange(images.indexOf(enc));
    const head12 = new Uint8Array(await raw.slice(0, 12).arrayBuffer());
    const { check } = cipher.decrypt(head12);
    const want = (e.flags & 8) ? (e.mtime >>> 8) & 0xff : (e.crc >>> 24) & 0xff;
    if (check !== want) throw new Error('Wrong password');
    z = new ZipArchive(file, images, cipher);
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
      const buf = await blob.arrayBuffer();
      reply({ type: 'data', id: m.id, buf }, [buf]);
    }
  } catch (e) {
    reply({ type: 'error', id: m.id, message: e.message });
  }
};
