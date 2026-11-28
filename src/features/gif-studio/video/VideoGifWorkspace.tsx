import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Download, Film, Loader2, Pause, Play, RotateCcw, Scissors, Upload, X } from 'lucide-react';
import { Button } from '../../../ui/primitives/Button';
import { UploadZone } from '../../../ui/primitives/UploadZone';
import { WorkspaceToolbar } from '../../../ui/shell/WorkspaceToolbar';
import { NewWorkButton } from '../../../ui/workflow/NewWorkButton';
import { hasGifWorkflowCompletionContext, type GifWorkHandoff, type GifWorkSettings } from '../../home/gifWorkHandoff';
import type { GifWorkflowCompleteHandler } from '../model/workflowCompletion';
import { VideoCropPreview } from './VideoCropPreview';
import { VideoTrimTimeline } from './VideoTrimTimeline';
import { GifOutputSettingsPanel } from '../output/GifOutputSettingsPanel';
import { DEFAULT_GIF_OUTPUT_SETTINGS, estimateVideoGifOutput, formatByteSize, type GifOutputSettings } from '../output/outputSettings';
import { exportVideoGifInMemory, type VideoGifOptions } from './videoGifClient';
import {
  clampVideoCrop,
  clampVideoRange,
  createVideoGifJobId,
  frameStepMs,
  fullVideoCrop,
  videoGifSourceFrameTime,
  videoFilePathToUrl,
  type VideoCrop,
  type VideoProbe,
  type VideoRange,
} from './videoGifModel';

type Source = {
  kind: 'web' | 'electron';
  name: string;
  size: number;
  probe: VideoProbe;
  file?: File;
  filePath?: string;
  previewUrl?: string;
};

type ProgressPayload = { jobId: string; phase: 'palette' | 'encode'; progress: number; encodedMs?: number };
type ElectronVideoApi = {
  isElectron?: () => boolean;
  videoSelect?: () => Promise<{ success: boolean; canceled: boolean; path: string | null; previewUrl?: string; fileSize?: number; probe?: VideoProbe; error?: string }>;
  videoGifExport?: (payload: { jobId: string; filePath: string; suggestedName: string; options: VideoGifOptions }) => Promise<ExportResult>;
  videoGifCancel?: (jobId: string) => void;
  onVideoGifProgress?: (callback: (payload: ProgressPayload) => void) => (() => void);
  videoFramePng?: (payload: { filePath: string; suggestedName: string; options: VideoGifOptions; timeMs: number }) => Promise<ExportResult>;
};
type ExportResult = { success: boolean; canceled: boolean; path: string | null; bytes?: number; width?: number; height?: number; frameCount?: number; durationMs?: number; error?: string };
type ExportStatus = { kind: 'idle' | 'running' | 'success' | 'error' | 'canceled'; message: string; progress: number };

const ACCEPT = 'video/mp4,video/webm,video/quicktime,video/x-matroska,video/x-msvideo,.mp4,.mov,.webm,.mkv,.avi,.m4v,.mpeg,.mpg';
const MAX_VIDEO_BYTES = 500 * 1024 * 1024;

function formatBytes(bytes: number) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
  return `${Math.max(1, Math.round(bytes / 1024))}KB`;
}

function fileBaseName(name: string) {
  return name.replace(/\.[^.]+$/, '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_') || 'video';
}

function isFullCrop(crop: VideoCrop, probe: VideoProbe) {
  return crop.x === 0 && crop.y === 0 && crop.w === probe.width && crop.h === probe.height;
}

function getElectronApi() {
  return (window as unknown as { electronAPI?: ElectronVideoApi }).electronAPI;
}

type VideoGifWorkspaceProps = {
  active: boolean;
  onBack: () => void;
  initialWork: GifWorkHandoff | null;
  onInitialWorkAccepted: (requestId: string) => void;
  onWorkflowComplete?: GifWorkflowCompleteHandler;
};

export function VideoGifWorkspace({ active, onBack, initialWork, onInitialWorkAccepted, onWorkflowComplete }: VideoGifWorkspaceProps) {
  const [source, setSource] = useState<Source | null>(null);
  const [previewUrl, setPreviewUrl] = useState('');
  const [range, setRange] = useState<VideoRange>({ startMs: 0, endMs: 3000 });
  const [crop, setCrop] = useState<VideoCrop>({ x: 0, y: 0, w: 2, h: 2 });
  const [playheadMs, setPlayheadMs] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [repeatPreview, setRepeatPreview] = useState(true);
  const [speed, setSpeed] = useState(1);
  const [reverse, setReverse] = useState(false);
  const [pingPong, setPingPong] = useState(false);
  const [holdFirstMs, setHoldFirstMs] = useState(0);
  const [holdLastMs, setHoldLastMs] = useState(0);
  const [busy, setBusy] = useState(false);
  const [sourceError, setSourceError] = useState('');
  const [previewError, setPreviewError] = useState('');
  const [exportStatus, setExportStatus] = useState<ExportStatus>({ kind: 'idle', message: '', progress: 0 });
  const [outputSettings, setOutputSettings] = useState<GifOutputSettings>(DEFAULT_GIF_OUTPUT_SETTINGS);
  const videoRef = useRef<HTMLVideoElement>(null);
  const exportAbortRef = useRef<AbortController | null>(null);
  const jobIdRef = useRef('');
  const playbackDirectionRef = useRef<1 | -1>(1);
  const acceptedHandoffRequestRef = useRef<string | null>(null);
  const activeWorkflowRef = useRef<GifWorkHandoff | null>(null);
  const completedWorkflowRequestIdRef = useRef<string | null>(null);
  const playheadRef = useRef(0);
  const rangeRef = useRef(range);
  const optionsRef = useRef({ speed, reverse, pingPong, repeatPreview });
  const electronApi = getElectronApi();
  const isElectron = Boolean(electronApi?.isElectron?.());

  rangeRef.current = range;
  optionsRef.current = { speed, reverse, pingPong, repeatPreview };

  useEffect(() => {
    if (!active) setIsPlaying(false);
  }, [active]);

  const setCurrentTime = useCallback((value: number) => {
    const currentRange = rangeRef.current;
    const next = Math.max(currentRange.startMs, Math.min(currentRange.endMs, Math.round(value)));
    playheadRef.current = next;
    setPlayheadMs(next);
    const video = videoRef.current;
    if (video && Number.isFinite(video.duration)) {
      const seconds = next / 1000;
      if (Math.abs(video.currentTime - seconds) > 0.012) video.currentTime = seconds;
    }
  }, []);

  useEffect(() => {
    if (!source) {
      setPreviewUrl('');
      return undefined;
    }
    if (source.kind === 'electron' && source.filePath) {
      setPreviewUrl(source.previewUrl || videoFilePathToUrl(source.filePath));
      return undefined;
    }
    if (!source.file) return undefined;
    const url = URL.createObjectURL(source.file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [source]);

  useEffect(() => {
    const unsubscribe = electronApi?.onVideoGifProgress?.(payload => {
      if (!payload || payload.jobId !== jobIdRef.current) return;
      const percent = Math.round((payload.phase === 'palette' ? payload.progress * 20 : 20 + payload.progress * 80));
      setExportStatus({
        kind: 'running',
        progress: percent,
        message: payload.phase === 'palette' ? '색상 팔레트 분석 중' : `GIF 인코딩 중${payload.encodedMs ? ` · ${(payload.encodedMs / 1000).toFixed(1)}초` : ''}`,
      });
    });
    return () => unsubscribe?.();
  }, [electronApi]);

  useEffect(() => () => exportAbortRef.current?.abort(), []);

  useEffect(() => {
    if (!isPlaying) return undefined;
    const current = rangeRef.current;
    const options = optionsRef.current;
    if (playheadRef.current <= current.startMs || playheadRef.current >= current.endMs) {
      setCurrentTime(options.reverse ? current.endMs : current.startMs);
    }
    playbackDirectionRef.current = options.reverse ? -1 : 1;
    let animationFrame = 0;
    let previousTime = performance.now();
    let lastSeek = 0;
    const tick = (now: number) => {
      const activeRange = rangeRef.current;
      const activeOptions = optionsRef.current;
      let next = playheadRef.current + (now - previousTime) * activeOptions.speed * playbackDirectionRef.current;
      previousTime = now;
      const reachedEnd = next >= activeRange.endMs;
      const reachedStart = next <= activeRange.startMs;
      if (reachedEnd || reachedStart) {
        if (activeOptions.pingPong) {
          const boundary = reachedEnd ? activeRange.endMs : activeRange.startMs;
          next = boundary - (next - boundary);
          playbackDirectionRef.current = reachedEnd ? -1 : 1;
        } else if (activeOptions.repeatPreview) {
          next = activeOptions.reverse ? activeRange.endMs : activeRange.startMs;
          playbackDirectionRef.current = activeOptions.reverse ? -1 : 1;
        } else {
          setCurrentTime(reachedEnd ? activeRange.endMs : activeRange.startMs);
          setIsPlaying(false);
          return;
        }
      }
      if (now - lastSeek >= 30) {
        setCurrentTime(next);
        lastSeek = now;
      }
      animationFrame = requestAnimationFrame(tick);
    };
    videoRef.current?.pause();
    animationFrame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(animationFrame);
  }, [isPlaying, setCurrentTime]);

  const resetSource = useCallback(() => {
    exportAbortRef.current?.abort();
    activeWorkflowRef.current = null;
    setSource(null);
    setIsPlaying(false);
    setSourceError('');
    setPreviewError('');
    setExportStatus({ kind: 'idle', message: '', progress: 0 });
  }, []);

  const installSource = useCallback((next: Source, initialSettings?: GifWorkSettings) => {
    const frame = frameStepMs(next.probe.fps);
    const providedStart = initialSettings?.startMs;
    const providedEnd = initialSettings?.endMs;
    const defaultStart = providedStart ?? (providedEnd === undefined ? 0 : Math.max(0, providedEnd - 3000));
    const defaultEnd = providedEnd ?? Math.min(next.probe.durationMs, defaultStart + 3000);
    const nextRange = clampVideoRange({ startMs: defaultStart, endMs: defaultEnd }, next.probe.durationMs, frame);
    setSource(next);
    setRange(nextRange);
    rangeRef.current = nextRange;
    setCrop(fullVideoCrop(next.probe.width, next.probe.height));
    setCurrentTime(nextRange.startMs);
    setSpeed(1);
    setReverse(false);
    setPingPong(false);
    setHoldFirstMs(0);
    setHoldLastMs(0);
    setSourceError('');
    setPreviewError('');
    setExportStatus({ kind: 'idle', message: '', progress: 0 });
    setOutputSettings({
      ...DEFAULT_GIF_OUTPUT_SETTINGS,
      width: initialSettings?.width ?? Math.min(860, next.probe.width),
      fps: initialSettings?.fps ?? DEFAULT_GIF_OUTPUT_SETTINGS.fps,
      loopCount: initialSettings?.loopCount ?? DEFAULT_GIF_OUTPUT_SETTINGS.loopCount,
    });
  }, [setCurrentTime]);

  const selectWebFile = useCallback(async (file: File, initialSettings?: GifWorkSettings, workflowHandoff: GifWorkHandoff | null = null) => {
    activeWorkflowRef.current = workflowHandoff;
    if (file.size < 1 || file.size > MAX_VIDEO_BYTES) {
      activeWorkflowRef.current = null;
      setSourceError('영상 파일은 500MB 이하여야 합니다.');
      return;
    }
    setBusy(true);
    setSourceError('');
    try {
      const form = new FormData();
      form.append('video', file, file.name);
      const response = await fetch('/video-info', { method: 'POST', body: form });
      const payload = await response.json() as { success?: boolean; fileSize?: number; probe?: VideoProbe; error?: string };
      if (!response.ok || !payload.success || !payload.probe) throw new Error(payload.error || '영상을 분석하지 못했습니다.');
      installSource({ kind: 'web', name: file.name, size: payload.fileSize ?? file.size, probe: payload.probe, file }, initialSettings);
    } catch (error) {
      activeWorkflowRef.current = null;
      setSourceError(error instanceof Error ? error.message : '영상을 불러오지 못했습니다.');
    } finally {
      setBusy(false);
    }
  }, [installSource]);

  useEffect(() => {
    if (!initialWork || initialWork.mode !== 'video' || acceptedHandoffRequestRef.current === initialWork.requestId) return;
    const [file] = initialWork.files;
    acceptedHandoffRequestRef.current = initialWork.requestId;
    onInitialWorkAccepted(initialWork.requestId);
    if (!file) {
      setSourceError('편집기로 전달할 영상 파일이 없습니다.');
      return;
    }
    void selectWebFile(file, initialWork.settings, initialWork);
  }, [initialWork, onInitialWorkAccepted, selectWebFile]);

  const selectElectronFile = useCallback(async () => {
    if (!electronApi?.videoSelect) return;
    activeWorkflowRef.current = null;
    setBusy(true);
    setSourceError('');
    try {
      const result = await electronApi.videoSelect();
      if (result.canceled) return;
      if (!result.success || !result.path || !result.probe) throw new Error(result.error || '영상을 불러오지 못했습니다.');
      const name = result.path.split(/[\\/]/).pop() || '선택한 영상';
      installSource({ kind: 'electron', name, size: result.fileSize ?? 0, probe: result.probe, filePath: result.path, previewUrl: result.previewUrl });
    } catch (error) {
      setSourceError(error instanceof Error ? error.message : '영상을 불러오지 못했습니다.');
    } finally {
      setBusy(false);
    }
  }, [electronApi, installSource]);

  const options = useMemo<VideoGifOptions | null>(() => source ? ({
    startMs: range.startMs,
    endMs: range.endMs,
    crop: isFullCrop(crop, source.probe) ? null : crop,
    width: outputSettings.width,
    fps: outputSettings.fps,
    speed,
    reverse,
    pingPong,
    holdFirstMs,
    holdLastMs,
    loopCount: outputSettings.loopCount,
    colors: outputSettings.colors,
    quality: outputSettings.quality,
    dither: outputSettings.dither,
  }) : null, [crop, holdFirstMs, holdLastMs, outputSettings, pingPong, range, reverse, source, speed]);

  const completeWorkflowExport = useCallback((blob: Blob, name: string) => {
    const handoff = activeWorkflowRef.current;
    if (!hasGifWorkflowCompletionContext(handoff)
      || !onWorkflowComplete
      || completedWorkflowRequestIdRef.current === handoff.requestId) return;
    onWorkflowComplete({
      workflowId: handoff.workflowId,
      stepId: handoff.stepId,
      completionSignal: handoff.completionSignal,
      mode: 'video',
      artifacts: [{ name, blob, mimeType: 'image/gif' }],
    });
    completedWorkflowRequestIdRef.current = handoff.requestId;
  }, [onWorkflowComplete]);

  const exportGif = useCallback(async () => {
    if (!source || !options || exportStatus.kind === 'running') return;
    const jobId = createVideoGifJobId();
    jobIdRef.current = jobId;
    setIsPlaying(false);
    setExportStatus({ kind: 'running', message: '영상을 GIF로 준비하는 중', progress: 1 });
    try {
      if (source.kind === 'electron') {
        if (!electronApi?.videoGifExport || !source.filePath) throw new Error('Electron 영상 GIF API를 사용할 수 없습니다.');
        const result = await electronApi.videoGifExport({
          jobId,
          filePath: source.filePath,
          suggestedName: `${fileBaseName(source.name)}.gif`,
          options,
        });
        if (result.canceled) {
          setExportStatus({ kind: 'canceled', message: 'GIF 내보내기를 취소했습니다.', progress: 0 });
          return;
        }
        if (!result.success) throw new Error(result.error || 'GIF 내보내기에 실패했습니다.');
        setExportStatus({ kind: 'success', message: `${result.width ?? outputSettings.width}×${result.height ?? 0}px · ${result.frameCount ?? 0}프레임 · ${((result.durationMs ?? 0) / 1000).toFixed(2)}초 · ${formatByteSize(result.bytes ?? 0)} GIF를 저장했습니다.${result.path ? ` ${result.path}` : ''}`, progress: 100 });
        return;
      }
      if (!source.file) throw new Error('내보낼 영상 파일이 없습니다.');
      const controller = new AbortController();
      exportAbortRef.current = controller;
      const result = await exportVideoGifInMemory(source.file, options, {
        signal: controller.signal,
        jobId,
        onProgress: progress => {
          const percent = Math.round(progress.phase === 'palette'
            ? progress.progress * 20
            : 20 + progress.progress * 80);
          setExportStatus({
            kind: 'running',
            progress: percent,
            message: progress.phase === 'palette'
              ? '색상 팔레트 분석 중'
              : `GIF 인코딩 중${progress.encodedMs ? ` · ${(progress.encodedMs / 1000).toFixed(1)}초` : ''}`,
          });
        },
      });
      const url = URL.createObjectURL(result.blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = result.fileName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      const width = result.width || outputSettings.width;
      setExportStatus({ kind: 'success', message: `${width}×${result.height}px · ${result.frameCount}프레임 · ${(result.durationMs / 1000).toFixed(2)}초 · ${formatByteSize(result.blob.size)} GIF 다운로드를 완료했습니다.`, progress: 100 });
      completeWorkflowExport(result.blob, result.fileName);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        setExportStatus({ kind: 'canceled', message: 'GIF 내보내기를 취소했습니다.', progress: 0 });
      } else {
        setExportStatus({ kind: 'error', message: error instanceof Error ? error.message : 'GIF 내보내기에 실패했습니다.', progress: 0 });
      }
    } finally {
      exportAbortRef.current = null;
    }
  }, [completeWorkflowExport, electronApi, exportStatus.kind, options, outputSettings.width, source]);

  const cancelExport = () => {
    const jobId = jobIdRef.current;
    if (source?.kind === 'electron') electronApi?.videoGifCancel?.(jobId);
    else exportAbortRef.current?.abort();
  };

  const exportFramePng = useCallback(async (timeMs: number, suffix: 'start' | 'end') => {
    if (!source || !options || exportStatus.kind === 'running') return;
    const suggestedName = `${fileBaseName(source.name)}-${suffix}.png`;
    try {
      if (source.kind === 'electron') {
        if (!electronApi?.videoFramePng || !source.filePath) throw new Error('Electron 대표 프레임 API를 사용할 수 없습니다.');
        const result = await electronApi.videoFramePng({ filePath: source.filePath, suggestedName, options, timeMs });
        if (result.canceled) return;
        if (!result.success) throw new Error(result.error || '대표 프레임 저장에 실패했습니다.');
        setExportStatus({ kind: 'success', message: `${result.width ?? options.width}×${result.height ?? 0}px PNG를 저장했습니다. ${result.path ?? ''}`.trim(), progress: 100 });
        return;
      }
      if (!source.file) throw new Error('대표 프레임을 만들 영상이 없습니다.');
      const form = new FormData();
      form.append('video', source.file, source.name);
      form.append('options', JSON.stringify(options));
      form.append('timeMs', String(Math.round(timeMs)));
      const response = await fetch('/video-frame-png', { method: 'POST', body: form });
      if (!response.ok) {
        let message = '대표 프레임 생성에 실패했습니다.';
        try { message = ((await response.json()) as { error?: string }).error || message; } catch (_) {}
        throw new Error(message);
      }
      const blob = await response.blob();
      const signature = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
      if (signature[0] !== 0x89 || String.fromCharCode(...signature.slice(1, 4)) !== 'PNG') throw new Error('서버가 올바른 PNG를 반환하지 않았습니다.');
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = suggestedName;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setExportStatus({ kind: 'success', message: `${response.headers.get('x-video-frame-width') ?? options.width}×${response.headers.get('x-video-frame-height') ?? ''}px · ${formatByteSize(blob.size)} PNG 다운로드를 완료했습니다.`, progress: 100 });
    } catch (error) {
      setExportStatus({ kind: 'error', message: error instanceof Error ? error.message : '대표 프레임 저장에 실패했습니다.', progress: 0 });
    }
  }, [electronApi, exportStatus.kind, options, source]);

  if (!source) {
    return (
      <section className="min-h-0 w-full flex-1 overflow-y-auto" aria-label="영상 GIF 파일 업로드">
        <div className="mx-auto w-full max-w-[920px] px-6 py-8 md:px-8">
          <div className="mb-6 flex items-start gap-3">
            <Button variant="ghost" size="sm" onClick={onBack} startIcon={<ArrowLeft className="size-4" />}>모드 선택</Button>
            <div>
              <h2 className="text-xl font-extrabold text-primary">영상 잘라 GIF</h2>
              <p className="mt-1 text-sm font-medium text-secondary">필요한 구간만 정밀하게 자르고 효과를 더해 GIF로 내보냅니다.</p>
            </div>
          </div>
          {isElectron ? (
            <div className="flex min-h-[260px] flex-col items-center justify-center rounded-panel border border-dashed border-border-strong bg-panel p-8 text-center shadow-panel">
              {busy ? <Loader2 className="size-7 animate-spin text-gif motion-reduce:animate-none" /> : <Upload className="size-7 text-gif" />}
              <h3 className="mt-4 text-sm font-extrabold text-primary">GIF로 만들 영상을 선택하세요</h3>
              <p className="mt-1 text-xs font-medium text-muted">MP4 · MOV · WEBM · MKV · AVI · 최대 500MB</p>
              <Button className="mt-5" onClick={() => void selectElectronFile()} disabled={busy} startIcon={<Film className="size-4" />}>
                영상 파일 선택
              </Button>
            </div>
          ) : (
            <UploadZone
              className="min-h-[260px] bg-panel shadow-panel"
              title={busy ? '영상을 분석하는 중입니다' : '영상을 드래그하거나 클릭하여 선택'}
              description="MP4 · MOV · WEBM · MKV · AVI · 최대 500MB"
              icon={busy ? <Loader2 className="size-6 animate-spin motion-reduce:animate-none" /> : <Upload className="size-6" />}
              actionLabel="영상 파일 선택"
              accept={ACCEPT}
              disabled={busy}
              onFiles={files => { if (files[0]) void selectWebFile(files[0]); }}
            />
          )}
          {sourceError && <p role="alert" className="mt-4 rounded-control border border-danger/20 bg-danger-subtle px-4 py-3 text-sm font-bold text-danger">{sourceError}</p>}
        </div>
      </section>
    );
  }

  const probe = source.probe;
  const frameMs = frameStepMs(probe.fps);
  const segmentMs = range.endMs - range.startMs;
  const estimatedDurationMs = Math.ceil((segmentMs / speed) * (pingPong ? 2 : 1) + holdFirstMs + holdLastMs);
  const outputEstimate = estimateVideoGifOutput({ sourceWidth: crop.w, sourceHeight: crop.h, segmentMs, speed, pingPong, holdFirstMs, holdLastMs, settings: outputSettings, maxWidth: 1600, maxFrames: 180, maxDurationMs: 30_000, maxOutputPixels: 4_000_000 });
  const exceedsBackendLimits = outputEstimate.violations.length > 0;
  const frameSamplingOptions = { startMs: range.startMs, endMs: range.endMs, fps: outputSettings.fps, speed, reverse, pingPong };
  const firstGifFrameTimeMs = videoGifSourceFrameTime(frameSamplingOptions, 'first');
  const lastGifFrameTimeMs = videoGifSourceFrameTime(frameSamplingOptions, 'last');

  return (
    <section className="flex min-h-0 min-w-0 w-full flex-1 flex-col overflow-hidden" aria-label="영상 GIF 편집기">
      <WorkspaceToolbar className="justify-between rounded-panel border border-border px-3 shadow-panel" aria-label="영상 GIF 도구">
        <div className="flex min-w-0 items-center gap-2">
          <Button variant="ghost" size="sm" onClick={onBack} startIcon={<ArrowLeft className="size-4" />}>모드</Button>
          <span className="grid size-8 shrink-0 place-items-center text-pink-500"><Scissors className="size-5" /></span>
          <div className="min-w-0">
            <p className="truncate text-sm font-extrabold text-primary">영상 잘라 GIF</p>
            <p className="truncate text-[11px] font-semibold text-muted">{source.name}</p>
          </div>
        </div>
        <NewWorkButton onConfirm={resetSource} />
      </WorkspaceToolbar>

      <div className="mt-4 grid min-h-0 flex-1 gap-4 overflow-y-auto pb-4 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0 space-y-4">
          {previewUrl && (
            <VideoCropPreview
              ref={videoRef}
              src={previewUrl}
              probe={probe}
              crop={crop}
              playheadMs={playheadMs}
              onCropChange={next => setCrop(clampVideoCrop(next, probe.width, probe.height))}
              onPreviewError={() => setPreviewError('영상 프리뷰를 재생할 수 없습니다. 내보내기는 계속 사용할 수 있습니다.')}
            />
          )}
          {previewError && <p role="alert" className="rounded-control border border-warning/20 bg-warning-subtle px-4 py-3 text-xs font-bold text-warning">{previewError}</p>}
          <div className="flex flex-wrap items-center gap-2 rounded-panel border border-border bg-panel p-3 shadow-panel">
            <Button
              onClick={() => setIsPlaying(value => !value)}
              startIcon={isPlaying ? <Pause className="size-4" /> : <Play className="size-4" />}
            >
              {isPlaying ? '일시정지' : '선택 구간 재생'}
            </Button>
            <Button variant="outline" onClick={() => { setIsPlaying(false); setCurrentTime(reverse ? range.endMs : range.startMs); }} startIcon={<RotateCcw className="size-4" />}>
              처음으로
            </Button>
            <label className="ml-auto inline-flex items-center gap-2 text-xs font-bold text-secondary">
              <input type="checkbox" checked={repeatPreview} onChange={event => setRepeatPreview(event.currentTarget.checked)} className="size-4 accent-pink-600" />
              구간 반복 재생
            </label>
          </div>
          <VideoTrimTimeline
            durationMs={probe.durationMs}
            fps={probe.fps}
            range={range}
            playheadMs={playheadMs}
            onRangeChange={next => {
              const normalized = clampVideoRange(next, probe.durationMs, frameMs);
              setRange(normalized);
              rangeRef.current = normalized;
              setIsPlaying(false);
            }}
            onPlayheadChange={value => { setIsPlaying(false); setCurrentTime(value); }}
          />
        </div>

        <aside className="min-w-0 space-y-4" aria-label="영상 GIF 설정">
          <section className="rounded-panel border border-border bg-panel p-panel shadow-panel">
            <h3 className="text-sm font-extrabold text-primary">영상 정보</h3>
            <dl className="mt-3 space-y-2 text-xs">
              <div className="flex justify-between gap-3"><dt className="font-semibold text-muted">길이</dt><dd className="font-bold text-primary">{(probe.durationMs / 1000).toFixed(2)}초</dd></div>
              <div className="flex justify-between gap-3"><dt className="font-semibold text-muted">크기</dt><dd className="font-bold text-primary">{probe.width} × {probe.height}px</dd></div>
              <div className="flex justify-between gap-3"><dt className="font-semibold text-muted">FPS</dt><dd className="font-bold text-primary">{probe.fps?.toFixed(3) ?? '확인 불가'}</dd></div>
              <div className="flex justify-between gap-3"><dt className="font-semibold text-muted">파일 크기</dt><dd className="font-bold text-primary">{formatBytes(source.size)}</dd></div>
            </dl>
          </section>

          <section className="rounded-panel border border-border bg-panel p-panel shadow-panel" aria-labelledby="crop-values-heading">
            <div className="flex items-center justify-between gap-2">
              <h3 id="crop-values-heading" className="text-sm font-extrabold text-primary">자르기 영역</h3>
              <Button variant="ghost" size="sm" onClick={() => setCrop(fullVideoCrop(probe.width, probe.height))}>전체</Button>
            </div>
            <div className="mt-3 grid grid-cols-2 gap-2">
              {(['x', 'y', 'w', 'h'] as const).map(key => (
                <label key={key} className="text-[11px] font-bold uppercase text-secondary">
                  {key}
                  <input
                    type="number"
                    className="mt-1 h-control-sm w-full rounded-control border border-border-strong bg-panel px-2 font-bold text-primary"
                    min={key === 'w' || key === 'h' ? 2 : 0}
                    max={key === 'x' || key === 'w' ? probe.width : probe.height}
                    value={crop[key]}
                    onChange={event => setCrop(clampVideoCrop({ ...crop, [key]: Number(event.currentTarget.value) }, probe.width, probe.height))}
                  />
                </label>
              ))}
            </div>
            <p className="mt-2 text-[10px] font-medium text-muted">숫자는 원본 영상 픽셀 좌표입니다.</p>
          </section>

          <section className="rounded-panel border border-border bg-panel p-panel shadow-panel" aria-labelledby="motion-options-heading">
            <h3 id="motion-options-heading" className="text-sm font-extrabold text-primary">재생 효과</h3>
            <label className="mt-3 block text-[11px] font-bold text-secondary">
              속도 · {speed.toFixed(2)}배
              <input type="range" min={0.25} max={4} step={0.25} value={speed} onChange={event => setSpeed(Number(event.currentTarget.value))} className="mt-1 w-full accent-pink-600" />
            </label>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <label className="flex items-center gap-2 rounded-control border border-border px-3 py-2 text-xs font-bold text-secondary"><input type="checkbox" checked={reverse} onChange={event => { setReverse(event.currentTarget.checked); setIsPlaying(false); }} className="size-4 accent-pink-600" />역재생</label>
              <label className="flex items-center gap-2 rounded-control border border-border px-3 py-2 text-xs font-bold text-secondary"><input type="checkbox" checked={pingPong} onChange={event => { setPingPong(event.currentTarget.checked); setIsPlaying(false); }} className="size-4 accent-pink-600" />왕복</label>
            </div>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <label className="text-[11px] font-bold text-secondary">첫 프레임 정지(ms)<input type="number" min={0} max={5000} step={100} value={holdFirstMs} onChange={event => setHoldFirstMs(Math.max(0, Math.min(5000, Number(event.currentTarget.value))))} className="mt-1 h-control-sm w-full rounded-control border border-border-strong bg-panel px-2 font-bold text-primary" /></label>
              <label className="text-[11px] font-bold text-secondary">끝 프레임 정지(ms)<input type="number" min={0} max={5000} step={100} value={holdLastMs} onChange={event => setHoldLastMs(Math.max(0, Math.min(5000, Number(event.currentTarget.value))))} className="mt-1 h-control-sm w-full rounded-control border border-border-strong bg-panel px-2 font-bold text-primary" /></label>
            </div>
          </section>

          <GifOutputSettingsPanel settings={outputSettings} estimate={outputEstimate} maxWidth={1600} onChange={setOutputSettings} />
          <section className="sticky bottom-0 rounded-panel border border-border bg-panel p-panel shadow-floating" aria-labelledby="video-export-heading">
            <h3 id="video-export-heading" className="text-sm font-extrabold text-primary">GIF 내보내기</h3>
            <p className="mt-1 text-[11px] font-semibold text-muted">예상 길이 {(estimatedDurationMs / 1000).toFixed(2)}초 · {outputSettings.fps} FPS · {outputEstimate.width}px</p>
            {exceedsBackendLimits && <p role="alert" className="mt-2 rounded-control bg-danger-subtle px-3 py-2 text-[11px] font-bold text-danger">효과 적용 후 30초 또는 180프레임 제한을 초과합니다.</p>}
            <div className="mt-3 grid grid-cols-2 gap-2">
              <Button variant="outline" size="sm" onClick={() => void exportFramePng(firstGifFrameTimeMs, 'start')} disabled={exportStatus.kind === 'running'}>시작 프레임 PNG</Button>
              <Button variant="outline" size="sm" onClick={() => void exportFramePng(lastGifFrameTimeMs, 'end')} disabled={exportStatus.kind === 'running'}>마지막 프레임 PNG</Button>
            </div>
            <div className="mt-2 flex gap-2">
              <Button className="flex-1" onClick={() => void exportGif()} disabled={exceedsBackendLimits || exportStatus.kind === 'running'} loading={exportStatus.kind === 'running'} loadingLabel="내보내는 중" startIcon={<Download className="size-4" />}>GIF 내보내기</Button>
              {exportStatus.kind === 'running' && <Button variant="outline" onClick={cancelExport} aria-label="GIF 내보내기 취소" startIcon={<X className="size-4" />}>취소</Button>}
            </div>
            {exportStatus.kind !== 'idle' && (
              <div className="mt-3" aria-live="polite" aria-atomic="true">
                {exportStatus.kind === 'running' && <div className="h-1.5 overflow-hidden rounded-full bg-subtle" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={exportStatus.progress}><div className="h-full rounded-full bg-gif transition-[width] motion-reduce:transition-none" style={{ width: `${exportStatus.progress}%` }} /></div>}
                <p className={`mt-2 break-words text-xs font-bold ${exportStatus.kind === 'error' ? 'text-danger' : exportStatus.kind === 'success' ? 'text-success' : 'text-secondary'}`}>{exportStatus.message}</p>
              </div>
            )}
          </section>
        </aside>
      </div>
    </section>
  );
}
