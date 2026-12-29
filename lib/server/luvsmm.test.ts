import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import test from 'node:test';
import { handleAdmin } from './adminHandlers.ts';
import { handleOrders } from './commerceHandlers.ts';
import {
  computeWholesaleCostPaise,
  convertProviderChargeToPaise,
  fetchLuvSmmOrderStatus,
  normalizeLuvSmmStatus,
  submitLuvSmmOrder,
} from './luvsmmClient.ts';
import { NeonPaymentStore } from './neonPaymentStore.ts';
import { createMockPgPool } from './neonPaymentStore.test.ts';
import type { QrSessionRecord } from './paymentStore.ts';
import {
  clearRateLimitsForTests,
  getLuvSmmConfig,
  sanitizeProviderErrorForCustomer,
  type ApiRequest,
  type ApiResponse,
} from './security.ts';
import { handleCatalog, handleContact } from './siteHandlers.ts';

function makeReq(params: {
  method: string;
  rawBody?: string;
  query?: Record<string, string>;
  headers?: Record<string, string>;
}): ApiRequest {
  const buf = params.rawBody ? Buffer.from(params.rawBody, 'utf8') : undefined;
  const stream = new Readable({ read() {} });
  if (buf) stream.push(buf);
  stream.push(null);
  const req = stream as unknown as ApiRequest;
  req.method = params.method;
  req.headers = params.headers ?? { host: 'localhost:3000', origin: 'http://localhost:3000' };
  req.ip = '198.51.100.12';
  req.rawBodyBuffer = buf;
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

function fundedSession(uid = 'user_creator', amountInr = 2000): QrSessionRecord {
  const now = Date.now();
  return {
    sessionId: `QR_${uid}`,
    uid,
    email: `${uid}@example.com`,
    mode: 'famgateway',
    externalOrderId: `FG_${uid}`,
    payableAmountInr: amountInr,
    payableAmountPaise: amountInr * 100,
    amountInr,
    amountPaise: amountInr * 100,
    bonusRate: 0,
    bonusInr: 0,
    bonusPaise: 0,
    totalCreditInr: amountInr,
    totalCreditPaise: amountInr * 100,
    status: 'pending',
    createdAt: now,
    expiresAt: now + 300_000,
  };
}

test('LuvSMM client helpers normalize statuses, compute paise costs, and encode form-urlencoded requests', async () => {
  assert.equal(normalizeLuvSmmStatus('Awaiting'), 'Pending');
  assert.equal(normalizeLuvSmmStatus('In progress'), 'In Progress');
  assert.equal(normalizeLuvSmmStatus('Completed'), 'Completed');
  assert.equal(normalizeLuvSmmStatus('Done'), 'Completed');
  assert.equal(normalizeLuvSmmStatus('Delivered'), 'Completed');
  assert.equal(normalizeLuvSmmStatus('Partial'), 'Partial');
  assert.equal(normalizeLuvSmmStatus('Canceled'), 'Cancelled');
  assert.equal(normalizeLuvSmmStatus('Failed'), 'Failed');
  assert.equal(normalizeLuvSmmStatus('Rejected'), 'Failed');
  assert.equal(normalizeLuvSmmStatus('Error'), 'Failed');

  assert.equal(computeWholesaleCostPaise(67.2, 10000), 67200);
  assert.equal(convertProviderChargeToPaise('1.00', 'USD'), 8400);
  assert.equal(convertProviderChargeToPaise('1.00', 'USD', 86), 8600);
  assert.equal(convertProviderChargeToPaise('67.20', 'INR'), 6720);

  let capturedUrl = '';
  let capturedBody = '';
  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    capturedUrl = String(input);
    capturedBody = String(init?.body ?? '');
    return new Response(JSON.stringify({ order: 778899 }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  const submitRes = await submitLuvSmmOrder({
    apiKey: 'test_luvsmm_secret_123',
    providerServiceId: 1526,
    link: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    quantity: 10000,
    fetchImpl: mockFetch,
  });
  assert.equal(submitRes.ok, true);
  if (submitRes.ok) {
    assert.equal(submitRes.providerOrderId, '778899');
  }
  assert.equal(capturedUrl, 'https://luvsmm.com/api/v2');
  const params = new URLSearchParams(capturedBody);
  assert.equal(params.get('key'), 'test_luvsmm_secret_123');
  assert.equal(params.get('action'), 'add');
  assert.equal(params.get('service'), '1526');
  assert.equal(params.get('quantity'), '10000');

  const multiFetch = (async () =>
    new Response(
      JSON.stringify({
        '778899': { status: 'Partial', charge: '40.32', start_count: '1200', remains: '2500', currency: 'INR' },
        '778900': { status: 'Completed', charge: '12.00', start_count: '500', remains: '999', currency: 'INR' },
      }),
      { status: 200 }
    )) as typeof fetch;

  const st = await fetchLuvSmmOrderStatus({
    apiKey: 'test_luvsmm_secret_123',
    providerOrderIds: ['778899', '778900'],
    fetchImpl: multiFetch,
  });
  assert.equal(st.ok, true);
  if (st.ok) {
    assert.equal(st.items['778899'].status, 'Partial');
    assert.equal(st.items['778899'].remains, 2500);
    assert.equal(st.items['778899'].chargePaise, 4032);
    assert.equal(st.items['778899'].rawCharge, 40.32);
    assert.equal(st.items['778900'].status, 'Completed');
    assert.equal(st.items['778900'].remains, 0);
  }
});

test('[MOCKED PROVIDER] Order dispatch records provider_order_id internally, strips internal fields for customers, and issues ZERO auto-refunds on Partial or Failed orders', async () => {
  clearRateLimitsForTests();
  const { pool } = createMockPgPool();
  const store = new NeonPaymentStore(pool);

  await store.saveSession(fundedSession('user_creator', 2000));
  await store.applyServerVerifiedCreditAtomic({
    sessionId: 'QR_user_creator',
    gatewayOrderId: 'FG_user_creator',
    transactionReference: 'UTR_CREATOR_01',
    verifiedAmountPaise: 200000,
    currency: 'INR',
    source: 'webhook',
  });

  const creatorVerify = async () => ({ uid: 'user_creator', email: 'creator@example.com' });
  const luvsmmCfg = { apiKey: 'luvsmm_unit_key', apiUrl: 'https://luvsmm.com/api/v2' };

  // 1) Successful dispatch for Instagram Organic Views #2068 (qty 1,000 => ₹40.00 customer charge)
  const okFetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    const body = new URLSearchParams(String(init?.body ?? ''));
    if (body.get('action') === 'add') {
      return new Response(JSON.stringify({ order: 551122 }), { status: 200 });
    }
    if (body.get('action') === 'status') {
      return new Response(
        JSON.stringify({
          status: 'Partial',
          charge: '12.00',
          start_count: '100',
          remains: '250',
          currency: 'INR',
        }),
        { status: 200 }
      );
    }
    return new Response(JSON.stringify({ error: 'unexpected' }), { status: 400 });
  }) as typeof fetch;

  const createRes = makeRes();
  await handleOrders(
    makeReq({
      method: 'POST',
      rawBody: JSON.stringify({
        action: 'create',
        serviceId: 2068,
        link: 'https://www.instagram.com/reel/9bZkp7q19f0/',
        quantity: 1000,
      }),
    }),
    createRes.res,
    { store, verifyUser: creatorVerify, fetchImpl: okFetch, luvsmmConfig: luvsmmCfg }
  );
  assert.equal(createRes.statusCode, 200);
  const customerOrder = createRes.jsonBody.order as Record<string, unknown>;
  const createdOrderId = Number(customerOrder.id);
  // Customer response MUST NOT expose provider internals
  assert.equal('providerOrderId' in customerOrder, false);
  assert.equal('dispatchStatus' in customerOrder, false);
  assert.equal('providerCostInr' in customerOrder, false);
  assert.equal('profitInr' in customerOrder, false);
  assert.equal(createRes.jsonBody.balancePaise, 200000 - 2000);

  // Admin view DOES see providerOrderId
  const adminOrder = await store.getOrderByIdForAdmin(createdOrderId);
  assert.equal(adminOrder?.providerOrderId, '551122');
  assert.equal(adminOrder?.dispatchStatus, 'dispatched');

  // Sync customer orders -> 250 / 1,000 remains (Partial), NO auto-refund!
  const syncRes = makeRes();
  await handleOrders(
    makeReq({ method: 'POST', rawBody: JSON.stringify({ action: 'sync' }) }),
    syncRes.res,
    { store, verifyUser: creatorVerify, fetchImpl: okFetch, luvsmmConfig: luvsmmCfg }
  );
  assert.equal(syncRes.statusCode, 200);
  assert.equal(syncRes.jsonBody.balanceInr, 1980);
  const notifsAfterSync = await store.listNotifications('user_creator');
  assert.ok(notifsAfterSync.some((n) => n.kind === 'order_partial'));
  const updatedAdminOrder = await store.getOrderByIdForAdmin(createdOrderId);
  assert.equal(updatedAdminOrder?.completedQuantity, 750);
  assert.equal(updatedAdminOrder?.remains, 250);

  // 2) Provider rejects order -> marks Failed, NO auto-refund, sanitized message + order_failed notification
  const rejectFetch = (async () =>
    new Response(JSON.stringify({ error: 'LuvSMM API key rejected for invalid link' }), { status: 200 })) as typeof fetch;

  const failRes = makeRes();
  await handleOrders(
    makeReq({
      method: 'POST',
      rawBody: JSON.stringify({
        action: 'create',
        serviceId: 2068,
        link: 'https://www.instagram.com/reel/invalidvideo/',
        quantity: 1000,
      }),
    }),
    failRes.res,
    { store, verifyUser: creatorVerify, fetchImpl: rejectFetch, luvsmmConfig: luvsmmCfg }
  );
  assert.equal(failRes.statusCode, 200);
  assert.equal(failRes.jsonBody.dispatchFailed, true);
  // Balance IS debited (no auto-refund): 1980 - 20 = 1960 INR (196000 paise)
  assert.equal(failRes.jsonBody.balancePaise, 196000);
  const failedOrder = failRes.jsonBody.order as Record<string, unknown>;
  assert.equal(failedOrder.status, 'Failed');
  // Customer sees sanitized message (does NOT leak upstream provider name or API key term)
  assert.doesNotMatch(String(failedOrder.failureReason ?? ''), /luvsmm/i);
  assert.doesNotMatch(String(failedOrder.failureReason ?? ''), /api[\s_-]*key/i);
  const notifsAfterFail = await store.listNotifications('user_creator');
  assert.ok(notifsAfterFail.some((n) => n.kind === 'order_failed'));
});

test('LuvSMM Invalid API key errors are redacted for customers, actionable for admins, and quotes are stripped from env config', async () => {
  clearRateLimitsForTests();
  const prevKey = process.env.LUVSMM_API_KEY;
  const prevUrl = process.env.LUVSMM_API_URL;
  const prevOwner = process.env.ADMIN_OWNER_EMAIL;
  try {
    process.env.LUVSMM_API_KEY = '  "quoted_test_key_123"  ';
    process.env.LUVSMM_API_URL = ' "https://luvsmm.com/api/v2" ';
    process.env.ADMIN_OWNER_EMAIL = 'yuvrajfack@gmail.com';
    const cfg = getLuvSmmConfig();
    assert.deepEqual(cfg, { apiKey: 'quoted_test_key_123', apiUrl: 'https://luvsmm.com/api/v2' });

    const sanitized = sanitizeProviderErrorForCustomer('Invalid API key');
    assert.ok(sanitized);
    assert.doesNotMatch(sanitized, /invalid|api[\s_-]*key|luvsmm/i);

    const { pool } = createMockPgPool();
    const store = new NeonPaymentStore(pool);
    await store.saveSession(fundedSession('user_sync', 500));
    await store.applyServerVerifiedCreditAtomic({
      sessionId: 'QR_user_sync',
      gatewayOrderId: 'FG_user_sync',
      transactionReference: 'UTR_SYNC_01',
      verifiedAmountPaise: 50000,
      currency: 'INR',
      source: 'webhook',
    });

    const userVerify = async () => ({ uid: 'user_sync', email: 'sync@example.com' });
    const ownerVerify = async () => ({ uid: 'owner_uid', email: 'yuvrajfack@gmail.com' });

    const addOkFetch = (async () =>
      new Response(JSON.stringify({ order: 998877 }), { status: 200 })) as typeof fetch;

    const belowMinRes = makeRes();
    await handleOrders(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({
          action: 'create',
          serviceId: 2068,
          link: 'https://www.instagram.com/reel/Dg5Q0k_hZqY/',
          quantity: 500,
        }),
      }),
      belowMinRes.res,
      { store, verifyUser: userVerify, fetchImpl: addOkFetch, luvsmmConfig: cfg }
    );
    assert.equal(belowMinRes.statusCode, 400);

    const createRes = makeRes();
    await handleOrders(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({
          action: 'create',
          serviceId: 2068,
          link: 'https://www.instagram.com/reel/Dg5Q0k_hZqY/',
          quantity: 1000,
        }),
      }),
      createRes.res,
      { store, verifyUser: userVerify, fetchImpl: addOkFetch, luvsmmConfig: cfg }
    );
    assert.equal(createRes.statusCode, 200);
    const orderId = Number((createRes.jsonBody.order as Record<string, unknown>).id);

    const badKeyFetch = (async () =>
      new Response(JSON.stringify({ error: 'Invalid API key' }), { status: 200 })) as typeof fetch;

    // Customer sync sees sanitized message only
    const syncRes = makeRes();
    await handleOrders(
      makeReq({ method: 'POST', rawBody: JSON.stringify({ action: 'sync', orderId }) }),
      syncRes.res,
      { store, verifyUser: userVerify, fetchImpl: badKeyFetch, luvsmmConfig: cfg }
    );
    assert.equal(syncRes.statusCode, 200);
    const syncedOrder = (syncRes.jsonBody.orders as Record<string, unknown>[]).find((o) => Number(o.id) === orderId);
    assert.ok(syncedOrder);
    assert.doesNotMatch(String(syncedOrder.lastSyncError ?? ''), /invalid\s+api\s+key|LUVSMM_API_KEY|luvsmm/i);
    assert.match(String(syncedOrder.lastSyncError ?? ''), /fulfillment provider/i);

    // Admin record & admin sync endpoint receive actionable diagnostic
    const adminOrder = await store.getOrderByIdForAdmin(orderId);
    assert.match(String(adminOrder?.lastSyncError ?? ''), /LUVSMM_API_KEY/);

    const adminSyncRes = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({ action: 'sync_provider', orderId }),
      }),
      adminSyncRes.res,
      'orders',
      { store, verifyUser: ownerVerify, fetchImpl: badKeyFetch, luvsmmConfig: cfg }
    );
    assert.equal(adminSyncRes.statusCode, 502);
    assert.match(String(adminSyncRes.jsonBody.error ?? ''), /LUVSMM_API_KEY/);
  } finally {
    if (prevKey === undefined) delete process.env.LUVSMM_API_KEY;
    else process.env.LUVSMM_API_KEY = prevKey;
    if (prevUrl === undefined) delete process.env.LUVSMM_API_URL;
    else process.env.LUVSMM_API_URL = prevUrl;
    if (prevOwner === undefined) delete process.env.ADMIN_OWNER_EMAIL;
    else process.env.ADMIN_OWNER_EMAIL = prevOwner;
  }
});

test('[MOCKED POOL] Server-gated Admin RBAC enforces 401/403, owner-only staff management, Neon catalog persistence, and Contact Us', async () => {
  clearRateLimitsForTests();
  const prevOwner = process.env.ADMIN_OWNER_EMAIL;
  process.env.ADMIN_OWNER_EMAIL = 'yuvrajfack@gmail.com';
  try {
    const { pool } = createMockPgPool();
    const store = new NeonPaymentStore(pool);

    // Public catalog lists ONLY the 4 active legitimate ad/traffic services (1137, 1526, 2071, 9001)
    const pubCatRes = makeRes();
    await handleCatalog(makeReq({ method: 'GET' }), pubCatRes.res, { store });
    assert.equal(pubCatRes.statusCode, 200);
    const activeIds = (pubCatRes.jsonBody.services as { id: number }[]).map((s) => s.id).sort((a, b) => a - b);
    assert.deepEqual(activeIds, [385, 2067, 2068, 2541, 2726, 4036]);

    // Public Contact Us saves lead into Neon (HTTP 201)
    const contactRes = makeRes();
    await handleContact(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({
          name: 'Rohan Sharma',
          email: 'rohan@agency.in',
          message: 'Looking for agency bulk pricing on YouTube TrueView campaigns.',
        }),
      }),
      contactRes.res,
      { store, verifyUser: async () => null }
    );
    assert.equal(contactRes.statusCode, 201);
    assert.equal(contactRes.jsonBody.ok, true);

    const ownerVerify = async () => ({ uid: 'owner_uid', email: 'yuvrajfack@gmail.com' });
    const customerVerify = async () => ({ uid: 'cust_uid', email: 'random@gmail.com' });
    const staffVerify = async () => ({ uid: 'staff_uid', email: 'ops@pulsesmm.in' });

    // Unauthenticated admin -> 401
    const unauth = makeRes();
    await handleAdmin(makeReq({ method: 'GET' }), unauth.res, 'session', { store, verifyUser: async () => null });
    assert.equal(unauth.statusCode, 401);

    // Non-admin user -> 403
    const forbidden = makeRes();
    await handleAdmin(makeReq({ method: 'GET' }), forbidden.res, 'session', { store, verifyUser: customerVerify });
    assert.equal(forbidden.statusCode, 403);

    // Owner allowed -> 200 + can add staff
    const ownerSession = makeRes();
    await handleAdmin(makeReq({ method: 'GET' }), ownerSession.res, 'session', { store, verifyUser: ownerVerify });
    assert.equal(ownerSession.statusCode, 200);
    assert.equal(ownerSession.jsonBody.role, 'owner');

    const addStaffRes = makeRes();
    await handleAdmin(
      makeReq({ method: 'POST', rawBody: JSON.stringify({ email: 'ops@pulsesmm.in', active: true }) }),
      addStaffRes.res,
      'staff',
      { store, verifyUser: ownerVerify }
    );
    assert.equal(addStaffRes.statusCode, 200);

    // Newly added staff can read inquiries, CANNOT modify staff list (403)
    const staffInqRes = makeRes();
    await handleAdmin(makeReq({ method: 'GET' }), staffInqRes.res, 'inquiries', { store, verifyUser: staffVerify });
    assert.equal(staffInqRes.statusCode, 200);
    assert.equal((staffInqRes.jsonBody.inquiries as unknown[]).length, 1);

    const staffMutateStaff = makeRes();
    await handleAdmin(
      makeReq({ method: 'POST', rawBody: JSON.stringify({ email: 'other@gmail.com', active: true }) }),
      staffMutateStaff.res,
      'staff',
      { store, verifyUser: staffVerify }
    );
    assert.equal(staffMutateStaff.statusCode, 403);

    // Admin cannot reactivate legacy_restricted service #1012 (400)
    const toggleLegacy = makeRes();
    await handleAdmin(
      makeReq({ method: 'POST', rawBody: JSON.stringify({ action: 'toggle_active', serviceId: 1012, isActive: true }) }),
      toggleLegacy.res,
      'catalog',
      { store, verifyUser: ownerVerify }
    );
    assert.equal(toggleLegacy.statusCode, 400);

    // Admin CAN update price/markup for active service #2726 and persist it
    const update2726 = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({
          serviceId: 2726,
          providerServiceId: 2726,
          platform: 'Instagram',
          category: 'Instagram Likes',
          name: '❤️ Instagram Likes Organic [Updated]',
          type: 'Default',
          serviceKind: 'ad_campaign',
          providerRatePer1kInr: 20,
          markupPercent: 50,
          ratePer1kInr: 30,
          min: 10,
          max: 500000,
          isActive: true,
        }),
      }),
      update2726.res,
      'catalog',
      { store, verifyUser: ownerVerify }
    );
    assert.equal(update2726.statusCode, 200);

    const refreshedCatalog = await store.listCatalogServices({ activeOnly: true });
    const svc2726 = refreshedCatalog.find((s) => s.id === 2726);
    assert.equal(svc2726?.ratePer1kInr, 30);

    // Admin quick_update edits plan #2068 price & LuvSMM service ID without clearing other fields
    const quick2068 = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({
          action: 'quick_update',
          serviceId: 2068,
          providerServiceId: 4488,
          providerRatePer1kInr: 10,
          ratePer1kInr: 18,
          markupPercent: 80,
        }),
      }),
      quick2068.res,
      'catalog',
      { store, verifyUser: ownerVerify }
    );
    assert.equal(quick2068.statusCode, 200);
    const svc2068 = (await store.getCatalogService(2068))!;
    assert.equal(svc2068.name, 'Instagram Organic Views');
    assert.equal(svc2068.providerServiceId, 4488);
    assert.equal(svc2068.providerRatePer1kInr, 10);
    assert.equal(svc2068.ratePer1kInr, 18);
    assert.equal(svc2068.markupPercent, 80);
    assert.equal(svc2068.isActive, true);
  } finally {
    if (prevOwner === undefined) delete process.env.ADMIN_OWNER_EMAIL;
    else process.env.ADMIN_OWNER_EMAIL = prevOwner;
  }
});

test('sync never reports fake 100% delivered when upstream returns Pending/In Progress with empty or zero remains', async () => {
  clearRateLimitsForTests();
  const { pool } = createMockPgPool();
  const store = new NeonPaymentStore(pool);

  await store.saveSession(fundedSession('user_likes_real', 500));
  await store.applyServerVerifiedCreditAtomic({
    sessionId: 'QR_user_likes_real',
    gatewayOrderId: 'FG_user_likes_real',
    transactionReference: 'UTR_LIKES_REAL_01',
    verifiedAmountPaise: 50000,
    currency: 'INR',
    source: 'webhook',
  });

  // 1) Client parser should emit remains: null (never 0) when upstream omits or sends empty/null remains
  const statusCheck = await fetchLuvSmmOrderStatus({
    apiKey: 'test_luvsmm_secret_123',
    providerOrderIds: ['881001', '881002', '881003'],
    fetchImpl: (async () =>
      new Response(
        JSON.stringify({
          '881001': { status: 'In progress', charge: '0.00', start_count: '12', remains: '' },
          '881002': { status: 'Pending', charge: '0.00', start_count: '0' },
          '881003': { status: 'Processing', charge: '0.00', start_count: '0', remains: null },
        }),
        { status: 200 }
      )) as typeof fetch,
  });
  assert.equal(statusCheck.ok, true);
  if (statusCheck.ok) {
    assert.equal(statusCheck.items['881001'].remains, null);
    assert.equal(statusCheck.items['881002'].remains, null);
    assert.equal(statusCheck.items['881003'].remains, null);
  }

  // 2) Place a 10-like order (#2726) and sync against upstream returning "Pending" with remains="" or "0"
  const placeRes = makeRes();
  await handleOrders(
    makeReq({
      method: 'POST',
      rawBody: JSON.stringify({
        action: 'create',
        serviceId: 2726,
        link: 'https://www.instagram.com/p/realcheck/',
        quantity: 10,
      }),
    }),
    placeRes.res,
    {
      store,
      verifyUser: async () => ({ uid: 'user_likes_real', email: 'likes@example.com' }),
      luvsmmConfig: { apiKey: 'k', apiUrl: 'https://luvsmm.com/api/v2' },
      fetchImpl: (async () => new Response(JSON.stringify({ order: 992201 }), { status: 200 })) as typeof fetch,
    }
  );
  assert.equal(placeRes.statusCode, 200);
  const placedOrder = placeRes.jsonBody.order as Record<string, unknown>;
  assert.equal(placedOrder.status, 'In Progress');
  assert.equal(placedOrder.remains, 10);
  assert.equal(placedOrder.completedQuantity, 0);

  // Provider reports In Progress with remains="0" (bogus placeholder zero before actual delivery)
  const syncRes = makeRes();
  await handleOrders(
    makeReq({
      method: 'POST',
      rawBody: JSON.stringify({ action: 'sync', orderId: Number(placedOrder.id) }),
    }),
    syncRes.res,
    {
      store,
      verifyUser: async () => ({ uid: 'user_likes_real', email: 'likes@example.com' }),
      luvsmmConfig: { apiKey: 'k', apiUrl: 'https://luvsmm.com/api/v2' },
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({ status: 'In progress', charge: '0', start_count: '50', remains: '0', currency: 'INR' }),
          { status: 200 }
        )) as typeof fetch,
    }
  );
  assert.equal(syncRes.statusCode, 200);
  const syncedOrders = syncRes.jsonBody.orders as Array<Record<string, unknown>>;
  const afterSync = syncedOrders.find((o) => Number(o.id) === Number(placedOrder.id))!;
  assert.equal(afterSync.status, 'In Progress');
  assert.equal(afterSync.remains, 10);
  assert.equal(afterSync.completedQuantity, 0);
});

