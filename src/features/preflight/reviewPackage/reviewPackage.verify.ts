import assert from 'node:assert/strict';
import {
  REVIEW_PACKAGE_HARD_LIMIT_BYTES,
  REVIEW_PACKAGE_TARGET_BYTES,
} from './buildReviewPackage';

assert.equal(REVIEW_PACKAGE_TARGET_BYTES, 35 * 1024 * 1024);
assert.equal(REVIEW_PACKAGE_HARD_LIMIT_BYTES, 42 * 1024 * 1024);
assert.ok(REVIEW_PACKAGE_TARGET_BYTES < REVIEW_PACKAGE_HARD_LIMIT_BYTES);

console.log('reviewPackage.verify: ok');
