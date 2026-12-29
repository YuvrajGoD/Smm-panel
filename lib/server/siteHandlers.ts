import { isCatalogServiceOrderable, SMM_SERVICES } from '../../src/data/services.ts';
import { detectCountryAndCurrencyFromHeaders } from '../../src/utils/geoCurrency.ts';
import { toPublicService } from '../../src/utils/panelLogic.ts';
import { processDueOrderBatches, syncBatchedOrdersProgress } from './commerceHandlers.ts';
import { fetchLuvSmmOrderStatus } from './luvsmmClient.ts';
import {
  getPaymentStore,
  isProductionDatabaseMissing,
  type PaymentStore,
} from './paymentStore.ts';
import {
  auditLog,
  enforceRateLimit,
  getCronSecret,
  getLuvSmmConfig,
  isAllowedBrowserOrigin,
  readJsonBody,
  sendJson,
  verifyCronBearerToken,
  verifyFirebaseBearerToken,
  type ApiRequest,
  type ApiResponse,
} from './security.ts';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const CATALOG_CACHE_TTL_MS = 30_000;
const CATALOG_CACHE_CONTROL = 'public, max-age=60, s-maxage=120, stale-while-revalidate=300';

let catalogCacheEntry: { services: ReturnType<typeof toPublicService>[]; expiresAt: number } | null = null;
let catalogInFlightPromise: Promise<ReturnType<typeof toPublicService>[]> | null = null;

export function invalidateCatalogCache(): void {
  catalogCacheEntry = null;
  catalogInFlightPromise = null;
}

export async function handleGeo(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (req.method !== 'GET') {
    sendJson(res, 405, { error: 'Method not allowed.' });
    return;
  }
  if (!enforceRateLimit(req, res, 'geo_ip', 120, 60_000)) return;
  const detected = detectCountryAndCurrencyFromHeaders(req.headers);
  sendJson(
    res,
    200,
    {
      countryCode: detected.countryCode,
      currency: detected.currency,
      source: detected.source,
    },
    { cacheControl: 'private, no-store' }
  );
}

async function fetchPublicCatalogUncached(store: PaymentStore): Promise<ReturnType<typeof toPublicService>[]> {
  const services = await store.listCatalogServices({ activeOnly: true });
  return services.map(toPublicService);
}

export async function handleCatalog(
  req: ApiRequest,
  res: ApiResponse,
  deps?: { store?: PaymentStore; useCache?: boolean }
): Promise<void> {
  if (req.method !== 'GET') {
    sendJson(res, 405, { error: 'Method not allowed.' });
    return;
  }
  if (!enforceRateLimit(req, res, 'catalog_ip', 120, 60_000)) return;

  if (!deps?.store && isProductionDatabaseMissing()) {
    sendJson(res, 503, { error: 'Catalog database is not configured.' });
    return;
  }

  const useCache = deps?.useCache ?? !deps?.store;
  const now = Date.now();
  if (useCache && catalogCacheEntry && catalogCacheEntry.expiresAt > now) {
    sendJson(
      res,
      200,
      {
        services: catalogCacheEntry.services,
        totalActive: catalogCacheEntry.services.length,
      },
      { cacheControl: CATALOG_CACHE_CONTROL }
    );
    return;
  }

  const store = deps?.store ?? getPaymentStore();
  try {
    let publicServices: ReturnType<typeof toPublicService>[];
    if (useCache) {
      if (!catalogInFlightPromise) {
        catalogInFlightPromise = fetchPublicCatalogUncached(store)
          .then((result) => {
            catalogCacheEntry = {
              services: result,
              expiresAt: Date.now() + CATALOG_CACHE_TTL_MS,
            };
            return result;
          })
          .finally(() => {
            catalogInFlightPromise = null;
          });
      }
      publicServices = await catalogInFlightPromise;
    } else {
      publicServices = await fetchPublicCatalogUncached(store);
    }
    sendJson(
      res,
      200,
      {
        services: publicServices,
        totalActive: publicServices.length,
      },
      { cacheControl: CATALOG_CACHE_CONTROL }
    );
  } catch {
    await new Promise((resolve) => setTimeout(resolve, 250));
    try {
      const publicServices = await fetchPublicCatalogUncached(store);
      if (useCache) {
        catalogCacheEntry = {
          services: publicServices,
          expiresAt: Date.now() + CATALOG_CACHE_TTL_MS,
        };
      }
      sendJson(
        res,
        200,
        {
          services: publicServices,
          totalActive: publicServices.length,
        },
        { cacheControl: CATALOG_CACHE_CONTROL }
      );
    } catch {
      auditLog('catalog_static_fallback', { route: 'catalog' });
      const publicServices = SMM_SERVICES.filter(isCatalogServiceOrderable).map(toPublicService);
      sendJson(
        res,
        200,
        {
          services: publicServices,
          totalActive: publicServices.length,
          fallback: true,
        },
        { cacheControl: 'public, max-age=15' }
      );
    }
  }
}

export async function handleContact(
  req: ApiRequest,
  res: ApiResponse,
  deps?: { store?: PaymentStore; verifyUser?: typeof verifyFirebaseBearerToken }
): Promise<void> {
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method not allowed.' });
    return;
  }
  if (!isAllowedBrowserOrigin(req)) {
    sendJson(res, 403, { error: 'Cross-origin request blocked.' });
    return;
  }
  if (!enforceRateLimit(req, res, 'contact_ip', 6, 10 * 60_000)) return;

  if (!deps?.store && isProductionDatabaseMissing()) {
    sendJson(res, 503, { error: 'Contact service is temporarily unavailable.' });
    return;
  }

  const body = await readJsonBody(req);
  if (!body) {
    sendJson(res, 400, { error: 'Invalid contact form payload.' });
    return;
  }

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const email = typeof body.email === 'string' ? body.email.trim() : '';
  const message = typeof body.message === 'string' ? body.message.trim() : '';

  if (name.length < 2 || name.length > 120) {
    sendJson(res, 400, { error: 'Please enter your name (2–120 characters).' });
    return;
  }
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
    sendJson(res, 400, { error: 'Please enter a valid email address.' });
    return;
  }
  if (message.length < 10 || message.length > 4000) {
    sendJson(res, 400, { error: 'Message must be between 10 and 4000 characters.' });
    return;
  }

  const verifyUserFn = deps?.verifyUser ?? verifyFirebaseBearerToken;
  const optionalUser = await verifyUserFn(req).catch(() => null);
  const store = deps?.store ?? getPaymentStore();

  try {
    const inquiry = await store.createContactInquiry({
      name,
      email,
      message,
      uid: optionalUser?.uid ?? null,
    });
    auditLog('contact_inquiry_created', { inquiryId: inquiry.id });
    sendJson(res, 201, {
      ok: true,
      inquiryId: inquiry.id,
      status: inquiry.status,
      createdAt: inquiry.createdAt,
    });
  } catch {
    auditLog('database_write_failed', { route: 'contact' });
    sendJson(res, 503, { error: 'Unable to submit your message right now. Please try again shortly.' });
  }
}

export async function handleNotifications(
  req: ApiRequest,
  res: ApiResponse,
  deps?: { store?: PaymentStore; verifyUser?: typeof verifyFirebaseBearerToken }
): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method not allowed.' });
    return;
  }
  if (!enforceRateLimit(req, res, 'notifications_ip', 60, 60_000)) return;

  const verifyUserFn = deps?.verifyUser ?? verifyFirebaseBearerToken;
  const user = await verifyUserFn(req);
  if (!user) {
    sendJson(res, 401, { error: 'Authentication required.' });
    return;
  }
  if (!enforceRateLimit(req, res, 'notifications_user', 40, 60_000, user.uid)) return;

  if (!deps?.store && isProductionDatabaseMissing()) {
    sendJson(res, 503, { error: 'Database is not configured.' });
    return;
  }

  const store = deps?.store ?? getPaymentStore();

  if (req.method === 'GET') {
    try {
      const notifications = await store.listNotifications(user.uid);
      sendJson(res, 200, { notifications });
    } catch {
      sendJson(res, 503, { error: 'Unable to load notifications right now.' });
    }
    return;
  }

  if (!isAllowedBrowserOrigin(req)) {
    sendJson(res, 403, { error: 'Cross-origin request blocked.' });
    return;
  }

  const body = await readJsonBody(req);
  const rawIds = Array.isArray(body?.ids) ? body.ids : [];
  const ids = rawIds
    .map((v) => Number(v))
    .filter((n) => Number.isSafeInteger(n) && n > 0)
    .slice(0, 100);

  try {
    await store.markNotificationsRead(user.uid, ids.length > 0 ? ids : undefined);
    const notifications = await store.listNotifications(user.uid);
    sendJson(res, 200, { ok: true, notifications });
  } catch {
    sendJson(res, 503, { error: 'Unable to update notifications right now.' });
  }
}

export async function handleCronSync(
  req: ApiRequest,
  res: ApiResponse,
  deps?: {
    store?: PaymentStore;
    fetchImpl?: typeof fetch;
    luvsmmConfig?: { apiKey: string; apiUrl: string } | null;
  }
): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method not allowed.' });
    return;
  }
  if (!enforceRateLimit(req, res, 'cron_sync', 15, 60_000)) return;

  if (!getCronSecret()) {
    sendJson(res, 503, { error: 'CRON_SECRET is not configured on the server.' });
    return;
  }
  if (!verifyCronBearerToken(req)) {
    auditLog('cron_sync_unauthorized', { route: 'cron-sync' });
    sendJson(res, 401, { error: 'Unauthorized cron request.' });
    return;
  }

  if (!deps?.store && isProductionDatabaseMissing()) {
    sendJson(res, 503, { error: 'Database is not configured.' });
    return;
  }

  const store = deps?.store ?? getPaymentStore();
  const luvsmmCfg = deps?.luvsmmConfig !== undefined ? deps.luvsmmConfig : getLuvSmmConfig();
  if (!luvsmmCfg) {
    sendJson(res, 200, { ok: true, skipped: true, reason: 'LUVSMM_API_KEY not configured' });
    return;
  }

  try {
    const batchDispatch = await processDueOrderBatches({
      store,
      luvsmmCfg,
      fetchImpl: deps?.fetchImpl,
      limit: 25,
    });
    const batchSync = await syncBatchedOrdersProgress({
      store,
      luvsmmCfg,
      fetchImpl: deps?.fetchImpl,
      source: 'cron_sync',
    });

    const rawCandidates = await store.listPendingSyncOrders(50);
    const batchedIds = await store.listBatchedOrderIds(rawCandidates.map((o) => o.id));
    const candidates = rawCandidates.filter((o) => !batchedIds.has(o.id));
    if (candidates.length === 0) {
      sendJson(res, 200, {
        ok: true,
        checked: 0,
        syncedCount: 0,
        statusChangedCount: 0,
        batchesDispatched: batchDispatch.dispatchedCount,
        batchesRetried: batchDispatch.retriedCount,
        batchesFailed: batchDispatch.failedCount,
        batchesSynced: batchSync.syncedBatches,
      });
      return;
    }

    const statusRes = await fetchLuvSmmOrderStatus({
      apiKey: luvsmmCfg.apiKey,
      apiUrl: luvsmmCfg.apiUrl,
      providerOrderIds: candidates.map((c) => c.providerOrderId!),
      fetchImpl: deps?.fetchImpl,
    });

    if (!statusRes.ok) {
      for (const order of candidates) {
        await store.recordOrderSyncError(order.id, statusRes.error);
      }
      auditLog('cron_sync_provider_error', { checked: candidates.length });
      sendJson(res, 502, { ok: false, checked: candidates.length, error: statusRes.error });
      return;
    }

    let syncedCount = 0;
    let statusChangedCount = 0;
    let errorCount = 0;
    for (const order of candidates) {
      const item = order.providerOrderId ? statusRes.items[order.providerOrderId] : undefined;
      if (!item) {
        errorCount += 1;
        await store.recordOrderSyncError(order.id, 'Order not returned in upstream status batch');
        continue;
      }
      const updated = await store.syncOrderStatusFromProviderAtomic({
        orderId: order.id,
        status: item.status,
        rawStatus: item.rawStatus,
        startCount: item.startCount,
        remains: item.remains,
        providerChargePaise: item.chargePaise,
        providerCurrency: order.providerCurrency ?? 'USD',
        exchangeRateToInr: item.exchangeRateToInr,
        providerCostRaw: item.rawCharge,
        source: 'cron_sync',
      });
      if (updated) {
        syncedCount += 1;
        if (updated.statusChanged) statusChangedCount += 1;
      }
    }

    auditLog('cron_sync_completed', {
      checked: candidates.length,
      syncedCount,
      statusChangedCount,
      errorCount,
    });
    sendJson(res, 200, {
      ok: true,
      checked: candidates.length,
      syncedCount,
      statusChangedCount,
      errorCount,
      batchesDispatched: batchDispatch.dispatchedCount,
      batchesRetried: batchDispatch.retriedCount,
      batchesFailed: batchDispatch.failedCount,
      batchesSynced: batchSync.syncedBatches,
    });
  } catch {
    auditLog('cron_sync_failed', { route: 'cron-sync' });
    sendJson(res, 503, { error: 'Scheduled sync failed right now.' });
  }
}

export async function handleSiteRoute(
  req: ApiRequest,
  res: ApiResponse,
  deps?: {
    store?: PaymentStore;
    verifyUser?: typeof verifyFirebaseBearerToken;
    fetchImpl?: typeof fetch;
    luvsmmConfig?: { apiKey: string; apiUrl: string } | null;
  }
): Promise<void> {
  const rawRoute = Array.isArray(req.query?.route) ? req.query?.route[0] : req.query?.route;
  const route = (rawRoute || '').trim().toLowerCase().replace(/^\/+/, '');
  if (route === 'geo') {
    await handleGeo(req, res);
    return;
  }
  if (route === 'catalog') {
    await handleCatalog(req, res, deps);
    return;
  }
  if (route === 'contact') {
    await handleContact(req, res, deps);
    return;
  }
  if (route === 'notifications') {
    await handleNotifications(req, res, deps);
    return;
  }
  if (route === 'cron-sync') {
    await handleCronSync(req, res, deps);
    return;
  }
  sendJson(res, 404, { error: 'Site endpoint not found.' });
}
