import React, { useState, useRef, useCallback, useMemo, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { PDFDocument } from 'pdf-lib';
import {
  Upload, FileText, Loader2, AlertCircle, X, ZoomIn, ZoomOut,
  ChevronLeft, ChevronRight, Hash, Type, LayoutTemplate, Box,
  MoveVertical, ImageIcon, CheckCircle2, Lock, Unlock,
  Layers, Columns, Split, CheckSquare, Square, Info, Sparkles, Filter, RotateCcw, ArrowRight,
  Eye, Bot, PanelLeftClose, PanelLeft, Maximize2, Minimize2, Search
} from 'lucide-react';
import { cn } from '../../lib/utils';
import { PageHeader } from '../../ui/layout/PageHeader';
import {
  CANVAS_MAX_ZOOM,
  CANVAS_MIN_ZOOM,
  CANVAS_ZOOM_STEP,
  clampCanvasZoom,
  useCanvasPanZoom,
} from '../../ui/hooks/useCanvasPanZoom';
import { Alert } from '../../ui/primitives/Alert';
import { Button } from '../../ui/primitives/Button';
import { EmptyState } from '../../ui/primitives/EmptyState';
import { Panel, PanelContent } from '../../ui/primitives/Panel';
import { NewWorkButton } from '../../ui/workflow/NewWorkButton';
import { comparePdfs } from '../pdf/pdfProcessingClient';
import {
  reviewComparisonResults,
  type CompareReportV2,
} from './compareAiReview';
import {
  runWholeDocumentComparison,
  type ComparisonAiFinding,
  type ComparisonDocumentReviewResult,
  type ComparisonHumanDisposition,
} from './comparisonDocumentReview';
import { ComparisonVisualReview } from './ComparisonVisualReview';

// ─── Types ─────────────────────────────────────────────────────────────────────
type Diff = {
  id?: string;
  type: string;
  rawIndex?: number;
  severity: string;
  desc?: string;
  before?: string;
  bbox: { x: number; y: number; width: number; height: number };
  textInfo?: {
    beforeStr: string;
    afterStr: string;
    diffs: Array<[number, string]>;
  };
};

type ReviewDetail = {
  label: string;
  before?: string;
  after?: string;
  desc?: string;
  severity?: 'critical' | 'high' | 'medium' | 'low' | string;
  relatedDiffs?: number[];
};

type ReviewItem = {
  id: string;
  category: 'identity' | 'spec' | 'warning' | 'text' | 'drawing' | 'layout';
  severity: 'critical' | 'high' | 'medium' | 'low';
  title: string;
  desc: string;
  before?: string;
  after?: string;
  bbox?: { x: number; y: number; width: number; height: number };
  relatedDiffs?: number[];
  confidence?: number;
  details?: ReviewDetail[];
  diffTypeCounts?: Record<string, number>;
  suppressedCount?: number;
  primaryDiffIndex?: number | null;
  relatedDiffIds?: string[];
  aiDecisionId?: string;
  aiSource?: 'deterministic' | 'ai';
  requiresHumanReview?: boolean;
};

type PageResult = {
  page: number;
  diffs: Diff[];
  reviewItems?: ReviewItem[];
  pageSummary?: string;
  base64A: string;
  base64B: string;
  normalization?: {
    scaleX?: number;
    scaleY?: number;
    offsetX?: number;
    offsetY?: number;
    requestedDPI?: number;
    effectiveDPI?: number;
    contentBoxA?: unknown;
    contentBoxB?: unknown;
  } | null;
};

function getReviewDisplayBbox(item: ReviewItem, page?: PageResult | null) {
  const rawIndex = item.primaryDiffIndex ?? item.relatedDiffs?.[0] ?? null;
  const rawBox = rawIndex != null && rawIndex >= 0 ? page?.diffs?.[rawIndex]?.bbox : undefined;
  return item.bbox || rawBox;
}

// Visual-only pages. In vector mode each src is a single-page PDF blob URL.
type VisualPage = {
  page: number;
  imgA: string;
  imgB: string;
  aspectA?: number;
  aspectB?: number;
};

type VisualPdfUrls = {
  urls: string[];
};

type SinglePagePdfUrl = {
  url: string;
  width: number;
  height: number;
};

type CompareMode = 'ai' | 'visual';

// ─── Severity / Type Metadata ─────────────────────────────────────────────────────
const META: Record<string, { label: string; color: string; ring: string; bg: string }> = {
  number_changed: { label: 'CRITICAL', color: 'text-rose-600', ring: '#e11d48', bg: 'rgba(225,29,72,' },
  text_modified: { label: 'HIGH', color: 'text-orange-600', ring: '#ea580c', bg: 'rgba(234,88,12,' },
  layout_changed: { label: 'HIGH', color: 'text-blue-600', ring: '#2563eb', bg: 'rgba(37,99,235,' },
  shape_resized: { label: 'MEDIUM', color: 'text-purple-600', ring: '#9333ea', bg: 'rgba(147,51,234,' },
  shape_modified: { label: 'MEDIUM', color: 'text-purple-600', ring: '#9333ea', bg: 'rgba(147,51,234,' },
  spacing_changed: { label: 'LOW', color: 'text-gray-500', ring: '#64748b', bg: 'rgba(100,116,139,' },
  design_changed: { label: 'LOW', color: 'text-gray-500', ring: '#64748b', bg: 'rgba(100,116,139,' },
};

const meta = (type: string) => META[type] || META.design_changed;

const REVIEW_META: Record<ReviewItem['category'], { label: string; icon: typeof Hash; color: string; bg: string }> = {
  identity: { label: '식별 정보', icon: Hash, color: 'text-rose-700', bg: 'bg-rose-50 border-rose-100' },
  spec: { label: '규격/중량', icon: Type, color: 'text-orange-700', bg: 'bg-orange-50 border-orange-100' },
  warning: { label: '주의 문구', icon: AlertCircle, color: 'text-amber-700', bg: 'bg-amber-50 border-amber-100' },
  text: { label: '문구', icon: Type, color: 'text-blue-700', bg: 'bg-blue-50 border-blue-100' },
  drawing: { label: '도면 변경', icon: ImageIcon, color: 'text-purple-700', bg: 'bg-purple-50 border-purple-100' },
  layout: { label: '레이아웃 참고', icon: MoveVertical, color: 'text-gray-600', bg: 'bg-gray-50 border-gray-200' },
};

const REVIEW_SEVERITY_LABEL: Record<string, string> = {
  critical: '필수',
  high: '중요',
  medium: '확인',
  low: '참고',
};

function overlayShortLabel(diff: Diff) {
  if (diff.type === 'number_changed') return '값 변경';
  if (diff.type === 'text_modified') return '문구 변경';
  if (diff.type === 'design_changed') return '도면 변화';
  if (diff.type === 'layout_changed') return '도형 변화';
  if (diff.type === 'shape_resized') return '크기 변경';
  if (diff.type === 'block_moved') return '위치 이동';
  return meta(diff.type).label || diff.type;
}

// ─── Smart Zoom Step Calculator ─────────────────────────────────────────────────
function getZoomStep(current: number, direction: 'in' | 'out'): number {
  void current;
  void direction;
  return CANVAS_ZOOM_STEP;
}

function clampZoom(z: number): number {
  return clampCanvasZoom(z);
}

// ─── Inline Diff Rendering Helper ──────────────────────────────────────────────────
function renderInlineDiff(diffs: Array<[number, string]> | undefined, originalText?: string) {
  if (!diffs) {
    return <span className="text-gray-700">{originalText || ''}</span>;
  }
  return (
    <span className="break-all leading-relaxed whitespace-pre-wrap font-sans">
      {diffs.map(([op, val], idx) => {
        if (op === -1) {
          return (
            <span key={idx} className="bg-rose-100 text-rose-700 line-through px-0.5 rounded mx-0.5 inline font-medium select-all">
              {val}
            </span>
          );
        } else if (op === 1) {
          return (
            <span key={idx} className="bg-emerald-100 text-emerald-700 border-b border-emerald-500 px-0.5 rounded mx-0.5 inline font-bold select-all">
              {val}
            </span>
          );
        } else {
          return <span key={idx} className="text-gray-700">{val}</span>;
        }
      })}
    </span>
  );
}

// ─── Overlay Box (DiffBox) with HUD Tooltip ──────────────────────────────────────────

function ReviewCropPreview({ page, item }: { page: PageResult; item: ReviewItem }) {
  const [preview, setPreview] = useState<{ before: string; after: string } | null>(null);
  const box = getReviewDisplayBbox(item, page);
  const shouldPreview = item.category === 'drawing' && !!box && !!page.base64A && !!page.base64B;

  useEffect(() => {
    if (!shouldPreview || !box) {
      setPreview(null);
      return;
    }

    let cancelled = false;
    const loadImage = (src: string) => new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = src.startsWith('data:') ? src : `data:image/png;base64,${src}`;
    });

    const cropImage = async (src: string) => {
      const img = await loadImage(src);
      const pad = Math.max(24, Math.min(box.width, box.height) * 0.16);
      const sx = Math.max(0, Math.floor(box.x - pad));
      const sy = Math.max(0, Math.floor(box.y - pad));
      const sw = Math.max(1, Math.min(img.naturalWidth - sx, Math.ceil(box.width + pad * 2)));
      const sh = Math.max(1, Math.min(img.naturalHeight - sy, Math.ceil(box.height + pad * 2)));
      const scale = Math.min(1, 360 / sw, 190 / sh);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(sw * scale));
      canvas.height = Math.max(1, Math.round(sh * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) return '';
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg', 0.82);
    };

    Promise.all([cropImage(page.base64A), cropImage(page.base64B)])
      .then(([before, after]) => {
        if (!cancelled) setPreview({ before, after });
      })
      .catch(() => {
        if (!cancelled) setPreview(null);
      });

    return () => {
      cancelled = true;
    };
  }, [shouldPreview, page.base64A, page.base64B, box?.x, box?.y, box?.width, box?.height]);

  if (!shouldPreview || !preview) return null;

  return (
    <div className="grid grid-cols-2 gap-1.5 rounded-lg border border-purple-100 bg-purple-50/40 p-1.5">
      <div className="min-w-0">
        <div className="mb-1 text-[8px] font-black uppercase tracking-wider text-rose-500">Before</div>
        <img src={preview.before} alt="Before crop" className="w-full h-20 rounded border border-rose-100 bg-white object-contain" />
      </div>
      <div className="min-w-0">
        <div className="mb-1 text-[8px] font-black uppercase tracking-wider text-emerald-600">After</div>
        <img src={preview.after} alt="After crop" className="w-full h-20 rounded border border-emerald-100 bg-white object-contain" />
      </div>
    </div>
  );
}

function DiffBox({ diff, scale, active, onHover, checked, overlayRole = 'after' }: {
  diff: Diff; scale: number; active: boolean; onHover: (v: boolean) => void; checked: boolean; key?: any;
  overlayRole?: 'before' | 'after';
}) {
  const m = meta(diff.type);
  if (overlayRole === 'before') {
    const size = active ? 14 : 10;
    return (
      <div
        onMouseEnter={() => onHover(true)}
        onMouseLeave={() => onHover(false)}
        className={cn(
          "absolute cursor-help rounded-full border-2 border-white shadow-md transition-all duration-150",
          checked ? "opacity-25" : "opacity-95"
        )}
        style={{
          left: diff.bbox.x * scale + (diff.bbox.width * scale) / 2 - size / 2,
          top: diff.bbox.y * scale + (diff.bbox.height * scale) / 2 - size / 2,
          width: size,
          height: size,
          backgroundColor: m.ring,
          boxShadow: active ? `0 0 0 5px ${m.ring}24, 0 0 14px ${m.ring}70` : `0 0 0 2px ${m.ring}20`,
          zIndex: active ? 35 : 12
        }}
        title={diff.desc || overlayShortLabel(diff)}
      >
        {active && (
          <div
            className="absolute left-1/2 top-full mt-2 -translate-x-1/2 whitespace-nowrap rounded-md px-2 py-1 text-[9px] font-black text-white shadow-lg"
            style={{ backgroundColor: m.ring }}
          >
            {overlayShortLabel(diff)}
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      onMouseEnter={() => onHover(true)}
      onMouseLeave={() => onHover(false)}
      className={cn(
        "absolute cursor-help transition-all duration-150 rounded-sm",
        checked ? "opacity-25" : "opacity-100"
      )}
      style={{
        left: diff.bbox.x * scale,
        top: diff.bbox.y * scale,
        width: diff.bbox.width * scale,
        height: diff.bbox.height * scale,
        border: `${active ? '2px' : '1px'} ${checked ? 'dashed' : 'solid'} ${m.ring}`,
        backgroundColor: `${m.bg}${active ? '0.20' : checked ? '0.01' : '0.08'})`,
        boxShadow: active ? `0 0 0 2px ${m.ring}30, 0 0 12px ${m.ring}50` : 'none',
        zIndex: active ? 30 : 10
      }}
    >
      {!active && (
        <>
          <div 
            className="absolute -top-[5px] -right-[5px] w-2.5 h-2.5 rounded-full border border-white shadow-sm"
            style={{ backgroundColor: m.ring }} 
          />
          <div
            className="absolute -top-6 left-0 max-w-[220px] truncate rounded-md border border-white/80 px-1.5 py-0.5 text-[9px] font-black leading-none text-white shadow-md"
            style={{ backgroundColor: m.ring }}
            title={diff.desc || diff.type}
          >
            {overlayShortLabel(diff)}
          </div>
        </>
      )}

      {active && (
        <div className="absolute top-full left-0 mt-3 z-50 bg-gray-950/95 backdrop-blur-md border border-gray-800 text-white rounded-xl shadow-2xl p-3 w-80 max-w-[80vw] flex flex-col gap-2 pointer-events-none select-none animate-in fade-in slide-in-from-top-2 duration-150">
          <div className="flex items-center justify-between border-b border-gray-800/80 pb-2">
            <span className={cn('text-[9px] font-black px-2 py-0.5 rounded tracking-wide uppercase', m.color)} style={{ backgroundColor: `${m.ring}20`, color: m.ring }}>
              {m.label}
            </span>
            <span className="text-[9px] text-gray-500 font-mono tracking-wider uppercase">
              {diff.type.replace('_', ' ')}
            </span>
          </div>
          <p className="text-[11px] text-gray-200 font-semibold leading-normal">
            {diff.desc || diff.type}
          </p>
          {diff.textInfo && (
            <div className="mt-1 bg-gray-900/90 rounded-lg p-2 border border-gray-850 text-[10.5px]">
              <div className="text-[8px] text-gray-500 font-bold mb-1 tracking-wider uppercase">문자 정밀 비교</div>
              <div className="leading-relaxed">{renderInlineDiff(diff.textInfo.diffs)}</div>
            </div>
          )}
          <div className="flex justify-between items-center text-[8px] text-gray-500 font-mono pt-1">
            <span>X: {Math.round(diff.bbox.x)}pt Y: {Math.round(diff.bbox.y)}pt</span>
            <span>{checked ? "✓ 검수 완료" : "⚠ 미검수"}</span>
          </div>
        </div>
      )}
    </div>
  );
}

function AiFindingBoxes({ findings, activeId, role, dispositions = {} }: {
  findings: readonly ComparisonAiFinding[];
  activeId: string | null;
  role: 'before' | 'after';
  dispositions?: Record<string, ComparisonHumanDisposition>;
}) {
  return <>
    {findings.map(finding => {
      const bbox = role === 'before' ? finding.bboxBefore : finding.bboxAfter;
      if (!bbox) return null;
      const disposition = dispositions[finding.id];
      const muted = disposition === 'ignore' || disposition === 'intended';
      return (
        <div
          key={`${role}_${finding.id}`}
          data-ai-finding={finding.id}
          className={cn(
            'pointer-events-none absolute z-30 rounded-sm border-2 shadow-sm transition-all',
            finding.severity === 'critical' || finding.severity === 'high'
              ? 'border-rose-500 bg-rose-500/10'
              : finding.severity === 'medium'
                ? 'border-amber-500 bg-amber-500/10'
                : 'border-blue-400 bg-blue-400/10',
            activeId === finding.id && 'ring-2 ring-blue-500 ring-offset-1',
            muted && 'opacity-30',
          )}
          style={{
            left: `${bbox.x * 100}%`,
            top: `${bbox.y * 100}%`,
            width: `${bbox.width * 100}%`,
            height: `${bbox.height * 100}%`,
          }}
        >
          {activeId === finding.id && (
            <span className="absolute -top-5 left-0 rounded bg-gray-950 px-1.5 py-0.5 text-[8px] font-black text-white shadow">
              AI {finding.severity.toUpperCase()}
            </span>
          )}
        </div>
      );
    })}
  </>;
}

// ─── Single PDF Viewer Pane (shared 40–400% canvas zoom) ──────────────────────
function PdfPane({ imgSrc, diffs, label, activeDiff, checkedItems, onScroll, innerRef, zoom = 100, showDiffs = true, aspectRatio, overlayRole = 'after', viewportProps, dragging = false, aiFindings = [], activeAiFindingId = null, humanDispositions = {} }: {
  imgSrc: string; diffs: Diff[]; label: string; activeDiff: number | null;
  checkedItems: Record<string, boolean>; onScroll?: (e: React.UIEvent<HTMLDivElement>) => void;
  innerRef?: React.RefObject<HTMLDivElement | null>;
  zoom?: number;
  showDiffs?: boolean;
  aspectRatio?: number;
  overlayRole?: 'before' | 'after';
  viewportProps?: React.HTMLAttributes<HTMLDivElement>;
  dragging?: boolean;
  aiFindings?: readonly ComparisonAiFinding[];
  activeAiFindingId?: string | null;
  humanDispositions?: Record<string, ComparisonHumanDisposition>;
}) {
  const imgRef = useRef<HTMLImageElement>(null);
  const [scale, setScale] = useState(1);
  const [hover, setHover] = useState<number | null>(null);
  
  const recalc = useCallback(() => {
    if (!imgRef.current) return;
    const nat = imgRef.current.naturalWidth;
    const cli = imgRef.current.clientWidth;
    setScale(nat > 0 ? cli / nat : 1);
  }, []);
  
  useEffect(() => {
    recalc();
  }, [zoom, recalc]);
  
  useEffect(() => {
    window.addEventListener('resize', recalc);
    return () => window.removeEventListener('resize', recalc);
  }, [recalc]);

  // Determine if src is already a data URI or needs wrapping
  const resolvedSrc = imgSrc.startsWith('data:') ? imgSrc : `data:image/png;base64,${imgSrc}`;
  const isVectorPdf = !showDiffs && imgSrc.startsWith('blob:');
  
  return (
    <div className="flex flex-col flex-1 min-w-0 h-full border border-gray-200 bg-white rounded-2xl overflow-hidden shadow-sm">
      <div className="text-[10px] font-black text-gray-500 uppercase tracking-wider px-4 py-2 bg-gray-50 border-b border-gray-100 flex justify-between items-center select-none flex-shrink-0">
        <span>{label}</span>
        <span className="text-[9px] bg-gray-200/60 text-gray-700 px-2.5 py-0.5 rounded font-mono font-semibold">{isVectorPdf ? 'VECTOR PDF' : `${zoom}% ZOOM`}</span>
      </div>
      {isVectorPdf ? (
        <div
          ref={innerRef}
          onScroll={onScroll}
          {...viewportProps}
          className={cn('relative flex-1 overflow-auto bg-gray-100 p-3 scrollbar-thin', zoom > 100 && (dragging ? 'cursor-grabbing' : 'cursor-grab'))}
        >
          <div
            className="relative mx-auto bg-white shadow-sm"
            style={{
              width: `${zoom}%`,
              aspectRatio: aspectRatio || 1 / 1.414,
              minWidth: zoom > 100 ? `${zoom}%` : undefined
            }}
          >
            <iframe
              src={pdfViewerSrc(imgSrc)}
              title={label}
              className="absolute inset-0 w-full h-full bg-white border-0 pointer-events-none"
              tabIndex={-1}
            />
          </div>
        </div>
      ) : (
      <div 
        ref={innerRef}
        onScroll={onScroll}
        {...viewportProps}
        className={cn('relative flex-1 overflow-auto bg-gray-100 scrollbar-thin', zoom > 100 && (dragging ? 'cursor-grabbing' : 'cursor-grab'))}
      >
        <div className="relative h-auto mx-auto" style={{ width: `${zoom}%` }}>
          <img
            ref={imgRef}
            src={resolvedSrc}
            alt={label}
            className="w-full h-auto block select-none"
            style={{ imageRendering: zoom > 150 ? 'pixelated' : 'auto' }}
            onLoad={recalc}
            draggable={false}
          />
          {showDiffs && diffs.map((d, i) => (
            <DiffBox
              key={i}
              diff={d}
              scale={scale}
              active={hover === (d.rawIndex ?? i) || activeDiff === (d.rawIndex ?? i)}
              onHover={(v) => setHover(v ? (d.rawIndex ?? i) : null)}
              checked={!!checkedItems[d.rawIndex ?? i]}
              overlayRole={overlayRole}
            />
          ))}
          <AiFindingBoxes
            findings={aiFindings}
            activeId={activeAiFindingId}
            role={overlayRole}
            dispositions={humanDispositions}
          />
        </div>
      </div>
      )}
    </div>
  );
}

const AI_FINDING_CATEGORY_LABEL: Record<ComparisonAiFinding['category'], string> = {
  identifier: '식별정보',
  number: '수치/스펙',
  copy: '문구',
  warning: '주의/경고',
  barcode: '바코드',
  image: '이미지/로고',
  dieline: '박스 도면',
  geometry: '실제 크기/구조',
  layout: '배치',
  other: '기타',
};

const HUMAN_DISPOSITION_LABEL: Record<ComparisonHumanDisposition, string> = {
  fix_required: '수정 필요',
  intended: '정상 변경',
  review: '확인 필요',
  ignore: '무시',
};

function AiComparisonSidebar({
  findings,
  allFindingCount,
  activeId,
  dispositions,
  completionRate,
  result,
  hideResolved,
  onToggleHideResolved,
  onSelect,
  onDisposition,
  onShowLocalHints,
}: {
  findings: readonly ComparisonAiFinding[];
  allFindingCount: number;
  activeId: string | null;
  dispositions: Record<string, ComparisonHumanDisposition>;
  completionRate: number;
  result: ComparisonDocumentReviewResult;
  hideResolved: boolean;
  onToggleHideResolved: () => void;
  onSelect: (finding: ComparisonAiFinding) => void;
  onDisposition: (id: string, value: ComparisonHumanDisposition) => void;
  onShowLocalHints: () => void;
}) {
  const totalTokens = result.usage?.totalTokens;
  const packageMiB = result.packageSummary.combinedBytes / 1024 / 1024;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex-shrink-0 border-b border-gray-200 bg-gray-50/80 px-3 py-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[9px] font-black uppercase tracking-widest text-violet-600">
              <Sparkles className="h-3 w-3" /> AI 전체 비교
            </div>
            <p className="mt-1 truncate text-[10px] font-black text-gray-900">
              {result.model || 'GPT'} · {result.reasoningEffort || 'medium'}
            </p>
            <p className="mt-0.5 text-[9px] font-semibold text-violet-600">
              {result.routing.escalated
                ? `LUNA → SOL 자동 재검수 · 1차 미해결 ${result.routing.unresolvedBeforeEscalation}건`
                : result.routing.initialModel.includes('luna')
                  ? 'LUNA high 자동 검수'
                  : 'SOL high 정밀 자동 검수'}
            </p>
            <p className="mt-0.5 text-[9px] font-semibold text-gray-500">
              {result.provider} · 패키지 {packageMiB.toFixed(1)} MiB
              {typeof totalTokens === 'number' && totalTokens > 0
                ? ` · ${Math.round(totalTokens).toLocaleString()} tokens${result.usage?.estimated ? ' 추정' : ''}`
                : ''}
            </p>
          </div>
          <div className="rounded-full border border-violet-200 bg-violet-50 px-2 py-0.5 text-[9px] font-black text-violet-700">
            검수율 {completionRate}%
          </div>
        </div>
        <div className="mt-2 grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={onToggleHideResolved}
            className={cn(
              'rounded-lg border px-2 py-1 text-[9px] font-black transition-colors',
              hideResolved
                ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                : 'border-gray-200 bg-white text-gray-600 hover:bg-gray-50',
            )}
          >
            {hideResolved ? '정상/무시 숨김' : '전체 판정 표시'}
          </button>
          <button
            type="button"
            onClick={onShowLocalHints}
            className="rounded-lg border border-gray-200 bg-white px-2 py-1 text-[9px] font-black text-gray-600 hover:bg-gray-50"
          >
            로컬 힌트 보기
          </button>
        </div>
        <p className="mt-2 text-[9px] font-semibold text-gray-500">
          전체 AI 변경 {allFindingCount}건 · 현재 페이지 {findings.length}건
        </p>
      </div>

      <div className="flex-1 space-y-2 overflow-y-auto bg-gray-50/50 p-2.5">
        {findings.length === 0 ? (
          <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-gray-200 bg-white px-3 py-10 text-center">
            <CheckCircle2 className="h-7 w-7 text-emerald-500" />
            <p className="text-[10px] font-black text-gray-800">현재 페이지에서 의미 있는 AI 변경을 찾지 못했습니다</p>
            <p className="text-[9px] leading-4 text-gray-400">필요하면 로컬 힌트도 함께 확인할 수 있습니다.</p>
          </div>
        ) : findings.map(finding => {
          const disposition = dispositions[finding.id];
          return (
            <div
              key={finding.id}
              onClick={() => onSelect(finding)}
              className={cn(
                'cursor-pointer rounded-xl border bg-white p-3 shadow-sm transition-all hover:border-gray-300 hover:shadow-md',
                activeId === finding.id ? 'border-blue-300 ring-2 ring-blue-100' : 'border-gray-200',
                (disposition === 'ignore' || disposition === 'intended') && 'opacity-60',
              )}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1">
                    <span className={cn(
                      'rounded-full border px-1.5 py-0.5 text-[8px] font-black',
                      finding.severity === 'critical' ? 'border-rose-200 bg-rose-50 text-rose-700'
                        : finding.severity === 'high' ? 'border-orange-200 bg-orange-50 text-orange-700'
                          : finding.severity === 'medium' ? 'border-amber-200 bg-amber-50 text-amber-700'
                            : 'border-blue-200 bg-blue-50 text-blue-700',
                    )}>
                      {finding.severity.toUpperCase()}
                    </span>
                    <span className="text-[8px] font-bold text-gray-500">{AI_FINDING_CATEGORY_LABEL[finding.category]}</span>
                    <span className="rounded-full border border-violet-200 bg-violet-50 px-1.5 py-0.5 text-[8px] font-bold text-violet-700">AI</span>
                  </div>
                  <p className="mt-1 text-[10.5px] font-black leading-snug text-gray-900">{finding.description}</p>
                </div>
                <span className="flex-shrink-0 font-mono text-[8px] font-bold text-gray-400">{Math.round(finding.confidence * 100)}%</span>
              </div>

              {(finding.beforeText || finding.afterText) && (
                <div className="mt-2 grid gap-1 text-[9px] font-mono">
                  {finding.beforeText && <div className="rounded border border-rose-100 bg-rose-50 px-2 py-1 text-rose-700">Before: {finding.beforeText}</div>}
                  {finding.afterText && <div className="rounded border border-emerald-100 bg-emerald-50 px-2 py-1 text-emerald-700">After: {finding.afterText}</div>}
                </div>
              )}

              <div className="mt-2 text-[8px] font-semibold text-gray-400">
                AI 제안: {finding.suggestedDisposition === 'fix_required' ? '수정 필요 가능성' : finding.suggestedDisposition === 'likely_nuisance' ? '무의미한 편집 가능성' : '사람 확인 필요'}
              </div>

              <div className="mt-2 grid grid-cols-2 gap-1" onClick={event => event.stopPropagation()}>
                {(['fix_required', 'intended', 'review', 'ignore'] as const).map(value => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={disposition === value}
                    onClick={() => onDisposition(finding.id, value)}
                    className={cn(
                      'rounded-md border px-1.5 py-1 text-[8px] font-black transition-colors',
                      disposition === value
                        ? value === 'fix_required' ? 'border-rose-500 bg-rose-500 text-white'
                          : value === 'intended' ? 'border-emerald-500 bg-emerald-500 text-white'
                            : value === 'review' ? 'border-amber-500 bg-amber-500 text-white'
                              : 'border-gray-600 bg-gray-700 text-white'
                        : 'border-gray-200 bg-gray-50 text-gray-600 hover:bg-gray-100',
                    )}
                  >
                    {HUMAN_DISPOSITION_LABEL[value]}
                  </button>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ─── Zoom Controls Component ───────────────────────────────────────────────────
function pdfViewerSrc(src: string) {
  return src.startsWith('blob:') ? `${src}#toolbar=0&navpanes=0&scrollbar=0&view=FitH&page=1` : src;
}

function PdfVisualLayer({ src, title, className, style, aspectRatio }: {
  src: string;
  title: string;
  className?: string;
  style?: React.CSSProperties;
  aspectRatio?: number;
}) {
  if (!src) {
    return <div className={cn("absolute inset-0 bg-white", className)} style={style} />;
  }

  if (src.startsWith('blob:')) {
    return (
      <iframe
        src={pdfViewerSrc(src)}
        title={title}
        className={cn("absolute inset-0 w-full h-full border-0 bg-white pointer-events-none", className)}
        style={{ aspectRatio, ...style }}
        tabIndex={-1}
      />
    );
  }

  const resolvedSrc = src.startsWith('data:') ? src : `data:image/png;base64,${src}`;
  return (
    <img
      src={resolvedSrc}
      alt={title}
      className={cn("absolute inset-0 w-full h-full object-contain select-none", className)}
      style={style}
      draggable={false}
    />
  );
}

async function splitPdfToSinglePageUrls(file: File, signal?: AbortSignal): Promise<SinglePagePdfUrl[]> {
  if (signal?.aborted) throw signal.reason ?? new DOMException('작업이 취소되었습니다.', 'AbortError');
  const bytes = await file.arrayBuffer();
  if (signal?.aborted) throw signal.reason ?? new DOMException('작업이 취소되었습니다.', 'AbortError');
  const source = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const urls: SinglePagePdfUrl[] = [];

  try {
    for (let pageIndex = 0; pageIndex < source.getPageCount(); pageIndex++) {
      if (signal?.aborted) throw signal.reason ?? new DOMException('작업이 취소되었습니다.', 'AbortError');
      const singlePageDoc = await PDFDocument.create();
      const [page] = await singlePageDoc.copyPages(source, [pageIndex]);
      const { width, height } = page.getSize();
      singlePageDoc.addPage(page);

      const singlePageBytes = await singlePageDoc.save({ useObjectStreams: true });
      const blob = new Blob([singlePageBytes], { type: 'application/pdf' });
      urls.push({ url: URL.createObjectURL(blob), width, height });
    }
    return urls;
  } catch (error) {
    urls.forEach(item => URL.revokeObjectURL(item.url));
    throw error;
  }
}

async function validatePdfUpload(file: File): Promise<string | null> {
  if (!file.name.toLowerCase().endsWith('.pdf')) return 'PDF 파일만 선택할 수 있습니다.';
  if (file.size > 100 * 1024 * 1024) return 'PDF 비교는 파일당 100MB 이하만 지원합니다.';
  const header = new TextDecoder('latin1').decode(await file.slice(0, 1024).arrayBuffer());
  return header.includes('%PDF-') ? null : '올바른 PDF 파일이 아닙니다. 파일 내용을 확인해주세요.';
}

function ZoomControls({ zoom, setZoom }: { zoom: number; setZoom: React.Dispatch<React.SetStateAction<number>> }) {
  return (
    <div className="flex items-center gap-1 bg-gray-100 rounded-xl p-1 border border-gray-200">
      <button
        onClick={() => setZoom(z => clampZoom(z - getZoomStep(z, 'out')))}
        disabled={zoom <= CANVAS_MIN_ZOOM}
        className="p-1.5 hover:bg-gray-200 rounded-lg text-gray-500 hover:text-gray-800 transition-all cursor-pointer disabled:cursor-not-allowed disabled:opacity-35"
        title="축소"
      >
        <ZoomOut className="w-3.5 h-3.5" />
      </button>
      <button onClick={() => setZoom(100)} className="text-[10px] text-gray-700 w-14 text-center font-mono font-bold hover:bg-gray-200 rounded py-0.5 cursor-pointer transition-colors" title="100%로 초기화">{zoom}%</button>
      <button
        onClick={() => setZoom(z => clampZoom(z + getZoomStep(z, 'in')))}
        disabled={zoom >= CANVAS_MAX_ZOOM}
        className="p-1.5 hover:bg-gray-200 rounded-lg text-gray-500 hover:text-gray-800 transition-all cursor-pointer disabled:cursor-not-allowed disabled:opacity-35"
        title="확대"
      >
        <ZoomIn className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}

// ─── Main CompareTab ──────────────────────────────────────────────────────────
export function CompareTab({
  results,
  setRes,
  onExpandChange,
}: {
  results: PageResult[] | null;
  setRes: React.Dispatch<React.SetStateAction<PageResult[] | null>>;
  onExpandChange?: (expanded: boolean) => void;
}) {
  const [fileA, setFileA] = useState<File | null>(null);
  const [fileB, setFileB] = useState<File | null>(null);
  const [comparing, setCmp] = useState(false);
  const [compareStage, setCompareStage] = useState('');
  const [compareElapsed, setCompareElapsed] = useState(0);
  const [compareStartedAt, setCompareStartedAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [currentPageIdx, setCurrentPageIdx] = useState(0);
  const [activeDiff, setActiveDiff] = useState<number | null>(null);
  const [viewMode, setViewMode] = useState<'side' | 'swipe' | 'overlay'>('side');
  const [scrollLock, setScrollLock] = useState(true);
  const [sliderPos, setSliderPos] = useState(50);
  const [overlayOpacity, setOverlayOpacity] = useState(0.5);
  const [checkedItems, setCheckedItems] = useState<Record<string, boolean>>({});
  const [zoom, setZoom] = useState(100);

  // Filters
  const [showCritical, setShowCritical] = useState(true);
  const [showHigh, setShowHigh] = useState(true);
  const [showMedium, setShowMedium] = useState(true);
  const [showLow, setShowLow] = useState(true);

  // NEW: Compare mode & precision
  const [compareMode, setCompareMode] = useState<CompareMode>('ai');
  const [precision, setPrecision] = useState(80);
  const [aiReviewEnabled, setAiReviewEnabled] = useState(false);
  const [showDeterministicResults, setShowDeterministicResults] = useState(false);
  const [compareReport, setCompareReport] = useState<CompareReportV2<PageResult> | null>(null);
  const [wholeDocumentAiEnabled, setWholeDocumentAiEnabled] = useState(true);
  const [comparisonAiProvider, setComparisonAiProvider] = useState<'configured' | 'codex_bridge' | 'openai'>('codex_bridge');
  const [wholeDocumentAiResult, setWholeDocumentAiResult] = useState<ComparisonDocumentReviewResult | null>(null);
  const [wholeDocumentAiWarning, setWholeDocumentAiWarning] = useState<string | null>(null);
  const [humanDispositions, setHumanDispositions] = useState<Record<string, ComparisonHumanDisposition>>({});
  const [activeAiFindingId, setActiveAiFindingId] = useState<string | null>(null);
  const [showLocalHints, setShowLocalHints] = useState(false);
  const [showSidebar, setShowSidebar] = useState(true);
  const [showAllDiffOverlays, setShowAllDiffOverlays] = useState(true);
  const [hideCheckedReviewItems, setHideCheckedReviewItems] = useState(true);
  const [expandedReviewItems, setExpandedReviewItems] = useState<Record<string, boolean>>({});
  const [blendMode, setBlendMode] = useState<'difference' | 'normal'>('difference');

  // Visual-only pages (for 육안 검수 mode)
  const [visualPages, setVisualPages] = useState<VisualPage[] | null>(null);
  const [visualPdfUrls, setVisualPdfUrls] = useState<VisualPdfUrls | null>(null);

  const refA = useRef<HTMLInputElement>(null);
  const refB = useRef<HTMLInputElement>(null);
  const compareAbortRef = useRef<AbortController | null>(null);

  useEffect(() => () => compareAbortRef.current?.abort(), []);

  useEffect(() => {
    if (!compareReport) return;
    setRes(showDeterministicResults
      ? compareReport.deterministicResults
      : compareReport.resolvedResults);
  }, [compareReport, showDeterministicResults, setRes]);

  const scrollRefA = useRef<HTMLDivElement>(null);
  const scrollRefB = useRef<HTMLDivElement>(null);
  const isSyncing = useRef(false);
  const {
    rootRef: viewerContainerRef,
    dragging: viewerDragging,
    zoomIn,
    zoomOut,
    resetZoom,
    viewportProps,
  } = useCanvasPanZoom({ zoom, setZoom });

  useEffect(() => {
    if (!comparing || !compareStartedAt) {
      setCompareElapsed(0);
      return;
    }

    const tick = () => setCompareElapsed(Math.floor((Date.now() - compareStartedAt) / 1000));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [comparing, compareStartedAt]);

  useEffect(() => {
    return () => {
      if (visualPdfUrls) {
        visualPdfUrls.urls.forEach(url => URL.revokeObjectURL(url));
      }
    };
  }, [visualPdfUrls]);

  // Sync scroll
  const handleScrollA = () => {
    if (!scrollLock || !scrollRefA.current || !scrollRefB.current) return;
    if (isSyncing.current) {
      isSyncing.current = false;
      return;
    }
    isSyncing.current = true;
    const ratio = scrollRefA.current.scrollTop / (scrollRefA.current.scrollHeight - scrollRefA.current.clientHeight || 1);
    const scrollBTop = ratio * (scrollRefB.current.scrollHeight - scrollRefB.current.clientHeight);
    scrollRefB.current.scrollTop = scrollBTop;
  };

  const handleScrollB = () => {
    if (!scrollLock || !scrollRefA.current || !scrollRefB.current) return;
    if (isSyncing.current) {
      isSyncing.current = false;
      return;
    }
    isSyncing.current = true;
    const ratio = scrollRefB.current.scrollTop / (scrollRefB.current.scrollHeight - scrollRefB.current.clientHeight || 1);
    const scrollATop = ratio * (scrollRefA.current.scrollHeight - scrollRefA.current.clientHeight);
    scrollRefA.current.scrollTop = scrollATop;
  };

  // Determine if we are in visual mode with data loaded
  const isVisualMode = compareMode === 'visual';
  const hasVisualData = isVisualMode && visualPages && visualPages.length > 0;
  const hasAiData = !isVisualMode && results && results.length > 0;
  const hasWholeDocumentAiData = !isVisualMode && !!wholeDocumentAiResult;
  const hasData = hasVisualData || hasAiData || hasWholeDocumentAiData;

  useEffect(() => {
    onExpandChange?.(hasData);
  }, [hasData, onExpandChange]);

  // Get total pages
  const totalPages = hasVisualData
    ? visualPages!.length
    : wholeDocumentAiResult
      ? Math.max(wholeDocumentAiResult.packageSummary.pageCountBefore, wholeDocumentAiResult.packageSummary.pageCountAfter)
      : (results ? results.length : 0);

  // Get currently active page result (AI mode)
  const currentResult = useMemo(() => {
    if (!results || results.length === 0) return null;
    return results[currentPageIdx] || results[0];
  }, [results, currentPageIdx]);

  const currentAiFindings = useMemo(() => {
    const pageNumber = currentPageIdx + 1;
    return (wholeDocumentAiResult?.findings || []).filter(finding =>
      finding.pageAfter === pageNumber || (finding.pageAfter == null && finding.pageBefore === pageNumber)
    );
  }, [wholeDocumentAiResult, currentPageIdx]);

  const filteredAiFindings = useMemo(() => currentAiFindings.filter(finding =>
    ((finding.severity === 'critical' && showCritical)
      || (finding.severity === 'high' && showHigh)
      || (finding.severity === 'medium' && showMedium)
      || (finding.severity === 'low' && showLow))
    && (!hideCheckedReviewItems || !['ignore', 'intended'].includes(humanDispositions[finding.id] || ''))
  ), [currentAiFindings, showCritical, showHigh, showMedium, showLow, hideCheckedReviewItems, humanDispositions]);

  const aiCompletionRate = useMemo(() => {
    const findings = wholeDocumentAiResult?.findings || [];
    if (!findings.length) return 100;
    const completed = findings.filter(finding => !!humanDispositions[finding.id]).length;
    return Math.round(completed / findings.length * 100);
  }, [wholeDocumentAiResult, humanDispositions]);

  // Get current visual page
  const currentVisualPage = useMemo(() => {
    if (!visualPages || visualPages.length === 0) return null;
    return visualPages[currentPageIdx] || visualPages[0];
  }, [visualPages, currentPageIdx]);

  // Filter diffs based on severity checkboxes (AI mode only)
  const filteredDiffs = useMemo(() => {
    if (!currentResult) return [];
    return currentResult.diffs.filter(d => 
      (d.severity === 'critical' && showCritical) ||
      (d.severity === 'high'     && showHigh)     ||
      (d.severity === 'medium'   && showMedium)   ||
      (d.severity === 'low'      && showLow)
    );
  }, [currentResult, showCritical, showHigh, showMedium, showLow]);

  const reviewItems = useMemo(() => {
    if (!currentResult) return [];
    return currentResult.reviewItems && currentResult.reviewItems.length > 0
      ? currentResult.reviewItems
      : currentResult.diffs.map((d, i) => ({
          id: `raw-${currentResult.page}-${i}`,
          category: d.type.includes('text') || d.type.includes('number') ? 'text' : d.type.includes('shape') || d.type.includes('design') ? 'drawing' : 'layout',
          severity: d.severity as ReviewItem['severity'],
          title: d.type,
          desc: d.desc || d.type,
          before: d.before,
          bbox: d.bbox,
          relatedDiffs: [i],
          confidence: 0.5
        } as ReviewItem));
  }, [currentResult]);

  const severityFilteredReviewItems = useMemo(() => {
    return reviewItems.filter(item =>
      (item.severity === 'critical' && showCritical) ||
      (item.severity === 'high'     && showHigh)     ||
      (item.severity === 'medium'   && showMedium)   ||
      (item.severity === 'low'      && showLow)
    );
  }, [reviewItems, showCritical, showHigh, showMedium, showLow]);

  const filteredReviewItems = useMemo(() => {
    if (!hideCheckedReviewItems) return severityFilteredReviewItems;
    return severityFilteredReviewItems.filter((item, i) => !checkedItems[getReviewCheckedKey(item, i)]);
  }, [severityFilteredReviewItems, hideCheckedReviewItems, checkedItems, currentResult]);

  const overlayDiffs = useMemo(() => {
    if (!currentResult) return [];

    if (!showAllDiffOverlays) {
      return activeDiff != null && currentResult.diffs[activeDiff]
        ? [{ ...currentResult.diffs[activeDiff], rawIndex: activeDiff }]
        : [];
    }

    if (severityFilteredReviewItems.length > 0) {
      const sourceItems = hideCheckedReviewItems ? filteredReviewItems : severityFilteredReviewItems;
      return sourceItems
        .map(item => {
          const rawIndex = item.primaryDiffIndex ?? item.relatedDiffs?.[0] ?? -1;
          const fallback = rawIndex >= 0 ? currentResult.diffs[rawIndex] : null;
          const bbox = getReviewDisplayBbox(item, currentResult) || fallback?.bbox;
          if (!bbox) return null;
          const type = item.category === 'spec' || item.category === 'identity'
            ? 'number_changed'
            : item.category === 'drawing'
              ? 'design_changed'
              : item.category === 'layout'
                ? 'spacing_changed'
                : 'text_modified';
          return {
            type,
            severity: item.severity,
            desc: item.title,
            before: item.before,
            bbox,
            rawIndex
          } as Diff;
        })
        .filter((diff): diff is Diff => !!diff);
    }

    return currentResult.diffs
      .map((d, idx) => ({ ...d, rawIndex: idx }))
      .filter(d =>
        (d.severity === 'critical' && showCritical) ||
        (d.severity === 'high' && showHigh) ||
        (d.severity === 'medium' && showMedium) ||
        (d.severity === 'low' && showLow)
      );
  }, [currentResult, activeDiff, showAllDiffOverlays, severityFilteredReviewItems, filteredReviewItems, hideCheckedReviewItems, showCritical, showHigh, showMedium, showLow]);

  const goToDiff = (idx: number) => {
    setActiveDiff(idx);
    const diff = filteredDiffs[idx];
    if (!diff) return;

    if (viewMode === 'side') {
      const paneA = scrollRefA.current;
      if (!paneA) return;
      const imgEl = paneA.querySelector('img');
      if (!imgEl) return;

      const nat = imgEl.naturalWidth || 800;
      const scaleFactor = imgEl.clientWidth / nat;
      const top = diff.bbox.y * scaleFactor;
      
      paneA.scrollTo({ top: Math.max(0, top - 150), behavior: 'smooth' });
    }
  };

  const goToReviewItem = (item: ReviewItem, reviewIdx: number) => {
    const rawIdx = item.primaryDiffIndex ?? item.relatedDiffs?.[0] ?? -1;
    setActiveDiff(rawIdx >= 0 ? rawIdx : null);

    if (viewMode === 'side') {
      const paneA = scrollRefA.current;
      const targetBox = getReviewDisplayBbox(item, currentResult);
      if (!paneA || !targetBox) return;
      const imgEl = paneA.querySelector('img');
      if (!imgEl) return;

      const nat = imgEl.naturalWidth || 800;
      const scaleFactor = imgEl.clientWidth / nat;
      const top = targetBox.y * scaleFactor;
      paneA.scrollTo({ top: Math.max(0, top - 150), behavior: 'smooth' });
    }
  };

  const goToRawDiff = (rawIdx: number) => {
    if (!currentResult || rawIdx < 0) return;
    const diff = currentResult.diffs[rawIdx];
    if (!diff) return;
    setActiveDiff(rawIdx);

    if (viewMode === 'side') {
      const paneA = scrollRefA.current;
      if (!paneA) return;
      const imgEl = paneA.querySelector('img');
      if (!imgEl) return;

      const nat = imgEl.naturalWidth || 800;
      const scaleFactor = imgEl.clientWidth / nat;
      const top = diff.bbox.y * scaleFactor;
      paneA.scrollTo({ top: Math.max(0, top - 150), behavior: 'smooth' });
    }
  };

  const goToAiFinding = (finding: ComparisonAiFinding) => {
    const page = finding.pageAfter ?? finding.pageBefore;
    if (!page) return;
    setCurrentPageIdx(Math.max(0, page - 1));
    setActiveAiFindingId(finding.id);
    setActiveDiff(null);
    window.setTimeout(() => {
      const beforeBox = finding.bboxBefore;
      const afterBox = finding.bboxAfter;
      const scrollPane = (pane: HTMLDivElement | null, box: ComparisonAiFinding['bboxBefore']) => {
        if (!pane || !box) return;
        const image = pane.querySelector('img');
        if (!image) return;
        const top = image.offsetTop + image.clientHeight * box.y;
        pane.scrollTo({ top: Math.max(0, top - pane.clientHeight * 0.25), behavior: 'smooth' });
      };
      scrollPane(scrollRefA.current, beforeBox);
      scrollPane(scrollRefB.current, afterBox);
    }, 80);
  };

  const diffTypeLabel = (type: string) => {
    if (type === 'number_changed') return '숫자';
    if (type === 'text_modified') return '문구';
    if (type === 'layout_changed') return '레이아웃';
    if (type === 'shape_resized') return '크기';
    if (type === 'shape_modified') return '도형';
    if (type === 'design_changed') return '시각';
    if (type === 'spacing_changed') return '대지';
    if (type === 'block_moved') return '이동';
    return type;
  };

  function getCheckedKey(diffIdx: number) {
    if (!currentResult) return '';
    return `${currentResult.page}_${diffIdx}`;
  }

  function getReviewCheckedKey(item: ReviewItem, idx: number) {
    if (!currentResult) return '';
    return `${currentResult.page}_review_${item.id || idx}`;
  }

  const toggleChecked = (idx: number) => {
    const key = getCheckedKey(idx);
    if (!key) return;
    setCheckedItems(prev => ({ ...prev, [key]: !prev[key] }));
  };

  const resetChecked = () => {
    setCheckedItems({});
  };

  const completionRate = useMemo(() => {
    const total = severityFilteredReviewItems.length || filteredDiffs.length;
    if (total === 0) return 100;
    let checkedCount = 0;
    if (severityFilteredReviewItems.length) {
      severityFilteredReviewItems.forEach((item, i) => {
        if (checkedItems[getReviewCheckedKey(item, i)]) checkedCount++;
      });
    } else {
      filteredDiffs.forEach((_, i) => {
        if (checkedItems[getCheckedKey(i)]) checkedCount++;
      });
    }
    return Math.round((checkedCount / total) * 100);
  }, [checkedItems, filteredDiffs, severityFilteredReviewItems, currentResult]);

  const runCompare = async () => {
    if (!fileA || !fileB) { setError('원본과 수정본 PDF를 모두 선택해주세요.'); return; }
    const api = (window as any).electronAPI;
    setCmp(true);
    setCompareStartedAt(Date.now());
    setCompareStage(isVisualMode ? 'PDF 렌더링 준비 중' : 'PDF 업로드 준비 중');
    setError(null); setRes(null); setCompareReport(null); setShowDeterministicResults(false); setWholeDocumentAiResult(null); setWholeDocumentAiWarning(null); setHumanDispositions({}); setActiveAiFindingId(null); setVisualPages(null); setVisualPdfUrls(null); setCurrentPageIdx(0); setCheckedItems({}); setExpandedReviewItems({});
    const controller = new AbortController();
    compareAbortRef.current = controller;

    try {
      if (isVisualMode) {
        // Split into single-page vector PDFs so the review board can page them like AI mode.
        setShowSidebar(false); // auto-hide sidebar in visual mode
        setCompareStage('PDF 페이지 분리 중');
        const [urlsA, urlsB] = await Promise.all([
          splitPdfToSinglePageUrls(fileA, controller.signal),
          splitPdfToSinglePageUrls(fileB, controller.signal),
        ]);
        const maxLen = Math.max(urlsA.length, urlsB.length);
        const pages: VisualPage[] = [];
        for (let i = 0; i < maxLen; i++) {
          pages.push({
            page: i + 1,
            imgA: urlsA[i]?.url || '',
            imgB: urlsB[i]?.url || '',
            aspectA: urlsA[i] ? urlsA[i].width / urlsA[i].height : undefined,
            aspectB: urlsB[i] ? urlsB[i].width / urlsB[i].height : undefined,
          });
        }
        setVisualPdfUrls({ urls: [...urlsA, ...urlsB].map(page => page.url) });
        setVisualPages(pages);
      } else {
        // Whole-document AI is the default path. It performs only lightweight local
        // text/geometry extraction and translation alignment before GPT review.
        setShowSidebar(true);

        if (wholeDocumentAiEnabled) {
          setCompareStage('GPT-5.6 Sol 전체 Before / After 비교 준비 중');
          const aiResult = await runWholeDocumentComparison({
            beforeFile: fileA,
            afterFile: fileB,
            provider: comparisonAiProvider,
            signal: controller.signal,
            onProgress: message => setCompareStage(message),
          });
          setWholeDocumentAiResult(aiResult);
          setWholeDocumentAiWarning(null);
          return;
        }

        // Legacy/local detailed compare remains available when whole-document AI is disabled.
        if (api) {
          setCompareStage('PDF 분석 엔진 실행 중');
          const pathA = api.getPathForFile ? api.getPathForFile(fileA) : (fileA as any).path;
          const pathB = api.getPathForFile ? api.getPathForFile(fileB) : (fileB as any).path;
          const resp = await api.comparePdfs({ fileA: pathA, fileB: pathB, sensitivity: String(precision) });
          if (resp.success) {
            setCompareStage(aiReviewEnabled ? 'AI 판정 보강 중' : '기본 비교 결과 정리 중');
            const reviewed = await reviewComparisonResults<PageResult>(resp.results, {
              enabled: aiReviewEnabled,
              policy: 'false-positive-first',
              signal: controller.signal,
            });
            setCompareReport(reviewed);
            setRes(reviewed.resolvedResults);
          } else {
            setError(resp.error || '비교 중 오류가 발생했습니다.');
          }
        } else {
          const result = await comparePdfs<PageResult>({
            fileA,
            fileB,
            sensitivity: precision,
            signal: controller.signal,
            onProgress: progress => setCompareStage(progress.message),
          });
          setCompareStage(aiReviewEnabled ? 'AI 판정 보강 중' : '기본 비교 결과 정리 중');
          const reviewed = await reviewComparisonResults<PageResult>(result.results, {
            enabled: aiReviewEnabled,
            policy: 'false-positive-first',
            signal: controller.signal,
          });
          setCompareReport(reviewed);
          setRes(reviewed.resolvedResults);
        }
      }
    } catch (e: any) {
      setError(e?.name === 'AbortError' ? '비교 작업을 취소했습니다.' : e.message);
    } finally {
      if (compareAbortRef.current === controller) compareAbortRef.current = null;
      setCmp(false);
      setCompareStartedAt(null);
      setCompareStage('');
    }
  };

  const resetAll = () => {
    compareAbortRef.current?.abort();
    compareAbortRef.current = null;
    setFileA(null);
    setFileB(null);
    setRes(null);
    setCompareReport(null);
    setShowDeterministicResults(false);
    setWholeDocumentAiResult(null);
    setWholeDocumentAiWarning(null);
    setHumanDispositions({});
    setActiveAiFindingId(null);
    setVisualPages(null);
    setVisualPdfUrls(null);
    setError(null);
    setCmp(false);
    setCompareStartedAt(null);
    setCompareStage('');
    setCheckedItems({});
    setCurrentPageIdx(0);
    setActiveDiff(null);
    setShowSidebar(true);
  };

  const selectPdf = async (file: File | undefined, setter: React.Dispatch<React.SetStateAction<File | null>>) => {
    if (!file) return;
    const issue = await validatePdfUpload(file);
    if (issue) {
      setError(issue);
      return;
    }
    setError(null);
    setter(file);
  };

  const DropZone = ({ file, setFile, inputRef, label }: any) => (
    <div
      onDragOver={e => e.preventDefault()}
      onDrop={e => { e.preventDefault(); void selectPdf(e.dataTransfer.files[0], setFile); }}
      onClick={() => inputRef.current?.click()}
      onKeyDown={e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          inputRef.current?.click();
        }
      }}
      role="button"
      tabIndex={0}
      aria-label={`${label} PDF를 드래그하거나 클릭하여 선택`}
      className={cn(
        'flex min-h-40 cursor-pointer select-none flex-col items-center justify-center gap-3 rounded-panel border border-dashed p-5 text-center shadow-panel',
        'transition-[color,background-color,border-color,box-shadow] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2',
        file
          ? 'border-border-strong bg-panel text-secondary'
          : 'border-border-strong bg-subtle text-secondary hover:border-focus hover:bg-compare-subtle/40'
      )}
    >
      {file ? (
        <div className="flex min-w-0 flex-col items-center gap-2">
          <div className="shrink-0 rounded-control border border-compare/20 bg-compare-subtle px-2 py-0.5 text-[10px] font-extrabold text-compare shadow-panel">
            PDF
          </div>
          <p className="max-w-[260px] truncate text-[14px] leading-5 font-extrabold text-primary">{file.name}</p>
          <span className="font-mono text-[12px] leading-5 text-secondary">{(file.size / (1024 * 1024)).toFixed(2)} MB · {label}</span>
        </div>
      ) : (
        <>
          <span aria-hidden="true" className="grid size-12 place-items-center rounded-control bg-panel text-current shadow-panel">
            <Upload className="size-5" />
          </span>
          <div className="space-y-1">
            <p className="text-[14px] leading-5 font-extrabold text-primary">{label} PDF 선택</p>
            <p className="text-[12px] leading-5 text-secondary">드래그하거나 클릭하여 업로드 · .pdf</p>
          </div>
        </>
      )}
      <input type="file" accept=".pdf" className="hidden" ref={inputRef}
        onChange={e => { void selectPdf(e.target.files?.[0], setFile); }} />
    </div>
  );

  // ─── Determine which view state to show ─────────────────────────────────────
  const showUploadView = !hasData && !comparing;
  const showNoResults = hasAiData && results!.length === 0;
  const showInspection = hasData;
  const compareElapsedLabel = `${Math.floor(compareElapsed / 60)}:${String(compareElapsed % 60).padStart(2, '0')}`;
  const availableViewModes = ['side', 'swipe', 'overlay'] as Array<'side' | 'swipe' | 'overlay'>;

  if (!comparing && wholeDocumentAiResult && fileA && fileB) {
    return (
      <ComparisonVisualReview
        beforeFile={fileA}
        afterFile={fileB}
        result={wholeDocumentAiResult}
        dispositions={humanDispositions}
        onDisposition={(id, value) => setHumanDispositions(previous => ({ ...previous, [id]: value }))}
        onNewCompare={resetAll}
      />
    );
  }

  return (
    <AnimatePresence mode="wait">
      {showUploadView && !results ? (
        // ═══════════════════════════════════════════════════════════════════════
        // UPLOAD VIEW — Mode Selection + File Upload
        // ═══════════════════════════════════════════════════════════════════════
        <motion.div 
          key="upload-view"
          initial={false}
          className="flex flex-col gap-6"
        >
          <PageHeader
            title="PDF 정밀 대조 검수"
            description="인쇄물 원본(Before)과 수정본(After)을 대조하여 텍스트·수치·도형 변경을 검출합니다."
            icon={<Search className="size-5" />}
            iconClassName="text-rose-500"
          />

          {/* Two dropzones side-by-side */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <DropZone file={fileA} setFile={setFileA} inputRef={refA} label="원본 (Before)" />
            <DropZone file={fileB} setFile={setFileB} inputRef={refB} label="수정본 (After)" />
          </div>

          {/* ═══ Mode Selection Cards ═══ */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2" role="radiogroup" aria-label="비교 방식 선택">
            {/* AI Precision Compare Card */}
            <Panel
              onClick={() => setCompareMode('ai')}
              onKeyDown={e => {
                if (e.target !== e.currentTarget) return;
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setCompareMode('ai');
                }
              }}
              role="radio"
              tabIndex={0}
              aria-checked={compareMode === 'ai'}
              className={cn(
                'relative cursor-pointer select-none p-5 transition-[background-color,border-color,box-shadow] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2',
                compareMode === 'ai'
                  ? 'border-compare bg-compare-subtle/45 shadow-panel'
                  : 'hover:border-border-strong hover:bg-subtle'
              )}
            >
              <div className="mb-3 flex items-center gap-3">
                <div className={cn(
                  'grid size-10 shrink-0 place-items-center rounded-control',
                  compareMode === 'ai' ? 'bg-compare text-white' : 'bg-subtle text-secondary'
                )}>
                  <Bot className="size-5" aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-[14px] leading-5 font-extrabold text-primary">AI 전체 인쇄물 대조</h3>
                  <p className="text-[12px] leading-5 text-secondary">로컬 정렬·측정 + GPT-5.6 Sol 전체 페이지 비교</p>
                </div>
              </div>

              {compareMode === 'ai' && (
                <motion.div
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: 'auto' }}
                  exit={{ opacity: 0, height: 0 }}
                  className="mt-3 flex flex-col gap-3 border-t border-compare/20 pt-3"
                >
                  <div className="rounded-control border border-border bg-panel px-3 py-2.5" onClick={event => event.stopPropagation()}>
                    <label className="flex cursor-pointer items-start justify-between gap-3">
                      <span className="min-w-0">
                        <span className="block text-[12px] font-extrabold text-primary">GPT 전체 비교 · 권장</span>
                        <span className="mt-0.5 block text-[10px] leading-4 text-secondary">
                          대지의 X/Y 이동만 먼저 맞추고, 텍스트·페이지 치수·경량 페이지 이미지를 GPT-5.6 Sol · Medium이 직접 비교합니다.
                        </span>
                      </span>
                      <input
                        type="checkbox"
                        checked={wholeDocumentAiEnabled}
                        onChange={event => setWholeDocumentAiEnabled(event.target.checked)}
                        className="mt-0.5 size-4 shrink-0 accent-compare focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
                      />
                    </label>
                    {wholeDocumentAiEnabled && (
                      <div className="mt-2 flex items-center justify-between gap-2 border-t border-border pt-2">
                        <span className="text-[9px] font-bold text-secondary">AI 연결</span>
                        <select
                          value={comparisonAiProvider}
                          onChange={event => setComparisonAiProvider(event.target.value as 'configured' | 'codex_bridge' | 'openai')}
                          className="h-7 rounded-control border border-border bg-white px-2 text-[10px] font-bold text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
                        >
                          <option value="codex_bridge">Codex Bridge</option>
                          <option value="openai">OpenAI API</option>
                          <option value="configured">서버 기본값</option>
                        </select>
                      </div>
                    )}
                  </div>

                  {!wholeDocumentAiEnabled && <>
                    <div className="rounded-control border border-warning/25 bg-warning-subtle/35 px-3 py-2 text-[10px] leading-4 text-secondary">
                      GPT 전체 비교를 끄면 기존 로컬 정밀 비교엔진을 사용합니다. 이 모드는 더 많은 픽셀/도형 후보를 만들 수 있어 세밀하지만 처리 시간이 길고 노이즈가 많을 수 있습니다.
                    </div>
                    <div className="flex flex-col gap-2">
                      <div className="flex items-center justify-between">
                        <label className="text-[12px] font-bold text-secondary">로컬 상세 비교 민감도</label>
                        <span className="font-mono text-[13px] font-extrabold text-compare">{precision}%</span>
                      </div>
                      <input type="range" min="1" max="100" value={precision} onChange={e => setPrecision(parseInt(e.target.value, 10))} className="h-2 w-full cursor-pointer appearance-none rounded-full bg-border accent-compare focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2" />
                      <div className="flex justify-between px-0.5 font-mono text-[10px] text-secondary"><span>1% 관대</span><span>100% 초정밀</span></div>
                    </div>
                    <div className="flex gap-2">
                      {([[40, '구조 검수'], [80, '실무 검수'], [95, '초정밀 검수']] as const).map(([val, label]) => <button key={val} type="button" onClick={(event) => { event.stopPropagation(); setPrecision(val); }} className={cn('flex min-h-control-md flex-1 flex-col items-center justify-center rounded-control border px-2 py-1.5 text-[10px] font-bold', precision === val ? 'border-compare bg-compare text-white' : 'border-border bg-panel text-secondary hover:border-compare')}><span>{val}%</span><span className="mt-0.5 text-[9px]">{label}</span></button>)}
                    </div>
                  </>}
                </motion.div>
              )}
            </Panel>

            {/* Visual Inspection Card */}
            <Panel
              onClick={() => setCompareMode('visual')}
              onKeyDown={e => {
                if (e.target !== e.currentTarget) return;
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setCompareMode('visual');
                }
              }}
              role="radio"
              tabIndex={0}
              aria-checked={compareMode === 'visual'}
              className={cn(
                'relative cursor-pointer select-none p-5 transition-[background-color,border-color,box-shadow] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2',
                compareMode === 'visual'
                  ? 'border-compare bg-compare-subtle/45 shadow-panel'
                  : 'hover:border-border-strong hover:bg-subtle'
              )}
            >
              <div className="mb-3 flex items-center gap-3">
                <div className={cn(
                  'grid size-10 shrink-0 place-items-center rounded-control',
                  compareMode === 'visual' ? 'bg-compare text-white' : 'bg-subtle text-secondary'
                )}>
                  <Eye className="size-5" aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-[14px] leading-5 font-extrabold text-primary">즉시 육안 검수</h3>
                  <p className="text-[12px] leading-5 text-secondary">AI 분석 없이 초고속 뷰어로 즉시 대조</p>
                </div>
              </div>
              <div className="space-y-1 rounded-control border border-border bg-subtle p-3 text-[12px] leading-5 text-secondary">
                <p>• 서버 AI 연산을 생략하고 <span className="font-bold text-primary">0.5초 이내</span> 초고속 렌더링</p>
                <p>• 듀얼 연동, 투명도 오버레이, 스와이프 슬라이더 뷰 모두 활용 가능</p>
                <p>• <span className="font-bold text-primary">최대 400% 선명 줌</span>으로 미세한 차이를 육안으로 확인</p>
                <p>• 변경사항 하이라이트 없이 뷰어 도구만 활용하는 몰입형 모드</p>
              </div>
            </Panel>
          </div>

          {/* Error Banner */}
          {error && (
            <Alert
              variant="danger"
              icon={<AlertCircle className="size-4" />}
              onDismiss={() => setError(null)}
              dismissLabel="비교 오류 닫기"
            >
              {error}
            </Alert>
          )}

          {/* Trigger compare button */}
          <Button
            onClick={runCompare}
            disabled={comparing || !fileA || !fileB}
            loading={comparing}
            loadingLabel={isVisualMode ? '초고속 렌더링 중…' : `정밀도 ${precision}% 대조 분석 연산 중…`}
            startIcon={isVisualMode ? <Eye className="size-4" /> : <Sparkles className="size-4" />}
            size="lg"
            className="w-full"
          >
            {isVisualMode ? '즉시 육안 검수 시작' : `정밀도 ${precision}% 하이브리드 대조 검수 시작`}
          </Button>
        </motion.div>
      ) : comparing ? (
        <motion.div
          key="compare-loading-view"
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -10 }}
          className="mx-auto mt-14 w-full max-w-2xl"
          role="status"
          aria-live="polite"
        >
          <Panel>
            <PanelContent className="flex items-start gap-4 p-7">
            <div className="relative grid size-12 shrink-0 place-items-center rounded-control bg-action text-on-action shadow-panel">
              <Loader2 className="size-5 animate-spin" aria-hidden="true" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-[16px] leading-6 font-extrabold text-primary">비교 분석 중</h2>
                <span className="rounded-full border border-border bg-subtle px-2.5 py-1 font-mono text-[10px] font-bold text-secondary">
                  {compareElapsedLabel}
                </span>
              </div>
              <p className="mt-2 text-[13px] leading-5 font-semibold text-secondary">
                {compareStage || (isVisualMode ? 'PDF 렌더링 중' : 'PDF 구조/텍스트/이미지 차이 분석 중')}
              </p>
              <div className="mt-5 h-2 overflow-hidden rounded-full bg-subtle">
                <motion.div
                  className="h-full rounded-full bg-action"
                  initial={{ x: '-100%' }}
                  animate={{ x: ['-100%', '120%'] }}
                  transition={{ repeat: Infinity, duration: 1.25, ease: 'easeInOut' }}
                  style={{ width: '45%' }}
                />
              </div>
              <div className="mt-4 grid grid-cols-3 gap-2 text-[10px] font-bold text-secondary">
                <div className="rounded-control border border-border bg-subtle px-3 py-2">업로드</div>
                <div className="rounded-control border border-border bg-subtle px-3 py-2">렌더링</div>
                <div className="rounded-control border border-border bg-subtle px-3 py-2">차이 분석</div>
              </div>
              <button
                type="button"
                onClick={() => compareAbortRef.current?.abort()}
                className="mt-4 inline-flex h-9 items-center rounded-control border border-border bg-panel px-3 text-xs font-bold text-secondary transition-colors hover:bg-subtle hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
              >
                비교 취소
              </button>
            </div>
            </PanelContent>
          </Panel>
        </motion.div>
      ) : results && results.length === 0 ? (
        // ═══════════════════════════════════════════════════════════════════════
        // NO DIFFERENCES FOUND
        // ═══════════════════════════════════════════════════════════════════════
        <motion.div 
          key="no-diff-view"
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -10 }}
          className="mx-auto mt-12 w-full max-w-xl"
        >
          <Panel>
            <EmptyState
              icon={<CheckCircle2 className="size-6 text-success" />}
              title="비교 결과: 100% 일치하는 문서"
              description="두 PDF 문서 간의 의미적 텍스트, 금액 수치, 기하학적 레이아웃이 완전히 동일합니다. 변경된 내용이 존재하지 않습니다."
              primaryAction={(
                <Button onClick={resetAll} startIcon={<RotateCcw className="size-4" />}>
                  새 비교
                </Button>
              )}
            />
          </Panel>
        </motion.div>
      ) : hasData ? (
        // ═══════════════════════════════════════════════════════════════════════
        // INSPECTION BOARD — Main Multi-View Workspace
        // ═══════════════════════════════════════════════════════════════════════
        <motion.div 
          key="inspection-board"
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -10 }}
          className="flex flex-col flex-1 min-h-0 w-full bg-white/95 border border-slate-200 rounded-2xl overflow-hidden shadow-sm"
          style={{ fontFamily: "'Inter', 'Noto Sans KR', system-ui, sans-serif" }}
          ref={viewerContainerRef}
        >
          {/* ── 1. Header Control HUD ── */}
          <div className={cn("flex items-center justify-between px-3 h-11 border-b border-gray-200 bg-white flex-shrink-0 z-10 shadow-sm select-none", isVisualMode && "hidden")}>
            <div className={cn("flex items-center gap-2", isVisualMode && "hidden")}>
              <NewWorkButton
                onConfirm={resetAll}
                label="새 비교"
                confirmationMessage="현재 비교 결과를 비우고 새 비교를 시작할까요?"
                className="h-8 text-[10.5px]"
              />
              <div className="w-px h-5 bg-gray-250" />
              <div>
                <h2 className="text-xs font-black text-gray-900 tracking-tight flex items-center gap-2">
                  {isVisualMode ? '👁️ 즉시 육안 검수' : '🤖 AI 전체 인쇄물 대조'}
                  {!isVisualMode && (
                    <span className="text-[9px] bg-blue-50 text-blue-600 border border-blue-100 font-black px-2 py-0.5 rounded-full uppercase tracking-wider">
                      {precision}% PRECISION
                    </span>
                  )}
                  {wholeDocumentAiResult ? (
                    <span className="rounded-full border border-violet-200 bg-violet-50 px-2 py-0.5 text-[9px] font-black text-violet-700">
                      GPT 전체 비교 · {wholeDocumentAiResult.findings.length}건
                    </span>
                  ) : wholeDocumentAiWarning ? (
                    <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[9px] font-black text-amber-800">
                      AI 실패 · 로컬 힌트 유지
                    </span>
                  ) : compareReport && !wholeDocumentAiEnabled ? (
                    <span className={cn(
                      'rounded-full border px-2 py-0.5 text-[9px] font-black',
                      compareReport.aiReview.status === 'completed'
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                        : compareReport.aiReview.status === 'failed'
                          ? 'border-amber-200 bg-amber-50 text-amber-800'
                          : 'border-gray-200 bg-gray-50 text-gray-600',
                    )}>
                      {compareReport.aiReview.status === 'completed'
                        ? `AI 보강 · 억제 ${compareReport.aiReview.suppressedCount}건`
                        : compareReport.aiReview.status === 'failed'
                          ? 'AI 보강 실패 · 기본 결과 유지'
                          : '기본 엔진'}
                    </span>
                  ) : null}
                </h2>
                {(wholeDocumentAiWarning || compareReport?.aiReview.warning) && (
                  <p className="mt-0.5 max-w-[420px] truncate text-[9px] font-semibold text-amber-700" title={wholeDocumentAiWarning || compareReport?.aiReview.warning}>
                    {wholeDocumentAiWarning || compareReport?.aiReview.warning}
                  </p>
                )}
              </div>
            </div>

            {/* Controls Row */}
            <div className="flex items-center gap-2">
              {/* View Mode Selector */}
              <div className="flex items-center gap-1 bg-gray-100 p-0.5 rounded-xl border border-gray-200">
                {availableViewModes.map(m => (
                  <button
                    key={m}
                    onClick={() => setViewMode(m)}
                    className={cn(
                      "flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] font-semibold transition-all cursor-pointer",
                      viewMode === m
                        ? "bg-gray-900 text-white shadow-md"
                        : "text-gray-500 hover:text-gray-800 hover:bg-gray-200"
                    )}
                  >
                    {m === 'side' && <Columns className="w-3 h-3" />}
                    {m === 'swipe' && <Split className="w-3 h-3" />}
                    {m === 'overlay' && <Layers className="w-3 h-3" />}
                    {m === 'side' ? '듀얼' : m === 'swipe' ? '슬라이더' : '오버레이'}
                  </button>
                ))}
              </div>

              <div className="w-px h-5 bg-gray-250" />

              {/* Page navigation */}
              <div className="flex items-center gap-0.5 bg-gray-100 rounded-xl p-0.5 border border-gray-200">
                <button 
                  onClick={() => { setCurrentPageIdx(p => Math.max(0, p - 1)); setActiveDiff(null); }} 
                  disabled={currentPageIdx === 0}
                  className="p-1 hover:bg-gray-200 rounded-lg text-gray-500 disabled:opacity-20 hover:text-gray-800 cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <span className="text-[10px] text-gray-700 w-14 text-center font-bold">
                  {currentPageIdx + 1} / {totalPages}
                </span>
                <button 
                  onClick={() => { setCurrentPageIdx(p => Math.min(totalPages - 1, p + 1)); setActiveDiff(null); }} 
                  disabled={currentPageIdx === totalPages - 1}
                  className="p-1 hover:bg-gray-200 rounded-lg text-gray-500 disabled:opacity-20 hover:text-gray-800 cursor-pointer"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>

              {/* Zoom controls */}
              <ZoomControls zoom={zoom} setZoom={setZoom} />

              {/* Sidebar toggle (AI mode only) */}
              {!isVisualMode && (
                <>
                  {compareReport?.aiReview.status === 'completed' && (
                    <button
                      type="button"
                      onClick={() => setShowDeterministicResults(value => !value)}
                      aria-pressed={showDeterministicResults}
                      className={cn(
                        'h-7 rounded-lg border px-2 text-[9px] font-black transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus',
                        showDeterministicResults
                          ? 'border-blue-200 bg-blue-50 text-blue-700'
                          : 'border-gray-200 bg-white text-gray-600 hover:bg-gray-50',
                      )}
                    >
                      {showDeterministicResults ? 'AI 보강 결과 보기' : 'AI 판단 제외하고 보기'}
                    </button>
                  )}
                  <div className="w-px h-5 bg-gray-250" />
                  <button
                    onClick={() => setShowSidebar(!showSidebar)}
                    className={cn(
                      "p-1.5 rounded-lg border transition-all cursor-pointer",
                      showSidebar
                        ? "bg-gray-100 border-gray-200 text-gray-600 hover:bg-gray-200"
                        : "bg-blue-50 border-blue-200 text-blue-600 hover:bg-blue-100"
                    )}
                    title={showSidebar ? "사이드바 숨기기" : "사이드바 보이기"}
                  >
                    {showSidebar ? <PanelLeftClose className="w-3.5 h-3.5" /> : <PanelLeft className="w-3.5 h-3.5" />}
                  </button>
                </>
              )}
            </div>
          </div>

          {/* ── 2. Workspace Body ── */}
          <div className="flex flex-1 min-h-0">
            {isVisualMode && (
              <div className="w-16 flex-shrink-0 border-r border-gray-200 bg-white p-2 flex flex-col items-center gap-2 shadow-sm select-none">
                <button onClick={resetAll} className="w-11 h-9 rounded-xl border border-gray-200 bg-gray-50 hover:bg-gray-100 text-gray-600 flex items-center justify-center cursor-pointer" title="새 비교" aria-label="새 비교">
                  <ArrowRight className="w-4 h-4 rotate-180" />
                </button>
                <div className="w-full h-px bg-gray-200" />
                {availableViewModes.map(m => (
                  <button
                    key={m}
                    onClick={() => setViewMode(m)}
                    className={cn(
                      "w-11 h-9 rounded-xl border flex items-center justify-center transition-all cursor-pointer",
                      viewMode === m ? "bg-gray-900 text-white border-gray-900 shadow-md" : "bg-gray-50 text-gray-500 border-gray-200 hover:bg-gray-100 hover:text-gray-800"
                    )}
                    title={m === 'side' ? '듀얼' : m === 'swipe' ? '슬라이더' : '오버레이'}
                  >
                    {m === 'side' && <Columns className="w-4 h-4" />}
                    {m === 'swipe' && <Split className="w-4 h-4" />}
                    {m === 'overlay' && <Layers className="w-4 h-4" />}
                  </button>
                ))}
                <div className="w-full h-px bg-gray-200" />
                <button onClick={() => { setCurrentPageIdx(p => Math.max(0, p - 1)); setActiveDiff(null); }} disabled={currentPageIdx === 0} className="w-11 h-9 rounded-xl border border-gray-200 bg-gray-50 text-gray-500 disabled:opacity-25 hover:bg-gray-100 cursor-pointer flex items-center justify-center" title="이전 페이지">
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <div className="text-[10px] font-black text-gray-700 leading-tight text-center">
                  <div>{currentPageIdx + 1}</div>
                  <div className="text-gray-400">/ {totalPages}</div>
                </div>
                <button onClick={() => { setCurrentPageIdx(p => Math.min(totalPages - 1, p + 1)); setActiveDiff(null); }} disabled={currentPageIdx === totalPages - 1} className="w-11 h-9 rounded-xl border border-gray-200 bg-gray-50 text-gray-500 disabled:opacity-25 hover:bg-gray-100 cursor-pointer flex items-center justify-center" title="다음 페이지">
                  <ChevronRight className="w-4 h-4" />
                </button>
                <div className="w-full h-px bg-gray-200" />
                <button onClick={zoomIn} disabled={zoom >= CANVAS_MAX_ZOOM} className="w-11 h-9 rounded-xl border border-gray-200 bg-gray-50 text-gray-500 hover:bg-gray-100 cursor-pointer flex items-center justify-center disabled:cursor-not-allowed disabled:opacity-35" title="확대">
                  <ZoomIn className="w-4 h-4" />
                </button>
                <button type="button" onClick={resetZoom} className="text-[10px] font-black text-gray-700" title="100%로 초기화">{zoom}%</button>
                <button onClick={zoomOut} disabled={zoom <= CANVAS_MIN_ZOOM} className="w-11 h-9 rounded-xl border border-gray-200 bg-gray-50 text-gray-500 hover:bg-gray-100 cursor-pointer flex items-center justify-center disabled:cursor-not-allowed disabled:opacity-35" title="축소">
                  <ZoomOut className="w-4 h-4" />
                </button>
              </div>
            )}
            
            {/* ── Left Interactive Change Sidebar (AI mode only, collapsible) ── */}
            {!isVisualMode && (
              <div
                className={cn(
                  "flex-shrink-0 border-r border-gray-200 bg-white flex flex-col overflow-hidden shadow-sm z-10 transition-all duration-300 ease-in-out",
                  showSidebar ? "w-72" : "w-0 border-r-0"
                )}
                style={{ minWidth: showSidebar ? '18rem' : '0' }}
              >
                {showSidebar && wholeDocumentAiResult && !showLocalHints && (
                  <AiComparisonSidebar
                    findings={filteredAiFindings}
                    allFindingCount={wholeDocumentAiResult.findings.length}
                    activeId={activeAiFindingId}
                    dispositions={humanDispositions}
                    completionRate={aiCompletionRate}
                    result={wholeDocumentAiResult}
                    hideResolved={hideCheckedReviewItems}
                    onToggleHideResolved={() => setHideCheckedReviewItems(value => !value)}
                    onSelect={goToAiFinding}
                    onDisposition={(id, value) => setHumanDispositions(previous => ({ ...previous, [id]: value }))}
                    onShowLocalHints={() => setShowLocalHints(true)}
                  />
                )}
                {showSidebar && (!wholeDocumentAiResult || showLocalHints) && (
                  <>
                    {wholeDocumentAiResult && showLocalHints && (
                      <div className="flex-shrink-0 border-b border-violet-100 bg-violet-50 px-3 py-2">
                        <button
                          type="button"
                          onClick={() => setShowLocalHints(false)}
                          className="w-full rounded-lg border border-violet-200 bg-white px-2 py-1 text-[9px] font-black text-violet-700 hover:bg-violet-50"
                        >
                          AI 전체 비교 결과로 돌아가기
                        </button>
                      </div>
                    )}
                    <div className="px-3 py-3 border-b border-gray-150 bg-gray-50/70 select-none flex-shrink-0">
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-1.5 text-[9px] font-black text-gray-400 uppercase tracking-widest">
                            <Filter className="w-3 h-3 text-gray-400" />
                            사람 검수 요약
                          </div>
                          <p className="mt-1 text-[10px] font-bold text-gray-800 leading-snug">
                            {currentResult?.pageSummary || '변경 없음'}
                          </p>
                        </div>
                        <div className="flex items-center gap-1 text-[9px] font-bold bg-blue-50 border border-blue-100 px-2 py-0.5 rounded-full text-blue-600 font-mono">
                          검수율 {completionRate}%
                        </div>
                      </div>
                      <div className="mt-2 grid grid-cols-2 gap-1.5">
                        {([
                          ['critical', showCritical, setShowCritical, '필수'],
                          ['high', showHigh, setShowHigh, '중요'],
                          ['medium', showMedium, setShowMedium, '확인'],
                          ['low', showLow, setShowLow, '참고'],
                        ] as const).map(([key, val, setter, label]) => (
                          <label key={key} className="flex items-center justify-between cursor-pointer select-none rounded-lg bg-white border border-gray-200 px-2 py-1">
                            <span className="text-[10px] font-bold text-gray-700">{label}</span>
                            <input
                              type="checkbox"
                              checked={val}
                              onChange={e => { setter(e.target.checked); setActiveDiff(null); }}
                              className="w-3.5 h-3.5 rounded cursor-pointer accent-gray-900 border-gray-300 focus:ring-0"
                            />
                          </label>
                        ))}
                      </div>
                    </div>

                                        <div className="px-3 py-2 border-b border-gray-200 bg-white select-none flex-shrink-0 space-y-2">
                      <div className="flex justify-between items-center">
                        <span className="text-[9px] font-black tracking-widest text-gray-500 uppercase">
                          ?? ?? {filteredReviewItems.length}?
                        </span>
                        <button onClick={resetChecked} className="p-1 hover:bg-gray-100 rounded-lg text-gray-400 hover:text-gray-600 transition-all cursor-pointer" title="?? ???">
                          <RotateCcw className="w-3 h-3" />
                        </button>
                      </div>
                      <div className="grid grid-cols-2 gap-1.5">
                        <button
                          onClick={() => setShowAllDiffOverlays(v => !v)}
                          className={cn(
                            "rounded-lg border px-2 py-1 text-[9px] font-black transition-all cursor-pointer",
                            showAllDiffOverlays ? "bg-gray-900 text-white border-gray-900" : "bg-gray-50 text-gray-600 border-gray-200 hover:bg-gray-100"
                          )}
                        >
                          {showAllDiffOverlays ? '전체 표시 중' : '선택만 표시'}
                        </button>
                        <button
                          onClick={() => setHideCheckedReviewItems(v => !v)}
                          className={cn(
                            "rounded-lg border px-2 py-1 text-[9px] font-black transition-all cursor-pointer",
                            hideCheckedReviewItems ? "bg-emerald-50 text-emerald-700 border-emerald-200" : "bg-gray-50 text-gray-600 border-gray-200 hover:bg-gray-100"
                          )}
                        >
                          {hideCheckedReviewItems ? '완료 숨김' : '완료 표시'}
                        </button>
                      </div>
                    </div>

                    <div className="flex-1 overflow-y-auto p-2.5 space-y-2 bg-gray-50/50">
                      {filteredReviewItems.length === 0 ? (
                        <div className="py-10 px-3 flex flex-col items-center justify-center text-center gap-3 bg-white border border-gray-200 border-dashed rounded-xl">
                          <CheckCircle2 className="w-7 h-7 text-emerald-500" />
                          <div>
                            <p className="text-[10px] font-black text-gray-800">현재 페이지의 핵심 변경이 없습니다</p>
                            <p className="text-[9px] text-gray-400 mt-1 leading-normal">
                              필터에 걸린 검수 항목이 없거나 변경이 없는 페이지입니다.
                            </p>
                          </div>
                        </div>
                      ) : (
                        filteredReviewItems.map((item, i) => {
                          const m = REVIEW_META[item.category] || REVIEW_META.layout;
                          const Icon = m.icon;
                          const rawIdx = item.primaryDiffIndex ?? item.relatedDiffs?.[0] ?? -1;
                          const isChecked = !!checkedItems[getReviewCheckedKey(item, i)];
                          const reviewKey = getReviewCheckedKey(item, i);
                          const isExpanded = !!expandedReviewItems[reviewKey];
                          const detailCount = item.details?.length || 0;
                          const typeEntries = Object.entries(item.diffTypeCounts || {});
                          return (
                            <div
                              key={item.id || i}
                              className={cn(
                                "group relative w-full text-left rounded-xl p-3 border transition-all flex flex-col gap-2 cursor-pointer duration-150 shadow-sm",
                                rawIdx >= 0 && activeDiff === rawIdx
                                  ? "bg-blue-50/80 border-blue-300 ring-2 ring-blue-100"
                                  : "bg-white border-gray-200 hover:border-gray-300 hover:shadow-md",
                                isChecked && "opacity-45 bg-gray-50 border-gray-150"
                              )}
                              onClick={() => goToReviewItem(item, i)}
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="flex items-center gap-2 min-w-0">
                                  <div className={cn("w-7 h-7 rounded-lg border flex items-center justify-center flex-shrink-0", m.bg)}>
                                    <Icon className={cn("w-3.5 h-3.5", m.color)} />
                                  </div>
                                  <div className="min-w-0">
                                    <div className="flex items-center gap-1.5">
                                      <span className={cn("text-[8px] font-black px-1.5 py-0.5 rounded-full border", m.bg, m.color)}>
                                        {REVIEW_SEVERITY_LABEL[item.severity] || item.severity}
                                      </span>
                                      <span className="text-[8px] font-bold text-gray-400">{m.label}</span>
                                      <span className={cn(
                                        'rounded-full border px-1.5 py-0.5 text-[8px] font-bold',
                                        item.aiSource === 'ai'
                                          ? 'border-violet-200 bg-violet-50 text-violet-700'
                                          : 'border-gray-200 bg-gray-50 text-gray-500',
                                      )}>
                                        {item.aiSource === 'ai' ? 'AI 보강' : '기본 엔진'}
                                      </span>
                                      {item.requiresHumanReview && (
                                        <span className="rounded-full border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[8px] font-bold text-amber-800">확인 필요</span>
                                      )}
                                    </div>
                                    <p className="text-[11px] text-gray-900 font-black leading-snug mt-1">{item.title}</p>
                                  </div>
                                </div>
                                <div className="flex items-center gap-1">
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setExpandedReviewItems(prev => ({ ...prev, [reviewKey]: !prev[reviewKey] }));
                                    }}
                                    className="p-0.5 hover:bg-gray-100 rounded-lg transition-all text-gray-400 hover:text-gray-700 cursor-pointer"
                                    title={isExpanded ? '상세 접기' : '상세 보기'}
                                  >
                                    <ChevronRight className={cn("w-3.5 h-3.5 transition-transform", isExpanded && "rotate-90")} />
                                  </button>
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      const key = getReviewCheckedKey(item, i);
                                      setCheckedItems(prev => ({ ...prev, [key]: !prev[key] }));
                                      if (rawIdx >= 0 && activeDiff === rawIdx) setActiveDiff(null);
                                    }}
                                    className="p-0.5 hover:bg-gray-100 rounded-lg transition-all text-gray-400 hover:text-gray-700 cursor-pointer"
                                    title={isChecked ? '검수 완료 해제' : '검수 완료'}
                                  >
                                    {isChecked ? <CheckSquare className="w-3.5 h-3.5 text-emerald-500" /> : <Square className="w-3.5 h-3.5 text-gray-400" />}
                                  </button>
                                </div>
                              </div>

                              <p className="text-[10px] text-gray-700 font-semibold leading-relaxed break-words">
                                {item.desc}
                              </p>

                              {currentResult && <ReviewCropPreview page={currentResult} item={item} />}

                              {(item.before || item.after) && (
                                <div className="grid gap-1 text-[9px] font-mono">
                                  {item.before && <div className="bg-rose-50 border border-rose-100 text-rose-700 rounded px-2 py-1 truncate">Before: {item.before}</div>}
                                  {item.after && <div className="bg-emerald-50 border border-emerald-100 text-emerald-700 rounded px-2 py-1 truncate">After: {item.after}</div>}
                                </div>
                              )}

                              {isExpanded && (
                                <div className="rounded-lg border border-gray-200 bg-gray-50 p-2 space-y-2">
                                  <div className="flex flex-wrap gap-1">
                                    {typeEntries.map(([type, count]) => (
                                      <span key={type} className="rounded-full border border-gray-200 bg-white px-2 py-0.5 text-[8px] font-black text-gray-500">
                                        {diffTypeLabel(type)} {count}
                                      </span>
                                    ))}
                                    {!!item.suppressedCount && (
                                      <span className="rounded-full border border-emerald-100 bg-emerald-50 px-2 py-0.5 text-[8px] font-black text-emerald-700">
                                        중복 묶음 {item.suppressedCount}
                                      </span>
                                    )}
                                    {detailCount === 0 && (
                                      <span className="rounded-full border border-gray-200 bg-white px-2 py-0.5 text-[8px] font-black text-gray-400">
                                        상세 근거 없음
                                      </span>
                                    )}
                                  </div>

                                  {!!detailCount && (
                                    <div className="space-y-1.5">
                                      {item.details!.map((detail, detailIdx) => {
                                        const targetIdx = detail.relatedDiffs?.[0] ?? -1;
                                        return (
                                          <div key={`${reviewKey}_detail_${detailIdx}`} className="rounded-md border border-gray-200 bg-white p-2">
                                            <div className="flex items-start justify-between gap-2">
                                              <div className="min-w-0">
                                                <div className="flex items-center gap-1.5">
                                                  <span className="text-[8px] font-black text-gray-500">{detail.label}</span>
                                                  {detail.severity && (
                                                    <span className="rounded bg-gray-100 px-1.5 py-0.5 text-[8px] font-bold text-gray-500">
                                                      {REVIEW_SEVERITY_LABEL[detail.severity] || detail.severity}
                                                    </span>
                                                  )}
                                                </div>
                                                {detail.desc && <p className="mt-1 text-[9px] font-semibold leading-snug text-gray-600 break-words">{detail.desc}</p>}
                                              </div>
                                              {targetIdx >= 0 && (
                                                <button
                                                  onClick={(e) => {
                                                    e.stopPropagation();
                                                    goToRawDiff(targetIdx);
                                                  }}
                                                  className="flex-shrink-0 rounded-md border border-gray-200 bg-gray-50 px-1.5 py-1 text-[8px] font-black text-gray-500 hover:bg-gray-100"
                                                >
                                                  위치
                                                </button>
                                              )}
                                            </div>
                                            {(detail.before || detail.after) && (
                                              <div className="mt-1.5 grid gap-1 text-[8px] font-mono">
                                                {detail.before && <div className="truncate rounded bg-rose-50 px-1.5 py-0.5 text-rose-700">B: {detail.before}</div>}
                                                {detail.after && <div className="truncate rounded bg-emerald-50 px-1.5 py-0.5 text-emerald-700">A: {detail.after}</div>}
                                              </div>
                                            )}
                                          </div>
                                        );
                                      })}
                                    </div>
                                  )}
                                </div>
                              )}

                              {!!item.relatedDiffs?.length && (
                                <div className="text-[8px] text-gray-400 font-bold">
                                  PDF 위 표시 {item.relatedDiffs.length}건
                                </div>
                              )}
                            </div>
                          );
                        })
                      )}
                    </div>
                  </>
                )}
              </div>
            )}

            {/* ── Center Panel — View Modes ── */}
            <div className="flex-1 flex flex-col bg-gray-100 p-2 overflow-hidden min-w-0">
              
              {/* Info HUD (AI mode only) */}
              {!isVisualMode && (
                <div className="mb-3 bg-white border border-gray-200 rounded-xl p-2.5 flex items-center justify-between shadow-sm select-none flex-shrink-0">
                  <div className="flex items-center gap-2">
                    <Sparkles className="w-3.5 h-3.5 text-blue-500" />
                    <div className="text-[10px] text-gray-600 font-medium">
                      {wholeDocumentAiResult ? (
                        <>
                          <span className="font-bold text-gray-900">{wholeDocumentAiResult.model || 'GPT'} · {wholeDocumentAiResult.reasoningEffort || 'medium'}</span>
                          {' '}· 현재 페이지 AI 변경 {currentAiFindings.length}건 · 로컬 힌트 {filteredDiffs.length}건
                        </>
                      ) : (
                        <><span className="font-bold text-gray-900">로컬 힌트 {precision}%</span> · 검출 {filteredDiffs.length}건 · AI 전체 비교 {wholeDocumentAiEnabled ? '대기/실패' : '꺼짐'}</>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* Visual mode info */}
              {isVisualMode && false && (
                <div className="mb-3 bg-amber-50 border border-amber-200 rounded-xl p-2.5 flex items-center justify-between shadow-sm select-none flex-shrink-0">
                  <div className="flex items-center gap-2">
                    <Eye className="w-3.5 h-3.5 text-amber-600" />
                    <div className="text-[10px] text-gray-700 font-medium">
                      <span className="font-bold text-amber-800">육안 검수 모드</span> — AI 분석 없이 뷰어 도구만 활용하여 직접 대조합니다. <span className="font-mono font-bold">Ctrl + 마우스 휠</span>로 줌을 조작하세요.
                    </div>
                  </div>
                </div>
              )}

              {/* ── Side-by-Side View ── */}
              {viewMode === 'side' && (
                <div className="flex-1 flex gap-3 min-h-0 relative">
                  <PdfPane
                    innerRef={scrollRefA}
                    onScroll={handleScrollA}
                    imgSrc={isVisualMode ? (currentVisualPage?.imgA || '') : (currentResult?.base64A || '')}
                    diffs={isVisualMode ? [] : overlayDiffs}
                    label="BEFORE — 원본"
                    activeDiff={isVisualMode ? null : activeDiff}
                    checkedItems={checkedItems}
                    zoom={zoom}
                    showDiffs={!isVisualMode}
                    aspectRatio={currentVisualPage?.aspectA}
                    overlayRole="before"
                    viewportProps={viewportProps}
                    dragging={viewerDragging}
                    aiFindings={currentAiFindings}
                    activeAiFindingId={activeAiFindingId}
                    humanDispositions={humanDispositions}
                  />
                  
                  {/* Floating scroll lock indicator */}
                  <button 
                    onClick={() => setScrollLock(!scrollLock)}
                    className={cn(
                      "absolute top-2 left-1/2 -translate-x-1/2 z-20 shadow-lg rounded-full p-2 border transition-all duration-200 flex items-center justify-center bg-white cursor-pointer hover:scale-105 active:scale-95",
                      scrollLock 
                        ? "border-blue-500 text-blue-600" 
                        : "border-gray-200 text-gray-500"
                    )}
                    title={scrollLock ? "스크롤 동기화 켜짐" : "스크롤 동기화 꺼짐"}
                  >
                    {scrollLock ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                  </button>

                  <PdfPane
                    innerRef={scrollRefB}
                    onScroll={handleScrollB}
                    imgSrc={isVisualMode ? (currentVisualPage?.imgB || '') : (currentResult?.base64B || '')}
                    diffs={isVisualMode ? [] : overlayDiffs}
                    label="AFTER — 수정본"
                    activeDiff={isVisualMode ? null : activeDiff}
                    checkedItems={checkedItems}
                    zoom={zoom}
                    showDiffs={!isVisualMode}
                    aspectRatio={currentVisualPage?.aspectB}
                    overlayRole="after"
                    viewportProps={viewportProps}
                    dragging={viewerDragging}
                    aiFindings={currentAiFindings}
                    activeAiFindingId={activeAiFindingId}
                    humanDispositions={humanDispositions}
                  />
                </div>
              )}

              {/* ── Swipe View Slider ── */}
              {viewMode === 'swipe' && (
                <div {...viewportProps} className={cn('relative flex min-h-0 flex-1 select-none items-center justify-center overflow-auto rounded-2xl border border-gray-200 bg-gray-100 p-4 shadow-sm scrollbar-thin', zoom > 100 && (viewerDragging ? 'cursor-grabbing' : 'cursor-grab'))}>
                  <div 
                    className="relative overflow-hidden bg-white border border-gray-200 rounded-xl shadow-lg"
                    style={{ width: `${zoom}%`, aspectRatio: currentVisualPage?.aspectA || 1 / 1.414 }}
                  >
                    {/* Document A (Background) */}
                    <PdfVisualLayer
                      src={isVisualMode ? (currentVisualPage?.imgA || '') : (currentResult?.base64A || '')}
                      title="Before preview"
                      aspectRatio={currentVisualPage?.aspectA}
                      style={{ imageRendering: !isVisualMode && zoom > 150 ? 'pixelated' : 'auto' }}
                    />
                    
                    {/* Document B (Foreground with Clip Path) */}
                    <div 
                      className="absolute inset-0 w-full h-full overflow-hidden"
                      style={{ clipPath: `polygon(0 0, ${sliderPos}% 0, ${sliderPos}% 100%, 0 100%)` }}
                    >
                      <PdfVisualLayer
                        src={isVisualMode ? (currentVisualPage?.imgB || '') : (currentResult?.base64B || '')}
                        title="After preview"
                        aspectRatio={currentVisualPage?.aspectB}
                        style={{ imageRendering: !isVisualMode && zoom > 150 ? 'pixelated' : 'auto' }}
                      />
                    </div>
                    
                    {/* Vertical Swipe Divider Handle */}
                    <div 
                      data-canvas-no-pan
                      className="absolute top-0 bottom-0 w-0.5 bg-blue-500 cursor-ew-resize z-40 flex items-center justify-center"
                      style={{ left: `${sliderPos}%` }}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        const parent = e.currentTarget.parentElement;
                        if (!parent) return;
                        const rect = parent.getBoundingClientRect();
                        const handleMouseMove = (moveEvent: MouseEvent) => {
                          const pos = ((moveEvent.clientX - rect.left) / rect.width) * 100;
                          setSliderPos(Math.max(0, Math.min(100, pos)));
                        };
                        const handleMouseUp = () => {
                          window.removeEventListener('mousemove', handleMouseMove);
                          window.removeEventListener('mouseup', handleMouseUp);
                        };
                        window.addEventListener('mousemove', handleMouseMove);
                        window.addEventListener('mouseup', handleMouseUp);
                      }}
                    >
                      <div className="w-7 h-7 rounded-full bg-blue-600 hover:bg-blue-500 border-2 border-white shadow-2xl flex items-center justify-center text-white cursor-ew-resize select-none">
                        <Split className="w-3.5 h-3.5 rotate-90" />
                      </div>
                    </div>
                    
                    {/* Floating labels */}
                    <div className="absolute top-2 left-2 bg-white/95 backdrop-blur text-gray-800 text-[9px] font-black px-2 py-0.5 rounded-lg border border-gray-200 shadow-sm z-10 pointer-events-none">
                      BEFORE (좌)
                    </div>
                    <div className="absolute top-2 right-2 bg-white/95 backdrop-blur text-gray-800 text-[9px] font-black px-2 py-0.5 rounded-lg border border-gray-200 shadow-sm z-10 pointer-events-none">
                      AFTER (우)
                    </div>
                    {!isVisualMode && (
                      <AiFindingBoxes
                        findings={currentAiFindings}
                        activeId={activeAiFindingId}
                        role="after"
                        dispositions={humanDispositions}
                      />
                    )}
                  </div>
                </div>
              )}

              {/* ── Overlay Blend View ── */}
              {viewMode === 'overlay' && (
                <div className="flex-1 flex flex-col gap-3 min-h-0">
                  <div className="flex items-center gap-3 bg-white border border-gray-200 rounded-xl p-2.5 flex-shrink-0 shadow-sm select-none">
                    <Layers className="w-3.5 h-3.5 text-blue-500 flex-shrink-0" />
                    <span className="text-[10px] font-bold text-gray-700 flex-shrink-0">투명도</span>
                    <input 
                      type="range" 
                      min="0" 
                      max="100" 
                      value={overlayOpacity * 100} 
                      onChange={(e) => setOverlayOpacity(parseInt(e.target.value) / 100)}
                      className="flex-1 accent-blue-600 cursor-pointer h-1.5 bg-gray-200 rounded-lg appearance-none" 
                    />
                    <span className="text-[10px] font-mono w-10 text-right text-gray-700 font-bold flex-shrink-0">{Math.round(overlayOpacity * 100)}%</span>
                    
                    <div className="w-px h-5 bg-gray-200 flex-shrink-0" />
                    
                    {/* Blend Mode Toggle */}
                    <div className="flex items-center gap-1 bg-gray-100 p-0.5 rounded-lg border border-gray-200 flex-shrink-0">
                      <button
                        onClick={() => setBlendMode('difference')}
                        className={cn(
                          "px-2 py-1 rounded text-[9px] font-bold transition-all cursor-pointer",
                          blendMode === 'difference'
                            ? "bg-gray-900 text-white shadow"
                            : "text-gray-500 hover:text-gray-700 hover:bg-gray-200"
                        )}
                      >
                        차이 분석
                      </button>
                      <button
                        onClick={() => setBlendMode('normal')}
                        className={cn(
                          "px-2 py-1 rounded text-[9px] font-bold transition-all cursor-pointer",
                          blendMode === 'normal'
                            ? "bg-gray-900 text-white shadow"
                            : "text-gray-500 hover:text-gray-700 hover:bg-gray-200"
                        )}
                      >
                        투명 겹침
                      </button>
                    </div>
                  </div>

                  <div {...viewportProps} className={cn('relative flex min-h-0 flex-1 items-center justify-center overflow-auto rounded-2xl border border-gray-200 bg-gray-100 p-4 shadow-sm scrollbar-thin', zoom > 100 && (viewerDragging ? 'cursor-grabbing' : 'cursor-grab'))}>
                    <div 
                      className="relative overflow-hidden bg-white border border-gray-200 rounded-lg shadow-lg"
                      style={{ width: `${zoom}%`, aspectRatio: currentVisualPage?.aspectA || 1 / 1.414 }}
                    >
                      {/* Base Image A */}
                      <PdfVisualLayer
                        src={isVisualMode ? (currentVisualPage?.imgA || '') : (currentResult?.base64A || '')}
                        title="Before overlay"
                        className="opacity-100"
                        aspectRatio={currentVisualPage?.aspectA}
                        style={{ imageRendering: !isVisualMode && zoom > 150 ? 'pixelated' : 'auto' }}
                      />
                      {/* Blended Overlaid Image B */}
                      <PdfVisualLayer
                        src={isVisualMode ? (currentVisualPage?.imgB || '') : (currentResult?.base64B || '')}
                        title="After overlay"
                        aspectRatio={currentVisualPage?.aspectB}
                        className={cn(
                          "transition-opacity duration-75",
                          blendMode === 'difference' ? "mix-blend-difference" : "mix-blend-normal"
                        )}
                        style={{
                          opacity: overlayOpacity,
                          imageRendering: !isVisualMode && zoom > 150 ? 'pixelated' : 'auto'
                        }}
                      />
                      {!isVisualMode && (
                        <AiFindingBoxes
                          findings={currentAiFindings}
                          activeId={activeAiFindingId}
                          role="after"
                          dispositions={humanDispositions}
                        />
                      )}
                    </div>
                  </div>
                </div>
              )}
              
            </div>

          </div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
