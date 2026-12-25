// zipcore.js - zip parsing and inflate, shared by the main thread and the
// zip worker. Imports nothing so it stays a leaf of the module DAG.

const U32_MAX = 0xFFFFFFFF;
const MAX_ZIP_USIZE = 1 << 30;
// ZIP names without the UTF-8 flag are CP437, not Windows-1252
const CP437 = '\u00c7\u00fc\u00e9\u00e2\u00e4\u00e0\u00e5\u00e7\u00ea\u00eb\u00e8\u00ef\u00ee\u00ec\u00c4\u00c5\u00c9\u00e6\u00c6\u00f4\u00f6\u00f2\u00fb\u00f9\u00ff\u00d6\u00dc\u00a2\u00a3\u00a5\u20a7\u0192\u00e1\u00ed\u00f3\u00fa\u00f1\u00d1\u00aa\u00ba\u00bf\u2310\u00ac\u00bd\u00bc\u00a1\u00ab\u00bb\u2591\u2592\u2593\u2502\u2524\u2561\u2562\u2556\u2555\u2563\u2551\u2557\u255d\u255c\u255b\u2510\u2514\u2534\u252c\u251c\u2500\u253c\u255e\u255f\u255a\u2554\u2569\u2566\u2560\u2550\u256c\u2567\u2568\u2564\u2565\u2559\u2558\u2552\u2553\u256b\u256a\u2518\u250c\u2588\u2584\u258c\u2590\u2580\u03b1\u00df\u0393\u03c0\u03a3\u03c3\u00b5\u03c4\u03a6\u0398\u03a9\u03b4\u221e\u03c6\u03b5\u2229\u2261\u00b1\u2265\u2264\u2320\u2321\u00f7\u2248\u00b0\u2219\u00b7\u221a\u207f\u00b2\u25a0\u00a0';
const UTF8 = new TextDecoder('utf-8');
function decodeName(bytes, isUtf8) {
  if (isUtf8) return UTF8.decode(bytes);
  let text = '';
  for (const byte of bytes) text += byte < 0x80 ? String.fromCharCode(byte) : CP437[byte - 0x80];
  return text;
}

export const IMG_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.avif', '.tif', '.tiff']);
const JUNK_NAMES = new Set(['.DS_Store', 'Thumbs.db', 'ehthumbs.db', 'desktop.ini']);
export const extOf = name => {
  const dotIndex = name.lastIndexOf('.');
  return dotIndex < 0 ? '' : name.slice(dotIndex).toLowerCase();
};
export function isJunk(name) {
  const parts = name.split('/');
  const baseName = parts[parts.length - 1];
  return JUNK_NAMES.has(baseName) || baseName.startsWith('._') || parts.includes('__MACOSX');
}
export function isUnsafe(name) {
  return name.startsWith('/') || name.split('/').includes('..');
}

// traditional PKWARE stream cipher (ZipCrypto). WinZip AES entries (extra
// field 0x9901) decrypt through WebCrypto below.
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let idx = 0; idx < 256; idx++) {
    let crc = idx;
    for (let bit = 0; bit < 8; bit++) crc = (crc & 1) ? (0xEDB88320 ^ (crc >>> 1)) : (crc >>> 1);
    table[idx] = crc >>> 0;
  }
  return table;
})();
const crc32b = (crc, byte) => (CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)) >>> 0;

export class ZipCipher {
  constructor(password) { this.password = password; }   // password: Uint8Array

  // data is the entry's compSize bytes including the 12-byte encryption header.
  // Keys evolve through the header, so it must be decrypted in the same pass.
  // Returns { check, data }: check is the header's last byte, data the payload.
  decrypt(data) {
    let key0 = 0x12345678, key1 = 0x23456789, key2 = 0x34567890;
    const updateKeys = byte => {
      key0 = crc32b(key0, byte);
      key1 = (Math.imul((key1 + (key0 & 0xff)) >>> 0, 134775813) + 1) >>> 0;
      key2 = crc32b(key2, key1 >>> 24);
    };
    const decryptByte = () => {
      const temp = (key2 | 2) & 0xffff;
      return ((temp * (temp ^ 1)) >> 8) & 0xff;
    };
    for (const byte of this.password) updateKeys(byte);
    let check = 0;
    const output = new Uint8Array(Math.max(0, data.length - 12));
    for (let idx = 0; idx < data.length; idx++) {
      const plain = data[idx] ^ decryptByte();
      updateKeys(plain);
      if (idx < 11) continue;
      if (idx === 11) check = plain;
      else output[idx - 12] = plain;
    }
    return { check, data: output };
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
  const expTable = new Uint8Array(512), logTable = new Uint8Array(256);
  let elem = 1;
  for (let idx = 0; idx < 255; idx++) {
    expTable[idx] = elem;
    logTable[elem] = idx;
    elem ^= xtime(elem);
    elem &= 0xff;
  }
  for (let idx = 255; idx < 512; idx++) expTable[idx] = expTable[idx - 255];
  const sbox = new Uint8Array(256);
  sbox[0] = 0x63;
  for (let idx = 1; idx < 256; idx++) {
    const inverse = expTable[255 - logTable[idx]];
    sbox[idx] = inverse ^ rotl(inverse, 1) ^ rotl(inverse, 2) ^ rotl(inverse, 3) ^ rotl(inverse, 4) ^ 0x63;
  }
  return sbox;
}
function xtime(value) { return ((value << 1) ^ (((value >> 7) & 1) * 0x1b)) & 0xff; }
function rotl(value, bits) { return ((value << bits) | (value >> (8 - bits))) & 0xff; }
function gfMul(value, factor) {
  let result = 0;
  for (; factor; factor >>= 1) {
    if (factor & 1) result ^= value;
    value = xtime(value);
  }
  return result;
}
const AES_TABLES = (() => {
  const sbox = aesSboxBuild();
  const tTable0 = new Uint32Array(256), tTable1 = new Uint32Array(256),
        tTable2 = new Uint32Array(256), tTable3 = new Uint32Array(256);
  for (let idx = 0; idx < 256; idx++) {
    const sboxVal = sbox[idx], sboxX2 = gfMul(sboxVal, 2), sboxX3 = gfMul(sboxVal, 3);
    tTable0[idx] = (sboxX2 << 24) | (sboxVal << 16) | (sboxVal << 8) | sboxX3;
    tTable1[idx] = (sboxX3 << 24) | (sboxX2 << 16) | (sboxVal << 8) | sboxVal;
    tTable2[idx] = (sboxVal << 24) | (sboxX3 << 16) | (sboxX2 << 8) | sboxVal;
    tTable3[idx] = (sboxVal << 24) | (sboxVal << 16) | (sboxX3 << 8) | sboxX2;
  }
  return { sbox, tTable0, tTable1, tTable2, tTable3 };
})();
// expands key to round keys, encrypts one 16-byte block into output at outputOffset
function aesExpand(key) {
  const { sbox } = AES_TABLES;
  const keyWords = key.length / 4, rounds = keyWords + 6;
  const roundKeys = new Uint32Array(4 * (rounds + 1));
  for (let idx = 0; idx < keyWords; idx++)
    roundKeys[idx] = (key[4 * idx] << 24) | (key[4 * idx + 1] << 16) | (key[4 * idx + 2] << 8) | key[4 * idx + 3];
  let rcon = 1;
  for (let idx = keyWords; idx < 4 * (rounds + 1); idx++) {
    let temp = roundKeys[idx - 1];
    if (idx % keyWords === 0) {
      temp = ((sbox[(temp >> 16) & 0xff] << 24) | (sbox[(temp >> 8) & 0xff] << 16) |
              (sbox[temp & 0xff] << 8) | sbox[(temp >> 24) & 0xff]) ^ (rcon << 24);
      rcon = xtime(rcon);
    } else if (keyWords > 6 && idx % keyWords === 4) {
      temp = (sbox[(temp >> 24) & 0xff] << 24) | (sbox[(temp >> 16) & 0xff] << 16) |
             (sbox[(temp >> 8) & 0xff] << 8) | sbox[temp & 0xff];
    }
    roundKeys[idx] = (roundKeys[idx - keyWords] ^ temp) >>> 0;
  }
  return { roundKeys, rounds };
}
function aesEncryptBlock(roundKeys, rounds, input, inputOffset, output, outputOffset) {
  const { sbox, tTable0, tTable1, tTable2, tTable3 } = AES_TABLES;
  let state0 = (((input[inputOffset] << 24) | (input[inputOffset + 1] << 16) | (input[inputOffset + 2] << 8) | input[inputOffset + 3]) ^ roundKeys[0]) >>> 0;
  let state1 = (((input[inputOffset + 4] << 24) | (input[inputOffset + 5] << 16) | (input[inputOffset + 6] << 8) | input[inputOffset + 7]) ^ roundKeys[1]) >>> 0;
  let state2 = (((input[inputOffset + 8] << 24) | (input[inputOffset + 9] << 16) | (input[inputOffset + 10] << 8) | input[inputOffset + 11]) ^ roundKeys[2]) >>> 0;
  let state3 = (((input[inputOffset + 12] << 24) | (input[inputOffset + 13] << 16) | (input[inputOffset + 14] << 8) | input[inputOffset + 15]) ^ roundKeys[3]) >>> 0;
  let next0, next1, next2, next3;
  for (let round = 1; round < rounds; round++) {
    next0 = (tTable0[state0 >>> 24] ^ tTable1[(state1 >>> 16) & 0xff] ^ tTable2[(state2 >>> 8) & 0xff] ^ tTable3[state3 & 0xff] ^ roundKeys[4 * round]) >>> 0;
    next1 = (tTable0[state1 >>> 24] ^ tTable1[(state2 >>> 16) & 0xff] ^ tTable2[(state3 >>> 8) & 0xff] ^ tTable3[state0 & 0xff] ^ roundKeys[4 * round + 1]) >>> 0;
    next2 = (tTable0[state2 >>> 24] ^ tTable1[(state3 >>> 16) & 0xff] ^ tTable2[(state0 >>> 8) & 0xff] ^ tTable3[state1 & 0xff] ^ roundKeys[4 * round + 2]) >>> 0;
    next3 = (tTable0[state3 >>> 24] ^ tTable1[(state0 >>> 16) & 0xff] ^ tTable2[(state1 >>> 8) & 0xff] ^ tTable3[state2 & 0xff] ^ roundKeys[4 * round + 3]) >>> 0;
    state0 = next0; state1 = next1; state2 = next2; state3 = next3;
  }
  const finalRoundBase = 4 * rounds;
  output[outputOffset] = (sbox[state0 >>> 24] ^ (roundKeys[finalRoundBase] >>> 24)) & 0xff;
  output[outputOffset + 1] = (sbox[(state1 >>> 16) & 0xff] ^ ((roundKeys[finalRoundBase] >>> 16) & 0xff)) & 0xff;
  output[outputOffset + 2] = (sbox[(state2 >>> 8) & 0xff] ^ ((roundKeys[finalRoundBase] >>> 8) & 0xff)) & 0xff;
  output[outputOffset + 3] = (sbox[state3 & 0xff] ^ (roundKeys[finalRoundBase] & 0xff)) & 0xff;
  output[outputOffset + 4] = (sbox[state1 >>> 24] ^ (roundKeys[finalRoundBase + 1] >>> 24)) & 0xff;
  output[outputOffset + 5] = (sbox[(state2 >>> 16) & 0xff] ^ ((roundKeys[finalRoundBase + 1] >>> 16) & 0xff)) & 0xff;
  output[outputOffset + 6] = (sbox[(state3 >>> 8) & 0xff] ^ ((roundKeys[finalRoundBase + 1] >>> 8) & 0xff)) & 0xff;
  output[outputOffset + 7] = (sbox[state0 & 0xff] ^ (roundKeys[finalRoundBase + 1] & 0xff)) & 0xff;
  output[outputOffset + 8] = (sbox[state2 >>> 24] ^ (roundKeys[finalRoundBase + 2] >>> 24)) & 0xff;
  output[outputOffset + 9] = (sbox[(state3 >>> 16) & 0xff] ^ ((roundKeys[finalRoundBase + 2] >>> 16) & 0xff)) & 0xff;
  output[outputOffset + 10] = (sbox[(state0 >>> 8) & 0xff] ^ ((roundKeys[finalRoundBase + 2] >>> 8) & 0xff)) & 0xff;
  output[outputOffset + 11] = (sbox[state1 & 0xff] ^ (roundKeys[finalRoundBase + 2] & 0xff)) & 0xff;
  output[outputOffset + 12] = (sbox[state3 >>> 24] ^ (roundKeys[finalRoundBase + 3] >>> 24)) & 0xff;
  output[outputOffset + 13] = (sbox[(state0 >>> 16) & 0xff] ^ ((roundKeys[finalRoundBase + 3] >>> 16) & 0xff)) & 0xff;
  output[outputOffset + 14] = (sbox[(state1 >>> 8) & 0xff] ^ ((roundKeys[finalRoundBase + 3] >>> 8) & 0xff)) & 0xff;
  output[outputOffset + 15] = (sbox[state2 & 0xff] ^ (roundKeys[finalRoundBase + 3] & 0xff)) & 0xff;
}
export class AesCipher {
  constructor(password) { this.password = password; }   // password: Uint8Array
  async keys(salt, strength) {
    if (!crypto.subtle) throw new Error('AES decryption needs a secure context');
    if (!this.baseKey)
      this.baseKey = await crypto.subtle.importKey('raw', this.password, 'PBKDF2', false, ['deriveBits']);
    const keyLen = AES_KEY_LEN[strength - 1];
    if (!keyLen) throw new Error('Unsupported AES strength');
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-1', salt, iterations: 1000 },
      this.baseKey, (keyLen * 2 + 2) * 8);
    const material = new Uint8Array(bits);
    return {
      encKey: material.slice(0, keyLen),
      authKey: material.slice(keyLen, keyLen * 2),
      verify0: material[keyLen * 2], verify1: material[keyLen * 2 + 1],
    };
  }
  // data starts with salt + 2-byte verifier; only those bytes are needed
  async verify(data, strength) {
    const saltLen = AES_SALT_LEN[strength - 1];
    const keys = await this.keys(data.slice(0, saltLen), strength);
    return keys.verify0 === data[saltLen] && keys.verify1 === data[saltLen + 1];
  }
  // data is the entry's compSize bytes: salt + 2-byte verifier + ciphertext +
  // 10-byte authentication code. Returns the decrypted compressed payload.
  async decrypt(data, strength) {
    const saltLen = AES_SALT_LEN[strength - 1];
    if (data.length < saltLen + 12) throw new Error('Corrupt encrypted entry');
    const keys = await this.keys(data.slice(0, saltLen), strength);
    const ciphertext = data.subarray(saltLen + 2, data.length - 10);
    const hmacKey = await crypto.subtle.importKey('raw', keys.authKey,
      { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
    const mac = new Uint8Array(await crypto.subtle.sign('HMAC', hmacKey, ciphertext));
    const authCode = data.subarray(data.length - 10);
    for (let idx = 0; idx < 10; idx++)
      if (mac[idx] !== authCode[idx]) throw new Error('Corrupt encrypted data');
    // WinZip CTR counts little-endian starting at 1, WebCrypto counts
    // big-endian, so the keystream blocks are encrypted one by one in JS
    const { roundKeys, rounds } = aesExpand(keys.encKey);
    const counterBlock = new Uint8Array(16), keystream = new Uint8Array(16);
    const output = new Uint8Array(ciphertext.length);
    let counter = 1;
    for (let offset = 0; offset < ciphertext.length; offset += 16, counter++) {
      counterBlock.fill(0);
      for (let byteIdx = 0, remaining = counter; byteIdx < 8 && remaining; byteIdx++) { counterBlock[byteIdx] = remaining % 256; remaining = Math.floor(remaining / 256); }
      aesEncryptBlock(roundKeys, rounds, counterBlock, 0, keystream, 0);
      const byteCount = Math.min(16, ciphertext.length - offset);
      for (let idx = 0; idx < byteCount; idx++) output[offset + idx] = ciphertext[offset + idx] ^ keystream[idx];
    }
    return output;
  }
}

export async function zipEntries(file) {
  const tailSize = Math.min(file.size, 65577);
  const tailBytes = new Uint8Array(await file.slice(file.size - tailSize).arrayBuffer());
  const tailView = new DataView(tailBytes.buffer);
  let eocdPos = -1;
  for (let idx = tailBytes.length - 22; idx >= 0; idx--) {
    // a real EOCD is the last record: its comment runs exactly to end of file
    if (tailView.getUint32(idx, true) === 0x06054b50 &&
        idx + 22 + tailView.getUint16(idx + 20, true) === tailBytes.length) { eocdPos = idx; break; }
  }
  if (eocdPos < 0) throw new Error('Not a zip archive');
  if (tailView.getUint16(eocdPos + 4, true) || tailView.getUint16(eocdPos + 6, true))
    throw new Error('Multi-disk archives not supported');
  let entryCount = tailView.getUint16(eocdPos + 10, true);
  let cdSize = tailView.getUint32(eocdPos + 12, true);
  let cdOff = tailView.getUint32(eocdPos + 16, true);
  if (entryCount === 0xffff || cdSize === U32_MAX || cdOff === U32_MAX) {
    // zip64: locator is the 20 bytes right before the eocd
    const locatorPos = eocdPos - 20;
    if (locatorPos < 0 || tailView.getUint32(locatorPos, true) !== 0x07064b50)
      throw new Error('Bad zip64 locator');
    if (tailView.getUint32(locatorPos + 4, true) || tailView.getUint32(locatorPos + 16, true) !== 1)
      throw new Error('Multi-disk archives not supported');
    const zip64Offset = Number(tailView.getBigUint64(locatorPos + 8, true));
    const zip64View = new DataView(await file.slice(zip64Offset, zip64Offset + 56).arrayBuffer());
    if (zip64View.getUint32(0, true) !== 0x06064b50) throw new Error('Bad zip64 record');
    if (zip64View.getUint32(16, true) || zip64View.getUint32(20, true) ||
        zip64View.getBigUint64(24, true) !== zip64View.getBigUint64(32, true))
      throw new Error('Multi-disk archives not supported');
    entryCount = Number(zip64View.getBigUint64(32, true));
    cdSize = Number(zip64View.getBigUint64(40, true));
    cdOff = Number(zip64View.getBigUint64(48, true));
  }
  if (!Number.isFinite(cdOff) || !Number.isFinite(cdSize) || cdOff > file.size || cdSize > file.size - cdOff)
    throw new Error('Corrupt zip central directory');
  const cdBytes = new Uint8Array(await file.slice(cdOff, cdOff + cdSize).arrayBuffer());
  const cdView = new DataView(cdBytes.buffer);
  const entries = [];
  let cdPos = 0;
  for (let idx = 0; idx < entryCount; idx++) {
    if (cdPos + 46 > cdBytes.length || cdView.getUint32(cdPos, true) !== 0x02014b50)
      throw new Error('Corrupt zip central directory');
    const flags = cdView.getUint16(cdPos + 8, true);
    let method = cdView.getUint16(cdPos + 10, true);
    const mtime = cdView.getUint16(cdPos + 12, true);
    const crc = cdView.getUint32(cdPos + 16, true);
    let compSize = cdView.getUint32(cdPos + 20, true);
    let uncompSize = cdView.getUint32(cdPos + 24, true);
    const nameLen = cdView.getUint16(cdPos + 28, true);
    const extraLen = cdView.getUint16(cdPos + 30, true);
    const commentLen = cdView.getUint16(cdPos + 32, true);
    if (cdView.getUint16(cdPos + 34, true)) throw new Error('Multi-disk archives not supported');
    let localOff = cdView.getUint32(cdPos + 42, true);
    if (cdPos + 46 + nameLen + extraLen + commentLen > cdBytes.length)
      throw new Error('Corrupt zip central directory');
    const nameBytes = cdBytes.subarray(cdPos + 46, cdPos + 46 + nameLen);
    // extra fields are always scanned: 0x0001 carries zip64 sizes, 0x9901
    // marks WinZip AES and carries the real compression method, since the
    // entry method is 99 for AES entries
    let aesStrength = 0;
    let extraPos = cdPos + 46 + nameLen;
    const extraEnd = extraPos + extraLen;
    while (extraPos + 4 <= extraEnd) {
      const tag = cdView.getUint16(extraPos, true), fieldLen = cdView.getUint16(extraPos + 2, true);
      if (tag === 0x9901 && fieldLen >= 7) {
        aesStrength = cdBytes[extraPos + 8];              // strength 1/2/3
        method = cdView.getUint16(extraPos + 9, true);    // real compression method
      }
      if (tag === 0x0001 && (uncompSize === U32_MAX || compSize === U32_MAX || localOff === U32_MAX)) {
        let zip64Pos = extraPos + 4;
        if (uncompSize === U32_MAX) { uncompSize = Number(cdView.getBigUint64(zip64Pos, true)); zip64Pos += 8; }
        if (compSize === U32_MAX) { compSize = Number(cdView.getBigUint64(zip64Pos, true)); zip64Pos += 8; }
        if (localOff === U32_MAX) { localOff = Number(cdView.getBigUint64(zip64Pos, true)); zip64Pos += 8; }
      }
      extraPos += 4 + fieldLen;
    }
    const name = decodeName(nameBytes, flags & 0x800).replace(/\\/g, '/');
    entries.push({ name, flags, method, compSize, uncompSize, localOff, crc, mtime, aesStrength });
    cdPos += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function boundedStream(stream, limit) {
  let received = 0;
  return stream.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      received += chunk.byteLength;
      if (received > limit) controller.error(new Error('Page too large'));
      else controller.enqueue(chunk);
    }
  }));
}

export class ZipArchive {
  constructor(file, entries, cipher = null, aesCipher = null) {
    this.file = file; this.entries = entries; this.cipher = cipher;
    this.aesCipher = aesCipher;
  }
  async dataRange(idx) {
    const entry = this.entries[idx];
    if (entry.localOff > this.file.size - 30) throw new Error('Corrupt zip entry');
    const header = new DataView(await this.file.slice(entry.localOff, entry.localOff + 30).arrayBuffer());
    if (header.getUint32(0, true) !== 0x04034b50) throw new Error('Corrupt zip entry');
    const dataOff = entry.localOff + 30 + header.getUint16(26, true) + header.getUint16(28, true);
    if (dataOff > this.file.size || entry.compSize > this.file.size - dataOff) throw new Error('Corrupt zip entry');
    return { entry, rawBlob: this.file.slice(dataOff, dataOff + entry.compSize) };
  }
  // compressed bytes for the entry; encrypted payloads are decrypted first
  // (the 12-byte header inside compSize is consumed by the cipher, not returned)
  async packedBytes(idx) {
    const { entry, rawBlob } = await this.dataRange(idx);
    if (!(entry.flags & 1)) return { entry, packedBytes: rawBlob };
    if (entry.aesStrength) {
      if (!this.aesCipher) throw new Error('Page is encrypted');
      const data = await this.aesCipher.decrypt(new Uint8Array(await rawBlob.arrayBuffer()), entry.aesStrength);
      return { entry, packedBytes: new Blob([data]) };
    }
    if (!this.cipher) throw new Error('Page is encrypted');
    const { data } = this.cipher.decrypt(new Uint8Array(await rawBlob.arrayBuffer()));
    return { entry, packedBytes: new Blob([data]) };
  }
  async blob(idx) {
    const { entry, packedBytes } = await this.packedBytes(idx);
    if (entry.uncompSize > MAX_ZIP_USIZE) throw new Error('Page too large');
    if (entry.method === 0) return packedBytes;                    // stored: zero copy read
    if (entry.method === 8) {                                 // deflate
      const stream = packedBytes.stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return await new Response(boundedStream(stream, entry.uncompSize + 1)).blob();
    }
    throw new Error(`Unsupported compression method ${entry.method}`);
  }
  // first limit decompressed bytes: cancels the stream early instead of
  // inflating the whole page just to sniff its header. Encrypted entries
  // are fully decrypted first; a decrypt-with-limit is a later optimization.
  async head(idx, limit) {
    const { entry, packedBytes } = await this.packedBytes(idx);
    if (entry.method === 0) return packedBytes.slice(0, limit);
    if (entry.method === 8) {
      const stream = packedBytes.stream().pipeThrough(new DecompressionStream('deflate-raw'));
      const reader = stream.getReader();
      const chunks = [];
      let received = 0;
      while (received < limit) {
        const { value, done } = await reader.read();
        if (done) break;
        chunks.push(value); received += value.length;
      }
      try { await reader.cancel(); } catch { }
      return new Blob(chunks).slice(0, limit);
    }
    throw new Error(`Unsupported compression method ${entry.method}`);
  }
}
