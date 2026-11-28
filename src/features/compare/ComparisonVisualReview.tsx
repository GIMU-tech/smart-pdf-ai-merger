import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Columns,
  Layers,
  Minus,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  RotateCcw,
  Sparkles,
  Split,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import {
  CANVAS_MAX_ZOOM,
  CANVAS_MIN_ZOOM,
  useCanvasPanZoom,
} from '../../ui/hooks/useCanvasPanZoom';
import { Button } from '../../ui/primitives/Button';
import { WorkspaceToolbar } from '../../ui/shell/WorkspaceToolbar';
import type { ComparisonPageAlignment } from './comparisonAlignment';
import type {
  ComparisonAiFinding,
  ComparisonDocumentReviewResult,
  ComparisonHumanDisposition,
  NormalizedComparisonBbox,
} from './comparisonDocumentReview';

type ViewMode = 'side' | 'swipe' | 'overlay';
type BlendMode = 'difference' | 'normal';
type PdfDocument = any;

type SurfaceSize = { width: number; height: number };

const MAX_RENDER_SIDE = 8192;
const MAX_RENDER_PIXELS = 32_000_000;

const CATEGORY_LABEL: Record<ComparisonAiFinding['category'], string> = {
  identifier: '식별 정보',
  number: '수치/규격',
  copy: '문구',
  warning: '주의/안전',
  barcode: '바코드',
  image: '이미지/로고',
  dieline: '박스 도면',
  geometry: '치수/형상',
  layout: '배치',
  other: '기타',
};

const SEVERITY_LABEL: Record<ComparisonAiFinding['severity'], string> = {
  critical: '필수 확인',
  high: '중요',
  medium: '확인',
  low: '참고',
};

const DISPOSITION_LABEL: Record<ComparisonHumanDisposition, string> = {
  fix_required: '수정 필요',
  intended: '정상 변경',
  review: '확인 필요',
  ignore: '무시',
};

function findingPage(finding: ComparisonAiFinding): number {
  return finding.pageAfter ?? finding.pageBefore ?? 1;
}

function alignmentForPage(result: ComparisonDocumentReviewResult, page: number): ComparisonPageAlignment | undefined {
  return result.packageSummary.pageAlignments.find(item => item.page === page);
}

function originalAfterBbox(
  bbox: NormalizedComparisonBbox | null,
  alignment: ComparisonPageAlignment | undefined,
  useAlignment: boolean,
): NormalizedComparisonBbox | null {
  if (!bbox || useAlignment || !alignment?.applied) return bbox;
  return {
    ...bbox,
    x: Math.min(1, Math.max(0, bbox.x - alignment.offsetX)),
    y: Math.min(1, Math.max(0, bbox.y - alignment.offsetY)),
  };
}

function FindingBoxes({
  findings,
  activeId,
  role,
  alignment,
  useAlignment,
  dispositions,
}: {
  findings: readonly ComparisonAiFinding[];
  activeId: string | null;
  role: 'before' | 'after';
  alignment?: ComparisonPageAlignment;
  useAlignment: boolean;
  dispositions: Record<string, ComparisonHumanDisposition>;
}) {
  return (
    <>
      {findings.map((finding, index) => {
        const raw = role === 'before' ? finding.bboxBefore : finding.bboxAfter;
        const bbox = role === 'after' ? originalAfterBbox(raw, alignment, useAlignment) : raw;
        if (!bbox) return null;
        const resolved = dispositions[finding.id] === 'ignore' || dispositions[finding.id] === 'intended';
        const active = finding.id === activeId;
        return (
          <div
            key={`${role}-${finding.id}`}
            className={cn(
              'pointer-events-none absolute z-20 rounded-sm border-2',
              active ? 'border-image bg-image/15 shadow-[0_0_0_2px_rgba(59,130,246,.16)]'
                : finding.severity === 'critical' ? 'border-danger bg-danger/10'
                  : finding.severity === 'high' ? 'border-warning bg-warning/10'
                    : 'border-compare bg-compare/8',
              resolved && 'opacity-40',
            )}
            style={{
              left: `${bbox.x * 100}%`,
              top: `${bbox.y * 100}%`,
              width: `${Math.max(bbox.width * 100, 0.9)}%`,
              height: `${Math.max(bbox.height * 100, 0.9)}%`,
            }}
          >
            <span className={cn(
              'absolute -right-2.5 -top-2.5 grid size-5 place-items-center rounded-full text-[9px] font-extrabold text-white shadow-sm',
              active ? 'bg-image' : finding.severity === 'critical' ? 'bg-danger' : finding.severity === 'high' ? 'bg-warning' : 'bg-compare',
            )}>
              {index + 1}
            </span>
          </div>
        );
      })}
    </>
  );
}

function PdfCanvasSurface({
  pdf,
  pageNumber,
  baseWidth,
  zoom,
  translation,
  useAlignment,
  findings,
  activeId,
  dispositions,
  role,
  className,
  style,
  onSurface,
}: {
  pdf: PdfDocument | null;
  pageNumber: number;
  baseWidth: number;
  zoom: number;
  translation?: ComparisonPageAlignment;
  useAlignment: boolean;
  findings: readonly ComparisonAiFinding[];
  activeId: string | null;
  dispositions: Record<string, ComparisonHumanDisposition>;
  role: 'before' | 'after';
  className?: string;
  style?: CSSProperties;
  onSurface?: (size: SurfaceSize) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const renderSequence = useRef(0);
  const [surface, setSurface] = useState<SurfaceSize | null>(null);
  const [loading, setLoading] = useState(true);
  const [missingPage, setMissingPage] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!pdf || !canvas || baseWidth <= 0) return;
    const sequence = ++renderSequence.current;
    let task: any = null;
    setLoading(true);
    setMissingPage(false);

    const render = async () => {
      if (pageNumber > Number(pdf.numPages || 0)) {
        const cssWidth = Math.max(160, baseWidth * (zoom / 100));
        const cssHeight = cssWidth * 0.707;
        canvas.width = 1;
        canvas.height = 1;
        canvas.style.width = `${cssWidth}px`;
        canvas.style.height = `${cssHeight}px`;
        const size = { width: cssWidth, height: cssHeight };
        setSurface(size);
        onSurface?.(size);
        setMissingPage(true);
        return;
      }
      const page = await pdf.getPage(pageNumber);
      if (renderSequence.current !== sequence) return;
      const base = page.getViewport({ scale: 1 });
      const cssWidth = Math.max(160, baseWidth * (zoom / 100));
      const cssScale = cssWidth / Math.max(base.width, 1);
      const cssHeight = Math.max(1, base.height * cssScale);
      const deviceScale = Math.min(Math.max(window.devicePixelRatio || 1, 1), 2);
      const idealWidth = cssWidth * deviceScale;
      const idealHeight = cssHeight * deviceScale;
      const renderLimit = Math.min(
        1,
        MAX_RENDER_SIDE / Math.max(idealWidth, idealHeight),
        Math.sqrt(MAX_RENDER_PIXELS / Math.max(idealWidth * idealHeight, 1)),
      );
      const viewport = page.getViewport({ scale: cssScale * deviceScale * renderLimit });
      const targetWidth = Math.max(1, Math.round(viewport.width));
      const targetHeight = Math.max(1, Math.round(viewport.height));

      canvas.width = targetWidth;
      canvas.height = targetHeight;
      canvas.style.width = `${cssWidth}px`;
      canvas.style.height = `${cssHeight}px`;
      const size = { width: cssWidth, height: cssHeight };
      setSurface(size);
      onSurface?.(size);

      const applyTranslation = role === 'after' && useAlignment && translation?.applied;
      const renderCanvas = applyTranslation ? document.createElement('canvas') : canvas;
      renderCanvas.width = targetWidth;
      renderCanvas.height = targetHeight;
      const renderContext = renderCanvas.getContext('2d', { alpha: false });
      if (!renderContext) throw new Error('PDF 비교 캔버스를 만들지 못했습니다.');
      renderContext.fillStyle = '#ffffff';
      renderContext.fillRect(0, 0, targetWidth, targetHeight);
      task = page.render({ canvasContext: renderContext, viewport });
      await task.promise;
      if (renderSequence.current !== sequence) return;

      if (applyTranslation) {
        const context = canvas.getContext('2d', { alpha: false });
        if (!context) throw new Error('정렬된 PDF 캔버스를 만들지 못했습니다.');
        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, targetWidth, targetHeight);
        context.drawImage(
          renderCanvas,
          Math.round((translation?.offsetX || 0) * targetWidth),
          Math.round((translation?.offsetY || 0) * targetHeight),
        );
        renderCanvas.width = 1;
        renderCanvas.height = 1;
      }
    };

    void render().catch(() => {
      if (renderSequence.current === sequence) setMissingPage(true);
    }).finally(() => {
      if (renderSequence.current === sequence) setLoading(false);
    });
    return () => {
      if (renderSequence.current === sequence) renderSequence.current += 1;
      task?.cancel?.();
    };
  }, [pdf, pageNumber, baseWidth, zoom, translation?.applied, translation?.offsetX, translation?.offsetY, useAlignment, role, onSurface]);

  return (
    <div
      className={cn('relative flex-none overflow-hidden bg-white shadow-[0_8px_26px_rgba(15,23,42,0.12)]', className)}
      style={{ width: surface?.width, height: surface?.height, ...style }}
    >
      <canvas ref={canvasRef} className="block select-none" aria-label={`${role === 'before' ? 'Before' : 'After'} PDF ${pageNumber}페이지`} />
      {missingPage && <div className="absolute inset-0 z-20 grid place-items-center bg-white text-[12px] font-extrabold text-secondary">이 파일에는 {pageNumber}페이지가 없습니다</div>}
      {surface && (
        <FindingBoxes
          findings={findings}
          activeId={activeId}
          role={role}
          alignment={translation}
          useAlignment={useAlignment}
          dispositions={dispositions}
        />
      )}
      {loading && <div className="absolute inset-0 z-30 grid place-items-center bg-white/70 text-[11px] font-bold text-secondary">PDF 렌더링 중</div>}
    </div>
  );
}

export function ComparisonVisualReview({
  beforeFile,
  afterFile,
  result,
  dispositions,
  onDisposition,
  onNewCompare,
}: {
  beforeFile: File;
  afterFile: File;
  result: ComparisonDocumentReviewResult;
  dispositions: Record<string, ComparisonHumanDisposition>;
  onDisposition: (findingId: string, disposition: ComparisonHumanDisposition) => void;
  onNewCompare: () => void;
}) {
  const [beforePdf, setBeforePdf] = useState<PdfDocument | null>(null);
  const [afterPdf, setAfterPdf] = useState<PdfDocument | null>(null);
  const [pageRailOpen, setPageRailOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [selectedPage, setSelectedPage] = useState(result.findings[0] ? findingPage(result.findings[0]) : 1);
  const [selectedFindingId, setSelectedFindingId] = useState<string | null>(result.findings[0]?.id ?? null);
  const [viewMode, setViewMode] = useState<ViewMode>('side');
  const [zoom, setZoom] = useState(100);
  const [sliderPos, setSliderPos] = useState(50);
  const [overlayOpacity, setOverlayOpacity] = useState(0.5);
  const [blendMode, setBlendMode] = useState<BlendMode>('difference');
  const [useAlignment, setUseAlignment] = useState(true);
  const [viewerElement, setViewerElement] = useState<HTMLDivElement | null>(null);
  const [viewerWidth, setViewerWidth] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [beforeSurface, setBeforeSurface] = useState<SurfaceSize | null>(null);
  const {
    rootRef: panZoomRef,
    dragging,
    zoomIn,
    zoomOut,
    resetZoom,
    viewportProps,
  } = useCanvasPanZoom({ zoom, setZoom });

  const attachViewer = useCallback((node: HTMLDivElement | null) => {
    setViewerElement(node);
    panZoomRef(node);
  }, [panZoomRef]);

  const pageCount = Math.max(result.packageSummary.pageCountBefore, result.packageSummary.pageCountAfter);
  const currentAlignment = alignmentForPage(result, selectedPage);
  const pageFindings = useMemo(() => result.findings.filter(finding => findingPage(finding) === selectedPage), [result.findings, selectedPage]);
  const selectedFinding = result.findings.find(finding => finding.id === selectedFindingId) ?? pageFindings[0] ?? null;
  const reviewedCount = result.findings.filter(finding => dispositions[finding.id]).length;
  const reviewRate = result.findings.length ? Math.round(reviewedCount / result.findings.length * 100) : 100;
  const issueCountByPage = useMemo(() => result.findings.reduce<Record<number, number>>((counts, finding) => {
    const page = findingPage(finding);
    counts[page] = (counts[page] || 0) + 1;
    return counts;
  }, {}), [result.findings]);

  useEffect(() => {
    let cancelled = false;
    const open = async () => {
      try {
        const pdfjs = await import('pdfjs-dist');
        pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.mjs', import.meta.url).toString();
        const [before, after] = await Promise.all([
          pdfjs.getDocument({ data: new Uint8Array(await beforeFile.arrayBuffer()) }).promise,
          pdfjs.getDocument({ data: new Uint8Array(await afterFile.arrayBuffer()) }).promise,
        ]);
        if (cancelled) {
          await before.destroy?.();
          await after.destroy?.();
          return;
        }
        setBeforePdf(before);
        setAfterPdf(after);
      } catch (cause) {
        if (!cancelled) setError(cause instanceof Error ? cause.message : 'PDF를 열지 못했습니다.');
      }
    };
    void open();
    return () => {
      cancelled = true;
    };
  }, [beforeFile, afterFile]);

  useEffect(() => () => {
    void beforePdf?.destroy?.();
    void afterPdf?.destroy?.();
  }, [beforePdf, afterPdf]);

  useEffect(() => {
    if (!viewerElement) return;
    const measure = () => {
      const style = window.getComputedStyle(viewerElement);
      const horizontalPadding = Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.paddingRight);
      setViewerWidth(Math.max(320, viewerElement.clientWidth - horizontalPadding));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewerElement);
    return () => observer.disconnect();
  }, [viewerElement]);

  useEffect(() => {
    if (!selectedFinding) return;
    setSelectedPage(findingPage(selectedFinding));
  }, [selectedFinding?.id]);

  useEffect(() => {
    if (!pageFindings.length) return;
    if (!pageFindings.some(finding => finding.id === selectedFindingId)) setSelectedFindingId(pageFindings[0].id);
  }, [pageFindings, selectedFindingId]);

  const baseWidth = viewMode === 'side' ? Math.max(280, (viewerWidth - 28) / 2) : Math.max(360, viewerWidth - 10);
  const moveX = currentAlignment?.applied ? -currentAlignment.offsetX * 100 : 0;
  const moveY = currentAlignment?.applied ? -currentAlignment.offsetY * 100 : 0;

  const selectFinding = (finding: ComparisonAiFinding) => {
    setSelectedFindingId(finding.id);
    setSelectedPage(findingPage(finding));
  };

  const renderSurface = (role: 'before' | 'after', extra?: { className?: string; style?: CSSProperties; onSurface?: (size: SurfaceSize) => void }) => (
    <PdfCanvasSurface
      pdf={role === 'before' ? beforePdf : afterPdf}
      pageNumber={selectedPage}
      baseWidth={baseWidth}
      zoom={zoom}
      translation={currentAlignment}
      useAlignment={useAlignment}
      findings={pageFindings}
      activeId={selectedFindingId}
      dispositions={dispositions}
      role={role}
      className={extra?.className}
      style={extra?.style}
      onSurface={extra?.onSurface}
    />
  );

  return (
    <section className="flex h-full min-h-0 flex-col overflow-hidden bg-panel" aria-label="인쇄물 AI 비교 검토">
      <WorkspaceToolbar className="min-h-14 justify-between gap-2" aria-label="인쇄물 비교 작업 도구">
        <div className="flex min-w-0 items-center gap-3">
          <Button variant="ghost" size="sm" startIcon={<RotateCcw className="size-4" />} onClick={onNewCompare}>새 비교</Button>
          <span className="hidden h-5 w-px bg-border sm:block" />
          <div className="hidden min-w-0 sm:block">
            <p className="max-w-[360px] truncate text-[12px] font-extrabold text-primary">{beforeFile.name} ↔ {afterFile.name}</p>
            <p className="text-[10px] text-secondary">{result.model || 'GPT'} · {result.reasoningEffort || 'high'} · 의미 있는 변경 {result.findings.length}건 · 검수율 {reviewRate}%</p>
          </div>
        </div>

        <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5">
          <div className="flex rounded-control border border-border bg-subtle p-0.5" role="group" aria-label="비교 보기 방식">
            {([
              { value: 'side', label: '듀얼', icon: Columns },
              { value: 'swipe', label: '슬라이드', icon: Split },
              { value: 'overlay', label: '투명도', icon: Layers },
            ] as const).map(option => {
              const Icon = option.icon;
              return <button key={option.value} type="button" onClick={() => setViewMode(option.value)} className={cn('inline-flex h-8 items-center gap-1 rounded-md px-2 text-[10px] font-bold', viewMode === option.value ? 'bg-panel text-primary shadow-sm' : 'text-secondary hover:text-primary')}><Icon className="size-3.5" />{option.label}</button>;
            })}
          </div>
          <Button variant="outline" size="sm" aria-label="이전 페이지" disabled={selectedPage <= 1} onClick={() => setSelectedPage(page => Math.max(1, page - 1))}><ChevronLeft className="size-3.5" /></Button>
          <span className="min-w-14 text-center text-[11px] font-bold text-primary">{selectedPage} / {pageCount}</span>
          <Button variant="outline" size="sm" aria-label="다음 페이지" disabled={selectedPage >= pageCount} onClick={() => setSelectedPage(page => Math.min(pageCount, page + 1))}><ChevronRight className="size-3.5" /></Button>
          <Button variant="outline" size="sm" aria-label={pageRailOpen ? '페이지 목록 접기' : '페이지 목록 펼치기'} onClick={() => setPageRailOpen(open => !open)}>{pageRailOpen ? <PanelLeftClose className="size-3.5" /> : <PanelLeftOpen className="size-3.5" />}</Button>
          <Button variant="outline" size="sm" aria-label={inspectorOpen ? '검수 상세 접기' : '검수 상세 펼치기'} onClick={() => setInspectorOpen(open => !open)}>{inspectorOpen ? <PanelRightClose className="size-3.5" /> : <PanelRightOpen className="size-3.5" />}</Button>
          <Button variant="outline" size="sm" disabled={zoom <= CANVAS_MIN_ZOOM} onClick={zoomOut}><Minus className="size-3.5" /></Button>
          <button type="button" className="w-12 text-center text-[11px] font-bold text-primary" onClick={resetZoom}>{zoom}%</button>
          <Button variant="outline" size="sm" disabled={zoom >= CANVAS_MAX_ZOOM} onClick={zoomIn}><Plus className="size-3.5" /></Button>
        </div>
      </WorkspaceToolbar>

      {currentAlignment?.applied && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-compare/20 bg-compare-subtle/45 px-4 py-2 text-[10px] text-secondary">
          <span className="inline-flex items-center gap-2"><Sparkles className="size-3.5 text-compare" /><strong className="text-primary">대지 위치 자동 보정</strong> 수정본이 원본 대비 X {moveX >= 0 ? '+' : ''}{moveX.toFixed(2)}% · Y {moveY >= 0 ? '+' : ''}{moveY.toFixed(2)}% 이동 · 크기/비율은 보정하지 않음</span>
          <div className="flex rounded-full border border-border bg-panel p-0.5">
            <button type="button" onClick={() => setUseAlignment(true)} className={cn('rounded-full px-2.5 py-1 font-bold', useAlignment ? 'bg-compare text-white' : 'text-secondary')}>자동 정렬</button>
            <button type="button" onClick={() => setUseAlignment(false)} className={cn('rounded-full px-2.5 py-1 font-bold', !useAlignment ? 'bg-primary text-white' : 'text-secondary')}>원본 위치</button>
          </div>
        </div>
      )}
      {currentAlignment?.reason === 'page-size-changed' && (
        <div className="flex items-center gap-2 border-b border-danger/20 bg-danger-subtle/45 px-4 py-2 text-[10px] font-bold text-danger"><AlertCircle className="size-3.5" />페이지 실제 크기가 달라 자동 정렬하지 않았습니다. 규격/도면 크기 변경 여부를 확인하세요.</div>
      )}
      {result.alignmentSuppressedCount > 0 && (
        <div className="border-b border-border bg-subtle px-4 py-1.5 text-[9px] text-secondary">전체 대지 이동 {result.alignmentSuppressedCount}건은 의미 없는 위치 변경으로 분류하여 결과 목록에서 숨겼습니다.</div>
      )}
      <div className="border-b border-border bg-subtle/60 px-4 py-1.5 text-[9px] text-secondary">
        {result.routing.escalated
          ? `자동 모델 라우팅 · LUNA high 1차 검수 후 로컬 후보 ${result.routing.unresolvedBeforeEscalation}건이 남아 SOL high로 재검수했습니다.${result.routing.remainingUnresolved ? ` 최종 미해결 후보 ${result.routing.remainingUnresolved}건은 직접 확인이 필요합니다.` : ''}`
          : result.routing.initialModel.includes('luna')
            ? '자동 모델 라우팅 · 텍스트 레이어가 안정적이어서 LUNA high로 검수했습니다.'
            : '자동 모델 라우팅 · OCR/보호 정보/정밀 신호를 감지해 SOL high로 검수했습니다.'}
      </div>

      <div className={cn(
        'grid min-h-0 flex-1',
        pageRailOpen && inspectorOpen && 'lg:grid-cols-[104px_minmax(0,1fr)_420px]',
        pageRailOpen && !inspectorOpen && 'lg:grid-cols-[104px_minmax(0,1fr)]',
        !pageRailOpen && inspectorOpen && 'lg:grid-cols-[minmax(0,1fr)_420px]',
        !pageRailOpen && !inspectorOpen && 'lg:grid-cols-1',
      )}>
        {pageRailOpen && (
          <aside className="min-h-0 overflow-y-auto border-b border-border bg-subtle/55 p-2.5 lg:border-r lg:border-b-0" aria-label="비교 페이지 목록">
            <div className="mb-3 flex items-center justify-between text-[10px] font-bold text-secondary"><span>페이지</span><span>{selectedPage}/{pageCount}</span></div>
            <div className="flex gap-2 overflow-x-auto lg:flex-col lg:overflow-x-visible">
              {Array.from({ length: pageCount }, (_, index) => index + 1).map(page => (
                <button key={page} type="button" onClick={() => setSelectedPage(page)} className={cn('relative grid h-20 w-[78px] shrink-0 place-items-center rounded-control border bg-panel text-[18px] font-extrabold transition-colors', selectedPage === page ? 'border-image text-image ring-2 ring-image/15' : 'border-border text-secondary hover:border-border-strong')}>
                  {page}
                  {issueCountByPage[page] > 0 && <span className="absolute right-1 top-1 grid size-5 place-items-center rounded-full bg-warning text-[9px] text-white">{issueCountByPage[page]}</span>}
                  {alignmentForPage(result, page)?.applied && <span className="absolute bottom-1 left-1 rounded-full bg-compare-subtle px-1.5 py-0.5 text-[8px] font-bold text-compare">정렬</span>}
                </button>
              ))}
            </div>
          </aside>
        )}

        <div ref={attachViewer} {...viewportProps} className={cn('relative min-h-0 overflow-auto bg-subtle p-4 sm:p-5', zoom > 100 && (dragging ? 'cursor-grabbing' : 'cursor-grab'))}>
          {error && <div className="mx-auto max-w-md rounded-control border border-danger/30 bg-danger-subtle p-4 text-center text-[12px] text-danger">{error}</div>}
          {viewMode === 'side' && (
            <div className="mx-auto flex w-max items-start gap-4">
              <div><div className="mb-1.5 text-[10px] font-extrabold text-danger">BEFORE · 원본</div>{renderSurface('before', { onSurface: setBeforeSurface })}</div>
              <div><div className="mb-1.5 text-[10px] font-extrabold text-success">AFTER · 수정본 {useAlignment && currentAlignment?.applied ? '· 자동 정렬' : ''}</div>{renderSurface('after')}</div>
            </div>
          )}

          {viewMode === 'swipe' && (
            <div className="mx-auto w-max">
              <div className="mb-3 flex items-center gap-3 rounded-control border border-border bg-panel px-3 py-2 text-[10px] font-bold text-secondary">
                <span>BEFORE</span><input type="range" min={0} max={100} value={sliderPos} onChange={event => setSliderPos(Number(event.target.value))} className="w-56 accent-compare" /><span>AFTER</span>
              </div>
              <div className="relative" style={{ width: beforeSurface?.width }}>
                {renderSurface('before', { onSurface: setBeforeSurface })}
                {beforeSurface && <div className="absolute inset-y-0 left-0 z-30 overflow-hidden" style={{ width: `${sliderPos}%` }}><div style={{ width: beforeSurface.width }}>{renderSurface('after')}</div></div>}
                <div className="pointer-events-none absolute inset-y-0 z-40 w-0.5 bg-compare shadow" style={{ left: `${sliderPos}%` }} />
              </div>
            </div>
          )}

          {viewMode === 'overlay' && (
            <div className="mx-auto w-max">
              <div className="mb-3 flex flex-wrap items-center gap-3 rounded-control border border-border bg-panel px-3 py-2 text-[10px] font-bold text-secondary">
                <span>After 투명도</span><input type="range" min={0} max={100} value={overlayOpacity * 100} onChange={event => setOverlayOpacity(Number(event.target.value) / 100)} className="w-44 accent-compare" /><span>{Math.round(overlayOpacity * 100)}%</span>
                <span className="h-4 w-px bg-border" />
                <button type="button" onClick={() => setBlendMode('difference')} className={cn('rounded-full px-2 py-1', blendMode === 'difference' ? 'bg-primary text-white' : 'bg-subtle')}>차이 분석</button>
                <button type="button" onClick={() => setBlendMode('normal')} className={cn('rounded-full px-2 py-1', blendMode === 'normal' ? 'bg-primary text-white' : 'bg-subtle')}>투명 겹침</button>
              </div>
              <div className="relative" style={{ width: beforeSurface?.width }}>
                {renderSurface('before', { onSurface: setBeforeSurface })}
                {beforeSurface && renderSurface('after', {
                  className: 'absolute left-0 top-0',
                  style: { opacity: overlayOpacity, mixBlendMode: blendMode === 'difference' ? 'difference' : 'normal' },
                })}
              </div>
            </div>
          )}
        </div>

        {inspectorOpen && (
          <aside className="flex min-h-0 flex-col overflow-hidden border-t border-border bg-panel lg:border-t-0 lg:border-l" aria-label="AI 비교 결과 상세">
            <div className="border-b border-border px-5 py-4">
              <div className="flex items-center justify-between gap-2"><div><p className="text-[10px] font-extrabold text-image">AI 전체 비교</p><h3 className="mt-0.5 text-[14px] font-extrabold text-primary">{selectedPage}페이지 변경 {pageFindings.length}건</h3></div><span className="rounded-full border border-border bg-subtle px-2 py-1 text-[9px] font-bold text-secondary">검수율 {reviewRate}%</span></div>
              <p className="mt-1 text-[9px] text-secondary">{result.provider} · {result.model || 'GPT'} · {result.routing.escalated ? 'LUNA→SOL 자동 재검수' : result.routing.initialModel.includes('luna') ? 'LUNA 자동 검수' : 'SOL 정밀 검수'} · 패키지 {(result.packageSummary.combinedBytes / 1024 / 1024).toFixed(1)}MiB{result.usage?.totalTokens ? ` · ${Math.round(result.usage.totalTokens).toLocaleString()} tokens${result.usage.estimated ? ' 추정' : ''}` : ''}</p>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto">
              {pageFindings.length > 1 && <div className="space-y-1 border-b border-border bg-subtle/50 p-2.5">{pageFindings.map(finding => <button key={finding.id} type="button" onClick={() => selectFinding(finding)} className={cn('flex w-full items-center justify-between gap-2 rounded-control border px-3 py-2 text-left text-[10px]', selectedFinding?.id === finding.id ? 'border-image bg-panel text-primary' : 'border-transparent text-secondary hover:bg-panel')}><span className="truncate font-bold">{CATEGORY_LABEL[finding.category]} · {finding.description}</span><span className="shrink-0 font-mono text-[8px]">{Math.round(finding.confidence * 100)}%</span></button>)}</div>}

              {selectedFinding ? (
                <div className="space-y-5 px-6 py-5">
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className={cn('rounded-full border px-2 py-0.5 text-[9px] font-extrabold', selectedFinding.severity === 'critical' ? 'border-danger/30 bg-danger-subtle text-danger' : selectedFinding.severity === 'high' ? 'border-warning/30 bg-warning-subtle text-warning' : 'border-compare/25 bg-compare-subtle text-compare')}>{SEVERITY_LABEL[selectedFinding.severity]}</span>
                      <span className="rounded-full border border-border bg-subtle px-2 py-0.5 text-[9px] font-bold text-secondary">{CATEGORY_LABEL[selectedFinding.category]}</span>
                      <span className="text-[9px] font-mono text-muted">AI {Math.round(selectedFinding.confidence * 100)}%</span>
                    </div>
                    <h4 className="mt-3 text-[15px] font-extrabold leading-6 text-primary">{selectedFinding.description}</h4>
                  </div>

                  {(selectedFinding.beforeText || selectedFinding.afterText) && <div className="grid gap-2"><div className="rounded-control border border-danger/20 bg-danger-subtle/40 p-3"><span className="block text-[9px] font-extrabold text-danger">Before</span><strong className="mt-1 block break-words font-mono text-[12px] text-primary">{selectedFinding.beforeText || '—'}</strong></div><div className="rounded-control border border-success/20 bg-success-subtle/40 p-3"><span className="block text-[9px] font-extrabold text-success">After</span><strong className="mt-1 block break-words font-mono text-[12px] text-primary">{selectedFinding.afterText || '—'}</strong></div></div>}

                  <div className="rounded-control border border-border bg-subtle p-3 text-[10px] leading-5 text-secondary">AI 제안: <strong className="text-primary">{selectedFinding.suggestedDisposition === 'fix_required' ? '수정 필요 가능성이 높음' : selectedFinding.suggestedDisposition === 'likely_nuisance' ? '의미 없는 편집 가능성' : '사람 확인 필요'}</strong></div>

                  <div>
                    <p className="mb-2 text-[10px] font-extrabold text-primary">최종 판정</p>
                    <div className="grid grid-cols-2 gap-2">
                      {(['fix_required', 'intended', 'review', 'ignore'] as const).map(value => <button key={value} type="button" onClick={() => onDisposition(selectedFinding.id, value)} className={cn('rounded-control border px-3 py-2 text-[10px] font-extrabold transition-colors', dispositions[selectedFinding.id] === value ? value === 'fix_required' ? 'border-danger bg-danger text-white' : value === 'intended' ? 'border-success bg-success text-white' : value === 'review' ? 'border-warning bg-warning text-white' : 'border-primary bg-primary text-white' : 'border-border bg-panel text-secondary hover:border-border-strong')}>{DISPOSITION_LABEL[value]}</button>)}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="grid place-items-center px-6 py-16 text-center"><div><CheckCircle2 className="mx-auto size-8 text-success" /><h4 className="mt-3 text-[14px] font-extrabold text-primary">현재 페이지에 의미 있는 변경이 없습니다</h4><p className="mt-1 text-[10px] leading-5 text-secondary">대지 전체 이동은 자동 정렬 후 결과에서 제외합니다.</p></div></div>
              )}
            </div>
          </aside>
        )}
      </div>
    </section>
  );
}
