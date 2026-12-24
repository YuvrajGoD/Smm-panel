export const MIN_DEPOSIT_INR = 1;
export const MAX_DEPOSIT_INR = 500000;

export const QUICK_DEPOSIT_AMOUNTS_INR = [500, 1000, 2000, 5000, 10000] as const;

export interface DepositBonusBreakdown {
  amountInr: number;
  bonusRate: number;
  bonusInr: number;
  totalCreditInr: number;
}

export function validateDepositAmountInr(amount: number): { valid: boolean; error?: string } {
  if (!Number.isFinite(amount)) {
    return { valid: false, error: 'Enter a valid numeric deposit amount.' };
  }
  const rounded = Math.round(amount * 100) / 100;
  if (rounded < MIN_DEPOSIT_INR) {
    return { valid: false, error: `Minimum deposit is ₹${MIN_DEPOSIT_INR}.` };
  }
  if (rounded > MAX_DEPOSIT_INR) {
    return { valid: false, error: `Maximum single deposit is ₹${MAX_DEPOSIT_INR.toLocaleString('en-IN')}.` };
  }
  return { valid: true };
}

export function calculateDepositBonusInr(amountInr: number): DepositBonusBreakdown {
  const cleanAmount = Number.isFinite(amountInr) && amountInr > 0 ? Math.round(amountInr * 100) / 100 : 0;
  const bonusRate = cleanAmount >= 10000 ? 5 : cleanAmount >= 2000 ? 3 : 0;
  const bonusInr = Math.round(cleanAmount * (bonusRate / 100) * 100) / 100;
  const totalCreditInr = Math.round((cleanAmount + bonusInr) * 100) / 100;
  return {
    amountInr: cleanAmount,
    bonusRate,
    bonusInr,
    totalCreditInr,
  };
}

export function inrToPaise(amountInr: number): number {
  return Math.round(amountInr * 100);
}

export const QR_SESSION_TTL_SECONDS = 300; // 5 minutes

export function formatCountdown(remainingSeconds: number): string {
  const safe = Math.max(0, Math.floor(remainingSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function buildUpiDeepLink(params: {
  upiId: string;
  payeeName: string;
  amountInr: number;
  note: string;
  refId: string;
}): string {
  const query = new URLSearchParams({
    pa: params.upiId.trim(),
    pn: params.payeeName.trim() || 'PulseSMM',
    am: params.amountInr.toFixed(2),
    cu: 'INR',
    tr: params.refId.trim(),
    tn: params.note.trim().slice(0, 50),
  });
  return `upi://pay?${query.toString()}`;
}

export function isValidUtr(utr: string): boolean {
  return /^[a-zA-Z0-9]{8,22}$/.test(utr.trim());
}

export interface ParsedFamGatewayOrder {
  orderId: string;
  payableAmountInr: number;
  qrUrl: string | null;
  upiIntent: string | null;
  checkoutUrl: string | null;
}

export function safeHttpsUrl(val: unknown): string | null {
  if (typeof val !== 'string') return null;
  try {
    const parsed = new URL(val.trim());
    return parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export function safeUpiUri(val: unknown): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  return trimmed.startsWith('upi://pay?') && !/[\r\n<>"]/.test(trimmed) ? trimmed : null;
}

export function safeQrImageUrl(val: unknown): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (/^data:image\/(?:png|jpeg|jpg|webp);/i.test(trimmed)) {
    return trimmed;
  }
  return safeHttpsUrl(trimmed);
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export function checkSlidingWindowLimit(
  buckets: Map<string, number[]>,
  key: string,
  maxRequests: number,
  windowMs: number,
  nowMs = Date.now(),
  maxBuckets = 10000
): RateLimitResult {
  const cutoff = nowMs - windowMs;
  if (buckets.size >= maxBuckets && !buckets.has(key)) {
    for (const [k, hits] of buckets.entries()) {
      const kept = hits.filter((t) => t > cutoff);
      if (kept.length === 0) buckets.delete(k);
      else buckets.set(k, kept);
      if (buckets.size < maxBuckets) break;
    }
    if (buckets.size >= maxBuckets) {
      return { allowed: false, remaining: 0, retryAfterSeconds: Math.ceil(windowMs / 1000) };
    }
  }
  const existing = buckets.get(key) || [];
  const active = existing.filter((ts) => ts > cutoff);
  if (active.length >= maxRequests) {
    const oldest = active[0] ?? nowMs;
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - nowMs) / 1000));
    buckets.set(key, active);
    return { allowed: false, remaining: 0, retryAfterSeconds };
  }
  active.push(nowMs);
  buckets.set(key, active);
  return {
    allowed: true,
    remaining: Math.max(0, maxRequests - active.length),
    retryAfterSeconds: 0,
  };
}

export function parseFamGatewayOrderResponse(
  payload: unknown,
  fallbackAmountInr: number
): ParsedFamGatewayOrder | null {
  if (!payload || typeof payload !== 'object') return null;
  const root = payload as Record<string, unknown>;
  const data =
    root.data && typeof root.data === 'object'
      ? (root.data as Record<string, unknown>)
      : root;

  const orderId = typeof data.order_id === 'string' ? data.order_id.trim() : '';
  if (!orderId || orderId.length > 128) return null;

  const rawPayable = Number(data.payable_amount ?? data.amount ?? fallbackAmountInr);
  const payableAmountInr =
    Number.isFinite(rawPayable) && rawPayable > 0
      ? Math.round(rawPayable * 100) / 100
      : fallbackAmountInr;

  return {
    orderId,
    payableAmountInr,
    qrUrl: safeHttpsUrl(data.qr_url),
    upiIntent: safeUpiUri(data.upi_intent),
    checkoutUrl: safeHttpsUrl(data.checkout_url),
  };
}

export interface FamGatewayStatusCheckResult {
  isPaid: boolean;
  isExpired: boolean;
  utr: string | null;
  paidAmountInr: number | null;
  currency: string | null;
  currencyMismatch: boolean;
  rawStatus: string;
}

function parseInrAmount(val: unknown): number | null {
  if (val === undefined || val === null || val === '') return null;
  if (typeof val === 'number') {
    return Number.isFinite(val) ? Math.round(val * 100) / 100 : null;
  }
  if (typeof val === 'string') {
    const cleaned = val.replace(/[₹,\s]/g, '').replace(/^inr/i, '');
    if (!cleaned) return null;
    const num = Number(cleaned);
    return Number.isFinite(num) ? Math.round(num * 100) / 100 : null;
  }
  return null;
}

function pickNonEmptyString(values: unknown[], maxLen = 64): string | null {
  for (const val of values) {
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (trimmed.length > 0 && trimmed.toLowerCase() !== 'null' && trimmed.toLowerCase() !== 'n/a') {
        return trimmed.slice(0, maxLen);
      }
    }
  }
  return null;
}

export function evaluateFamGatewayStatusPayload(
  payload: unknown,
  expectedAmountInr: number | number[]
): FamGatewayStatusCheckResult {
  if (!payload || typeof payload !== 'object') {
    return {
      isPaid: false,
      isExpired: false,
      utr: null,
      paidAmountInr: null,
      currency: null,
      currencyMismatch: false,
      rawStatus: 'invalid',
    };
  }
  const root = payload as Record<string, unknown>;
  const data =
    root.data && typeof root.data === 'object'
      ? (root.data as Record<string, unknown>)
      : root;

  const nestedOrderStatus = String(
    data.order_status ??
      data.payment_status ??
      data.txn_status ??
      data.transaction_status ??
      root.order_status ??
      root.payment_status ??
      root.txn_status ??
      ''
  )
    .trim()
    .toLowerCase();
  const topStatus = String(data.status ?? root.status ?? '')
    .trim()
    .toLowerCase();
  const statusRaw = nestedOrderStatus || topStatus;

  const isExplicitlyUnpaid =
    data.is_paid === false ||
    root.is_paid === false ||
    data.paid === false ||
    root.paid === false;
  const isPaidFlag =
    data.is_paid === true ||
    root.is_paid === true ||
    data.paid === true ||
    root.paid === true;

  const utr = pickNonEmptyString([
    data.utr,
    data.utr_number,
    data.bank_ref,
    data.rrn,
    root.utr,
    root.utr_number,
    data.transaction_id,
    data.txn_id,
    root.transaction_id,
  ]);
  const hasPaymentProof = Boolean(utr || pickNonEmptyString([data.payment_time, root.payment_time]));

  const paidAmountInr = parseInrAmount(
    data.payable_amount ?? data.paid_amount ?? data.amount ?? root.payable_amount ?? root.amount
  );

  const pendingTokens = new Set(['pending', 'unpaid', 'created', 'initiated', 'processing', 'awaiting', 'open']);
  const expiredTokens = new Set(['expired', 'failed', 'cancelled', 'canceled', 'timeout', 'rejected']);
  const paidTokens = new Set(['paid', 'completed', 'settled', 'captured', 'verified']);

  const isPendingStatus = pendingTokens.has(nestedOrderStatus) || pendingTokens.has(topStatus);
  const expired = expiredTokens.has(nestedOrderStatus) || expiredTokens.has(topStatus);

  const statusIndicatesPaid =
    !isExplicitlyUnpaid &&
    !isPendingStatus &&
    !expired &&
    (isPaidFlag ||
      paidTokens.has(nestedOrderStatus) ||
      paidTokens.has(topStatus) ||
      (nestedOrderStatus === 'success') ||
      (topStatus === 'success' && hasPaymentProof));

  const rawCurrency = pickNonEmptyString([data.currency, root.currency], 12);
  const currency = rawCurrency ? rawCurrency.toUpperCase() : null;
  const currencyMismatch = Boolean(currency && currency !== 'INR');

  const expectedList = (Array.isArray(expectedAmountInr) ? expectedAmountInr : [expectedAmountInr]).filter(
    (n) => Number.isFinite(n) && n > 0
  );
  const amountMatches =
    paidAmountInr === null ||
    expectedList.length === 0 ||
    expectedList.some((expected) => Math.abs(paidAmountInr - expected) <= 0.1);

  return {
    isPaid: statusIndicatesPaid && amountMatches && !currencyMismatch,
    isExpired: expired && !statusIndicatesPaid,
    utr,
    paidAmountInr,
    currency,
    currencyMismatch,
    rawStatus: statusRaw || 'unknown',
  };
}

