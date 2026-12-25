// zipcore.js - zip parsing and inflate, shared by the main thread and the
// zip worker. Imports nothing so it stays a leaf of the module DAG.

const U32_MAX = 0xFFFFFFFF;
const MAX_ZIP_USIZE = 1 << 30;
// ZIP names without the UTF-8 flag are CP437, not Windows-1252
const CP437 = '\u00c7\u00fc\u00e9\u00e2\u00e4\u00e0\u00e5\u00e7\u00ea\u00eb\u00e8\u00ef\u00ee\u00ec\u00c4\u00c5\u00c9\u00e6\u00c6\u00f4\u00f6\u00f2\u00fb\u00f9\u00ff\u00d6\u00dc\u00a2\u00a3\u00a5\u20a7\u0192\u00e1\u00ed\u00f3\u00fa\u00f1\u00d1\u00aa\u00ba\u00bf\u2310\u00ac\u00bd\u00bc\u00a1\u00ab\u00bb\u2591\u2592\u2593\u2502\u2524\u2561\u2562\u2556\u2555\u2563\u2551\u2557\u255d\u255c\u255b\u2510\u2514\u2534\u252c\u251c\u2500\u253c\u255e\u255f\u255a\u2554\u2569\u2566\u2560\u2550\u256c\u2567\u2568\u2564\u2565\u2559\u2558\u2552\u2553\u256b\u256a\u2518\u250c\u2588\u2584\u258c\u2590\u2580\u03b1\u00df\u0393\u03c0\u03a3\u03c3\u00b5\u03c4\u03a6\u0398\u03a9\u03b4\u221e\u03c6\u03b5\u2229\u2261\u00b1\u2265\u2264\u2320\u2321\u00f7\u2248\u00b0\u2219\u00b7\u221a\u207f\u00b2\u25a0\u00a0';
const UTF8 = new TextDecoder('utf-8');
function decodeName(raw, utf8) {
  if (utf8) return UTF8.decode(raw);
  let s = '';
  for (const b of raw) s += b < 0x80 ? String.fromCharCode(b) : CP437[b - 0x80];
  return s;
}

export const IMG_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.avif', '.tif', '.tiff']);
const JUNK_NAMES = new Set(['.DS_Store', 'Thumbs.db', 'ehthumbs.db', 'desktop.ini']);
export const extOf = name => {
  const i = name.lastIndexOf('.');
  return i < 0 ? '' : name.slice(i).toLowerCase();
};
export function isJunk(name) {
  const parts = name.split('/');
  const base = parts[parts.length - 1];
  return JUNK_NAMES.has(base) || base.startsWith('._') || parts.includes('__MACOSX');
}
export function isUnsafe(name) {
  return name.startsWith('/') || name.split('/').includes('..');
}

// traditional PKWARE stream cipher (ZipCrypto). WinZip AES entries (extra
// field 0x9901) decrypt through WebCrypto below.
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();
const crc32b = (crc, b) => (CRC_TABLE[(crc ^ b) & 0xff] ^ (crc >>> 8)) >>> 0;

export class ZipCipher {
  constructor(pw) { this.pw = pw; }   // pw: Uint8Array

  // buf is the entry's csize bytes including the 12-byte encryption header.
  // Keys evolve through the header, so it must be decrypted in the same pass.
  // Returns { check, data }: check is the header's last byte, data the payload.
  decrypt(buf) {
    let k0 = 0x12345678, k1 = 0x23456789, k2 = 0x34567890;
    const upd = b => {
      k0 = crc32b(k0, b);
      k1 = (Math.imul((k1 + (k0 & 0xff)) >>> 0, 134775813) + 1) >>> 0;
      k2 = crc32b(k2, k1 >>> 24);
    };
    const dec = () => {
      const t = (k2 | 2) & 0xffff;
      return ((t * (t ^ 1)) >> 8) & 0xff;
    };
    for (const b of this.pw) upd(b);
    let check = 0;
    const out = new Uint8Array(Math.max(0, buf.length - 12));
    for (let i = 0; i < buf.length; i++) {
      const p = buf[i] ^ dec();
      upd(p);
      if (i < 11) continue;
      if (i === 11) check = p;
      else out[i - 12] = p;
    }
    return { check, data: out };
  }
}

// WinZip AES (extra field 0x9901): PBKDF2-HMAC-SHA1 derives encryption,
// authentication, and verifier bytes per entry salt; the payload is AES-CTR
// with a little-endian counter, authenticated by truncated HMAC-SHA1.
// WebCrypto's CTR counts big-endian and ECB is not exposed, so the keystream
// AES is pure JS below; PBKDF2 and the HMAC still go through WebCrypto.
const AES_SALT_LEN = [8, 12, 16];   // by strength 1/2/3 (128/192/256-bit)
const AES_KEY_LEN = [16, 24, 32];
function aesSboxBuild() {
  const exp = new Uint8Array(512), log = new Uint8Array(256);
  let x = 1;
  for (let i = 0; i < 255; i++) {
    exp[i] = x;
    log[x] = i;
    x ^= xtime(x);
    x &= 0xff;
  }
  for (let i = 255; i < 512; i++) exp[i] = exp[i - 255];
  const sbox = new Uint8Array(256);
  sbox[0] = 0x63;
  for (let i = 1; i < 256; i++) {
    const inv = exp[255 - log[i]];
    sbox[i] = inv ^ rotl(inv, 1) ^ rotl(inv, 2) ^ rotl(inv, 3) ^ rotl(inv, 4) ^ 0x63;
  }
  return sbox;
}
function xtime(v) { return ((v << 1) ^ (((v >> 7) & 1) * 0x1b)) & 0xff; }
function rotl(v, n) { return ((v << n) | (v >> (8 - n))) & 0xff; }
function gfMul(a, b) {
  let r = 0;
  for (; b; b >>= 1) {
    if (b & 1) r ^= a;
    a = xtime(a);
  }
  return r;
}
const AES_T = (() => {
  const sbox = aesSboxBuild();
  const te0 = new Uint32Array(256), te1 = new Uint32Array(256),
        te2 = new Uint32Array(256), te3 = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    const s = sbox[i], s2 = gfMul(s, 2), s3 = gfMul(s, 3);
    te0[i] = (s2 << 24) | (s << 16) | (s << 8) | s3;
    te1[i] = (s3 << 24) | (s2 << 16) | (s << 8) | s;
    te2[i] = (s << 24) | (s3 << 16) | (s2 << 8) | s;
    te3[i] = (s << 24) | (s << 16) | (s3 << 8) | s2;
  }
  return { sbox, te0, te1, te2, te3 };
})();
// expands key to round keys, encrypts one 16-byte block into out at off
function aesExpand(key) {
  const { sbox } = AES_T;
  const nk = key.length / 4, nr = nk + 6;
  const rk = new Uint32Array(4 * (nr + 1));
  for (let i = 0; i < nk; i++)
    rk[i] = (key[4 * i] << 24) | (key[4 * i + 1] << 16) | (key[4 * i + 2] << 8) | key[4 * i + 3];
  let rcon = 1;
  for (let i = nk; i < 4 * (nr + 1); i++) {
    let t = rk[i - 1];
    if (i % nk === 0) {
      t = ((sbox[(t >> 16) & 0xff] << 24) | (sbox[(t >> 8) & 0xff] << 16) |
           (sbox[t & 0xff] << 8) | sbox[(t >> 24) & 0xff]) ^ (rcon << 24);
      rcon = xtime(rcon);
    } else if (nk > 6 && i % nk === 4) {
      t = (sbox[(t >> 24) & 0xff] << 24) | (sbox[(t >> 16) & 0xff] << 16) |
          (sbox[(t >> 8) & 0xff] << 8) | sbox[t & 0xff];
    }
    rk[i] = (rk[i - nk] ^ t) >>> 0;
  }
  return { rk, nr };
}
function aesEncryptBlock(rk, nr, input, inOff, out, outOff) {
  const { sbox, te0, te1, te2, te3 } = AES_T;
  let s0 = (((input[inOff] << 24) | (input[inOff + 1] << 16) | (input[inOff + 2] << 8) | input[inOff + 3]) ^ rk[0]) >>> 0;
  let s1 = (((input[inOff + 4] << 24) | (input[inOff + 5] << 16) | (input[inOff + 6] << 8) | input[inOff + 7]) ^ rk[1]) >>> 0;
  let s2 = (((input[inOff + 8] << 24) | (input[inOff + 9] << 16) | (input[inOff + 10] << 8) | input[inOff + 11]) ^ rk[2]) >>> 0;
  let s3 = (((input[inOff + 12] << 24) | (input[inOff + 13] << 16) | (input[inOff + 14] << 8) | input[inOff + 15]) ^ rk[3]) >>> 0;
  let t0, t1, t2, t3;
  for (let r = 1; r < nr; r++) {
    t0 = (te0[s0 >>> 24] ^ te1[(s1 >>> 16) & 0xff] ^ te2[(s2 >>> 8) & 0xff] ^ te3[s3 & 0xff] ^ rk[4 * r]) >>> 0;
    t1 = (te0[s1 >>> 24] ^ te1[(s2 >>> 16) & 0xff] ^ te2[(s3 >>> 8) & 0xff] ^ te3[s0 & 0xff] ^ rk[4 * r + 1]) >>> 0;
    t2 = (te0[s2 >>> 24] ^ te1[(s3 >>> 16) & 0xff] ^ te2[(s0 >>> 8) & 0xff] ^ te3[s1 & 0xff] ^ rk[4 * r + 2]) >>> 0;
    t3 = (te0[s3 >>> 24] ^ te1[(s0 >>> 16) & 0xff] ^ te2[(s1 >>> 8) & 0xff] ^ te3[s2 & 0xff] ^ rk[4 * r + 3]) >>> 0;
    s0 = t0; s1 = t1; s2 = t2; s3 = t3;
  }
  const ro = 4 * nr;
  out[outOff] = (sbox[s0 >>> 24] ^ (rk[ro] >>> 24)) & 0xff;
  out[outOff + 1] = (sbox[(s1 >>> 16) & 0xff] ^ ((rk[ro] >>> 16) & 0xff)) & 0xff;
  out[outOff + 2] = (sbox[(s2 >>> 8) & 0xff] ^ ((rk[ro] >>> 8) & 0xff)) & 0xff;
  out[outOff + 3] = (sbox[s3 & 0xff] ^ (rk[ro] & 0xff)) & 0xff;
  out[outOff + 4] = (sbox[s1 >>> 24] ^ (rk[ro + 1] >>> 24)) & 0xff;
  out[outOff + 5] = (sbox[(s2 >>> 16) & 0xff] ^ ((rk[ro + 1] >>> 16) & 0xff)) & 0xff;
  out[outOff + 6] = (sbox[(s3 >>> 8) & 0xff] ^ ((rk[ro + 1] >>> 8) & 0xff)) & 0xff;
  out[outOff + 7] = (sbox[s0 & 0xff] ^ (rk[ro + 1] & 0xff)) & 0xff;
  out[outOff + 8] = (sbox[s2 >>> 24] ^ (rk[ro + 2] >>> 24)) & 0xff;
  out[outOff + 9] = (sbox[(s3 >>> 16) & 0xff] ^ ((rk[ro + 2] >>> 16) & 0xff)) & 0xff;
  out[outOff + 10] = (sbox[(s0 >>> 8) & 0xff] ^ ((rk[ro + 2] >>> 8) & 0xff)) & 0xff;
  out[outOff + 11] = (sbox[s1 & 0xff] ^ (rk[ro + 2] & 0xff)) & 0xff;
  out[outOff + 12] = (sbox[s3 >>> 24] ^ (rk[ro + 3] >>> 24)) & 0xff;
  out[outOff + 13] = (sbox[(s0 >>> 16) & 0xff] ^ ((rk[ro + 3] >>> 16) & 0xff)) & 0xff;
  out[outOff + 14] = (sbox[(s1 >>> 8) & 0xff] ^ ((rk[ro + 3] >>> 8) & 0xff)) & 0xff;
  out[outOff + 15] = (sbox[s2 & 0xff] ^ (rk[ro + 3] & 0xff)) & 0xff;
}
export class AesCipher {
  constructor(pw) { this.pw = pw; }   // pw: Uint8Array
  async keys(salt, strength) {
    if (!crypto.subtle) throw new Error('AES decryption needs a secure context');
    if (!this.baseKey)
      this.baseKey = await crypto.subtle.importKey('raw', this.pw, 'PBKDF2', false, ['deriveBits']);
    const keyLen = AES_KEY_LEN[strength - 1];
    if (!keyLen) throw new Error('Unsupported AES strength');
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-1', salt, iterations: 1000 },
      this.baseKey, (keyLen * 2 + 2) * 8);
    const all = new Uint8Array(bits);
    return {
      enc: all.slice(0, keyLen),
      auth: all.slice(keyLen, keyLen * 2),
      verify0: all[keyLen * 2], verify1: all[keyLen * 2 + 1],
    };
  }
  // buf starts with salt + 2-byte verifier; only those bytes are needed
  async verify(buf, strength) {
    const saltLen = AES_SALT_LEN[strength - 1];
    const keys = await this.keys(buf.slice(0, saltLen), strength);
    return keys.verify0 === buf[saltLen] && keys.verify1 === buf[saltLen + 1];
  }
  // buf is the entry's csize bytes: salt + 2-byte verifier + ciphertext +
  // 10-byte authentication code. Returns the decrypted compressed payload.
  async decrypt(buf, strength) {
    const saltLen = AES_SALT_LEN[strength - 1];
    if (buf.length < saltLen + 12) throw new Error('Corrupt encrypted entry');
    const keys = await this.keys(buf.slice(0, saltLen), strength);
    const ct = buf.subarray(saltLen + 2, buf.length - 10);
    const hkey = await crypto.subtle.importKey('raw', keys.auth,
      { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
    const sig = new Uint8Array(await crypto.subtle.sign('HMAC', hkey, ct));
    const trailer = buf.subarray(buf.length - 10);
    for (let i = 0; i < 10; i++)
      if (sig[i] !== trailer[i]) throw new Error('Corrupt encrypted data');
    // WinZip CTR counts little-endian starting at 1, WebCrypto counts
    // big-endian, so the keystream blocks are encrypted one by one in JS
    const { rk, nr } = aesExpand(keys.enc);
    const ctr = new Uint8Array(16), ks = new Uint8Array(16);
    const out = new Uint8Array(ct.length);
    let n = 1;
    for (let off = 0; off < ct.length; off += 16, n++) {
      ctr.fill(0);
      for (let j = 0, v = n; j < 8 && v; j++) { ctr[j] = v % 256; v = Math.floor(v / 256); }
      aesEncryptBlock(rk, nr, ctr, 0, ks, 0);
      const lim = Math.min(16, ct.length - off);
      for (let i = 0; i < lim; i++) out[off + i] = ct[off + i] ^ ks[i];
    }
    return out;
  }
}

export async function zipEntries(file) {
  const tailLen = Math.min(file.size, 65577);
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
    if (dv.getUint32(loc + 4, true) || dv.getUint32(loc + 16, true) !== 1)
      throw new Error('Multi-disk archives not supported');
    const zoff = Number(dv.getBigUint64(loc + 8, true));
    const zb = new DataView(await file.slice(zoff, zoff + 56).arrayBuffer());
    if (zb.getUint32(0, true) !== 0x06064b50) throw new Error('Bad zip64 record');
    if (zb.getUint32(16, true) || zb.getUint32(20, true) ||
        zb.getBigUint64(24, true) !== zb.getBigUint64(32, true))
      throw new Error('Multi-disk archives not supported');
    count = Number(zb.getBigUint64(32, true));
    cdSize = Number(zb.getBigUint64(40, true));
    cdOff = Number(zb.getBigUint64(48, true));
  }
  if (!Number.isFinite(cdOff) || !Number.isFinite(cdSize) || cdOff > file.size || cdSize > file.size - cdOff)
    throw new Error('Corrupt zip central directory');
  const cd = new Uint8Array(await file.slice(cdOff, cdOff + cdSize).arrayBuffer());
  const cv = new DataView(cd.buffer);
  const entries = [];
  let o = 0;
  for (let i = 0; i < count; i++) {
    if (o + 46 > cd.length || cv.getUint32(o, true) !== 0x02014b50)
      throw new Error('Corrupt zip central directory');
    const flags = cv.getUint16(o + 8, true);
    let method = cv.getUint16(o + 10, true);
    const mtime = cv.getUint16(o + 12, true);
    const crc = cv.getUint32(o + 16, true);
    let csize = cv.getUint32(o + 20, true);
    let usize = cv.getUint32(o + 24, true);
    const nlen = cv.getUint16(o + 28, true);
    const elen = cv.getUint16(o + 30, true);
    const clen = cv.getUint16(o + 32, true);
    if (cv.getUint16(o + 34, true)) throw new Error('Multi-disk archives not supported');
    let lho = cv.getUint32(o + 42, true);
    if (o + 46 + nlen + elen + clen > cd.length)
      throw new Error('Corrupt zip central directory');
    const rawName = cd.subarray(o + 46, o + 46 + nlen);
    // extra fields are always scanned: 0x0001 carries zip64 sizes, 0x9901
    // marks WinZip AES and carries the real compression method, since the
    // entry method is 99 for AES entries
    let aes = 0;
    let p = o + 46 + nlen;
    const end = p + elen;
    while (p + 4 <= end) {
      const tag = cv.getUint16(p, true), sz = cv.getUint16(p + 2, true);
      if (tag === 0x9901 && sz >= 7) {
        aes = cd[p + 8];                      // strength 1/2/3
        method = cv.getUint16(p + 9, true);   // real compression method
      }
      if (tag === 0x0001 && (usize === U32_MAX || csize === U32_MAX || lho === U32_MAX)) {
        let q = p + 4;
        if (usize === U32_MAX) { usize = Number(cv.getBigUint64(q, true)); q += 8; }
        if (csize === U32_MAX) { csize = Number(cv.getBigUint64(q, true)); q += 8; }
        if (lho === U32_MAX) { lho = Number(cv.getBigUint64(q, true)); q += 8; }
      }
      p += 4 + sz;
    }
    const name = decodeName(rawName, flags & 0x800).replace(/\\/g, '/');
    entries.push({ name, flags, method, csize, usize, lho, crc, mtime, aes });
    o += 46 + nlen + elen + clen;
  }
  return entries;
}

function boundedStream(stream, limit) {
  let n = 0;
  return stream.pipeThrough(new TransformStream({
    transform(chunk, ctl) {
      n += chunk.byteLength;
      if (n > limit) ctl.error(new Error('Page too large'));
      else ctl.enqueue(chunk);
    }
  }));
}

export class ZipArchive {
  constructor(file, entries, cipher = null, aesCipher = null) {
    this.file = file; this.entries = entries; this.cipher = cipher;
    this.aesCipher = aesCipher;
  }
  async dataRange(i) {
    const e = this.entries[i];
    if (e.lho > this.file.size - 30) throw new Error('Corrupt zip entry');
    const lh = new DataView(await this.file.slice(e.lho, e.lho + 30).arrayBuffer());
    if (lh.getUint32(0, true) !== 0x04034b50) throw new Error('Corrupt zip entry');
    const off = e.lho + 30 + lh.getUint16(26, true) + lh.getUint16(28, true);
    if (off > this.file.size || e.csize > this.file.size - off) throw new Error('Corrupt zip entry');
    return { e, raw: this.file.slice(off, off + e.csize) };
  }
  // compressed bytes for the entry; encrypted payloads are decrypted first
  // (the 12-byte header inside csize is consumed by the cipher, not returned)
  async packed(i) {
    const { e, raw } = await this.dataRange(i);
    if (!(e.flags & 1)) return { e, packed: raw };
    if (e.aes) {
      if (!this.aesCipher) throw new Error('Page is encrypted');
      const data = await this.aesCipher.decrypt(new Uint8Array(await raw.arrayBuffer()), e.aes);
      return { e, packed: new Blob([data]) };
    }
    if (!this.cipher) throw new Error('Page is encrypted');
    const { data } = this.cipher.decrypt(new Uint8Array(await raw.arrayBuffer()));
    return { e, packed: new Blob([data]) };
  }
  async blob(i) {
    const { e, packed } = await this.packed(i);
    if (e.usize > MAX_ZIP_USIZE) throw new Error('Page too large');
    if (e.method === 0) return packed;                    // stored: zero copy read
    if (e.method === 8) {                                 // deflate
      const ds = packed.stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return await new Response(boundedStream(ds, e.usize + 1)).blob();
    }
    throw new Error(`Unsupported compression method ${e.method}`);
  }
  // first n decompressed bytes: cancels the stream early instead of
  // inflating the whole page just to sniff its header. Encrypted entries
  // are fully decrypted first; a decrypt-with-limit is a later optimization.
  async head(i, n) {
    const { e, packed } = await this.packed(i);
    if (e.method === 0) return packed.slice(0, n);
    if (e.method === 8) {
      const ds = packed.stream().pipeThrough(new DecompressionStream('deflate-raw'));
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
