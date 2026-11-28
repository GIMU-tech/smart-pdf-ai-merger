import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { Download, Eye, Film, ImagePlus, Layers3, Loader2, Redo2, Save, ScanLine, Scissors, Sparkles, Undo2, Upload, X } from 'lucide-react';
import { StudioGrid } from '../../ui/layout/StudioGrid';
import { Button } from '../../ui/primitives/Button';
import { WorkspaceToolbar } from '../../ui/shell/WorkspaceToolbar';
import { FileWorkflowGate } from '../../ui/workflow/FileWorkflowGate';
import { NewWorkButton } from '../../ui/workflow/NewWorkButton';
import { hasGifWorkflowCompletionContext, type GifWorkHandoff } from '../home/gifWorkHandoff';
import { GifCanvasStage } from './components/GifCanvasStage';
import { GifPlaybackControls } from './components/GifPlaybackControls';
import { LayerMotionPanel } from './components/LayerMotionPanel';
import { MotionTimeline } from './components/MotionTimeline';
import { GifPresetPanel } from './components/GifPresetPanel';
import { GifPreviewCanvas } from './components/GifPreviewCanvas';
import { PdfPageNavigation } from './components/PdfPageNavigation';
import { PsdLayerList } from './components/PsdLayerList';
import { SceneLayerList } from './components/SceneLayerList';
import { gifProjectReducer, initialGifStudioState } from './model/gifProjectReducer';
import {
  commitEditHistory,
  createEditHistory,
  redoEditHistory,
  resetEditHistory,
  undoEditHistory,
} from './model/editHistory';
import { DEFAULT_GIF_PRESET, evaluatePreset, getPresetAvailability, GIF_PRESET_DEFINITIONS } from './model/presets';
import { LAYER_EFFECT_DEFINITIONS } from './model/layerEffects';
import { createLayerAnimationClip, duplicateAnimationClip, sceneHasDrawableRuntimeNode, selectGifFrameRenderMode } from './model/motionEditor';
import { createGifStudioProject, GIF_STUDIO_PROJECT_MAX_BYTES, parseGifStudioProject, serializeGifStudioProject } from './model/projectFile';
import type { GifWorkflowCompleteHandler } from './model/workflowCompletion';
import {
  selectionRectForCanvas,
  type GifEditSnapshot,
  type AnimationClip,
  type EffectParamValue,
  type GifStudioProjectFileV2,
  type LayerEffectId,
  type GifPresetId,
  type GifSelection,
  type PresetDirection,
  type PresetSourceFormat,
  type Rect,
  type SceneGraph,
} from './model/types';
import { renderPresetFrame } from './render/renderPresetFrame';
import { renderSceneFrame } from './render/renderSceneFrame';
import type { RuntimeSceneAssetStore } from './render/runtimeSceneAssetStore';
import { importAiEpsFile } from './utils/aiEpsImporter';
import { formatFileSize, hasAiOrEpsExtension, hasHtmlExtension, hasPsdExtension, hasSvgExtension, isPngFile } from './utils/fileType';
import { sanitizeHtmlFile } from './utils/htmlImporter';
import { useObjectUrl } from './utils/objectUrl';
import { hasPdfExtension, openPdfFile, renderPdfPage, type OpenedPdf } from './utils/pdfImporter';
import { importPsdFile } from './utils/psdImporter';
import { sanitizeSvgFile } from './utils/svgSanitizer';
import { VideoGifWorkspace } from './video/VideoGifWorkspace';
import { GifOutputSettingsPanel } from './output/GifOutputSettingsPanel';
import { DEFAULT_GIF_OUTPUT_SETTINGS, estimateGifOutput, formatByteSize, gifFrameTimeMs, lastGifFrameTimeMs, toDesignGifEncoderSettings, type GifOutputSettings } from './output/outputSettings';

export type { GifWorkflowCompletion } from './model/workflowCompletion';

function usePrefersReducedMotion() {
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );

  useEffect(() => {
    const mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    const updatePreference = () => setPrefersReducedMotion(mediaQuery.matches);
    updatePreference();
    mediaQuery.addEventListener('change', updatePreference);
    return () => mediaQuery.removeEventListener('change', updatePreference);
  }, []);

  return prefersReducedMotion;
}

function hasRenderableSelection(selection: Rect | null): selection is Rect {
  return Boolean(selection && selection.width > 0 && selection.height > 0);
}

function inferPresetSourceFormat(name: string, fallback: Exclude<PresetSourceFormat, 'ai' | 'eps'>): PresetSourceFormat {
  if (/\.ai$/i.test(name)) return 'ai';
  if (/\.eps$/i.test(name)) return 'eps';
  return fallback;
}

const GIF_EXPORT_FPS = 12;
const GIF_EXPORT_MAX_FRAMES = 60;
const GIF_EXPORT_WIDTH = 860;
const GIF_EXPORT_MAX_FRAME_BYTES = 8 * 1024 * 1024;
const GIF_EXPORT_MAX_UPLOAD_BYTES = 80 * 1024 * 1024;

const INITIAL_EDIT_SNAPSHOT: GifEditSnapshot = {
  selection: null,
  presetId: DEFAULT_GIF_PRESET.id,
  durationMs: DEFAULT_GIF_PRESET.defaultDurationMs,
  intensity: DEFAULT_GIF_PRESET.defaultParams.intensity,
  accentColor: DEFAULT_GIF_PRESET.defaultParams.accentColor,
  direction: DEFAULT_GIF_PRESET.defaultParams.direction,
  loopCount: 0,
};

type StudioEditState = {
  snapshot: GifEditSnapshot;
  project: GifStudioProjectFileV2 | null;
};

const INITIAL_STUDIO_EDIT_STATE: StudioEditState = {
  snapshot: INITIAL_EDIT_SNAPSHOT,
  project: null,
};

type GifExportStatus = {
  kind: 'idle' | 'rendering' | 'uploading' | 'success' | 'error' | 'canceled';
  message: string;
  progress: number;
};

type ElectronGifExportResponse = {
  success: boolean;
  canceled: boolean;
  path: string | null;
  error?: string;
  bytes?: number;
  width?: number;
  height?: number;
  frameCount?: number;
  durationMs?: number;
};

type ElectronGifExportApi = {
  isElectron?: () => boolean;
  gifExport?: (payload: {
    frames: ArrayBuffer[];
    suggestedName: string;
    options: {
      width: number;
      durationMs: number;
      loopCount: number;
      colors: number;
      dither: number;
      effort: number;
      delays: number[];
    };
  }) => Promise<ElectronGifExportResponse>;
};

function loadExportImage(url: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('내보낼 PNG 이미지를 다시 열 수 없습니다.'));
    image.src = url;
  });
}

function canvasToPng(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob) resolve(blob);
      else reject(new Error('PNG 프레임을 생성하지 못했습니다.'));
    }, 'image/png');
  });
}

function distributeFrameDelays(durationMs: number, frameCount: number) {
  return Array.from({ length: frameCount }, (_, index) => (
    Math.floor(((index + 1) * durationMs) / frameCount)
      - Math.floor((index * durationMs) / frameCount)
  ));
}

function throwIfExportAborted(signal: AbortSignal) {
  if (signal.aborted) throw signal.reason ?? new DOMException('GIF 내보내기를 취소했습니다.', 'AbortError');
}

function isAbortError(error: unknown) {
  return error instanceof DOMException && error.name === 'AbortError';
}

type DesignMotionWorkspaceProps = {
  active: boolean;
  initialWork: GifWorkHandoff | null;
  onInitialWorkAccepted: (requestId: string) => void;
  onWorkflowComplete?: GifWorkflowCompleteHandler;
};

function DesignMotionWorkspace({ active, initialWork, onInitialWorkAccepted, onWorkflowComplete }: DesignMotionWorkspaceProps) {
  const [state, dispatch] = useReducer(gifProjectReducer, initialGifStudioState);
  const [sourceFile, setSourceFile] = useState<File | null>(null);
  const [sourceRaster, setSourceRaster] = useState<Blob | null>(null);
  const [presetId, setPresetId] = useState<GifPresetId>(INITIAL_EDIT_SNAPSHOT.presetId);
  const [durationMs, setDurationMs] = useState(INITIAL_EDIT_SNAPSHOT.durationMs);
  const [intensity, setIntensity] = useState(INITIAL_EDIT_SNAPSHOT.intensity);
  const [accentColor, setAccentColor] = useState(INITIAL_EDIT_SNAPSHOT.accentColor);
  const [direction, setDirection] = useState<PresetDirection>(INITIAL_EDIT_SNAPSHOT.direction);
  const [loopCount, setLoopCount] = useState(INITIAL_EDIT_SNAPSHOT.loopCount);
  const [preparedEffectId, setPreparedEffectId] = useState<LayerEffectId | undefined>(undefined);
  const [currentTimeMs, setCurrentTimeMs] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isPdfPageRendering, setIsPdfPageRendering] = useState(false);
  const [exportStatus, setExportStatus] = useState<GifExportStatus>({ kind: 'idle', message: '', progress: 0 });
  const [layerFallbackWarnings, setLayerFallbackWarnings] = useState<string[]>([]);
  const [projectMessage, setProjectMessage] = useState<{ kind: 'success' | 'error' | 'info'; text: string } | null>(null);
  const currentTimeRef = useRef(0);
  const pdfDocumentRef = useRef<OpenedPdf['document'] | null>(null);
  const projectInputRef = useRef<HTMLInputElement>(null);
  const currentEditRef = useRef<GifEditSnapshot>(INITIAL_EDIT_SNAPSHOT);
  const currentStudioEditRef = useRef<StudioEditState>(INITIAL_STUDIO_EDIT_STATE);
  const editHistoryRef = useRef(createEditHistory(INITIAL_STUDIO_EDIT_STATE));
  const editGestureStartRef = useRef<StudioEditState | null>(null);
  const runtimeSceneAssetsRef = useRef<RuntimeSceneAssetStore | null>(null);
  const pendingHandoffRef = useRef<GifWorkHandoff | null>(null);
  const acceptedHandoffRequestRef = useRef<string | null>(null);
  const activeWorkflowRef = useRef<GifWorkHandoff | null>(null);
  const completedWorkflowRequestIdRef = useRef<string | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);
  const [, bumpHistoryRevision] = useReducer((revision: number) => revision + 1, 0);
  const imageUrl = useObjectUrl(sourceRaster ?? sourceFile);
  const prefersReducedMotion = usePrefersReducedMotion();
  const canvasSelection = state.source ? selectionRectForCanvas(state.selection, state.source) : null;
  const hasSelection = Boolean(state.source && hasRenderableSelection(canvasSelection));
  const targetContext = {
    selectionKind: state.selection?.kind ?? null,
    sourceFormat: state.source
      ? inferPresetSourceFormat(sourceFile?.name ?? state.source.name, state.source.kind)
      : null,
  };
  const selectedPresetAvailability = getPresetAvailability(presetId, targetContext);
  const sceneFallbackActive = Boolean(runtimeSceneAssetsRef.current?.getSceneFallbackAssetId());
  const layerSceneAvailable = Boolean(
    state.project
    && runtimeSceneAssetsRef.current
    && sceneHasDrawableRuntimeNode(state.project.scene, assetId => runtimeSceneAssetsRef.current?.has(assetId) ?? false),
  );
  const isLayerMode = Boolean(layerSceneAvailable && state.project?.editor.mode === 'layers');
  const canPreview = isLayerMode
    ? Boolean(state.project?.clips.length)
    : hasSelection && selectedPresetAvailability.supported;
  const outputSettings: GifOutputSettings = state.project ? {
    width: state.project.export.width,
    fps: state.project.export.frameRate,
    colors: state.project.export.colors,
    dither: state.project.export.dither,
    loopCount: state.project.export.loopCount,
    quality: state.project.export.quality,
    effort: state.project.export.effort,
    qualityPreset: state.project.export.qualityPreset,
  } : DEFAULT_GIF_OUTPUT_SETTINGS;
  const outputEstimate = useMemo(() => estimateGifOutput({
    sourceWidth: state.source?.width ?? 1,
    sourceHeight: state.source?.height ?? 1,
    durationMs,
    settings: outputSettings,
    maxWidth: GIF_EXPORT_WIDTH,
    maxFrames: GIF_EXPORT_MAX_FRAMES,
    maxDurationMs: 4_000,
  }), [durationMs, outputSettings.colors, outputSettings.dither, outputSettings.fps, outputSettings.loopCount, outputSettings.quality, outputSettings.width, state.source?.height, state.source?.width]);

  useEffect(() => () => {
    exportAbortRef.current?.abort();
    runtimeSceneAssetsRef.current?.clear();
  }, []);

  useEffect(() => {
    if (!active) setIsPlaying(false);
  }, [active]);

  const seekTo = useCallback((timeMs: number) => {
    const nextTime = Math.max(0, Math.min(durationMs, timeMs));
    currentTimeRef.current = nextTime;
    setCurrentTimeMs(nextTime);
    const edit = currentStudioEditRef.current;
    if (edit.project) currentStudioEditRef.current = {
      ...edit,
      project: { ...edit.project, playback: { ...edit.project.playback, currentTimeMs: nextTime } },
    };
  }, [durationMs]);

  const resetPlayback = useCallback(() => {
    currentTimeRef.current = 0;
    setCurrentTimeMs(0);
    setIsPlaying(false);
    const edit = currentStudioEditRef.current;
    if (edit.project) currentStudioEditRef.current = {
      ...edit,
      project: { ...edit.project, playback: { ...edit.project.playback, currentTimeMs: 0 } },
    };
  }, []);

  const applyStudioEdit = useCallback((edit: StudioEditState) => {
    currentStudioEditRef.current = edit;
    currentEditRef.current = edit.snapshot;
    if (edit.project) dispatch({ type: 'project-loaded', project: edit.project });
    else {
      dispatch({ type: 'project-cleared' });
      dispatch({ type: 'selection-changed', selection: edit.snapshot.selection });
    }
    const snapshot = edit.snapshot;
    setPresetId(snapshot.presetId);
    setDurationMs(snapshot.durationMs);
    setIntensity(snapshot.intensity);
    setAccentColor(snapshot.accentColor);
    setDirection(snapshot.direction);
    setLoopCount(snapshot.loopCount);
  }, []);

  const applyEditSnapshot = useCallback((snapshot: GifEditSnapshot) => {
    const project = currentStudioEditRef.current.project
      ? { ...currentStudioEditRef.current.project, snapshot }
      : null;
    applyStudioEdit({ snapshot, project });
  }, [applyStudioEdit]);

  const commitEditSnapshot = useCallback((snapshot: GifEditSnapshot) => {
    const project = currentStudioEditRef.current.project
      ? { ...currentStudioEditRef.current.project, snapshot }
      : null;
    const nextHistory = commitEditHistory(editHistoryRef.current, { snapshot, project });
    editHistoryRef.current = nextHistory;
    applyStudioEdit(nextHistory.present);
    bumpHistoryRevision();
  }, [applyStudioEdit]);

  const commitProject = useCallback((project: GifStudioProjectFileV2) => {
    const edit = { snapshot: project.snapshot, project };
    if (editGestureStartRef.current) applyStudioEdit(edit);
    else {
      editHistoryRef.current = commitEditHistory(editHistoryRef.current, edit);
      applyStudioEdit(editHistoryRef.current.present);
      bumpHistoryRevision();
    }
  }, [applyStudioEdit]);

  const prepareHandoffProject = useCallback((project: GifStudioProjectFileV2) => {
    const handoff = pendingHandoffRef.current;
    if (!handoff) return project;
    pendingHandoffRef.current = null;
    const settings = handoff.settings;
    setPreparedEffectId(settings.effectId);
    let next: GifStudioProjectFileV2 = {
      ...project,
      snapshot: {
        ...project.snapshot,
        presetId: settings.presetId ?? project.snapshot.presetId,
        durationMs: settings.durationMs ?? project.snapshot.durationMs,
        loopCount: settings.loopCount === undefined ? project.snapshot.loopCount : Math.min(3, settings.loopCount),
      },
      playback: {
        ...project.playback,
        durationMs: settings.durationMs ?? project.playback.durationMs,
        loop: settings.loopCount === undefined ? project.playback.loop : settings.loopCount !== 1,
      },
      export: {
        ...project.export,
        width: settings.width ?? project.export.width,
        frameRate: settings.fps ?? project.export.frameRate,
        loopCount: settings.loopCount ?? project.export.loopCount,
      },
    };
    next.export.height = Math.max(2, Math.floor((project.source.height * next.export.width / Math.max(1, project.source.width)) / 2) * 2);

    const target = settings.targetLayer?.trim().toLocaleLowerCase();
    const assetById = new Map(next.scene.assets.map(asset => [asset.id, asset]));
    const matchingNodes = target ? next.scene.nodes.filter(node => {
      if (!node.assetId) return false;
      const asset = assetById.get(node.assetId);
      const runtime = asset?.source.kind === 'runtime' ? asset.source : null;
      if (!runtime || runtime.fallback || (runtime.role !== 'layer' && runtime.role !== 'element')) return false;
      return [node.id, node.assetId, runtime.label]
        .some(value => value?.trim().toLocaleLowerCase() === target);
    }) : [];

    if (matchingNodes.length === 1) {
      const selectedNodeId = matchingNodes[0].id;
      next = { ...next, editor: { ...next.editor, mode: 'layers', selectedNodeIds: [selectedNodeId] } };
      if (settings.effectId) {
        const definition = LAYER_EFFECT_DEFINITIONS.find(candidate => candidate.id === settings.effectId);
        if (definition) {
          const projectDuration = Math.max(next.playback.durationMs, settings.durationMs ?? definition.defaultDurationMs);
          const clip = createLayerAnimationClip(
            settings.effectId,
            [selectedNodeId],
            0,
            settings.durationMs ?? definition.defaultDurationMs,
            projectDuration,
          );
          clip.params = {
            ...clip.params,
            ...(settings.effectId === 'count-up' ? {
              ...(settings.countFrom === undefined ? {} : { start: settings.countFrom }),
              ...(settings.countTo === undefined ? {} : { end: settings.countTo }),
              ...(settings.prefix === undefined ? {} : { prefix: settings.prefix }),
              ...(settings.suffix === undefined ? {} : { suffix: settings.suffix }),
            } : {}),
          };
          next = {
            ...next,
            clips: [...next.clips, clip],
            playback: { ...next.playback, durationMs: projectDuration },
            editor: { ...next.editor, selectedClipId: clip.id },
          };
          setProjectMessage({ kind: 'info', text: `‘${settings.targetLayer}’ 레이어와 ${definition.label} 설정을 준비했습니다. 대상과 타임라인을 직접 확인해주세요.` });
        }
      } else {
        setProjectMessage({ kind: 'info', text: `‘${settings.targetLayer}’ 레이어를 선택했습니다. 적용할 레이어 모션을 직접 선택해주세요.` });
      }
    } else if (settings.effectId || settings.targetLayer) {
      setProjectMessage({
        kind: 'info',
        text: matchingNodes.length > 1
          ? `‘${settings.targetLayer}’와 같은 레이어가 여러 개입니다. 대상 레이어를 하나 직접 선택해주세요.`
          : '대상 레이어를 확정하지 못했습니다. 레이어를 직접 선택한 뒤 준비된 효과를 적용해주세요.',
      });
    } else if (settings.presetId) {
      setProjectMessage({ kind: 'info', text: '영역 프리셋과 출력 설정을 준비했습니다. 효과를 적용할 영역을 직접 선택해주세요.' });
    } else {
      setProjectMessage({ kind: 'info', text: '출력 설정을 준비했습니다. GIF로 만들 영역 또는 레이어를 직접 선택해주세요.' });
    }
    return next;
  }, []);

  const updateEditSnapshot = useCallback((patch: Partial<GifEditSnapshot>) => {
    const next = { ...currentEditRef.current, ...patch };
    if (editGestureStartRef.current) applyEditSnapshot(next);
    else commitEditSnapshot(next);
  }, [applyEditSnapshot, commitEditSnapshot]);

  const beginEditGesture = useCallback(() => {
    if (!editGestureStartRef.current) editGestureStartRef.current = currentStudioEditRef.current;
  }, []);

  const finishEditGesture = useCallback(() => {
    if (!editGestureStartRef.current) return;
    editGestureStartRef.current = null;
    editHistoryRef.current = commitEditHistory(editHistoryRef.current, currentStudioEditRef.current);
    bumpHistoryRevision();
  }, []);

  const resetHistoryForSourceChange = useCallback(() => {
    editGestureStartRef.current = null;
    const snapshot = { ...currentEditRef.current, selection: null };
    const next: StudioEditState = { snapshot, project: null };
    editHistoryRef.current = resetEditHistory(next);
    applyStudioEdit(next);
    setLayerFallbackWarnings([]);
    setProjectMessage(null);
    bumpHistoryRevision();
  }, [applyStudioEdit]);

  const installImportedScene = useCallback((source: NonNullable<typeof state.source>, scene: SceneGraph, assets: RuntimeSceneAssetStore, warnings: readonly string[] = []) => {
    runtimeSceneAssetsRef.current?.clear();
    runtimeSceneAssetsRef.current = assets;
    const base = createGifStudioProject(source, INITIAL_EDIT_SNAPSHOT);
    const project: GifStudioProjectFileV2 = prepareHandoffProject({
      ...base,
      scene,
      editor: {
        mode: assets.getSceneFallbackAssetId() === null && sceneHasDrawableRuntimeNode(scene, assetId => assets.has(assetId)) ? 'layers' : 'regions',
        selectedNodeIds: [],
        selectedClipId: null,
      },
    });
    const edit = { snapshot: project.snapshot, project };
    setLayerFallbackWarnings([...warnings]);
    editHistoryRef.current = resetEditHistory(edit);
    applyStudioEdit(edit);
    bumpHistoryRevision();
  }, [applyStudioEdit, prepareHandoffProject]);

  const installRegionProject = useCallback((source: NonNullable<typeof state.source>) => {
    const snapshot = { ...currentEditRef.current, selection: null };
    const project = prepareHandoffProject(createGifStudioProject(source, snapshot));
    project.editor = { mode: 'regions', selectedNodeIds: [], selectedClipId: null };
    project.scene = { assets: [], nodes: [] };
    project.clips = [];
    const edit = { snapshot: project.snapshot, project };
    setLayerFallbackWarnings([]);
    editHistoryRef.current = resetEditHistory(edit);
    applyStudioEdit(edit);
    bumpHistoryRevision();
  }, [applyStudioEdit, prepareHandoffProject]);

  const performUndo = useCallback(() => {
    finishEditGesture();
    const nextHistory = undoEditHistory(editHistoryRef.current);
    if (nextHistory === editHistoryRef.current) return;
    editHistoryRef.current = nextHistory;
    applyStudioEdit(nextHistory.present);
    resetPlayback();
    setExportStatus({ kind: 'idle', message: '', progress: 0 });
    setProjectMessage(null);
    bumpHistoryRevision();
  }, [applyStudioEdit, finishEditGesture, resetPlayback]);

  const performRedo = useCallback(() => {
    finishEditGesture();
    const nextHistory = redoEditHistory(editHistoryRef.current);
    if (nextHistory === editHistoryRef.current) return;
    editHistoryRef.current = nextHistory;
    applyStudioEdit(nextHistory.present);
    resetPlayback();
    setExportStatus({ kind: 'idle', message: '', progress: 0 });
    setProjectMessage(null);
    bumpHistoryRevision();
  }, [applyStudioEdit, finishEditGesture, resetPlayback]);

  useEffect(() => {
    const handleHistoryShortcut = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== 'z') return;
      event.preventDefault();
      if (event.shiftKey) performRedo();
      else performUndo();
    };
    window.addEventListener('keydown', handleHistoryShortcut);
    return () => window.removeEventListener('keydown', handleHistoryShortcut);
  }, [performRedo, performUndo]);

  const releasePdfDocument = useCallback(() => {
    const document = pdfDocumentRef.current;
    pdfDocumentRef.current = null;
    if (document) void document.destroy().catch(() => undefined);
  }, []);

  useEffect(() => () => releasePdfDocument(), [releasePdfDocument]);

  useEffect(() => {
    if (!sourceFile || !imageUrl || !sourceFile.name.toLowerCase().endsWith('.png')) return;
    const image = new Image();
    let cancelled = false;

    image.onload = () => {
      if (cancelled) return;
      const source = {
          id: crypto.randomUUID(),
          kind: 'png',
          name: sourceFile.name,
          size: sourceFile.size,
          width: image.naturalWidth,
          height: image.naturalHeight,
          coordinateOrigin: { x: 0, y: 0 },
        } as const;
      dispatch({ type: 'import-succeeded', source });
      installRegionProject(source);
    };
    image.onerror = () => {
      if (!cancelled) {
        dispatch({ type: 'import-failed', message: 'PNG 이미지를 열 수 없습니다. 파일이 손상되지 않았는지 확인해 주세요.' });
        setSourceFile(null);
        pendingHandoffRef.current = null;
      }
    };
    image.src = imageUrl;

    return () => {
      cancelled = true;
      image.src = '';
    };
  }, [imageUrl, installRegionProject, sourceFile]);

  useEffect(() => {
    if (!isPlaying || prefersReducedMotion || !canPreview) return;

    let animationFrameId = 0;
    const playbackStart = performance.now();
    const startTime = currentTimeRef.current >= durationMs ? 0 : currentTimeRef.current;

    const renderNextFrame = (now: number) => {
      const nextTime = (startTime + now - playbackStart) % durationMs;
      currentTimeRef.current = nextTime;
      setCurrentTimeMs(nextTime);
      const edit = currentStudioEditRef.current;
      if (edit.project) currentStudioEditRef.current = {
        ...edit,
        project: { ...edit.project, playback: { ...edit.project.playback, currentTimeMs: nextTime } },
      };
      animationFrameId = requestAnimationFrame(renderNextFrame);
    };

    animationFrameId = requestAnimationFrame(renderNextFrame);
    return () => cancelAnimationFrame(animationFrameId);
  }, [canPreview, durationMs, isPlaying, prefersReducedMotion]);

  useEffect(() => {
    if (prefersReducedMotion || !canPreview) setIsPlaying(false);
  }, [canPreview, prefersReducedMotion]);

  const handleFileSelected = async (file: File, workflowHandoff: GifWorkHandoff | null = null) => {
    pendingHandoffRef.current = workflowHandoff;
    activeWorkflowRef.current = workflowHandoff;
    try {
      resetPlayback();
      setExportStatus({ kind: 'idle', message: '', progress: 0 });
      setIsPdfPageRendering(false);
      releasePdfDocument();
      runtimeSceneAssetsRef.current?.clear();
      runtimeSceneAssetsRef.current = null;
      setSourceFile(null);
      setSourceRaster(null);
      resetHistoryForSourceChange();
      dispatch({ type: 'import-started' });
      if (hasAiOrEpsExtension(file)) {
        const imported = await importAiEpsFile(file);
        const opened = await openPdfFile(imported.pdfFile);
        pdfDocumentRef.current = opened.document;
        try {
          const rendered = await renderPdfPage(opened.document, file, 1);
          setSourceFile(file);
          setSourceRaster(rendered.blob);
          dispatch({ type: 'import-succeeded', source: rendered.source });
          installRegionProject(rendered.source);
        } catch (error) {
          releasePdfDocument();
          throw error;
        }
        return;
      }
      if (hasPdfExtension(file)) {
        const opened = await openPdfFile(file);
        pdfDocumentRef.current = opened.document;
        try {
          const rendered = await renderPdfPage(opened.document, file, 1);
          setSourceFile(file);
          setSourceRaster(rendered.blob);
          dispatch({ type: 'import-succeeded', source: rendered.source });
          installRegionProject(rendered.source);
        } catch (error) {
          releasePdfDocument();
          throw error;
        }
        return;
      }
      if (hasPsdExtension(file)) {
        const imported = await importPsdFile(file);
        setSourceFile(file);
        setSourceRaster(imported.previewBlob);
        dispatch({ type: 'import-succeeded', source: imported.source });
        installImportedScene(imported.source, imported.scene, imported.runtimeAssets);
        return;
      }
      if (hasSvgExtension(file)) {
        const imported = await sanitizeSvgFile(file);
        setSourceFile(imported.file);
        dispatch({ type: 'import-succeeded', source: imported.source });
        installImportedScene(imported.source, imported.scene, imported.runtimeAssets, imported.warnings);
        return;
      }
      if (hasHtmlExtension(file)) {
        const imported = await sanitizeHtmlFile(file);
        setSourceFile(file);
        setSourceRaster(imported.renderBlob);
        dispatch({ type: 'import-succeeded', source: imported.source });
        installImportedScene(imported.source, imported.scene, imported.runtimeAssets, imported.warnings);
        return;
      }
      if (!(await isPngFile(file))) {
        pendingHandoffRef.current = null;
        activeWorkflowRef.current = null;
        dispatch({ type: 'import-failed', message: '확장자와 파일 내용이 일치하는 PNG, SVG, PSD, PDF, AI, EPS 또는 HTML만 업로드할 수 있습니다.' });
        return;
      }
      setSourceFile(file);
    } catch (error) {
      pendingHandoffRef.current = null;
      activeWorkflowRef.current = null;
      setSourceFile(null);
      setSourceRaster(null);
      dispatch({
        type: 'import-failed',
        message: error instanceof Error ? error.message : '파일 형식을 확인할 수 없습니다. 다른 PNG, SVG, PSD, PDF, AI, EPS 또는 HTML을 선택해 주세요.',
      });
    }
  };

  const handlePdfPageChange = async (pageNumber: number) => {
    if (
      state.source?.kind !== 'pdf'
      || !sourceFile
      || !pdfDocumentRef.current
      || isPdfPageRendering
      || pageNumber === state.source.currentPage
    ) return;

    resetPlayback();
    setExportStatus({ kind: 'idle', message: '', progress: 0 });
    resetHistoryForSourceChange();
    setIsPdfPageRendering(true);
    try {
      const rendered = await renderPdfPage(pdfDocumentRef.current, sourceFile, pageNumber);
      setSourceRaster(rendered.blob);
      dispatch({ type: 'import-succeeded', source: rendered.source });
      installRegionProject(rendered.source);
    } catch (error) {
      dispatch({
        type: 'import-failed',
        message: error instanceof Error ? error.message : `PDF ${pageNumber}페이지를 열 수 없습니다.`,
      });
    } finally {
      setIsPdfPageRendering(false);
    }
  };

  const resetStudio = () => {
    pendingHandoffRef.current = null;
    activeWorkflowRef.current = null;
    exportAbortRef.current?.abort();
    releasePdfDocument();
    runtimeSceneAssetsRef.current?.clear();
    runtimeSceneAssetsRef.current = null;
    setSourceFile(null);
    setSourceRaster(null);
    setPreparedEffectId(undefined);
    setIsPdfPageRendering(false);
    resetPlayback();
    setExportStatus({ kind: 'idle', message: '', progress: 0 });
    resetHistoryForSourceChange();
    dispatch({ type: 'reset' });
  };

  const handleSelectionChange = (selection: GifSelection | null) => {
    resetPlayback();
    setExportStatus({ kind: 'idle', message: '', progress: 0 });
    updateEditSnapshot({ selection });
  };

  const handlePresetChange = (nextPresetId: GifPresetId) => {
    const preset = GIF_PRESET_DEFINITIONS.find(candidate => candidate.id === nextPresetId);
    if (!preset || !getPresetAvailability(nextPresetId, targetContext).supported) return;
    commitEditSnapshot({
      ...currentEditRef.current,
      presetId: nextPresetId,
      durationMs: preset.defaultDurationMs,
      intensity: preset.defaultParams.intensity,
      accentColor: preset.defaultParams.accentColor,
      direction: preset.defaultParams.direction,
    });
    resetPlayback();
    setExportStatus({ kind: 'idle', message: '', progress: 0 });
  };

  const handleDurationChange = (nextDurationMs: number) => {
    const clampedDuration = Math.max(600, Math.min(4000, nextDurationMs));
    updateEditSnapshot({ durationMs: clampedDuration });
    if (currentTimeRef.current > clampedDuration) {
      currentTimeRef.current = clampedDuration;
      setCurrentTimeMs(clampedDuration);
    }
  };

  const handleSaveProject = () => {
    if (!state.source) return;
    try {
      finishEditGesture();
      const value = currentStudioEditRef.current.project
        ? { ...currentStudioEditRef.current.project, snapshot: currentEditRef.current }
        : currentEditRef.current;
      const json = serializeGifStudioProject(state.source, value);
      const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      const baseName = state.source.name.replace(/\.(?:png|svg|psd|pdf|ai|eps)$/i, '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_') || 'motion';
      anchor.href = url;
      anchor.download = `${baseName}.gifstudio.json`;
      anchor.click();
      URL.revokeObjectURL(url);
      setProjectMessage({ kind: 'success', text: '프로젝트 설정을 저장했습니다.' });
    } catch (error) {
      setProjectMessage({ kind: 'error', text: error instanceof Error ? error.message : '프로젝트 설정을 저장하지 못했습니다.' });
    }
  };

  const handleLoadProject = async (file: File) => {
    if (!state.source) return;
    try {
      if (file.size > GIF_STUDIO_PROJECT_MAX_BYTES) throw new Error('프로젝트 JSON은 256KB 이하여야 합니다.');
      const json = await file.text();
      const project = parseGifStudioProject(json, state.source);
      finishEditGesture();
      editHistoryRef.current = commitEditHistory(editHistoryRef.current, { snapshot: project.snapshot, project });
      applyStudioEdit(editHistoryRef.current.present);
      seekTo(project.playback.currentTimeMs);
      setExportStatus({ kind: 'idle', message: '', progress: 0 });
      setProjectMessage({ kind: 'success', text: '현재 원본에 프로젝트 설정을 적용했습니다.' });
    } catch (error) {
      setProjectMessage({ kind: 'error', text: error instanceof Error ? error.message : '프로젝트 설정을 불러오지 못했습니다.' });
    }
  };

  const progress = durationMs > 0 ? currentTimeMs / durationMs : 0;
  const isExporting = exportStatus.kind === 'rendering' || exportStatus.kind === 'uploading';
  const isElectronRuntime = typeof window !== 'undefined'
    && Boolean((window as unknown as { electronAPI?: ElectronGifExportApi }).electronAPI?.isElectron?.());
  const canCancelExport = isExporting && (!isElectronRuntime || exportStatus.kind === 'rendering');
  const canUndo = editHistoryRef.current.past.length > 0;
  const canRedo = editHistoryRef.current.future.length > 0;

  const cancelExport = useCallback(() => {
    exportAbortRef.current?.abort();
  }, []);

  const completeWorkflowExport = useCallback((blob: Blob, name: string) => {
    const handoff = activeWorkflowRef.current;
    if (!hasGifWorkflowCompletionContext(handoff)
      || !onWorkflowComplete
      || completedWorkflowRequestIdRef.current === handoff.requestId) return;
    onWorkflowComplete({
      workflowId: handoff.workflowId,
      stepId: handoff.stepId,
      completionSignal: handoff.completionSignal,
      mode: 'design',
      artifacts: [{ name, blob, mimeType: 'image/gif' }],
    });
    completedWorkflowRequestIdRef.current = handoff.requestId;
  }, [onWorkflowComplete]);

  const handleExportGif = async () => {
    if (!state.source || !imageUrl || isExporting || exportAbortRef.current) return;
    const currentProject = currentStudioEditRef.current.project;
    const currentLayerAssets = runtimeSceneAssetsRef.current;
    const renderMode = selectGifFrameRenderMode({
      layerMode: isLayerMode,
      sceneReady: Boolean(currentProject && currentLayerAssets && currentProject.clips.length > 0),
      regionReady: hasRenderableSelection(canvasSelection),
    });
    if (!renderMode) return;
    const layerProject = renderMode === 'scene' ? currentProject : null;
    const layerAssets = renderMode === 'scene' ? currentLayerAssets : null;
    const regionSelection = renderMode === 'region' && hasRenderableSelection(canvasSelection) ? canvasSelection : null;

    setIsPlaying(false);
    const controller = new AbortController();
    exportAbortRef.current = controller;
    const { signal } = controller;
    setExportStatus({ kind: 'rendering', message: 'GIF 프레임 준비 중', progress: 0 });
    try {
      throwIfExportAborted(signal);
      if (outputEstimate.violations.length) throw new Error(outputEstimate.violations[0]);
      const exportFps = outputSettings.fps;
      const encoderSettings = toDesignGifEncoderSettings(outputSettings);
      const frameCount = outputEstimate.frameCount;
      const delays = distributeFrameDelays(durationMs, frameCount);
      const outputWidth = outputEstimate.width;
      const outputHeight = outputEstimate.height;
      const scale = outputWidth / state.source.width;
      const exportSelection = regionSelection ? {
        x: regionSelection.x * scale,
        y: regionSelection.y * scale,
        width: regionSelection.width * scale,
        height: regionSelection.height * scale,
      } : null;
      const image = layerProject ? null : await loadExportImage(imageUrl);
      throwIfExportAborted(signal);
      const canvas = document.createElement('canvas');
      canvas.width = outputWidth;
      canvas.height = outputHeight;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('브라우저에서 GIF 프레임 캔버스를 만들 수 없습니다.');
      const sceneCanvas = layerProject ? document.createElement('canvas') : null;
      if (sceneCanvas) {
        sceneCanvas.width = state.source.width;
        sceneCanvas.height = state.source.height;
      }
      const sceneContext = sceneCanvas?.getContext('2d') ?? null;
      if (layerProject && !sceneContext) throw new Error('브라우저에서 레이어 장면 캔버스를 만들 수 없습니다.');

      const frameBlobs: Blob[] = [];
      let totalBytes = 0;
      for (let index = 0; index < frameCount; index += 1) {
        throwIfExportAborted(signal);
        const frameTimeMs = gifFrameTimeMs(durationMs, frameCount, index);
        const frameProgress = frameTimeMs / Math.max(1, durationMs);
        if (layerProject && layerAssets && sceneCanvas && sceneContext) {
          await renderSceneFrame(
            sceneContext,
            layerProject.scene,
            layerProject.clips,
            frameTimeMs,
            layerAssets,
            state.source.width,
            state.source.height,
            {},
            layerProject.export.backgroundColor,
            { ignoreSceneFallback: true },
          );
          context.clearRect(0, 0, outputWidth, outputHeight);
          context.drawImage(sceneCanvas, 0, 0, outputWidth, outputHeight);
        } else if (image && exportSelection) {
          const frame = evaluatePreset(presetId, frameProgress, exportSelection, { intensity, accentColor, direction });
          renderPresetFrame(context, image, outputWidth, outputHeight, frame);
        }
        const blob = await canvasToPng(canvas);
        throwIfExportAborted(signal);
        if (blob.size > GIF_EXPORT_MAX_FRAME_BYTES) {
          throw new Error('생성된 PNG 프레임이 8MB 제한을 초과했습니다.');
        }
        totalBytes += blob.size;
        if (totalBytes > GIF_EXPORT_MAX_UPLOAD_BYTES) {
          throw new Error('생성된 PNG 프레임 전체가 80MB 제한을 초과했습니다.');
        }
        frameBlobs.push(blob);
        setExportStatus({
          kind: 'rendering',
          message: `PNG 프레임 생성 중 ${index + 1}/${frameCount}`,
          progress: Math.round(((index + 1) / frameCount) * 85),
        });
      }

      const baseName = state.source.name.replace(/\.(?:png|svg|psd|pdf|ai|eps)$/i, '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_') || 'motion';
      const electronApi = (window as unknown as { electronAPI?: ElectronGifExportApi }).electronAPI;
      if (electronApi?.isElectron?.()) {
        if (!electronApi.gifExport) {
          throw new Error('Electron GIF 저장 API를 사용할 수 없습니다.');
        }
        throwIfExportAborted(signal);
        setExportStatus({ kind: 'uploading', message: '앱에서 GIF 인코딩 중', progress: 92 });
        const result = await electronApi.gifExport({
          frames: await Promise.all(frameBlobs.map(blob => blob.arrayBuffer())),
          suggestedName: `${baseName}-motion.gif`,
          options: {
            width: outputWidth,
            durationMs,
            loopCount: encoderSettings.loopCount,
            colors: encoderSettings.colors,
            dither: encoderSettings.dither,
            effort: encoderSettings.effort,
            delays,
          },
        });
        if (!result.success) {
          throw new Error(result.error || 'Electron GIF 저장에 실패했습니다.');
        }
        if (result.canceled) {
          setExportStatus({ kind: 'canceled', message: 'GIF 저장을 취소했습니다.', progress: 0 });
          return;
        }
        setExportStatus({
          kind: 'success',
          message: `${result.width ?? outputWidth} × ${result.height ?? outputHeight}px · ${result.frameCount ?? frameCount}프레임 · ${formatByteSize(result.bytes ?? 0)} GIF를 저장했습니다. ${result.path ?? ''}`.trim(),
          progress: 100,
        });
        return;
      }

      const formData = new FormData();
      frameBlobs.forEach((blob, index) => {
        formData.append('frames', blob, `frame-${String(index).padStart(3, '0')}.png`);
      });
      formData.append('options', JSON.stringify({
        width: outputWidth,
        fps: exportFps,
        durationMs,
        loopCount: encoderSettings.loopCount,
        colors: encoderSettings.colors,
        dither: encoderSettings.dither,
        effort: encoderSettings.effort,
        delays,
      }));

      setExportStatus({ kind: 'uploading', message: '서버에서 GIF 인코딩 중', progress: 92 });
      const response = await fetch('/gif-export', { method: 'POST', body: formData, signal });
      if (!response.ok) {
        let message = 'GIF 내보내기에 실패했습니다.';
        try {
          const payload = await response.json() as { error?: string };
          if (payload.error) message = payload.error;
        } catch (_) {}
        throw new Error(message);
      }

      const gifBlob = await response.blob();
      throwIfExportAborted(signal);
      const signature = new TextDecoder('ascii').decode(await gifBlob.slice(0, 6).arrayBuffer());
      if (gifBlob.size === 0 || (signature !== 'GIF87a' && signature !== 'GIF89a')) {
        throw new Error('서버 응답이 올바른 GIF 파일이 아닙니다.');
      }

      const downloadUrl = URL.createObjectURL(gifBlob);
      const anchor = document.createElement('a');
      anchor.href = downloadUrl;
      const fileName = `${baseName}-motion.gif`;
      anchor.download = fileName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);

      setExportStatus({
        kind: 'success',
        message: `${outputWidth} × ${outputHeight}px · ${frameCount}프레임 · ${formatByteSize(gifBlob.size)} GIF를 다운로드했습니다.`,
        progress: 100,
      });
      completeWorkflowExport(gifBlob, fileName);
    } catch (error) {
      if (isAbortError(error)) setExportStatus({ kind: 'canceled', message: 'GIF 내보내기를 취소했습니다.', progress: 0 });
      else setExportStatus({
          kind: 'error',
          message: error instanceof Error ? error.message : 'GIF 내보내기에 실패했습니다.',
          progress: 0,
        });
    } finally {
      if (exportAbortRef.current === controller) exportAbortRef.current = null;
    }
  };

  const updateLayerProject = (updater: (project: GifStudioProjectFileV2) => GifStudioProjectFileV2) => {
    const project = currentStudioEditRef.current.project;
    if (!project) return;
    commitProject(updater(project));
    setExportStatus({ kind: 'idle', message: '', progress: 0 });
  };

  const handleOutputSettingsChange = (settings: GifOutputSettings) => {
    const snapshotLoopCount = Number.isInteger(settings.loopCount) && settings.loopCount >= 0
      ? Math.min(3, settings.loopCount)
      : currentEditRef.current.loopCount;
    updateLayerProject(project => ({
      ...project,
      export: { ...project.export, width: settings.width, height: Math.max(2, Math.floor((project.source.height * settings.width / Math.max(1, project.source.width)) / 2) * 2), frameRate: settings.fps, loopCount: settings.loopCount, colors: settings.colors, dither: settings.dither, quality: settings.quality, effort: settings.effort, qualityPreset: settings.qualityPreset },
      snapshot: { ...project.snapshot, loopCount: snapshotLoopCount },
    }));
    setLoopCount(snapshotLoopCount);
  };

  const handleExportPngFrame = async (timeMs: number, suffix: string) => {
    if (!state.source || !imageUrl || !canPreview) return;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = outputEstimate.width;
      canvas.height = outputEstimate.height;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('PNG 프레임 캔버스를 만들 수 없습니다.');
      const project = currentStudioEditRef.current.project;
      const assets = runtimeSceneAssetsRef.current;
      if (isLayerMode && project && assets) {
        const sceneCanvas = document.createElement('canvas');
        sceneCanvas.width = state.source.width;
        sceneCanvas.height = state.source.height;
        const sceneContext = sceneCanvas.getContext('2d');
        if (!sceneContext) throw new Error('레이어 프레임 캔버스를 만들 수 없습니다.');
        await renderSceneFrame(sceneContext, project.scene, project.clips, timeMs, assets, state.source.width, state.source.height, {}, project.export.backgroundColor, { ignoreSceneFallback: true });
        context.drawImage(sceneCanvas, 0, 0, canvas.width, canvas.height);
      } else if (hasRenderableSelection(canvasSelection)) {
        const image = await loadExportImage(imageUrl);
        const scale = canvas.width / state.source.width;
        const selection = { x: canvasSelection.x * scale, y: canvasSelection.y * scale, width: canvasSelection.width * scale, height: canvasSelection.height * scale };
        const frame = evaluatePreset(presetId, Math.max(0, Math.min(1, timeMs / Math.max(1, durationMs))), selection, { intensity, accentColor, direction });
        renderPresetFrame(context, image, canvas.width, canvas.height, frame);
      }
      const blob = await canvasToPng(canvas);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `${state.source.name.replace(/\.[^.]+$/, '')}-${suffix}.png`;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      setExportStatus({ kind: 'error', message: error instanceof Error ? error.message : 'PNG 프레임 저장에 실패했습니다.', progress: 0 });
    }
  };

  useEffect(() => {
    if (!initialWork || initialWork.mode !== 'design' || acceptedHandoffRequestRef.current === initialWork.requestId) return;
    const [file] = initialWork.files;
    acceptedHandoffRequestRef.current = initialWork.requestId;
    if (!file) {
      setProjectMessage({ kind: 'error', text: '편집기로 전달할 GIF 소스 파일이 없습니다.' });
      onInitialWorkAccepted(initialWork.requestId);
      return;
    }
    onInitialWorkAccepted(initialWork.requestId);
    void handleFileSelected(file, initialWork);
  }, [initialWork, onInitialWorkAccepted]);

  const handleNodeSelectionChange = (selectedNodeIds: string[]) => {
    updateLayerProject(project => ({
      ...project,
      editor: { ...project.editor, selectedNodeIds },
    }));
  };

  const handleLayerModeChange = (mode: 'layers' | 'regions') => {
    updateLayerProject(project => ({ ...project, editor: { ...project.editor, mode } }));
    resetPlayback();
  };

  const handleAddLayerEffect = (effectId: LayerEffectId) => {
    const project = currentStudioEditRef.current.project;
    if (!project || project.editor.selectedNodeIds.length === 0) return;
    const definition = LAYER_EFFECT_DEFINITIONS.find(candidate => candidate.id === effectId);
    if (!definition) return;
    const clip = createLayerAnimationClip(
      effectId,
      project.editor.selectedNodeIds,
      Math.min(Math.round(currentTimeRef.current), Math.max(0, project.playback.durationMs - 100)),
      definition.defaultDurationMs,
      project.playback.durationMs,
    );
    updateLayerProject(current => ({
      ...current,
      clips: [...current.clips, clip],
      editor: { ...current.editor, selectedClipId: clip.id },
    }));
    setProjectMessage({ kind: 'success', text: `${definition.label} 클립을 추가했습니다.` });
  };

  const handleSelectClip = (selectedClipId: string | null) => {
    updateLayerProject(project => ({ ...project, editor: { ...project.editor, selectedClipId } }));
  };

  const handleDeleteClip = () => {
    const project = currentStudioEditRef.current.project;
    const clipId = project?.editor.selectedClipId;
    if (!project || !clipId) return;
    const clips = project.clips.filter(clip => clip.id !== clipId);
    updateLayerProject(current => ({
      ...current,
      clips,
      editor: { ...current.editor, selectedClipId: clips[0]?.id ?? null },
    }));
  };

  const handleDuplicateClip = () => {
    const project = currentStudioEditRef.current.project;
    const clip = project?.clips.find(candidate => candidate.id === project.editor.selectedClipId);
    if (!project || !clip) return;
    const duplicate = duplicateAnimationClip(clip, project.playback.durationMs);
    updateLayerProject(current => ({
      ...current,
      clips: [...current.clips, duplicate],
      editor: { ...current.editor, selectedClipId: duplicate.id },
    }));
  };

  const handleUpdateClip = (clipId: string, patch: Partial<AnimationClip>) => {
    updateLayerProject(project => ({
      ...project,
      clips: project.clips.map(clip => clip.id === clipId ? { ...clip, ...patch } : clip),
    }));
  };

  const handleUpdateSelectedClip = (patch: Partial<AnimationClip>) => {
    const clipId = currentStudioEditRef.current.project?.editor.selectedClipId;
    if (clipId) handleUpdateClip(clipId, patch);
  };

  const handleUpdateSelectedClipParams = (patch: Record<string, EffectParamValue>) => {
    const project = currentStudioEditRef.current.project;
    const clip = project?.clips.find(candidate => candidate.id === project.editor.selectedClipId);
    if (clip) handleUpdateClip(clip.id, { params: { ...clip.params, ...patch } });
  };

  const handleTimelineDurationChange = (nextDurationMs: number) => {
    const duration = Math.max(600, Math.min(4000, Math.round(nextDurationMs)));
    updateLayerProject(project => ({
      ...project,
      snapshot: { ...project.snapshot, durationMs: duration },
      playback: { ...project.playback, durationMs: duration, currentTimeMs: Math.min(project.playback.currentTimeMs, duration) },
      clips: project.clips.map(clip => {
        const clipDuration = Math.min(clip.durationMs, duration);
        return { ...clip, durationMs: clipDuration, startMs: Math.min(clip.startMs, duration - clipDuration) };
      }),
    }));
    setDurationMs(duration);
    seekTo(Math.min(currentTimeRef.current, duration));
  };

  if (!state.source) {
    return (
      <section className="min-h-0 w-full flex-1 overflow-y-auto" aria-label="GIF 생성 파일 업로드">
        <div className="mx-auto w-full max-w-[920px] px-6 py-8 md:px-8">
          <FileWorkflowGate
          title="GIF 생성"
          description="디자인 영역을 선택하고 움직임 프리셋을 적용해 GIF로 내보냅니다."
          featureIcon={<Film className="size-5" />}
          featureIconClassName="text-pink-500"
          uploadTitle={state.status === 'importing' ? '디자인 파일을 불러오는 중입니다' : '편집할 디자인 파일을 드래그하거나 클릭하여 선택'}
          uploadDescription="PNG · SVG · PSD · PDF · AI · EPS · HTML"
          actionLabel="파일 선택"
          accept=".png,.svg,.psd,.pdf,.ai,.eps,.html,.htm,image/png,image/svg+xml,text/html"
          disabled={state.status === 'importing'}
          onFiles={files => {
            const [file] = files;
            if (file) void handleFileSelected(file);
          }}
        >
          {state.error && (
            <p role="alert" className="rounded-control border border-danger/20 bg-danger-subtle px-4 py-3 text-sm font-bold text-danger">
              {state.error}
            </p>
          )}
          </FileWorkflowGate>
        </div>
      </section>
    );
  }

  return (
    <section className="flex min-h-0 min-w-0 w-full flex-1 flex-col overflow-hidden" aria-label="GIF 생성">
        <WorkspaceToolbar className="justify-between rounded-panel border border-border px-3 shadow-panel" aria-label="GIF 프로젝트 도구">
          <div className="flex min-w-0 items-center gap-2">
            <span className="grid size-8 shrink-0 place-items-center text-pink-500">
              <Film className="size-5" />
            </span>
            <div className="min-w-0">
              <p className="truncate text-sm font-extrabold text-primary">GIF 생성</p>
              <p className="truncate text-[11px] font-semibold text-muted">{state.source.name}</p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
          <input
            ref={projectInputRef}
            type="file"
            accept=".gifstudio.json,application/json"
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
            onChange={event => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) void handleLoadProject(file);
            }}
          />
          <Button
            variant="outline"
            size="sm"
            onClick={performUndo}
            disabled={!canUndo}
            startIcon={<Undo2 className="h-4 w-4" />}
            aria-label="실행 취소 (Ctrl 또는 Command+Z)"
            title="실행 취소 (Ctrl/Cmd+Z)"
          >
            실행 취소
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={performRedo}
            disabled={!canRedo}
            startIcon={<Redo2 className="h-4 w-4" />}
            aria-label="다시 실행 (Ctrl 또는 Command+Shift+Z)"
            title="다시 실행 (Ctrl/Cmd+Shift+Z)"
          >
            다시 실행
          </Button>
          <Button variant="outline" size="sm" onClick={handleSaveProject} startIcon={<Save className="h-4 w-4" />}>
            설정 저장
          </Button>
          <Button variant="outline" size="sm" onClick={() => projectInputRef.current?.click()} startIcon={<Upload className="h-4 w-4" />}>
            설정 불러오기
          </Button>
          <NewWorkButton onConfirm={resetStudio} />
          </div>
        </WorkspaceToolbar>

      {projectMessage && (
        <p
          role="status"
          className={`mt-3 shrink-0 rounded-control border px-4 py-2.5 text-xs font-bold ${projectMessage.kind === 'success' ? 'border-success/20 bg-success-subtle text-success' : projectMessage.kind === 'info' ? 'border-warning/20 bg-warning-subtle text-amber-800' : 'border-danger/20 bg-danger-subtle text-danger'}`}
        >
          {projectMessage.text}
        </p>
      )}

      <StudioGrid className={`${state.source || projectMessage ? 'mt-4' : ''} p-0`}>
        <aside className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-panel border border-border bg-panel-translucent shadow-panel" aria-labelledby="gif-source-heading">
          <div className="flex shrink-0 items-center gap-2 border-b border-border p-panel">
            <span className="flex h-8 w-8 items-center justify-center rounded-control bg-action text-on-action">
              <ImagePlus className="h-4 w-4" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h3 id="gif-source-heading" className="text-sm font-extrabold text-primary">원본 이미지</h3>
              <p className="truncate text-[11px] font-semibold text-muted">PNG · 안전하게 정제한 SVG/HTML · PSD · PDF · AI · EPS</p>
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-panel">
            {state.source && (
              <dl className="space-y-2 rounded-control border border-border bg-subtle px-3 py-3 text-xs">
              <div>
                <dt className="font-bold text-slate-400">파일명</dt>
                <dd className="mt-0.5 break-all font-black text-slate-700">{state.source.name}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="font-bold text-slate-400">크기</dt>
                <dd className="font-black text-slate-700">{state.source.width} × {state.source.height}px</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="font-bold text-slate-400">용량</dt>
                <dd className="font-black text-slate-700">{formatFileSize(state.source.size)}</dd>
              </div>
              {(state.source.kind === 'svg' || state.source.kind === 'html') && (
                <>
                  <div className="flex justify-between gap-3">
                    <dt className="font-bold text-slate-400">{state.source.kind === 'svg' ? 'SVG 객체' : 'HTML 객체'}</dt>
                    <dd className="font-black text-slate-700">{state.source.objectCount}개</dd>
                  </div>
                  <div>
                    <dt className="font-bold text-slate-400">보안 정제</dt>
                    <dd className="mt-0.5 font-black text-emerald-700">
                      {state.source.securityReport.length > 0 ? state.source.securityReport.join(' · ') : '위험 요소 없음'}
                    </dd>
                  </div>
                </>
              )}
              {state.source.kind === 'pdf' && (
                <>
                  <div className="flex justify-between gap-3">
                    <dt className="font-bold text-slate-400">페이지</dt>
                    <dd className="font-black text-slate-700">{state.source.currentPage} / {state.source.pageCount}</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="font-bold text-slate-400">렌더 기준</dt>
                    <dd className="font-black text-slate-700">최대 2048px</dd>
                  </div>
                </>
              )}
              </dl>
            )}
            {state.source?.kind === 'html' && (
              <p className="mt-3 rounded-control border border-warning/20 bg-warning-subtle px-2.5 py-2 text-[10px] font-bold leading-4 text-amber-800">
                정적 디자인 BETA입니다. 원본 HTML 재저장, JavaScript 실행, 동적 상태, 외부 폰트·이미지는 지원하지 않습니다.
              </p>
            )}
            {(state.source?.kind === 'svg' || state.source?.kind === 'html') && (
              <div role="status" className="mt-3 rounded-control border border-warning/20 bg-warning-subtle px-2.5 py-2 text-[10px] font-bold leading-4 text-amber-800">
                <p>
                  {state.source.kind === 'svg'
                    ? '브라우저가 개별 SVG 레이어를 해석하지 못하면 정제된 원본의 해당 영역을 fallback 이미지로 사용합니다. 이 레이어는 효과 합성이 원본과 다를 수 있습니다.'
                    : 'HTML 레이어는 CSS 합성을 보존하기 위해 전체 렌더 또는 해당 영역의 fallback 이미지를 사용할 수 있습니다. 이 레이어는 효과 합성이 원본과 다를 수 있습니다.'}
                </p>
                {layerFallbackWarnings.length > 0 && (
                  <ul className="mt-1 list-disc space-y-0.5 pl-4">
                    {layerFallbackWarnings.map(warning => <li key={warning}>{warning}</li>)}
                  </ul>
                )}
              </div>
            )}
            {layerSceneAvailable && state.project && (
              <fieldset className="mt-3 rounded-control border border-border bg-subtle p-2">
                <legend className="px-1 text-[10px] font-extrabold text-muted">편집 모드</legend>
                <div className="grid grid-cols-2 gap-1">
                  <button type="button" aria-pressed={isLayerMode} onClick={() => handleLayerModeChange('layers')} className={`inline-flex items-center justify-center gap-1.5 rounded-control border px-2 py-2 text-[11px] font-extrabold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ${isLayerMode ? 'border-action bg-action text-on-action' : 'border-border bg-panel text-secondary'}`}><Layers3 className="size-3.5" aria-hidden="true" />레이어 모션</button>
                  <button type="button" aria-pressed={!isLayerMode} onClick={() => handleLayerModeChange('regions')} className={`inline-flex items-center justify-center gap-1.5 rounded-control border px-2 py-2 text-[11px] font-extrabold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ${!isLayerMode ? 'border-action bg-action text-on-action' : 'border-border bg-panel text-secondary'}`}><ScanLine className="size-3.5" aria-hidden="true" />간편 영역</button>
                </div>
                {sceneFallbackActive && isLayerMode && (
                  <p role="status" className="mt-2 rounded-control border border-warning/20 bg-warning-subtle px-2.5 py-2 text-[10px] font-bold leading-4 text-amber-800">
                    레이어 모드에서는 일부 Photoshop 효과 또는 CSS 합성이 원본과 다르게 보일 수 있습니다.
                  </p>
                )}
              </fieldset>
            )}
            {isLayerMode && state.project && (
              <SceneLayerList scene={state.project.scene} selectedNodeIds={state.project.editor.selectedNodeIds} onSelectionChange={handleNodeSelectionChange} />
            )}
            {state.source?.kind === 'pdf' && (
              <PdfPageNavigation
                source={state.source}
                busy={isPdfPageRendering}
                onPageChange={pageNumber => void handlePdfPageChange(pageNumber)}
              />
            )}
            {state.source?.kind === 'psd' && state.source.warnings.map(warning => (
              <p key={warning} className="mt-3 rounded-control border border-warning/20 bg-warning-subtle px-2.5 py-2 text-[10px] font-bold leading-4 text-amber-800">
                {warning}
              </p>
            ))}
            {state.source?.kind === 'psd' && !isLayerMode && (
              <PsdLayerList source={state.source} selection={state.selection} onSelectionChange={handleSelectionChange} />
            )}
            {state.error && <p role="alert" className="mt-3 rounded-control border border-danger/20 bg-danger-subtle px-3 py-2.5 text-xs font-bold text-danger">{state.error}</p>}
          </div>
        </aside>

        <div className="flex min-h-[520px] min-w-0 flex-col overflow-hidden rounded-panel border border-border bg-panel-translucent shadow-panel xl:min-h-0">
          <div className="grid shrink-0 divide-y divide-border border-b border-border bg-panel xl:grid-cols-2 xl:divide-x xl:divide-y-0">
            <div className="flex min-w-0 items-center justify-between gap-2 px-4 py-3">
              <div className="flex min-w-0 items-center gap-2">
                <Film className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
                <h3 id="gif-editor-canvas-heading" className="truncate text-sm font-extrabold text-primary">Editor Canvas</h3>
              </div>
              <span className="inline-flex min-w-0 items-center gap-1.5 rounded-control bg-gif-subtle px-2.5 py-1 text-[11px] font-extrabold text-gif">
                <ScanLine className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">{isLayerMode ? `${state.project?.editor.selectedNodeIds.length ?? 0}개 레이어 선택` : state.selection?.kind === 'object' ? `${state.selection.label} · ${state.selection.objectType}` : '영역 선택'}</span>
              </span>
            </div>
            <div className="flex min-w-0 items-center justify-between gap-2 px-4 py-3">
              <div className="flex min-w-0 items-center gap-2">
                <Eye className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
                <h3 id="gif-preview-canvas-heading" className="truncate text-sm font-extrabold text-primary">Preview Canvas</h3>
              </div>
              <span className="shrink-0 text-[11px] font-extrabold text-muted">{Math.round(progress * 100)}%</span>
            </div>
          </div>

          {state.status === 'importing' && (
            <div className="flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center overflow-auto px-6 text-center" role="status">
              <Loader2 className="h-7 w-7 animate-spin text-gif motion-reduce:animate-none" aria-hidden="true" />
              <p className="mt-3 text-sm font-extrabold text-secondary">PNG, SVG, PSD, PDF, AI, EPS 또는 HTML을 불러오는 중입니다</p>
            </div>
          )}

          {state.status === 'ready' && state.source && imageUrl && (
            <div className="grid min-h-0 min-w-0 flex-1 overflow-auto divide-y divide-border xl:grid-cols-2 xl:divide-x xl:divide-y-0">
              <section className="flex min-h-0 min-w-0 flex-col" aria-labelledby="gif-editor-canvas-heading">
                <GifCanvasStage
                  imageUrl={imageUrl}
                  source={state.source}
                  selection={state.selection}
                  onSelectionChange={handleSelectionChange}
                  onSelectionGestureStart={beginEditGesture}
                  onSelectionGestureEnd={finishEditGesture}
                />
              </section>

              <section className="flex min-h-0 min-w-0 flex-col" aria-labelledby="gif-preview-canvas-heading">
                <GifPreviewCanvas
                  imageUrl={imageUrl}
                  source={state.source}
                  selection={canvasSelection}
                  presetId={presetId}
                  progress={progress}
                  intensity={intensity}
                  accentColor={accentColor}
                  direction={direction}
                  scene={state.project?.scene}
                  clips={state.project?.clips}
                  timeMs={currentTimeMs}
                  runtimeAssets={runtimeSceneAssetsRef.current}
                  useScene={isLayerMode}
                />
              </section>
            </div>
          )}

          {state.status === 'idle' && (
            <section className="flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center overflow-auto px-6 text-center" aria-labelledby="gif-empty-title">
              <span className="flex h-14 w-14 items-center justify-center rounded-panel border border-border bg-subtle text-muted">
                <ImagePlus className="h-7 w-7" aria-hidden="true" />
              </span>
              <h3 id="gif-empty-title" className="mt-5 text-lg font-extrabold tracking-tight text-primary">편집할 PNG, SVG, PSD, PDF, AI, EPS 또는 HTML을 선택해 주세요</h3>
              <p className="mt-2 max-w-sm text-sm font-medium leading-6 text-muted">왼쪽의 파일 선택 버튼을 사용하면 이미지가 캔버스에 표시됩니다.</p>
            </section>
          )}

          {isLayerMode && state.project ? (
            <MotionTimeline
              clips={state.project.clips}
              selectedClipId={state.project.editor.selectedClipId}
              durationMs={state.project.playback.durationMs}
              currentTimeMs={currentTimeMs}
              isPlaying={isPlaying}
              prefersReducedMotion={prefersReducedMotion}
              onSelectClip={clipId => handleSelectClip(clipId)}
              onUpdateClip={handleUpdateClip}
              onDurationChange={handleTimelineDurationChange}
              onScrub={timeMs => { setIsPlaying(false); seekTo(timeMs); }}
              onTogglePlayback={() => setIsPlaying(playing => !playing)}
              onRestart={resetPlayback}
              onEditGestureStart={beginEditGesture}
              onEditGestureEnd={finishEditGesture}
            />
          ) : <GifPlaybackControls
            currentTimeMs={currentTimeMs}
            durationMs={durationMs}
            intensity={intensity}
            accentColor={accentColor}
            direction={direction}
            loopCount={loopCount}
            isPlaying={isPlaying}
            disabled={!canPreview}
            prefersReducedMotion={prefersReducedMotion}
            onTogglePlayback={() => setIsPlaying(playing => !playing)}
            onRestart={resetPlayback}
            onScrub={timeMs => {
              setIsPlaying(false);
              seekTo(timeMs);
            }}
            onDurationChange={handleDurationChange}
            onIntensityChange={nextIntensity => updateEditSnapshot({ intensity: Math.max(0, Math.min(1, nextIntensity)) })}
            onAccentColorChange={nextAccentColor => updateEditSnapshot({ accentColor: nextAccentColor })}
            onDirectionChange={nextDirection => updateEditSnapshot({ direction: nextDirection })}
            onLoopCountChange={nextLoopCount => handleOutputSettingsChange({ ...outputSettings, loopCount: Math.max(0, Math.min(3, nextLoopCount)) })}
            onEditGestureStart={beginEditGesture}
            onEditGestureEnd={finishEditGesture}
          />}
        </div>

        <aside className="flex min-h-0 min-w-0 flex-col overflow-y-auto overscroll-contain rounded-panel border border-border bg-panel-translucent shadow-panel" aria-label="GIF 프리셋 및 내보내기">
          {isLayerMode && state.project ? (
            <LayerMotionPanel
              clips={state.project.clips}
              selectedNodeIds={state.project.editor.selectedNodeIds}
              selectedClipId={state.project.editor.selectedClipId}
              preparedEffectId={preparedEffectId}
              onSelectClip={handleSelectClip}
              onAddEffect={handleAddLayerEffect}
              onDeleteClip={handleDeleteClip}
              onDuplicateClip={handleDuplicateClip}
              onUpdateClip={handleUpdateSelectedClip}
              onUpdateParams={handleUpdateSelectedClipParams}
              onEditGestureStart={beginEditGesture}
              onEditGestureEnd={finishEditGesture}
            />
          ) : <GifPresetPanel value={presetId} disabled={!hasSelection} targetContext={targetContext} onChange={handlePresetChange} />}

          <section className="shrink-0 border-t border-border bg-panel p-panel" aria-labelledby="gif-export-heading">
            <GifOutputSettingsPanel settings={outputSettings} estimate={outputEstimate} maxWidth={GIF_EXPORT_WIDTH} onChange={handleOutputSettingsChange} />
            <h3 id="gif-export-heading" className="mt-4 text-sm font-extrabold text-primary">웹 GIF 내보내기</h3>
            <p className="mt-0.5 text-[11px] font-semibold text-muted">
              {outputSettings.fps} FPS · 최대 60프레임 · {outputSettings.width}px · {outputSettings.loopCount === 0 ? '무한 반복' : `${outputSettings.loopCount}회 반복`}
            </p>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <Button variant="outline" size="sm" disabled={isExporting} onClick={() => void handleExportPngFrame(0, 'start')}>시작 프레임 PNG</Button>
              <Button variant="outline" size="sm" disabled={isExporting} onClick={() => void handleExportPngFrame(lastGifFrameTimeMs(durationMs, outputEstimate.frameCount), 'end')}>마지막 프레임 PNG</Button>
            </div>
            <div className="mt-3 flex gap-2">
              <Button
                className="min-w-0 flex-1"
                onClick={() => void handleExportGif()}
                disabled={!canPreview || outputEstimate.violations.length > 0 || isExporting}
                loading={isExporting}
                loadingLabel="GIF 만드는 중"
                startIcon={<Download className="h-4 w-4" />}
              >
                GIF 다운로드
              </Button>
              {canCancelExport && (
                <Button variant="outline" onClick={cancelExport} aria-label="디자인 GIF 내보내기 취소" startIcon={<X className="h-4 w-4" />}>
                  취소
                </Button>
              )}
            </div>

            {exportStatus.kind !== 'idle' && exportStatus.kind !== 'error' && (
              <div className="mt-3" role="status" aria-live="polite" aria-atomic="true">
                {isExporting && <div className="h-1.5 overflow-hidden rounded-full bg-subtle" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={exportStatus.progress}>
                  <div className="h-full rounded-full bg-gif transition-[width] motion-reduce:transition-none" style={{ width: `${exportStatus.progress}%` }} />
                </div>}
                <p className={`mt-2 text-xs font-bold ${exportStatus.kind === 'success' ? 'text-success' : 'text-secondary'}`}>{exportStatus.message}</p>
              </div>
            )}
            {exportStatus.kind === 'error' && (
              <p role="alert" className="mt-3 rounded-control border border-danger/20 bg-danger-subtle px-3 py-2.5 text-xs font-bold text-danger">{exportStatus.message}</p>
            )}
          </section>
        </aside>
      </StudioGrid>
    </section>
  );
}

type GifStudioMode = 'design' | 'video' | null;

export type GifStudioTabProps = {
  initialWork?: GifWorkHandoff | null;
  onWorkflowComplete?: GifWorkflowCompleteHandler;
};

export function GifStudioTab({ initialWork = null, onWorkflowComplete }: GifStudioTabProps) {
  const [mode, setMode] = useState<GifStudioMode>(null);
  const [pendingInitialWork, setPendingInitialWork] = useState<GifWorkHandoff | null>(null);
  const receivedRequestRef = useRef<string | null>(null);

  useEffect(() => {
    if (!initialWork || receivedRequestRef.current === initialWork.requestId) return;
    receivedRequestRef.current = initialWork.requestId;
    setPendingInitialWork(initialWork);
    setMode(initialWork.mode);
  }, [initialWork]);

  const acceptInitialWork = useCallback((requestId: string) => {
    setPendingInitialWork(current => current?.requestId === requestId ? null : current);
  }, []);

  return (
    <div className="flex min-h-0 min-w-0 w-full flex-1 flex-col overflow-hidden">
      {!mode && (
        <section className="min-h-0 w-full flex-1 overflow-y-auto" aria-labelledby="gif-mode-heading">
          <div className="mx-auto w-full max-w-[960px] px-6 py-8 md:px-8">
            <div className="flex items-center gap-3">
              <Film className="size-6 text-gif" aria-hidden="true" />
              <div>
                <h2 id="gif-mode-heading" className="text-xl font-extrabold tracking-tight text-primary">GIF 생성</h2>
                <p className="mt-1 text-sm font-medium text-secondary">작업할 원본에 맞는 방식을 선택하세요. 모드를 오가도 현재 편집 상태는 유지됩니다.</p>
              </div>
            </div>
            <div className="mt-7 grid gap-4 md:grid-cols-2" role="list">
              <button
                type="button"
                role="listitem"
                onClick={() => setMode('design')}
                className="group min-h-[220px] rounded-panel border border-border bg-panel p-6 text-left shadow-panel transition-[border-color,box-shadow,transform] hover:-translate-y-0.5 hover:border-gif hover:shadow-floating focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus motion-reduce:transform-none motion-reduce:transition-none"
              >
                <Sparkles className="size-8 text-gif" aria-hidden="true" />
                <h3 className="mt-5 text-lg font-extrabold text-primary">디자인 모션</h3>
                <p className="mt-2 text-sm font-medium leading-6 text-secondary">PSD·SVG·HTML 레이어와 선택 영역에 글자 점멸, 빛 스윕, 카운트 효과를 적용합니다.</p>
                <span className="mt-5 inline-flex items-center text-xs font-extrabold text-gif">디자인 파일로 시작</span>
              </button>
              <button
                type="button"
                role="listitem"
                onClick={() => setMode('video')}
                className="group min-h-[220px] rounded-panel border border-border bg-panel p-6 text-left shadow-panel transition-[border-color,box-shadow,transform] hover:-translate-y-0.5 hover:border-gif hover:shadow-floating focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus motion-reduce:transform-none motion-reduce:transition-none"
              >
                <Scissors className="size-8 text-gif" aria-hidden="true" />
                <h3 className="mt-5 text-lg font-extrabold text-primary">영상 잘라 GIF</h3>
                <p className="mt-2 text-sm font-medium leading-6 text-secondary">영상의 구간과 화면을 정밀하게 자르고 속도·역재생·왕복 효과를 더해 GIF로 내보냅니다.</p>
                <span className="mt-5 inline-flex items-center text-xs font-extrabold text-gif">영상 파일로 시작</span>
              </button>
            </div>
          </div>
        </section>
      )}

      <div className={mode === 'design' ? 'flex min-h-0 min-w-0 w-full flex-1 flex-col' : 'hidden'}>
        <nav className="mb-3 flex shrink-0 items-center gap-1 rounded-control border border-border bg-panel p-1 shadow-panel" aria-label="GIF 생성 모드">
          <button type="button" aria-current="page" className="inline-flex h-control-sm items-center gap-1.5 rounded-control bg-action px-3 text-xs font-bold text-on-action focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"><Sparkles className="size-3.5" aria-hidden="true" />디자인 모션</button>
          <button type="button" onClick={() => setMode('video')} className="inline-flex h-control-sm items-center gap-1.5 rounded-control px-3 text-xs font-bold text-secondary hover:bg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"><Scissors className="size-3.5" aria-hidden="true" />영상 잘라 GIF</button>
          <button type="button" onClick={() => setMode(null)} className="ml-auto h-control-sm rounded-control px-3 text-xs font-bold text-muted hover:bg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus">모드 선택</button>
        </nav>
        <DesignMotionWorkspace active={mode === 'design'} initialWork={pendingInitialWork} onInitialWorkAccepted={acceptInitialWork} onWorkflowComplete={onWorkflowComplete} />
      </div>

      <div className={mode === 'video' ? 'flex min-h-0 min-w-0 w-full flex-1 flex-col' : 'hidden'}>
        <VideoGifWorkspace active={mode === 'video'} onBack={() => setMode(null)} initialWork={pendingInitialWork} onInitialWorkAccepted={acceptInitialWork} onWorkflowComplete={onWorkflowComplete} />
      </div>
    </div>
  );
}
