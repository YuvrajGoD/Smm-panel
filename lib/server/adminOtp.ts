import crypto from 'node:crypto';

export type AdminOtpPurpose =
  | 'add_funds'
  | 'refund_order'
  | 'verify_payment'
  | 'verify_all_payments';

export const STAFF_MAX_FUND_ADD_INR = 100;
export const STAFF_MAX_FUND_ADD_PAISE = 10_000;
export const ADMIN_OTP_TTL_MS = 5 * 60 * 1000;
export const ADMIN_OTP_MAX_ATTEMPTS = 5;
export const ADMIN_OTP_RESEND_COOLDOWN_MS = 20 * 1000;

export const VALID_OTP_PURPOSES = new Set<AdminOtpPurpose>([
  'add_funds',
  'refund_order',
  'verify_payment',
  'verify_all_payments',
]);

export interface AdminOtpChallengeRecord {
  challengeId: string;
  actorEmail: string;
  purpose: AdminOtpPurpose;
  actionHash: string;
  actionSummary: string;
  codeHash: string;
  attempts: number;
  maxAttempts: number;
  expiresAt: string;
  consumedAt: string | null;
  createdAt: string;
}

const EPHEMERAL_OTP_SECRET = crypto.randomBytes(32);

function getOtpSecret(): Buffer {
  const configured = process.env.ADMIN_OTP_SECRET?.trim();
  if (configured && configured.length >= 16) {
    return Buffer.from(configured, 'utf8');
  }
  return EPHEMERAL_OTP_SECRET;
}

export function generateAdminOtpCode(): string {
  return String(crypto.randomInt(100_000, 1_000_000));
}

export function generateAdminOtpChallengeId(): string {
  return `otp_${crypto.randomBytes(12).toString('hex')}`;
}

export function computeOtpActionHash(input: {
  purpose: AdminOtpPurpose;
  uid?: string | null;
  deltaPaise?: number | null;
  orderId?: number | null;
  sessionId?: string | null;
}): string {
  let canonical = '';
  switch (input.purpose) {
    case 'add_funds':
      canonical = `add_funds|uid:${(input.uid || '').trim()}|paise:${Math.round(Number(input.deltaPaise || 0))}`;
      break;
    case 'refund_order':
      canonical = `refund_order|order:${Number(input.orderId || 0)}|paise:${Math.round(Number(input.deltaPaise || 0))}`;
      break;
    case 'verify_payment':
      canonical = `verify_payment|session:${(input.sessionId || '').trim()}`;
      break;
    case 'verify_all_payments':
      canonical = 'verify_all_payments|batch';
      break;
  }
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export function hashAdminOtpCode(input: {
  challengeId: string;
  code: string;
  actorEmail: string;
  purpose: AdminOtpPurpose;
  actionHash: string;
}): string {
  const payload = [
    input.challengeId,
    input.actorEmail.trim().toLowerCase(),
    input.purpose,
    input.actionHash,
    input.code.trim(),
  ].join('|');
  return crypto.createHmac('sha256', getOtpSecret()).update(payload).digest('hex');
}

export function timingSafeHexEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch {
    return false;
  }
}

export function isValidSixDigitOtp(raw: unknown): raw is string {
  return typeof raw === 'string' && /^\d{6}$/.test(raw.trim());
}

export function maskEmail(email: string): string {
  const clean = email.trim().toLowerCase();
  const atIdx = clean.indexOf('@');
  if (atIdx <= 0) return '***';
  const local = clean.slice(0, atIdx);
  const domain = clean.slice(atIdx + 1);
  const visible = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
  return `${visible}***@${domain}`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function isOtpEmailConfigured(): boolean {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const fromEmail = process.env.OTP_FROM_EMAIL?.trim();
  return Boolean(apiKey && fromEmail);
}

export async function sendAdminOtpEmail(input: {
  to: string;
  code: string;
  purpose: AdminOtpPurpose;
  actionSummary: string;
  actorRole: 'owner' | 'staff';
  expiresMinutes?: number;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const fromEmail = process.env.OTP_FROM_EMAIL?.trim();
  if (!apiKey || !fromEmail) {
    return { ok: false, error: 'OTP email provider is not configured.' };
  }

  const purposeTitle: Record<AdminOtpPurpose, string> = {
    add_funds: 'Add / Adjust Customer Funds',
    refund_order: 'Manual Order Credit / Refund',
    verify_payment: 'Verify Payment Session',
    verify_all_payments: 'Verify All Unpaid Payments',
  };
  const ttlMin = input.expiresMinutes ?? 5;
  const title = purposeTitle[input.purpose] || 'Admin Action';
  const roleLabel = input.actorRole === 'owner' ? 'Owner' : 'Admin';
  const subject = `Confirmation OTP: ${input.code} — ${title}`;
  const text = [
    `Your ${roleLabel} confirmation OTP is: ${input.code}`,
    '',
    `Action: ${title}`,
    `Details: ${input.actionSummary}`,
    `Expires in: ${ttlMin} minutes (single-use)`,
    '',
    'If you did not request this action, ignore this email and review your admin staff access immediately.',
  ].join('\n');

  const html = `
    <div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:480px;margin:0 auto;padding:24px;border:1px solid #e2e8f0;border-radius:12px;background:#ffffff;color:#0f172a;">
      <h2 style="margin:0 0 8px;font-size:18px;font-weight:700;">${escapeHtml(title)}</h2>
      <p style="margin:0 0 16px;font-size:13px;color:#475569;">Use this one-time ${escapeHtml(roleLabel)} confirmation code to complete your action:</p>
      <div style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:32px;font-weight:800;letter-spacing:6px;text-align:center;padding:16px;background:#f8fafc;border:1px solid #cbd5e1;border-radius:10px;color:#0f172a;margin:0 0 16px;">${escapeHtml(input.code)}</div>
      <p style="margin:0 0 8px;font-size:13px;color:#334155;"><strong>Details:</strong> ${escapeHtml(input.actionSummary)}</p>
      <p style="margin:0 0 16px;font-size:12px;color:#64748b;">This code expires in ${escapeHtml(String(ttlMin))} minutes and can only be used once for this exact action.</p>
      <hr style="border:none;border-top:1px solid #e2e8f0;margin:16px 0;" />
      <p style="margin:0;font-size:11px;color:#64748b;">If you did not request this verification code, do not share it and review your admin access immediately.</p>
    </div>
  `.trim();

  const fetchFn = input.fetchImpl ?? fetch;
  try {
    const response = await fetchFn('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: fromEmail,
        to: [input.to],
        subject,
        text,
        html,
      }),
    });
    if (!response.ok) {
      return { ok: false, error: 'Unable to send OTP email right now. Please try again.' };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: 'Unable to reach email service to deliver OTP.' };
  }
}

function sanitizeMailHeader(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

export function buildBase64UrlMimeEmail(input: {
  from?: string | null;
  to: string;
  subject: string;
  text: string;
  html: string;
}): string {
  const boundary = `otp_${crypto.randomBytes(8).toString('hex')}`;
  const safeTo = sanitizeMailHeader(input.to);
  const safeSubject = sanitizeMailHeader(input.subject);
  const lines: string[] = [];
  if (input.from && input.from.trim()) {
    lines.push(`From: ${sanitizeMailHeader(input.from)}`);
  }
  lines.push(`To: ${safeTo}`);
  lines.push(`Subject: =?UTF-8?B?${Buffer.from(safeSubject, 'utf8').toString('base64')}?=`);
  lines.push('MIME-Version: 1.0');
  lines.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);
  lines.push('');
  lines.push(`--${boundary}`);
  lines.push('Content-Type: text/plain; charset="UTF-8"');
  lines.push('Content-Transfer-Encoding: base64');
  lines.push('');
  lines.push(Buffer.from(input.text, 'utf8').toString('base64'));
  lines.push('');
  lines.push(`--${boundary}`);
  lines.push('Content-Type: text/html; charset="UTF-8"');
  lines.push('Content-Transfer-Encoding: base64');
  lines.push('');
  lines.push(Buffer.from(input.html, 'utf8').toString('base64'));
  lines.push('');
  lines.push(`--${boundary}--`);
  const raw = lines.join('\r\n');
  return Buffer.from(raw, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

export async function sendAdminOtpViaGmailApi(input: {
  accessToken: string;
  to: string;
  fromEmail?: string | null;
  code: string;
  purpose: AdminOtpPurpose;
  actionSummary: string;
  actorRole: 'owner' | 'staff';
  expiresMinutes?: number;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: true } | { ok: false; authError?: boolean; error: string }> {
  const token = input.accessToken.trim();
  if (!token || /[\s\r\n]/.test(token)) {
    return { ok: false, authError: true, error: 'Gmail permission token is invalid. Please reconnect Gmail.' };
  }

  const purposeTitle: Record<AdminOtpPurpose, string> = {
    add_funds: 'Add / Adjust Customer Funds',
    refund_order: 'Manual Order Credit / Refund',
    verify_payment: 'Verify Payment Session',
    verify_all_payments: 'Verify All Unpaid Payments',
  };
  const ttlMin = input.expiresMinutes ?? 5;
  const title = purposeTitle[input.purpose] || 'Admin Action';
  const roleLabel = input.actorRole === 'owner' ? 'Owner' : 'Admin';
  const subject = `Confirmation OTP: ${input.code} — ${title}`;
  const text = [
    `Your ${roleLabel} confirmation OTP is: ${input.code}`,
    '',
    `Action: ${title}`,
    `Details: ${input.actionSummary}`,
    `Expires in: ${ttlMin} minutes (single-use)`,
    '',
    'If you did not request this action, ignore this email and review your admin access immediately.',
  ].join('\n');

  const html = `
    <div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:480px;margin:0 auto;padding:24px;border:1px solid #e2e8f0;border-radius:12px;background:#ffffff;color:#0f172a;">
      <h2 style="margin:0 0 8px;font-size:18px;font-weight:700;">${escapeHtml(title)}</h2>
      <p style="margin:0 0 16px;font-size:13px;color:#475569;">Use this one-time ${escapeHtml(roleLabel)} confirmation code to complete your action:</p>
      <div style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:32px;font-weight:800;letter-spacing:6px;text-align:center;padding:16px;background:#f8fafc;border:1px solid #cbd5e1;border-radius:10px;color:#0f172a;margin:0 0 16px;">${escapeHtml(input.code)}</div>
      <p style="margin:0 0 8px;font-size:13px;color:#334155;"><strong>Details:</strong> ${escapeHtml(input.actionSummary)}</p>
      <p style="margin:0 0 16px;font-size:12px;color:#64748b;">This code expires in ${escapeHtml(String(ttlMin))} minutes and can only be used once for this exact action.</p>
      <hr style="border:none;border-top:1px solid #e2e8f0;margin:16px 0;" />
      <p style="margin:0;font-size:11px;color:#64748b;">If you did not request this verification code, do not share it and review your admin access immediately.</p>
    </div>
  `.trim();

  const raw = buildBase64UrlMimeEmail({
    from: input.fromEmail,
    to: input.to,
    subject,
    text,
    html,
  });

  const fetchFn = input.fetchImpl ?? fetch;
  try {
    const response = await fetchFn('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ raw }),
    });
    if (response.status === 401 || response.status === 403) {
      return {
        ok: false,
        authError: true,
        error: 'Gmail send permission expired or was denied. Please reconnect Gmail and try again.',
      };
    }
    if (!response.ok) {
      return { ok: false, error: 'Gmail could not send the confirmation OTP right now. Please try again.' };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: 'Unable to reach Gmail right now. Please check your connection and try again.' };
  }
}

export function buildOtpActionSummary(input: {
  purpose: AdminOtpPurpose;
  uid?: string | null;
  customerEmail?: string | null;
  deltaPaise?: number | null;
  orderId?: number | null;
  sessionId?: string | null;
}): string {
  const inr = input.deltaPaise !== undefined && input.deltaPaise !== null
    ? `₹${(Math.abs(input.deltaPaise) / 100).toFixed(2)}`
    : '';
  switch (input.purpose) {
    case 'add_funds': {
      const verb = Number(input.deltaPaise || 0) >= 0 ? 'Add' : 'Deduct';
      const target = input.customerEmail ? `${input.customerEmail} (${input.uid})` : String(input.uid || '');
      return `${verb} ${inr} ${Number(input.deltaPaise || 0) >= 0 ? 'to' : 'from'} ${target}`;
    }
    case 'refund_order':
      return `Credit ${inr} for Order #${input.orderId}`;
    case 'verify_payment':
      return `Verify QR payment session ${input.sessionId}`;
    case 'verify_all_payments':
      return 'Verify all unpaid FamGateway QR sessions';
  }
}
