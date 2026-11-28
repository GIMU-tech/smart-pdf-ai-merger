import assert from 'node:assert/strict';
import {
  createManualReferenceCandidate,
  inspectionProfileFromConfirmedCandidates,
  organizeReferenceSectionsLocally,
  referenceContextFromCandidates,
} from './referenceOrganizer';

const organized = organizeReferenceSectionsLocally([
  {
    sourceName: '충전기 가이드.pptx',
    location: '1슬라이드',
    text: [
      '모델명\tPD-138KR',
      'KC 안전인증\tJU10155-25006',
      '최대 출력\t총 70W',
      'PPS(3.3V-11V/5A) 지원 → 삼성 갤럭시 초고속충전 2.0 대응 가능',
      'GaN이 뭔가',
      'S26 울트라 60W 표기 금지',
    ].join('\n'),
  },
]);

assert.equal(organized.candidates.find(item => item.label === '모델명')?.category, 'required');
assert.equal(organized.candidates.find(item => item.label === '모델명')?.enabled, true);
assert.equal(organized.candidates.find(item => item.expected.includes('PPS'))?.category, 'reference');
assert.equal(organized.candidates.find(item => item.expected.includes('PPS'))?.enabled, false);
assert.equal(organized.candidates.find(item => item.expected.includes('S26 울트라'))?.category, 'forbidden');
assert.equal(organized.candidates.find(item => item.expected.includes('S26 울트라'))?.ruleType, 'forbiddenText');

const editable = organized.candidates.map(item => ({ ...item }));
const model = editable.find(item => item.label === '모델명')!;
model.expected = 'PD-138KR-EDITED';
assert.equal(model.originalExpected, 'PD-138KR');
const pps = editable.find(item => item.expected.includes('PPS'))!;
pps.enabled = true;
const context = referenceContextFromCandidates(editable);
assert.equal(context.length, 1);
assert.match(context[0].value, /PPS/);

const profile = inspectionProfileFromConfirmedCandidates('profile_reference_test', '기준 테스트', editable);
assert.ok(profile.rules.some(rule => rule.label === '모델명' && rule.expected === 'PD-138KR-EDITED'));
assert.ok(profile.rules.some(rule => rule.type === 'forbiddenText'));
assert.ok(profile.rules.some(rule => rule.type === 'spellingSpacing'));
assert.ok(!profile.rules.some(rule => rule.expected?.includes('PPS')));

const many = Array.from({ length: 240 }, (_, index) => ({
  ...createManualReferenceCandidate(),
  id: `manual_${index}`,
  label: `기준 ${index}`,
  expected: String(index),
}));
const capped = inspectionProfileFromConfirmedCandidates('profile_cap', 'cap', many);
assert.equal(capped.rules.length, 200, '확정 규칙 199개 + 기본 맞춤법 규칙 1개로 제한해야 합니다.');

console.log('referenceOrganizer.verify: local classification, human edits, references, forbidden rules and 200-rule cap ok');