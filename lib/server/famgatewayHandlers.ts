import crypto from 'node:crypto';
import {
  buildUpiDeepLink,
  calculateDepositBonusInr,
  evaluateFamGatewayStatusPayload,
  inrToPaise,
  MAX_DEPOSIT_INR,
  MIN_DEPOSIT_INR,
  parseFamGatewayOrderResponse,
  QR_SESSION_TTL_SECONDS,
  validateDepositAmountInr,
  type FamGatewayStatusCheckResult,
} from '../../src/utils/paymentLogic.ts';
import {
  getPaymentStore,
  isDatabaseConfigured,
  isProductionDatabaseMissing,
  type PaymentStore,
  type QrSessionRecord,
} from './paymentStore.ts';
import {
  auditLog,
  enforceRateLimit,
  getDirectUpiConfig,
  getFamGatewayConfig,
  getSingleHeader,
  isAllowedBrowserOrigin,
  isAppCheckConfigured,
  readJsonBody,
  readRawBodyBuffer,
  recordSuspiciousSignal,
  sendJson,
  verifyFirebaseBearerToken,
  verifyHmacSignatureBuffer,
  type ApiRequest,
  type ApiResponse,
} from './security.ts';

export interface ServerVerifyOutcome {
  ok: boolean;
  transientError?: boolean;
  httpStatus?: number;
  result?: FamGatewayStatusCheckResult;
}

/**
 * Performs an independent server-to-server call to FamGateway's documented
 * `GET /api/verify-order.php?order_id=<id>` endpoint using `X-Api-Key`.
 */
export async function verifyFamGatewayOrderServerSide(params: {
  baseUrl: string;
  apiKey: string;
  orderId: string;
  expectedPayablePaise: number;
  fetchImpl?: typeof fetch;
}): Promise<ServerVerifyOutcome> {
  const fetchFn = params.fetchImpl ?? fetch;
  try {
    const verifyUrl = `${params.baseUrl}/api/verify-order.php?order_id=${encodeURIComponent(params.orderId)}`;
    const resp = await fetchFn(verifyUrl, {
      method: 'GET',
      headers: {
        'X-Api-Key': params.apiKey,
        Authorization: `Bearer ${params.apiKey}`,
      },
      signal: AbortSignal.timeout(10000),
    });

    if (!resp.ok) {
      const transient = resp.status >= 500 || resp.status === 429 || resp.status === 408;
      return { ok: false, transientError: transient, httpStatus: resp.status };
    }

    let rawJson: unknown;
    try {
      rawJson = await resp.json();
    } catch {
      return { ok: false, transientError: true, httpStatus: 502 };
    }

    const result = evaluateFamGatewayStatusPayload(rawJson, {
      expectedPayablePaise: params.expectedPayablePaise,
      expectedOrderId: params.orderId,
    });
    return { ok: true, result };
  } catch {
    return { ok: false, transientError: true, httpStatus: 502 };
  }
}

export function handleHealth(req: ApiRequest, res: ApiResponse): void {
  if (req.method && req.method !== 'GET') {
    sendJson(res, 405, { error: 'Method not allowed.' });
    return;
  }
  if (!enforceRateLimit(req, res, 'health', 120, 60_000)) return;
  sendJson(res, 200, { status: 'ok', uptimeSeconds: Math.floor(process.uptime()) });
}

export function handlePaymentsConfig(req: ApiRequest, res: ApiResponse, store: PaymentStore = getPaymentStore()): void {
  if (req.method && req.method !== 'GET') {
    sendJson(res, 405, { error: 'Method not allowed.' });
    return;
  }
  if (!enforceRateLimit(req, res, 'pay_config', 60, 60_000)) return;
  const fg = getFamGatewayConfig();
  const upi = getDirectUpiConfig();
  const qrMode = fg ? 'famgateway' : upi ? 'direct_upi' : 'unconfigured';
  sendJson(res, 200, {
    famgatewayConfigured: Boolean(fg),
    databaseConfigured: isDatabaseConfigured(),
    upiConfigured: Boolean(upi),
    appCheckConfigured: isAppCheckConfigured(),
    authVerificationMode: 'jwks_rs256_no_revocation',
    walletPersistenceMode: store.persistenceMode,
    durableWalletPersistence: store.durable,
    qrMode,
    qrTtlSeconds: QR_SESSION_TTL_SECONDS,
    provider: fg ? 'famgateway' : upi ? 'direct_upi' : 'unconfigured',
    currency: 'INR',
    minAmountInr: MIN_DEPOSIT_INR,
    maxAmountInr: MAX_DEPOSIT_INR,
  });
}

export async function handleCreateQrOrder(
  req: ApiRequest,
  res: ApiResponse,
  deps?: { store?: PaymentStore; fetchImpl?: typeof fetch; verifyUser?: typeof verifyFirebaseBearerToken }
): Promise<void> {
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method not allowed.' });
    return;
  }
  if (!isAllowedBrowserOrigin(req)) {
    auditLog('origin_rejected', { route: 'qr_create' });
    sendJson(res, 403, { error: 'Cross-origin payment request blocked.' });
    return;
  }
  if (!enforceRateLimit(req, res, 'qr_create', 10, 60_000)) return;

  if (!deps?.store && isProductionDatabaseMissing()) {
    auditLog('database_missing_blocked', { route: 'qr_create' });
    sendJson(res, 503, { error: 'Payment database is not configured. Set DATABASE_URL on the server.' });
    return;
  }

  const fg = getFamGatewayConfig();
  const upi = getDirectUpiConfig();
  if (!fg && !upi) {
    sendJson(res, 503, {
      error:
        'FamGateway is not configured yet. Add FAMGATEWAY_API_KEY in server environment variables for automatic UPI QR balance credits.',
    });
    return;
  }

  const verifyUserFn = deps?.verifyUser ?? verifyFirebaseBearerToken;
  const user = await verifyUserFn(req);
  if (!user) {
    auditLog('auth_rejected', { route: 'qr_create' });
    sendJson(res, 401, { error: 'Please sign in with Google to generate a payment QR code.' });
    return;
  }
  if (!enforceRateLimit(req, res, 'qr_create_user', 8, 60_000, user.uid)) return;

  const body = await readJsonBody(req);
  if (!body) {
    sendJson(res, 400, { error: 'Invalid JSON request body.' });
    return;
  }

  const rawAmount = Number(body.amountInr);
  const validation = validateDepositAmountInr(rawAmount);
  if (!validation.valid) {
    sendJson(res, 400, { error: validation.error || 'Invalid deposit amount.' });
    return;
  }

  const store = deps?.store ?? getPaymentStore();
  const fetchFn = deps?.fetchImpl ?? fetch;
  const breakdown = calculateDepositBonusInr(rawAmount);
  const amountPaise = inrToPaise(breakdown.amountInr);
  const bonusPaise = inrToPaise(breakdown.bonusInr);
  const totalCreditPaise = inrToPaise(breakdown.totalCreditInr);
  const nowMs = Date.now();
  const expiresAt = nowMs + QR_SESSION_TTL_SECONDS * 1000;
  const sessionId = `QR${nowMs.toString(36).toUpperCase()}${crypto.randomBytes(8).toString('hex').toUpperCase()}`;

  if (fg) {
    try {
      const customerName = (user.email.split('@')[0] || 'PulseSMM User').slice(0, 60);
      const fgResp = await fetchFn(`${fg.baseUrl}/api/create-order`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Api-Key': fg.apiKey,
        },
        body: JSON.stringify({
          amount: breakdown.amountInr,
          customer_name: customerName,
          note: `PulseSMM ${sessionId}`,
        }),
        signal: AbortSignal.timeout(10000),
      });

      if (!fgResp.ok) {
        auditLog('gateway_create_order_failed', { provider: 'famgateway', httpStatus: fgResp.status });
        sendJson(res, 502, { error: 'Could not create payment QR order with FamGateway.' });
        return;
      }

      const rawJson = (await fgResp.json()) as unknown;
      const parsed = parseFamGatewayOrderResponse(rawJson, breakdown.amountInr);
      if (!parsed || (!parsed.qrUrl && !parsed.upiIntent && !parsed.checkoutUrl)) {
        sendJson(res, 502, { error: 'FamGateway returned an incomplete QR order response.' });
        return;
      }

      const record: QrSessionRecord = {
        sessionId,
        uid: user.uid,
        email: user.email,
        mode: 'famgateway',
        externalOrderId: parsed.orderId,
        payableAmountInr: parsed.payableAmountInr,
        payableAmountPaise: parsed.payableAmountPaise,
        amountInr: breakdown.amountInr,
        amountPaise,
        bonusRate: breakdown.bonusRate,
        bonusInr: breakdown.bonusInr,
        bonusPaise,
        totalCreditInr: breakdown.totalCreditInr,
        totalCreditPaise,
        status: 'pending',
        createdAt: nowMs,
        expiresAt,
      };
      try {
        await store.saveSession(record);
      } catch {
        auditLog('database_write_failed', { route: 'qr_create' });
        sendJson(res, 503, { error: 'Unable to save payment session right now. Please try again.' });
        return;
      }

      sendJson(res, 200, {
        sessionId,
        mode: 'famgateway',
        qrImageUrl: parsed.qrUrl,
        upiDeepLink: parsed.upiIntent,
        checkoutUrl: parsed.checkoutUrl,
        payableAmountInr: parsed.payableAmountInr,
        payableAmountPaise: parsed.payableAmountPaise,
        amountInr: breakdown.amountInr,
        bonusRate: breakdown.bonusRate,
        bonusInr: breakdown.bonusInr,
        totalCreditInr: breakdown.totalCreditInr,
        expiresAt: record.expiresAt,
      });
      return;
    } catch {
      auditLog('gateway_create_order_error', { provider: 'famgateway' });
      sendJson(res, 502, { error: 'FamGateway is temporarily unreachable. Please try again.' });
      return;
    }
  }

  // Direct UPI fallback (honest UTR review — never auto-credits without bank verification)
  const upiDeepLink = buildUpiDeepLink({
    upiId: upi!.upiId,
    payeeName: upi!.payeeName,
    amountInr: breakdown.amountInr,
    note: `PulseSMM ${sessionId}`,
    refId: sessionId,
  });

  const record: QrSessionRecord = {
    sessionId,
    uid: user.uid,
    email: user.email,
    mode: 'direct_upi',
    payableAmountInr: breakdown.amountInr,
    payableAmountPaise: amountPaise,
    amountInr: breakdown.amountInr,
    amountPaise,
    bonusRate: breakdown.bonusRate,
    bonusInr: breakdown.bonusInr,
    bonusPaise,
    totalCreditInr: breakdown.totalCreditInr,
    totalCreditPaise,
    status: 'pending',
    createdAt: nowMs,
    expiresAt,
  };
  await store.saveSession(record);
  auditLog('qr_created', { mode: 'direct_upi', amountPaise });

  sendJson(res, 200, {
    sessionId,
    mode: 'direct_upi',
    upiDeepLink,
    payeeName: upi!.payeeName,
    payableAmountInr: breakdown.amountInr,
    amountInr: breakdown.amountInr,
    bonusRate: breakdown.bonusRate,
    bonusInr: breakdown.bonusInr,
    totalCreditInr: breakdown.totalCreditInr,
    expiresAt,
  });
}

export async function handleCheckQrStatus(
  req: ApiRequest,
  res: ApiResponse,
  sessionIdParam: string,
  deps?: { store?: PaymentStore; fetchImpl?: typeof fetch; verifyUser?: typeof verifyFirebaseBearerToken }
): Promise<void> {
  if (req.method !== 'GET') {
    sendJson(res, 405, { error: 'Method not allowed.' });
    return;
  }
  if (!enforceRateLimit(req, res, 'qr_status', 35, 60_000)) return;

  const sessionId = sessionIdParam.trim();
  if (!/^[a-zA-Z0-9_-]{6,64}$/.test(sessionId)) {
    sendJson(res, 400, { error: 'Invalid QR session ID.' });
    return;
  }

  const verifyUserFn = deps?.verifyUser ?? verifyFirebaseBearerToken;
  const user = await verifyUserFn(req);
  if (!user) {
    auditLog('auth_rejected', { route: 'qr_status' });
    sendJson(res, 401, { error: 'Authentication required to check payment status.' });
    return;
  }
  if (!enforceRateLimit(req, res, 'qr_status_user', 30, 60_000, user.uid)) return;

  if (!deps?.store && isProductionDatabaseMissing()) {
    auditLog('database_missing_blocked', { route: 'qr_status' });
    sendJson(res, 503, { error: 'Payment database is not configured.' });
    return;
  }

  const store = deps?.store ?? getPaymentStore();
  let session: QrSessionRecord | null;
  try {
    session = await store.getSession(sessionId);
  } catch {
    auditLog('database_read_failed', { route: 'qr_status' });
    sendJson(res, 503, { error: 'Payment database temporarily unavailable.' });
    return;
  }
  if (!session) {
    sendJson(res, 404, { error: 'QR session not found or expired.' });
    return;
  }
  if (session.uid !== user.uid) {
    auditLog('session_ownership_denied', { route: 'qr_status' });
    sendJson(res, 403, { error: 'This QR session belongs to a different account.' });
    return;
  }

  if (session.status === 'paid') {
    const wallet = await store.getWalletSummary(user.uid);
    sendJson(res, 200, {
      status: 'paid',
      alreadyCredited: true,
      paymentId: session.paymentRef,
      amountInr: session.amountInr,
      bonusRate: session.bonusRate,
      bonusInr: session.bonusInr,
      totalCreditInr: session.totalCreditInr,
      serverBalanceInr: wallet.balanceInr,
      persistenceMode: wallet.persistenceMode,
    });
    return;
  }

  const remainingSeconds = Math.max(0, Math.floor((session.expiresAt - Date.now()) / 1000));
  if (remainingSeconds <= 0) {
    await store.markSessionExpired(sessionId);
    sendJson(res, 200, { status: 'expired', remainingSeconds: 0 });
    return;
  }

  if (session.mode === 'famgateway' && session.externalOrderId) {
    const fg = getFamGatewayConfig();
    if (!fg) {
      sendJson(res, 503, { error: 'FamGateway is not configured on this server.' });
      return;
    }

    const verifyOutcome = await verifyFamGatewayOrderServerSide({
      baseUrl: fg.baseUrl,
      apiKey: fg.apiKey,
      orderId: session.externalOrderId,
      expectedPayablePaise: session.payableAmountPaise,
      fetchImpl: deps?.fetchImpl,
    });

    if (!verifyOutcome.ok || !verifyOutcome.result) {
      const status = verifyOutcome.httpStatus ?? 502;
      auditLog('gateway_verify_error', { provider: 'famgateway', httpStatus: status, source: 'poll' });
      sendJson(res, 200, {
        status: 'pending',
        remainingSeconds,
        gatewayStatus: verifyOutcome.transientError ? 'gateway_unavailable' : `http_${status}`,
        gatewayMessage:
          status === 401 || status === 403
            ? 'FamGateway rejected the API key. Double-check FAMGATEWAY_API_KEY in server settings.'
            : status === 429
              ? 'FamGateway rate limit reached — retrying automatically.'
              : 'Temporary issue checking FamGateway — retrying automatically.',
      });
      return;
    }

    const result = verifyOutcome.result;
    if (result.currencyMismatch) {
      auditLog('currency_mismatch_blocked', { provider: 'famgateway', source: 'poll' });
      recordSuspiciousSignal(req, 'currency_mismatch_blocked', session.uid);
      sendJson(res, 200, {
        status: 'pending',
        remainingSeconds,
        gatewayStatus: 'currency_mismatch',
        gatewayMessage: 'Payment currency mismatch detected. Contact support.',
      });
      return;
    }
    if (result.orderIdMismatch) {
      auditLog('order_id_mismatch_blocked', { provider: 'famgateway', source: 'poll' });
      recordSuspiciousSignal(req, 'order_id_mismatch_blocked', session.uid);
      sendJson(res, 200, {
        status: 'pending',
        remainingSeconds,
        gatewayStatus: 'order_id_mismatch',
        gatewayMessage: 'Payment order mismatch detected. Contact support.',
      });
      return;
    }
    if (result.amountMismatch || (result.amountMissing && !result.isPending && !result.isExpired && !result.isFailed)) {
      auditLog('amount_mismatch_blocked', {
        provider: 'famgateway',
        source: 'poll',
        amountMissing: result.amountMissing,
      });
      recordSuspiciousSignal(req, 'amount_mismatch_blocked', session.uid);
      sendJson(res, 200, {
        status: 'pending',
        remainingSeconds,
        gatewayStatus: result.amountMissing ? 'amount_missing' : 'amount_mismatch',
        gatewayMessage: 'Paid amount did not match the exact invoice amount. Contact support.',
      });
      return;
    }
    if (result.isExpired || result.isFailed) {
      await store.markSessionExpired(session.sessionId);
      sendJson(res, 200, { status: 'expired', remainingSeconds: 0 });
      return;
    }
    if (result.missingTxnRef) {
      auditLog('missing_txn_ref_blocked', { provider: 'famgateway', source: 'poll' });
      sendJson(res, 200, {
        status: 'pending',
        remainingSeconds,
        gatewayStatus: 'awaiting_utr',
        gatewayMessage: 'Waiting for bank transaction reference confirmation from FamGateway.',
      });
      return;
    }
    if (result.isPaid && result.paymentRef && result.paidAmountPaise !== null) {
      let credit;
      try {
        credit = await store.applyServerVerifiedCreditAtomic({
          sessionId: session.sessionId,
          gatewayOrderId: session.externalOrderId,
          transactionReference: result.paymentRef,
          verifiedAmountPaise: result.paidAmountPaise,
          currency: 'INR',
          source: 'poll',
        });
      } catch {
        auditLog('database_tx_failed', { provider: 'famgateway', source: 'poll' });
        sendJson(res, 503, { error: 'Database temporarily unavailable. Payment verification will retry.' });
        return;
      }
      if (credit.outcome === 'credited' || credit.outcome === 'duplicate') {
        if (credit.outcome === 'credited') {
          auditLog('qr_paid', {
            provider: 'famgateway',
            amountPaise: session.payableAmountPaise,
            currency: 'INR',
            source: 'poll',
          });
        }
        sendJson(res, 200, {
          status: 'paid',
          alreadyCredited: credit.outcome === 'duplicate',
          paymentId: credit.session?.paymentRef ?? result.paymentRef,
          amountInr: session.amountInr,
          bonusRate: session.bonusRate,
          bonusInr: session.bonusInr,
          totalCreditInr: session.totalCreditInr,
          serverBalanceInr: (credit.balancePaise ?? 0) / 100,
          persistenceMode: store.persistenceMode,
        });
        return;
      }
      auditLog('credit_rejected', { provider: 'famgateway', source: 'poll', reason: credit.reason });
      sendJson(res, 200, {
        status: 'pending',
        remainingSeconds,
        gatewayStatus: 'verification_rejected',
      });
      return;
    }

    sendJson(res, 200, {
      status: 'pending',
      remainingSeconds,
      gatewayStatus: result.rawStatus,
    });
    return;
  }

  sendJson(res, 200, { status: 'pending', remainingSeconds });
}

/**
 * Official FamGateway webhook handler (https://famgateway.in/docs/webhooks.php):
 * - Header: `X-FamGateway-Signature` (HMAC-SHA256 hex digest of exact raw body bytes)
 * - Secret: merchant `FAMGATEWAY_API_KEY` directly (no separate webhook secret)
 * - Always re-verifies payment server-to-server via `GET /api/verify-order.php` before crediting
 * - Returns 502/503 on transient upstream errors so FamGateway retries cleanly
 */
export async function handleFamGatewayWebhook(
  req: ApiRequest,
  res: ApiResponse,
  deps?: { store?: PaymentStore; fetchImpl?: typeof fetch }
): Promise<void> {
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method not allowed.' });
    return;
  }
  if (!enforceRateLimit(req, res, 'fg_webhook', 60, 60_000)) return;

  const fg = getFamGatewayConfig();
  if (!fg) {
    sendJson(res, 503, { error: 'Webhook handler is not configured.' });
    return;
  }

  const rawBody = await readRawBodyBuffer(req, 65536);
  const signatureHeader = getSingleHeader(req, 'x-famgateway-signature');
  if (
    !rawBody ||
    rawBody.length === 0 ||
    !signatureHeader ||
    !verifyHmacSignatureBuffer(rawBody, signatureHeader, fg.apiKey)
  ) {
    auditLog('webhook_signature_rejected', { provider: 'famgateway' });
    recordSuspiciousSignal(req, 'webhook_signature_rejected');
    sendJson(res, 401, { error: 'Invalid webhook signature.' });
    return;
  }

  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(rawBody.toString('utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      sendJson(res, 400, { error: 'Invalid webhook JSON payload.' });
      return;
    }
    body = parsed as Record<string, unknown>;
  } catch {
    sendJson(res, 400, { error: 'Malformed webhook JSON payload.' });
    return;
  }

  const data =
    body.data && typeof body.data === 'object' && !Array.isArray(body.data)
      ? (body.data as Record<string, unknown>)
      : body;
  const externalOrderId = typeof data.order_id === 'string' ? data.order_id.trim() : '';
  if (!externalOrderId || externalOrderId.length > 128) {
    sendJson(res, 400, { error: 'Missing order_id in webhook payload.' });
    return;
  }

  if (!deps?.store && isProductionDatabaseMissing()) {
    auditLog('database_missing_blocked', { route: 'fg_webhook' });
    sendJson(res, 503, { error: 'Payment database is not configured.' });
    return;
  }

  const store = deps?.store ?? getPaymentStore();
  let session: QrSessionRecord | null;
  try {
    session = await store.findSessionByExternalOrderId(externalOrderId);
  } catch {
    auditLog('database_read_failed', { provider: 'famgateway', source: 'webhook' });
    sendJson(res, 503, { error: 'Database temporarily unavailable.' });
    return;
  }
  if (!session) {
    auditLog('webhook_order_unknown', { provider: 'famgateway' });
    sendJson(res, 200, { received: true, matched: false });
    return;
  }

  if (session.status === 'paid') {
    sendJson(res, 200, { received: true, duplicate: true });
    return;
  }

  // First screen the signed webhook payload itself for obvious tampering/mismatch
  const webhookCheck = evaluateFamGatewayStatusPayload(body, {
    expectedPayablePaise: session.payableAmountPaise,
    expectedOrderId: session.externalOrderId,
  });

  if (webhookCheck.currencyMismatch) {
    auditLog('currency_mismatch_blocked', { provider: 'famgateway', source: 'webhook' });
    recordSuspiciousSignal(req, 'currency_mismatch_blocked', session.uid);
    sendJson(res, 400, { error: 'Unexpected payment currency.' });
    return;
  }
  if (webhookCheck.orderIdMismatch) {
    auditLog('order_id_mismatch_blocked', { provider: 'famgateway', source: 'webhook' });
    recordSuspiciousSignal(req, 'order_id_mismatch_blocked', session.uid);
    sendJson(res, 400, { error: 'Order ID mismatch.' });
    return;
  }
  if (webhookCheck.isExpired || webhookCheck.isFailed) {
    await store.markSessionExpired(session.sessionId);
    auditLog('qr_expired', { provider: 'famgateway', source: 'webhook' });
    sendJson(res, 200, { received: true, status: 'expired' });
    return;
  }
  if (webhookCheck.amountMismatch) {
    auditLog('amount_mismatch_blocked', { provider: 'famgateway', source: 'webhook' });
    recordSuspiciousSignal(req, 'amount_mismatch_blocked', session.uid);
    sendJson(res, 400, { error: 'Payment amount mismatch.' });
    return;
  }

  // If webhook indicates pending (not paid), acknowledge fast without unnecessary upstream call
  if (webhookCheck.isPending && !webhookCheck.isPaid) {
    sendJson(res, 200, { received: true, status: 'pending' });
    return;
  }

  // Independent server-to-server verification BEFORE crediting wallet
  const verifyOutcome = await verifyFamGatewayOrderServerSide({
    baseUrl: fg.baseUrl,
    apiKey: fg.apiKey,
    orderId: externalOrderId,
    expectedPayablePaise: session.payableAmountPaise,
    fetchImpl: deps?.fetchImpl,
  });

  if (!verifyOutcome.ok || !verifyOutcome.result) {
    auditLog('webhook_server_verify_failed', {
      provider: 'famgateway',
      httpStatus: verifyOutcome.httpStatus ?? 502,
      transient: Boolean(verifyOutcome.transientError),
    });
    const retryCode = verifyOutcome.httpStatus === 503 ? 503 : 502;
    sendJson(res, retryCode, { error: 'Upstream payment verification temporarily unavailable.' });
    return;
  }

  const verified = verifyOutcome.result;
  if (verified.currencyMismatch) {
    auditLog('currency_mismatch_blocked', { provider: 'famgateway', source: 'webhook_s2s' });
    recordSuspiciousSignal(req, 'currency_mismatch_blocked', session.uid);
    sendJson(res, 400, { error: 'Unexpected payment currency.' });
    return;
  }
  if (verified.orderIdMismatch) {
    auditLog('order_id_mismatch_blocked', { provider: 'famgateway', source: 'webhook_s2s' });
    recordSuspiciousSignal(req, 'order_id_mismatch_blocked', session.uid);
    sendJson(res, 400, { error: 'Order ID mismatch.' });
    return;
  }
  if (verified.amountMismatch || (verified.amountMissing && !verified.isPending && !verified.isExpired && !verified.isFailed)) {
    auditLog('amount_mismatch_blocked', {
      provider: 'famgateway',
      source: 'webhook_s2s',
      amountMissing: verified.amountMissing,
    });
    recordSuspiciousSignal(req, 'amount_mismatch_blocked', session.uid);
    sendJson(res, 400, { error: 'Verified payment amount did not match invoice.' });
    return;
  }
  if (verified.isExpired || verified.isFailed) {
    await store.markSessionExpired(session.sessionId);
    sendJson(res, 200, { received: true, status: 'expired' });
    return;
  }
  if (!verified.isPaid || !verified.paymentRef || verified.paidAmountPaise === null) {
    if (verified.missingTxnRef) {
      auditLog('missing_txn_ref_blocked', { provider: 'famgateway', source: 'webhook_s2s' });
      sendJson(res, 503, { error: 'Transaction reference not yet available from gateway.' });
      return;
    }
    sendJson(res, 200, { received: true, status: verified.rawStatus });
    return;
  }

  let credit;
  try {
    credit = await store.applyServerVerifiedCreditAtomic({
      sessionId: session.sessionId,
      gatewayOrderId: externalOrderId,
      transactionReference: verified.paymentRef,
      verifiedAmountPaise: verified.paidAmountPaise,
      currency: 'INR',
      source: 'webhook',
    });
  } catch {
    auditLog('database_tx_failed', { provider: 'famgateway', source: 'webhook' });
    sendJson(res, 503, { error: 'Database temporarily unavailable. Please retry webhook.' });
    return;
  }

  if (credit.outcome === 'duplicate') {
    auditLog('replay_blocked', { provider: 'famgateway', source: 'webhook' });
    sendJson(res, 200, { received: true, duplicate: true });
    return;
  }
  if (credit.outcome !== 'credited') {
    auditLog('credit_rejected', { provider: 'famgateway', source: 'webhook', reason: credit.reason });
    recordSuspiciousSignal(req, 'credit_rejected', session.uid);
    sendJson(res, 400, { error: 'Payment verification rejected.' });
    return;
  }

  auditLog('qr_paid', {
    provider: 'famgateway',
    amountPaise: session.payableAmountPaise,
    currency: 'INR',
    source: 'webhook',
  });
  sendJson(res, 200, { received: true, status: 'paid' });
}

export async function handleWalletSummary(
  req: ApiRequest,
  res: ApiResponse,
  deps?: { store?: PaymentStore; verifyUser?: typeof verifyFirebaseBearerToken }
): Promise<void> {
  if (req.method !== 'GET') {
    sendJson(res, 405, { error: 'Method not allowed.' });
    return;
  }
  if (!enforceRateLimit(req, res, 'wallet_summary', 30, 60_000)) return;

  const verifyUserFn = deps?.verifyUser ?? verifyFirebaseBearerToken;
  const user = await verifyUserFn(req);
  if (!user) {
    auditLog('auth_rejected', { route: 'wallet_summary' });
    sendJson(res, 401, { error: 'Authentication required.' });
    return;
  }
  if (!enforceRateLimit(req, res, 'wallet_summary_user', 20, 60_000, user.uid)) return;

  if (!deps?.store && isProductionDatabaseMissing()) {
    auditLog('database_missing_blocked', { route: 'wallet_summary' });
    sendJson(res, 503, { error: 'Payment database is not configured.' });
    return;
  }

  const store = deps?.store ?? getPaymentStore();
  try {
    const summary = await store.getWalletSummary(user.uid);
    sendJson(res, 200, summary);
  } catch {
    auditLog('database_read_failed', { route: 'wallet_summary' });
    sendJson(res, 503, { error: 'Wallet database temporarily unavailable.' });
  }
}
