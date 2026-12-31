import type {
  CurrencyCode,
  OrderStatus,
  PlatformKey,
  ProviderCurrency,
  PublicSmmService,
  SmmOrder,
  SmmService,
  SupportTicket,
} from '../types/smm';

export const CURRENCY_RATES: Record<CurrencyCode, { symbol: string; rate: number; label: string }> = {
  INR: { symbol: '₹', rate: 1, label: 'INR ₹' },
  USD: { symbol: '$', rate: 0.0119, label: 'USD $' },
  EUR: { symbol: '€', rate: 0.011, label: 'EUR €' },
  GBP: { symbol: '£', rate: 0.0094, label: 'GBP £' },
  PKR: { symbol: '₨', rate: 3.31, label: 'PKR ₨' },
  AED: { symbol: 'AED ', rate: 0.0437, label: 'AED' },
  SAR: { symbol: 'SAR ', rate: 0.0446, label: 'SAR' },
  BDT: { symbol: '৳', rate: 1.42, label: 'BDT ৳' },
  NPR: { symbol: 'रू ', rate: 1.6, label: 'NPR' },
  CAD: { symbol: 'C$', rate: 0.0166, label: 'CAD C$' },
  AUD: { symbol: 'A$', rate: 0.0183, label: 'AUD A$' },
  SGD: { symbol: 'S$', rate: 0.016, label: 'SGD S$' },
  MYR: { symbol: 'RM ', rate: 0.0525, label: 'MYR RM' },
  IDR: { symbol: 'Rp ', rate: 190, label: 'IDR Rp' },
  TRY: { symbol: '₺', rate: 0.42, label: 'TRY ₺' },
  BRL: { symbol: 'R$', rate: 0.069, label: 'BRL R$' },
  NGN: { symbol: '₦', rate: 18.5, label: 'NGN ₦' },
};

export function convertCurrency(amountInr: number, currency: CurrencyCode): number {
  const safe = Number.isFinite(amountInr) ? amountInr : 0;
  const cfg = CURRENCY_RATES[currency] ?? CURRENCY_RATES.INR;
  return safe * cfg.rate;
}

export function formatCurrency(amountInr: number, currency: CurrencyCode, decimals?: number): string {
  const cfg = CURRENCY_RATES[currency] ?? CURRENCY_RATES.INR;
  const converted = convertCurrency(amountInr, currency);
  const precision =
    decimals !== undefined
      ? decimals
      : converted < 1 && converted > 0
        ? currency === 'INR'
          ? 2
          : 4
        : currency === 'IDR'
          ? 0
          : 2;

  const formatted = converted.toLocaleString(currency === 'INR' ? 'en-IN' : 'en-US', {
    minimumFractionDigits: precision,
    maximumFractionDigits: precision,
  });

  return `${cfg.symbol}${formatted}`;
}

export function formatCurrencyParts(
  amountInr: number,
  currency: CurrencyCode,
  decimals?: number
): { symbol: string; number: string; full: string } {
  const cfg = CURRENCY_RATES[currency] ?? CURRENCY_RATES.INR;
  const converted = convertCurrency(amountInr, currency);
  const precision =
    decimals !== undefined
      ? decimals
      : converted < 1 && converted > 0
        ? currency === 'INR'
          ? 2
          : 4
        : currency === 'IDR'
          ? 0
          : 2;

  const formatted = converted.toLocaleString(currency === 'INR' ? 'en-IN' : 'en-US', {
    minimumFractionDigits: precision,
    maximumFractionDigits: precision,
  });

  return { symbol: cfg.symbol, number: formatted, full: `${cfg.symbol}${formatted}` };
}

export function calculateOrderCharge(ratePer1kInr: number, quantity: number, runs = 1): number {
  if (!Number.isFinite(ratePer1kInr) || !Number.isFinite(quantity) || quantity <= 0) {
    return 0;
  }
  const safeRuns = Number.isFinite(runs) && runs > 0 ? Math.floor(runs) : 1;
  const total = (ratePer1kInr / 1000) * quantity * safeRuns;
  return Math.round(total * 10000) / 10000;
}

export function calculateMinimumOrderCost(ratePer1kInr: number, minQuantity: number): number {
  if (!Number.isFinite(ratePer1kInr) || ratePer1kInr <= 0) {
    return 0;
  }
  if (!Number.isFinite(minQuantity) || minQuantity <= 0) {
    return 0;
  }
  return calculateOrderCharge(ratePer1kInr, minQuantity, 1);
}

export const LAUNCH_DISCOUNT_PERCENT = 50;

export function calculateCompareAtOriginalPrice(
  discountedPriceInr: number,
  discountPercent = LAUNCH_DISCOUNT_PERCENT
): number {
  if (!Number.isFinite(discountedPriceInr) || discountedPriceInr <= 0) {
    return 0;
  }
  const safeDiscount = Number.isFinite(discountPercent)
    ? Math.max(0, Math.min(95, discountPercent))
    : LAUNCH_DISCOUNT_PERCENT;
  const multiplier = 1 / (1 - safeDiscount / 100);
  return Math.round(discountedPriceInr * multiplier * 10000) / 10000;
}

export function getServicePricingSummary(
  svc: Pick<PublicSmmService, 'ratePer1kInr' | 'min'>,
  discountPercent = LAUNCH_DISCOUNT_PERCENT
): {
  discountPercent: number;
  minOrderPriceInr: number;
  originalMinOrderPriceInr: number;
  ratePer1kInr: number;
  originalRatePer1kInr: number;
} {
  const minOrderPriceInr = calculateMinimumOrderCost(svc.ratePer1kInr, svc.min);
  return {
    discountPercent,
    minOrderPriceInr,
    originalMinOrderPriceInr: calculateCompareAtOriginalPrice(minOrderPriceInr, discountPercent),
    ratePer1kInr: svc.ratePer1kInr,
    originalRatePer1kInr: calculateCompareAtOriginalPrice(svc.ratePer1kInr, discountPercent),
  };
}

export function orderChargeInrToPaise(chargeInr: number): number {
  if (!Number.isFinite(chargeInr) || chargeInr <= 0) return 0;
  return Math.max(1, Math.round(chargeInr * 100));
}

export function toPublicService(service: SmmService): PublicSmmService {
  const {
    providerName: _providerName,
    providerCurrency: _providerCurrency,
    providerServiceId: _providerServiceId,
    providerRatePer1kInr: _providerRatePer1kInr,
    markupPercent: _markupPercent,
    autoBatchEnabled: _autoBatchEnabled,
    batchSize: _batchSize,
    batchIntervalMinutes: _batchIntervalMinutes,
    batchJitterPercent: _batchJitterPercent,
    batchMinQuantity,
    ...publicFields
  } = service;
  const curveMinQty =
    typeof batchMinQuantity === 'number' && Number.isFinite(batchMinQuantity) && batchMinQuantity > 0
      ? Math.max(1, Math.min(publicFields.min, Math.floor(batchMinQuantity)))
      : publicFields.min;
  return { ...publicFields, cancel: false, curveMinQty };
}

export function toCustomerSafeOrder(order: SmmOrder): SmmOrder {
  const {
    customerEmail: _customerEmail,
    providerName: _providerName,
    providerCurrency: _providerCurrency,
    exchangeRateToInr: _exchangeRateToInr,
    providerCostRaw: _providerCostRaw,
    providerServiceId: _providerServiceId,
    providerOrderId: _providerOrderId,
    dispatchStatus: _dispatchStatus,
    providerCostInr: _providerCostInr,
    profitInr: _profitInr,
    batchSummary: _batchSummary,
    ...customerSafe
  } = order;
  if (customerSafe.status === 'Completed') {
    return {
      ...customerSafe,
      remains: 0,
      completedQuantity: Math.max(0, Math.floor(customerSafe.quantity)),
    };
  }
  if (customerSafe.status !== 'Partial' && customerSafe.quantity > 0 && customerSafe.remains === 0) {
    return {
      ...customerSafe,
      remains: Math.max(0, Math.floor(customerSafe.quantity)),
      completedQuantity: 0,
    };
  }
  return customerSafe;
}

export interface ResellerEconomicsInput {
  quantity: number;
  retailRatePer1kInr: number;
  wholesaleRatePer1k: number;
  providerCurrency: ProviderCurrency;
  exchangeRateToInr?: number;
}

export interface ResellerEconomicsResult {
  customerChargePaise: number;
  providerCostPaise: number;
  grossMarginPaise: number;
  customerChargeInr: number;
  providerCostInr: number;
  grossMarginInr: number;
  providerCostRaw: number;
  exchangeRateToInr: number;
}

export function calculateResellerEconomics(input: ResellerEconomicsInput): ResellerEconomicsResult {
  const qty = Number.isFinite(input.quantity) && input.quantity > 0 ? Math.floor(input.quantity) : 0;
  const fx =
    input.providerCurrency === 'INR'
      ? 1
      : Number.isFinite(input.exchangeRateToInr) && (input.exchangeRateToInr ?? 0) > 0
        ? Number(input.exchangeRateToInr)
        : input.providerCurrency === 'EUR'
          ? 91
          : 84;
  const retailRate = Number.isFinite(input.retailRatePer1kInr) && input.retailRatePer1kInr > 0 ? input.retailRatePer1kInr : 0;
  const wholesaleRate = Number.isFinite(input.wholesaleRatePer1k) && input.wholesaleRatePer1k > 0 ? input.wholesaleRatePer1k : 0;

  const customerChargePaise = qty > 0 && retailRate > 0 ? Math.max(1, Math.round((qty / 1000) * retailRate * 100)) : 0;
  const providerCostRaw = qty > 0 && wholesaleRate > 0 ? Math.round(((qty / 1000) * wholesaleRate) * 1_000_000) / 1_000_000 : 0;
  const providerCostPaise = qty > 0 && wholesaleRate > 0 ? Math.max(0, Math.round(providerCostRaw * fx * 100)) : 0;
  const grossMarginPaise = customerChargePaise - providerCostPaise;

  return {
    customerChargePaise,
    providerCostPaise,
    grossMarginPaise,
    customerChargeInr: customerChargePaise / 100,
    providerCostInr: providerCostPaise / 100,
    grossMarginInr: grossMarginPaise / 100,
    providerCostRaw,
    exchangeRateToInr: fx,
  };
}

export function calculateOrderProgress(input: {
  quantity: number;
  remains: number;
  status: OrderStatus;
  dispatchStatus?: SmmOrder['dispatchStatus'];
}): { completedQuantity: number | null; remainingQuantity: number; progressPercent: number | null; reliable: boolean } {
  const qty = Number.isFinite(input.quantity) && input.quantity > 0 ? Math.floor(input.quantity) : 0;
  const rawRem = Number.isFinite(input.remains) && input.remains >= 0 ? Math.floor(input.remains) : qty;
  const clampedRem = qty > 0 ? Math.min(qty, rawRem) : 0;

  if (input.status === 'Completed') {
    return { completedQuantity: qty, remainingQuantity: 0, progressPercent: 100, reliable: true };
  }
  if (input.status === 'Failed' || input.status === 'Cancelled') {
    const completed =
      input.dispatchStatus === 'synced' && clampedRem < qty && clampedRem > 0 ? qty - clampedRem : null;
    return {
      completedQuantity: completed,
      remainingQuantity: completed !== null ? clampedRem : qty,
      progressPercent: completed !== null && qty > 0 ? Math.round((completed / qty) * 100) : null,
      reliable: completed !== null,
    };
  }
  if (qty <= 0) {
    return { completedQuantity: null, remainingQuantity: 0, progressPercent: null, reliable: false };
  }
  if (clampedRem === 0) {
    return {
      completedQuantity: null,
      remainingQuantity: qty,
      progressPercent: null,
      reliable: false,
    };
  }
  if (input.status === 'Pending' && clampedRem === qty) {
    return { completedQuantity: 0, remainingQuantity: qty, progressPercent: 0, reliable: true };
  }
  const completed = Math.max(0, qty - clampedRem);
  const progressPercent = Math.max(0, Math.min(100, Math.round((completed / qty) * 100)));
  return { completedQuantity: completed, remainingQuantity: clampedRem, progressPercent, reliable: true };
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

export const MIN_ORDER_FLOOR = 5;

export function getEffectiveMinQuantity(service: Pick<SmmService, 'min'> | undefined): number {
  const raw = Number(service?.min ?? MIN_ORDER_FLOOR);
  if (!Number.isFinite(raw) || raw < MIN_ORDER_FLOOR) return MIN_ORDER_FLOOR;
  return Math.ceil(raw);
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

  const effectiveMin = getEffectiveMinQuantity(service);
  if (!Number.isFinite(quantity) || !Number.isInteger(quantity) || quantity <= 0) {
    return {
      valid: false,
      error: `Quantity must be a whole number of at least ${effectiveMin.toLocaleString()}.`,
    };
  }
  if (quantity < effectiveMin) {
    return {
      valid: false,
      error: `Minimum order for this service is ${effectiveMin.toLocaleString()}. Please enter ${effectiveMin.toLocaleString()} or more.`,
    };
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

    const effectiveMin = getEffectiveMinQuantity(svc);
    if (!Number.isInteger(quantity) || quantity < effectiveMin || quantity > svc.max) {
      return {
        lineNumber: idx + 1,
        serviceId,
        link,
        quantity,
        chargeInr: 0,
        serviceName: svc.name,
        error: `Minimum order is ${effectiveMin.toLocaleString()} (max ${svc.max.toLocaleString()}).`,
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

export function maskApiKey(apiKey: string): string {
  const trimmed = (apiKey || '').trim();
  if (!trimmed) return '••••••••••••••••••••••••••••••••';
  if (trimmed.startsWith('psm_live_')) {
    return `psm_live_${'•'.repeat(24)}`;
  }
  return '•'.repeat(Math.max(16, Math.min(32, trimmed.length)));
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

export type TicketTabBucket = 'open' | 'resolved' | 'history';

export function classifyTicketBucket(status: SupportTicket['status']): TicketTabBucket {
  if (status === 'Closed') return 'history';
  if (status === 'Resolved') return 'resolved';
  return 'open';
}

export function filterTicketsByBucket<T extends Pick<SupportTicket, 'status'>>(
  tickets: readonly T[],
  bucket: TicketTabBucket
): T[] {
  return tickets.filter((ticket) => classifyTicketBucket(ticket.status) === bucket);
}

export function countTicketsByBucket(
  tickets: readonly Pick<SupportTicket, 'status'>[]
): Record<TicketTabBucket, number> {
  let open = 0;
  let resolved = 0;
  let history = 0;
  for (const ticket of tickets) {
    const bucket = classifyTicketBucket(ticket.status);
    if (bucket === 'open') open += 1;
    else if (bucket === 'resolved') resolved += 1;
    else history += 1;
  }
  return { open, resolved, history };
}

export function getLowestStarterPriceInr(
  services: readonly Pick<PublicSmmService, 'ratePer1kInr' | 'min'>[],
  fallback = 0.5
): number {
  let lowest = Number.POSITIVE_INFINITY;
  for (const svc of services) {
    const minCost = calculateMinimumOrderCost(svc.ratePer1kInr, svc.min);
    if (minCost > 0 && minCost < lowest) {
      lowest = minCost;
    }
  }
  return Number.isFinite(lowest) ? lowest : fallback;
}


