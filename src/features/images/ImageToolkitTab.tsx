import { useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type MouseEvent } from 'react';
import JSZip from 'jszip';
import type { LucideIcon } from 'lucide-react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Braces,
  CheckCircle2,
  Download,
  Eye,
  FilePlus2,
  ImageDown,
  Layers3,
  Loader2,
  RotateCcw,
  Ruler,
  Scissors,
  Trash2,
  Upload,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import { moveSelectedItemsAroundTarget, moveSelectedItemsToPosition } from '../../lib/listOrder';
import { StudioGrid } from '../../ui/layout/StudioGrid';
import {
  CANVAS_MAX_ZOOM,
  CANVAS_MIN_ZOOM,
  CANVAS_ZOOM_STEP,
  clampCanvasZoom,
  useCanvasPanZoom,
} from '../../ui/hooks/useCanvasPanZoom';
import { UploadZone } from '../../ui/primitives/UploadZone';
import { WorkspaceToolbar } from '../../ui/shell/WorkspaceToolbar';
import { EditableOrderNumber } from '../../ui/workflow/EditableOrderNumber';
import { FileWorkflowGate } from '../../ui/workflow/FileWorkflowGate';
import { NewWorkButton } from '../../ui/workflow/NewWorkButton';
import type { ImageWorkHandoff } from '../home/workHandoff';
import {
  runImageProcess,
  runImageProcessInMemory,
  type ImageProcessFile,
} from './imageClient';
import type { ImageToolMode, OutputFormat, SplitAxis, SplitStrategy, StitchDirection } from './types';

type PendingFile = {
  id: string;
  file: File;
  extension: string;
  width?: number;
  height?: number;
  metadataError?: string;
};

type DropInsertPosition = 'before' | 'after';

type UploadFileMode = Exclude<ImageToolMode, 'html'>;
type FilesByMode = Record<UploadFileMode, PendingFile[]>;

function createEmptyFilesByMode(): FilesByMode {
  return {
    resize: [],
    stitch: [],
    split: [],
  };
}

type OutputFile = {
  id: string;
  fileName: string;
  displayName: string;
  size?: number;
  width?: number;
  height?: number;
  format?: string;
  blob?: Blob;
  source: 'web' | 'electron';
  selected: boolean;
};

type ImageProcessManifest = {
  options?: {
    strategy?: string;
    aiFlowFallback?: {
      used?: boolean;
      requestedStrategy?: string;
      appliedStrategy?: string;
      reason?: string;
    };
  };
};

type ModeCopy = {
  id: ImageToolMode;
  label: string;
  title: string;
  description: string;
  icon: LucideIcon;
};

const imageExtensions = new Set(['png', 'jpg', 'jpeg', 'webp']);
const imageOutputPattern = /\.(png|jpe?g|webp|avif|gif|bmp)$/i;
const fieldControlClassName =
  'h-control-md w-full min-w-0 rounded-control border border-border-strong bg-panel px-3 text-sm text-primary outline-none transition-[border-color,box-shadow] duration-150 focus-visible:border-focus focus-visible:ring-2 focus-visible:ring-focus/20';
const selectControlClassName = cn(fieldControlClassName, 'font-semibold');
const monoControlClassName = cn(fieldControlClassName, 'font-mono text-xs');
const fieldLabelClassName = 'grid gap-1 text-xs font-semibold text-secondary';
const secondaryButtonClassName =
  'inline-flex items-center justify-center rounded-control border border-border-strong bg-panel text-secondary transition-colors duration-150 hover:bg-subtle hover:text-primary';

const outputFormatOptions: Array<{ value: OutputFormat; label: string }> = [
  { value: 'png', label: 'PNG' },
  { value: 'jpeg', label: 'JPG' },
  { value: 'webp', label: 'WebP' },
  { value: 'avif', label: 'AVIF' },
  { value: 'gif', label: 'GIF' },
  { value: 'tiff', label: 'TIFF' },
];

function outputFormatExtension(format: OutputFormat) {
  return format === 'jpeg' ? 'jpg' : format;
}

function parseManualCutValues(raw: string) {
  const tokens = raw.split(/[,\s]+/).map(token => token.trim()).filter(Boolean);
  const invalidTokens: string[] = [];
  const values: number[] = [];

  tokens.forEach(token => {
    const value = Number(token);
    if (!Number.isFinite(value) || value <= 0) {
      invalidTokens.push(token);
      return;
    }
    values.push(Math.round(value));
  });

  return {
    values: Array.from(new Set(values)).sort((a, b) => a - b),
    invalidTokens,
  };
}

function previewSplitFileName(template: string, startIndex: number, padding: number, format: OutputFormat) {
  const sequence = Math.max(1, Math.round(startIndex || 1));
  const paddedIndex = String(sequence).padStart(Math.min(Math.max(Math.round(padding || 3), 1), 8), '0');
  const rendered = (template.trim() || '{name}_part_{index}')
    .replace(/\{name\}/g, 'sample')
    .replace(/\{index\}/g, paddedIndex)
    .replace(/\{number\}/g, paddedIndex)
    .replace(/\{n\}/g, String(sequence))
    .replace(/\{total\}/g, '12')
    .replace(/\{width\}/g, '860')
    .replace(/\{height\}/g, '3000')
    .replace(/\{start\}/g, '0')
    .replace(/\{end\}/g, '3000')
    .replace(/\{axis\}/g, 'vertical');
  return `${rendered}.${outputFormatExtension(format)}`;
}

const modes: ModeCopy[] = [
  {
    id: 'resize',
    label: '크기 변경',
    title: '이미지 일괄 크기 변경',
    description: '업로드한 이미지를 지정 폭 기준 PNG로 변환합니다.',
    icon: Ruler,
  },
  {
    id: 'stitch',
    label: '이어붙이기',
    title: '이미지 세로 이어붙이기',
    description: '여러 이미지를 지정 폭으로 맞춘 뒤 위에서 아래로 합칩니다.',
    icon: Layers3,
  },
  {
    id: 'split',
    label: '자르기',
    title: '긴 이미지 자르기',
    description: '긴 이미지를 최대 픽셀 기준으로 여러 조각으로 나눕니다.',
    icon: Scissors,
  },
  {
    id: 'html',
    label: 'HTML 수집',
    title: 'HTML 이미지 수집',
    description: 'HTML의 이미지 링크를 수집하고 필요하면 통이미지를 생성합니다.',
    icon: Braces,
  },
];

function formatSize(bytes?: number) {
  if (!bytes) return '-';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

function extensionOfName(name: string) {
  return name.split('.').pop()?.toLowerCase() || '';
}

function baseName(fileName: string) {
  return fileName.split('/').pop() || fileName;
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

function PreviewImage({
  source,
  alt,
  className = 'h-full w-full object-contain',
  style,
}: {
  source: Blob;
  alt: string;
  className?: string;
  style?: CSSProperties;
}) {
  const [url, setUrl] = useState('');

  useEffect(() => {
    const nextUrl = URL.createObjectURL(source);
    setUrl(nextUrl);
    return () => URL.revokeObjectURL(nextUrl);
  }, [source]);

  if (!url) {
    return <div className="h-full w-full animate-pulse rounded bg-gray-100" />;
  }

  return (
    <img
      src={url}
      alt={alt}
      className={className}
      style={style}
      draggable={false}
    />
  );
}

async function readImageMetadata(file: File | Blob) {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.decoding = 'async';
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('이미지 크기를 읽을 수 없습니다.'));
      image.src = url;
    });
    return {
      width: image.naturalWidth || image.width,
      height: image.naturalHeight || image.height,
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function preparePendingFiles(fileList: readonly File[]) {
  const files: PendingFile[] = [];
  const rejected: string[] = [];

  for (const file of fileList) {
    const extension = extensionOfName(file.name);
    if (!imageExtensions.has(extension)) {
      rejected.push(file.name);
      continue;
    }

    try {
      const metadata = await readImageMetadata(file);
      files.push({ id: crypto.randomUUID(), file, extension, ...metadata });
    } catch (error) {
      files.push({
        id: crypto.randomUUID(),
        file,
        extension,
        metadataError: error instanceof Error ? error.message : '이미지 크기를 읽을 수 없습니다.',
      });
    }
  }

  return { files, rejected };
}

async function outputFilesFromWebZip(zipBlob: Blob, fallbackFileName: string) {
  const zip = await JSZip.loadAsync(zipBlob);
  const manifestEntry = zip.file('manifest.json');
  let manifest: ImageProcessManifest | null = null;
  if (manifestEntry) {
    try {
      manifest = JSON.parse(await manifestEntry.async('text')) as ImageProcessManifest;
    } catch {
      manifest = null;
    }
  }
  const entries = Object.values(zip.files).filter(entry => !entry.dir && entry.name !== 'manifest.json');
  const outputs: OutputFile[] = [];

  for (const entry of entries) {
    const blob = await entry.async('blob');
    let dimensions: { width?: number; height?: number } = {};
    if (imageOutputPattern.test(entry.name)) {
      dimensions = await readImageMetadata(blob).catch(() => ({}));
    }

    outputs.push({
      id: crypto.randomUUID(),
      fileName: entry.name,
      displayName: baseName(entry.name),
      size: blob.size,
      width: dimensions.width,
      height: dimensions.height,
      format: extensionOfName(entry.name) || 'file',
      blob,
      source: 'web',
      selected: true,
    });
  }

  if (outputs.length === 0) {
    outputs.push({
      id: crypto.randomUUID(),
      fileName: fallbackFileName,
      displayName: fallbackFileName,
      size: zipBlob.size,
      format: 'zip',
      blob: zipBlob,
      source: 'web',
      selected: true,
    });
  }

  return { outputs, manifest };
}

function usedAiFlowFallback(manifest: ImageProcessManifest | null) {
  return manifest?.options?.aiFlowFallback?.used === true;
}

function outputFilesFromElectron(files: ImageProcessFile[]) {
  return files.map(file => ({
    id: crypto.randomUUID(),
    fileName: file.path || file.fileName,
    displayName: file.fileName,
    size: file.size,
    width: file.width,
    height: file.height,
    format: file.format,
    source: 'electron' as const,
    selected: true,
  }));
}

type ImageToolkitTabProps = {
  initialMode?: ImageToolMode;
  initialWork?: ImageWorkHandoff | null;
  onWorkflowComplete?: (completion: ImageWorkflowCompletion) => void;
};

export type ImageWorkflowCompletion = {
  workflowId: string;
  stepId: string;
  completionSignal: string;
  artifacts: Array<{ name: string; blob: Blob; mimeType: string }>;
};

export function ImageToolkitTab({
  initialMode = 'resize',
  initialWork = null,
  onWorkflowComplete,
}: ImageToolkitTabProps) {
  const [activeMode, setActiveMode] = useState<ImageToolMode>(initialMode);
  const [filesByMode, setFilesByMode] = useState<FilesByMode>(() => createEmptyFilesByMode());
  const [fileDraggingIds, setFileDraggingIds] = useState<string[]>([]);
  const [fileDropTarget, setFileDropTarget] = useState<{ id: string; position: DropInsertPosition } | null>(null);
  const [selectedFileIds, setSelectedFileIds] = useState<Set<string>>(() => new Set());
  const [fileSelectionAnchorId, setFileSelectionAnchorId] = useState<string | null>(null);
  const [htmlText, setHtmlText] = useState('');
  const [htmlFile, setHtmlFile] = useState<File | null>(null);
  const [htmlWorkspaceOpen, setHtmlWorkspaceOpen] = useState(false);
  const [htmlBaseUrl, setHtmlBaseUrl] = useState('');
  const [htmlCombinedWidth, setHtmlCombinedWidth] = useState(860);
  const [resizeWidth, setResizeWidth] = useState(860);
  const [stitchWidth, setStitchWidth] = useState(860);
  const [stitchDirection, setStitchDirection] = useState<StitchDirection>('vertical');
  const [splitMaxPixels, setSplitMaxPixels] = useState(3000);
  const [splitAxis, setSplitAxis] = useState<SplitAxis>('vertical');
  const [splitStrategy, setSplitStrategy] = useState<SplitStrategy>('flow');
  const [splitOverlap, setSplitOverlap] = useState(0);
  const [splitMinLastChunkPixels, setSplitMinLastChunkPixels] = useState(300);
  const [splitSearchWindow, setSplitSearchWindow] = useState(300);
  const [splitManualCuts, setSplitManualCuts] = useState('');
  const [splitNameTemplate, setSplitNameTemplate] = useState('{name}_part_{index}');
  const [splitNameStartIndex, setSplitNameStartIndex] = useState(1);
  const [splitNamePadding, setSplitNamePadding] = useState(3);
  const [splitPreviewGap, setSplitPreviewGap] = useState(32);
  const [splitShowSectionLabels, setSplitShowSectionLabels] = useState(true);
  const [outputFormat, setOutputFormat] = useState<OutputFormat>('png');
  const [processing, setProcessing] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [outputFiles, setOutputFiles] = useState<OutputFile[]>([]);
  const [outputLocation, setOutputLocation] = useState('');
  const [resultWarning, setResultWarning] = useState('');
  const [bundleBlob, setBundleBlob] = useState<Blob | null>(null);
  const [bundleName, setBundleName] = useState('');
  const [previewOutputId, setPreviewOutputId] = useState('');
  const [previewZoom, setPreviewZoom] = useState(100);
  const inputRef = useRef<HTMLInputElement>(null);
  const htmlFileInputRef = useRef<HTMLInputElement>(null);
  const appliedInitialWorkIdRef = useRef<string | null>(null);
  const completedWorkflowRequestIdRef = useRef<string | null>(null);
  const workflowPendingFileIdsRef = useRef(new Map<string, string[]>());
  const activeUploadMode = activeMode === 'html' ? null : activeMode;

  useEffect(() => {
    setActiveMode(initialMode);
  }, [initialMode]);
  useEffect(() => {
    setSelectedFileIds(new Set());
    setFileSelectionAnchorId(null);
    setFileDraggingIds([]);
    setFileDropTarget(null);
  }, [activeMode]);
  const files = activeUploadMode ? filesByMode[activeUploadMode] : [];

  const activeModeCopy = useMemo(
    () => modes.find(mode => mode.id === activeMode) || modes[0],
    [activeMode]
  );
  const ActiveIcon = activeModeCopy.icon;
  const activeTitle =
    activeMode === 'stitch'
      ? `이미지 ${stitchDirection === 'vertical' ? '세로' : '가로'} 이어붙이기`
      : activeMode === 'split'
        ? `긴 이미지 ${splitAxis === 'vertical' ? '세로' : '가로'} 자르기`
        : activeModeCopy.title;
  const activeDescription =
    activeMode === 'stitch'
      ? `여러 이미지를 지정 ${stitchDirection === 'vertical' ? '폭' : '높이'}으로 맞춘 뒤 ${stitchDirection === 'vertical' ? '위에서 아래로' : '왼쪽에서 오른쪽으로'} 합칩니다.`
      : activeMode === 'split'
        ? `긴 이미지를 ${splitAxis === 'vertical' ? '위에서 아래로' : '왼쪽에서 오른쪽으로'} ${
            splitStrategy === 'ai-flow'
              ? 'AI 흐름 기준'
              : splitStrategy === 'flow'
                ? '흐름 기준'
                : splitStrategy === 'manual'
                  ? '수동 절단선 기준'
                  : '지정 픽셀 기준'
          }으로 나눕니다.`
        : activeModeCopy.description;
  const activeFeatureIconClassName = {
    resize: 'text-violet-500',
    stitch: 'text-fuchsia-500',
    split: 'text-orange-500',
    html: 'text-cyan-500',
  }[activeMode];
  const selectedOutputs = outputFiles.filter(file => file.selected);
  const parsedManualCuts = useMemo(() => parseManualCutValues(splitManualCuts), [splitManualCuts]);
  const splitFileNameSample = useMemo(
    () => previewSplitFileName(splitNameTemplate, splitNameStartIndex, splitNamePadding, outputFormat),
    [outputFormat, splitNamePadding, splitNameStartIndex, splitNameTemplate]
  );
  const previewableOutputFiles = outputFiles.filter(file => file.blob && imageOutputPattern.test(file.fileName));
  const selectedPreviewOutput = previewableOutputFiles.find(file => file.id === previewOutputId) || previewableOutputFiles[0];
  const splitPreviewOutputs = activeMode === 'split' ? previewableOutputFiles : [];
  const visiblePreviewOutputs =
    activeMode === 'html' && previewableOutputFiles.length > 0
      ? previewableOutputFiles
      : activeMode === 'split' && splitPreviewOutputs.length > 0
        ? splitPreviewOutputs
        : selectedPreviewOutput
          ? [selectedPreviewOutput]
          : [];
  const hasPreviewOutput = visiblePreviewOutputs.length > 0;
  const splitPreviewMaxWidth = splitPreviewOutputs.reduce((max, file) => Math.max(max, file.width || 0), 0);
  const previewCanvasWidth =
    activeMode === 'split' && splitPreviewMaxWidth
      ? Math.min(Math.max(splitPreviewMaxWidth, 220), 1100)
      : selectedPreviewOutput?.width
        ? Math.min(Math.max(selectedPreviewOutput.width, 220), 1200)
        : 920;
  const manualPreviewFile =
    activeMode === 'split' && splitStrategy === 'manual' && files[0] && !files[0].metadataError
      ? files[0]
      : null;
  const showManualSourcePreview = !hasPreviewOutput && Boolean(manualPreviewFile);
  const hasPreviewCanvas = hasPreviewOutput || showManualSourcePreview;
  const {
    rootRef: previewRootRef,
    dragging: previewDragging,
    zoomIn: zoomPreviewIn,
    zoomOut: zoomPreviewOut,
    resetZoom: resetPreviewZoom,
    viewportProps: previewViewportProps,
  } = useCanvasPanZoom({
    zoom: previewZoom,
    setZoom: setPreviewZoom,
    enabled: hasPreviewCanvas,
  });
  const previewStatusText =
    activeMode === 'split' && splitPreviewOutputs.length > 0
      ? `${splitPreviewOutputs.length}개 섹션을 대지에 표시 중`
      : showManualSourcePreview
        ? '원본 대지에서 절단선을 클릭해 추가합니다.'
      : selectedPreviewOutput
        ? selectedPreviewOutput.displayName
        : '실행 후 결과가 대지에 표시됩니다.';
  useEffect(() => {
    const nextPreviewable = outputFiles.filter(file => file.blob && imageOutputPattern.test(file.fileName));
    if (nextPreviewable.length === 0) {
      if (previewOutputId) setPreviewOutputId('');
      return;
    }
    if (!nextPreviewable.some(file => file.id === previewOutputId)) {
      setPreviewOutputId(nextPreviewable[0].id);
    }
  }, [outputFiles, previewOutputId]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;

      if (event.key === '+' || event.key === '=') {
        event.preventDefault();
        setPreviewZoom(current => clampCanvasZoom(current + CANVAS_ZOOM_STEP));
        return;
      }

      if (event.key === '-' || event.key === '_') {
        event.preventDefault();
        setPreviewZoom(current => clampCanvasZoom(current - CANVAS_ZOOM_STEP));
        return;
      }

      if (event.key === '0') {
        event.preventDefault();
        setPreviewZoom(100);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const resetOutputs = () => {
    setStatusMessage(null);
    setOutputFiles([]);
    setOutputLocation('');
    setResultWarning('');
    setBundleBlob(null);
    setBundleName('');
    setPreviewOutputId('');
  };

  useEffect(() => {
    if (!initialWork || appliedInitialWorkIdRef.current === initialWork.requestId) return;
    appliedInitialWorkIdRef.current = initialWork.requestId;

    const { mode, files: initialFiles, settings } = initialWork;
    setActiveMode(mode);
    if (mode === 'html') {
      setHtmlWorkspaceOpen(true);
      if (settings.htmlText !== undefined) setHtmlText(settings.htmlText);
      if (settings.baseUrl !== undefined) setHtmlBaseUrl(settings.baseUrl);
      if (initialFiles[0]) setHtmlFile(initialFiles[0]);
      if (settings.outputFormat !== undefined) setOutputFormat(settings.outputFormat);
      resetOutputs();
      setErrorMessage(null);
      return;
    }
    if (mode === 'resize' && settings.width !== undefined) setResizeWidth(settings.width);
    if (mode === 'stitch') {
      if (settings.width !== undefined) setStitchWidth(settings.width);
      if (settings.direction !== undefined) setStitchDirection(settings.direction);
    }
    if (mode === 'split') {
      if (settings.maxPixels !== undefined) setSplitMaxPixels(settings.maxPixels);
      if (settings.axis !== undefined) setSplitAxis(settings.axis);
      if (settings.strategy !== undefined) setSplitStrategy(settings.strategy);
    }
    if (settings.outputFormat !== undefined) setOutputFormat(settings.outputFormat);
    resetOutputs();

    void preparePendingFiles(initialFiles).then(({ files, rejected }) => {
      if (files.length > 0) {
        if (initialWork.workflowId && initialWork.stepId) {
          workflowPendingFileIdsRef.current.set(initialWork.requestId, files.map(file => file.id));
        }
        setFilesByMode(current => ({
          ...current,
          [mode]: [...files, ...current[mode]],
        }));
        setErrorMessage(null);
      }
      if (rejected.length > 0) {
        setErrorMessage(`지원하지 않는 파일 형식입니다: ${rejected.slice(0, 3).join(', ')}${rejected.length > 3 ? ' 외' : ''}`);
      }
    });
  }, [initialWork]);

  const addFiles = async (fileList: FileList | File[] | null) => {
    if (!fileList || !activeUploadMode) return;

    const nextFiles: PendingFile[] = [];
    const rejected: string[] = [];

    for (const file of Array.from(fileList)) {
      const extension = extensionOfName(file.name);
      if (!imageExtensions.has(extension)) {
        rejected.push(file.name);
        continue;
      }

      try {
        const metadata = await readImageMetadata(file);
        nextFiles.push({ id: crypto.randomUUID(), file, extension, ...metadata });
      } catch (error) {
        nextFiles.push({
          id: crypto.randomUUID(),
          file,
          extension,
          metadataError: error instanceof Error ? error.message : '이미지 크기를 읽을 수 없습니다.',
        });
      }
    }

    if (nextFiles.length > 0) {
      setFilesByMode(current => ({
        ...current,
        [activeUploadMode]: [...current[activeUploadMode], ...nextFiles],
      }));
      setErrorMessage(null);
      resetOutputs();
    }

    if (rejected.length > 0) {
      setErrorMessage(`지원하지 않는 파일 형식입니다: ${rejected.slice(0, 3).join(', ')}${rejected.length > 3 ? ' 외' : ''}`);
    }
  };

  const removeFile = (id: string) => {
    if (!activeUploadMode) return;
    setFilesByMode(current => ({
      ...current,
      [activeUploadMode]: current[activeUploadMode].filter(item => item.id !== id),
    }));
    setSelectedFileIds(current => {
      const next = new Set(current);
      next.delete(id);
      return next;
    });
    if (fileSelectionAnchorId === id) setFileSelectionAnchorId(null);
    resetOutputs();
  };

  const getDropInsertPosition = (event: DragEvent<HTMLElement>): DropInsertPosition => {
    const rect = event.currentTarget.getBoundingClientRect();
    return event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
  };

  const toggleFileSelection = (id: string, selectRange = false) => {
    if (selectRange && fileSelectionAnchorId) {
      const anchorIndex = files.findIndex(item => item.id === fileSelectionAnchorId);
      const targetIndex = files.findIndex(item => item.id === id);
      if (anchorIndex >= 0 && targetIndex >= 0) {
        const [start, end] = anchorIndex < targetIndex
          ? [anchorIndex, targetIndex]
          : [targetIndex, anchorIndex];
        setSelectedFileIds(current => {
          const next = new Set(current);
          files.slice(start, end + 1).forEach(item => next.add(item.id));
          return next;
        });
        return;
      }
    }

    setSelectedFileIds(current => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    setFileSelectionAnchorId(id);
  };

  const reorderFiles = (movingIds: string[], targetId: string, position: DropInsertPosition = 'before') => {
    if (!activeUploadMode || movingIds.length === 0 || movingIds.includes(targetId)) return;
    setFilesByMode(current => {
      const currentFiles = current[activeUploadMode];
      return {
        ...current,
        [activeUploadMode]: moveSelectedItemsAroundTarget(currentFiles, movingIds, targetId, position, (item: PendingFile) => item.id),
      };
    });
    resetOutputs();
  };

  const updateHtmlFile = (file: File | null) => {
    setHtmlFile(file);
    if (file) setHtmlWorkspaceOpen(true);
    setErrorMessage(null);
    resetOutputs();
  };

  const moveFilesToPosition = (id: string, position: number) => {
    if (!activeUploadMode) return;
    const movingIds = selectedFileIds.has(id) ? selectedFileIds : new Set([id]);
    setFilesByMode(current => {
      const currentFiles = current[activeUploadMode];
      return {
        ...current,
        [activeUploadMode]: moveSelectedItemsToPosition(currentFiles, movingIds, position, (item: PendingFile) => item.id),
      };
    });
    resetOutputs();
  };

  const expectedSizeLabel = (item: PendingFile) => {
    if (item.metadataError) return item.metadataError;
    if (!item.width || !item.height) return '분석 중';

    if (activeMode === 'resize') {
      if (!resizeWidth || resizeWidth < 1) return '가로 값 필요';
      const nextHeight = Math.max(1, Math.round((item.height * resizeWidth) / item.width));
      return `${resizeWidth} x ${nextHeight}`;
    }

    if (activeMode === 'stitch') {
      if (stitchDirection === 'vertical') {
        if (!stitchWidth || stitchWidth < 1) return '가로 값 필요';
        const nextHeight = Math.max(1, Math.round((item.height * stitchWidth) / item.width));
        return `${stitchWidth} x ${nextHeight}`;
      }
      if (!stitchWidth || stitchWidth < 1) return '세로 값 필요';
      const nextWidth = Math.max(1, Math.round((item.width * stitchWidth) / item.height));
      return `${nextWidth} x ${stitchWidth}`;
    }

    if (activeMode === 'split') {
      if (!splitMaxPixels || splitMaxPixels < 100) return '100px 이상 필요';
      const sourcePixels = splitAxis === 'vertical' ? item.height : item.width;
      if (splitStrategy === 'manual') {
        const validCuts = parsedManualCuts.values.filter(cut => cut > 0 && cut < sourcePixels);
        return validCuts.length === 0 ? '수동 절단선 필요' : `${validCuts.length + 1}개 조각`;
      }
      const splitCount = Math.max(1, Math.ceil(sourcePixels / splitMaxPixels));
      return splitCount === 1 ? '분할 없음' : `${splitCount}개 조각`;
    }

    return '-';
  };

  const validateBeforeRun = () => {
    if (activeMode !== 'html' && files.length === 0) return '이미지 파일을 추가해주세요.';
    if (activeMode !== 'html' && files.some(file => file.metadataError)) return '이미지 크기를 읽을 수 없는 파일이 있습니다.';
    if (activeMode === 'html' && !htmlText.trim() && !htmlFile) return 'HTML 파일을 업로드하거나 HTML 코드를 입력해주세요.';
    if (activeMode === 'resize' && (!resizeWidth || resizeWidth < 1)) return '가로 값을 입력해주세요.';
    if (activeMode === 'stitch' && files.length < 2) return '이미지를 합치려면 최소 2개 이상의 이미지가 필요합니다.';
    if (activeMode === 'stitch' && (!stitchWidth || stitchWidth < 1)) {
      return stitchDirection === 'vertical' ? '가로 값을 입력해주세요.' : '세로 값을 입력해주세요.';
    }
    if (activeMode === 'split' && (!splitMaxPixels || splitMaxPixels < 100)) return '자르기 기준 픽셀은 100 이상이어야 합니다.';
    if (activeMode === 'split' && splitOverlap < 0) return '겹침 픽셀은 0 이상이어야 합니다.';
    if (activeMode === 'split' && splitOverlap >= splitMaxPixels) return '겹침 픽셀은 자르기 기준 픽셀보다 작아야 합니다.';
    if (activeMode === 'split' && splitMinLastChunkPixels < 0) return '마지막 조각 최소값은 0 이상이어야 합니다.';
    if (activeMode === 'split' && splitSearchWindow < 80) return '흐름 탐색 범위는 80px 이상이어야 합니다.';
    if (activeMode === 'split' && splitStrategy === 'manual' && parsedManualCuts.invalidTokens.length > 0) {
      return `수동 절단선에 숫자가 아닌 값이 있습니다: ${parsedManualCuts.invalidTokens.slice(0, 3).join(', ')}`;
    }
    if (activeMode === 'split' && splitStrategy === 'manual' && parsedManualCuts.values.length === 0) return '수동 절단선 픽셀 값을 입력해주세요.';
    if (activeMode === 'split' && !splitNameTemplate.trim()) return '파일명 규칙을 입력해주세요.';
    if (activeMode === 'split' && splitNameStartIndex < 1) return '파일명 시작 번호는 1 이상이어야 합니다.';
    if (activeMode === 'split' && (splitNamePadding < 1 || splitNamePadding > 8)) return '번호 자릿수는 1~8 사이로 입력해주세요.';
    if (activeMode === 'split' && splitPreviewGap < 0) return '대지 섹션 간격은 0 이상이어야 합니다.';
    return '';
  };

  const runActiveMode = async () => {
    const validationError = validateBeforeRun();
    if (validationError) {
      setErrorMessage(validationError);
      return;
    }

    setProcessing(true);
    setErrorMessage(null);
    resetOutputs();
    setStatusMessage(
      activeMode === 'resize'
        ? '이미지 크기 변경 중'
        : activeMode === 'stitch'
          ? '이미지 이어붙이는 중'
          : activeMode === 'split'
            ? '이미지 자르는 중'
            : 'HTML 이미지 링크 분석 중'
    );

    try {
      const options =
        activeMode === 'resize'
          ? {
              mode: 'width' as const,
              targetWidth: resizeWidth,
              outputFormat,
              quality: 92,
              preventUpscale: false,
            }
          : activeMode === 'stitch'
            ? {
                direction: stitchDirection,
                matchPolicy: 'resize-to-target' as const,
                targetWidth: stitchDirection === 'vertical' ? stitchWidth : undefined,
                targetHeight: stitchDirection === 'horizontal' ? stitchWidth : undefined,
                gap: 0,
                background: '#ffffff',
                outputFormat,
                quality: 92,
              }
            : activeMode === 'split'
              ? {
                  axis: splitAxis,
                  strategy: splitStrategy,
                  maxPixels: splitMaxPixels,
                  overlap: splitStrategy === 'manual' ? 0 : splitOverlap,
                  minLastChunkPixels: splitMinLastChunkPixels,
                  searchWindow: splitSearchWindow,
                  manualCuts: splitStrategy === 'manual' ? parsedManualCuts.values : undefined,
                  fileNameTemplate: splitNameTemplate,
                  fileNameStartIndex: splitNameStartIndex,
                  fileNamePadding: splitNamePadding,
                  outputFormat,
                  quality: 92,
                }
              : {
                  baseUrl: htmlBaseUrl.trim() || undefined,
                  downloadOriginalImages: true,
                  createCombinedImage: true,
                  combinedTargetWidth: htmlCombinedWidth || undefined,
                  outputFormat,
                  quality: 92,
                  includeManifest: true,
                };

      const workflowHandoff = initialWork?.workflowId && initialWork.stepId && initialWork.completionSignal
        && initialWork.mode === activeMode
        ? initialWork
        : null;
      const workflowFileIds = workflowHandoff
        ? new Set(workflowPendingFileIdsRef.current.get(workflowHandoff.requestId) ?? [])
        : null;
      const processingFiles = workflowFileIds
        ? files.filter(file => workflowFileIds.has(file.id))
        : files;
      if (workflowHandoff && activeMode !== 'html' && processingFiles.length === 0) {
        throw new Error('AI handoff 이미지가 아직 편집기에 준비되지 않았습니다.');
      }
      const result = workflowHandoff
        ? await runImageProcessInMemory(
            activeMode,
            activeMode === 'html' ? [] : processingFiles.map(item => item.file),
            options,
            activeMode === 'html' ? { htmlText, htmlFile } : {},
          )
        : await runImageProcess(
            activeMode,
            activeMode === 'html' ? [] : files.map(item => item.file),
            options,
            activeMode === 'html' ? { htmlText, htmlFile } : {},
          );

      if (!result) {
        setStatusMessage('저장 폴더 선택이 취소되었습니다.');
        return;
      }

      if (result.mode === 'web' && result.zipBlob) {
        const { outputs, manifest } = await outputFilesFromWebZip(
          result.zipBlob,
          result.downloadedFileName || 'image_results.zip',
        );
        const aiFallbackUsed = activeMode === 'split'
          && splitStrategy === 'ai-flow'
          && usedAiFlowFallback(manifest);
        setOutputFiles(outputs);
        setBundleBlob(result.zipBlob);
        setBundleName(result.downloadedFileName || 'image_results.zip');
        setOutputLocation('Web 결과가 준비되었습니다. 필요한 파일만 선택해서 다운로드하세요.');
        setResultWarning(
          aiFallbackUsed
            ? '서버에서 AI 분석을 사용할 수 없어 색상과 여백을 기준으로 흐름을 분석해 처리했습니다. 결과의 절단 위치를 확인해 주세요.'
            : '',
        );
        setStatusMessage(
          aiFallbackUsed
            ? 'AI 대신 기본 흐름 분석으로 처리 완료'
            : activeMode === 'split' && splitStrategy === 'ai-flow'
              ? 'AI 흐름 기준으로 처리 완료'
              : '처리 완료',
        );
        if (
          workflowHandoff
          && completedWorkflowRequestIdRef.current !== workflowHandoff.requestId
        ) {
          const artifacts = outputs.flatMap(output => output.blob ? [{
            name: output.fileName,
            blob: output.blob,
            mimeType: output.blob.type || `image/${output.format || 'png'}`,
          }] : []);
          if (artifacts.length > 0) {
            completedWorkflowRequestIdRef.current = workflowHandoff.requestId;
            onWorkflowComplete?.({
              workflowId: workflowHandoff.workflowId!,
              stepId: workflowHandoff.stepId!,
              completionSignal: workflowHandoff.completionSignal!,
              artifacts,
            });
          }
        }
      } else if (result.mode === 'electron') {
        setOutputFiles(outputFilesFromElectron(result.files || []));
        setOutputLocation(result.saveDirectory);
        setStatusMessage('처리 완료');
      } else {
        setErrorMessage('처리 결과를 확인할 수 없습니다.');
        setStatusMessage(null);
      }
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : '이미지 처리 중 오류가 발생했습니다.');
      setStatusMessage(null);
    } finally {
      setProcessing(false);
    }
  };

  const toggleOutput = (id: string) => {
    setOutputFiles(current => current.map(file => file.id === id ? { ...file, selected: !file.selected } : file));
  };

  const setAllOutputsSelected = (selected: boolean) => {
    setOutputFiles(current => current.map(file => ({ ...file, selected })));
  };

  const updateManualCuts = (values: number[]) => {
    const nextValues = Array.from(new Set(values.filter(value => value > 0))).sort((a, b) => a - b);
    setSplitManualCuts(nextValues.join(', '));
    resetOutputs();
  };

  const addManualCutFromPreview = (event: MouseEvent<HTMLDivElement>, item: PendingFile) => {
    if (!item.width || !item.height) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const axisLength = splitAxis === 'vertical' ? item.height : item.width;
    const rawOffset =
      splitAxis === 'vertical'
        ? event.clientY - rect.top
        : event.clientX - rect.left;
    const renderedLength = splitAxis === 'vertical' ? rect.height : rect.width;
    const coordinate = Math.round((rawOffset / Math.max(1, renderedLength)) * axisLength);

    if (coordinate <= 0 || coordinate >= axisLength) return;
    updateManualCuts([...parsedManualCuts.values, coordinate]);
  };

  const removeManualCut = (coordinate: number) => {
    updateManualCuts(parsedManualCuts.values.filter(value => value !== coordinate));
  };

  const downloadOne = (file: OutputFile) => {
    if (!file.blob) {
      setStatusMessage('Electron 결과는 이미 선택한 폴더에 저장되어 있습니다.');
      return;
    }
    downloadBlob(file.blob, file.displayName);
  };

  const downloadSelected = async () => {
    const filesToDownload = selectedOutputs.filter(file => file.blob);
    if (filesToDownload.length === 0) {
      setErrorMessage('다운로드할 결과 파일을 선택해주세요.');
      return;
    }

    if (filesToDownload.length === 1 && filesToDownload[0].blob) {
      downloadBlob(filesToDownload[0].blob, filesToDownload[0].displayName);
      return;
    }

    const zip = new JSZip();
    filesToDownload.forEach(file => {
      if (file.blob) zip.file(file.fileName, file.blob);
    });
    const blob = await zip.generateAsync({ type: 'blob' });
    downloadBlob(blob, `${activeMode}_selected_results.zip`);
  };

  const downloadAll = async () => {
    if (bundleBlob) {
      downloadBlob(bundleBlob, bundleName || 'image_results.zip');
      return;
    }
    await downloadSelected();
  };

  const resetActiveWork = () => {
    if (activeMode === 'html') {
      setHtmlText('');
      setHtmlFile(null);
      setHtmlWorkspaceOpen(false);
      if (htmlFileInputRef.current) htmlFileInputRef.current.value = '';
    } else {
      setFilesByMode(current => ({ ...current, [activeMode]: [] }));
      if (inputRef.current) inputRef.current.value = '';
    }
    setSelectedFileIds(new Set());
    setFileSelectionAnchorId(null);
    setFileDraggingIds([]);
    setFileDropTarget(null);
    setErrorMessage(null);
    setPreviewZoom(100);
    resetOutputs();
  };

  const hasActiveWork = activeMode === 'html'
    ? htmlWorkspaceOpen || Boolean(htmlFile || htmlText.trim())
    : files.length > 0;

  return (
    <div className="flex h-full min-h-0 w-full min-w-0 flex-col bg-app">
      {!hasActiveWork ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-[920px] px-2 py-4 md:px-4 lg:px-8">
            <FileWorkflowGate
              title={activeTitle}
              description={activeDescription}
              featureIcon={<ActiveIcon className="size-5" />}
              featureIconClassName={activeFeatureIconClassName}
              uploadTitle={activeMode === 'html' ? 'HTML 파일을 드래그하거나 클릭하여 선택' : '이미지 파일을 드래그하거나 클릭하여 선택'}
              uploadDescription={activeMode === 'html' ? '.html · .htm' : 'PNG · JPG · JPEG · WebP'}
              actionLabel={activeMode === 'html' ? 'HTML 파일 선택' : '이미지 선택'}
              accept={activeMode === 'html' ? '.html,.htm,text/html' : '.png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp'}
              multiple={activeMode !== 'html'}
              onFiles={selectedFiles => {
                if (activeMode === 'html') updateHtmlFile(selectedFiles[0] || null);
                else void addFiles(selectedFiles);
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-panel border border-border bg-subtle p-3">
              <div className="flex flex-wrap gap-2" role="navigation" aria-label="이미지 기능 선택">
                {modes.map(mode => {
                  const Icon = mode.icon;
                  const selected = activeMode === mode.id;
                  return (
                    <button
                      key={mode.id}
                      type="button"
                      onClick={() => {
                        setActiveMode(mode.id);
                        setErrorMessage(null);
                        resetOutputs();
                      }}
                      className={cn(
                        'inline-flex h-control-sm items-center gap-2 rounded-control px-3 text-xs font-extrabold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus',
                        selected ? 'bg-image text-white shadow-panel' : 'bg-panel text-secondary hover:text-primary',
                      )}
                    >
                      <Icon className="size-4" />
                      {mode.label}
                    </button>
                  );
                })}
              </div>
              {activeMode === 'html' && (
                <button
                  type="button"
                  onClick={() => setHtmlWorkspaceOpen(true)}
                  className={cn(secondaryButtonClassName, 'h-control-sm px-3 text-xs font-extrabold')}
                >
                  HTML 직접 붙여넣기
                </button>
              )}
              </div>
              {errorMessage && (
                <div role="alert" className="flex items-center gap-2 rounded-control border border-danger/20 bg-danger-subtle px-4 py-3 text-sm font-semibold text-danger">
                  <AlertCircle className="size-4 shrink-0" />
                  <span className="flex-1">{errorMessage}</span>
                  <button type="button" onClick={() => setErrorMessage(null)} aria-label="오류 닫기"><X className="size-4" /></button>
                </div>
              )}
            </FileWorkflowGate>
          </div>
        </div>
      ) : (
        <>
          <WorkspaceToolbar className="justify-between" aria-label={`${activeModeCopy.label} 작업 도구`}>
            <div className="flex min-w-0 items-center gap-2">
              <span className={cn('grid size-8 shrink-0 place-items-center', activeFeatureIconClassName)}>
                <ActiveIcon className="size-5" />
              </span>
              <div className="min-w-0">
                <p className="truncate text-sm font-extrabold text-primary">{activeTitle}</p>
                <p className="truncate text-[11px] font-semibold text-muted">
                  {activeMode === 'html' ? (htmlFile?.name || '직접 입력') : `${files.length}개 파일`}
                </p>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {activeMode !== 'html' && (
                <button
                  type="button"
                  onClick={() => inputRef.current?.click()}
                  className={cn(secondaryButtonClassName, 'h-control-sm gap-2 px-3 text-xs font-extrabold')}
                >
                  <FilePlus2 className="size-4" />
                  파일 추가
                </button>
              )}
              <NewWorkButton onConfirm={resetActiveWork} />
            </div>
          </WorkspaceToolbar>
          <input
            ref={inputRef}
            type="file"
            multiple
            accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
            className="sr-only"
            onChange={event => {
              void addFiles(event.target.files);
              event.currentTarget.value = '';
            }}
          />
          <input
            ref={htmlFileInputRef}
            type="file"
            accept=".html,.htm,text/html"
            className="sr-only"
            onChange={event => {
              updateHtmlFile(event.target.files?.[0] || null);
              event.currentTarget.value = '';
            }}
          />
      <StudioGrid className="max-[1799px]:!grid-cols-1 max-[1799px]:!grid-rows-none max-[1799px]:!overflow-y-auto">
        <aside className="min-h-0 min-w-0 overflow-visible min-[1800px]:overflow-y-auto min-[1800px]:overscroll-contain">
          <div className="rounded-panel border border-border bg-panel-translucent p-2 shadow-panel">
            {modes.map(mode => {
              const Icon = mode.icon;
              const selected = activeMode === mode.id;
              return (
                <button
                  key={mode.id}
                  type="button"
                  onClick={() => {
                    setActiveMode(mode.id);
                    setErrorMessage(null);
                    resetOutputs();
                  }}
                  className={cn(
                    'flex w-full items-center gap-3 rounded-control px-3 py-3 text-left transition-colors duration-150',
                    selected
                      ? 'bg-image text-white shadow-panel'
                      : 'text-secondary hover:bg-image-subtle hover:text-primary'
                  )}
                >
                  <Icon className="h-4 w-4 flex-shrink-0" />
                  <div className="min-w-0">
                    <p className="text-xs font-black">{mode.label}</p>
                  </div>
                </button>
              );
            })}
          </div>

          <div className="mt-4 rounded-panel border border-border bg-panel-translucent p-panel shadow-panel">
            <div className="mb-3 flex items-center gap-2 text-xs font-extrabold text-primary">
              <ActiveIcon className="h-4 w-4 text-image" />
              옵션
            </div>
            <div className="grid gap-3">
              {activeMode === 'resize' && (
                <>
                  <label className={fieldLabelClassName}>
                    기준 폭
                    <input
                      className={fieldControlClassName}
                      type="number"
                      min={1}
                      value={resizeWidth}
                      onChange={event => setResizeWidth(Number(event.target.value))}
                    />
                  </label>
                  <label className={fieldLabelClassName}>
                    출력 포맷
                    <select
                      className={selectControlClassName}
                      value={outputFormat}
                      onChange={event => {
                        setOutputFormat(event.target.value as OutputFormat);
                        resetOutputs();
                      }}
                    >
                      {outputFormatOptions.map(format => (
                        <option key={format.value} value={format.value}>{format.label}</option>
                      ))}
                    </select>
                  </label>
                </>
              )}
              {activeMode === 'stitch' && (
                <>
                  <label className={fieldLabelClassName}>
                    방향
                    <select
                      className={selectControlClassName}
                      value={stitchDirection}
                      onChange={event => {
                        setStitchDirection(event.target.value as StitchDirection);
                        resetOutputs();
                      }}
                    >
                      <option value="vertical">세로</option>
                      <option value="horizontal">가로</option>
                    </select>
                  </label>
                  <label className={fieldLabelClassName}>
                    {stitchDirection === 'vertical' ? '기준 폭' : '기준 높이'}
                    <input
                      className={fieldControlClassName}
                      type="number"
                      min={1}
                      value={stitchWidth}
                      onChange={event => setStitchWidth(Number(event.target.value))}
                    />
                  </label>
                  <label className={fieldLabelClassName}>
                    출력 포맷
                    <select
                      className={selectControlClassName}
                      value={outputFormat}
                      onChange={event => {
                        setOutputFormat(event.target.value as OutputFormat);
                        resetOutputs();
                      }}
                    >
                      {outputFormatOptions.map(format => (
                        <option key={format.value} value={format.value}>{format.label}</option>
                      ))}
                    </select>
                  </label>
                </>
              )}
              {activeMode === 'split' && (
                <>
                  <label className={fieldLabelClassName}>
                    자르기 방식
                    <select
                      className={selectControlClassName}
                      value={splitStrategy}
                      onChange={event => {
                        setSplitStrategy(event.target.value as SplitStrategy);
                        resetOutputs();
                      }}
                    >
                      <option value="ai-flow">AI 흐름 기준</option>
                      <option value="flow">흐름 기준</option>
                      <option value="fixed">고정 픽셀</option>
                      <option value="manual">수동 절단선</option>
                    </select>
                  </label>
                  <label className={fieldLabelClassName}>
                    기준 축
                    <select
                      className={selectControlClassName}
                      value={splitAxis}
                      onChange={event => {
                        setSplitAxis(event.target.value as SplitAxis);
                        resetOutputs();
                      }}
                    >
                      <option value="vertical">세로</option>
                      <option value="horizontal">가로</option>
                    </select>
                  </label>
                  <label className={fieldLabelClassName}>
                    {splitAxis === 'vertical' ? '최대 높이(px)' : '최대 폭(px)'}
                    <input
                      className={fieldControlClassName}
                      type="number"
                      min={100}
                      value={splitMaxPixels}
                      onChange={event => setSplitMaxPixels(Number(event.target.value))}
                    />
                  </label>
                  {splitStrategy === 'manual' ? (
                    <label className={cn(fieldLabelClassName, 'border-t border-border pt-3')}>
                      수동 절단선(px)
                      <textarea
                        className={cn(monoControlClassName, 'min-h-20 resize-y py-2 leading-5')}
                        value={splitManualCuts}
                        onChange={event => {
                          setSplitManualCuts(event.target.value);
                          resetOutputs();
                        }}
                        placeholder="3000, 6120, 9040"
                      />
                      <span className="text-[11px] font-medium leading-4 text-gray-400">
                        {splitAxis === 'vertical' ? '위에서부터' : '왼쪽에서부터'}의 절단 위치를 쉼표나 줄바꿈으로 입력합니다.
                      </span>
                    </label>
                  ) : (
                    <div className="grid gap-3 border-t border-gray-100 pt-3">
                      <label className={fieldLabelClassName}>
                        겹침(px)
                        <input
                      className={fieldControlClassName}
                          type="number"
                          min={0}
                          value={splitOverlap}
                          onChange={event => {
                            setSplitOverlap(Number(event.target.value));
                            resetOutputs();
                          }}
                        />
                      </label>
                      <label className={fieldLabelClassName}>
                        마지막 조각 최소(px)
                        <input
                      className={fieldControlClassName}
                          type="number"
                          min={0}
                          value={splitMinLastChunkPixels}
                          onChange={event => {
                            setSplitMinLastChunkPixels(Number(event.target.value));
                            resetOutputs();
                          }}
                        />
                      </label>
                      {(splitStrategy === 'flow' || splitStrategy === 'ai-flow') && (
                        <label className={fieldLabelClassName}>
                          {splitStrategy === 'ai-flow' ? 'AI 탐색 범위(px)' : '흐름 탐색 범위(px)'}
                          <input
                      className={fieldControlClassName}
                            type="number"
                            min={80}
                            value={splitSearchWindow}
                            onChange={event => {
                              setSplitSearchWindow(Number(event.target.value));
                              resetOutputs();
                            }}
                          />
                        </label>
                      )}
                      {splitStrategy === 'ai-flow' && (
                        <div className="rounded-md border border-border bg-subtle px-3 py-2 text-[11px] font-medium leading-4 text-secondary">
                          서버의 AI 분석을 먼저 시도합니다. 사용할 수 없거나 실패하면 색상과 여백을 기준으로 흐름을 분석하며, 완료 후 실제 적용 방식을 알려드립니다.
                        </div>
                      )}
                    </div>
                  )}
                  <div className="grid gap-3 border-t border-gray-100 pt-3">
                    <label className={fieldLabelClassName}>
                      파일명 규칙
                      <input
                        className={monoControlClassName}
                        value={splitNameTemplate}
                        onChange={event => {
                          setSplitNameTemplate(event.target.value);
                          resetOutputs();
                        }}
                      />
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      <label className={fieldLabelClassName}>
                        시작 번호
                        <input
                      className={fieldControlClassName}
                          type="number"
                          min={1}
                          value={splitNameStartIndex}
                          onChange={event => {
                            setSplitNameStartIndex(Number(event.target.value));
                            resetOutputs();
                          }}
                        />
                      </label>
                      <label className={fieldLabelClassName}>
                        번호 자릿수
                        <input
                      className={fieldControlClassName}
                          type="number"
                          min={1}
                          max={8}
                          value={splitNamePadding}
                          onChange={event => {
                            setSplitNamePadding(Number(event.target.value));
                            resetOutputs();
                          }}
                        />
                      </label>
                    </div>
                    <p className="truncate rounded bg-gray-50 px-2 py-1 font-mono text-[11px] font-medium text-gray-400">
                      예: {splitFileNameSample}
                    </p>
                  </div>
                  <div className="grid gap-3 border-t border-gray-100 pt-3">
                    <label className={fieldLabelClassName}>
                      대지 섹션 간격(px)
                      <input
                      className={fieldControlClassName}
                        type="number"
                        min={0}
                        value={splitPreviewGap}
                        onChange={event => setSplitPreviewGap(Number(event.target.value))}
                      />
                    </label>
                    <label className="flex items-center gap-2 text-xs font-semibold text-secondary">
                      <input
                        type="checkbox"
                        checked={splitShowSectionLabels}
                        onChange={event => setSplitShowSectionLabels(event.target.checked)}
                        className="h-4 w-4 rounded border-gray-300"
                      />
                      섹션명과 가로세로 표시
                    </label>
                  </div>
                  <label className={fieldLabelClassName}>
                    출력 포맷
                    <select
                      className={selectControlClassName}
                      value={outputFormat}
                      onChange={event => {
                        setOutputFormat(event.target.value as OutputFormat);
                        resetOutputs();
                      }}
                    >
                      {outputFormatOptions.map(format => (
                        <option key={format.value} value={format.value}>{format.label}</option>
                      ))}
                    </select>
                  </label>
                </>
              )}
              {activeMode === 'html' && (
                <>
                  <label className={fieldLabelClassName}>
                    baseUrl
                    <input
                      className={fieldControlClassName}
                      value={htmlBaseUrl}
                      onChange={event => setHtmlBaseUrl(event.target.value)}
                      placeholder="https://example.com/"
                    />
                  </label>
                  <label className={fieldLabelClassName}>
                    통이미지 폭
                    <input
                      className={fieldControlClassName}
                      type="number"
                      min={1}
                      value={htmlCombinedWidth}
                      onChange={event => setHtmlCombinedWidth(Number(event.target.value))}
                    />
                  </label>
                  <label className={fieldLabelClassName}>
                    출력 포맷
                    <select
                      className={selectControlClassName}
                      value={outputFormat}
                      onChange={event => {
                        setOutputFormat(event.target.value as OutputFormat);
                        resetOutputs();
                      }}
                    >
                      {outputFormatOptions.map(format => (
                        <option key={format.value} value={format.value}>{format.label}</option>
                      ))}
                    </select>
                  </label>
                </>
              )}
            </div>
          </div>
        </aside>

        <main className="min-h-0 min-w-0 overflow-visible rounded-panel border border-border bg-panel-translucent shadow-panel min-[1800px]:overflow-y-auto min-[1800px]:overscroll-contain">
          <div className="grid min-h-full gap-4 p-5 2xl:grid-cols-[minmax(320px,0.78fr)_minmax(560px,1.55fr)] 2xl:grid-rows-[auto_auto_1fr] 2xl:items-start">
              <div className="flex min-w-0 flex-wrap items-start justify-between gap-3 2xl:col-start-1 2xl:row-start-1">
                <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <ActiveIcon className="h-4 w-4 text-image" />
                  <h3 className="text-base font-extrabold tracking-tight text-primary">{activeTitle}</h3>
                </div>
                <p className="mt-2 text-xs font-semibold leading-5 text-secondary">{activeDescription}</p>
                </div>
              <button
                type="button"
                onClick={() => void runActiveMode()}
                disabled={processing || Boolean(validateBeforeRun())}
                className={cn(
                  'inline-flex h-control-md shrink-0 items-center gap-2 rounded-control border px-4 text-xs font-extrabold transition-colors duration-150',
                  processing || Boolean(validateBeforeRun())
                    ? 'cursor-not-allowed border-disabled-border bg-disabled text-disabled-text'
                    : 'border-action bg-action text-on-action hover:border-action-hover hover:bg-action-hover'
                )}
              >
                {processing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                {processing
                  ? '처리 중'
                  : activeMode === 'resize'
                    ? '크기 변경 실행'
                    : activeMode === 'stitch'
                      ? '이어붙이기 실행'
                      : activeMode === 'split'
                        ? '자르기 실행'
                        : 'HTML 수집 실행'}
              </button>
              </div>
            {errorMessage && (
              <div className="flex items-center gap-2 rounded-md border border-red-100 bg-red-50 px-4 py-3 text-sm font-semibold text-red-600 2xl:col-start-1 2xl:row-start-2">
                <AlertCircle className="h-4 w-4 flex-shrink-0" />
                <span className="flex-1">{errorMessage}</span>
                <button type="button" onClick={() => setErrorMessage(null)} className="text-red-400 hover:text-red-700">
                  <X className="h-4 w-4" />
                </button>
              </div>
            )}

            {statusMessage && (
              <div className="rounded-control border border-border bg-subtle px-4 py-3 text-sm font-semibold text-secondary 2xl:col-start-1 2xl:row-start-2">
                {statusMessage}
              </div>
            )}

            {activeMode === 'html' && (
              <section
                className={cn(
                  'grid gap-3 2xl:col-start-1',
                  errorMessage || statusMessage ? '2xl:row-start-3' : '2xl:row-start-2'
                )}
              >
                {htmlFile && (
                  <div className="rounded-md border border-gray-100 bg-gray-50 px-4 py-3">
                    <p className="truncate text-sm font-semibold text-gray-800">{htmlFile.name}</p>
                    <p className="mt-0.5 text-xs font-mono text-gray-400">{formatSize(htmlFile.size)}</p>
                  </div>
                )}
                <textarea
                  value={htmlText}
                  onChange={event => {
                    setHtmlText(event.target.value);
                    resetOutputs();
                  }}
                  placeholder="<img src=&quot;https://example.com/image.jpg&quot;>"
                  className={cn(monoControlClassName, 'min-h-32 max-h-44 resize-y px-4 py-3 leading-6 placeholder:text-muted')}
                />
              </section>
            )}

            <section ref={previewRootRef} className="flex h-[660px] min-w-0 flex-col overflow-hidden rounded-panel border border-border bg-subtle 2xl:col-start-2 2xl:row-start-1 2xl:row-span-4 2xl:h-full 2xl:min-h-[calc(100vh-9rem)] 2xl:self-stretch">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-panel-translucent px-4 py-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <Eye className="h-4 w-4 text-image" />
                    <p className="text-xs font-extrabold text-primary">결과 미리보기</p>
                    <span className="rounded-control bg-selected px-2 py-0.5 text-[11px] font-bold text-secondary">
                      {previewableOutputFiles.length}개
                    </span>
                  </div>
                  <p className="mt-1 truncate text-xs font-medium text-gray-400">
                    {previewStatusText}
                  </p>
                </div>
                <div className="flex items-center gap-1">
                  <span className="mr-1 hidden text-[10px] text-secondary xl:inline">Ctrl + 휠 · 드래그 이동</span>
                  <button
                    type="button"
                    onClick={zoomPreviewOut}
                    disabled={!hasPreviewCanvas || previewZoom <= CANVAS_MIN_ZOOM}
                    title="축소"
                    className={cn(
                      'rounded-md border border-gray-200 p-2 transition',
                      !hasPreviewCanvas || previewZoom <= CANVAS_MIN_ZOOM
                        ? 'cursor-not-allowed text-gray-200'
                        : 'bg-white text-gray-500 hover:bg-gray-50 hover:text-gray-900'
                    )}
                  >
                    <ZoomOut className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={resetPreviewZoom}
                    disabled={!hasPreviewCanvas}
                    title="100%로 보기"
                    className={cn(
                      'inline-flex min-w-16 items-center justify-center gap-1 rounded-md border border-gray-200 px-2 py-2 text-xs font-bold transition',
                      !hasPreviewCanvas
                        ? 'cursor-not-allowed text-gray-200'
                        : 'bg-white text-gray-600 hover:bg-gray-50 hover:text-gray-900'
                    )}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    {previewZoom}%
                  </button>
                  <button
                    type="button"
                    onClick={zoomPreviewIn}
                    disabled={!hasPreviewCanvas || previewZoom >= CANVAS_MAX_ZOOM}
                    title="확대"
                    className={cn(
                      'rounded-md border border-gray-200 p-2 transition',
                      !hasPreviewCanvas || previewZoom >= CANVAS_MAX_ZOOM
                        ? 'cursor-not-allowed text-gray-200'
                        : 'bg-white text-gray-500 hover:bg-gray-50 hover:text-gray-900'
                    )}
                  >
                    <ZoomIn className="h-4 w-4" />
                  </button>
                </div>
              </div>

              <div
                {...previewViewportProps}
                className={cn('h-[660px] flex-1 overflow-auto bg-[#e8eaee] p-4 2xl:h-auto 2xl:min-h-0', previewZoom > 100 && (previewDragging ? 'cursor-grabbing' : 'cursor-grab'))}
                style={{
                  backgroundImage:
                    'linear-gradient(rgba(148,163,184,.22) 1px, transparent 1px), linear-gradient(90deg, rgba(148,163,184,.22) 1px, transparent 1px)',
                  backgroundSize: '24px 24px',
                }}
              >
                {hasPreviewOutput ? (
                  <div className="flex min-h-full min-w-full items-center justify-center">
                    <div
                      className={cn(
                        'inline-flex rounded-sm shadow-xl',
                        activeMode === 'split'
                          ? 'flex-col border border-gray-300 bg-gray-200/80 p-6'
                          : activeMode === 'html'
                            ? 'grid w-full max-w-[1040px] grid-cols-[repeat(auto-fit,minmax(min(180px,100%),1fr))] gap-4 border border-gray-300 bg-white p-4'
                            : 'inline-block border border-gray-300 bg-white p-4'
                      )}
                      style={activeMode === 'split' ? { gap: `${splitPreviewGap}px` } : undefined}
                    >
                      {visiblePreviewOutputs.map((file, index) => (
                        <div
                          key={file.id}
                          className={cn(
                            'relative',
                            activeMode === 'split'
                              ? 'overflow-hidden rounded-sm border border-gray-300 bg-white shadow-md ring-1 ring-white/70'
                              : activeMode === 'html'
                                ? 'overflow-hidden rounded-md border border-slate-200 bg-white p-2 shadow-sm'
                              : ''
                          )}
                        >
                          {activeMode === 'split' && splitShowSectionLabels && (
                            <div className="pointer-events-none absolute left-2 top-2 z-10 rounded-md border border-gray-200 bg-white/95 px-2 py-1 text-[10px] font-black uppercase tracking-wide text-gray-500 shadow-sm">
                              Section {String(index + 1).padStart(2, '0')}
                              {file.width && file.height ? ` · ${file.width} x ${file.height}` : ''}
                            </div>
                          )}
                          <PreviewImage
                            source={file.blob as Blob}
                            alt={file.displayName}
                            className={cn(
                              'block object-contain',
                              activeMode === 'html' ? 'h-auto w-full max-w-full' : 'h-auto max-h-none max-w-none'
                            )}
                            style={{
                              width: `${Math.round((
                                activeMode === 'split'
                                  ? Math.min(Math.max(file.width || previewCanvasWidth, 220), 1200)
                                  : activeMode === 'html'
                                    ? Math.min(Math.max(file.width || 220, 120), 220)
                                  : previewCanvasWidth
                              ) * previewZoom / 100)}px`,
                            }}
                          />
                          {activeMode === 'html' && (
                            <div className="mt-2 min-w-0 border-t border-slate-100 pt-2">
                              <p className="truncate text-[11px] font-bold text-slate-700">{file.displayName}</p>
                              <p className="mt-0.5 text-[10px] font-mono text-slate-400">
                                {file.width && file.height ? `${file.width} x ${file.height}` : file.format?.toUpperCase()}
                              </p>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                ) : showManualSourcePreview && manualPreviewFile ? (
                  <div className="flex min-h-full min-w-full items-center justify-center">
                    <div className="inline-flex flex-col overflow-hidden rounded-sm border border-gray-300 bg-white shadow-xl">
                      <div className="flex items-center justify-between gap-3 border-b border-gray-200 bg-white px-3 py-2">
                        <div className="min-w-0">
                          <p className="truncate text-xs font-black text-gray-800">수동 절단선 조정</p>
                          <p className="mt-0.5 truncate text-[11px] font-medium text-gray-400">
                            대지를 클릭하면 {splitAxis === 'vertical' ? '가로 절단선' : '세로 절단선'}이 추가됩니다.
                          </p>
                        </div>
                        <span className="rounded bg-gray-100 px-2 py-0.5 text-[11px] font-bold text-gray-500">
                          {parsedManualCuts.values.length}개
                        </span>
                      </div>
                      <div
                        role="button"
                        tabIndex={0}
                        onClick={event => addManualCutFromPreview(event, manualPreviewFile)}
                        onKeyDown={event => {
                          if (event.key === 'Enter' || event.key === ' ') event.preventDefault();
                        }}
                        className="relative cursor-crosshair bg-white"
                        style={{
                          width: `${Math.round(Math.min(Math.max(manualPreviewFile.width || previewCanvasWidth, 220), 1200) * previewZoom / 100)}px`,
                        }}
                        title="클릭해서 절단선 추가"
                      >
                        <PreviewImage
                          source={manualPreviewFile.file}
                          alt={manualPreviewFile.file.name}
                          className="block h-auto w-full max-w-none object-contain"
                        />
                        {parsedManualCuts.values
                          .filter(cut => {
                            const axisLength = splitAxis === 'vertical' ? manualPreviewFile.height || 0 : manualPreviewFile.width || 0;
                            return cut > 0 && cut < axisLength;
                          })
                          .map(cut => {
                            const axisLength = splitAxis === 'vertical' ? manualPreviewFile.height || 1 : manualPreviewFile.width || 1;
                            const percent = (cut / axisLength) * 100;
                            return (
                              <button
                                key={cut}
                                type="button"
                                onClick={event => {
                                  event.stopPropagation();
                                  removeManualCut(cut);
                                }}
                                className={cn(
                                  'absolute z-10 text-left text-[10px] font-black text-violet-700',
                                  splitAxis === 'vertical'
                                    ? 'left-0 right-0 -translate-y-1/2 border-t-2 border-violet-500'
                                    : 'top-0 bottom-0 -translate-x-1/2 border-l-2 border-violet-500'
                                )}
                                style={
                                  splitAxis === 'vertical'
                                    ? { top: `${percent}%` }
                                    : { left: `${percent}%` }
                                }
                                title={`${cut}px 절단선 제거`}
                              >
                                <span
                                  className={cn(
                                    'inline-block rounded border border-violet-200 bg-white px-1.5 py-0.5 shadow-sm',
                                    splitAxis === 'vertical' ? 'ml-2 -mt-3' : 'ml-1 mt-2'
                                  )}
                                >
                                  {cut}px 삭제
                                </span>
                              </button>
                            );
                          })}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="flex h-full items-center justify-center">
                    <div className="flex min-h-[360px] w-[88%] max-w-4xl flex-col items-center justify-center rounded-sm border border-dashed border-gray-300 bg-white text-center shadow-sm">
                      <ImageDown className="h-8 w-8 text-gray-300" />
                      <p className="mt-3 text-sm font-bold text-gray-500">아직 표시할 결과가 없습니다.</p>
                      <p className="mt-1 text-xs font-medium text-gray-300">작업을 실행하면 이 대지에서 결과를 확대해서 볼 수 있습니다.</p>
                    </div>
                  </div>
                )}
              </div>
            </section>

            <section
              className={cn(
                'rounded-md border border-gray-100 2xl:col-start-1',
                errorMessage || statusMessage ? '2xl:row-start-3' : '2xl:row-start-2'
              )}
            >
              <div className="flex items-center justify-between border-b border-gray-100 px-4 py-3">
                <div>
                  <p className="text-sm font-black text-gray-900">업로드한 파일 목록</p>
                  <p className="mt-1 text-xs font-medium text-gray-400">
                    {activeMode === 'html'
                      ? 'HTML 입력을 분석해 이미지 링크를 수집합니다.'
                      : activeMode === 'stitch'
                        ? `${files.length}개 이미지 · 이 순서대로 위에서 아래로 이어붙입니다.`
                        : `${files.length}개 이미지`}
                  </p>
                  {activeMode !== 'html' && files.length > 0 && (
                    <div className="mt-1 flex items-center gap-2">
                      <p className="text-[11px] font-medium text-muted">순번을 더블클릭하면 원하는 위치로 이동합니다.</p>
                      {selectedFileIds.size > 0 && (
                        <span className="rounded-control bg-selected px-2 py-0.5 text-[10px] font-bold text-primary">
                          {selectedFileIds.size}개 선택
                        </span>
                      )}
                    </div>
                  )}
                </div>
                {files.length > 0 && activeMode !== 'html' && (
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        if (selectedFileIds.size === files.length) {
                          setSelectedFileIds(new Set());
                          setFileSelectionAnchorId(null);
                        } else {
                          setSelectedFileIds(new Set(files.map(item => item.id)));
                          setFileSelectionAnchorId(files[0]?.id || null);
                        }
                      }}
                      className="text-xs font-semibold text-secondary transition hover:text-primary"
                    >
                      {selectedFileIds.size === files.length ? '선택 해제' : '전체 선택'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (activeUploadMode) {
                          setFilesByMode(current => ({
                            ...current,
                            [activeUploadMode]: [],
                          }));
                        }
                        setSelectedFileIds(new Set());
                        setFileSelectionAnchorId(null);
                        setFileDraggingIds([]);
                        setFileDropTarget(null);
                        resetOutputs();
                      }}
                      className="text-xs font-semibold text-gray-400 transition hover:text-red-500"
                    >
                      전체 제거
                    </button>
                  </div>
                )}
              </div>

              {(activeMode === 'resize' || activeMode === 'stitch') && (
                <div className="px-4 pt-4">
                  <UploadZone
                    className="min-h-[116px] gap-2 bg-subtle p-3"
                    size="compact"
                    title="이미지를 더 추가하세요"
                    description="여러 파일을 한 번에 선택하거나 드래그할 수 있습니다."
                    actionLabel="파일 추가"
                    accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
                    multiple
                    onFiles={selectedFiles => void addFiles(selectedFiles)}
                  />
                </div>
              )}

              {activeMode === 'html' ? (
                <div className="px-4 py-6 text-sm font-medium text-gray-400">
                  HTML 파일 또는 붙여넣은 코드가 입력 파일 역할을 합니다.
                </div>
              ) : files.length > 0 ? (
                <ul className="max-h-[440px] divide-y divide-gray-100 overflow-y-auto">
                  {files.map((item, index) => {
                    const isSelected = selectedFileIds.has(item.id);
                    const isDragging = fileDraggingIds.includes(item.id);
                    const isDropTarget = fileDropTarget?.id === item.id && !isDragging;
                    const movingCount = isSelected ? selectedFileIds.size : 1;
                    const movingStart = isSelected && movingCount > 1
                      ? files.findIndex(file => selectedFileIds.has(file.id)) + 1
                      : index + 1;
                    const movingMaxStart = files.length - movingCount + 1;
                    return (
                    <li
                      key={item.id}
                      draggable
                      onClick={event => {
                        const target = event.target as HTMLElement;
                        if (target.closest('button, input, a')) return;
                        if (event.ctrlKey || event.metaKey || event.shiftKey) {
                          toggleFileSelection(item.id, event.shiftKey);
                        }
                      }}
                      onDragStart={event => {
                        const movingIds = isSelected
                          ? files.filter(file => selectedFileIds.has(file.id)).map(file => file.id)
                          : [item.id];
                        setFileDraggingIds(movingIds);
                        if (!isSelected) {
                          setSelectedFileIds(new Set([item.id]));
                          setFileSelectionAnchorId(item.id);
                        }
                        event.dataTransfer.effectAllowed = 'move';
                        event.dataTransfer.setData('text/plain', item.id);
                      }}
                      onDragOver={event => {
                        event.preventDefault();
                        if (event.dataTransfer.files.length > 0 || Array.from(event.dataTransfer.types).includes('Files')) {
                          event.dataTransfer.dropEffect = 'copy';
                          setFileDropTarget(null);
                          return;
                        }
                        event.dataTransfer.dropEffect = 'move';
                        if (fileDraggingIds.length > 0 && !fileDraggingIds.includes(item.id)) {
                          setFileDropTarget({ id: item.id, position: getDropInsertPosition(event) });
                        }
                      }}
                      onDragLeave={event => {
                        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                          setFileDropTarget(current => current?.id === item.id ? null : current);
                        }
                      }}
                      onDrop={event => {
                        event.preventDefault();
                        if (event.dataTransfer.files.length > 0) {
                          void addFiles(event.dataTransfer.files);
                          setFileDraggingIds([]);
                          setFileDropTarget(null);
                          return;
                        }
                        const position = fileDropTarget?.id === item.id ? fileDropTarget.position : getDropInsertPosition(event);
                        const fallbackId = event.dataTransfer.getData('text/plain');
                        reorderFiles(fileDraggingIds.length > 0 ? fileDraggingIds : [fallbackId], item.id, position);
                        setFileDraggingIds([]);
                        setFileDropTarget(null);
                      }}
                      onDragEnd={() => {
                        setFileDraggingIds([]);
                        setFileDropTarget(null);
                      }}
                      className={cn(
                        'relative grid grid-cols-[24px_32px_44px_minmax(0,1fr)] items-center gap-2 px-3 py-3 transition-all duration-150 ease-out sm:grid-cols-[28px_36px_52px_minmax(0,1fr)_auto] sm:gap-3 sm:px-4',
                        isDragging ? 'scale-[0.985] bg-slate-100/80 opacity-60' : 'hover:bg-slate-50/70',
                        isSelected && !isDragging ? 'bg-violet-50/60 ring-1 ring-inset ring-violet-200/70' : '',
                        isDropTarget ? 'bg-slate-50 shadow-inner' : ''
                      )}
                    >
                      {isDropTarget && (
                        <span
                          className={cn(
                            'pointer-events-none absolute left-3 right-3 z-20 h-1 rounded-full bg-slate-950 shadow-[0_0_0_3px_rgba(15,23,42,0.10)]',
                            fileDropTarget?.position === 'before' ? 'top-0 -translate-y-1/2' : 'bottom-0 translate-y-1/2'
                          )}
                        />
                      )}
                      <input
                        type="checkbox"
                        checked={isSelected}
                        draggable={false}
                        aria-label={`${item.file.name} 선택`}
                        className="size-4 accent-violet-600"
                        onChange={() => {}}
                        onClick={event => {
                          event.stopPropagation();
                          toggleFileSelection(item.id, event.shiftKey);
                        }}
                        onDragStart={event => event.preventDefault()}
                      />
                      <EditableOrderNumber
                        value={index + 1}
                        max={files.length - movingCount + 1}
                        itemLabel={movingCount > 1 ? `선택된 ${movingCount}개 파일` : item.file.name}
                        className="w-9"
                        onChange={position => moveFilesToPosition(item.id, position)}
                      />
                      <div className="flex size-11 items-center justify-center overflow-hidden rounded-md border border-gray-100 bg-gray-50 p-1 sm:size-12">
                        <PreviewImage source={item.file} alt={item.file.name} />
                      </div>
                      <div className="min-w-0">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="w-fit rounded-md bg-gray-100 px-2 py-1 text-[10px] font-black uppercase text-gray-500">
                            {item.extension}
                          </span>
                          <p className="truncate text-sm font-semibold text-gray-800">{item.file.name}</p>
                        </div>
                        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[11px] font-mono text-gray-400">
                          <span>{formatSize(item.file.size)}</span>
                          <span className={item.metadataError ? 'text-red-400' : ''}>
                            원본 {item.metadataError ? '읽기 실패' : item.width && item.height ? `${item.width} x ${item.height}` : '-'}
                          </span>
                          <span>예상 {expectedSizeLabel(item)}</span>
                        </div>
                      </div>
                      <div className="col-start-4 flex items-center justify-end gap-1 sm:col-auto">
                        {activeMode === 'stitch' && (
                          <>
                            <button
                              type="button"
                              onClick={() => moveFilesToPosition(item.id, movingStart - 1)}
                              disabled={movingStart <= 1}
                              title="위로 이동"
                              className={cn(
                                'rounded-md border border-gray-200 p-1.5 transition',
                                movingStart <= 1
                                  ? 'cursor-not-allowed text-gray-200'
                                  : 'text-gray-400 hover:bg-gray-50 hover:text-gray-900'
                              )}
                              aria-label={`${item.file.name} 위로 이동`}
                            >
                              <ArrowUp className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => moveFilesToPosition(item.id, movingStart + 1)}
                              disabled={movingStart >= movingMaxStart}
                              title="아래로 이동"
                              className={cn(
                                'rounded-md border border-gray-200 p-1.5 transition',
                                movingStart >= movingMaxStart
                                  ? 'cursor-not-allowed text-gray-200'
                                  : 'text-gray-400 hover:bg-gray-50 hover:text-gray-900'
                              )}
                              aria-label={`${item.file.name} 아래로 이동`}
                            >
                              <ArrowDown className="h-3.5 w-3.5" />
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={() => removeFile(item.id)}
                          className="rounded-md p-1.5 text-gray-300 transition hover:bg-red-50 hover:text-red-500"
                          aria-label={`${item.file.name} 제거`}
                          title="삭제"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </li>
                    );
                  })}
                </ul>
              ) : (
                <div className="px-4 py-6 text-sm font-medium text-gray-400">
                  추가된 이미지 파일이 없습니다.
                </div>
              )}
            </section>
          </div>
        </main>

          <aside className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-panel border border-border bg-panel-translucent shadow-panel max-[1799px]:h-[min(720px,75vh)] max-[1799px]:min-h-[420px]">
          <div className="shrink-0 border-b border-border px-5 py-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-extrabold text-primary">수정한 파일 목록</p>
                <p className="mt-1 text-xs font-medium text-muted">
                  결과를 확인한 뒤 필요한 파일만 다운로드합니다.
                </p>
              </div>
              {outputFiles.length > 0 && (
                <span className="rounded-md bg-emerald-50 px-2 py-1 text-xs font-bold text-emerald-700">
                  {outputFiles.length}개
                </span>
              )}
            </div>
          </div>

          <div className="grid min-h-0 flex-1 gap-4 overflow-y-auto overscroll-contain p-5">
            {outputLocation && (
              <div className="break-words rounded-md border border-emerald-100 bg-emerald-50 px-3 py-3 text-xs font-semibold leading-5 text-emerald-700">
                {outputLocation}
              </div>
            )}

            {resultWarning && (
              <div role="status" className="break-words rounded-md border border-amber-200 bg-amber-50 px-3 py-3 text-xs font-semibold leading-5 text-amber-800">
                {resultWarning}
              </div>
            )}

            {outputFiles.length > 0 ? (
              <>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setAllOutputsSelected(true)}
                    className={cn(secondaryButtonClassName, 'h-control-sm px-3 text-xs font-semibold')}
                  >
                    전체 선택
                  </button>
                  <button
                    type="button"
                    onClick={() => setAllOutputsSelected(false)}
                    className={cn(secondaryButtonClassName, 'h-control-sm px-3 text-xs font-semibold')}
                  >
                    선택 해제
                  </button>
                </div>

                <ul className="min-w-0 divide-y divide-gray-100 overflow-hidden rounded-md border border-gray-100">
                  {outputFiles.map(file => {
                    const canPreview = Boolean(file.blob && imageOutputPattern.test(file.fileName));
                    const previewing = activeMode === 'split' ? canPreview : selectedPreviewOutput?.id === file.id;
                    return (
                    <li
                      key={file.id}
                      className={cn(
                        'min-w-0 grid gap-3 overflow-hidden px-3 py-3 transition',
                        activeMode !== 'split' && previewing ? 'bg-gray-50' : ''
                      )}
                    >
                      <div className="flex items-start gap-3">
                        <input
                          type="checkbox"
                          checked={file.selected}
                          onChange={() => toggleOutput(file.id)}
                          className="mt-1 h-4 w-4 rounded border-gray-300"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            if (canPreview) setPreviewOutputId(file.id);
                          }}
                          disabled={!canPreview}
                          className={cn(
                            'min-w-0 flex-1 rounded-md text-left transition',
                            canPreview ? 'cursor-pointer hover:text-gray-950' : 'cursor-default'
                          )}
                          title={canPreview ? '중앙 대지에서 미리보기' : undefined}
                        >
                          <p className="truncate text-sm font-semibold text-gray-800">{file.displayName}</p>
                          <p className="mt-1 truncate text-[11px] font-mono text-gray-400">{file.fileName}</p>
                          <div className="mt-2 flex flex-wrap gap-2 text-[11px] font-mono text-gray-500">
                            {file.width && file.height && <span>{file.width} x {file.height}</span>}
                            <span>{formatSize(file.size)}</span>
                            {file.format && <span>{file.format.toUpperCase()}</span>}
                            {canPreview && (
                              <span>
                                {activeMode === 'split' ? '대지 포함' : previewing ? '대지 표시 중' : '대지 보기'}
                              </span>
                            )}
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => downloadOne(file)}
                          className={cn(secondaryButtonClassName, 'size-control-md p-2')}
                          aria-label={`${file.displayName} 다운로드`}
                        >
                          <Download className="h-4 w-4" />
                        </button>
                      </div>
                    </li>
                    );
                  })}
                </ul>

                <div className="grid gap-2">
                  <button
                    type="button"
                    onClick={() => void downloadSelected()}
                    disabled={selectedOutputs.length === 0}
                    className={cn(
                      'inline-flex h-control-md items-center justify-center gap-2 rounded-control border px-4 text-xs font-extrabold transition-colors duration-150',
                      selectedOutputs.length === 0
                        ? 'cursor-not-allowed border-disabled-border bg-disabled text-disabled-text'
                        : 'border-action bg-action text-on-action hover:border-action-hover hover:bg-action-hover'
                    )}
                  >
                    <Download className="h-4 w-4" />
                    선택 다운로드
                  </button>
                  <button
                    type="button"
                    onClick={() => void downloadAll()}
                    className={cn(secondaryButtonClassName, 'h-control-md gap-2 px-4 text-xs font-extrabold')}
                  >
                    <Download className="h-4 w-4" />
                    전체 한번에 다운로드
                  </button>
                </div>
              </>
            ) : (
              <div className="rounded-md border border-dashed border-gray-200 px-4 py-8 text-center">
                <Download className="mx-auto h-6 w-6 text-gray-300" />
                <p className="mt-3 text-sm font-semibold text-gray-500">아직 수정된 파일이 없습니다.</p>
                <p className="mt-1 text-xs font-medium text-gray-300">실행 후 결과가 이곳에 표시됩니다.</p>
              </div>
            )}

          </div>
        </aside>
      </StudioGrid>
        </>
      )}
    </div>
  );
}
