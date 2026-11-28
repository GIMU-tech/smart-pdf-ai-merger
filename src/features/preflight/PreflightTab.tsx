import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  CircleAlert,
  ClipboardList,
  Download,
  FileCheck2,
  FileText,
  Loader2,
  LockKeyhole,
  MapPin,
  Paperclip,
  Plus,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import { PageHeader } from '../../ui/layout/PageHeader';
import { Alert } from '../../ui/primitives/Alert';
import { Button } from '../../ui/primitives/Button';
import { fieldControlClassName } from '../../ui/primitives/Field';
import type { WorkflowArtifact } from '../assistant/core/capabilityTypes';
import { createPrintPreflightExecutor } from '../assistant/executors/printPreflightExecutor';
import { parseInspectionProfileJson } from './inspectionProfile';
import { compileLocalInspectionProfile, type LocalReferenceFact } from './localProfileCompiler';
import { extractPdfTextWithLocalOcr } from './localOcrClient';
import { extractLocalReferenceSources } from './referenceExtraction';
import {
  createManualReferenceCandidate,
  inspectionProfileFromConfirmedCandidates,
  organizeReferenceSectionsLocally,
  referenceContextFromCandidates,
  type ReferenceCandidate,
  type ReferenceCategory,
} from './referenceOrganizer';
import {
  organizeReferenceCandidatesWithAi,
  type ReferenceOrganizerProvider,
} from './referenceOrganizerClient';
import type {
  InspectionRule,
  InspectionRuleType,
  PreflightFinding,
  PreflightReport,
  PreflightSeverity,
  ExtractedPdfText,
} from './preflightTypes';
import type { PreflightWorkHandoff } from './preflightHandoff';
import { PreflightVisualReview, type ReviewDecision } from './PreflightVisualReview';
import { getWritingCorrectionLabel } from './findingPresentation';

export type PreflightWorkflowCompletion = {
  workflowId: string;
  stepId: string;
  completionSignal: string;
  artifacts: ReadonlyArray<{ kind: 'report'; name: string; mimeType: string; blob: Blob }>;
};

type EditableRule = InspectionRule & { clientId: string };
type FindingFilter = PreflightFinding['status'];
type WorkingPhase = 'compile' | 'review' | null;
type ReferenceMode = 'text' | 'file';
type ProgressState = { message: string; completed?: number; total?: number };
type ResultView = 'list' | 'visual';
type AiReviewProvider = 'configured' | 'codex_bridge' | 'openai';
type ReferenceOrganizerMode = 'local' | 'ai';
type ReferenceCandidateFilter = 'all' | ReferenceCategory;

const RULE_OPTIONS: Array<{ value: InspectionRuleType; label: string; needsExpected: boolean }> = [
  { value: 'requiredText', label: '필수 문구', needsExpected: true },
  { value: 'exactValue', label: '정확한 값', needsExpected: true },
  { value: 'number', label: '숫자·수량', needsExpected: true },
  { value: 'forbiddenText', label: '금지 문구', needsExpected: true },
  { value: 'consistency', label: '페이지 간 일관성', needsExpected: true },
  { value: 'spellingSpacing', label: '맞춤법·띄어쓰기 제안', needsExpected: false },
  { value: 'semantic', label: '의미 충돌 확인', needsExpected: false },
];

const REFERENCE_CATEGORY_OPTIONS: Array<{ value: ReferenceCategory; label: string; description: string }> = [
  { value: 'required', label: '검수 기준', description: '인쇄물에 정확히 반영돼야 하는 확정 정보' },
  { value: 'reference', label: '참고 정보', description: 'AI가 문맥·모순 확인에만 참고하는 정보' },
  { value: 'forbidden', label: '금지 표현', description: '인쇄물에 들어가면 안 되는 명시적 표현' },
  { value: 'ignore', label: '제외', description: '판매 설명·내부 메모 등 이번 검수에서 사용하지 않음' },
];

const REFERENCE_CATEGORY_LABEL: Record<ReferenceCategory, string> = {
  required: '검수 기준',
  reference: '참고 정보',
  forbidden: '금지 표현',
  ignore: '제외',
};

const STATUS_LABEL: Record<FindingFilter, string> = { fail: '수정 필요', review: '직접 확인', pass: '문제 없음' };
const REFERENCE_EXTENSIONS = /\.(?:txt|md|csv|pdf|pptx|ppt)$/i;

function findingExplanation(finding: PreflightFinding): string {
  if (finding.status === 'pass') return '기준 자료와 인쇄물의 값이 일치합니다.';
  if (finding.status === 'review') return '자동으로 확정하기 어려운 항목입니다. 표시된 페이지를 직접 확인해 주세요.';
  if (finding.foundText && finding.expectedText) {
    return `인쇄물에는 “${finding.foundText}”로 적혀 있지만 기준 자료에는 “${finding.expectedText}”로 적혀 있습니다.`;
  }
  if (finding.expectedText) return `기준 자료의 “${finding.expectedText}” 값을 인쇄물에서 찾지 못했습니다.`;
  return '인쇄물의 내용이 기준 정보와 다릅니다.';
}

function friendlyRuleLabel(label: string): string {
  return label.replace(/\bMEAS\b/gi, '크기 (MEAS)').replace(/\bQUANTITY\b/gi, '수량 (QUANTITY)');
}

function pageIssueSummary(findings: readonly PreflightFinding[]): string {
  const counts = new Map<number, number>();
  for (const finding of findings.filter(item => item.status === 'fail')) {
    counts.set(finding.page, (counts.get(finding.page) ?? 0) + 1);
  }
  return [...counts.entries()].sort(([a], [b]) => a - b).map(([page, count]) => `${page}페이지 ${count}개`).join(' · ');
}

function findingOcrEvidence(report: PreflightReport, finding: PreflightFinding) {
  return report.evidence.find(item => item.kind === 'ocr-text' && finding.evidenceIds.includes(item.id));
}

function defaultRule(): EditableRule {
  const clientId = crypto.randomUUID();
  return {
    clientId,
    id: `rule_${clientId.replace(/-/g, '')}`,
    label: '모델명 확인',
    type: 'exactValue',
    expected: '',
    severity: 'critical',
    matchMode: 'normalized',
  };
}

function profileFromRules(name: string, profileId: string, rules: readonly EditableRule[]) {
  return {
    schemaVersion: 1 as const,
    id: profileId,
    name: name.trim(),
    rules: rules.map(({ clientId: _clientId, ...rule }) => {
      const needsExpected = RULE_OPTIONS.find(option => option.value === rule.type)?.needsExpected;
      return { ...rule, expected: needsExpected ? rule.expected?.trim() : undefined };
    }),
  };
}

function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function friendlyAiWarning(value?: string): string {
  if (!value) return 'AI 서버가 요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.';
  const messages: Record<string, string> = {
    'ai_review.upstream_error': 'AI 서버 응답이 불안정했습니다.',
    'ai_review.timeout': 'AI 검수 응답 시간이 초과되었습니다.',
    'ai_review.rate_limited': '현재 AI 요청이 많아 잠시 제한되었습니다.',
    'ai_review.invalid_response': 'AI 응답 형식이 올바르지 않아 안전하게 제외했습니다.',
    'ai_review.invalid_reference': 'AI가 확인되지 않은 근거를 사용해 결과에서 제외했습니다.',
    'ai_review.not_configured': 'AI 검수 설정이 완료되지 않았습니다.',
    'ai_review.payload_too_large': 'AI에 전달할 페이지 자료가 너무 큽니다.',
  };
  let result = value;
  for (const [code, message] of Object.entries(messages)) result = result.replaceAll(code, message);
  return result;
}

function isPreflightReport(value: unknown): value is PreflightReport {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<PreflightReport>;
  const summary = candidate.summary as Partial<PreflightReport['summary']> | undefined;
  return candidate.schemaVersion === 1
    && Array.isArray(candidate.findings)
    && Array.isArray(candidate.evidence)
    && !!summary
    && Number.isFinite(summary.pass)
    && Number.isFinite(summary.fail)
    && Number.isFinite(summary.review)
    && ['completed', 'skipped', 'failed'].includes(String(candidate.aiReviewStatus));
}

async function keepPhaseVisible(startedAt: number, minimumMs = 520) {
  const remaining = minimumMs - (Date.now() - startedAt);
  if (remaining > 0) await new Promise(resolve => window.setTimeout(resolve, remaining));
}

function PreflightSteps({ current }: { current: 1 | 2 | 3 }) {
  const steps = ['파일 준비', '기준 확인', '검수 결과'];
  return (
    <ol className="mx-auto flex w-full max-w-[600px] items-center justify-center py-2" aria-label="제작 검수 진행 단계">
      {steps.map((label, index) => {
        const step = (index + 1) as 1 | 2 | 3;
        const complete = step < current;
        const active = step === current;
        return (
          <li key={label} className={cn('flex items-center', index < steps.length - 1 && 'flex-1')} aria-current={active ? 'step' : undefined}>
            <div className={cn('flex items-center gap-2 whitespace-nowrap text-[13px] font-bold', active ? 'text-image' : complete ? 'text-success' : 'text-secondary')}>
              <span className={cn(
                'grid size-7 place-items-center rounded-full border text-[12px] font-extrabold',
                active ? 'border-image text-image' : complete ? 'border-success text-success' : 'border-border-strong text-secondary',
              )}>
                {complete ? <CheckCircle2 className="size-4" /> : step}
              </span>
              <span>{label}</span>
            </div>
            {index < steps.length - 1 && <span aria-hidden="true" className="mx-5 h-px min-w-8 flex-1 bg-border" />}
          </li>
        );
      })}
    </ol>
  );
}

export function PreflightTab({
  initialWork,
  onWorkflowComplete,
}: {
  initialWork?: PreflightWorkHandoff | null;
  onWorkflowComplete?: (completion: PreflightWorkflowCompletion) => void;
}) {
  const profileIdRef = useRef(`profile_local_${crypto.randomUUID().replace(/-/g, '')}`);
  const targetInputRef = useRef<HTMLInputElement>(null);
  const referenceInputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const compiledExtractionRef = useRef<ExtractedPdfText | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [referenceText, setReferenceText] = useState('');
  const [referenceFiles, setReferenceFiles] = useState<File[]>([]);
  const [referenceMode, setReferenceMode] = useState<ReferenceMode>('text');
  const [profileName, setProfileName] = useState('기본 문서 자체 검수');
  const [rules, setRules] = useState<EditableRule[]>([]);
  const [facts, setFacts] = useState<LocalReferenceFact[]>([]);
  const [compileWarnings, setCompileWarnings] = useState<string[]>([]);
  const [profileReady, setProfileReady] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [aiReviewEnabled, setAiReviewEnabled] = useState(false);
  const [aiReviewProvider, setAiReviewProvider] = useState<AiReviewProvider>(import.meta.env.DEV ? 'codex_bridge' : 'configured');
  const [referenceOrganizerMode, setReferenceOrganizerMode] = useState<ReferenceOrganizerMode>(import.meta.env.DEV ? 'ai' : 'local');
  const [referenceCandidates, setReferenceCandidates] = useState<ReferenceCandidate[]>([]);
  const [referenceCandidateFilter, setReferenceCandidateFilter] = useState<ReferenceCandidateFilter>('all');
  const [referenceOrganizerMeta, setReferenceOrganizerMeta] = useState<{ provider?: string; model?: string }>({});
  const [workingPhase, setWorkingPhase] = useState<WorkingPhase>(null);
  const [progress, setProgress] = useState<ProgressState>({ message: '' });
  const [error, setError] = useState<string | null>(null);
  const [reportArtifact, setReportArtifact] = useState<WorkflowArtifact | null>(null);
  const [report, setReport] = useState<PreflightReport | null>(null);
  const [filters, setFilters] = useState<Record<FindingFilter, boolean>>({ fail: true, review: true, pass: false });
  const [focusedPage, setFocusedPage] = useState<number | null>(null);
  const [ocrSummary, setOcrSummary] = useState<ExtractedPdfText['ocr']>();
  const [resultView, setResultView] = useState<ResultView>('list');
  const [visualFindingId, setVisualFindingId] = useState<string | null>(null);
  const [reviewDecisions, setReviewDecisions] = useState<Record<string, ReviewDecision>>({});

  useEffect(() => () => abortRef.current?.abort(), []);

  useEffect(() => {
    if (!initialWork) return;
    let cancelled = false;
    setFile(initialWork.file);
    setError(null);
    setReport(null);
    setReportArtifact(null);
    setResultView('list');
    setVisualFindingId(null);
    setReviewDecisions({});
    compiledExtractionRef.current = null;
    setOcrSummary(undefined);

    if (initialWork.kind === 'completed-result') {
      setAiReviewEnabled(false);
      setProfileReady(false);
      setReportArtifact(initialWork.reportArtifact);
      void initialWork.reportArtifact.blob?.text().then(text => {
        if (cancelled) return;
        const parsed: unknown = JSON.parse(text);
        if (!isPreflightReport(parsed)) throw new Error('검수 보고서 형식이 올바르지 않습니다.');
        setReport(parsed);
      }).catch(cause => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : '검수 보고서를 불러오지 못했습니다.');
      });
      return () => { cancelled = true; };
    }

    setAiReviewEnabled(initialWork.aiReviewEnabled === true);
    if (initialWork.profileJson) {
      try {
        const profile = parseInspectionProfileJson(initialWork.profileJson);
        profileIdRef.current = profile.id;
        setProfileName(profile.name);
        setRules(profile.rules.map(rule => ({ ...rule, clientId: crypto.randomUUID() })));
        setFacts(profile.rules.map(rule => ({
          id: rule.id,
          label: rule.label,
          expected: rule.expected ?? '직접 확인',
          sourceLabel: rule.sourceLabel ?? 'AI 대화에서 전달된 기준',
          rule,
        })));
        setProfileReady(true);
      } catch {
        setError('전달된 검수 프로필을 불러오지 못했습니다. 기준을 다시 확인해 주세요.');
      }
    }
    return () => { cancelled = true; };
  }, [initialWork?.requestId]);

  const filteredFindings = useMemo(() => (
    [...(report?.findings.filter(finding => filters[finding.status]) ?? [])]
      .sort((a, b) => a.page - b.page || ({ fail: 0, review: 1, pass: 2 }[a.status] - { fail: 0, review: 1, pass: 2 }[b.status]))
  ), [report, filters]);
  const groupedFilteredFindings = useMemo(() => {
    const groups = new Map<number, PreflightFinding[]>();
    for (const finding of filteredFindings) groups.set(finding.page, [...(groups.get(finding.page) ?? []), finding]);
    return [...groups.entries()].sort(([a], [b]) => a - b);
  }, [filteredFindings]);

  const invalidateProfile = () => {
    setProfileReady(false);
    setFacts([]);
    setRules([]);
    setReferenceCandidates([]);
    setReferenceOrganizerMeta({});
    setReferenceCandidateFilter('all');
    setCompileWarnings([]);
    setReport(null);
    setReportArtifact(null);
  };

  const updateRule = (clientId: string, patch: Partial<EditableRule>) => {
    setRules(current => current.map(rule => rule.clientId === clientId ? { ...rule, ...patch } : rule));
  };

  const updateReferenceCandidate = (id: string, patch: Partial<ReferenceCandidate>) => {
    setReferenceCandidates(current => current.map(candidate => {
      if (candidate.id !== id) return candidate;
      const category = patch.category ?? candidate.category;
      return {
        ...candidate,
        ...patch,
        category,
        enabled: category === 'ignore' ? false : patch.category && (category === 'required' || category === 'forbidden') ? true : (patch.enabled ?? candidate.enabled),
        ruleType: category === 'forbidden' ? 'forbiddenText' : (patch.ruleType ?? candidate.ruleType),
      };
    }));
  };

  const selectFile = (next: File | undefined) => {
    if (!next) return;
    if (next.type !== 'application/pdf' && !/\.(?:pdf|ai)$/i.test(next.name)) {
      setError('검수 대상은 PDF 또는 PDF 호환 AI 파일 1개를 선택해 주세요.');
      return;
    }
    setFile(next);
    invalidateProfile();
    setError(null);
  };

  const addReferenceFiles = (files: FileList | readonly File[]) => {
    const incoming = Array.from(files);
    const unsupported = incoming.filter(item => !REFERENCE_EXTENSIONS.test(item.name));
    if (unsupported.length) {
      setError('기준 자료는 TXT, PDF, PPTX 형식을 사용해 주세요. 구형 PPT는 경고 후 제외됩니다.');
    }
    setReferenceFiles(current => {
      const byIdentity = new Map(current.map(item => [`${item.name}:${item.size}:${item.lastModified}`, item]));
      for (const item of incoming.filter(candidate => REFERENCE_EXTENSIONS.test(candidate.name))) {
        byIdentity.set(`${item.name}:${item.size}:${item.lastModified}`, item);
      }
      return [...byIdentity.values()].slice(0, 10);
    });
    invalidateProfile();
  };

  const compileReferences = async () => {
    if (!file) return setError('먼저 검수할 PDF 파일을 선택해 주세요.');
    const hasReferences = Boolean(referenceText.trim() || referenceFiles.length);
    const controller = new AbortController();
    const startedAt = Date.now();
    abortRef.current = controller;
    setWorkingPhase('compile');
    setProgress({ message: hasReferences ? '기준 자료를 로컬에서 읽는 중' : '문서 자체 검수 준비 중', completed: 0, total: 3 });
    setError(null);
    try {
      const [references, target] = await Promise.all([
        hasReferences
          ? extractLocalReferenceSources({ directText: referenceText, files: referenceFiles, signal: controller.signal })
          : Promise.resolve({ sections: [], warnings: [] }),
        extractPdfTextWithLocalOcr(file, {
          signal: controller.signal,
          onProgress: value => setProgress({ message: value.message, completed: 0, total: 3 }),
        }),
      ]);
      setProgress({ message: '비교 항목을 정리하는 중', completed: 1, total: 3 });
      if (hasReferences) {
        const localOrganization = organizeReferenceSectionsLocally(references.sections);
        let organization = localOrganization;
        const organizationWarnings = [...localOrganization.warnings];
        if (referenceOrganizerMode === 'ai') {
          try {
            organization = await organizeReferenceCandidatesWithAi(
              localOrganization.candidates,
              aiReviewProvider as ReferenceOrganizerProvider,
              {
                signal: controller.signal,
                onProgress: message => setProgress({ message, completed: 1, total: 3 }),
              },
            );
          } catch (cause) {
            const warning = cause instanceof Error ? cause.message : 'ai_review.upstream_error';
            organizationWarnings.push(`AI 기준 정리에 실패해 로컬 초안을 사용합니다. ${friendlyAiWarning(warning)}`);
          }
        }
        const profile = inspectionProfileFromConfirmedCandidates(profileIdRef.current, profileName, organization.candidates);
        parseInspectionProfileJson(JSON.stringify(profile));
        setReferenceCandidates(organization.candidates);
        setReferenceOrganizerMeta({ provider: organization.provider, model: organization.model });
        setRules(profile.rules.map(rule => ({ ...rule, clientId: crypto.randomUUID() })));
        setFacts([]);
        setCompileWarnings([...references.warnings, ...organizationWarnings, ...(target.ocr?.warnings ?? [])]);
      } else {
        const compilation = compileLocalInspectionProfile({
          profileId: profileIdRef.current,
          profileName,
          sections: references.sections,
          target,
        });
        parseInspectionProfileJson(JSON.stringify(compilation.profile));
        setRules(compilation.profile.rules.map(rule => ({ ...rule, clientId: crypto.randomUUID() })));
        setFacts(compilation.facts);
        setReferenceCandidates([]);
        setReferenceOrganizerMeta({});
        setCompileWarnings([...references.warnings, ...compilation.warnings, ...(target.ocr?.warnings ?? [])]);
      }
      compiledExtractionRef.current = target;
      setOcrSummary(target.ocr);
      setProfileReady(true);
      setReport(null);
      setReportArtifact(null);
      await keepPhaseVisible(startedAt);
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === 'AbortError') setError('기준 자료 정리를 취소했습니다.');
      else setError(cause instanceof Error ? cause.message : '기준 자료를 정리하지 못했습니다.');
    } finally {
      abortRef.current = null;
      setWorkingPhase(null);
      setProgress({ message: '' });
    }
  };

  const runPreflight = async () => {
    if (!file) return setError('검수할 PDF 파일을 선택해 주세요.');
    if (!profileReady || (!hasReferenceInput && rules.length < 1)) return setError('먼저 기준 자료에서 비교 항목을 정리해 주세요.');
    try {
      const confirmedProfile = hasReferenceInput
        ? inspectionProfileFromConfirmedCandidates(profileIdRef.current, profileName, referenceCandidates)
        : profileFromRules(profileName, profileIdRef.current, rules);
      const profileJson = JSON.stringify(confirmedProfile);
      parseInspectionProfileJson(profileJson);
      const referenceContext = hasReferenceInput
        ? referenceContextFromCandidates(referenceCandidates)
        : [];
      const source: WorkflowArtifact = {
        id: crypto.randomUUID(), kind: 'file', name: file.name,
        mimeType: file.type || 'application/pdf', size: file.size, blob: file,
        metadata: { source: initialWork ? 'workflow-handoff' : 'manual-preflight' }, createdAt: Date.now(),
      };
      const controller = new AbortController();
      const startedAt = Date.now();
      abortRef.current = controller;
      setWorkingPhase('review');
      setProgress({ message: '제작 검수 준비 중', completed: 0, total: 3 });
      setError(null);
      const cachedExtraction = compiledExtractionRef.current;
      const result = await createPrintPreflightExecutor(cachedExtraction ? {
        extractText: async () => cachedExtraction,
      } : {})({
        artifacts: [source], parameters: {
          profileJson,
          aiReviewEnabled,
          aiReviewProvider,
          referenceContext: JSON.stringify(referenceContext),
        },
      }, {
        signal: controller.signal, environment: 'web',
        artifacts: { get: () => undefined, add: () => undefined },
        reportProgress: value => setProgress({
          message: value.message ?? '검수 중',
          completed: value.completed,
          total: value.total,
        }),
      });
      const artifact = result.artifacts[0];
      if (!artifact?.blob || artifact.kind !== 'report') throw new Error('검수 보고서 artifact를 만들지 못했습니다.');
      const nextReport = JSON.parse(await artifact.blob.text()) as PreflightReport;
      setReportArtifact(artifact);
      setReport(nextReport);
      setResultView('list');
      setVisualFindingId(null);
      setReviewDecisions({});
      await keepPhaseVisible(startedAt);
      if (initialWork?.kind === 'workflow-input' && onWorkflowComplete) {
        onWorkflowComplete({
          workflowId: initialWork.workflowId,
          stepId: initialWork.stepId,
          completionSignal: initialWork.completionSignal,
          artifacts: [{ kind: 'report', name: artifact.name, mimeType: artifact.mimeType, blob: artifact.blob }],
        });
      }
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === 'AbortError') setError('제작 검수를 취소했습니다.');
      else setError(cause instanceof Error ? cause.message : '제작 검수 중 오류가 발생했습니다.');
    } finally {
      abortRef.current = null;
      setWorkingPhase(null);
      setProgress({ message: '' });
    }
  };

  const resetWork = () => {
    abortRef.current?.abort();
    setFile(null);
    setReferenceText('');
    setReferenceFiles([]);
    setReferenceMode('text');
    setAiReviewEnabled(false);
    setAiReviewProvider(import.meta.env.DEV ? 'codex_bridge' : 'configured');
    setReferenceOrganizerMode(import.meta.env.DEV ? 'ai' : 'local');
    setReferenceCandidates([]);
    setReferenceCandidateFilter('all');
    setReferenceOrganizerMeta({});
    setProfileReady(false);
    setFacts([]);
    setRules([]);
    setCompileWarnings([]);
    setReport(null);
    setReportArtifact(null);
    setError(null);
    setOcrSummary(undefined);
    setResultView('list');
    setVisualFindingId(null);
    setReviewDecisions({});
    compiledExtractionRef.current = null;
  };

  const currentStep: 1 | 2 | 3 = report ? 3 : (profileReady || workingPhase ? 2 : 1);
  const hasReferenceInput = Boolean(referenceText.trim() || referenceFiles.length);
  const visibleReferenceCandidates = referenceCandidates.filter(candidate => referenceCandidateFilter === 'all' || candidate.category === referenceCandidateFilter);
  const confirmedReferenceCount = referenceCandidates.filter(candidate => candidate.enabled && (candidate.category === 'required' || candidate.category === 'forbidden')).length;
  const enabledReferenceContextCount = referenceCandidates.filter(candidate => candidate.enabled && candidate.category === 'reference').length;
  const effectiveRuleCount = hasReferenceInput
    ? inspectionProfileFromConfirmedCandidates(profileIdRef.current, profileName, referenceCandidates).rules.length
    : rules.length;
  const progressTotal = Math.max(progress.total ?? 3, 1);
  const progressCompleted = Math.min(progress.completed ?? 0, progressTotal);
  const loadingPercent = workingPhase === 'review'
    ? Math.max(12, Math.min(92, Math.round((progressCompleted / progressTotal) * 100)))
    : progress.message.includes('비교 항목') ? 72 : progress.message.includes('OCR') ? 44 : 28;
  const loadingRows = workingPhase === 'review'
    ? aiReviewEnabled
      ? [
          { label: 'PDF 텍스트와 위치 읽기', detail: ocrSummary?.status === 'completed' ? `로컬 OCR ${ocrSummary.pages.length}페이지` : '원문 텍스트와 페이지 위치를 준비합니다.', state: progressCompleted >= 1 ? 'complete' as const : 'active' as const },
          { label: '검수용 전체 PDF 압축', detail: '원본은 유지하고 작은 글씨를 읽을 수 있는 경량 사본을 이 기기에서 만듭니다.', state: progressCompleted >= 4 ? 'complete' as const : progressCompleted >= 2 ? 'active' as const : 'pending' as const },
          { label: 'AI 전체 문서 검수', detail: progress.message || '모든 페이지와 페이지 간 반복 문구를 함께 확인합니다.', state: progressCompleted >= 6 ? 'complete' as const : progressCompleted >= 4 ? 'active' as const : 'pending' as const },
        ]
      : [
          { label: 'PDF 텍스트 읽기', detail: ocrSummary?.status === 'completed' ? `로컬 OCR ${ocrSummary.pages.length}페이지` : 'PDF 텍스트와 글자 위치를 준비합니다.', state: progressCompleted >= 1 ? 'complete' as const : 'active' as const },
          { label: `로컬 규칙과 비교 기준 ${effectiveRuleCount}개 확인`, detail: '사람이 승인한 기준과 명확한 기본 표기 규칙만 검사합니다.', state: progressCompleted >= 2 ? 'complete' as const : progressCompleted >= 1 ? 'active' as const : 'pending' as const },
          { label: '결과 정리', detail: progress.message || '페이지별 수정 항목과 원본 위치를 정리합니다.', state: progressCompleted >= 3 ? 'complete' as const : progressCompleted >= 2 ? 'active' as const : 'pending' as const },
        ]
    : [
        { label: '파일 내용 읽기', detail: progress.message || 'PDF와 기준 자료를 로컬에서 읽고 있습니다.', state: progress.message.includes('비교 항목') ? 'complete' as const : 'active' as const },
        { label: '비교 기준 정리', detail: '제품명, 규격, 수량과 필수 문구를 찾습니다.', state: progress.message.includes('비교 항목') ? 'active' as const : 'pending' as const },
        { label: '기준 확인 화면 준비', detail: '찾은 항목을 사용자가 확인할 수 있게 정리합니다.', state: 'pending' as const },
      ];

  return (
    <div className={cn(
      'flex h-full w-full min-w-0 flex-col',
      resultView === 'visual'
        ? 'min-h-0 overflow-hidden'
        : 'gap-5 overflow-y-auto overscroll-contain p-4 pb-8 [&>*]:shrink-0',
    )}>
      {resultView !== 'visual' && <PageHeader
        title={resultView === 'visual' ? '문제 위치 보기' : '인쇄물 제작 검수'}
        description={resultView === 'visual' ? '검수 결과와 PDF 원본 위치를 함께 보면서 항목별로 확인합니다.' : 'PDF만 넣어도 숫자·단위·전화번호와 명확한 기본 표기 규칙을 검사합니다. 비교 자료를 추가하면 원본 정보 대조까지 함께 검사합니다.'}
        icon={<FileCheck2 />}
        iconClassName="text-emerald-600"
        badge={initialWork ? <span className="rounded-full border border-warning/30 bg-warning-subtle px-2 py-0.5 text-[10px] font-bold text-warning">{initialWork.kind === 'completed-result' ? '대화 검수 결과' : '대화 작업 재개 대기'}</span> : undefined}
      />}

      {initialWork?.kind === 'workflow-input' && (
        <Alert variant="warning" icon={<ShieldAlert className="size-4" />}>
          검수 대상 파일을 전달받았습니다. 비교 자료 없이 기본 검수를 시작하거나, 기준 내용을 추가해 대조 검수할 수 있습니다.
        </Alert>
      )}
      {error && <Alert variant="danger" icon={<AlertCircle className="size-4" />} onDismiss={() => setError(null)}>{error}</Alert>}

      <div className={cn(
        'mx-auto flex w-full flex-col',
        resultView === 'visual' ? 'min-h-0 flex-1 max-w-none gap-0' : 'max-w-[1100px] gap-6',
      )}>
        {resultView === 'list' && <PreflightSteps current={currentStep} />}

        {!workingPhase && report && file && resultView === 'visual' && (
          <PreflightVisualReview
            file={file}
            report={report}
            initialFindingId={visualFindingId}
            decisions={reviewDecisions}
            onDecision={(findingId, decision) => setReviewDecisions(current => ({ ...current, [findingId]: decision }))}
            onBack={() => setResultView('list')}
          />
        )}

        {!workingPhase && !profileReady && !report && (
          <div className="space-y-8">
            <section aria-labelledby="preflight-target-title" className="space-y-4">
              <h2 id="preflight-target-title" className="text-[17px] font-extrabold tracking-[-0.015em] text-primary">1. 검수할 인쇄물</h2>
              <button
                type="button"
                onClick={() => targetInputRef.current?.click()}
                onDragOver={event => event.preventDefault()}
                onDrop={event => { event.preventDefault(); selectFile(event.dataTransfer.files[0]); }}
                className={cn(
                  'flex min-h-44 w-full flex-col items-center justify-center gap-2 rounded-panel border border-dashed p-6 text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus',
                  file ? 'border-success bg-success-subtle/40' : 'border-image/55 bg-panel hover:border-image hover:bg-image-subtle/40',
                )}
              >
                {file ? <FileCheck2 className="size-8 text-success" /> : <Upload className="size-8 text-secondary" />}
                <span className="max-w-full truncate text-[15px] font-extrabold text-primary">{file?.name ?? 'PDF를 끌어놓거나 클릭해서 선택'}</span>
                <span className="text-[12px] text-secondary">{file ? `${formatFileSize(file.size)} · 클릭해서 다른 파일로 변경` : 'PDF 또는 PDF 호환 AI · 1개'}</span>
              </button>
              <input ref={targetInputRef} className="hidden" type="file" accept=".pdf,.ai,application/pdf" onChange={event => selectFile(event.target.files?.[0])} />
            </section>

            <section aria-labelledby="preflight-method-title" className="space-y-4 border-t border-border pt-8">
              <div>
                <h2 id="preflight-method-title" className="text-[17px] font-extrabold tracking-[-0.015em] text-primary">2. 검수 방식</h2>
                <p className="mt-1 text-[12px] leading-5 text-secondary">처음부터 방식을 선택할 수 있습니다. AI 정밀 검수는 이 기기에서 만든 경량 PDF와 추출 텍스트만 전달합니다.</p>
              </div>
              <div className="grid gap-3 sm:grid-cols-2" role="radiogroup" aria-label="검수 방식 선택">
                <button
                  type="button"
                  role="radio"
                  aria-checked={!aiReviewEnabled}
                  onClick={() => setAiReviewEnabled(false)}
                  className={cn('flex min-h-24 items-start gap-4 rounded-panel border p-4 text-left transition-colors', !aiReviewEnabled ? 'border-image bg-image-subtle/45 ring-1 ring-image/20' : 'border-border bg-panel hover:border-border-strong')}
                >
                  <span className={cn('grid size-9 shrink-0 place-items-center rounded-full', !aiReviewEnabled ? 'bg-image text-white' : 'bg-subtle text-secondary')}><LockKeyhole className="size-4" /></span>
                  <span><strong className="block text-[14px] text-primary">기본 검수 · 로컬</strong><span className="mt-1 block text-[11px] leading-5 text-secondary">파일 외부 전송 없이 비교 기준, 숫자·단위·전화번호와 명확히 정의된 기본 표기 규칙을 검사합니다.</span></span>
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={aiReviewEnabled}
                  onClick={() => setAiReviewEnabled(true)}
                  className={cn('flex min-h-24 items-start gap-4 rounded-panel border p-4 text-left transition-colors', aiReviewEnabled ? 'border-image bg-image-subtle/45 ring-1 ring-image/20' : 'border-border bg-panel hover:border-border-strong')}
                >
                  <span className={cn('grid size-9 shrink-0 place-items-center rounded-full', aiReviewEnabled ? 'bg-image text-white' : 'bg-subtle text-secondary')}><Sparkles className="size-4" /></span>
                  <span><strong className="block text-[14px] text-primary">AI 전체 문서 정밀 검수</strong><span className="mt-1 block text-[11px] leading-5 text-secondary">AI가 전체 페이지를 한 번에 확인하고 오타·띄어쓰기·문맥과 페이지 간 불일치를 제안합니다.</span></span>
                </button>
              </div>
              {aiReviewEnabled && (
                <div className="space-y-3">
                  {import.meta.env.DEV && (
                    <div className="flex flex-wrap items-center gap-2 rounded-control border border-border bg-subtle px-3 py-2" role="radiogroup" aria-label="AI 검수 제공자">
                      <span className="mr-1 text-[11px] font-bold text-secondary">테스트 제공자</span>
                      {([
                        { value: 'codex_bridge', label: 'Codex Bridge' },
                        { value: 'openai', label: 'OpenAI API' },
                        { value: 'configured', label: '서버 기본값' },
                      ] as const).map(option => (
                        <button
                          key={option.value}
                          type="button"
                          role="radio"
                          aria-checked={aiReviewProvider === option.value}
                          onClick={() => setAiReviewProvider(option.value)}
                          className={cn(
                            'rounded-full border px-3 py-1.5 text-[11px] font-bold transition-colors',
                            aiReviewProvider === option.value
                              ? 'border-image bg-panel text-image shadow-sm'
                              : 'border-transparent text-secondary hover:border-border-strong hover:bg-panel',
                          )}
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                  )}
                  <Alert variant="warning" icon={<ShieldAlert className="size-4" />}>
                    원본 PDF는 이 기기에서 검수용으로 압축합니다. 압축된 전체 PDF와 추출 텍스트만 선택한 AI 검수 제공자에 전달합니다.
                  </Alert>
                </div>
              )}
            </section>

            <section aria-labelledby="preflight-reference-title" className="space-y-4 border-t border-border pt-8">
              <div>
                <h2 id="preflight-reference-title" className="text-[17px] font-extrabold tracking-[-0.015em] text-primary">3. 비교 기준 <span className="ml-1 text-[11px] font-bold text-secondary">선택 사항</span></h2>
                <p className="mt-1 text-[12px] leading-5 text-secondary">비워 두면 문서 자체를 기본 검수합니다. 제품명·규격·가격 등 원본 정보가 있으면 입력하거나 첨부해 대조 검수를 추가하세요.</p>
              </div>
              <div className="flex gap-7 border-b border-border" role="tablist" aria-label="비교 기준 입력 방식">
                {([{ value: 'text', label: '내용 직접 입력' }, { value: 'file', label: '파일 첨부' }] as const).map(option => (
                  <button
                    key={option.value}
                    type="button"
                    role="tab"
                    aria-selected={referenceMode === option.value}
                    onClick={() => setReferenceMode(option.value)}
                    className={cn('border-b-2 px-3 pb-3 text-[13px] font-bold transition-colors', referenceMode === option.value ? 'border-image text-image' : 'border-transparent text-secondary hover:text-primary')}
                  >
                    {option.label}
                  </button>
                ))}
              </div>

              {referenceMode === 'text' ? (
                <textarea
                  value={referenceText}
                  onChange={event => { setReferenceText(event.target.value); invalidateProfile(); }}
                  placeholder="제품명, 규격, 수량, 금지 문구 등 확인할 내용을 붙여넣어 주세요."
                  className={cn(fieldControlClassName, 'min-h-36 resize-y rounded-panel px-4 py-3 text-[13px] leading-6')}
                />
              ) : (
                <div
                  onDragOver={event => event.preventDefault()}
                  onDrop={event => { event.preventDefault(); addReferenceFiles(event.dataTransfer.files); }}
                  className="flex min-h-36 flex-col items-center justify-center gap-2 rounded-panel border border-dashed border-border-strong bg-subtle p-5 text-center"
                >
                  <FileText className="size-7 text-secondary" />
                  <strong className="text-[14px] text-primary">비교용 자료를 끌어놓거나 선택</strong>
                  <span className="text-[11px] text-secondary">TXT · MD · CSV · PDF · PPTX, 최대 10개</span>
                  <Button size="sm" variant="outline" onClick={() => referenceInputRef.current?.click()}>파일 선택</Button>
                </div>
              )}

              <div
                onDragOver={event => event.preventDefault()}
                onDrop={event => { event.preventDefault(); addReferenceFiles(event.dataTransfer.files); }}
                className="flex min-h-14 flex-col gap-3 rounded-control border border-border bg-panel px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex min-w-0 items-center gap-3 text-[12px] text-secondary">
                  <Paperclip className="size-4 shrink-0" />
                  <span>{referenceFiles.length ? `${referenceFiles.length}개 파일 첨부됨` : 'TXT · MD · CSV · PDF · PPTX 파일을 추가할 수도 있습니다'}</span>
                </div>
                <Button size="sm" variant="outline" onClick={() => referenceInputRef.current?.click()}>파일 선택</Button>
                <input ref={referenceInputRef} className="hidden" type="file" accept=".txt,.md,.csv,.pdf,.pptx,.ppt" multiple onChange={event => { if (event.target.files) addReferenceFiles(event.target.files); event.currentTarget.value = ''; }} />
              </div>
              {referenceFiles.length > 0 && (
                <ul className="flex flex-wrap gap-2" aria-label="첨부한 기준 자료">
                  {referenceFiles.map(item => (
                    <li key={`${item.name}:${item.size}:${item.lastModified}`} className="inline-flex max-w-full items-center gap-2 rounded-full border border-border bg-subtle px-3 py-1.5 text-[11px] text-primary">
                      <FileText className="size-3.5 shrink-0 text-muted" />
                      <span className="max-w-64 truncate">{item.name}</span>
                      <button type="button" aria-label={`${item.name} 제거`} onClick={() => { setReferenceFiles(current => current.filter(fileItem => fileItem !== item)); invalidateProfile(); }} className="rounded-full p-0.5 text-muted hover:bg-panel hover:text-danger"><X className="size-3" /></button>
                    </li>
                  ))}
                </ul>
              )}
              {hasReferenceInput && (
                <div className="space-y-3 rounded-panel border border-border bg-subtle p-4">
                  <div>
                    <strong className="text-[12px] text-primary">기준 정리 방식</strong>
                    <p className="mt-1 text-[10px] leading-5 text-secondary">파일 자체는 먼저 이 기기에서 읽습니다. AI 정리를 선택하면 추출된 텍스트 후보만 보내 검수 기준·참고 정보·금지 표현·제외 항목으로 분류합니다.</p>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="비교 기준 정리 방식">
                    <button
                      type="button"
                      role="radio"
                      aria-checked={referenceOrganizerMode === 'local'}
                      onClick={() => setReferenceOrganizerMode('local')}
                      className={cn('rounded-control border p-3 text-left transition-colors', referenceOrganizerMode === 'local' ? 'border-image bg-panel ring-1 ring-image/20' : 'border-border bg-panel/60 hover:border-border-strong')}
                    >
                      <strong className="block text-[12px] text-primary">로컬 자동 정리</strong>
                      <span className="mt-1 block text-[10px] leading-4 text-secondary">표 제목·값과 명시적 금지 문구를 규칙 기반으로 분류합니다. 외부 전송 없음.</span>
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={referenceOrganizerMode === 'ai'}
                      onClick={() => setReferenceOrganizerMode('ai')}
                      className={cn('rounded-control border p-3 text-left transition-colors', referenceOrganizerMode === 'ai' ? 'border-image bg-panel ring-1 ring-image/20' : 'border-border bg-panel/60 hover:border-border-strong')}
                    >
                      <strong className="flex items-center gap-1.5 text-[12px] text-primary"><Sparkles className="size-3.5 text-image" />AI 의미 정리</strong>
                      <span className="mt-1 block text-[10px] leading-4 text-secondary">판매 설명과 확정 스펙을 문맥으로 구분합니다. 현재 Codex Bridge 기본 모델은 GPT-5.5입니다.</span>
                    </button>
                  </div>
                  {referenceOrganizerMode === 'ai' && import.meta.env.DEV && (
                    <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3" role="radiogroup" aria-label="기준 정리 AI 제공자">
                      <span className="mr-1 text-[10px] font-bold text-secondary">정리 제공자</span>
                      {([
                        { value: 'codex_bridge', label: 'Codex Bridge · GPT-5.5' },
                        { value: 'openai', label: 'OpenAI API' },
                        { value: 'configured', label: '서버 기본값' },
                      ] as const).map(option => (
                        <button
                          key={option.value}
                          type="button"
                          role="radio"
                          aria-checked={aiReviewProvider === option.value}
                          onClick={() => setAiReviewProvider(option.value)}
                          className={cn('rounded-full border px-2.5 py-1 text-[10px] font-bold transition-colors', aiReviewProvider === option.value ? 'border-image bg-panel text-image' : 'border-transparent text-secondary hover:border-border-strong hover:bg-panel')}
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
              <div className="flex flex-col gap-4 border-t border-border pt-5 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-center gap-2 text-[11px] text-secondary">
                  {referenceOrganizerMode === 'ai' && hasReferenceInput ? <Sparkles className="size-4 text-image" /> : <LockKeyhole className="size-4" />}
                  <span>{referenceOrganizerMode === 'ai' && hasReferenceInput
                    ? '기준 자료 원본은 로컬에서 읽고, 추출한 텍스트 후보만 AI 기준 정리에 전달합니다.'
                    : aiReviewEnabled
                      ? '기준 정리는 로컬에서 수행하고, 실제 검수 시 경량 검수 패키지만 AI에 전달합니다.'
                      : '모든 기준 정리와 검수는 로컬에서 처리됩니다.'}</span>
                </div>
                <div className="flex items-center gap-2 self-end sm:self-auto">
                  <Button variant="ghost" startIcon={<RotateCcw className="size-4" />} onClick={resetWork}>초기화</Button>
                  <Button
                    size="lg"
                    className="border-image bg-image hover:border-image hover:bg-image hover:brightness-95"
                    disabled={!file}
                    startIcon={<ClipboardList className="size-4" />}
                    onClick={() => { void compileReferences(); }}
                  >
                    {hasReferenceInput ? '비교 기준 확인하기' : '기본 검수 준비하기'}
                  </Button>
                </div>
              </div>
            </section>
          </div>
        )}

        {workingPhase && (
          <section className="mx-auto w-full max-w-[760px] py-6 text-center" aria-live="polite" aria-busy="true">
            <h2 className="text-[27px] font-extrabold tracking-[-0.025em] text-primary">{workingPhase === 'review' ? '인쇄물을 확인하고 있습니다' : '비교 기준을 정리하고 있습니다'}</h2>
            <p className="mt-2 text-[14px] text-secondary">{workingPhase === 'review' ? `${effectiveRuleCount}개 기준을 순서대로 비교합니다.` : 'PDF와 기준 자료를 읽어 확인 항목을 만들고 있습니다.'}</p>
            <div className="mt-7 flex items-center gap-4">
              <div className="h-2 flex-1 overflow-hidden rounded-full bg-selected" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={loadingPercent}>
                <div className="h-full rounded-full bg-image transition-[width] duration-300" style={{ width: `${loadingPercent}%` }} />
              </div>
              <strong className="w-11 text-right text-[13px] text-primary">{loadingPercent}%</strong>
            </div>
            <div className="mt-8 border-y border-border text-left">
              {loadingRows.map(row => (
                <div key={row.label} className="flex min-h-16 items-center gap-4 border-b border-border px-2 py-3 last:border-b-0">
                  <span className={cn('grid size-7 shrink-0 place-items-center rounded-full border', row.state === 'complete' ? 'border-success text-success' : row.state === 'active' ? 'border-image text-image' : 'border-border-strong text-muted')}>
                    {row.state === 'complete' ? <CheckCircle2 className="size-4" /> : row.state === 'active' ? <Loader2 className="size-4 animate-spin" /> : <span className="size-2 rounded-full bg-border-strong" />}
                  </span>
                  <div className="min-w-0 flex-1"><strong className="block text-[13px] text-primary">{row.label}</strong><span className="mt-0.5 block truncate text-[11px] text-secondary">{row.detail}</span></div>
                  <span className={cn('text-[11px] font-bold', row.state === 'complete' ? 'text-success' : row.state === 'active' ? 'text-image' : 'text-muted')}>{row.state === 'complete' ? '완료' : row.state === 'active' ? '진행 중' : '대기'}</span>
                </div>
              ))}
            </div>
            <div className="mt-6 divide-y divide-border border-y border-border text-left">
              {file && <div className="flex items-center gap-3 py-3"><FileText className="size-4 text-danger" /><span className="min-w-0 flex-1 truncate text-[12px] font-bold text-primary">{file.name}</span><span className="text-[11px] text-secondary">{formatFileSize(file.size)}</span></div>}
              {referenceFiles.map(item => <div key={`${item.name}:${item.size}`} className="flex items-center gap-3 py-3"><FileText className="size-4 text-success" /><span className="min-w-0 flex-1 truncate text-[12px] font-bold text-primary">{item.name}</span><span className="text-[11px] text-secondary">{formatFileSize(item.size)}</span></div>)}
              {referenceText.trim() && referenceFiles.length === 0 && <div className="flex items-center gap-3 py-3"><ClipboardList className="size-4 text-success" /><span className="min-w-0 flex-1 truncate text-[12px] font-bold text-primary">직접 입력한 비교 기준</span><span className="text-[11px] text-secondary">텍스트</span></div>}
            </div>
            <p className="mt-7 text-[11px] text-secondary">잠시만 기다려 주세요. 큰 PDF는 시간이 더 걸릴 수 있습니다.</p>
            <Button className="mt-4 min-w-40" variant="outline" onClick={() => abortRef.current?.abort()}>작업 취소</Button>
          </section>
        )}

        {!workingPhase && profileReady && !report && (
          <section className="space-y-5" aria-live="polite">
            <div className="flex flex-col gap-3 border-b border-border pb-5 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <h2 className="text-[20px] font-extrabold tracking-[-0.02em] text-primary">{hasReferenceInput ? `기준 후보 ${referenceCandidates.length}개` : '기본 문서 자체 검수'}</h2>
                <p className="mt-1 text-[12px] text-secondary">{hasReferenceInput ? `AI·로컬 정리는 초안입니다. 실제 검수 ${confirmedReferenceCount}개${enabledReferenceContextCount ? ` · AI 참고 ${enabledReferenceContextCount}개` : ''} — 사람이 확인한 상태만 최종 검수에 사용됩니다.` : '비교 자료 없이 오타·띄어쓰기·반복 문구 등 문서 자체의 이상을 확인합니다.'}</p>
              </div>
              <div className="flex flex-wrap gap-2">
                {ocrSummary?.status === 'completed' && <span className="rounded-full border border-compare/25 bg-compare-subtle px-2.5 py-1 text-[10px] font-bold text-compare">로컬 OCR {ocrSummary.pages.length}페이지 · 평균 {Math.round((ocrSummary.averageConfidence ?? 0) * 100)}%</span>}
                {ocrSummary?.status === 'not-needed' && <span className="rounded-full border border-border bg-subtle px-2.5 py-1 text-[10px] font-bold text-secondary">PDF 텍스트 레이어 사용</span>}
                {hasReferenceInput && <span className="rounded-full border border-border bg-subtle px-2.5 py-1 text-[10px] font-bold text-secondary">{referenceOrganizerMeta.provider ? `AI 정리 · ${referenceOrganizerMeta.provider}${referenceOrganizerMeta.model ? ` · ${referenceOrganizerMeta.model}` : ''}` : '로컬 정리'}</span>}
                <span className={cn('rounded-full border px-2.5 py-1 text-[10px] font-bold', aiReviewEnabled || referenceOrganizerMeta.provider ? 'border-warning/25 bg-warning-subtle text-warning' : 'border-success/25 bg-success-subtle text-success')}>
                  {aiReviewEnabled ? 'AI 전체 검수 전송 사용' : referenceOrganizerMeta.provider ? '기준 정리 AI 사용' : '외부 전송 없음'}
                </span>
              </div>
            </div>
            {compileWarnings.map(warning => <Alert key={warning} variant="warning" icon={<AlertCircle className="size-4" />}>{warning}</Alert>)}
            {hasReferenceInput ? (
              <div className="space-y-4">
                <Alert variant="info" icon={<ClipboardList className="size-4" />}>
                  <strong>최종 결정은 이 화면에서 합니다.</strong> 체크된 ‘검수 기준·금지 표현’만 로컬 규칙이 되고, 체크된 ‘참고 정보’는 AI 전체 문서 검수의 문맥 참고로만 전달됩니다. ‘제외’는 어떤 검수에도 사용하지 않습니다.
                </Alert>
                <div className="flex flex-col gap-3 rounded-panel border border-border bg-panel p-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex flex-wrap gap-2">
                    {(['all', 'required', 'forbidden', 'reference', 'ignore'] as const).map(category => {
                      const count = category === 'all' ? referenceCandidates.length : referenceCandidates.filter(candidate => candidate.category === category).length;
                      const label = category === 'all' ? '전체' : REFERENCE_CATEGORY_LABEL[category];
                      return (
                        <button
                          key={category}
                          type="button"
                          aria-pressed={referenceCandidateFilter === category}
                          onClick={() => setReferenceCandidateFilter(category)}
                          className={cn('rounded-full border px-3 py-1.5 text-[10px] font-bold transition-colors', referenceCandidateFilter === category ? 'border-image bg-image-subtle text-image' : 'border-border text-secondary hover:border-border-strong')}
                        >
                          {label} {count}
                        </button>
                      );
                    })}
                  </div>
                  <Button size="sm" variant="outline" startIcon={<Plus className="size-3.5" />} onClick={() => { setReferenceCandidates(current => [...current, createManualReferenceCandidate()]); setReferenceCandidateFilter('all'); }}>기준 직접 추가</Button>
                </div>

                {visibleReferenceCandidates.length ? (
                  <div className="space-y-3">
                    {visibleReferenceCandidates.map((candidate, index) => {
                      const changed = candidate.label !== candidate.originalLabel || candidate.expected !== candidate.originalExpected;
                      const usableAsRule = candidate.category === 'required' || candidate.category === 'forbidden';
                      return (
                        <fieldset key={candidate.id} className={cn('rounded-panel border bg-panel p-4', candidate.enabled ? 'border-border-strong' : 'border-border opacity-70')}>
                          <legend className="sr-only">{index + 1}번째 기준 후보</legend>
                          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                            <label className="flex items-center gap-2 text-[11px] font-bold text-primary">
                              <input type="checkbox" checked={candidate.enabled} disabled={candidate.category === 'ignore'} onChange={event => updateReferenceCandidate(candidate.id, { enabled: event.target.checked })} className="size-4 accent-current" />
                              {candidate.category === 'reference' ? 'AI 참고에 사용' : candidate.category === 'ignore' ? '검수 제외' : '실제 검수에 사용'}
                            </label>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="rounded-full border border-border bg-subtle px-2 py-1 text-[9px] font-bold text-secondary">{candidate.origin === 'ai' ? `AI 제안${candidate.confidence !== undefined ? ` · ${Math.round(candidate.confidence * 100)}%` : ''}` : candidate.origin === 'manual' ? '직접 추가' : '로컬 추출'}</span>
                              <button type="button" onClick={() => setReferenceCandidates(current => current.filter(item => item.id !== candidate.id))} className="inline-flex items-center gap-1 rounded-control px-2 py-1 text-[10px] font-bold text-danger hover:bg-danger-subtle"><Trash2 className="size-3" />삭제</button>
                            </div>
                          </div>
                          <div className="mt-3 grid gap-3 lg:grid-cols-[160px_minmax(180px,.8fr)_minmax(260px,1.4fr)]">
                            <label className="text-[10px] font-bold text-secondary">분류
                              <select value={candidate.category} onChange={event => updateReferenceCandidate(candidate.id, { category: event.target.value as ReferenceCategory })} className={cn(fieldControlClassName, 'mt-1')}>
                                {REFERENCE_CATEGORY_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                              </select>
                            </label>
                            <label className="text-[10px] font-bold text-secondary">항목명
                              <input value={candidate.label} onChange={event => updateReferenceCandidate(candidate.id, { label: event.target.value })} className={cn(fieldControlClassName, 'mt-1')} />
                            </label>
                            <label className="text-[10px] font-bold text-secondary">기준값 / 내용
                              <textarea value={candidate.expected} onChange={event => updateReferenceCandidate(candidate.id, { expected: event.target.value })} className={cn(fieldControlClassName, 'mt-1 min-h-10 resize-y py-2 font-mono')} />
                            </label>
                          </div>
                          <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(180px,.7fr)_minmax(160px,.5fr)_minmax(0,1.5fr)]">
                            <label className="text-[10px] font-bold text-secondary">검수 방식
                              <select value={candidate.ruleType} disabled={!usableAsRule} onChange={event => updateReferenceCandidate(candidate.id, { ruleType: event.target.value as InspectionRuleType })} className={cn(fieldControlClassName, 'mt-1')}>
                                {RULE_OPTIONS.filter(option => !['spellingSpacing', 'semantic'].includes(option.value)).map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                              </select>
                            </label>
                            <label className="text-[10px] font-bold text-secondary">중요도
                              <select value={candidate.severity} disabled={!usableAsRule} onChange={event => updateReferenceCandidate(candidate.id, { severity: event.target.value as PreflightSeverity })} className={cn(fieldControlClassName, 'mt-1')}>
                                <option value="critical">필수</option><option value="high">중요</option><option value="medium">확인</option><option value="low">참고</option>
                              </select>
                            </label>
                            <div className="min-w-0 rounded-control bg-subtle px-3 py-2 text-[10px] leading-5 text-secondary">
                              <span className="block truncate font-bold text-primary" title={`${candidate.sourceName} · ${candidate.sourceLocation}`}>{candidate.sourceName} · {candidate.sourceLocation}</span>
                              <span className="block line-clamp-2" title={candidate.sourceText}>{candidate.sourceText}</span>
                              {changed && <span className="mt-1 block text-warning">원본: {candidate.originalLabel}{candidate.originalExpected ? ` → ${candidate.originalExpected}` : ''}</span>}
                            </div>
                          </div>
                        </fieldset>
                      );
                    })}
                  </div>
                ) : (
                  <div className="rounded-panel border border-dashed border-border-strong bg-subtle p-8 text-center">
                    <p className="text-[12px] font-bold text-primary">이 분류에 표시할 항목이 없습니다.</p>
                    <p className="mt-1 text-[10px] text-secondary">필요하면 직접 기준을 추가하거나 다른 분류를 선택해 주세요.</p>
                  </div>
                )}
              </div>
            ) : (
              <div className="overflow-hidden rounded-panel border border-border bg-panel">
                {facts.map((fact, index) => (
                  <div key={fact.id} className="grid gap-2 border-b border-border px-5 py-4 last:border-b-0 sm:grid-cols-[minmax(180px,.7fr)_minmax(0,1.3fr)_auto] sm:items-center">
                    <strong className="text-[12px] text-primary">{friendlyRuleLabel(fact.label)}</strong>
                    <div><span className="block break-words font-mono text-[13px] font-bold leading-5 text-primary">{fact.expected}</span><span className="mt-0.5 block truncate text-[10px] text-secondary" title={fact.sourceLabel}>{fact.sourceLabel}</span></div>
                    <span className="text-[10px] font-bold text-secondary">{fact.rule.pageScope?.length ? `${fact.rule.pageScope.join(', ')}페이지` : `${index + 1}번 기준`}</span>
                  </div>
                ))}
              </div>
            )}

            <div className={cn('flex items-start gap-3 rounded-panel border px-4 py-3', aiReviewEnabled ? 'border-image/35 bg-image-subtle/35' : 'border-border bg-subtle')}>
              {aiReviewEnabled ? <Sparkles className="mt-0.5 size-4 shrink-0 text-image" /> : <LockKeyhole className="mt-0.5 size-4 shrink-0 text-success" />}
              <div className="min-w-0 flex-1"><strong className="block text-[12px] text-primary">{aiReviewEnabled ? 'AI 전체 문서 정밀 검수 사용' : '로컬 규칙 검수 사용'}</strong><span className="mt-0.5 block text-[10px] leading-5 text-secondary">{aiReviewEnabled ? '경량 전체 PDF와 추출 텍스트를 함께 분석하고, 로컬 후보와 무관하게 문서 전체를 검수합니다.' : '숫자·단위·전화번호·비교 기준과 명확한 기본 표기 규칙만 외부 전송 없이 검사합니다.'}</span></div>
              <Button size="sm" variant="ghost" onClick={() => setAiReviewEnabled(current => !current)}>방식 변경</Button>
            </div>

            {!hasReferenceInput && <details open={advancedOpen} onToggle={event => setAdvancedOpen(event.currentTarget.open)} className="rounded-panel border border-border bg-panel">
              <summary className="flex cursor-pointer list-none items-center justify-between px-5 py-4 text-[12px] font-bold text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus">고급 설정 · 추출된 규칙 직접 편집<ChevronDown className={cn('size-4 transition-transform', advancedOpen && 'rotate-180')} /></summary>
              <div className="space-y-4 border-t border-border p-5">
                <div className="grid gap-3">
                  <label className="text-[11px] font-bold text-secondary">프로필 이름<input value={profileName} onChange={event => setProfileName(event.target.value)} className={cn(fieldControlClassName, 'mt-1')} /></label>
                </div>
                <div className="flex justify-end"><Button size="sm" variant="outline" startIcon={<Plus className="size-3.5" />} onClick={() => setRules(current => [...current, defaultRule()])}>직접 규칙 추가</Button></div>
                {rules.map((rule, index) => {
                  const needsExpected = RULE_OPTIONS.find(option => option.value === rule.type)?.needsExpected;
                  return <fieldset key={rule.clientId} className="grid gap-3 rounded-control border border-border bg-subtle p-3 sm:grid-cols-2"><legend className="sr-only">{index + 1}번째 검수 규칙</legend><label className="text-[10px] font-bold text-secondary">규칙명<input value={rule.label} onChange={event => updateRule(rule.clientId, { label: event.target.value })} className={cn(fieldControlClassName, 'mt-1')} /></label><label className="text-[10px] font-bold text-secondary">종류<select value={rule.type} onChange={event => updateRule(rule.clientId, { type: event.target.value as InspectionRuleType, expected: '' })} className={cn(fieldControlClassName, 'mt-1')}>{RULE_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>{needsExpected && <label className="text-[10px] font-bold text-secondary sm:col-span-2">기대값<input value={rule.expected ?? ''} onChange={event => updateRule(rule.clientId, { expected: event.target.value })} className={cn(fieldControlClassName, 'mt-1 font-mono')} /></label>}<label className="text-[10px] font-bold text-secondary">중요도<select value={rule.severity} onChange={event => updateRule(rule.clientId, { severity: event.target.value as PreflightSeverity })} className={cn(fieldControlClassName, 'mt-1')}><option value="critical">필수</option><option value="high">중요</option><option value="medium">확인</option><option value="low">참고</option></select></label><div className="flex items-end justify-end"><Button size="sm" variant="ghost" startIcon={<Trash2 className="size-3.5" />} onClick={() => setRules(current => current.filter(item => item.clientId !== rule.clientId))}>규칙 삭제</Button></div></fieldset>;
                })}
              </div>
            </details>}
            <div className="flex flex-col-reverse gap-3 border-t border-border pt-5 sm:flex-row sm:items-center sm:justify-between">
              <Button variant="ghost" onClick={() => { setProfileReady(false); setReport(null); }}>파일과 기준 다시 입력</Button>
              <Button size="lg" className="border-image bg-image hover:border-image hover:bg-image hover:brightness-95" disabled={!file || effectiveRuleCount < 1} startIcon={<FileCheck2 className="size-4" />} onClick={() => { void runPreflight(); }}>{initialWork?.kind === 'workflow-input' ? '검수하고 대화 작업 재개' : '이 기준으로 제작 검수 실행'}</Button>
            </div>
          </section>
        )}

        {!workingPhase && report && reportArtifact && resultView === 'list' && (
          <section className="space-y-5" aria-live="polite">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <div><h2 className="text-[21px] font-extrabold tracking-[-0.02em] text-primary">{report.aiReviewStatus === 'failed' ? 'AI 검수를 완료하지 못했습니다' : report.summary.fail ? `수정이 필요한 항목이 ${report.summary.fail}개 있습니다` : report.summary.review ? `확인이 필요한 항목이 ${report.summary.review}개 있습니다` : report.reviewMode === 'ai' ? 'AI 검수에서 이상을 찾지 못했습니다' : '로컬 검수에서 이상을 찾지 못했습니다'}</h2><p className="mt-1 text-[11px] text-secondary">{report.aiReviewStatus === 'failed' ? 'AI 결과가 생성되지 않았습니다. 로컬 결과를 AI 결과로 대신 표시하지 않습니다.' : pageIssueSummary(report.findings) || (report.summary.review ? '노란 항목은 제안 내용을 보고 직접 확정해 주세요' : '모든 자동 검사 항목 통과')} · {report.ocrStatus === 'completed' ? `로컬 OCR ${report.ocrPages?.length ?? 0}페이지` : report.ocrStatus === 'not-needed' ? 'PDF 텍스트 사용' : report.ocrStatus === 'failed' ? 'OCR 실패, 직접 확인 필요' : 'OCR 사용 안 함'}</p></div>
              <div className="flex flex-wrap gap-2"><Button variant="outline" size="sm" startIcon={<MapPin className="size-3.5" />} disabled={!file || report.findings.every(finding => finding.status === 'pass')} onClick={() => { setVisualFindingId(report.findings.find(finding => finding.status !== 'pass')?.id ?? null); setResultView('visual'); }}>문제 위치 보기</Button><Button variant="ghost" size="sm" startIcon={<RotateCcw className="size-3.5" />} onClick={resetWork}>새 검수</Button><Button variant="outline" size="sm" startIcon={<Download className="size-3.5" />} onClick={() => downloadBlob(reportArtifact.blob!, reportArtifact.name)}>JSON 보고서</Button></div>
            </div>

            {report.aiReviewStatus === 'completed' && <Alert variant="info" icon={<Sparkles className="size-4" />}>AI 전체 문서 검수를 완료했습니다. {report.aiProvider && report.aiModel ? `${report.aiProvider} · ${report.aiModel}이 ` : ''}{report.aiVisualPages?.length ? `전체 ${report.aiVisualPages.length}페이지와 추출 텍스트를 함께 확인했습니다.` : '전체 PDF와 추출 텍스트를 확인했습니다.'} 로컬 검수 후보는 AI 결과에 섞지 않습니다.{report.reviewPackage ? ` 원본 ${formatFileSize(report.reviewPackage.originalBytes)} → 검수용 ${formatFileSize(report.reviewPackage.combinedBytes)} · ${report.reviewPackage.renderDpi}DPI` : ''}</Alert>}
            {report.aiReviewStatus === 'failed' && <Alert variant="warning" icon={<AlertCircle className="size-4" />}>AI 정밀 검수에 실패하여 AI 결과를 표시하지 않습니다. {friendlyAiWarning(report.aiReviewWarning)} 로컬 검사가 필요하면 새 검수에서 ‘로컬 기본 검수’를 선택해 주세요.</Alert>}
            {report.aiVisualWarning && report.aiReviewStatus === 'completed' && <Alert variant="warning" icon={<AlertCircle className="size-4" />}>{friendlyAiWarning(report.aiVisualWarning)}</Alert>}
            {report.aiReviewStatus !== 'failed' && <div className="grid overflow-hidden rounded-panel border border-border bg-panel sm:grid-cols-3">
              {(['fail', 'review', 'pass'] as const).map((status, index) => (
                <button key={status} type="button" aria-pressed={filters[status]} onClick={() => setFilters(current => ({ ...current, [status]: !current[status] }))} className={cn('flex items-center gap-4 border-b border-border px-6 py-5 text-left transition-colors hover:bg-subtle sm:border-b-0 sm:border-r sm:last:border-r-0', !filters[status] && 'opacity-45')}>
                  <span className={cn('grid size-11 shrink-0 place-items-center rounded-control', status === 'fail' ? 'bg-danger-subtle text-danger' : status === 'review' ? 'bg-subtle text-secondary' : 'bg-success-subtle text-success')}>{status === 'fail' ? <CircleAlert className="size-6" /> : status === 'review' ? <MapPin className="size-6" /> : <CheckCircle2 className="size-6" />}</span>
                  <span><span className="block text-[12px] font-bold text-secondary">{STATUS_LABEL[status]}</span><strong className={cn('mt-0.5 block text-[28px] leading-none', status === 'fail' ? 'text-danger' : status === 'review' ? 'text-secondary' : 'text-success')}>{report.summary[status]}</strong></span>
                </button>
              ))}
            </div>}

            {report.aiReviewStatus !== 'failed' && report.summary.fail > 0 && <div className="flex items-start gap-3 border-l-2 border-danger bg-danger-subtle/45 px-4 py-3 text-[12px] leading-5 text-primary"><CircleAlert className="mt-0.5 size-4 shrink-0 text-danger" /><p><strong>빨간 항목부터 확인해 주세요.</strong> 인쇄물에 적힌 값과 기준 정보의 값을 위아래로 비교할 수 있습니다.</p></div>}
            {focusedPage && <Alert variant="info" icon={<MapPin className="size-4" />}>PDF {focusedPage}페이지를 열어 해당 항목을 확인해 주세요.</Alert>}

            {report.aiReviewStatus !== 'failed' && <div className="space-y-4">
              {groupedFilteredFindings.map(([page, findings]) => (
                <section key={page} aria-labelledby={`preflight-page-${page}`} className="overflow-hidden rounded-panel border border-border bg-panel">
                  <div className="flex items-center justify-between bg-subtle px-5 py-3"><h3 id={`preflight-page-${page}`} className="text-[13px] font-extrabold text-primary">PDF {page}페이지</h3><span className="text-[10px] text-secondary">표시된 항목 {findings.length}개</span></div>
                  {findings.map(finding => {
                    const correctionLabel = getWritingCorrectionLabel(finding);
                    const writingCorrection = correctionLabel !== null;
                    return (
                    <article key={finding.id} className={cn('grid gap-3 border-b border-border border-l-2 px-5 py-4 last:border-b-0 lg:grid-cols-[40px_minmax(180px,.75fr)_minmax(0,1.25fr)_140px] lg:items-center', finding.status === 'fail' ? 'border-l-danger' : finding.status === 'review' ? 'border-l-warning' : 'border-l-success')}>
                      <span className={cn('grid size-8 place-items-center rounded-full border', finding.status === 'fail' ? 'border-danger text-danger' : finding.status === 'review' ? 'border-warning text-warning' : 'border-success text-success')}>{finding.status === 'fail' ? <CircleAlert className="size-4" /> : finding.status === 'review' ? <MapPin className="size-4" /> : <CheckCircle2 className="size-4" />}</span>
                      <div className="min-w-0"><span className={cn('text-[10px] font-bold', finding.status === 'fail' ? 'text-danger' : finding.status === 'review' ? 'text-warning' : 'text-success')}>{STATUS_LABEL[finding.status]} · {finding.source === 'ai' ? 'AI 제안' : '로컬 검사'}</span><h4 className="mt-1 text-[14px] font-extrabold text-primary">{correctionLabel ?? friendlyRuleLabel(finding.ruleLabel ?? finding.description)}</h4>{!writingCorrection && <p className="mt-1 line-clamp-2 text-[11px] leading-5 text-secondary">{findingExplanation(finding)}</p>}</div>
                      {writingCorrection ? (
                        <div className="grid gap-2 text-[12px] sm:grid-cols-[minmax(0,1fr)_24px_minmax(0,1fr)] sm:items-center">
                          <div className="min-w-0"><span className="block text-[10px] font-bold text-danger">틀린 부분</span><strong className="mt-1 block break-words font-mono text-primary">{finding.foundText}</strong></div>
                          <ArrowRight className="hidden size-4 justify-self-center text-secondary sm:block" aria-hidden="true" />
                          <div className="min-w-0"><span className="block text-[10px] font-bold text-success">고칠 내용</span><strong className="mt-1 block break-words font-mono text-primary">{finding.expectedText}</strong></div>
                        </div>
                      ) : (
                        <div className="grid gap-x-4 gap-y-1 text-[12px] sm:grid-cols-[64px_minmax(0,1fr)]"><span className="font-bold text-secondary">인쇄물</span><strong className={cn('break-words font-mono', finding.status === 'fail' && 'text-danger')}>{finding.foundText ?? '값을 찾지 못함'}</strong><span className="font-bold text-secondary">기준</span><strong className="break-words font-mono text-primary">{finding.expectedText ?? '직접 확인'}</strong>{finding.suggestedFix && <><span className="font-bold text-secondary">안내</span><span className="text-secondary">{finding.suggestedFix}</span></>}</div>
                      )}
                      <div className="flex items-center justify-between gap-2 lg:flex-col lg:items-end"><div className="flex flex-wrap justify-end gap-1">{findingOcrEvidence(report, finding) && <span className="rounded-full border border-compare/25 bg-compare-subtle px-2 py-0.5 text-[9px] font-bold text-compare">OCR {Math.round((findingOcrEvidence(report, finding)?.confidence ?? 0) * 100)}%</span>}</div><Button size="sm" variant="ghost" startIcon={<MapPin className="size-3" />} onClick={() => { setFocusedPage(finding.page); setVisualFindingId(finding.id); setResultView('visual'); }}>{finding.page}페이지 위치 보기</Button></div>
                    </article>
                    );
                  })}
                </section>
              ))}
            </div>}
            {report.aiReviewStatus !== 'failed' && filteredFindings.length === 0 && <p className="rounded-panel border border-dashed border-border p-8 text-center text-[12px] text-secondary">선택한 상태에 해당하는 결과가 없습니다.</p>}
            {report.aiReviewStatus !== 'failed' && !filters.pass && report.summary.pass > 0 && <button type="button" onClick={() => setFilters(current => ({ ...current, pass: true }))} className="flex w-full items-center justify-between rounded-panel border border-border bg-panel px-5 py-4 text-left text-[12px] font-bold text-primary hover:bg-subtle"><span className="inline-flex items-center gap-3"><CheckCircle2 className="size-5 text-success" />문제 없음 {report.summary.pass}개 보기</span><ChevronDown className="size-4 text-secondary" /></button>}
          </section>
        )}
      </div>
    </div>
  );
}
