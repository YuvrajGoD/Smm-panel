import React, { useMemo, useState } from 'react';
import { Activity, CheckCircle2, Clock, Loader2 } from 'lucide-react';
import type { CustomerOrderGraphPoint, SmmOrder } from '../types/smm';
import {
  buildCustomerOrderGraphPoints,
  formatOffsetLabel,
  getDeliveryCurveProfile,
} from '../utils/batchPlanner';

interface OrderGrowthGraphProps {
  order: SmmOrder;
  points?: CustomerOrderGraphPoint[];
  loading?: boolean;
}

const STATUS_META: Record<
  CustomerOrderGraphPoint['status'],
  { label: string; dotClass: string; chipClass: string }
> = {
  completed: {
    label: 'Delivered',
    dotClass: 'bg-emerald-500',
    chipClass: 'border-emerald-200 bg-emerald-50/70 text-emerald-900',
  },
  delivering: {
    label: 'Sending now',
    dotClass: 'bg-violet-600 animate-pulse',
    chipClass: 'border-violet-300 bg-violet-50 text-violet-900',
  },
  scheduled: {
    label: 'Scheduled',
    dotClass: 'bg-slate-300',
    chipClass: 'border-slate-200 bg-slate-50 text-slate-600',
  },
  partial: {
    label: 'Partial',
    dotClass: 'bg-amber-500',
    chipClass: 'border-amber-200 bg-amber-50 text-amber-900',
  },
  failed: {
    label: 'Stopped',
    dotClass: 'bg-red-500',
    chipClass: 'border-red-200 bg-red-50 text-red-900',
  },
  cancelled: {
    label: 'Cancelled',
    dotClass: 'bg-red-400',
    chipClass: 'border-red-200 bg-red-50/70 text-red-800',
  },
};

export const OrderGrowthGraph: React.FC<OrderGrowthGraphProps> = ({
  order,
  points,
  loading = false,
}) => {
  const effectivePoints = useMemo(() => {
    if (points && points.length > 0) return points;
    return buildCustomerOrderGraphPoints({ order });
  }, [points, order]);

  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);

  const profile = getDeliveryCurveProfile(order.deliveryCurve ?? 'direct');
  const totalQty = Math.max(1, order.quantity);
  const completedWaves = effectivePoints.filter((p) => p.status === 'completed').length;
  const totalDelivered = effectivePoints.reduce((sum, p) => sum + p.completedQuantity, 0);
  const maxBarQty = Math.max(...effectivePoints.map((p) => p.targetQuantity), 1);

  const isCompleted = order.status === 'Completed';
  const isFailed = order.status === 'Failed' || order.status === 'Cancelled';
  const accentStroke = isCompleted ? '#059669' : isFailed ? '#dc2626' : '#6d28d9';
  const accentFill = isCompleted ? '#10b981' : isFailed ? '#ef4444' : '#7c3aed';

  const activePoint =
    selectedIdx !== null && effectivePoints[selectedIdx]
      ? effectivePoints[selectedIdx]
      : effectivePoints.find((p) => p.status === 'delivering') ??
        effectivePoints[effectivePoints.length - 1];

  // SVG chart dimensions
  const width = 460;
  const height = 172;
  const padLeft = 40;
  const padRight = 14;
  const padTop = 16;
  const padBottom = 26;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const yBase = padTop + plotH;

  const isSingleWave = effectivePoints.length === 1;
  const xForIndex = (idx: number) => {
    if (isSingleWave) return padLeft + plotW * 0.25;
    return padLeft + (idx / (effectivePoints.length - 1)) * plotW;
  };
  const yForValue = (val: number) =>
    yBase - Math.max(0, Math.min(1, val / totalQty)) * plotH;

  const targetPath = useMemo(() => {
    if (isSingleWave) {
      const p = effectivePoints[0];
      const xJump = xForIndex(0);
      const yTop = yForValue(p.cumulativeTarget);
      return `M ${padLeft} ${yBase} L ${xJump} ${yTop} L ${width - padRight} ${yTop}`;
    }
    const pts = effectivePoints.map((p, i) => ({
      x: xForIndex(i),
      y: yForValue(p.cumulativeTarget),
    }));
    let d = `M ${padLeft} ${yBase} L ${pts[0].x} ${pts[0].y}`;
    for (let i = 1; i < pts.length; i++) {
      const prev = pts[i - 1];
      const curr = pts[i];
      const cx = (prev.x + curr.x) / 2;
      d += ` C ${cx} ${prev.y}, ${cx} ${curr.y}, ${curr.x} ${curr.y}`;
    }
    return d;
  }, [effectivePoints, isSingleWave, totalQty]);

  const actualPath = useMemo(() => {
    if (isSingleWave) {
      const p = effectivePoints[0];
      const xJump = xForIndex(0);
      const yVal = yForValue(p.cumulativeCompleted);
      if (p.cumulativeCompleted <= 0) {
        return { line: `M ${padLeft} ${yBase} L ${width - padRight} ${yBase}`, area: '' };
      }
      const line = `M ${padLeft} ${yBase} L ${xJump} ${yVal} L ${width - padRight} ${yVal}`;
      const area = `${line} L ${width - padRight} ${yBase} Z`;
      return { line, area };
    }
    const pts = effectivePoints.map((p, i) => ({
      x: xForIndex(i),
      y: yForValue(p.cumulativeCompleted),
    }));
    let line = `M ${padLeft} ${yBase} L ${pts[0].x} ${pts[0].y}`;
    for (let i = 1; i < pts.length; i++) {
      const prev = pts[i - 1];
      const curr = pts[i];
      const cx = (prev.x + curr.x) / 2;
      line += ` C ${cx} ${prev.y}, ${cx} ${curr.y}, ${curr.x} ${curr.y}`;
    }
    const last = pts[pts.length - 1];
    const area = `${line} L ${last.x} ${yBase} Z`;
    return { line, area };
  }, [effectivePoints, isSingleWave, totalQty]);

  const barWidth = isSingleWave
    ? 28
    : Math.max(8, Math.min(26, Math.floor((plotW / effectivePoints.length) * 0.56)));

  const statusHeadline = isCompleted
    ? 'Completed — matches your chosen graph'
    : order.status === 'In Progress' || order.status === 'Processing'
      ? `Delivering wave ${Math.min(completedWaves + 1, effectivePoints.length)} of ${effectivePoints.length}`
      : isFailed
        ? `Order ${order.status.toLowerCase()}`
        : 'Scheduled delivery curve';

  const gradId = `order-graph-grad-${order.id}`;

  return (
    <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3.5 sm:p-4 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-center gap-2">
          <span
            className={`inline-flex h-7 w-7 items-center justify-center rounded-lg ${
              isCompleted
                ? 'bg-emerald-100 text-emerald-700'
                : 'bg-violet-100 text-violet-700'
            }`}
          >
            {isCompleted ? (
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Activity className="h-4 w-4" aria-hidden="true" />
            )}
          </span>
          <div>
            <div className="text-xs font-extrabold text-slate-900">
              Order Growth Graph · {profile.label}
            </div>
            <div className="text-[11px] text-slate-500">{statusHeadline}</div>
          </div>
        </div>
        <div className="text-right tabular-nums">
          <div className="text-xs font-extrabold text-slate-900">
            {totalDelivered.toLocaleString()} / {totalQty.toLocaleString()}
          </div>
          <div className="text-[10px] font-semibold text-slate-500">
            {completedWaves}/{effectivePoints.length} wave{effectivePoints.length === 1 ? '' : 's'} delivered
          </div>
        </div>
      </div>

      {loading ? (
        <div className="h-40 rounded-xl bg-white border border-slate-200 flex items-center justify-center gap-2 text-xs text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin text-violet-600" />
          <span>Loading delivery graph…</span>
        </div>
      ) : (
        <div className="rounded-xl bg-white border border-slate-200 p-2.5 sm:p-3 space-y-2.5">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="w-full h-auto overflow-visible"
            role="img"
            aria-label={`Growth graph for order #${order.id} showing ${profile.label} delivery curve`}
          >
            <defs>
              <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={accentFill} stopOpacity="0.24" />
                <stop offset="100%" stopColor={accentFill} stopOpacity="0.02" />
              </linearGradient>
            </defs>

            {/* Horizontal grid lines */}
            {[0, 0.5, 1].map((ratio) => {
              const y = yBase - ratio * plotH;
              const val = Math.round(totalQty * ratio);
              return (
                <g key={ratio}>
                  <line
                    x1={padLeft}
                    y1={y}
                    x2={width - padRight}
                    y2={y}
                    stroke={ratio === 0 ? '#cbd5e1' : '#e2e8f0'}
                    strokeDasharray={ratio === 0 ? undefined : '3 3'}
                    strokeWidth="1"
                  />
                  <text
                    x={padLeft - 6}
                    y={y + 3}
                    textAnchor="end"
                    fontSize="9.5"
                    fontFamily="ui-monospace, monospace"
                    fill="#64748b"
                  >
                    {val >= 1000 ? `${(val / 1000).toFixed(val % 1000 === 0 ? 0 : 1)}k` : val}
                  </text>
                </g>
              );
            })}

            {/* Per-wave bars */}
            {effectivePoints.map((pt, idx) => {
              const cx = xForIndex(idx);
              const barH = Math.max(6, (pt.targetQuantity / maxBarQty) * (plotH * 0.42));
              const isSelected = selectedIdx === idx;
              const isDelivered = pt.status === 'completed';
              const isSending = pt.status === 'delivering';
              const fill = isDelivered
                ? isCompleted
                  ? '#10b981'
                  : '#7c3aed'
                : isSending
                  ? '#8b5cf6'
                  : '#cbd5e1';
              const showAxisLabel =
                effectivePoints.length <= 6 ||
                idx === 0 ||
                idx === effectivePoints.length - 1 ||
                idx === Math.floor(effectivePoints.length / 2);

              return (
                <g
                  key={pt.waveIndex}
                  className="cursor-pointer"
                  onMouseEnter={() => setSelectedIdx(idx)}
                  onClick={() => setSelectedIdx(idx)}
                >
                  <rect
                    x={cx - barWidth / 2}
                    y={yBase - barH}
                    width={barWidth}
                    height={barH}
                    rx={3}
                    fill={fill}
                    opacity={isSelected ? 0.55 : isDelivered || isSending ? 0.25 : 0.35}
                  />
                  {showAxisLabel && (
                    <text
                      x={cx}
                      y={height - 7}
                      textAnchor="middle"
                      fontSize="9"
                      fontFamily="ui-monospace, monospace"
                      fill="#64748b"
                    >
                      {formatOffsetLabel(pt.offsetMinutes)}
                    </text>
                  )}
                </g>
              );
            })}

            {/* Target chosen curve (dashed) */}
            <path
              d={targetPath}
              fill="none"
              stroke="#6366f1"
              strokeWidth="1.8"
              strokeDasharray="4 4"
              strokeLinecap="round"
              opacity="0.7"
            />

            {/* Actual cumulative delivery area & line */}
            {actualPath.area && <path d={actualPath.area} fill={`url(#${gradId})`} />}
            <path
              d={actualPath.line}
              fill="none"
              stroke={accentStroke}
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />

            {/* Interactive wave nodes */}
            {effectivePoints.map((pt, idx) => {
              const cx = xForIndex(idx);
              const cy = yForValue(pt.cumulativeCompleted);
              const isSelected = selectedIdx === idx;
              return (
                <circle
                  key={`dot-${pt.waveIndex}`}
                  cx={cx}
                  cy={cy}
                  r={isSelected ? 5 : 3.2}
                  fill={pt.status === 'scheduled' ? '#ffffff' : accentStroke}
                  stroke={accentStroke}
                  strokeWidth={isSelected ? 2.2 : 1.5}
                  className="cursor-pointer"
                  onMouseEnter={() => setSelectedIdx(idx)}
                  onClick={() => setSelectedIdx(idx)}
                >
                  <title>
                    Wave {pt.waveIndex}: +{pt.targetQuantity.toLocaleString()} ({formatOffsetLabel(pt.offsetMinutes)}) — {STATUS_META[pt.status].label}
                  </title>
                </circle>
              );
            })}
          </svg>

          {/* Legend & selected wave readout */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-100 text-[10px]">
            <div className="flex items-center gap-3 text-slate-600 font-semibold">
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block w-3.5 h-0.5 rounded-full" style={{ backgroundColor: accentStroke }} />
                Actual
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block w-3.5 h-0 border-t-2 border-dashed border-indigo-500" />
                Chosen Curve
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block w-2 h-2.5 rounded-sm bg-violet-400/50" />
                Wave Size
              </span>
            </div>

            {activePoint && (
              <div className="font-mono text-slate-700 tabular-nums">
                Wave {activePoint.waveIndex}/{activePoint.totalWaves}:{' '}
                <strong className="text-slate-900">
                  +{activePoint.targetQuantity.toLocaleString()}
                </strong>{' '}
                ({formatOffsetLabel(activePoint.offsetMinutes)}) ·{' '}
                <span className="font-sans font-bold text-slate-800">
                  {STATUS_META[activePoint.status].label}
                </span>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Wave chips */}
      {!loading && effectivePoints.length > 1 && (
        <div className="flex flex-wrap gap-1.5">
          {effectivePoints.slice(0, 18).map((pt, idx) => {
            const meta = STATUS_META[pt.status];
            const isSelected = selectedIdx === idx;
            return (
              <button
                key={pt.waveIndex}
                type="button"
                onClick={() => setSelectedIdx(idx)}
                className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-md border font-mono text-[10px] tabular-nums cursor-pointer transition-all ${
                  meta.chipClass
                } ${isSelected ? 'ring-2 ring-violet-500/30 border-violet-500' : ''}`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${meta.dotClass}`} />
                <span className="font-bold">+{pt.targetQuantity.toLocaleString()}</span>
                <span className="opacity-70">({formatOffsetLabel(pt.offsetMinutes)})</span>
                {pt.status === 'scheduled' && <Clock className="h-2.5 w-2.5 opacity-60" />}
              </button>
            );
          })}
          {effectivePoints.length > 18 && (
            <span className="px-2 py-1 rounded-md bg-violet-50 border border-violet-200 font-mono text-[10px] text-violet-700 tabular-nums">
              +{effectivePoints.length - 18} more waves
            </span>
          )}
        </div>
      )}
    </div>
  );
};
