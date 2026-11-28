import assert from 'node:assert/strict';
import {
  clampVideoCrop,
  clampVideoRange,
  createVideoGifJobId,
  cropFromPointerDelta,
  frameStepMs,
  moveRangeBoundary,
  stepVideoTime,
  videoGifSourceFrameTime,
} from './videoGifModel';

assert.equal(frameStepMs(25), 40);
assert.equal(frameStepMs(null), 33);
assert.deepEqual(clampVideoRange({ startMs: -10, endMs: 40_000 }, 20_000), { startMs: 0, endMs: 15_000 });
assert.deepEqual(clampVideoRange({ startMs: 19_999, endMs: 20_000 }, 20_000), { startMs: 19_999, endMs: 20_000 });
assert.equal(stepVideoTime(1000, 1, 25, { startMs: 500, endMs: 1020 }), 1020);
assert.deepEqual(moveRangeBoundary({ startMs: 1000, endMs: 4000 }, 'start', 3900, 10_000, 40), { startMs: 3900, endMs: 4000 });
assert.deepEqual(moveRangeBoundary({ startMs: 1000, endMs: 4000 }, 'end', 6000, 10_000, 40), { startMs: 1000, endMs: 6000 });
assert.deepEqual(clampVideoCrop({ x: -3, y: 20, w: 200, h: 200 }, 100, 80), { x: 0, y: 20, w: 100, h: 60 });
assert.deepEqual(cropFromPointerDelta({ x: 10, y: 10, w: 40, h: 30 }, 'se', 20, 10, 100, 80), { x: 10, y: 10, w: 60, h: 40 });
assert.deepEqual(cropFromPointerDelta({ x: 10, y: 10, w: 40, h: 30 }, 'move', 90, 80, 100, 80), { x: 60, y: 50, w: 40, h: 30 });
const jobId = createVideoGifJobId(Uint8Array.from({ length: 24 }, (_, index) => index));
assert.match(jobId, /^[A-Za-z0-9_-]{20,80}$/);
assert.equal(jobId, createVideoGifJobId(Uint8Array.from({ length: 24 }, (_, index) => index)));
assert.equal(videoGifSourceFrameTime({ startMs: 1000, endMs: 2250, fps: 12, speed: 1, reverse: false, pingPong: false }, 'last'), 2167);
assert.equal(videoGifSourceFrameTime({ startMs: 1000, endMs: 2250, fps: 12, speed: 1, reverse: true, pingPong: false }, 'last'), 1000);
assert.equal(videoGifSourceFrameTime({ startMs: 1000, endMs: 2250, fps: 12, speed: 1, reverse: false, pingPong: true }, 'last'), 1000);
assert.equal(videoGifSourceFrameTime({ startMs: 1000, endMs: 2250, fps: 12, speed: 1, reverse: true, pingPong: true }, 'last'), 2167);

console.log('videoGifModel.verify: ok');
