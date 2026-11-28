import type { ExtractedPdfText, InspectionProfile, InspectionRule, PreflightSeverity } from './preflightTypes';
import { withDefaultInspectionRules } from './defaultInspectionProfile';
import { normalizePreflightText, stablePreflightId } from './pdfTextExtraction';
import type { LocalReferenceSection } from './referenceExtraction';

export type LocalReferenceFact = {
  id: string;
  label: string;
  expected: string;
  sourceLabel: string;
  rule: InspectionRule;
};

export type LocalProfileCompilation = {
  profile: InspectionProfile;
  facts: LocalReferenceFact[];
  warnings: string[];
};

function normalized(value: string): string {
  return normalizePreflightText(value).toLocaleLowerCase('ko-KR');
}

function safeRuleId(index: number, label: string, expected: string): string {
  return `rule_${index + 1}_${stablePreflightId('local', { label, expected }).slice(-12)}`;
}

function splitReferenceLines(sections: readonly LocalReferenceSection[]) {
  return sections.flatMap(section => section.text
    .split(/\r?\n/)
    .map(line => line.replace(/^\s*[-*•·]\s*/, '').trim())
    .filter(Boolean)
    .map(line => ({ line, sourceLabel: `${section.sourceName} · ${section.location}` })));
}

function parseLine(line: string): { label: string; expected: string } | null {
  const delimiter = line.match(/^(.{1,100}?)(?:\s*[:：=]\s*|\t+)(.{1,2000})$/);
  if (delimiter) return { label: delimiter[1].trim(), expected: delimiter[2].trim() };
  const sentence = line.match(/^(.{1,80}?)(?:은|는)\s+(.{1,500})$/);
  if (sentence) return { label: sentence[1].trim(), expected: sentence[2].replace(/(?:입니다|이다)[.!]?$/, '').trim() };
  if (line.length >= 2 && line.length <= 300) return { label: '필수 문구', expected: line };
  return null;
}

function scopeKind(label: string): 'inner' | 'outer' | null {
  if (/(내부\s*박스|내박스|inner\s*(?:box|carton)|内盒)/i.test(label)) return 'inner';
  if (/(외부\s*박스|외박스|outer\s*(?:box|carton)|外箱)/i.test(label)) return 'outer';
  return null;
}

function scopedPages(extracted: ExtractedPdfText, kind: 'inner' | 'outer' | null): { pages?: number[]; inferred: boolean } {
  if (!kind) return { inferred: false };
  const marker = kind === 'inner'
    ? /(内盒|내부\s*박스|inner\s*(?:box|carton))/i
    : /(外箱|외부\s*박스|outer\s*(?:box|carton))/i;
  const pages = extracted.pages.filter(page => marker.test(page.text)).map(page => page.page);
  if (pages.length) return { pages, inferred: false };
  if (extracted.pageCount >= 2) return { pages: [kind === 'inner' ? 1 : 2], inferred: true };
  return { inferred: false };
}

function contextTerms(label: string): string[] | undefined {
  if (/(meas|치수|규격|사이즈)/i.test(label)) return ['MEAS'];
  if (/(quantity|수량|입수)/i.test(label)) return ['QUANTITY'];
  if (/(모델|model)/i.test(label)) return ['Model No.', '모델명'];
  return undefined;
}

function ruleType(label: string, expected: string): InspectionRule['type'] {
  if (/(금지|사용\s*금지|제외)/.test(label)) return 'forbiddenText';
  if (/(quantity|수량|입수)/i.test(label) && /\d/.test(expected)) return 'number';
  return label === '필수 문구' ? 'requiredText' : 'exactValue';
}

function severity(label: string): PreflightSeverity {
  return /(모델|품번|meas|치수|규격|quantity|수량|입수|인쇄물\s*번호|전화|문의)/i.test(label)
    ? 'critical'
    : 'high';
}

export function compileLocalInspectionProfile(options: {
  profileId: string;
  profileName: string;
  sections: readonly LocalReferenceSection[];
  target: ExtractedPdfText;
}): LocalProfileCompilation {
  const warnings: string[] = [];
  const maxProfileRules = 200;
  const defaultRuleReserve = 1;
  const maxReferenceRules = maxProfileRules - defaultRuleReserve;
  const parsed = splitReferenceLines(options.sections)
    .map(item => ({ ...item, parsed: parseLine(item.line) }))
    .filter((item): item is typeof item & { parsed: { label: string; expected: string } } => Boolean(item.parsed));
  const unique = parsed.filter((item, index, all) => {
    const key = `${normalized(item.parsed.label)}\u0000${normalized(item.parsed.expected)}`;
    return index === all.findIndex(candidate => (
      `${normalized(candidate.parsed!.label)}\u0000${normalized(candidate.parsed!.expected)}` === key
    ));
  });
  const deduplicated = unique.slice(0, maxReferenceRules);
  if (unique.length > maxReferenceRules) {
    warnings.push(`기본 문서 자체 검수 규칙을 포함해 최대 ${maxProfileRules}개까지 사용할 수 있어 비교 자료 규칙은 앞의 ${maxReferenceRules}개만 사용했습니다.`);
  }

  const facts = deduplicated.map((item, index): LocalReferenceFact => {
    const { label, expected } = item.parsed;
    const kind = scopeKind(label);
    const scope = scopedPages(options.target, kind);
    if (scope.inferred) warnings.push(`${label}: PDF에서 박스 구분 문구를 읽지 못해 ${scope.pages?.[0]}페이지로 추정했습니다.`);
    const rule: InspectionRule = {
      id: safeRuleId(index, label, expected),
      label,
      type: ruleType(label, expected),
      expected,
      severity: severity(label),
      matchMode: 'normalized',
      pageScope: scope.pages,
      contextTerms: contextTerms(label),
      sourceLabel: item.sourceLabel,
    };
    return { id: rule.id, label, expected, sourceLabel: item.sourceLabel, rule };
  });
  const profile = withDefaultInspectionRules({
    schemaVersion: 1,
    id: options.profileId,
    name: options.profileName.trim() || '로컬 제작 검수 기준',
    rules: facts.map(fact => fact.rule),
  });
  const defaultFacts: LocalReferenceFact[] = profile.rules
    .filter(rule => !facts.some(fact => fact.rule.id === rule.id))
    .map(rule => ({
      id: rule.id,
      label: rule.label,
      expected: '문서 자체 자동 검사',
      sourceLabel: rule.sourceLabel ?? '기본 검수',
      rule,
    }));
  return {
    profile,
    facts: [...facts, ...defaultFacts],
    warnings: [...new Set(warnings)],
  };
}
