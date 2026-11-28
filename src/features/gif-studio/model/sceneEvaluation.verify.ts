import { evaluateSceneAtTime } from './sceneEvaluation';
import { formatCountUpValue, normalizeCountUpParams } from './layerEffects';
import type { AnimationClip, SceneGraph } from './types';

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function close(actual: number, expected: number, message: string) {
  assert(Math.abs(actual - expected) < 1e-9, `${message}: expected ${expected}, received ${actual}`);
}

const scene: SceneGraph = {
  assets: [{ id: 'asset', source: { kind: 'source' } }],
  nodes: [{
    id: 'node',
    parentId: null,
    assetId: 'asset',
    zIndex: 4,
    visible: true,
    transform: { x: 10, y: 20, anchorX: 0.5, anchorY: 0.5, scaleX: 2, scaleY: 3, rotationDeg: 5, opacity: 0.8 },
  }],
};
const clip: AnimationClip = {
  id: 'clip',
  targetNodeIds: ['node'],
  presetId: 'pop-zoom',
  startMs: 0,
  durationMs: 1000,
  easing: 'linear',
  params: { intensity: 1, accentColor: '#123456', direction: 'ltr' },
};
const registry = {
  'pop-zoom': ({ progress }: { progress: number }) => ({
    x: 100 * progress,
    scaleX: 1 + progress,
    opacity: 1 - 0.5 * progress,
    rotationDeg: 20 * progress,
  }),
};

const start = evaluateSceneAtTime(scene, [clip], 0, registry)[0];
const middle = evaluateSceneAtTime(scene, [clip], 500, registry)[0];
const end = evaluateSceneAtTime(scene, [clip], 1000, registry)[0];
const middleAgain = evaluateSceneAtTime(scene, [clip], 500, registry)[0];

close(start.absoluteTransform.x, 10, 'start x must equal the stored base value');
close(start.absoluteTransform.scaleX, 2, 'start scale must equal the stored base value');
close(middle.absoluteTransform.x, 60, 'middle x must be evaluated from the base value');
close(middle.absoluteTransform.scaleX, 3, 'middle scale must use multiplicative composition');
close(middle.absoluteTransform.opacity, 0.6, 'middle opacity must use multiplicative composition');
close(end.absoluteTransform.x, 110, 'end x must be evaluated from the base value');
close(end.absoluteTransform.scaleX, 4, 'end scale must be evaluated from the base value');
assert(JSON.stringify(middleAgain) === JSON.stringify(middle), 'repeated seek evaluation must not accumulate transforms.');

const secondClip: AnimationClip = {
  id: 'clip-2',
  targetNodeIds: ['node'],
  presetId: 'fade-pulse',
  startMs: 250,
  durationMs: 500,
  easing: 'linear',
  params: { bounce: true, hold: 0.2 },
};
const twoClipRegistry = {
  ...registry,
  'fade-pulse': ({ progress }: { progress: number }) => ({
    x: 40 * progress,
    scaleX: 1 + 0.5 * progress,
  }),
};
const combined = evaluateSceneAtTime(scene, [clip, secondClip], 500, twoClipRegistry)[0];
const combinedAgain = evaluateSceneAtTime(scene, [clip, secondClip], 500, twoClipRegistry)[0];
close(combined.absoluteTransform.x, 80, 'two clips must add deterministic x contributions from the base');
close(combined.absoluteTransform.scaleX, 3.75, 'two clips must compose scale contributions from the base');
assert(JSON.stringify(combinedAgain) === JSON.stringify(combined), 'two-clip evaluation must remain deterministic and non-accumulating.');

const afterSecondClip = evaluateSceneAtTime(scene, [clip, secondClip], 900, twoClipRegistry)[0];
close(afterSecondClip.absoluteTransform.x, 140, 'a completed clip must hold its final contribution');
close(afterSecondClip.absoluteTransform.scaleX, 5.7, 'completed and active clips must compose from stored base values');

console.log('GIF scene evaluator absolute values, two-clip composition, hold-after-end, and non-accumulation verified');

function effectClip(presetId: AnimationClip['presetId'], params: AnimationClip['params'] = {}): AnimationClip {
  return { id: `clip:${presetId}`, targetNodeIds: ['node'], presetId, startMs: 0, durationMs: 1000, easing: 'linear', params };
}

const effects: Array<{
  clip: AnimationClip;
  verify: (start: ReturnType<typeof evaluateSceneAtTime>[number], middle: ReturnType<typeof evaluateSceneAtTime>[number], end: ReturnType<typeof evaluateSceneAtTime>[number]) => void;
}> = [
  { clip: effectClip('text-flash', { intensity: 1 }), verify: (a, b, c) => {
    close(a.visual.brightness, 1, 'text-flash starts at base brightness');
    assert(b.visual.brightness > 1 && b.visual.glows.length === 1, 'text-flash peaks brightness and glow');
    close(c.visual.brightness, 1, 'text-flash restores brightness');
  } },
  { clip: effectClip('layer-light-sweep'), verify: (a, b, c) => {
    close(a.visual.alphaSweeps[0]!.progress, 0, 'light sweep start');
    close(b.visual.alphaSweeps[0]!.progress, 0.5, 'light sweep middle');
    close(c.visual.alphaSweeps[0]!.progress, 1, 'light sweep end');
  } },
  { clip: effectClip('count-up', { start: 0, end: 10 }), verify: (a, b, c) => {
    assert(a.visual.textReplacement?.text === '0', 'count-up start text');
    assert(b.visual.textReplacement?.text === '5', 'count-up middle text');
    assert(c.visual.textReplacement?.text === '10', 'count-up end text');
    assert(b.visual.textReplacement.renderSpec !== null, 'count-up without metadata or textStyle must use a safe default render spec');
  } },
  { clip: effectClip('pop-bounce'), verify: (a, b, c) => {
    assert(a.localTransform.scaleX < scene.nodes[0]!.transform.scaleX && a.localTransform.opacity === 0, 'pop-bounce starts below base scale and transparent');
    assert(b.localTransform.scaleX > a.localTransform.scaleX, 'pop-bounce grows at middle');
    close(c.localTransform.scaleX, scene.nodes[0]!.transform.scaleX, 'pop-bounce restores base scale');
  } },
  { clip: effectClip('slide-in', { direction: 'left', distance: 80 }), verify: (a, b, c) => {
    close(a.localTransform.x, -70, 'slide-in starts left of base');
    close(b.localTransform.x, -30, 'slide-in middle');
    close(c.localTransform.x, 10, 'slide-in ends at base');
  } },
  { clip: effectClip('fade-in'), verify: (a, b, c) => {
    close(a.localTransform.opacity, 0, 'fade-in start');
    close(b.localTransform.opacity, 0.4, 'fade-in middle');
    close(c.localTransform.opacity, 0.8, 'fade-in end');
  } },
  { clip: effectClip('shake', { distance: 12, cycles: 2.5 }), verify: (a, b, c) => {
    close(a.localTransform.x, 10, 'shake start');
    assert(Math.abs(b.localTransform.x - 10) > 1, 'shake moves at middle');
    close(c.localTransform.x, 10, 'shake restores base position');
  } },
  { clip: effectClip('glow-pulse'), verify: (a, b, c) => {
    assert(a.visual.glows.length === 0, 'glow-pulse starts without glow');
    assert(b.visual.glows[0]!.opacity > 0, 'glow-pulse peaks at middle');
    assert(c.visual.glows.length === 0, 'glow-pulse restores base state');
  } },
];

for (const effect of effects) {
  const a = evaluateSceneAtTime(scene, [effect.clip], 0)[0]!;
  const b = evaluateSceneAtTime(scene, [effect.clip], 500)[0]!;
  const c = evaluateSceneAtTime(scene, [effect.clip], 1000)[0]!;
  effect.verify(a, b, c);
  assert(JSON.stringify(evaluateSceneAtTime(scene, [effect.clip], 500)[0]) === JSON.stringify(b), `${effect.clip.presetId} must not accumulate.`);
}

assert(formatCountUpValue(10, normalizeCountUpParams({ start: 0, end: 10 })) === '10', '0 to 10 formatting');
assert(formatCountUpValue(19_900, normalizeCountUpParams({ start: 0, end: 19_900, suffix: '원' })) === '19,900원', 'price formatting');
assert(formatCountUpValue(12.345, normalizeCountUpParams({ decimals: 2, suffix: '%' })) === '12.35%', 'decimal percent formatting');
const limited = normalizeCountUpParams({ start: Number.MAX_VALUE, end: 'bad', decimals: 99, prefix: 'x'.repeat(100), thousandsSeparator: '---' });
assert(limited.start === 1_000_000_000_000 && limited.end === 0 && limited.decimals === 6, 'invalid count values must be defaulted or clamped');
assert(limited.prefix.length === 64 && limited.thousandsSeparator.length === 1, 'count strings must be bounded');

const sweepA = { ...effectClip('layer-light-sweep'), id: 'a' };
const sweepB = { ...effectClip('layer-light-sweep'), id: 'b' };
const orderOne = evaluateSceneAtTime(scene, [sweepB, sweepA], 500)[0]!.visual.alphaSweeps.map(item => item.clipId);
const orderTwo = evaluateSceneAtTime(scene, [sweepA, sweepB], 500)[0]!.visual.alphaSweeps.map(item => item.clipId);
assert(JSON.stringify(orderOne) === JSON.stringify(['a', 'b']) && JSON.stringify(orderOne) === JSON.stringify(orderTwo), 'multiple clips use deterministic canonical order');

console.log('GIF eight layer effects, count-up formatting/limits, deterministic clip order, and non-accumulation verified');
