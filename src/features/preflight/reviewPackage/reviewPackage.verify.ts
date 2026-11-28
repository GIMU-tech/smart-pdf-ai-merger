import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import { sha256Hex, sha256HexFallback } from '../../../lib/sha256';
import {
  REVIEW_PACKAGE_HARD_LIMIT_BYTES,
  REVIEW_PACKAGE_TARGET_BYTES,
} from './buildReviewPackage';

assert.equal(REVIEW_PACKAGE_TARGET_BYTES, 35 * 1024 * 1024);
assert.equal(REVIEW_PACKAGE_HARD_LIMIT_BYTES, 42 * 1024 * 1024);
assert.ok(REVIEW_PACKAGE_TARGET_BYTES < REVIEW_PACKAGE_HARD_LIMIT_BYTES);

const encoder = new TextEncoder();
const vectors = [
  ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
  ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
  ['hello world', 'b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9'],
] as const;

for (const [value, expected] of vectors) {
  const bytes = encoder.encode(value);
  assert.equal(sha256HexFallback(bytes), expected, `fallback SHA-256 mismatch for ${JSON.stringify(value)}`);
  assert.equal(await sha256Hex(bytes, webcrypto.subtle), expected, `Web Crypto SHA-256 mismatch for ${JSON.stringify(value)}`);
  assert.equal(await sha256Hex(bytes, null), expected, `forced fallback SHA-256 mismatch for ${JSON.stringify(value)}`);
}

const largerInput = new Uint8Array(1024 * 1024 + 37);
for (let index = 0; index < largerInput.length; index += 1) largerInput[index] = (index * 31 + 17) & 0xff;
const nodeDigest = createHash('sha256').update(largerInput).digest('hex');
assert.equal(sha256HexFallback(largerInput), nodeDigest, 'fallback SHA-256 mismatch for larger input');

const rejectingDigestProvider = {
  digest: async () => { throw new Error('simulated insecure-context Web Crypto failure'); },
};
assert.equal(
  await sha256Hex(encoder.encode('abc'), rejectingDigestProvider),
  vectors[1][1],
  'SHA-256 should fall back when digest exists but rejects',
);

console.log('reviewPackage.verify: ok');
