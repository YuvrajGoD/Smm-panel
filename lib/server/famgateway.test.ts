import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import test from 'node:test';
import {
  handleCheckQrStatus,
  handleFamGatewayWebhook,
  handlePaymentsConfig,
  handleWalletSummary,
} from './famgatewayHandlers.ts';
import { EphemeralSerializedStore, type QrSessionRecord } from './paymentStore.ts';
import {
  clearRateLimitsForTests,
  verifyHmacSignatureBuffer,
  type ApiRequest,
  type ApiResponse,
} from './security.ts';

const TEST_API_KEY = 'fg_test_only_not_a_real_secret_000111222';

function makeSession(overrides: Partial<QrSessionRecord> = {}): QrSessionRecord {
  const now = Date.now();
  return {
    sessionId: 'QRSESSION001',
    uid: 'user_alice',
    email: 'alice@example.com',
    mode: 'famgateway',
    externalOrderId: 'FG_ORDER_101',
    payableAmountInr: 100.04,
    payableAmountPaise: 10004,
    amountInr: 100,
    amountPaise: 10000,
    bonusRate: 0,
    bonusInr: 0,
    bonusPaise: 0,
    totalCreditInr: 100,
    totalCreditPaise: 10000,
    status: 'pending',
    createdAt: now,
    expiresAt: now + 300_000,
    ...overrides,
  };
}

function makeMockReq(params: {
  method: string;
  headers?: Record<string, string | string[]>;
  rawBody?: Buffer;
  ip?: string;
}): ApiRequest {
  const stream = new Readable({ read() {} });
  if (params.rawBody) {
    stream.push(params.rawBody);
  }
  stream.push(null);
  const req = stream as unknown as ApiRequest;
  req.method = params.method;
  req.headers = params.headers ?? {};
  req.ip = params.ip ?? '203.0.113.10';
  req.rawBodyBuffer = params.rawBody;
  return req;
}

function makeMockRes(): { res: ApiResponse; statusCode: number; jsonBody: Record<string, unknown>; headers: Map<string, string> } {
  const headers = new Map<string, string>();
  const holder = {
    statusCode: 200,
    jsonBody: {} as Record<string, unknown>,
    headers,
    res: {
      statusCode: 200,
      setHeader: (k: string, v: string | number | readonly string[]) => {
        headers.set(k.toLowerCase(), Array.isArray(v) ? v.join(',') : String(v));
      },
      status(code: number) {
        holder.statusCode = code;
        return holder.res;
      },
      json(body: unknown) {
        holder.jsonBody = body as Record<string, unknown>;
      },
      end(chunk?: string) {
        if (chunk) {
          holder.jsonBody = JSON.parse(chunk) as Record<string, unknown>;
        }
      },
    } as unknown as ApiResponse,
  };
  return holder;
}

function signRawBody(raw: Buffer, apiKey = TEST_API_KEY): string {
  return crypto.createHmac('sha256', apiKey).update(raw).digest('hex');
}

test('verifyHmacSignatureBuffer checks exact raw Buffer bytes and rejects malformed/duplicate inputs', () => {
  const raw = Buffer.from('{  "order_id" : "FG_1", "amount" : 100.04  }', 'utf8');
  const sig = signRawBody(raw);

  assert.equal(verifyHmacSignatureBuffer(raw, sig, TEST_API_KEY), true);
  assert.equal(verifyHmacSignatureBuffer(raw, `sha256=${sig}`, TEST_API_KEY), true);

  // Re-serialized compact JSON MUST fail signature check
  const compact = Buffer.from(JSON.stringify(JSON.parse(raw.toString('utf8'))), 'utf8');
  assert.equal(verifyHmacSignatureBuffer(compact, sig, TEST_API_KEY), false);

  // Malformed, missing, oversized, non-hex, wrong-key, and duplicate array headers MUST fail
  assert.equal(verifyHmacSignatureBuffer(raw, '', TEST_API_KEY), false);
  assert.equal(verifyHmacSignatureBuffer(raw, undefined, TEST_API_KEY), false);
  assert.equal(verifyHmacSignatureBuffer(raw, [sig, sig], TEST_API_KEY), false);
  assert.equal(verifyHmacSignatureBuffer(raw, 'abcd', TEST_API_KEY), false);
  assert.equal(verifyHmacSignatureBuffer(raw, 'z'.repeat(64), TEST_API_KEY), false);
  assert.equal(verifyHmacSignatureBuffer(raw, 'a'.repeat(300), TEST_API_KEY), false);
  assert.equal(verifyHmacSignatureBuffer(raw, sig, 'wrong_key'), false);
});

test('EphemeralSerializedStore serializes concurrent credits and prevents duplicate UTR reuse', async () => {
  const store = new EphemeralSerializedStore();
  await store.saveSession(makeSession());

  const [r1, r2, r3] = await Promise.all([
    store.applyServerVerifiedCreditAtomic({
      sessionId: 'QRSESSION001',
      gatewayOrderId: 'FG_ORDER_101',
      transactionReference: '412345678901',
      verifiedAmountPaise: 10004,
      currency: 'INR',
      source: 'webhook',
    }),
    store.applyServerVerifiedCreditAtomic({
      sessionId: 'QRSESSION001',
      gatewayOrderId: 'FG_ORDER_101',
      transactionReference: '412345678901',
      verifiedAmountPaise: 10004,
      currency: 'INR',
      source: 'poll',
    }),
    store.applyServerVerifiedCreditAtomic({
      sessionId: 'QRSESSION001',
      gatewayOrderId: 'FG_ORDER_101',
      transactionReference: '412345678901',
      verifiedAmountPaise: 10004,
      currency: 'INR',
      source: 'webhook',
    }),
  ]);

  const credited = [r1, r2, r3].filter((r) => r.outcome === 'credited');
  const dupes = [r1, r2, r3].filter((r) => r.outcome === 'duplicate');
  assert.equal(credited.length, 1);
  assert.equal(dupes.length, 2);

  // Attempting to reuse the SAME UTR on a second order must be blocked
  await store.saveSession(makeSession({ sessionId: 'QRSESSION002', externalOrderId: 'FG_ORDER_102' }));
  const reusedUtr = await store.applyServerVerifiedCreditAtomic({
    sessionId: 'QRSESSION002',
    gatewayOrderId: 'FG_ORDER_102',
    transactionReference: '412345678901',
    verifiedAmountPaise: 10004,
    currency: 'INR',
    source: 'webhook',
  });
  assert.equal(reusedUtr.outcome, 'duplicate');

  const summary = await store.getWalletSummary('user_alice');
  assert.equal(summary.balancePaise, 10000);
  assert.equal(summary.ledgerCount, 1);
  assert.equal(summary.durable, false);
  assert.equal(Object.isFrozen(summary.ledger[0]), true);
});

test('handlePaymentsConfig exposes FamGateway-only config with no Razorpay or secrets', () => {
  clearRateLimitsForTests();
  const prevKey = process.env.FAMGATEWAY_API_KEY;
  process.env.FAMGATEWAY_API_KEY = TEST_API_KEY;
  try {
    const req = makeMockReq({ method: 'GET' });
    const mockRes = makeMockRes();
    handlePaymentsConfig(req, mockRes.res, new EphemeralSerializedStore());
    assert.equal(mockRes.statusCode, 200);
    assert.equal(mockRes.jsonBody.provider, 'famgateway');
    assert.equal(mockRes.jsonBody.famgatewayConfigured, true);
    assert.equal(mockRes.jsonBody.durableWalletPersistence, false);
    assert.equal('razorpayWebhookConfigured' in mockRes.jsonBody, false);
    assert.equal('keyId' in mockRes.jsonBody, false);
    assert.equal(JSON.stringify(mockRes.jsonBody).includes(TEST_API_KEY), false);
  } finally {
    if (prevKey === undefined) delete process.env.FAMGATEWAY_API_KEY;
    else process.env.FAMGATEWAY_API_KEY = prevKey;
  }
});

test('handleFamGatewayWebhook re-verifies server-to-server, handles retries (502), mismatches (400), and idempotency', async () => {
  clearRateLimitsForTests();
  const prevKey = process.env.FAMGATEWAY_API_KEY;
  process.env.FAMGATEWAY_API_KEY = TEST_API_KEY;
  try {
    const store = new EphemeralSerializedStore();
    await store.saveSession(makeSession());

    const rawPaid = Buffer.from(
      JSON.stringify({
        order_id: 'FG_ORDER_101',
        status: 'success',
        is_paid: true,
        payable_amount: 100.04,
        currency: 'INR',
        utr: '512345678901',
      }),
      'utf8'
    );
    const validSig = signRawBody(rawPaid);

    // 1. Duplicate header rejected with 401
    const dupHdrRes = makeMockRes();
    await handleFamGatewayWebhook(
      makeMockReq({
        method: 'POST',
        headers: { 'x-famgateway-signature': [validSig, validSig] },
        rawBody: rawPaid,
      }),
      dupHdrRes.res,
      { store }
    );
    assert.equal(dupHdrRes.statusCode, 401);

    // 2. Spoofed paid webhook rejected when server-to-server verify says pending
    const spoofRes = makeMockRes();
    await handleFamGatewayWebhook(
      makeMockReq({ method: 'POST', headers: { 'x-famgateway-signature': validSig }, rawBody: rawPaid }),
      spoofRes.res,
      {
        store,
        fetchImpl: async () =>
          new Response(JSON.stringify({ status: 'pending', is_paid: false, is_pending: true }), { status: 200 }),
      }
    );
    assert.equal(spoofRes.statusCode, 200);
    assert.equal((await store.getWalletSummary('user_alice')).balancePaise, 0);

    // 3. Transient gateway 500 returns 502 so FamGateway retries
    const transientRes = makeMockRes();
    await handleFamGatewayWebhook(
      makeMockReq({ method: 'POST', headers: { 'x-famgateway-signature': validSig }, rawBody: rawPaid }),
      transientRes.res,
      {
        store,
        fetchImpl: async () => new Response('upstream error', { status: 500 }),
      }
    );
    assert.equal(transientRes.statusCode, 502);
    assert.equal((await store.getWalletSummary('user_alice')).balancePaise, 0);

    // 4. Genuine S2S verified payment credits once
    const paidRes = makeMockRes();
    await handleFamGatewayWebhook(
      makeMockReq({ method: 'POST', headers: { 'x-famgateway-signature': validSig }, rawBody: rawPaid }),
      paidRes.res,
      {
        store,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              status: 'success',
              order_id: 'FG_ORDER_101',
              is_paid: true,
              payable_amount: 100.04,
              currency: 'INR',
              utr: '512345678901',
            }),
            { status: 200 }
          ),
      }
    );
    assert.equal(paidRes.statusCode, 200);
    assert.equal(paidRes.jsonBody.status, 'paid');
    assert.equal((await store.getWalletSummary('user_alice')).balancePaise, 10000);

    // 5. Duplicate webhook returns 200 duplicate:true without double credit
    const replayRes = makeMockRes();
    await handleFamGatewayWebhook(
      makeMockReq({ method: 'POST', headers: { 'x-famgateway-signature': validSig }, rawBody: rawPaid }),
      replayRes.res,
      { store }
    );
    assert.equal(replayRes.statusCode, 200);
    assert.equal(replayRes.jsonBody.duplicate, true);
    assert.equal((await store.getWalletSummary('user_alice')).balancePaise, 10000);

    // 6. Unknown order returns 200 matched:false
    const rawUnknown = Buffer.from(JSON.stringify({ order_id: 'FG_UNKNOWN_999', status: 'pending' }), 'utf8');
    const unknownRes = makeMockRes();
    await handleFamGatewayWebhook(
      makeMockReq({
        method: 'POST',
        headers: { 'x-famgateway-signature': signRawBody(rawUnknown) },
        rawBody: rawUnknown,
      }),
      unknownRes.res,
      { store }
    );
    assert.equal(unknownRes.statusCode, 200);
    assert.equal(unknownRes.jsonBody.matched, false);

    // 7. Amount mismatch rejected with 400
    await store.saveSession(makeSession({ sessionId: 'QRSESSION003', externalOrderId: 'FG_ORDER_103' }));
    const rawMismatch = Buffer.from(
      JSON.stringify({
        order_id: 'FG_ORDER_103',
        status: 'success',
        is_paid: true,
        payable_amount: 50.0,
        utr: '612345678901',
      }),
      'utf8'
    );
    const mismatchRes = makeMockRes();
    await handleFamGatewayWebhook(
      makeMockReq({
        method: 'POST',
        headers: { 'x-famgateway-signature': signRawBody(rawMismatch) },
        rawBody: rawMismatch,
      }),
      mismatchRes.res,
      { store }
    );
    assert.equal(mismatchRes.statusCode, 400);
  } finally {
    if (prevKey === undefined) delete process.env.FAMGATEWAY_API_KEY;
    else process.env.FAMGATEWAY_API_KEY = prevKey;
  }
});

test('handleCheckQrStatus enforces ownership and handleWalletSummary enforces auth', async () => {
  clearRateLimitsForTests();
  const store = new EphemeralSerializedStore();
  await store.saveSession(makeSession());

  const forbiddenRes = makeMockRes();
  await handleCheckQrStatus(makeMockReq({ method: 'GET' }), forbiddenRes.res, 'QRSESSION001', {
    store,
    verifyUser: async () => ({ uid: 'user_mallory', email: 'mallory@example.com' }),
  });
  assert.equal(forbiddenRes.statusCode, 403);

  const unauthWallet = makeMockRes();
  await handleWalletSummary(makeMockReq({ method: 'GET' }), unauthWallet.res, {
    store,
    verifyUser: async () => null,
  });
  assert.equal(unauthWallet.statusCode, 401);

  const aliceWallet = makeMockRes();
  await handleWalletSummary(makeMockReq({ method: 'GET' }), aliceWallet.res, {
    store,
    verifyUser: async () => ({ uid: 'user_alice', email: 'alice@example.com' }),
  });
  assert.equal(aliceWallet.statusCode, 200);
  assert.equal(aliceWallet.jsonBody.uid, 'user_alice');
  assert.equal(aliceWallet.jsonBody.durable, false);
});

test('handleWalletSummary enforces server-side rate limiting on API key rotation (2 per 60s)', async () => {
  clearRateLimitsForTests();
  const store = new EphemeralSerializedStore();
  const verifyAlice = async () => ({ uid: 'user_rotate', email: 'rotate@example.com' });
  const key1 = 'psm_live_11111111111111111111111111111111';
  const key2 = 'psm_live_22222222222222222222222222222222';
  const key3 = 'psm_live_33333333333333333333333333333333';

  const makeRotateReq = (apiKey: string) =>
    makeMockReq({
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'http://localhost:3000',
        host: 'localhost:3000',
      },
      rawBody: Buffer.from(JSON.stringify({ apiKey, action: 'rotate' }), 'utf8'),
    });

  const res1 = makeMockRes();
  await handleWalletSummary(makeRotateReq(key1), res1.res, { store, verifyUser: verifyAlice });
  assert.equal(res1.statusCode, 200);

  const res2 = makeMockRes();
  await handleWalletSummary(makeRotateReq(key2), res2.res, { store, verifyUser: verifyAlice });
  assert.equal(res2.statusCode, 200);

  const res3 = makeMockRes();
  await handleWalletSummary(makeRotateReq(key3), res3.res, { store, verifyUser: verifyAlice });
  assert.equal(res3.statusCode, 429);
});

