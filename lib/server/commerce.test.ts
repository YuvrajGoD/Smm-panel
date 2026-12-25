import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { handleApiV2, handleChildPanels, handleOrders, handleTickets } from './commerceHandlers.ts';
import { handleWalletSummary } from './famgatewayHandlers.ts';
import { NeonPaymentStore } from './neonPaymentStore.ts';
import { createMockPgPool } from './neonPaymentStore.test.ts';
import { isProductionDatabaseMissing, type QrSessionRecord } from './paymentStore.ts';
import { clearRateLimitsForTests, type ApiRequest, type ApiResponse } from './security.ts';

function makeSession(overrides: Partial<QrSessionRecord> = {}): QrSessionRecord {
  const now = Date.now();
  return {
    sessionId: 'QRCOM0001',
    uid: 'user_alice',
    email: 'alice@example.com',
    mode: 'famgateway',
    externalOrderId: 'FG_COM_1',
    payableAmountInr: 2500,
    payableAmountPaise: 250000,
    amountInr: 2500,
    amountPaise: 250000,
    bonusRate: 0,
    bonusInr: 0,
    bonusPaise: 0,
    totalCreditInr: 2500,
    totalCreditPaise: 250000,
    status: 'pending',
    createdAt: now,
    expiresAt: now + 300_000,
    ...overrides,
  };
}

function makeReq(params: {
  method: string;
  headers?: Record<string, string | string[]>;
  rawBody?: Buffer | string;
  body?: unknown;
  query?: Record<string, string>;
  ip?: string;
}): ApiRequest {
  const buf =
    typeof params.rawBody === 'string'
      ? Buffer.from(params.rawBody, 'utf8')
      : params.rawBody;
  const stream = new Readable({ read() {} });
  if (buf) stream.push(buf);
  stream.push(null);
  const req = stream as unknown as ApiRequest;
  req.method = params.method;
  req.headers = params.headers ?? { host: 'localhost:3000', origin: 'http://localhost:3000' };
  req.ip = params.ip ?? '203.0.113.88';
  req.rawBodyBuffer = buf;
  req.body = params.body;
  req.query = params.query;
  return req;
}

function makeRes() {
  const headers = new Map<string, string>();
  const holder = {
    statusCode: 200,
    jsonBody: {} as Record<string, unknown>,
    headers,
    res: {
      statusCode: 200,
      setHeader(k: string, v: string | number | readonly string[]) {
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
        if (chunk) holder.jsonBody = JSON.parse(chunk) as Record<string, unknown>;
      },
    } as unknown as ApiResponse,
  };
  return holder;
}

test('db/neon/schema.sql includes commerce tables, wallet columns, api_key_hash, and wallet_transactions immutability trigger', () => {
  const schemaPath = path.resolve(process.cwd(), 'db/neon/schema.sql');
  const sql = fs.readFileSync(schemaPath, 'utf8');
  assert.match(sql, /ADD COLUMN IF NOT EXISTS spent_paise BIGINT/);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS total_orders INTEGER/);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS api_key_hash TEXT/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS wallet_transactions/);
  assert.match(sql, /trg_wallet_transactions_immutable/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS smm_orders/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS support_tickets/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS child_panels/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS service_catalog/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS order_notifications/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS contact_inquiries/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS admin_staff/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS admin_audit_logs/);
});

test('isProductionDatabaseMissing fails closed on Vercel production, preview, and NODE_ENV=production without DATABASE_URL', () => {
  const prevVercel = process.env.VERCEL;
  const prevVercelEnv = process.env.VERCEL_ENV;
  const prevNodeEnv = process.env.NODE_ENV;
  const prevDb = process.env.DATABASE_URL;
  try {
    delete process.env.DATABASE_URL;
    delete process.env.VERCEL;
    delete process.env.VERCEL_ENV;
    process.env.NODE_ENV = 'development';
    assert.equal(isProductionDatabaseMissing(), false);

    process.env.VERCEL = '1';
    assert.equal(isProductionDatabaseMissing(), true);
    delete process.env.VERCEL;

    process.env.VERCEL_ENV = 'preview';
    assert.equal(isProductionDatabaseMissing(), true);
    delete process.env.VERCEL_ENV;

    process.env.NODE_ENV = 'production';
    assert.equal(isProductionDatabaseMissing(), true);
  } finally {
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
    if (prevVercelEnv === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = prevVercelEnv;
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    if (prevDb === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDb;
  }
});

test('[MOCKED POOL] Orders debit exact server-computed paise, survive instance restarts, and prevent duplicate cancellation refunds', async () => {
  clearRateLimitsForTests();
  const { pool, state } = createMockPgPool();
  const store = new NeonPaymentStore(pool);

  // Fund user wallet via verified credit (₹2,500)
  await store.saveSession(makeSession());
  const credited = await store.applyServerVerifiedCreditAtomic({
    sessionId: 'QRCOM0001',
    gatewayOrderId: 'FG_COM_1',
    transactionReference: 'UTR_COM_100',
    verifiedAmountPaise: 250000,
    currency: 'INR',
    source: 'webhook',
  });
  assert.equal(credited.outcome, 'credited');

  const aliceVerify = async () => ({ uid: 'user_alice', email: 'alice@example.com' });

  // Legacy artificial engagement service #1012 must be rejected with HTTP 400
  const restrictedRes = makeRes();
  await handleOrders(
    makeReq({
      method: 'POST',
      rawBody: JSON.stringify({
        action: 'create',
        serviceId: 1012,
        link: 'https://instagram.com/pulsesmm_test',
        quantity: 1000,
      }),
    }),
    restrictedRes.res,
    { store, verifyUser: aliceVerify }
  );
  assert.equal(restrictedRes.statusCode, 400);

  // Place single order via active traffic service #9001 (ratePer1kInr = 12.0, quantity = 1000 => ₹12.00 = 1200 paise)
  // Pass tampered client `chargeInr: 0.01` to verify the server ignores client prices
  const createRes = makeRes();
  await handleOrders(
    makeReq({
      method: 'POST',
      rawBody: JSON.stringify({
        action: 'create',
        serviceId: 9001,
        link: 'https://smm-panel-beta-tan.vercel.app/services',
        quantity: 1000,
        chargeInr: 0.01,
      }),
    }),
    createRes.res,
    { store, verifyUser: aliceVerify }
  );
  assert.equal(createRes.statusCode, 200);
  const createdOrder = createRes.jsonBody.order as { id: number; chargeInr: number };
  assert.equal(createdOrder.chargeInr, 12);
  assert.equal(createRes.jsonBody.balancePaise, 248800);
  assert.equal(createRes.jsonBody.spentInr, 12);
  assert.equal(createRes.jsonBody.totalOrders, 1);

  // Simulate page reload / serverless cold start with a fresh NeonPaymentStore pointing at same DB
  const freshStore = new NeonPaymentStore(createMockPgPool(state).pool);
  const listRes = makeRes();
  await handleOrders(makeReq({ method: 'GET' }), listRes.res, {
    store: freshStore,
    verifyUser: aliceVerify,
  });
  assert.equal(listRes.statusCode, 200);
  assert.equal((listRes.jsonBody.orders as unknown[]).length, 1);

  // Concurrent cancel requests must refund ₹12.00 EXACTLY ONCE
  const c1 = makeRes();
  const c2 = makeRes();
  await Promise.all([
    handleOrders(
      makeReq({ method: 'POST', rawBody: JSON.stringify({ action: 'cancel', orderId: createdOrder.id }) }),
      c1.res,
      { store: freshStore, verifyUser: aliceVerify }
    ),
    handleOrders(
      makeReq({ method: 'POST', rawBody: JSON.stringify({ action: 'cancel', orderId: createdOrder.id }) }),
      c2.res,
      { store: freshStore, verifyUser: aliceVerify }
    ),
  ]);
  const statuses = [c1.statusCode, c2.statusCode].sort();
  assert.deepEqual(statuses, [200, 409]);
  const finalWallet = await freshStore.getWalletSummary('user_alice');
  assert.equal(finalWallet.balancePaise, 250000);
  assert.equal(finalWallet.spentPaise, 0);

  // Over-budget mass order -> 402 without modifying wallet (1,000,000 x ₹12/1k = ₹12,000 > ₹2,500)
  const brokeRes = makeRes();
  await handleOrders(
    makeReq({
      method: 'POST',
      rawBody: JSON.stringify({
        action: 'mass',
        items: [{ serviceId: 9001, link: 'https://smm-panel-beta-tan.vercel.app/a', quantity: 1000000 }],
      }),
    }),
    brokeRes.res,
    { store: freshStore, verifyUser: aliceVerify }
  );
  assert.equal(brokeRes.statusCode, 402);
  assert.equal((await freshStore.getWalletSummary('user_alice')).balancePaise, 250000);
});

test('[MOCKED POOL] Support tickets, Child panels, and POST /api/v2 form-urlencoded workflow succeed end-to-end', async () => {
  clearRateLimitsForTests();
  const { pool } = createMockPgPool();
  const store = new NeonPaymentStore(pool);
  await store.saveSession(makeSession());
  await store.applyServerVerifiedCreditAtomic({
    sessionId: 'QRCOM0001',
    gatewayOrderId: 'FG_COM_1',
    transactionReference: 'UTR_COM_200',
    verifiedAmountPaise: 250000,
    currency: 'INR',
    source: 'webhook',
  });

  const aliceVerify = async () => ({ uid: 'user_alice', email: 'alice@example.com' });

  // Sync user API key via POST /api/wallet/summary
  const apiKey = 'psm_live_0123456789abcdef0123456789abcdef';
  const syncRes = makeRes();
  await handleWalletSummary(
    makeReq({ method: 'POST', rawBody: JSON.stringify({ apiKey }) }),
    syncRes.res,
    { store, verifyUser: aliceVerify }
  );
  assert.equal(syncRes.statusCode, 200);

  // Invalid API v2 key -> 401
  const badApiRes = makeRes();
  await handleApiV2(
    makeReq({
      method: 'POST',
      rawBody: 'key=psm_live_invalidinvalidinvalidinvalid00&action=balance',
    }),
    badApiRes.res,
    { store }
  );
  assert.equal(badApiRes.statusCode, 401);

  // Valid API v2 balance (application/x-www-form-urlencoded)
  const balRes = makeRes();
  await handleApiV2(
    makeReq({
      method: 'POST',
      rawBody: `key=${apiKey}&action=balance`,
    }),
    balRes.res,
    { store }
  );
  assert.equal(balRes.statusCode, 200);
  assert.equal(balRes.jsonBody.balance, '2500.00');
  assert.equal(balRes.jsonBody.currency, 'INR');

  // API v2 add order (#9001 x 1000 = ₹12.00)
  const addRes = makeRes();
  await handleApiV2(
    makeReq({
      method: 'POST',
      rawBody: `key=${apiKey}&action=add&service=9001&link=${encodeURIComponent('https://smm-panel-beta-tan.vercel.app')}&quantity=1000`,
    }),
    addRes.res,
    { store }
  );
  assert.equal(addRes.statusCode, 200);
  const apiOrderId = Number(addRes.jsonBody.order);
  assert.ok(apiOrderId >= 100001);

  // API v2 status check
  const stRes = makeRes();
  await handleApiV2(
    makeReq({
      method: 'POST',
      rawBody: `key=${apiKey}&action=status&order=${apiOrderId}`,
    }),
    stRes.res,
    { store }
  );
  assert.equal(stRes.statusCode, 200);
  assert.equal(stRes.jsonBody.charge, '12.00');
  assert.equal(stRes.jsonBody.status, 'Pending');

  // Tickets create + reply
  const tCreate = makeRes();
  await handleTickets(
    makeReq({
      method: 'POST',
      rawBody: JSON.stringify({
        action: 'create',
        subject: 'Speed up order',
        category: 'Order Issue',
        orderId: String(apiOrderId),
        message: 'Please prioritize this delivery.',
      }),
    }),
    tCreate.res,
    { store, verifyUser: aliceVerify }
  );
  assert.equal(tCreate.statusCode, 200);
  const ticketId = (tCreate.jsonBody.ticket as { id: number }).id;

  const tReply = makeRes();
  await handleTickets(
    makeReq({
      method: 'POST',
      rawBody: JSON.stringify({ action: 'reply', ticketId, text: 'Following up.' }),
    }),
    tReply.res,
    { store, verifyUser: aliceVerify }
  );
  assert.equal(tReply.statusCode, 200);
  assert.equal((tReply.jsonBody.ticket as { messages: unknown[] }).messages.length, 2);

  // Child panel ₹2,100 debit -> 200 (balance left: 2500 - 12.00 = 2488.00 -> 2488.00 - 2100 = 388.00)
  const cpRes = makeRes();
  await handleChildPanels(
    makeReq({
      method: 'POST',
      rawBody: JSON.stringify({ domain: 'mybrandpanel.com', currency: 'INR', adminUsername: 'admin_one' }),
    }),
    cpRes.res,
    { store, verifyUser: aliceVerify }
  );
  assert.equal(cpRes.statusCode, 200);
  assert.equal(cpRes.jsonBody.balanceInr, 388);

  // Duplicate domain by another funded user -> 409 domain_taken
  await store.saveSession(makeSession({ sessionId: 'QRCOM0002', uid: 'user_bob', externalOrderId: 'FG_COM_2' }));
  await store.applyServerVerifiedCreditAtomic({
    sessionId: 'QRCOM0002',
    gatewayOrderId: 'FG_COM_2',
    transactionReference: 'UTR_COM_BOB',
    verifiedAmountPaise: 250000,
    currency: 'INR',
    source: 'webhook',
  });
  const cpDup = makeRes();
  await handleChildPanels(
    makeReq({
      method: 'POST',
      rawBody: JSON.stringify({ domain: 'mybrandpanel.com', currency: 'INR', adminUsername: 'admin_two' }),
    }),
    cpDup.res,
    { store, verifyUser: async () => ({ uid: 'user_bob', email: 'bob@example.com' }) }
  );
  assert.equal(cpDup.statusCode, 409);
});
