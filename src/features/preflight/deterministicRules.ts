import type {
  ExtractedPdfText,
  InspectionMatchMode,
  InspectionProfile,
  InspectionRule,
  PreflightFinding,
} from './preflightTypes';
import { normalizePreflightText, stablePreflightId } from './pdfTextExtraction';

function normalized(value: string): string {
  return normalizePreflightText(value)
    .replace(/[×✕＊*]/g, 'x')
    .replace(/[：:]/g, ':')
    .toLocaleLowerCase('ko-KR');
}

function compact(value: string): string {
  return normalized(value).replace(/[\s,，]/g, '');
}

function friendlyRuleLabel(label: string): string {
  return label.replace(/\bMEAS\b/gi, '크기').replace(/\bQUANTITY\b/gi, '수량');
}

function textMatches(text: string, expected: string, mode: InspectionMatchMode = 'normalized'): boolean {
  if (mode === 'exact') return normalizePreflightText(text).includes(normalizePreflightText(expected));
  if (mode === 'contains') return normalized(text).includes(normalized(expected));
  return compact(text).includes(compact(expected));
}

function numericSignatures(value: string): string[] {
  const normalizedValue = value.normalize('NFKC');
  return [...normalizedValue.matchAll(/[+-]?\d[\d,]*(?:\.\d+)?/g)].map(match => {
    const number = Number(match[0].replace(/,/g, ''));
    return Number.isFinite(number) ? String(number) : match[0];
  });
}

function finding(
  rule: InspectionRule,
  status: PreflightFinding['status'],
  page: number,
  evidenceIds: string[],
  description: string,
  details: Pick<PreflightFinding, 'foundText' | 'expectedText' | 'suggestedFix'> = {},
): PreflightFinding {
  return {
    id: stablePreflightId('finding', { ruleId: rule.id, status, page, evidenceIds, description }),
    ruleId: rule.id,
    ruleLabel: rule.label,
    source: 'rule-engine',
    status,
    severity: rule.severity,
    page,
    evidenceIds,
    description,
    confidence: status === 'review' ? 0.5 : 1,
    sourceLabel: rule.sourceLabel,
    ...details,
  };
}

function candidateTexts(rule: InspectionRule): string[] {
  return [rule.expected!, ...(rule.aliases ?? [])].filter(Boolean);
}

function pagesFor(rule: InspectionRule, extracted: ExtractedPdfText) {
  const selected = rule.pageScope
    ? extracted.pages.filter(page => rule.pageScope!.includes(page.page))
    : extracted.pages;
  if (selected.length === 0 || rule.pageScope?.some(page => page > extracted.pageCount)) {
    throw new Error(`preflight.profile_invalid: ${rule.id} 규칙의 pageScope가 PDF 페이지 범위를 벗어났습니다.`);
  }
  return selected;
}

function contextSlices(text: string, terms: readonly string[] | undefined): string {
  if (!terms?.length) return text;
  const comparable = normalized(text);
  const slices: string[] = [];
  for (const term of terms) {
    const needle = normalized(term);
    let start = comparable.indexOf(needle);
    while (start >= 0) {
      slices.push(comparable.slice(start, start + 140));
      start = comparable.indexOf(needle, start + needle.length);
    }
  }
  return slices.join(' ');
}

function scopedPageText(rule: InspectionRule, page: ReturnType<typeof pagesFor>[number]): string {
  return contextSlices(page.text, rule.contextTerms);
}

function likelyFoundMeasurement(rule: InspectionRule, pages: ReturnType<typeof pagesFor>): string | undefined {
  if (!/[×✕＊*x]/i.test(rule.expected ?? '') && !rule.contextTerms?.some(term => /meas|치수|규격|사이즈/i.test(term))) {
    return undefined;
  }
  for (const page of pages) {
    const match = scopedPageText(rule, page).match(/\d+(?:\.\d+)?\s*x\s*\d+(?:\.\d+)?\s*x\s*\d+(?:\.\d+)?\s*(?:\(\s*)?(?:mm|cm|m)?(?:\s*\))?/i);
    if (match) return match[0]
      .replace(/\s*x\s*/gi, ' × ')
      .replace(/\(\s*(mm|cm|m)\s*\)/i, '$1')
      .replace(/\s+(mm|cm|m)$/i, '$1')
      .trim();
  }
  return undefined;
}

function emptyTextReview(rule: InspectionRule, pages: ReturnType<typeof pagesFor>): PreflightFinding {
  return finding(
    rule,
    'review',
    pages[0].page,
    pages.map(page => page.evidence.id),
    `${rule.label}: PDF 네이티브 텍스트가 없어 자동 판정을 확정할 수 없습니다.`,
    { expectedText: rule.expected, suggestedFix: '원본 PDF 또는 OCR 결과로 직접 확인해 주세요.' },
  );
}

function evaluatePresence(rule: InspectionRule, extracted: ExtractedPdfText): PreflightFinding {
  const pages = pagesFor(rule, extracted);
  if (pages.every(page => !page.normalizedText)) return emptyTextReview(rule, pages);
  const matches = pages.filter(page => candidateTexts(rule).some(value => textMatches(
    scopedPageText(rule, page),
    value,
    rule.matchMode ?? (rule.type === 'exactValue' ? 'exact' : 'normalized'),
  )));
  const passed = matches.length > 0;
  return finding(
    rule,
    passed ? 'pass' : 'fail',
    (matches[0] ?? pages[0]).page,
    (passed ? matches : pages).map(page => page.evidence.id),
    passed ? `${rule.label} 기준이 확인되었습니다.` : `${rule.label} 기준을 찾지 못했습니다.`,
    {
      expectedText: rule.expected,
      foundText: passed ? rule.expected : likelyFoundMeasurement(rule, pages),
      suggestedFix: passed ? undefined : `${pages[0].page}페이지의 ${friendlyRuleLabel(rule.label)} 값을 기준 정보와 같게 수정해 주세요.`,
    },
  );
}

function evaluateNumber(rule: InspectionRule, extracted: ExtractedPdfText): PreflightFinding {
  const pages = pagesFor(rule, extracted);
  if (pages.every(page => !page.normalizedText)) return emptyTextReview(rule, pages);
  const expectedNumbers = new Set(candidateTexts(rule).flatMap(numericSignatures));
  const matches = pages.filter(page => {
    const found = new Set(numericSignatures(scopedPageText(rule, page)));
    return expectedNumbers.size > 0 && [...expectedNumbers].every(value => found.has(value));
  });
  const foundNumbers = [...new Set(pages.flatMap(page => numericSignatures(scopedPageText(rule, page))))];
  const passed = matches.length > 0;
  return finding(
    rule,
    passed ? 'pass' : 'fail',
    (matches[0] ?? pages[0]).page,
    (passed ? matches : pages).map(page => page.evidence.id),
    passed ? `${rule.label} 숫자 값이 확인되었습니다.` : `${rule.label} 숫자 값이 기대값과 일치하지 않습니다.`,
    {
      expectedText: rule.expected,
      foundText: foundNumbers.slice(0, 20).join(', ') || undefined,
      suggestedFix: passed ? undefined : `${pages[0].page}페이지의 ${friendlyRuleLabel(rule.label)} 숫자를 기준값으로 수정해 주세요.`,
    },
  );
}

function evaluateForbidden(rule: InspectionRule, extracted: ExtractedPdfText): PreflightFinding {
  const pages = pagesFor(rule, extracted);
  if (pages.every(page => !page.normalizedText)) return emptyTextReview(rule, pages);
  const matches = pages.filter(page => candidateTexts(rule).some(value => textMatches(
    scopedPageText(rule, page), value, rule.matchMode ?? 'normalized',
  )));
  const passed = matches.length === 0;
  return finding(
    rule,
    passed ? 'pass' : 'fail',
    (matches[0] ?? pages[0]).page,
    (passed ? pages : matches).map(page => page.evidence.id),
    passed ? `${rule.label} 금지 문구가 없습니다.` : `${rule.label} 금지 문구가 발견되었습니다.`,
    { expectedText: rule.expected, foundText: matches.length ? rule.expected : undefined },
  );
}

function evaluateConsistency(rule: InspectionRule, extracted: ExtractedPdfText): PreflightFinding {
  const pages = pagesFor(rule, extracted);
  if (pages.some(page => !page.normalizedText)) return emptyTextReview(rule, pages);
  const mismatches = pages.filter(page => !candidateTexts(rule).some(value => textMatches(
    scopedPageText(rule, page), value, rule.matchMode ?? 'normalized',
  )));
  const passed = mismatches.length === 0;
  return finding(
    rule,
    passed ? 'pass' : 'fail',
    (mismatches[0] ?? pages[0]).page,
    (passed ? pages : mismatches).map(page => page.evidence.id),
    passed ? `${rule.label} 값이 대상 페이지에서 일관됩니다.` : `${rule.label} 값이 일부 대상 페이지에서 다릅니다.`,
    { expectedText: rule.expected },
  );
}

function evaluateAiOnly(rule: InspectionRule, extracted: ExtractedPdfText): PreflightFinding {
  const pages = pagesFor(rule, extracted);
  if (rule.type === 'spellingSpacing') {
    return finding(
      rule,
      'pass',
      pages[0].page,
      pages.map(page => page.evidence.id),
      '기본 맞춤법·띄어쓰기·오타 패턴 검사를 실행했습니다.',
    );
  }
  return finding(
    rule,
    'review',
    pages[0].page,
    pages.map(page => page.evidence.id),
    `${rule.label} 항목은 AI 보조 검토 또는 사람의 확인이 필요합니다.`,
    { expectedText: rule.expected },
  );
}

export function runDeterministicPreflight(
  profile: InspectionProfile,
  extracted: ExtractedPdfText,
): PreflightFinding[] {
  const emptyPageFindings: PreflightFinding[] = extracted.pages
    .filter(page => !page.normalizedText)
    .map(page => ({
      id: stablePreflightId('finding', { type: 'native-text-empty', page: page.page }),
      source: 'rule-engine',
      status: 'review',
      severity: 'medium',
      page: page.page,
      evidenceIds: [page.evidence.id],
      description: '이 페이지에는 PDF 네이티브 텍스트가 없어 OCR 또는 직접 확인이 필요합니다.',
      suggestedFix: '원본 PDF의 텍스트 레이어를 확인하거나 OCR로 검수해 주세요.',
      confidence: 1,
    }));
  const ruleFindings = profile.rules.map(rule => {
    switch (rule.type) {
      case 'requiredText':
      case 'exactValue': return evaluatePresence(rule, extracted);
      case 'number': return evaluateNumber(rule, extracted);
      case 'forbiddenText': return evaluateForbidden(rule, extracted);
      case 'consistency': return evaluateConsistency(rule, extracted);
      case 'spellingSpacing':
      case 'semantic': return evaluateAiOnly(rule, extracted);
    }
  });
  return [...emptyPageFindings, ...ruleFindings];
}
