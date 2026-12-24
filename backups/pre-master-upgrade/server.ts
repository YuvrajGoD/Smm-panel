import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import {
  buildUpiDeepLink,
  calculateDepositBonusInr,
  checkSlidingWindowLimit,
  evaluateFamGatewayStatusPayload,
  inrToPaise,
  MAX_DEPOSIT_INR,
  MIN_DEPOSIT_INR,
  parseFamGatewayOrderResponse,
  QR_SESSION_TTL_SECONDS,
  validateDepositAmountInr,
} from './src/utils/paymentLogic.ts';
import { verifyFirebaseIdTokenWithJwks } from './src/utils/jwksVerifier.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

interface FirebaseWebConfig {
  apiKey?: string;
  projectId?: string;
  recaptchaSiteKey?: string;
}

interface PendingOrderRecord {
  orderId: string;
  uid: string;
  email: string;
  amountInr: number;
  amountPaise: number;
  bonusRate: number;
  bonusInr: number;
  totalCreditInr: number;
  createdAt: number;
}

interface VerifiedUser {
  uid: string;
  email: string;
}

function loadFirebaseWebConfig(): FirebaseWebConfig {
  try {
    const configPath = path.resolve(__dirname, 'firebase-applet-config.json');
    if (!fs.existsSync(configPath)) return {};
    return JSON.parse(fs.readFileSync(configPath, 'utf8')) as FirebaseWebConfig;
  } catch {
    return {};
  }
}

interface QrSessionRecord {
  sessionId: string;
  uid: string;
  email: string;
  mode: 'famgateway' | 'razorpay_qr' | 'direct_upi';
  externalOrderId?: string;
  payableAmountInr?: number;
  razorpayQrId?: string;
  amountInr: number;
  amountPaise: number;
  bonusRate: number;
  bonusInr: number;
  totalCreditInr: number;
  status: 'pending' | 'paid' | 'expired';
  paymentId?: string;
  creditedClientNotified?: boolean;
  createdAt: number;
  expiresAt: number;
}

const SESSION_STORE_PATH = path.join(os.tmpdir(), 'pulsesmm-payment-sessions.json');
const MAX_STORED_SESSIONS = 2000;
const MAX_PENDING_ORDERS = 2000;
const PENDING_ORDER_TTL_MS = 30 * 60 * 1000;
const firebaseConfig = loadFirebaseWebConfig();
const pendingOrders = new Map<string, PendingOrderRecord>();
const qrSessions = new Map<string, QrSessionRecord>();
const verifiedPaymentIds = new Set<string>();
const processedWebhookEventIds = new Set<string>();
const rateLimitBuckets = new Map<string, number[]>();
const suspiciousCounters = new Map<string, number[]>();

interface RawBodyRequest extends Request {
  rawBody?: string;
}

function auditLog(event: string, details: Record<string, string | number | boolean | null | undefined>): void {
  try {
    console.log(
      JSON.stringify({
        ts: new Date().toISOString(),
        scope: 'payment_security',
        event,
        ...details,
      })
    );
  } catch {
    // Logging must never break request handling
  }
}

function recordSuspiciousSignal(req: Request, reason: string, subject?: string): void {
  const key = `${reason}:${subject || getClientIp(req)}`;
  const nowMs = Date.now();
  const windowMs = 10 * 60 * 1000;
  const cutoff = nowMs - windowMs;
  const active = (suspiciousCounters.get(key) || []).filter((ts) => ts > cutoff);
  active.push(nowMs);
  if (suspiciousCounters.size >= 5000 && !suspiciousCounters.has(key)) {
    const oldestKey = suspiciousCounters.keys().next().value;
    if (oldestKey) suspiciousCounters.delete(oldestKey);
  }
  suspiciousCounters.set(key, active);
  if (active.length >= 5 && active.length % 5 === 0) {
    auditLog('suspicious_activity_alert', {
      reason,
      hitsIn10Min: active.length,
      subjectKind: subject ? 'account_or_order' : 'ip',
    });
  }
}

function loadPersistedQrState(): void {
  try {
    if (!fs.existsSync(SESSION_STORE_PATH)) return;
    const raw = JSON.parse(fs.readFileSync(SESSION_STORE_PATH, 'utf8')) as {
      sessions?: QrSessionRecord[];
      verifiedIds?: string[];
      webhookEventIds?: string[];
    };
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    if (Array.isArray(raw.sessions)) {
      for (const s of raw.sessions) {
        if (s && typeof s.sessionId === 'string' && typeof s.createdAt === 'number' && s.createdAt >= cutoff) {
          qrSessions.set(s.sessionId, s);
        }
      }
    }
    if (Array.isArray(raw.verifiedIds)) {
      for (const id of raw.verifiedIds) {
        if (typeof id === 'string' && id.length > 0) {
          verifiedPaymentIds.add(id);
        }
      }
    }
    if (Array.isArray(raw.webhookEventIds)) {
      for (const id of raw.webhookEventIds) {
        if (typeof id === 'string' && id.length > 0) {
          processedWebhookEventIds.add(id);
        }
      }
    }
  } catch {
    // Ignore corrupt or unreadable temp session store
  }
}

function savePersistedQrState(): void {
  try {
    const tmpPath = `${SESSION_STORE_PATH}.${process.pid}.tmp`;
    const payload = JSON.stringify({
      sessions: Array.from(qrSessions.values()).slice(-MAX_STORED_SESSIONS),
      verifiedIds: Array.from(verifiedPaymentIds).slice(-5000),
      webhookEventIds: Array.from(processedWebhookEventIds).slice(-5000),
    });
    fs.writeFileSync(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, SESSION_STORE_PATH);
  } catch {
    // Non-fatal persistence warning
  }
}

loadPersistedQrState();

function isSafeExternalHttpsUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    if (
      !host ||
      !host.includes('.') ||
      host === 'localhost' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host === '::1' ||
      host === '[::1]' ||
      /^127\./.test(host) ||
      /^0\./.test(host) ||
      /^10\./.test(host) ||
      /^169\.254\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
      return null;
    }
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

function getFamGatewayConfig(): { apiKey: string; baseUrl: string } | null {
  const apiKey = (process.env.FAMGATEWAY_API_KEY || '').trim();
  if (!apiKey) return null;
  const rawBase = (process.env.FAMGATEWAY_BASE_URL || 'https://famgateway.in').trim();
  const baseUrl = isSafeExternalHttpsUrl(rawBase);
  if (!baseUrl) return null;
  return { apiKey, baseUrl };
}

function getRazorpayCredentials(): { keyId: string; keySecret: string; webhookSecret: string | null } | null {
  const keyId = (process.env.RAZORPAY_KEY_ID || '').trim();
  const keySecret = (process.env.RAZORPAY_KEY_SECRET || '').trim();
  if (!keyId || !keySecret) return null;
  const webhookSecret = (process.env.RAZORPAY_WEBHOOK_SECRET || '').trim() || null;
  return { keyId, keySecret, webhookSecret };
}

function getRazorpayWebhookSecret(): string | null {
  const webhookSecret = (process.env.RAZORPAY_WEBHOOK_SECRET || '').trim();
  return webhookSecret || null;
}

function getDirectUpiConfig(): { upiId: string; payeeName: string } | null {
  const upiId = (process.env.UPI_ID || '').trim();
  if (!upiId || !upiId.includes('@')) return null;
  const payeeName = (process.env.UPI_PAYEE_NAME || 'PulseSMM').trim().slice(0, 60);
  return { upiId, payeeName };
}

function cleanupExpiredOrders(): void {
  const cutoff = Date.now() - 2 * 60 * 60 * 1000;
  let removedSession = false;
  for (const [id, record] of pendingOrders.entries()) {
    if (record.createdAt < cutoff || Date.now() - record.createdAt > PENDING_ORDER_TTL_MS) {
      pendingOrders.delete(id);
    }
  }
  while (pendingOrders.size >= MAX_PENDING_ORDERS) {
    const oldestKey = pendingOrders.keys().next().value;
    if (!oldestKey) break;
    pendingOrders.delete(oldestKey);
  }
  for (const [id, session] of qrSessions.entries()) {
    if (session.createdAt < cutoff) {
      qrSessions.delete(id);
      removedSession = true;
    }
  }
  while (qrSessions.size >= MAX_STORED_SESSIONS) {
    const oldestKey = qrSessions.keys().next().value;
    if (!oldestKey) break;
    qrSessions.delete(oldestKey);
    removedSession = true;
  }
  if (removedSession) {
    savePersistedQrState();
  }
}

async function verifyFirebaseBearerToken(req: Request): Promise<VerifiedUser | null> {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const idToken = authHeader.slice(7).trim();
  if (!idToken || idToken.length > 4096) return null;

  const projectId = (firebaseConfig.projectId || '').trim();
  if (!projectId) return null;

  const verified = await verifyFirebaseIdTokenWithJwks(idToken, projectId, {
    requireVerifiedEmail: true,
  });
  if (!verified || !verified.uid || !verified.email) return null;
  return { uid: verified.uid, email: verified.email };
}

function verifyHmacSignatureHex(payload: string, providedHex: string, secret: string): boolean {
  if (!providedHex || providedHex.length > 256 || !secret) return false;
  const cleanProvided = providedHex.trim().replace(/^sha256=/i, '').toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(cleanProvided)) return false;
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  const sigBuf = Buffer.from(cleanProvided, 'utf8');
  const expBuf = Buffer.from(expected, 'utf8');
  if (sigBuf.length !== expBuf.length) return false;
  return crypto.timingSafeEqual(sigBuf, expBuf);
}

function verifyRazorpaySignature(
  orderId: string,
  paymentId: string,
  signature: string,
  keySecret: string
): boolean {
  return verifyHmacSignatureHex(`${orderId}|${paymentId}`, signature, keySecret);
}

function getClientIp(req: Request): string {
  return (req.ip || req.socket.remoteAddress || 'unknown').slice(0, 80);
}

function enforceRateLimit(
  req: Request,
  res: Response,
  scope: string,
  maxRequests: number,
  windowMs: number,
  accountKey?: string
): boolean {
  const ip = getClientIp(req);
  const ipResult = checkSlidingWindowLimit(rateLimitBuckets, `${scope}:ip:${ip}`, maxRequests, windowMs);
  res.setHeader('X-RateLimit-Limit', String(maxRequests));
  res.setHeader('X-RateLimit-Remaining', String(ipResult.remaining));
  if (!ipResult.allowed) {
    res.setHeader('Retry-After', String(ipResult.retryAfterSeconds));
    auditLog('rate_limited', { scope, kind: 'ip', retryAfterSeconds: ipResult.retryAfterSeconds });
    res.status(429).json({
      error: `Too many requests. Please wait ${ipResult.retryAfterSeconds}s and try again.`,
    });
    return false;
  }
  if (accountKey) {
    const acctMax = Math.max(2, Math.floor(maxRequests * 0.75));
    const acctResult = checkSlidingWindowLimit(
      rateLimitBuckets,
      `${scope}:acct:${accountKey}`,
      acctMax,
      windowMs
    );
    if (!acctResult.allowed) {
      res.setHeader('Retry-After', String(acctResult.retryAfterSeconds));
      auditLog('rate_limited', { scope, kind: 'account', retryAfterSeconds: acctResult.retryAfterSeconds });
      res.status(429).json({
        error: `Too many attempts for this account. Please wait ${acctResult.retryAfterSeconds}s and try again.`,
      });
      return false;
    }
  }
  return true;
}

function isAllowedBrowserOrigin(req: Request): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const requestHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    if (requestHost && originHost === requestHost) return true;
    const appUrl = (process.env.APP_URL || '').trim();
    if (appUrl && new URL(appUrl).host.toLowerCase() === originHost) return true;
    return false;
  } catch {
    return false;
  }
}

const app = express();
const isProdEnv = process.env.NODE_ENV === 'production';
app.disable('x-powered-by');
app.set('trust proxy', 1);

app.use((req: Request, res: Response, next: NextFunction) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  if (isProdEnv) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' https://checkout.razorpay.com https://apis.google.com https://www.google.com/recaptcha/ https://www.gstatic.com/recaptcha/; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: https:; connect-src 'self' https://*.googleapis.com https://*.firebaseio.com https://*.gstatic.com https://api.razorpay.com https://famgateway.in https://*.google.com; frame-src 'self' https://*.firebaseapp.com https://accounts.google.com https://api.razorpay.com https://checkout.razorpay.com https://www.google.com/recaptcha/ https://recaptcha.google.com/recaptcha/; object-src 'none'; base-uri 'self';"
    );
  }
  if (req.path.startsWith('/api/')) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
  }
  next();
});

app.use(
  express.json({
    limit: '64kb',
    verify: (req, _res, buf) => {
      (req as RawBodyRequest).rawBody = buf.toString('utf8');
    },
  })
);

app.get('/api/health', (req: Request, res: Response) => {
  if (!enforceRateLimit(req, res, 'health', 120, 60_000)) return;
  res.json({ status: 'ok', uptimeSeconds: Math.floor(process.uptime()) });
});

app.get('/api/payments/config', (req: Request, res: Response) => {
  if (!enforceRateLimit(req, res, 'pay_config', 60, 60_000)) return;
  const fg = getFamGatewayConfig();
  const creds = getRazorpayCredentials();
  const upi = getDirectUpiConfig();
  const qrMode = fg ? 'famgateway' : creds ? 'razorpay_qr' : upi ? 'direct_upi' : 'unconfigured';
  res.json({
    famgatewayConfigured: Boolean(fg),
    configured: Boolean(creds),
    razorpayWebhookConfigured: Boolean(getRazorpayWebhookSecret()),
    upiConfigured: Boolean(upi),
    appCheckConfigured: Boolean(
      (firebaseConfig.recaptchaSiteKey || '').trim() || (process.env.VITE_RECAPTCHA_SITE_KEY || '').trim()
    ),
    authVerificationMode: 'jwks_rs256_no_revocation',
    walletPersistenceMode: 'starter_tier_ephemeral_only',
    qrMode,
    qrTtlSeconds: QR_SESSION_TTL_SECONDS,
    provider: fg ? 'famgateway' : creds ? 'razorpay' : 'unconfigured',
    keyId: creds ? creds.keyId : null,
    currency: 'INR',
    minAmountInr: MIN_DEPOSIT_INR,
    maxAmountInr: MAX_DEPOSIT_INR,
  });
});

// Verified against FamGateway docs: header `X-FamGateway-Signature`, HMAC-SHA256 of raw body using merchant API key.
// Optional FAMGATEWAY_WEBHOOK_SECRET override is supported if configured separately.
app.post('/api/payments/famgateway/webhook', (req: RawBodyRequest, res: Response) => {
  if (!enforceRateLimit(req, res, 'fg_webhook', 60, 60_000)) return;
  const fg = getFamGatewayConfig();
  if (!fg) {
    res.status(503).json({ error: 'Webhook handler is not configured.' });
    return;
  }
  const webhookSecret = (process.env.FAMGATEWAY_WEBHOOK_SECRET || '').trim() || fg.apiKey;
  const signature = String(req.headers['x-famgateway-signature'] || '').trim();
  const rawBody = req.rawBody || '';
  if (!signature || !rawBody || !verifyHmacSignatureHex(rawBody, signature, webhookSecret)) {
    auditLog('webhook_signature_rejected', { provider: 'famgateway' });
    recordSuspiciousSignal(req, 'webhook_signature_rejected');
    res.status(401).json({ error: 'Invalid webhook signature.' });
    return;
  }

  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  const data = body.data && typeof body.data === 'object' ? (body.data as Record<string, unknown>) : body;
  const externalOrderId = typeof data.order_id === 'string' ? data.order_id.trim() : '';
  if (!externalOrderId || externalOrderId.length > 128) {
    res.status(400).json({ error: 'Missing order_id in webhook payload.' });
    return;
  }

  let session: QrSessionRecord | undefined;
  for (const record of qrSessions.values()) {
    if (record.mode === 'famgateway' && record.externalOrderId === externalOrderId) {
      session = record;
      break;
    }
  }
  if (!session) {
    auditLog('webhook_order_unknown', { provider: 'famgateway', externalOrderId });
    res.status(200).json({ received: true, matched: false });
    return;
  }

  if (session.status === 'paid') {
    res.status(200).json({ received: true, duplicate: true });
    return;
  }

  const result = evaluateFamGatewayStatusPayload(body, [
    session.payableAmountInr ?? session.amountInr,
    session.amountInr,
  ]);
  if (result.currencyMismatch) {
    auditLog('currency_mismatch_blocked', {
      provider: 'famgateway',
      sessionId: session.sessionId,
      currency: result.currency,
    });
    recordSuspiciousSignal(req, 'currency_mismatch_blocked', session.uid);
    res.status(400).json({ error: 'Unexpected payment currency.' });
    return;
  }
  if (result.isExpired) {
    session.status = 'expired';
    savePersistedQrState();
    auditLog('qr_expired', { sessionId: session.sessionId, source: 'webhook' });
    res.status(200).json({ received: true, status: 'expired' });
    return;
  }
  if (result.isPaid) {
    const paymentRef = result.utr || externalOrderId;
    const orderKey = `fg:order:${externalOrderId}`;
    const refKey = `fg:${paymentRef}`;
    if (verifiedPaymentIds.has(orderKey) || verifiedPaymentIds.has(refKey)) {
      auditLog('replay_blocked', { sessionId: session.sessionId, source: 'webhook' });
      recordSuspiciousSignal(req, 'replay_blocked', session.uid);
      res.status(200).json({ received: true, duplicate: true });
      return;
    }
    verifiedPaymentIds.add(orderKey);
    verifiedPaymentIds.add(refKey);
    session.status = 'paid';
    session.paymentId = paymentRef;
    savePersistedQrState();
    auditLog('qr_paid', { sessionId: session.sessionId, amountInr: session.amountInr, currency: 'INR', source: 'webhook' });
    res.status(200).json({ received: true, status: 'paid' });
    return;
  }

  res.status(200).json({ received: true, status: result.rawStatus });
});

// Verified against Razorpay official docs: header `X-Razorpay-Signature`, HMAC-SHA256 hex digest of raw body
// using dedicated `RAZORPAY_WEBHOOK_SECRET` (distinct from API key secret), with `X-Razorpay-Event-Id` replay guard.
app.post('/api/payments/razorpay/webhook', (req: RawBodyRequest, res: Response) => {
  if (!enforceRateLimit(req, res, 'rzp_webhook', 60, 60_000)) return;
  const webhookSecret = getRazorpayWebhookSecret();
  if (!webhookSecret) {
    res.status(503).json({ error: 'Razorpay webhook secret is not configured.' });
    return;
  }
  const signature = String(req.headers['x-razorpay-signature'] || '').trim();
  const rawBody = req.rawBody || '';
  if (!signature || !rawBody || !verifyHmacSignatureHex(rawBody, signature, webhookSecret)) {
    auditLog('webhook_signature_rejected', { provider: 'razorpay' });
    recordSuspiciousSignal(req, 'webhook_signature_rejected');
    res.status(401).json({ error: 'Invalid webhook signature.' });
    return;
  }

  const eventId = String(req.headers['x-razorpay-event-id'] || '').trim().slice(0, 128);
  if (eventId && processedWebhookEventIds.has(`rzp:evt:${eventId}`)) {
    auditLog('webhook_duplicate_event', { provider: 'razorpay' });
    res.status(200).json({ received: true, duplicate: true });
    return;
  }

  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
    event?: unknown;
    payload?: {
      payment?: {
        entity?: {
          id?: unknown;
          order_id?: unknown;
          amount?: unknown;
          currency?: unknown;
          status?: unknown;
        };
      };
    };
  };
  const eventName = typeof body.event === 'string' ? body.event.trim() : '';
  const entity = body.payload?.payment?.entity;
  const paymentId = typeof entity?.id === 'string' ? entity.id.trim() : '';
  const orderId = typeof entity?.order_id === 'string' ? entity.order_id.trim() : '';
  const currency = typeof entity?.currency === 'string' ? entity.currency.trim().toUpperCase() : '';
  const amountPaise = Number(entity?.amount);
  const status = typeof entity?.status === 'string' ? entity.status.trim().toLowerCase() : '';

  if (eventName !== 'payment.captured' && eventName !== 'order.paid') {
    if (eventId) {
      processedWebhookEventIds.add(`rzp:evt:${eventId}`);
      savePersistedQrState();
    }
    res.status(200).json({ received: true, ignored: true });
    return;
  }

  if (currency !== 'INR') {
    auditLog('currency_mismatch_blocked', { provider: 'razorpay', currency });
    recordSuspiciousSignal(req, 'currency_mismatch_blocked', orderId || undefined);
    res.status(400).json({ error: 'Unexpected payment currency.' });
    return;
  }

  const pending = orderId ? pendingOrders.get(orderId) : undefined;
  if (!pending) {
    res.status(200).json({ received: true, matched: false });
    return;
  }

  if (!Number.isFinite(amountPaise) || amountPaise !== pending.amountPaise || (status && status !== 'captured')) {
    auditLog('amount_or_status_mismatch', { provider: 'razorpay', orderId });
    recordSuspiciousSignal(req, 'amount_or_status_mismatch', pending.uid);
    res.status(400).json({ error: 'Payment amount or status mismatch.' });
    return;
  }

  const orderKey = `rzp:${orderId}`;
  if (verifiedPaymentIds.has(orderKey) || (paymentId && verifiedPaymentIds.has(paymentId))) {
    if (eventId) processedWebhookEventIds.add(`rzp:evt:${eventId}`);
    savePersistedQrState();
    res.status(200).json({ received: true, duplicate: true });
    return;
  }

  pendingOrders.delete(orderId);
  verifiedPaymentIds.add(orderKey);
  if (paymentId) verifiedPaymentIds.add(paymentId);
  if (eventId) processedWebhookEventIds.add(`rzp:evt:${eventId}`);
  savePersistedQrState();
  auditLog('rzp_webhook_verified', { orderId, amountInr: pending.amountInr, currency: 'INR' });
  res.status(200).json({ received: true, status: 'paid' });
});

app.post('/api/payments/qr/create', async (req: Request, res: Response) => {
  if (!isAllowedBrowserOrigin(req)) {
    auditLog('origin_rejected', { route: 'qr_create' });
    res.status(403).json({ error: 'Cross-origin payment request blocked.' });
    return;
  }
  if (!enforceRateLimit(req, res, 'qr_create', 10, 60_000)) return;
  cleanupExpiredOrders();
  const fg = getFamGatewayConfig();
  const creds = getRazorpayCredentials();
  const upi = getDirectUpiConfig();

  if (!fg && !creds && !upi) {
    res.status(503).json({
      error:
        'FamGateway is not configured yet. Add FAMGATEWAY_API_KEY in Settings → Secrets for automatic UPI QR balance credits.',
    });
    return;
  }

  const user = await verifyFirebaseBearerToken(req);
  if (!user) {
    auditLog('auth_rejected', { route: 'qr_create' });
    res.status(401).json({ error: 'Please sign in with Google to generate a payment QR code.' });
    return;
  }
  if (!enforceRateLimit(req, res, 'qr_create_user', 8, 60_000, user.uid)) return;

  const rawAmount = Number((req.body as { amountInr?: unknown } | undefined)?.amountInr);
  const validation = validateDepositAmountInr(rawAmount);
  if (!validation.valid) {
    res.status(400).json({ error: validation.error || 'Invalid deposit amount.' });
    return;
  }

  const breakdown = calculateDepositBonusInr(rawAmount);
  const amountPaise = inrToPaise(breakdown.amountInr);
  const nowMs = Date.now();
  const expiresAt = nowMs + QR_SESSION_TTL_SECONDS * 1000;
  const sessionId = `QR${nowMs.toString(36).toUpperCase()}${crypto.randomBytes(8).toString('hex').toUpperCase()}`;

  if (fg) {
    try {
      const customerName = (user.email.split('@')[0] || 'PulseSMM User').slice(0, 60);
      const fgResp = await fetch(`${fg.baseUrl}/api/create-order`, {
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
        console.error('FamGateway create-order error:', fgResp.status);
        res.status(502).json({ error: 'Could not create payment QR order with FamGateway.' });
        return;
      }

      const rawJson = (await fgResp.json()) as unknown;
      const parsed = parseFamGatewayOrderResponse(rawJson, breakdown.amountInr);
      if (!parsed || (!parsed.qrUrl && !parsed.upiIntent && !parsed.checkoutUrl)) {
        res.status(502).json({ error: 'FamGateway returned an incomplete QR order response.' });
        return;
      }

      const record: QrSessionRecord = {
        sessionId,
        uid: user.uid,
        email: user.email,
        mode: 'famgateway',
        externalOrderId: parsed.orderId,
        payableAmountInr: parsed.payableAmountInr,
        amountInr: breakdown.amountInr,
        amountPaise,
        bonusRate: breakdown.bonusRate,
        bonusInr: breakdown.bonusInr,
        totalCreditInr: breakdown.totalCreditInr,
        status: 'pending',
        createdAt: nowMs,
        expiresAt,
      };
      qrSessions.set(sessionId, record);
      savePersistedQrState();

      res.json({
        sessionId,
        mode: 'famgateway',
        qrImageUrl: parsed.qrUrl,
        upiDeepLink: parsed.upiIntent,
        checkoutUrl: parsed.checkoutUrl,
        payableAmountInr: parsed.payableAmountInr,
        amountInr: breakdown.amountInr,
        bonusRate: breakdown.bonusRate,
        bonusInr: breakdown.bonusInr,
        totalCreditInr: breakdown.totalCreditInr,
        expiresAt: record.expiresAt,
      });
      return;
    } catch (err) {
      console.error('FamGateway create-order request failed:', err);
      res.status(502).json({ error: 'FamGateway is temporarily unreachable. Please try again.' });
      return;
    }
  }

  if (creds) {
    try {
      const basicAuth = Buffer.from(`${creds.keyId}:${creds.keySecret}`).toString('base64');
      const closeBy = Math.floor(expiresAt / 1000);
      const rzpResp = await fetch('https://api.razorpay.com/v1/payments/qr_codes', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${basicAuth}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          type: 'upi_qr',
          name: 'PulseSMM Wallet',
          usage: 'single_use',
          fixed_amount: true,
          payment_amount: amountPaise,
          description: `Wallet top-up ${sessionId}`,
          close_by: closeBy,
          notes: {
            uid: user.uid,
            email: user.email,
            sessionId,
          },
        }),
        signal: AbortSignal.timeout(10000),
      });

      if (!rzpResp.ok) {
        console.error('Razorpay QR create error:', rzpResp.status);
        res.status(502).json({ error: 'Could not generate dynamic UPI QR code from Razorpay.' });
        return;
      }

      const qrData = (await rzpResp.json()) as {
        id: string;
        image_url?: string;
        close_by?: number;
      };

      const record: QrSessionRecord = {
        sessionId,
        uid: user.uid,
        email: user.email,
        mode: 'razorpay_qr',
        razorpayQrId: qrData.id,
        amountInr: breakdown.amountInr,
        amountPaise,
        bonusRate: breakdown.bonusRate,
        bonusInr: breakdown.bonusInr,
        totalCreditInr: breakdown.totalCreditInr,
        status: 'pending',
        createdAt: nowMs,
        expiresAt: qrData.close_by ? qrData.close_by * 1000 : expiresAt,
      };
      qrSessions.set(sessionId, record);
      savePersistedQrState();
      auditLog('qr_created', { sessionId, mode: 'razorpay_qr', amountInr: breakdown.amountInr });

      res.json({
        sessionId,
        mode: 'razorpay_qr',
        qrImageUrl: qrData.image_url || null,
        amountInr: breakdown.amountInr,
        bonusRate: breakdown.bonusRate,
        bonusInr: breakdown.bonusInr,
        totalCreditInr: breakdown.totalCreditInr,
        expiresAt: record.expiresAt,
      });
      return;
    } catch (err) {
      console.error('Razorpay QR request failed:', err);
      res.status(502).json({ error: 'Payment gateway temporarily unreachable.' });
      return;
    }
  }

  // Direct UPI QR fallback (honest UTR review — never auto-credits without bank verification)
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
    amountInr: breakdown.amountInr,
    amountPaise,
    bonusRate: breakdown.bonusRate,
    bonusInr: breakdown.bonusInr,
    totalCreditInr: breakdown.totalCreditInr,
    status: 'pending',
    createdAt: nowMs,
    expiresAt,
  };
  qrSessions.set(sessionId, record);
  savePersistedQrState();
  auditLog('qr_created', { sessionId, mode: 'direct_upi', amountInr: breakdown.amountInr });

  res.json({
    sessionId,
    mode: 'direct_upi',
    upiDeepLink,
    payeeName: upi!.payeeName,
    amountInr: breakdown.amountInr,
    bonusRate: breakdown.bonusRate,
    bonusInr: breakdown.bonusInr,
    totalCreditInr: breakdown.totalCreditInr,
    expiresAt,
  });
});

app.get('/api/payments/qr/status/:sessionId', async (req: Request, res: Response) => {
  if (!enforceRateLimit(req, res, 'qr_status', 35, 60_000)) return;
  const sessionId = typeof req.params.sessionId === 'string' ? req.params.sessionId.trim() : '';
  if (!/^[a-zA-Z0-9_-]{6,64}$/.test(sessionId)) {
    res.status(400).json({ error: 'Invalid QR session ID.' });
    return;
  }

  const user = await verifyFirebaseBearerToken(req);
  if (!user) {
    auditLog('auth_rejected', { route: 'qr_status' });
    res.status(401).json({ error: 'Authentication required to check payment status.' });
    return;
  }
  if (!enforceRateLimit(req, res, 'qr_status_user', 30, 60_000, user.uid)) return;

  const session = qrSessions.get(sessionId);
  if (!session) {
    res.status(404).json({ error: 'QR session not found or expired.' });
    return;
  }

  if (session.uid !== user.uid) {
    res.status(403).json({ error: 'This QR session belongs to a different account.' });
    return;
  }

  if (session.status === 'paid') {
    const alreadyCredited = Boolean(session.creditedClientNotified);
    session.creditedClientNotified = true;
    res.json({
      status: 'paid',
      alreadyCredited,
      paymentId: session.paymentId,
      amountInr: session.amountInr,
      bonusRate: session.bonusRate,
      bonusInr: session.bonusInr,
      totalCreditInr: session.totalCreditInr,
    });
    return;
  }

  const remainingSeconds = Math.max(0, Math.floor((session.expiresAt - Date.now()) / 1000));
  if (remainingSeconds <= 0) {
    session.status = 'expired';
    res.json({ status: 'expired', remainingSeconds: 0 });
    return;
  }

  if (session.mode === 'famgateway' && session.externalOrderId) {
    const fg = getFamGatewayConfig();
    if (!fg) {
      res.status(503).json({ error: 'FamGateway is no longer configured on this server.' });
      return;
    }
    try {
      const verifyResp = await fetch(
        `${fg.baseUrl}/api/verify-order.php?order_id=${encodeURIComponent(session.externalOrderId)}`,
        {
          headers: {
            'X-Api-Key': fg.apiKey,
            Authorization: `Bearer ${fg.apiKey}`,
          },
          signal: AbortSignal.timeout(10000),
        }
      );
      if (!verifyResp.ok) {
        console.warn('FamGateway verify-order HTTP error:', verifyResp.status, 'session:', session.sessionId);
        res.json({
          status: 'pending',
          remainingSeconds,
          gatewayStatus: `http_${verifyResp.status}`,
          gatewayMessage:
            verifyResp.status === 401 || verifyResp.status === 403
              ? 'FamGateway rejected the API key. Double-check FAMGATEWAY_API_KEY in Settings → Secrets.'
              : verifyResp.status === 429
                ? 'FamGateway rate limit reached — retrying automatically.'
                : `FamGateway returned HTTP ${verifyResp.status} while checking payment status.`,
        });
        return;
      }

      const rawJson = (await verifyResp.json()) as unknown;
      const expectedAmounts = [session.payableAmountInr ?? session.amountInr, session.amountInr];
      const result = evaluateFamGatewayStatusPayload(rawJson, expectedAmounts);
      console.log('FamGateway verify-order check:', {
        sessionId: session.sessionId,
        rawStatus: result.rawStatus,
        isPaid: result.isPaid,
        isExpired: result.isExpired,
        hasUtr: Boolean(result.utr),
        paidAmountInr: result.paidAmountInr,
        expectedAmounts,
      });

      if (result.currencyMismatch) {
        auditLog('currency_mismatch_blocked', {
          provider: 'famgateway',
          sessionId: session.sessionId,
          currency: result.currency,
        });
        recordSuspiciousSignal(req, 'currency_mismatch_blocked', session.uid);
        res.json({
          status: 'pending',
          remainingSeconds,
          gatewayStatus: 'currency_mismatch',
          gatewayMessage: 'Payment currency mismatch detected. Contact support.',
        });
        return;
      }
      if (result.isExpired) {
        session.status = 'expired';
        savePersistedQrState();
        res.json({ status: 'expired', remainingSeconds: 0 });
        return;
      }
      if (result.isPaid) {
        const paymentRef = result.utr || session.externalOrderId;
        const orderKey = `fg:order:${session.externalOrderId}`;
        const dedupeKey = `fg:${paymentRef}`;
        if (!verifiedPaymentIds.has(orderKey) && !verifiedPaymentIds.has(dedupeKey)) {
          verifiedPaymentIds.add(orderKey);
          verifiedPaymentIds.add(dedupeKey);
          session.status = 'paid';
          session.paymentId = paymentRef;
          session.creditedClientNotified = true;
          savePersistedQrState();
          auditLog('qr_paid', { sessionId: session.sessionId, amountInr: session.amountInr, source: 'poll' });
          res.json({
            status: 'paid',
            alreadyCredited: false,
            paymentId: paymentRef,
            amountInr: session.amountInr,
            bonusRate: session.bonusRate,
            bonusInr: session.bonusInr,
            totalCreditInr: session.totalCreditInr,
          });
          return;
        }
        res.json({
          status: 'paid',
          alreadyCredited: true,
          paymentId: paymentRef,
          amountInr: session.amountInr,
          bonusRate: session.bonusRate,
          bonusInr: session.bonusInr,
          totalCreditInr: session.totalCreditInr,
        });
        return;
      }
      res.json({
        status: 'pending',
        remainingSeconds,
        gatewayStatus: result.rawStatus,
      });
      return;
    } catch (err) {
      console.error('FamGateway verify-order poll failed:', err);
      res.json({
        status: 'pending',
        remainingSeconds,
        gatewayStatus: 'network_error',
        gatewayMessage: 'Temporary network issue checking FamGateway — retrying automatically.',
      });
      return;
    }
  }

  if (session.mode === 'razorpay_qr' && session.razorpayQrId) {
    const creds = getRazorpayCredentials();
    if (!creds) {
      res.status(503).json({ error: 'Razorpay credentials are no longer configured.' });
      return;
    }
    try {
      const basicAuth = Buffer.from(`${creds.keyId}:${creds.keySecret}`).toString('base64');
      const pollResp = await fetch(
        `https://api.razorpay.com/v1/payments/qr_codes/${encodeURIComponent(session.razorpayQrId)}/payments`,
        {
          headers: { Authorization: `Basic ${basicAuth}` },
          signal: AbortSignal.timeout(10000),
        }
      );
      if (pollResp.ok) {
        const payload = (await pollResp.json()) as {
          items?: Array<{ id?: string; amount?: number; status?: string; currency?: string }>;
        };
        const match = (payload.items || []).find(
          (item) =>
            item.id &&
            !verifiedPaymentIds.has(item.id) &&
            item.currency === 'INR' &&
            item.amount === session.amountPaise &&
            (item.status === 'captured' || item.status === 'authorized')
        );
        if (match?.id) {
          verifiedPaymentIds.add(match.id);
          session.status = 'paid';
          session.paymentId = match.id;
          session.creditedClientNotified = true;
          savePersistedQrState();
          auditLog('qr_paid', { sessionId: session.sessionId, mode: 'razorpay_qr', amountInr: session.amountInr });
          res.json({
            status: 'paid',
            alreadyCredited: false,
            paymentId: match.id,
            amountInr: session.amountInr,
            bonusRate: session.bonusRate,
            bonusInr: session.bonusInr,
            totalCreditInr: session.totalCreditInr,
          });
          return;
        }
      }
    } catch (err) {
      console.error('Razorpay QR status poll failed:', err);
    }
  }

  res.json({
    status: 'pending',
    remainingSeconds,
  });
});

app.post('/api/payments/razorpay/order', async (req: Request, res: Response) => {
  if (!isAllowedBrowserOrigin(req)) {
    res.status(403).json({ error: 'Cross-origin payment request blocked.' });
    return;
  }
  if (!enforceRateLimit(req, res, 'rzp_order', 10, 60_000)) return;
  cleanupExpiredOrders();
  const creds = getRazorpayCredentials();
  if (!creds) {
    res.status(503).json({
      error: 'Razorpay is not configured yet. Add RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in Settings → Secrets.',
    });
    return;
  }

  const user = await verifyFirebaseBearerToken(req);
  if (!user) {
    auditLog('auth_rejected', { route: 'rzp_order' });
    res.status(401).json({ error: 'Please sign in with Google to make a live payment.' });
    return;
  }
  if (!enforceRateLimit(req, res, 'rzp_order_user', 8, 60_000, user.uid)) return;

  const rawAmount = Number((req.body as { amountInr?: unknown } | undefined)?.amountInr);
  const validation = validateDepositAmountInr(rawAmount);
  if (!validation.valid) {
    res.status(400).json({ error: validation.error || 'Invalid deposit amount.' });
    return;
  }

  const breakdown = calculateDepositBonusInr(rawAmount);
  const amountPaise = inrToPaise(breakdown.amountInr);
  const receipt = `psm_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`.slice(0, 40);

  try {
    const basicAuth = Buffer.from(`${creds.keyId}:${creds.keySecret}`).toString('base64');
    const rzpResp = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basicAuth}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        amount: amountPaise,
        currency: 'INR',
        receipt,
        notes: {
          uid: user.uid,
          email: user.email,
        },
      }),
      signal: AbortSignal.timeout(10000),
    });

    if (!rzpResp.ok) {
      console.error('Razorpay order error:', rzpResp.status);
      res.status(502).json({ error: 'Could not create payment order with Razorpay.' });
      return;
    }

    const rzpOrder = (await rzpResp.json()) as { id: string; amount: number; currency: string };
    pendingOrders.set(rzpOrder.id, {
      orderId: rzpOrder.id,
      uid: user.uid,
      email: user.email,
      amountInr: breakdown.amountInr,
      amountPaise: rzpOrder.amount,
      bonusRate: breakdown.bonusRate,
      bonusInr: breakdown.bonusInr,
      totalCreditInr: breakdown.totalCreditInr,
      createdAt: Date.now(),
    });
    auditLog('rzp_order_created', { orderId: rzpOrder.id, amountInr: breakdown.amountInr });

    res.json({
      orderId: rzpOrder.id,
      amountPaise: rzpOrder.amount,
      currency: rzpOrder.currency,
      keyId: creds.keyId,
      bonusRate: breakdown.bonusRate,
      bonusInr: breakdown.bonusInr,
      totalCreditInr: breakdown.totalCreditInr,
    });
  } catch (err) {
    console.error('Razorpay order request failed:', err);
    res.status(502).json({ error: 'Payment gateway temporarily unreachable.' });
  }
});

app.post('/api/payments/razorpay/verify', async (req: Request, res: Response) => {
  if (!isAllowedBrowserOrigin(req)) {
    res.status(403).json({ error: 'Cross-origin payment request blocked.' });
    return;
  }
  if (!enforceRateLimit(req, res, 'rzp_verify', 15, 60_000)) return;
  const creds = getRazorpayCredentials();
  if (!creds) {
    res.status(503).json({ error: 'Razorpay is not configured on this server.' });
    return;
  }

  const user = await verifyFirebaseBearerToken(req);
  if (!user) {
    auditLog('auth_rejected', { route: 'rzp_verify' });
    res.status(401).json({ error: 'Authentication required to verify payment.' });
    return;
  }
  if (!enforceRateLimit(req, res, 'rzp_verify_user', 10, 60_000, user.uid)) return;

  const body = (req.body || {}) as {
    razorpay_order_id?: unknown;
    razorpay_payment_id?: unknown;
    razorpay_signature?: unknown;
  };

  const orderId = typeof body.razorpay_order_id === 'string' ? body.razorpay_order_id.trim() : '';
  const paymentId = typeof body.razorpay_payment_id === 'string' ? body.razorpay_payment_id.trim() : '';
  const signature = typeof body.razorpay_signature === 'string' ? body.razorpay_signature.trim() : '';

  if (!orderId || !paymentId || !signature || orderId.length > 100 || paymentId.length > 100 || signature.length > 256) {
    res.status(400).json({ error: 'Invalid payment verification payload.' });
    return;
  }

  if (verifiedPaymentIds.has(paymentId) || verifiedPaymentIds.has(`rzp:${orderId}`)) {
    auditLog('replay_blocked', { route: 'rzp_verify' });
    res.status(409).json({ error: 'This payment has already been credited.' });
    return;
  }

  const pending = pendingOrders.get(orderId);
  if (!pending || Date.now() - pending.createdAt > PENDING_ORDER_TTL_MS) {
    pendingOrders.delete(orderId);
    res.status(404).json({ error: 'Payment order not found or expired.' });
    return;
  }

  if (pending.uid !== user.uid) {
    res.status(403).json({ error: 'Payment order does not belong to the signed-in account.' });
    return;
  }

  if (!verifyRazorpaySignature(orderId, paymentId, signature, creds.keySecret)) {
    auditLog('signature_rejected', { route: 'rzp_verify', orderId });
    res.status(400).json({ error: 'Payment signature verification failed.' });
    return;
  }

  pendingOrders.delete(orderId);
  verifiedPaymentIds.add(paymentId);
  verifiedPaymentIds.add(`rzp:${orderId}`);
  savePersistedQrState();
  auditLog('rzp_verified', { orderId, amountInr: pending.amountInr });

  res.json({
    verified: true,
    orderId,
    paymentId,
    amountInr: pending.amountInr,
    bonusRate: pending.bonusRate,
    bonusInr: pending.bonusInr,
    totalCreditInr: pending.totalCreditInr,
  });
});

app.use('/api', (_req: Request, res: Response) => {
  res.status(404).json({ error: 'API route not found.' });
});

app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
  const status =
    typeof err === 'object' && err !== null && 'status' in err && Number((err as { status?: number }).status) >= 400
      ? Number((err as { status?: number }).status)
      : 500;
  if (status >= 500) {
    console.error('Unhandled server error on', req.method, req.path);
  }
  if (res.headersSent) return;
  res.status(status).json({
    error: status === 400 ? 'Invalid request payload.' : 'Unable to process request right now.',
  });
});

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';
  const port = Number(process.env.PORT) || 3000;

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (req: Request, res: Response) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({ error: 'API route not found.' });
        return;
      }
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`PulseSMM server listening on http://localhost:${port}`);
  });
}

void startServer();
