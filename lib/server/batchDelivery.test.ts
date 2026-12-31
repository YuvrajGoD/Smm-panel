import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import {
  createSeededRng,
  DELIVERY_CURVE_PROFILES,
  MAX_BATCHES_PER_ORDER,
  planOrderBatches,
} from '../../src/utils/batchPlanner.ts';
import { toCustomerSafeOrder, toPublicService } from '../../src/utils/panelLogic.ts';
import type { SmmOrder, SmmService } from '../../src/types/smm.ts';
import {
  handleOrders,
  processDueOrderBatches,
  syncBatchedOrdersProgress,
} from './commerceHandlers.ts';
import {
  EphemeralSerializedStore,
  type CatalogUpsertInput,
  type QrSessionRecord,
} from './paymentStore.ts';
import type { ApiRequest, ApiResponse } from './security.ts';

function makeReq(params: {
  method: string;
  body?: unknown;
  query?: Record<string, string>;
}): ApiRequest {
  const buf = params.body !== undefined ? Buffer.from(JSON.stringify(params.body), 'utf8') : undefined;
  const stream = new Readable({ read() {} });
  if (buf) stream.push(buf);
  stream.push(null);
  const req = stream as unknown as ApiRequest;
  req.method = params.method;
  req.headers = {
    host: 'localhost:3000',
    origin: 'http://localhost:3000',
    authorization: 'Bearer test-token',
    'content-type': 'application/json',
  };
  req.ip = '203.0.113.55';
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

function makeSession(amountInr: number): QrSessionRecord {
  const now = Date.now();
  return {
    sessionId: 'QRBATCH001',
    uid: 'user_batch_1',
    email: 'batch@example.com',
    mode: 'famgateway',
    externalOrderId: 'FG_BATCH_1',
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

function makeBatchedService(overrides: Partial<SmmService> = {}): SmmService {
  return {
    id: 9501,
    providerServiceId: 5001,
    providerName: 'upstream',
    providerCurrency: 'INR',
    platform: 'Instagram',
    category: 'Instagram Video Views',
    name: 'Organic Reel Views Campaign',
    type: 'Default',
    serviceKind: 'ad_campaign',
    ratePer1kInr: 100,
    providerRatePer1kInr: 50,
    markupPercent: 100,
    min: 100,
    max: 100000,
    startTime: '0 - 15 mins',
    speed: 'Organic',
    avgTime: '2 hours',
    refill: false,
    refillLabel: 'No Refill',
    cancel: false,
    dropRate: '0%',
    description: 'Smooth organic delivery campaign',
    isActive: true,
    autoBatchEnabled: true,
    batchSize: 250,
    batchIntervalMinutes: 15,
    batchJitterPercent: 15,
    ...overrides,
  };
}

function toCatalogInput(svc: SmmService): CatalogUpsertInput {
  return {
    serviceId: svc.id,
    providerServiceId: svc.providerServiceId ?? null,
    providerName: svc.providerName,
    providerCurrency: svc.providerCurrency,
    platform: svc.platform,
    category: svc.category,
    name: svc.name,
    type: svc.type,
    serviceKind: svc.serviceKind ?? 'ad_campaign',
    providerRatePer1kInr: svc.providerRatePer1kInr ?? svc.ratePer1kInr,
    ratePer1kInr: svc.ratePer1kInr,
    markupPercent: svc.markupPercent ?? 0,
    min: svc.min,
    max: svc.max,
    avgTime: svc.avgTime,
    startTime: svc.startTime,
    speed: svc.speed,
    refill: svc.refill,
    refillLabel: svc.refillLabel,
    cancel: svc.cancel,
    dropRate: svc.dropRate,
    description: svc.description,
    isActive: Boolean(svc.isActive),
    autoBatchEnabled: svc.autoBatchEnabled,
    batchSize: svc.batchSize ?? null,
    batchIntervalMinutes: svc.batchIntervalMinutes ?? null,
    batchJitterPercent: svc.batchJitterPercent ?? 0,
    batchMinQuantity: svc.batchMinQuantity ?? null,
  };
}

test('planOrderBatches splits cleanly, preserves exact sum, starts now, and spaces batches strictly', () => {
  const nowMs = 1_700_000_000_000;
  const rng = createSeededRng(42);
  const batches = planOrderBatches({
    totalQuantity: 1003,
    batchSize: 250,
    intervalMinutes: 15,
    jitterPercent: 20,
    minQuantity: 100,
    nowMs,
    rng,
  });

  assert.ok(batches.length >= 2);
  assert.equal(batches.reduce((sum, b) => sum + b.quantity, 0), 1003);
  assert.equal(batches[0].batchIndex, 1);
  assert.equal(batches[0].scheduledAtMs, nowMs);

  for (let i = 0; i < batches.length; i++) {
    assert.ok(batches[i].quantity >= 100, `batch ${i + 1} below minQuantity`);
    assert.equal(batches[i].totalBatches, batches.length);
    if (i > 0) {
      assert.ok(
        batches[i].scheduledAtMs >= batches[i - 1].scheduledAtMs + 60_000,
        'batches must be at least 1 minute apart'
      );
    }
  }
});

test('planOrderBatches falls back to 1 batch when small or below 2x minQuantity and caps at MAX_BATCHES_PER_ORDER', () => {
  const nowMs = 1_700_000_000_000;

  assert.equal(
    planOrderBatches({ totalQuantity: 200, batchSize: 250, intervalMinutes: 15, minQuantity: 100, nowMs }).length,
    1
  );
  assert.equal(
    planOrderBatches({ totalQuantity: 199, batchSize: 50, intervalMinutes: 15, minQuantity: 100, nowMs }).length,
    1
  );
  assert.equal(
    planOrderBatches({ totalQuantity: 1000, batchSize: 0, intervalMinutes: 15, minQuantity: 100, nowMs }).length,
    1
  );

  const capped = planOrderBatches({
    totalQuantity: 100_000,
    batchSize: 100,
    intervalMinutes: 5,
    jitterPercent: 10,
    minQuantity: 100,
    nowMs,
    rng: createSeededRng(7),
  });
  assert.equal(capped.length, MAX_BATCHES_PER_ORDER);
  assert.equal(capped.reduce((sum, b) => sum + b.quantity, 0), 100_000);
});

test('schema.sql defines order_batches table, sequence, indexes, and catalog batch columns', () => {
  const sql = fs.readFileSync(path.resolve(process.cwd(), 'db/neon/schema.sql'), 'utf8');
  assert.match(sql, /auto_batch_enabled/);
  assert.match(sql, /batch_size/);
  assert.match(sql, /batch_interval_minutes/);
  assert.match(sql, /batch_jitter_percent/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS order_batches/);
  assert.match(sql, /idx_order_batches_due/);
  assert.match(sql, /idx_order_batches_order_id/);
});

test('customer serializers strip all batch configuration and batch summary metadata', () => {
  const svc = makeBatchedService();
  const pubSvc = toPublicService(svc) as Record<string, unknown>;
  assert.equal('autoBatchEnabled' in pubSvc, false);
  assert.equal('batchSize' in pubSvc, false);
  assert.equal('batchIntervalMinutes' in pubSvc, false);
  assert.equal('batchJitterPercent' in pubSvc, false);

  const order: SmmOrder = {
    id: 1,
    uid: 'u1',
    serviceId: 9501,
    serviceName: 'Organic Reel Views Campaign',
    platform: 'Instagram',
    link: 'https://instagram.com/reel/abc',
    quantity: 1000,
    chargeInr: 100,
    status: 'In Progress',
    createdAt: new Date().toISOString(),
    startCount: 0,
    remains: 750,
    refillAllowed: false,
    cancelAllowed: false,
    batchSummary: { totalBatches: 4, scheduled: 3, dispatched: 1, completed: 0, failed: 0, cancelled: 0 },
  };
  const safeOrder = toCustomerSafeOrder(order) as unknown as Record<string, unknown>;
  assert.equal('batchSummary' in safeOrder, false);
});

test('end-to-end batch lifecycle: immediate batch #1, scheduled remaining, forceNow batch #2, rollup sync, and cancel remaining', async () => {
  const store = new EphemeralSerializedStore();
  const session = makeSession(2000);
  await store.saveSession(session);
  await store.applyServerVerifiedCreditAtomic({
    sessionId: session.sessionId,
    gatewayOrderId: session.externalOrderId!,
    transactionReference: 'UTR_BATCH_01',
    verifiedAmountPaise: session.amountPaise,
    currency: 'INR',
    source: 'webhook',
  });

  await store.upsertCatalogService(toCatalogInput(makeBatchedService({ batchJitterPercent: 0 })));

  let nextProviderOrderId = 7000;
  const dispatchedCalls: Array<{ service: string; quantity: string }> = [];
  const providerStatuses = new Map<string, { status: string; remains: string; charge: string }>();

  const fakeFetch: typeof fetch = async (_url, init) => {
    const bodyText = String(init?.body ?? '');
    const params = new URLSearchParams(bodyText);
    const action = params.get('action');

    if (action === 'add') {
      const id = String(++nextProviderOrderId);
      dispatchedCalls.push({
        service: params.get('service') ?? '',
        quantity: params.get('quantity') ?? '',
      });
      providerStatuses.set(id, { status: 'In progress', remains: params.get('quantity') ?? '0', charge: '12.50' });
      return new Response(JSON.stringify({ order: id }), { status: 200 });
    }

    if (action === 'status') {
      const ids = (params.get('orders') ?? '').split(',').filter(Boolean);
      const out: Record<string, unknown> = {};
      for (const id of ids) {
        out[id] = providerStatuses.get(id) ?? { status: 'Pending', remains: '0', charge: '0' };
      }
      return new Response(JSON.stringify(out), { status: 200 });
    }

    return new Response(JSON.stringify({ error: 'unexpected action' }), { status: 400 });
  };

  const luvsmmCfg = { apiKey: 'fake-key', apiUrl: 'https://provider.example/api/v2' };

  const resHolder = makeRes();
  await handleOrders(
    makeReq({
      method: 'POST',
      body: {
        action: 'create',
        serviceId: 9501,
        link: 'https://instagram.com/reel/organic1',
        quantity: 1000,
      },
    }),
    resHolder.res,
    {
      store,
      verifyUser: async () => ({ uid: 'user_batch_1', email: 'batch@example.com' }),
      fetchImpl: fakeFetch,
      luvsmmConfig: luvsmmCfg,
    }
  );

  assert.equal(resHolder.statusCode, 200);
  const createdOrder = resHolder.jsonBody.order as Record<string, unknown>;
  assert.ok(createdOrder);
  assert.equal('batchSummary' in createdOrder, false);
  assert.equal(JSON.stringify(resHolder.jsonBody).toLowerCase().includes('luvsmm'), false);

  const orderId = Number(createdOrder.id);
  // Only Batch #1 should have been dispatched immediately
  assert.equal(dispatchedCalls.length, 1);
  assert.equal(dispatchedCalls[0].quantity, '250');

  const batchesAfterCreate = await store.listOrderBatches(orderId);
  assert.equal(batchesAfterCreate.length, 4);
  assert.equal(batchesAfterCreate[0].status, 'dispatched');
  assert.equal(batchesAfterCreate[0].providerOrderId, '7001');
  assert.equal(batchesAfterCreate[1].status, 'scheduled');
  assert.equal(batchesAfterCreate[2].status, 'scheduled');
  assert.equal(batchesAfterCreate[3].status, 'scheduled');

  // Future batches must NOT be dispatched yet
  const skipRun = await processDueOrderBatches({
    store,
    luvsmmCfg,
    fetchImpl: fakeFetch,
    limit: 10,
  });
  assert.equal(skipRun.dispatchedCount, 0);
  assert.equal(dispatchedCalls.length, 1);

  // Force-dispatch Batch #2 (admin "Send Now")
  const sendNowRun = await processDueOrderBatches({
    store,
    luvsmmCfg,
    fetchImpl: fakeFetch,
    batchId: batchesAfterCreate[1].batchId,
    forceNow: true,
  });
  assert.equal(sendNowRun.dispatchedCount, 1);
  assert.equal(dispatchedCalls.length, 2);
  assert.equal(dispatchedCalls[1].quantity, '250');

  // Provider reports Batch #1 Completed, Batch #2 In progress (100 remains)
  providerStatuses.set('7001', { status: 'Completed', remains: '0', charge: '12.50' });
  providerStatuses.set('7002', { status: 'In progress', remains: '100', charge: '12.50' });

  const syncRun = await syncBatchedOrdersProgress({
    store,
    luvsmmCfg,
    fetchImpl: fakeFetch,
    orderId,
    source: 'provider_sync',
  });
  assert.equal(syncRun.syncedBatches, 2);

  const adminOrdersAfterSync = await store.listAllOrdersForAdmin(50);
  const parentAfterSync = adminOrdersAfterSync.find((o) => o.id === orderId)!;
  assert.equal(parentAfterSync.status, 'In Progress');
  // Remaining = 100 (from Batch #2) + 250 (Batch #3 scheduled) + 250 (Batch #4 scheduled) = 600
  assert.equal(parentAfterSync.remains, 600);
  assert.equal(parentAfterSync.batchSummary?.completed, 1);
  assert.equal(parentAfterSync.batchSummary?.dispatched, 1);
  assert.equal(parentAfterSync.batchSummary?.scheduled, 2);

  // Cancel remaining scheduled batches (#3 and #4)
  const cancelled = await store.cancelScheduledBatchesForOrder(orderId, 'admin@example.com');
  assert.equal(cancelled.cancelledCount, 2);

  const finalBatches = await store.listOrderBatches(orderId);
  assert.equal(finalBatches[2].status, 'cancelled');
  assert.equal(finalBatches[3].status, 'cancelled');
});

test('permanent failure on Batch #1 cancels remaining scheduled batches and marks parent Failed', async () => {
  const store = new EphemeralSerializedStore();
  const session = makeSession(2000);
  await store.saveSession(session);
  await store.applyServerVerifiedCreditAtomic({
    sessionId: session.sessionId,
    gatewayOrderId: session.externalOrderId!,
    transactionReference: 'UTR_BATCH_02',
    verifiedAmountPaise: session.amountPaise,
    currency: 'INR',
    source: 'webhook',
  });
  await store.upsertCatalogService(toCatalogInput(makeBatchedService({ batchJitterPercent: 0 })));

  const failFetch: typeof fetch = async () =>
    new Response(JSON.stringify({ error: 'Invalid link format' }), { status: 200 });

  const resHolder = makeRes();
  await handleOrders(
    makeReq({
      method: 'POST',
      body: {
        action: 'create',
        serviceId: 9501,
        link: 'https://instagram.com/reel/badlink',
        quantity: 1000,
      },
    }),
    resHolder.res,
    {
      store,
      verifyUser: async () => ({ uid: 'user_batch_1', email: 'batch@example.com' }),
      fetchImpl: failFetch,
      luvsmmConfig: { apiKey: 'fake-key', apiUrl: 'https://provider.example/api/v2' },
    }
  );

  assert.equal(resHolder.statusCode, 200);
  const orderId = Number((resHolder.jsonBody.order as Record<string, unknown>).id);
  const batches = await store.listOrderBatches(orderId);
  assert.equal(batches.length, 4);
  assert.equal(batches[0].status, 'failed');
  assert.equal(batches[1].status, 'cancelled');
  assert.equal(batches[2].status, 'cancelled');
  assert.equal(batches[3].status, 'cancelled');

  const adminOrders = await store.listAllOrdersForAdmin(50);
  const parent = adminOrders.find((o) => o.id === orderId)!;
  assert.equal(parent.status, 'Failed');
});

test('all 6 delivery curve profiles preserve exact total, minQuantity, and expected shapes', () => {
  assert.equal(DELIVERY_CURVE_PROFILES.length, 6);
  const nowMs = 1_700_000_000_000;

  for (const profile of DELIVERY_CURVE_PROFILES) {
    const plan = planOrderBatches({
      totalQuantity: 1000,
      curve: profile.key,
      minQuantity: 100,
      nowMs,
      rng: createSeededRng(42),
    });
    assert.equal(plan.reduce((s, b) => s + b.quantity, 0), 1000, `sum mismatch for ${profile.key}`);
    assert.equal(plan[0].scheduledAtMs, nowMs, `first wave must be immediate for ${profile.key}`);
    for (let i = 0; i < plan.length; i++) {
      assert.ok(plan[i].quantity >= 100, `${profile.key} wave ${i + 1} fell below minQuantity`);
      if (i > 0) {
        assert.ok(plan[i].scheduledAtMs >= plan[i - 1].scheduledAtMs + 60_000);
      }
    }
    if (profile.key === 'direct') {
      assert.equal(plan.length, 1);
    } else {
      assert.ok(plan.length >= 5, `${profile.key} should produce >= 5 waves for 1k @ 100 min`);
    }
  }

  const viral = planOrderBatches({ totalQuantity: 1000, curve: 'viral_burst', minQuantity: 100, nowMs, rng: createSeededRng(9) });
  assert.ok(viral[0].quantity > viral[viral.length - 1].quantity, 'viral_burst should front-load');

  const slow = planOrderBatches({ totalQuantity: 1000, curve: 'slow_burn', minQuantity: 100, nowMs, rng: createSeededRng(9) });
  assert.ok(slow[slow.length - 1].quantity > slow[0].quantity, 'slow_burn should back-load');

  const wave = planOrderBatches({ totalQuantity: 1000, curve: 'wave_pulse', minQuantity: 100, nowMs, rng: createSeededRng(9) });
  assert.ok(wave[1].quantity > wave[2].quantity && wave[3].quantity > wave[2].quantity, 'wave_pulse should have 2 peaks');
});

test('1k storefront minimum splits cleanly using batchMinQuantity and direct curve overrides autoBatchEnabled', async () => {
  const store = new EphemeralSerializedStore();
  const session = makeSession(2000);
  await store.saveSession(session);
  await store.applyServerVerifiedCreditAtomic({
    sessionId: session.sessionId,
    gatewayOrderId: session.externalOrderId!,
    transactionReference: 'UTR_CURVE_01',
    verifiedAmountPaise: session.amountPaise,
    currency: 'INR',
    source: 'webhook',
  });

  // Service enforces 1,000 minimum on storefront, while provider accepts 100 per wave
  await store.upsertCatalogService(
    toCatalogInput(
      makeBatchedService({
        id: 9502,
        min: 1000,
        batchMinQuantity: 100,
        autoBatchEnabled: true,
        batchSize: 200,
        batchIntervalMinutes: 15,
      })
    )
  );

  let nextProvId = 8000;
  const sentQuantities: string[] = [];
  const fakeFetch: typeof fetch = async (_url, init) => {
    const params = new URLSearchParams(String(init?.body ?? ''));
    if (params.get('action') === 'add') {
      sentQuantities.push(params.get('quantity') ?? '');
      return new Response(JSON.stringify({ order: String(++nextProvId) }), { status: 200 });
    }
    return new Response(JSON.stringify({}), { status: 200 });
  };
  const luvsmmCfg = { apiKey: 'fake-key', apiUrl: 'https://provider.example/api/v2' };

  // 1) Customer picks slow_burn on a 1,000-view order -> splits into 5 waves using batchMinQuantity=100
  const slowRes = makeRes();
  await handleOrders(
    makeReq({
      method: 'POST',
      body: {
        action: 'create',
        serviceId: 9502,
        link: 'https://instagram.com/reel/slow1',
        quantity: 1000,
        deliveryCurve: 'slow_burn',
      },
    }),
    slowRes.res,
    {
      store,
      verifyUser: async () => ({ uid: 'user_batch_1', email: 'batch@example.com' }),
      fetchImpl: fakeFetch,
      luvsmmConfig: luvsmmCfg,
    }
  );
  assert.equal(slowRes.statusCode, 200);
  assert.equal((slowRes.jsonBody.order as Record<string, unknown>).deliveryCurve, 'slow_burn');
  const slowOrderId = Number((slowRes.jsonBody.order as Record<string, unknown>).id);
  const slowBatches = await store.listOrderBatches(slowOrderId);
  assert.equal(slowBatches.length, 5);
  assert.equal(slowBatches.reduce((s, b) => s + b.quantity, 0), 1000);
  assert.ok(slowBatches[0].quantity < slowBatches[4].quantity);
  assert.equal(sentQuantities.length, 1);

  // 2) Customer picks direct on the same service -> sends all 1,000 in 1 call immediately
  const directRes = makeRes();
  await handleOrders(
    makeReq({
      method: 'POST',
      body: {
        action: 'create',
        serviceId: 9502,
        link: 'https://instagram.com/reel/direct1',
        quantity: 1000,
        deliveryCurve: 'direct',
      },
    }),
    directRes.res,
    {
      store,
      verifyUser: async () => ({ uid: 'user_batch_1', email: 'batch@example.com' }),
      fetchImpl: fakeFetch,
      luvsmmConfig: luvsmmCfg,
    }
  );
  assert.equal(directRes.statusCode, 200);
  assert.equal((directRes.jsonBody.order as Record<string, unknown>).deliveryCurve, 'direct');
  assert.equal(sentQuantities.length, 2);
  assert.equal(sentQuantities[1], '1000');
  const directOrderId = Number((directRes.jsonBody.order as Record<string, unknown>).id);
  assert.equal((await store.listOrderBatches(directOrderId)).length, 0);
});

test('live catalog #2068 Instagram Organic Views enforces 100 min and sends 100-view waves every ~10 mins even without explicit deliveryCurve', async () => {
  const store = new EphemeralSerializedStore();
  const session = makeSession(500);
  await store.saveSession(session);
  await store.applyServerVerifiedCreditAtomic({
    sessionId: session.sessionId,
    gatewayOrderId: session.externalOrderId!,
    transactionReference: 'UTR_2068_100MIN',
    verifiedAmountPaise: session.amountPaise,
    currency: 'INR',
    source: 'webhook',
  });

  const svc2068 = await store.getCatalogService(2068);
  assert.ok(svc2068);
  assert.equal(svc2068.min, 100);
  assert.equal(svc2068.batchMinQuantity, 100);
  assert.equal(svc2068.autoBatchEnabled, true);
  assert.equal(svc2068.batchSize, 100);
  assert.equal(svc2068.batchIntervalMinutes, 10);

  let nextProvId = 9000;
  const sentQuantities: number[] = [];
  const fakeFetch: typeof fetch = async (_url, init) => {
    const params = new URLSearchParams(String(init?.body ?? ''));
    if (params.get('action') === 'add') {
      sentQuantities.push(Number(params.get('quantity') ?? '0'));
      return new Response(JSON.stringify({ order: String(++nextProvId) }), { status: 200 });
    }
    return new Response(JSON.stringify({}), { status: 200 });
  };
  const luvsmmCfg = { apiKey: 'fake-key', apiUrl: 'https://provider.example/api/v2' };

  const tooSmallRes = makeRes();
  await handleOrders(
    makeReq({
      method: 'POST',
      body: {
        action: 'create',
        serviceId: 2068,
        link: 'https://instagram.com/reel/min-check',
        quantity: 99,
      },
    }),
    tooSmallRes.res,
    {
      store,
      verifyUser: async () => ({ uid: 'user_batch_1', email: 'batch@example.com' }),
      fetchImpl: fakeFetch,
      luvsmmConfig: luvsmmCfg,
    }
  );
  assert.equal(tooSmallRes.statusCode, 400);
  assert.match(String(tooSmallRes.jsonBody.error ?? ''), /100/);

  const min100Res = makeRes();
  await handleOrders(
    makeReq({
      method: 'POST',
      body: {
        action: 'create',
        serviceId: 2068,
        link: 'https://instagram.com/reel/min-100-ok',
        quantity: 100,
      },
    }),
    min100Res.res,
    {
      store,
      verifyUser: async () => ({ uid: 'user_batch_1', email: 'batch@example.com' }),
      fetchImpl: fakeFetch,
      luvsmmConfig: luvsmmCfg,
    }
  );
  assert.equal(min100Res.statusCode, 200);
  assert.equal(sentQuantities[sentQuantities.length - 1], 100);

  // 1) Explicit natural curve on 1,000 views -> 9 organic waves (~100–130, NOT flat 100s), spaced ~10m apart, only wave #1 sent now
  const beforeCount = sentQuantities.length;
  const okRes = makeRes();
  await handleOrders(
    makeReq({
      method: 'POST',
      body: {
        action: 'create',
        serviceId: 2068,
        link: 'https://instagram.com/reel/min-1k-ok',
        quantity: 1000,
        deliveryCurve: 'natural',
      },
    }),
    okRes.res,
    {
      store,
      verifyUser: async () => ({ uid: 'user_batch_1', email: 'batch@example.com' }),
      fetchImpl: fakeFetch,
      luvsmmConfig: luvsmmCfg,
    }
  );
  assert.equal(okRes.statusCode, 200);
  assert.equal(sentQuantities.length, beforeCount + 1);
  assert.ok(sentQuantities[beforeCount] >= 100 && sentQuantities[beforeCount] <= 145);
  const orderId = Number((okRes.jsonBody.order as Record<string, unknown>).id);
  const batches = await store.listOrderBatches(orderId);
  assert.equal(batches.length, 9);
  assert.equal(batches.reduce((sum, b) => sum + b.quantity, 0), 1000);
  assert.ok(batches.every((b) => b.quantity >= 100 && b.quantity <= 145));
  assert.ok(new Set(batches.map((b) => b.quantity)).size >= 2, 'waves should vary organically instead of flat 100s');
  assert.equal(batches[0].status, 'dispatched');
  assert.ok(batches.slice(1).every((b) => b.status === 'scheduled'));
  for (let i = 1; i < batches.length; i++) {
    const gapMin = (new Date(batches[i].scheduledAt).getTime() - new Date(batches[i - 1].scheduledAt).getTime()) / 60_000;
    assert.ok(gapMin >= 8 && gapMin <= 12.5, `expected ~10m gap, got ${gapMin}`);
  }

  // 1b) Customer details endpoint returns safe graphPoints with zero internal/provider leakage
  const detailsRes = makeRes();
  await handleOrders(
    makeReq({
      method: 'POST',
      body: { action: 'details', orderId },
    }),
    detailsRes.res,
    {
      store,
      verifyUser: async () => ({ uid: 'user_batch_1', email: 'batch@example.com' }),
      fetchImpl: fakeFetch,
      luvsmmConfig: luvsmmCfg,
    }
  );
  assert.equal(detailsRes.statusCode, 200);
  const graphPoints = detailsRes.jsonBody.graphPoints as Array<Record<string, unknown>>;
  assert.equal(graphPoints.length, 9);
  assert.equal(graphPoints[graphPoints.length - 1].cumulativeTarget, 1000);
  assert.equal('providerOrderId' in graphPoints[0], false);
  assert.equal('providerCostPaise' in graphPoints[0], false);
  assert.equal('batchId' in graphPoints[0], false);
  assert.equal('lastError' in graphPoints[0], false);

  // 2) Omitted deliveryCurve STILL auto-batches organically into 9 waves around ~100–130
  const noCurveBefore = sentQuantities.length;
  const noCurveRes = makeRes();
  await handleOrders(
    makeReq({
      method: 'POST',
      body: {
        action: 'create',
        serviceId: 2068,
        link: 'https://instagram.com/reel/no-curve-auto',
        quantity: 1000,
      },
    }),
    noCurveRes.res,
    {
      store,
      verifyUser: async () => ({ uid: 'user_batch_1', email: 'batch@example.com' }),
      fetchImpl: fakeFetch,
      luvsmmConfig: luvsmmCfg,
    }
  );
  assert.equal(noCurveRes.statusCode, 200);
  assert.equal((noCurveRes.jsonBody.order as Record<string, unknown>).deliveryCurve, 'natural');
  assert.equal(sentQuantities.length, noCurveBefore + 1);
  assert.ok(sentQuantities[noCurveBefore] >= 100 && sentQuantities[noCurveBefore] <= 145);
  const noCurveOrderId = Number((noCurveRes.jsonBody.order as Record<string, unknown>).id);
  const noCurveBatches = await store.listOrderBatches(noCurveOrderId);
  assert.equal(noCurveBatches.length, 9);
  assert.equal(noCurveBatches.reduce((sum, b) => sum + b.quantity, 0), 1000);
  assert.ok(noCurveBatches.every((b) => b.quantity >= 100));

  // 3) 2,000 views scales cleanly to 18 organic waves around ~100–135
  const twoKRes = makeRes();
  await handleOrders(
    makeReq({
      method: 'POST',
      body: {
        action: 'create',
        serviceId: 2068,
        link: 'https://instagram.com/reel/two-k-waves',
        quantity: 2000,
        deliveryCurve: 'natural',
      },
    }),
    twoKRes.res,
    {
      store,
      verifyUser: async () => ({ uid: 'user_batch_1', email: 'batch@example.com' }),
      fetchImpl: fakeFetch,
      luvsmmConfig: luvsmmCfg,
    }
  );
  assert.equal(twoKRes.statusCode, 200);
  const twoKOrderId = Number((twoKRes.jsonBody.order as Record<string, unknown>).id);
  const twoKBatches = await store.listOrderBatches(twoKOrderId);
  assert.equal(twoKBatches.length, 18);
  assert.equal(twoKBatches.reduce((sum, b) => sum + b.quantity, 0), 2000);
  assert.ok(twoKBatches.every((b) => b.quantity >= 100 && b.quantity <= 145));

  // 4) Explicit direct override still sends all 1,000 immediately
  const directBefore = sentQuantities.length;
  const directRes = makeRes();
  await handleOrders(
    makeReq({
      method: 'POST',
      body: {
        action: 'create',
        serviceId: 2068,
        link: 'https://instagram.com/reel/explicit-direct',
        quantity: 1000,
        deliveryCurve: 'direct',
      },
    }),
    directRes.res,
    {
      store,
      verifyUser: async () => ({ uid: 'user_batch_1', email: 'batch@example.com' }),
      fetchImpl: fakeFetch,
      luvsmmConfig: luvsmmCfg,
    }
  );
  assert.equal(directRes.statusCode, 200);
  assert.equal(sentQuantities.length, directBefore + 1);
  assert.equal(sentQuantities[directBefore], 1000);
  const directOrderId = Number((directRes.jsonBody.order as Record<string, unknown>).id);
  assert.equal((await store.listOrderBatches(directOrderId)).length, 0);
});
