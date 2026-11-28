import React, { useEffect, useReducer, useState, useRef } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import JSZip from 'jszip';
import {
  FilePlus2,
  Trash2,
  Download,
  AlertCircle,
  X,
  CheckCircle2,
  FolderOpen,
  ChevronRight,
  ArrowRight,
  Files,
  FileOutput,
  Printer,
  Search,
  FileImage,
  Film,
  Images,
  Ruler,
  Layers3,
  Scissors,
  Braces,
  Plus,
  Settings,
  ArrowUp,
  ArrowDown,
  Paperclip,
  Sparkles,
  History,
  Minus,
  PanelLeftClose,
  PanelLeftOpen,
  FileCheck2,
} from 'lucide-react';
import { cn } from './lib/utils';
import { moveSelectedItemsAroundTarget, moveSelectedItemsToPosition } from './lib/listOrder';
import { CompareTab } from './features/compare/CompareTab';
import {
  PreflightTab,
  type PreflightWorkflowCompletion,
} from './features/preflight/PreflightTab';
import {
  createPreflightResultHandoff,
  createPreflightWorkflowHandoff,
  type PreflightWorkHandoff,
} from './features/preflight/preflightHandoff';
import { IllustratorViewerTab } from './features/illustrator/IllustratorViewerTab';
import {
  ImageToolkitTab,
  type ImageWorkflowCompletion,
} from './features/images/ImageToolkitTab';
import type { ImageToolMode } from './features/images/types';
import { GifStudioTab, type GifWorkflowCompletion } from './features/gif-studio/GifStudioTab';
import { getLayoutMode } from './app/layoutMode';
import type { AppTab } from './app/navigation';
import { AppShell } from './ui/shell/AppShell';
import { PageHeader } from './ui/layout/PageHeader';
import { Alert } from './ui/primitives/Alert';
import { Button } from './ui/primitives/Button';
import { Field, fieldControlClassName } from './ui/primitives/Field';
import { Panel, PanelContent, PanelFooter, PanelHeader } from './ui/primitives/Panel';
import { FileWorkflowGate } from './ui/workflow/FileWorkflowGate';
import { NewWorkButton } from './ui/workflow/NewWorkButton';
import { EditableOrderNumber } from './ui/workflow/EditableOrderNumber';
import { GaniFlowLogo } from './ui/brand/GaniFlowLogo';
import {
  requestAssistantTurn,
  type CompactConversationMessage,
  workPlanTargetForTool,
  WORK_PLAN_TOOL_TARGETS,
} from './features/home/workPlan';
import {
  createImageWorkflowHandoff,
  type ImageWorkHandoff,
} from './features/home/workHandoff';
import {
  createGifWorkflowHandoff,
  createViewerWorkflowHandoff,
  type GifWorkHandoff,
  type ViewerWorkflowCompletion,
  type ViewerWorkHandoff,
} from './features/home/gifWorkHandoff';
import { AssistantConversation } from './features/home/AssistantConversation';
import {
  conversationReducer,
  createConversationState,
  type ConversationState,
} from './features/home/conversationState';
import {
  loadConversationHistory,
  prepareWorkflowRetry,
  restoreConversation,
  saveConversation,
  type ConversationStorageAdapter,
  type StoredConversation,
} from './features/home/conversationPersistence';
import {
  adaptWorkPlanToWorkflow,
  formatWorkflowPreflightIssue,
  getWorkflowPreflightIssue,
} from './features/home/workflowPlanAdapter';
import { InMemoryArtifactRepository } from './features/assistant/workflow/artifactRepository';
import { WorkflowRunner } from './features/assistant/workflow/workflowRunner';
import { resolveStepInputArtifacts } from './features/assistant/workflow/dependencyResolver';
import type {
  CapabilityId,
  WorkflowArtifact,
  WorkflowCheckpoint,
  WorkflowPlan,
  WorkflowStep,
} from './features/assistant/core/capabilityTypes';
import { executePdfMerge } from './features/assistant/executors/pdfMergeExecutor';
import {
  DEFAULT_SPLIT_NAME_RULE,
  baseNameOfFile,
  executePdfSplit,
  formatSplitRuleName,
  safeOutputBaseName,
} from './features/assistant/executors/pdfSplitExecutor';
import { processOutlinePdf } from './features/pdf/pdfProcessingClient';

interface FileItem {
  id: string;
  file: File;
  name: string;
  size: number;
}

type DropInsertPosition = 'before' | 'after';

type DownloadItem = {
  id: string;
  label: string;
  fileName: string;
  blob: Blob;
  note?: string;
  emphasis?: boolean;
  editableName?: string;
  pageNumber?: number;
  totalPages?: number;
};

type HomeWorkflowSession = {
  workflow: WorkflowPlan;
  repository: InMemoryArtifactRepository;
  checkpoint?: WorkflowCheckpoint;
};

type HomePlanRetryRequest = {
  conversationId: string;
  command: string;
  files: File[];
  messages: CompactConversationMessage[];
};

type ManualWorkflowArtifact = {
  kind?: WorkflowArtifact['kind'];
  name: string;
  mimeType: string;
  blob: Blob;
};

type HomeWorkflowCompletion = {
  workflowId: string;
  stepId: string;
  completionSignal: string;
  artifacts?: readonly ManualWorkflowArtifact[];
};

function resultFilesForNextTurn(
  workflow: WorkflowPlan,
  artifacts: readonly WorkflowArtifact[],
): File[] {
  const completedSteps = workflow.steps.filter(step => step.status === 'completed');
  const completedDependencies = new Set(completedSteps.flatMap(step => step.dependsOn));
  const terminalStepIds = new Set(
    completedSteps.filter(step => !completedDependencies.has(step.id)).map(step => step.id),
  );
  const fileArtifacts = artifacts.filter(artifact => (
    artifact.blob
    && artifact.kind !== 'report'
    && artifact.kind !== 'project'
    && (!artifact.sourceStepId || terminalStepIds.has(artifact.sourceStepId))
  ));
  const candidates = fileArtifacts.length > 0
    ? fileArtifacts
    : artifacts.filter(artifact => artifact.blob && artifact.kind !== 'report' && artifact.kind !== 'project');

  return candidates.map(artifact => new File([artifact.blob!], artifact.name, {
    type: artifact.mimeType || artifact.blob!.type,
    lastModified: artifact.createdAt,
  }));
}

function commandReferencesPreviousResult(command: string) {
  return /(방금|이전|위에서|결과물?|완성본|그\s*(파일|이미지|PDF|결과)|이\s*(파일|이미지|PDF|결과)|그대로|이어서|계속|then|previous|result)/i.test(command);
}

function uniqueFiles(files: readonly File[]) {
  return [...new Map(files.map(file => [
    `${file.name}\u0000${file.size}\u0000${file.lastModified}`,
    file,
  ] as const)).values()];
}

type FeatureCard = {
  tab: Exclude<AppTab, 'home'>;
  title: string;
  eyebrow: string;
  description: string;
  formats: string;
  purpose: string;
  cta: string;
  accent: string;
  icon: React.ComponentType<{ className?: string }>;
};

const featureCards: FeatureCard[] = [
  {
    tab: 'merge',
    title: 'PDF 병합',
    eyebrow: '문서 정리',
    description: 'PDF, PDF 호환 AI, 이미지, SVG 파일을 순서대로 하나의 PDF로 합칩니다.',
    formats: 'PDF, AI, 이미지, SVG',
    purpose: '인쇄물 묶음, 이미지 포함 납품 파일 정리',
    cta: '파일 합치기',
    accent: 'from-sky-500 to-cyan-400',
    icon: Files,
  },
  {
    tab: 'split',
    title: 'PDF 분리',
    eyebrow: '문서 정리',
    description: '여러 페이지 PDF를 페이지별 단일 PDF로 나누고 ZIP으로 내려받습니다.',
    formats: 'PDF',
    purpose: '대지별 파일 분리, 페이지별 납품',
    cta: '페이지 나누기',
    accent: 'from-blue-500 to-indigo-400',
    icon: FileOutput,
  },
  {
    tab: 'outline',
    title: '인쇄용 변환',
    eyebrow: '출력 준비',
    description: '원본과 인쇄용 파일을 함께 내려받을 수 있도록 아웃라인 변환을 실행합니다.',
    formats: 'PDF, AI',
    purpose: '폰트 깨짐 방지, 출력소 전달',
    cta: '인쇄용 만들기',
    accent: 'from-amber-500 to-orange-400',
    icon: Printer,
  },
  {
    tab: 'compare',
    title: 'PDF 비교',
    eyebrow: '정밀 검수',
    description: '원본과 수정본을 대조해 텍스트, 수치, 도면 변경 후보를 검수합니다.',
    formats: 'PDF',
    purpose: '수정 전후 확인, 인쇄 사고 예방',
    cta: '변경점 찾기',
    accent: 'from-rose-500 to-red-400',
    icon: Search,
  },
  {
    tab: 'preflight',
    title: '인쇄물 제작 검수',
    eyebrow: '출력 전 확인',
    description: '한 PDF가 필수 문구, 정확한 값, 숫자, 금지 문구 기준을 충족하는지 검사합니다.',
    formats: 'PDF, PDF 호환 AI',
    purpose: '제작 기준 확인, 인쇄 사고 예방',
    cta: '검수 기준 입력하기',
    accent: 'from-emerald-600 to-teal-500',
    icon: FileCheck2,
  },
  {
    tab: 'illustrator',
    title: '뷰어',
    eyebrow: '벡터 확인',
    description: 'AI, EPS, SVG, PDF, PSD 파일을 빠르게 열어 확대 검수하고 원본을 내려받습니다.',
    formats: 'AI, EPS, SVG, PDF, PSD',
    purpose: '파일 미리보기, 확대 검수',
    cta: '파일 열어보기',
    accent: 'from-emerald-500 to-teal-400',
    icon: FileImage,
  },
  {
    tab: 'images',
    title: '이미지 툴킷',
    eyebrow: '상세페이지',
    description: '이미지 크기 변경, 이어붙이기, 자르기, HTML 이미지 수집을 처리합니다.',
    formats: 'PNG, JPG, JPEG, WebP, HTML',
    purpose: '상세페이지 제작, 쇼핑몰 이미지 정리',
    cta: '이미지 작업하기',
    accent: 'from-violet-500 to-fuchsia-400',
    icon: Images,
  },
];

const homeRailItems: Array<{ tab?: AppTab; label: string; icon: React.ComponentType<{ className?: string }>; muted?: boolean; beta?: boolean }> = [
  { tab: 'merge', label: '병합', icon: Files },
  { tab: 'split', label: '분리', icon: FileOutput },
  { tab: 'outline', label: '출력', icon: Printer },
  { tab: 'compare', label: '비교', icon: Search },
  { tab: 'preflight', label: '사전검수', icon: FileCheck2 },
  { tab: 'illustrator', label: '뷰어', icon: FileImage },
  { tab: 'images', label: '이미지', icon: Images },
  { tab: 'gif', label: 'GIF', icon: Film, beta: true },
];

type WorkspaceItem = {
  tab: Exclude<AppTab, 'home'>;
  title: string;
  desc: string;
  icon: React.ComponentType<{ className?: string }>;
  color: string;
  imageMode?: ImageToolMode;
  beta?: boolean;
};

const workspaceGroups: Array<{
  label: string;
  items: WorkspaceItem[];
}> = [
  {
    label: '문서 준비',
    items: [
      { tab: 'merge', title: 'PDF 병합', desc: 'PDF, PDF 호환 AI, 이미지 묶음', icon: Files, color: 'text-sky-500' },
      { tab: 'split', title: 'PDF 분리', desc: '페이지별 PDF 저장', icon: FileOutput, color: 'text-blue-500' },
      { tab: 'outline', title: '인쇄용 변환', desc: '출력 전달 파일 생성', icon: Printer, color: 'text-amber-500' },
    ],
  },
  {
    label: '정밀 검수',
    items: [
      { tab: 'compare', title: 'PDF 비교', desc: '수정 전후 변경점 확인', icon: Search, color: 'text-rose-500' },
      { tab: 'preflight', title: '제작 사전검수', desc: '필수정보·금지문구 기준 확인', icon: FileCheck2, color: 'text-emerald-600' },
    ],
  },
  {
    label: '파일 확인',
    items: [
      { tab: 'illustrator', title: '뷰어', desc: 'AI, PDF, PSD 확대 검수', icon: FileImage, color: 'text-emerald-500' },
    ],
  },
  {
    label: '이미지 제작',
    items: [
      { tab: 'gif', title: 'GIF 생성', desc: '모션 편집기 준비 중', icon: Film, color: 'text-pink-500', beta: true },
      { tab: 'images', imageMode: 'resize', title: '크기 변경', desc: '지정 폭 일괄 변환', icon: Ruler, color: 'text-violet-500' },
      { tab: 'images', imageMode: 'stitch', title: '이어붙이기', desc: '이미지 세로 합치기', icon: Layers3, color: 'text-fuchsia-500' },
      { tab: 'images', imageMode: 'split', title: '자르기', desc: '긴 이미지 분할', icon: Scissors, color: 'text-orange-500' },
      { tab: 'images', imageMode: 'html', title: 'HTML 수집', desc: '이미지 링크 추출', icon: Braces, color: 'text-cyan-500' },
    ],
  },
];

const homeCommandSuggestions = [
  '이미지들을 가로 860px로 맞춰줘',
  'PDF를 순서대로 병합하고 이름을 정리해줘',
  '상세페이지 이미지를 자연스럽게 잘라줘',
] as const;

function workspaceItemForCommand(command: string, files: File[]) {
  const normalized = command.replace(/\s+/g, '').toLowerCase();
  const findItem = (predicate: (item: WorkspaceItem) => boolean) => (
    workspaceGroups.flatMap(group => group.items).find(predicate) || null
  );

  if (/gif|움직|애니메이션|영상/.test(normalized)) return findItem(item => item.tab === 'gif');
  if (/사전검수|제작검수|필수(정보|문구)|금지문구|모델명.*검수|가격.*검수/.test(normalized)) return findItem(item => item.tab === 'preflight');
  if (/비교|차이|변경점|검수/.test(normalized)) return findItem(item => item.tab === 'compare');
  if (/분리|페이지별|나눠/.test(normalized) && /pdf/.test(normalized)) return findItem(item => item.tab === 'split');
  if (/인쇄|출력|아웃라인/.test(normalized)) return findItem(item => item.tab === 'outline');
  if (/html|링크|수집/.test(normalized)) return findItem(item => item.imageMode === 'html');
  if (/이어|붙여|합쳐|세로/.test(normalized) && /이미지|사진|상세페이지/.test(normalized)) return findItem(item => item.imageMode === 'stitch');
  if (/자르|분할|crop/.test(normalized) && /이미지|사진|상세페이지/.test(normalized)) return findItem(item => item.imageMode === 'split');
  if (/크기|사이즈|리사이즈|px|폭|너비/.test(normalized)) return findItem(item => item.imageMode === 'resize');
  if (/뷰어|열어|확대|psd|eps|ai/.test(normalized)) return findItem(item => item.tab === 'illustrator');
  if (/병합|합치|묶어|하나의pdf/.test(normalized)) return findItem(item => item.tab === 'merge');

  const firstFile = files[0]?.name.toLowerCase() || '';
  if (/\.(png|jpe?g|webp|gif)$/.test(firstFile)) return findItem(item => item.imageMode === 'resize');
  if (/\.(ai|eps|psd|svg)$/.test(firstFile)) return findItem(item => item.tab === 'illustrator');
  return findItem(item => item.tab === 'merge');
}

function workspaceItemForWorkPlanTool(tool: CapabilityId) {
  const target = workPlanTargetForTool(tool);
  return workspaceGroups
    .flatMap(group => group.items)
    .find(item => item.tab === target.tab && item.imageMode === target.imageMode) || null;
}

function capabilityForWorkspaceItem(item: WorkspaceItem): CapabilityId | undefined {
  return (Object.keys(WORK_PLAN_TOOL_TARGETS) as CapabilityId[]).find(capabilityId => {
    const target = workPlanTargetForTool(capabilityId);
    return target.tab === item.tab && target.imageMode === item.imageMode;
  });
}

function formatSize(bytes: number) {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

function uniqueWorkspaceItems(items: WorkspaceItem[]) {
  const seen = new Set<string>();
  return items.filter(item => {
    const key = workspaceItemKey(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function workspaceItemKey(item: WorkspaceItem) {
  return item.imageMode ? `${item.tab}-${item.imageMode}` : `${item.tab}-${item.title}`;
}

const MERGE_EXTENSIONS = ['pdf', 'ai', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg'];

function extensionOfName(name: string) {
  return name.split('.').pop()?.toLowerCase() || '';
}

function splitEditablePdfName(item: DownloadItem) {
  return safeOutputBaseName(item.editableName ?? baseNameOfFile(item.fileName), baseNameOfFile(item.fileName));
}

function splitDownloadFileName(item: DownloadItem) {
  return `${splitEditablePdfName(item)}.pdf`;
}

function uniqueFileName(fileName: string, used: Map<string, number>) {
  const ext = extensionOfName(fileName);
  const base = ext ? fileName.slice(0, -(ext.length + 1)) : fileName;
  let candidate = fileName;
  let suffix = 2;

  while (used.has(candidate.toLowerCase())) {
    candidate = ext ? `${base}_${suffix}.${ext}` : `${fileName}_${suffix}`;
    suffix += 1;
  }

  used.set(candidate.toLowerCase(), 1);
  return candidate;
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function browserConversationStorage(): ConversationStorageAdapter | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

export default function App() {
  const [activeTab, setActiveTab] = useState<AppTab>('home');
  const [imageInitialMode, setImageInitialMode] = useState<ImageToolMode>('resize');
  const [imageInitialWork, setImageInitialWork] = useState<ImageWorkHandoff | null>(null);
  const [gifInitialWork, setGifInitialWork] = useState<GifWorkHandoff | null>(null);
  const [viewerInitialWork, setViewerInitialWork] = useState<ViewerWorkHandoff | null>(null);
  const [preflightInitialWork, setPreflightInitialWork] = useState<PreflightWorkHandoff | null>(null);
  const [homeCommand, setHomeCommand] = useState('');
  const [homeFiles, setHomeFiles] = useState<File[]>([]);
  const [homePlanLoading, setHomePlanLoading] = useState(false);
  const [homeToolsExpanded, setHomeToolsExpanded] = useState(false);
  const [homeSidebarCollapsed, setHomeSidebarCollapsed] = useState(false);
  const [homeFileDragActive, setHomeFileDragActive] = useState(false);
  const homeFileDragDepthRef = useRef(0);
  const homeConversationStorageRef = useRef<ConversationStorageAdapter | null>(browserConversationStorage());
  const initialHomeHistoryRef = useRef<StoredConversation[] | null>(null);
  if (initialHomeHistoryRef.current === null) {
    initialHomeHistoryRef.current = loadConversationHistory(homeConversationStorageRef.current);
  }
  const [homeConversationHistory, setHomeConversationHistory] = useState<StoredConversation[]>(
    initialHomeHistoryRef.current,
  );
  const [homeConversation, dispatchHomeConversation] = useReducer(
    conversationReducer,
    undefined,
    () => createConversationState(crypto.randomUUID()),
  );
  const homeConversationStatesRef = useRef(new Map<string, ConversationState>());
  const homeWorkflowSessionsRef = useRef(new Map<string, HomeWorkflowSession>());
  const homeWorkflowAbortRef = useRef<AbortController | null>(null);
  const homeConversationFilesRef = useRef<File[]>([]);
  const homeLatestResultFilesRef = useRef<File[]>([]);
  const homePlanRetryRequestRef = useRef<HomePlanRetryRequest | null>(null);
  const [homePlanRetryErrorId, setHomePlanRetryErrorId] = useState<string | null>(null);

  useEffect(() => {
    homeConversationStatesRef.current.set(homeConversation.conversationId, homeConversation);
    setHomeConversationHistory(saveConversation(
      homeConversationStorageRef.current,
      homeConversation,
    ));
  }, [homeConversation]);

  useEffect(() => () => {
    homeWorkflowAbortRef.current?.abort();
    for (const session of homeWorkflowSessionsRef.current.values()) session.repository.clear();
    homeWorkflowSessionsRef.current.clear();
  }, []);

  // ── Merge tab state ──
  const [mergeFiles, setMergeFiles] = useState<FileItem[]>([]);
  const [mergeDraggingIds, setMergeDraggingIds] = useState<string[]>([]);
  const [mergeDropTarget, setMergeDropTarget] = useState<{ id: string; position: DropInsertPosition } | null>(null);
  const [mergeSelectedIds, setMergeSelectedIds] = useState<Set<string>>(() => new Set());
  const [mergeSelectionAnchorId, setMergeSelectionAnchorId] = useState<string | null>(null);
  const [isMerging, setIsMerging] = useState(false);
  const [mergeOutputName, setMergeOutputName] = useState('');
  const [mergeError, setMergeError] = useState<string | null>(null);
  const mergeInputRef = useRef<HTMLInputElement>(null);

  // ── Split tab state ──
  const [splitFile, setSplitFile] = useState<File | null>(null);
  const [isSplitting, setIsSplitting] = useState(false);
  const [splitOutputName, setSplitOutputName] = useState('');
  const [splitError, setSplitError] = useState<string | null>(null);
  const [splitSuccess, setSplitSuccess] = useState<string | null>(null);
  const [splitDownloads, setSplitDownloads] = useState<DownloadItem[]>([]);
  const [splitNameRule, setSplitNameRule] = useState(DEFAULT_SPLIT_NAME_RULE);

  // ── Outline tab state ──
  const [outlineFile, setOutlineFile] = useState<File | null>(null);
  const [outlineName, setOutlineName] = useState('');
  const [isOutlining, setIsOutlining] = useState(false);
  const [outlineError, setOutlineError] = useState<string | null>(null);
  const [outlineSuccess, setOutlineSuccess] = useState<string | null>(null);
  const [outlineDownloads, setOutlineDownloads] = useState<DownloadItem[]>([]);
  const [outlineResultName, setOutlineResultName] = useState('');

  // ── Compare tab state ──
  const [compareResults, setCompareResults] = useState<any[] | null>(null);
  const [compareExpanded, setCompareExpanded] = useState(false);

  // ── Merge handlers ──
  const addMergeFiles = (uploaded: FileList | File[] | null) => {
    if (!uploaded) return;
    const valid: FileItem[] = [];
    for (const f of Array.from(uploaded)) {
      const ext = extensionOfName(f.name);
      if (MERGE_EXTENSIONS.includes(ext)) {
        valid.push({ id: crypto.randomUUID(), file: f, name: f.name, size: f.size });
      }
    }
    if (valid.length === 0) {
      setMergeError('PDF, AI, 이미지, SVG 파일만 추가할 수 있습니다.');
      return;
    }
    setMergeFiles(prev => [...prev, ...valid]);
    setMergeError(null);
  };

  const resetMergeWork = () => {
    setMergeFiles([]);
    setMergeOutputName('');
    setMergeError(null);
    setMergeDraggingIds([]);
    setMergeDropTarget(null);
    setMergeSelectedIds(new Set());
    setMergeSelectionAnchorId(null);
    if (mergeInputRef.current) mergeInputRef.current.value = '';
  };

  const removeMergeFile = (id: string) => {
    setMergeFiles(current => current.filter(item => item.id !== id));
    setMergeSelectedIds(current => {
      const next = new Set(current);
      next.delete(id);
      return next;
    });
    if (mergeSelectionAnchorId === id) setMergeSelectionAnchorId(null);
  };

  const getDropInsertPosition = (event: React.DragEvent<HTMLElement>): DropInsertPosition => {
    const rect = event.currentTarget.getBoundingClientRect();
    return event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
  };

  const toggleMergeFileSelection = (id: string, selectRange = false) => {
    if (selectRange && mergeSelectionAnchorId) {
      const anchorIndex = mergeFiles.findIndex(item => item.id === mergeSelectionAnchorId);
      const targetIndex = mergeFiles.findIndex(item => item.id === id);
      if (anchorIndex >= 0 && targetIndex >= 0) {
        const [start, end] = anchorIndex < targetIndex
          ? [anchorIndex, targetIndex]
          : [targetIndex, anchorIndex];
        setMergeSelectedIds(current => {
          const next = new Set(current);
          mergeFiles.slice(start, end + 1).forEach(item => next.add(item.id));
          return next;
        });
        return;
      }
    }

    setMergeSelectedIds(current => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    setMergeSelectionAnchorId(id);
  };

  const reorderMergeFiles = (movingIds: string[], targetId: string, position: DropInsertPosition = 'before') => {
    if (movingIds.length === 0 || movingIds.includes(targetId)) return;
    setMergeFiles(current => moveSelectedItemsAroundTarget(current, movingIds, targetId, position, (item: FileItem) => item.id));
  };

  const runMerge = async () => {
    if (mergeFiles.length < 2) {
      setMergeError('파일을 2개 이상 추가해주세요.');
      return;
    }
    setIsMerging(true);
    setMergeError(null);
    try {
      const { artifact } = await executePdfMerge({
        files: mergeFiles.map(item => item.file),
        outputName: mergeOutputName,
      });
      if ('showSaveFilePicker' in window) {
        try {
          const handle = await (window as any).showSaveFilePicker({
            suggestedName: artifact.fileName,
            types: [{ description: 'PDF 문서', accept: { 'application/pdf': ['.pdf'] } }],
          });
          const writable = await handle.createWritable();
          await writable.write(artifact.blob);
          await writable.close();
          setIsMerging(false);
          return;
        } catch (err: any) {
          if (err.name === 'AbortError') { setIsMerging(false); return; }
        }
      }
      downloadBlob(artifact.blob, artifact.fileName);
    } catch (err: any) {
      setMergeError(err.message || '병합 중 오류가 발생했습니다.');
    } finally {
      setIsMerging(false);
    }
  };

  // ── Split handlers ──
  const setSplitTarget = (f: File) => {
    const ext = extensionOfName(f.name);
    if (ext !== 'pdf') {
      setSplitError('PDF 파일만 분리할 수 있습니다.');
      return;
    }
    setSplitFile(f);
    setSplitOutputName(baseNameOfFile(f.name));
    setSplitError(null);
    setSplitSuccess(null);
    setSplitDownloads([]);
    setSplitNameRule(DEFAULT_SPLIT_NAME_RULE);
  };

  const resetSplitWork = () => {
    setSplitFile(null);
    setSplitOutputName('');
    setSplitSuccess(null);
    setSplitError(null);
    setSplitDownloads([]);
    setSplitNameRule(DEFAULT_SPLIT_NAME_RULE);
  };

  const moveMergeFilesToPosition = (id: string, position: number) => {
    const movingIds = mergeSelectedIds.has(id) ? mergeSelectedIds : new Set([id]);
    setMergeFiles(current => moveSelectedItemsToPosition(current, movingIds, position, (item: FileItem) => item.id));
  };

  const runSplit = async () => {
    if (!splitFile) {
      setSplitError('분리할 PDF 파일을 선택해주세요.');
      return;
    }
    setIsSplitting(true);
    setSplitError(null);
    setSplitSuccess(null);
    setSplitDownloads([]);

    try {
      const result = await executePdfSplit({
        file: splitFile,
        outputName: splitOutputName,
        nameRule: splitNameRule,
      });
      const downloads: DownloadItem[] = result.artifacts.map((artifact, pageIndex) => {
        const { pageNumber, totalPages } = artifact.metadata;
        const editableName = baseNameOfFile(artifact.fileName);
        return {
          id: artifact.id,
          label: `${pageNumber}페이지`,
          fileName: artifact.fileName,
          blob: artifact.blob,
          note: `원본 PDF의 ${pageNumber}페이지를 단일 PDF로 저장합니다.`,
          emphasis: pageIndex === 0,
          editableName,
          pageNumber,
          totalPages,
        };
      });

      setSplitDownloads(downloads);
      setSplitSuccess(`${result.pageCount}개 페이지를 각각의 PDF로 분리했습니다.`);
    } catch (err: any) {
      setSplitError(err.message || 'PDF 분리 중 오류가 발생했습니다.');
    } finally {
      setIsSplitting(false);
    }
  };

  // ── Outline handlers ──
  const setOutlineTarget = (f: File) => {
    const ext = f.name.split('.').pop()?.toLowerCase();
    if (ext !== 'pdf' && ext !== 'ai') {
      setOutlineError('PDF 또는 AI 파일만 지원합니다.');
      return;
    }
    setOutlineFile(f);
    setOutlineName(f.name.substring(0, f.name.lastIndexOf('.')) || f.name);
    setOutlineError(null);
    setOutlineSuccess(null);
    setOutlineDownloads([]);
    setOutlineResultName('');
  };

  const resetOutlineWork = () => {
    setOutlineFile(null);
    setOutlineName('');
    setOutlineError(null);
    setOutlineSuccess(null);
    setOutlineDownloads([]);
    setOutlineResultName('');
  };

  const runOutlining = async () => {
    if (!outlineFile) return;
    const api = (window as any).electronAPI;
    setIsOutlining(true);
    setOutlineError(null);
    setOutlineSuccess(null);
    try {
      if (api) {
        // Desktop Electron environment
        const saveDir = await api.selectDirectory();
        if (!saveDir) { setIsOutlining(false); return; }

        let filePath = '';
        if (api.getPathForFile) filePath = api.getPathForFile(outlineFile);
        else filePath = (outlineFile as any).path;
        if (!filePath) throw new Error('파일 경로를 읽을 수 없습니다.');

        const result = await api.processOutline({
          filePath,
          saveDirectory: saveDir,
          baseName: outlineName.trim() || '출력문서',
        });

        if (result.success) {
          setOutlineDownloads([]);
          setOutlineSuccess(`로컬 저장 완료: ${saveDir}. 인쇄용 AI는 Illustrator 대지 인식을 돕기 위한 PDF 기반 호환 파일입니다.`);
          setOutlineFile(null);
          setOutlineName('');
        } else {
          setOutlineError(result.error || '변환 중 오류가 발생했습니다.');
        }
      } else {
        // Web Browser environment
        const controller = new AbortController();
        const result = await processOutlinePdf(outlineFile, controller.signal);
        const outlinedBlob = result.blob;
        const originalBlob = outlineFile;
        const baseName = outlineName.trim() || result.originalName || '출력문서';

        const originalExt = extensionOfName(outlineFile.name);
        const downloads: DownloadItem[] = [
          {
            id: crypto.randomUUID(),
            label: '원본 파일',
            fileName: `(원본)${baseName}.${originalExt || 'pdf'}`,
            blob: originalBlob,
            note: '업로드한 원본 그대로 저장합니다.',
          },
          {
            id: crypto.randomUUID(),
            label: '인쇄용 PDF',
            fileName: `(인쇄용)${baseName}.pdf`,
            blob: outlinedBlob,
            note: '페이지 박스를 유지하고 폰트를 아웃라인 처리한 인쇄용 PDF입니다.',
            emphasis: true,
          },
          {
            id: crypto.randomUUID(),
            label: '인쇄용 AI 호환',
            fileName: `(인쇄용)${baseName}.ai`,
            blob: outlinedBlob,
            note: 'Illustrator가 대지로 인식하기 쉽도록 만든 PDF 기반 AI 호환 파일입니다.',
            emphasis: true,
          },
        ];

        setOutlineDownloads(downloads);
        setOutlineResultName(baseName);
        setOutlineSuccess(`변환이 완료되었습니다. 인쇄용 AI는 Illustrator 대지 인식을 돕기 위한 PDF 기반 호환 파일입니다.`);
        setOutlineFile(null);
        setOutlineName('');
      }
    } catch (err: any) {
      setOutlineError(err.message || '처리 중 오류가 발생했습니다.');
    } finally {
      setIsOutlining(false);
    }
  };

  const downloadOutlineItem = (item: DownloadItem) => {
    downloadBlob(item.blob, item.fileName);
  };

  const downloadSplitItem = (item: DownloadItem) => {
    downloadBlob(item.blob, splitDownloadFileName(item));
  };

  const updateSplitDownloadName = (id: string, value: string) => {
    setSplitDownloads(items => items.map(item => (
      item.id === id ? { ...item, editableName: value.replace(/[\\/:*?"<>|]/g, '_') } : item
    )));
  };

  const applySplitNameRule = () => {
    if (splitDownloads.length === 0) return;
    const baseName = safeOutputBaseName(splitOutputName || (splitFile ? baseNameOfFile(splitFile.name) : ''), '분리_문서');
    setSplitDownloads(items => items.map((item, index) => {
      const totalPages = item.totalPages || items.length;
      const pageNumber = item.pageNumber || index + 1;
      const editableName = formatSplitRuleName(splitNameRule, baseName, pageNumber, totalPages);
      return {
        ...item,
        editableName,
        fileName: `${editableName}.pdf`,
        pageNumber,
        totalPages,
      };
    }));
  };

  const openWorkspaceItem = (item: WorkspaceItem) => {
    if (item.tab === 'images' && item.imageMode) {
      setImageInitialMode(item.imageMode);
    }
    setActiveTab(item.tab);
  };

  const openHomeCapability = (capabilityId: CapabilityId) => {
    const item = workspaceItemForWorkPlanTool(capabilityId);
    if (item) openWorkspaceItem(item);
  };

  const openHomeHandoff = (workflowId: string, stepId: string) => {
    const session = homeWorkflowSessionsRef.current.get(workflowId);
    const step = session?.workflow.steps.find(candidate => candidate.id === stepId);
    if (!session || !step || step.status !== 'waiting_manual' || !step.handoff) return;
    const artifacts = step.handoff.target.artifactIds.flatMap(artifactId => {
      const artifact = session.repository.get(artifactId);
      return artifact ? [artifact] : [];
    });

    if (step.capabilityId === 'image.split' || step.capabilityId === 'html.collect') {
      const handoff = createImageWorkflowHandoff(
        workflowId,
        step,
        artifacts,
        crypto.randomUUID(),
      );
      if (handoff) {
        setImageInitialMode(handoff.mode);
        setImageInitialWork(handoff);
        setActiveTab('images');
        return;
      }
    }

    if (step.capabilityId === 'gif.create' || step.capabilityId === 'video.toGif') {
      const handoff = createGifWorkflowHandoff(
        workflowId,
        step,
        artifacts,
        crypto.randomUUID(),
      );
      if (handoff) {
        setGifInitialWork(handoff);
        setActiveTab('gif');
        return;
      }
    }

    if (step.capabilityId === 'file.inspect') {
      const handoff = createViewerWorkflowHandoff(
        workflowId,
        step,
        artifacts,
        crypto.randomUUID(),
      );
      if (handoff) {
        setViewerInitialWork(handoff);
        setActiveTab('illustrator');
        return;
      }
    }

    if (step.capabilityId === 'print.preflight.review') {
      const handoff = createPreflightWorkflowHandoff(
        workflowId,
        step,
        artifacts,
        crypto.randomUUID(),
      );
      if (handoff) {
        setPreflightInitialWork(handoff);
        setActiveTab('preflight');
        return;
      }
    }

    // Tools without a completion callback remain honest manual-only handoffs.
    openHomeCapability(step.capabilityId);
  };

  const openHomePreflightResult = (workflowId: string, stepId: string) => {
    const session = homeWorkflowSessionsRef.current.get(workflowId);
    const step = session?.workflow.steps.find(candidate => candidate.id === stepId);
    if (!session || !step || step.capabilityId !== 'print.preflight.review' || step.status !== 'completed') return;
    try {
      const stepsById = new Map<string, WorkflowStep>(
        session.workflow.steps.map(candidate => [candidate.id, candidate]),
      );
      const inputArtifacts = resolveStepInputArtifacts(step, stepsById, session.repository);
      const outputArtifacts = step.outputArtifactIds.flatMap(artifactId => {
        const artifact = session.repository.get(artifactId);
        return artifact ? [artifact] : [];
      });
      const handoff = createPreflightResultHandoff(
        workflowId,
        step,
        inputArtifacts,
        outputArtifacts,
        crypto.randomUUID(),
      );
      if (!handoff) return;
      setPreflightInitialWork(handoff);
      setActiveTab('preflight');
    } catch {
      // A missing runtime artifact means the persisted summary can remain visible,
      // but there is no safe detail state to restore.
    }
  };

  const handleHomeFileDragEnter = (event: React.DragEvent<HTMLElement>) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    homeFileDragDepthRef.current += 1;
    setHomeFileDragActive(true);
  };

  const handleHomeFileDragOver = (event: React.DragEvent<HTMLElement>) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  };

  const handleHomeFileDragLeave = (event: React.DragEvent<HTMLElement>) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    homeFileDragDepthRef.current = Math.max(0, homeFileDragDepthRef.current - 1);
    if (homeFileDragDepthRef.current === 0) setHomeFileDragActive(false);
  };

  const handleHomeFileDrop = (event: React.DragEvent<HTMLElement>) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
    homeFileDragDepthRef.current = 0;
    setHomeFileDragActive(false);
    const droppedFiles = Array.from(event.dataTransfer.files);
    if (droppedFiles.length === 0) return;
    setHomeFiles(current => uniqueFiles([...current, ...droppedFiles]));
  };

  const resetHomeWorkspace = () => {
    homeWorkflowAbortRef.current?.abort();
    homeWorkflowAbortRef.current = null;
    for (const [workflowId, session] of homeWorkflowSessionsRef.current) {
      if (session.workflow.conversationId !== homeConversation.conversationId) continue;
      session.repository.clear();
      homeWorkflowSessionsRef.current.delete(workflowId);
    }
    homeConversationStatesRef.current.set(homeConversation.conversationId, homeConversation);
    homeConversationFilesRef.current = [];
    homeLatestResultFilesRef.current = [];
    homePlanRetryRequestRef.current = null;
    setHomePlanRetryErrorId(null);
    setHomeCommand('');
    setHomeFiles([]);
    setHomePlanLoading(false);
    setHomeToolsExpanded(false);
    dispatchHomeConversation({ type: 'reset', conversationId: crypto.randomUUID() });
    setActiveTab('home');
  };

  const selectHomeConversation = (conversationId: string) => {
    if (conversationId === homeConversation.conversationId) return;
    homeWorkflowAbortRef.current?.abort();
    homeWorkflowAbortRef.current = null;
    homeConversationStatesRef.current.set(homeConversation.conversationId, homeConversation);
    const runtimeState = homeConversationStatesRef.current.get(conversationId);
    const stored = homeConversationHistory.find(item => item.conversationId === conversationId);
    if (!runtimeState && !stored) return;
    homeConversationFilesRef.current = [];
    homeLatestResultFilesRef.current = [];
    homePlanRetryRequestRef.current = null;
    setHomePlanRetryErrorId(null);
    setHomeCommand('');
    setHomeFiles([]);
    setHomePlanLoading(false);
    dispatchHomeConversation({
      type: 'hydrate',
      state: runtimeState ?? restoreConversation(stored!),
    });
    setActiveTab('home');
  };

  const submitHomePlanRequest = async (request: HomePlanRetryRequest, requestId: string) => {
    try {
      const turn = await requestAssistantTurn({
        conversationId: request.conversationId,
        messages: request.messages,
        files: request.files,
      });
      if (turn.needsClarification) {
        const question = turn.question || '작업에 필요한 정보를 조금 더 알려주세요.';
        dispatchHomeConversation({
          type: 'replace-planning',
          requestId,
          message: {
            id: crypto.randomUUID(),
            type: 'clarification',
            text: turn.assistantMessage.includes(question)
              ? turn.assistantMessage
              : `${turn.assistantMessage}\n${question}`,
            createdAt: Date.now(),
          },
        });
        return;
      }
      if (!turn.plan) {
        dispatchHomeConversation({
          type: 'replace-planning',
          requestId,
          message: {
            id: crypto.randomUUID(),
            type: 'assistant',
            text: turn.assistantMessage,
            unsupportedRequests: turn.unsupportedRequests,
            createdAt: Date.now(),
          },
        });
        return;
      }
      const adapted = adaptWorkPlanToWorkflow(turn.plan, {
        command: request.command,
        files: request.files,
        conversationId: request.conversationId,
        unsupportedRequests: turn.unsupportedRequests,
      });
      const preflightIssue = getWorkflowPreflightIssue(adapted);
      if (preflightIssue) {
        dispatchHomeConversation({
          type: 'replace-planning',
          requestId,
          message: {
            id: crypto.randomUUID(),
            type: 'clarification',
            text: formatWorkflowPreflightIssue(preflightIssue),
            createdAt: Date.now(),
          },
        });
        return;
      }
      dispatchHomeConversation({
        type: 'replace-planning',
        requestId,
        message: {
          id: crypto.randomUUID(),
          type: 'assistant',
          text: turn.assistantMessage,
          unsupportedRequests: [],
          createdAt: Date.now(),
        },
      });
      homeWorkflowSessionsRef.current.set(adapted.workflow.id, {
        workflow: adapted.workflow,
        repository: new InMemoryArtifactRepository(adapted.initialArtifacts),
      });
      if (homeWorkflowSessionsRef.current.size > 30) {
        const oldest = [...homeWorkflowSessionsRef.current.entries()]
          .sort(([, left], [, right]) => left.workflow.createdAt - right.workflow.createdAt)[0];
        if (oldest && oldest[0] !== adapted.workflow.id) {
          oldest[1].repository.clear();
          homeWorkflowSessionsRef.current.delete(oldest[0]);
        }
      }
      dispatchHomeConversation({
        type: 'append',
        message: {
          id: crypto.randomUUID(),
          type: 'workflow',
          plan: adapted.workflow,
          warnings: turn.plan.warnings,
          artifacts: [],
          runtimeAvailable: true,
          createdAt: Date.now(),
        },
      });
    } catch (error) {
      const fallbackItem = workspaceItemForCommand(request.command, request.files);
      const errorMessageId = crypto.randomUUID();
      homePlanRetryRequestRef.current = request;
      setHomePlanRetryErrorId(errorMessageId);
      dispatchHomeConversation({
        type: 'replace-planning',
        requestId,
        message: {
          id: errorMessageId,
          type: 'error',
          text: error instanceof Error ? error.message : 'AI 작업 계획을 불러오지 못했습니다.',
          suggestedCapabilityId: fallbackItem ? capabilityForWorkspaceItem(fallbackItem) : undefined,
          createdAt: Date.now(),
        },
      });
    } finally {
      setHomePlanLoading(false);
    }
  };

  const buildHomePlan = async () => {
    if (!homeCommand.trim() && homeFiles.length === 0) return;
    const command = homeCommand.trim() || '첨부한 파일로 가능한 작업 계획을 추천해줘';
    const files = [...homeFiles];
    if (files.length > 0) {
      homeConversationFilesRef.current = uniqueFiles([
        ...(commandReferencesPreviousResult(command) ? homeLatestResultFilesRef.current : []),
        ...files,
      ]).slice(-50);
      homeLatestResultFilesRef.current = [];
    } else if (homeLatestResultFilesRef.current.length > 0) {
      homeConversationFilesRef.current = [...homeLatestResultFilesRef.current];
    }
    const conversationFiles = [...homeConversationFilesRef.current];
    const recentMessages = homeConversation.messages.flatMap(message => {
      if (message.type === 'user') return [{ role: 'user' as const, content: message.text }];
      if (message.type === 'assistant' || message.type === 'clarification' || message.type === 'error') {
        return [{ role: 'assistant' as const, content: message.text }];
      }
      return [];
    });
    const request: HomePlanRetryRequest = {
      conversationId: homeConversation.conversationId,
      command,
      files: conversationFiles,
      messages: [...recentMessages, { role: 'user', content: command }],
    };
    const requestId = crypto.randomUUID();
    const createdAt = Date.now();
    homePlanRetryRequestRef.current = null;
    setHomePlanRetryErrorId(null);
    setHomePlanLoading(true);
    dispatchHomeConversation({
      type: 'append',
      message: {
        id: crypto.randomUUID(),
        type: 'user',
        text: command,
        attachments: conversationFiles.map(file => ({
          id: crypto.randomUUID(),
          name: file.name,
          size: file.size,
          mimeType: file.type,
        })),
        createdAt,
      },
    });
    dispatchHomeConversation({
      type: 'append',
      message: { id: crypto.randomUUID(), type: 'planning', requestId, createdAt },
    });
    setHomeCommand('');
    setHomeFiles([]);
    await submitHomePlanRequest(request, requestId);
  };

  const retryHomePlan = async () => {
    const request = homePlanRetryRequestRef.current;
    const errorMessageId = homePlanRetryErrorId;
    if (!request || !errorMessageId || homePlanLoading
      || request.conversationId !== homeConversation.conversationId) return;
    const requestId = crypto.randomUUID();
    const createdAt = Date.now();
    homePlanRetryRequestRef.current = null;
    setHomePlanRetryErrorId(null);
    setHomePlanLoading(true);
    dispatchHomeConversation({
      type: 'replace-message',
      messageId: errorMessageId,
      message: { id: errorMessageId, type: 'planning', requestId, createdAt },
    });
    await submitHomePlanRequest(request, requestId);
  };

  const runHomeWorkflow = async (workflowId: string) => {
    const message = homeConversation.messages.find(candidate => (
      candidate.type === 'workflow' && candidate.plan.id === workflowId
    ));
    if (!message || message.type !== 'workflow') return;
    const session = homeWorkflowSessionsRef.current.get(workflowId);
    if (!session) return;

    homeWorkflowAbortRef.current?.abort();
    const controller = new AbortController();
    homeWorkflowAbortRef.current = controller;
    const runner = new WorkflowRunner({
      artifacts: session.repository,
      environment: 'web',
      onEvent: event => dispatchHomeConversation({ type: 'workflow-event', workflowId, event }),
    });
    const result = await runner.run(session.workflow, controller.signal);
    session.workflow = result.workflow;
    session.checkpoint = result.checkpoint;
    const resultFiles = resultFilesForNextTurn(result.workflow, result.artifacts);
    if (resultFiles.length > 0) {
      homeLatestResultFilesRef.current = resultFiles;
      homeConversationFilesRef.current = resultFiles;
    }
    dispatchHomeConversation({ type: 'workflow-result', workflowId, artifacts: result.artifacts });
    if (homeWorkflowAbortRef.current === controller) homeWorkflowAbortRef.current = null;
  };

  const retryHomeWorkflow = async (workflowId: string) => {
    const session = homeWorkflowSessionsRef.current.get(workflowId);
    if (!session) return;
    session.workflow = prepareWorkflowRetry(session.workflow);
    dispatchHomeConversation({
      type: 'replace-workflow',
      workflowId,
      plan: session.workflow,
    });
    await runHomeWorkflow(workflowId);
  };

  const resumeHomeWorkflowHandoff = async (completion: HomeWorkflowCompletion) => {
    const session = homeWorkflowSessionsRef.current.get(completion.workflowId);
    const checkpoint = session?.checkpoint;
    const waitingStep = session?.workflow.steps.find(step => step.id === completion.stepId);
    if (
      !session
      || !checkpoint
      || checkpoint.waitingStepId !== completion.stepId
      || waitingStep?.handoff?.completionSignal !== completion.completionSignal
    ) return;

    const manualArtifacts: WorkflowArtifact[] = (completion.artifacts ?? []).map(artifact => ({
      id: crypto.randomUUID(),
      kind: artifact.kind ?? 'file',
      name: artifact.name,
      mimeType: artifact.mimeType,
      size: artifact.blob.size,
      blob: artifact.blob,
      metadata: { completionSignal: completion.completionSignal },
      createdAt: Date.now(),
    }));

    setActiveTab('home');
    homeWorkflowAbortRef.current?.abort();
    const controller = new AbortController();
    homeWorkflowAbortRef.current = controller;
    const runner = new WorkflowRunner({
      artifacts: session.repository,
      environment: 'web',
      onEvent: event => dispatchHomeConversation({
        type: 'workflow-event',
        workflowId: completion.workflowId,
        event,
      }),
    });

    try {
      const result = await runner.resume({
        workflow: session.workflow,
        checkpoint,
        manualArtifacts,
      }, controller.signal);
      session.workflow = result.workflow;
      session.checkpoint = result.checkpoint;
      const resultFiles = resultFilesForNextTurn(result.workflow, result.artifacts);
      if (resultFiles.length > 0) {
        homeLatestResultFilesRef.current = resultFiles;
        homeConversationFilesRef.current = resultFiles;
      }
      dispatchHomeConversation({
        type: 'workflow-result',
        workflowId: completion.workflowId,
        artifacts: result.artifacts,
      });
    } catch (error) {
      dispatchHomeConversation({
        type: 'workflow-event',
        workflowId: completion.workflowId,
        event: {
          type: 'step.failed',
          stepId: completion.stepId,
          error: {
            code: 'handoff.resume_failed',
            message: error instanceof Error ? error.message : '수동 작업 결과에서 AI 작업을 재개하지 못했습니다.',
            retryable: true,
          },
        },
      });
    } finally {
      if (homeWorkflowAbortRef.current === controller) homeWorkflowAbortRef.current = null;
    }
  };

  const completeImageWorkflowHandoff = async (completion: ImageWorkflowCompletion) => {
    setImageInitialWork(null);
    await resumeHomeWorkflowHandoff(completion);
  };

  const completeViewerWorkflowHandoff = async (completion: ViewerWorkflowCompletion) => {
    setViewerInitialWork(null);
    await resumeHomeWorkflowHandoff(completion);
  };

  const completeGifWorkflowHandoff = async (completion: GifWorkflowCompletion) => {
    setGifInitialWork(null);
    await resumeHomeWorkflowHandoff(completion);
  };

  const completePreflightWorkflowHandoff = async (completion: PreflightWorkflowCompletion) => {
    setPreflightInitialWork(null);
    await resumeHomeWorkflowHandoff(completion);
  };

  const cancelHomeWorkflow = () => {
    homeWorkflowAbortRef.current?.abort();
  };

  const downloadHomeArtifact = (artifact: WorkflowArtifact) => {
    if (artifact.blob) {
      downloadBlob(artifact.blob, artifact.name);
      return;
    }
    if (artifact.objectUrl) {
      const link = document.createElement('a');
      link.href = artifact.objectUrl;
      link.download = artifact.name;
      link.click();
    }
  };

  const openHomeArtifact = (artifact: WorkflowArtifact) => {
    if (!artifact.blob) return;
    const file = new File([artifact.blob], artifact.name, {
      type: artifact.mimeType || artifact.blob.type,
      lastModified: artifact.createdAt,
    });
    const extension = artifact.name.split('.').pop()?.toLowerCase() || '';
    if (['png', 'jpg', 'jpeg', 'webp'].includes(extension)) {
      setImageInitialMode('resize');
      setImageInitialWork({
        requestId: crypto.randomUUID(),
        mode: 'resize',
        files: [file],
        settings: {},
      });
      setActiveTab('images');
      return;
    }
    setViewerInitialWork({ requestId: crypto.randomUUID(), file });
    setActiveTab('illustrator');
  };

  const downloadOutlineZip = async () => {
    if (outlineDownloads.length === 0) return;
    const zip = new JSZip();
    outlineDownloads.forEach(item => zip.file(item.fileName, item.blob));
    zip.file(
      'README.txt',
      '인쇄용 AI는 네이티브 AI가 아니라 Illustrator 대지 인식을 돕기 위한 PDF 기반 호환 파일입니다.\n파일별 Illustrator 해석 차이가 있을 수 있으니 최종 인쇄 전 (인쇄용).pdf와 함께 확인해주세요.\n'
    );
    const zipBlob = await zip.generateAsync({ type: 'blob' });
    downloadBlob(zipBlob, `${outlineResultName || '인쇄용_변환_결과'}.zip`);
  };

  const downloadSplitZip = async () => {
    if (splitDownloads.length === 0) return;
    const zip = new JSZip();
    const usedNames = new Map<string, number>();
    splitDownloads.forEach(item => {
      zip.file(uniqueFileName(splitDownloadFileName(item), usedNames), item.blob);
    });
    zip.file(
      'README.txt',
      `PDF 페이지 분리 결과입니다.\n원본 파일: ${splitFile?.name || 'unknown.pdf'}\n분리 페이지 수: ${splitDownloads.length}\n`
    );
    const zipBlob = await zip.generateAsync({ type: 'blob' });
    const baseName = safeOutputBaseName(splitOutputName || (splitFile ? baseNameOfFile(splitFile.name) : ''), '분리_문서');
    downloadBlob(zipBlob, `${baseName}_pages.zip`);
  };

  const splitRuleBaseName = safeOutputBaseName(splitOutputName || (splitFile ? baseNameOfFile(splitFile.name) : ''), '분리_문서');
  const splitRulePreview = `${formatSplitRuleName(
    splitNameRule,
    splitRuleBaseName,
    splitDownloads[0]?.pageNumber || 1,
    splitDownloads[0]?.totalPages || splitDownloads.length || 4
  )}.pdf`;
  const layoutMode = getLayoutMode(activeTab, {
    hasCompareResults: Boolean(compareResults?.length),
    compareExpanded,
  });

  return (
    <AppShell
      activeTab={activeTab}
      layoutMode={layoutMode}
      onTabChange={setActiveTab}
      onHomeRequest={resetHomeWorkspace}
    >

        {/* ── HOME DASHBOARD ── */}
        <div style={{ display: activeTab === 'home' ? 'flex' : 'none' }} className="h-full w-full bg-app text-primary">
          <aside
            className={cn(
              'relative z-20 flex h-full flex-shrink-0 flex-col border-r border-border bg-panel py-4 transition-[width,padding] duration-300 ease-out',
              homeSidebarCollapsed ? 'w-[72px] px-2' : 'w-[248px] px-3',
            )}
          >
            <div className="mb-4 flex h-10 items-center">
              <button
                onClick={resetHomeWorkspace}
                className={cn(
                  'flex h-10 min-w-0 flex-1 items-center rounded-xl py-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus',
                  homeSidebarCollapsed ? 'justify-center px-0' : 'px-2 text-left',
                )}
                aria-label="GANI FLOW 홈"
                title="GANI FLOW"
              >
                <GaniFlowLogo
                  compact
                  className={cn(homeSidebarCollapsed && 'justify-center [&>span]:hidden')}
                  markClassName={cn(homeSidebarCollapsed && 'size-6')}
                />
              </button>
              <button
                type="button"
                onClick={() => setHomeSidebarCollapsed(collapsed => !collapsed)}
                className={cn(
                  'ml-1 flex flex-none items-center justify-center rounded-control text-muted transition-colors hover:bg-subtle hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus',
                  homeSidebarCollapsed ? 'h-7 w-7' : 'h-9 w-9',
                )}
                aria-label={homeSidebarCollapsed ? '사이드바 펼치기' : '사이드바 접기'}
                title={homeSidebarCollapsed ? '사이드바 펼치기' : '사이드바 접기'}
              >
                {homeSidebarCollapsed
                  ? <PanelLeftOpen className="h-4 w-4" aria-hidden="true" />
                  : <PanelLeftClose className="h-4 w-4" aria-hidden="true" />}
              </button>
            </div>

            <button
              type="button"
              onClick={resetHomeWorkspace}
              className={cn(
                'mb-4 flex h-10 items-center justify-center rounded-xl bg-violet-600 text-sm font-bold text-white shadow-sm transition hover:bg-violet-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:ring-offset-2',
                homeSidebarCollapsed ? 'mx-auto w-10 px-0' : 'w-full gap-2 px-3',
              )}
              aria-label="새 대화"
              title="새 대화"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              {!homeSidebarCollapsed && <span>새 대화</span>}
            </button>

            <nav className="space-y-1" aria-label="직접 작업 메뉴">
              {!homeSidebarCollapsed && (
                <p className="px-2 pb-1 text-[10px] font-bold uppercase tracking-[0.16em] text-slate-400">직접 작업</p>
              )}
              {homeRailItems.map(item => {
                const Icon = item.icon;
                const active = item.tab === activeTab;
                return (
                  <button
                    key={item.label}
                    type="button"
                    onClick={() => item.tab && setActiveTab(item.tab)}
                    aria-label={`${item.label}${item.beta ? ' 베타' : ''}`}
                    className={cn(
                      'group flex h-9 w-full items-center rounded-lg text-xs font-bold transition-colors',
                      homeSidebarCollapsed ? 'justify-center px-0' : 'gap-2.5 px-2.5',
                      active ? 'bg-selected text-primary' : 'text-muted hover:bg-subtle hover:text-primary',
                      item.muted && !active && 'text-disabled-text'
                    )}
                    title={item.label}
                  >
                    <Icon className="h-4 w-4 flex-none" />
                    {!homeSidebarCollapsed && (
                      <span className="flex min-w-0 items-center gap-1 leading-none">
                        <span>{item.label}</span>
                        {item.beta && (
                          <span className="rounded bg-gif-subtle px-1 py-0.5 text-[7px] font-extrabold tracking-wide text-gif">
                            BETA
                          </span>
                        )}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>

            <div className="mt-5 min-h-0 flex-1 border-t border-slate-200/80 pt-4">
              {homeSidebarCollapsed ? (
                <button
                  type="button"
                  onClick={() => setHomeSidebarCollapsed(false)}
                  className="mx-auto flex h-9 w-9 items-center justify-center rounded-lg text-muted transition-colors hover:bg-subtle hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
                  aria-label="최근 대화 펼치기"
                  title="최근 대화"
                >
                  <History className="h-4 w-4" aria-hidden="true" />
                </button>
              ) : (
                <>
                  <div className="mb-2 flex items-center gap-2 px-2 text-[10px] font-bold uppercase tracking-[0.16em] text-slate-400">
                    <History className="h-3.5 w-3.5" aria-hidden="true" />
                    최근 대화
                  </div>
                  <div className="max-h-full space-y-1 overflow-y-auto pr-1">
                    {homeConversationHistory.length === 0 ? (
                      <p className="px-2 py-2 text-xs font-medium text-slate-400">아직 저장된 대화가 없습니다.</p>
                    ) : homeConversationHistory.map(item => (
                      <button
                        key={item.conversationId}
                        type="button"
                        onClick={() => selectHomeConversation(item.conversationId)}
                        className={cn(
                          'block w-full rounded-lg px-2.5 py-2 text-left transition-colors',
                          item.conversationId === homeConversation.conversationId
                            ? 'bg-violet-50 text-violet-800'
                            : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900',
                        )}
                        title={item.title}
                      >
                        <span className="block truncate text-xs font-semibold">{item.title}</span>
                        <span className="mt-0.5 block text-[10px] font-medium text-slate-400">
                          {new Date(item.savedAt).toLocaleString('ko-KR', {
                            month: 'numeric',
                            day: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>

            <div className={cn(
              'mt-3 flex border-t border-slate-200/80 pt-3',
              homeSidebarCollapsed ? 'justify-center' : 'items-center',
            )}>
              <button className="flex h-9 w-9 items-center justify-center rounded-control text-muted transition-colors hover:bg-subtle hover:text-primary" title="설정" aria-label="설정">
                <Settings className="h-4 w-4" />
              </button>
            </div>
          </aside>

          <section
            className="relative flex min-w-0 flex-1 flex-col overflow-hidden"
            onDragEnter={handleHomeFileDragEnter}
            onDragOver={handleHomeFileDragOver}
            onDragLeave={handleHomeFileDragLeave}
            onDrop={handleHomeFileDrop}
          >
            <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_1px_1px,rgba(15,23,42,0.025)_1px,transparent_0)] [background-size:22px_22px]" />
            <AnimatePresence>
              {homeFileDragActive && (
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.14 }}
                  className="pointer-events-none absolute inset-3 z-40 grid place-items-center rounded-[24px] border-2 border-dashed border-violet-400 bg-violet-50/35"
                  aria-hidden="true"
                >
                  <span className="inline-flex items-center gap-2 rounded-full border border-violet-200 bg-white/95 px-4 py-2 text-xs font-bold text-violet-700 shadow-lg shadow-violet-200/40">
                    <Paperclip className="h-4 w-4" aria-hidden="true" />
                    파일을 놓으면 채팅에 첨부됩니다
                  </span>
                </motion.div>
              )}
            </AnimatePresence>

            <motion.div
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
              className={cn(
                'relative flex min-h-0 flex-1 flex-col transition-[padding] duration-300 ease-out',
                homeConversation.messages.length === 0
                  ? homeToolsExpanded ? 'pb-[126px]' : 'pb-[78px]'
                  : 'pb-0',
              )}
            >
              <AssistantConversation
                conversation={homeConversation}
                command={homeCommand}
                files={homeFiles}
                planning={homePlanLoading}
                onCommandChange={setHomeCommand}
                onFilesChange={setHomeFiles}
                onSubmit={() => { void buildHomePlan(); }}
                retryablePlanningErrorId={homePlanRetryErrorId}
                onRetryPlanning={() => { void retryHomePlan(); }}
                onStart={workflowId => { void runHomeWorkflow(workflowId); }}
                onCancel={cancelHomeWorkflow}
                onRetry={workflowId => { void retryHomeWorkflow(workflowId); }}
                onOpenCapability={openHomeCapability}
                onOpenHandoff={openHomeHandoff}
                onOpenPreflightResult={openHomePreflightResult}
                onDownload={downloadHomeArtifact}
                onOpenArtifact={openHomeArtifact}
              />

            </motion.div>

            {homeConversation.messages.length === 0 && (
              <motion.div
                initial={false}
                animate={{ height: homeToolsExpanded ? 126 : 78 }}
                transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
                className={cn(
                  'absolute bottom-0 left-1/2 z-10 w-[calc(100%-2rem)] -translate-x-1/2 rounded-t-[22px] border border-b-0 border-slate-200/80 bg-white/95 shadow-[0_-10px_32px_rgba(15,23,42,0.07)] backdrop-blur-sm transition-[max-width] duration-300 ease-out',
                  homeToolsExpanded ? 'max-w-[1180px]' : 'max-w-[820px]',
                )}
                aria-label="기능 바로가기"
              >
                <button
                  type="button"
                  onClick={() => setHomeToolsExpanded(expanded => !expanded)}
                  aria-expanded={homeToolsExpanded}
                  aria-controls="home-tool-dock"
                  aria-label={homeToolsExpanded ? '메뉴 접기' : '전체 메뉴 펼치기'}
                  title={homeToolsExpanded ? '메뉴 접기' : '전체 메뉴 펼치기'}
                  className="absolute left-1/2 top-1.5 z-20 flex h-6 w-10 -translate-x-1/2 items-center justify-center rounded-lg text-slate-400 transition hover:bg-slate-50 hover:text-violet-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
                >
                  <Minus className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
                </button>

                <div
                  id="home-tool-dock"
                  className={cn(
                    'h-full overflow-x-auto pt-6 transition-[padding] duration-300',
                    homeToolsExpanded ? 'px-6 lg:px-8' : 'px-3',
                  )}
                >
                  <div
                    className={cn(
                      'mx-auto flex h-full items-stretch justify-center',
                      homeToolsExpanded ? 'w-full' : 'w-max min-w-full',
                    )}
                  >
                  {workspaceGroups.map(group => (
                    <div
                      key={group.label}
                      style={homeToolsExpanded
                        ? { flexBasis: 0, flexGrow: uniqueWorkspaceItems(group.items).length }
                        : undefined}
                      className={cn(
                        'relative flex items-center first:pl-0 last:pr-0',
                        homeToolsExpanded
                          ? 'min-w-0 px-2 after:absolute after:bottom-4 after:right-0 after:top-4 after:w-px after:bg-slate-200 last:after:hidden'
                          : 'flex-shrink-0 px-1 sm:px-1.5',
                      )}
                      aria-label={group.label}
                    >
                      {uniqueWorkspaceItems(group.items).map(item => {
                        const Icon = item.icon;
                        const itemKey = workspaceItemKey(item);
                        return (
                          <button
                            key={itemKey}
                            type="button"
                            onClick={() => openWorkspaceItem(item)}
                            aria-label={`${item.title}${item.beta ? ' 베타' : ''} 작업 열기`}
                            className={cn(
                              'group relative flex h-full flex-col items-center justify-center rounded-xl text-center transition-[width,background-color] duration-300 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500',
                              homeToolsExpanded ? 'min-w-0 flex-1 px-2' : 'w-[66px] flex-none px-1.5',
                            )}
                          >
                            <Icon className={cn('h-5 w-5 transition-transform group-hover:-translate-y-0.5 group-hover:scale-110', item.color)} />
                            <span className={cn(
                              'flex items-center justify-center gap-1 overflow-hidden whitespace-nowrap text-xs font-bold text-slate-800 transition-[max-height,margin,opacity,transform] duration-300',
                              homeToolsExpanded
                                ? 'mt-2 max-h-5 translate-y-0 opacity-100'
                                : 'mt-0 max-h-0 -translate-y-1 opacity-0',
                            )}>
                              {item.title}
                              {item.beta && (
                                <span className="rounded bg-gif-subtle px-1 py-0.5 text-[7px] font-extrabold tracking-wide text-gif">BETA</span>
                              )}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  ))}
                  </div>
                </div>
              </motion.div>
            )}
          </section>
        </div>

        <div style={{ display: 'none' }} className="w-full animate-fadeIn">
          <section className="relative mx-auto max-w-6xl overflow-hidden rounded-[2rem] border border-white/70 bg-white/70 p-6 shadow-sm sm:p-9">
            <div className="pointer-events-none absolute inset-0 opacity-70 [background-image:linear-gradient(rgba(15,23,42,.045)_1px,transparent_1px),linear-gradient(90deg,rgba(15,23,42,.045)_1px,transparent_1px)] [background-size:28px_28px]" />
            <div className="pointer-events-none absolute -right-20 -top-24 h-72 w-72 rounded-full bg-amber-200/50 blur-3xl" />
            <div className="pointer-events-none absolute -bottom-24 -left-24 h-72 w-72 rounded-full bg-sky-200/50 blur-3xl" />

            <div className="relative flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
              <div>
                <p className="text-xs font-black uppercase tracking-[0.28em] text-gray-400">Print Studio Desk</p>
                <h1 className="mt-3 text-3xl font-black tracking-tight text-gray-950 sm:text-5xl">필요한 인쇄 도구를 바로 시작하세요</h1>
                <p className="mt-4 max-w-2xl text-sm font-medium leading-6 text-gray-500">
                  병합, 인쇄용 변환, 수정 검수, 파일 확인을 한 화면에서 고르고 작업 흐름을 이어갑니다.
                </p>
              </div>
              <div className="rounded-2xl border border-gray-200/80 bg-white/80 px-4 py-3 text-xs font-bold text-gray-500 shadow-sm">
                최근 작업 기록은 다음 버전에서 추가하고, 이번 화면은 빠른 진입에 집중했습니다.
              </div>
            </div>

            <div className="relative mt-8 grid gap-4 md:grid-cols-2">
              {featureCards.map((card, index) => {
                const Icon = card.icon;
                return (
                  <motion.button
                    key={card.tab}
                    type="button"
                    initial={{ opacity: 0, y: 16 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: index * 0.04 }}
                    onClick={() => setActiveTab(card.tab)}
                    className="group relative overflow-hidden rounded-3xl border border-gray-200/80 bg-white/90 p-5 text-left shadow-sm transition hover:-translate-y-0.5 hover:border-gray-300 hover:shadow-xl"
                  >
                    <div className={cn('absolute inset-x-0 top-0 h-1.5 bg-gradient-to-r', card.accent)} />
                    <div className="flex items-start justify-between gap-4">
                      <div className={cn('rounded-2xl bg-gradient-to-br p-3 text-white shadow-sm', card.accent)}>
                        <Icon className="h-5 w-5" />
                      </div>
                      <span className="rounded-full bg-gray-100 px-3 py-1 text-[11px] font-black uppercase tracking-wide text-gray-500">{card.eyebrow}</span>
                    </div>
                    <h2 className="mt-5 text-xl font-black tracking-tight text-gray-950">{card.title}</h2>
                    <p className="mt-2 min-h-12 text-sm font-medium leading-6 text-gray-500">{card.description}</p>
                    <div className="mt-5 grid gap-2 rounded-2xl border border-gray-100 bg-gray-50/70 p-3 text-xs font-bold text-gray-500">
                      <div className="flex justify-between gap-3">
                        <span className="text-gray-400">지원 포맷</span>
                        <span className="text-gray-800">{card.formats}</span>
                      </div>
                      <div className="flex justify-between gap-3">
                        <span className="text-gray-400">사용 목적</span>
                        <span className="text-right text-gray-800">{card.purpose}</span>
                      </div>
                    </div>
                    <div className="mt-5 flex items-center justify-between">
                      <span className="text-sm font-black text-gray-900">{card.cta}</span>
                      <span className="rounded-full bg-gray-900 p-2 text-white transition group-hover:translate-x-1">
                        <ArrowRight className="h-4 w-4" />
                      </span>
                    </div>
                  </motion.button>
                );
              })}
            </div>
          </section>
        </div>

        {/* ════ TAB 1: MERGE ════ */}
        <div style={{ display: activeTab === 'merge' ? 'flex' : 'none' }} className="flex w-full flex-col gap-6">
          {mergeFiles.length === 0 ? (
            <FileWorkflowGate
              title="PDF 병합"
              description="PDF와 PDF 호환 AI 파일을 순서대로 하나의 PDF로 합칩니다."
              featureIcon={<Files className="size-5" />}
              featureIconClassName="text-sky-500"
              uploadTitle="병합할 파일을 드래그하거나 클릭하여 선택"
              uploadDescription=".pdf · .ai · .png · .jpg · .webp · .gif · .bmp · .svg"
              accept=".pdf,.ai,.png,.jpg,.jpeg,.webp,.gif,.bmp,.svg,image/*"
              multiple
              onFiles={addMergeFiles}
            />
          ) : (
            <PageHeader
              title="PDF 병합"
              description="PDF와 PDF 호환 AI 파일을 순서대로 하나의 PDF로 합칩니다."
              icon={<Files className="size-5" />}
              iconClassName="text-sky-500"
              actions={(
                <>
                  <input
                    ref={mergeInputRef}
                    type="file"
                    multiple
                    accept=".pdf,.ai,.png,.jpg,.jpeg,.webp,.gif,.bmp,.svg,image/*"
                    className="sr-only"
                    onChange={e => {
                      addMergeFiles(e.target.files);
                      e.currentTarget.value = '';
                    }}
                  />
                  <Button variant="outline" size="sm" onClick={() => mergeInputRef.current?.click()} startIcon={<FilePlus2 className="size-4" />}>
                    파일 추가
                  </Button>
                  <NewWorkButton onConfirm={resetMergeWork} />
                </>
              )}
            />
          )}

          {/* Error */}
          <AnimatePresence>
            {mergeError && (
              <motion.div initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
                <Alert
                  variant="danger"
                  icon={<AlertCircle className="size-4" />}
                  onDismiss={() => setMergeError(null)}
                  dismissLabel="병합 오류 닫기"
                >
                  {mergeError}
                </Alert>
              </motion.div>
            )}
          </AnimatePresence>

          {/* File list */}
          {mergeFiles.length > 0 && (
            <Panel>
              <PanelHeader className="flex items-center justify-between bg-subtle py-3">
                <div className="flex min-w-0 items-center gap-3">
                  <span className="shrink-0 text-[12px] font-semibold text-secondary">{mergeFiles.length}개 파일</span>
                  {mergeSelectedIds.size > 0 && (
                    <span className="shrink-0 rounded-control bg-selected px-2 py-1 text-[11px] font-bold text-primary">
                      {mergeSelectedIds.size}개 선택
                    </span>
                  )}
                  <span className="truncate text-[11px] font-medium text-muted">순번을 더블클릭하면 원하는 위치로 이동합니다.</span>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      if (mergeSelectedIds.size === mergeFiles.length) {
                        setMergeSelectedIds(new Set());
                        setMergeSelectionAnchorId(null);
                      } else {
                        setMergeSelectedIds(new Set(mergeFiles.map(item => item.id)));
                        setMergeSelectionAnchorId(mergeFiles[0]?.id || null);
                      }
                    }}
                  >
                    {mergeSelectedIds.size === mergeFiles.length ? '선택 해제' : '전체 선택'}
                  </Button>
                  <Button variant="ghost" size="sm" onClick={resetMergeWork} className="text-muted hover:text-danger">
                    전체 제거
                  </Button>
                </div>
              </PanelHeader>
              <PanelContent className="p-0">
              <ul className="divide-y divide-border">
                {mergeFiles.map((f, idx) => {
                  const ext = extensionOfName(f.name);
                  const isAi = ext === 'ai';
                  const isPdf = ext === 'pdf';
                  const isSelected = mergeSelectedIds.has(f.id);
                  const isDragging = mergeDraggingIds.includes(f.id);
                  const isDropTarget = mergeDropTarget?.id === f.id && !isDragging;
                  const movingCount = isSelected ? mergeSelectedIds.size : 1;
                  const movingStart = isSelected && movingCount > 1
                    ? mergeFiles.findIndex(item => mergeSelectedIds.has(item.id)) + 1
                    : idx + 1;
                  const movingMaxStart = mergeFiles.length - movingCount + 1;
                  return (
                    <motion.li
                      key={f.id}
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      draggable
                      onClick={event => {
                        const target = event.target as HTMLElement;
                        if (target.closest('button, input, a')) return;
                        if (event.ctrlKey || event.metaKey || event.shiftKey) {
                          toggleMergeFileSelection(f.id, event.shiftKey);
                        }
                      }}
                      onDragStart={event => {
                        const movingIds = isSelected
                          ? mergeFiles.filter(item => mergeSelectedIds.has(item.id)).map(item => item.id)
                          : [f.id];
                        setMergeDraggingIds(movingIds);
                        if (!isSelected) {
                          setMergeSelectedIds(new Set([f.id]));
                          setMergeSelectionAnchorId(f.id);
                        }
                        event.dataTransfer.effectAllowed = 'move';
                        event.dataTransfer.setData('text/plain', f.id);
                      }}
                      onDragOver={event => {
                        event.preventDefault();
                        if (event.dataTransfer.files.length > 0 || Array.from(event.dataTransfer.types).includes('Files')) {
                          event.dataTransfer.dropEffect = 'copy';
                          setMergeDropTarget(null);
                          return;
                        }
                        event.dataTransfer.dropEffect = 'move';
                        if (mergeDraggingIds.length > 0 && !mergeDraggingIds.includes(f.id)) {
                          setMergeDropTarget({ id: f.id, position: getDropInsertPosition(event) });
                        }
                      }}
                      onDragLeave={event => {
                        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                          setMergeDropTarget(current => current?.id === f.id ? null : current);
                        }
                      }}
                      onDrop={event => {
                        event.preventDefault();
                        if (event.dataTransfer.files.length > 0) {
                          addMergeFiles(event.dataTransfer.files);
                          setMergeDraggingIds([]);
                          setMergeDropTarget(null);
                          return;
                        }
                        const position = mergeDropTarget?.id === f.id ? mergeDropTarget.position : getDropInsertPosition(event);
                        const fallbackId = event.dataTransfer.getData('text/plain');
                        reorderMergeFiles(mergeDraggingIds.length > 0 ? mergeDraggingIds : [fallbackId], f.id, position);
                        setMergeDraggingIds([]);
                        setMergeDropTarget(null);
                      }}
                      onDragEnd={() => {
                        setMergeDraggingIds([]);
                        setMergeDropTarget(null);
                      }}
                      className={cn(
                        'relative flex items-center px-4 py-3 gap-3 group transition-all duration-150 ease-out',
                        isDragging ? 'scale-[0.985] bg-selected opacity-60' : 'hover:bg-subtle',
                        isSelected && !isDragging ? 'bg-compare-subtle/60 ring-1 ring-inset ring-focus/15' : '',
                        isDropTarget ? 'bg-subtle shadow-inner' : ''
                      )}
                    >
                      {isDropTarget && (
                        <span
                          className={cn(
                            'pointer-events-none absolute left-3 right-3 z-20 h-1 rounded-full bg-action shadow-[0_0_0_3px_rgba(15,23,42,0.10)]',
                            mergeDropTarget?.position === 'before' ? 'top-0 -translate-y-1/2' : 'bottom-0 translate-y-1/2'
                          )}
                        />
                      )}
                      <input
                        type="checkbox"
                        checked={isSelected}
                        draggable={false}
                        aria-label={`${f.name} 선택`}
                        className="size-4 shrink-0 accent-slate-950"
                        onChange={() => {}}
                        onClick={event => {
                          event.stopPropagation();
                          toggleMergeFileSelection(f.id, event.shiftKey);
                        }}
                        onDragStart={event => event.preventDefault()}
                      />
                      <EditableOrderNumber
                        value={idx + 1}
                        max={mergeFiles.length - movingCount + 1}
                        itemLabel={movingCount > 1 ? `선택된 ${movingCount}개 파일` : f.name}
                        onChange={position => moveMergeFilesToPosition(f.id, position)}
                      />
                      <span className={cn(
                        'text-[10px] font-bold px-1.5 py-0.5 rounded flex-shrink-0',
                        isAi ? 'bg-orange-50 text-orange-500' : isPdf ? 'bg-blue-50 text-blue-500' : 'bg-emerald-50 text-emerald-600'
                      )}>{isAi ? 'AI' : isPdf ? 'PDF' : ext.toUpperCase()}</span>
                      <span className="flex-1 truncate text-sm text-primary">{f.name}</span>
                      <span className="flex-shrink-0 font-mono text-xs text-muted">{formatSize(f.size)}</span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => moveMergeFilesToPosition(f.id, movingStart - 1)}
                          disabled={movingStart <= 1}
                          className={cn(
                            'rounded-md border border-border p-1.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus',
                            movingStart <= 1
                              ? 'cursor-not-allowed text-disabled-text opacity-50'
                              : 'text-muted hover:bg-panel hover:text-primary'
                          )}
                          aria-label={`${f.name} 위로 이동`}
                          title="위로 이동"
                        >
                          <ArrowUp className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => moveMergeFilesToPosition(f.id, movingStart + 1)}
                          disabled={movingStart >= movingMaxStart}
                          className={cn(
                            'rounded-md border border-border p-1.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus',
                            movingStart >= movingMaxStart
                              ? 'cursor-not-allowed text-disabled-text opacity-50'
                              : 'text-muted hover:bg-panel hover:text-primary'
                          )}
                          aria-label={`${f.name} 아래로 이동`}
                          title="아래로 이동"
                        >
                          <ArrowDown className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <button onClick={() => removeMergeFile(f.id)}
                        aria-label={`${f.name} 제거`}
                        className="rounded-md p-1.5 text-muted opacity-0 transition-all hover:bg-danger-subtle hover:text-danger focus-visible:opacity-100 group-hover:opacity-100">
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </motion.li>
                  );
                })}
              </ul>
              </PanelContent>
            </Panel>
          )}

          {/* Output name + merge button */}
          {mergeFiles.length > 0 && <Panel>
            <PanelContent className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
              <div className="relative min-w-0">
                <Field id="merge-output-name" label="출력 파일 이름">
                  <input
                    type="text"
                    value={mergeOutputName}
                    onChange={e => setMergeOutputName(e.target.value)}
                    placeholder="출력 파일 이름"
                    className={cn(fieldControlClassName, 'pr-12')}
                  />
                </Field>
                <span className="pointer-events-none absolute right-3 bottom-2.5 font-mono text-xs text-muted">.pdf</span>
              </div>
              <Button
              onClick={runMerge}
              disabled={isMerging || mergeFiles.length < 2}
                loading={isMerging}
                loadingLabel="병합 중…"
                startIcon={<Download className="size-4" />}
              >
                병합
              </Button>
            </PanelContent>
          </Panel>}
        </div>

        {/* ════ TAB 2: SPLIT ════ */}
        <div style={{ display: activeTab === 'split' ? 'flex' : 'none' }} className="flex w-full flex-col gap-6">
          {!splitFile ? (
            <FileWorkflowGate
              title="PDF 분리"
              description="여러 페이지 PDF를 페이지별 단일 PDF로 나눕니다."
              featureIcon={<FileOutput className="size-5" />}
              featureIconClassName="text-blue-500"
              uploadTitle="분리할 PDF 파일을 드래그하거나 클릭하여 선택"
              uploadDescription=".pdf"
              accept=".pdf,application/pdf"
              onFiles={files => {
                const [file] = files;
                if (file) setSplitTarget(file);
              }}
            />
          ) : (
            <PageHeader
              title="PDF 분리"
              description="여러 페이지 PDF를 페이지별 단일 PDF로 나눕니다."
              icon={<FileOutput className="size-5" />}
              iconClassName="text-blue-500"
              actions={<NewWorkButton onConfirm={resetSplitWork} />}
            />
          )}

          {splitFile && (
            <motion.div initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }}>
              <Panel>
                <PanelContent className="flex items-center gap-3">
              <div className="text-[10px] font-bold px-1.5 py-0.5 rounded flex-shrink-0 bg-blue-50 text-blue-500">
                PDF
              </div>
              <div className="flex-1 min-w-0">
                <p className="truncate text-sm font-semibold text-primary">{splitFile.name}</p>
                <p className="font-mono text-xs text-muted">{formatSize(splitFile.size)}</p>
              </div>
              <button
                onClick={resetSplitWork}
                className="grid size-8 place-items-center rounded-control text-muted transition-colors hover:bg-danger-subtle hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
                aria-label="파일 제거"
                title="파일 제거"
              >
                <X className="w-4 h-4" />
              </button>
                </PanelContent>
              </Panel>
            </motion.div>
          )}

          <AnimatePresence>
            {splitError && (
              <motion.div initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
                <Alert
                  variant="danger"
                  icon={<AlertCircle className="size-4" />}
                  onDismiss={() => setSplitError(null)}
                  dismissLabel="분리 오류 닫기"
                >
                  {splitError}
                </Alert>
              </motion.div>
            )}
          </AnimatePresence>

          {splitFile && (
            <Panel>
              <PanelContent className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
                <div className="relative min-w-0">
                  <Field id="split-output-name" label="분리 파일 기본 이름">
                    <input
                      type="text"
                      value={splitOutputName}
                      onChange={e => setSplitOutputName(e.target.value)}
                      placeholder="분리 파일 기본 이름"
                      className={cn(fieldControlClassName, 'pr-32')}
                    />
                  </Field>
                  <span className="pointer-events-none absolute right-3 bottom-2.5 font-mono text-xs text-muted">_page_01.pdf</span>
                </div>
                <Button
                onClick={runSplit}
                disabled={isSplitting}
                  loading={isSplitting}
                  loadingLabel="분리 중…"
                  startIcon={<FileOutput className="size-4" />}
                >
                  분리 실행
                </Button>
              </PanelContent>
            </Panel>
          )}

          <AnimatePresence>
            {splitSuccess && (
              <motion.div initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0 }}>
                <Panel>
                <PanelHeader className="flex flex-wrap items-center gap-3 bg-subtle">
                  <CheckCircle2 className="size-4 flex-shrink-0 text-success" />
                  <div className="min-w-0 flex-1">
                    <span className="text-sm font-extrabold text-primary">분리 완료</span>
                    <p className="mt-1 text-xs text-secondary">{splitSuccess}</p>
                  </div>
                  <Button
                    size="sm"
                    onClick={() => void downloadSplitZip()}
                    startIcon={<Download className="size-3.5" />}
                  >
                    전체 ZIP 다운로드
                  </Button>
                </PanelHeader>
                <PanelContent className="border-b border-border">
                  <div className="flex flex-wrap items-end gap-3">
                    <div className="min-w-[260px] flex-1">
                      <label htmlFor="split-name-rule" className="text-[13px] font-bold text-primary">파일명 일괄 규칙</label>
                      <div className="mt-1.5 flex h-control-md items-center rounded-control border border-border-strong bg-panel px-3 transition focus-within:border-focus focus-within:ring-2 focus-within:ring-focus/20">
                        <input
                          id="split-name-rule"
                          value={splitNameRule}
                          onChange={e => setSplitNameRule(e.target.value)}
                          onKeyDown={e => {
                            if (e.key === 'Enter') applySplitNameRule();
                          }}
                          className="min-w-0 flex-1 bg-transparent text-xs font-semibold text-primary outline-none"
                          placeholder={DEFAULT_SPLIT_NAME_RULE}
                        />
                        <span className="ml-2 flex-shrink-0 text-xs font-semibold text-muted">.pdf</span>
                      </div>
                    </div>
                    <Button
                      variant="outline"
                      size="md"
                      onClick={applySplitNameRule}
                    >
                      전체 적용
                    </Button>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-semibold text-muted">
                    <span>예: <span className="font-mono text-secondary">{splitRulePreview}</span></span>
                    <span className="font-mono">{'{name}'}</span>
                    <span className="font-mono">{'{page}'}</span>
                    <span className="font-mono">{'{page0}'}</span>
                    <span className="font-mono">{'{total}'}</span>
                  </div>
                </PanelContent>
                <div className="max-h-[320px] space-y-3 overflow-y-auto p-panel">
                  {splitDownloads.map(item => (
                    <div key={item.id} className="flex flex-wrap items-center gap-3 rounded-control border border-border bg-panel px-3 py-3">
                      <ChevronRight className="size-3.5 flex-shrink-0 text-muted" />
                      <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 items-center rounded-control border border-transparent bg-subtle px-2 py-1.5 transition focus-within:border-focus focus-within:bg-panel focus-within:ring-2 focus-within:ring-focus/20">
                          <input
                            aria-label={`${item.label} 파일명`}
                            value={item.editableName ?? baseNameOfFile(item.fileName)}
                            onChange={e => updateSplitDownloadName(item.id, e.target.value)}
                            onBlur={() => updateSplitDownloadName(item.id, splitEditablePdfName(item))}
                            onKeyDown={e => {
                              if (e.key === 'Enter') e.currentTarget.blur();
                              if (e.key === 'Escape') {
                                updateSplitDownloadName(item.id, baseNameOfFile(item.fileName));
                                e.currentTarget.blur();
                              }
                            }}
                            className="min-w-0 flex-1 bg-transparent text-xs font-semibold text-primary outline-none"
                          />
                          <span className="ml-1 flex-shrink-0 text-xs font-semibold text-muted">.pdf</span>
                        </div>
                        <p className="mt-1 text-[11px] text-muted">{item.note}</p>
                      </div>
                      <span className="rounded bg-blue-50 px-2 py-1 text-[10px] font-semibold text-blue-500">{item.label}</span>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => downloadSplitItem(item)}
                      >
                        다운로드
                      </Button>
                    </div>
                  ))}
                </div>
                <PanelFooter className="flex justify-end py-3">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => { setSplitSuccess(null); setSplitDownloads([]); }}
                  >
                    닫기
                  </Button>
                </PanelFooter>
                </Panel>
              </motion.div>
            )}
          </AnimatePresence>

          {!splitSuccess && (
            <div className="rounded-control border border-border bg-subtle px-4 py-3 text-[12px] leading-5 text-secondary">
              <strong className="font-bold text-primary">생성되는 파일</strong>
              <div className="mt-1.5 space-y-0.5 font-mono">
                <div>[이름]_page_01.pdf · [이름]_page_02.pdf · ...</div>
                <div>전체 결과는 ZIP 파일로 한 번에 내려받을 수 있습니다.</div>
              </div>
            </div>
          )}
        </div>

        {/* ════ TAB 3: OUTLINE ════ */}
        <div style={{ display: activeTab === 'outline' ? 'flex' : 'none' }} className="flex w-full flex-col gap-6">
          {!outlineFile && !outlineSuccess ? (
            <FileWorkflowGate
              title="인쇄용 변환"
              description="원본과 인쇄용 PDF·AI 호환 파일을 3종으로 패키징합니다."
              featureIcon={<Printer className="size-5" />}
              featureIconClassName="text-amber-500"
              uploadTitle="AI 또는 PDF 파일을 드래그하거나 클릭하여 선택"
              uploadDescription=".ai · .pdf"
              accept=".pdf,.ai"
              onFiles={files => {
                const [file] = files;
                if (file) setOutlineTarget(file);
              }}
            />
          ) : (
            <PageHeader
              title="인쇄용 변환"
              description="원본과 인쇄용 PDF·AI 호환 파일을 3종으로 패키징합니다."
              icon={<Printer className="size-5" />}
              iconClassName="text-amber-500"
              actions={<NewWorkButton onConfirm={resetOutlineWork} />}
            />
          )}

          {/* Selected file card */}
          {outlineFile && !outlineSuccess && (
            <motion.div initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }}>
              <Panel>
                <PanelContent className="flex items-center gap-3">
              <div className={cn(
                'text-[10px] font-bold px-1.5 py-0.5 rounded flex-shrink-0',
                outlineFile.name.toLowerCase().endsWith('.ai') ? 'bg-orange-50 text-orange-500' : 'bg-blue-50 text-blue-500'
              )}>
                {outlineFile.name.split('.').pop()?.toUpperCase()}
              </div>
              <div className="flex-1 min-w-0">
                <p className="truncate text-sm font-semibold text-primary">{outlineFile.name}</p>
                <p className="font-mono text-xs text-muted">{formatSize(outlineFile.size)}</p>
              </div>
              <button onClick={() => { setOutlineFile(null); setOutlineName(''); }}
                aria-label="파일 제거"
                className="grid size-8 place-items-center rounded-control text-muted transition-colors hover:bg-danger-subtle hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus">
                <X className="w-4 h-4" />
              </button>
                </PanelContent>
              </Panel>
            </motion.div>
          )}

          {/* Error */}
          <AnimatePresence>
            {outlineError && (
              <motion.div initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
                <Alert
                  variant="danger"
                  icon={<AlertCircle className="size-4" />}
                  onDismiss={() => setOutlineError(null)}
                  dismissLabel="변환 오류 닫기"
                >
                  {outlineError}
                </Alert>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Success card */}
          <AnimatePresence>
            {outlineSuccess && (
              <motion.div initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0 }}>
                <Panel>
                <PanelHeader className="flex flex-wrap items-center gap-3 bg-subtle">
                  <CheckCircle2 className="size-4 flex-shrink-0 text-success" />
                  <div className="min-w-0 flex-1">
                    <span className="text-sm font-extrabold text-primary">변환 완료</span>
                    <p className="mt-1 text-xs text-secondary">{outlineSuccess}</p>
                  </div>
                  {outlineDownloads.length > 0 && (
                    <Button
                      size="sm"
                      onClick={() => void downloadOutlineZip()}
                      startIcon={<Download className="size-3.5" />}
                    >
                      전체 ZIP 다운로드
                    </Button>
                  )}
                </PanelHeader>
                <PanelContent className="space-y-3">
                  {outlineDownloads.length > 0 ? outlineDownloads.map(item => (
                    <div key={item.id} className="flex flex-wrap items-center gap-3 rounded-control border border-border bg-panel px-3 py-3">
                      <ChevronRight className="size-3.5 flex-shrink-0 text-muted" />
                      <div className="min-w-0 flex-1">
                        <p className={cn('truncate text-xs font-semibold', item.emphasis ? 'text-primary' : 'text-secondary')}>
                          {item.fileName}
                        </p>
                        <p className="mt-1 text-[11px] text-muted">{item.note}</p>
                      </div>
                      {item.emphasis && (
                        <span className="rounded bg-orange-50 px-2 py-1 text-[10px] font-semibold text-orange-500">아웃라인</span>
                      )}
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => downloadOutlineItem(item)}
                      >
                        다운로드
                      </Button>
                    </div>
                  )) : (
                    <div className="flex items-center gap-2 text-xs text-muted">
                      <FolderOpen className="w-3.5 h-3.5" />
                      <span className="font-mono truncate">{outlineSuccess}</span>
                    </div>
                  )}
                  <div className="rounded-control border border-warning/20 bg-warning-subtle px-3 py-2 text-xs leading-relaxed text-warning">
                    인쇄용 AI는 Illustrator에서 대지 인식이 잘 되도록 페이지 박스를 유지한 PDF 기반 호환 파일입니다. 파일별 Illustrator 해석 차이가 있을 수 있으니 인쇄용 PDF와 함께 확인해주세요.
                  </div>
                </PanelContent>
                <PanelFooter className="flex justify-end py-3">
                  <Button variant="ghost" size="sm" onClick={() => { setOutlineSuccess(null); setOutlineDownloads([]); }}>
                    닫기
                  </Button>
                </PanelFooter>
                </Panel>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Filename + run button */}
          {outlineFile && !outlineSuccess && (
            <Panel>
              <PanelContent className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
                <Field id="outline-output-name" label="출력 파일 이름">
                  <input
                    type="text"
                    value={outlineName}
                    onChange={e => setOutlineName(e.target.value)}
                    placeholder="출력 파일 이름"
                    className={fieldControlClassName}
                  />
                </Field>
                <Button
                onClick={runOutlining}
                disabled={isOutlining}
                  loading={isOutlining}
                  loadingLabel="변환 중…"
                  startIcon={<Download className="size-4" />}
                >
                  3종 추출
                </Button>
              </PanelContent>
            </Panel>
          )}

          {/* Info box */}
          {!outlineSuccess && (
            <div className="rounded-control border border-border bg-subtle px-4 py-3 text-[12px] leading-5 text-secondary">
              <strong className="font-bold text-primary">생성되는 파일</strong>
              <div className="mt-1.5 space-y-0.5 font-mono">
                <div>(원본)[이름].pdf 또는 (원본)[이름].ai</div>
                <div>(인쇄용)[이름].pdf &nbsp;·&nbsp; (인쇄용)[이름].ai</div>
              </div>
            </div>
          )}
        </div>

        {/* ════ TAB 3: COMPARE ════ */}
        {/* TAB 4: ILLUSTRATOR VIEWER */}
        <div
          style={{ display: activeTab === 'preflight' ? 'flex' : 'none' }}
          className="w-full flex-1 min-h-0 min-w-0"
        >
          <PreflightTab
            initialWork={preflightInitialWork}
            onWorkflowComplete={completion => { void completePreflightWorkflowHandoff(completion); }}
          />
        </div>

        <div
          style={{ display: activeTab === 'illustrator' ? 'flex' : 'none' }}
          className="w-full flex-1 min-h-0 min-w-0"
        >
          <IllustratorViewerTab
            initialWork={viewerInitialWork}
            onWorkflowComplete={completion => { void completeViewerWorkflowHandoff(completion); }}
          />
        </div>

        <div
          style={{ display: activeTab === 'images' ? 'flex' : 'none' }}
          className="w-full flex-1 min-h-0 min-w-0"
        >
          <ImageToolkitTab
            initialMode={imageInitialMode}
            initialWork={imageInitialWork}
            onWorkflowComplete={completion => { void completeImageWorkflowHandoff(completion); }}
          />
        </div>

        <div
          style={{ display: activeTab === 'gif' ? 'flex' : 'none' }}
          className="w-full flex-1 min-h-0 min-w-0"
        >
          <GifStudioTab
            initialWork={gifInitialWork}
            onWorkflowComplete={completion => { void completeGifWorkflowHandoff(completion); }}
          />
        </div>

        <div 
          style={{ display: activeTab === 'compare' ? 'flex' : 'none' }} 
          className="w-full flex-1 min-h-0 min-w-0"
        >
          <CompareTab results={compareResults} setRes={setCompareResults} onExpandChange={setCompareExpanded} />
        </div>
    </AppShell>
  );
}
