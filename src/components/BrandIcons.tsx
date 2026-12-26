import React, { useEffect, useId, useRef, useState } from 'react';
import type { CurrencyCode } from '../types/smm';
import { formatCurrencyParts } from '../utils/panelLogic';

function shouldSkipCounterAnimation(): boolean {
  if (typeof window === 'undefined') return true;
  if (window.innerWidth < 1024) return true;
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function useAnimatedValue(
  target: number,
  options: { durationMs?: number; startFromZero?: boolean; enabled?: boolean } = {}
): { value: number; pulsing: boolean } {
  const { durationMs = 420, startFromZero = false, enabled = true } = options;
  const safeTarget = Number.isFinite(target) ? target : 0;
  const skip = !enabled || shouldSkipCounterAnimation();
  const [display, setDisplay] = useState<number>(() =>
    !skip && startFromZero && safeTarget !== 0 ? 0 : safeTarget
  );
  const [pulsing, setPulsing] = useState(false);
  const fromRef = useRef<number>(
    !skip && startFromZero && safeTarget !== 0 ? 0 : safeTarget
  );
  const rafRef = useRef<number | null>(null);
  const pulseTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!enabled || shouldSkipCounterAnimation() || typeof window === 'undefined') {
      fromRef.current = safeTarget;
      setDisplay(safeTarget);
      return;
    }

    const startVal = fromRef.current;
    if (Math.abs(safeTarget - startVal) < 0.0001) {
      setDisplay(safeTarget);
      return;
    }

    setPulsing(true);
    if (pulseTimerRef.current) window.clearTimeout(pulseTimerRef.current);
    pulseTimerRef.current = window.setTimeout(() => setPulsing(false), 260);

    const startedAt = window.performance.now();
    const tick = (now: number) => {
      const elapsed = now - startedAt;
      const progress = Math.min(1, Math.max(0, elapsed / durationMs));
      const eased = 1 - Math.pow(1 - progress, 3);
      const nextVal = startVal + (safeTarget - startVal) * eased;
      fromRef.current = nextVal;
      setDisplay(nextVal);
      if (progress < 1) {
        rafRef.current = window.requestAnimationFrame(tick);
      } else {
        fromRef.current = safeTarget;
        setDisplay(safeTarget);
      }
    };

    if (rafRef.current) window.cancelAnimationFrame(rafRef.current);
    rafRef.current = window.requestAnimationFrame(tick);

    return () => {
      if (rafRef.current) window.cancelAnimationFrame(rafRef.current);
      if (pulseTimerRef.current) window.clearTimeout(pulseTimerRef.current);
    };
  }, [safeTarget, durationMs, enabled]);

  return { value: skip ? safeTarget : display, pulsing: skip ? false : pulsing };
}

interface InstagramLogoProps {
  className?: string;
  size?: number;
  title?: string;
}

export const InstagramLogo: React.FC<InstagramLogoProps> = ({
  className = '',
  size = 24,
  title = 'Instagram',
}) => {
  const uid = useId().replace(/:/g, '');
  const gradId = `ig-grad-${uid}`;
  const glowId = `ig-glow-${uid}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={`shrink-0 inline-block ${className}`}
      role={title ? 'img' : undefined}
      aria-label={title || undefined}
      aria-hidden={title ? undefined : true}
    >
      <defs>
        <radialGradient id={gradId} cx="30%" cy="107%" r="150%">
          <stop offset="0%" stopColor="#FDF497" />
          <stop offset="5%" stopColor="#FDF497" />
          <stop offset="45%" stopColor="#FD5949" />
          <stop offset="60%" stopColor="#D6249F" />
          <stop offset="90%" stopColor="#285AEB" />
        </radialGradient>
        <radialGradient id={glowId} cx="20%" cy="10%" r="85%">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.24" />
          <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width="48" height="48" rx="12" fill={`url(#${gradId})`} />
      <rect width="48" height="48" rx="12" fill={`url(#${glowId})`} />
      <rect
        x="11"
        y="11"
        width="26"
        height="26"
        rx="8"
        stroke="#FFFFFF"
        strokeWidth="3.2"
      />
      <circle
        cx="24"
        cy="24"
        r="6.2"
        stroke="#FFFFFF"
        strokeWidth="3.2"
      />
      <circle cx="32.2" cy="15.8" r="2.1" fill="#FFFFFF" />
    </svg>
  );
};

interface PlatformMarkProps {
  platform: string;
  size?: number;
  className?: string;
}

export const PlatformMark: React.FC<PlatformMarkProps> = ({ size = 22, className = '' }) => (
  <InstagramLogo size={size} className={className} title="Instagram" />
);

interface MoneyAmountProps {
  amountInr: number;
  currency: CurrencyCode;
  decimals?: number;
  className?: string;
  symbolClassName?: string;
  animateKey?: string | number;
  countUp?: boolean;
  startFromZero?: boolean;
  durationMs?: number;
}

export const MoneyAmount: React.FC<MoneyAmountProps> = ({
  amountInr,
  currency,
  decimals,
  className = '',
  symbolClassName = '',
  animateKey,
  countUp = true,
  startFromZero = false,
  durationMs = 620,
}) => {
  const { value: animatedAmount, pulsing } = useAnimatedValue(amountInr, {
    durationMs,
    startFromZero,
    enabled: countUp,
  });
  const { symbol, number } = formatCurrencyParts(animatedAmount, currency, decimals);
  return (
    <span
      className={`money-font inline-flex items-baseline whitespace-nowrap transition-transform duration-200 ${
        pulsing || animateKey !== undefined ? 'anim-money-glow' : ''
      } ${className}`}
    >
      <span className={`rupee-symbol ${symbolClassName}`} aria-hidden="true">
        {symbol}
      </span>
      <span>{number}</span>
    </span>
  );
};

export const AnimatedInteger: React.FC<{
  value: number;
  className?: string;
  startFromZero?: boolean;
  durationMs?: number;
}> = ({ value, className = '', startFromZero = true, durationMs = 680 }) => {
  const { value: animated } = useAnimatedValue(value, { durationMs, startFromZero, enabled: true });
  return <span className={`money-font tabular-nums ${className}`}>{Math.round(animated).toLocaleString()}</span>;
};
