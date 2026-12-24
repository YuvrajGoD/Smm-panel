import type { CurrencyCode, PlatformKey, SmmService } from '../types/smm';

export const CURRENCY_RATES: Record<CurrencyCode, { symbol: string; rate: number; label: string }> = {
  INR: { symbol: '₹', rate: 1, label: 'INR ₹' },
  USD: { symbol: '$', rate: 0.0119, label: 'USD $' },
  EUR: { symbol: '€', rate: 0.011, label: 'EUR €' },
  PKR: { symbol: '₨', rate: 3.31, label: 'PKR ₨' },
};

export function convertCurrency(amountInr: number, currency: CurrencyCode): number {
  const safe = Number.isFinite(amountInr) ? amountInr : 0;
  return safe * CURRENCY_RATES[currency].rate;
}

export function formatCurrency(amountInr: number, currency: CurrencyCode, decimals?: number): string {
  const cfg = CURRENCY_RATES[currency];
  const converted = convertCurrency(amountInr, currency);
  const precision =
    decimals !== undefined
      ? decimals
      : converted < 1 && converted > 0
        ? currency === 'INR'
          ? 2
          : 4
        : 2;

  const formatted = converted.toLocaleString(currency === 'INR' ? 'en-IN' : 'en-US', {
    minimumFractionDigits: precision,
    maximumFractionDigits: precision,
  });

  return `${cfg.symbol}${formatted}`;
}

export function calculateOrderCharge(ratePer1kInr: number, quantity: number, runs = 1): number {
  if (!Number.isFinite(ratePer1kInr) || !Number.isFinite(quantity) || quantity <= 0) {
    return 0;
  }
  const safeRuns = Number.isFinite(runs) && runs > 0 ? Math.floor(runs) : 1;
  const total = (ratePer1kInr / 1000) * quantity * safeRuns;
  return Math.round(total * 10000) / 10000;
}

export function orderChargeInrToPaise(chargeInr: number): number {
  if (!Number.isFinite(chargeInr) || chargeInr <= 0) return 0;
  return Math.max(1, Math.round(chargeInr * 100));
}

export type ServiceSortKey = 'default' | 'price_asc' | 'price_desc' | 'min_asc' | 'max_desc';

export interface ServiceFilterOptions {
  platform?: PlatformKey;
  category?: string;
  search?: string;
  refillOnly?: boolean;
  cancelOnly?: boolean;
  sort?: ServiceSortKey;
}

export function filterAndSortServices(
  services: SmmService[],
  options: ServiceFilterOptions
): SmmService[] {
  const {
    platform = 'All',
    category = 'All Categories',
    search = '',
    refillOnly = false,
    cancelOnly = false,
    sort = 'default',
  } = options;

  const query = search.trim().toLowerCase();

  const filtered = services.filter((svc) => {
    if (platform !== 'All' && svc.platform !== platform) return false;
    if (category && category !== 'All Categories' && svc.category !== category) return false;
    if (refillOnly && !svc.refill) return false;
    if (cancelOnly && !svc.cancel) return false;
    if (query) {
      const hay = `${svc.id} ${svc.name} ${svc.category} ${svc.platform}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  const sorted = [...filtered];
  switch (sort) {
    case 'price_asc':
      sorted.sort((a, b) => a.ratePer1kInr - b.ratePer1kInr);
      break;
    case 'price_desc':
      sorted.sort((a, b) => b.ratePer1kInr - a.ratePer1kInr);
      break;
    case 'min_asc':
      sorted.sort((a, b) => a.min - b.min);
      break;
    case 'max_desc':
      sorted.sort((a, b) => b.max - a.max);
      break;
    default:
      break;
  }

  return sorted;
}

export interface ValidationResult {
  valid: boolean;
  error?: string;
  chargeInr?: number;
}

export function validateNewOrder(
  service: SmmService | undefined,
  link: string,
  quantity: number,
  userBalanceInr: number,
  isDripFeed = false,
  runs = 1
): ValidationResult {
  if (!service) {
    return { valid: false, error: 'Please select a valid service.' };
  }

  const trimmedLink = link.trim();
  if (!trimmedLink) {
    return { valid: false, error: 'Please enter a target URL or username.' };
  }
  if (trimmedLink.length > 512 || /[\u0000-\u001f\u007f\s]/.test(trimmedLink)) {
    return { valid: false, error: 'Target link contains invalid characters or exceeds 512 characters.' };
  }
  if (!/^https?:\/\/[^\s/$.?#].\S*$|^@[A-Za-z0-9._]{2,64}$/i.test(trimmedLink)) {
    return { valid: false, error: 'Link must start with https://, http://, or @username.' };
  }

  if (!Number.isFinite(quantity) || !Number.isInteger(quantity) || quantity <= 0) {
    return { valid: false, error: 'Quantity must be a positive whole number.' };
  }
  if (quantity < service.min) {
    return { valid: false, error: `Minimum quantity for this service is ${service.min.toLocaleString()}.` };
  }
  if (quantity > service.max) {
    return { valid: false, error: `Maximum quantity for this service is ${service.max.toLocaleString()}.` };
  }

  const effectiveRuns = isDripFeed ? Math.floor(runs) : 1;
  if (isDripFeed && (!Number.isFinite(effectiveRuns) || effectiveRuns < 2 || effectiveRuns > 100)) {
    return { valid: false, error: 'Drip-feed runs must be between 2 and 100.' };
  }

  const chargeInr = calculateOrderCharge(service.ratePer1kInr, quantity, effectiveRuns);
  if (chargeInr > userBalanceInr) {
    return {
      valid: false,
      error: 'Insufficient account balance. Please add funds to complete this order.',
      chargeInr,
    };
  }

  return { valid: true, chargeInr };
}

export interface MassOrderParsedLine {
  lineNumber: number;
  serviceId: number;
  link: string;
  quantity: number;
  chargeInr: number;
  serviceName?: string;
  error?: string;
}

export function parseMassOrderLines(
  rawText: string,
  services: SmmService[]
): { lines: MassOrderParsedLine[]; totalChargeInr: number; validCount: number; errorCount: number } {
  const byId = new Map<number, SmmService>();
  for (const s of services) byId.set(s.id, s);

  const rows = rawText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const lines: MassOrderParsedLine[] = rows.map((row, idx) => {
    const parts = row.split('|').map((p) => p.trim());
    if (parts.length !== 3) {
      return {
        lineNumber: idx + 1,
        serviceId: 0,
        link: '',
        quantity: 0,
        chargeInr: 0,
        error: 'Expected format: service_id | link | quantity',
      };
    }

    const serviceId = Number(parts[0]);
    const link = parts[1];
    const quantity = Number(parts[2]);
    const svc = byId.get(serviceId);

    if (!svc) {
      return {
        lineNumber: idx + 1,
        serviceId,
        link,
        quantity,
        chargeInr: 0,
        error: `Service ID #${parts[0]} not found.`,
      };
    }

    if (!/^https?:\/\/\S+|^@[A-Za-z0-9._]{2,}/i.test(link)) {
      return {
        lineNumber: idx + 1,
        serviceId,
        link,
        quantity,
        chargeInr: 0,
        serviceName: svc.name,
        error: 'Invalid target link format.',
      };
    }

    if (!Number.isInteger(quantity) || quantity < svc.min || quantity > svc.max) {
      return {
        lineNumber: idx + 1,
        serviceId,
        link,
        quantity,
        chargeInr: 0,
        serviceName: svc.name,
        error: `Quantity must be between ${svc.min.toLocaleString()} and ${svc.max.toLocaleString()}.`,
      };
    }

    const chargeInr = calculateOrderCharge(svc.ratePer1kInr, quantity);
    return {
      lineNumber: idx + 1,
      serviceId,
      link,
      quantity,
      chargeInr,
      serviceName: svc.name,
    };
  });

  const validLines = lines.filter((l) => !l.error);
  const totalChargeInr = Math.round(validLines.reduce((acc, l) => acc + l.chargeInr, 0) * 10000) / 10000;

  return {
    lines,
    totalChargeInr,
    validCount: validLines.length,
    errorCount: lines.length - validLines.length,
  };
}

export interface SignupFormInput {
  username: string;
  email: string;
  whatsapp: string;
  firstName: string;
  lastName: string;
  password: string;
  confirmPassword: string;
}

export function validateSignupForm(form: SignupFormInput): Record<string, string> {
  const errors: Record<string, string> = {};
  if (form.username.trim().length < 3 || !/^[a-zA-Z0-9._-]+$/.test(form.username.trim())) {
    errors.username = 'Username must be at least 3 characters (letters, numbers, . _ -).';
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) {
    errors.email = 'Please enter a valid email address.';
  }
  const digits = form.whatsapp.replace(/\D/g, '');
  if (digits.length < 8 || digits.length > 15) {
    errors.whatsapp = 'Enter a valid WhatsApp number (8–15 digits).';
  }
  if (form.password.length < 6) {
    errors.password = 'Password must be at least 6 characters.';
  }
  if (form.confirmPassword !== form.password) {
    errors.confirmPassword = 'Passwords do not match.';
  }
  return errors;
}

export function generateApiKey(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `psm_live_${hex}`;
}

export function normalizePath(path: string): string {
  if (!path) return '/';
  const cleaned = path.split('?')[0].split('#')[0].replace(/\/+$/, '');
  return cleaned === '' ? '/' : cleaned;
}

export function groupServicesByCategory(services: SmmService[]): { category: string; platform: SmmService['platform']; items: SmmService[] }[] {
  const map = new Map<string, { category: string; platform: SmmService['platform']; items: SmmService[] }>();
  for (const svc of services) {
    const existing = map.get(svc.category);
    if (existing) {
      existing.items.push(svc);
    } else {
      map.set(svc.category, { category: svc.category, platform: svc.platform, items: [svc] });
    }
  }
  return Array.from(map.values());
}
