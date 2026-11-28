import assert from 'node:assert/strict';
import { mergeAiReferenceOrganization } from './referenceOrganizerClient';
import { organizeReferenceSectionsLocally } from './referenceOrganizer';

const local = organizeReferenceSectionsLocally([{ sourceName: 'guide.pptx', location: '1슬라이드', text: '모델명\tPD-138KR\nPPS 지원: 갤럭시 초고속 충전' }]);
const model = local.candidates.find(item => item.label === '모델명')!;
const pps = local.candidates.find(item => item.label === 'PPS 지원')!;

const merged = mergeAiReferenceOrganization(local.candidates, {
  status: 'completed',
  provider: 'codex_bridge',
  model: 'gpt-5.5',
  result: {
    schemaVersion: 1,
    items: [
      { id: model.id, category: 'required', label: '모델명', expected: 'PD-138KR', ruleType: 'exactValue', severity: 'critical', confidence: 0.99 },
      { id: pps.id, category: 'reference', label: 'PPS 지원', expected: '갤럭시 초고속 충전', ruleType: 'exactValue', severity: 'medium', confidence: 0.94 },
    ],
  },
});

assert.equal(merged.provider, 'codex_bridge');
assert.equal(merged.model, 'gpt-5.5');
assert.equal(merged.candidates.find(item => item.id === model.id)?.origin, 'ai');
assert.equal(merged.candidates.find(item => item.id === pps.id)?.category, 'reference');
assert.equal(merged.candidates.find(item => item.id === pps.id)?.enabled, false);
assert.equal(merged.candidates.find(item => item.id === model.id)?.originalExpected, 'PD-138KR');

console.log('referenceOrganizerClient.verify: AI merge preserves originals and category semantics ok');