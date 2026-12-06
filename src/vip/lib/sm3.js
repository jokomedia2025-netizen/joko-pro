'use strict';

/**
 * ShangMi 3 (SM3) Cryptographic Hash Function (GM/T 0004-2012)
 *
 * Implements 256-bit hashing for GM/T standards used in Chinese cryptographic primitives.
 */

// Initial Vector (IV) constants
const IV = [
  0x7380166f, 0x4914b2b9, 0x172442d7, 0xda8a0600,
  0xa96f30bc, 0x163138aa, 0xe38dee4d, 0xb0fb0e4e
];

/**
 * 32-bit left bitwise rotation.
 */
function rotl(x, n) {
  n &= 0x1f;
  return ((x << n) | (x >>> (32 - n))) >>> 0;
}

/**
 * Permutation function P0(X) = X ^ (X <<< 9) ^ (X <<< 17)
 */
function P0(x) {
  return (x ^ rotl(x, 9) ^ rotl(x, 17)) >>> 0;
}

/**
 * Permutation function P1(X) = X ^ (X <<< 15) ^ (X <<< 23)
 */
function P1(x) {
  return (x ^ rotl(x, 15) ^ rotl(x, 23)) >>> 0;
}

/**
 * Compresses a 512-bit block into the V state vector.
 */
function compress(V, message, offset) {
  const W = new Array(68);
  const W1 = new Array(64);

  for (let i = 0; i < 16; i++) {
    W[i] = message.readUInt32BE(offset + i * 4);
  }

  for (let j = 16; j < 68; j++) {
    W[j] = (P1(W[j - 16] ^ W[j - 9] ^ rotl(W[j - 3], 15)) ^ rotl(W[j - 13], 7) ^ W[j - 6]) >>> 0;
  }

  for (let j = 0; j < 64; j++) {
    W1[j] = (W[j] ^ W[j + 4]) >>> 0;
  }

  let A = V[0];
  let B = V[1];
  let C = V[2];
  let D = V[3];
  let E = V[4];
  let F = V[5];
  let G = V[6];
  let H = V[7];

  for (let j = 0; j < 64; j++) {
    const T_j = j < 16 ? 0x79cc4519 : 0x7a879d8a;
    const SS1 = rotl((rotl(A, 12) + E + rotl(T_j, j)) >>> 0, 7);
    const SS2 = (SS1 ^ rotl(A, 12)) >>> 0;

    let TT1;
    if (j < 16) {
      TT1 = (A ^ B ^ C) >>> 0;
    } else {
      TT1 = ((A & B) | (A & C) | (B & C)) >>> 0;
    }
    TT1 = (TT1 + D + SS2 + W1[j]) >>> 0;

    let TT2;
    if (j < 16) {
      TT2 = (E ^ F ^ G) >>> 0;
    } else {
      TT2 = ((E & F) | (~E & G)) >>> 0;
    }
    TT2 = (TT2 + H + SS1 + W[j]) >>> 0;

    D = C;
    C = rotl(B, 9);
    B = A;
    A = TT1;
    H = G;
    G = rotl(F, 19);
    F = E;
    E = P0(TT2);
  }

  V[0] = (V[0] ^ A) >>> 0;
  V[1] = (V[1] ^ B) >>> 0;
  V[2] = (V[2] ^ C) >>> 0;
  V[3] = (V[3] ^ D) >>> 0;
  V[4] = (V[4] ^ E) >>> 0;
  V[5] = (V[5] ^ F) >>> 0;
  V[6] = (V[6] ^ G) >>> 0;
  V[7] = (V[7] ^ H) >>> 0;
}

/**
 * Computes the 256-bit SM3 hash digest of the input buffer/string.
 * 
 * @param {Buffer|Uint8Array|string} data - Data to hash.
 * @returns {Buffer} 32-byte hash digest Buffer.
 */
function sm3(data) {
  const msg = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const bitLen = BigInt(msg.length) * 8n;

  const k = (56 - ((msg.length + 1) % 64) + 64) % 64;
  const padded = Buffer.alloc(msg.length + 1 + k + 8);
  msg.copy(padded, 0);
  padded[msg.length] = 0x80;
  padded.writeBigUInt64BE(bitLen, padded.length - 8);

  const V = IV.slice();
  for (let offset = 0; offset < padded.length; offset += 64) {
    compress(V, padded, offset);
  }

  const out = Buffer.alloc(32);
  for (let i = 0; i < 8; i++) {
    out.writeUInt32BE(V[i], i * 4);
  }

  return out;
}

module.exports = {
  sm3
};