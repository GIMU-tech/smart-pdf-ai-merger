import { useId } from 'react';
import type { GifOutputEstimate, GifOutputSettings, GifQualityPreset } from './outputSettings';
import { applyGifQualityPreset, customizeGifOutput, formatByteSize, GIF_LOOP_COUNT_MAX } from './outputSettings';

type Props = {
  settings: GifOutputSettings;
  estimate: GifOutputEstimate;
  maxWidth: number;
  onChange: (settings: GifOutputSettings) => void;
};

const presetLabels: Record<Exclude<GifQualityPreset, 'custom'>, string> = { high: '고품질', balanced: '균형', light: '가벼움' };

export function GifOutputSettingsPanel({ settings, estimate, maxWidth, onChange }: Props) {
  const id = useId();
  const headingId = `${id}-heading`;
  const widthHelpId = `${id}-width-help`;
  const loopCountErrorId = `${id}-loop-count-error`;
  const change = (patch: Partial<GifOutputSettings>) => onChange(customizeGifOutput(settings, patch));
  const loopCountInvalid = !Number.isInteger(settings.loopCount) || settings.loopCount < 0 || settings.loopCount > GIF_LOOP_COUNT_MAX;
  return <section className="rounded-panel border border-border bg-panel p-panel shadow-panel" aria-labelledby={headingId}>
    <div className="flex items-center justify-between gap-2">
      <h3 id={headingId} className="text-sm font-extrabold text-primary">출력 설정</h3>
      {settings.qualityPreset === 'custom' && <span className="rounded-full bg-selected px-2 py-1 text-[10px] font-extrabold text-gif">사용자 설정</span>}
    </div>
    <fieldset className="mt-3">
      <legend className="text-[11px] font-bold text-secondary">품질 프리셋</legend>
      <div className="mt-1 grid grid-cols-3 gap-1.5">
        {(['high', 'balanced', 'light'] as const).map(preset => <button key={preset} type="button" onClick={() => onChange(applyGifQualityPreset(settings, preset))} aria-pressed={settings.qualityPreset === preset} className={`h-control-sm rounded-control border text-[11px] font-bold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus ${settings.qualityPreset === preset ? 'border-gif bg-selected text-primary' : 'border-border text-secondary hover:bg-subtle'}`}>{presetLabels[preset]}</button>)}
      </div>
    </fieldset>
    <div className="mt-3 grid grid-cols-2 gap-2">
      <label className="text-[11px] font-bold text-secondary">너비(px)<input aria-describedby={widthHelpId} type="number" min={2} max={maxWidth} step={2} value={settings.width} onChange={e => change({ width: Number(e.currentTarget.value) })} className="mt-1 h-control-sm w-full rounded-control border border-border-strong bg-panel px-2 text-primary" /></label>
      <label className="text-[11px] font-bold text-secondary">FPS<input type="number" min={1} max={60} step={1} value={settings.fps} onChange={e => change({ fps: Number(e.currentTarget.value) })} className="mt-1 h-control-sm w-full rounded-control border border-border-strong bg-panel px-2 text-primary" /></label>
      <label className="text-[11px] font-bold text-secondary">색상 수<select value={settings.colors} onChange={e => change({ colors: Number(e.currentTarget.value) })} className="mt-1 h-control-sm w-full rounded-control border border-border-strong bg-panel px-2 text-primary"><option value={256}>256</option><option value={128}>128</option><option value={64}>64</option><option value={32}>32</option></select></label>
      <label className="text-[11px] font-bold text-secondary">디더링<select value={settings.dither} onChange={e => change({ dither: e.currentTarget.value as GifOutputSettings['dither'] })} className="mt-1 h-control-sm w-full rounded-control border border-border-strong bg-panel px-2 text-primary"><option value="sierra2_4a">부드럽게</option><option value="floyd_steinberg">선명하게</option><option value="none">사용 안 함</option></select></label>
      <label className="col-span-2 text-[11px] font-bold text-secondary">반복 횟수 (0은 무한)<input aria-invalid={loopCountInvalid} aria-describedby={loopCountInvalid ? loopCountErrorId : undefined} type="number" min={0} max={GIF_LOOP_COUNT_MAX} step={1} value={settings.loopCount} onChange={e => change({ loopCount: Number(e.currentTarget.value) })} className="mt-1 h-control-sm w-full rounded-control border border-border-strong bg-panel px-2 text-primary aria-[invalid=true]:border-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus" /></label>
    </div>
    {loopCountInvalid && <p id={loopCountErrorId} role="alert" className="mt-2 text-[10px] font-bold text-danger">반복 횟수는 0~{GIF_LOOP_COUNT_MAX}의 정수로 입력해 주세요.</p>}
    <p id={widthHelpId} className="mt-2 text-[10px] font-medium text-muted">가로세로 비율은 원본 기준으로 자동 유지됩니다.</p>
    <dl className="mt-3 rounded-control bg-subtle px-3 py-2 text-[11px]">
      <div className="flex justify-between gap-2"><dt className="font-semibold text-muted">예상 결과</dt><dd className="font-bold text-primary">{estimate.width}×{estimate.height}px · {estimate.frameCount}프레임</dd></div>
      <div className="mt-1 flex justify-between gap-2"><dt className="font-semibold text-muted">예상 용량</dt><dd className="font-bold text-primary">{formatByteSize(estimate.minBytes)}~{formatByteSize(estimate.maxBytes)}</dd></div>
    </dl>
    <p className="mt-1 text-[10px] font-medium text-muted">예상 용량은 화면 변화량에 따라 달라지는 참고 범위입니다.</p>
    {estimate.violations.map(message => <p key={message} role="alert" className="mt-2 rounded-control bg-danger-subtle px-3 py-2 text-[11px] font-bold text-danger">{message}</p>)}
  </section>;
}
