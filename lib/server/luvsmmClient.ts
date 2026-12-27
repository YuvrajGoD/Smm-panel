import type { OrderStatus } from '../../src/types/smm.ts';
import { getExchangeRateToInr, isProviderAuthError, isSafeExternalHttpsUrl } from './security.ts';

export const DEFAULT_LUVSMM_API_URL = 'https://luvsmm.com/api/v2';

export interface LuvSmmRemoteService {
  service: number;
  name: string;
  type: string;
  category: string;
  rate: number;
  min: number;
  max: number;
  refill: boolean;
  cancel: boolean;
}

export interface LuvSmmStatusItem {
  providerOrderId: string;
  status: OrderStatus;
  rawStatus: string;
  rawCharge: number | null;
  exchangeRateToInr: number;
  chargePaise: number | null;
  startCount: number;
  remains: number | null;
  currency: string;
}

export function normalizeLuvSmmStatus(rawStatus: string | undefined | null): OrderStatus {
  const s = (rawStatus || '').trim().toLowerCase();
  if (!s || s === 'pending' || s === 'awaiting' || s === 'queued') return 'Pending';
  if (s === 'in progress' || s === 'in_progress' || s === 'running' || s === 'active') return 'In Progress';
  if (s === 'processing') return 'Processing';
  if (s === 'completed' || s === 'complete' || s === 'success' || s === 'finished' || s === 'done' || s === 'delivered') {
    return 'Completed';
  }
  if (s === 'partial') return 'Partial';
  if (s === 'fail' || s === 'failed' || s === 'rejected' || s === 'error') return 'Failed';
  if (s === 'canceled' || s === 'cancelled' || s === 'refunded') {
    return 'Cancelled';
  }
  return 'In Progress';
}

export function computeWholesaleCostPaise(providerRatePer1kInr: number, quantity: number): number {
  if (!Number.isFinite(providerRatePer1kInr) || providerRatePer1kInr <= 0 || !Number.isFinite(quantity) || quantity <= 0) {
    return 0;
  }
  return Math.max(0, Math.round((providerRatePer1kInr / 1000) * quantity * 100));
}

export function convertProviderChargeToPaise(
  chargeRaw: unknown,
  currencyRaw?: unknown,
  exchangeRateOverride?: number
): number | null {
  const num = typeof chargeRaw === 'number' ? chargeRaw : Number(String(chargeRaw ?? '').trim());
  if (!Number.isFinite(num) || num < 0) return null;
  const cur = String(currencyRaw || 'INR').trim().toUpperCase();
  const rate =
    cur === 'INR'
      ? 1
      : typeof exchangeRateOverride === 'number' && Number.isFinite(exchangeRateOverride) && exchangeRateOverride > 0
        ? exchangeRateOverride
        : getExchangeRateToInr(cur);
  const inr = num * rate;
  return Math.max(0, Math.round(inr * 100));
}

function validateLuvSmmEndpoint(rawUrl?: string): string {
  const candidate = (rawUrl || DEFAULT_LUVSMM_API_URL).trim();
  const safe = isSafeExternalHttpsUrl(candidate);
  if (!safe) {
    throw new Error('Unsafe LuvSMM API URL configured.');
  }
  return safe;
}

function formatLuvSmmError(raw: string): string {
  const clean = raw.trim().slice(0, 240);
  if (isProviderAuthError(clean)) {
    return 'Invalid API key from LuvSMM. Check LUVSMM_API_KEY in server secrets/env vars (no quotes or extra spaces) and restart.';
  }
  return clean;
}

async function postLuvSmmAction(params: {
  apiKey: string;
  apiUrl?: string;
  fields: Record<string, string | number | undefined>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<{ ok: true; data: unknown } | { ok: false; error: string; httpStatus: number; retryable: boolean }> {
  const apiKey = params.apiKey.trim().replace(/^(["'])([\s\S]*)\1$/, '$2').trim();
  if (!apiKey) {
    return { ok: false, error: 'LuvSMM API key is not configured.', httpStatus: 503, retryable: false };
  }

  let endpoint: string;
  try {
    endpoint = validateLuvSmmEndpoint(params.apiUrl);
  } catch {
    return { ok: false, error: 'Invalid LuvSMM API endpoint configuration.', httpStatus: 500, retryable: false };
  }

  const bodyParams = new URLSearchParams();
  bodyParams.set('key', apiKey);
  for (const [k, v] of Object.entries(params.fields)) {
    if (v !== undefined && v !== null) {
      bodyParams.set(k, String(v));
    }
  }

  const fetchFn = params.fetchImpl ?? fetch;
  try {
    const resp = await fetchFn(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: bodyParams.toString(),
      signal: AbortSignal.timeout(params.timeoutMs ?? 12_000),
    });

    const text = await resp.text();
    let parsed: unknown = null;
    try {
      parsed = text ? (JSON.parse(text) as unknown) : null;
    } catch {
      parsed = null;
    }

    if (!resp.ok) {
      const msg =
        parsed && typeof parsed === 'object' && 'error' in parsed && typeof (parsed as { error?: unknown }).error === 'string'
          ? String((parsed as { error: string }).error).slice(0, 240)
          : `Provider returned HTTP ${resp.status}`;
      const retryable = resp.status >= 500 || resp.status === 429 || resp.status === 408;
      return { ok: false, error: formatLuvSmmError(msg), httpStatus: resp.status, retryable };
    }

    if (
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      'error' in parsed &&
      typeof (parsed as { error?: unknown }).error === 'string' &&
      (parsed as { error: string }).error.trim()
    ) {
      return {
        ok: false,
        error: formatLuvSmmError(String((parsed as { error: string }).error)),
        httpStatus: 400,
        retryable: false,
      };
    }

    if (parsed === null) {
      return { ok: false, error: 'Invalid JSON response from LuvSMM.', httpStatus: 502, retryable: true };
    }

    return { ok: true, data: parsed };
  } catch {
    return { ok: false, error: 'Unable to reach LuvSMM API.', httpStatus: 502, retryable: true };
  }
}

export async function fetchLuvSmmBalance(params: {
  apiKey: string;
  apiUrl?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: true; balance: number; currency: string } | { ok: false; error: string; httpStatus: number }> {
  const res = await postLuvSmmAction({
    apiKey: params.apiKey,
    apiUrl: params.apiUrl,
    fields: { action: 'balance' },
    fetchImpl: params.fetchImpl,
  });
  if (!res.ok) return { ok: false, error: res.error, httpStatus: res.httpStatus };
  if (!res.data || typeof res.data !== 'object' || Array.isArray(res.data)) {
    return { ok: false, error: 'Unexpected balance response format from LuvSMM.', httpStatus: 502 };
  }
  const obj = res.data as Record<string, unknown>;
  const balance = Number(obj.balance);
  if (!Number.isFinite(balance)) {
    return { ok: false, error: 'LuvSMM balance response missing numeric balance.', httpStatus: 502 };
  }
  const currency = typeof obj.currency === 'string' && obj.currency.trim() ? obj.currency.trim().toUpperCase() : 'INR';
  return { ok: true, balance, currency };
}

export async function fetchLuvSmmServices(params: {
  apiKey: string;
  apiUrl?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: true; services: LuvSmmRemoteService[] } | { ok: false; error: string; httpStatus: number }> {
  const res = await postLuvSmmAction({
    apiKey: params.apiKey,
    apiUrl: params.apiUrl,
    fields: { action: 'services' },
    fetchImpl: params.fetchImpl,
    timeoutMs: 15_000,
  });
  if (!res.ok) return { ok: false, error: res.error, httpStatus: res.httpStatus };
  if (!Array.isArray(res.data)) {
    return { ok: false, error: 'Unexpected services list format from LuvSMM.', httpStatus: 502 };
  }
  const services: LuvSmmRemoteService[] = [];
  for (const row of res.data) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    const r = row as Record<string, unknown>;
    const service = Number(r.service);
    const rate = Number(r.rate);
    const min = Number(r.min);
    const max = Number(r.max);
    if (!Number.isInteger(service) || service <= 0 || !Number.isFinite(rate) || rate < 0) continue;
    services.push({
      service,
      name: String(r.name || `Service #${service}`).slice(0, 200),
      type: String(r.type || 'Default').slice(0, 64),
      category: String(r.category || 'Uncategorized').slice(0, 160),
      rate,
      min: Number.isFinite(min) && min > 0 ? Math.floor(min) : 10,
      max: Number.isFinite(max) && max >= (min || 10) ? Math.floor(max) : 1000000,
      refill: Boolean(r.refill),
      cancel: Boolean(r.cancel),
    });
  }
  return { ok: true, services };
}

export async function submitLuvSmmOrder(params: {
  apiKey: string;
  apiUrl?: string;
  providerServiceId: number;
  link: string;
  quantity: number;
  runs?: number;
  intervalMinutes?: number;
  fetchImpl?: typeof fetch;
}): Promise<
  | { ok: true; providerOrderId: string }
  | { ok: false; error: string; retryable: boolean; httpStatus: number }
> {
  const fields: Record<string, string | number | undefined> = {
    action: 'add',
    service: params.providerServiceId,
    link: params.link,
    quantity: params.quantity,
  };
  if (params.runs && params.runs >= 2) {
    fields.runs = params.runs;
    fields.interval = params.intervalMinutes || 60;
  }

  const res = await postLuvSmmAction({
    apiKey: params.apiKey,
    apiUrl: params.apiUrl,
    fields,
    fetchImpl: params.fetchImpl,
  });
  if (!res.ok) return res;

  if (!res.data || typeof res.data !== 'object' || Array.isArray(res.data)) {
    return {
      ok: false,
      error: 'Unexpected order response from LuvSMM.',
      retryable: true,
      httpStatus: 502,
    };
  }

  const rawId = (res.data as Record<string, unknown>).order;
  const providerOrderId =
    typeof rawId === 'number' || typeof rawId === 'string' ? String(rawId).trim() : '';
  if (!providerOrderId || !/^[a-zA-Z0-9_-]{1,64}$/.test(providerOrderId)) {
    return {
      ok: false,
      error: 'LuvSMM response missing valid order ID.',
      retryable: false,
      httpStatus: 400,
    };
  }

  return { ok: true, providerOrderId };
}

export async function fetchLuvSmmOrderStatus(params: {
  apiKey: string;
  apiUrl?: string;
  providerOrderIds: string[];
  fetchImpl?: typeof fetch;
}): Promise<
  | { ok: true; items: Record<string, LuvSmmStatusItem> }
  | { ok: false; error: string; httpStatus: number }
> {
  const cleanIds = Array.from(
    new Set(params.providerOrderIds.map((id) => id.trim()).filter((id) => /^[a-zA-Z0-9_-]{1,64}$/.test(id)))
  ).slice(0, 100);
  if (cleanIds.length === 0) {
    return { ok: true, items: {} };
  }

  const isMulti = cleanIds.length > 1;
  const res = await postLuvSmmAction({
    apiKey: params.apiKey,
    apiUrl: params.apiUrl,
    fields: isMulti
      ? { action: 'status', orders: cleanIds.join(',') }
      : { action: 'status', order: cleanIds[0] },
    fetchImpl: params.fetchImpl,
  });
  if (!res.ok) return { ok: false, error: res.error, httpStatus: res.httpStatus };

  const items: Record<string, LuvSmmStatusItem> = {};
  const parseEntry = (id: string, entry: unknown) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return;
    const obj = entry as Record<string, unknown>;
    if (typeof obj.error === 'string' && obj.error.trim()) return;
    const rawStatus = typeof obj.status === 'string' ? obj.status : 'Pending';
    const currency = typeof obj.currency === 'string' ? obj.currency.toUpperCase() : 'INR';
    const remainsRaw = obj.remains;
    const remainsStr =
      typeof remainsRaw === 'number'
        ? String(remainsRaw)
        : typeof remainsRaw === 'string'
          ? remainsRaw.trim()
          : '';
    const remainsNum = remainsStr !== '' ? Number(remainsStr) : NaN;
    const startNum = Number(obj.start_count);
    const chargeNum = Number(String(obj.charge ?? '').trim());
    const exchangeRateToInr = getExchangeRateToInr(currency);
    const normalizedStatus = normalizeLuvSmmStatus(rawStatus);
    items[id] = {
      providerOrderId: id,
      status: normalizedStatus,
      rawStatus,
      rawCharge: Number.isFinite(chargeNum) && chargeNum >= 0 ? chargeNum : null,
      exchangeRateToInr,
      chargePaise: convertProviderChargeToPaise(obj.charge, currency, exchangeRateToInr),
      startCount: Number.isFinite(startNum) && startNum >= 0 ? Math.floor(startNum) : 0,
      remains:
        normalizedStatus === 'Completed'
          ? 0
          : Number.isFinite(remainsNum) && remainsNum >= 0
            ? Math.floor(remainsNum)
            : null,
      currency,
    };
  };

  if (!isMulti) {
    parseEntry(cleanIds[0], res.data);
  } else if (res.data && typeof res.data === 'object' && !Array.isArray(res.data)) {
    const map = res.data as Record<string, unknown>;
    for (const id of cleanIds) {
      if (id in map) parseEntry(id, map[id]);
    }
  }

  return { ok: true, items };
}

export async function cancelLuvSmmOrders(params: {
  apiKey: string;
  apiUrl?: string;
  providerOrderIds: string[];
  fetchImpl?: typeof fetch;
}): Promise<{ ok: boolean; error?: string }> {
  const cleanIds = params.providerOrderIds.map((s) => s.trim()).filter(Boolean).slice(0, 100);
  if (cleanIds.length === 0) return { ok: false, error: 'No provider order IDs.' };
  const res = await postLuvSmmAction({
    apiKey: params.apiKey,
    apiUrl: params.apiUrl,
    fields: { action: 'cancel', orders: cleanIds.join(',') },
    fetchImpl: params.fetchImpl,
  });
  return res.ok ? { ok: true } : { ok: false, error: res.error };
}

export async function refillLuvSmmOrder(params: {
  apiKey: string;
  apiUrl?: string;
  providerOrderId: string;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: boolean; refillId?: string; error?: string }> {
  const res = await postLuvSmmAction({
    apiKey: params.apiKey,
    apiUrl: params.apiUrl,
    fields: { action: 'refill', order: params.providerOrderId.trim() },
    fetchImpl: params.fetchImpl,
  });
  if (!res.ok) return { ok: false, error: res.error };
  const refillId =
    res.data && typeof res.data === 'object' && 'refill' in res.data
      ? String((res.data as { refill?: unknown }).refill ?? '')
      : undefined;
  return { ok: true, refillId };
}
