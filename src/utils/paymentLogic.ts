export const MIN_DEPOSIT_INR = 200;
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

/**
 * Parses an INR amount into exact integer paise.
 * Rejects null, empty, non-finite, non-positive, malformed strings, and >2 decimal precision.
 */
export function inrToPaiseExact(val: unknown): number | null {
  if (val === undefined || val === null || val === '') return null;
  let numeric: number;
  if (typeof val === 'number') {
    if (!Number.isFinite(val) || val <= 0) return null;
    const str = val.toString();
    if (/[eE]/.test(str)) {
      const scaled = val * 100;
      if (!Number.isFinite(scaled) || Math.abs(scaled - Math.round(scaled)) > 1e-6) return null;
      const paise = Math.round(scaled);
      return Number.isSafeInteger(paise) && paise > 0 ? paise : null;
    }
    const decimals = str.split('.')[1];
    if (decimals && decimals.length > 2) return null;
    numeric = val;
  } else if (typeof val === 'string') {
    let cleaned = val
      .trim()
      .replace(/^inr\s*/i, '')
      .replace(/₹/g, '')
      .replace(/,/g, '')
      .trim();
    // Normalize PHP/MySQL trailing zeros beyond 2 decimal digits (e.g., "5.0000" -> "5.00", "5.0200" -> "5.02")
    cleaned = cleaned.replace(/^(\d+\.\d{2})0+$/, '$1');
    if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
    numeric = Number(cleaned);
    if (!Number.isFinite(numeric) || numeric <= 0) return null;
  } else {
    return null;
  }
  const paise = Math.round(numeric * 100);
  if (!Number.isSafeInteger(paise) || paise <= 0) return null;
  if (Math.abs(numeric * 100 - paise) > 1e-6) return null;
  return paise;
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
  payableAmountPaise: number;
  qrUrl: string | null;
  upiIntent: string | null;
  checkoutUrl: string | null;
  expiresAtIst: string | null;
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

function unwrapFamGatewayPayload(payload: unknown): {
  root: Record<string, unknown>;
  data: Record<string, unknown>;
} | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return null;
  }
  const root = payload as Record<string, unknown>;
  const candidate =
    root.data && typeof root.data === 'object' && !Array.isArray(root.data)
      ? (root.data as Record<string, unknown>)
      : root.order && typeof root.order === 'object' && !Array.isArray(root.order)
        ? (root.order as Record<string, unknown>)
        : root.result && typeof root.result === 'object' && !Array.isArray(root.result)
          ? (root.result as Record<string, unknown>)
          : root;
  return { root, data: candidate };
}

function normalizeIdToken(val: unknown, maxLen = 64): string | null {
  const placeholders = new Set(['null', 'n/a', 'na', 'none', 'undefined', '-', 'pending', '0']);
  if (typeof val === 'number') {
    if (!Number.isSafeInteger(val) || val <= 0) return null;
    const str = String(val);
    return str.length >= 2 && str.length <= maxLen ? str : null;
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (trimmed.length >= 2 && !placeholders.has(trimmed.toLowerCase())) {
      return trimmed.slice(0, maxLen);
    }
  }
  return null;
}

export function parseFamGatewayOrderResponse(
  payload: unknown,
  fallbackAmountInr: number
): ParsedFamGatewayOrder | null {
  const unwrapped = unwrapFamGatewayPayload(payload);
  if (!unwrapped) return null;
  const { data, root } = unwrapped;

  const orderId = normalizeIdToken(data.order_id ?? root.order_id, 128) ?? '';
  if (!orderId) return null;

  const rawPayableVal =
    data.payable_amount ?? data.amount ?? root.payable_amount ?? root.amount;
  const payableAmountPaise =
    rawPayableVal !== undefined && rawPayableVal !== null && rawPayableVal !== ''
      ? inrToPaiseExact(rawPayableVal)
      : inrToPaiseExact(fallbackAmountInr);
  if (payableAmountPaise === null) return null;

  const expiresAtIst =
    typeof data.expires_at_ist === 'string' && data.expires_at_ist.trim().length > 0
      ? data.expires_at_ist.trim().slice(0, 64)
      : null;

  return {
    orderId,
    payableAmountInr: payableAmountPaise / 100,
    payableAmountPaise,
    qrUrl: safeHttpsUrl(data.qr_url ?? root.qr_url),
    upiIntent: safeUpiUri(data.upi_intent ?? root.upi_intent),
    checkoutUrl: safeHttpsUrl(data.checkout_url ?? root.checkout_url),
    expiresAtIst,
  };
}

export interface FamGatewayStatusExpectation {
  expectedPayablePaise: number;
  expectedBaseAmountPaise?: number;
  expectedOrderId?: string;
  /**
   * Enabled only by authenticated server-to-server `verify-order.php` checks when
   * FamGateway confirms paid status + exact amount without returning a UTR/transaction_id.
   */
  allowOrderRefFallback?: boolean;
}

export interface FamGatewayStatusCheckResult {
  isPaid: boolean;
  isPending: boolean;
  isExpired: boolean;
  isFailed: boolean;
  utr: string | null;
  transactionId: string | null;
  paymentRef: string | null;
  paidAmountPaise: number | null;
  paidAmountInr: number | null;
  returnedOrderId: string | null;
  orderIdMismatch: boolean;
  currency: string | null;
  currencyMismatch: boolean;
  amountMissing: boolean;
  amountMismatch: boolean;
  missingTxnRef: boolean;
  rawStatus: string;
}

function pickNonEmptyString(values: unknown[], maxLen = 64): string | null {
  for (const val of values) {
    const normalized = normalizeIdToken(val, maxLen);
    if (normalized) return normalized;
  }
  return null;
}

/**
 * Strictly evaluates a FamGateway `verify-order.php` or webhook payload.
 * Never allows missing/null amounts, ±₹0.10 tolerance, wrong order_id, non-INR currency,
 * explicit is_pending/is_expired flags, or missing UTR/transaction_id to mark an order paid.
 */
export function evaluateFamGatewayStatusPayload(
  payload: unknown,
  expected: FamGatewayStatusExpectation
): FamGatewayStatusCheckResult {
  const emptyInvalid: FamGatewayStatusCheckResult = {
    isPaid: false,
    isPending: false,
    isExpired: false,
    isFailed: false,
    utr: null,
    transactionId: null,
    paymentRef: null,
    paidAmountPaise: null,
    paidAmountInr: null,
    returnedOrderId: null,
    orderIdMismatch: false,
    currency: null,
    currencyMismatch: false,
    amountMissing: true,
    amountMismatch: false,
    missingTxnRef: false,
    rawStatus: 'invalid',
  };
  const unwrapped = unwrapFamGatewayPayload(payload);
  if (!unwrapped) {
    return emptyInvalid;
  }

  const { root, data } = unwrapped;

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
  const statusRaw = nestedOrderStatus || topStatus || 'unknown';

  const returnedOrderId = pickNonEmptyString([data.order_id, root.order_id], 128);
  const expectedOrderId = expected.expectedOrderId?.trim();
  const orderIdMismatch = Boolean(
    expectedOrderId && returnedOrderId && returnedOrderId !== expectedOrderId
  );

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
  const isPendingFlag = data.is_pending === true || root.is_pending === true;
  const isExpiredFlag = data.is_expired === true || root.is_expired === true;

  const utr = pickNonEmptyString([
    data.utr,
    data.utr_number,
    data.utr_no,
    data.utr_id,
    data.customer_utr,
    data.bank_utr,
    data.bank_ref,
    data.bank_reference,
    data.bank_txn_id,
    data.upi_txn_id,
    data.upi_transaction_id,
    data.npci_ref,
    data.npci_ref_id,
    data.npci_rrn,
    data.rrn,
    data.upi_ref,
    data.reference_id,
    data.ref_id,
    root.utr,
    root.utr_number,
    root.utr_no,
    root.utr_id,
    root.customer_utr,
    root.bank_utr,
    root.bank_ref,
    root.bank_txn_id,
    root.upi_txn_id,
    root.upi_transaction_id,
    root.npci_ref,
    root.npci_ref_id,
    root.npci_rrn,
    root.rrn,
    root.upi_ref,
    root.reference_id,
  ]);
  const transactionId = pickNonEmptyString([
    data.transaction_id,
    data.txn_id,
    data.txn_ref,
    data.txn_reference,
    data.payment_id,
    data.payment_ref,
    data.gateway_txn_id,
    data.gateway_ref,
    root.transaction_id,
    root.txn_id,
    root.txn_ref,
    root.txn_reference,
    root.payment_id,
    root.payment_ref,
  ]);
  const paymentTime = pickNonEmptyString(
    [
      data.payment_time,
      data.paid_at,
      data.completed_at,
      root.payment_time,
      root.paid_at,
      root.completed_at,
    ],
    64
  );
  const paymentRef = utr || transactionId;

  const rawAmountVal =
    data.payable_amount ??
    data.paid_amount ??
    data.amount_paid ??
    data.amount ??
    data.total_amount ??
    data.order_amount ??
    root.payable_amount ??
    root.paid_amount ??
    root.amount;
  const paidAmountPaise = inrToPaiseExact(rawAmountVal);
  const amountMissing = paidAmountPaise === null;

  const expectedPaise = expected.expectedPayablePaise;
  const expectedValid = Number.isSafeInteger(expectedPaise) && expectedPaise > 0;
  const expectedBasePaise = expected.expectedBaseAmountPaise;
  const expectedBaseValid =
    typeof expectedBasePaise === 'number' &&
    Number.isSafeInteger(expectedBasePaise) &&
    expectedBasePaise > 0;
  const matchesExpectedAmount =
    paidAmountPaise !== null &&
    ((expectedValid && paidAmountPaise === expectedPaise) ||
      (expectedBaseValid && paidAmountPaise === expectedBasePaise));
  const amountMismatch = !amountMissing && !matchesExpectedAmount;

  const pendingTokens = new Set(['pending', 'unpaid', 'created', 'initiated', 'processing', 'awaiting', 'open']);
  const expiredTokens = new Set(['expired', 'timeout']);
  const failedTokens = new Set(['failed', 'cancelled', 'canceled', 'rejected']);
  const paidTokens = new Set([
    'paid',
    'completed',
    'complete',
    'settled',
    'captured',
    'verified',
    'credited',
    'received',
    'txn_success',
    'done',
    'approved',
    'confirmed',
    'successful',
  ]);

  const isPending =
    isPendingFlag || pendingTokens.has(nestedOrderStatus) || pendingTokens.has(topStatus);
  const isExpired =
    isExpiredFlag || expiredTokens.has(nestedOrderStatus) || expiredTokens.has(topStatus);
  const isFailed =
    failedTokens.has(nestedOrderStatus) || failedTokens.has(topStatus);

  const statusIndicatesPaid =
    !isExplicitlyUnpaid &&
    !isPending &&
    !isExpired &&
    !isFailed &&
    (isPaidFlag ||
      paidTokens.has(nestedOrderStatus) ||
      paidTokens.has(topStatus) ||
      nestedOrderStatus === 'success' ||
      (topStatus === 'success' && (Boolean(paymentRef) || Boolean(paymentTime))));

  const rawCurrency = pickNonEmptyString([data.currency, root.currency], 12);
  const currency = rawCurrency ? rawCurrency.toUpperCase() : null;
  const currencyMismatch = Boolean(currency && currency !== 'INR');

  const fallbackRefSource = expectedOrderId || returnedOrderId;
  const resolvedPaymentRef =
    paymentRef ||
    (expected.allowOrderRefFallback &&
    statusIndicatesPaid &&
    !currencyMismatch &&
    !orderIdMismatch &&
    !amountMissing &&
    !amountMismatch &&
    expectedValid &&
    fallbackRefSource
      ? `FG_ORD_${fallbackRefSource}`
      : null);

  const missingTxnRef = statusIndicatesPaid && !resolvedPaymentRef;

  const isPaid =
    statusIndicatesPaid &&
    !currencyMismatch &&
    !orderIdMismatch &&
    !amountMissing &&
    !amountMismatch &&
    !missingTxnRef &&
    expectedValid;

  return {
    isPaid,
    isPending: isPending && !isPaid,
    isExpired: isExpired && !statusIndicatesPaid,
    isFailed: isFailed && !statusIndicatesPaid,
    utr,
    transactionId,
    paymentRef: resolvedPaymentRef,
    paidAmountPaise,
    paidAmountInr: paidAmountPaise !== null ? paidAmountPaise / 100 : null,
    returnedOrderId,
    orderIdMismatch,
    currency,
    currencyMismatch,
    amountMissing,
    amountMismatch,
    missingTxnRef,
    rawStatus: statusRaw,
  };
}
