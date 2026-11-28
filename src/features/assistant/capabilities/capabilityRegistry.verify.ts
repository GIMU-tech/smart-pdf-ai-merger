import assert from 'node:assert/strict';
import { CAPABILITY_IDS, type ArtifactKind, type WorkflowArtifact } from '../core/capabilityTypes';
import {
  artifactMatchesCapabilityInput,
  CapabilityRegistryError,
  createCapabilityManifest,
  getCapability,
  isCapabilitySupported,
  listCapabilities,
  requireCapability,
  resolveExecutionMode,
  validateCapabilityChain,
  validateCapabilityRequest,
} from './capabilityRegistry';

function artifact(name: string, mimeType: string, kind: ArtifactKind = 'file'): WorkflowArtifact {
  return {
    id: name,
    kind,
    name,
    mimeType,
    size: 1,
    metadata: {},
    createdAt: 1,
  };
}

assert.deepEqual(
  listCapabilities().map(capability => capability.id),
  [...CAPABILITY_IDS],
  '초기 capability가 빠짐없이 한 번씩 등록되어야 합니다.',
);
assert.equal(getCapability('pdf.merge')?.title, 'PDF 병합');
assert.equal(getCapability('shell.exec'), undefined);
assert.throws(
  () => requireCapability('shell.exec'),
  (error: unknown) => error instanceof CapabilityRegistryError
    && error.code === 'capability.not_registered'
    && error.capabilityId === 'shell.exec',
);
assert.equal(isCapabilitySupported('pdf.merge'), true);
assert.equal(isCapabilitySupported('email.send'), false);
assert.equal(resolveExecutionMode('email.send'), 'unsupported');
const plannerManifest = createCapabilityManifest();
assert.equal(plannerManifest.version, 1);
assert.deepEqual(plannerManifest.capabilities.map(capability => capability.id), [...CAPABILITY_IDS]);
assert.equal('execute' in plannerManifest.capabilities[0], false);
assert.equal('editorTarget' in plannerManifest.capabilities[0], false);
assert.deepEqual(plannerManifest.capabilities[0].acceptedInputs[0].kinds, ['file', 'pdf-set']);

const expectedModes = {
  'pdf.merge': 'automatic',
  'pdf.split': 'automatic',
  'pdf.outline': 'automatic',
  'pdf.compare': 'automatic',
  'print.preflight.review': 'hybrid',
  'file.inspect': 'manual',
  'image.resize': 'automatic',
  'image.stitch': 'automatic',
  'image.split': 'hybrid',
  'html.collect': 'hybrid',
  'gif.create': 'hybrid',
  'video.toGif': 'hybrid',
} as const;
for (const [id, mode] of Object.entries(expectedModes)) {
  assert.equal(resolveExecutionMode(id), mode, `${id} 실행 모드는 registry가 결정해야 합니다.`);
}

const pdfA = artifact('a.pdf', 'application/pdf');
const pdfB = artifact('b.ai', 'application/pdf');
assert.equal(validateCapabilityRequest('pdf.merge', {
  artifacts: [pdfA, pdfB], parameters: { outputName: 'merged' },
}).valid, true);
assert.equal(validateCapabilityRequest('pdf.merge', {
  artifacts: [pdfA, artifact('vector.svg', 'image/svg+xml')], parameters: {},
}).valid, true, 'PDF merge 입력 형식은 기존 executor의 이미지 확장자 계약과 일치해야 합니다.');
assert.equal(validateCapabilityRequest('pdf.merge', {
  artifacts: [pdfA, artifact('unsupported.avif', 'image/avif')], parameters: {},
}).valid, false, '기존 PDF executor가 이미지로 처리하지 않는 형식은 registry에서 차단해야 합니다.');
assert.deepEqual(validateCapabilityRequest('pdf.merge', {
  artifacts: [pdfA], parameters: {},
}), {
  valid: false,
  issues: [{
    code: 'input.count',
    message: '병합 파일 입력은 2개 이상, 제한 없음 이하여야 합니다.',
  }],
});

const unsupportedInput = validateCapabilityRequest('pdf.split', {
  artifacts: [artifact('photo.png', 'image/png')], parameters: {},
});
assert.equal(unsupportedInput.valid, false);
assert.equal(unsupportedInput.issues[0]?.code, 'input.format');

const missingRequired = validateCapabilityRequest('image.resize', {
  artifacts: [artifact('photo.png', 'image/png')], parameters: {},
});
assert.equal(missingRequired.valid, false);
assert.equal(missingRequired.issues[0]?.code, 'parameter.required');

const invalidRange = validateCapabilityRequest('image.resize', {
  artifacts: [artifact('photo.png', 'image/png')], parameters: { width: 0 },
});
assert.equal(invalidRange.valid, false);
assert.equal(invalidRange.issues[0]?.code, 'parameter.range');

assert.equal(validateCapabilityRequest('pdf.compare', {
  artifacts: [pdfA, pdfB], parameters: {
    sensitivity: 72, timeoutMs: 600000, aiReviewEnabled: true, aiReviewPolicy: 'false-positive-first',
  },
}).valid, true);
assert.equal(validateCapabilityRequest('pdf.compare', {
  artifacts: [pdfA, pdfB], parameters: { sensitivity: 101 },
}).valid, false, 'PDF 비교 정밀도는 서버가 지원하는 1~100 범위여야 합니다.');

const preflight = getCapability('print.preflight.review')!;
assert.equal(validateCapabilityRequest('print.preflight.review', {
  artifacts: [pdfA], parameters: {},
}).valid, true, 'profile이 없어도 기본 문서 자체 검수 요청은 유효해야 합니다.');
assert.equal(preflight.requiresHandoff?.({ artifacts: [pdfA], parameters: {} }), false, '비교 기준 없이 기본 문서 자체 검수를 자동 실행할 수 있어야 합니다.');
assert.equal(preflight.handoff?.targetTab, 'preflight');
const validProfileJson = JSON.stringify({
  schemaVersion: 1,
  id: 'profile_product_leaflet',
  name: '제품 리플릿',
  rules: [{
    id: 'rule_model_name', label: '모델명', type: 'exactValue', expected: 'LE-0210500', severity: 'critical',
  }],
});
assert.equal(validateCapabilityRequest('print.preflight.review', {
  artifacts: [pdfA], parameters: { profileJson: validProfileJson, aiReviewEnabled: true },
}).valid, true);
assert.equal(preflight.requiresHandoff?.({ artifacts: [pdfA], parameters: { profileJson: validProfileJson } }), false);
const invalidProfile = validateCapabilityRequest('print.preflight.review', {
  artifacts: [pdfA], parameters: { profileJson: '{"schemaVersion":1}' },
});
assert.equal(invalidProfile.valid, false);
assert.equal(invalidProfile.issues[0]?.code, 'preflight.profile_invalid');

const unknownParameter = validateCapabilityRequest('pdf.merge', {
  artifacts: [pdfA, pdfB], parameters: { path: 'C:/secret.pdf' },
});
assert.equal(unknownParameter.valid, false);
assert.equal(unknownParameter.issues[0]?.code, 'parameter.unknown');

const htmlMissingSource = validateCapabilityRequest('html.collect', {
  artifacts: [], parameters: {},
});
assert.equal(htmlMissingSource.valid, true, 'missing hybrid input must reach the safe handoff predicate');
assert.equal(getCapability('html.collect')?.requiresHandoff?.({ artifacts: [], parameters: {} }), true);
assert.equal(validateCapabilityRequest('html.collect', {
  artifacts: [], parameters: { htmlText: '<img src="a.png">' },
}).valid, true);

const gifCapability = getCapability('gif.create');
assert.deepEqual(gifCapability?.parameterSchema.properties.presetId?.enum, [
  'marker-sweep', 'spotlight', 'border-pulse', 'fade-pulse', 'light-sweep', 'click-pointer', 'pop-zoom',
]);
assert.deepEqual(gifCapability?.parameterSchema.properties.effectId?.enum, [
  'text-flash', 'layer-light-sweep', 'count-up', 'pop-bounce', 'slide-in', 'fade-in', 'shake', 'glow-pulse',
]);
assert.equal(validateCapabilityRequest('gif.create', {
  artifacts: [artifact('design.png', 'image/png')],
  parameters: {
    width: 860, fps: 15, loop: true, effectId: 'count-up', targetLayer: '가격', durationMs: 1200,
    countFrom: 0, countTo: 19900, prefix: '', suffix: '원',
  },
}).valid, true, 'GIF layer handoff parameters must match the current motion editor.');
assert.equal(validateCapabilityRequest('gif.create', {
  artifacts: [artifact('design.png', 'image/png')],
  parameters: { presetId: 'light-sweep', effectId: 'text-flash' },
}).valid, false, 'region preset and layer effect cannot target two different selection modes at once.');
assert.equal(validateCapabilityRequest('gif.create', {
  artifacts: [artifact('design.png', 'image/png')], parameters: { effectId: 'invented-effect' },
}).valid, false, 'unimplemented GIF effects must be rejected by the registry.');
assert.equal(validateCapabilityRequest('video.toGif', {
  artifacts: [artifact('clip.mp4', 'video/mp4')], parameters: { startSeconds: 2, width: 1200, fps: 20, loop: false },
}).valid, true, 'partial video range must stay valid so the missing endpoint can be selected in the editor.');

assert.equal(getCapability('file.inspect')?.description.includes('PSB'), false);
assert.equal(validateCapabilityRequest('file.inspect', {
  artifacts: [artifact('unsupported.psb', 'image/vnd.adobe.photoshop')], parameters: {},
}).valid, false, '웹 뷰어가 해석할 수 없는 PSB는 file.inspect 입력에서 차단해야 합니다.');
assert.equal(validateCapabilityRequest('gif.create', {
  artifacts: [artifact('unsupported.psb', 'image/vnd.adobe.photoshop')], parameters: {},
}).valid, false, 'PSB는 GIF 프로젝트 입력으로도 등록하지 않아야 합니다.');
assert.equal(validateCapabilityChain('video.toGif', 'gif.create').valid, false,
  '완성 GIF를 다시 디자인 GIF 입력으로 연결하면 안 됩니다.');
assert.deepEqual(getCapability('image.resize')?.outputTypes, ['file']);
assert.deepEqual(getCapability('image.split')?.outputTypes, ['file']);
assert.deepEqual(getCapability('html.collect')?.outputTypes, ['file', 'report']);
assert.equal(validateCapabilityChain('html.collect', 'image.resize').valid, true);
assert.equal(validateCapabilityChain('html.collect', 'pdf.split').valid, false);
assert.equal(artifactMatchesCapabilityInput('image.resize', artifact('collected.png', 'image/png')), true);
assert.equal(artifactMatchesCapabilityInput(
  'image.resize', artifact('manifest.json', 'application/json', 'report'),
), false);

const unknownCapability = validateCapabilityRequest('model.invented', {
  artifacts: [], parameters: {},
});
assert.equal(unknownCapability.valid, false);
assert.equal(unknownCapability.issues[0]?.code, 'capability.not_registered');

for (const descriptor of listCapabilities()) {
  assert.ok(descriptor.acceptedInputs.length > 0);
  assert.ok(descriptor.editorTarget.targetTab);
  assert.ok(Array.isArray(descriptor.parameterSchema.required));
  if (descriptor.executionMode === 'manual' || descriptor.executionMode === 'hybrid') {
    assert.ok(descriptor.handoff, `${descriptor.id}에는 수동 handoff가 필요합니다.`);
  }
  if (descriptor.executionMode === 'hybrid') {
    assert.ok(descriptor.requiresHandoff, `${descriptor.id}에는 안전한 handoff 판정 함수가 필요합니다.`);
  }
  for (const targetId of descriptor.canChainTo) {
    assert.equal(
      validateCapabilityChain(descriptor.id, targetId).valid,
      true,
      `${descriptor.id} -> ${targetId} 연결은 output/input artifact 종류가 호환되어야 합니다.`,
    );
  }
}

console.log('capabilityRegistry.verify: registration, lookup, mode, input and parameter validation ok');
