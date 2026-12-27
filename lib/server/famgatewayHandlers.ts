import crypto from 'node:crypto';
import {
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
  getFamGatewayConfig,
  getSingleHeader,
  isAllowedBrowserOrigin,
  isAppCheckConfigured,
  isProviderAuthError,
  readJsonBody,
  readRawBodyBuffer,
  recordSuspiciousSignal,
  sendJson,
  verifyFirebaseBearerToken,
  verifyHmacSignatureBuffer,
  type ApiRequest,
  type ApiResponse,
} from './security.ts';
import type {
  AdminOrderLookupResult,
  GatewayHealthDiagnostics,
  PaymentTelemetrySummary,
} from '../../src/types/smm.ts';

export interface ServerVerifyOutcome {
  ok: boolean;
  transientError?: boolean;
  httpStatus?: number;
  checkoutHintPaid?: boolean;
  result?: FamGatewayStatusCheckResult;
}

const DEFAULT_FG_RETRY_DELAYS_MS = [150, 200];
const DEFAULT_FG_TOTAL_BUDGET_MS = 8500;

/**
 * Performs an independent server-to-server call to FamGateway's documented
 * `GET /api/verify-order.php?order_id=<id>` endpoint using `X-Api-Key`.
 * Bounds total execution inside Vercel's 10s serverless limit, retries transient
 * 408/429/5xx/network errors on fresh connections, checks non-2xx JSON status bodies
 * (without ever crediting on non-2xx), and falls back to read-only `checkout-status.php`
 * status hints when `verify-order` repeatedly times out with 408/5xx.
 */
export async function verifyFamGatewayOrderServerSide(params: {
  baseUrl: string;
  apiKey: string;
  orderId: string;
  expectedPayablePaise: number;
  expectedBaseAmountPaise?: number;
  fetchImpl?: typeof fetch;
  retryDelaysMs?: number[];
  totalBudgetMs?: number;
}): Promise<ServerVerifyOutcome> {
  const fetchFn = params.fetchImpl ?? fetch;
  const retryDelays = params.retryDelaysMs ?? DEFAULT_FG_RETRY_DELAYS_MS;
  const totalBudgetMs =
    typeof params.totalBudgetMs === 'number' && Number.isFinite(params.totalBudgetMs) && params.totalBudgetMs >= 200
      ? params.totalBudgetMs
      : DEFAULT_FG_TOTAL_BUDGET_MS;
  const deadlineMs = Date.now() + totalBudgetMs;
  const encodedOrderId = encodeURIComponent(params.orderId);
  const attempts: Array<{ url: string; delayBeforeMs: number; capMs: number }> = [
    {
      url: `${params.baseUrl}/api/verify-order.php?order_id=${encodedOrderId}`,
      delayBeforeMs: 0,
      capMs: 3800,
    },
    {
      url: `${params.baseUrl}/api/verify-order.php?order_id=${encodedOrderId}`,
      delayBeforeMs: retryDelays[0] ?? 150,
      capMs: 2600,
    },
    {
      url: `${params.baseUrl}/api/verify-order?order_id=${encodedOrderId}`,
      delayBeforeMs: retryDelays[1] ?? 200,
      capMs: 1800,
    },
  ];

  let lastHttpStatus = 502;
  let lastTransient = true;

  for (let idx = 0; idx < attempts.length; idx++) {
    const attempt = attempts[idx];
    const remainingBeforeDelay = deadlineMs - Date.now();
    if (idx > 0 && remainingBeforeDelay < 450) {
      break;
    }
    if (attempt.delayBeforeMs > 0) {
      const waitMs = Math.min(attempt.delayBeforeMs, Math.max(0, remainingBeforeDelay - 400));
      if (waitMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      }
    }
    const remainingMs = deadlineMs - Date.now();
    if (idx > 0 && remainingMs < 350) {
      break;
    }
    const attemptTimeoutMs = Math.max(200, Math.min(attempt.capMs, Math.max(200, remainingMs)));
    try {
      const resp = await fetchFn(attempt.url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'X-Api-Key': params.apiKey,
          Authorization: `Bearer ${params.apiKey}`,
        },
        signal: AbortSignal.timeout(attemptTimeoutMs),
      });

      const rawText = await resp.text().catch(() => '');
      let rawJson: unknown = null;
      if (rawText) {
        try {
          rawJson = JSON.parse(rawText);
        } catch {
          rawJson = null;
        }
      }

      if (resp.ok) {
        if (!rawJson || typeof rawJson !== 'object') {
          lastHttpStatus = 502;
          lastTransient = true;
          continue;
        }
        const result = evaluateFamGatewayStatusPayload(rawJson, {
          expectedPayablePaise: params.expectedPayablePaise,
          expectedBaseAmountPaise: params.expectedBaseAmountPaise,
          expectedOrderId: params.orderId,
          allowOrderRefFallback: true,
        });
        return { ok: true, result };
      }

      lastHttpStatus = resp.status;
      lastTransient = resp.status >= 500 || resp.status === 429 || resp.status === 408;

      if (resp.status === 401 || resp.status === 403) {
        return { ok: false, transientError: false, httpStatus: resp.status };
      }

      // Some FamGateway versions return HTTP 408/400/410 with a JSON `{ status: "expired" | "timeout" }` body.
      // Never treat a non-2xx payload as paid, but do surface explicit expired/failed states cleanly.
      if (rawJson && typeof rawJson === 'object') {
        const evaluatedNonOk = evaluateFamGatewayStatusPayload(rawJson, {
          expectedPayablePaise: params.expectedPayablePaise,
          expectedBaseAmountPaise: params.expectedBaseAmountPaise,
          expectedOrderId: params.orderId,
          allowOrderRefFallback: true,
        });
        if (evaluatedNonOk.isExpired || evaluatedNonOk.isFailed) {
          return {
            ok: true,
            result: {
              ...evaluatedNonOk,
              isPaid: false,
            },
          };
        }
      }

      if (!lastTransient) {
        return { ok: false, transientError: false, httpStatus: resp.status };
      }
    } catch {
      lastHttpStatus = 502;
      lastTransient = true;
    }
  }

  // Read-only fallback check against public checkout-status.php when verify-order timed out (408/5xx).
  // Security rule: NEVER auto-credit wallets from checkout-status.php; use only to distinguish expired/pending vs paid-awaiting-S2S.
  const fallbackRemainingMs = deadlineMs - Date.now();
  if (lastTransient && fallbackRemainingMs >= 350) {
    try {
      const checkoutUrl = `${params.baseUrl}/api/checkout-status.php?order_id=${encodedOrderId}`;
      const statusResp = await fetchFn(checkoutUrl, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(Math.min(1800, fallbackRemainingMs)),
      });
      if (statusResp.ok) {
        const statusJson = (await statusResp.json().catch(() => null)) as unknown;
        if (statusJson && typeof statusJson === 'object') {
          const checkoutEval = evaluateFamGatewayStatusPayload(statusJson, {
            expectedPayablePaise: params.expectedPayablePaise,
            expectedBaseAmountPaise: params.expectedBaseAmountPaise,
            expectedOrderId: params.orderId,
            allowOrderRefFallback: true,
          });
          if (checkoutEval.isExpired || checkoutEval.isFailed) {
            return {
              ok: true,
              result: {
                ...checkoutEval,
                isPaid: false,
              },
            };
          }
          if (checkoutEval.isPaid) {
            return {
              ok: false,
              transientError: true,
              httpStatus: lastHttpStatus,
              checkoutHintPaid: true,
            };
          }
          if (checkoutEval.isPending) {
            return {
              ok: true,
              result: {
                ...checkoutEval,
                isPaid: false,
                isPending: true,
              },
            };
          }
        }
      }
    } catch {
      // Ignore fallback error and return original transient outcome
    }
  }

  return { ok: false, transientError: lastTransient, httpStatus: lastHttpStatus };
}

export async function probeFamGatewayHealth(params?: {
  fetchImpl?: typeof fetch;
}): Promise<GatewayHealthDiagnostics['gateway']> {
  const fg = getFamGatewayConfig();
  if (!fg) {
    return {
      configured: false,
      reachable: false,
      apiKeyAccepted: false,
      httpStatus: null,
      latencyMs: 0,
      message: 'FAMGATEWAY_API_KEY is not configured on the server.',
    };
  }

  const fetchFn = params?.fetchImpl ?? fetch;
  const startedAt = Date.now();
  try {
    const probeUrl = `${fg.baseUrl}/api/verify-order.php?order_id=__PULSESMM_HEALTH_PROBE__`;
    const resp = await fetchFn(probeUrl, {
      method: 'GET',
      headers: {
        'X-Api-Key': fg.apiKey,
        Authorization: `Bearer ${fg.apiKey}`,
      },
      signal: AbortSignal.timeout(8000),
    });
    const latencyMs = Math.max(1, Date.now() - startedAt);

    if (resp.status === 401 || resp.status === 403) {
      return {
        configured: true,
        reachable: true,
        apiKeyAccepted: false,
        httpStatus: resp.status,
        latencyMs,
        message: `FamGateway reached (${latencyMs}ms), but rejected FAMGATEWAY_API_KEY (HTTP ${resp.status}).`,
      };
    }

    if (resp.status === 429) {
      return {
        configured: true,
        reachable: true,
        apiKeyAccepted: true,
        httpStatus: 429,
        latencyMs,
        message: `FamGateway API reachable (${latencyMs}ms), rate limit active — retry shortly.`,
      };
    }

    if (resp.status === 408 || resp.status >= 500) {
      return {
        configured: true,
        reachable: false,
        apiKeyAccepted: false,
        httpStatus: resp.status,
        latencyMs,
        message:
          resp.status === 408
            ? `FamGateway verify endpoint timed out (HTTP 408, ${latencyMs}ms). Retry in a moment or inspect order status directly.`
            : `FamGateway server returned HTTP ${resp.status}.`,
      };
    }

    const rawBody = await resp.text().catch(() => '');
    let msgFromBody = '';
    try {
      const parsed = JSON.parse(rawBody) as { message?: unknown; error?: unknown };
      if (typeof parsed?.message === 'string') msgFromBody = parsed.message;
      else if (typeof parsed?.error === 'string') msgFromBody = parsed.error;
    } catch {
      msgFromBody = rawBody.slice(0, 120);
    }

    if (isProviderAuthError(msgFromBody)) {
      return {
        configured: true,
        reachable: true,
        apiKeyAccepted: false,
        httpStatus: resp.status,
        latencyMs,
        message: `FamGateway reached (${latencyMs}ms), but reported an API key authentication error.`,
      };
    }

    return {
      configured: true,
      reachable: true,
      apiKeyAccepted: true,
      httpStatus: resp.status,
      latencyMs,
      message: `FamGateway API reachable and key accepted (${latencyMs}ms, HTTP ${resp.status}).`,
    };
  } catch {
    const latencyMs = Math.max(1, Date.now() - startedAt);
    return {
      configured: true,
      reachable: false,
      apiKeyAccepted: false,
      httpStatus: null,
      latencyMs,
      message: 'Could not reach FamGateway verify endpoint from this server (network or timeout error).',
    };
  }
}

export async function probeWebhookHealth(params: {
  store: PaymentStore;
  selfWebhookUrl: string;
  fetchImpl?: typeof fetch;
}): Promise<GatewayHealthDiagnostics['webhook']> {
  const fg = getFamGatewayConfig();
  if (!fg) {
    return {
      url: params.selfWebhookUrl,
      signatureVerified: false,
      rawBodyChecked: false,
      dbLookupOk: false,
      reachable: false,
      httpStatus: null,
      latencyMs: 0,
      message: 'FAMGATEWAY_API_KEY is missing, so HMAC-SHA256 webhook verification cannot run.',
    };
  }

  const probePayload = JSON.stringify({
    order_id: '__PULSESMM_WEBHOOK_PROBE__',
    status: 'pending',
    amount: 1,
    currency: 'INR',
  });
  const rawBuf = Buffer.from(probePayload, 'utf8');
  const sig = crypto.createHmac('sha256', fg.apiKey).update(rawBuf).digest('hex');
  const signatureVerified = verifyHmacSignatureBuffer(rawBuf, sig, fg.apiKey);

  let dbLookupOk = false;
  try {
    await params.store.findSessionByExternalOrderId('__PULSESMM_WEBHOOK_PROBE__');
    dbLookupOk = true;
  } catch {
    dbLookupOk = false;
  }

  const fetchFn = params.fetchImpl ?? fetch;
  const startedAt = Date.now();
  let reachable = false;
  let rawBodyChecked = false;
  let httpStatus: number | null = null;

  try {
    const resp = await fetchFn(params.selfWebhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-FamGateway-Signature': sig,
      },
      body: probePayload,
      signal: AbortSignal.timeout(8000),
    });
    httpStatus = resp.status;
    const json = (await resp.json().catch(() => null)) as { received?: boolean; matched?: boolean } | null;
    if (resp.ok && json?.received === true && json?.matched === false) {
      reachable = true;
      rawBodyChecked = true;
    }
  } catch {
    reachable = false;
  }
  const latencyMs = Math.max(1, Date.now() - startedAt);

  let message: string;
  if (reachable && rawBodyChecked && signatureVerified && dbLookupOk) {
    message = `Webhook endpoint live & verified (${latencyMs}ms): HMAC-SHA256 raw-body check and database lookup passed.`;
  } else if (httpStatus === 401 || httpStatus === 403) {
    message = `Webhook endpoint returned HTTP ${httpStatus} — verify Deployment Protection is off for webhooks and FAMGATEWAY_API_KEY matches.`;
  } else if (!dbLookupOk) {
    message = 'Webhook HMAC crypto is valid, but database session lookup failed.';
  } else {
    message = `Webhook self-probe did not return expected confirmation (HTTP ${httpStatus ?? 'unreachable'}). Confirm ${params.selfWebhookUrl} is publicly deployed.`;
  }

  return {
    url: params.selfWebhookUrl,
    signatureVerified,
    rawBodyChecked,
    dbLookupOk,
    reachable,
    httpStatus,
    latencyMs,
    message,
  };
}

export async function lookupFamGatewayOrderForAdmin(params: {
  externalOrderId: string;
  store: PaymentStore;
  fetchImpl?: typeof fetch;
}): Promise<AdminOrderLookupResult> {
  const orderId = params.externalOrderId.trim();
  const matched = await params.store.findSessionByExternalOrderId(orderId);
  const matchedSession = matched
    ? {
        sessionId: matched.sessionId,
        uid: matched.uid,
        email: matched.email,
        mode: matched.mode,
        externalOrderId: matched.externalOrderId ?? null,
        payableAmountInr: matched.payableAmountInr,
        amountInr: matched.amountInr,
        bonusInr: matched.bonusInr,
        totalCreditInr: matched.totalCreditInr,
        status: matched.status,
        paymentRef: matched.paymentRef ?? null,
        createdAt: new Date(matched.createdAt).toISOString(),
        creditedAt: matched.creditedAt ?? null,
      }
    : null;

  const fg = getFamGatewayConfig();
  if (!fg) {
    return {
      externalOrderId: orderId,
      gatewayOk: false,
      gatewayHttpStatus: null,
      gatewayRawStatus: 'not_configured',
      isPaid: false,
      isPending: false,
      isExpired: false,
      isFailed: false,
      paidAmountInr: null,
      paymentRef: null,
      returnedOrderId: null,
      message: 'FAMGATEWAY_API_KEY is not configured on this server.',
      matchedSession,
    };
  }

  const fetchFn = params.fetchImpl ?? fetch;
  const encodedOrderId = encodeURIComponent(orderId);
  const lookupUrls = [
    `${fg.baseUrl}/api/verify-order.php?order_id=${encodedOrderId}`,
    `${fg.baseUrl}/api/verify-order?order_id=${encodedOrderId}`,
  ];
  try {
    let resp: Response | null = null;
    for (let i = 0; i < lookupUrls.length; i++) {
      if (i > 0) {
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
      const attemptResp = await fetchFn(lookupUrls[i], {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'X-Api-Key': fg.apiKey,
          Authorization: `Bearer ${fg.apiKey}`,
        },
        signal: AbortSignal.timeout(4500),
      });
      resp = attemptResp;
      if (attemptResp.ok || (attemptResp.status !== 408 && attemptResp.status < 500)) {
        break;
      }
    }

    if (!resp || !resp.ok) {
      const status = resp?.status ?? 502;
      const rawErrText = resp ? await resp.text().catch(() => '') : '';
      let parsedErrMsg = '';
      if (rawErrText) {
        try {
          const parsedErr = JSON.parse(rawErrText) as { message?: unknown; error?: unknown; status?: unknown };
          if (typeof parsedErr.message === 'string') parsedErrMsg = parsedErr.message;
          else if (typeof parsedErr.error === 'string') parsedErrMsg = parsedErr.error;
        } catch {
          // ignore non-JSON error text
        }
      }
      return {
        externalOrderId: orderId,
        gatewayOk: false,
        gatewayHttpStatus: status,
        gatewayRawStatus: `http_${status}`,
        isPaid: false,
        isPending: false,
        isExpired: false,
        isFailed: false,
        paidAmountInr: null,
        paymentRef: null,
        returnedOrderId: null,
        message: parsedErrMsg
          ? `FamGateway returned HTTP ${status} for order ${orderId}: ${parsedErrMsg}`
          : `FamGateway returned HTTP ${status} for order ${orderId}.`,
        matchedSession,
      };
    }

    const rawJson = (await resp.json().catch(() => null)) as unknown;
    const initial = evaluateFamGatewayStatusPayload(rawJson, {
      expectedPayablePaise: matched?.payableAmountPaise ?? 100,
      expectedBaseAmountPaise: matched?.amountPaise,
      expectedOrderId: orderId,
      allowOrderRefFallback: true,
    });
    const evaluated =
      !matched && initial.paidAmountPaise !== null
        ? evaluateFamGatewayStatusPayload(rawJson, {
            expectedPayablePaise: initial.paidAmountPaise,
            expectedOrderId: orderId,
            allowOrderRefFallback: true,
          })
        : initial;

    return {
      externalOrderId: orderId,
      gatewayOk: true,
      gatewayHttpStatus: resp.status,
      gatewayRawStatus: evaluated.rawStatus,
      isPaid: evaluated.isPaid,
      isPending: evaluated.isPending,
      isExpired: evaluated.isExpired,
      isFailed: evaluated.isFailed,
      paidAmountInr: evaluated.paidAmountInr,
      paymentRef: evaluated.paymentRef,
      returnedOrderId: evaluated.returnedOrderId,
      message: evaluated.isPaid
        ? `FamGateway reports PAID (₹${(evaluated.paidAmountInr ?? 0).toFixed(2)}, Ref: ${evaluated.paymentRef}).`
        : evaluated.amountMismatch
          ? `FamGateway status "${evaluated.rawStatus}" returned ₹${(evaluated.paidAmountInr ?? 0).toFixed(2)}, differing from session payable ₹${(matched?.payableAmountInr ?? 0).toFixed(2)}.`
          : `FamGateway reports status "${evaluated.rawStatus}".`,
      matchedSession,
    };
  } catch {
    return {
      externalOrderId: orderId,
      gatewayOk: false,
      gatewayHttpStatus: null,
      gatewayRawStatus: 'network_error',
      isPaid: false,
      isPending: false,
      isExpired: false,
      isFailed: false,
      paidAmountInr: null,
      paymentRef: null,
      returnedOrderId: null,
      message: 'Temporary network error contacting FamGateway.',
      matchedSession,
    };
  }
}

export function buildPaymentTelemetrySummary(
  ledger: Array<{ source: 'webhook' | 'poll'; verifiedAt: string }>
): PaymentTelemetrySummary {
  let webhookCreditCount = 0;
  let lastWebhookCreditAt: string | null = null;
  let pollCreditCount = 0;
  let lastPollCreditAt: string | null = null;
  for (const row of ledger) {
    if (row.source === 'webhook') {
      webhookCreditCount += 1;
      if (!lastWebhookCreditAt || Date.parse(row.verifiedAt) > Date.parse(lastWebhookCreditAt)) {
        lastWebhookCreditAt = row.verifiedAt;
      }
    } else {
      pollCreditCount += 1;
      if (!lastPollCreditAt || Date.parse(row.verifiedAt) > Date.parse(lastPollCreditAt)) {
        lastPollCreditAt = row.verifiedAt;
      }
    }
  }
  return {
    webhookCreditCount,
    lastWebhookCreditAt,
    pollCreditCount,
    lastPollCreditAt,
  };
}

export interface ReconcileSessionResult {
  outcome:
    | 'credited'
    | 'already_paid'
    | 'duplicate'
    | 'pending'
    | 'expired'
    | 'mismatch'
    | 'missing_utr'
    | 'gateway_error'
    | 'not_configured';
  sessionId: string;
  externalOrderId: string | null;
  gatewayStatus: string;
  expectedAmountInr: number;
  paidAmountInr: number | null;
  paymentRef: string | null;
  balanceInr?: number;
  message: string;
}

/**
 * Performs an independent server-to-server FamGateway status check for a stored session
 * (including sessions previously marked `expired`, so late bank/IMAP confirmations still credit).
 * Credits atomically only when FamGateway confirms paid + exact INR amount + order ID + ref.
 */
export async function reconcileFamGatewaySession(params: {
  session: QrSessionRecord;
  store: PaymentStore;
  source: 'poll' | 'webhook';
  fetchImpl?: typeof fetch;
  totalBudgetMs?: number;
}): Promise<ReconcileSessionResult> {
  const { session, store, source } = params;
  const expectedAmountInr = session.payableAmountPaise / 100;

  if (session.status === 'paid') {
    const wallet = await store.getWalletSummary(session.uid);
    return {
      outcome: 'already_paid',
      sessionId: session.sessionId,
      externalOrderId: session.externalOrderId ?? null,
      gatewayStatus: 'paid',
      expectedAmountInr,
      paidAmountInr: expectedAmountInr,
      paymentRef: session.paymentRef ?? null,
      balanceInr: wallet.balanceInr,
      message: 'Session was already verified and credited to the customer wallet.',
    };
  }

  if (session.status === 'cancelled') {
    return {
      outcome: 'mismatch',
      sessionId: session.sessionId,
      externalOrderId: session.externalOrderId ?? null,
      gatewayStatus: 'cancelled',
      expectedAmountInr,
      paidAmountInr: null,
      paymentRef: null,
      message: 'This QR session was cancelled by an admin and will not be auto-credited.',
    };
  }

  if (session.mode !== 'famgateway' || !session.externalOrderId) {
    return {
      outcome: 'not_configured',
      sessionId: session.sessionId,
      externalOrderId: session.externalOrderId ?? null,
      gatewayStatus: 'no_gateway_order',
      expectedAmountInr,
      paidAmountInr: null,
      paymentRef: null,
      message: 'This session does not have a FamGateway order ID attached.',
    };
  }

  const fg = getFamGatewayConfig();
  if (!fg) {
    return {
      outcome: 'not_configured',
      sessionId: session.sessionId,
      externalOrderId: session.externalOrderId,
      gatewayStatus: 'missing_api_key',
      expectedAmountInr,
      paidAmountInr: null,
      paymentRef: null,
      message: 'FAMGATEWAY_API_KEY is not configured on this server.',
    };
  }

  const verifyOutcome = await verifyFamGatewayOrderServerSide({
    baseUrl: fg.baseUrl,
    apiKey: fg.apiKey,
    orderId: session.externalOrderId,
    expectedPayablePaise: session.payableAmountPaise,
    expectedBaseAmountPaise: session.amountPaise,
    fetchImpl: params.fetchImpl,
    totalBudgetMs: params.totalBudgetMs,
  });

  if (!verifyOutcome.ok || !verifyOutcome.result) {
    const status = verifyOutcome.httpStatus ?? 502;
    auditLog('gateway_verify_error', { provider: 'famgateway', httpStatus: status, source });
    return {
      outcome: 'gateway_error',
      sessionId: session.sessionId,
      externalOrderId: session.externalOrderId,
      gatewayStatus: verifyOutcome.checkoutHintPaid
        ? 'checkout_paid_verify_timeout'
        : verifyOutcome.transientError
          ? 'gateway_unavailable'
          : `http_${status}`,
      expectedAmountInr,
      paidAmountInr: null,
      paymentRef: null,
      message: verifyOutcome.checkoutHintPaid
        ? `FamGateway checkout reports payment completed, but verify-order.php timed out (HTTP ${status}). Retry Verify shortly, or confirm the UTR in your FamGateway dashboard and click Manual Credit.`
        : status === 401 || status === 403
          ? 'FamGateway rejected the API key. Double-check FAMGATEWAY_API_KEY in server settings.'
          : status === 429
            ? 'FamGateway rate limit reached — please retry in a moment.'
            : `FamGateway could not be reached right now (HTTP ${status}).`,
    };
  }

  const result = verifyOutcome.result;
  if (result.currencyMismatch) {
    auditLog('currency_mismatch_blocked', { provider: 'famgateway', source });
    return {
      outcome: 'mismatch',
      sessionId: session.sessionId,
      externalOrderId: session.externalOrderId,
      gatewayStatus: 'currency_mismatch',
      expectedAmountInr,
      paidAmountInr: result.paidAmountInr,
      paymentRef: result.paymentRef,
      message: `Currency mismatch: expected INR, received ${result.currency ?? 'unknown'}.`,
    };
  }
  if (result.orderIdMismatch) {
    auditLog('order_id_mismatch_blocked', { provider: 'famgateway', source });
    return {
      outcome: 'mismatch',
      sessionId: session.sessionId,
      externalOrderId: session.externalOrderId,
      gatewayStatus: 'order_id_mismatch',
      expectedAmountInr,
      paidAmountInr: result.paidAmountInr,
      paymentRef: result.paymentRef,
      message: 'FamGateway returned a different order ID than expected.',
    };
  }
  if (result.amountMismatch || (result.amountMissing && !result.isPending && !result.isExpired && !result.isFailed)) {
    auditLog('amount_mismatch_blocked', {
      provider: 'famgateway',
      source,
      amountMissing: result.amountMissing,
    });
    return {
      outcome: 'mismatch',
      sessionId: session.sessionId,
      externalOrderId: session.externalOrderId,
      gatewayStatus: result.amountMissing ? 'amount_missing' : 'amount_mismatch',
      expectedAmountInr,
      paidAmountInr: result.paidAmountInr,
      paymentRef: result.paymentRef,
      message: result.amountMissing
        ? 'FamGateway did not include a valid paid amount in its response.'
        : `Amount mismatch: expected ₹${expectedAmountInr.toFixed(2)}, FamGateway returned ₹${(result.paidAmountInr ?? 0).toFixed(2)}.`,
    };
  }
  if (result.isExpired || result.isFailed) {
    await store.markSessionExpired(session.sessionId);
    return {
      outcome: 'expired',
      sessionId: session.sessionId,
      externalOrderId: session.externalOrderId,
      gatewayStatus: result.rawStatus,
      expectedAmountInr,
      paidAmountInr: result.paidAmountInr,
      paymentRef: result.paymentRef,
      message: `FamGateway reports this order as ${result.rawStatus}. If the customer actually paid, use Manual Credit after verifying in your bank/FamGateway dashboard.`,
    };
  }
  if (result.missingTxnRef) {
    auditLog('missing_txn_ref_blocked', { provider: 'famgateway', source });
    return {
      outcome: 'missing_utr',
      sessionId: session.sessionId,
      externalOrderId: session.externalOrderId,
      gatewayStatus: 'awaiting_utr',
      expectedAmountInr,
      paidAmountInr: result.paidAmountInr,
      paymentRef: null,
      message: 'FamGateway marked the order paid but did not return a UTR/transaction ID yet.',
    };
  }
  if (result.isPaid && result.paymentRef && result.paidAmountPaise !== null) {
    const credit = await store.applyServerVerifiedCreditAtomic({
      sessionId: session.sessionId,
      gatewayOrderId: session.externalOrderId,
      transactionReference: result.paymentRef,
      verifiedAmountPaise: result.paidAmountPaise,
      currency: 'INR',
      source,
    });
    if (credit.outcome === 'credited') {
      auditLog('qr_paid', {
        provider: 'famgateway',
        amountPaise: session.payableAmountPaise,
        currency: 'INR',
        source,
      });
      return {
        outcome: 'credited',
        sessionId: session.sessionId,
        externalOrderId: session.externalOrderId,
        gatewayStatus: 'paid',
        expectedAmountInr,
        paidAmountInr: result.paidAmountInr,
        paymentRef: result.paymentRef,
        balanceInr: (credit.balancePaise ?? 0) / 100,
        message: `Verified with FamGateway (Ref: ${result.paymentRef}) and credited ₹${session.totalCreditInr.toFixed(2)} to wallet.`,
      };
    }
    if (credit.outcome === 'duplicate') {
      return {
        outcome: 'duplicate',
        sessionId: session.sessionId,
        externalOrderId: session.externalOrderId,
        gatewayStatus: 'paid',
        expectedAmountInr,
        paidAmountInr: result.paidAmountInr,
        paymentRef: result.paymentRef,
        balanceInr: credit.balancePaise !== undefined ? credit.balancePaise / 100 : undefined,
        message: 'Payment reference was already processed (duplicate blocked safely).',
      };
    }
    auditLog('credit_rejected', { provider: 'famgateway', source, reason: credit.reason });
    return {
      outcome: 'mismatch',
      sessionId: session.sessionId,
      externalOrderId: session.externalOrderId,
      gatewayStatus: credit.reason || 'verification_rejected',
      expectedAmountInr,
      paidAmountInr: result.paidAmountInr,
      paymentRef: result.paymentRef,
      message: `Credit rejected during ledger check (${credit.reason || 'mismatch'}).`,
    };
  }

  return {
    outcome: 'pending',
    sessionId: session.sessionId,
    externalOrderId: session.externalOrderId,
    gatewayStatus: result.rawStatus,
    expectedAmountInr,
    paidAmountInr: result.paidAmountInr,
    paymentRef: result.paymentRef,
    message: `Still ${result.rawStatus} on FamGateway. If you already received the money, check the FamGateway dashboard or use Manual Credit.`,
  };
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
  const qrMode = fg ? 'famgateway' : 'unconfigured';
  sendJson(res, 200, {
    famgatewayConfigured: Boolean(fg),
    databaseConfigured: isDatabaseConfigured(),
    appCheckConfigured: isAppCheckConfigured(),
    authVerificationMode: 'jwks_rs256_no_revocation',
    walletPersistenceMode: store.persistenceMode,
    durableWalletPersistence: store.durable,
    qrMode,
    qrTtlSeconds: QR_SESSION_TTL_SECONDS,
    provider: fg ? 'famgateway' : 'unconfigured',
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
  if (!fg) {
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
  } catch {
    auditLog('gateway_create_order_error', { provider: 'famgateway' });
    sendJson(res, 502, { error: 'FamGateway is temporarily unreachable. Please try again.' });
  }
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
  if (!enforceRateLimit(req, res, 'qr_status', 90, 60_000)) return;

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
  if (!enforceRateLimit(req, res, 'qr_status_user', 80, 60_000, user.uid)) return;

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

  if (session.status === 'cancelled') {
    sendJson(res, 200, {
      status: 'cancelled',
      remainingSeconds: 0,
      gatewayStatus: 'cancelled',
      gatewayMessage: 'This QR payment session was cancelled.',
    });
    return;
  }

  const remainingSeconds = Math.max(0, Math.floor((session.expiresAt - Date.now()) / 1000));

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
      expectedBaseAmountPaise: session.amountPaise,
      fetchImpl: deps?.fetchImpl,
    });

    if (!verifyOutcome.ok || !verifyOutcome.result) {
      const status = verifyOutcome.httpStatus ?? 502;
      auditLog('gateway_verify_error', { provider: 'famgateway', httpStatus: status, source: 'poll' });
      sendJson(res, 200, {
        status: 'pending',
        remainingSeconds,
        gatewayStatus: verifyOutcome.checkoutHintPaid
          ? 'checkout_paid_verify_timeout'
          : verifyOutcome.transientError
            ? 'gateway_unavailable'
            : `http_${status}`,
        gatewayMessage: verifyOutcome.checkoutHintPaid
          ? 'Payment appears received on FamGateway checkout — waiting for final verification from FamGateway (checking automatically).'
          : status === 401 || status === 403
            ? 'FamGateway rejected the API key. Double-check FAMGATEWAY_API_KEY in server settings.'
            : status === 429
              ? 'FamGateway rate limit reached — retrying automatically.'
              : 'Waiting on FamGateway verification response — retrying automatically.',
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

    if (remainingSeconds <= 0) {
      await store.markSessionExpired(session.sessionId);
      sendJson(res, 200, {
        status: 'expired',
        remainingSeconds: 0,
        gatewayStatus: result.rawStatus,
        gatewayMessage:
          'QR timer expired and FamGateway has not confirmed payment yet. If you already paid, wait a moment and tap Re-check or open a Support Ticket with your UTR.',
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

  if (remainingSeconds <= 0) {
    await store.markSessionExpired(sessionId);
    sendJson(res, 200, { status: 'expired', remainingSeconds: 0 });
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
      : body.order && typeof body.order === 'object' && !Array.isArray(body.order)
        ? (body.order as Record<string, unknown>)
        : body.result && typeof body.result === 'object' && !Array.isArray(body.result)
          ? (body.result as Record<string, unknown>)
          : body;
  const rawOrderId = data.order_id ?? body.order_id;
  const externalOrderId =
    typeof rawOrderId === 'string'
      ? rawOrderId.trim()
      : typeof rawOrderId === 'number' && Number.isSafeInteger(rawOrderId) && rawOrderId > 0
        ? String(rawOrderId)
        : '';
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
    expectedBaseAmountPaise: session.amountPaise,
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
    expectedBaseAmountPaise: session.amountPaise,
    fetchImpl: deps?.fetchImpl,
    totalBudgetMs: 7500,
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
  deps?: { store?: PaymentStore; verifyUser?: typeof verifyFirebaseBearerToken; fetchImpl?: typeof fetch }
): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method not allowed.' });
    return;
  }
  if (!enforceRateLimit(req, res, 'wallet_summary', 40, 60_000)) return;

  const verifyUserFn = deps?.verifyUser ?? verifyFirebaseBearerToken;
  const user = await verifyUserFn(req);
  if (!user) {
    auditLog('auth_rejected', { route: 'wallet_summary' });
    sendJson(res, 401, { error: 'Authentication required.' });
    return;
  }
  if (!enforceRateLimit(req, res, 'wallet_summary_user', 30, 60_000, user.uid)) return;

  if (!deps?.store && isProductionDatabaseMissing()) {
    auditLog('database_missing_blocked', { route: 'wallet_summary' });
    sendJson(res, 503, { error: 'Payment database is not configured.' });
    return;
  }

  const store = deps?.store ?? getPaymentStore();

  if (req.method === 'POST') {
    if (!isAllowedBrowserOrigin(req)) {
      sendJson(res, 403, { error: 'Cross-origin request blocked.' });
      return;
    }
    if (!enforceRateLimit(req, res, 'api_key_sync_ip', 6, 60_000)) return;
    if (!enforceRateLimit(req, res, 'api_key_sync_user', 4, 60_000, user.uid)) return;

    const body = await readJsonBody(req);
    if (!body || typeof body.apiKey !== 'string') {
      sendJson(res, 400, { error: 'Missing apiKey parameter.' });
      return;
    }
    const isRotate = body.action === 'rotate';
    if (isRotate && !enforceRateLimit(req, res, 'api_key_rotate_user', 2, 60_000, user.uid)) {
      auditLog('api_key_rotate_rate_limited', { uid: user.uid });
      return;
    }
    const cleanKey = body.apiKey.trim();
    if (!/^psm_live_[a-f0-9]{32}$/.test(cleanKey)) {
      sendJson(res, 400, { error: 'Invalid API key format.' });
      return;
    }
    try {
      await store.syncUserApiKey(user.uid, cleanKey, user.email);
      if (isRotate) {
        auditLog('api_key_rotated', { uid: user.uid });
      }
      sendJson(res, 200, { ok: true });
    } catch {
      auditLog('database_write_failed', { route: 'wallet_summary_sync_key' });
      sendJson(res, 503, { error: 'Wallet database temporarily unavailable.' });
    }
    return;
  }

  // Best-effort auto-reconciliation of up to 2 recent unpaid FamGateway sessions (<= 6h old)
  // so payments confirmed after the user closed the QR screen still appear automatically.
  const fg = getFamGatewayConfig();
  if (fg) {
    try {
      const sixHoursAgo = Date.now() - 6 * 60 * 60 * 1000;
      const recentUnpaid = await store.listRecentUnpaidSessionsForUid(user.uid, 3);
      const candidates = recentUnpaid
        .filter((s) => s.mode === 'famgateway' && Boolean(s.externalOrderId) && s.createdAt >= sixHoursAgo)
        .slice(0, 2);
      for (const s of candidates) {
        try {
          await reconcileFamGatewaySession({
            session: s,
            store,
            source: 'poll',
            fetchImpl: deps?.fetchImpl,
            totalBudgetMs: 3800,
          });
        } catch {
          // Best-effort reconciliation; never block wallet summary on transient gateway error
        }
      }
    } catch {
      // Best-effort lookup; proceed cleanly to return wallet summary
    }
  }

  try {
    const summary = await store.getWalletSummary(user.uid);
    sendJson(res, 200, summary);
  } catch {
    auditLog('database_read_failed', { route: 'wallet_summary' });
    sendJson(res, 503, { error: 'Wallet database temporarily unavailable.' });
  }
}
