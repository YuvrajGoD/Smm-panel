import { isCatalogServiceOrderable } from '../../src/data/services.ts';
import type { CurrencyCode, OrderBatchStatus, SmmOrder, SmmService, SupportTicket } from '../../src/types/smm.ts';
import {
  buildCustomerOrderGraphPoints,
  getDeliveryCurveProfile,
  isValidDeliveryCurveKey,
  planOrderBatches,
} from '../../src/utils/batchPlanner.ts';
import {
  CURRENCY_RATES,
  calculateResellerEconomics,
  toCustomerSafeOrder,
} from '../../src/utils/panelLogic.ts';
import {
  fetchLuvSmmOrderStatus,
  refillLuvSmmOrder,
  submitLuvSmmOrder,
} from './luvsmmClient.ts';
import {
  getPaymentStore,
  isProductionDatabaseMissing,
  type PaymentStore,
  type ServerOrderItemInput,
} from './paymentStore.ts';
import {
  auditLog,
  enforceRateLimit,
  getExchangeRateToInr,
  getLuvSmmConfig,
  isAllowedBrowserOrigin,
  readJsonBody,
  readRawBodyBuffer,
  sanitizeProviderErrorForCustomer,
  sendJson,
  verifyFirebaseBearerToken,
  type ApiRequest,
  type ApiResponse,
} from './security.ts';

const VALID_TICKET_CATEGORIES = new Set<SupportTicket['category']>([
  'Order Delay',
  'Order Issue',
  'Incorrect Status',
  'Partial Delivery',
  'Payment Issue',
  'Payment / Deposit',
  'Cancellation Request',
  'Refill Request',
  'Refund Review',
  'API Support',
  'Child Panel',
  'Other',
]);
const VALID_CURRENCIES = new Set<CurrencyCode>(Object.keys(CURRENCY_RATES) as CurrencyCode[]);
const CHILD_PANEL_MONTHLY_PRICE_PAISE = 210_000; // ₹2,100.00 fixed server price

function sanitizeOrderForCustomer(order: SmmOrder): SmmOrder {
  const safe = toCustomerSafeOrder(order);
  return {
    ...safe,
    failureReason: sanitizeProviderErrorForCustomer(safe.failureReason),
    lastSyncError: sanitizeProviderErrorForCustomer(safe.lastSyncError),
  };
}

function validateTargetLink(raw: unknown): { ok: true; link: string } | { ok: false; error: string } {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Target link must be a string.' };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: 'Please enter a target URL or username.' };
  }
  if (trimmed.length > 512 || /[\u0000-\u001f\u007f\s]/.test(trimmed)) {
    return { ok: false, error: 'Target link contains invalid characters or exceeds 512 characters.' };
  }
  if (!/^https?:\/\/[^\s/$.?#].\S*$|^@[A-Za-z0-9._]{2,64}$/i.test(trimmed)) {
    return { ok: false, error: 'Link must start with https://, http://, or @username.' };
  }
  return { ok: true, link: trimmed };
}

function buildValidatedOrderItem(params: {
  service: SmmService | undefined;
  serviceIdRaw: unknown;
  linkRaw: unknown;
  quantityRaw: unknown;
  isDripFeed?: boolean;
  runsRaw?: unknown;
  intervalRaw?: unknown;
  deliveryCurveRaw?: unknown;
}): { ok: true; item: ServerOrderItemInput; service: SmmService } | { ok: false; error: string } {
  const { service } = params;
  if (!service) {
    return { ok: false, error: `Service ID #${String(params.serviceIdRaw ?? '')} not found.` };
  }
  if (!isCatalogServiceOrderable(service)) {
    return {
      ok: false,
      error: `Service #${service.id} is disabled and unavailable for checkout. Please select an active advertising or traffic service.`,
    };
  }

  const linkRes = validateTargetLink(params.linkRaw);
  if (!linkRes.ok) {
    return linkRes;
  }

  const quantity = Number(params.quantityRaw);
  const effectiveMin = Math.max(5, Math.ceil(Number(service.min) || 5));
  if (!Number.isFinite(quantity) || !Number.isInteger(quantity) || quantity <= 0) {
    return {
      ok: false,
      error: `Quantity for #${service.id} must be a whole number of at least ${effectiveMin.toLocaleString()}.`,
    };
  }
  if (quantity < effectiveMin || quantity > service.max) {
    return {
      ok: false,
      error: `Minimum order for #${service.id} is ${effectiveMin.toLocaleString()} (maximum ${service.max.toLocaleString()}).`,
    };
  }

  const isDrip = Boolean(params.isDripFeed);
  const runs = isDrip ? Math.floor(Number(params.runsRaw)) : 1;
  if (isDrip && (!Number.isFinite(runs) || runs < 2 || runs > 100)) {
    return { ok: false, error: 'Drip-feed runs must be between 2 and 100.' };
  }
  const intervalRaw = isDrip ? Math.floor(Number(params.intervalRaw ?? 60)) : 0;
  const intervalMinutes = isDrip
    ? Math.max(5, Math.min(10080, Number.isFinite(intervalRaw) ? intervalRaw : 60))
    : undefined;

  const totalQty = quantity * runs;
  const providerCurrency = service.providerCurrency ?? (service.providerServiceId ? 'USD' : 'INR');
  const exchangeRateToInr = getExchangeRateToInr(providerCurrency);
  const wholesaleRate =
    typeof service.providerRatePer1kInr === 'number' && service.providerRatePer1kInr >= 0
      ? service.providerRatePer1kInr
      : 0;

  const economics = calculateResellerEconomics({
    quantity: totalQty,
    retailRatePer1kInr: service.ratePer1kInr,
    wholesaleRatePer1k: wholesaleRate,
    providerCurrency,
    exchangeRateToInr,
  });

  if (economics.customerChargePaise <= 0) {
    return { ok: false, error: 'Calculated order charge is invalid.' };
  }

  const deliveryCurve = !isDrip
    ? isValidDeliveryCurveKey(params.deliveryCurveRaw)
      ? params.deliveryCurveRaw
      : service.autoBatchEnabled
        ? 'natural'
        : null
    : null;

  return {
    ok: true,
    service,
    item: {
      serviceId: service.id,
      serviceName: service.name,
      platform: service.platform,
      link: linkRes.link,
      quantity: totalQty,
      chargePaise: economics.customerChargePaise,
      dripRuns: isDrip ? runs : undefined,
      dripIntervalMinutes: intervalMinutes,
      refillAllowed: service.refill,
      cancelAllowed: false,
      providerName: service.providerName ?? (service.providerServiceId ? 'luvsmm' : 'manual'),
      providerCurrency,
      exchangeRateToInr: economics.exchangeRateToInr,
      providerCostRaw: economics.providerCostRaw,
      providerServiceId: service.providerServiceId ?? null,
      providerCostPaise: economics.providerCostPaise,
      estimatedCompletion: service.avgTime?.trim() || null,
      deliveryCurve,
    },
  };
}

/**
 * Phase 2 dispatch outside database transactions so Neon locks are never held across upstream HTTP calls.
 * Non-retryable upstream rejections mark the order Failed with NO automatic refund (admin review via Support Ticket).
 */
async function dispatchOrdersToProvider(params: {
  store: PaymentStore;
  orders: SmmOrder[];
  serviceById: Map<number, SmmService>;
  luvsmmCfg: { apiKey: string; apiUrl: string } | null;
  fetchImpl?: typeof fetch;
}): Promise<{ orders: SmmOrder[]; failedCount: number }> {
  const updatedOrders: SmmOrder[] = [];
  let failedCount = 0;

  for (const order of params.orders) {
    const svc = params.serviceById.get(order.serviceId);
    const providerServiceId = order.providerServiceId ?? svc?.providerServiceId ?? null;

    if (!providerServiceId || !params.luvsmmCfg) {
      const reason = !params.luvsmmCfg
        ? 'Provider API key not configured on server (queued for manual/admin dispatch)'
        : 'No provider service ID mapped (queued for manual dispatch)';
      const upd = await params.store.recordOrderDispatchResult({
        orderId: order.id,
        dispatchStatus: 'manual',
        providerName: providerServiceId ? 'luvsmm' : 'manual',
        providerServiceId,
        failureReason: reason,
      });
      updatedOrders.push(upd ?? order);
      continue;
    }

    const chosenCurve = !order.dripFeed ? order.deliveryCurve ?? null : null;
    const minQtyForBatch =
      svc?.batchMinQuantity && svc.batchMinQuantity > 0
        ? Math.max(1, Math.min(svc.min, svc.batchMinQuantity))
        : svc?.min ?? 1;

    const shouldUseCurve =
      chosenCurve !== null &&
      chosenCurve !== 'direct' &&
      !order.dripFeed;
    const shouldUseLegacyBatch =
      chosenCurve === null &&
      Boolean(
        svc?.autoBatchEnabled &&
          svc.batchSize &&
          svc.batchSize > 0 &&
          svc.batchIntervalMinutes &&
          svc.batchIntervalMinutes > 0 &&
          !order.dripFeed
      );

    if (shouldUseCurve || shouldUseLegacyBatch) {
      const curveProfile = shouldUseCurve ? getDeliveryCurveProfile(chosenCurve) : null;
      const useServicePace =
        shouldUseLegacyBatch || chosenCurve === 'natural';
      const planned = planOrderBatches({
        totalQuantity: order.quantity,
        curve: shouldUseCurve ? chosenCurve : undefined,
        batchSize: useServicePace ? svc?.batchSize ?? undefined : undefined,
        intervalMinutes: useServicePace
          ? svc?.batchIntervalMinutes ?? curveProfile?.defaultIntervalMinutes
          : curveProfile
            ? curveProfile.defaultIntervalMinutes
            : svc!.batchIntervalMinutes,
        jitterPercent: useServicePace
          ? svc?.batchJitterPercent ?? curveProfile?.defaultJitterPercent ?? 0
          : curveProfile
            ? curveProfile.defaultJitterPercent
            : svc?.batchJitterPercent ?? 0,
        minQuantity: minQtyForBatch,
      });

      if (planned.length > 1) {
        const createdBatches = await params.store.createOrderBatches(order.id, planned);
        const firstBatch = createdBatches[0];
        if (firstBatch) {
          const claimed = await params.store.claimDueOrderBatches(1, {
            batchId: firstBatch.batchId,
            forceNow: true,
          });
          if (claimed[0]) {
            const firstRes = await submitLuvSmmOrder({
              apiKey: params.luvsmmCfg.apiKey,
              apiUrl: params.luvsmmCfg.apiUrl,
              providerServiceId,
              link: order.link,
              quantity: claimed[0].quantity,
              fetchImpl: params.fetchImpl,
            });
            if (firstRes.ok) {
              await params.store.recordOrderBatchDispatchResult({
                batchId: claimed[0].batchId,
                status: 'dispatched',
                providerOrderId: firstRes.providerOrderId,
                lastError: null,
              });
              auditLog('order_batch_dispatched', {
                orderId: order.id,
                batchIndex: 1,
                totalBatches: planned.length,
              });
            } else if (!firstRes.retryable) {
              await params.store.recordOrderBatchDispatchResult({
                batchId: claimed[0].batchId,
                status: 'failed',
                lastError: firstRes.error,
              });
              await params.store.cancelScheduledBatchesForOrder(order.id, 'system_batch_guard');
              failedCount += 1;
              auditLog('order_batch_first_failed', {
                orderId: order.id,
                httpStatus: firstRes.httpStatus,
              });
            } else {
              await params.store.recordOrderBatchDispatchResult({
                batchId: claimed[0].batchId,
                status: 'scheduled',
                lastError: firstRes.error,
                nextScheduledAtMs: Date.now() + 2 * 60_000,
              });
              auditLog('order_batch_first_retry_scheduled', {
                orderId: order.id,
                httpStatus: firstRes.httpStatus,
              });
            }
          }
        }
        const rolledUp = await params.store.recalculateParentOrderFromBatches(
          order.id,
          'provider_dispatch'
        );
        updatedOrders.push(rolledUp ?? order);
        continue;
      }
    }

    const res = await submitLuvSmmOrder({
      apiKey: params.luvsmmCfg.apiKey,
      apiUrl: params.luvsmmCfg.apiUrl,
      providerServiceId,
      link: order.link,
      quantity: order.dripFeed ? Math.max(1, Math.floor(order.quantity / order.dripFeed.runs)) : order.quantity,
      runs: order.dripFeed?.runs,
      intervalMinutes: order.dripFeed?.intervalMinutes,
      fetchImpl: params.fetchImpl,
    });

    if (res.ok) {
      const upd = await params.store.recordOrderDispatchResult({
        orderId: order.id,
        dispatchStatus: 'dispatched',
        providerName: 'luvsmm',
        providerServiceId,
        providerOrderId: res.providerOrderId,
        failureReason: null,
      });
      auditLog('order_dispatched_luvsmm', { orderId: order.id, providerServiceId });
      updatedOrders.push(upd ?? order);
      continue;
    }

    if (!res.retryable) {
      const failed = await params.store.markOrderDispatchFailedAtomic(order.id, res.error);
      failedCount += 1;
      auditLog('order_dispatch_failed_no_auto_refund', { orderId: order.id, httpStatus: res.httpStatus });
      updatedOrders.push(failed ?? order);
      continue;
    }

    const retryPending = await params.store.recordOrderDispatchResult({
      orderId: order.id,
      dispatchStatus: 'pending_dispatch',
      providerName: 'luvsmm',
      providerServiceId,
      failureReason: res.error,
    });
    auditLog('order_dispatch_transient_error', { orderId: order.id, httpStatus: res.httpStatus });
    updatedOrders.push(retryPending ?? order);
  }

  return { orders: updatedOrders, failedCount };
}

export async function processDueOrderBatches(params: {
  store: PaymentStore;
  luvsmmCfg: { apiKey: string; apiUrl: string } | null;
  fetchImpl?: typeof fetch;
  limit?: number;
  batchId?: number;
  forceNow?: boolean;
}): Promise<{
  claimedCount: number;
  dispatchedCount: number;
  retriedCount: number;
  failedCount: number;
  touchedOrderIds: number[];
}> {
  if (!params.luvsmmCfg) {
    return {
      claimedCount: 0,
      dispatchedCount: 0,
      retriedCount: 0,
      failedCount: 0,
      touchedOrderIds: [],
    };
  }

  const claimed = await params.store.claimDueOrderBatches(params.limit ?? 20, {
    batchId: params.batchId,
    forceNow: params.forceNow,
  });
  let dispatchedCount = 0;
  let retriedCount = 0;
  let failedCount = 0;
  const touched = new Set<number>();

  for (const batch of claimed) {
    touched.add(batch.orderId);
    const svc = await params.store.getCatalogService(batch.order.serviceId);
    const providerServiceId = batch.order.providerServiceId ?? svc?.providerServiceId ?? null;
    if (!providerServiceId) {
      await params.store.recordOrderBatchDispatchResult({
        batchId: batch.batchId,
        status: 'failed',
        lastError: 'No provider service ID mapped.',
      });
      failedCount += 1;
      continue;
    }

    const res = await submitLuvSmmOrder({
      apiKey: params.luvsmmCfg.apiKey,
      apiUrl: params.luvsmmCfg.apiUrl,
      providerServiceId,
      link: batch.order.link,
      quantity: batch.quantity,
      fetchImpl: params.fetchImpl,
    });

    if (res.ok) {
      await params.store.recordOrderBatchDispatchResult({
        batchId: batch.batchId,
        status: 'dispatched',
        providerOrderId: res.providerOrderId,
        lastError: null,
      });
      dispatchedCount += 1;
      auditLog('order_batch_dispatched', {
        orderId: batch.orderId,
        batchIndex: batch.batchIndex,
        totalBatches: batch.totalBatches,
      });
    } else if (res.retryable && batch.attempts < 5) {
      const backoffMins = Math.min(30, Math.pow(2, batch.attempts));
      await params.store.recordOrderBatchDispatchResult({
        batchId: batch.batchId,
        status: 'scheduled',
        lastError: res.error,
        nextScheduledAtMs: Date.now() + backoffMins * 60_000,
      });
      retriedCount += 1;
    } else {
      await params.store.recordOrderBatchDispatchResult({
        batchId: batch.batchId,
        status: 'failed',
        lastError: res.error,
      });
      failedCount += 1;
    }
  }

  for (const oid of touched) {
    await params.store.recalculateParentOrderFromBatches(oid, 'cron_sync');
  }

  return {
    claimedCount: claimed.length,
    dispatchedCount,
    retriedCount,
    failedCount,
    touchedOrderIds: Array.from(touched),
  };
}

export async function syncBatchedOrdersProgress(params: {
  store: PaymentStore;
  luvsmmCfg: { apiKey: string; apiUrl: string } | null;
  fetchImpl?: typeof fetch;
  orderId?: number;
  source?: 'provider_sync' | 'cron_sync';
}): Promise<{ syncedBatches: number; touchedOrderIds: number[] }> {
  if (!params.luvsmmCfg) return { syncedBatches: 0, touchedOrderIds: [] };
  const activeBatches = await params.store.listActiveDispatchedBatches(100, params.orderId);
  if (activeBatches.length === 0) return { syncedBatches: 0, touchedOrderIds: [] };

  const statusRes = await fetchLuvSmmOrderStatus({
    apiKey: params.luvsmmCfg.apiKey,
    apiUrl: params.luvsmmCfg.apiUrl,
    providerOrderIds: activeBatches.map((b) => b.providerOrderId!),
    fetchImpl: params.fetchImpl,
  });
  if (!statusRes.ok) return { syncedBatches: 0, touchedOrderIds: [] };

  let syncedBatches = 0;
  const touched = new Set<number>();
  for (const batch of activeBatches) {
    const item = batch.providerOrderId ? statusRes.items[batch.providerOrderId] : undefined;
    if (!item) continue;
    const batchStatus: OrderBatchStatus =
      item.status === 'Completed'
        ? 'completed'
        : item.status === 'Partial'
          ? 'partial'
          : item.status === 'Cancelled'
            ? 'cancelled'
            : item.status === 'Failed'
              ? 'failed'
              : 'dispatched';
    const fallbackRemains =
      batch.remains > 0 && batch.remains <= batch.quantity ? batch.remains : batch.quantity;
    let remains: number;
    if (batchStatus === 'completed') {
      remains = 0;
    } else if (item.remains === null || !Number.isFinite(item.remains)) {
      remains = fallbackRemains;
    } else {
      const clamped = Math.min(batch.quantity, Math.max(0, Math.floor(item.remains)));
      remains = batchStatus !== 'partial' && clamped === 0 ? fallbackRemains : clamped;
    }
    const completedQty = batchStatus === 'completed' ? batch.quantity : Math.max(0, batch.quantity - remains);
    await params.store.updateOrderBatchSyncResult({
      batchId: batch.batchId,
      status: batchStatus,
      providerRawStatus: item.rawStatus,
      remains,
      completedQuantity: completedQty,
      providerCostPaise: item.chargePaise ?? batch.providerCostPaise,
    });
    syncedBatches += 1;
    touched.add(batch.orderId);
  }

  for (const oid of touched) {
    await params.store.recalculateParentOrderFromBatches(oid, params.source ?? 'provider_sync');
  }

  return { syncedBatches, touchedOrderIds: Array.from(touched) };
}

let backgroundBatchTickInFlight = false;

export async function runBackgroundBatchTick(options?: {
  store?: PaymentStore;
  luvsmmConfig?: { apiKey: string; apiUrl: string } | null;
  fetchImpl?: typeof fetch;
}): Promise<{
  skipped: boolean;
  dispatchedCount: number;
  retriedCount: number;
  failedCount: number;
  syncedBatches: number;
}> {
  if (backgroundBatchTickInFlight) {
    return {
      skipped: true,
      dispatchedCount: 0,
      retriedCount: 0,
      failedCount: 0,
      syncedBatches: 0,
    };
  }
  if (!options?.store && isProductionDatabaseMissing()) {
    return {
      skipped: true,
      dispatchedCount: 0,
      retriedCount: 0,
      failedCount: 0,
      syncedBatches: 0,
    };
  }
  const luvsmmCfg =
    options?.luvsmmConfig !== undefined ? options.luvsmmConfig : getLuvSmmConfig();
  if (!luvsmmCfg) {
    return {
      skipped: true,
      dispatchedCount: 0,
      retriedCount: 0,
      failedCount: 0,
      syncedBatches: 0,
    };
  }

  backgroundBatchTickInFlight = true;
  try {
    const store = options?.store ?? getPaymentStore();
    const dispatchRes = await processDueOrderBatches({
      store,
      luvsmmCfg,
      fetchImpl: options?.fetchImpl,
      limit: 25,
    });
    const syncRes = await syncBatchedOrdersProgress({
      store,
      luvsmmCfg,
      fetchImpl: options?.fetchImpl,
      source: 'cron_sync',
    });
    return {
      skipped: false,
      dispatchedCount: dispatchRes.dispatchedCount,
      retriedCount: dispatchRes.retriedCount,
      failedCount: dispatchRes.failedCount,
      syncedBatches: syncRes.syncedBatches,
    };
  } finally {
    backgroundBatchTickInFlight = false;
  }
}

export async function syncUserOrdersWithLuvSmm(params: {
  store: PaymentStore;
  uid: string;
  targetOrderId?: number;
  luvsmmCfg: { apiKey: string; apiUrl: string } | null;
  fetchImpl?: typeof fetch;
}): Promise<{ orders: SmmOrder[]; syncedCount: number; statusChangedCount: number; syncError?: string }> {
  const existingOrders = await params.store.listOrders(params.uid);
  if (!params.luvsmmCfg) {
    return { orders: existingOrders, syncedCount: 0, statusChangedCount: 0 };
  }

  const openOrders = existingOrders.filter(
    (o) =>
      (!params.targetOrderId || o.id === params.targetOrderId) &&
      o.status !== 'Completed' &&
      o.status !== 'Cancelled' &&
      o.status !== 'Failed'
  );
  const batchedOrderSet =
    openOrders.length > 0
      ? await params.store.listBatchedOrderIds(openOrders.map((o) => o.id))
      : new Set<number>();

  const batchedOrderIds = new Set<number>();
  const nonBatchedCandidates: SmmOrder[] = [];
  for (const o of openOrders) {
    if (batchedOrderSet.has(o.id)) {
      batchedOrderIds.add(o.id);
    } else if (o.providerOrderId) {
      nonBatchedCandidates.push(o);
    }
  }

  let batchSyncedCount = 0;
  if (batchedOrderIds.size > 0) {
    try {
      await processDueOrderBatches({
        store: params.store,
        luvsmmCfg: params.luvsmmCfg,
        fetchImpl: params.fetchImpl,
        limit: 10,
      });
    } catch {
      // Non-fatal: background scheduler and cron will retry due waves
    }
  }
  for (const oid of batchedOrderIds) {
    const res = await syncBatchedOrdersProgress({
      store: params.store,
      luvsmmCfg: params.luvsmmCfg,
      fetchImpl: params.fetchImpl,
      orderId: oid,
      source: 'provider_sync',
    });
    batchSyncedCount += res.syncedBatches;
  }

  const candidates = nonBatchedCandidates;
  if (candidates.length === 0) {
    const refreshed = batchSyncedCount > 0 ? await params.store.listOrders(params.uid) : existingOrders;
    return { orders: refreshed, syncedCount: batchSyncedCount, statusChangedCount: 0 };
  }

  const statusRes = await fetchLuvSmmOrderStatus({
    apiKey: params.luvsmmCfg.apiKey,
    apiUrl: params.luvsmmCfg.apiUrl,
    providerOrderIds: candidates.map((c) => c.providerOrderId!),
    fetchImpl: params.fetchImpl,
  });
  if (!statusRes.ok) {
    for (const order of candidates) {
      await params.store.recordOrderSyncError(order.id, statusRes.error);
    }
    const refreshedErr = await params.store.listOrders(params.uid);
    return {
      orders: refreshedErr,
      syncedCount: 0,
      statusChangedCount: 0,
      syncError: 'Unable to fetch latest status from upstream provider. Showing last known status.',
    };
  }

  let syncedCount = 0;
  let statusChangedCount = 0;
  for (const order of candidates) {
    const item = order.providerOrderId ? statusRes.items[order.providerOrderId] : undefined;
    if (!item) {
      await params.store.recordOrderSyncError(order.id, 'Order not returned in upstream status response');
      continue;
    }
    const updated = await params.store.syncOrderStatusFromProviderAtomic({
      orderId: order.id,
      status: item.status,
      rawStatus: item.rawStatus,
      startCount: item.startCount,
      remains: item.remains,
      providerChargePaise: item.chargePaise,
      providerCurrency: order.providerCurrency ?? 'USD',
      exchangeRateToInr: item.exchangeRateToInr,
      providerCostRaw: item.rawCharge,
      source: 'provider_sync',
    });
    if (updated) {
      syncedCount += 1;
      if (updated.statusChanged) statusChangedCount += 1;
    }
  }

  const refreshed = await params.store.listOrders(params.uid);
  return { orders: refreshed, syncedCount, statusChangedCount };
}

export interface CommerceHandlerDeps {
  store?: PaymentStore;
  verifyUser?: typeof verifyFirebaseBearerToken;
  fetchImpl?: typeof fetch;
  luvsmmConfig?: { apiKey: string; apiUrl: string } | null;
}

export async function handleOrders(
  req: ApiRequest,
  res: ApiResponse,
  deps?: CommerceHandlerDeps
): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method not allowed.' });
    return;
  }
  if (!enforceRateLimit(req, res, 'orders_ip', 60, 60_000)) return;

  const verifyUserFn = deps?.verifyUser ?? verifyFirebaseBearerToken;
  const user = await verifyUserFn(req);
  if (!user) {
    auditLog('auth_rejected', { route: 'orders' });
    sendJson(res, 401, { error: 'Please sign in with Google to manage orders.' });
    return;
  }
  if (!enforceRateLimit(req, res, 'orders_user', 40, 60_000, user.uid)) return;

  if (!deps?.store && isProductionDatabaseMissing()) {
    auditLog('database_missing_blocked', { route: 'orders' });
    sendJson(res, 503, { error: 'Database is not configured. Set DATABASE_URL on the server.' });
    return;
  }

  const store = deps?.store ?? getPaymentStore();
  const luvsmmCfg = deps?.luvsmmConfig !== undefined ? deps.luvsmmConfig : getLuvSmmConfig();

  if (req.method === 'GET') {
    try {
      const orders = await store.listOrders(user.uid);
      sendJson(res, 200, { orders: orders.map(sanitizeOrderForCustomer) });
    } catch {
      auditLog('database_read_failed', { route: 'orders_list' });
      sendJson(res, 503, { error: 'Unable to load orders right now.' });
    }
    return;
  }

  if (!isAllowedBrowserOrigin(req)) {
    sendJson(res, 403, { error: 'Cross-origin request blocked.' });
    return;
  }

  const body = await readJsonBody(req);
  if (!body || typeof body.action !== 'string') {
    sendJson(res, 400, { error: 'Invalid order action payload.' });
    return;
  }

  const action = body.action;

  if (action === 'details') {
    const orderId = Number(body.orderId);
    if (!Number.isSafeInteger(orderId) || orderId <= 0) {
      sendJson(res, 400, { error: 'Invalid orderId.' });
      return;
    }
    try {
      const order = await store.getOrderByIdForUser(user.uid, orderId);
      if (!order) {
        sendJson(res, 404, { error: 'Order not found.' });
        return;
      }
      const [history, batches, svc] = await Promise.all([
        store.listOrderHistory(user.uid, orderId),
        store.listOrderBatches(orderId),
        store.getCatalogService(order.serviceId),
      ]);
      const graphPoints = buildCustomerOrderGraphPoints({
        order,
        batches,
        minWaveQuantity: svc?.batchMinQuantity ?? svc?.min ?? 100,
      });
      sendJson(res, 200, {
        order: sanitizeOrderForCustomer(order),
        history,
        graphPoints,
      });
    } catch {
      sendJson(res, 503, { error: 'Unable to load order details right now.' });
    }
    return;
  }

  if (action === 'create') {
    const serviceId = Number(body.serviceId);
    const catalogSvc = Number.isInteger(serviceId) ? await store.getCatalogService(serviceId) : null;
    const validated = buildValidatedOrderItem({
      service: catalogSvc ?? undefined,
      serviceIdRaw: body.serviceId,
      linkRaw: body.link,
      quantityRaw: body.quantity,
      isDripFeed: Boolean(body.isDripFeed),
      runsRaw: body.runs,
      intervalRaw: body.intervalMinutes,
      deliveryCurveRaw: body.deliveryCurve,
    });
    if (!validated.ok) {
      sendJson(res, 400, { error: validated.error });
      return;
    }

    try {
      const placed = await store.placeOrdersAtomic(user.uid, [validated.item]);
      if (placed.outcome === 'insufficient_balance') {
        sendJson(res, 402, {
          error: 'Insufficient wallet balance. Add funds first.',
          balanceInr: placed.balancePaise / 100,
        });
        return;
      }
      if (placed.outcome !== 'placed' || !placed.orders[0]) {
        sendJson(res, 400, { error: 'Unable to place order.' });
        return;
      }

      const svcMap = new Map<number, SmmService>([[validated.service.id, validated.service]]);
      const dispatched = await dispatchOrdersToProvider({
        store,
        orders: placed.orders,
        serviceById: svcMap,
        luvsmmCfg,
        fetchImpl: deps?.fetchImpl,
      });
      const summary = await store.getWalletSummary(user.uid);
      const finalOrder = dispatched.orders[0] ?? placed.orders[0];

      auditLog('order_placed', {
        count: 1,
        chargePaise: validated.item.chargePaise,
        failedCount: dispatched.failedCount,
      });
      sendJson(res, 200, {
        order: sanitizeOrderForCustomer(finalOrder),
        dispatchFailed: dispatched.failedCount > 0,
        balancePaise: summary.balancePaise,
        balanceInr: summary.balanceInr,
        spentInr: summary.spentInr,
        totalOrders: summary.totalOrders,
      });
    } catch {
      auditLog('database_tx_failed', { route: 'order_create' });
      sendJson(res, 503, { error: 'Database temporarily unavailable. No balance was deducted.' });
    }
    return;
  }

  if (action === 'mass') {
    if (!Array.isArray(body.items) || body.items.length === 0 || body.items.length > 100) {
      sendJson(res, 400, { error: 'Provide between 1 and 100 valid order items.' });
      return;
    }

    const catalogList = await store.listCatalogServices({ activeOnly: false });
    const serviceById = new Map<number, SmmService>(catalogList.map((s) => [s.id, s]));

    const items: ServerOrderItemInput[] = [];
    for (let i = 0; i < body.items.length; i += 1) {
      const rawItem = body.items[i];
      if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
        sendJson(res, 400, { error: `Malformed item at line ${i + 1}.` });
        return;
      }
      const rec = rawItem as Record<string, unknown>;
      const sid = Number(rec.serviceId);
      const validated = buildValidatedOrderItem({
        service: Number.isInteger(sid) ? serviceById.get(sid) : undefined,
        serviceIdRaw: rec.serviceId,
        linkRaw: rec.link,
        quantityRaw: rec.quantity,
      });
      if (!validated.ok) {
        sendJson(res, 400, { error: `Line ${i + 1}: ${validated.error}` });
        return;
      }
      items.push(validated.item);
    }

    try {
      const placed = await store.placeOrdersAtomic(user.uid, items);
      if (placed.outcome === 'insufficient_balance') {
        sendJson(res, 402, {
          error: 'Insufficient wallet balance for mass order batch.',
          balanceInr: placed.balancePaise / 100,
        });
        return;
      }
      if (placed.outcome !== 'placed') {
        sendJson(res, 400, { error: 'Unable to place mass orders.' });
        return;
      }

      const dispatched = await dispatchOrdersToProvider({
        store,
        orders: placed.orders,
        serviceById,
        luvsmmCfg,
        fetchImpl: deps?.fetchImpl,
      });
      const summary = await store.getWalletSummary(user.uid);

      auditLog('mass_orders_placed', {
        count: dispatched.orders.length,
        failedCount: dispatched.failedCount,
      });
      sendJson(res, 200, {
        orders: dispatched.orders.map(sanitizeOrderForCustomer),
        count: dispatched.orders.length,
        failedCount: dispatched.failedCount,
        balancePaise: summary.balancePaise,
        balanceInr: summary.balanceInr,
        spentInr: summary.spentInr,
        totalOrders: summary.totalOrders,
      });
    } catch {
      auditLog('database_tx_failed', { route: 'order_mass' });
      sendJson(res, 503, { error: 'Database temporarily unavailable. No balance was deducted.' });
    }
    return;
  }

  if (action === 'sync') {
    const orderId = body.orderId !== undefined ? Number(body.orderId) : undefined;
    if (orderId !== undefined && (!Number.isSafeInteger(orderId) || orderId <= 0)) {
      sendJson(res, 400, { error: 'Invalid orderId.' });
      return;
    }
    try {
      const synced = await syncUserOrdersWithLuvSmm({
        store,
        uid: user.uid,
        targetOrderId: orderId,
        luvsmmCfg,
        fetchImpl: deps?.fetchImpl,
      });
      const summary = await store.getWalletSummary(user.uid);
      sendJson(res, 200, {
        orders: synced.orders.map(sanitizeOrderForCustomer),
        syncedCount: synced.syncedCount,
        statusChangedCount: synced.statusChangedCount,
        syncError: synced.syncError,
        syncAvailable: Boolean(luvsmmCfg),
        balanceInr: summary.balanceInr,
        spentInr: summary.spentInr,
      });
    } catch {
      auditLog('order_sync_failed', { route: 'order_sync' });
      sendJson(res, 503, { error: 'Unable to sync order status right now.' });
    }
    return;
  }

  if (action === 'cancel') {
    sendJson(res, 400, {
      error:
        'Orders cannot be cancelled or refunded automatically. Please open a Support Ticket with your Order ID for admin review.',
    });
    return;
  }

  if (action === 'refill') {
    const orderId = Number(body.orderId);
    if (!Number.isSafeInteger(orderId) || orderId <= 0) {
      sendJson(res, 400, { error: 'Invalid orderId.' });
      return;
    }
    try {
      const updated = await store.requestOrderRefill(user.uid, orderId);
      if (!updated) {
        sendJson(res, 400, { error: 'Order not found or not eligible for auto-refill.' });
        return;
      }
      if (updated.providerOrderId && luvsmmCfg) {
        await refillLuvSmmOrder({
          apiKey: luvsmmCfg.apiKey,
          apiUrl: luvsmmCfg.apiUrl,
          providerOrderId: updated.providerOrderId,
          fetchImpl: deps?.fetchImpl,
        });
      }
      sendJson(res, 200, { order: sanitizeOrderForCustomer(updated) });
    } catch {
      auditLog('database_write_failed', { route: 'order_refill' });
      sendJson(res, 503, { error: 'Unable to request refill right now.' });
    }
    return;
  }

  sendJson(res, 400, { error: 'Unsupported order action.' });
}

export async function handleTickets(
  req: ApiRequest,
  res: ApiResponse,
  deps?: { store?: PaymentStore; verifyUser?: typeof verifyFirebaseBearerToken }
): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method not allowed.' });
    return;
  }
  if (!enforceRateLimit(req, res, 'tickets_ip', 40, 60_000)) return;

  const verifyUserFn = deps?.verifyUser ?? verifyFirebaseBearerToken;
  const user = await verifyUserFn(req);
  if (!user) {
    sendJson(res, 401, { error: 'Please sign in with Google to view or open support tickets.' });
    return;
  }
  if (!enforceRateLimit(req, res, 'tickets_user', 25, 60_000, user.uid)) return;

  if (!deps?.store && isProductionDatabaseMissing()) {
    sendJson(res, 503, { error: 'Database is not configured. Set DATABASE_URL on the server.' });
    return;
  }

  const store = deps?.store ?? getPaymentStore();

  if (req.method === 'GET') {
    try {
      const tickets = await store.listTickets(user.uid);
      const safeTickets = tickets.map(({ internalNotes: _notes, ...rest }) => rest);
      sendJson(res, 200, { tickets: safeTickets });
    } catch {
      sendJson(res, 503, { error: 'Unable to load support tickets.' });
    }
    return;
  }

  if (!isAllowedBrowserOrigin(req)) {
    sendJson(res, 403, { error: 'Cross-origin request blocked.' });
    return;
  }

  const body = await readJsonBody(req);
  if (!body || typeof body.action !== 'string') {
    sendJson(res, 400, { error: 'Invalid ticket payload.' });
    return;
  }

  if (body.action === 'create') {
    const subject = typeof body.subject === 'string' ? body.subject.trim() : '';
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    const category = body.category as SupportTicket['category'];
    const orderId = typeof body.orderId === 'string' ? body.orderId.trim().slice(0, 64) : undefined;
    if (!subject || subject.length > 200) {
      sendJson(res, 400, { error: 'Ticket subject must be between 1 and 200 characters.' });
      return;
    }
    if (!message || message.length > 2000) {
      sendJson(res, 400, { error: 'Ticket message must be between 1 and 2000 characters.' });
      return;
    }
    if (!VALID_TICKET_CATEGORIES.has(category)) {
      sendJson(res, 400, { error: 'Invalid ticket category.' });
      return;
    }
    try {
      const ticket = await store.createTicket(user.uid, { subject, category, orderId, message });
      const { internalNotes: _notes, ...safeTicket } = ticket;
      sendJson(res, 200, { ticket: safeTicket });
    } catch {
      sendJson(res, 503, { error: 'Unable to create support ticket right now.' });
    }
    return;
  }

  if (body.action === 'reply') {
    const ticketId = Number(body.ticketId);
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    if (!Number.isSafeInteger(ticketId) || ticketId <= 0) {
      sendJson(res, 400, { error: 'Invalid ticketId.' });
      return;
    }
    if (!text || text.length > 2000) {
      sendJson(res, 400, { error: 'Reply must be between 1 and 2000 characters.' });
      return;
    }
    try {
      const ticket = await store.replyTicket(user.uid, ticketId, text);
      if (ticket === 'locked') {
        sendJson(res, 400, {
          error: 'This ticket is closed and locked. Open a new support ticket if you need more help.',
        });
        return;
      }
      if (!ticket) {
        sendJson(res, 404, { error: 'Support ticket not found.' });
        return;
      }
      const { internalNotes: _notes, ...safeTicket } = ticket;
      sendJson(res, 200, { ticket: safeTicket });
    } catch {
      sendJson(res, 503, { error: 'Unable to reply to support ticket right now.' });
    }
    return;
  }

  if (body.action === 'close') {
    const ticketId = Number(body.ticketId);
    if (!Number.isSafeInteger(ticketId) || ticketId <= 0) {
      sendJson(res, 400, { error: 'Invalid ticketId.' });
      return;
    }
    try {
      const ticket = await store.closeTicket(user.uid, ticketId);
      if (!ticket) {
        sendJson(res, 404, { error: 'Support ticket not found.' });
        return;
      }
      const { internalNotes: _notes, ...safeTicket } = ticket;
      sendJson(res, 200, { ticket: safeTicket });
    } catch {
      sendJson(res, 503, { error: 'Unable to close support ticket right now.' });
    }
    return;
  }

  if (body.action === 'mark_closed_seen') {
    const rawIds = Array.isArray(body.ticketIds) ? body.ticketIds : [];
    const ticketIds = rawIds
      .map((id) => Number(id))
      .filter((id) => Number.isSafeInteger(id) && id > 0)
      .slice(0, 50);
    try {
      await store.markClosedTicketsSeen(user.uid, ticketIds);
      sendJson(res, 200, { ok: true });
    } catch {
      sendJson(res, 503, { error: 'Unable to record closed ticket view right now.' });
    }
    return;
  }

  if (body.action === 'dismiss_closed') {
    const ticketId = Number(body.ticketId);
    if (!Number.isSafeInteger(ticketId) || ticketId <= 0) {
      sendJson(res, 400, { error: 'Invalid ticketId.' });
      return;
    }
    try {
      const dismissed = await store.dismissClosedTicket(user.uid, ticketId);
      if (!dismissed) {
        sendJson(res, 404, { error: 'Closed support ticket not found.' });
        return;
      }
      sendJson(res, 200, { ok: true, ticketId });
    } catch {
      sendJson(res, 503, { error: 'Unable to clear closed support ticket right now.' });
    }
    return;
  }

  sendJson(res, 400, { error: 'Unsupported ticket action.' });
}

export async function handleChildPanels(
  req: ApiRequest,
  res: ApiResponse,
  deps?: { store?: PaymentStore; verifyUser?: typeof verifyFirebaseBearerToken }
): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method not allowed.' });
    return;
  }
  if (!enforceRateLimit(req, res, 'child_panels_ip', 30, 60_000)) return;

  const verifyUserFn = deps?.verifyUser ?? verifyFirebaseBearerToken;
  const user = await verifyUserFn(req);
  if (!user) {
    sendJson(res, 401, { error: 'Please sign in with Google to manage child panels.' });
    return;
  }
  if (!enforceRateLimit(req, res, 'child_panels_user', 15, 60_000, user.uid)) return;

  if (!deps?.store && isProductionDatabaseMissing()) {
    sendJson(res, 503, { error: 'Database is not configured. Set DATABASE_URL on the server.' });
    return;
  }

  const store = deps?.store ?? getPaymentStore();

  if (req.method === 'GET') {
    try {
      const childPanels = await store.listChildPanels(user.uid);
      sendJson(res, 200, { childPanels });
    } catch {
      sendJson(res, 503, { error: 'Unable to load child panels right now.' });
    }
    return;
  }

  if (!isAllowedBrowserOrigin(req)) {
    sendJson(res, 403, { error: 'Cross-origin request blocked.' });
    return;
  }

  const body = await readJsonBody(req);
  if (!body) {
    sendJson(res, 400, { error: 'Invalid request body.' });
    return;
  }

  const domain = typeof body.domain === 'string' ? body.domain.trim().toLowerCase() : '';
  const adminUsername = typeof body.adminUsername === 'string' ? body.adminUsername.trim() : '';
  const currency = body.currency as CurrencyCode;

  if (!domain || domain.length > 253 || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain) || domain.includes('..')) {
    sendJson(res, 400, { error: 'Enter a valid domain name (e.g. mybrandpanel.com).' });
    return;
  }
  if (adminUsername.length < 3 || adminUsername.length > 64 || !/^[a-zA-Z0-9._-]+$/.test(adminUsername)) {
    sendJson(res, 400, { error: 'Admin username must be 3–64 characters (letters, numbers, . _ -).' });
    return;
  }
  if (!VALID_CURRENCIES.has(currency)) {
    sendJson(res, 400, { error: 'Invalid storefront currency.' });
    return;
  }

  try {
    const result = await store.createChildPanelAtomic(user.uid, {
      domain,
      currency,
      adminUsername,
      monthlyPricePaise: CHILD_PANEL_MONTHLY_PRICE_PAISE,
    });
    if (result.outcome === 'domain_taken') {
      sendJson(res, 409, { error: 'That domain name is already registered on PulseSMM.' });
      return;
    }
    if (result.outcome === 'insufficient_balance') {
      sendJson(res, 402, { error: 'Insufficient wallet balance. ₹2,100.00 is required.' });
      return;
    }
    sendJson(res, 200, {
      panel: result.panel,
      balanceInr: (result.balancePaise ?? 0) / 100,
    });
  } catch {
    sendJson(res, 503, { error: 'Unable to deploy child panel right now.' });
  }
}

async function readApiV2Params(req: ApiRequest): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  if (req.query) {
    for (const [k, v] of Object.entries(req.query)) {
      if (typeof v === 'string') out[k] = v;
    }
  }
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body) && !Array.isArray(req.body)) {
    for (const [k, v] of Object.entries(req.body as Record<string, unknown>)) {
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        out[k] = String(v);
      }
    }
    return out;
  }
  const raw = await readRawBodyBuffer(req, 65536);
  if (!raw || raw.length === 0) return out;
  const text = raw.toString('utf8').trim();
  if (!text) return out;
  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
          out[k] = String(v);
        }
      }
      return out;
    } catch {
      return out;
    }
  }
  const sp = new URLSearchParams(text);
  for (const [k, v] of sp.entries()) {
    out[k] = v;
  }
  return out;
}

/**
 * Wholesale REST API v2 handler matching documented SMM panel endpoints:
 * POST /api/v2 with `key` and `action` (`services`, `balance`, `add`, `status`, `cancel`, `refill`).
 * Enforces active advertising & website traffic services only and NO automatic refunds.
 */
export async function handleApiV2(
  req: ApiRequest,
  res: ApiResponse,
  deps?: {
    store?: PaymentStore;
    fetchImpl?: typeof fetch;
    luvsmmConfig?: { apiKey: string; apiUrl: string } | null;
  }
): Promise<void> {
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method not allowed. Use HTTP POST.' });
    return;
  }
  if (!enforceRateLimit(req, res, 'api_v2_ip', 120, 60_000)) return;

  if (!deps?.store && isProductionDatabaseMissing()) {
    sendJson(res, 503, { error: 'API service database is not configured.' });
    return;
  }

  const params = await readApiV2Params(req);
  const apiKey = (params.key || '').trim();
  const action = (params.action || '').trim().toLowerCase();

  if (!apiKey || apiKey.length < 16 || apiKey.length > 128) {
    sendJson(res, 401, { error: 'Invalid API key.' });
    return;
  }

  const store = deps?.store ?? getPaymentStore();
  const luvsmmCfg = deps?.luvsmmConfig !== undefined ? deps.luvsmmConfig : getLuvSmmConfig();
  let uid: string | null;
  try {
    uid = await store.findUidByApiKey(apiKey);
  } catch {
    sendJson(res, 503, { error: 'Service temporarily unavailable.' });
    return;
  }
  if (!uid) {
    auditLog('api_v2_auth_rejected', { route: 'api_v2' });
    sendJson(res, 401, { error: 'Invalid API key.' });
    return;
  }
  if (!enforceRateLimit(req, res, 'api_v2_user', 90, 60_000, uid)) return;

  try {
    if (action === 'services') {
      const activeServices = await store.listCatalogServices({ activeOnly: true });
      sendJson(
        res,
        200,
        activeServices.map((s) => ({
          service: s.id,
          name: s.name,
          type: s.type,
          category: s.category,
          rate: s.ratePer1kInr.toFixed(2),
          min: String(s.min),
          max: String(s.max),
          refill: s.refill,
          cancel: false,
        }))
      );
      return;
    }

    if (action === 'balance') {
      const summary = await store.getWalletSummary(uid);
      sendJson(res, 200, {
        balance: (summary.balancePaise / 100).toFixed(2),
        currency: 'INR',
      });
      return;
    }

    if (action === 'add') {
      const sid = Number(params.service);
      const svc = Number.isInteger(sid) ? await store.getCatalogService(sid) : null;
      const isDrip = params.runs !== undefined;
      const validated = buildValidatedOrderItem({
        service: svc ?? undefined,
        serviceIdRaw: params.service,
        linkRaw: params.link,
        quantityRaw: params.quantity,
        isDripFeed: isDrip,
        runsRaw: params.runs,
        intervalRaw: params.interval,
      });
      if (!validated.ok) {
        sendJson(res, 400, { error: validated.error });
        return;
      }
      const placed = await store.placeOrdersAtomic(uid, [validated.item]);
      if (placed.outcome === 'insufficient_balance') {
        sendJson(res, 402, { error: 'Not enough funds on balance.' });
        return;
      }
      if (placed.outcome !== 'placed' || !placed.orders[0]) {
        sendJson(res, 400, { error: 'Unable to create order.' });
        return;
      }

      const dispatched = await dispatchOrdersToProvider({
        store,
        orders: placed.orders,
        serviceById: new Map<number, SmmService>([[validated.service.id, validated.service]]),
        luvsmmCfg,
        fetchImpl: deps?.fetchImpl,
      });
      const finalOrder = dispatched.orders[0] ?? placed.orders[0];
      if (dispatched.failedCount > 0) {
        sendJson(res, 400, {
          error:
            'Order could not be processed upstream. No automatic refund is issued — submit a Support Ticket with this order ID for review.',
          order: finalOrder.id,
        });
        return;
      }
      sendJson(res, 200, { order: finalOrder.id });
      return;
    }

    if (action === 'status') {
      const { orders } = await syncUserOrdersWithLuvSmm({
        store,
        uid,
        targetOrderId: params.order ? Number(params.order) : undefined,
        luvsmmCfg,
        fetchImpl: deps?.fetchImpl,
      });
      const byId = new Map(orders.map((o) => [o.id, o]));
      if (params.orders) {
        const ids = params.orders
          .split(',')
          .map((v) => Number(v.trim()))
          .filter((n) => Number.isSafeInteger(n) && n > 0)
          .slice(0, 100);
        const result: Record<string, unknown> = {};
        for (const id of ids) {
          const hit = byId.get(id);
          result[String(id)] = hit
            ? {
                charge: hit.chargeInr.toFixed(2),
                start_count: String(hit.startCount),
                status: hit.status,
                remains: String(hit.remains),
                currency: 'INR',
              }
            : { error: 'Incorrect order ID' };
        }
        sendJson(res, 200, result);
        return;
      }
      const singleId = Number(params.order);
      const hit = Number.isSafeInteger(singleId) ? byId.get(singleId) : undefined;
      if (!hit) {
        sendJson(res, 404, { error: 'Incorrect order ID' });
        return;
      }
      sendJson(res, 200, {
        charge: hit.chargeInr.toFixed(2),
        start_count: String(hit.startCount),
        status: hit.status,
        remains: String(hit.remains),
        currency: 'INR',
      });
      return;
    }

    if (action === 'cancel') {
      const rawIds = (params.orders || params.order || '')
        .split(',')
        .map((v) => Number(v.trim()))
        .filter((n) => Number.isSafeInteger(n) && n > 0)
        .slice(0, 100);
      if (rawIds.length === 0) {
        sendJson(res, 400, { error: 'Missing order IDs.' });
        return;
      }
      const results = rawIds.map((id) => ({
        order: id,
        cancel: { error: 'Submit a Support Ticket for cancellation review. No automatic refunds.' },
      }));
      sendJson(res, 200, results);
      return;
    }

    if (action === 'refill') {
      const rawIds = (params.orders || params.order || '')
        .split(',')
        .map((v) => Number(v.trim()))
        .filter((n) => Number.isSafeInteger(n) && n > 0)
        .slice(0, 100);
      if (rawIds.length === 0) {
        sendJson(res, 400, { error: 'Missing order IDs.' });
        return;
      }
      if (!params.orders) {
        const refilled = await store.requestOrderRefill(uid, rawIds[0]);
        if (!refilled) {
          sendJson(res, 400, { error: 'Order is not eligible for refill.' });
          return;
        }
        if (refilled.providerOrderId && luvsmmCfg) {
          await refillLuvSmmOrder({
            apiKey: luvsmmCfg.apiKey,
            apiUrl: luvsmmCfg.apiUrl,
            providerOrderId: refilled.providerOrderId,
            fetchImpl: deps?.fetchImpl,
          });
        }
        sendJson(res, 200, { refill: String(refilled.id) });
        return;
      }
      const results = [];
      for (const id of rawIds) {
        const refilled = await store.requestOrderRefill(uid, id);
        if (refilled?.providerOrderId && luvsmmCfg) {
          await refillLuvSmmOrder({
            apiKey: luvsmmCfg.apiKey,
            apiUrl: luvsmmCfg.apiUrl,
            providerOrderId: refilled.providerOrderId,
            fetchImpl: deps?.fetchImpl,
          });
        }
        results.push(refilled ? { order: id, refill: id } : { order: id, refill: { error: 'Ineligible' } });
      }
      sendJson(res, 200, results);
      return;
    }

    sendJson(res, 400, { error: 'Invalid API action.' });
  } catch {
    auditLog('database_tx_failed', { route: 'api_v2', action });
    sendJson(res, 503, { error: 'Service temporarily unavailable.' });
  }
}
