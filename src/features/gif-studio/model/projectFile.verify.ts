import { createGifStudioProject, parseGifStudioProject, serializeGifStudioProject } from './projectFile';
import type { GifEditSnapshot, GifStudioProjectFileV1, PdfSource, PngSource } from './types';

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function rejects(action: () => unknown, message: string) {
  let rejected = false;
  try {
    action();
  } catch {
    rejected = true;
  }
  assert(rejected, message);
}

const source: PngSource = {
  id: 'source',
  kind: 'png',
  name: 'sample.png',
  size: 1234,
  width: 800,
  height: 600,
  coordinateOrigin: { x: 0, y: 0 },
};
const snapshot: GifEditSnapshot = {
  selection: { kind: 'region', rect: { x: 10, y: 20, width: 300, height: 200 } },
  presetId: 'marker-sweep',
  durationMs: 1600,
  intensity: 0.7,
  accentColor: '#EC4899',
  direction: 'ltr',
  loopCount: 0,
};

const v1: GifStudioProjectFileV1 = {
  schemaVersion: 1,
  source: { kind: 'png', name: source.name, size: source.size, width: source.width, height: source.height },
  snapshot,
};
const migrated = parseGifStudioProject(JSON.stringify(v1), source);
assert(migrated.schemaVersion === 2, 'v1 project must migrate to schemaVersion 2.');
assert(migrated.scene.nodes.length === 1, 'v1 selection must migrate to a scene node.');
assert(migrated.scene.nodes[0]?.transform.anchorX === 0.5 && migrated.scene.nodes[0]?.transform.anchorY === 0.5, 'v1 migration must add centered anchors.');
assert(migrated.clips[0]?.targetNodeIds[0] === migrated.scene.nodes[0]?.id, 'migrated clip target must reference the migrated node.');
assert(JSON.stringify(migrated.snapshot) === JSON.stringify(snapshot), 'v1 migration must preserve the compatibility snapshot.');
migrated.export = { ...migrated.export, width: 640, height: 480, frameRate: 18, loopCount: 2, colors: 96, dither: 'floyd_steinberg', quality: 82, effort: 8, qualityPreset: 'custom' };

const json = serializeGifStudioProject(source, migrated);
const parsed = parseGifStudioProject(json, source);
assert(JSON.parse(json).schemaVersion === 2, 'serialization must write schemaVersion 2.');
assert(JSON.stringify(parsed) === JSON.stringify(migrated), 'v2 project must roundtrip without data loss.');
assert(parsed.export.width === 640 && parsed.export.frameRate === 18 && parsed.export.colors === 96 && parsed.export.loopCount === 2, 'PNG region export settings must survive serialization and parsing.');

const pdfSource: PdfSource = { ...source, kind: 'pdf', name: 'sample.pdf', pageCount: 2, currentPage: 1, pageWidth: 800, pageHeight: 600, renderScale: 1 };
const pdfProject = createGifStudioProject(pdfSource, { ...snapshot, selection: null });
assert(pdfProject.editor.mode === 'regions' && pdfProject.export.width === 800 && pdfProject.export.frameRate === 15, 'PDF region project must start with default export settings.');

const invalidTarget = JSON.parse(json);
invalidTarget.clips[0].targetNodeIds = ['missing-node'];
rejects(() => parseGifStudioProject(JSON.stringify(invalidTarget), source), 'unknown clip targets must be rejected.');

const invalidStart = JSON.parse(json);
invalidStart.clips[0].startMs = -1;
rejects(() => parseGifStudioProject(JSON.stringify(invalidStart), source), 'negative clip startMs must be rejected.');

const invalidDuration = JSON.parse(json);
invalidDuration.clips[0].durationMs = 0;
rejects(() => parseGifStudioProject(JSON.stringify(invalidDuration), source), 'zero clip durationMs must be rejected.');

const outsidePlayback = JSON.parse(json);
outsidePlayback.clips[0].startMs = 100;
rejects(() => parseGifStudioProject(JSON.stringify(outsidePlayback), source), 'clip end beyond playback duration must be rejected.');

const invalidColor = JSON.parse(json);
invalidColor.clips[0].params.accentColor = 'red';
rejects(() => parseGifStudioProject(JSON.stringify(invalidColor), source), 'invalid clip params must be rejected.');

const extendedParams = JSON.parse(json);
extendedParams.clips[0].params = {
  countFrom: 1,
  countTo: 100,
  prefix: '$',
  suffix: '%',
  bounce: true,
  hold: null,
  keyframes: [{ at: 0, value: 1 }, { at: 1, value: 100 }],
};
const extendedParsed = parseGifStudioProject(JSON.stringify(extendedParams), source);
assert(extendedParsed.clips[0]?.params.prefix === '$', 'JSON-safe extended effect params must roundtrip.');

const layerEffect = JSON.parse(json);
layerEffect.clips[0].presetId = 'count-up';
layerEffect.clips[0].params = {
  start: 0, end: 19900, decimals: 0, thousandsSeparator: ',', prefix: '', suffix: '원', valueEasing: 'ease-out',
  textStyle: { fontFamily: 'Arial', fontSize: 32, fontWeight: '700', fontStyle: 'normal', color: '#123456', textAlign: 'center', textBaseline: 'middle' },
};
layerEffect.scene.assets[0].source = {
  kind: 'runtime', format: 'svg', role: 'element', bounds: { x: 10, y: 20, width: 300, height: 200 }, label: 'price', fallback: false,
  text: { content: '0원', renderSpec: { fontFamily: 'Arial', fontSize: 32, fontWeight: '700', fontStyle: 'normal', color: '#123456', textAlign: 'center', textBaseline: 'middle' } },
};
const layerEffectParsed = parseGifStudioProject(JSON.stringify(layerEffect), source);
assert(layerEffectParsed.clips[0]?.presetId === 'count-up', 'new layer effect ids must parse in v2.');
assert(layerEffectParsed.clips[0]?.params.suffix === '원', 'normalized count-up params must roundtrip.');
const runtimeSource = layerEffectParsed.scene.assets[0]?.source;
assert(runtimeSource?.kind === 'runtime' && runtimeSource.text?.content === '0원', 'runtime text metadata must roundtrip.');

for (const [effectId, params] of [
  ['text-flash', { intensity: 0.8 }],
  ['layer-light-sweep', { direction: 'rtl' }],
  ['pop-bounce', { intensity: 1 }],
  ['slide-in', { direction: 'up', distance: 120 }],
  ['fade-in', {}],
  ['shake', { direction: 'vertical', cycles: 3 }],
  ['glow-pulse', { color: '#ffffff' }],
] as const) {
  const candidate = JSON.parse(json);
  candidate.clips[0].presetId = effectId;
  candidate.clips[0].params = params;
  assert(parseGifStudioProject(JSON.stringify(candidate), source).clips[0]?.presetId === effectId, `${effectId} must roundtrip in v2.`);
}

const invalidAnchor = JSON.parse(json);
invalidAnchor.scene.nodes[0].transform.anchorX = 1.1;
rejects(() => parseGifStudioProject(JSON.stringify(invalidAnchor), source), 'anchor outside 0..1 must be rejected.');

const excessiveDepth = JSON.parse(json);
excessiveDepth.clips[0].params = { a: { b: { c: { d: { e: { f: { g: 1 } } } } } } };
rejects(() => parseGifStudioProject(JSON.stringify(excessiveDepth), source), 'effect params exceeding depth limit must be rejected.');

const excessiveString = JSON.parse(json);
excessiveString.clips[0].params = { prefix: 'x'.repeat(4097) };
rejects(() => parseGifStudioProject(JSON.stringify(excessiveString), source), 'overlong effect param strings must be rejected.');

const mismatch = { ...source, size: source.size + 1 };
rejects(() => parseGifStudioProject(json, mismatch), 'source fingerprint mismatch must be rejected.');

console.log('GIF schema migration, anchors, extensible params limits, clips, and fingerprint verified');
