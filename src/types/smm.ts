import type { DeliveryCurveKey } from '../utils/batchPlanner';

export type CurrencyCode =
  | 'INR'
  | 'USD'
  | 'EUR'
  | 'PKR'
  | 'GBP'
  | 'AED'
  | 'SAR'
  | 'BDT'
  | 'NPR'
  | 'CAD'
  | 'AUD'
  | 'SGD'
  | 'MYR'
  | 'IDR'
  | 'TRY'
  | 'BRL'
  | 'NGN';

export type PlatformKey =
  | 'All'
  | 'Instagram'
  | 'YouTube'
  | 'TikTok'
  | 'Telegram'
  | 'Facebook'
  | 'Twitter / X'
  | 'Spotify'
  | 'LinkedIn'
  | 'WhatsApp'
  | 'Website Traffic'
  | 'Snapchat'
  | 'Discord'
  | 'Reddit'
  | 'Pinterest'
  | 'Other';

export type ServiceKind = 'ad_campaign' | 'traffic' | 'legacy_restricted';
export type ProviderCurrency = 'INR' | 'USD' | 'EUR';

export interface SmmService {
  id: number;
  platform: Exclude<PlatformKey, 'All'>;
  category: string;
  name: string;
  type: 'Default' | 'Custom Comments' | 'Drip-feed';
  ratePer1kInr: number;
  min: number;
  max: number;
  avgTime: string;
  startTime: string;
  speed: string;
  refill: boolean;
  refillLabel: string;
  cancel: boolean;
  dropRate: string;
  description: string;
  featured?: boolean;
  rating?: number;
  reviewsCount?: string;
  serviceKind?: ServiceKind;
  isActive?: boolean;
  providerName?: string;
  providerCurrency?: ProviderCurrency;
  providerServiceId?: number | null;
  providerRatePer1kInr?: number;
  markupPercent?: number;
  autoBatchEnabled?: boolean;
  batchSize?: number | null;
  batchIntervalMinutes?: number | null;
  batchJitterPercent?: number;
  /** Optional minimum wave size if upstream provider accepts smaller batches than storefront min */
  batchMinQuantity?: number | null;
  /** Customer-safe derived minimum wave size used purely for curve chart previews */
  curveMinQty?: number;
}

export type PublicSmmService = Omit<
  SmmService,
  | 'providerName'
  | 'providerCurrency'
  | 'providerServiceId'
  | 'providerRatePer1kInr'
  | 'markupPercent'
  | 'autoBatchEnabled'
  | 'batchSize'
  | 'batchIntervalMinutes'
  | 'batchJitterPercent'
  | 'batchMinQuantity'
>;

export type OrderStatus =
  | 'Pending'
  | 'In Progress'
  | 'Processing'
  | 'Completed'
  | 'Partial'
  | 'Cancelled'
  | 'Failed';

export type OrderDispatchStatus =
  | 'pending_dispatch'
  | 'dispatched'
  | 'dispatch_failed'
  | 'synced'
  | 'manual';

export interface OrderStatusHistoryItem {
  id: number;
  orderId: number;
  previousStatus: string | null;
  nextStatus: string;
  source: 'customer_order' | 'provider_dispatch' | 'provider_sync' | 'cron_sync' | 'admin' | 'admin_update';
  note: string;
  createdAt: string;
}

export type OrderBatchStatus =
  | 'scheduled'
  | 'dispatching'
  | 'dispatched'
  | 'completed'
  | 'partial'
  | 'failed'
  | 'cancelled';

export interface OrderBatchRecord {
  batchId: number;
  orderId: number;
  batchIndex: number;
  totalBatches: number;
  quantity: number;
  scheduledAt: string;
  status: OrderBatchStatus;
  providerOrderId?: string | null;
  providerRawStatus?: string | null;
  remains: number;
  completedQuantity: number;
  providerCostPaise: number;
  attempts: number;
  lastError?: string | null;
  dispatchedAt?: string | null;
  syncedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CustomerOrderGraphPoint {
  waveIndex: number;
  totalWaves: number;
  targetQuantity: number;
  cumulativeTarget: number;
  completedQuantity: number;
  cumulativeCompleted: number;
  scheduledAt: string;
  offsetMinutes: number;
  status: 'scheduled' | 'delivering' | 'completed' | 'partial' | 'failed' | 'cancelled';
}

export interface SmmOrder {
  id: number;
  uid?: string;
  customerEmail?: string | null;
  serviceId: number;
  serviceName: string;
  platform: Exclude<PlatformKey, 'All'>;
  link: string;
  quantity: number;
  chargeInr: number;
  startCount: number;
  remains: number;
  completedQuantity?: number;
  status: OrderStatus;
  createdAt: string;
  dripFeed?: {
    runs: number;
    intervalMinutes: number;
  };
  refillRequested?: boolean;
  refillAllowed: boolean;
  cancelAllowed: boolean;
  providerName?: string;
  providerCurrency?: ProviderCurrency;
  exchangeRateToInr?: number;
  providerCostRaw?: number;
  providerServiceId?: number | null;
  providerOrderId?: string | null;
  dispatchStatus?: OrderDispatchStatus;
  providerCostInr?: number;
  profitInr?: number;
  failureReason?: string | null;
  estimatedCompletion?: string | null;
  providerRawStatus?: string | null;
  lastSyncError?: string | null;
  syncAttempts?: number;
  lastSyncedAt?: string | null;
  deliveryCurve?: DeliveryCurveKey | null;
  batchSummary?: {
    totalBatches: number;
    scheduled: number;
    dispatched: number;
    completed: number;
    failed: number;
    cancelled: number;
    nextScheduledAt?: string | null;
  } | null;
}

export interface WalletTransactionEntry {
  txId: string;
  txType: string;
  deltaInr: number;
  balanceAfterInr: number;
  referenceId: string;
  description: string;
  createdAt: string;
}

export interface ManualAdjustmentRecord {
  adjustmentId: string;
  idempotencyKey: string;
  uid: string;
  orderId?: number | null;
  ticketId?: number | null;
  deltaInr: number;
  reason: string;
  actorEmail: string;
  txId: string;
  createdAt: string;
}

export type BusinessExpenseCategory = 'gateway_fee' | 'provider_topup' | 'operating_expense' | 'other';

export interface BusinessExpenseRecord {
  id: number;
  category: BusinessExpenseCategory;
  amountInr: number;
  description: string;
  referenceId?: string | null;
  recordedBy: string;
  createdAt: string;
}

export interface OrderNotification {
  id: number;
  orderId?: number | null;
  kind:
    | 'dispatch_failed_refunded'
    | 'partial_refunded'
    | 'order_completed'
    | 'ticket_replied'
    | 'order_failed'
    | 'order_partial'
    | 'order_cancelled'
    | 'manual_adjustment';
  message: string;
  isRead: boolean;
  createdAt: string;
}

export interface ContactInquiry {
  id: number;
  name: string;
  email: string;
  message: string;
  uid?: string | null;
  status: 'New' | 'Reviewed' | 'Replied' | 'Closed';
  adminNote?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminStaffMember {
  email: string;
  role: 'owner' | 'staff';
  active: boolean;
  otpEmail?: string | null;
  permissions?: import('../utils/adminPermissions').AdminPermission[] | null;
  addedBy: string;
  createdAt: string;
}

export interface AdminAuditLog {
  id: number;
  actorEmail: string;
  action: string;
  targetType: string;
  targetId: string;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface AdminCustomerSummary {
  uid: string;
  email?: string | null;
  balanceInr: number;
  spentInr: number;
  totalOrders: number;
  ledgerCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface AdminPaymentSessionRow {
  sessionId: string;
  uid: string;
  email: string;
  mode: string;
  externalOrderId?: string | null;
  payableAmountInr?: number;
  amountInr: number;
  bonusInr: number;
  totalCreditInr: number;
  status: string;
  paymentRef?: string | null;
  createdAt: string;
  creditedAt?: string | null;
}

export interface AdminPaymentLedgerRow {
  transactionId: string;
  uid: string;
  sessionId: string;
  gatewayOrderId: string;
  transactionReference: string;
  verifiedAmountInr: number;
  bonusInr: number;
  totalCreditInr: number;
  source: 'webhook' | 'poll';
  verifiedAt: string;
}

export interface PaymentTelemetrySummary {
  webhookCreditCount: number;
  lastWebhookCreditAt: string | null;
  pollCreditCount: number;
  lastPollCreditAt: string | null;
}

export interface GatewayHealthDiagnostics {
  checkedAt: string;
  gateway: {
    configured: boolean;
    reachable: boolean;
    apiKeyAccepted: boolean;
    httpStatus: number | null;
    latencyMs: number;
    message: string;
  };
  webhook: {
    url: string;
    signatureVerified: boolean;
    rawBodyChecked: boolean;
    dbLookupOk: boolean;
    reachable: boolean;
    httpStatus: number | null;
    latencyMs: number;
    message: string;
  };
  telemetry: PaymentTelemetrySummary;
}

export interface AdminOrderLookupResult {
  externalOrderId: string;
  gatewayOk: boolean;
  gatewayHttpStatus: number | null;
  gatewayRawStatus: string;
  isPaid: boolean;
  isPending: boolean;
  isExpired: boolean;
  isFailed: boolean;
  paidAmountInr: number | null;
  paymentRef: string | null;
  returnedOrderId: string | null;
  message: string;
  matchedSession: AdminPaymentSessionRow | null;
}

export interface WalletDeposit {
  id: string;
  method:
    | 'FamGateway (UPI QR)'
    | 'Razorpay (UPI / Card / QR)'
    | 'UPI / Paytm QR'
    | 'PhonePe / GPay'
    | 'Binance Pay / USDT'
    | 'Debit / Credit Card'
    | 'JazzCash / Easypaisa';
  amountInr: number;
  bonusInr: number;
  reference: string;
  status: 'Completed' | 'Pending';
  createdAt: string;
}

export type SupportTicketCategory =
  | 'Order not starting'
  | 'Order delayed'
  | 'Order partially completed'
  | 'Order marked completed but issue remains'
  | 'Incorrect order information'
  | 'Payment or wallet issue'
  | 'Order Delay'
  | 'Incorrect Status'
  | 'Partial Delivery'
  | 'Payment Issue'
  | 'Cancellation Request'
  | 'Refund Review'
  | 'Other'
  | 'Order Issue'
  | 'Refill Request'
  | 'Payment / Deposit'
  | 'API Support'
  | 'Child Panel';

export type SupportTicketStatus =
  | 'Open'
  | 'Under Review'
  | 'Awaiting Customer'
  | 'Resolved'
  | 'Closed'
  | 'Answered';

export interface SupportTicket {
  id: number;
  subject: string;
  orderId?: string;
  category: SupportTicketCategory;
  status: SupportTicketStatus;
  updatedAt: string;
  isLocked?: boolean;
  lockedAt?: string | null;
  closedBy?: 'customer' | 'admin' | null;
  customerSeenClosedAt?: string | null;
  messages: {
    sender: 'user' | 'support';
    text: string;
    time: string;
  }[];
  internalNotes?: {
    actorEmail: string;
    text: string;
    time: string;
  }[];
}

export interface UserAccount {
  uid?: string;
  username: string;
  email: string;
  firstName: string;
  lastName: string;
  whatsapp: string;
  photoURL?: string;
  authProvider?: 'google' | 'local';
  balanceInr: number;
  spentMonthInr: number;
  totalOrders: number;
  apiKey: string;
  tier: 'Reseller' | 'Agency VIP' | 'Direct Node';
}

export interface BlogArticle {
  slug: string;
  title: string;
  excerpt: string;
  category: 'Instagram' | 'YouTube' | 'Telegram' | 'Reselling' | 'Payments' | 'Safety';
  date: string;
  readTime: string;
  author: string;
  coverImage?: string;
  accentColor: string;
  sections: {
    heading: string;
    body: string[];
    bullets?: string[];
  }[];
}

export interface ApiActionDoc {
  id: string;
  title: string;
  action: string;
  badge: string;
  description: string;
  params: {
    name: string;
    type: string;
    required: boolean;
    description: string;
  }[];
  snippets: {
    curl: string;
    php: string;
    python: string;
    node: string;
  };
  responseJson: string;
}

export interface PlatformPageConfig {
  slug: string;
  platform: Exclude<PlatformKey, 'All'>;
  kicker: string;
  titlePrefix: string;
  titleHighlight: string;
  titleSuffix: string;
  description: string;
  accentText: string;
  accentBg: string;
  accentSoft: string;
  accentBorder: string;
  terminalTitle: string;
  terminalSubtitle: string;
  terminalTag: string;
  stats: { label: string; value: string; sub: string }[];
  metrics: { label: string; badge: string; value: string; note: string }[];
  speedSpecs: { label: string; value: string }[];
  liveStream: { label: string; status: string }[];
  whatIsTitle: string;
  whatIsBody: string;
  features: { title: string; body: string }[];
  faqs: { q: string; a: string }[];
}

export interface ChildPanelOrder {
  id: string;
  domain: string;
  currency: CurrencyCode;
  adminUsername: string;
  monthlyPriceInr: number;
  status: 'Active' | 'Deploying';
  createdAt: string;
}
