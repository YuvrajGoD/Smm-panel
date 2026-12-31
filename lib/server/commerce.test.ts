import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { handleAdmin } from './adminHandlers.ts';
import { handleApiV2, handleChildPanels, handleOrders, handleTickets } from './commerceHandlers.ts';
import { handleWalletSummary } from './famgatewayHandlers.ts';
import { NeonPaymentStore } from './neonPaymentStore.ts';
import { createMockPgPool } from './neonPaymentStore.test.ts';
import { isProductionDatabaseMissing, type QrSessionRecord } from './paymentStore.ts';
import { clearRateLimitsForTests, type ApiRequest, type ApiResponse } from './security.ts';
import { handleCatalog, handleCronSync, invalidateCatalogCache } from './siteHandlers.ts';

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
        serviceId: 2068,
        link: 'https://www.instagram.com/reel/abc123xyz/',
        quantity: 1000,
        chargeInr: 0.01,
      }),
    }),
    createRes.res,
    { store, verifyUser: aliceVerify }
  );
  assert.equal(createRes.statusCode, 200);
  const createdOrder = createRes.jsonBody.order as { id: number; chargeInr: number };
  assert.equal(createdOrder.chargeInr, 8);
  assert.equal(createRes.jsonBody.balancePaise, 249200);
  assert.equal(createRes.jsonBody.spentInr, 8);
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

  // Self-service cancel requests MUST be rejected (HTTP 400) — NO auto-refunds!
  const c1 = makeRes();
  await handleOrders(
    makeReq({ method: 'POST', rawBody: JSON.stringify({ action: 'cancel', orderId: createdOrder.id }) }),
    c1.res,
    { store: freshStore, verifyUser: aliceVerify }
  );
  assert.equal(c1.statusCode, 400);
  const finalWallet = await freshStore.getWalletSummary('user_alice');
  assert.equal(finalWallet.balancePaise, 249200);
  assert.equal(finalWallet.spentPaise, 800);
  assert.equal(finalWallet.totalDepositedPaise, 250000);
  assert.ok(finalWallet.transactions.length >= 1);

  // Order details returns owner-scoped order + status history without internal provider fields
  const detailsRes = makeRes();
  await handleOrders(
    makeReq({ method: 'POST', rawBody: JSON.stringify({ action: 'details', orderId: createdOrder.id }) }),
    detailsRes.res,
    { store: freshStore, verifyUser: aliceVerify }
  );
  assert.equal(detailsRes.statusCode, 200);
  const detOrder = detailsRes.jsonBody.order as Record<string, unknown>;
  assert.equal('providerOrderId' in detOrder, false);
  assert.equal('providerCostInr' in detOrder, false);
  assert.equal('profitInr' in detOrder, false);
  assert.ok((detailsRes.jsonBody.history as unknown[]).length >= 1);

  // Over-budget mass order -> 402 without modifying wallet (1,000,000 x ₹40/1k = ₹40,000 > ₹2,460)
  const brokeRes = makeRes();
  await handleOrders(
    makeReq({
      method: 'POST',
      rawBody: JSON.stringify({
        action: 'mass',
        items: [{ serviceId: 2068, link: 'https://www.instagram.com/reel/a/', quantity: 1000000 }],
      }),
    }),
    brokeRes.res,
    { store: freshStore, verifyUser: aliceVerify }
  );
  assert.equal(brokeRes.statusCode, 402);
  assert.equal((await freshStore.getWalletSummary('user_alice')).balancePaise, 249200);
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

  // API v2 add order (#2068 x 1000 = ₹40.00)
  const addRes = makeRes();
  await handleApiV2(
    makeReq({
      method: 'POST',
      rawBody: `key=${apiKey}&action=add&service=2068&link=${encodeURIComponent('https://www.instagram.com/reel/abc/')}&quantity=1000`,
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
  assert.equal(stRes.jsonBody.charge, '8.00');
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

  // Other user cannot close Alice's ticket
  const bobClose = makeRes();
  await handleTickets(
    makeReq({
      method: 'POST',
      rawBody: JSON.stringify({ action: 'close', ticketId }),
    }),
    bobClose.res,
    { store, verifyUser: async () => ({ uid: 'user_bob', email: 'bob@example.com' }) }
  );
  assert.equal(bobClose.statusCode, 404);

  // Alice can close her own ticket (locked against reopening)
  const tClose = makeRes();
  await handleTickets(
    makeReq({
      method: 'POST',
      rawBody: JSON.stringify({ action: 'close', ticketId }),
    }),
    tClose.res,
    { store, verifyUser: aliceVerify }
  );
  assert.equal(tClose.statusCode, 200);
  assert.equal((tClose.jsonBody.ticket as { status: string; isLocked?: boolean }).status, 'Closed');
  assert.equal((tClose.jsonBody.ticket as { isLocked?: boolean }).isLocked, true);

  // Reply on closed & locked ticket MUST NOT reopen it
  const lockedReply = makeRes();
  await handleTickets(
    makeReq({
      method: 'POST',
      rawBody: JSON.stringify({ action: 'reply', ticketId, text: 'Trying to reopen' }),
    }),
    lockedReply.res,
    { store, verifyUser: aliceVerify }
  );
  assert.equal(lockedReply.statusCode, 400);

  // One-time view + auto-delete from customer view on next load
  const seenRes = makeRes();
  await handleTickets(
    makeReq({
      method: 'POST',
      rawBody: JSON.stringify({ action: 'mark_closed_seen', ticketIds: [ticketId] }),
    }),
    seenRes.res,
    { store, verifyUser: aliceVerify }
  );
  assert.equal(seenRes.statusCode, 200);

  const afterSeenList = makeRes();
  await handleTickets(makeReq({ method: 'GET' }), afterSeenList.res, { store, verifyUser: aliceVerify });
  assert.equal(afterSeenList.statusCode, 200);
  assert.equal(
    (afterSeenList.jsonBody.tickets as Array<{ id: number }>).some((t) => t.id === ticketId),
    false
  );

  // Child panel ₹2,100 debit -> 200 (balance left: 2500 - 8.00 - 2100 = 392.00)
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
  assert.equal(cpRes.jsonBody.balanceInr, 392);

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

  // API v2 services strips wholesale fields and sets cancel: false
  const v2Svcs = makeRes();
  await handleApiV2(
    makeReq({ method: 'POST', rawBody: `key=${apiKey}&action=services` }),
    v2Svcs.res,
    { store }
  );
  assert.equal(v2Svcs.statusCode, 200);
  const firstSvc = (v2Svcs.jsonBody as unknown as Array<Record<string, unknown>>)[0];
  assert.equal(firstSvc.cancel, false);
  assert.equal('providerRatePer1kInr' in firstSvc, false);
  assert.equal('providerServiceId' in firstSvc, false);
  assert.equal('markupPercent' in firstSvc, false);

  // API v2 cancel is disabled (returns standard v2 error object, no refund)
  const v2Cancel = makeRes();
  await handleApiV2(
    makeReq({ method: 'POST', rawBody: `key=${apiKey}&action=cancel&orders=${apiOrderId}` }),
    v2Cancel.res,
    { store }
  );
  assert.equal(v2Cancel.statusCode, 200);
  const cancelArr = v2Cancel.jsonBody as unknown as Array<{ order: number; cancel: { error: string } }>;
  assert.equal(cancelArr[0].order, apiOrderId);
  assert.match(cancelArr[0].cancel.error, /support ticket/i);
});

test('[MOCKED POOL] Public catalog privacy, manual adjustment idempotency, internal ticket notes, cron auth, and reseller overview financials', async () => {
  clearRateLimitsForTests();
  const prevOwner = process.env.ADMIN_OWNER_EMAIL;
  const prevCron = process.env.CRON_SECRET;
  process.env.ADMIN_OWNER_EMAIL = 'yuvrajfack@gmail.com';
  try {
    const { pool } = createMockPgPool();
    const store = new NeonPaymentStore(pool);
    const ownerVerify = async () => ({ uid: 'owner_uid', email: 'yuvrajfack@gmail.com' });
    const aliceVerify = async () => ({ uid: 'user_alice', email: 'alice@example.com' });

    // 1) Public catalog strips wholesale & provider fields
    const pubCat = makeRes();
    await handleCatalog(makeReq({ method: 'GET' }), pubCat.res, { store });
    assert.equal(pubCat.statusCode, 200);
    const pubServices = pubCat.jsonBody.services as Array<Record<string, unknown>>;
    assert.ok(pubServices.length >= 3);
    for (const s of pubServices) {
      assert.equal('providerServiceId' in s, false);
      assert.equal('providerRatePer1kInr' in s, false);
      assert.equal('markupPercent' in s, false);
      assert.equal('providerName' in s, false);
      assert.equal('providerCurrency' in s, false);
    }

    // 2) Fund Alice ₹2,000 (+₹60 bonus = ₹2,060 balance) and place 1 order (₹40)
    await store.saveSession(makeSession({ sessionId: 'QRFIN0001', externalOrderId: 'FG_FIN_1', amountInr: 2000, amountPaise: 200000, bonusRate: 3, bonusInr: 60, bonusPaise: 6000, totalCreditInr: 2060, totalCreditPaise: 206000, payableAmountInr: 2000, payableAmountPaise: 200000 }));
    await store.applyServerVerifiedCreditAtomic({
      sessionId: 'QRFIN0001',
      gatewayOrderId: 'FG_FIN_1',
      transactionReference: 'UTR_FIN_01',
      verifiedAmountPaise: 200000,
      currency: 'INR',
      source: 'webhook',
    });

    const ordRes = makeRes();
    await handleOrders(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({ action: 'create', serviceId: 2068, link: 'https://www.instagram.com/reel/abc/', quantity: 1000 }),
      }),
      ordRes.res,
      {
        store,
        verifyUser: aliceVerify,
        luvsmmConfig: { apiKey: 'k_test', apiUrl: 'https://luvsmm.com/api/v2' },
        fetchImpl: (async () => new Response(JSON.stringify({ order: 991122 }), { status: 200 })) as typeof fetch,
      }
    );
    assert.equal(ordRes.statusCode, 200);

    // Helper to issue a fresh hashed OTP directly for rapid sequential test assertions
    const {
      computeOtpActionHash,
      generateAdminOtpChallengeId,
      generateAdminOtpCode,
      hashAdminOtpCode,
      ADMIN_OTP_TTL_MS,
      ADMIN_OTP_MAX_ATTEMPTS,
    } = await import('./adminOtp.ts');
    const issueTestOtp = async (
      actorEmail: string,
      purpose: 'add_funds' | 'refund_order' | 'verify_payment' | 'verify_all_payments',
      opts: { uid?: string; deltaPaise?: number; orderId?: number; sessionId?: string }
    ) => {
      const challengeId = generateAdminOtpChallengeId();
      const otpCode = generateAdminOtpCode();
      const actionHash = computeOtpActionHash({ purpose, ...opts });
      await store.createAdminOtpChallenge({
        challengeId,
        actorEmail,
        purpose,
        actionHash,
        actionSummary: `test:${purpose}`,
        codeHash: hashAdminOtpCode({ challengeId, code: otpCode, actorEmail, purpose, actionHash }),
        maxAttempts: ADMIN_OTP_MAX_ATTEMPTS,
        expiresAt: new Date(Date.now() + ADMIN_OTP_TTL_MS).toISOString(),
      });
      return { otpChallengeId: challengeId, otpCode };
    };

    // 3) Manual wallet adjustment: missing OTP rejected (403); valid OTP succeeds; idempotency dedupe blocks double credit (409)
    const adjPayload = {
      uid: 'user_alice',
      amountInr: 15,
      reason: 'Goodwill credit for ticket investigation',
      idempotencyKey: 'adj-key-unique-001',
    };
    const adjNoOtp = makeRes();
    await handleAdmin(
      makeReq({ method: 'POST', rawBody: JSON.stringify(adjPayload) }),
      adjNoOtp.res,
      'customers',
      { store, verifyUser: ownerVerify }
    );
    assert.equal(adjNoOtp.statusCode, 403);

    const otpReq1 = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({ purpose: 'add_funds', uid: 'user_alice', amountInr: 15 }),
      }),
      otpReq1.res,
      'otp',
      { store, verifyUser: ownerVerify }
    );
    assert.equal(otpReq1.statusCode, 200);
    const otp1Body = otpReq1.jsonBody as { challengeId: string; previewOtp: string };

    const adj1 = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({
          ...adjPayload,
          otpChallengeId: otp1Body.challengeId,
          otpCode: otp1Body.previewOtp,
        }),
      }),
      adj1.res,
      'customers',
      { store, verifyUser: ownerVerify }
    );
    assert.equal(adj1.statusCode, 200);

    const adj2Otp = await issueTestOtp('yuvrajfack@gmail.com', 'add_funds', {
      uid: 'user_alice',
      deltaPaise: 1500,
    });
    const adj2 = makeRes();
    await handleAdmin(
      makeReq({ method: 'POST', rawBody: JSON.stringify({ ...adjPayload, ...adj2Otp }) }),
      adj2.res,
      'customers',
      { store, verifyUser: ownerVerify }
    );
    assert.equal(adj2.statusCode, 409);
    const aliceNotifs = await store.listNotifications('user_alice');
    assert.ok(aliceNotifs.some((n) => n.kind === 'manual_adjustment'));

    // 3b) Role limit enforcement: Staff can add up to ₹100 with OTP, blocked > ₹100 or negative; Owner uncapped
    const staffEmail = 'staff-helper@example.com';
    const staffVerify = async () => ({ uid: 'staff_uid', email: staffEmail });
    await store.upsertAdminStaff({
      email: staffEmail,
      role: 'staff',
      active: true,
      addedBy: 'yuvrajfack@gmail.com',
    });

    // Staff blocked from adding ₹100.01 even when requesting OTP
    const staffOverOtp = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({ purpose: 'add_funds', uid: 'user_alice', amountInr: 100.01 }),
      }),
      staffOverOtp.res,
      'otp',
      { store, verifyUser: staffVerify }
    );
    assert.equal(staffOverOtp.statusCode, 403);

    // Staff blocked directly on POST /api/admin/customers for ₹150 and negative debit -₹10
    const staffOverRes = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({
          uid: 'user_alice',
          amountInr: 150,
          reason: 'Over-limit staff attempt',
          idempotencyKey: 'adj-staff-over-001',
          confirmed: true,
        }),
      }),
      staffOverRes.res,
      'customers',
      { store, verifyUser: staffVerify }
    );
    assert.equal(staffOverRes.statusCode, 403);

    const staffDebitRes = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({
          uid: 'user_alice',
          amountInr: -10,
          reason: 'Staff debit blocked',
          idempotencyKey: 'adj-staff-debit-001',
          confirmed: true,
        }),
      }),
      staffDebitRes.res,
      'customers',
      { store, verifyUser: staffVerify }
    );
    assert.equal(staffDebitRes.statusCode, 403);

    // Staff refund > ₹100 blocked (403)
    const staffRefundOver = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({
          orderId: 100001,
          amountInr: 120,
          reason: 'Over-limit staff refund attempt',
          idempotencyKey: 'ref-staff-over-001',
          confirmed: true,
        }),
      }),
      staffRefundOver.res,
      'refunds',
      { store, verifyUser: staffVerify }
    );
    assert.equal(staffRefundOver.statusCode, 403);

    // Unconfirmed explicit false still blocked (400)
    const unconfirmedCustRes = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({
          uid: 'user_alice',
          amountInr: 50,
          reason: 'Missing confirmation test',
          idempotencyKey: 'adj-unconfirmed-001',
          confirmed: false,
        }),
      }),
      unconfirmedCustRes.res,
      'customers',
      { store, verifyUser: ownerVerify }
    );
    assert.equal(unconfirmedCustRes.statusCode, 400);

    const unconfirmedRefundRes = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({
          orderId: 100001,
          amountInr: 10,
          reason: 'Missing refund confirmation test',
          idempotencyKey: 'ref-unconfirmed-001',
          confirmed: false,
        }),
      }),
      unconfirmedRefundRes.res,
      'refunds',
      { store, verifyUser: ownerVerify }
    );
    assert.equal(unconfirmedRefundRes.statusCode, 400);

    // Owner confirmed:true credit (+₹25) with valid OTP works cleanly, then reverse (-₹25) so financial metrics stay exact
    const ownerOtp1 = await issueTestOtp('yuvrajfack@gmail.com', 'add_funds', {
      uid: 'user_alice',
      deltaPaise: 2500,
    });
    const ownerCreditOk = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({
          uid: 'user_alice',
          amountInr: 25,
          reason: 'Owner confirmed credit test',
          idempotencyKey: 'adj-owner-ok-001',
          confirmed: true,
          ...ownerOtp1,
        }),
      }),
      ownerCreditOk.res,
      'customers',
      { store, verifyUser: ownerVerify }
    );
    assert.equal(ownerCreditOk.statusCode, 200);

    const ownerOtp2 = await issueTestOtp('yuvrajfack@gmail.com', 'add_funds', {
      uid: 'user_alice',
      deltaPaise: -2500,
    });
    const ownerCreditRev = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({
          uid: 'user_alice',
          amountInr: -25,
          reason: 'Reverse owner credit test',
          idempotencyKey: 'adj-owner-rev-001',
          confirmed: true,
          ...ownerOtp2,
        }),
      }),
      ownerCreditRev.res,
      'customers',
      { store, verifyUser: ownerVerify }
    );
    assert.equal(ownerCreditRev.statusCode, 200);

    // 4) Record business expenses & verify all 11+ financial metrics
    const exp1 = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({ category: 'gateway_fee', amountInr: 10, description: 'UPI gateway fee' }),
      }),
      exp1.res,
      'expenses',
      { store, verifyUser: ownerVerify }
    );
    assert.equal(exp1.statusCode, 201);

    const exp2 = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({ category: 'provider_topup', amountInr: 500, description: 'Provider balance deposit' }),
      }),
      exp2.res,
      'expenses',
      { store, verifyUser: ownerVerify }
    );
    assert.equal(exp2.statusCode, 201);

    const exp3 = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({ category: 'operating_expense', amountInr: 5, description: 'Domain monitoring' }),
      }),
      exp3.res,
      'expenses',
      { store, verifyUser: ownerVerify }
    );
    assert.equal(exp3.statusCode, 201);

    const ov = await store.getAdminOverviewStats();
    assert.equal(ov.totalDepositsInr, 2000);
    assert.equal(ov.promoBonusesInr, 60);
    assert.equal(ov.manualAdjustmentCreditsInr, 40);
    assert.equal(ov.manualAdjustmentsNetInr, 15);
    assert.equal(ov.gatewayFeesInr, 10);
    assert.equal(ov.providerTopupsInr, 500);
    assert.equal(ov.otherExpensesInr, 5);
    assert.equal(ov.grossMarginInr, Number((ov.totalRevenueInr - ov.totalProviderCostInr).toFixed(2)));
    assert.equal(
      ov.netProfitInr,
      Number((ov.grossMarginInr - 60 - 10 - 5 - 15).toFixed(2))
    );

    // 5) Ticket internal notes: visible to admin, stripped for customer
    const tCreate = makeRes();
    await handleTickets(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({
          action: 'create',
          subject: 'Need status review',
          category: 'Partial Delivery',
          message: 'Please check delivery progress.',
        }),
      }),
      tCreate.res,
      { store, verifyUser: aliceVerify }
    );
    assert.equal(tCreate.statusCode, 200);
    const ticketId = Number((tCreate.jsonBody.ticket as { id: number }).id);

    const noteRes = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({ action: 'internal_note', ticketId, text: 'Secret provider check note' }),
      }),
      noteRes.res,
      'tickets',
      { store, verifyUser: ownerVerify }
    );
    assert.equal(noteRes.statusCode, 200);
    assert.equal(((noteRes.jsonBody.ticket as { internalNotes?: unknown[] }).internalNotes ?? []).length, 1);

    const custTickets = makeRes();
    await handleTickets(makeReq({ method: 'GET' }), custTickets.res, { store, verifyUser: aliceVerify });
    assert.equal(custTickets.statusCode, 200);
    const custTkt = (custTickets.jsonBody.tickets as Array<Record<string, unknown>>)[0];
    assert.equal('internalNotes' in custTkt, false);

    // Admin one-click Close & Lock moves ticket to History without needing reply text
    const adminCloseRes = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({ action: 'close', ticketId }),
      }),
      adminCloseRes.res,
      'tickets',
      { store, verifyUser: ownerVerify }
    );
    assert.equal(adminCloseRes.statusCode, 200);
    assert.equal((adminCloseRes.jsonBody.ticket as { status: string; isLocked?: boolean }).status, 'Closed');
    assert.equal((adminCloseRes.jsonBody.ticket as { isLocked?: boolean }).isLocked, true);

    // Admin cannot accidentally reopen a locked ticket via reply
    const adminReplyLocked = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({ action: 'reply', ticketId, text: 'Reopen attempt', status: 'Open' }),
      }),
      adminReplyLocked.res,
      'tickets',
      { store, verifyUser: ownerVerify }
    );
    assert.equal(adminReplyLocked.statusCode, 400);

    // Customer sees closed ticket once, then clicks Got it / Clear
    const custClosedFetch = makeRes();
    await handleTickets(makeReq({ method: 'GET' }), custClosedFetch.res, { store, verifyUser: aliceVerify });
    assert.equal(
      (custClosedFetch.jsonBody.tickets as Array<{ id: number; status: string }>).some(
        (t) => t.id === ticketId && t.status === 'Closed'
      ),
      true
    );

    const custDismissRes = makeRes();
    await handleTickets(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({ action: 'dismiss_closed', ticketId }),
      }),
      custDismissRes.res,
      { store, verifyUser: aliceVerify }
    );
    assert.equal(custDismissRes.statusCode, 200);

    const custAfterDismiss = makeRes();
    await handleTickets(makeReq({ method: 'GET' }), custAfterDismiss.res, { store, verifyUser: aliceVerify });
    assert.equal(
      (custAfterDismiss.jsonBody.tickets as Array<{ id: number }>).some((t) => t.id === ticketId),
      false
    );

    // Admin History still holds the closed ticket until Admin deletes it
    const adminHistBeforeDelete = makeRes();
    await handleAdmin(makeReq({ method: 'GET' }), adminHistBeforeDelete.res, 'tickets', {
      store,
      verifyUser: ownerVerify,
    });
    assert.equal(
      (adminHistBeforeDelete.jsonBody.tickets as Array<{ id: number }>).some((t) => t.id === ticketId),
      true
    );

    const adminDeleteRes = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({ action: 'delete', ticketId }),
      }),
      adminDeleteRes.res,
      'tickets',
      { store, verifyUser: ownerVerify }
    );
    assert.equal(adminDeleteRes.statusCode, 200);

    const adminHistAfterDelete = makeRes();
    await handleAdmin(makeReq({ method: 'GET' }), adminHistAfterDelete.res, 'tickets', {
      store,
      verifyUser: ownerVerify,
    });
    assert.equal(
      (adminHistAfterDelete.jsonBody.tickets as Array<{ id: number }>).some((t) => t.id === ticketId),
      false
    );

    // 6) Cron sync auth: 503 when unset, 401 on wrong token, 200 + history update on valid token
    delete process.env.CRON_SECRET;
    const cronUnset = makeRes();
    await handleCronSync(makeReq({ method: 'GET' }), cronUnset.res, { store });
    assert.equal(cronUnset.statusCode, 503);

    process.env.CRON_SECRET = 'super_secret_cron_token_12345';
    const cronBad = makeRes();
    await handleCronSync(
      makeReq({ method: 'GET', headers: { authorization: 'Bearer wrong_token' } }),
      cronBad.res,
      { store }
    );
    assert.equal(cronBad.statusCode, 401);

    const cronOk = makeRes();
    await handleCronSync(
      makeReq({ method: 'GET', headers: { authorization: 'Bearer super_secret_cron_token_12345' } }),
      cronOk.res,
      {
        store,
        luvsmmConfig: { apiKey: 'k_test', apiUrl: 'https://luvsmm.com/api/v2' },
        fetchImpl: (async () =>
          new Response(
            JSON.stringify({
              status: 'Completed',
              charge: '0.50',
              start_count: '10',
              remains: '0',
              currency: 'USD',
            }),
            { status: 200 }
          )) as typeof fetch,
      }
    );
    assert.equal(cronOk.statusCode, 200);
    assert.equal(cronOk.jsonBody.syncedCount, 1);
    const orderIdNum = Number((ordRes.jsonBody.order as { id: number }).id);
    const hist = await store.listOrderHistoryForAdmin(orderIdNum);
    assert.ok(hist.some((h) => h.source === 'cron_sync' && h.nextStatus === 'Completed'));
  } finally {
    if (prevOwner === undefined) delete process.env.ADMIN_OWNER_EMAIL;
    else process.env.ADMIN_OWNER_EMAIL = prevOwner;
    if (prevCron === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prevCron;
  }
});

test('[MOCKED POOL] Performance optimizations: catalog Cache-Control header, batch lookup eliminates N+1 sync queries, and batch claims use single WHERE ANY query', async () => {
  clearRateLimitsForTests();
  const prevCron = process.env.CRON_SECRET;
  process.env.CRON_SECRET = 'perf_cron_secret_123456';
  try {
    const { pool } = createMockPgPool();
    const store = new NeonPaymentStore(pool);

    // 1) Catalog sends public SWR Cache-Control header
    const catRes = makeRes();
    await handleCatalog(makeReq({ method: 'GET' }), catRes.res, { store });
    assert.equal(catRes.statusCode, 200);
    assert.equal(
      catRes.headers.get('cache-control'),
      'public, max-age=60, s-maxage=120, stale-while-revalidate=300'
    );

    // 2) Private endpoints strictly keep no-store cache isolation header
    const ordersUnauth = makeRes();
    await handleOrders(makeReq({ method: 'GET' }), ordersUnauth.res, {
      store,
      verifyUser: async () => null,
    });
    assert.equal(ordersUnauth.statusCode, 401);
    assert.match(ordersUnauth.headers.get('cache-control') || '', /no-store/);
    assert.match(ordersUnauth.headers.get('cache-control') || '', /private/);

    // 3) Cron sync uses listBatchedOrderIds instead of N+1 listOrderBatches per candidate order
    await store.saveSession(makeSession({ sessionId: 'QRPERF01', externalOrderId: 'FG_PERF_1' }));
    await store.applyServerVerifiedCreditAtomic({
      sessionId: 'QRPERF01',
      gatewayOrderId: 'FG_PERF_1',
      transactionReference: 'UTR_PERF_01',
      verifiedAmountPaise: 250000,
      currency: 'INR',
      source: 'webhook',
    });

    const aliceVerify = async () => ({ uid: 'user_alice', email: 'alice@example.com' });
    for (let i = 0; i < 3; i++) {
      const ord = makeRes();
      await handleOrders(
        makeReq({
          method: 'POST',
          rawBody: JSON.stringify({
            action: 'create',
            serviceId: 2068,
            link: `https://www.instagram.com/reel/perf_${i}/`,
            quantity: 1000,
          }),
        }),
        ord.res,
        {
          store,
          verifyUser: aliceVerify,
          luvsmmConfig: { apiKey: 'k_test', apiUrl: 'https://luvsmm.com/api/v2' },
          fetchImpl: (async () =>
            new Response(JSON.stringify({ order: 880000 + i }), { status: 200 })) as typeof fetch,
        }
      );
      assert.equal(ord.statusCode, 200);
    }

    let perOrderBatchCalls = 0;
    let bulkBatchedIdsCalls = 0;
    const instrumentedStore = Object.assign(Object.create(Object.getPrototypeOf(store)), store, {
      listOrderBatches: async (orderId: number) => {
        perOrderBatchCalls += 1;
        return store.listOrderBatches(orderId);
      },
      listBatchedOrderIds: async (orderIds: number[]) => {
        bulkBatchedIdsCalls += 1;
        return store.listBatchedOrderIds(orderIds);
      },
    }) as NeonPaymentStore;

    const cronRes = makeRes();
    await handleCronSync(
      makeReq({ method: 'GET', headers: { authorization: 'Bearer perf_cron_secret_123456' } }),
      cronRes.res,
      {
        store: instrumentedStore,
        luvsmmConfig: { apiKey: 'k_test', apiUrl: 'https://luvsmm.com/api/v2' },
        fetchImpl: (async () =>
          new Response(
            JSON.stringify({
              '880000': { status: 'In progress', charge: '0.20', start_count: '5', remains: '500', currency: 'USD' },
              '880001': { status: 'In progress', charge: '0.20', start_count: '5', remains: '500', currency: 'USD' },
              '880002': { status: 'In progress', charge: '0.20', start_count: '5', remains: '500', currency: 'USD' },
            }),
            { status: 200 }
          )) as typeof fetch,
      }
    );
    assert.equal(cronRes.statusCode, 200);
    assert.equal(perOrderBatchCalls, 0);
    assert.equal(bulkBatchedIdsCalls, 1);

    // 4) NeonPaymentStore listBatchedOrderIds returns Set<number> safely for empty/populated inputs
    const emptySet = await store.listBatchedOrderIds([]);
    assert.equal(emptySet.size, 0);

    // 5) Catalog server TTL cache + concurrent single-flight stampede guard + invalidation
    invalidateCatalogCache();
    let listCatalogCalls = 0;
    const cachedStore = Object.assign(Object.create(Object.getPrototypeOf(store)), store, {
      listCatalogServices: async (opts?: { activeOnly?: boolean }) => {
        listCatalogCalls += 1;
        await new Promise((r) => setTimeout(r, 15));
        return store.listCatalogServices(opts);
      },
    }) as NeonPaymentStore;

    const c1 = makeRes();
    const c2 = makeRes();
    const c3 = makeRes();
    await Promise.all([
      handleCatalog(makeReq({ method: 'GET' }), c1.res, { store: cachedStore, useCache: true }),
      handleCatalog(makeReq({ method: 'GET' }), c2.res, { store: cachedStore, useCache: true }),
      handleCatalog(makeReq({ method: 'GET' }), c3.res, { store: cachedStore, useCache: true }),
    ]);
    assert.equal(c1.statusCode, 200);
    assert.equal(c2.statusCode, 200);
    assert.equal(c3.statusCode, 200);
    assert.equal(listCatalogCalls, 1);

    // Repeat hit within TTL uses cache (no DB call)
    const c4 = makeRes();
    await handleCatalog(makeReq({ method: 'GET' }), c4.res, { store: cachedStore, useCache: true });
    assert.equal(listCatalogCalls, 1);

    // Invalidation clears cache so next call refreshes from store
    invalidateCatalogCache();
    const c5 = makeRes();
    await handleCatalog(makeReq({ method: 'GET' }), c5.res, { store: cachedStore, useCache: true });
    assert.equal(listCatalogCalls, 2);
    invalidateCatalogCache();
  } finally {
    if (prevCron === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prevCron;
  }
});

