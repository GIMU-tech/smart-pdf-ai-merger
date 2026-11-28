import { stablePreflightId } from './pdfTextExtraction';
import type { ExtractedPdfText, InspectionProfile, PreflightFinding, ReviewEvidence } from './preflightTypes';

type SuggestedPattern = {
  pattern: RegExp;
  replacement: string | ((found: string) => string);
  reason: string;
  confidence: number;
};

const DUPLICATE_WORD_EXCLUSIONS = new Set([
  'g', 'kg', 'mg', 'ml', 'l', 'mm', 'cm', 'm', 'km', 'ea', 'pcs', 'pc',
]);

const TYPO_PATTERNS: SuggestedPattern[] = [
  { pattern: /안되요|되요/g, replacement: found => found === '안되요' ? '안 돼요' : '돼요', reason: '‘되어요’의 준말과 띄어쓰기를 확인해 주세요.', confidence: 0.98 },
  { pattern: /됬/g, replacement: '됐', reason: '‘되었’의 준말은 ‘됐’입니다.', confidence: 0.98 },
  { pattern: /어떻해/g, replacement: '어떻게', reason: '방법을 묻는 표현은 ‘어떻게’입니다.', confidence: 0.98 },
  { pattern: /몇일/g, replacement: '며칠', reason: '날짜나 기간을 나타낼 때는 ‘며칠’입니다.', confidence: 0.97 },
  { pattern: /오랫만/g, replacement: '오랜만', reason: '표준 표기는 ‘오랜만’입니다.', confidence: 0.97 },
  { pattern: /일일히/g, replacement: '일일이', reason: '표준 표기는 ‘일일이’입니다.', confidence: 0.97 },
  { pattern: /왠만/g, replacement: '웬만', reason: '표준 표기는 ‘웬만’입니다.', confidence: 0.96 },
  { pattern: /깨끗히/g, replacement: '깨끗이', reason: '부사형은 ‘깨끗이’입니다.', confidence: 0.96 },
  { pattern: /희안/g, replacement: '희한', reason: '표준 표기는 ‘희한’입니다.', confidence: 0.96 },
  { pattern: /할수(?=\s|있|없|록|밖|$|[,.!?])/g, replacement: '할 수', reason: '의존 명사 ‘수’는 앞말과 띄어 씁니다.', confidence: 0.92 },
  { pattern: /(?<=[가-힣])수(?=있|없)/g, replacement: '수 ', reason: '‘수 있다/없다’ 구성의 띄어쓰기를 확인해 주세요.', confidence: 0.88 },
  { pattern: /되어있(?=[가-힣\s,.!?]|$)/g, replacement: '되어 있', reason: '보조 용언 띄어쓰기를 확인해 주세요.', confidence: 0.88 },
  { pattern: /것같(?=[가-힣\s,.!?]|$)/g, replacement: '것 같', reason: '‘것 같다’ 구성은 띄어 씁니다.', confidence: 0.9 },
  { pattern: /뿐만아니라/g, replacement: '뿐만 아니라', reason: '‘뿐만 아니라’의 띄어쓰기를 확인해 주세요.', confidence: 0.94 },
  { pattern: /더이상/g, replacement: '더 이상', reason: '‘더 이상’은 띄어 씁니다.', confidence: 0.9 },
  { pattern: /(?<=[가-힣])할때(?=\s|$|[,.!?])/g, replacement: found => found.replace('할때', '할 때'), reason: '의존 명사 ‘때’는 앞말과 띄어 씁니다.', confidence: 0.9 },
];

function finding(
  rule: InspectionProfile['rules'][number],
  evidence: ReviewEvidence,
  suffix: unknown,
  foundText: string,
  expectedText: string | undefined,
  description: string,
  confidence: number,
): PreflightFinding {
  return {
    id: stablePreflightId('finding', { ruleId: rule.id, page: evidence.page, suffix }),
    ruleId: rule.id,
    ruleLabel: rule.label,
    source: 'rule-engine',
    status: 'review',
    severity: rule.severity,
    page: evidence.page,
    evidenceIds: [evidence.id],
    foundText,
    expectedText,
    description,
    suggestedFix: expectedText ? `‘${expectedText}’ 표기를 검토해 주세요.` : '원문에서 표시된 부분을 직접 확인해 주세요.',
    sourceLabel: rule.sourceLabel,
    confidence,
  };
}

function replacementFor(pattern: SuggestedPattern, found: string): string {
  return typeof pattern.replacement === 'function' ? pattern.replacement(found) : found.replace(pattern.pattern, pattern.replacement);
}

function pageFindings(
  rule: InspectionProfile['rules'][number],
  evidence: ReviewEvidence,
): PreflightFinding[] {
  const text = evidence.text;
  const findings: PreflightFinding[] = [];

  const repeatedCandidates = (evidence.regions ?? []).filter(region => (
    region.spacingClass !== 'uniform-tracking'
    && /^[0-9가-힣\s]+$/.test(region.text)
    && /[가-힣]{2,}/.test(region.text.replace(/\s+/g, ''))
  ));
  const repeatedGroups = new Map<string, typeof repeatedCandidates>();
  for (const region of repeatedCandidates) {
    const key = region.text.replace(/\s+/g, '');
    repeatedGroups.set(key, [...(repeatedGroups.get(key) ?? []), region]);
  }
  for (const variants of repeatedGroups.values()) {
    const uniqueTexts = [...new Set(variants.map(region => region.text.replace(/\s+/g, ' ').trim()))];
    if (uniqueTexts.length < 2) continue;
    const preferred = uniqueTexts.reduce((best, current) => {
      const boundaries = (current.match(/(?<=[가-힣])\s+(?=[가-힣])/g) ?? []).length;
      const bestBoundaries = (best.match(/(?<=[가-힣])\s+(?=[가-힣])/g) ?? []).length;
      return boundaries > bestBoundaries ? current : best;
    });
    for (const current of uniqueTexts) {
      if (current === preferred) continue;
      findings.push({
        ...finding(
          rule,
          evidence,
          { kind: 'repeated-spacing-variant', current, preferred },
          current,
          preferred,
          `같은 페이지에 공백을 제외하면 동일한 문구가 서로 다른 띄어쓰기로 반복되었습니다. 반복 패널의 표기를 통일해 주세요.`,
          0.94,
        ),
        diagnosticCode: 'spacing.repeated_variant',
      });
    }
  }

  for (const region of evidence.regions ?? []) {
    if (region.spacingClass === 'uniform-tracking') continue;
    const phonePattern = /\b(\d{2,4})-(\d{1,3})\s+(\d{1,4})\b/g;
    for (const match of region.text.matchAll(phonePattern)) {
      const expected = `${match[1]}-${match[2]}${match[3]}`;
      findings.push({
        ...finding(
          rule,
          evidence,
          { kind: 'phone-internal-space', regionId: region.id, index: match.index, found: match[0], expected },
          match[0],
          expected,
          `전화번호 숫자 묶음 안에 불필요한 공백이 있습니다.`,
          0.99,
        ),
        diagnosticCode: 'spacing.phone_internal',
      });
    }

    const dimensionPattern = /\b\d+(?:\s*[×xX]\s*\d+){2,}(?:\s*\([^)]*\)|\s*[A-Za-z]+)?/g;
    for (const match of region.text.matchAll(dimensionPattern)) {
      const operators = [...match[0].matchAll(/(\s*)[×xX](\s*)/g)]
        .map(operator => ({ left: operator[1].length > 0, right: operator[2].length > 0 }));
      const styles = new Set(operators.map(operator => `${operator.left}:${operator.right}`));
      const asymmetric = operators.some(operator => operator.left !== operator.right);
      if (!asymmetric && styles.size <= 1) continue;
      const expected = match[0].replace(/\s*[×xX]\s*/g, ' × ');
      findings.push({
        ...finding(
          rule,
          evidence,
          { kind: 'dimension-spacing', regionId: region.id, index: match.index, found: match[0], expected },
          match[0],
          expected,
          `치수 구분 기호 주변의 공백 형식이 한 문구 안에서 서로 다릅니다.`,
          0.97,
        ),
        diagnosticCode: 'spacing.dimension_inconsistent',
      });
    }
  }

  for (const suggestion of TYPO_PATTERNS) {
    suggestion.pattern.lastIndex = 0;
    for (const match of text.matchAll(suggestion.pattern)) {
      const found = match[0];
      const expected = replacementFor(suggestion, found);
      findings.push(finding(
        rule,
        evidence,
        { kind: 'known-pattern', index: match.index, found, expected },
        found,
        expected,
        `‘${found}’ 표기가 의심됩니다. ${suggestion.reason}`,
        suggestion.confidence,
      ));
    }
  }

  const repeatedWord = /(^|[\s,.;:!?])([가-힣A-Za-z]{2,})\s+\2(?=$|[\s,.;:!?])/g;
  const duplicateSources = evidence.regions?.length
    ? evidence.regions
    : text.split(/\r?\n/).filter(Boolean).map((line, index) => ({
      id: `line-${index}`,
      text: line,
      gapRatios: [] as number[],
    }));
  for (const region of duplicateSources) {
    for (const match of region.text.matchAll(repeatedWord)) {
      const normalizedRegion = region.text.replace(/\s+/g, ' ').trim();
      const repeatedPair = `${match[2]} ${match[2]}`;
      if (DUPLICATE_WORD_EXCLUSIONS.has(match[2].toLocaleLowerCase('en-US'))) continue;
      const separatedTableCells = normalizedRegion === repeatedPair
        && (region.gapRatios?.some(ratio => ratio > 2) ?? false);
      if (separatedTableCells) continue;

      findings.push(finding(
        rule,
        evidence,
        { kind: 'duplicate-word', regionId: region.id, index: match.index, word: match[2] },
        repeatedPair,
        match[2],
        `‘${match[2]}’가 같은 문장 영역에서 연달아 반복되었습니다. 의도한 표현인지 확인해 주세요.`,
        0.95,
      ));
    }
  }

  const punctuation = /\s+([,.;:!?])/g;
  for (const match of text.matchAll(punctuation)) {
    findings.push(finding(
      rule,
      evidence,
      { kind: 'punctuation-space', index: match.index, mark: match[1] },
      match[0],
      match[1],
      `문장부호 ‘${match[1]}’ 앞의 불필요한 공백이 의심됩니다.`,
      0.9,
    ));
  }

  const repeatedPunctuation = /([!?])\1{2,}/g;
  for (const match of text.matchAll(repeatedPunctuation)) {
    findings.push(finding(
      rule,
      evidence,
      { kind: 'repeated-punctuation', index: match.index, found: match[0] },
      match[0],
      match[1],
      '문장부호가 세 번 이상 반복되었습니다. 인쇄용 문구로 의도한 표현인지 확인해 주세요.',
      0.88,
    ));
  }

  return findings;
}

export function runBasicLanguageChecks(
  profile: InspectionProfile,
  extracted: ExtractedPdfText,
): PreflightFinding[] {
  const rule = profile.rules.find(item => item.type === 'spellingSpacing');
  if (!rule) return [];
  const ignored = new Set((rule.ignoredTerms ?? []).map(value => value.toLocaleLowerCase('ko-KR')));
  const findings = extracted.pages.flatMap(page => pageFindings(rule, page.evidence))
    .filter(item => !ignored.has((item.foundText ?? '').toLocaleLowerCase('ko-KR')));
  const unique = new Map(findings.map(item => [`${item.page}:${item.foundText}:${item.expectedText}`, item]));
  return [...unique.values()].slice(0, 100);
}
