import crypto, { type JsonWebKey } from 'node:crypto';

export const FIREBASE_JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

const DEFAULT_CACHE_TTL_MS = 60 * 60 * 1000;
const MIN_CACHE_TTL_MS = 60 * 1000;
const MAX_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const UNKNOWN_KID_REFRESH_COOLDOWN_MS = 30 * 1000;
const CLOCK_SKEW_SECONDS = 30;

export interface VerifiedFirebaseToken {
  uid: string;
  email: string;
  emailVerified: boolean;
  signInProvider: string | null;
  authTime: number | null;
  issuedAt: number;
  expiresAt: number;
}

interface JwksCacheEntry {
  keys: Map<string, crypto.KeyObject>;
  expiresAtMs: number;
  lastFetchMs: number;
}

const jwksCache = new Map<string, JwksCacheEntry>();

function parseMaxAgeMs(cacheControlHeader: string | null): number {
  if (!cacheControlHeader) return DEFAULT_CACHE_TTL_MS;
  const match = cacheControlHeader.match(/max-age=(\d+)/i);
  if (!match) return DEFAULT_CACHE_TTL_MS;
  const seconds = Number(match[1]);
  if (!Number.isFinite(seconds) || seconds <= 0) return DEFAULT_CACHE_TTL_MS;
  return Math.min(MAX_CACHE_TTL_MS, Math.max(MIN_CACHE_TTL_MS, seconds * 1000));
}

function decodeBase64UrlJson<T>(segment: string): T | null {
  try {
    if (!segment || !/^[A-Za-z0-9_-]+$/.test(segment)) return null;
    const raw = Buffer.from(segment, 'base64url').toString('utf8');
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as T) : null;
  } catch {
    return null;
  }
}

async function fetchJwks(
  jwksUrl: string,
  fetchImpl: typeof fetch,
  nowMs: number
): Promise<JwksCacheEntry | null> {
  try {
    const resp = await fetchImpl(jwksUrl, {
      method: 'GET',
      signal: AbortSignal.timeout(8000),
    });
    if (!resp.ok) return null;
    const body = (await resp.json()) as { keys?: Array<JsonWebKey & { kid?: string; alg?: string; kty?: string }> };
    if (!body || !Array.isArray(body.keys)) return null;
    const map = new Map<string, crypto.KeyObject>();
    for (const jwk of body.keys) {
      if (typeof jwk.kid === 'string' && jwk.kid.length > 0 && jwk.kty === 'RSA') {
        try {
          const keyObj = crypto.createPublicKey({ key: jwk, format: 'jwk' });
          map.set(jwk.kid, keyObj);
        } catch {
          // Skip malformed key entries safely
        }
      }
    }
    if (map.size === 0) return null;
    const ttlMs = parseMaxAgeMs(resp.headers.get('cache-control'));
    const entry: JwksCacheEntry = {
      keys: map,
      expiresAtMs: nowMs + ttlMs,
      lastFetchMs: nowMs,
    };
    jwksCache.set(jwksUrl, entry);
    return entry;
  } catch {
    return null;
  }
}

async function getSigningKey(
  kid: string,
  jwksUrl: string,
  fetchImpl: typeof fetch,
  nowMs: number
): Promise<crypto.KeyObject | null> {
  const cached = jwksCache.get(jwksUrl);
  if (cached && nowMs < cached.expiresAtMs) {
    const hit = cached.keys.get(kid);
    if (hit) return hit;
    if (nowMs - cached.lastFetchMs < UNKNOWN_KID_REFRESH_COOLDOWN_MS) {
      return null;
    }
  }
  const refreshed = await fetchJwks(jwksUrl, fetchImpl, nowMs);
  return refreshed?.keys.get(kid) ?? null;
}

export function clearJwksCacheForTests(): void {
  jwksCache.clear();
}

/**
 * Cryptographically verifies a Firebase ID token (RS256) against Google's public JWKS.
 * Requires NO Google Cloud IAM roles (works on Starter Tier).
 *
 * NOTE: This does NOT check token revocation (e.g. signOut/password reset revocation),
 * because checking revocation requires IAM role `roles/firebaseauth.viewer` (Phase B).
 */
export async function verifyFirebaseIdTokenWithJwks(
  idToken: string,
  expectedProjectId: string,
  options?: {
    jwksUrl?: string;
    fetchImpl?: typeof fetch;
    nowMs?: number;
    requireVerifiedEmail?: boolean;
  }
): Promise<VerifiedFirebaseToken | null> {
  if (!idToken || typeof idToken !== 'string' || idToken.length > 4096) return null;
  if (!expectedProjectId || typeof expectedProjectId !== 'string') return null;

  const parts = idToken.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;
  if (!headerB64 || !payloadB64 || !sigB64 || !/^[A-Za-z0-9_-]+$/.test(sigB64)) return null;

  const header = decodeBase64UrlJson<{ alg?: unknown; kid?: unknown; typ?: unknown }>(headerB64);
  if (!header || header.alg !== 'RS256' || typeof header.kid !== 'string' || header.kid.length === 0 || header.kid.length > 128) {
    return null;
  }

  const payload = decodeBase64UrlJson<{
    iss?: unknown;
    aud?: unknown;
    sub?: unknown;
    exp?: unknown;
    iat?: unknown;
    auth_time?: unknown;
    email?: unknown;
    email_verified?: unknown;
    firebase?: { sign_in_provider?: unknown };
  }>(payloadB64);
  if (!payload) return null;

  const nowMs = options?.nowMs ?? Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const expectedIssuer = `https://securetoken.google.com/${expectedProjectId}`;

  if (payload.iss !== expectedIssuer) return null;
  if (payload.aud !== expectedProjectId) return null;
  if (typeof payload.sub !== 'string' || payload.sub.length < 1 || payload.sub.length > 128 || !/^[a-zA-Z0-9_-]+$/.test(payload.sub)) {
    return null;
  }
  if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp) || payload.exp <= nowSec - CLOCK_SKEW_SECONDS) {
    return null;
  }
  if (typeof payload.iat !== 'number' || !Number.isFinite(payload.iat) || payload.iat > nowSec + CLOCK_SKEW_SECONDS) {
    return null;
  }
  if (
    payload.auth_time !== undefined &&
    (typeof payload.auth_time !== 'number' || !Number.isFinite(payload.auth_time) || payload.auth_time > nowSec + CLOCK_SKEW_SECONDS)
  ) {
    return null;
  }

  const email = typeof payload.email === 'string' ? payload.email.trim() : '';
  const emailVerified = payload.email_verified === true;
  if (options?.requireVerifiedEmail !== false && (!email || !emailVerified)) {
    return null;
  }

  const jwksUrl = options?.jwksUrl ?? FIREBASE_JWKS_URL;
  const fetchImpl = options?.fetchImpl ?? fetch;
  const publicKey = await getSigningKey(header.kid, jwksUrl, fetchImpl, nowMs);
  if (!publicKey) return null;

  try {
    const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, 'utf8');
    const signature = Buffer.from(sigB64, 'base64url');
    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(signingInput);
    verifier.end();
    if (!verifier.verify(publicKey, signature)) {
      return null;
    }
  } catch {
    return null;
  }

  const signInProvider =
    payload.firebase && typeof payload.firebase.sign_in_provider === 'string'
      ? payload.firebase.sign_in_provider
      : null;

  return {
    uid: payload.sub,
    email,
    emailVerified,
    signInProvider,
    authTime: typeof payload.auth_time === 'number' ? payload.auth_time : null,
    issuedAt: payload.iat,
    expiresAt: payload.exp,
  };
}
