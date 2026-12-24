export type CurrencyCode = 'INR' | 'USD' | 'EUR' | 'PKR';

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
}

export type OrderStatus =
  | 'Pending'
  | 'In Progress'
  | 'Processing'
  | 'Completed'
  | 'Partial'
  | 'Cancelled';

export interface SmmOrder {
  id: number;
  serviceId: number;
  serviceName: string;
  platform: Exclude<PlatformKey, 'All'>;
  link: string;
  quantity: number;
  chargeInr: number;
  startCount: number;
  remains: number;
  status: OrderStatus;
  createdAt: string;
  dripFeed?: {
    runs: number;
    intervalMinutes: number;
  };
  refillRequested?: boolean;
  refillAllowed: boolean;
  cancelAllowed: boolean;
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

export interface SupportTicket {
  id: number;
  subject: string;
  orderId?: string;
  category: 'Order Issue' | 'Refill Request' | 'Payment / Deposit' | 'API Support' | 'Child Panel';
  status: 'Open' | 'Answered' | 'Closed';
  updatedAt: string;
  messages: {
    sender: 'user' | 'support';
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
