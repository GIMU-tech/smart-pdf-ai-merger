import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  Check,
  ChevronLeft,
  ChevronRight,
  FileSearch,
  Loader2,
  MapPin,
  Maximize2,
  Minus,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  X,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import {
  CANVAS_MAX_ZOOM,
  CANVAS_MIN_ZOOM,
  useCanvasPanZoom,
} from '../../ui/hooks/useCanvasPanZoom';
import { Button } from '../../ui/primitives/Button';
import { WorkspaceToolbar } from '../../ui/shell/WorkspaceToolbar';
import {
  getWritingCorrectionLabel,
  isInlineTextCorrectionFinding,
  tightenInlineTextCorrectionRegion,
} from './findingPresentation';
import type { PreflightFinding, PreflightReport, ReviewEvidence } from './preflightTypes';

type Region = NonNullable<ReviewEvidence['regions']>[number];
type RenderedThumbnail = { dataUrl: string; width: number; height: number };
type PageSurface = { width: number; height: number };
export type ReviewDecision = 'confirmed' | 'dismissed';

const MAX_RENDER_SIDE = 8192;
const MAX_RENDER_PIXELS = 32_000_000;

const STATUS_LABEL = { fail: '수정 필요', review: '직접 확인', pass: '문제 없음' } as const;
const STATUS_ORDER: Record<PreflightFinding['status'], number> = { fail: 0, review: 1, pass: 2 };

function normalize(value?: string) {
  return value?.normalize('NFKC').replace(/\s+/g, ' ').trim() ?? '';
}

export function findFindingRegion(report: PreflightReport, finding: PreflightFinding): Region | undefined {
  const found = normalize(finding.foundText);
  if (!found) return undefined;
  const compact = found.replace(/\s+/g, '');
  const regions = report.evidence
    .filter(evidence => evidence.page === finding.page && finding.evidenceIds.includes(evidence.id))
    .flatMap(evidence => evidence.regions ?? []);

  const region = regions
    .map(region => {
      const text = normalize(region.normalizedText ?? region.text);
      const regionCompact = region.compactText ?? text.replace(/\s+/g, '');
      const score = text === found ? 100
        : text.includes(found) ? 80
          : regionCompact === compact ? 70
            : regionCompact.includes(compact) ? 50
              : 0;
      return { region, score };
    })
    .filter(candidate => candidate.score > 0)
    .sort((left, right) => right.score - left.score || left.region.bbox.width - right.region.bbox.width)[0]?.region;
  return region ? tightenInlineTextCorrectionRegion(finding, region) : undefined;
}

function findingExplanation(finding: PreflightFinding): string {
  if (finding.foundText && finding.expectedText) {
    return `현재 문구와 제안 문구가 다릅니다. 원본 위치를 보고 적절한 표기인지 확인해 주세요.`;
  }
  if (finding.suggestedFix) return finding.suggestedFix;
  return '자동으로 확정하기 어려운 항목입니다. 표시된 페이지를 직접 확인해 주세요.';
}

async function renderPdfThumbnail(pdf: any, pageNumber: number, maxWidth: number, quality = 0.86): Promise<RenderedThumbnail> {
  const page = await pdf.getPage(pageNumber);
  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(4, maxWidth / Math.max(base.width, 1));
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) throw new Error('PDF 미리보기 캔버스를 만들지 못했습니다.');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: context, viewport }).promise;
  return {
    dataUrl: canvas.toDataURL('image/jpeg', quality),
    width: canvas.width,
    height: canvas.height,
  };
}

export function PreflightVisualReview({
  file,
  report,
  initialFindingId,
  decisions,
  onDecision,
  onBack,
}: {
  file: File;
  report: PreflightReport;
  initialFindingId?: string | null;
  decisions: Record<string, ReviewDecision>;
  onDecision: (findingId: string, decision: ReviewDecision) => void;
  onBack: () => void;
}) {
  const [pageRailOpen, setPageRailOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const pdfRef = useRef<any>(null);
  const renderSequenceRef = useRef(0);
  const pageCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const findings = useMemo(
    () => report.findings.filter(finding => finding.status !== 'pass')
      .sort((left, right) => left.page - right.page || STATUS_ORDER[left.status] - STATUS_ORDER[right.status]),
    [report.findings],
  );
  const initialIndex = Math.max(0, findings.findIndex(finding => finding.id === initialFindingId));
  const [selectedIndex, setSelectedIndex] = useState(initialIndex);
  const [selectedPage, setSelectedPage] = useState(findings[initialIndex]?.page ?? 1);
  const [pageCount, setPageCount] = useState(Math.max(1, ...report.evidence.map(evidence => evidence.page)));
  const [pageSurface, setPageSurface] = useState<PageSurface | null>(null);
  const [thumbnails, setThumbnails] = useState<Record<number, string>>({});
  const [pdfReady, setPdfReady] = useState(0);
  const [viewerElement, setViewerElement] = useState<HTMLDivElement | null>(null);
  const [viewerWidth, setViewerWidth] = useState(0);
  const [zoom, setZoom] = useState(100);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const {
    rootRef: viewerRef,
    dragging,
    zoomIn,
    zoomOut,
    resetZoom,
    viewportProps,
  } = useCanvasPanZoom({ zoom, setZoom });
  const attachViewer = useCallback((node: HTMLDivElement | null) => {
    setViewerElement(node);
    viewerRef(node);
  }, [viewerRef]);

  const selectedFinding = findings[selectedIndex];
  const correctionLabel = selectedFinding ? getWritingCorrectionLabel(selectedFinding) : null;
  const writingCorrection = correctionLabel !== null;
  const reviewProgress = findings.length > 0 ? Math.round(((selectedIndex + 1) / findings.length) * 100) : 0;
  const selectedRegion = selectedFinding ? findFindingRegion(report, selectedFinding) : undefined;
  const pageNumbers = useMemo(() => {
    const evidencePages = [...new Set(report.evidence.map(evidence => evidence.page))].sort((a, b) => a - b);
    return evidencePages.length ? evidencePages.slice(0, 30) : Array.from({ length: Math.min(pageCount, 30) }, (_, index) => index + 1);
  }, [pageCount, report.evidence]);
  const issueCountByPage = useMemo(() => findings.reduce<Record<number, number>>((counts, finding) => {
    counts[finding.page] = (counts[finding.page] ?? 0) + 1;
    return counts;
  }, {}), [findings]);
  const pageMarkers = useMemo(() => findings.map((finding, index) => ({
    finding,
    index,
    region: findFindingRegion(report, finding),
    inlineTextCorrection: isInlineTextCorrectionFinding(finding),
  })).filter(item => item.finding.page === selectedPage && item.region), [findings, report, selectedPage]);

  useEffect(() => {
    let cancelled = false;
    const open = async () => {
      setLoading(true);
      setError(null);
      try {
        const pdfjs = await import('pdfjs-dist');
        pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.mjs', import.meta.url).toString();
        const pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
        if (cancelled) return void pdf.destroy?.();
        pdfRef.current = pdf;
        setPageCount(pdf.numPages);
        setPdfReady(current => current + 1);
        const previewPages = pageNumbers.filter(page => page <= pdf.numPages);
        for (const page of previewPages) {
          if (cancelled) break;
          const thumbnail = await renderPdfThumbnail(pdf, page, 160, 0.55);
          setThumbnails(current => ({ ...current, [page]: thumbnail.dataUrl }));
        }
      } catch (cause) {
        if (!cancelled) setError(cause instanceof Error ? cause.message : 'PDF를 열지 못했습니다.');
      }
    };
    void open();
    return () => {
      cancelled = true;
      const pdf = pdfRef.current;
      pdfRef.current = null;
      void pdf?.destroy?.();
    };
  }, [file]);

  useEffect(() => {
    if (!viewerElement) return;
    const measure = () => {
      const style = window.getComputedStyle(viewerElement);
      const horizontalPadding = Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.paddingRight);
      setViewerWidth(Math.max(1, viewerElement.clientWidth - horizontalPadding));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewerElement);
    return () => observer.disconnect();
  }, [viewerElement]);

  useEffect(() => {
    const pdf = pdfRef.current;
    const canvas = pageCanvasRef.current;
    if (!pdf || !canvas || viewerWidth <= 0 || selectedPage < 1 || selectedPage > pageCount) return;
    const sequence = ++renderSequenceRef.current;
    let renderTask: any = null;
    setLoading(true);
    setError(null);
    const render = async () => {
      const page = await pdf.getPage(selectedPage);
      if (renderSequenceRef.current !== sequence) return;

      const base = page.getViewport({ scale: 1 });
      const cssWidth = Math.max(1, viewerWidth * (zoom / 100));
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

      setPageSurface({ width: cssWidth, height: cssHeight });
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      canvas.style.width = `${cssWidth}px`;
      canvas.style.height = `${cssHeight}px`;
      const context = canvas.getContext('2d', { alpha: false });
      if (!context) throw new Error('PDF 페이지 캔버스를 만들지 못했습니다.');
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      renderTask = page.render({ canvasContext: context, viewport });
      await renderTask.promise;
    };

    void render().catch(cause => {
      const cancelled = cause instanceof Error && cause.name === 'RenderingCancelledException';
      if (!cancelled && renderSequenceRef.current === sequence) {
        setError(cause instanceof Error ? cause.message : '페이지를 표시하지 못했습니다.');
      }
    }).finally(() => {
      if (renderSequenceRef.current === sequence) setLoading(false);
    });

    return () => {
      if (renderSequenceRef.current === sequence) renderSequenceRef.current += 1;
      renderTask?.cancel?.();
    };
  }, [pageCount, pdfReady, selectedPage, viewerWidth, zoom]);

  useEffect(() => {
    if (!selectedFinding) return;
    setSelectedPage(selectedFinding.page);
  }, [selectedFinding?.id]);

  const selectFinding = (index: number) => {
    const bounded = Math.max(0, Math.min(findings.length - 1, index));
    setSelectedIndex(bounded);
    if (findings[bounded]) setSelectedPage(findings[bounded].page);
  };
  const decide = (decision: ReviewDecision) => {
    if (!selectedFinding) return;
    onDecision(selectedFinding.id, decision);
    if (selectedIndex < findings.length - 1) selectFinding(selectedIndex + 1);
  };

  if (!selectedFinding) {
    return (
      <div className="rounded-panel border border-border bg-panel px-6 py-16 text-center">
        <Check className="mx-auto size-8 text-success" />
        <h2 className="mt-3 text-[18px] font-extrabold text-primary">표시할 확인 항목이 없습니다</h2>
        <Button className="mt-5" variant="outline" onClick={onBack}>결과 목록으로 돌아가기</Button>
      </div>
    );
  }

  return (
    <section className="flex h-full min-h-0 flex-col overflow-hidden bg-panel" aria-label="PDF 문제 위치 검토">
      <WorkspaceToolbar className="justify-between" aria-label="제작검수 작업 도구">
        <div className="flex min-w-0 items-center gap-3">
          <Button variant="ghost" size="sm" startIcon={<ChevronLeft className="size-4" />} onClick={onBack}>결과 목록</Button>
          <span className="hidden h-5 w-px bg-border sm:block" />
          <div className="hidden min-w-0 sm:block">
            <p className="max-w-[320px] truncate text-[12px] font-extrabold text-primary">{file.name}</p>
            <p className="text-[10px] text-secondary">PDF 문제 위치 검토 · {findings.length}개 항목</p>
          </div>
        </div>
        <div className="ml-auto flex items-center gap-1.5">
          <Button
            aria-label={pageRailOpen ? '페이지 목록 접기' : '페이지 목록 펼치기'}
            title={pageRailOpen ? '페이지 목록 접기' : '페이지 목록 펼치기'}
            variant="outline"
            size="sm"
            onClick={() => setPageRailOpen(open => !open)}
          >
            {pageRailOpen ? <PanelLeftClose className="size-3.5" /> : <PanelLeftOpen className="size-3.5" />}
          </Button>
          {!inspectorOpen && <Button
            aria-label="검수 상세 펼치기"
            title="검수 상세 펼치기"
            variant="outline"
            size="sm"
            startIcon={<PanelRightOpen className="size-3.5" />}
            onClick={() => setInspectorOpen(true)}
          >
            검수 상세
          </Button>}
          <Button
            aria-label={!pageRailOpen && !inspectorOpen ? '검수 패널 복원' : '대지 집중 보기'}
            title={!pageRailOpen && !inspectorOpen ? '검수 패널 복원' : '대지 집중 보기'}
            variant="outline"
            size="sm"
            onClick={() => {
              const focused = !pageRailOpen && !inspectorOpen;
              setPageRailOpen(focused);
              setInspectorOpen(focused);
            }}
          >
            <Maximize2 className="size-3.5" />
          </Button>
          <span className="mr-1 hidden text-[10px] text-secondary md:inline">Ctrl + 휠 확대·축소 · 확대 후 드래그 이동</span>
          <Button aria-label="축소" variant="outline" size="sm" disabled={zoom <= CANVAS_MIN_ZOOM} onClick={zoomOut}><Minus className="size-3.5" /></Button>
          <button type="button" aria-label="확대 비율 100%로 초기화" className="w-14 text-center text-[12px] font-bold text-primary hover:text-image" onClick={resetZoom}>{zoom}%</button>
          <Button aria-label="확대" variant="outline" size="sm" disabled={zoom >= CANVAS_MAX_ZOOM} onClick={zoomIn}><Plus className="size-3.5" /></Button>
        </div>
      </WorkspaceToolbar>

      <div className={cn(
        'grid min-h-0 flex-1',
        pageRailOpen && inspectorOpen && 'lg:grid-cols-[104px_minmax(0,1fr)_420px]',
        pageRailOpen && !inspectorOpen && 'lg:grid-cols-[104px_minmax(0,1fr)]',
        !pageRailOpen && inspectorOpen && 'lg:grid-cols-[minmax(0,1fr)_420px]',
        !pageRailOpen && !inspectorOpen && 'lg:grid-cols-1',
      )}>
        {pageRailOpen && <aside className="min-h-0 overflow-y-auto border-b border-border bg-subtle/55 p-2.5 lg:border-r lg:border-b-0" aria-label="PDF 페이지 목록">
          <div className="mb-3 flex items-center justify-between text-[11px] font-bold text-secondary"><span>페이지</span><span>{selectedPage} / {pageCount}</span></div>
          <div className="flex gap-3 overflow-x-auto pb-1 lg:flex-col lg:overflow-x-visible">
            {pageNumbers.map(page => (
              <button key={page} type="button" onClick={() => setSelectedPage(page)} className={cn('relative w-[82px] shrink-0 rounded-control border bg-panel p-1.5 text-left transition-colors', selectedPage === page ? 'border-image ring-2 ring-image/15' : 'border-border hover:border-border-strong')}>
                <div className="aspect-[.72] overflow-hidden bg-white">
                  {thumbnails[page] ? <img src={thumbnails[page]} alt={`${page}페이지 미리보기`} className="h-full w-full object-contain" /> : <span className="grid h-full place-items-center"><Loader2 className="size-4 animate-spin text-muted" /></span>}
                </div>
                <span className="mt-1.5 block text-center text-[11px] font-bold text-primary">{page}</span>
                {issueCountByPage[page] > 0 && <span className="absolute right-0.5 top-0.5 grid size-5 place-items-center rounded-full bg-warning text-[10px] font-extrabold text-white">{issueCountByPage[page]}</span>}
              </button>
            ))}
          </div>
          <div className="mt-4 hidden space-y-2 border-t border-border pt-4 text-[10px] lg:block">
            <p className="flex items-center gap-2 text-warning"><span className="size-2 rounded-full bg-warning" />직접 확인 {report.summary.review}</p>
            <p className="flex items-center gap-2 text-danger"><span className="size-2 rounded-full bg-danger" />수정 필요 {report.summary.fail}</p>
          </div>
        </aside>}

        <div
          ref={attachViewer}
          data-testid="preflight-pdf-viewport"
          {...viewportProps}
          className={cn('relative min-h-0 overflow-auto bg-subtle p-4 sm:p-5', zoom > 100 && (dragging ? 'cursor-grabbing' : 'cursor-grab'))}
        >
          {error && <div className="mx-auto max-w-md rounded-control border border-danger/30 bg-danger-subtle p-4 text-center text-[12px] text-danger">{error}</div>}
          {loading && <div className="absolute inset-0 z-20 grid place-items-center bg-subtle/70"><span className="inline-flex items-center gap-2 rounded-full border border-border bg-panel px-4 py-2 text-[12px] font-bold text-secondary"><Loader2 className="size-4 animate-spin" />PDF 페이지 준비 중</span></div>}
          <div
            className={cn('relative mx-auto overflow-hidden bg-white shadow-[0_8px_26px_rgba(15,23,42,0.12)]', !pageSurface && 'invisible')}
            style={pageSurface ? { width: `${pageSurface.width}px`, height: `${pageSurface.height}px` } : undefined}
          >
                <canvas ref={pageCanvasRef} aria-label={`PDF ${selectedPage}페이지`} className="block select-none" />
                {pageSurface && pageMarkers.map(({ finding, index, region, inlineTextCorrection }) => region && (
                  <button
                    key={finding.id}
                    type="button"
                    aria-label={`${index + 1}번 문제: ${finding.foundText ?? finding.ruleLabel ?? '확인 항목'}`}
                    data-highlight-style={inlineTextCorrection ? 'underline' : 'box'}
                    onClick={() => selectFinding(index)}
                    className={cn(
                      'absolute z-10 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus',
                      inlineTextCorrection ? 'border-x-0 border-t-0 border-b-[3px]' : 'rounded-sm border-2',
                      finding.id === selectedFinding.id
                        ? inlineTextCorrection ? 'border-image bg-image/5 hover:bg-image/10' : 'border-image bg-image/20'
                        : finding.status === 'fail'
                          ? inlineTextCorrection ? 'border-danger bg-danger/5 hover:bg-danger/10' : 'border-danger bg-danger/12 hover:bg-danger/20'
                          : inlineTextCorrection ? 'border-warning bg-warning/5 hover:bg-warning/10' : 'border-warning bg-warning/16 hover:bg-warning/25',
                    )}
                    style={{
                      left: `${region.bbox.x * 100}%`,
                      top: `${region.bbox.y * 100}%`,
                      width: `${Math.max(region.bbox.width * 100, 1.5)}%`,
                      height: `${Math.max(region.bbox.height * 100, 1.3)}%`,
                    }}
                  >
                    <span className={cn('absolute -right-2.5 -top-2.5 grid size-5 place-items-center rounded-full text-[10px] font-extrabold text-white shadow-sm', finding.id === selectedFinding.id ? 'bg-image' : finding.status === 'fail' ? 'bg-danger' : 'bg-warning')}>{index + 1}</span>
                  </button>
                ))}
          </div>
        </div>

        {inspectorOpen && <aside className="flex min-h-0 flex-col overflow-hidden border-t border-border bg-panel lg:border-t-0 lg:border-l" aria-label="선택한 검수 항목">
          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
            <div className="flex items-center justify-between gap-3">
              <span className={cn('text-[10px] font-extrabold', selectedFinding.status === 'fail' ? 'text-danger' : 'text-warning')}>{STATUS_LABEL[selectedFinding.status]} · {selectedFinding.source === 'ai' ? 'AI 제안 · 확정 아님' : '로컬 검사'}</span>
              <Button
                variant="ghost"
                size="sm"
                endIcon={<PanelRightClose className="size-3.5" />}
                onClick={() => setInspectorOpen(false)}
              >
                상세 접기
              </Button>
            </div>

            <div className="mt-4 rounded-panel border border-border bg-subtle/55 p-4">
              <div className="flex items-end justify-between gap-4">
                <div>
                  <p className="text-[20px] font-extrabold tracking-[-0.03em] text-primary">문제 {selectedIndex + 1} <span className="text-secondary">/ {findings.length}</span></p>
                  <p className="mt-1 text-[11px] font-bold text-secondary">{selectedFinding.page}페이지 · {STATUS_LABEL[selectedFinding.status]}</p>
                </div>
                <span className="text-[11px] font-extrabold text-image">{reviewProgress}% 완료</span>
              </div>
              <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-selected" role="progressbar" aria-label="검수 진행률" aria-valuemin={0} aria-valuemax={100} aria-valuenow={reviewProgress}>
                <div className="h-full rounded-full bg-image transition-[width]" style={{ width: `${reviewProgress}%` }} />
              </div>
            </div>

            <h2 className="mt-6 text-[20px] font-extrabold tracking-[-0.03em] text-primary">{correctionLabel ?? selectedFinding.ruleLabel ?? '표기 확인'}</h2>

            <div className="mt-5 space-y-3">
              <div>
                <span className={cn('inline-flex items-center gap-1.5 text-[11px] font-extrabold', writingCorrection ? 'text-danger' : 'text-secondary')}>
                  <span className={cn('grid size-5 place-items-center rounded-full', writingCorrection ? 'bg-danger-subtle' : 'bg-subtle')}><Minus className="size-3" /></span>
                  {writingCorrection ? '틀린 부분' : '현재'}
                </span>
                <div className={cn('mt-2 rounded-control border px-4 py-3.5 font-mono text-[14px] font-bold text-primary', writingCorrection ? 'border-danger/25 bg-danger-subtle/55' : 'border-border bg-subtle')}>{selectedFinding.foundText ?? '값을 찾지 못함'}</div>
              </div>

              <ArrowDown className="mx-auto size-4 text-muted" aria-hidden="true" />

              <div>
                <span className={cn('inline-flex items-center gap-1.5 text-[11px] font-extrabold', writingCorrection ? 'text-success' : 'text-secondary')}>
                  <span className={cn('grid size-5 place-items-center rounded-full', writingCorrection ? 'bg-success-subtle' : 'bg-subtle')}><Plus className="size-3" /></span>
                  {writingCorrection ? '고칠 내용' : '제안'}
                </span>
                <div className={cn('mt-2 rounded-control border px-4 py-3.5 font-mono text-[14px] font-bold text-primary', writingCorrection ? 'border-success/25 bg-success-subtle/55' : 'border-image/25 bg-image-subtle/45')}>{selectedFinding.expectedText ?? '직접 확인'}</div>
              </div>

              {!writingCorrection && <div className="pt-1"><span className="text-[10px] font-bold text-secondary">설명</span><p className="mt-1.5 text-[12px] leading-5 text-secondary">{findingExplanation(selectedFinding)}</p></div>}
              <div className={cn('flex items-start gap-2 rounded-control border px-3 py-2.5 text-[11px] leading-5', selectedRegion ? 'border-success/20 bg-success-subtle/35 text-secondary' : 'border-warning/25 bg-warning-subtle/45 text-primary')}>
                {selectedRegion ? <MapPin className="mt-0.5 size-3.5 shrink-0 text-success" /> : <FileSearch className="mt-0.5 size-3.5 shrink-0 text-warning" />}
                <span>{selectedRegion ? `${selectedFinding.page}페이지에서 문구 위치를 표시했습니다.` : `${selectedFinding.page}페이지는 확인했지만 정확한 문구 좌표는 없어 페이지에서 직접 찾아야 합니다.`}</span>
              </div>
            </div>

            {decisions[selectedFinding.id] && <div className="mt-5 flex items-center gap-2 rounded-control bg-success-subtle px-3 py-2 text-[11px] font-bold text-success"><Check className="size-3.5" />{decisions[selectedFinding.id] === 'confirmed' ? '수정 확인으로 표시했습니다.' : '문제 아님으로 표시했습니다.'}</div>}

            <div className="mt-6 grid gap-2">
              <Button className="border-image bg-image hover:border-image hover:bg-image hover:brightness-95" startIcon={<Check className="size-3.5" />} onClick={() => decide('confirmed')}>수정 확인</Button>
              <Button variant="outline" startIcon={<X className="size-3.5" />} onClick={() => decide('dismissed')}>문제 아님</Button>
            </div>
          </div>

          <div className="shrink-0 border-t border-border bg-panel px-4 py-3.5">
            <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
              <Button className="justify-self-start" variant="ghost" size="sm" disabled={selectedIndex === 0} startIcon={<ChevronLeft className="size-3.5" />} onClick={() => selectFinding(selectedIndex - 1)}>이전 문제</Button>
              <span className="whitespace-nowrap text-[11px] font-bold text-secondary">{selectedIndex + 1} / {findings.length}</span>
              <Button className="justify-self-end" variant="ghost" size="sm" disabled={selectedIndex === findings.length - 1} endIcon={<ChevronRight className="size-3.5" />} onClick={() => selectFinding(selectedIndex + 1)}>다음 문제</Button>
            </div>
          </div>
        </aside>}
      </div>
    </section>
  );
}
