import { checkSlidingWindowLimit } from './paymentLogic';

export type ActionRateLimitKey =
  | 'api_key_regenerate'
  | 'new_order'
  | 'mass_order'
  | 'order_refill'
  | 'order_cancel'
  | 'ticket_create'
  | 'ticket_reply'
  | 'child_panel'
  | 'auth_google'
  | 'auth_login'
  | 'auth_signup'
  | 'contact_submit'
  | 'manual_deposit'
  | 'direct_upi_utr'
  | 'qr_create'
  | 'qr_verify_manual'
  | 'razorpay_checkout';

export interface ActionRateLimitRule {
  maxRequests: number;
  windowMs: number;
  label: string;
}

export const ACTION_RATE_LIMITS: Record<ActionRateLimitKey, ActionRateLimitRule> = {
  api_key_regenerate: { maxRequests: 2, windowMs: 60_000, label: 'API key regeneration' },
  new_order: { maxRequests: 6, windowMs: 60_000, label: 'Order submission' },
  mass_order: { maxRequests: 3, windowMs: 60_000, label: 'Mass order submission' },
  order_refill: { maxRequests: 6, windowMs: 60_000, label: 'Refill request' },
  order_cancel: { maxRequests: 6, windowMs: 60_000, label: 'Order cancellation' },
  ticket_create: { maxRequests: 3, windowMs: 300_000, label: 'New support ticket' },
  ticket_reply: { maxRequests: 6, windowMs: 60_000, label: 'Ticket reply' },
  child_panel: { maxRequests: 2, windowMs: 300_000, label: 'Child panel deployment' },
  auth_google: { maxRequests: 6, windowMs: 60_000, label: 'Google sign-in' },
  auth_login: { maxRequests: 6, windowMs: 60_000, label: 'Sign-in' },
  auth_signup: { maxRequests: 6, windowMs: 60_000, label: 'Account registration' },
  contact_submit: { maxRequests: 3, windowMs: 300_000, label: 'Contact form' },
  manual_deposit: { maxRequests: 3, windowMs: 300_000, label: 'Manual deposit' },
  direct_upi_utr: { maxRequests: 3, windowMs: 300_000, label: 'UTR submission' },
  qr_create: { maxRequests: 6, windowMs: 60_000, label: 'QR code generation' },
  qr_verify_manual: { maxRequests: 6, windowMs: 60_000, label: 'Payment status check' },
  razorpay_checkout: { maxRequests: 6, windowMs: 60_000, label: 'Razorpay checkout' },
};

export const ACTION_RATE_LIMIT_STORAGE_KEY = 'pulsesmm_action_ratelimits_v1';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface ActionBucketState {
  hits: Map<string, number[]>;
  cooldownUntil: Map<string, number>;
}

export interface ActionCheckResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
  cooldownActiveSeconds: number;
}

function getDefaultStorage(): StorageLike | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function createEmptyActionState(): ActionBucketState {
  return {
    hits: new Map(),
    cooldownUntil: new Map(),
  };
}

export function loadActionBuckets(storage: StorageLike | null = getDefaultStorage(), nowMs = Date.now()): ActionBucketState {
  const state = createEmptyActionState();
  if (!storage) return state;
  try {
    const raw = storage.getItem(ACTION_RATE_LIMIT_STORAGE_KEY);
    if (!raw) return state;
    const parsed = JSON.parse(raw) as {
      hits?: Record<string, unknown>;
      cooldownUntil?: Record<string, unknown>;
    };
    if (parsed.hits && typeof parsed.hits === 'object') {
      for (const [key, list] of Object.entries(parsed.hits)) {
        const rule = ACTION_RATE_LIMITS[key as ActionRateLimitKey];
        if (!rule || !Array.isArray(list)) continue;
        const cutoff = nowMs - rule.windowMs;
        const valid = list.filter((ts): ts is number => typeof ts === 'number' && Number.isFinite(ts) && ts > cutoff);
        if (valid.length > 0) {
          state.hits.set(key, valid);
        }
      }
    }
    if (parsed.cooldownUntil && typeof parsed.cooldownUntil === 'object') {
      for (const [key, until] of Object.entries(parsed.cooldownUntil)) {
        if (key in ACTION_RATE_LIMITS && typeof until === 'number' && Number.isFinite(until) && until > nowMs) {
          state.cooldownUntil.set(key, until);
        }
      }
    }
  } catch {
    return createEmptyActionState();
  }
  return state;
}

export function saveActionBuckets(
  state: ActionBucketState,
  storage: StorageLike | null = getDefaultStorage(),
  nowMs = Date.now()
): void {
  if (!storage) return;
  try {
    const hitsObj: Record<string, number[]> = {};
    for (const [key, list] of state.hits.entries()) {
      const rule = ACTION_RATE_LIMITS[key as ActionRateLimitKey];
      if (!rule) continue;
      const cutoff = nowMs - rule.windowMs;
      const valid = list.filter((ts) => ts > cutoff);
      if (valid.length > 0) {
        hitsObj[key] = valid;
      }
    }
    const cooldownObj: Record<string, number> = {};
    for (const [key, until] of state.cooldownUntil.entries()) {
      if (until > nowMs) {
        cooldownObj[key] = until;
      }
    }
    storage.setItem(
      ACTION_RATE_LIMIT_STORAGE_KEY,
      JSON.stringify({ hits: hitsObj, cooldownUntil: cooldownObj })
    );
  } catch {
    // Ignore storage quota or restricted sessionStorage errors
  }
}

export function getActionRetryAfterSeconds(
  state: ActionBucketState,
  actionKey: ActionRateLimitKey,
  nowMs = Date.now()
): number {
  const rule = ACTION_RATE_LIMITS[actionKey];
  const forcedUntil = state.cooldownUntil.get(actionKey) ?? 0;
  const forcedRemaining = forcedUntil > nowMs ? Math.ceil((forcedUntil - nowMs) / 1000) : 0;

  const cutoff = nowMs - rule.windowMs;
  const active = (state.hits.get(actionKey) || []).filter((ts) => ts > cutoff);
  let windowRemaining = 0;
  if (active.length >= rule.maxRequests) {
    const oldest = active[0] ?? nowMs;
    windowRemaining = Math.max(1, Math.ceil((oldest + rule.windowMs - nowMs) / 1000));
  }

  return Math.max(forcedRemaining, windowRemaining);
}

export function checkAndRecordAction(
  state: ActionBucketState,
  actionKey: ActionRateLimitKey,
  nowMs = Date.now()
): ActionCheckResult {
  const rule = ACTION_RATE_LIMITS[actionKey];
  const forcedUntil = state.cooldownUntil.get(actionKey) ?? 0;
  if (forcedUntil > nowMs) {
    const retryAfterSeconds = Math.max(1, Math.ceil((forcedUntil - nowMs) / 1000));
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds,
      cooldownActiveSeconds: retryAfterSeconds,
    };
  }
  if (forcedUntil > 0) {
    state.cooldownUntil.delete(actionKey);
  }

  const res = checkSlidingWindowLimit(state.hits, actionKey, rule.maxRequests, rule.windowMs, nowMs, 64);
  if (!res.allowed) {
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: res.retryAfterSeconds,
      cooldownActiveSeconds: res.retryAfterSeconds,
    };
  }

  const activeAfter = getActionRetryAfterSeconds(state, actionKey, nowMs);
  return {
    allowed: true,
    remaining: res.remaining,
    retryAfterSeconds: 0,
    cooldownActiveSeconds: activeAfter,
  };
}

export function applyForcedCooldown(
  state: ActionBucketState,
  actionKey: ActionRateLimitKey,
  retryAfterSeconds: number,
  nowMs = Date.now()
): number {
  const safeSeconds = Math.max(1, Math.min(3600, Math.ceil(retryAfterSeconds)));
  const nextUntil = nowMs + safeSeconds * 1000;
  const currentUntil = state.cooldownUntil.get(actionKey) ?? 0;
  state.cooldownUntil.set(actionKey, Math.max(currentUntil, nextUntil));
  return Math.max(safeSeconds, getActionRetryAfterSeconds(state, actionKey, nowMs));
}

export function parseRetryAfterHeader(headerVal: string | null | undefined, fallbackSeconds = 15): number {
  const safeFallback = Math.max(1, Math.min(3600, Math.ceil(fallbackSeconds)));
  if (!headerVal) return safeFallback;
  const trimmed = headerVal.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.max(1, Math.min(3600, Math.ceil(parsed)));
    }
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const diffSec = Math.ceil((dateMs - Date.now()) / 1000);
    if (diffSec > 0) {
      return Math.min(3600, diffSec);
    }
  }
  return safeFallback;
}

export function formatCooldownLabel(label: string, remainingSeconds: number): string {
  return remainingSeconds > 0 ? `${label} (${remainingSeconds}s)` : label;
}
