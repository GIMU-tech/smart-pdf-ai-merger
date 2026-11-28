import type { PreflightFinding, ReviewEvidence } from './preflightTypes';

type FindingRegion = NonNullable<ReviewEvidence['regions']>[number];

const WRITING_CORRECTION_PATTERN = /맞춤법|띄어쓰기|띄어씀|오타|철자|표기 오류|텍스트 불일치/i;

export type WritingCorrectionLabel = '맞춤법 수정' | '띄어쓰기 수정';

function compactWriting(value: string): string {
  return value.normalize('NFKC').replace(/\s+/g, '').trim();
}

function tightenedBbox(
  source: string,
  target: string,
  bbox: FindingRegion['bbox'],
): FindingRegion['bbox'] | null {
  const start = source.indexOf(target);
  if (start < 0 || source.length < 1) return null;
  if (target.length >= source.length) return bbox;
  return {
    ...bbox,
    x: bbox.x + bbox.width * (start / source.length),
    width: bbox.width * (target.length / source.length),
  };
}

export function getWritingCorrectionLabel(finding: PreflightFinding): WritingCorrectionLabel | null {
  if (!finding.foundText || !finding.expectedText) return null;

  const isWritingCorrection = WRITING_CORRECTION_PATTERN.test([
    finding.ruleLabel,
    finding.description,
    finding.suggestedFix,
  ].filter(Boolean).join(' '));

  if (!isWritingCorrection
    && !finding.diagnosticCode?.startsWith('spacing.')) return null;
  if (finding.diagnosticCode?.startsWith('spacing.')) return '띄어쓰기 수정';
  if (compactWriting(finding.foundText) === compactWriting(finding.expectedText)) return '띄어쓰기 수정';
  return '맞춤법 수정';
}

export function isWritingCorrectionFinding(finding: PreflightFinding): boolean {
  return getWritingCorrectionLabel(finding) !== null;
}

export function isInlineTextCorrectionFinding(finding: PreflightFinding): boolean {
  if (!finding.foundText?.trim() || !finding.expectedText?.trim()) return false;
  if (isWritingCorrectionFinding(finding)) return true;
  return finding.source === 'ai' && !finding.ruleId;
}

export function tightenInlineTextCorrectionRegion(
  finding: PreflightFinding,
  region: FindingRegion,
): FindingRegion {
  if (!isInlineTextCorrectionFinding(finding) || !finding.foundText) return region;
  const target = compactWriting(finding.foundText);
  const fragmentBbox = (region.fragments ?? [])
    .map(fragment => ({
      fragment,
      bbox: tightenedBbox(
        compactWriting(fragment.normalizedText ?? fragment.text),
        target,
        fragment.bbox,
      ),
    }))
    .filter(candidate => candidate.bbox)
    .sort((left, right) => left.fragment.bbox.width - right.fragment.bbox.width)[0]?.bbox;
  if (fragmentBbox) return { ...region, bbox: fragmentBbox };

  const source = compactWriting(region.normalizedText ?? region.text);
  const bbox = tightenedBbox(source, target, region.bbox);
  if (!bbox) return region;
  return {
    ...region,
    bbox,
  };
}
