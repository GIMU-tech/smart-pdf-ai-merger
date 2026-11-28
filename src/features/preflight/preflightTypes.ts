export const INSPECTION_RULE_TYPES = [
  'requiredText',
  'exactValue',
  'number',
  'forbiddenText',
  'consistency',
  'spellingSpacing',
  'semantic',
] as const;

export type InspectionRuleType = typeof INSPECTION_RULE_TYPES[number];
export type PreflightSeverity = 'critical' | 'high' | 'medium' | 'low';
export type InspectionMatchMode = 'exact' | 'normalized' | 'contains';

export type InspectionRule = {
  id: string;
  label: string;
  type: InspectionRuleType;
  expected?: string;
  aliases?: string[];
  ignoredTerms?: string[];
  severity: PreflightSeverity;
  pageScope?: number[];
  matchMode?: InspectionMatchMode;
  contextTerms?: string[];
  sourceLabel?: string;
};

export type InspectionProfile = {
  schemaVersion: 1;
  id: string;
  name: string;
  rules: InspectionRule[];
};

export type ReviewEvidence = {
  id: string;
  kind: 'native-text' | 'ocr-text';
  page: number;
  text: string;
  normalizedText: string;
  confidence: number;
  sourceDiffIds: string[];
  regions?: Array<{
    id: string;
    text: string;
    normalizedText?: string;
    compactText?: string;
    spacingClass?: 'normal' | 'uniform-tracking' | 'irregular' | 'unknown';
    gapRatios?: number[];
    tokenLengths?: number[];
    source?: 'native-text' | 'ocr-text';
    confidence: number;
    dpi: number;
    bbox: { x: number; y: number; width: number; height: number };
    fragments?: Array<{
      text: string;
      normalizedText?: string;
      compactText?: string;
      bbox: { x: number; y: number; width: number; height: number };
    }>;
  }>;
};

export type ExtractedPdfText = {
  pageCount: number;
  pages: Array<{
    page: number;
    text: string;
    normalizedText: string;
    evidence: ReviewEvidence;
  }>;
  ocr?: {
    status: 'not-needed' | 'completed' | 'failed' | 'unavailable';
    engine?: string;
    languages?: string[];
    pages: number[];
    averageConfidence?: number;
    warnings: string[];
  };
};

export type PreflightPageImage = {
  page: number;
  mimeType: 'image/jpeg';
  dataUrl: string;
  width: number;
  height: number;
};

export type PreflightFinding = {
  id: string;
  ruleId?: string;
  ruleLabel?: string;
  source: 'rule-engine' | 'ai';
  status: 'pass' | 'fail' | 'review';
  severity: PreflightSeverity;
  page: number;
  evidenceIds: string[];
  foundText?: string;
  expectedText?: string;
  description: string;
  suggestedFix?: string;
  sourceLabel?: string;
  confidence: number;
  diagnosticCode?:
    | 'spacing.irregular_internal'
    | 'spacing.repeated_variant'
    | 'spacing.phone_internal'
    | 'spacing.dimension_inconsistent';
};

export type PreflightReport = {
  schemaVersion: 1;
  profileId: string;
  findings: PreflightFinding[];
  localFindings?: PreflightFinding[];
  evidence: ReviewEvidence[];
  summary: { pass: number; fail: number; review: number };
  reviewMode?: 'local' | 'ai';
  aiReviewStatus: 'completed' | 'skipped' | 'failed';
  aiProvider?: string;
  aiModel?: string;
  aiReviewWarning?: string;
  aiVisualPages?: number[];
  aiVisualWarning?: string;
  ocrStatus?: NonNullable<ExtractedPdfText['ocr']>['status'];
  ocrEngine?: string;
  ocrPages?: number[];
  ocrAverageConfidence?: number;
  ocrWarnings?: string[];
  reviewPackage?: {
    packageId: string;
    packageSha256: string;
    originalBytes: number;
    packagedPdfBytes: number;
    combinedBytes: number;
    renderDpi: number;
    jpegQuality: number;
  };
};
