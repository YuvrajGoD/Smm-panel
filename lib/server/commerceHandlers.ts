import { isCatalogServiceOrderable } from '../../src/data/services.ts';
import type { CurrencyCode, SmmOrder, SmmService, SupportTicket } from '../../src/types/smm.ts';
import { calculateOrderCharge, orderChargeInrToPaise } from '../../src/utils/panelLogic.ts';
import {
  cancelLuvSmmOrders,
  computeWholesaleCostPaise,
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
  getLuvSmmConfig,
  isAllowedBrowserOrigin,
  readJsonBody,
  readRawBodyBuffer,
  sendJson,
  verifyFirebaseBearerToken,
  type ApiRequest,
  type ApiResponse,
} from './security.ts';

const VALID_TICKET_CATEGORIES = new Set<SupportTicket['category']>([
  'Order Issue',
  'Refill Request',
  'Payment / Deposit',
  'API Support',
  'Child Panel',
]);
const VALID_CURRENCIES = new Set<CurrencyCode>(['INR', 'USD', 'EUR', 'PKR']);
const CHILD_PANEL_MONTHLY_PRICE_PAISE = 210_000; // ₹2,100.00 fixed server price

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
  if (!Number.isFinite(quantity) || !Number.isInteger(quantity) || quantity <= 0) {
    return { ok: false, error: 'Quantity must be a positive whole number.' };
  }
  if (quantity < service.min || quantity > service.max) {
    return {
      ok: false,
      error: `Quantity for #${service.id} must be between ${service.min.toLocaleString()} and ${service.max.toLocaleString()}.`,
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
  const chargeInr = calculateOrderCharge(service.ratePer1kInr, quantity, runs);
  const chargePaise = orderChargeInrToPaise(chargeInr);
  if (chargePaise <= 0) {
    return { ok: false, error: 'Calculated order charge is invalid.' };
  }

  const wholesaleRate =
    typeof service.providerRatePer1kInr === 'number' && service.providerRatePer1kInr >= 0
      ? service.providerRatePer1kInr
      : service.ratePer1kInr;
  const providerCostPaise = computeWholesaleCostPaise(wholesaleRate, totalQty);

  return {
    ok: true,
    service,
    item: {
      serviceId: service.id,
      serviceName: service.name,
      platform: service.platform,
      link: linkRes.link,
      quantity: totalQty,
      chargePaise,
      dripRuns: isDrip ? runs : undefined,
      dripIntervalMinutes: intervalMinutes,
      refillAllowed: service.refill,
      cancelAllowed: service.cancel,
      providerServiceId: service.providerServiceId ?? null,
      providerCostPaise,
    },
  };
}

/**
 * Phase 2 dispatch outside database transactions so Neon locks are never held across upstream HTTP calls.
 */
async function dispatchOrdersToProvider(params: {
  store: PaymentStore;
  orders: SmmOrder[];
  serviceById: Map<number, SmmService>;
  luvsmmCfg: { apiKey: string; apiUrl: string } | null;
  fetchImpl?: typeof fetch;
}): Promise<{ orders: SmmOrder[]; refundedCount: number }> {
  const updatedOrders: SmmOrder[] = [];
  let refundedCount = 0;

  for (const order of params.orders) {
    const svc = params.serviceById.get(order.serviceId);
    const providerServiceId = order.providerServiceId ?? svc?.providerServiceId ?? null;

    if (!providerServiceId || !params.luvsmmCfg) {
      const reason = !params.luvsmmCfg
        ? 'LUVSMM_API_KEY not configured on server (queued for manual/admin dispatch)'
        : 'No LuvSMM provider service ID mapped (queued for manual dispatch)';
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
      const refunded = await params.store.refundFailedDispatchAtomic(order.id, res.error);
      refundedCount += 1;
      auditLog('order_dispatch_rejected_refunded', { orderId: order.id, httpStatus: res.httpStatus });
      updatedOrders.push(refunded?.order ?? order);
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

  return { orders: updatedOrders, refundedCount };
}

export async function syncUserOrdersWithLuvSmm(params: {
  store: PaymentStore;
  uid: string;
  targetOrderId?: number;
  luvsmmCfg: { apiKey: string; apiUrl: string } | null;
  fetchImpl?: typeof fetch;
}): Promise<{ orders: SmmOrder[]; syncedCount: number; refundedCount: number }> {
  const existingOrders = await params.store.listOrders(params.uid);
  if (!params.luvsmmCfg) {
    return { orders: existingOrders, syncedCount: 0, refundedCount: 0 };
  }

  const candidates = existingOrders.filter((o) => {
    if (params.targetOrderId && o.id !== params.targetOrderId) return false;
    if (!o.providerOrderId) return false;
    return o.status !== 'Completed' && o.status !== 'Cancelled';
  });
  if (candidates.length === 0) {
    return { orders: existingOrders, syncedCount: 0, refundedCount: 0 };
  }

  const statusRes = await fetchLuvSmmOrderStatus({
    apiKey: params.luvsmmCfg.apiKey,
    apiUrl: params.luvsmmCfg.apiUrl,
    providerOrderIds: candidates.map((c) => c.providerOrderId!),
    fetchImpl: params.fetchImpl,
  });
  if (!statusRes.ok) {
    return { orders: existingOrders, syncedCount: 0, refundedCount: 0 };
  }

  let syncedCount = 0;
  let refundedCount = 0;
  for (const order of candidates) {
    const item = order.providerOrderId ? statusRes.items[order.providerOrderId] : undefined;
    if (!item) continue;
    const updated = await params.store.syncOrderStatusFromProviderAtomic({
      orderId: order.id,
      status: item.status,
      startCount: item.startCount,
      remains: item.remains,
      providerChargePaise: item.chargePaise,
    });
    if (updated) {
      syncedCount += 1;
      if (updated.refundedPaise > 0) refundedCount += 1;
    }
  }

  const refreshed = await params.store.listOrders(params.uid);
  return { orders: refreshed, syncedCount, refundedCount };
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
      sendJson(res, 200, { orders });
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
        refundedCount: dispatched.refundedCount,
      });
      sendJson(res, 200, {
        order: finalOrder,
        autoRefunded: dispatched.refundedCount > 0,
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
        refundedCount: dispatched.refundedCount,
      });
      sendJson(res, 200, {
        orders: dispatched.orders,
        count: dispatched.orders.length,
        refundedCount: dispatched.refundedCount,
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
        orders: synced.orders,
        syncedCount: synced.syncedCount,
        refundedCount: synced.refundedCount,
        luvsmmConfigured: Boolean(luvsmmCfg),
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
    const orderId = Number(body.orderId);
    if (!Number.isSafeInteger(orderId) || orderId <= 0) {
      sendJson(res, 400, { error: 'Invalid orderId.' });
      return;
    }
    try {
      const userOrders = await store.listOrders(user.uid);
      const existingOrder = userOrders.find((o) => o.id === orderId);
      if (existingOrder?.providerOrderId && luvsmmCfg) {
        await cancelLuvSmmOrders({
          apiKey: luvsmmCfg.apiKey,
          apiUrl: luvsmmCfg.apiUrl,
          providerOrderIds: [existingOrder.providerOrderId],
          fetchImpl: deps?.fetchImpl,
        });
      }

      const result = await store.cancelOrderAtomic(user.uid, orderId);
      if (result.outcome === 'not_found') {
        sendJson(res, 404, { error: 'Order not found.' });
        return;
      }
      if (result.outcome === 'already_cancelled') {
        sendJson(res, 409, { error: 'Order has already been cancelled.' });
        return;
      }
      if (result.outcome === 'not_cancellable') {
        sendJson(res, 400, { error: 'This order cannot be cancelled.' });
        return;
      }
      auditLog('order_cancelled', { refundedPaise: result.refundedPaise });
      sendJson(res, 200, {
        order: result.order,
        refundedInr: result.refundedPaise / 100,
        balanceInr: (result.balancePaise ?? 0) / 100,
      });
    } catch {
      auditLog('database_tx_failed', { route: 'order_cancel' });
      sendJson(res, 503, { error: 'Unable to cancel order right now.' });
    }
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
      sendJson(res, 200, { order: updated });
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
      sendJson(res, 200, { tickets });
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
      sendJson(res, 200, { ticket });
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
      if (!ticket) {
        sendJson(res, 404, { error: 'Support ticket not found.' });
        return;
      }
      sendJson(res, 200, { ticket });
    } catch {
      sendJson(res, 503, { error: 'Unable to reply to support ticket right now.' });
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
 * Enforces active advertising & website traffic services only.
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
          cancel: s.cancel,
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
      if (dispatched.refundedCount > 0) {
        sendJson(res, 400, {
          error: finalOrder.failureReason || 'Order rejected upstream and refunded automatically.',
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
      const userOrders = await store.listOrders(uid);
      const byId = new Map(userOrders.map((o) => [o.id, o]));
      const results = [];
      for (const id of rawIds) {
        const hit = byId.get(id);
        if (hit?.providerOrderId && luvsmmCfg) {
          await cancelLuvSmmOrders({
            apiKey: luvsmmCfg.apiKey,
            apiUrl: luvsmmCfg.apiUrl,
            providerOrderIds: [hit.providerOrderId],
            fetchImpl: deps?.fetchImpl,
          });
        }
        const cancelled = await store.cancelOrderAtomic(uid, id);
        results.push(
          cancelled.outcome === 'cancelled'
            ? { order: id, cancel: 1 }
            : { order: id, cancel: { error: cancelled.outcome } }
        );
      }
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
