import React, { useMemo } from 'react';
import { Activity, Check, Info } from 'lucide-react';
import {
  buildCurvePreviewPoints,
  DELIVERY_CURVE_PROFILES,
  formatOffsetLabel,
  getDeliveryCurveProfile,
  type DeliveryCurveKey,
} from '../utils/batchPlanner';

interface DeliveryCurvePickerProps {
  value: DeliveryCurveKey;
  onChange: (next: DeliveryCurveKey) => void;
  quantity: number;
  serviceMinQty: number;
  curveMinQty?: number;
}

function MiniCurveSvg({
  weights,
  active,
  gradId,
}: {
  weights: number[];
  active: boolean;
  gradId: string;
}) {
  const width = 120;
  const height = 46;
  const padX = 6;
  const padTop = 6;
  const padBottom = 5;
  const plotW = width - padX * 2;
  const plotH = height - padTop - padBottom;

  const weightSum = weights.reduce((a, b) => a + b, 0) || 1;
  const normalized = weights.map((w) => w / weightSum);
  const maxBar = Math.max(...normalized, 0.01);

  if (weights.length === 1) {
    // Instant jump curve from (0, bottom) -> sharp vertical jump near left -> flat 100% across
    const xStart = padX;
    const xJump = padX + 12;
    const xEnd = width - padX;
    const yBottom = height - padBottom;
    const yTop = padTop;
    const linePath = `M ${xStart} ${yBottom} L ${xJump} ${yTop} L ${xEnd} ${yTop}`;
    const areaPath = `${linePath} L ${xEnd} ${yBottom} Z`;
    return (
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-11 overflow-visible"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={active ? '#7c3aed' : '#64748b'} stopOpacity={active ? '0.28' : '0.16'} />
            <stop offset="100%" stopColor={active ? '#7c3aed' : '#64748b'} stopOpacity="0.02" />
          </linearGradient>
        </defs>
        <line x1={padX} y1={padTop} x2={width - padX} y2={padTop} stroke="#e2e8f0" strokeDasharray="2 3" strokeWidth="1" />
        <line x1={padX} y1={padTop + plotH * 0.5} x2={width - padX} y2={padTop + plotH * 0.5} stroke="#e2e8f0" strokeDasharray="2 3" strokeWidth="1" />
        <line x1={padX} y1={yBottom} x2={width - padX} y2={yBottom} stroke="#cbd5e1" strokeWidth="1" />
        <rect
          x={xJump - 4}
          y={yTop + 2}
          width={8}
          height={plotH - 2}
          rx={2}
          fill={active ? '#7c3aed' : '#94a3b8'}
          opacity={active ? '0.22' : '0.16'}
        />
        <path d={areaPath} fill={`url(#${gradId})`} />
        <path
          d={linePath}
          fill="none"
          stroke={active ? '#6d28d9' : '#475569'}
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx={xJump} cy={yTop} r="2.8" fill={active ? '#6d28d9' : '#475569'} />
        <circle cx={xEnd} cy={yTop} r="2.4" fill={active ? '#6d28d9' : '#475569'} />
      </svg>
    );
  }

  let running = 0;
  const pts = normalized.map((w, i) => {
    running += w;
    const x = padX + (i / (normalized.length - 1)) * plotW;
    const y = height - padBottom - running * plotH;
    const barH = Math.max(3, (w / maxBar) * (plotH * 0.52));
    return { x, y, barH };
  });

  const yBottom = height - padBottom;
  const startLine = `M ${padX} ${yBottom}`;
  const linePath =
    startLine +
    pts
      .map((p, i) => {
        if (i === 0) return ` L ${p.x} ${p.y}`;
        const prev = pts[i - 1];
        const cx = (prev.x + p.x) / 2;
        return ` C ${cx} ${prev.y}, ${cx} ${p.y}, ${p.x} ${p.y}`;
      })
      .join('');
  const areaPath = `${linePath} L ${pts[pts.length - 1].x} ${yBottom} Z`;

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="w-full h-11 overflow-visible"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={active ? '#7c3aed' : '#64748b'} stopOpacity={active ? '0.26' : '0.14'} />
          <stop offset="100%" stopColor={active ? '#7c3aed' : '#64748b'} stopOpacity="0.02" />
        </linearGradient>
      </defs>
      <line x1={padX} y1={padTop} x2={width - padX} y2={padTop} stroke="#e2e8f0" strokeDasharray="2 3" strokeWidth="1" />
      <line x1={padX} y1={padTop + plotH * 0.5} x2={width - padX} y2={padTop + plotH * 0.5} stroke="#e2e8f0" strokeDasharray="2 3" strokeWidth="1" />
      <line x1={padX} y1={yBottom} x2={width - padX} y2={yBottom} stroke="#cbd5e1" strokeWidth="1" />
      {pts.map((p, i) => (
        <rect
          key={i}
          x={p.x - 3.5}
          y={yBottom - p.barH}
          width={7}
          height={p.barH}
          rx={1.5}
          fill={active ? '#7c3aed' : '#94a3b8'}
          opacity={active ? '0.24' : '0.18'}
        />
      ))}
      <path d={areaPath} fill={`url(#${gradId})`} />
      <path
        d={linePath}
        fill="none"
        stroke={active ? '#6d28d9' : '#475569'}
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {pts.map((p, i) => (
        <circle
          key={i}
          cx={p.x}
          cy={p.y}
          r={i === pts.length - 1 ? 2.8 : 2.1}
          fill={active ? '#6d28d9' : '#475569'}
        />
      ))}
    </svg>
  );
}

export const DeliveryCurvePicker: React.FC<DeliveryCurvePickerProps> = ({
  value,
  onChange,
  quantity,
  serviceMinQty,
  curveMinQty,
}) => {
  const effectiveMinWave = Math.max(
    1,
    Math.floor(curveMinQty && curveMinQty > 0 ? Math.min(curveMinQty, serviceMinQty) : serviceMinQty)
  );
  const previewQty =
    Number.isFinite(quantity) && quantity >= serviceMinQty
      ? Math.floor(quantity)
      : Math.max(1000, serviceMinQty);

  const selectedProfile = getDeliveryCurveProfile(value);

  const previewPoints = useMemo(
    () =>
      buildCurvePreviewPoints({
        curve: value,
        totalQuantity: previewQty,
        minQuantity: effectiveMinWave,
      }),
    [value, previewQty, effectiveMinWave]
  );

  const canSplitAtCurrentQty = value === 'direct' || previewQty >= effectiveMinWave * 2;
  const maxBarQty = Math.max(...previewPoints.map((p) => p.quantity), 1);

  return (
    <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3.5 sm:p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="inline-flex h-6 w-6 items-center justify-center rounded-lg bg-violet-100 text-violet-700">
            <Activity className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
          <div>
            <div className="text-xs font-bold text-slate-900">
              Delivery Speed &amp; Growth Chart
            </div>
            <div className="text-[11px] text-slate-500">
              Choose how your {previewQty.toLocaleString()} order builds over time
            </div>
          </div>
        </div>
        <div className="text-[11px] font-bold text-violet-700 tabular-nums">
          {selectedProfile.label} · {selectedProfile.durationLabel}
        </div>
      </div>

      <div
        role="radiogroup"
        aria-label="Delivery speed and growth chart"
        className="grid grid-cols-2 sm:grid-cols-3 gap-2.5"
      >
        {DELIVERY_CURVE_PROFILES.map((profile) => {
          const active = value === profile.key;
          return (
            <button
              key={profile.key}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => onChange(profile.key)}
              className={`group text-left rounded-xl p-2.5 border transition-all cursor-pointer flex flex-col gap-1.5 ${
                active
                  ? 'bg-white border-violet-600 ring-2 ring-violet-500/20 shadow-sm'
                  : 'bg-white border-slate-200 hover:border-violet-300'
              }`}
            >
              <div className="flex items-start justify-between gap-1.5">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`text-xs font-extrabold truncate ${
                        active ? 'text-violet-900' : 'text-slate-900'
                      }`}
                    >
                      {profile.shortLabel}
                    </span>
                    {profile.badge && (
                      <span className="text-[9px] font-bold uppercase tracking-wide text-emerald-700 shrink-0">
                        Best
                      </span>
                    )}
                  </div>
                  <div className="text-[10px] font-semibold text-slate-500 tabular-nums">
                    {profile.durationLabel}
                  </div>
                </div>
                <span
                  className={`h-4 w-4 rounded-full border flex items-center justify-center shrink-0 mt-0.5 transition-colors ${
                    active
                      ? 'border-violet-600 bg-violet-600 text-white'
                      : 'border-slate-300 bg-white text-transparent group-hover:border-violet-400'
                  }`}
                >
                  <Check className="h-2.5 w-2.5" strokeWidth={3} />
                </span>
              </div>

              <div className="rounded-lg bg-slate-50/90 border border-slate-100 px-1.5 py-1">
                <MiniCurveSvg
                  weights={profile.weights}
                  active={active}
                  gradId={`curve-grad-${profile.key}`}
                />
              </div>

              <p className="text-[10px] leading-snug text-slate-600 line-clamp-2">
                {profile.tagline}
              </p>
            </button>
          );
        })}
      </div>

      {/* Live preview schedule for exact entered quantity */}
      <div className="rounded-xl bg-white border border-slate-200 p-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <span className="font-bold text-slate-800">
            Estimated chart for {previewQty.toLocaleString()} qty
          </span>
          <span className="font-semibold text-slate-500 tabular-nums">
            {previewPoints.length === 1
              ? '1 immediate delivery'
              : `${previewPoints.length} waves · ends ${formatOffsetLabel(
                  previewPoints[previewPoints.length - 1].offsetMinutes
                )}`}
          </span>
        </div>

        {!canSplitAtCurrentQty ? (
          <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] text-amber-900">
            <Info className="h-3.5 w-3.5 text-amber-600 shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              Minimum wave size on this service is{' '}
              <strong className="money-font">{effectiveMinWave.toLocaleString()}</strong>, so a{' '}
              <strong className="money-font">{previewQty.toLocaleString()}</strong> order delivers in
              one shot. Order{' '}
              <strong className="money-font">{(effectiveMinWave * 2).toLocaleString()}+</strong> for
              multi-wave pacing, or pick <strong>Direct</strong>.
            </span>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
            <div className="flex items-end gap-1 h-14 pt-2" aria-label="Per-wave delivery bars">
              {previewPoints.map((pt, idx) => {
                const pct = Math.max(14, Math.round((pt.quantity / maxBarQty) * 100));
                const showAxisLabel =
                  previewPoints.length <= 6 ||
                  idx === 0 ||
                  idx === previewPoints.length - 1 ||
                  idx === Math.floor(previewPoints.length / 2);
                return (
                  <div key={pt.batchIndex} className="flex-1 flex flex-col items-center gap-1 min-w-0">
                    <div
                      className="w-full rounded-t-md bg-gradient-to-t from-violet-600 to-indigo-500 transition-all duration-300"
                      style={{ height: `${pct}%` }}
                      title={`Wave ${pt.batchIndex}: ${pt.quantity.toLocaleString()} (${formatOffsetLabel(pt.offsetMinutes)})`}
                    />
                    <span className="text-[9px] font-mono text-slate-500 leading-none h-2.5 whitespace-nowrap">
                      {showAxisLabel ? formatOffsetLabel(pt.offsetMinutes) : ''}
                    </span>
                  </div>
                );
              })}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {previewPoints.slice(0, 16).map((pt) => (
                <span
                  key={pt.batchIndex}
                  className="px-2 py-1 rounded-md bg-slate-50 border border-slate-200 font-mono text-[10px] text-slate-700 tabular-nums"
                >
                  <strong className="text-slate-900">+{pt.quantity.toLocaleString()}</strong>{' '}
                  <span className="text-slate-400">({formatOffsetLabel(pt.offsetMinutes)})</span>
                </span>
              ))}
              {previewPoints.length > 16 && (
                <span className="px-2 py-1 rounded-md bg-violet-50 border border-violet-200 font-mono text-[10px] text-violet-700 tabular-nums">
                  +{previewPoints.length - 16} more waves
                </span>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
