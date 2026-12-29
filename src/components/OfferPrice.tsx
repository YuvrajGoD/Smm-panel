import React from 'react';
import type { CurrencyCode } from '../types/smm';
import {
  calculateCompareAtOriginalPrice,
  formatCurrency,
  LAUNCH_DISCOUNT_PERCENT,
} from '../utils/panelLogic';
import { MoneyAmount } from './BrandIcons';

interface OfferPriceProps {
  priceInr: number;
  currency: CurrencyCode;
  discountPercent?: number;
  decimals?: number;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  layout?: 'inline' | 'stacked';
  align?: 'left' | 'right';
  showPercentLabel?: boolean;
  suffix?: string;
  priceClassName?: string;
}

const NEW_SIZE_CLASS: Record<NonNullable<OfferPriceProps['size']>, string> = {
  xs: 'text-xs font-extrabold',
  sm: 'text-sm font-extrabold',
  md: 'text-base sm:text-lg font-extrabold',
  lg: 'text-xl sm:text-2xl font-extrabold',
};

const OLD_SIZE_CLASS: Record<NonNullable<OfferPriceProps['size']>, string> = {
  xs: 'text-[10px]',
  sm: 'text-[11px]',
  md: 'text-xs',
  lg: 'text-xs sm:text-sm',
};

export const OfferPrice: React.FC<OfferPriceProps> = ({
  priceInr,
  currency,
  discountPercent = LAUNCH_DISCOUNT_PERCENT,
  decimals,
  size = 'md',
  layout = 'inline',
  align = 'left',
  showPercentLabel = true,
  suffix,
  priceClassName = 'text-slate-900',
}) => {
  const originalInr = calculateCompareAtOriginalPrice(priceInr, discountPercent);
  const alignClass = align === 'right' ? 'items-end text-right justify-end' : 'items-start text-left justify-start';

  if (layout === 'stacked') {
    return (
      <div className={`flex flex-col ${alignClass} leading-tight`}>
        <div className={`flex items-baseline gap-1.5 flex-wrap ${align === 'right' ? 'justify-end' : ''}`}>
          {originalInr > priceInr && (
            <span
              className={`line-through decoration-slate-400/80 text-slate-400 font-semibold money-font tabular-nums whitespace-nowrap ${OLD_SIZE_CLASS[size]}`}
            >
              {formatCurrency(originalInr, currency, decimals)}
            </span>
          )}
          <MoneyAmount
            amountInr={priceInr}
            currency={currency}
            decimals={decimals}
            countUp={false}
            className={`${NEW_SIZE_CLASS[size]} ${priceClassName}`}
          />
          {suffix && (
            <span className="text-[11px] font-semibold text-slate-500 whitespace-nowrap">{suffix}</span>
          )}
        </div>
        {showPercentLabel && originalInr > priceInr && (
          <span className="text-[10px] font-bold tracking-wide text-emerald-700 whitespace-nowrap mt-0.5">
            {discountPercent}% OFF
          </span>
        )}
      </div>
    );
  }

  return (
    <div className={`flex items-baseline gap-1.5 flex-wrap ${alignClass}`}>
      {originalInr > priceInr && (
        <span
          className={`line-through decoration-slate-400/80 text-slate-400 font-semibold money-font tabular-nums whitespace-nowrap ${OLD_SIZE_CLASS[size]}`}
        >
          {formatCurrency(originalInr, currency, decimals)}
        </span>
      )}
      <MoneyAmount
        amountInr={priceInr}
        currency={currency}
        decimals={decimals}
        countUp={false}
        className={`${NEW_SIZE_CLASS[size]} ${priceClassName}`}
      />
      {suffix && (
        <span className="text-[11px] font-semibold text-slate-500 whitespace-nowrap">{suffix}</span>
      )}
      {showPercentLabel && originalInr > priceInr && (
        <span className="text-[10px] font-bold tracking-wide text-emerald-700 whitespace-nowrap">
          · {discountPercent}% OFF
        </span>
      )}
    </div>
  );
};
