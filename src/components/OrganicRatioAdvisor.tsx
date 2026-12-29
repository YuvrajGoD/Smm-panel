import React, { useMemo } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Eye,
  Heart,
  Layers,
  MessageCircle,
  Repeat2,
  ShieldCheck,
  Sparkles,
  ThumbsUp,
} from 'lucide-react';
import type { CurrencyCode, PublicSmmService } from '../types/smm';
import { buildOrganicMixPlan, type EngagementRole } from '../utils/organicAdvisor';
import { formatCurrency } from '../utils/panelLogic';

interface OrganicRatioAdvisorProps {
  selectedService: PublicSmmService;
  quantity: number;
  catalogServices: PublicSmmService[];
  currency: CurrencyCode;
  onSelectCompanion?: (serviceId: number, recommendedQty: number) => void;
  onLoadMassBundle?: (
    bundle: Array<{ serviceId: number; shortLabel: string; quantity: number; chargeInr: number }>
  ) => void;
  compact?: boolean;
}

const ROLE_ICON: Record<EngagementRole, React.ComponentType<{ className?: string }>> = {
  views: Eye,
  likes: Heart,
  reposts: Repeat2,
  custom_comments: MessageCircle,
  random_comments: MessageCircle,
  comment_likes: ThumbsUp,
};

const ROLE_ACCENT: Record<EngagementRole, string> = {
  views: 'text-violet-700 bg-violet-100',
  likes: 'text-rose-700 bg-rose-100',
  reposts: 'text-emerald-700 bg-emerald-100',
  custom_comments: 'text-indigo-700 bg-indigo-100',
  random_comments: 'text-sky-700 bg-sky-100',
  comment_likes: 'text-amber-700 bg-amber-100',
};

export const OrganicRatioAdvisor: React.FC<OrganicRatioAdvisorProps> = ({
  selectedService,
  quantity,
  catalogServices,
  currency,
  onSelectCompanion,
  onLoadMassBundle,
  compact = false,
}) => {
  const plan = useMemo(
    () =>
      buildOrganicMixPlan({
        selectedService,
        quantity,
        catalogServices,
      }),
    [selectedService, quantity, catalogServices]
  );

  if (plan.companions.length === 0) return null;

  return (
    <section
      aria-label="Organic engagement ratio guide"
      data-testid="organic-ratio-advisor"
      className="rounded-2xl border border-violet-200/90 bg-gradient-to-br from-violet-50/70 via-white to-indigo-50/40 p-3.5 sm:p-4 space-y-3"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div className="flex items-start gap-2.5 min-w-0">
          <span className="h-7 w-7 rounded-xl bg-violet-600 text-white inline-flex items-center justify-center shrink-0 mt-0.5">
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h3 className="text-xs sm:text-sm font-extrabold text-slate-900 leading-snug">
              {plan.headline}
            </h3>
            <p className="text-[11px] text-slate-600 leading-snug mt-0.5">{plan.summaryTip}</p>
          </div>
        </div>
        <div className="self-start sm:self-auto shrink-0 rounded-xl bg-white border border-violet-200 px-3 py-1.5 text-left sm:text-right">
          <div className="text-[10px] font-bold text-slate-500">
            Full Real Mix Est.
          </div>
          <div className="mt-0.5 text-xs sm:text-sm font-extrabold text-violet-700 money-font tabular-nums">
            <span className="line-through text-slate-400 text-[10px] font-semibold mr-1.5">
              {formatCurrency(plan.totalComboCostInr * 2, currency)}
            </span>
            {formatCurrency(plan.totalComboCostInr, currency)}
          </div>
        </div>
      </div>

      {plan.warningTip && (
        <div
          role="note"
          className="rounded-xl border border-amber-200 bg-amber-50/90 px-3 py-2 flex items-start gap-2 text-[11px] text-amber-900"
        >
          <AlertTriangle className="h-3.5 w-3.5 text-amber-600 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{plan.warningTip}</span>
        </div>
      )}

      <div
        className={`grid gap-2.5 ${
          compact
            ? 'grid-cols-1'
            : plan.companions.length === 3
              ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3'
              : 'grid-cols-1 sm:grid-cols-2'
        }`}
      >
        {plan.companions.map((item) => {
          const Icon = ROLE_ICON[item.role];
          const accent = ROLE_ACCENT[item.role];
          return (
            <div
              key={`${item.role}-${item.serviceId}`}
              className="rounded-xl border border-slate-200/90 bg-white p-3 flex flex-col justify-between gap-2.5 shadow-2xs"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2 min-w-0">
                  <span className={`h-7 w-7 rounded-lg inline-flex items-center justify-center shrink-0 ${accent}`}>
                    <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-xs font-extrabold text-slate-900 truncate">
                      {item.shortLabel}
                    </div>
                    <div className="text-[10px] font-semibold text-violet-700">{item.ratioLabel}</div>
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className="text-xs sm:text-sm font-extrabold text-slate-900 money-font tabular-nums">
                    {item.recommendedQty.toLocaleString()}
                  </div>
                  <div className="text-[10px] font-bold text-slate-500 money-font tabular-nums">
                    ~{formatCurrency(item.estimatedChargeInr, currency)}
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 text-[11px] text-slate-600 pt-1 border-t border-slate-100">
                <span className="leading-snug">
                  Sweet spot:{' '}
                  <strong className="text-slate-900 tabular-nums">
                    {item.minRangeQty === item.maxRangeQty
                      ? `${item.minRangeQty.toLocaleString()}+`
                      : `${item.minRangeQty.toLocaleString()}–${item.maxRangeQty.toLocaleString()}`}
                  </strong>
                </span>
                {onSelectCompanion && item.canSwitchInline && (
                  <button
                    type="button"
                    onClick={() => onSelectCompanion(item.serviceId, item.recommendedQty)}
                    className="anim-press min-h-[32px] px-2.5 py-1 rounded-lg bg-violet-50 border border-violet-200 text-[11px] font-bold text-violet-700 hover:bg-violet-600 hover:text-white hover:border-violet-600 inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <span>Fill {item.recommendedQty.toLocaleString()}</span>
                    <ArrowRight className="h-3 w-3" aria-hidden="true" />
                  </button>
                )}
              </div>
              {!compact && (
                <p className="text-[10px] leading-relaxed text-slate-500 -mt-1">{item.reason}</p>
              )}
            </div>
          );
        })}
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pt-1 text-[11px]">
        <div className="flex items-start gap-1.5 text-slate-600 leading-snug">
          <ShieldCheck className="h-3.5 w-3.5 text-emerald-600 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{plan.pacingTip}</span>
        </div>
        {onLoadMassBundle && plan.massOrderBundleLines.length >= 2 && (
          <button
            type="button"
            onClick={() => onLoadMassBundle(plan.massOrderBundleLines)}
            className="anim-press min-h-[38px] px-3.5 py-2 rounded-xl bg-slate-900 text-white text-xs font-bold hover:bg-violet-700 inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Layers className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Load Full Combo in Mass Order</span>
          </button>
        )}
      </div>
    </section>
  );
};
