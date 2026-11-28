const SHA256_INITIAL_STATE = [
  0x6a09e667,
  0xbb67ae85,
  0x3c6ef372,
  0xa54ff53a,
  0x510e527f,
  0x9b05688c,
  0x1f83d9ab,
  0x5be0cd19,
] as const;

const SHA256_ROUND_CONSTANTS = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5,
  0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc,
  0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
  0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3,
  0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5,
  0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export type Sha256DigestProvider = Pick<SubtleCrypto, 'digest'>;

function rotateRight(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

function uint32Hex(value: number): string {
  return (value >>> 0).toString(16).padStart(8, '0');
}

function paddedByteAt(bytes: Uint8Array, index: number, paddedLength: number): number {
  if (index < bytes.length) return bytes[index];
  if (index === bytes.length) return 0x80;

  const lengthStart = paddedLength - 8;
  if (index < lengthStart) return 0;

  const bitLength = bytes.length * 8;
  const high = Math.floor(bitLength / 0x100000000);
  const low = bitLength >>> 0;
  const lengthIndex = index - lengthStart;

  if (lengthIndex < 4) {
    return (high >>> ((3 - lengthIndex) * 8)) & 0xff;
  }
  return (low >>> ((7 - lengthIndex) * 8)) & 0xff;
}

/**
 * Standards-compatible SHA-256 used only when Web Crypto is unavailable.
 * It avoids allocating a second padded copy of large review-package inputs.
 */
export function sha256HexFallback(bytes: Uint8Array): string {
  const blockCount = Math.ceil((bytes.length + 9) / 64);
  const paddedLength = blockCount * 64;
  const schedule = new Uint32Array(64);
  const state: number[] = [...SHA256_INITIAL_STATE];

  for (let block = 0; block < blockCount; block += 1) {
    const blockStart = block * 64;

    for (let wordIndex = 0; wordIndex < 16; wordIndex += 1) {
      const byteStart = blockStart + wordIndex * 4;
      schedule[wordIndex] = (
        (paddedByteAt(bytes, byteStart, paddedLength) << 24)
        | (paddedByteAt(bytes, byteStart + 1, paddedLength) << 16)
        | (paddedByteAt(bytes, byteStart + 2, paddedLength) << 8)
        | paddedByteAt(bytes, byteStart + 3, paddedLength)
      ) >>> 0;
    }

    for (let index = 16; index < 64; index += 1) {
      const x = schedule[index - 15];
      const y = schedule[index - 2];
      const sigma0 = rotateRight(x, 7) ^ rotateRight(x, 18) ^ (x >>> 3);
      const sigma1 = rotateRight(y, 17) ^ rotateRight(y, 19) ^ (y >>> 10);
      schedule[index] = (
        schedule[index - 16]
        + sigma0
        + schedule[index - 7]
        + sigma1
      ) >>> 0;
    }

    let a = state[0];
    let b = state[1];
    let c = state[2];
    let d = state[3];
    let e = state[4];
    let f = state[5];
    let g = state[6];
    let h = state[7];

    for (let index = 0; index < 64; index += 1) {
      const sum1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25);
      const choose = (e & f) ^ (~e & g);
      const temp1 = (h + sum1 + choose + SHA256_ROUND_CONSTANTS[index] + schedule[index]) >>> 0;
      const sum0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22);
      const majority = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (sum0 + majority) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    state[0] = (state[0] + a) >>> 0;
    state[1] = (state[1] + b) >>> 0;
    state[2] = (state[2] + c) >>> 0;
    state[3] = (state[3] + d) >>> 0;
    state[4] = (state[4] + e) >>> 0;
    state[5] = (state[5] + f) >>> 0;
    state[6] = (state[6] + g) >>> 0;
    state[7] = (state[7] + h) >>> 0;
  }

  return state.map(uint32Hex).join('');
}

function defaultDigestProvider(): Sha256DigestProvider | null {
  try {
    return globalThis.crypto?.subtle ?? null;
  } catch {
    return null;
  }
}

/** Uses native Web Crypto when available, otherwise falls back to local SHA-256. */
export async function sha256Hex(
  bytes: Uint8Array,
  digestProvider: Sha256DigestProvider | null = defaultDigestProvider(),
): Promise<string> {
  if (digestProvider) {
    try {
      const digest = await digestProvider.digest('SHA-256', Uint8Array.from(bytes));
      return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    } catch {
      // In insecure HTTP contexts some browsers expose crypto but not a usable subtle implementation.
    }
  }

  return sha256HexFallback(bytes);
}
