// zipworker.js - module worker: owns the zip file so inflate and decrypt
// never touch the main thread. Protocol:
//   main -> {type:'open', file}                 worker -> {type:'password'} or
//           {type:'password', password}         {type:'ready', names, infoText}
//   main -> {type:'head', requestId, index, limit}   worker -> {type:'data', requestId, buffer}
//   main -> {type:'blob', requestId, index}     worker -> {type:'data', requestId, buffer}
//   main -> {type:'bitmap', requestId, index, ...}  worker -> {type:'bitmap', requestId, bitmap}
//   any error                                   worker -> {type:'error', requestId, message}
import { zipEntries, ZipArchive, ZipCipher, AesCipher, IMG_EXTS, extOf, isJunk, isUnsafe } from './zipcore.js';

let zip = null, images = [], infoText = null, file = null;
// head requests serialize (they are background indexing); blob requests
// are page turns and run immediately, ahead of any queued heads
const headQ = [];
let headBusy = false;

function runHead(job) {
  return new Promise((resolve, reject) => {
    headQ.push({ job, resolve, reject });
    pumpHeads();
  });
}
async function pumpHeads() {
  if (headBusy) return;
  headBusy = true;
  while (headQ.length) {
    const { job, resolve, reject } = headQ.shift();
    try { resolve(await job()); } catch (error) { reject(error); }
  }
  headBusy = false;
}

async function open(srcFile, password) {
  file = srcFile;
  const entries = await zipEntries(file);
  const imageEntries = entries.filter(entry =>
    !isJunk(entry.name) && !isUnsafe(entry.name) && IMG_EXTS.has(extOf(entry.name)));
  if (!imageEntries.length) throw new Error('No images found in archive');
  const badEntry = imageEntries.find(entry => entry.method !== 0 && entry.method !== 8);
  if (badEntry) throw new Error(`Unsupported compression method ${badEntry.method}`);
  const encrypted = imageEntries.find(entry => entry.flags & 1);
  if (encrypted) {
    if (password == null) return 'password';
    const passwordBytes = new TextEncoder().encode(password);
    // verify each encryption scheme present so a wrong password fails once
    // here instead of per page: ZipCrypto has a check byte, AES a verifier
    const probeZip = new ZipArchive(file, imageEntries);
    const aesCipher = new AesCipher(passwordBytes), zipCipher = new ZipCipher(passwordBytes);
    const { entry: encEntry, rawBlob } = await probeZip.dataRange(imageEntries.indexOf(encrypted));
    if (encEntry.aesStrength) {
      const aesHead = new Uint8Array(await rawBlob.slice(0, 18).arrayBuffer());
      if (!(await aesCipher.verify(aesHead, encEntry.aesStrength))) throw new Error('Wrong password');
    } else {
      const zipHead = new Uint8Array(await rawBlob.slice(0, 12).arrayBuffer());
      const { check } = zipCipher.decrypt(zipHead);
      const expected = (encEntry.flags & 8) ? (encEntry.mtime >>> 8) & 0xff : (encEntry.crc >>> 24) & 0xff;
      if (check !== expected) throw new Error('Wrong password');
    }
    zip = new ZipArchive(file, imageEntries, zipCipher, aesCipher);
  } else {
    zip = new ZipArchive(file, imageEntries);
  }
  images = imageEntries;
  const infoEntry = entries.find(entry => /(^|\/)comicinfo\.xml$/i.test(entry.name));
  if (infoEntry) {
    const infoZip = new ZipArchive(file, [infoEntry], zip.cipher, zip.aesCipher);
    infoText = await infoZip.blob(0).then(blob => blob.text()).catch(() => null);
  }
  return 'ready';
}

self.onmessage = async ({ data: message }) => {
  const reply = (payload, transfer) => self.postMessage(payload, transfer || []);
  try {
    if (message.type === 'open') {
      const opened = await open(message.file, message.password);
      if (opened === 'password') reply({ type: 'password' });
      else reply({ type: 'ready', names: images.map(entry => entry.name), infoText });
    } else if (message.type === 'password') {
      const opened = await open(file, message.password);
      if (opened === 'password') reply({ type: 'password' });
      else reply({ type: 'ready', names: images.map(entry => entry.name), infoText });
    } else if (message.type === 'head') {
      runHead(async () => {
        const blob = await zip.head(message.index, message.limit);
        return await blob.slice(0, message.limit).arrayBuffer();
      }).then(buffer => reply({ type: 'data', requestId: message.requestId, buffer }, [buffer]))
        .catch(error => reply({ type: 'error', requestId: message.requestId, message: error.message }));
    } else if (message.type === 'blob') {
      const blob = await zip.blob(message.index);
      reply({ type: 'data', requestId: message.requestId, blob });
    } else if (message.type === 'bitmap') {
      if (typeof createImageBitmap !== 'function') {
        reply({ type: 'error', requestId: message.requestId, message: 'Worker bitmap decode unsupported',
          unsupported: true, capability: true });
        return;
      }
      let blob;
      try { blob = await zip.blob(message.index); }
      catch (error) { reply({ type: 'error', requestId: message.requestId, message: error.message }); return; }
      const options = { resizeWidth: message.renderWidth, resizeHeight: message.renderHeight, resizeQuality: message.lowQuality ? 'low' : 'high' };
      try {
        let bitmap;
        try {
          bitmap = message.hasCrop ? await createImageBitmap(blob, message.srcX, message.srcY, message.srcWidth, message.srcHeight, options)
            : await createImageBitmap(blob, options);
        } catch {
          bitmap = message.hasCrop ? await createImageBitmap(blob, message.srcX, message.srcY, message.srcWidth, message.srcHeight)
            : await createImageBitmap(blob);
        }
        if (bitmap.width !== message.renderWidth || bitmap.height !== message.renderHeight) {
          if (typeof OffscreenCanvas !== 'function') {
            bitmap.close();
            throw new Error('Worker bitmap resize unsupported');
          }
          const canvas = new OffscreenCanvas(message.renderWidth, message.renderHeight);
          const ctx = canvas.getContext('2d');
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = message.lowQuality ? 'low' : 'high';
          let srcX = 0, srcY = 0, srcWidth = bitmap.width, srcHeight = bitmap.height;
          if (message.hasCrop) {
            const alreadyCropped = bitmap.width === message.srcWidth && bitmap.height === message.srcHeight;
            if (!alreadyCropped) { srcX = message.srcX; srcY = message.srcY; }
            srcWidth = message.srcWidth; srcHeight = message.srcHeight;
          }
          ctx.drawImage(bitmap, srcX, srcY, srcWidth, srcHeight, 0, 0, canvas.width, canvas.height);
          bitmap.close();
          bitmap = canvas.transferToImageBitmap();
        }
        reply({ type: 'bitmap', requestId: message.requestId, bitmap: bitmap }, [bitmap]);
      } catch (error) {
        reply({ type: 'error', requestId: message.requestId, message: error.message, unsupported: true,
          capability: /^Worker bitmap/.test(error.message || '') });
      }
    }
  } catch (error) {
    reply({ type: 'error', requestId: message.requestId, message: error.message });
  }
};
