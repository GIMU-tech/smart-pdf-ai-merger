import { buildRuntimeScene, runtimeAssetId } from '../model/sceneBuilder';
import type { SceneGraph } from '../model/types';
import { renderSceneFrame } from './renderSceneFrame';
import { RuntimeSceneAssetStore } from './runtimeSceneAssetStore';

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const scene = buildRuntimeScene('svg', [
  { id: 'parent', parentId: null, label: 'parent', bounds: { x: 10, y: 20, width: 60, height: 50 }, visible: true, zIndex: 0, hasAsset: false },
  { id: 'back', parentId: 'parent', label: 'back', bounds: { x: 12, y: 24, width: 10, height: 12 }, visible: true, zIndex: 1, hasAsset: true },
  { id: 'hidden', parentId: 'parent', label: 'hidden', bounds: { x: 14, y: 26, width: 8, height: 8 }, visible: false, zIndex: 2, hasAsset: true },
  { id: 'front', parentId: null, label: 'front', bounds: { x: 40, y: 50, width: 20, height: 10 }, visible: true, zIndex: 3, hasAsset: true },
]);
scene.nodes.find(node => node.id === 'front')!.transform.anchorX = 0.5;
scene.nodes.find(node => node.id === 'front')!.transform.anchorY = 0.5;
const original = JSON.stringify(scene);
const store = new RuntimeSceneAssetStore();
const fakeBack = { id: 'back' } as unknown as CanvasImageSource;
const fakeFront = { id: 'front' } as unknown as CanvasImageSource;
store.register(runtimeAssetId('back'), { drawable: fakeBack, width: 10, height: 12 });
store.register(runtimeAssetId('front'), { drawable: fakeFront, width: 20, height: 10 });

const calls: Array<{ name: string; args: unknown[] }> = [];
const context = {
  globalAlpha: 1,
  fillStyle: '',
  save: () => calls.push({ name: 'save', args: [] }),
  restore: () => calls.push({ name: 'restore', args: [] }),
  setTransform: (...args: unknown[]) => calls.push({ name: 'setTransform', args }),
  clearRect: (...args: unknown[]) => calls.push({ name: 'clearRect', args }),
  fillRect: (...args: unknown[]) => calls.push({ name: 'fillRect', args }),
  translate: (...args: unknown[]) => calls.push({ name: 'translate', args }),
  rotate: (...args: unknown[]) => calls.push({ name: 'rotate', args }),
  scale: (...args: unknown[]) => calls.push({ name: 'scale', args }),
  drawImage: (...args: unknown[]) => calls.push({ name: 'drawImage', args }),
} as unknown as CanvasRenderingContext2D;

await renderSceneFrame(context, scene, [], 0, store, 100, 80);
const draws = calls.filter(call => call.name === 'drawImage');
assert(draws.length === 2, 'hidden scene nodes must not be drawn.');
assert(draws[0].args[0] === fakeBack && draws[1].args[0] === fakeFront, 'scene nodes must render in stable z-order.');
assert(calls.some(call => call.name === 'translate' && call.args[0] === 50 && call.args[1] === 55), 'anchor translation must include the asset center.');
assert(JSON.stringify(scene) === original, 'rendering must not mutate the serialized scene state.');

const fallbackScene: SceneGraph = { assets: [], nodes: scene.nodes };
const fallback = { id: 'fallback' } as unknown as CanvasImageSource;
store.register('fallback', { drawable: fallback, width: 100, height: 80 });
store.setSceneFallback('fallback');
calls.length = 0;
await renderSceneFrame(context, fallbackScene, [], 0, store, 100, 80);
assert(calls.filter(call => call.name === 'drawImage').length === 1, 'scene fallback must replace partial layer composition.');
assert(calls.find(call => call.name === 'drawImage')?.args[0] === fallback, 'scene fallback must draw the registered composite asset.');
calls.length = 0;
await renderSceneFrame(context, scene, [], 0, store, 100, 80, {}, null, { ignoreSceneFallback: true });
assert(calls.filter(call => call.name === 'drawImage').length === 2, 'explicit layer mode must bypass the composite fallback and draw runtime nodes.');

console.log('GIF runtime scene z-order, hidden nodes, parent coordinates, anchor, fallback, and immutability verified');

store.setSceneFallback(null);
const sweepClip = {
  id: 'sweep', targetNodeIds: ['front'], presetId: 'layer-light-sweep' as const,
  startMs: 0, durationMs: 1000, easing: 'linear' as const, params: { width: 0.25 },
};
const offscreenCalls: Array<{ name: string; args: unknown[] }> = [];
let compositeOperation = 'source-over';
const gradient = { addColorStop: (...args: unknown[]) => offscreenCalls.push({ name: 'addColorStop', args }) };
const offscreenContext = {
  globalAlpha: 1, filter: 'none', fillStyle: '',
  get globalCompositeOperation() { return compositeOperation; },
  set globalCompositeOperation(value: string) { compositeOperation = value; offscreenCalls.push({ name: 'globalCompositeOperation', args: [value] }); },
  save: () => offscreenCalls.push({ name: 'save', args: [] }),
  restore: () => offscreenCalls.push({ name: 'restore', args: [] }),
  clearRect: (...args: unknown[]) => offscreenCalls.push({ name: 'clearRect', args }),
  drawImage: (...args: unknown[]) => offscreenCalls.push({ name: 'drawImage', args }),
  translate: (...args: unknown[]) => offscreenCalls.push({ name: 'translate', args }),
  rotate: (...args: unknown[]) => offscreenCalls.push({ name: 'rotate', args }),
  createLinearGradient: (...args: unknown[]) => { offscreenCalls.push({ name: 'createLinearGradient', args }); return gradient; },
  fillRect: (...args: unknown[]) => offscreenCalls.push({ name: 'fillRect', args }),
  fillText: (...args: unknown[]) => offscreenCalls.push({ name: 'fillText', args }),
};
const offscreen = { getContext: () => offscreenContext } as unknown as OffscreenCanvas;
calls.length = 0;
await renderSceneFrame(context, scene, [sweepClip], 500, store, 100, 80, {}, null, { createCanvas: () => offscreen });
const isolatedDraws = calls.filter(call => call.name === 'drawImage');
assert(isolatedDraws.length === 2, 'alpha sweep must not add a scene-level draw that could affect lower layers.');
assert(isolatedDraws[0]!.args[0] === fakeBack && isolatedDraws[1]!.args[0] === offscreen, 'lower z-order layer stays untouched and the swept node uses its isolated buffer.');
assert(offscreenCalls.some(call => call.name === 'globalCompositeOperation' && call.args[0] === 'source-atop'), 'light sweep must be masked by isolated destination alpha.');
assert(offscreenCalls.some(call => call.name === 'drawImage' && call.args[0] === fakeFront), 'isolated buffer must receive only the target node asset.');

calls.length = 0;
await renderSceneFrame(context, scene, [sweepClip], 500, store, 100, 80, {}, null, { createCanvas: () => null });
assert(calls.filter(call => call.name === 'drawImage')[1]?.args[0] === fakeFront, 'offscreen allocation failure must render the original target layer.');

offscreenCalls.length = 0;
calls.length = 0;
const countClip = {
  id: 'count', targetNodeIds: ['front'], presetId: 'count-up' as const,
  startMs: 0, durationMs: 1000, easing: 'linear' as const, params: { start: 0, end: 10 },
};
await renderSceneFrame(context, scene, [countClip], 500, store, 100, 80, {}, null, { createCanvas: () => offscreen });
assert(offscreenCalls.some(call => call.name === 'fillText' && call.args[0] === '5'), 'count-up without metadata or textStyle must enter the replacement-text render path.');
assert(calls.filter(call => call.name === 'drawImage')[1]?.args[0] === offscreen, 'default count-up text must be composited as the target node drawable.');

console.log('GIF alpha-isolated source-atop light sweep, z-order isolation, offscreen fallback, and default count-up text rendering verified');
