import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import test from 'node:test';
import { handleAdmin } from './adminHandlers.ts';
import {
  handleCheckQrStatus,
  handleFamGatewayWebhook,
  handlePaymentsConfig,
  handleWalletSummary,
  reconcileFamGatewaySession,
  verifyFamGatewayOrderServerSide,
} from './famgatewayHandlers.ts';
import { handleCatalog } from './siteHandlers.ts';
import { EphemeralSerializedStore, type QrSessionRecord } from './paymentStore.ts';
import {
  clearRateLimitsForTests,
  getFamGatewayConfig,
  verifyHmacSignatureBuffer,
  type ApiRequest,
  type ApiResponse,
} from './security.ts';
import {
  evaluateFamGatewayStatusPayload,
  parseFamGatewayOrderResponse,
} from '../../src/utils/paymentLogic.ts';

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
    assert.equal(mockRes.jsonBody.minAmountInr, 100);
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

test('FamGateway parsing accepts numeric order_id/utr, alternate wrappers/aliases, and rejects invalid/mismatched payloads', () => {
  const created = parseFamGatewayOrderResponse(
    {
      order: {
        order_id: 987654321,
        amount: 5.03,
        upi_intent: 'upi://pay?pa=merchant@fam&pn=PulseSMM&am=5.03&cu=INR',
      },
    },
    5
  );
  assert.ok(created);
  assert.equal(created.orderId, '987654321');
  assert.equal(created.payableAmountInr, 5.03);
  assert.equal(created.payableAmountPaise, 503);

  const paidWithAliases = evaluateFamGatewayStatusPayload(
    {
      result: {
        status: 'txn_success',
        order_id: 987654321,
        amount_paid: 5.03,
        currency: 'INR',
        bank_utr: 512345678912,
      },
    },
    { expectedOrderId: '987654321', expectedPayablePaise: 503 }
  );
  assert.equal(paidWithAliases.isPaid, true);
  assert.equal(paidWithAliases.paymentRef, '512345678912');
  assert.equal(paidWithAliases.paidAmountPaise, 503);

  const paidReceived = evaluateFamGatewayStatusPayload(
    {
      data: {
        status: 'received',
        order_id: 'FG_ALT_1',
        total_amount: '5.00',
        reference_id: 'UPIREF998877',
      },
    },
    { expectedOrderId: 'FG_ALT_1', expectedPayablePaise: 500 }
  );
  assert.equal(paidReceived.isPaid, true);
  assert.equal(paidReceived.paymentRef, 'UPIREF998877');

  const paidCredited = evaluateFamGatewayStatusPayload(
    {
      status: 'credited',
      order_id: 'FG_ALT_2',
      order_amount: 5,
      upi_ref: '612345678900',
    },
    { expectedOrderId: 'FG_ALT_2', expectedPayablePaise: 500 }
  );
  assert.equal(paidCredited.isPaid, true);

  // Strict security gates must still reject mismatches / missing ref / non-INR
  const mismatchAmt = evaluateFamGatewayStatusPayload(
    { status: 'success', order_id: 987654321, amount_paid: 4.99, currency: 'INR', bank_utr: 512345678912 },
    { expectedOrderId: '987654321', expectedPayablePaise: 503 }
  );
  assert.equal(mismatchAmt.isPaid, false);
  assert.equal(mismatchAmt.amountMismatch, true);

  const mismatchOrder = evaluateFamGatewayStatusPayload(
    { status: 'success', order_id: 111111, amount_paid: 5.03, currency: 'INR', bank_utr: 512345678912 },
    { expectedOrderId: '987654321', expectedPayablePaise: 503 }
  );
  assert.equal(mismatchOrder.isPaid, false);
  assert.equal(mismatchOrder.orderIdMismatch, true);

  const mismatchCurrency = evaluateFamGatewayStatusPayload(
    { status: 'success', order_id: 987654321, amount_paid: 5.03, currency: 'USD', bank_utr: 512345678912 },
    { expectedOrderId: '987654321', expectedPayablePaise: 503 }
  );
  assert.equal(mismatchCurrency.isPaid, false);
  assert.equal(mismatchCurrency.currencyMismatch, true);

  const missingRef = evaluateFamGatewayStatusPayload(
    { status: 'paid', order_id: 987654321, amount_paid: 5.03, currency: 'INR' },
    { expectedOrderId: '987654321', expectedPayablePaise: 503 }
  );
  assert.equal(missingRef.isPaid, false);
  assert.equal(missingRef.missingTxnRef, true);
});

test('handleCheckQrStatus verifies late payments after expiry and webhook accepts numeric order_id', async () => {
  clearRateLimitsForTests();
  const prevKey = process.env.FAMGATEWAY_API_KEY;
  process.env.FAMGATEWAY_API_KEY = TEST_API_KEY;
  try {
    const store = new EphemeralSerializedStore();
    // Session expired 10 minutes ago (e.g., customer paid ₹5 late)
    await store.saveSession(
      makeSession({
        sessionId: 'QRLATE5INR01',
        uid: 'user_late',
        email: 'late@example.com',
        externalOrderId: '900050001',
        amountInr: 5,
        amountPaise: 500,
        payableAmountInr: 5.02,
        payableAmountPaise: 502,
        totalCreditInr: 5,
        totalCreditPaise: 500,
        status: 'expired',
        expiresAt: Date.now() - 600_000,
      })
    );

    const statusRes = makeMockRes();
    await handleCheckQrStatus(makeMockReq({ method: 'GET' }), statusRes.res, 'QRLATE5INR01', {
      store,
      verifyUser: async () => ({ uid: 'user_late', email: 'late@example.com' }),
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            order: {
              status: 'success',
              order_id: 900050001,
              amount_paid: 5.02,
              currency: 'INR',
              bank_utr: 500112233445,
            },
          }),
          { status: 200 }
        ),
    });

    assert.equal(statusRes.statusCode, 200);
    assert.equal(statusRes.jsonBody.status, 'paid');
    assert.equal(statusRes.jsonBody.amountInr, 5);
    assert.equal((await store.getWalletSummary('user_late')).balancePaise, 500);

    // Webhook with numeric order_id inside wrapper
    await store.saveSession(
      makeSession({
        sessionId: 'QRNUMHOOK01',
        uid: 'user_hook',
        email: 'hook@example.com',
        externalOrderId: '900050002',
        amountInr: 5,
        amountPaise: 500,
        payableAmountInr: 5,
        payableAmountPaise: 500,
        totalCreditInr: 5,
        totalCreditPaise: 500,
      })
    );
    const rawWebhook = Buffer.from(
      JSON.stringify({
        data: {
          order_id: 900050002,
          status: 'paid',
          payable_amount: 5,
          currency: 'INR',
          utr: 500998877665,
        },
      }),
      'utf8'
    );
    const webhookRes = makeMockRes();
    await handleFamGatewayWebhook(
      makeMockReq({
        method: 'POST',
        headers: { 'x-famgateway-signature': signRawBody(rawWebhook) },
        rawBody: rawWebhook,
      }),
      webhookRes.res,
      {
        store,
        fetchImpl: async () => new Response(rawWebhook.toString('utf8'), { status: 200 }),
      }
    );
    assert.equal(webhookRes.statusCode, 200);
    assert.equal(webhookRes.jsonBody.status, 'paid');
    assert.equal((await store.getWalletSummary('user_hook')).balancePaise, 500);
  } finally {
    if (prevKey === undefined) delete process.env.FAMGATEWAY_API_KEY;
    else process.env.FAMGATEWAY_API_KEY = prevKey;
  }
});

test('listAllCustomersForAdmin includes session-only customers and admin payments recheck reconciles expired ₹5 session once', async () => {
  clearRateLimitsForTests();
  const prevKey = process.env.FAMGATEWAY_API_KEY;
  process.env.FAMGATEWAY_API_KEY = TEST_API_KEY;
  try {
    const store = new EphemeralSerializedStore();
    await store.saveSession(
      makeSession({
        sessionId: 'QRADMIN5RS01',
        uid: 'user_only_session',
        email: 'onlysession@example.com',
        externalOrderId: 'FG_5RS_ADMIN_1',
        amountInr: 5,
        amountPaise: 500,
        payableAmountInr: 5.01,
        payableAmountPaise: 501,
        totalCreditInr: 5,
        totalCreditPaise: 500,
        status: 'expired',
        expiresAt: Date.now() - 900_000,
      })
    );
    await store.saveSession(
      makeSession({
        sessionId: 'QRADMINPEND1',
        uid: 'user_still_pending',
        email: 'stillpending@example.com',
        externalOrderId: 'FG_5RS_ADMIN_2',
        amountInr: 5,
        amountPaise: 500,
        payableAmountInr: 5.02,
        payableAmountPaise: 502,
        totalCreditInr: 5,
        totalCreditPaise: 500,
        status: 'pending',
        expiresAt: Date.now() + 120_000,
      })
    );

    // Session-only customer must appear in admin customer directory
    const customers = await store.listAllCustomersForAdmin(50);
    assert.equal(customers.some((c) => c.uid === 'user_only_session' && c.email === 'onlysession@example.com'), true);

    const payments = await store.listAllPaymentsForAdmin(50);
    assert.equal(payments.sessions.find((s) => s.sessionId === 'QRADMIN5RS01')?.payableAmountInr, 5.01);

    const verifyOwner = async () => ({
      uid: 'owner_uid',
      email: 'yuvrajfack@gmail.com',
      emailVerified: true,
    });

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('order_id=FG_5RS_ADMIN_1')) {
        return new Response(
          JSON.stringify({
            status: 'success',
            order_id: 'FG_5RS_ADMIN_1',
            is_paid: true,
            payable_amount: 5.01,
            currency: 'INR',
            utr: '555111222333',
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ status: 'pending', is_paid: false, is_pending: true }), { status: 200 });
    };

    // Recheck specific expired session without OTP -> blocked (403)
    const recheckBlocked = makeMockRes();
    await handleAdmin(
      makeMockReq({
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:3000',
          host: 'localhost:3000',
        },
        rawBody: Buffer.from(JSON.stringify({ action: 'recheck_session', sessionId: 'QRADMIN5RS01' }), 'utf8'),
      }),
      recheckBlocked.res,
      'payments',
      { store, verifyUser: verifyOwner, fetchImpl: mockFetch }
    );
    assert.equal(recheckBlocked.statusCode, 403);

    // Request OTP for single session verification
    const otpSingleRes = makeMockRes();
    await handleAdmin(
      makeMockReq({
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:3000',
          host: 'localhost:3000',
        },
        rawBody: Buffer.from(JSON.stringify({ purpose: 'verify_payment', sessionId: 'QRADMIN5RS01' }), 'utf8'),
      }),
      otpSingleRes.res,
      'otp',
      { store, verifyUser: verifyOwner, fetchImpl: mockFetch }
    );
    assert.equal(otpSingleRes.statusCode, 200);

    // Recheck specific expired session with OTP -> credits ₹5 once
    const recheckRes = makeMockRes();
    await handleAdmin(
      makeMockReq({
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:3000',
          host: 'localhost:3000',
        },
        rawBody: Buffer.from(
          JSON.stringify({
            action: 'recheck_session',
            sessionId: 'QRADMIN5RS01',
            otpChallengeId: otpSingleRes.jsonBody.challengeId,
            otpCode: otpSingleRes.jsonBody.previewOtp,
          }),
          'utf8'
        ),
      }),
      recheckRes.res,
      'payments',
      { store, verifyUser: verifyOwner, fetchImpl: mockFetch }
    );
    assert.equal(recheckRes.statusCode, 200);
    assert.equal((recheckRes.jsonBody.result as { outcome?: string }).outcome, 'credited');
    assert.equal((await store.getWalletSummary('user_only_session')).balancePaise, 500);

    // Request OTP for batch verification
    const otpBatchRes = makeMockRes();
    await handleAdmin(
      makeMockReq({
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:3000',
          host: 'localhost:3000',
        },
        rawBody: Buffer.from(JSON.stringify({ purpose: 'verify_all_payments' }), 'utf8'),
      }),
      otpBatchRes.res,
      'otp',
      { store, verifyUser: verifyOwner, fetchImpl: mockFetch }
    );
    assert.equal(otpBatchRes.statusCode, 200);

    // Recheck all unpaid with OTP -> sees only QRADMINPEND1 and reports pending diagnostic without crediting
    const batchRes = makeMockRes();
    await handleAdmin(
      makeMockReq({
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:3000',
          host: 'localhost:3000',
        },
        rawBody: Buffer.from(
          JSON.stringify({
            action: 'recheck_all_unpaid',
            otpChallengeId: otpBatchRes.jsonBody.challengeId,
            otpCode: otpBatchRes.jsonBody.previewOtp,
          }),
          'utf8'
        ),
      }),
      batchRes.res,
      'payments',
      { store, verifyUser: verifyOwner, fetchImpl: mockFetch }
    );
    assert.equal(batchRes.statusCode, 200);
    assert.equal(batchRes.jsonBody.checkedCount, 1);
    assert.equal(batchRes.jsonBody.creditedCount, 0);
    assert.equal((await store.getWalletSummary('user_still_pending')).balancePaise, 0);

    const logs = await store.listAdminAuditLogs(10);
    assert.equal(logs.some((l) => l.action === 'payment_session_rechecked' && l.targetId === 'QRADMIN5RS01'), true);
    assert.equal(logs.some((l) => l.action === 'payments_batch_rechecked'), true);
  } finally {
    if (prevKey === undefined) delete process.env.FAMGATEWAY_API_KEY;
    else process.env.FAMGATEWAY_API_KEY = prevKey;
  }
});

test('handleWalletSummary auto-reconciles recent ₹5 session when FamGateway returns "5.0000" base amount and payment_time without UTR', async () => {
  clearRateLimitsForTests();
  const prevKey = process.env.FAMGATEWAY_API_KEY;
  process.env.FAMGATEWAY_API_KEY = TEST_API_KEY;
  try {
    const store = new EphemeralSerializedStore();
    await store.saveSession(
      makeSession({
        sessionId: 'QR5RSRECON1',
        uid: 'user_recon',
        email: 'recon@example.com',
        externalOrderId: 'FG_RECON_5RS',
        amountInr: 5,
        amountPaise: 500,
        payableAmountInr: 5.02,
        payableAmountPaise: 502,
        totalCreditInr: 5,
        totalCreditPaise: 500,
        status: 'expired',
        createdAt: Date.now() - 10 * 60_000,
        expiresAt: Date.now() - 5 * 60_000,
      })
    );

    const summaryRes = makeMockRes();
    await handleWalletSummary(makeMockReq({ method: 'GET' }), summaryRes.res, {
      store,
      verifyUser: async () => ({ uid: 'user_recon', email: 'recon@example.com' }),
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            status: 'success',
            result: {
              order_id: 'FG_RECON_5RS',
              amount: '5.0000',
              status: 'SUCCESS',
              payment_time: '2026-12-26 11:05:10',
            },
          }),
          { status: 200 }
        ),
    });

    assert.equal(summaryRes.statusCode, 200);
    assert.equal(summaryRes.jsonBody.balancePaise, 500);
    assert.equal(summaryRes.jsonBody.balanceInr, 5);
    assert.equal((await store.getSession('QR5RSRECON1'))?.status, 'paid');
    assert.equal((await store.getSession('QR5RSRECON1'))?.paymentRef, 'FG_ORD_FG_RECON_5RS');
  } finally {
    if (prevKey === undefined) delete process.env.FAMGATEWAY_API_KEY;
    else process.env.FAMGATEWAY_API_KEY = prevKey;
  }
});

test('GET & POST /api/admin?route=payments expose telemetry, gateway_health probes, lookup_order, and enforce admin RBAC', async () => {
  clearRateLimitsForTests();
  const prevKey = process.env.FAMGATEWAY_API_KEY;
  process.env.FAMGATEWAY_API_KEY = TEST_API_KEY;
  try {
    const store = new EphemeralSerializedStore();
    await store.saveSession(
      makeSession({
        sessionId: 'QRDIAGWEBHOOK1',
        uid: 'user_diag_1',
        email: 'diag1@example.com',
        externalOrderId: 'FG_DIAG_WH_1',
        amountInr: 100,
        amountPaise: 10000,
        payableAmountInr: 100,
        payableAmountPaise: 10000,
        totalCreditInr: 100,
        totalCreditPaise: 10000,
        status: 'pending',
      })
    );
    const creditRes = await store.applyServerVerifiedCreditAtomic({
      sessionId: 'QRDIAGWEBHOOK1',
      gatewayOrderId: 'FG_DIAG_WH_1',
      transactionReference: 'UTR_DIAG_WH_1',
      verifiedAmountPaise: 10000,
      currency: 'INR',
      source: 'webhook',
    });
    assert.equal(creditRes.outcome, 'credited');

    await store.saveSession(
      makeSession({
        sessionId: 'QRDIAGPENDING1',
        uid: 'user_diag_2',
        email: 'diag2@example.com',
        externalOrderId: 'FG_DIAG_PENDING_1',
        amountInr: 50,
        amountPaise: 5000,
        payableAmountInr: 50.02,
        payableAmountPaise: 5002,
        totalCreditInr: 50,
        totalCreditPaise: 5000,
        status: 'pending',
      })
    );

    const verifyOwner = async () => ({ uid: 'owner_1', email: 'yuvrajfack@gmail.com' });
    const verifyCustomer = async () => ({ uid: 'cust_1', email: 'customer@example.com' });

    // 1) Non-admin customer must receive 403 on gateway_health
    const forbiddenRes = makeMockRes();
    await handleAdmin(
      makeMockReq({
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:3000',
          host: 'localhost:3000',
        },
        rawBody: Buffer.from(JSON.stringify({ action: 'gateway_health' }), 'utf8'),
      }),
      forbiddenRes.res,
      'payments',
      { store, verifyUser: verifyCustomer }
    );
    assert.equal(forbiddenRes.statusCode, 403);

    // 2) Unauthenticated caller must receive 401
    const unauthRes = makeMockRes();
    await handleAdmin(
      makeMockReq({ method: 'GET' }),
      unauthRes.res,
      'payments',
      { store, verifyUser: async () => null }
    );
    assert.equal(unauthRes.statusCode, 401);

    // 3) GET payments returns telemetry + canonicalWebhookUrl
    const getRes = makeMockRes();
    await handleAdmin(
      makeMockReq({ method: 'GET' }),
      getRes.res,
      'payments',
      { store, verifyUser: verifyOwner }
    );
    assert.equal(getRes.statusCode, 200);
    assert.equal(getRes.jsonBody.famgatewayConfigured, true);
    assert.match(String(getRes.jsonBody.canonicalWebhookUrl), /\/api\/payments\/famgateway\/webhook$/);
    const telemetry = getRes.jsonBody.telemetry as Record<string, unknown>;
    assert.equal(telemetry.webhookCreditCount, 1);
    assert.equal(telemetry.pollCreditCount, 0);
    assert.ok(typeof telemetry.lastWebhookCreditAt === 'string');

    // 4) POST gateway_health with healthy API + real self-hosted webhook handler
    const healthyFetch: typeof fetch = async (input, init): Promise<Response> => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('verify-order.php')) {
        return new Response(JSON.stringify({ status: 'error', message: 'Order not found' }), { status: 404 });
      }
      if (url.endsWith('/api/payments/famgateway/webhook')) {
        const headersObj: Record<string, string> = {};
        if (init?.headers && typeof init.headers === 'object') {
          for (const [k, v] of Object.entries(init.headers as Record<string, string>)) {
            headersObj[k.toLowerCase()] = v;
          }
        }
        const raw = Buffer.from(typeof init?.body === 'string' ? init.body : '', 'utf8');
        const whRes = makeMockRes();
        await handleFamGatewayWebhook(
          makeMockReq({ method: 'POST', headers: headersObj, rawBody: raw }),
          whRes.res,
          { store }
        );
        return new Response(JSON.stringify(whRes.jsonBody), { status: whRes.statusCode });
      }
      return new Response('Not found', { status: 404 });
    };

    const diagRes = makeMockRes();
    await handleAdmin(
      makeMockReq({
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:3000',
          host: 'localhost:3000',
        },
        rawBody: Buffer.from(JSON.stringify({ action: 'gateway_health' }), 'utf8'),
      }),
      diagRes.res,
      'payments',
      { store, verifyUser: verifyOwner, fetchImpl: healthyFetch }
    );
    assert.equal(diagRes.statusCode, 200);
    const diag = diagRes.jsonBody.diagnostics as {
      gateway: Record<string, unknown>;
      webhook: Record<string, unknown>;
      telemetry: Record<string, unknown>;
    };
    assert.equal(diag.gateway.configured, true);
    assert.equal(diag.gateway.reachable, true);
    assert.equal(diag.gateway.apiKeyAccepted, true);
    assert.equal(diag.gateway.httpStatus, 404);
    assert.equal(diag.webhook.signatureVerified, true);
    assert.equal(diag.webhook.rawBodyChecked, true);
    assert.equal(diag.webhook.dbLookupOk, true);
    assert.equal(diag.webhook.reachable, true);
    assert.equal(diag.webhook.httpStatus, 200);
    // Health probe must NOT alter any balances or credit telemetry
    assert.equal((await store.getWalletSummary('user_diag_1')).balancePaise, 10000);
    assert.equal((await store.getWalletSummary('user_diag_2')).balancePaise, 0);
    assert.equal(diag.telemetry.webhookCreditCount, 1);

    // 5) POST gateway_health detects HTTP 401 rejected API key
    const rejectedFetch: typeof fetch = async (input): Promise<Response> => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('verify-order.php')) {
        return new Response(JSON.stringify({ status: 'error', message: 'Unauthorized API key' }), { status: 401 });
      }
      return new Response(JSON.stringify({ received: true, matched: false }), { status: 200 });
    };
    const rejectedDiagRes = makeMockRes();
    await handleAdmin(
      makeMockReq({
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:3000',
          host: 'localhost:3000',
        },
        rawBody: Buffer.from(JSON.stringify({ action: 'gateway_health' }), 'utf8'),
      }),
      rejectedDiagRes.res,
      'payments',
      { store, verifyUser: verifyOwner, fetchImpl: rejectedFetch }
    );
    assert.equal(rejectedDiagRes.statusCode, 200);
    const rejectedDiag = rejectedDiagRes.jsonBody.diagnostics as { gateway: Record<string, unknown> };
    assert.equal(rejectedDiag.gateway.reachable, true);
    assert.equal(rejectedDiag.gateway.apiKeyAccepted, false);
    assert.equal(rejectedDiag.gateway.httpStatus, 401);

    // 6) POST lookup_order validates malformed ID and returns side-by-side matched session for valid ID
    const badLookupRes = makeMockRes();
    await handleAdmin(
      makeMockReq({
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:3000',
          host: 'localhost:3000',
        },
        rawBody: Buffer.from(JSON.stringify({ action: 'lookup_order', orderId: 'bad order!' }), 'utf8'),
      }),
      badLookupRes.res,
      'payments',
      { store, verifyUser: verifyOwner }
    );
    assert.equal(badLookupRes.statusCode, 400);

    const lookupRes = makeMockRes();
    await handleAdmin(
      makeMockReq({
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:3000',
          host: 'localhost:3000',
        },
        rawBody: Buffer.from(JSON.stringify({ action: 'lookup_order', orderId: 'FG_DIAG_PENDING_1' }), 'utf8'),
      }),
      lookupRes.res,
      'payments',
      {
        store,
        verifyUser: verifyOwner,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              status: 'success',
              result: {
                order_id: 'FG_DIAG_PENDING_1',
                amount: '50.02',
                status: 'PENDING',
              },
            }),
            { status: 200 }
          ),
      }
    );
    assert.equal(lookupRes.statusCode, 200);
    const lookup = lookupRes.jsonBody.lookup as Record<string, unknown>;
    assert.equal(lookup.externalOrderId, 'FG_DIAG_PENDING_1');
    assert.equal(lookup.gatewayOk, true);
    assert.equal(lookup.isPending, true);
    assert.equal(lookup.isPaid, false);
    assert.equal((lookup.matchedSession as Record<string, unknown>).sessionId, 'QRDIAGPENDING1');

    const logs = await store.listAdminAuditLogs(20);
    assert.equal(logs.some((l) => l.action === 'gateway_health_checked'), true);
    assert.equal(logs.some((l) => l.action === 'gateway_order_looked_up' && l.targetId === 'FG_DIAG_PENDING_1'), true);
  } finally {
    if (prevKey === undefined) delete process.env.FAMGATEWAY_API_KEY;
    else process.env.FAMGATEWAY_API_KEY = prevKey;
  }
});

test('reconcileFamGatewaySession recovers from transient HTTP 408, respects non-2xx guards, and surfaces checkout_paid_verify_timeout safely', async () => {
  clearRateLimitsForTests();
  const prevKey = process.env.FAMGATEWAY_API_KEY;
  process.env.FAMGATEWAY_API_KEY = `"${TEST_API_KEY}"`;
  try {
    assert.equal(getFamGatewayConfig()?.apiKey, TEST_API_KEY);
    const store = new EphemeralSerializedStore();

    // 1) Transient 408 followed by 200 PAID on retry succeeds automatically
    const s1 = makeSession({
      sessionId: 'QR408RETRY1',
      uid: 'user_408_1',
      email: 'u408_1@example.com',
      externalOrderId: 'FG_408_RETRY_1',
      amountInr: 50,
      amountPaise: 5000,
      payableAmountInr: 50,
      payableAmountPaise: 5000,
      totalCreditInr: 50,
      totalCreditPaise: 5000,
    });
    await store.saveSession(s1);
    let attempts1 = 0;
    const retryRes = await reconcileFamGatewaySession({
      session: s1,
      store,
      source: 'poll',
      fetchImpl: async () => {
        attempts1 += 1;
        if (attempts1 === 1) {
          return new Response('', { status: 408 });
        }
        return new Response(
          JSON.stringify({
            status: 'success',
            result: {
              order_id: 'FG_408_RETRY_1',
              amount: '50.00',
              status: 'PAID',
              utr: 'UTR408RECOVERED',
            },
          }),
          { status: 200 }
        );
      },
    });
    assert.equal(attempts1, 2);
    assert.equal(retryRes.outcome, 'credited');
    assert.equal((await store.getWalletSummary('user_408_1')).balancePaise, 5000);

    // 2) HTTP 408 with explicit expired JSON marks expired cleanly instead of gateway_unavailable
    const s2 = makeSession({
      sessionId: 'QR408EXP1',
      uid: 'user_408_2',
      email: 'u408_2@example.com',
      externalOrderId: 'FG_408_EXP_1',
      amountInr: 25,
      amountPaise: 2500,
      payableAmountInr: 25,
      payableAmountPaise: 2500,
      totalCreditInr: 25,
      totalCreditPaise: 2500,
    });
    await store.saveSession(s2);
    const expRes = await reconcileFamGatewaySession({
      session: s2,
      store,
      source: 'poll',
      fetchImpl: async () =>
        new Response(JSON.stringify({ status: 'expired', message: 'Order expired' }), { status: 408 }),
    });
    assert.equal(expRes.outcome, 'expired');
    assert.equal((await store.getSession('QR408EXP1'))?.status, 'expired');
    assert.equal((await store.getWalletSummary('user_408_2')).balancePaise, 0);

    // 3) Persistent 408 on verify-order + checkout-status=PAID never auto-credits without UTR; reports checkout_paid_verify_timeout
    const s3 = makeSession({
      sessionId: 'QR408CHK1',
      uid: 'user_408_3',
      email: 'u408_3@example.com',
      externalOrderId: 'FG_408_CHK_1',
      amountInr: 100,
      amountPaise: 10000,
      payableAmountInr: 100,
      payableAmountPaise: 10000,
      totalCreditInr: 100,
      totalCreditPaise: 10000,
    });
    await store.saveSession(s3);
    const chkRes = await reconcileFamGatewaySession({
      session: s3,
      store,
      source: 'poll',
      fetchImpl: async (input) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes('checkout-status.php')) {
          return new Response(
            JSON.stringify({
              status: 'paid',
              order_id: 'FG_408_CHK_1',
              amount: '100.00',
              utr: 'UTR_FROM_CHECKOUT_PUBLIC',
            }),
            { status: 200 }
          );
        }
        return new Response('', { status: 408 });
      },
    });
    assert.equal(chkRes.outcome, 'gateway_error');
    assert.equal(chkRes.gatewayStatus, 'checkout_paid_verify_timeout');
    assert.equal((await store.getWalletSummary('user_408_3')).balancePaise, 0);
  } finally {
    if (prevKey === undefined) delete process.env.FAMGATEWAY_API_KEY;
    else process.env.FAMGATEWAY_API_KEY = prevKey;
  }
});

test('handleCatalog retries transient DB failure and serves static fallback safely without exposing wholesale data', async () => {
  clearRateLimitsForTests();
  const baseStore = new EphemeralSerializedStore();
  let calls = 0;
  const flakyStore = Object.assign(Object.create(Object.getPrototypeOf(baseStore)), baseStore, {
    async listCatalogServices() {
      calls += 1;
      throw new Error('simulated neon cold start timeout');
    },
  });

  const catRes = makeMockRes();
  await handleCatalog(makeMockReq({ method: 'GET' }), catRes.res, { store: flakyStore });
  assert.equal(calls, 2);
  assert.equal(catRes.statusCode, 200);
  assert.equal(catRes.jsonBody.fallback, true);
  const services = catRes.jsonBody.services as Array<Record<string, unknown>>;
  assert.ok(services.length > 0);
  assert.equal('providerRatePer1kInr' in services[0], false);
  assert.equal('providerServiceId' in services[0], false);
});

test('verifyFamGatewayOrderServerSide enforces totalBudgetMs and handleCheckQrStatus allows continuous 5-min polling without self-429', async () => {
  clearRateLimitsForTests();
  const prevKey = process.env.FAMGATEWAY_API_KEY;
  process.env.FAMGATEWAY_API_KEY = TEST_API_KEY;
  try {
    // 1. Slow retries stop promptly at totalBudgetMs instead of cascading past serverless limits
    let calls = 0;
    const started = Date.now();
    const boundedOutcome = await verifyFamGatewayOrderServerSide({
      baseUrl: 'https://famgateway.in',
      apiKey: TEST_API_KEY,
      orderId: 'FG_BUDGET_TEST',
      expectedPayablePaise: 5000,
      retryDelaysMs: [120, 120],
      totalBudgetMs: 260,
      fetchImpl: async () => {
        calls += 1;
        await new Promise((r) => setTimeout(r, 150));
        return new Response('', { status: 408 });
      },
    });
    const elapsedMs = Date.now() - started;
    assert.equal(boundedOutcome.ok, false);
    assert.equal(boundedOutcome.transientError, true);
    assert.ok(elapsedMs < 800, `expected bounded check <800ms, got ${elapsedMs}ms`);
    assert.ok(calls >= 1 && calls <= 2, `expected 1-2 attempts inside tight budget, got ${calls}`);

    // 2. 40 normal status polls in 60s for a paying user succeed cleanly without hitting HTTP 429
    const store = new EphemeralSerializedStore();
    await store.saveSession(makeSession({ sessionId: 'QRPOLLALLOW40', uid: 'user_poll_40', externalOrderId: 'FG_POLL_40' }));
    const verifyPollUser = async () => ({ uid: 'user_poll_40', email: 'poll40@example.com' });
    const pendingFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ status: 'pending', is_pending: true }), { status: 200 });

    for (let i = 0; i < 40; i++) {
      const pollRes = makeMockRes();
      await handleCheckQrStatus(makeMockReq({ method: 'GET' }), pollRes.res, 'QRPOLLALLOW40', {
        store,
        verifyUser: verifyPollUser,
        fetchImpl: pendingFetch,
      });
      assert.equal(pollRes.statusCode, 200);
    }
  } finally {
    if (prevKey === undefined) delete process.env.FAMGATEWAY_API_KEY;
    else process.env.FAMGATEWAY_API_KEY = prevKey;
  }
});



