import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUp,
  Check,
  Circle,
  Download,
  ExternalLink,
  FileCheck2,
  LoaderCircle,
  Paperclip,
  Play,
  RotateCcw,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import { quickStartTools } from '../../app/toolCatalog';
import type { AppTab } from '../../app/navigation';
import { GaniFlowLogo } from '../../ui/brand/GaniFlowLogo';
import { getCapability } from '../assistant/capabilities/capabilityRegistry';
import type {
  CapabilityId,
  StepStatus,
  WorkflowArtifact,
} from '../assistant/core/capabilityTypes';
import type { ConversationMessage, ConversationState } from './conversationState';

type AssistantConversationProps = {
  conversation: ConversationState;
  command: string;
  files: File[];
  planning: boolean;
  onCommandChange: (value: string) => void;
  onFilesChange: (files: File[]) => void;
  onSubmit: () => void;
  retryablePlanningErrorId: string | null;
  onRetryPlanning: () => void;
  onStart: (workflowId: string) => void;
  onCancel: () => void;
  onRetry: (workflowId: string) => void;
  onOpenCapability: (capabilityId: CapabilityId) => void;
  onOpenHandoff: (workflowId: string, stepId: string) => void;
  onOpenPreflightResult: (workflowId: string, stepId: string) => void;
  onDownload: (artifact: WorkflowArtifact) => void;
  onOpenArtifact: (artifact: WorkflowArtifact) => void;
  recentConversations?: ReadonlyArray<{ conversationId: string; title: string; savedAt: number }>;
  onSelectRecentConversation?: (conversationId: string) => void;
  onQuickStart?: (tab: Exclude<AppTab, 'home'>) => void;
};

const suggestions = [
  ['이미지들을 가로 860px로 맞춰줘', '이미지 860px 일괄 변경'],
  ['PDF를 순서대로 병합하고 이름을 정리해줘', 'PDF 병합 후 이름 정리'],
  ['상세페이지 이미지를 자연스럽게 잘라줘', '상세페이지 자연스럽게 자르기'],
] as const;

const statusText: Record<StepStatus, string> = {
  pending: '대기',
  running: '진행 중',
  completed: '완료',
  waiting_manual: '직접 작업 대기',
  skipped: '건너뜀',
  failed: '실패',
  cancelled: '취소됨',
};

function StepIcon({ status }: { status: StepStatus }) {
  if (status === 'completed') return <Check className="h-3.5 w-3.5" aria-hidden="true" />;
  if (status === 'running') return <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />;
  if (status === 'failed') return <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />;
  return <Circle className="h-3 w-3" aria-hidden="true" />;
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function canOpenArtifact(artifact: WorkflowArtifact) {
  if (!artifact.blob) return false;
  if (artifact.mimeType.startsWith('image/') || artifact.mimeType === 'application/pdf') return true;
  return /\.(ai|eps|svg|psd)$/i.test(artifact.name);
}

function artifactOpenLabel(artifact: WorkflowArtifact) {
  if (/\.(png|jpe?g|webp)$/i.test(artifact.name)) return '이미지 편집';
  return '뷰어에서 열기';
}

function artifactMetadataCount(artifact: WorkflowArtifact, key: string) {
  const value = artifact.metadata[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function ArtifactPreview({ artifact }: { artifact: WorkflowArtifact }) {
  const [url, setUrl] = useState(artifact.objectUrl || '');
  const previewable = artifact.mimeType.startsWith('image/');

  useEffect(() => {
    if (!previewable || !artifact.blob || artifact.objectUrl) {
      setUrl(artifact.objectUrl || '');
      return;
    }
    const nextUrl = URL.createObjectURL(artifact.blob);
    setUrl(nextUrl);
    return () => URL.revokeObjectURL(nextUrl);
  }, [artifact.blob, artifact.objectUrl, previewable]);

  if (!previewable || !url) return null;
  return (
    <img
      src={url}
      alt={`${artifact.name} 미리보기`}
      className="h-14 w-14 flex-none rounded-lg border border-slate-200 bg-white object-cover"
    />
  );
}

function WorkflowCard({
  message,
  onStart,
  onCancel,
  onRetry,
  onOpenHandoff,
  onOpenPreflightResult,
  onDownload,
  onOpenArtifact,
}: {
  message: Extract<ConversationMessage, { type: 'workflow' }>;
  onStart: (workflowId: string) => void;
  onCancel: () => void;
  onRetry: (workflowId: string) => void;
  onOpenHandoff: (workflowId: string, stepId: string) => void;
  onOpenPreflightResult: (workflowId: string, stepId: string) => void;
  onDownload: (artifact: WorkflowArtifact) => void;
  onOpenArtifact: (artifact: WorkflowArtifact) => void;
}) {
  const { plan } = message;
  const runtimeAvailable = message.runtimeAvailable !== false;
  const running = plan.status === 'running';
  const failed = plan.status === 'failed' || plan.status === 'partial' || plan.status === 'cancelled';
  const retryable = plan.status === 'cancelled'
    || plan.steps.some(step => step.status === 'failed' && step.error?.retryable);
  const waitingStep = plan.steps.find(step => step.status === 'waiting_manual');
  const waitingDescriptor = waitingStep ? getCapability(waitingStep.capabilityId) : undefined;
  const completedSteps = plan.steps.filter(step => step.status === 'completed');
  const remainingSteps = waitingStep
    ? plan.steps.filter(step => step.status === 'pending' && step.id !== waitingStep.id)
    : [];
  const completedPreflightStep = plan.steps.find(step => (
    step.capabilityId === 'print.preflight.review' && step.status === 'completed'
  ));
  const preflightReport = completedPreflightStep
    ? message.artifacts.find(artifact => (
      artifact.kind === 'report'
      && (artifact.sourceStepId === completedPreflightStep.id
        || artifact.metadata.operation === 'print.preflight.review')
    ))
    : undefined;
  const otherArtifacts = preflightReport
    ? message.artifacts.filter(artifact => artifact.id !== preflightReport.id)
    : message.artifacts;
  const failCount = preflightReport ? artifactMetadataCount(preflightReport, 'failCount') : 0;
  const reviewCount = preflightReport ? artifactMetadataCount(preflightReport, 'reviewCount') : 0;
  const passCount = preflightReport ? artifactMetadataCount(preflightReport, 'passCount') : 0;

  return (
    <article className="w-full max-w-[760px] rounded-2xl border border-violet-100 bg-white p-4 shadow-panel">
      <div className="flex items-start gap-3">
        <span className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-xl bg-violet-50 text-violet-600">
          <Sparkles className="h-4.5 w-4.5" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-xs font-extrabold text-violet-600">
            {plan.status === 'completed' ? '작업 완료' : failed ? '작업 확인 필요' : 'AI 작업 계획'}
          </p>
          <p className="mt-0.5 text-sm font-bold text-slate-900">{plan.summary}</p>
        </div>
      </div>

      <ol className="mt-3 space-y-1.5 border-t border-slate-100 pt-3" aria-label="작업 단계">
        {plan.steps.map(step => {
          const descriptor = getCapability(step.capabilityId);
          const label = step.status === 'pending'
            ? descriptor?.progressLabels.queued
            : step.status === 'running'
              ? step.progress?.message || descriptor?.progressLabels.running
              : step.status === 'completed'
                ? descriptor?.progressLabels.completed
                : descriptor?.title;
          return (
            <li key={step.id} className="rounded-xl bg-slate-50 px-3 py-2 text-xs">
              <div className="flex items-center gap-2">
                <span className={cn(
                  'flex h-5 w-5 items-center justify-center rounded-full',
                  step.status === 'completed' && 'bg-emerald-100 text-emerald-700',
                  step.status === 'running' && 'bg-violet-100 text-violet-700',
                  step.status === 'failed' && 'bg-rose-100 text-rose-700',
                  !['completed', 'running', 'failed'].includes(step.status) && 'bg-slate-200 text-slate-500',
                )}>
                  <StepIcon status={step.status} />
                </span>
                <span className="min-w-0 flex-1 font-bold text-slate-800">{label || step.capabilityId}</span>
                <span className="font-semibold text-slate-500">{statusText[step.status]}</span>
              </div>
              {step.error && <p className="mt-1 pl-7 font-medium text-rose-600">{step.error.message}</p>}
            </li>
          );
        })}
      </ol>

      {message.warnings.length > 0 && (
        <ul className="mt-3 rounded-xl bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800">
          {message.warnings.map(warning => <li key={warning}>{warning}</li>)}
        </ul>
      )}

      {plan.unsupportedRequests.length > 0 && (
        <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
          <p className="text-xs font-bold text-slate-800">현재 지원하지 않는 요청</p>
          <ul className="mt-1 space-y-1 text-xs font-medium text-slate-600">
            {plan.unsupportedRequests.map((request, index) => (
              <li key={`${request.description}-${index}`}>
                {request.description}: {request.reason}
              </li>
            ))}
          </ul>
        </div>
      )}

      {waitingStep && waitingDescriptor && (
        <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3">
          <p className="text-xs font-bold text-amber-900">직접 확인이 필요한 단계입니다.</p>
          <dl className="mt-2 grid gap-1.5 text-xs">
            <div className="flex gap-2">
              <dt className="w-20 flex-none font-bold text-amber-900">완료된 단계</dt>
              <dd className="font-medium text-amber-800">
                {completedSteps.length > 0
                  ? completedSteps.map(step => getCapability(step.capabilityId)?.title || step.capabilityId).join(', ')
                  : '없음'}
              </dd>
            </div>
            <div className="flex gap-2">
              <dt className="w-20 flex-none font-bold text-amber-900">현재 수동 작업</dt>
              <dd className="font-medium text-amber-800">{waitingDescriptor.title}</dd>
            </div>
            <div className="flex gap-2">
              <dt className="w-20 flex-none font-bold text-amber-900">남은 단계</dt>
              <dd className="font-medium text-amber-800">
                {remainingSteps.length > 0
                  ? remainingSteps.map(step => getCapability(step.capabilityId)?.title || step.capabilityId).join(', ')
                  : '수동 결과 확인 후 완료'}
              </dd>
            </div>
          </dl>
          <p className="mt-1 text-xs font-medium text-amber-800">{waitingDescriptor.handoff?.instruction}</p>
          {runtimeAvailable ? (
            <button
              type="button"
              onClick={() => onOpenHandoff(plan.id, waitingStep.id)}
              className="mt-2 inline-flex h-9 items-center rounded-xl bg-amber-900 px-3 text-xs font-bold text-white hover:bg-amber-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
            >
              {waitingDescriptor.handoff?.actionLabel || `${waitingDescriptor.title} 화면 열기`}
            </button>
          ) : (
            <p className="mt-2 rounded-lg bg-white/70 px-2.5 py-2 text-xs font-semibold text-amber-900">
              수동 작업 정보는 복구되었지만 원본 파일은 저장하지 않았습니다. 원본을 다시 첨부해 새 요청을 보내주세요.
            </p>
          )}
        </div>
      )}

      {preflightReport && completedPreflightStep && (
        <section className="mt-3 rounded-2xl border border-violet-200 bg-violet-50/70 p-3.5" aria-label="사전검수 결과 요약">
          <div className="flex items-start gap-3">
            <span className="flex h-9 w-9 flex-none items-center justify-center rounded-xl bg-white text-violet-700 shadow-sm">
              <FileCheck2 className="h-4.5 w-4.5" aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-extrabold text-slate-950">사전검수가 끝났습니다.</p>
              <p className="mt-0.5 text-xs font-medium leading-5 text-slate-600">
                {failCount > 0
                  ? `수정이 필요한 항목 ${failCount}개와 직접 확인할 항목 ${reviewCount}개를 찾았습니다.`
                  : reviewCount > 0
                    ? `직접 확인이 필요한 항목 ${reviewCount}개를 찾았습니다.`
                    : '자동 검사 항목에서 수정할 문제를 찾지 못했습니다.'}
              </p>
              <p className="mt-2 text-xs font-bold text-slate-800">
                수정 필요 <span className="text-rose-600">{failCount}</span>
                <span className="mx-2 text-slate-300">·</span>
                직접 확인 <span className="text-amber-600">{reviewCount}</span>
                <span className="mx-2 text-slate-300">·</span>
                문제 없음 <span className="text-emerald-600">{passCount}</span>
              </p>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-violet-200/70 pt-3">
            <button
              type="button"
              onClick={() => onOpenPreflightResult(plan.id, completedPreflightStep.id)}
              disabled={!runtimeAvailable || !preflightReport.blob}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-violet-700 px-3.5 text-xs font-bold text-white hover:bg-violet-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 disabled:cursor-not-allowed disabled:bg-slate-300"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              검수 결과 자세히 보기
            </button>
            <button
              type="button"
              onClick={() => onDownload(preflightReport)}
              disabled={!preflightReport.blob && !preflightReport.objectUrl}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-violet-200 bg-white px-3 text-xs font-bold text-violet-800 hover:bg-violet-100 disabled:cursor-not-allowed disabled:text-slate-400"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              JSON 보고서
            </button>
          </div>
          {!runtimeAvailable && (
            <p className="mt-2 text-[11px] font-semibold text-slate-500">
              이전 대화의 요약은 볼 수 있지만 원본과 결과 파일은 저장하지 않아 상세 화면을 다시 열 수 없습니다.
            </p>
          )}
        </section>
      )}

      {otherArtifacts.length > 0 && (
        <div className="mt-3 space-y-2" aria-label="결과 파일">
          {otherArtifacts.map(artifact => (
            <div key={artifact.id} className="flex flex-wrap items-center gap-3 rounded-xl border border-emerald-100 bg-emerald-50/60 px-3 py-2.5">
              <ArtifactPreview artifact={artifact} />
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-white text-emerald-700 shadow-sm">
                <Check className="h-4 w-4" aria-hidden="true" />
              </span>
              <span className="min-w-[12rem] flex-1">
                <span className="block truncate text-xs font-bold text-slate-900">{artifact.name}</span>
                <span className="text-[11px] font-medium text-slate-500">{artifact.mimeType || '파일'} · {formatBytes(artifact.size)}</span>
              </span>
              <span className="ml-auto flex flex-none items-center gap-1.5">
                {canOpenArtifact(artifact) && (
                  <button
                    type="button"
                    onClick={() => onOpenArtifact(artifact)}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 text-[11px] font-bold text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
                  >
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                    {artifactOpenLabel(artifact)}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onDownload(artifact)}
                  disabled={!artifact.blob && !artifact.objectUrl}
                  className="inline-flex h-8 items-center gap-1 rounded-lg bg-slate-950 px-2.5 text-[11px] font-bold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:bg-slate-300"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  {artifact.blob || artifact.objectUrl ? '다운로드' : '파일 없음'}
                </button>
              </span>
            </div>
          ))}
        </div>
      )}

      <div className="mt-3 flex justify-end gap-2">
        {plan.status === 'ready' && runtimeAvailable && (
          <button
            type="button"
            onClick={() => onStart(plan.id)}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-slate-950 px-3.5 text-xs font-bold text-white hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
          >
            <Play className="h-3.5 w-3.5" aria-hidden="true" /> 이 계획으로 시작
          </button>
        )}
        {running && (
          <button
            type="button"
            onClick={onCancel}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-rose-200 bg-white px-3.5 text-xs font-bold text-rose-700 hover:bg-rose-50"
          >
            <Square className="h-3 w-3 fill-current" aria-hidden="true" /> 작업 취소
          </button>
        )}
        {failed && retryable && runtimeAvailable && (
          <button
            type="button"
            onClick={() => onRetry(plan.id)}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 text-xs font-bold text-slate-700 hover:bg-slate-50"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" /> 다시 실행
          </button>
        )}
        {!runtimeAvailable && (plan.status === 'ready' || failed) && (
          <p className="max-w-sm text-right text-xs font-semibold text-slate-600">
            복구된 기록에는 실행용 파일이 없습니다. 원본을 다시 첨부해 새 요청을 보내주세요.
          </p>
        )}
      </div>
    </article>
  );
}

function ConversationComposer({
  props,
  fileInputRef,
  showSuggestions,
}: {
  props: AssistantConversationProps;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  showSuggestions: boolean;
}) {
  return (
    <form
      className={cn('w-full', showSuggestions ? 'max-w-[820px]' : 'max-w-[760px]')}
      onSubmit={event => {
        event.preventDefault();
        props.onSubmit();
      }}
    >
      {props.files.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-1.5">
          {props.files.map((file, index) => (
            <span key={`${file.name}-${file.lastModified}`} className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-medium text-slate-700">
              {file.name}
              <button type="button" onClick={() => props.onFilesChange(props.files.filter((_, fileIndex) => fileIndex !== index))} aria-label={`${file.name} 첨부 제거`}>
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className={cn(
        'flex items-center border border-slate-300 bg-white p-2 pl-4 transition-colors focus-within:border-slate-500 focus-within:ring-2 focus-within:ring-slate-100',
        showSuggestions ? 'min-h-16 rounded-xl' : 'min-h-14 rounded-lg',
      )}>
        <input
          id="home-command"
          value={props.command}
          onChange={event => props.onCommandChange(event.target.value)}
          className="min-w-0 flex-1 bg-transparent text-sm font-medium text-slate-800 outline-none placeholder:text-slate-400"
          placeholder="예: 이미지들을 860px로 맞춘 뒤 세로로 이어붙여줘"
          aria-label="AI 작업 요청"
        />
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          accept=".pdf,.ai,.eps,.psd,.svg,.png,.jpg,.jpeg,.webp,.gif,.html,.htm,.mp4,.mov,.webm"
          onChange={event => props.onFilesChange(Array.from(event.target.files ?? []))}
        />
        <button
          type="button"
          onClick={() => {
            if (fileInputRef.current) fileInputRef.current.value = '';
            fileInputRef.current?.click();
          }}
          className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900"
          aria-label="작업할 파일 첨부"
        >
          <Paperclip className="h-4 w-4" aria-hidden="true" />
        </button>
        <button
          type="submit"
          disabled={props.planning || (!props.command.trim() && props.files.length === 0)}
          className={cn(
            'flex items-center justify-center rounded-lg bg-slate-900 text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:bg-slate-300',
            showSuggestions ? 'h-12 w-12' : 'h-10 w-10',
          )}
          aria-label="메시지 보내기"
        >
          {props.planning ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <ArrowUp className="h-4 w-4" />}
        </button>
      </div>
      {showSuggestions && (
        <div className="mt-3 flex flex-wrap items-center justify-center gap-1.5" aria-label="추천 명령">
          {suggestions.map(([value, label]) => (
            <button key={value} type="button" onClick={() => props.onCommandChange(value)} className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-[11px] font-medium text-slate-500 hover:bg-slate-50 hover:text-slate-900">
              {label}
            </button>
          ))}
        </div>
      )}
    </form>
  );
}

export function AssistantConversation(props: AssistantConversationProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const timelineRef = useRef<HTMLDivElement>(null);
  const hasConversation = props.conversation.messages.length > 0;

  useEffect(() => {
    timelineRef.current?.scrollTo({ top: timelineRef.current.scrollHeight, behavior: 'smooth' });
  }, [props.conversation.messages]);

  if (!hasConversation) {
    const recentConversations = props.recentConversations?.slice(0, 3) ?? [];
    const quickStarts = quickStartTools().slice(0, 3);
    return (
      <div className="mx-auto flex min-h-0 w-full max-w-[1040px] flex-1 flex-col items-center justify-center overflow-y-auto px-6 py-10 sm:px-8">
        <div className="mb-8 text-center">
          <GaniFlowLogo showDescriptor />
          <p className="mt-4 text-sm font-medium text-slate-500">파일 정리, 변환, 검수, 이미지 작업을 한 흐름으로 시작합니다.</p>
        </div>
        <div className="mb-3 text-xs font-semibold text-slate-600">
          하고 싶은 작업을 한 문장으로 알려주세요
        </div>
        <ConversationComposer props={props} fileInputRef={fileInputRef} showSuggestions />

        <div className="mt-10 grid w-full max-w-[840px] gap-7 border-t border-slate-200 pt-6 md:grid-cols-[1.2fr_.8fr]">
          <section aria-labelledby="recent-conversations-title">
            <div className="mb-3 flex items-center justify-between gap-3">
              <h2 id="recent-conversations-title" className="text-xs font-semibold text-slate-700">최근 작업</h2>
              <span className="text-[11px] text-slate-400">최근 3개</span>
            </div>
            {recentConversations.length === 0 ? (
              <p className="rounded-lg border border-dashed border-slate-200 px-3 py-4 text-xs text-slate-400">아직 저장된 작업이 없습니다.</p>
            ) : (
              <div className="divide-y divide-slate-100 border-y border-slate-200">
                {recentConversations.map(item => (
                  <button
                    key={item.conversationId}
                    type="button"
                    onClick={() => props.onSelectRecentConversation?.(item.conversationId)}
                    className="flex w-full items-center justify-between gap-4 px-1 py-2.5 text-left transition-colors hover:text-slate-950"
                    title={item.title}
                  >
                    <span className="min-w-0 truncate text-xs font-medium text-slate-600">{item.title}</span>
                    <span className="flex-none text-[10px] text-slate-400">{new Date(item.savedAt).toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric' })}</span>
                  </button>
                ))}
              </div>
            )}
          </section>

          <section aria-labelledby="quick-start-title">
            <h2 id="quick-start-title" className="mb-3 text-xs font-semibold text-slate-700">빠른 시작</h2>
            <div className="space-y-1">
              {quickStarts.map(tool => {
                const Icon = tool.icon;
                return (
                  <button
                    key={tool.id}
                    type="button"
                    onClick={() => props.onQuickStart?.(tool.tab)}
                    className="flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-950"
                  >
                    <Icon className="size-3.5 text-slate-500" aria-hidden="true" />
                    <span>{tool.label}</span>
                  </button>
                );
              })}
            </div>
          </section>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto flex min-h-0 w-full max-w-[900px] flex-1 flex-col px-4 sm:px-6">
      {props.conversation.recoveredFromStorage && (
        <div className="mt-3 px-1 text-xs font-medium text-slate-500">
          대화와 작업 진행 정보만 복구했습니다. 보안을 위해 원본 파일과 결과 파일은 저장하지 않았습니다.
        </div>
      )}

      <div ref={timelineRef} className="min-h-0 flex-1 space-y-5 overflow-y-auto px-1 py-6" aria-live="polite">
        {props.conversation.messages.map(message => {
          if (message.type === 'user') {
            return (
              <div key={message.id} className="ml-auto max-w-[680px] rounded-2xl rounded-br-md bg-slate-100 px-4 py-3 text-slate-800">
                <p className="text-sm font-medium leading-6">{message.text}</p>
                {message.attachments.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {message.attachments.map(file => (
                      <span key={file.id} className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-600">
                        {file.name} · {formatBytes(file.size)}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          }
          if (message.type === 'planning') {
            return (
              <div key={message.id} className="flex max-w-[680px] items-center gap-2 px-1 py-1 text-sm font-medium text-slate-600">
                <LoaderCircle className="h-4 w-4 animate-spin text-slate-500" aria-hidden="true" /> AI가 안전한 작업 계획을 확인하고 있습니다.
              </div>
            );
          }
          if (message.type === 'assistant') {
            return (
              <div key={message.id} className="max-w-[680px] px-1 py-1">
                <p className="text-sm font-medium leading-6 text-slate-800">{message.text}</p>
                {message.unsupportedRequests.length > 0 && (
                  <ul className="mt-3 space-y-1 border-l-2 border-slate-200 pl-3 text-xs font-medium leading-5 text-slate-600">
                    {message.unsupportedRequests.map((request, index) => (
                      <li key={`${request.description}-${index}`}>
                        <span className="font-bold text-slate-800">{request.description}</span>: {request.reason}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            );
          }
          if (message.type === 'clarification') {
            return (
              <div key={message.id} className="max-w-[680px] px-1 py-1">
                <p className="text-xs font-semibold text-slate-500">확인이 필요합니다</p>
                <p className="mt-1 text-sm font-medium leading-6 text-slate-800">{message.text}</p>
              </div>
            );
          }
          if (message.type === 'error') {
            return (
              <div key={message.id} className="max-w-[680px] px-1 py-1">
                <p className="text-xs font-bold text-rose-600">AI 작업 계획을 만들지 못했습니다</p>
                <p className="mt-1 text-sm font-medium leading-6 text-rose-600">{message.text}</p>
                <p className="mt-1 text-xs font-medium text-slate-600">파일은 자동 처리되지 않았습니다. 직접 작업 메뉴는 계속 사용할 수 있습니다.</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {message.id === props.retryablePlanningErrorId && (
                    <button
                      type="button"
                      onClick={props.onRetryPlanning}
                      disabled={props.planning}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-violet-600 px-2.5 text-xs font-bold text-white hover:bg-violet-700 disabled:cursor-not-allowed disabled:bg-violet-300"
                    >
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                      다시 시도
                    </button>
                  )}
                  {message.suggestedCapabilityId && (
                    <button
                      type="button"
                      onClick={() => props.onOpenCapability(message.suggestedCapabilityId!)}
                      className="inline-flex h-8 items-center rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50"
                    >
                      추천 직접 작업 열기
                    </button>
                  )}
                </div>
              </div>
            );
          }
          return (
            <React.Fragment key={message.id}>
              <WorkflowCard
                message={message}
                onStart={props.onStart}
                onCancel={props.onCancel}
                onRetry={props.onRetry}
                onOpenHandoff={props.onOpenHandoff}
                onOpenPreflightResult={props.onOpenPreflightResult}
                onDownload={props.onDownload}
                onOpenArtifact={props.onOpenArtifact}
              />
            </React.Fragment>
          );
        })}
      </div>

      <div className="flex flex-shrink-0 justify-center border-t border-slate-200/70 bg-app/95 pb-4 pt-3 backdrop-blur-sm">
        <ConversationComposer props={props} fileInputRef={fileInputRef} showSuggestions={false} />
      </div>
    </div>
  );
}
