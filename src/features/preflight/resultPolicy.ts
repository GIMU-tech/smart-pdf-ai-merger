import type {
  InspectionProfile,
  PreflightFinding,
  PreflightReport,
  ReviewEvidence,
} from './preflightTypes';

function summarize(findings: readonly PreflightFinding[]): PreflightReport['summary'] {
  return findings.reduce((summary, finding) => {
    summary[finding.status] += 1;
    return summary;
  }, { pass: 0, fail: 0, review: 0 });
}

export function createDeterministicReport(
  profile: InspectionProfile,
  findings: PreflightFinding[],
  evidence: ReviewEvidence[],
): PreflightReport {
  return {
    schemaVersion: 1,
    profileId: profile.id,
    findings: [...findings],
    evidence: [...evidence],
    summary: summarize(findings),
    reviewMode: 'local',
    aiReviewStatus: 'skipped',
  };
}

function validAiFinding(
  value: unknown,
  profile: InspectionProfile,
  evidence: readonly ReviewEvidence[],
): value is PreflightFinding {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const finding = value as Partial<PreflightFinding>;
  const evidenceById = new Map(evidence.map(item => [item.id, item]));
  const ruleIds = new Set(profile.rules.map(rule => rule.id));
  return finding.source === 'ai'
    && ['pass', 'fail', 'review'].includes(String(finding.status))
    && ['critical', 'high', 'medium', 'low'].includes(String(finding.severity))
    && typeof finding.id === 'string'
    && typeof finding.description === 'string'
    && Number.isInteger(finding.page) && Number(finding.page) > 0
    && typeof finding.confidence === 'number' && finding.confidence >= 0 && finding.confidence <= 1
    && Array.isArray(finding.evidenceIds) && finding.evidenceIds.length > 0
    && finding.evidenceIds.every(id => typeof id === 'string' && evidenceById.has(id))
    && finding.evidenceIds.some(id => evidenceById.get(id)?.page === finding.page)
    && (finding.ruleId === undefined || ruleIds.has(finding.ruleId))
    && (finding.status !== 'fail' || finding.ruleId !== undefined);
}

export function applyAiPreflightResult(
  deterministic: PreflightReport,
  profile: InspectionProfile,
  response: unknown,
): PreflightReport {
  if (!response || typeof response !== 'object' || Array.isArray(response)) throw new Error('ai_review.invalid_response');
  const envelope = response as {
    status?: unknown;
    provider?: unknown;
    model?: unknown;
    review?: { schemaVersion?: unknown; findings?: unknown };
  };
  if (envelope.status !== 'completed' || envelope.review?.schemaVersion !== 1
    || !Array.isArray(envelope.review.findings)
    || !envelope.review.findings.every(finding => validAiFinding(finding, profile, deterministic.evidence))) {
    throw new Error('ai_review.invalid_response');
  }
  const ruleTypes = new Map(profile.rules.map(rule => [rule.id, rule.type]));
  const aiFindings = envelope.review.findings.map(finding => {
    const typed = finding as PreflightFinding;
    const proposalOnly = typed.ruleId
      && ['spellingSpacing', 'semantic'].includes(ruleTypes.get(typed.ruleId) ?? '');
    return proposalOnly && typed.status !== 'review' ? { ...typed, status: 'review' as const } : typed;
  });
  return {
    ...deterministic,
    // AI 모드의 사용자 표시 결과에는 AI가 독립적으로 판정한 항목만 둔다.
    // 로컬 결과는 진단/재현을 위해 localFindings에만 보존한다.
    findings: aiFindings,
    localFindings: [...deterministic.findings],
    summary: summarize(aiFindings),
    reviewMode: 'ai',
    aiReviewStatus: 'completed',
    aiProvider: typeof envelope.provider === 'string' ? envelope.provider : undefined,
    aiModel: typeof envelope.model === 'string' ? envelope.model : undefined,
  };
}

export function markAiPreflightFailed(report: PreflightReport, warning: string): PreflightReport {
  return {
    ...report,
    findings: [],
    localFindings: [...report.findings],
    summary: summarize([]),
    reviewMode: 'ai',
    aiReviewStatus: 'failed',
    aiReviewWarning: warning,
  };
}
