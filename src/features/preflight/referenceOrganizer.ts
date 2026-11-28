import { withDefaultInspectionRules } from './defaultInspectionProfile';
import { stablePreflightId } from './pdfTextExtraction';
import type { LocalReferenceSection } from './referenceExtraction';
import type {
  InspectionMatchMode,
  InspectionProfile,
  InspectionRule,
  InspectionRuleType,
  PreflightSeverity,
} from './preflightTypes';

export const REFERENCE_CATEGORIES = ['required', 'reference', 'forbidden', 'ignore'] as const;
export type ReferenceCategory = typeof REFERENCE_CATEGORIES[number];
export type ReferenceOrganizerOrigin = 'local' | 'ai' | 'manual';

export type ReferenceCandidate = {
  id: string;
  enabled: boolean;
  category: ReferenceCategory;
  label: string;
  expected: string;
  originalLabel: string;
  originalExpected: string;
  ruleType: InspectionRuleType;
  severity: PreflightSeverity;
  matchMode: InspectionMatchMode;
  sourceName: string;
  sourceLocation: string;
  sourceText: string;
  origin: ReferenceOrganizerOrigin;
  confidence?: number;
};

export type ReferenceOrganizerResult = {
  schemaVersion: 1;
  candidates: ReferenceCandidate[];
  warnings: string[];
  provider?: string;
  model?: string;
};

const AUTHORITATIVE_LABEL = /(모델|model|품번|제품명|제품\s*유형|인증|kc|전자파|정격|입력|출력|전압|전류|전력|크기|사이즈|치수|규격|무게|재질|제조|원산지|제조국|제조자|수입|판매|a\/s|전화|문의|주소|포장|수량|입수|quantity|n\.w|g\.w|색상|바코드|주의|경고|필수)/i;
const REFERENCE_LABEL = /(지원|호환|프로토콜|pps|pd\b|qc\b|특징|장점|세일즈|디자인|기술|설명|예상|권장|참고)/i;
const IGNORE_TEXT = /(주요\s*세일즈\s*포인트|한눈에\s*보는|목차|제품\s*개요|외관\s*설명|사용\s*방법|뭐가\s*좋은가|왜\s*세일즈\s*포인트|gan이\s*뭔가|실사용\s*관점의\s*장점)/i;
const FORBIDDEN_TEXT = /(표기\s*금지|사용\s*금지|금지\b|미지원|불가능|제외)/i;

function cleanText(value: string): string {
  return value.normalize('NFKC').replace(/\s+/g, ' ').trim();
}

function parseCandidateText(line: string): { label: string; expected: string } {
  const cleaned = line.replace(/^\s*[-*•·■✅⭐📌⚠️]+\s*/, '').trim();
  const delimited = cleaned.match(/^(.{1,120}?)(?:\s*[:：=]\s*|\t+)(.{1,2000})$/);
  if (delimited) return { label: cleanText(delimited[1]), expected: cleanText(delimited[2]) };

  const forbidden = cleaned.match(/^(.*?)(?:은|는|을|를)?\s*(?:표기\s*금지|사용\s*금지|금지|미지원|불가능)(?:\s*\([^)]*\))?\s*$/i);
  if (forbidden?.[1]?.trim()) return { label: '금지 표현', expected: cleanText(forbidden[1]) };

  return { label: cleanText(cleaned).slice(0, 200), expected: cleanText(cleaned).slice(0, 2000) };
}

function inferCategory(label: string, expected: string, sourceText: string): ReferenceCategory {
  const combined = `${label} ${expected} ${sourceText}`;
  if (FORBIDDEN_TEXT.test(combined)) return 'forbidden';
  if (IGNORE_TEXT.test(label) && label === expected) return 'ignore';
  if (AUTHORITATIVE_LABEL.test(label)) return 'required';
  if (REFERENCE_LABEL.test(combined)) return 'reference';
  if (label !== expected) return 'reference';
  if (expected.length > 120) return 'reference';
  return 'reference';
}

function inferRuleType(category: ReferenceCategory, label: string, expected: string): InspectionRuleType {
  if (category === 'forbidden') return 'forbiddenText';
  if (/(수량|입수|quantity)/i.test(label) && /\d/.test(expected)) return 'number';
  if (label === '필수 문구') return 'requiredText';
  return 'exactValue';
}

function inferSeverity(label: string, category: ReferenceCategory): PreflightSeverity {
  if (category === 'forbidden') return 'high';
  return /(모델|품번|인증|정격|입력|출력|전압|전류|크기|치수|규격|수량|입수|전화|문의|바코드)/i.test(label)
    ? 'critical'
    : 'high';
}

function candidateId(sourceName: string, sourceLocation: string, sourceText: string, index: number): string {
  return stablePreflightId('reference_candidate', { sourceName, sourceLocation, sourceText, index });
}

export function organizeReferenceSectionsLocally(sections: readonly LocalReferenceSection[]): ReferenceOrganizerResult {
  const candidates: ReferenceCandidate[] = [];
  const seen = new Set<string>();
  for (const section of sections) {
    const lines = section.text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    for (const [index, sourceText] of lines.entries()) {
      const { label, expected } = parseCandidateText(sourceText);
      if (!label || !expected) continue;
      const key = `${cleanText(label).toLocaleLowerCase('ko-KR')}\u0000${cleanText(expected).toLocaleLowerCase('ko-KR')}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const category = inferCategory(label, expected, sourceText);
      candidates.push({
        id: candidateId(section.sourceName, section.location, sourceText, index),
        enabled: category === 'required' || category === 'forbidden',
        category,
        label,
        expected,
        originalLabel: label,
        originalExpected: expected,
        ruleType: inferRuleType(category, label, expected),
        severity: inferSeverity(label, category),
        matchMode: 'normalized',
        sourceName: section.sourceName,
        sourceLocation: section.location,
        sourceText,
        origin: 'local',
      });
    }
  }
  return { schemaVersion: 1, candidates: candidates.slice(0, 400), warnings: [] };
}

function safeRuleId(candidate: ReferenceCandidate, index: number): string {
  const seed = stablePreflightId('confirmed_reference_rule', {
    id: candidate.id,
    label: candidate.label,
    expected: candidate.expected,
    index,
  }).replace(/[^A-Za-z0-9_-]/g, '');
  return `rule_ref_${seed.slice(-32)}`;
}

export function candidateToInspectionRule(candidate: ReferenceCandidate, index: number): InspectionRule {
  const category = candidate.category;
  const type = category === 'forbidden' ? 'forbiddenText' : candidate.ruleType;
  const expected = candidate.expected.trim();
  return {
    id: safeRuleId(candidate, index),
    label: candidate.label.trim() || `검수 기준 ${index + 1}`,
    type,
    expected: expected || undefined,
    severity: candidate.severity,
    matchMode: candidate.matchMode,
    sourceLabel: `${candidate.sourceName} · ${candidate.sourceLocation}`,
  };
}

export function inspectionProfileFromConfirmedCandidates(
  profileId: string,
  profileName: string,
  candidates: readonly ReferenceCandidate[],
): InspectionProfile {
  const confirmed = candidates
    .filter(candidate => candidate.enabled && (candidate.category === 'required' || candidate.category === 'forbidden'))
    .filter(candidate => candidate.label.trim() && candidate.expected.trim())
    .slice(0, 199)
    .map(candidateToInspectionRule);
  return withDefaultInspectionRules({
    schemaVersion: 1,
    id: profileId,
    name: profileName.trim() || '제작 검수 기준',
    rules: confirmed,
  });
}

export function referenceContextFromCandidates(candidates: readonly ReferenceCandidate[]): Array<{
  label: string;
  value: string;
  sourceLabel: string;
}> {
  return candidates
    .filter(candidate => candidate.enabled && candidate.category === 'reference')
    .filter(candidate => candidate.expected.trim())
    .slice(0, 100)
    .map(candidate => ({
      label: candidate.label.trim(),
      value: candidate.expected.trim(),
      sourceLabel: `${candidate.sourceName} · ${candidate.sourceLocation}`,
    }));
}

export function createManualReferenceCandidate(): ReferenceCandidate {
  const id = `reference_manual_${crypto.randomUUID().replace(/-/g, '')}`;
  return {
    id,
    enabled: true,
    category: 'required',
    label: '새 검수 기준',
    expected: '',
    originalLabel: '',
    originalExpected: '',
    ruleType: 'exactValue',
    severity: 'high',
    matchMode: 'normalized',
    sourceName: '직접 추가',
    sourceLocation: '사용자 편집',
    sourceText: '',
    origin: 'manual',
  };
}