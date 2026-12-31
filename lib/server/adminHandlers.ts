import type {
  BusinessExpenseCategory,
  ContactInquiry,
  OrderDispatchStatus,
  OrderStatus,
  PlatformKey,
  ProviderCurrency,
  ServiceKind,
  SupportTicket,
} from '../../src/types/smm.ts';
import {
  ALL_STAFF_PERMISSIONS,
  getPermissionShortLabel,
  hasAdminPermission,
  hasAnyAdminPermission,
  sanitizeAdminPermissions,
  type AdminPermission,
} from '../../src/utils/adminPermissions.ts';
import {
  ADMIN_OTP_MAX_ATTEMPTS,
  ADMIN_OTP_RESEND_COOLDOWN_MS,
  ADMIN_OTP_TTL_MS,
  buildOtpActionSummary,
  computeOtpActionHash,
  generateAdminOtpChallengeId,
  generateAdminOtpCode,
  hashAdminOtpCode,
  isOtpEmailConfigured,
  isValidSixDigitOtp,
  maskEmail,
  sendAdminOtpEmail,
  sendAdminOtpViaGmailApi,
  STAFF_MAX_FUND_ADD_INR,
  VALID_OTP_PURPOSES,
  type AdminOtpPurpose,
} from './adminOtp.ts';
import {
  processDueOrderBatches,
  syncBatchedOrdersProgress,
} from './commerceHandlers.ts';
import {
  buildPaymentTelemetrySummary,
  lookupFamGatewayOrderForAdmin,
  probeFamGatewayHealth,
  probeWebhookHealth,
  reconcileFamGatewaySession,
} from './famgatewayHandlers.ts';
import {
  fetchLuvSmmBalance,
  fetchLuvSmmOrderStatus,
  fetchLuvSmmServices,
  submitLuvSmmOrder,
} from './luvsmmClient.ts';
import {
  getPaymentStore,
  isDatabaseConfigured,
  isProductionDatabaseMissing,
  type PaymentStore,
} from './paymentStore.ts';
import {
  auditLog,
  enforceRateLimit,
  getAdminOwnerEmail,
  getCanonicalAppUrl,
  getCronSecret,
  getExchangeRateToInr,
  getFamGatewayConfig,
  getLuvSmmConfig,
  isAllowedBrowserOrigin,
  readJsonBody,
  sendJson,
  verifyAdminCaller,
  verifyFirebaseBearerToken,
  type ApiRequest,
  type ApiResponse,
} from './security.ts';
import { invalidateCatalogCache } from './siteHandlers.ts';

const VALID_ORDER_STATUSES = new Set<OrderStatus>([
  'Pending',
  'In Progress',
  'Processing',
  'Completed',
  'Partial',
  'Cancelled',
  'Failed',
]);
const VALID_DISPATCH_STATUSES = new Set<OrderDispatchStatus>([
  'pending_dispatch',
  'dispatched',
  'dispatch_failed',
  'synced',
  'manual',
]);
const VALID_TICKET_STATUSES = new Set<SupportTicket['status']>([
  'Open',
  'Under Review',
  'Awaiting Customer',
  'Resolved',
  'Closed',
  'Answered',
]);
const VALID_INQUIRY_STATUSES = new Set<ContactInquiry['status']>(['New', 'Reviewed', 'Replied', 'Closed']);
const VALID_SERVICE_KINDS = new Set<ServiceKind>(['ad_campaign', 'traffic', 'legacy_restricted']);
const VALID_SERVICE_TYPES = new Set<'Default' | 'Custom Comments' | 'Drip-feed'>([
  'Default',
  'Custom Comments',
  'Drip-feed',
]);
const VALID_PROVIDER_CURRENCIES = new Set<ProviderCurrency>(['INR', 'USD', 'EUR']);
const VALID_EXPENSE_CATEGORIES = new Set<BusinessExpenseCategory>([
  'gateway_fee',
  'provider_topup',
  'operating_expense',
  'other',
]);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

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

export interface AdminHandlerDeps {
  store?: PaymentStore;
  verifyUser?: typeof verifyFirebaseBearerToken;
  fetchImpl?: typeof fetch;
  luvsmmConfig?: { apiKey: string; apiUrl: string } | null;
}

async function requireVerifiedAdminOtp(input: {
  store: PaymentStore;
  res: ApiResponse;
  actorEmail: string;
  purpose: AdminOtpPurpose;
  actionHash: string;
  challengeIdRaw: unknown;
  otpCodeRaw: unknown;
}): Promise<boolean> {
  const challengeId = typeof input.challengeIdRaw === 'string' ? input.challengeIdRaw.trim() : '';
  const otpCode = typeof input.otpCodeRaw === 'string' ? input.otpCodeRaw.trim() : '';
  if (!/^otp_[a-f0-9]{16,48}$/.test(challengeId) || !isValidSixDigitOtp(otpCode)) {
    sendJson(input.res, 403, {
      error: 'Confirmation OTP is required. Please request and enter the 6-digit OTP sent to your email.',
      otpRequired: true,
    });
    return false;
  }
  const codeHash = hashAdminOtpCode({
    challengeId,
    code: otpCode,
    actorEmail: input.actorEmail,
    purpose: input.purpose,
    actionHash: input.actionHash,
  });
  const check = await input.store.verifyAndConsumeAdminOtp({
    challengeId,
    actorEmail: input.actorEmail,
    purpose: input.purpose,
    actionHash: input.actionHash,
    codeHash,
  });
  if (!check.ok) {
    auditLog('admin_otp_failed', {
      actorEmail: input.actorEmail,
      purpose: input.purpose,
      reason: check.reason,
    });
    await input.store.logAdminAction({
      actorEmail: input.actorEmail,
      action: 'admin_otp_failed',
      targetType: 'admin_otp',
      targetId: challengeId,
      details: { purpose: input.purpose, reason: check.reason },
    });
    sendJson(input.res, 403, {
      error: check.error,
      otpRequired: true,
      otpReason: check.reason,
    });
    return false;
  }
  await input.store.logAdminAction({
    actorEmail: input.actorEmail,
    action: 'admin_otp_verified',
    targetType: 'admin_otp',
    targetId: challengeId,
    details: { purpose: input.purpose },
  });
  return true;
}

export async function handleAdmin(
  req: ApiRequest,
  res: ApiResponse,
  explicitRoute?: string,
  deps?: AdminHandlerDeps
): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method not allowed.' });
    return;
  }
  if (!enforceRateLimit(req, res, 'admin_ip', 90, 60_000)) return;

  if (!deps?.store && isProductionDatabaseMissing()) {
    sendJson(res, 503, { error: 'Admin database is not configured.' });
    return;
  }

  const store = deps?.store ?? getPaymentStore();
  const auth = await verifyAdminCaller(req, store, deps?.verifyUser ?? verifyFirebaseBearerToken);
  if (auth.status === 'unauthenticated') {
    sendJson(res, 401, { isAdmin: false, error: 'Authentication required.' });
    return;
  }
  if (auth.status === 'forbidden') {
    auditLog('admin_forbidden_attempt', { route: explicitRoute || 'unknown' });
    sendJson(res, 403, {
      isAdmin: false,
      error: 'Forbidden: admin access is restricted to verified owner and authorized staff.',
    });
    return;
  }

  if (!enforceRateLimit(req, res, 'admin_user', 60, 60_000, auth.admin.uid)) return;

  if (req.method === 'POST' && !isAllowedBrowserOrigin(req)) {
    sendJson(res, 403, { error: 'Cross-origin admin request blocked.' });
    return;
  }

  const rawRoute =
    explicitRoute ?? (Array.isArray(req.query?.route) ? req.query?.route[0] : req.query?.route) ?? '';
  const route = rawRoute.trim().toLowerCase().replace(/^\/+/, '');
  const luvsmmCfg = deps?.luvsmmConfig !== undefined ? deps.luvsmmConfig : getLuvSmmConfig();

  const requirePerm = async (
    perm: AdminPermission | AdminPermission[],
    contextLabel?: string
  ): Promise<boolean> => {
    const allowed = Array.isArray(perm)
      ? hasAnyAdminPermission(auth.admin, perm)
      : hasAdminPermission(auth.admin, perm);
    if (allowed) return true;
    const needed = Array.isArray(perm)
      ? perm.map((p) => getPermissionShortLabel(p)).join(' or ')
      : getPermissionShortLabel(perm);
    auditLog('admin_permission_denied', {
      route,
      actorEmail: auth.admin.email,
      needed,
      contextLabel: contextLabel || route,
    });
    await store.logAdminAction({
      actorEmail: auth.admin.email,
      action: 'admin_permission_denied',
      targetType: 'admin_route',
      targetId: contextLabel || route,
      details: { needed },
    });
    sendJson(res, 403, {
      error: `Permission denied: your admin account needs "${needed}" access for this action.`,
      permissionRequired: Array.isArray(perm) ? perm : [perm],
    });
    return false;
  };

  try {
    if (route === 'session' && req.method === 'GET') {
      sendJson(res, 200, {
        isAdmin: true,
        role: auth.admin.role,
        email: auth.admin.email,
        otpEmail: auth.admin.otpEmail || auth.admin.email,
        permissions:
          auth.admin.role === 'owner' ? [...ALL_STAFF_PERMISSIONS] : auth.admin.permissions,
        ownerEmail: getAdminOwnerEmail(),
        canonicalAppUrl: getCanonicalAppUrl(),
        staffMaxFundAddInr: STAFF_MAX_FUND_ADD_INR,
        otpEmailConfigured: isOtpEmailConfigured(),
      });
      return;
    }

    if (route === 'otp' && req.method === 'POST') {
      if (!enforceRateLimit(req, res, 'admin_otp_send', 10, 10 * 60_000)) return;
      const body = await readJsonBody(req);
      const purposeRaw = typeof body?.purpose === 'string' ? body.purpose.trim() : '';
      if (!VALID_OTP_PURPOSES.has(purposeRaw as AdminOtpPurpose)) {
        sendJson(res, 400, { error: 'Invalid OTP action type.' });
        return;
      }
      const purpose = purposeRaw as AdminOtpPurpose;
      let actionHash = '';
      let actionSummary = '';

      if (purpose === 'add_funds') {
        if (!(await requirePerm('add_funds', 'otp:add_funds'))) return;
        const uid = typeof body?.uid === 'string' ? body.uid.trim() : '';
        const amountInr = Number(body?.amountInr);
        if (!uid || uid.length > 128) {
          sendJson(res, 400, { error: 'Invalid customer UID.' });
          return;
        }
        if (!Number.isFinite(amountInr) || amountInr === 0 || Math.abs(amountInr) > 50_000) {
          sendJson(res, 400, { error: 'Adjustment amount must be non-zero between -₹50,000 and +₹50,000.' });
          return;
        }
        const deltaPaise = Math.round(amountInr * 100);
        if (deltaPaise === 0) {
          sendJson(res, 400, { error: 'Adjustment must be at least ₹0.01.' });
          return;
        }
        if (auth.admin.role !== 'owner' && (deltaPaise < 0 || deltaPaise > STAFF_MAX_FUND_ADD_INR * 100)) {
          auditLog('admin_amount_limit_blocked', {
            route: 'otp',
            purpose,
            actorEmail: auth.admin.email,
            amountInr,
          });
          sendJson(res, 403, {
            error: `Admins can only add up to ₹${STAFF_MAX_FUND_ADD_INR} at a time. Only the owner can add more than ₹${STAFF_MAX_FUND_ADD_INR} or deduct funds.`,
          });
          return;
        }
        const customerEmail =
          typeof body?.customerEmail === 'string' && body.customerEmail.trim()
            ? body.customerEmail.trim().slice(0, 120)
            : null;
        actionHash = computeOtpActionHash({ purpose, uid, deltaPaise });
        actionSummary = buildOtpActionSummary({ purpose, uid, customerEmail, deltaPaise });
      } else if (purpose === 'refund_order') {
        if (!(await requirePerm('add_funds', 'otp:refund_order'))) return;
        const orderId = Number(body?.orderId);
        if (!Number.isSafeInteger(orderId) || orderId <= 0) {
          sendJson(res, 400, { error: 'Invalid orderId.' });
          return;
        }
        const existing = await store.getOrderByIdForAdmin(orderId);
        if (!existing || !existing.uid) {
          sendJson(res, 404, { error: 'Order not found.' });
          return;
        }
        const amountInr = body?.amountInr !== undefined ? Number(body.amountInr) : existing.chargeInr;
        if (!Number.isFinite(amountInr) || amountInr <= 0 || amountInr > 50_000) {
          sendJson(res, 400, { error: 'Manual adjustment amount must be between ₹0.01 and ₹50,000.' });
          return;
        }
        const deltaPaise = Math.round(amountInr * 100);
        if (auth.admin.role !== 'owner' && deltaPaise > STAFF_MAX_FUND_ADD_INR * 100) {
          auditLog('admin_amount_limit_blocked', {
            route: 'otp',
            purpose,
            actorEmail: auth.admin.email,
            amountInr,
          });
          sendJson(res, 403, {
            error: `Admins can only add up to ₹${STAFF_MAX_FUND_ADD_INR} at a time. Only the owner can add more than ₹${STAFF_MAX_FUND_ADD_INR}.`,
          });
          return;
        }
        actionHash = computeOtpActionHash({ purpose, orderId, deltaPaise });
        actionSummary = buildOtpActionSummary({ purpose, orderId, deltaPaise });
      } else if (purpose === 'verify_payment') {
        if (!(await requirePerm('verify_payments', 'otp:verify_payment'))) return;
        const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : '';
        if (!/^[a-zA-Z0-9_-]{6,64}$/.test(sessionId)) {
          sendJson(res, 400, { error: 'Invalid sessionId.' });
          return;
        }
        const session = await store.getSession(sessionId);
        if (!session) {
          sendJson(res, 404, { error: 'QR session not found.' });
          return;
        }
        actionHash = computeOtpActionHash({ purpose, sessionId });
        actionSummary = buildOtpActionSummary({ purpose, sessionId });
      } else {
        if (!(await requirePerm('verify_payments', 'otp:verify_all_payments'))) return;
        actionHash = computeOtpActionHash({ purpose });
        actionSummary = buildOtpActionSummary({ purpose });
      }

      const lastTs = await store.getLatestAdminOtpTimestamp(auth.admin.email, purpose, actionHash);
      if (lastTs !== null && Date.now() - lastTs < ADMIN_OTP_RESEND_COOLDOWN_MS) {
        const retryAfter = Math.max(1, Math.ceil((ADMIN_OTP_RESEND_COOLDOWN_MS - (Date.now() - lastTs)) / 1000));
        sendJson(res, 429, {
          error: `Please wait ${retryAfter}s before requesting another OTP.`,
          retryAfterSeconds: retryAfter,
        });
        return;
      }

      const gmailHeaderRaw = req.headers['x-gmail-access-token'];
      const gmailAccessToken =
        typeof gmailHeaderRaw === 'string' && gmailHeaderRaw.trim()
          ? gmailHeaderRaw.trim()
          : Array.isArray(gmailHeaderRaw) && typeof gmailHeaderRaw[0] === 'string' && gmailHeaderRaw[0].trim()
            ? gmailHeaderRaw[0].trim()
            : '';
      const hasGmailToken = Boolean(gmailAccessToken);
      const emailConfigured = isOtpEmailConfigured();
      const isProd = process.env.NODE_ENV === 'production';
      if (!hasGmailToken && !emailConfigured && isProd) {
        sendJson(res, 503, {
          error: 'Connect your Gmail account to send your confirmation OTP email.',
          gmailConnectRequired: true,
        });
        return;
      }

      const challengeId = generateAdminOtpChallengeId();
      const code = generateAdminOtpCode();
      const expiresAt = new Date(Date.now() + ADMIN_OTP_TTL_MS).toISOString();
      const codeHash = hashAdminOtpCode({
        challengeId,
        code,
        actorEmail: auth.admin.email,
        purpose,
        actionHash,
      });

      const targetOtpEmail = (
        auth.admin.otpEmail && EMAIL_RE.test(auth.admin.otpEmail)
          ? auth.admin.otpEmail
          : auth.admin.email
      )
        .trim()
        .toLowerCase();

      let delivery: 'gmail' | 'email' | 'preview' = 'preview';
      if (hasGmailToken) {
        const sent = await sendAdminOtpViaGmailApi({
          accessToken: gmailAccessToken,
          to: targetOtpEmail,
          fromEmail: auth.admin.email,
          code,
          purpose,
          actionSummary,
          actorRole: auth.admin.role,
          expiresMinutes: Math.round(ADMIN_OTP_TTL_MS / 60_000),
          fetchImpl: deps?.fetchImpl,
        });
        if (!sent.ok) {
          sendJson(res, sent.authError ? 401 : 502, {
            error: sent.error,
            ...(sent.authError ? { gmailReconnectRequired: true } : {}),
          });
          return;
        }
        delivery = 'gmail';
      } else if (emailConfigured) {
        const sent = await sendAdminOtpEmail({
          to: targetOtpEmail,
          code,
          purpose,
          actionSummary,
          actorRole: auth.admin.role,
          expiresMinutes: Math.round(ADMIN_OTP_TTL_MS / 60_000),
          fetchImpl: deps?.fetchImpl,
        });
        if (!sent.ok) {
          sendJson(res, 502, { error: sent.error });
          return;
        }
        delivery = 'email';
      }

      await store.createAdminOtpChallenge({
        challengeId,
        actorEmail: auth.admin.email,
        purpose,
        actionHash,
        actionSummary,
        codeHash,
        maxAttempts: ADMIN_OTP_MAX_ATTEMPTS,
        expiresAt,
      });

      await store.logAdminAction({
        actorEmail: auth.admin.email,
        action: 'admin_otp_requested',
        targetType: 'admin_otp',
        targetId: challengeId,
        details: { purpose, delivery, targetMasked: maskEmail(targetOtpEmail), actionSummary },
      });

      sendJson(res, 200, {
        ok: true,
        challengeId,
        purpose,
        maskedEmail: maskEmail(targetOtpEmail),
        delivery,
        expiresAt,
        expiresInSeconds: Math.round(ADMIN_OTP_TTL_MS / 1000),
        cooldownSeconds: Math.round(ADMIN_OTP_RESEND_COOLDOWN_MS / 1000),
        ...(delivery === 'preview' ? { previewOtp: code } : {}),
      });
      return;
    }

    if (route === 'overview' && req.method === 'GET') {
      if (!(await requirePerm(['overview', 'manage_expenses'], 'overview:read'))) return;
      const stats = await store.getAdminOverviewStats();
      let luvsmmBalance: { balance: number; currency: string } | null = null;
      let luvsmmError: string | null = null;
      if (luvsmmCfg) {
        const bal = await fetchLuvSmmBalance({
          apiKey: luvsmmCfg.apiKey,
          apiUrl: luvsmmCfg.apiUrl,
          fetchImpl: deps?.fetchImpl,
        });
        if (bal.ok) {
          luvsmmBalance = { balance: bal.balance, currency: bal.currency };
        } else {
          luvsmmError = bal.error;
        }
      }
      sendJson(res, 200, {
        stats,
        providerConfigured: Boolean(luvsmmCfg),
        providerBalance: luvsmmBalance,
        providerError: luvsmmError,
        famgatewayConfigured: Boolean(getFamGatewayConfig()),
        databaseConfigured: isDatabaseConfigured(),
        cronConfigured: Boolean(getCronSecret()),
        fxRates: {
          USD: getExchangeRateToInr('USD'),
          EUR: getExchangeRateToInr('EUR'),
        },
        canonicalAppUrl: getCanonicalAppUrl(),
        ownerEmail: getAdminOwnerEmail(),
        role: auth.admin.role,
        permissions:
          auth.admin.role === 'owner' ? [...ALL_STAFF_PERMISSIONS] : auth.admin.permissions,
        staffMaxFundAddInr: STAFF_MAX_FUND_ADD_INR,
        otpEmailConfigured: isOtpEmailConfigured(),
      });
      return;
    }

    if (route === 'orders') {
      if (req.method === 'GET') {
        if (!(await requirePerm(['view_orders', 'manage_orders'], 'orders:read'))) return;
        const orders = await store.listAllOrdersForAdmin(200);
        sendJson(res, 200, { orders, providerConfigured: Boolean(luvsmmCfg) });
        return;
      }

      const body = await readJsonBody(req);
      const action = typeof body?.action === 'string' ? body.action.trim() : '';

      if (action === 'history') {
        if (!(await requirePerm(['view_orders', 'manage_orders'], 'orders:history'))) return;
        const orderId = Number(body?.orderId);
        if (!Number.isSafeInteger(orderId) || orderId <= 0) {
          sendJson(res, 400, { error: 'Invalid orderId.' });
          return;
        }
        const history = await store.listOrderHistoryForAdmin(orderId);
        sendJson(res, 200, { history });
        return;
      }

      if (action === 'list_batches') {
        if (!(await requirePerm(['view_orders', 'manage_orders'], 'orders:list_batches'))) return;
        const orderId = Number(body?.orderId);
        if (!Number.isSafeInteger(orderId) || orderId <= 0) {
          sendJson(res, 400, { error: 'Invalid orderId.' });
          return;
        }
        const batches = await store.listOrderBatches(orderId);
        sendJson(res, 200, { batches });
        return;
      }

      if (!(await requirePerm('manage_orders', `orders:${action || 'mutate'}`))) return;

      if (action === 'process_due_batches') {
        if (!luvsmmCfg) {
          sendJson(res, 503, { error: 'Upstream provider API key is not configured on the server.' });
          return;
        }
        const dispatched = await processDueOrderBatches({
          store,
          luvsmmCfg,
          fetchImpl: deps?.fetchImpl,
          limit: 30,
        });
        const synced = await syncBatchedOrdersProgress({
          store,
          luvsmmCfg,
          fetchImpl: deps?.fetchImpl,
          source: 'provider_sync',
        });
        const refreshed = await store.listAllOrdersForAdmin(200);
        sendJson(res, 200, {
          ...dispatched,
          syncedBatches: synced.syncedBatches,
          orders: refreshed,
        });
        return;
      }

      if (action === 'dispatch_batch_now') {
        if (!luvsmmCfg) {
          sendJson(res, 503, { error: 'Upstream provider API key is not configured on the server.' });
          return;
        }
        const batchId = Number(body?.batchId);
        const orderId = Number(body?.orderId);
        if (!Number.isSafeInteger(batchId) || batchId <= 0 || !Number.isSafeInteger(orderId) || orderId <= 0) {
          sendJson(res, 400, { error: 'Invalid batchId or orderId.' });
          return;
        }
        const result = await processDueOrderBatches({
          store,
          luvsmmCfg,
          fetchImpl: deps?.fetchImpl,
          batchId,
          forceNow: true,
        });
        await store.logAdminAction({
          actorEmail: auth.admin.email,
          action: 'admin_dispatch_batch_now',
          targetType: 'order_batch',
          targetId: String(batchId),
          details: { orderId, dispatchedCount: result.dispatchedCount, failedCount: result.failedCount },
        });
        const [batches, orders] = await Promise.all([
          store.listOrderBatches(orderId),
          store.listAllOrdersForAdmin(200),
        ]);
        sendJson(res, 200, { ...result, batches, orders });
        return;
      }

      if (action === 'cancel_scheduled_batches') {
        const orderId = Number(body?.orderId);
        if (!Number.isSafeInteger(orderId) || orderId <= 0) {
          sendJson(res, 400, { error: 'Invalid orderId.' });
          return;
        }
        const cancelled = await store.cancelScheduledBatchesForOrder(orderId, auth.admin.email);
        const [batches, orders] = await Promise.all([
          store.listOrderBatches(orderId),
          store.listAllOrdersForAdmin(200),
        ]);
        sendJson(res, 200, { cancelledCount: cancelled.cancelledCount, batches, orders });
        return;
      }

      if (action === 'sync_provider') {
        if (!luvsmmCfg) {
          sendJson(res, 503, { error: 'LUVSMM_API_KEY is not configured on the server.' });
          return;
        }
        const targetId = body?.orderId !== undefined ? Number(body?.orderId) : undefined;
        const batchSync = await syncBatchedOrdersProgress({
          store,
          luvsmmCfg,
          fetchImpl: deps?.fetchImpl,
          orderId: targetId,
          source: 'provider_sync',
        });
        const allOrders = await store.listAllOrdersForAdmin(200);
        const candidates = [];
        for (const o of allOrders) {
          if (targetId && o.id !== targetId) continue;
          if (o.batchSummary && o.batchSummary.totalBatches > 0) continue;
          if (
            Boolean(o.providerOrderId) &&
            o.status !== 'Completed' &&
            o.status !== 'Cancelled' &&
            o.status !== 'Failed'
          ) {
            candidates.push(o);
          }
        }
        if (candidates.length === 0) {
          sendJson(res, 200, {
            syncedCount: batchSync.syncedBatches,
            statusChangedCount: 0,
            orders: allOrders,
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
          for (const ord of candidates) {
            await store.recordOrderSyncError(ord.id, statusRes.error);
          }
          sendJson(res, 502, { error: statusRes.error });
          return;
        }

        let syncedCount = 0;
        let statusChangedCount = 0;
        for (const ord of candidates) {
          const item = ord.providerOrderId ? statusRes.items[ord.providerOrderId] : undefined;
          if (!item) continue;
          const resSync = await store.syncOrderStatusFromProviderAtomic({
            orderId: ord.id,
            status: item.status,
            rawStatus: item.rawStatus,
            startCount: item.startCount,
            remains: item.remains,
            providerChargePaise: item.chargePaise,
            providerCurrency: ord.providerCurrency ?? 'USD',
            exchangeRateToInr: item.exchangeRateToInr,
            providerCostRaw: item.rawCharge,
            source: 'provider_sync',
          });
          if (resSync) {
            syncedCount += 1;
            if (resSync.statusChanged) statusChangedCount += 1;
          }
        }
        await store.logAdminAction({
          actorEmail: auth.admin.email,
          action: 'admin_sync_luvsmm_orders',
          targetType: 'smm_order',
          targetId: targetId ? String(targetId) : 'batch',
          details: { syncedCount, statusChangedCount },
        });
        const refreshed = await store.listAllOrdersForAdmin(200);
        sendJson(res, 200, { syncedCount, statusChangedCount, orders: refreshed });
        return;
      }

      if (action === 'retry_dispatch') {
        const orderId = Number(body?.orderId);
        if (!Number.isSafeInteger(orderId) || orderId <= 0) {
          sendJson(res, 400, { error: 'Invalid orderId.' });
          return;
        }
        if (!luvsmmCfg) {
          sendJson(res, 503, { error: 'LUVSMM_API_KEY is not configured on the server.' });
          return;
        }
        const order = await store.getOrderByIdForAdmin(orderId);
        if (!order) {
          sendJson(res, 404, { error: 'Order not found.' });
          return;
        }
        if (order.status === 'Cancelled') {
          sendJson(res, 400, { error: 'Cancelled orders cannot be re-dispatched.' });
          return;
        }
        if (order.providerOrderId) {
          sendJson(res, 409, { error: `Order already has provider ID #${order.providerOrderId}.` });
          return;
        }
        const svc = await store.getCatalogService(order.serviceId);
        const providerServiceId = order.providerServiceId ?? svc?.providerServiceId ?? null;
        if (!providerServiceId) {
          sendJson(res, 400, { error: 'No LuvSMM provider service ID is mapped to this service.' });
          return;
        }

        const disp = await submitLuvSmmOrder({
          apiKey: luvsmmCfg.apiKey,
          apiUrl: luvsmmCfg.apiUrl,
          providerServiceId,
          link: order.link,
          quantity: order.dripFeed ? Math.max(1, Math.floor(order.quantity / order.dripFeed.runs)) : order.quantity,
          runs: order.dripFeed?.runs,
          intervalMinutes: order.dripFeed?.intervalMinutes,
          fetchImpl: deps?.fetchImpl,
        });
        if (!disp.ok) {
          sendJson(res, disp.retryable ? 502 : 400, { error: disp.error });
          return;
        }
        const updated = await store.recordOrderDispatchResult({
          orderId: order.id,
          dispatchStatus: 'dispatched',
          providerName: 'luvsmm',
          providerServiceId,
          providerOrderId: disp.providerOrderId,
          failureReason: null,
        });
        await store.logAdminAction({
          actorEmail: auth.admin.email,
          action: 'order_retry_dispatch',
          targetType: 'smm_order',
          targetId: String(order.id),
          details: { providerOrderId: disp.providerOrderId },
        });
        sendJson(res, 200, { order: updated });
        return;
      }

      if (action === 'update_status') {
        const orderId = Number(body?.orderId);
        if (!Number.isSafeInteger(orderId) || orderId <= 0) {
          sendJson(res, 400, { error: 'Invalid orderId.' });
          return;
        }
        const status = typeof body?.status === 'string' ? (body.status as OrderStatus) : undefined;
        const dispatchStatus =
          typeof body?.dispatchStatus === 'string'
            ? (body.dispatchStatus as OrderDispatchStatus)
            : undefined;
        if (status && !VALID_ORDER_STATUSES.has(status)) {
          sendJson(res, 400, { error: 'Invalid order status.' });
          return;
        }
        if (dispatchStatus && !VALID_DISPATCH_STATUSES.has(dispatchStatus)) {
          sendJson(res, 400, { error: 'Invalid dispatch status.' });
          return;
        }
        const providerCostInr =
          body?.providerCostInr !== undefined ? Number(body.providerCostInr) : undefined;
        if (
          providerCostInr !== undefined &&
          (!Number.isFinite(providerCostInr) || providerCostInr < 0 || providerCostInr > 1_000_000)
        ) {
          sendJson(res, 400, { error: 'Invalid provider cost amount.' });
          return;
        }

        const updated = await store.adminUpdateOrderStatus({
          orderId,
          status,
          dispatchStatus,
          providerOrderId:
            body?.providerOrderId === null
              ? null
              : typeof body?.providerOrderId === 'string'
                ? body.providerOrderId.trim().slice(0, 64)
                : undefined,
          providerCostPaise:
            providerCostInr !== undefined ? Math.round(providerCostInr * 100) : undefined,
          failureReason:
            body?.failureReason === null
              ? null
              : typeof body?.failureReason === 'string'
                ? body.failureReason.trim().slice(0, 240)
                : undefined,
          actorEmail: auth.admin.email,
        });
        if (!updated) {
          sendJson(res, 404, { error: 'Order not found.' });
          return;
        }
        sendJson(res, 200, updated);
        return;
      }

      sendJson(res, 400, { error: 'Unsupported admin order action.' });
      return;
    }

    if (route === 'refunds' && req.method === 'POST') {
      if (!(await requirePerm('add_funds', 'refunds:create'))) return;
      const body = await readJsonBody(req);
      if (body?.confirmed === false) {
        sendJson(res, 400, { error: 'Explicit confirmation is required before crediting a customer wallet.' });
        return;
      }
      const orderId = Number(body?.orderId);
      const idempotencyKey = typeof body?.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '';
      const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';
      const amountInrRaw = body?.amountInr !== undefined ? Number(body.amountInr) : undefined;
      if (!Number.isSafeInteger(orderId) || orderId <= 0) {
        sendJson(res, 400, { error: 'Invalid orderId.' });
        return;
      }
      if (idempotencyKey.length < 8 || idempotencyKey.length > 128) {
        sendJson(res, 400, { error: 'A unique idempotencyKey (8–128 chars) is required for manual adjustments.' });
        return;
      }
      if (reason.length < 3 || reason.length > 200) {
        sendJson(res, 400, { error: 'Provide a clear reason (3–200 characters).' });
        return;
      }
      const existing = await store.getOrderByIdForAdmin(orderId);
      if (!existing || !existing.uid) {
        sendJson(res, 404, { error: 'Order not found.' });
        return;
      }
      const effectiveInr = amountInrRaw !== undefined ? amountInrRaw : existing.chargeInr;
      if (!Number.isFinite(effectiveInr) || effectiveInr <= 0 || effectiveInr > 50_000) {
        sendJson(res, 400, { error: 'Manual adjustment amount must be between ₹0.01 and ₹50,000.' });
        return;
      }
      const deltaPaise = Math.round(effectiveInr * 100);
      if (auth.admin.role !== 'owner' && deltaPaise > STAFF_MAX_FUND_ADD_INR * 100) {
        auditLog('admin_amount_limit_blocked', {
          route: 'refunds',
          actorEmail: auth.admin.email,
          amountInr: effectiveInr,
        });
        sendJson(res, 403, {
          error: `Admins can only add up to ₹${STAFF_MAX_FUND_ADD_INR} at a time. Only the owner can add more than ₹${STAFF_MAX_FUND_ADD_INR}.`,
        });
        return;
      }
      const otpOk = await requireVerifiedAdminOtp({
        store,
        res,
        actorEmail: auth.admin.email,
        purpose: 'refund_order',
        actionHash: computeOtpActionHash({ purpose: 'refund_order', orderId: existing.id, deltaPaise }),
        challengeIdRaw: body?.otpChallengeId,
        otpCodeRaw: body?.otpCode,
      });
      if (!otpOk) return;
      const adjusted = await store.applyManualAdjustmentAtomic({
        uid: existing.uid,
        deltaPaise,
        reason,
        actorEmail: auth.admin.email,
        idempotencyKey,
        orderId: existing.id,
        ticketId:
          body?.ticketId !== undefined && Number.isSafeInteger(Number(body.ticketId))
            ? Number(body.ticketId)
            : null,
      });
      if (adjusted.duplicate) {
        sendJson(res, 409, { error: adjusted.error || 'Duplicate manual adjustment blocked.', duplicate: true });
        return;
      }
      if (!adjusted.ok) {
        sendJson(res, 400, { error: adjusted.error || 'Unable to apply manual adjustment.' });
        return;
      }
      sendJson(res, 200, {
        ok: true,
        adjustment: adjusted.adjustment,
        balanceInr: adjusted.balancePaise / 100,
      });
      return;
    }

    if (route === 'customers') {
      if (req.method === 'GET') {
        if (!(await requirePerm(['view_customers', 'add_funds'], 'customers:read'))) return;
        const customers = await store.listAllCustomersForAdmin(200);
        sendJson(res, 200, { customers });
        return;
      }
      if (!(await requirePerm('add_funds', 'customers:adjust_funds'))) return;
      const body = await readJsonBody(req);
      if (body?.confirmed === false) {
        sendJson(res, 400, { error: 'Explicit confirmation is required before adding or adjusting customer funds.' });
        return;
      }
      const uid = typeof body?.uid === 'string' ? body.uid.trim() : '';
      const amountInr = Number(body?.amountInr);
      const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';
      const idempotencyKey = typeof body?.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '';
      const orderId =
        body?.orderId !== undefined && body?.orderId !== '' && body?.orderId !== null
          ? Number(body.orderId)
          : null;
      const ticketId =
        body?.ticketId !== undefined && body?.ticketId !== '' && body?.ticketId !== null
          ? Number(body.ticketId)
          : null;
      const sessionId =
        typeof body?.sessionId === 'string' && body.sessionId.trim()
          ? body.sessionId.trim()
          : null;
      if (!uid || uid.length > 128) {
        sendJson(res, 400, { error: 'Invalid customer UID.' });
        return;
      }
      if (!idempotencyKey || idempotencyKey.length < 8 || idempotencyKey.length > 128) {
        sendJson(res, 400, { error: 'A unique idempotencyKey (8–128 chars) is required.' });
        return;
      }
      if (!Number.isFinite(amountInr) || amountInr === 0 || Math.abs(amountInr) > 50_000) {
        sendJson(res, 400, { error: 'Adjustment amount must be non-zero between -₹50,000 and +₹50,000.' });
        return;
      }
      const deltaPaise = Math.round(amountInr * 100);
      if (deltaPaise === 0) {
        sendJson(res, 400, { error: 'Adjustment must be at least ₹0.01.' });
        return;
      }
      if (auth.admin.role !== 'owner' && (deltaPaise < 0 || deltaPaise > STAFF_MAX_FUND_ADD_INR * 100)) {
        auditLog('admin_amount_limit_blocked', {
          route: 'customers',
          actorEmail: auth.admin.email,
          amountInr,
        });
        sendJson(res, 403, {
          error: `Admins can only add up to ₹${STAFF_MAX_FUND_ADD_INR} at a time. Only the owner can add more than ₹${STAFF_MAX_FUND_ADD_INR} or deduct funds.`,
        });
        return;
      }
      if (reason.length < 3 || reason.length > 200) {
        sendJson(res, 400, { error: 'Provide an adjustment reason (3–200 characters).' });
        return;
      }
      const otpOk = await requireVerifiedAdminOtp({
        store,
        res,
        actorEmail: auth.admin.email,
        purpose: 'add_funds',
        actionHash: computeOtpActionHash({ purpose: 'add_funds', uid, deltaPaise }),
        challengeIdRaw: body?.otpChallengeId,
        otpCodeRaw: body?.otpCode,
      });
      if (!otpOk) return;
      const adjusted = await store.applyManualAdjustmentAtomic({
        uid,
        deltaPaise,
        reason,
        actorEmail: auth.admin.email,
        idempotencyKey,
        orderId: orderId && Number.isSafeInteger(orderId) && orderId > 0 ? orderId : null,
        ticketId: ticketId && Number.isSafeInteger(ticketId) && ticketId > 0 ? ticketId : null,
        sessionId,
      });
      if (adjusted.duplicate) {
        sendJson(res, 409, { error: adjusted.error || 'Duplicate adjustment blocked.', duplicate: true });
        return;
      }
      if (!adjusted.ok) {
        sendJson(res, 400, { error: adjusted.error || 'Unable to adjust wallet.' });
        return;
      }
      sendJson(res, 200, {
        ok: true,
        adjustment: adjusted.adjustment,
        balanceInr: adjusted.balancePaise / 100,
      });
      return;
    }

    if (route === 'manual-adjustments' && req.method === 'GET') {
      if (!(await requirePerm(['view_customers', 'add_funds'], 'manual_adjustments:read'))) return;
      const adjustments = await store.listManualAdjustments(150);
      sendJson(res, 200, { adjustments });
      return;
    }

    if (route === 'expenses') {
      if (req.method === 'GET') {
        if (!(await requirePerm(['overview', 'manage_expenses'], 'expenses:read'))) return;
        const expenses = await store.listBusinessExpenses(150);
        sendJson(res, 200, { expenses });
        return;
      }
      if (!(await requirePerm('manage_expenses', 'expenses:create'))) return;
      const body = await readJsonBody(req);
      const category = String(body?.category || 'other') as BusinessExpenseCategory;
      const amountInr = Number(body?.amountInr);
      const description = typeof body?.description === 'string' ? body.description.trim() : '';
      const referenceId =
        typeof body?.referenceId === 'string' ? body.referenceId.trim().slice(0, 120) : null;
      if (!VALID_EXPENSE_CATEGORIES.has(category)) {
        sendJson(res, 400, { error: 'Invalid expense category.' });
        return;
      }
      if (!Number.isFinite(amountInr) || amountInr <= 0 || amountInr > 1_000_000) {
        sendJson(res, 400, { error: 'Expense amount must be between ₹0.01 and ₹10,00,000.' });
        return;
      }
      if (description.length < 3 || description.length > 240) {
        sendJson(res, 400, { error: 'Provide an expense description (3–240 characters).' });
        return;
      }
      const expense = await store.recordBusinessExpense({
        category,
        amountPaise: Math.round(amountInr * 100),
        description,
        referenceId,
        recordedBy: auth.admin.email,
      });
      await store.logAdminAction({
        actorEmail: auth.admin.email,
        action: 'business_expense_recorded',
        targetType: 'business_expense',
        targetId: String(expense.id),
        details: { category: expense.category, amountInr: expense.amountInr },
      });
      sendJson(res, 201, { expense });
      return;
    }

    if (route === 'payments') {
      if (req.method === 'GET') {
        if (!(await requirePerm(['view_payments', 'verify_payments'], 'payments:read'))) return;
        const payments = await store.listAllPaymentsForAdmin(150);
        const telemetry = buildPaymentTelemetrySummary(payments.ledger);
        sendJson(res, 200, {
          ...payments,
          telemetry,
          famgatewayConfigured: Boolean(getFamGatewayConfig()),
          canonicalWebhookUrl: `${getCanonicalAppUrl()}/api/payments/famgateway/webhook`,
        });
        return;
      }

      const body = await readJsonBody(req);
      const action = typeof body?.action === 'string' ? body.action.trim() : '';

      if (action === 'gateway_health') {
        if (!(await requirePerm(['view_payments', 'verify_payments'], 'payments:gateway_health'))) return;
        const selfWebhookUrl = `${getCanonicalAppUrl()}/api/payments/famgateway/webhook`;
        const [gateway, webhook, payments] = await Promise.all([
          probeFamGatewayHealth({ fetchImpl: deps?.fetchImpl }),
          probeWebhookHealth({
            store,
            selfWebhookUrl,
            fetchImpl: deps?.fetchImpl,
          }),
          store.listAllPaymentsForAdmin(200),
        ]);
        const telemetry = buildPaymentTelemetrySummary(payments.ledger);
        const diagnostics = {
          checkedAt: new Date().toISOString(),
          gateway,
          webhook,
          telemetry,
        };
        await store.logAdminAction({
          actorEmail: auth.admin.email,
          action: 'gateway_health_checked',
          targetType: 'payment_gateway',
          targetId: 'famgateway',
          details: {
            gatewayReachable: gateway.reachable,
            apiKeyAccepted: gateway.apiKeyAccepted,
            webhookReachable: webhook.reachable,
            signatureVerified: webhook.signatureVerified,
          },
        });
        sendJson(res, 200, { diagnostics });
        return;
      }

      if (action === 'lookup_order') {
        if (!(await requirePerm(['view_payments', 'verify_payments'], 'payments:lookup_order'))) return;
        const orderId = typeof body?.orderId === 'string' ? body.orderId.trim() : '';
        if (!/^[a-zA-Z0-9_-]{2,128}$/.test(orderId)) {
          sendJson(res, 400, { error: 'Enter a valid FamGateway order ID (2–128 alphanumeric/hyphen/underscore chars).' });
          return;
        }
        const lookup = await lookupFamGatewayOrderForAdmin({
          externalOrderId: orderId,
          store,
          fetchImpl: deps?.fetchImpl,
        });
        await store.logAdminAction({
          actorEmail: auth.admin.email,
          action: 'gateway_order_looked_up',
          targetType: 'payment_order',
          targetId: orderId,
          details: {
            gatewayOk: lookup.gatewayOk,
            gatewayRawStatus: lookup.gatewayRawStatus,
            isPaid: lookup.isPaid,
            matchedSessionId: lookup.matchedSession?.sessionId ?? null,
          },
        });
        sendJson(res, 200, { lookup });
        return;
      }

      if (action === 'recheck_session') {
        if (!(await requirePerm('verify_payments', 'payments:recheck_session'))) return;
        const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : '';
        if (!/^[a-zA-Z0-9_-]{6,64}$/.test(sessionId)) {
          sendJson(res, 400, { error: 'Invalid sessionId.' });
          return;
        }
        const session = await store.getSession(sessionId);
        if (!session) {
          sendJson(res, 404, { error: 'QR session not found.' });
          return;
        }
        const otpOk = await requireVerifiedAdminOtp({
          store,
          res,
          actorEmail: auth.admin.email,
          purpose: 'verify_payment',
          actionHash: computeOtpActionHash({ purpose: 'verify_payment', sessionId }),
          challengeIdRaw: body?.otpChallengeId,
          otpCodeRaw: body?.otpCode,
        });
        if (!otpOk) return;
        const result = await reconcileFamGatewaySession({
          session,
          store,
          source: 'poll',
          fetchImpl: deps?.fetchImpl,
        });
        await store.logAdminAction({
          actorEmail: auth.admin.email,
          action: 'payment_session_rechecked',
          targetType: 'payment_session',
          targetId: sessionId,
          details: {
            outcome: result.outcome,
            gatewayStatus: result.gatewayStatus,
            expectedAmountInr: result.expectedAmountInr,
            paidAmountInr: result.paidAmountInr,
          },
        });
        const refreshed = await store.listAllPaymentsForAdmin(150);
        const telemetry = buildPaymentTelemetrySummary(refreshed.ledger);
        sendJson(res, 200, {
          result,
          sessions: refreshed.sessions,
          ledger: refreshed.ledger,
          telemetry,
        });
        return;
      }

      if (action === 'recheck_all_unpaid') {
        if (!(await requirePerm('verify_payments', 'payments:recheck_all_unpaid'))) return;
        const otpOk = await requireVerifiedAdminOtp({
          store,
          res,
          actorEmail: auth.admin.email,
          purpose: 'verify_all_payments',
          actionHash: computeOtpActionHash({ purpose: 'verify_all_payments' }),
          challengeIdRaw: body?.otpChallengeId,
          otpCodeRaw: body?.otpCode,
        });
        if (!otpOk) return;
        const current = await store.listAllPaymentsForAdmin(150);
        const candidates = current.sessions
          .filter(
            (s) =>
              s.status !== 'paid' &&
              s.status !== 'cancelled' &&
              s.mode === 'famgateway' &&
              Boolean(s.externalOrderId)
          )
          .slice(0, 20);
        const results = [];
        let creditedCount = 0;
        for (const row of candidates) {
          const session = await store.getSession(row.sessionId);
          if (!session || session.status === 'paid' || session.status === 'cancelled') continue;
          const result = await reconcileFamGatewaySession({
            session,
            store,
            source: 'poll',
            fetchImpl: deps?.fetchImpl,
          });
          if (result.outcome === 'credited') creditedCount += 1;
          results.push(result);
        }
        await store.logAdminAction({
          actorEmail: auth.admin.email,
          action: 'payments_batch_rechecked',
          targetType: 'payment_session',
          targetId: 'batch',
          details: { checkedCount: results.length, creditedCount },
        });
        const refreshed = await store.listAllPaymentsForAdmin(150);
        const telemetry = buildPaymentTelemetrySummary(refreshed.ledger);
        sendJson(res, 200, {
          checkedCount: results.length,
          creditedCount,
          results,
          sessions: refreshed.sessions,
          ledger: refreshed.ledger,
          telemetry,
        });
        return;
      }

      if (action === 'cancel_session') {
        if (!(await requirePerm('verify_payments', 'payments:cancel_session'))) return;
        const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : '';
        if (!/^[a-zA-Z0-9_-]{6,64}$/.test(sessionId)) {
          sendJson(res, 400, { error: 'Invalid sessionId.' });
          return;
        }
        const reason =
          typeof body?.reason === 'string' ? body.reason.trim().slice(0, 200) : undefined;
        const cancelled = await store.cancelPaymentSession({
          sessionId,
          actorEmail: auth.admin.email,
          reason,
        });
        if (!cancelled.ok) {
          sendJson(res, 400, { error: cancelled.error || 'Unable to cancel transaction.' });
          return;
        }
        const refreshed = await store.listAllPaymentsForAdmin(150);
        const telemetry = buildPaymentTelemetrySummary(refreshed.ledger);
        sendJson(res, 200, {
          ok: true,
          status: 'cancelled',
          sessions: refreshed.sessions,
          ledger: refreshed.ledger,
          telemetry,
        });
        return;
      }

      sendJson(res, 400, { error: 'Unsupported admin payment action.' });
      return;
    }

    if (route === 'tickets') {
      if (!(await requirePerm('tickets', 'tickets'))) return;
      if (req.method === 'GET') {
        const tickets = await store.listAllTicketsForAdmin(150);
        sendJson(res, 200, { tickets });
        return;
      }
      const body = await readJsonBody(req);
      const action = typeof body?.action === 'string' ? body.action.trim() : 'reply';
      const ticketId = Number(body?.ticketId);
      if (!Number.isSafeInteger(ticketId) || ticketId <= 0) {
        sendJson(res, 400, { error: 'Invalid ticketId.' });
        return;
      }

      if (action === 'details') {
        const all = await store.listAllTicketsForAdmin(200);
        const ticket = all.find((t) => t.id === ticketId);
        if (!ticket) {
          sendJson(res, 404, { error: 'Ticket not found.' });
          return;
        }
        const wallet = await store.getWalletSummary(ticket.uid);
        const parsedOrderId = ticket.orderId ? Number(ticket.orderId.replace(/[^0-9]/g, '')) : NaN;
        const linkedOrder =
          Number.isSafeInteger(parsedOrderId) && parsedOrderId > 0
            ? await store.getOrderByIdForAdmin(parsedOrderId)
            : null;
        const orderHistory = linkedOrder ? await store.listOrderHistoryForAdmin(linkedOrder.id) : [];
        sendJson(res, 200, {
          ticket,
          wallet: {
            uid: wallet.uid,
            balanceInr: wallet.balanceInr,
            spentInr: wallet.spentInr,
            totalDepositedInr: wallet.totalDepositedInr,
            totalOrders: wallet.totalOrders,
          },
          linkedOrder,
          orderHistory,
        });
        return;
      }

      if (action === 'internal_note') {
        const text = typeof body?.text === 'string' ? body.text.trim() : '';
        if (!text || text.length > 2000) {
          sendJson(res, 400, { error: 'Internal note must be between 1 and 2000 characters.' });
          return;
        }
        const updated = await store.adminAddTicketInternalNote({
          ticketId,
          text,
          actorEmail: auth.admin.email,
        });
        if (!updated) {
          sendJson(res, 404, { error: 'Ticket not found.' });
          return;
        }
        sendJson(res, 200, { ticket: updated });
        return;
      }

      if (action === 'close') {
        const closed = await store.adminCloseTicket({
          ticketId,
          actorEmail: auth.admin.email,
        });
        if (!closed) {
          sendJson(res, 404, { error: 'Ticket not found.' });
          return;
        }
        sendJson(res, 200, { ticket: closed });
        return;
      }

      if (action === 'delete') {
        const deleted = await store.adminDeleteTicket({
          ticketId,
          actorEmail: auth.admin.email,
        });
        if (!deleted) {
          sendJson(res, 404, { error: 'Ticket not found.' });
          return;
        }
        sendJson(res, 200, { ok: true, ticketId });
        return;
      }

      const text = typeof body?.text === 'string' ? body.text.trim() : '';
      const status = typeof body?.status === 'string' ? (body.status as SupportTicket['status']) : undefined;
      if (!text || text.length > 2000) {
        sendJson(res, 400, { error: 'Reply must be between 1 and 2000 characters.' });
        return;
      }
      if (status && !VALID_TICKET_STATUSES.has(status)) {
        sendJson(res, 400, { error: 'Invalid ticket status.' });
        return;
      }
      const updated = await store.adminReplyTicket({
        ticketId,
        text,
        status,
        actorEmail: auth.admin.email,
      });
      if (updated === 'locked') {
        sendJson(res, 400, { error: 'Ticket is already closed and locked.' });
        return;
      }
      if (!updated) {
        sendJson(res, 404, { error: 'Ticket not found.' });
        return;
      }
      sendJson(res, 200, { ticket: updated });
      return;
    }

    if (route === 'inquiries') {
      if (!(await requirePerm('tickets', 'inquiries'))) return;
      if (req.method === 'GET') {
        const inquiries = await store.listContactInquiries();
        sendJson(res, 200, { inquiries });
        return;
      }
      const body = await readJsonBody(req);
      const inquiryId = Number(body?.inquiryId);
      const status = typeof body?.status === 'string' ? (body.status as ContactInquiry['status']) : undefined;
      const adminNote = typeof body?.adminNote === 'string' ? body.adminNote.trim().slice(0, 1000) : undefined;
      if (!Number.isSafeInteger(inquiryId) || inquiryId <= 0) {
        sendJson(res, 400, { error: 'Invalid inquiryId.' });
        return;
      }
      if (status && !VALID_INQUIRY_STATUSES.has(status)) {
        sendJson(res, 400, { error: 'Invalid inquiry status.' });
        return;
      }
      const updated = await store.updateContactInquiry(inquiryId, { status, adminNote });
      if (!updated) {
        sendJson(res, 404, { error: 'Contact inquiry not found.' });
        return;
      }
      await store.logAdminAction({
        actorEmail: auth.admin.email,
        action: 'inquiry_admin_update',
        targetType: 'contact_inquiry',
        targetId: String(inquiryId),
        details: { status: updated.status },
      });
      sendJson(res, 200, { inquiry: updated });
      return;
    }

    if (route === 'catalog') {
      if (!(await requirePerm('catalog', 'catalog'))) return;
      if (req.method === 'GET') {
        const services = await store.listCatalogServices({ activeOnly: false });
        sendJson(res, 200, {
          services,
          fxRates: {
            USD: getExchangeRateToInr('USD'),
            EUR: getExchangeRateToInr('EUR'),
          },
        });
        return;
      }
      const body = await readJsonBody(req);
      const action = typeof body?.action === 'string' ? body.action.trim() : 'upsert';
      if (action === 'toggle_active') {
        const serviceId = Number(body?.serviceId);
        if (!Number.isSafeInteger(serviceId) || serviceId <= 0) {
          sendJson(res, 400, { error: 'Invalid serviceId.' });
          return;
        }
        const existing = await store.getCatalogService(serviceId);
        if (!existing) {
          sendJson(res, 404, { error: 'Service not found.' });
          return;
        }
        const nextActive = Boolean(body?.isActive);
        if (nextActive && existing.serviceKind === 'legacy_restricted') {
          sendJson(res, 400, {
            error:
              'Legacy restricted services cannot be activated. Only legitimate ad_campaign or traffic services can be sold.',
          });
          return;
        }
        const saved = await store.upsertCatalogService({
          serviceId: existing.id,
          providerServiceId: existing.providerServiceId ?? null,
          providerName: existing.providerName ?? 'luvsmm',
          providerCurrency: existing.providerCurrency ?? 'USD',
          platform: existing.platform,
          category: existing.category,
          name: existing.name,
          type: existing.type,
          serviceKind: existing.serviceKind ?? 'ad_campaign',
          providerRatePer1kInr: existing.providerRatePer1kInr ?? existing.ratePer1kInr,
          ratePer1kInr: existing.ratePer1kInr,
          markupPercent: existing.markupPercent ?? 25,
          min: existing.min,
          max: existing.max,
          avgTime: existing.avgTime,
          startTime: existing.startTime,
          speed: existing.speed,
          refill: existing.refill,
          refillLabel: existing.refillLabel,
          cancel: false,
          dropRate: existing.dropRate,
          description: existing.description,
          isActive: nextActive,
        });
        invalidateCatalogCache();
        await store.logAdminAction({
          actorEmail: auth.admin.email,
          action: nextActive ? 'catalog_enable_service' : 'catalog_disable_service',
          targetType: 'service_catalog',
          targetId: String(saved.id),
          details: { name: saved.name },
        });
        sendJson(res, 200, { service: saved });
        return;
      }

      if (action === 'test_all_services') {
        if (!luvsmmCfg) {
          sendJson(res, 400, { error: 'LuvSMM API key is not configured on the server. Cannot test upstream dispatch.' });
          return;
        }
        const linkRes = validateTargetLink(body?.link);
        if (!linkRes.ok) {
          sendJson(res, 400, { error: linkRes.error });
          return;
        }
        const testLink = linkRes.link;
        const activeServices = await store.listCatalogServices({ activeOnly: true });
        if (activeServices.length === 0) {
          sendJson(res, 400, { error: 'No active catalog services found to test.' });
          return;
        }

        const results: Array<{
          serviceId: number;
          name: string;
          providerServiceId: number | null;
          minQty: number;
          customerRatePer1kInr: number;
          testCostInr: number;
          ok: boolean;
          providerOrderId?: string;
          error?: string;
        }> = [];

        let successCount = 0;
        let failCount = 0;
        let totalTestCostInr = 0;

        for (const svc of activeServices) {
          const providerServiceId = svc.providerServiceId ?? (svc.serviceKind === 'ad_campaign' || svc.serviceKind === 'traffic' ? svc.id : null);
          const minQty = Math.max(1, svc.min || 10);
          const testCostInr = Math.round(((minQty / 1000) * svc.ratePer1kInr) * 100) / 100;

          if (!providerServiceId) {
            results.push({
              serviceId: svc.id,
              name: svc.name,
              providerServiceId: null,
              minQty,
              customerRatePer1kInr: svc.ratePer1kInr,
              testCostInr,
              ok: false,
              error: 'No upstream provider service ID mapped.',
            });
            failCount += 1;
            continue;
          }

          const resUpstream = await submitLuvSmmOrder({
            apiKey: luvsmmCfg.apiKey,
            apiUrl: luvsmmCfg.apiUrl,
            providerServiceId,
            link: testLink,
            quantity: minQty,
            fetchImpl: deps?.fetchImpl,
          });

          if (resUpstream.ok) {
            results.push({
              serviceId: svc.id,
              name: svc.name,
              providerServiceId,
              minQty,
              customerRatePer1kInr: svc.ratePer1kInr,
              testCostInr,
              ok: true,
              providerOrderId: resUpstream.providerOrderId,
            });
            successCount += 1;
            totalTestCostInr += testCostInr;
          } else {
            results.push({
              serviceId: svc.id,
              name: svc.name,
              providerServiceId,
              minQty,
              customerRatePer1kInr: svc.ratePer1kInr,
              testCostInr,
              ok: false,
              error: resUpstream.error,
            });
            failCount += 1;
          }
        }

        await store.logAdminAction({
          actorEmail: auth.admin.email,
          action: 'test_all_services',
          targetType: 'service_catalog',
          targetId: 'all_active',
          details: { link: testLink, testedCount: activeServices.length, successCount, failCount },
        });

        sendJson(res, 200, {
          link: testLink,
          totalTested: activeServices.length,
          successCount,
          failCount,
          totalTestCostInr: Math.round(totalTestCostInr * 100) / 100,
          results,
        });
        return;
      }

      if (action === 'quick_update') {
        const serviceId = Number(body?.serviceId);
        if (!Number.isSafeInteger(serviceId) || serviceId <= 0) {
          sendJson(res, 400, { error: 'Invalid serviceId.' });
          return;
        }
        const existing = await store.getCatalogService(serviceId);
        if (!existing) {
          sendJson(res, 404, { error: 'Service not found.' });
          return;
        }
        const hasProviderId =
          body?.providerServiceId !== undefined;
        const providerServiceId = !hasProviderId
          ? (existing.providerServiceId ?? null)
          : body?.providerServiceId === null || body?.providerServiceId === ''
            ? null
            : Number(body.providerServiceId);
        if (
          providerServiceId !== null &&
          (!Number.isSafeInteger(providerServiceId) || providerServiceId <= 0)
        ) {
          sendJson(res, 400, { error: 'LuvSMM service ID must be a positive integer or empty.' });
          return;
        }

        const providerRatePer1kInr =
          body?.providerRatePer1kInr !== undefined
            ? Number(body.providerRatePer1kInr)
            : (existing.providerRatePer1kInr ?? existing.ratePer1kInr);
        const ratePer1kInr =
          body?.ratePer1kInr !== undefined
            ? Number(body.ratePer1kInr)
            : existing.ratePer1kInr;
        if (
          !Number.isFinite(providerRatePer1kInr) ||
          providerRatePer1kInr < 0 ||
          !Number.isFinite(ratePer1kInr) ||
          ratePer1kInr <= 0
        ) {
          sendJson(res, 400, { error: 'Provide valid wholesale (>= 0) and customer (> 0) rates.' });
          return;
        }

        const computedMarkup =
          providerRatePer1kInr > 0
            ? Math.round(((ratePer1kInr - providerRatePer1kInr) / providerRatePer1kInr) * 100)
            : (existing.markupPercent ?? 0);
        const markupPercent =
          body?.markupPercent !== undefined && Number.isFinite(Number(body.markupPercent))
            ? Math.max(0, Math.min(1000, Math.round(Number(body.markupPercent))))
            : Math.max(0, Math.min(1000, computedMarkup));

        const saved = await store.upsertCatalogService({
          serviceId: existing.id,
          providerServiceId,
          providerName: existing.providerName ?? 'luvsmm',
          providerCurrency: existing.providerCurrency ?? 'USD',
          platform: existing.platform,
          category: existing.category,
          name: existing.name,
          type: existing.type,
          serviceKind: existing.serviceKind ?? 'ad_campaign',
          providerRatePer1kInr,
          ratePer1kInr,
          markupPercent,
          min: existing.min,
          max: existing.max,
          avgTime: existing.avgTime,
          startTime: existing.startTime,
          speed: existing.speed,
          refill: existing.refill,
          refillLabel: existing.refillLabel,
          cancel: false,
          dropRate: existing.dropRate,
          description: existing.description,
          isActive: Boolean(existing.isActive),
        });
        invalidateCatalogCache();
        await store.logAdminAction({
          actorEmail: auth.admin.email,
          action: 'catalog_quick_update_pricing',
          targetType: 'service_catalog',
          targetId: String(saved.id),
          details: {
            providerServiceId: saved.providerServiceId ?? null,
            providerRatePer1kInr: saved.providerRatePer1kInr,
            ratePer1kInr: saved.ratePer1kInr,
            markupPercent: saved.markupPercent,
          },
        });
        sendJson(res, 200, { service: saved });
        return;
      }

      const serviceId = Number(body?.serviceId);
      const name = typeof body?.name === 'string' ? body.name.trim() : '';
      const category = typeof body?.category === 'string' ? body.category.trim() : '';
      const platform = (typeof body?.platform === 'string' ? body.platform.trim() : 'Instagram') as Exclude<
        PlatformKey,
        'All'
      >;
      const providerName =
        typeof body?.providerName === 'string' && body.providerName.trim()
          ? body.providerName.trim().slice(0, 60)
          : 'luvsmm';
      const rawProviderCur =
        typeof body?.providerCurrency === 'string' ? body.providerCurrency.trim().toUpperCase() : 'USD';
      const providerCurrency: ProviderCurrency = VALID_PROVIDER_CURRENCIES.has(rawProviderCur as ProviderCurrency)
        ? (rawProviderCur as ProviderCurrency)
        : 'USD';
      const serviceKind = (typeof body?.serviceKind === 'string' ? body.serviceKind : 'ad_campaign') as ServiceKind;
      const type = (typeof body?.type === 'string' ? body.type : 'Default') as
        | 'Default'
        | 'Custom Comments'
        | 'Drip-feed';
      const providerRatePer1kInr = Number(body?.providerRatePer1kInr ?? 0);
      const ratePer1kInr = Number(body?.ratePer1kInr ?? 0);
      const markupPercent = Math.round(Number(body?.markupPercent ?? 25));
      const min = Math.floor(Number(body?.min ?? 100));
      const max = Math.floor(Number(body?.max ?? 100000));
      const providerServiceId =
        body?.providerServiceId !== undefined && body?.providerServiceId !== null && body?.providerServiceId !== ''
          ? Number(body.providerServiceId)
          : null;

      if (!Number.isSafeInteger(serviceId) || serviceId <= 0) {
        sendJson(res, 400, { error: 'Service ID must be a positive integer.' });
        return;
      }
      if (!name || name.length > 200 || !category || category.length > 160) {
        sendJson(res, 400, { error: 'Provide a valid service name and category.' });
        return;
      }
      if (!VALID_SERVICE_KINDS.has(serviceKind) || !VALID_SERVICE_TYPES.has(type)) {
        sendJson(res, 400, { error: 'Invalid service classification or type.' });
        return;
      }
      if (
        !Number.isFinite(providerRatePer1kInr) ||
        providerRatePer1kInr < 0 ||
        !Number.isFinite(ratePer1kInr) ||
        ratePer1kInr <= 0
      ) {
        sendJson(res, 400, { error: 'Provide valid wholesale and customer rates.' });
        return;
      }
      if (!Number.isSafeInteger(min) || min <= 0 || !Number.isSafeInteger(max) || max < min) {
        sendJson(res, 400, { error: 'Minimum quantity must be positive and <= maximum quantity.' });
        return;
      }
      if (providerServiceId !== null && (!Number.isSafeInteger(providerServiceId) || providerServiceId <= 0)) {
        sendJson(res, 400, { error: 'Provider service ID must be a positive integer.' });
        return;
      }

      const isActive = serviceKind === 'legacy_restricted' ? false : Boolean(body?.isActive);
      const saved = await store.upsertCatalogService({
        serviceId,
        providerServiceId,
        providerName,
        providerCurrency,
        platform,
        category,
        name,
        type,
        serviceKind,
        providerRatePer1kInr,
        ratePer1kInr,
        markupPercent: Math.max(0, Math.min(1000, Number.isFinite(markupPercent) ? markupPercent : 25)),
        min,
        max,
        avgTime: typeof body?.avgTime === 'string' && body.avgTime.trim() ? body.avgTime.trim().slice(0, 60) : '0 - 1 hour',
        startTime:
          typeof body?.startTime === 'string' && body.startTime.trim() ? body.startTime.trim().slice(0, 60) : '0 - 1 hour',
        speed: typeof body?.speed === 'string' && body.speed.trim() ? body.speed.trim().slice(0, 60) : 'Automated',
        refill: Boolean(body?.refill),
        refillLabel:
          typeof body?.refillLabel === 'string' && body.refillLabel.trim()
            ? body.refillLabel.trim().slice(0, 60)
            : 'Guaranteed Delivery',
        cancel: false,
        dropRate: typeof body?.dropRate === 'string' && body.dropRate.trim() ? body.dropRate.trim().slice(0, 24) : '0%',
        description:
          typeof body?.description === 'string'
            ? body.description.trim().slice(0, 1000)
            : 'Managed advertising & creator promotion campaign.',
        isActive,
        autoBatchEnabled: Boolean(body?.autoBatchEnabled),
        batchSize:
          body?.batchSize !== undefined && body?.batchSize !== null && body?.batchSize !== ''
            ? Math.max(1, Math.floor(Number(body.batchSize)))
            : null,
        batchIntervalMinutes:
          body?.batchIntervalMinutes !== undefined &&
          body?.batchIntervalMinutes !== null &&
          body?.batchIntervalMinutes !== ''
            ? Math.max(1, Math.min(1440, Math.floor(Number(body.batchIntervalMinutes))))
            : null,
        batchJitterPercent:
          body?.batchJitterPercent !== undefined && body?.batchJitterPercent !== ''
            ? Math.max(0, Math.min(40, Math.round(Number(body.batchJitterPercent))))
            : 0,
        batchMinQuantity:
          body?.batchMinQuantity !== undefined &&
          body?.batchMinQuantity !== null &&
          body?.batchMinQuantity !== ''
            ? Math.max(1, Math.min(min, Math.floor(Number(body.batchMinQuantity))))
            : null,
      });
      invalidateCatalogCache();
      await store.logAdminAction({
        actorEmail: auth.admin.email,
        action: 'catalog_upsert_service',
        targetType: 'service_catalog',
        targetId: String(saved.id),
        details: {
          name: saved.name,
          providerName: saved.providerName,
          providerCurrency: saved.providerCurrency,
          providerServiceId: saved.providerServiceId ?? null,
          ratePer1kInr: saved.ratePer1kInr,
          isActive: saved.isActive,
        },
      });
      sendJson(res, 200, { service: saved });
      return;
    }

    if ((route === 'provider' || route === 'luvsmm') && req.method === 'GET') {
      if (!luvsmmCfg) {
        sendJson(res, 200, { configured: false, balance: null, services: [] });
        return;
      }
      const op = String(
        (Array.isArray(req.query?.op) ? req.query?.op[0] : req.query?.op) || 'balance'
      ).toLowerCase();
      if (op === 'services') {
        const svcs = await fetchLuvSmmServices({
          apiKey: luvsmmCfg.apiKey,
          apiUrl: luvsmmCfg.apiUrl,
          fetchImpl: deps?.fetchImpl,
        });
        if (!svcs.ok) {
          sendJson(res, 502, { configured: true, error: svcs.error });
          return;
        }
        sendJson(res, 200, { configured: true, services: svcs.services });
        return;
      }
      const bal = await fetchLuvSmmBalance({
        apiKey: luvsmmCfg.apiKey,
        apiUrl: luvsmmCfg.apiUrl,
        fetchImpl: deps?.fetchImpl,
      });
      if (!bal.ok) {
        sendJson(res, 502, { configured: true, error: bal.error });
        return;
      }
      sendJson(res, 200, { configured: true, balance: bal.balance, currency: bal.currency });
      return;
    }

    if (route === 'staff') {
      if (req.method === 'GET') {
        if (!(await requirePerm('view_staff', 'staff:read'))) return;
        const staff = await store.listAdminStaff();
        sendJson(res, 200, { staff, ownerEmail: getAdminOwnerEmail() });
        return;
      }
      if (auth.admin.role !== 'owner') {
        sendJson(res, 403, { error: 'Only the primary owner can add or modify admin staff.' });
        return;
      }
      const body = await readJsonBody(req);
      const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
      const active = body?.active !== undefined ? Boolean(body.active) : true;
      if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
        sendJson(res, 400, { error: 'Enter a valid staff Google email address.' });
        return;
      }
      if (email === getAdminOwnerEmail()) {
        sendJson(res, 400, { error: 'Owner email is always active via server configuration.' });
        return;
      }

      let otpEmailArg: string | null | undefined = undefined;
      if (body && Object.prototype.hasOwnProperty.call(body, 'otpEmail')) {
        const rawOtpEmail = typeof body.otpEmail === 'string' ? body.otpEmail.trim().toLowerCase() : '';
        if (!rawOtpEmail) {
          otpEmailArg = null;
        } else if (rawOtpEmail.length > 254 || !EMAIL_RE.test(rawOtpEmail)) {
          sendJson(res, 400, { error: 'Enter a valid Gmail address for OTP delivery (or leave blank to use login email).' });
          return;
        } else {
          otpEmailArg = rawOtpEmail;
        }
      }

      let permissionsArg: AdminPermission[] | null | undefined = undefined;
      if (body && Object.prototype.hasOwnProperty.call(body, 'permissions')) {
        if (!Array.isArray(body.permissions)) {
          sendJson(res, 400, { error: 'Permissions must be a list.' });
          return;
        }
        const cleaned = sanitizeAdminPermissions(body.permissions);
        if (active && cleaned.length === 0) {
          sendJson(res, 400, { error: 'Select at least one permission for this admin account.' });
          return;
        }
        permissionsArg = cleaned;
      }

      const member = await store.upsertAdminStaff({
        email,
        role: 'staff',
        active,
        otpEmail: otpEmailArg,
        permissions: permissionsArg,
        addedBy: auth.admin.email,
      });
      await store.logAdminAction({
        actorEmail: auth.admin.email,
        action:
          permissionsArg !== undefined || otpEmailArg !== undefined
            ? active
              ? 'admin_staff_updated'
              : 'admin_staff_disabled'
            : active
              ? 'admin_staff_enabled'
              : 'admin_staff_disabled',
        targetType: 'admin_staff',
        targetId: member.email,
        details: {
          active: member.active,
          ...(member.otpEmail ? { otpEmailMasked: maskEmail(member.otpEmail) } : {}),
          ...(Array.isArray(member.permissions) ? { permissions: member.permissions } : {}),
        },
      });
      sendJson(res, 200, { member });
      return;
    }

    if (route === 'audit-logs' && req.method === 'GET') {
      if (!(await requirePerm('view_staff', 'audit_logs:read'))) return;
      const logs = await store.listAdminAuditLogs(150);
      sendJson(res, 200, { logs });
      return;
    }

    sendJson(res, 404, { error: 'Admin endpoint not found.' });
  } catch (err) {
    const pgCode =
      err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string'
        ? (err as { code: string }).code
        : undefined;
    auditLog('admin_route_failed', { route, ...(pgCode ? { pgCode } : {}) });
    if (pgCode === '42P01' || pgCode === '42703') {
      sendJson(res, 503, {
        error: 'Database schema update required. Run the latest db/neon/schema.sql in Neon SQL Editor.',
      });
      return;
    }
    if (pgCode === '23514') {
      sendJson(res, 400, {
        error: 'Database constraint rejected this value. Re-run the latest db/neon/schema.sql in Neon SQL Editor.',
      });
      return;
    }
    if (pgCode === '23505') {
      sendJson(res, 409, { error: 'Duplicate record conflict. Please refresh and try again.' });
      return;
    }
    sendJson(res, 503, { error: 'Admin operation failed right now.' });
  }
}
