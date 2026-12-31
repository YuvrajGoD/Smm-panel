import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateCompareAtOriginalPrice,
  calculateMinimumOrderCost,
  calculateOrderCharge,
  calculateOrderProgress,
  calculateResellerEconomics,
  classifyTicketBucket,
  convertCurrency,
  countTicketsByBucket,
  filterAndSortServices,
  filterTicketsByBucket,
  formatCurrency,
  formatCurrencyParts,
  generateApiKey,
  getLowestStarterPriceInr,
  getServicePricingSummary,
  LAUNCH_DISCOUNT_PERCENT,
  maskApiKey,
  normalizePath,
  parseMassOrderLines,
  toCustomerSafeOrder,
  toPublicService,
  validateNewOrder,
  validateSignupForm,
} from './panelLogic';
import {
  MIN_DEPOSIT_INR,
  QUICK_DEPOSIT_AMOUNTS_INR,
  buildUpiDeepLink,
  calculateDepositBonusInr,
  checkSlidingWindowLimit,
  evaluateFamGatewayStatusPayload,
  formatCountdown,
  inrToPaise,
  inrToPaiseExact,
  isValidUtr,
  parseFamGatewayOrderResponse,
  safeHttpsUrl,
  safeQrImageUrl,
  safeUpiUri,
  validateDepositAmountInr,
} from './paymentLogic';
import type { SmmService } from '../types/smm';

const MOCK_SERVICES: SmmService[] = [
  {
    id: 101,
    platform: 'Instagram',
    category: 'Instagram Indian Followers',
    name: 'Instagram Indian Real Followers - Non Drop',
    type: 'Default',
    ratePer1kInr: 42.1,
    min: 100,
    max: 50000,
    avgTime: '18 mins',
    startTime: '0-10 mins',
    speed: '5K/day',
    refill: true,
    refillLabel: '365 Days',
    cancel: true,
    dropRate: '0-2%',
    description: 'High retention Indian followers.',
  },
  {
    id: 202,
    platform: 'YouTube',
    category: 'YouTube Watch Time & Views',
    name: 'YouTube Views (High Retention) - Non Drop',
    type: 'Default',
    ratePer1kInr: 54.93,
    min: 500,
    max: 500000,
    avgTime: '42 mins',
    startTime: '0-1 hour',
    speed: '20K/day',
    refill: true,
    refillLabel: 'Lifetime',
    cancel: false,
    dropRate: '0%',
    description: 'Monetizable retention views.',
  },
  {
    id: 303,
    platform: 'Telegram',
    category: 'Telegram Members',
    name: 'Telegram Channel Members - Fast Start',
    type: 'Default',
    ratePer1kInr: 18.5,
    min: 100,
    max: 100000,
    avgTime: '5 mins',
    startTime: '0-2 mins',
    speed: '50K/day',
    refill: false,
    refillLabel: 'No Refill',
    cancel: true,
    dropRate: '3-5%',
    description: 'Fast broadcast channel members.',
  },
];

test('calculateOrderCharge handles single and drip-feed runs accurately', () => {
  assert.equal(calculateOrderCharge(42.1, 1000), 42.1);
  assert.equal(calculateOrderCharge(54.93, 5000), 274.65);
  assert.equal(calculateOrderCharge(20, 500, 4), 40);
  assert.equal(calculateOrderCharge(50, 0), 0);
});

test('calculateMinimumOrderCost matches exact formula across all 5 active Instagram services', async () => {
  const { getActiveCatalogServices } = await import('../data/services');
  const active = getActiveCatalogServices();
  assert.deepEqual(
    active.map((s) => s.id).sort((a, b) => a - b),
    [385, 2067, 2068, 2541, 2726, 4036]
  );

  const expected: Record<number, { rate: number; min: number; minCost: number }> = {
    385: { rate: 750, min: 10, minCost: 7.5 },
    2067: { rate: 130, min: 50, minCost: 6.5 },
    2068: { rate: 8, min: 100, minCost: 0.8 },
    2541: { rate: 480, min: 20, minCost: 9.6 },
    2726: { rate: 72, min: 10, minCost: 0.72 },
    4036: { rate: 100, min: 5, minCost: 0.5 },
  };

  for (const svc of active) {
    const exp = expected[svc.id];
    assert.ok(exp, `Unexpected active service #${svc.id}`);
    assert.equal(svc.ratePer1kInr, exp.rate);
    assert.equal(svc.min, exp.min);
    assert.equal(calculateMinimumOrderCost(svc.ratePer1kInr, svc.min), exp.minCost);
  }
  const viewsSvc = active.find((s) => s.id === 2068)!;
  assert.equal(toPublicService(viewsSvc).curveMinQty, 100);
  assert.equal(validateNewOrder(viewsSvc, 'https://instagram.com/reel/abc', 99, 500).valid, false);
  assert.equal(validateNewOrder(viewsSvc, 'https://instagram.com/reel/abc', 100, 500).valid, true);
  assert.equal(calculateMinimumOrderCost(400, 100), 40);
  assert.equal(calculateMinimumOrderCost(0, 100), 0);
  assert.equal(calculateMinimumOrderCost(400, 0), 0);
});

test('convertCurrency and formatCurrency support INR, USD, EUR, PKR', () => {
  assert.equal(convertCurrency(100, 'INR'), 100);
  assert.ok(convertCurrency(100, 'USD') > 1 && convertCurrency(100, 'USD') < 2);
  assert.equal(formatCurrency(1000, 'INR'), '₹1,000.00');
  assert.ok(formatCurrency(100, 'USD').startsWith('$'));
  assert.ok(formatCurrency(100, 'PKR').startsWith('₨'));
});

test('filterAndSortServices filters by platform, search, refill, cancel, and sorts', () => {
  const igOnly = filterAndSortServices(MOCK_SERVICES, { platform: 'Instagram' });
  assert.equal(igOnly.length, 1);
  assert.equal(igOnly[0].id, 101);

  const bySearch = filterAndSortServices(MOCK_SERVICES, { search: '202' });
  assert.equal(bySearch.length, 1);
  assert.equal(bySearch[0].platform, 'YouTube');

  const refillAndCancel = filterAndSortServices(MOCK_SERVICES, { refillOnly: true, cancelOnly: true });
  assert.equal(refillAndCancel.length, 1);
  assert.equal(refillAndCancel[0].id, 101);

  const cheapestFirst = filterAndSortServices(MOCK_SERVICES, { sort: 'price_asc' });
  assert.deepEqual(cheapestFirst.map((s) => s.id), [303, 101, 202]);
});

test('validateNewOrder enforces link, min/max quantity, drip-feed runs, and balance', () => {
  const svc = MOCK_SERVICES[0];
  assert.equal(validateNewOrder(svc, '', 500, 1000).valid, false);
  assert.equal(validateNewOrder(svc, 'not-a-url', 500, 1000).valid, false);
  assert.equal(validateNewOrder(svc, 'https://instagram.com/luvsmm', 50, 1000).valid, false);
  assert.equal(validateNewOrder(svc, 'https://instagram.com/luvsmm', 100000, 1000).valid, false);
  assert.equal(validateNewOrder(svc, 'https://instagram.com/luvsmm', 5000, 10).valid, false);
  assert.equal(validateNewOrder(svc, 'https://instagram.com/luvsmm', 500, 1000, true, 1).valid, false);

  const ok = validateNewOrder(svc, 'https://instagram.com/luvsmm', 1000, 500);
  assert.equal(ok.valid, true);
  assert.equal(ok.chargeInr, 42.1);

  const atHandle = validateNewOrder(svc, '@luvsmmpanel', 1000, 500);
  assert.equal(atHandle.valid, true);

  const lowMinService = { ...svc, min: 3, max: 500 };
  assert.equal(validateNewOrder(lowMinService, 'https://instagram.com/luvsmm', 4, 500).valid, false);
  assert.equal(validateNewOrder(lowMinService, 'https://instagram.com/luvsmm', 5, 500).valid, true);
  const minTenService = { ...svc, min: 10, max: 500 };
  assert.equal(validateNewOrder(minTenService, 'https://instagram.com/luvsmm', 9, 500).valid, false);
  assert.equal(validateNewOrder(minTenService, 'https://instagram.com/luvsmm', 10, 500).valid, true);
  assert.equal(validateNewOrder(svc, 'https://instagram.com/luvsmm', 0, 500).valid, false);
  assert.equal(validateNewOrder(svc, 'https://instagram.com/luvsmm', 10.5, 500).valid, false);
});

test('parseMassOrderLines parses valid lines and flags malformed lines', () => {
  const raw = [
    '101 | https://instagram.com/alpha | 1000',
    '999 | https://instagram.com/beta | 500',
    'badline',
    '303 | https://t.me/mychannel | 2000',
  ].join('\n');

  const res = parseMassOrderLines(raw, MOCK_SERVICES);
  assert.equal(res.lines.length, 4);
  assert.equal(res.validCount, 2);
  assert.equal(res.errorCount, 2);
  assert.equal(res.totalChargeInr, 79.1);
});

test('validateSignupForm validates username, email, phone, and matching password', () => {
  const bad = validateSignupForm({
    username: 'a',
    email: 'invalid',
    whatsapp: '123',
    firstName: 'Dev',
    lastName: 'User',
    password: '123',
    confirmPassword: '456',
  });
  assert.ok(bad.username);
  assert.ok(bad.email);
  assert.ok(bad.whatsapp);
  assert.ok(bad.password);
  assert.ok(bad.confirmPassword);

  const ok = validateSignupForm({
    username: 'rahul_agency',
    email: 'rahul@agency.in',
    whatsapp: '+919876543210',
    firstName: 'Rahul',
    lastName: 'Verma',
    password: 'strongpassword',
    confirmPassword: 'strongpassword',
  });
  assert.deepEqual(ok, {});
});

test('normalizePath strips trailing slashes, query strings, and hashes', () => {
  assert.equal(normalizePath('/services/'), '/services');
  assert.equal(normalizePath('/api?tab=php#sdk'), '/api');
  assert.equal(normalizePath('/'), '/');
  assert.equal(normalizePath(''), '/');
});

test('paymentLogic validates deposit bounds, bonus tiers, and paise conversion', () => {
  assert.equal(MIN_DEPOSIT_INR, 100);
  assert.equal(QUICK_DEPOSIT_AMOUNTS_INR[0], 100);
  assert.equal(validateDepositAmountInr(0.5).valid, false);
  assert.equal(validateDepositAmountInr(1).valid, false);
  assert.equal(validateDepositAmountInr(99.99).valid, false);
  assert.equal(validateDepositAmountInr(100).valid, true);
  assert.equal(validateDepositAmountInr(600000).valid, false);
  assert.equal(validateDepositAmountInr(Number.NaN).valid, false);
  assert.equal(validateDepositAmountInr(1000).valid, true);

  assert.deepEqual(calculateDepositBonusInr(500), {
    amountInr: 500,
    bonusRate: 0,
    bonusInr: 0,
    totalCreditInr: 500,
  });
  assert.deepEqual(calculateDepositBonusInr(2000), {
    amountInr: 2000,
    bonusRate: 3,
    bonusInr: 60,
    totalCreditInr: 2060,
  });
  assert.deepEqual(calculateDepositBonusInr(10000), {
    amountInr: 10000,
    bonusRate: 5,
    bonusInr: 500,
    totalCreditInr: 10500,
  });

  assert.equal(inrToPaise(499.5), 49950);
  assert.equal(inrToPaise(1000), 100000);
});

test('QR payment helpers format countdown, build UPI link, and validate UTR', () => {
  assert.equal(formatCountdown(300), '05:00');
  assert.equal(formatCountdown(65), '01:05');
  assert.equal(formatCountdown(-10), '00:00');

  const link = buildUpiDeepLink({
    upiId: 'merchant@upi',
    payeeName: 'PulseSMM',
    amountInr: 500,
    note: 'PulseSMM QR123',
    refId: 'QR123',
  });
  assert.ok(link.startsWith('upi://pay?'));
  assert.ok(link.includes('pa=merchant%40upi'));
  assert.ok(link.includes('am=500.00'));
  assert.ok(link.includes('cu=INR'));
  assert.ok(link.includes('tr=QR123'));

  assert.equal(isValidUtr('432198765432'), true);
  assert.equal(isValidUtr('abc'), false);
  assert.equal(isValidUtr('bad space 12345'), false);
});

test('parseFamGatewayOrderResponse parses nested/flat orders and blocks unsafe URLs', () => {
  const nested = parseFamGatewayOrderResponse(
    {
      status: 'success',
      data: {
        order_id: 'FG_ORD_1001',
        amount: 500,
        payable_amount: 500.01,
        qr_url: 'https://famgateway.in/qr/FG_ORD_1001.png',
        upi_intent: 'upi://pay?pa=merchant@fam&am=500.01&cu=INR',
        checkout_url: 'https://famgateway.in/pay/FG_ORD_1001',
      },
    },
    500
  );
  assert.deepEqual(nested, {
    orderId: 'FG_ORD_1001',
    payableAmountInr: 500.01,
    payableAmountPaise: 50001,
    qrUrl: 'https://famgateway.in/qr/FG_ORD_1001.png',
    upiIntent: 'upi://pay?pa=merchant@fam&am=500.01&cu=INR',
    checkoutUrl: 'https://famgateway.in/pay/FG_ORD_1001',
    expiresAtIst: null,
  });

  const flatUnsafe = parseFamGatewayOrderResponse(
    {
      order_id: 'FG_ORD_1002',
      qr_url: 'javascript:alert(1)',
      upi_intent: 'https://evil.example/phish',
      checkout_url: 'http://insecure.example/pay',
    },
    250
  );
  assert.deepEqual(flatUnsafe, {
    orderId: 'FG_ORD_1002',
    payableAmountInr: 250,
    payableAmountPaise: 25000,
    qrUrl: null,
    upiIntent: null,
    checkoutUrl: null,
    expiresAtIst: null,
  });

  assert.equal(parseFamGatewayOrderResponse({ status: 'error' }, 500), null);
});

test('inrToPaiseExact enforces integer paise and rejects malformed or >2 decimal inputs', () => {
  assert.equal(inrToPaiseExact(500), 50000);
  assert.equal(inrToPaiseExact(500.01), 50001);
  assert.equal(inrToPaiseExact('₹1,234.50'), 123450);
  assert.equal(inrToPaiseExact('INR 100.00'), 10000);
  assert.equal(inrToPaiseExact(null), null);
  assert.equal(inrToPaiseExact(undefined), null);
  assert.equal(inrToPaiseExact(''), null);
  assert.equal(inrToPaiseExact(0), null);
  assert.equal(inrToPaiseExact(-10), null);
  assert.equal(inrToPaiseExact('5.0000'), 500);
  assert.equal(inrToPaiseExact('5.0200'), 502);
  assert.equal(inrToPaiseExact(10.123), null);
  assert.equal(inrToPaiseExact('10.123'), null);
  assert.equal(inrToPaiseExact('abc'), null);
});

test('evaluateFamGatewayStatusPayload strictly verifies exact paise, order_id, flags, and txn reference', () => {
  const paidFlag = evaluateFamGatewayStatusPayload(
    { status: 'success', order_id: 'FG_1', amount: 500, utr: '412345678901', is_paid: true },
    { expectedPayablePaise: 50000, expectedOrderId: 'FG_1' }
  );
  assert.equal(paidFlag.isPaid, true);
  assert.equal(paidFlag.isExpired, false);
  assert.equal(paidFlag.utr, '412345678901');
  assert.equal(paidFlag.paymentRef, '412345678901');

  const paidByUtr = evaluateFamGatewayStatusPayload(
    { status: 'success', data: { order_id: 'FG_2', amount: 500.01, utr: '998877665544' } },
    { expectedPayablePaise: 50001, expectedOrderId: 'FG_2' }
  );
  assert.equal(paidByUtr.isPaid, true);

  const pending = evaluateFamGatewayStatusPayload(
    { status: 'pending', order_id: 'FG_1', amount: 500, is_paid: false, is_pending: true },
    { expectedPayablePaise: 50000, expectedOrderId: 'FG_1' }
  );
  assert.equal(pending.isPaid, false);
  assert.equal(pending.isPending, true);
  assert.equal(pending.isExpired, false);

  const expiredFlag = evaluateFamGatewayStatusPayload(
    { status: 'success', order_id: 'FG_1', is_expired: true, is_paid: false },
    { expectedPayablePaise: 50000, expectedOrderId: 'FG_1' }
  );
  assert.equal(expiredFlag.isPaid, false);
  assert.equal(expiredFlag.isExpired, true);

  // Underpayment and 1-paisa mismatch MUST fail
  const underpaid = evaluateFamGatewayStatusPayload(
    { status: 'success', order_id: 'FG_1', amount: 400, utr: '412345678901', is_paid: true },
    { expectedPayablePaise: 50000, expectedOrderId: 'FG_1' }
  );
  assert.equal(underpaid.isPaid, false);
  assert.equal(underpaid.amountMismatch, true);

  const onePaisaOff = evaluateFamGatewayStatusPayload(
    { status: 'success', order_id: 'FG_1', amount: 500.01, utr: '412345678901', is_paid: true },
    { expectedPayablePaise: 50000, expectedOrderId: 'FG_1' }
  );
  assert.equal(onePaisaOff.isPaid, false);
  assert.equal(onePaisaOff.amountMismatch, true);

  // Missing amount MUST fail (no null bypass!)
  const missingAmt = evaluateFamGatewayStatusPayload(
    { status: 'success', order_id: 'FG_1', utr: '412345678901', is_paid: true },
    { expectedPayablePaise: 50000, expectedOrderId: 'FG_1' }
  );
  assert.equal(missingAmt.isPaid, false);
  assert.equal(missingAmt.amountMissing, true);

  // Order ID mismatch MUST fail
  const wrongOrder = evaluateFamGatewayStatusPayload(
    { status: 'success', order_id: 'FG_OTHER', amount: 500, utr: '412345678901', is_paid: true },
    { expectedPayablePaise: 50000, expectedOrderId: 'FG_1' }
  );
  assert.equal(wrongOrder.isPaid, false);
  assert.equal(wrongOrder.orderIdMismatch, true);

  // Missing UTR and transaction_id MUST fail
  const noTxnRef = evaluateFamGatewayStatusPayload(
    { status: 'success', data: { order_id: 'FG_1', order_status: 'PAID', amount: 1.0, paid: true } },
    { expectedPayablePaise: 100, expectedOrderId: 'FG_1' }
  );
  assert.equal(noTxnRef.isPaid, false);
  assert.equal(noTxnRef.missingTxnRef, true);

  const wrapperSuccessStillPending = evaluateFamGatewayStatusPayload(
    { status: 'success', data: { order_status: 'pending', amount: 1.0, is_paid: false, is_pending: true } },
    { expectedPayablePaise: 100 }
  );
  assert.equal(wrapperSuccessStillPending.isPaid, false);
  assert.equal(wrapperSuccessStillPending.isPending, true);

  const paidWithTxnIdNoUtr = evaluateFamGatewayStatusPayload(
    { status: 'success', order_id: 'FG_1', transaction_id: 'FMP123456', amount: '₹1.04' },
    { expectedPayablePaise: 104, expectedOrderId: 'FG_1' }
  );
  assert.equal(paidWithTxnIdNoUtr.isPaid, true);
  assert.equal(paidWithTxnIdNoUtr.transactionId, 'FMP123456');
  assert.equal(paidWithTxnIdNoUtr.paymentRef, 'FMP123456');

  // PHP/MySQL trailing zero string + base amount match when dynamic paise differs + payment_time + server fallback ref
  const paidWithMysqlFormatAndBaseMatch = evaluateFamGatewayStatusPayload(
    {
      status: 'success',
      data: {
        order_id: 'FG_5RS',
        amount: '5.0000',
        payment_time: '2026-12-26 11:05:10',
      },
    },
    {
      expectedPayablePaise: 502,
      expectedBaseAmountPaise: 500,
      expectedOrderId: 'FG_5RS',
      allowOrderRefFallback: true,
    }
  );
  assert.equal(paidWithMysqlFormatAndBaseMatch.isPaid, true);
  assert.equal(paidWithMysqlFormatAndBaseMatch.paidAmountPaise, 500);
  assert.equal(paidWithMysqlFormatAndBaseMatch.paymentRef, 'FG_ORD_FG_5RS');
});

test('generateApiKey produces unique cryptographically formatted keys', () => {
  const k1 = generateApiKey();
  const k2 = generateApiKey();
  assert.match(k1, /^psm_live_[a-f0-9]{32}$/);
  assert.match(k2, /^psm_live_[a-f0-9]{32}$/);
  assert.notEqual(k1, k2);
});

test('URL sanitizers allow only safe HTTPS, UPI, and raster data-image URLs', () => {
  assert.equal(safeHttpsUrl('https://famgateway.in/pay/123'), 'https://famgateway.in/pay/123');
  assert.equal(safeHttpsUrl('http://insecure.example/pay'), null);
  assert.equal(safeHttpsUrl('javascript:alert(1)'), null);
  assert.equal(safeHttpsUrl('data:text/html,<script>alert(1)</script>'), null);

  assert.equal(
    safeUpiUri('upi://pay?pa=merchant@upi&am=10.00&cu=INR'),
    'upi://pay?pa=merchant@upi&am=10.00&cu=INR'
  );
  assert.equal(safeUpiUri('https://evil.example/upi'), null);
  assert.equal(safeUpiUri('javascript:void(0)'), null);

  assert.equal(
    safeQrImageUrl('data:image/png;base64,iVBORw0KGgo='),
    'data:image/png;base64,iVBORw0KGgo='
  );
  assert.equal(safeQrImageUrl('https://famgateway.in/qr/abc.png'), 'https://famgateway.in/qr/abc.png');
  assert.equal(safeQrImageUrl('data:image/svg+xml,<svg onload=alert(1)>'), null);
  assert.equal(safeQrImageUrl('data:text/html,hi'), null);
  assert.equal(safeQrImageUrl('http://example.com/qr.png'), null);
});

test('checkSlidingWindowLimit enforces cap, returns retryAfterSeconds, and resets after window', () => {
  const store = new Map<string, number[]>();
  const r1 = checkSlidingWindowLimit(store, 'ip:1', 2, 10_000, 1_000);
  const r2 = checkSlidingWindowLimit(store, 'ip:1', 2, 10_000, 2_000);
  const r3 = checkSlidingWindowLimit(store, 'ip:1', 2, 10_000, 3_000);
  const r4 = checkSlidingWindowLimit(store, 'ip:1', 2, 10_000, 12_500);

  assert.equal(r1.allowed, true);
  assert.equal(r1.remaining, 1);
  assert.equal(r2.allowed, true);
  assert.equal(r2.remaining, 0);
  assert.equal(r3.allowed, false);
  assert.ok(r3.retryAfterSeconds > 0);
  assert.equal(r4.allowed, true);
  assert.equal(r4.remaining, 1);
});

test('validateNewOrder rejects oversized links and control characters', () => {
  const svc = MOCK_SERVICES[0];
  const tooLong = `https://instagram.com/${'a'.repeat(520)}`;
  assert.equal(validateNewOrder(svc, tooLong, 1000, 500).valid, false);
  assert.equal(validateNewOrder(svc, 'https://instagram.com/user\nfoo', 1000, 500).valid, false);
  assert.equal(validateNewOrder(svc, 'https://instagram.com/user\x00bar', 1000, 500).valid, false);
});

test('evaluateFamGatewayStatusPayload rejects non-INR currencies explicitly', () => {
  const usdPayload = evaluateFamGatewayStatusPayload(
    { status: 'success', order_id: 'FG_1', amount: 100, currency: 'USD', utr: '412345678901', is_paid: true },
    { expectedPayablePaise: 10000, expectedOrderId: 'FG_1' }
  );
  assert.equal(usdPayload.currencyMismatch, true);
  assert.equal(usdPayload.currency, 'USD');
  assert.equal(usdPayload.isPaid, false);

  const inrPayload = evaluateFamGatewayStatusPayload(
    { status: 'success', order_id: 'FG_1', amount: 100, currency: 'inr', utr: '412345678901', is_paid: true },
    { expectedPayablePaise: 10000, expectedOrderId: 'FG_1' }
  );
  assert.equal(inrPayload.currencyMismatch, false);
  assert.equal(inrPayload.currency, 'INR');
  assert.equal(inrPayload.isPaid, true);
});

test('verifyFirebaseIdTokenWithJwks cryptographically validates RS256 Firebase ID tokens', async () => {
  const cryptoMod = await import('node:crypto');
  const { clearJwksCacheForTests, verifyFirebaseIdTokenWithJwks } = await import('./jwksVerifier');

  clearJwksCacheForTests();
  const { publicKey, privateKey } = cryptoMod.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicJwk = publicKey.export({ format: 'jwk' });
  const kid = 'test-key-1';
  const jwksPayload = {
    keys: [{ ...publicJwk, kid, alg: 'RS256', use: 'sig' }],
  };
  const mockFetch = (async () =>
    new Response(JSON.stringify(jwksPayload), {
      status: 200,
      headers: { 'content-type': 'application/json', 'cache-control': 'max-age=3600' },
    })) as typeof fetch;

  const nowMs = Date.UTC(2026, 11, 24, 10, 0, 0);
  const nowSec = Math.floor(nowMs / 1000);
  const projectId = 'gen-lang-client-0631815015';

  const signToken = (payload: Record<string, unknown>, key = privateKey, headerKid = kid) => {
    const h = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: headerKid })).toString('base64url');
    const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = cryptoMod.sign('RSA-SHA256', Buffer.from(`${h}.${p}`), key).toString('base64url');
    return `${h}.${p}.${sig}`;
  };

  const basePayload = {
    iss: `https://securetoken.google.com/${projectId}`,
    aud: projectId,
    sub: 'user_abc_123',
    iat: nowSec - 10,
    exp: nowSec + 3600,
    auth_time: nowSec - 10,
    email: 'creator@example.com',
    email_verified: true,
    firebase: { sign_in_provider: 'google.com' },
  };

  const validToken = signToken(basePayload);
  const verified = await verifyFirebaseIdTokenWithJwks(validToken, projectId, {
    fetchImpl: mockFetch,
    nowMs,
  });
  assert.ok(verified);
  assert.equal(verified.uid, 'user_abc_123');
  assert.equal(verified.email, 'creator@example.com');
  assert.equal(verified.signInProvider, 'google.com');

  // Wrong audience rejected
  assert.equal(
    await verifyFirebaseIdTokenWithJwks(signToken({ ...basePayload, aud: 'other-project' }), projectId, {
      fetchImpl: mockFetch,
      nowMs,
    }),
    null
  );

  // Expired token rejected
  assert.equal(
    await verifyFirebaseIdTokenWithJwks(signToken({ ...basePayload, exp: nowSec - 120 }), projectId, {
      fetchImpl: mockFetch,
      nowMs,
    }),
    null
  );

  // Unverified email rejected
  assert.equal(
    await verifyFirebaseIdTokenWithJwks(signToken({ ...basePayload, email_verified: false }), projectId, {
      fetchImpl: mockFetch,
      nowMs,
    }),
    null
  );

  // Tampered signature rejected
  const otherPair = cryptoMod.generateKeyPairSync('rsa', { modulusLength: 2048 });
  assert.equal(
    await verifyFirebaseIdTokenWithJwks(signToken(basePayload, otherPair.privateKey), projectId, {
      fetchImpl: mockFetch,
      nowMs,
    }),
    null
  );

  // Unknown kid rejected
  assert.equal(
    await verifyFirebaseIdTokenWithJwks(signToken(basePayload, privateKey, 'unknown-kid'), projectId, {
      fetchImpl: mockFetch,
      nowMs,
    }),
    null
  );
});

test('rateLimitPolicy enforces balanced limits, cooldowns, Retry-After sync, and storage persistence', async () => {
  const {
    ACTION_RATE_LIMITS,
    applyForcedCooldown,
    checkAndRecordAction,
    createEmptyActionState,
    formatCooldownLabel,
    getActionRetryAfterSeconds,
    loadActionBuckets,
    parseRetryAfterHeader,
    saveActionBuckets,
  } = await import('./rateLimitPolicy');

  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
  };

  assert.equal(ACTION_RATE_LIMITS.api_key_regenerate.maxRequests, 2);
  assert.equal(ACTION_RATE_LIMITS.api_key_regenerate.windowMs, 60_000);

  const state = createEmptyActionState();
  const t0 = 1_000_000;

  const r1 = checkAndRecordAction(state, 'api_key_regenerate', t0);
  assert.equal(r1.allowed, true);
  assert.equal(r1.remaining, 1);
  assert.equal(r1.cooldownActiveSeconds, 0);

  const r2 = checkAndRecordAction(state, 'api_key_regenerate', t0 + 5_000);
  assert.equal(r2.allowed, true);
  assert.equal(r2.remaining, 0);
  assert.equal(r2.cooldownActiveSeconds, 55);

  const r3 = checkAndRecordAction(state, 'api_key_regenerate', t0 + 10_000);
  assert.equal(r3.allowed, false);
  assert.equal(r3.retryAfterSeconds, 50);

  // Persist and reload from sessionStorage-like mock
  saveActionBuckets(state, mockStorage, t0 + 10_000);
  const reloaded = loadActionBuckets(mockStorage, t0 + 20_000);
  assert.equal(getActionRetryAfterSeconds(reloaded, 'api_key_regenerate', t0 + 20_000), 40);

  // Window expires cleanly
  assert.equal(getActionRetryAfterSeconds(reloaded, 'api_key_regenerate', t0 + 61_000), 0);
  const r4 = checkAndRecordAction(reloaded, 'api_key_regenerate', t0 + 61_000);
  assert.equal(r4.allowed, true);

  // Forced server 429 cooldown
  const forcedSec = applyForcedCooldown(reloaded, 'qr_create', 25, t0 + 61_000);
  assert.equal(forcedSec, 25);
  assert.equal(checkAndRecordAction(reloaded, 'qr_create', t0 + 70_000).allowed, false);
  assert.equal(getActionRetryAfterSeconds(reloaded, 'qr_create', t0 + 70_000), 16);
  assert.equal(checkAndRecordAction(reloaded, 'qr_create', t0 + 87_000).allowed, true);

  // Retry-After parsing and label formatting
  assert.equal(parseRetryAfterHeader('42'), 42);
  assert.equal(parseRetryAfterHeader(null, 15), 15);
  assert.equal(parseRetryAfterHeader('invalid', 12), 12);
  assert.equal(formatCooldownLabel('Regenerate', 0), 'Regenerate');
  assert.equal(formatCooldownLabel('Regenerate', 18), 'Regenerate (18s)');
});

test('calculateResellerEconomics matches integer paise Master Prompt formula (10k qty, ₹40 retail, ₹1 wholesale)', () => {
  const econ = calculateResellerEconomics({
    quantity: 10000,
    retailRatePer1kInr: 40,
    wholesaleRatePer1k: 1,
    providerCurrency: 'INR',
  });
  assert.equal(econ.customerChargePaise, 40000);
  assert.equal(econ.providerCostPaise, 1000);
  assert.equal(econ.grossMarginPaise, 39000);
  assert.equal(econ.customerChargeInr, 400);
  assert.equal(econ.providerCostInr, 10);
  assert.equal(econ.grossMarginInr, 390);
});

test('calculateOrderProgress, toPublicService, and toCustomerSafeOrder enforce safe customer projections', () => {
  assert.equal(
    calculateOrderProgress({ quantity: 1000, remains: 1000, status: 'Pending' }).progressPercent,
    0
  );
  assert.equal(
    calculateOrderProgress({ quantity: 1000, remains: 250, status: 'In Progress' }).progressPercent,
    75
  );
  assert.equal(
    calculateOrderProgress({ quantity: 1000, remains: 0, status: 'Completed' }).progressPercent,
    100
  );
  assert.equal(
    calculateOrderProgress({ quantity: 0, remains: 0, status: 'Pending' }).reliable,
    false
  );

  const internalSvc: SmmService = {
    ...MOCK_SERVICES[0],
    providerName: 'luvsmm',
    providerCurrency: 'USD',
    providerServiceId: 1526,
    providerRatePer1kInr: 10,
    markupPercent: 321,
    cancel: true,
  };
  const pubSvc = toPublicService(internalSvc) as unknown as Record<string, unknown>;
  assert.equal(pubSvc.cancel, false);
  assert.equal('providerName' in pubSvc, false);
  assert.equal('providerCurrency' in pubSvc, false);
  assert.equal('providerServiceId' in pubSvc, false);
  assert.equal('providerRatePer1kInr' in pubSvc, false);
  assert.equal('markupPercent' in pubSvc, false);

  const safeOrder = toCustomerSafeOrder({
    id: 100001,
    uid: 'user_alice',
    serviceId: 1526,
    serviceName: 'YouTube AdWords',
    platform: 'YouTube',
    link: 'https://youtube.com/watch?v=abc',
    quantity: 1000,
    chargeInr: 84,
    startCount: 10,
    remains: 200,
    completedQuantity: 800,
    status: 'Partial',
    createdAt: '2026-12-25 10:00',
    refillRequested: false,
    refillAllowed: true,
    cancelAllowed: false,
    providerName: 'luvsmm',
    providerCurrency: 'USD',
    exchangeRateToInr: 84,
    providerCostRaw: 0.8,
    providerServiceId: 1526,
    providerOrderId: 'LUV999',
    dispatchStatus: 'synced',
    providerCostInr: 67.2,
    profitInr: 16.8,
    failureReason: 'Order issue reported upstream.',
    lastSyncError: null,
    syncAttempts: 2,
  }) as unknown as Record<string, unknown>;

  assert.equal('providerOrderId' in safeOrder, false);
  assert.equal('providerCostInr' in safeOrder, false);
  assert.equal('profitInr' in safeOrder, false);
  assert.equal('providerCostRaw' in safeOrder, false);
  assert.equal('exchangeRateToInr' in safeOrder, false);
  assert.equal('dispatchStatus' in safeOrder, false);

  const completedSafeOrder = toCustomerSafeOrder({
    id: 100002,
    serviceId: 1137,
    serviceName: 'Instagram Organic Views',
    platform: 'Instagram',
    link: 'https://instagram.com/reel/abc',
    quantity: 999,
    chargeInr: 1,
    startCount: 100,
    remains: 999,
    completedQuantity: 0,
    status: 'Completed',
    createdAt: '2026-12-25 17:26',
    refillRequested: false,
    refillAllowed: true,
    cancelAllowed: false,
  });
  assert.equal(completedSafeOrder.remains, 0);
  assert.equal(completedSafeOrder.completedQuantity, 999);

  // Incomplete order with bogus remains: 0 must NEVER claim 100% delivered
  const bogusZeroProgress = calculateOrderProgress({ quantity: 100, remains: 0, status: 'In Progress' });
  assert.equal(bogusZeroProgress.reliable, false);
  assert.equal(bogusZeroProgress.progressPercent, null);
  assert.equal(bogusZeroProgress.completedQuantity, null);
  assert.equal(bogusZeroProgress.remainingQuantity, 100);

  const healedIncomplete = toCustomerSafeOrder({
    id: 100002,
    serviceId: 2726,
    serviceName: 'Instagram Likes Organic',
    platform: 'Instagram',
    link: 'https://instagram.com/p/abc',
    quantity: 50,
    chargeInr: 50,
    startCount: 0,
    remains: 0,
    completedQuantity: 50,
    status: 'In Progress',
    createdAt: '2026-12-27 08:50',
    refillRequested: false,
    refillAllowed: true,
    cancelAllowed: false,
  });
  assert.equal(healedIncomplete.remains, 50);
  assert.equal(healedIncomplete.completedQuantity, 0);
});

test('formatCurrencyParts separates ₹ glyph cleanly and maskApiKey hides secret entropy', () => {
  const inr = formatCurrencyParts(1234.5, 'INR');
  assert.equal(inr.symbol, '₹');
  assert.equal(inr.number, '1,234.50');
  assert.equal(inr.full, '₹1,234.50');

  const key = generateApiKey();
  const masked = maskApiKey(key);
  assert.equal(masked.startsWith('psm_live_'), true);
  assert.equal(masked.includes('•'), true);
  const secretSuffix = key.slice('psm_live_'.length);
  assert.equal(masked.includes(secretSuffix.slice(0, 8)), false);
  assert.equal(masked.includes(secretSuffix.slice(-6)), false);
});

test('50% off anchor pricing helpers compute crossed-out original and starting minimum prices cleanly', async () => {
  assert.equal(LAUNCH_DISCOUNT_PERCENT, 50);
  assert.equal(calculateCompareAtOriginalPrice(8), 16);
  assert.equal(calculateCompareAtOriginalPrice(0.72), 1.44);
  assert.equal(calculateCompareAtOriginalPrice(0.5), 1);
  assert.equal(calculateCompareAtOriginalPrice(0), 0);

  const { getActiveCatalogServices } = await import('../data/services');
  const active = getActiveCatalogServices();
  const views = active.find((s) => s.id === 2068)!;
  const likes = active.find((s) => s.id === 2726)!;
  const reposts = active.find((s) => s.id === 4036)!;

  assert.equal(getLowestStarterPriceInr(active), 0.5);
  assert.equal(getLowestStarterPriceInr([], 0.5), 0.5);

  assert.deepEqual(getServicePricingSummary(views), {
    discountPercent: 50,
    minOrderPriceInr: 0.8,
    originalMinOrderPriceInr: 1.6,
    ratePer1kInr: 8,
    originalRatePer1kInr: 16,
  });
  assert.deepEqual(getServicePricingSummary(likes), {
    discountPercent: 50,
    minOrderPriceInr: 0.72,
    originalMinOrderPriceInr: 1.44,
    ratePer1kInr: 72,
    originalRatePer1kInr: 144,
  });
  assert.deepEqual(getServicePricingSummary(reposts), {
    discountPercent: 50,
    minOrderPriceInr: 0.5,
    originalMinOrderPriceInr: 1,
    ratePer1kInr: 100,
    originalRatePer1kInr: 200,
  });
});

test('ticket bucket helpers isolate Open, Resolved, and History (Closed) tickets cleanly', () => {
  const sampleTickets = [
    { id: 1001, status: 'Open' as const },
    { id: 1002, status: 'Under Review' as const },
    { id: 1003, status: 'Awaiting Customer' as const },
    { id: 1004, status: 'Answered' as const },
    { id: 1005, status: 'Resolved' as const },
    { id: 1006, status: 'Closed' as const },
  ];

  assert.equal(classifyTicketBucket('Open'), 'open');
  assert.equal(classifyTicketBucket('Under Review'), 'open');
  assert.equal(classifyTicketBucket('Awaiting Customer'), 'open');
  assert.equal(classifyTicketBucket('Answered'), 'open');
  assert.equal(classifyTicketBucket('Resolved'), 'resolved');
  assert.equal(classifyTicketBucket('Closed'), 'history');

  assert.deepEqual(countTicketsByBucket(sampleTickets), {
    open: 4,
    resolved: 1,
    history: 1,
  });

  assert.deepEqual(
    filterTicketsByBucket(sampleTickets, 'open').map((t) => t.id),
    [1001, 1002, 1003, 1004]
  );
  assert.deepEqual(
    filterTicketsByBucket(sampleTickets, 'resolved').map((t) => t.id),
    [1005]
  );
  assert.deepEqual(
    filterTicketsByBucket(sampleTickets, 'history').map((t) => t.id),
    [1006]
  );

  // Closing an open ticket removes it from Open and places it in History with its unique ID
  const afterClosing = sampleTickets.map((t) => (t.id === 1001 ? { ...t, status: 'Closed' as const } : t));
  assert.deepEqual(countTicketsByBucket(afterClosing), {
    open: 3,
    resolved: 1,
    history: 2,
  });
  assert.equal(filterTicketsByBucket(afterClosing, 'open').some((t) => t.id === 1001), false);
  assert.equal(filterTicketsByBucket(afterClosing, 'history').some((t) => t.id === 1001), true);
});

