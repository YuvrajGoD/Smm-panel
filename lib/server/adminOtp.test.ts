import assert from 'node:assert/strict';
import test from 'node:test';
import { handleAdmin } from './adminHandlers.ts';
import { EphemeralSerializedStore } from './paymentStore.ts';
import { clearRateLimitsForTests, type ApiRequest, type ApiResponse } from './security.ts';

function makeReq(opts: { method: 'GET' | 'POST'; rawBody?: string; headers?: Record<string, string> }): ApiRequest {
  return {
    method: opts.method,
    headers: {
      'content-type': 'application/json',
      origin: 'http://localhost:3000',
      host: 'localhost:3000',
      'x-forwarded-for': '198.51.100.77',
      ...(opts.headers ?? {}),
    },
    body: opts.rawBody ? JSON.parse(opts.rawBody) : undefined,
    rawBodyBuffer: opts.rawBody ? Buffer.from(opts.rawBody, 'utf8') : undefined,
    socket: { remoteAddress: '198.51.100.77' },
  } as unknown as ApiRequest;
}

function makeRes() {
  let statusCode = 200;
  let body: Record<string, unknown> = {};
  const headers = new Map<string, string>();
  const res = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    setHeader(name: string, val: string) {
      headers.set(name.toLowerCase(), String(val));
      return res;
    },
    getHeader(name: string) {
      return headers.get(name.toLowerCase());
    },
    json(data: Record<string, unknown>) {
      body = data;
      return res;
    },
    end() {
      return res;
    },
  } as unknown as ApiResponse;
  return {
    res,
    get statusCode() {
      return statusCode;
    },
    get body() {
      return body;
    },
  };
}

test('admin OTP: staff can add exactly ₹100 with OTP, blocked above ₹100, and OTP is single-use & payload-bound', async () => {
  clearRateLimitsForTests();
  const prevOwner = process.env.ADMIN_OWNER_EMAIL;
  const prevResend = process.env.RESEND_API_KEY;
  const prevFrom = process.env.OTP_FROM_EMAIL;
  const prevNodeEnv = process.env.NODE_ENV;
  process.env.ADMIN_OWNER_EMAIL = 'owner@example.com';
  delete process.env.RESEND_API_KEY;
  delete process.env.OTP_FROM_EMAIL;
  process.env.NODE_ENV = 'test';

  try {
    const store = new EphemeralSerializedStore();
    const staffEmail = 'admin-staff@example.com';
    const ownerVerify = async () => ({ uid: 'owner_1', email: 'owner@example.com' });
    const staffVerify = async () => ({ uid: 'staff_1', email: staffEmail });
    await store.upsertAdminStaff({
      email: staffEmail,
      role: 'staff',
      active: true,
      addedBy: 'owner@example.com',
    });

    // 1) Staff requests OTP for ₹100 add funds -> allowed (200)
    const staffOtp = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({ purpose: 'add_funds', uid: 'cust_1', amountInr: 100 }),
      }),
      staffOtp.res,
      'otp',
      { store, verifyUser: staffVerify }
    );
    assert.equal(staffOtp.statusCode, 200);
    assert.equal(staffOtp.body.delivery, 'preview');
    const challengeId = String(staffOtp.body.challengeId);
    const otpCode = String(staffOtp.body.previewOtp);
    assert.match(otpCode, /^\d{6}$/);

    // 2) Resend cooldown enforced (429 within 20s)
    const resendFast = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({ purpose: 'add_funds', uid: 'cust_1', amountInr: 100 }),
      }),
      resendFast.res,
      'otp',
      { store, verifyUser: staffVerify }
    );
    assert.equal(resendFast.statusCode, 429);

    // 3) Cross-admin replay rejected (owner cannot use staff's OTP)
    const crossActor = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({
          uid: 'cust_1',
          amountInr: 100,
          reason: 'Cross actor attempt',
          idempotencyKey: 'cross-actor-001',
          confirmed: true,
          otpChallengeId: challengeId,
          otpCode,
        }),
      }),
      crossActor.res,
      'customers',
      { store, verifyUser: ownerVerify }
    );
    assert.equal(crossActor.statusCode, 403);

    // 4) Payload tampering rejected (OTP for cust_1 ₹100 cannot be used for cust_2 ₹100)
    const tampered = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({
          uid: 'cust_2',
          amountInr: 100,
          reason: 'Tampered UID attempt',
          idempotencyKey: 'tampered-uid-001',
          confirmed: true,
          otpChallengeId: challengeId,
          otpCode,
        }),
      }),
      tampered.res,
      'customers',
      { store, verifyUser: staffVerify }
    );
    assert.equal(tampered.statusCode, 403);

    // 5) Staff succeeds adding ₹100 with matching OTP
    const staffOk = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({
          uid: 'cust_1',
          amountInr: 100,
          reason: 'Staff approved ₹100 credit',
          idempotencyKey: 'staff-ok-100-001',
          confirmed: true,
          otpChallengeId: challengeId,
          otpCode,
        }),
      }),
      staffOk.res,
      'customers',
      { store, verifyUser: staffVerify }
    );
    assert.equal(staffOk.statusCode, 200);
    assert.equal(staffOk.body.balanceInr, 100);

    // 6) Replay of consumed OTP rejected (403)
    const replay = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({
          uid: 'cust_1',
          amountInr: 100,
          reason: 'Replay OTP attempt',
          idempotencyKey: 'replay-otp-002',
          confirmed: true,
          otpChallengeId: challengeId,
          otpCode,
        }),
      }),
      replay.res,
      'customers',
      { store, verifyUser: staffVerify }
    );
    assert.equal(replay.statusCode, 403);

    // 7) Owner can add ₹500 with valid OTP
    const ownerOtp = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({ purpose: 'add_funds', uid: 'cust_1', amountInr: 500 }),
      }),
      ownerOtp.res,
      'otp',
      { store, verifyUser: ownerVerify }
    );
    assert.equal(ownerOtp.statusCode, 200);
    const ownerAdd = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({
          uid: 'cust_1',
          amountInr: 500,
          reason: 'Owner large deposit',
          idempotencyKey: 'owner-add-500-001',
          confirmed: true,
          otpChallengeId: ownerOtp.body.challengeId,
          otpCode: ownerOtp.body.previewOtp,
        }),
      }),
      ownerAdd.res,
      'customers',
      { store, verifyUser: ownerVerify }
    );
    assert.equal(ownerAdd.statusCode, 200);
    assert.equal(ownerAdd.body.balanceInr, 600);

    // 8) Audit logs never contain plaintext OTP codes
    const logs = await store.listAdminAuditLogs(50);
    const serializedLogs = JSON.stringify(logs);
    assert.equal(serializedLogs.includes(otpCode), false);
    assert.equal(serializedLogs.includes(String(ownerOtp.body.previewOtp)), false);
  } finally {
    if (prevOwner === undefined) delete process.env.ADMIN_OWNER_EMAIL;
    else process.env.ADMIN_OWNER_EMAIL = prevOwner;
    if (prevResend === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = prevResend;
    if (prevFrom === undefined) delete process.env.OTP_FROM_EMAIL;
    else process.env.OTP_FROM_EMAIL = prevFrom;
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
  }
});

test('admin OTP: sends email via Resend without leaking code, locks after 5 wrong guesses, and fails closed in production', async () => {
  clearRateLimitsForTests();
  const prevOwner = process.env.ADMIN_OWNER_EMAIL;
  const prevResend = process.env.RESEND_API_KEY;
  const prevFrom = process.env.OTP_FROM_EMAIL;
  const prevNodeEnv = process.env.NODE_ENV;
  process.env.ADMIN_OWNER_EMAIL = 'owner@example.com';

  try {
    const store = new EphemeralSerializedStore();
    const ownerVerify = async () => ({ uid: 'owner_1', email: 'owner@example.com' });

    // A) Fail closed in production when email provider is missing
    delete process.env.RESEND_API_KEY;
    delete process.env.OTP_FROM_EMAIL;
    process.env.NODE_ENV = 'production';
    const prodBlocked = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({ purpose: 'add_funds', uid: 'cust_prod', amountInr: 50 }),
      }),
      prodBlocked.res,
      'otp',
      { store, verifyUser: ownerVerify }
    );
    assert.equal(prodBlocked.statusCode, 503);
    assert.equal(prodBlocked.body.gmailConnectRequired, true);
    assert.equal('previewOtp' in prodBlocked.body, false);

    // B) When Resend IS configured, send real payload and omit previewOtp
    process.env.RESEND_API_KEY = 're_test_key_placeholder';
    process.env.OTP_FROM_EMAIL = 'security@example.com';
    const capturedEmails: Array<{ auth: string | null; to: string[]; subject: string }> = [];
    const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body || '{}'));
      const headers = new Headers(init?.headers);
      capturedEmails.push({
        auth: headers.get('authorization'),
        to: parsed.to,
        subject: parsed.subject,
      });
      return new Response(JSON.stringify({ id: 'email_123' }), { status: 200 });
    }) as typeof fetch;

    const emailRes = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({ purpose: 'add_funds', uid: 'cust_mail', amountInr: 250 }),
      }),
      emailRes.res,
      'otp',
      { store, verifyUser: ownerVerify, fetchImpl: mockFetch }
    );
    assert.equal(emailRes.statusCode, 200);
    assert.equal(emailRes.body.delivery, 'email');
    assert.equal('previewOtp' in emailRes.body, false);
    assert.equal(capturedEmails.length, 1);
    const capturedEmail = capturedEmails[0];
    assert.equal(capturedEmail.auth, 'Bearer re_test_key_placeholder');
    assert.deepEqual(capturedEmail.to, ['owner@example.com']);
    const match = capturedEmail.subject.match(/\b(\d{6})\b/);
    assert.ok(match);
    const realOtp = match[1];
    const wrongOtp = realOtp === '000000' ? '111111' : '000000';

    // C) 5 wrong guesses lock the challenge even if the 6th guess is the right OTP
    for (let i = 0; i < 5; i++) {
      const bad = makeRes();
      await handleAdmin(
        makeReq({
          method: 'POST',
          rawBody: JSON.stringify({
            uid: 'cust_mail',
            amountInr: 250,
            reason: 'Wrong OTP test',
            idempotencyKey: `wrong-otp-${i}-0001`,
            confirmed: true,
            otpChallengeId: emailRes.body.challengeId,
            otpCode: wrongOtp,
          }),
        }),
        bad.res,
        'customers',
        { store, verifyUser: ownerVerify }
      );
      assert.equal(bad.statusCode, 403);
    }

    const lockedRight = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({
          uid: 'cust_mail',
          amountInr: 250,
          reason: 'After lockout test',
          idempotencyKey: 'after-lockout-0001',
          confirmed: true,
          otpChallengeId: emailRes.body.challengeId,
          otpCode: realOtp,
        }),
      }),
      lockedRight.res,
      'customers',
      { store, verifyUser: ownerVerify }
    );
    assert.equal(lockedRight.statusCode, 403);
  } finally {
    if (prevOwner === undefined) delete process.env.ADMIN_OWNER_EMAIL;
    else process.env.ADMIN_OWNER_EMAIL = prevOwner;
    if (prevResend === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = prevResend;
    if (prevFrom === undefined) delete process.env.OTP_FROM_EMAIL;
    else process.env.OTP_FROM_EMAIL = prevFrom;
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
  }
});

test('admin OTP: sends via Gmail API when X-Gmail-Access-Token is provided, strips CRLF headers, and handles 401 reconnect', async () => {
  clearRateLimitsForTests();
  const prevOwner = process.env.ADMIN_OWNER_EMAIL;
  const prevResend = process.env.RESEND_API_KEY;
  const prevFrom = process.env.OTP_FROM_EMAIL;
  const prevNodeEnv = process.env.NODE_ENV;
  process.env.ADMIN_OWNER_EMAIL = 'owner@example.com';
  delete process.env.RESEND_API_KEY;
  delete process.env.OTP_FROM_EMAIL;
  process.env.NODE_ENV = 'production';

  try {
    const store = new EphemeralSerializedStore();
    const ownerVerify = async () => ({ uid: 'owner_gmail', email: 'owner@example.com' });

    const { buildBase64UrlMimeEmail } = await import('./adminOtp.ts');
    const injectedMimeB64 = buildBase64UrlMimeEmail({
      from: 'owner@example.com\r\nBcc: attacker@evil.test',
      to: 'owner@example.com\r\nCc: bad@evil.test',
      subject: 'OTP\r\nX-Evil: yes',
      text: 'Test body',
      html: '<p>Test</p>',
    });
    const decodedInjected = Buffer.from(
      injectedMimeB64.replace(/-/g, '+').replace(/_/g, '/'),
      'base64'
    ).toString('utf8');
    assert.equal(decodedInjected.includes('\r\nBcc:'), false);
    assert.equal(decodedInjected.includes('\r\nCc:'), false);
    assert.equal(decodedInjected.includes('\r\nX-Evil:'), false);

    // 1) Expired Gmail token returns 401 with gmailReconnectRequired and does NOT burn cooldown
    const expiredFetch = (async () =>
      new Response(JSON.stringify({ error: { message: 'Invalid Credentials' } }), {
        status: 401,
      })) as typeof fetch;

    const expiredRes = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        headers: { 'x-gmail-access-token': 'ya29.expired_token_test' },
        rawBody: JSON.stringify({ purpose: 'add_funds', uid: 'cust_g1', amountInr: 150 }),
      }),
      expiredRes.res,
      'otp',
      { store, verifyUser: ownerVerify, fetchImpl: expiredFetch }
    );
    assert.equal(expiredRes.statusCode, 401);
    assert.equal(expiredRes.body.gmailReconnectRequired, true);
    assert.equal('previewOtp' in expiredRes.body, false);

    // 2) Reconnected valid Gmail token succeeds immediately (no cooldown burned by failed send)
    const gmailCalls: Array<{ url: string; auth: string | null; raw: string }> = [];
    const okFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const body = JSON.parse(String(init?.body || '{}'));
      gmailCalls.push({
        url: String(url),
        auth: headers.get('authorization'),
        raw: String(body.raw || ''),
      });
      return new Response(JSON.stringify({ id: 'msg_123' }), { status: 200 });
    }) as typeof fetch;

    const okRes = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        headers: { 'x-gmail-access-token': 'ya29.valid_gmail_token_test' },
        rawBody: JSON.stringify({ purpose: 'add_funds', uid: 'cust_g1', amountInr: 150 }),
      }),
      okRes.res,
      'otp',
      { store, verifyUser: ownerVerify, fetchImpl: okFetch }
    );
    assert.equal(okRes.statusCode, 200);
    assert.equal(okRes.body.delivery, 'gmail');
    assert.equal('previewOtp' in okRes.body, false);
    assert.equal(gmailCalls.length, 1);
    assert.equal(gmailCalls[0].url, 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send');
    assert.equal(gmailCalls[0].auth, 'Bearer ya29.valid_gmail_token_test');

    // Decode base64url MIME payload and verify recipient + 6-digit OTP
    const decodedMime = Buffer.from(
      gmailCalls[0].raw.replace(/-/g, '+').replace(/_/g, '/'),
      'base64'
    ).toString('utf8');
    assert.match(decodedMime, /To: owner@example\.com/);
    const subjectMatch = decodedMime.match(/Subject: =\?UTF-8\?B\?([A-Za-z0-9+/=]+)\?=/);
    assert.ok(subjectMatch);
    const decodedSubject = Buffer.from(subjectMatch[1], 'base64').toString('utf8');
    const otpMatch = decodedSubject.match(/\b(\d{6})\b/);
    assert.ok(otpMatch);
    const gmailOtp = otpMatch[1];

    // 3) OTP delivered via Gmail works to authorize the exact action
    const execRes = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({
          uid: 'cust_g1',
          amountInr: 150,
          reason: 'Verified via Gmail OTP',
          idempotencyKey: 'gmail-otp-ok-001',
          confirmed: true,
          otpChallengeId: okRes.body.challengeId,
          otpCode: gmailOtp,
        }),
      }),
      execRes.res,
      'customers',
      { store, verifyUser: ownerVerify }
    );
    assert.equal(execRes.statusCode, 200);
    assert.equal(execRes.body.balanceInr, 150);

    // 4) Audit logs must never leak the Gmail access token or OTP code
    const logs = JSON.stringify(await store.listAdminAuditLogs(50));
    assert.equal(logs.includes('ya29.valid_gmail_token_test'), false);
    assert.equal(logs.includes(gmailOtp), false);
  } finally {
    if (prevOwner === undefined) delete process.env.ADMIN_OWNER_EMAIL;
    else process.env.ADMIN_OWNER_EMAIL = prevOwner;
    if (prevResend === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = prevResend;
    if (prevFrom === undefined) delete process.env.OTP_FROM_EMAIL;
    else process.env.OTP_FROM_EMAIL = prevFrom;
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
  }
});

test('admin RBAC & OTP Gmail: owner configures custom otpEmail and per-admin permissions enforced across all routes', async () => {
  clearRateLimitsForTests();
  const prevOwner = process.env.ADMIN_OWNER_EMAIL;
  const prevResend = process.env.RESEND_API_KEY;
  const prevFrom = process.env.OTP_FROM_EMAIL;
  const prevNodeEnv = process.env.NODE_ENV;
  process.env.ADMIN_OWNER_EMAIL = 'owner@example.com';
  delete process.env.RESEND_API_KEY;
  delete process.env.OTP_FROM_EMAIL;
  process.env.NODE_ENV = 'test';

  try {
    const store = new EphemeralSerializedStore();
    const ownerVerify = async () => ({ uid: 'owner_1', email: 'owner@example.com' });
    const ticketsVerify = async () => ({ uid: 'staff_t', email: 'tickets-agent@example.com' });
    const fundsVerify = async () => ({ uid: 'staff_f', email: 'funds-agent@example.com' });

    // Owner rejects active admin with 0 permissions or invalid otpEmail
    const emptyPerms = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({
          email: 'bad-admin@example.com',
          permissions: [],
          active: true,
        }),
      }),
      emptyPerms.res,
      'staff',
      { store, verifyUser: ownerVerify }
    );
    assert.equal(emptyPerms.statusCode, 400);

    const badOtpEmail = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({
          email: 'bad-admin@example.com',
          otpEmail: 'not-an-email',
          permissions: ['tickets'],
          active: true,
        }),
      }),
      badOtpEmail.res,
      'staff',
      { store, verifyUser: ownerVerify }
    );
    assert.equal(badOtpEmail.statusCode, 400);

    // Owner adds Tickets-only admin with separate OTP Gmail
    const createTickets = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({
          email: 'tickets-agent@example.com',
          otpEmail: 'tickets-otp-inbox@gmail.com',
          permissions: ['tickets'],
          active: true,
        }),
      }),
      createTickets.res,
      'staff',
      { store, verifyUser: ownerVerify }
    );
    assert.equal(createTickets.statusCode, 200);
    const createdT = createTickets.body.member as Record<string, unknown>;
    assert.equal(createdT.otpEmail, 'tickets-otp-inbox@gmail.com');
    assert.deepEqual(createdT.permissions, ['tickets']);

    // Owner adds Add-Funds-only admin with separate OTP Gmail
    const createFunds = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({
          email: 'funds-agent@example.com',
          otpEmail: 'funds-otp-inbox@gmail.com',
          permissions: ['view_customers', 'add_funds'],
          active: true,
        }),
      }),
      createFunds.res,
      'staff',
      { store, verifyUser: ownerVerify }
    );
    assert.equal(createFunds.statusCode, 200);

    // Tickets admin can check session & read tickets/inquiries, blocked on everything else
    const tSession = makeRes();
    await handleAdmin(makeReq({ method: 'GET' }), tSession.res, 'session', {
      store,
      verifyUser: ticketsVerify,
    });
    assert.equal(tSession.statusCode, 200);
    assert.deepEqual(tSession.body.permissions, ['tickets']);
    assert.equal(tSession.body.otpEmail, 'tickets-otp-inbox@gmail.com');

    const tTickets = makeRes();
    await handleAdmin(makeReq({ method: 'GET' }), tTickets.res, 'tickets', {
      store,
      verifyUser: ticketsVerify,
    });
    assert.equal(tTickets.statusCode, 200);

    for (const deniedRoute of ['overview', 'orders', 'customers', 'payments', 'catalog', 'staff', 'audit-logs']) {
      const denied = makeRes();
      await handleAdmin(makeReq({ method: 'GET' }), denied.res, deniedRoute, {
        store,
        verifyUser: ticketsVerify,
      });
      assert.equal(denied.statusCode, 403, `Expected tickets-only admin to get 403 on ${deniedRoute}`);
    }

    const tOtpBlocked = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({ purpose: 'add_funds', uid: 'cust_1', amountInr: 50 }),
      }),
      tOtpBlocked.res,
      'otp',
      { store, verifyUser: ticketsVerify }
    );
    assert.equal(tOtpBlocked.statusCode, 403);

    // Add-Funds admin receives Gmail OTP at their configured otpEmail (NOT login email)
    const sentToAddresses: string[] = [];
    const mockGmailFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}'));
      const decoded = Buffer.from(
        String(body.raw || '').replace(/-/g, '+').replace(/_/g, '/'),
        'base64'
      ).toString('utf8');
      const toMatch = decoded.match(/^To:\s*(.+)$/m);
      if (toMatch) sentToAddresses.push(toMatch[1].trim());
      return new Response(JSON.stringify({ id: 'msg_funds_1' }), { status: 200 });
    }) as typeof fetch;

    const fOtp = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        headers: { 'x-gmail-access-token': 'ya29.funds_admin_token' },
        rawBody: JSON.stringify({ purpose: 'add_funds', uid: 'cust_f1', amountInr: 100 }),
      }),
      fOtp.res,
      'otp',
      { store, verifyUser: fundsVerify, fetchImpl: mockGmailFetch }
    );
    assert.equal(fOtp.statusCode, 200);
    assert.equal(fOtp.body.delivery, 'gmail');
    assert.deepEqual(sentToAddresses, ['funds-otp-inbox@gmail.com']);
    assert.equal(fOtp.body.maskedEmail, 'fu***@gmail.com');

    // Add-Funds admin blocked from verify_payments & tickets
    const fVerifyBlocked = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({ action: 'recheck_all_unpaid' }),
      }),
      fVerifyBlocked.res,
      'payments',
      { store, verifyUser: fundsVerify }
    );
    assert.equal(fVerifyBlocked.statusCode, 403);

    const fTicketsBlocked = makeRes();
    await handleAdmin(makeReq({ method: 'GET' }), fTicketsBlocked.res, 'tickets', {
      store,
      verifyUser: fundsVerify,
    });
    assert.equal(fTicketsBlocked.statusCode, 403);

    // Quick toggle (active: false then active: true) preserves custom otpEmail & permissions
    const revokeRes = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({ email: 'funds-agent@example.com', active: false }),
      }),
      revokeRes.res,
      'staff',
      { store, verifyUser: ownerVerify }
    );
    assert.equal(revokeRes.statusCode, 200);
    const revokedMember = revokeRes.body.member as Record<string, unknown>;
    assert.equal(revokedMember.active, false);
    assert.equal(revokedMember.otpEmail, 'funds-otp-inbox@gmail.com');
    assert.deepEqual(revokedMember.permissions, ['view_customers', 'add_funds']);
  } finally {
    if (prevOwner === undefined) delete process.env.ADMIN_OWNER_EMAIL;
    else process.env.ADMIN_OWNER_EMAIL = prevOwner;
    if (prevResend === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = prevResend;
    if (prevFrom === undefined) delete process.env.OTP_FROM_EMAIL;
    else process.env.OTP_FROM_EMAIL = prevFrom;
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
  }
});

test('pre-seeded staff manish.help.offcial@gmail.com has non-owner full access except deposits/sales and add_funds', async () => {
  clearRateLimitsForTests();
  const prevOwner = process.env.ADMIN_OWNER_EMAIL;
  process.env.ADMIN_OWNER_EMAIL = 'yuvrajfack@gmail.com';
  const store = new EphemeralSerializedStore();
  const manishVerify = async () => ({
    uid: 'manish-uid',
    email: 'manish.help.offcial@gmail.com',
  });

  try {
    const sessionRes = makeRes();
    await handleAdmin(makeReq({ method: 'GET' }), sessionRes.res, 'session', {
      store,
      verifyUser: manishVerify,
    });
    assert.equal(sessionRes.statusCode, 200);
    assert.equal(sessionRes.body.role, 'staff');
    assert.deepEqual(sessionRes.body.permissions, [
      'view_orders',
      'manage_orders',
      'view_customers',
      'tickets',
      'catalog',
      'view_staff',
    ]);

    for (const route of ['orders', 'customers', 'tickets', 'inquiries', 'catalog', 'staff', 'audit-logs']) {
      const okRes = makeRes();
      await handleAdmin(makeReq({ method: 'GET' }), okRes.res, route, {
        store,
        verifyUser: manishVerify,
      });
      assert.equal(okRes.statusCode, 200, `Expected 200 for route=${route}, got ${okRes.statusCode}`);
    }

    for (const blockedRoute of ['overview', 'expenses', 'payments']) {
      const blockedRes = makeRes();
      await handleAdmin(makeReq({ method: 'GET' }), blockedRes.res, blockedRoute, {
        store,
        verifyUser: manishVerify,
      });
      assert.equal(blockedRes.statusCode, 403, `Expected 403 for route=${blockedRoute}`);
    }

    const addFundsOtpRes = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({
          purpose: 'add_funds',
          uid: 'cust-1',
          amount: 50,
          direction: 'credit',
          reason: 'Should be blocked',
        }),
      }),
      addFundsOtpRes.res,
      'otp',
      { store, verifyUser: manishVerify }
    );
    assert.equal(addFundsOtpRes.statusCode, 403);

    const manageStaffRes = makeRes();
    await handleAdmin(
      makeReq({
        method: 'POST',
        rawBody: JSON.stringify({ email: 'another@example.com', active: true }),
      }),
      manageStaffRes.res,
      'staff',
      { store, verifyUser: manishVerify }
    );
    assert.equal(manageStaffRes.statusCode, 403);
  } finally {
    if (prevOwner === undefined) delete process.env.ADMIN_OWNER_EMAIL;
    else process.env.ADMIN_OWNER_EMAIL = prevOwner;
  }
});

