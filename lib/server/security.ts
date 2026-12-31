import crypto from 'node:crypto';
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { verifyFirebaseIdTokenWithJwks } from '../../src/utils/jwksVerifier.ts';
import { checkSlidingWindowLimit } from '../../src/utils/paymentLogic.ts';
import {
  ALL_STAFF_PERMISSIONS,
  resolveEffectivePermissions,
  type AdminPermission,
} from '../../src/utils/adminPermissions.ts';

export interface FirebaseWebConfig {
  apiKey?: string;
  projectId?: string;
  recaptchaSiteKey?: string;
}

export interface VerifiedUser {
  uid: string;
  email: string;
}

export interface ApiRequest extends IncomingMessage {
  ip?: string;
  body?: unknown;
  rawBodyBuffer?: Buffer;
  query?: Record<string, string | string[] | undefined>;
  params?: Record<string, string | undefined>;
  socket: IncomingMessage['socket'];
}

export interface ApiResponse extends ServerResponse {
  status?: (code: number) => ApiResponse;
  json?: (body: unknown) => void;
}

const rateLimitBuckets = new Map<string, number[]>();
const suspiciousCounters = new Map<string, number[]>();

let cachedFirebaseConfig: FirebaseWebConfig | null = null;

export function loadFirebaseWebConfig(): FirebaseWebConfig {
  if (cachedFirebaseConfig) return cachedFirebaseConfig;
  const candidates = [
    path.resolve(process.cwd(), 'firebase-applet-config.json'),
    path.resolve(process.cwd(), '..', 'firebase-applet-config.json'),
  ];
  for (const configPath of candidates) {
    try {
      if (fs.existsSync(configPath)) {
        cachedFirebaseConfig = JSON.parse(fs.readFileSync(configPath, 'utf8')) as FirebaseWebConfig;
        return cachedFirebaseConfig;
      }
    } catch {
      // Try next candidate
    }
  }
  cachedFirebaseConfig = {};
  return cachedFirebaseConfig;
}

export function getFirebaseProjectId(): string {
  const envProj = (process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID || '').trim();
  if (envProj) return envProj;
  return (loadFirebaseWebConfig().projectId || '').trim();
}

export function isAppCheckConfigured(): boolean {
  const cfg = loadFirebaseWebConfig();
  return Boolean((cfg.recaptchaSiteKey || '').trim() || (process.env.VITE_RECAPTCHA_SITE_KEY || '').trim());
}

/**
 * Structured security audit logger.
 * Never pass API keys, bearer tokens, signatures, UTRs, customer emails, raw payloads,
 * or untrusted external order IDs into details.
 */
export function auditLog(
  event: string,
  details: Record<string, string | number | boolean | null | undefined>
): void {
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

export function getSingleHeader(req: ApiRequest, name: string): string | null {
  const raw = req.headers[name.toLowerCase()];
  if (raw === undefined) return null;
  if (Array.isArray(raw)) return null; // Reject duplicated security headers
  return typeof raw === 'string' ? raw.trim() : null;
}

export function getClientIp(req: ApiRequest): string {
  if (typeof req.ip === 'string' && req.ip.trim()) {
    return req.ip.trim().slice(0, 80);
  }
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim().slice(0, 80);
  }
  if (Array.isArray(forwarded) && forwarded[0]) {
    return forwarded[0].split(',')[0].trim().slice(0, 80);
  }
  return (req.socket?.remoteAddress || 'unknown').slice(0, 80);
}

export function recordSuspiciousSignal(req: ApiRequest, reason: string, subject?: string): void {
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
      subjectKind: subject ? 'account_or_session' : 'ip',
    });
  }
}

export function applyApiSecurityHeaders(res: ApiResponse, options?: { cacheControl?: string }): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (options?.cacheControl) {
    res.setHeader('Cache-Control', options.cacheControl);
  } else {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
  }
}

export function sendJson(
  res: ApiResponse,
  statusCode: number,
  body: unknown,
  options?: { cacheControl?: string }
): void {
  applyApiSecurityHeaders(res, options);
  if (typeof res.status === 'function' && typeof res.json === 'function') {
    const nextRes = res.status(statusCode);
    nextRes.json?.(body);
    return;
  }
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}

export function enforceRateLimit(
  req: ApiRequest,
  res: ApiResponse,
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
    sendJson(res, 429, {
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
      sendJson(res, 429, {
        error: `Too many attempts for this account. Please wait ${acctResult.retryAfterSeconds}s and try again.`,
      });
      return false;
    }
  }
  return true;
}

export function isAllowedBrowserOrigin(req: ApiRequest): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  if (Array.isArray(origin)) return false;
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const requestHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    if (requestHost && originHost === requestHost) return true;
    const appUrl = (process.env.APP_URL || '').trim();
    if (appUrl && new URL(appUrl).host.toLowerCase() === originHost) return true;
    const vercelUrl = (process.env.VERCEL_URL || '').trim();
    if (vercelUrl && vercelUrl.replace(/^https?:\/\//i, '').toLowerCase() === originHost) return true;
    return false;
  } catch {
    return false;
  }
}

export function isSafeExternalHttpsUrl(rawUrl: string): string | null {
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

/**
 * Reads FamGateway merchant credentials strictly from server-side environment variables.
 * Per official docs (https://famgateway.in/docs/webhooks.php), webhook HMAC-SHA256
 * uses `FAMGATEWAY_API_KEY` directly — no separate webhook secret exists.
 */
export function getFamGatewayConfig(): { apiKey: string; baseUrl: string } | null {
  const apiKey = normalizeEnvValue(process.env.FAMGATEWAY_API_KEY);
  if (!apiKey) return null;
  const rawBase = normalizeEnvValue(process.env.FAMGATEWAY_BASE_URL) || 'https://famgateway.in';
  const baseUrl = isSafeExternalHttpsUrl(rawBase);
  if (!baseUrl) return null;
  return { apiKey, baseUrl };
}

function normalizeEnvValue(raw: string | undefined): string {
  const trimmed = (raw || '').trim();
  return trimmed.replace(/^(["'])([\s\S]*)\1$/, '$2').trim();
}

export function getLuvSmmConfig(): { apiKey: string; apiUrl: string } | null {
  const apiKey = normalizeEnvValue(process.env.LUVSMM_API_KEY);
  if (!apiKey) return null;
  const rawUrl = normalizeEnvValue(process.env.LUVSMM_API_URL) || 'https://luvsmm.com/api/v2';
  const apiUrl = isSafeExternalHttpsUrl(rawUrl);
  if (!apiUrl) return null;
  return { apiKey, apiUrl };
}

export function getExchangeRateToInr(currency: string | undefined | null): number {
  const cur = (currency || 'INR').trim().toUpperCase();
  if (cur === 'INR') return 1;
  if (cur === 'USD') {
    const raw = Number((process.env.USD_TO_INR_RATE || '').trim());
    return Number.isFinite(raw) && raw > 1 && raw < 500 ? raw : 84;
  }
  if (cur === 'EUR') {
    const raw = Number((process.env.EUR_TO_INR_RATE || '').trim());
    return Number.isFinite(raw) && raw > 1 && raw < 500 ? raw : 91;
  }
  return 1;
}

export function getCronSecret(): string | null {
  const secret = (process.env.CRON_SECRET || '').trim();
  return secret.length >= 16 ? secret : null;
}

export function verifyCronBearerToken(req: ApiRequest): boolean {
  const expected = getCronSecret();
  if (!expected) return false;
  const authHeader = getSingleHeader(req, 'authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) return false;
  const provided = authHeader.slice(7).trim();
  if (!provided || provided.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(provided, 'utf8'), Buffer.from(expected, 'utf8'));
}

export function isProviderAuthError(raw: string | null | undefined): boolean {
  if (!raw) return false;
  return /invalid\s+(?:api[\s_-]*)?key|bad\s+(?:api[\s_-]*)?key|api[\s_-]*key|secret[\s_-]*key|access[\s_-]*token|unauthorized|forbidden|authentication\s+failed|access\s+denied|incorrect\s+key/i.test(
    raw
  );
}

export function sanitizeProviderErrorForCustomer(raw: string | null | undefined): string | null {
  if (!raw) return null;
  if (isProviderAuthError(raw)) {
    return 'Unable to verify status with the fulfillment provider right now. Your order is still being tracked.';
  }
  const cleaned = raw
    .replace(/https?:\/\/\S+/gi, '[upstream]')
    .replace(/luvsmm/gi, 'upstream provider')
    .replace(/key=[a-zA-Z0-9_-]+/gi, 'key=[redacted]')
    .replace(/psm_live_[a-zA-Z0-9]+/gi, '[redacted]')
    .trim();
  if (!cleaned) return null;
  return cleaned.slice(0, 180);
}

export function getCanonicalAppUrl(): string {
  const configured = (process.env.APP_URL || '').trim();
  if (configured && /^https:\/\//i.test(configured)) {
    return configured.replace(/\/+$/, '');
  }
  return 'https://smm-panel-beta-tan.vercel.app';
}

export function getAdminOwnerEmail(): string {
  return (process.env.ADMIN_OWNER_EMAIL || 'yuvrajfack@gmail.com').trim().toLowerCase();
}

export interface VerifiedAdmin extends VerifiedUser {
  role: 'owner' | 'staff';
  otpEmail?: string | null;
  permissions: AdminPermission[];
}

export type AdminAuthResult =
  | { status: 'unauthenticated' }
  | { status: 'forbidden'; user: VerifiedUser }
  | { status: 'authorized'; admin: VerifiedAdmin };

export async function verifyAdminCaller(
  req: ApiRequest,
  store: {
    isAdminStaffEmail(email: string): Promise<boolean>;
    getAdminStaffProfile?(email: string): Promise<{
      active: boolean;
      otpEmail: string | null;
      permissions: AdminPermission[] | null;
    } | null>;
  },
  verifyUserFn: typeof verifyFirebaseBearerToken = verifyFirebaseBearerToken
): Promise<AdminAuthResult> {
  const user = await verifyUserFn(req);
  if (!user) return { status: 'unauthenticated' };
  const normalizedEmail = user.email.trim().toLowerCase();
  if (!normalizedEmail) return { status: 'unauthenticated' };
  if (normalizedEmail === getAdminOwnerEmail()) {
    return {
      status: 'authorized',
      admin: {
        uid: user.uid,
        email: normalizedEmail,
        role: 'owner',
        otpEmail: normalizedEmail,
        permissions: [...ALL_STAFF_PERMISSIONS],
      },
    };
  }
  if (typeof store.getAdminStaffProfile === 'function') {
    const profile = await store.getAdminStaffProfile(normalizedEmail);
    if (profile && profile.active) {
      return {
        status: 'authorized',
        admin: {
          uid: user.uid,
          email: normalizedEmail,
          role: 'staff',
          otpEmail: profile.otpEmail || null,
          permissions: resolveEffectivePermissions('staff', profile.permissions),
        },
      };
    }
    return { status: 'forbidden', user: { uid: user.uid, email: normalizedEmail } };
  }
  const isStaff = await store.isAdminStaffEmail(normalizedEmail);
  if (isStaff) {
    return {
      status: 'authorized',
      admin: {
        uid: user.uid,
        email: normalizedEmail,
        role: 'staff',
        otpEmail: null,
        permissions: [...ALL_STAFF_PERMISSIONS],
      },
    };
  }
  return { status: 'forbidden', user: { uid: user.uid, email: normalizedEmail } };
}

export async function verifyFirebaseBearerToken(req: ApiRequest): Promise<VerifiedUser | null> {
  const authHeader = getSingleHeader(req, 'authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const idToken = authHeader.slice(7).trim();
  if (!idToken || idToken.length > 4096) return null;

  const projectId = getFirebaseProjectId();
  if (!projectId) return null;

  const verified = await verifyFirebaseIdTokenWithJwks(idToken, projectId, {
    requireVerifiedEmail: true,
  });
  if (!verified || !verified.uid || !verified.email) return null;
  return { uid: verified.uid, email: verified.email };
}

/**
 * Verifies FamGateway's `X-FamGateway-Signature` header using HMAC-SHA256 over the
 * exact raw request body `Buffer`, keyed directly with `FAMGATEWAY_API_KEY`.
 * Safe against missing, duplicated (array), malformed, non-hex, oversized, or unequal-length inputs.
 */
export function verifyHmacSignatureBuffer(
  rawBody: Buffer,
  headerValue: unknown,
  apiKey: string
): boolean {
  if (!Buffer.isBuffer(rawBody) || rawBody.length === 0 || !apiKey) return false;
  if (typeof headerValue !== 'string') return false;
  if (headerValue.length === 0 || headerValue.length > 256) return false;

  const cleanProvided = headerValue.trim().replace(/^sha256=/i, '').toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(cleanProvided)) return false;

  const sigBuf = Buffer.from(cleanProvided, 'hex');
  const expBuf = crypto.createHmac('sha256', apiKey).update(rawBody).digest();

  if (sigBuf.length !== 32 || expBuf.length !== 32) return false;
  return crypto.timingSafeEqual(sigBuf, expBuf);
}

/**
 * Reads the exact raw request body bytes with a strict max-byte guard.
 * Works across Express raw middleware AND Vercel Serverless Functions (`bodyParser: false`).
 */
export async function readRawBodyBuffer(req: ApiRequest, maxBytes = 65536): Promise<Buffer | null> {
  if (Buffer.isBuffer(req.rawBodyBuffer)) {
    return req.rawBodyBuffer.length <= maxBytes ? req.rawBodyBuffer : null;
  }
  if (Buffer.isBuffer(req.body)) {
    return req.body.length <= maxBytes ? req.body : null;
  }

  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const finish = (val: Buffer | null) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };

    req.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        finish(null);
        req.destroy();
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => finish(Buffer.concat(chunks)));
    req.on('error', () => finish(null));
  });
}

export async function readJsonBody(req: ApiRequest, maxBytes = 65536): Promise<Record<string, unknown> | null> {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body) && !Array.isArray(req.body)) {
    return req.body as Record<string, unknown>;
  }
  const raw = await readRawBodyBuffer(req, maxBytes);
  if (!raw || raw.length === 0) return {};
  try {
    const parsed = JSON.parse(raw.toString('utf8')) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function clearRateLimitsForTests(): void {
  rateLimitBuckets.clear();
  suspiciousCounters.clear();
}
