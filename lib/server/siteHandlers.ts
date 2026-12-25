import {
  getPaymentStore,
  isProductionDatabaseMissing,
  type PaymentStore,
} from './paymentStore.ts';
import {
  auditLog,
  enforceRateLimit,
  isAllowedBrowserOrigin,
  readJsonBody,
  sendJson,
  verifyFirebaseBearerToken,
  type ApiRequest,
  type ApiResponse,
} from './security.ts';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export async function handleCatalog(
  req: ApiRequest,
  res: ApiResponse,
  deps?: { store?: PaymentStore }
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

  const store = deps?.store ?? getPaymentStore();
  try {
    const services = await store.listCatalogServices({ activeOnly: true });
    sendJson(res, 200, {
      services,
      totalActive: services.length,
    });
  } catch {
    auditLog('database_read_failed', { route: 'catalog' });
    sendJson(res, 503, { error: 'Unable to load services catalog right now.' });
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

export async function handleSiteRoute(
  req: ApiRequest,
  res: ApiResponse,
  deps?: { store?: PaymentStore; verifyUser?: typeof verifyFirebaseBearerToken }
): Promise<void> {
  const rawRoute = Array.isArray(req.query?.route) ? req.query?.route[0] : req.query?.route;
  const route = (rawRoute || '').trim().toLowerCase().replace(/^\/+/, '');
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
  sendJson(res, 404, { error: 'Site endpoint not found.' });
}
