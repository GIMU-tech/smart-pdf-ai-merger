import type { InspectionProfile, InspectionRule } from './preflightTypes';

const DEFAULT_SPELLING_RULE: InspectionRule = {
  id: 'rule_basic_spelling_spacing',
  label: '맞춤법·띄어쓰기·오타',
  type: 'spellingSpacing',
  severity: 'low',
  ignoredTerms: ['GANI', 'FLOW'],
  sourceLabel: '기본 문서 자체 검수',
};

export function createDefaultInspectionProfile(
  id = 'profile_basic_document_review',
  name = '기본 문서 자체 검수',
): InspectionProfile {
  return { schemaVersion: 1, id, name, rules: [{ ...DEFAULT_SPELLING_RULE }] };
}

export function withDefaultInspectionRules(profile: InspectionProfile): InspectionProfile {
  if (profile.rules.some(rule => rule.type === 'spellingSpacing')) return profile;
  return { ...profile, rules: [...profile.rules, { ...DEFAULT_SPELLING_RULE }] };
}

