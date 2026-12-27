import type { ApiActionDoc, BlogArticle, PlatformPageConfig } from '../types/smm';

export const ASSETS = {
  heroCreator: '/src/assets/images/pulsesmm_hero_dashboard_1798043695482.jpg',
  blogIndiaVsIntl: '/src/assets/images/blog_india_vs_intl_1798027220471.jpg',
  blogTelegram: '/src/assets/images/blog_telegram_growth_1798027219897.jpg',
  blogInstagram: '/src/assets/images/blog_ig_algorithm_1798027219952.jpg',
  authorSarthak: '/src/assets/images/author_sarthak_1798027221969.jpg',
};

export const INFRA_STATS = [
  { value: '150K+', label: 'Active Resellers', tag: 'Wholesale Network' },
  { value: '50K+', label: 'Orders Daily', tag: 'Automated Delivery' },
  { value: '99.98%', label: 'Service Uptime', tag: '99.98% SLA' },
  { value: 'competitive rates', label: 'Starting Price / 1K', tag: 'Wholesale Pricing' },
  { value: '8+ Years', label: 'Industry Experience', tag: 'Website Est. 2021' },
  { value: '24/7', label: 'Live Support', tag: 'Online Now' },
];

export const WHOLESALE_CAROUSEL_SERVICES = [
  {
    platform: 'Instagram',
    title: 'Instagram SMM Panel API',
    description:
      'Stop risking your client accounts with high-drop retail bots. We operate secure Instagram growth infrastructure utilizing authentic residential nodes for guaranteed, non-drop social proof.',
    bullets: [
      'High-retention follower delivery',
      'Safe, algorithmic-friendly execution',
      'Wholesale pricing for targeted reach',
    ],
    ctaLabel: 'Explore Instagram Services',
    href: '/instagram-smm-panel',
  },
  {
    platform: 'YouTube',
    title: 'YouTube Channel Growth',
    description:
      'Accelerate your channel monetization threshold safely. Our system delivers organic watch hours, targeted subscriber velocity, and sustainable search-ranking signals.',
    bullets: [
      'High-retention monetizable video views',
      'Real-looking channel subscribers',
      'Guaranteed safe watch time delivery',
    ],
    ctaLabel: 'Explore YouTube Services',
    href: '/youtube-smm-panel',
  },
  {
    platform: 'Telegram',
    title: 'Telegram Community Scaling',
    description:
      'Scale prediction channels, crypto groups, and marketing communities rapidly with localized Indian channel members, automated post views, and fast group reactions.',
    bullets: [
      'Increase channel members & participants',
      'Boost post views & automated reactions',
      'Improve reach for promotional signals',
    ],
    ctaLabel: 'Explore Telegram Services',
    href: '/telegram-smm-panel',
  },
  {
    platform: 'Facebook',
    title: 'Facebook Engagement Metrics',
    description:
      'Drive corporate B2B brand authority and page monetization with targeted page likes, sustained livestream viewership, and scalable post engagement for agencies.',
    bullets: [
      'Targeted Indian page likes & followers',
      'High-retention livestream viewership',
      'Algorithm-safe comments & shares',
    ],
    ctaLabel: 'Explore Facebook Services',
    href: '/facebook-smm-panel',
  },
  {
    platform: 'TikTok',
    title: 'TikTok Viral Authority',
    description:
      'Build FYP viral momentum with localized watch retention and high-velocity engagement metrics calibrated to stay compliant with platform discovery systems.',
    bullets: [
      'Non-drop TikTok followers',
      'High-velocity FYP video views',
      'Algorithmic share & save signals',
    ],
    ctaLabel: 'Explore TikTok Services',
    href: '/tiktok-smm-panel',
  },
  {
    platform: 'Twitter / X',
    title: 'Twitter / X Trending Reach',
    description:
      'Expand national and regional trending hashtags with authenticated impressions, retweets, and active space listeners built for maximum organic visibility.',
    bullets: [
      'Organic-looking retweets & quotes',
      'Hashtag velocity for Explore tab',
      'Verified profile engagement',
    ],
    ctaLabel: 'Explore Twitter Services',
    href: '/twitter-trending-services',
  },
  {
    platform: 'LinkedIn',
    title: 'LinkedIn B2B Growth & Authority',
    description:
      'Build executive credibility and corporate reach on the world’s largest professional network with company page followers, post impressions, and B2B engagement.',
    bullets: [
      'Real-looking profile & company followers',
      'High-retention post likes & impressions',
      'Safe drip-feed B2B engagement signals',
    ],
    ctaLabel: 'Explore LinkedIn Services',
    href: '/linkedin-smm-panel',
  },
];

export const ADVANTAGE_CARDS = [
  {
    title: 'Direct First-Hand Nodes',
    body: 'We connect directly to root API endpoints without broker markups, giving you the lowest wholesale rates in the market.',
    footer: 'Raw Provider Price',
    href: '/services',
    tone: 'purple' as const,
  },
  {
    title: 'Auto-Refill Guarantee',
    body: 'Automated drop-detection checks your URLs every 6 hours and triggers refills without requiring manual support tickets.',
    footer: '30–365 Day Refill',
    href: '/refund-policy',
    tone: 'emerald' as const,
  },
  {
    title: 'Instant Automated UPI',
    body: 'Deposit effortlessly using FamGateway dynamic UPI QR (Paytm, PhonePe, Google Pay & BHIM UPI) with 0% extra gateway surcharges.',
    footer: 'Instant Balance Credit',
    href: '/dashboard?tab=funds',
    tone: 'blue' as const,
  },
  {
    title: 'High-Concurrency API',
    body: 'Industry-standard REST API v2 designed for child-panel owners, SaaS platforms, and automated mass resale software.',
    footer: 'View Documentation',
    href: '/api',
    tone: 'amber' as const,
  },
];

export const SAMPLE_RATES = [
  { service: 'Instagram Indian Followers (Non-Drop)', rate: '₹42.10 / 1K', minMax: '100 / 100,000', start: '0–10 Mins', warranty: '365 Days Refill' },
  { service: 'Instagram Reel Views (Explore Boost)', rate: '₹0.45 / 1K', minMax: '100 / 10,000,000', start: 'Instant', warranty: 'Non-Drop' },
  { service: 'YouTube High Retention Views', rate: '₹54.93 / 1K', minMax: '500 / 1,000,000', start: '0–1 Hour', warranty: 'Lifetime' },
  { service: 'YouTube 4,000 Watch Time Hours', rate: '₹680.00 / 1K', minMax: '100 / 10,000', start: '1–6 Hours', warranty: '30 Days Refill' },
  { service: 'Telegram Channel Members (Indian)', rate: '₹38.50 / 1K', minMax: '100 / 200,000', start: '0–2 Mins', warranty: '60 Days Refill' },
  { service: 'TikTok FYP Video Views', rate: '₹0.35 / 1K', minMax: '100 / 50,000,000', start: 'Instant', warranty: 'Non-Drop' },
  { service: 'Facebook Page Likes + Followers', rate: '₹45.00 / 1K', minMax: '100 / 100,000', start: '10–30 Mins', warranty: '30 Days Refill' },
  { service: 'Spotify Royalty-Eligible Streams', rate: '₹26.00 / 1K', minMax: '1,000 / 1,000,000', start: '1–6 Hours', warranty: 'Lifetime' },
];

export const COMPARISON_ROWS = [
  { feature: 'Pricing Tier', pulsesmm: 'Available inside dashboard after sign in', retail: 'Public retail markup' },
  { feature: 'Average Order Start Time', pulsesmm: '< 2.4 seconds API Dispatch', retail: '2–24 hours manual queue' },
  { feature: 'Refill & Drop Protection', pulsesmm: '1-Click Auto-Refill (30d to Lifetime)', retail: 'Manual tickets, frequent delays' },
  { feature: 'Indian Payment Gateways', pulsesmm: 'UPI, Paytm QR, PhonePe, GPay (0% fee)', retail: 'Limited cards or high FX fees' },
  { feature: 'Reseller REST API v2.0', pulsesmm: 'Included free with Child Panel sync', retail: 'Restricted or extra monthly add-on' },
  { feature: 'Support Availability', pulsesmm: '24/7 Live Engineers & WhatsApp Desk', retail: 'Canned email replies (48h+)' },
];

export const TESTIMONIALS = [
  {
    name: 'Alexandre Mendes',
    role: 'Panel Admin, SMMGlobalHub · São Paulo',
    initials: 'AM',
    category: 'API Reseller',
    service: 'REST API v2.0 Automated Sync',
    headline: '“Cut our upstream fulfillment costs by 62% after switching to PulseSMM.”',
    quote:
      'Running a high-volume panel in Brazil requires rock-solid upstream endpoints. PulseSMM handles 4,000+ daily orders from our child panel with instant refill callbacks and zero timeout errors during peak hours.',
    date: '3 days ago',
  },
  {
    name: 'Priya Sharma',
    role: 'Content Creator, TechPulse Hindi · Delhi',
    initials: 'PS',
    category: 'Monetized Creator',
    service: 'YouTube 4,000 Watch Hours & Subscribers',
    headline: '“Passed YouTube YPP monetization review on the very first attempt.”',
    quote:
      'Getting 4,000 genuine watch hours had been a bottleneck for our gaming channel. PulseSMM delivered the hours via smooth gradual drip-feed over 12 days with authentic audience retention signals. AdSense approved our channel within 48 hours with zero strikes.',
    date: '1 week ago',
  },
  {
    name: 'Vikram Singhania',
    role: 'Growth Lead, BullishTraders India · Bengaluru',
    initials: 'VS',
    category: 'Community Growth',
    service: 'Telegram Real Members & Auto Post Views',
    headline: '“Scaled our trading Telegram from 1.2K to 45,000 active subscribers.”',
    quote:
      'High-quality Telegram members that don’t disappear after platform updates are rare. PulseSMM provides non-drop profiles with auto-reactions on every new post. The speed and safety protocols make them the best Indian SMM panel by far.',
    date: '1 week ago',
  },
  {
    name: 'Sofia Al-Mansoor',
    role: 'Managing Director, Crescent Media · Dubai, UAE',
    initials: 'SA',
    category: 'International Client',
    service: 'TikTok & Facebook Monetization Followers',
    headline: '“Fast UPI wallet credits and predictable campaign pacing.”',
    quote:
      'Managing ad campaigns for regional clients requires dependable wallet billing. FamGateway UPI QR credits clear within seconds, letting us launch creator campaigns without payment delays.',
    date: '2 weeks ago',
  },
  {
    name: 'Marcus Vance',
    role: 'VP Partnerships, ResellerApex LLC · London, UK',
    initials: 'MV',
    category: '24/7 VIP Support',
    service: 'Direct Provider Reseller Account',
    headline: '“Real 24/7 human response on WhatsApp when you need urgent custom orders.”',
    quote:
      'Most panels have canned bot responses that take 48 hours to reply. PulseSMM assigned our reseller account a dedicated WhatsApp account manager who helps us verify huge bulk campaigns in minutes.',
    date: '2 weeks ago',
  },
  {
    name: 'Rohan Deshmukh',
    role: 'Founder, SocialPulse Digital · Pune',
    initials: 'RD',
    category: 'Agency Retainers',
    service: 'Instagram Indian Followers & Reel Views',
    headline: '“Our 40+ local D2C brand clients love the instant Explore reach.”',
    quote:
      'Pairing our short-form content production with PulseSMM’s Indian Reel views and non-drop followers helps new brand launches build instant buyer trust from day one.',
    date: '3 weeks ago',
  },
];

export const FAQ_CATEGORIES = [
  'Safety & Benefits',
  'Choose an SMM',
  'Social Media Growth',
  'AI SMM Services',
] as const;

export const FAQ_ITEMS: Record<(typeof FAQ_CATEGORIES)[number], { q: string; a: string }[]> = {
  'Safety & Benefits': [
    {
      q: 'What is an Indian SMM Panel and how does it work?',
      a: 'An Indian SMM (Social Media Marketing) panel is a centralized wholesale dashboard where creators, businesses, and agencies purchase followers, likes, views, watch time, and channel members using localized payment methods like UPI, Paytm, and PhonePe. Orders are routed automatically via REST API to fulfillment nodes.',
    },
    {
      q: 'How does the Cheapest SMM Panel India offer rates from competitive rates?',
      a: 'PulseSMM operates direct Tier-1 root servers rather than reselling through 3–4 retail middlemen. Eliminating broker markups enables wholesale pricing starting available inside your dashboard after sign in on select view and impression services.',
    },
    {
      q: 'What is included in SMM panel services?',
      a: 'PulseSMM covers 16+ networks including Instagram, YouTube, Telegram, Facebook, TikTok, Twitter/X, LinkedIn, Spotify, WhatsApp Channels, Website Traffic, Snapchat, Discord, Reddit, and Pinterest—with Drip-Feed, Mass Order, and REST API support.',
    },
    {
      q: 'What is meant by an Instagram Impression?',
      a: 'An Instagram Impression counts every time your post or Reel appears on a user’s screen—via Home Feed, Explore, Hashtags, or Profile visits—sending positive discovery signals to Instagram’s ranking algorithm.',
    },
    {
      q: 'Which YouTube view service works with monetizable videos?',
      a: 'Our YouTube AdWords (TrueView) views and High-Retention non-drop views are specifically designed for monetized AdSense channels and organic search discovery.',
    },
    {
      q: 'Is ordering Indian SMM Panel services from PulseSMM safe?',
      a: 'Yes. We never request your social media passwords or admin access. All campaigns run through public URLs using gradual drip-feed pacing and high-retention profiles.',
    },
    {
      q: 'Can SMM be considered better than SEO?',
      a: 'SMM and SEO complement each other. SEO builds compounding search traffic over months, while SMM creates immediate social proof, early velocity, and engagement momentum for new campaigns and product launches.',
    },
    {
      q: 'Why is PulseSMM considered the best SMM panel for resellers?',
      a: 'Resellers rely on PulseSMM for clear wholesale margins, transparent order tracking, dedicated Support Ticket review for partial or failed orders, 0%-fee UPI deposits, and a documented v2.0 REST API with Child Panel support.',
    },
  ],
  'Choose an SMM': [
    {
      q: 'How do I pick between Refill and Non-Drop services?',
      a: 'For brand accounts and client retainers, always select services labeled 30–365 Days Refill or Lifetime Guarantee. Budget non-refill services are best for short-term promos or high-volume tests.',
    },
    {
      q: 'Do you support Child Panels for reselling under my own brand?',
      a: 'Yes. You can launch a white-label Child Panel directly from the Dashboard, connect your own domain, mark up wholesale rates by 50–300%, and sync orders automatically via API.',
    },
    {
      q: 'What minimum deposit is required to start?',
      a: 'There are no registration fees or mandatory monthly commitments. You can deposit as little as ₹200 via UPI/Paytm QR or test the workflow right inside our interactive dashboard.',
    },
    {
      q: 'Are deposits credited automatically?',
      a: 'Yes. FamGateway UPI QR deposits via Paytm, PhonePe, Google Pay, and BHIM UPI are verified and credited automatically to your panel wallet.',
    },
  ],
  'Social Media Growth': [
    {
      q: 'How should I combine Instagram Reel views with likes and saves?',
      a: 'Aim for natural engagement ratios—typically 3% to 6% likes relative to views and 1% to 2% saves/shares—so your content retains strong algorithmic credibility on Explore.',
    },
    {
      q: 'Can I reach 4,000 YouTube watch hours safely?',
      a: 'Use a public video at least 60 minutes long and avoid overlapping two watch-hour orders on the same URL simultaneously. Track progress directly inside YouTube Studio after 48–72 hours.',
    },
    {
      q: 'Does Drip-Feed improve account safety?',
      a: 'Yes. Drip-Feed splits a large order into smaller batches over custom time intervals (for example, 10 runs × 200 followers every 60 minutes) to mimic organic viral growth.',
    },
  ],
  'AI SMM Services': [
    {
      q: 'How does automated drop-detection work?',
      a: 'Our monitoring pipeline re-checks active warranty order URLs every 6 hours and automatically initiates top-up refill jobs whenever counts dip below the start + delivered baseline.',
    },
    {
      q: 'Can I connect PulseSMM API to automated Telegram or Discord bots?',
      a: 'Yes. Every account receives a unique REST API v2 key compatible with Node.js, Python, PHP, cURL, Zapier, and custom Telegram/Discord reseller bots.',
    },
    {
      q: 'What happens if a client submits a private account URL?',
      a: 'Our order validation flags unreachable or private targets and marks them Failed if rejected upstream. No automatic refund is issued — open a Support Ticket with your Order ID for admin review.',
    },
  ],
};

export const PAYMENT_GATEWAYS = [
  { name: 'Paytm UPI / QR', note: '0% Fee · Instant' },
  { name: 'PhonePe UPI', note: 'Auto Verify · 24/7' },
  { name: 'Google Pay (GPay)', note: 'UPI QR & Intent' },
  { name: 'BHIM & RuPay UPI', note: 'Zero Surcharge' },
  { name: 'FamGateway Direct', note: 'Webhook Verified' },
];

export const FEATURED_GUIDES = [
  { title: 'Best Indian SMM Panel 2026', sub: 'Authority Ranking', slug: 'indian-smm-panel-vs-international-smm-panel' },
  { title: 'Cheapest 2026 Guide', sub: 'Wholesale Pricing', slug: 'cheapest-smm-panel-2026-wholesale-guide' },
  { title: 'Telegram Marketing Guide', sub: 'Broadcast Scaling', slug: 'telegram-marketing-guide-2026' },
  { title: 'Grow Telegram Fast', sub: 'Viral Retention', slug: 'telegram-marketing-guide-2026' },
  { title: 'Pro Panel Guide', sub: 'Architecture & API', slug: 'reseller-api-v2-automation-playbook' },
  { title: 'Safety & Retention Guide', sub: 'Anti-Ban Algorithms', slug: 'why-instagram-is-not-growing-2026' },
  { title: '5-Platform Strategy', sub: 'Omni-Channel Viral', slug: 'indian-smm-panel-vs-international-smm-panel' },
  { title: 'Safe UPI Guide', sub: 'Instant Pay & Auto QR', slug: 'safe-upi-smm-panel-india-guide' },
];

export const BLOG_ARTICLES: BlogArticle[] = [
  {
    slug: 'indian-smm-panel-vs-international-smm-panel',
    title: 'Indian SMM Panel vs International SMM Panel: Which Is Better?',
    excerpt:
      'It all depends on who your target audience is. Indian panels are engineered for buyers who need rupee pricing, instant UPI deposits, and localized retention.',
    category: 'Reselling',
    date: '2026-11-17',
    readTime: '6 min read',
    author: 'Sarthak Singla',
    coverImage: ASSETS.blogIndiaVsIntl,
    accentColor: 'text-purple-700 bg-purple-50',
    sections: [
      {
        heading: 'Pricing & Payment Friction',
        body: [
          'International SMM panels typically bill exclusively in USD or EUR, adding 3.5%–5% forex markup plus gateway surcharges for Indian agencies paying with debit cards.',
          'An Indian wholesale SMM panel like PulseSMM accepts direct UPI, Paytm QR, PhonePe, and GPay via FamGateway with 0% deposit fees while supporting multi-currency display across your dashboard.',
        ],
      },
      {
        heading: 'Audience Retention & Regional Targeting',
        body: [
          'If your brand sells D2C products in India or runs Hindi YouTube channels, mixing random global followers can dilute local engagement ratios.',
          'Direct Indian provider nodes offer localized profiles and realistic drip-feed pacing tailored specifically for Indian Creator and Business audiences.',
        ],
        bullets: [
          'Transparent order tracking with status history timelines',
          'Dedicated Support Ticket review for failed or partial orders',
          '24/7 WhatsApp support in English and Hindi',
        ],
      },
    ],
  },
  {
    slug: 'telegram-marketing-guide-2026',
    title: 'Telegram Marketing Guide 2026: Scaling Broadcast Channels Fast',
    excerpt:
      'Learn how top trading, edtech, and media channels grow past 50,000 subscribers using paired post views, emoji reactions, and automated drip-feed delivery.',
    category: 'Telegram',
    date: '2026-11-11',
    readTime: '8 min read',
    author: 'Sarthak Singla',
    coverImage: ASSETS.blogTelegram,
    accentColor: 'text-sky-700 bg-sky-50',
    sections: [
      {
        heading: 'Balancing Members with Post Views',
        body: [
          'Channel credibility collapses when a 20,000-member Telegram broadcast shows only 45 views per post. Pairing channel members with Auto Post Views creates believable social proof for every new organic visitor.',
        ],
      },
      {
        heading: 'Recommended Ratio for New Communities',
        body: [
          'Keep your eye-view ratio between 25% and 45% of total subscriber count within the first 24 hours of publishing.',
        ],
        bullets: [
          'Enable Auto Post Views for your latest 20 posts',
          'Mix subtle positive emoji reactions (👍 🔥 ❤️)',
          'Use staggered drip-feed during evening peak hours (7–10 PM IST)',
        ],
      },
    ],
  },
  {
    slug: 'why-instagram-is-not-growing-2026',
    title: 'Why Instagram Reels Are Stuck at 200 Views (And How to Fix It)',
    excerpt:
      'A practical 2026 algorithm audit covering watch-time hooks, save-to-view ratios, and safe engagement signals that push Reels past initial testing pools.',
    category: 'Instagram',
    date: '2026-10-29',
    readTime: '7 min read',
    author: 'Sarthak Singla',
    coverImage: ASSETS.blogInstagram,
    accentColor: 'text-pink-700 bg-pink-50',
    sections: [
      {
        heading: 'Understanding the Initial 200-View Test Pool',
        body: [
          'Instagram shows every new Reel to a small test cohort first. Two metrics dominate whether distribution widens: 3-second hold rate and interactions per impression.',
        ],
      },
      {
        heading: 'Structuring Safe Early Velocity',
        body: [
          'Always publish high-hook vertical videos first, then supplement with realistic likes and views at natural ratios instead of ordering massive instant spikes on brand-new profiles.',
        ],
        bullets: [
          'Keep your profile public during fulfillment',
          'Avoid placing duplicate orders on the same Reel URL simultaneously',
          'Use 30–365 day refill services for permanent follower growth',
        ],
      },
    ],
  },
  {
    slug: 'cheapest-smm-panel-2026-wholesale-guide',
    title: 'Cheapest SMM Panel 2026: How to Spot Direct Tier-1 Providers',
    excerpt:
      'Avoid middleman markups and dead panels. Five technical checkpoints to verify before connecting your reseller agency or child panel.',
    category: 'Reselling',
    date: '2026-10-18',
    readTime: '5 min read',
    author: 'Sarthak Singla',
    accentColor: 'text-emerald-700 bg-emerald-50',
    sections: [
      {
        heading: 'Why Middleman Panels Fail Agencies',
        body: [
          'Many panels simply resell another panel’s API with a 2× markup. When the upstream server pauses, support tickets pile up for days because the reseller has zero direct node visibility.',
        ],
      },
      {
        heading: 'Five Signals of a True Wholesale Provider',
        body: ['Evaluate uptime, clear ticket-based dispute handling, and API clarity before depositing bulk balances.'],
        bullets: [
          'Documented v2.0 REST API with batch status endpoints',
          'Audited Support Ticket review for failed or partial orders',
          'Transparent min/max limits and average start times',
          'Active 24/7 WhatsApp and ticket response SLA',
        ],
      },
    ],
  },
  {
    slug: 'reseller-api-v2-automation-playbook',
    title: 'Reseller API v2 Automation Playbook: Zero-Touch Fulfillment',
    excerpt:
      'Connect your storefront, ERP, or Telegram bot directly to PulseSMM’s REST API v2 endpoints with batch status polling and automatic refill hooks.',
    category: 'Reselling',
    date: '2026-10-05',
    readTime: '9 min read',
    author: 'Sarthak Singla',
    accentColor: 'text-indigo-700 bg-indigo-50',
    sections: [
      {
        heading: 'Batch Polling Best Practices',
        body: [
          'Instead of sending individual HTTP requests for every active order, batch up to 100 order IDs per call using the comma-separated orders parameter on action=status.',
        ],
      },
      {
        heading: 'Handling Retries & Balance Alerts',
        body: [
          'Schedule a cron check calling action=balance every 15 minutes and notify your operations channel whenever wallet funds fall below your daily average spend.',
        ],
      },
    ],
  },
  {
    slug: 'safe-upi-smm-panel-india-guide',
    title: 'Safe UPI Deposits Guide: Instant QR, Paytm & Zero-Fee Recharges',
    excerpt:
      'A step-by-step walkthrough on funding your SMM wallet instantly with Paytm QR, PhonePe, GPay, and verifying transaction UTR references securely.',
    category: 'Payments',
    date: '2026-09-22',
    readTime: '4 min read',
    author: 'Sarthak Singla',
    accentColor: 'text-violet-700 bg-violet-50',
    sections: [
      {
        heading: 'Zero-Fee Instant Wallet Credit',
        body: [
          'Scan the dynamic UPI QR generated on the Add Funds page using Paytm, PhonePe, or Google Pay. Paste your 12-digit UTR number if verification ever takes longer than 30 seconds.',
        ],
      },
    ],
  },
];

export const API_ENDPOINTS: ApiActionDoc[] = [
  {
    id: 'services',
    title: 'Service List',
    action: 'services',
    badge: 'POST',
    description:
      'Retrieve the complete list of all wholesale SMM services currently active on PulseSMM nodes, including rates, min/max limits, refill capabilities, and cancel support.',
    params: [
      { name: 'key', type: 'string', required: true, description: 'Your unique API secret key.' },
      { name: 'action', type: 'string', required: true, description: 'Set value to services' },
    ],
    snippets: {
      curl: `curl -X POST https://smm-panel-beta-tan.vercel.app/api/v2 \\\n  -d "key=YOUR_API_KEY" \\\n  -d "action=services"`,
      php: `<?php\n$post = ['key' => 'YOUR_API_KEY', 'action' => 'services'];\n$ch = curl_init('https://smm-panel-beta-tan.vercel.app/api/v2');\ncurl_setopt($ch, CURLOPT_RETURNTRANSFER, true);\ncurl_setopt($ch, CURLOPT_POSTFIELDS, http_build_query($post));\n$response = curl_exec($ch);\ncurl_close($ch);\necho $response;`,
      python: `import requests\n\nresp = requests.post("https://smm-panel-beta-tan.vercel.app/api/v2", data={\n    "key": "YOUR_API_KEY",\n    "action": "services"\n})\nprint(resp.json())`,
      node: `const params = new URLSearchParams({ key: 'YOUR_API_KEY', action: 'services' });\nconst res = await fetch('https://smm-panel-beta-tan.vercel.app/api/v2', { method: 'POST', body: params });\nconsole.log(await res.json());`,
    },
    responseJson: `[
  {
    "service": 2068,
    "name": "Instagram Organic Views",
    "type": "Default",
    "category": "Instagram Organic Views & Campaigns | PROVIDER",
    "rate": "40.00",
    "min": "1000",
    "max": "1000000",
    "refill": true,
    "cancel": false
  },
  {
    "service": 2726,
    "name": "❤️ Instagram Likes Organic",
    "type": "Default",
    "category": "Instagram Likes",
    "rate": "1000.00",
    "min": "10",
    "max": "500000",
    "refill": true,
    "cancel": false
  }
]`,
  },
  {
    id: 'add',
    title: 'Add Order',
    action: 'add',
    badge: 'POST',
    description: 'Submit a new single or drip-feed campaign order directly into the automated fulfillment pipeline.',
    params: [
      { name: 'key', type: 'string', required: true, description: 'Your unique API secret key.' },
      { name: 'action', type: 'string', required: true, description: 'Set value to add' },
      { name: 'service', type: 'integer', required: true, description: 'Service ID from the services list.' },
      { name: 'link', type: 'string', required: true, description: 'Public link to target campaign URL or video.' },
      { name: 'quantity', type: 'integer', required: true, description: 'Desired order quantity within min/max limits.' },
      { name: 'runs', type: 'integer', required: false, description: 'Optional Drip-Feed number of runs.' },
      { name: 'interval', type: 'integer', required: false, description: 'Optional Drip-Feed interval in minutes.' },
    ],
    snippets: {
      curl: `curl -X POST https://smm-panel-beta-tan.vercel.app/api/v2 \\\n  -d "key=YOUR_API_KEY" \\\n  -d "action=add" \\\n  -d "service=2068" \\\n  -d "link=https://www.instagram.com/reel/abc/" \\\n  -d "quantity=1000"`,
      php: `<?php\n$post = [\n  'key' => 'YOUR_API_KEY',\n  'action' => 'add',\n  'service' => 2068,\n  'link' => 'https://www.instagram.com/reel/abc/',\n  'quantity' => 1000\n];\n$ch = curl_init('https://smm-panel-beta-tan.vercel.app/api/v2');\ncurl_setopt($ch, CURLOPT_RETURNTRANSFER, true);\ncurl_setopt($ch, CURLOPT_POSTFIELDS, http_build_query($post));\necho curl_exec($ch);`,
      python: `import requests\n\nresp = requests.post("https://smm-panel-beta-tan.vercel.app/api/v2", data={\n    "key": "YOUR_API_KEY",\n    "action": "add",\n    "service": 2068,\n    "link": "https://www.instagram.com/reel/abc/",\n    "quantity": 1000\n})\nprint(resp.json())`,
      node: `const params = new URLSearchParams({\n  key: 'YOUR_API_KEY',\n  action: 'add',\n  service: '2068',\n  link: 'https://www.instagram.com/reel/abc/',\n  quantity: '1000'\n});\nconst res = await fetch('https://smm-panel-beta-tan.vercel.app/api/v2', { method: 'POST', body: params });\nconsole.log(await res.json());`,
    },
    responseJson: `{
  "order": 100001
}`,
  },
  {
    id: 'status',
    title: 'Order Status',
    action: 'status',
    badge: 'POST',
    description: 'Check real-time fulfillment progress, start count, remaining units, and exact charge for a single order.',
    params: [
      { name: 'key', type: 'string', required: true, description: 'Your unique API secret key.' },
      { name: 'action', type: 'string', required: true, description: 'Set value to status' },
      { name: 'order', type: 'integer', required: true, description: 'Order ID returned by add.' },
    ],
    snippets: {
      curl: `curl -X POST https://smm-panel-beta-tan.vercel.app/api/v2 \\\n  -d "key=YOUR_API_KEY" \\\n  -d "action=status" \\\n  -d "order=849201"`,
      php: `<?php\n$post = ['key' => 'YOUR_API_KEY', 'action' => 'status', 'order' => 849201];`,
      python: `requests.post("https://smm-panel-beta-tan.vercel.app/api/v2", data={"key": "YOUR_API_KEY", "action": "status", "order": 849201})`,
      node: `fetch('https://smm-panel-beta-tan.vercel.app/api/v2', { method: 'POST', body: new URLSearchParams({ key: 'YOUR_API_KEY', action: 'status', order: '849201' }) })`,
    },
    responseJson: `{
  "charge": "42.10",
  "start_count": "1420",
  "status": "In Progress",
  "remains": "320",
  "currency": "INR"
}`,
  },
  {
    id: 'multi-status',
    title: 'Multiple Orders Status',
    action: 'status (batch)',
    badge: 'POST',
    description: 'Batch query up to 100 order IDs in a single API round-trip to keep polling overhead minimal.',
    params: [
      { name: 'key', type: 'string', required: true, description: 'Your unique API secret key.' },
      { name: 'action', type: 'string', required: true, description: 'Set value to status' },
      { name: 'orders', type: 'string', required: true, description: 'Comma-separated order IDs (max 100).' },
    ],
    snippets: {
      curl: `curl -X POST https://smm-panel-beta-tan.vercel.app/api/v2 -d "key=YOUR_API_KEY" -d "action=status" -d "orders=849201,849202"`,
      php: `<?php\n$post = ['key' => 'YOUR_API_KEY', 'action' => 'status', 'orders' => '849201,849202'];`,
      python: `requests.post("https://smm-panel-beta-tan.vercel.app/api/v2", data={"key": "YOUR_API_KEY", "action": "status", "orders": "849201,849202"})`,
      node: `fetch('https://smm-panel-beta-tan.vercel.app/api/v2', { method: 'POST', body: new URLSearchParams({ key: 'YOUR_API_KEY', action: 'status', orders: '849201,849202' }) })`,
    },
    responseJson: `{
  "849201": { "charge": "42.10", "start_count": "1420", "status": "Completed", "remains": "0", "currency": "INR" },
  "849202": { "charge": "54.93", "start_count": "980", "status": "Partial", "remains": "150", "currency": "INR" }
}`,
  },
  {
    id: 'refill',
    title: 'Create Refill',
    action: 'refill',
    badge: 'POST',
    description: 'Trigger an automated warranty refill for an eligible completed order.',
    params: [
      { name: 'key', type: 'string', required: true, description: 'Your unique API secret key.' },
      { name: 'action', type: 'string', required: true, description: 'Set value to refill' },
      { name: 'order', type: 'integer', required: true, description: 'Order ID eligible for refill.' },
    ],
    snippets: {
      curl: `curl -X POST https://smm-panel-beta-tan.vercel.app/api/v2 -d "key=YOUR_API_KEY" -d "action=refill" -d "order=849201"`,
      php: `<?php\n$post = ['key' => 'YOUR_API_KEY', 'action' => 'refill', 'order' => 849201];`,
      python: `requests.post("https://smm-panel-beta-tan.vercel.app/api/v2", data={"key": "YOUR_API_KEY", "action": "refill", "order": 849201})`,
      node: `fetch('https://smm-panel-beta-tan.vercel.app/api/v2', { method: 'POST', body: new URLSearchParams({ key: 'YOUR_API_KEY', action: 'refill', order: '849201' }) })`,
    },
    responseJson: `{
  "refill": "49201"
}`,
  },
  {
    id: 'multi-refill',
    title: 'Create Multiple Refills',
    action: 'refill (batch)',
    badge: 'POST',
    description: 'Submit refill requests for up to 100 eligible orders simultaneously.',
    params: [
      { name: 'key', type: 'string', required: true, description: 'Your unique API secret key.' },
      { name: 'action', type: 'string', required: true, description: 'Set value to refill' },
      { name: 'orders', type: 'string', required: true, description: 'Comma-separated order IDs (max 100).' },
    ],
    snippets: {
      curl: `curl -X POST https://smm-panel-beta-tan.vercel.app/api/v2 -d "key=YOUR_API_KEY" -d "action=refill" -d "orders=849201,849202"`,
      php: `<?php\n$post = ['key' => 'YOUR_API_KEY', 'action' => 'refill', 'orders' => '849201,849202'];`,
      python: `requests.post("https://smm-panel-beta-tan.vercel.app/api/v2", data={"key": "YOUR_API_KEY", "action": "refill", "orders": "849201,849202"})`,
      node: `fetch('https://smm-panel-beta-tan.vercel.app/api/v2', { method: 'POST', body: new URLSearchParams({ key: 'YOUR_API_KEY', action: 'refill', orders: '849201,849202' }) })`,
    },
    responseJson: `[
  { "order": 849201, "refill": 49201 },
  { "order": 849202, "refill": 49202 }
]`,
  },
  {
    id: 'refill-status',
    title: 'Get Refill Status',
    action: 'refill_status',
    badge: 'POST',
    description: 'Query current progress of an initiated refill job.',
    params: [
      { name: 'key', type: 'string', required: true, description: 'Your unique API secret key.' },
      { name: 'action', type: 'string', required: true, description: 'Set value to refill_status' },
      { name: 'refill', type: 'integer', required: true, description: 'Refill job ID.' },
    ],
    snippets: {
      curl: `curl -X POST https://smm-panel-beta-tan.vercel.app/api/v2 -d "key=YOUR_API_KEY" -d "action=refill_status" -d "refill=49201"`,
      php: `<?php\n$post = ['key' => 'YOUR_API_KEY', 'action' => 'refill_status', 'refill' => 49201];`,
      python: `requests.post("https://smm-panel-beta-tan.vercel.app/api/v2", data={"key": "YOUR_API_KEY", "action": "refill_status", "refill": 49201})`,
      node: `fetch('https://smm-panel-beta-tan.vercel.app/api/v2', { method: 'POST', body: new URLSearchParams({ key: 'YOUR_API_KEY', action: 'refill_status', refill: '49201' }) })`,
    },
    responseJson: `{
  "status": "Completed"
}`,
  },
  {
    id: 'multi-refill-status',
    title: 'Get Multiple Refill Status',
    action: 'refill_status (batch)',
    badge: 'POST',
    description: 'Check statuses of up to 100 refill job IDs in a single call.',
    params: [
      { name: 'key', type: 'string', required: true, description: 'Your unique API secret key.' },
      { name: 'action', type: 'string', required: true, description: 'Set value to refill_status' },
      { name: 'refills', type: 'string', required: true, description: 'Comma-separated refill IDs.' },
    ],
    snippets: {
      curl: `curl -X POST https://smm-panel-beta-tan.vercel.app/api/v2 -d "key=YOUR_API_KEY" -d "action=refill_status" -d "refills=49201,49202"`,
      php: `<?php\n$post = ['key' => 'YOUR_API_KEY', 'action' => 'refill_status', 'refills' => '49201,49202'];`,
      python: `requests.post("https://smm-panel-beta-tan.vercel.app/api/v2", data={"key": "YOUR_API_KEY", "action": "refill_status", "refills": "49201,49202"})`,
      node: `fetch('https://smm-panel-beta-tan.vercel.app/api/v2', { method: 'POST', body: new URLSearchParams({ key: 'YOUR_API_KEY', action: 'refill_status', refills: '49201,49202' }) })`,
    },
    responseJson: `[
  { "refill": 49201, "status": "Completed" },
  { "refill": 49202, "status": "In progress" }
]`,
  },
  {
    id: 'cancel',
    title: 'Create Cancel',
    action: 'cancel',
    badge: 'POST',
    description: 'Self-service cancellations are disabled. Submit a Support Ticket with your Order ID for admin review.',
    params: [
      { name: 'key', type: 'string', required: true, description: 'Your unique API secret key.' },
      { name: 'action', type: 'string', required: true, description: 'Set value to cancel' },
      { name: 'orders', type: 'string', required: true, description: 'Comma-separated order IDs (max 100).' },
    ],
    snippets: {
      curl: `curl -X POST https://smm-panel-beta-tan.vercel.app/api/v2 -d "key=YOUR_API_KEY" -d "action=cancel" -d "orders=849201"`,
      php: `<?php\n$post = ['key' => 'YOUR_API_KEY', 'action' => 'cancel', 'orders' => '849201'];`,
      python: `requests.post("https://smm-panel-beta-tan.vercel.app/api/v2", data={"key": "YOUR_API_KEY", "action": "cancel", "orders": "849201"})`,
      node: `fetch('https://smm-panel-beta-tan.vercel.app/api/v2', { method: 'POST', body: new URLSearchParams({ key: 'YOUR_API_KEY', action: 'cancel', orders: '849201' }) })`,
    },
    responseJson: `{
  "error": "Self-service order cancellation is disabled. Please submit a Support Ticket for review."
}`,
  },
  {
    id: 'balance',
    title: 'User Balance',
    action: 'balance',
    badge: 'POST',
    description: 'Retrieve live account wallet balance and currency code for automated low-balance alerts.',
    params: [
      { name: 'key', type: 'string', required: true, description: 'Your unique API secret key.' },
      { name: 'action', type: 'string', required: true, description: 'Set value to balance' },
    ],
    snippets: {
      curl: `curl -X POST https://smm-panel-beta-tan.vercel.app/api/v2 -d "key=YOUR_API_KEY" -d "action=balance"`,
      php: `<?php\n$post = ['key' => 'YOUR_API_KEY', 'action' => 'balance'];`,
      python: `requests.post("https://smm-panel-beta-tan.vercel.app/api/v2", data={"key": "YOUR_API_KEY", "action": "balance"})`,
      node: `fetch('https://smm-panel-beta-tan.vercel.app/api/v2', { method: 'POST', body: new URLSearchParams({ key: 'YOUR_API_KEY', action: 'balance' }) })`,
    },
    responseJson: `{
  "balance": "67724.32",
  "currency": "INR"
}`,
  },
];

export const PHP_SDK_CLASS = `<?php
/**
 * PulseSMM API v2 Integration Wrapper
 * Direct wholesale node communication for automated resellers.
 */
class PulseSMMAPI {
  private $api_url = 'https://smm-panel-beta-tan.vercel.app/api/v2';
  private $api_key;

  public function __construct($api_key) {
    $this->api_key = $api_key;
  }

  private function connect($post) {
    $conn = curl_init();
    curl_setopt($conn, CURLOPT_URL, $this->api_url);
    curl_setopt($conn, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($conn, CURLOPT_POST, true);
    curl_setopt($conn, CURLOPT_POSTFIELDS, http_build_query($post));
    curl_setopt($conn, CURLOPT_HEADER, false);
    $response = curl_exec($conn);
    $err = curl_error($conn);
    curl_close($conn);
    if ($err) return ['error' => 'cURL Failure: ' . $err];
    return json_decode($response, true);
  }

  public function getServices() {
    return $this->connect(['key' => $this->api_key, 'action' => 'services']);
  }

  public function addOrder($params) {
    return $this->connect(array_merge(['key' => $this->api_key, 'action' => 'add'], $params));
  }

  public function getStatus($order_id) {
    return $this->connect(['key' => $this->api_key, 'action' => 'status', 'order' => $order_id]);
  }

  public function getMultiStatus($order_ids) {
    return $this->connect(['key' => $this->api_key, 'action' => 'status', 'orders' => implode(',', (array)$order_ids)]);
  }

  public function createRefill($order_id) {
    return $this->connect(['key' => $this->api_key, 'action' => 'refill', 'order' => $order_id]);
  }

  public function cancelOrders($order_ids) {
    return $this->connect(['key' => $this->api_key, 'action' => 'cancel', 'orders' => implode(',', (array)$order_ids)]);
  }

  public function getBalance() {
    return $this->connect(['key' => $this->api_key, 'action' => 'balance']);
  }
}
?>`;

export const PLATFORM_PAGES: Record<string, PlatformPageConfig> = {
  '/instagram-smm-panel': {
    slug: '/instagram-smm-panel',
    platform: 'Instagram',
    kicker: 'Wholesale Instagram Growth Infrastructure',
    titlePrefix: 'Premium',
    titleHighlight: 'Instagram SMM Panel',
    titleSuffix: 'for Professional Growth',
    description:
      'Scale your presence with high-retention followers, viral Reel views, and targeted Indian likes. Wholesale Instagram services starting from ₹0.45 per 1,000.',
    accentText: 'text-pink-600',
    accentBg: 'bg-pink-600 hover:bg-pink-700',
    accentSoft: 'bg-pink-50 text-pink-700',
    accentBorder: 'border-pink-200',
    terminalTitle: 'Instagram Growth Console',
    terminalSubtitle: 'Real Profile Discovery & Explore Multiplier',
    terminalTag: 'Explore Ready',
    stats: [
      { label: 'Execution Time', value: '0.02s', sub: 'API Dispatch' },
      { label: 'Drop Rate', value: '0–1%', sub: 'Auto-Refill' },
      { label: 'Account Safety', value: '100%', sub: 'No Password' },
    ],
    metrics: [
      { label: 'Followers', badge: '+12.4K', value: '284.9K', note: 'Indian HQ' },
      { label: 'Reels Reach', badge: 'Viral Boost', value: '1.84M', note: '92% Explore' },
      { label: 'Likes & Saves', badge: 'Organic Mix', value: '48.2K', note: 'Gradual Drip' },
    ],
    speedSpecs: [
      { label: 'Delivery Window', value: '100 – 5K / hr' },
      { label: 'Audience Profile', value: 'Tier 1 & India' },
      { label: 'Warranty Refill', value: '30 – 365 Days' },
    ],
    liveStream: [
      { label: '100K Reel Views', status: 'Delivered' },
      { label: '5K Indian Followers', status: 'Fulfilling' },
      { label: '2.5K Post Likes', status: 'Completed' },
    ],
    whatIsTitle: 'What is an Instagram SMM Panel?',
    whatIsBody:
      'An Instagram SMM (Social Media Marketing) panel is an automated dashboard where creators, D2C brands, and agencies order followers, Reel views, likes, comments, and saves at wholesale rates with REST API support and refill safeguards.',
    features: [
      { title: 'Non-Drop Indian Followers', body: 'Authenticated Indian accounts delivered gradually without password access.' },
      { title: 'Explore-Boosting Reel Views', body: 'Fast start velocity starting at ₹0.45/1K to accelerate initial Reel test pools.' },
      { title: 'Custom Comment Packages', body: 'Supply custom line-by-line replies for product launches and giveaways.' },
    ],
    faqs: [
      { q: 'Do you ever ask for my Instagram password?', a: 'Never. Every order uses only your public profile link or post URL.' },
      { q: 'How fast do Instagram Reel views start?', a: 'Most Reel view servers start within 1–3 minutes after order confirmation.' },
    ],
  },
  '/youtube-smm-panel': {
    slug: '/youtube-smm-panel',
    platform: 'YouTube',
    kicker: 'Wholesale YouTube Growth & Monetization',
    titlePrefix: 'Trusted',
    titleHighlight: 'YouTube SMM Panel',
    titleSuffix: 'for Watch Time & Views',
    description:
      'Accelerate YouTube Partner Program monetization with 4,000 watch hours, AdWords TrueView views, and high-retention subscribers starting from ₹50.40/1K.',
    accentText: 'text-red-600',
    accentBg: 'bg-red-600 hover:bg-red-700',
    accentSoft: 'bg-red-50 text-red-700',
    accentBorder: 'border-red-200',
    terminalTitle: 'YouTube Monetization Console',
    terminalSubtitle: 'Watch Hours, AdWords Views & Retention Tracking',
    terminalTag: 'YPP Compliant',
    stats: [
      { label: 'Watch Retention', value: '3–6m', sub: 'Per Session' },
      { label: 'Refill Coverage', value: 'Lifetime', sub: 'Select Servers' },
      { label: 'AdSense Safety', value: '100%', sub: 'Safe Sources' },
    ],
    metrics: [
      { label: 'Watch Hours', badge: '+4,000 hrs', value: '4,120h', note: 'Studio Verified' },
      { label: 'TrueView Ads', badge: 'Real Traffic', value: '920K', note: 'Global / India' },
      { label: 'Subscribers', badge: 'High Retention', value: '18.4K', note: 'Gradual Drip' },
    ],
    speedSpecs: [
      { label: 'Watch Hours Speed', value: '400 – 800 hrs / day' },
      { label: 'Start Window', value: '0 – 6 Hours' },
      { label: 'Warranty Refill', value: '60 Days – Lifetime' },
    ],
    liveStream: [
      { label: '1,000 Watch Hours', status: 'Fulfilling' },
      { label: '50K AdWords Views', status: 'Delivered' },
      { label: '500 Real Subscribers', status: 'Completed' },
    ],
    whatIsTitle: 'How does the YouTube SMM Panel help channels monetize?',
    whatIsBody:
      'Our YouTube servers focus on watch duration and AdWords discovery rather than raw click spikes. Gradual delivery over 7–14 days keeps analytics charts clean for YouTube Partner Program review.',
    features: [
      { title: '4,000 Watch Hours Packages', body: 'Updates inside YouTube Studio Earn tab with 30-day automatic refill protection.' },
      { title: 'Google AdWords TrueView', body: 'Direct in-stream skip-ad views suitable for music labels and brand launches.' },
      { title: 'Drip-Feed Subscribers', body: 'Steady natural daily pacing to keep subscriber growth realistic.' },
    ],
    faqs: [
      { q: 'How long should my video be for Watch Hours?', a: 'At least one public video should be 60 minutes or longer for optimal pacing.' },
      { q: 'Are AdWords views safe for monetized channels?', a: 'Yes, they originate directly from Google Ads campaigns.' },
    ],
  },
  '/telegram-smm-panel': {
    slug: '/telegram-smm-panel',
    platform: 'Telegram',
    kicker: 'Wholesale Telegram Community Infrastructure',
    titlePrefix: 'Fastest',
    titleHighlight: 'Telegram SMM Panel',
    titleSuffix: 'for Members & Post Views',
    description:
      'Grow trading channels, prediction groups, and broadcast communities with non-drop Indian members, automated eye views, and randomized emoji reactions.',
    accentText: 'text-sky-600',
    accentBg: 'bg-sky-600 hover:bg-sky-700',
    accentSoft: 'bg-sky-50 text-sky-700',
    accentBorder: 'border-sky-200',
    terminalTitle: 'Telegram Broadcast Console',
    terminalSubtitle: 'Members, Auto Post Views & Reaction Mix',
    terminalTag: 'Instant Start',
    stats: [
      { label: 'Start Time', value: '0–2m', sub: 'Instant Queue' },
      { label: 'Daily Capacity', value: '500K', sub: 'Members / Day' },
      { label: 'Refill Window', value: '60 Days', sub: 'Auto-Check' },
    ],
    metrics: [
      { label: 'Members', badge: '+22K', value: '148.2K', note: 'Non-Drop' },
      { label: 'Post Views', badge: 'Auto 20', value: '64.5K', note: 'Instant Eye' },
      { label: 'Reactions', badge: 'Positive Mix', value: '9.2K', note: '👍 🔥 ❤️' },
    ],
    speedSpecs: [
      { label: 'Members Speed', value: '5K – 50K / day' },
      { label: 'Post View Start', value: 'Instant' },
      { label: 'Warranty Refill', value: '30 – 60 Days' },
    ],
    liveStream: [
      { label: '10K Channel Members', status: 'Fulfilling' },
      { label: '25K Auto Post Views', status: 'Delivered' },
      { label: '1K Emoji Reactions', status: 'Completed' },
    ],
    whatIsTitle: 'Why scale Telegram with wholesale API nodes?',
    whatIsBody:
      'Telegram users judge channel authority immediately by subscriber count and recent post view ratios. Automating both simultaneously establishes trust for advertisers and community members.',
    features: [
      { title: 'Non-Drop Channel Members', body: 'Stable member retention protected by 30–60 day automatic refills.' },
      { title: 'Auto Last-20 Post Views', body: 'Backfill organic-looking eye counts across your entire recent feed.' },
      { title: 'Positive Emoji Reactions', body: 'Instant reactions to amplify important announcements and polls.' },
    ],
    faqs: [
      { q: 'Does it work on private invite links?', a: 'Public channels and groups are supported on standard servers; invite-link servers are tagged in the catalog.' },
      { q: 'Can I schedule automatic views on future posts?', a: 'Yes, select Drip-Feed or contact support for auto-subscription slots.' },
    ],
  },
  '/facebook-smm-panel': {
    slug: '/facebook-smm-panel',
    platform: 'Facebook',
    kicker: 'Wholesale Facebook Page & Reels Growth',
    titlePrefix: 'Reliable',
    titleHighlight: 'Facebook SMM Panel',
    titleSuffix: 'for Pages, Likes & Reels',
    description:
      'Build B2B brand authority and reach Facebook monetization milestones with dual page likes + followers, video views, and safe post engagement.',
    accentText: 'text-blue-600',
    accentBg: 'bg-blue-600 hover:bg-blue-700',
    accentSoft: 'bg-blue-50 text-blue-700',
    accentBorder: 'border-blue-200',
    terminalTitle: 'Facebook Authority Console',
    terminalSubtitle: 'Page Followers, Video Views & Reels Scaling',
    terminalTag: 'B2B Ready',
    stats: [
      { label: 'Start Window', value: '10–30m', sub: 'Stable Start' },
      { label: 'Retention', value: '30–90d', sub: 'Refill Safe' },
      { label: 'Reels Rate', value: '₹1.90', sub: 'Per 1,000' },
    ],
    metrics: [
      { label: 'Page Likes', badge: 'Dual Sync', value: '82.4K', note: 'India / Mix' },
      { label: 'Video Views', badge: 'Monetize', value: '1.1M', note: 'Fast Start' },
      { label: 'Engagement', badge: 'Natural', value: '14.3K', note: 'Safe Pacing' },
    ],
    speedSpecs: [
      { label: 'Page Likes Speed', value: '2K – 10K / day' },
      { label: 'Video Views Speed', value: '100K / day' },
      { label: 'Warranty Refill', value: '30 – 90 Days' },
    ],
    liveStream: [
      { label: '5K Page Likes+Followers', status: 'Delivered' },
      { label: '50K Reels Views', status: 'Fulfilling' },
      { label: '1K Post Likes', status: 'Completed' },
    ],
    whatIsTitle: 'What is a Facebook SMM Panel?',
    whatIsBody:
      'A Facebook SMM panel supplies businesses and digital agencies with wholesale page likes, profile followers, livestream viewers, and Reels views to build immediate credibility across local markets.',
    features: [
      { title: 'Dual Likes + Followers', body: 'Satisfies both legacy page likes and new Meta profile follower counts.' },
      { title: 'Reels & Watch Views', body: 'Low-cost wholesale video views starting at ₹1.90 per 1,000.' },
      { title: 'Automated Refill Support', body: 'Protected by 30-to-90-day warranty windows.' },
    ],
    faqs: [
      { q: 'Must my Facebook page be public?', a: 'Yes, disable country or age restrictions before submitting an order.' },
    ],
  },
  '/tiktok-smm-panel': {
    slug: '/tiktok-smm-panel',
    platform: 'TikTok',
    kicker: 'Wholesale TikTok FYP & Viral Infrastructure',
    titlePrefix: 'High-Speed',
    titleHighlight: 'TikTok SMM Panel',
    titleSuffix: 'for Views, Likes & Followers',
    description:
      'Unlock rapid FYP momentum with direct root-node TikTok video views starting at ₹0.35/1K alongside high-retention followers and instant likes.',
    accentText: 'text-slate-900',
    accentBg: 'bg-slate-900 hover:bg-slate-800',
    accentSoft: 'bg-slate-100 text-slate-800',
    accentBorder: 'border-slate-300',
    terminalTitle: 'TikTok Viral Console',
    terminalSubtitle: 'FYP Velocity & LIVE Eligibility Growth',
    terminalTag: 'Direct Root',
    stats: [
      { label: 'Starting Rate', value: '₹0.35', sub: 'Per 1K Views' },
      { label: 'Daily Volume', value: '1M+', sub: 'Views / Day' },
      { label: 'Refill Policy', value: '30 Days', sub: 'Followers' },
    ],
    metrics: [
      { label: 'FYP Views', badge: 'Instant', value: '3.2M', note: 'Non-Drop' },
      { label: 'Followers', badge: 'LIVE Ready', value: '41.8K', note: 'R30 Safe' },
      { label: 'Video Likes', badge: 'Fast Mix', value: '128K', note: 'High Ratio' },
    ],
    speedSpecs: [
      { label: 'Views Speed', value: '1M / day' },
      { label: 'Followers Speed', value: '10K / day' },
      { label: 'Start Window', value: 'Instant' },
    ],
    liveStream: [
      { label: '250K FYP Views', status: 'Delivered' },
      { label: '2K Real Followers', status: 'Fulfilling' },
      { label: '10K Video Likes', status: 'Completed' },
    ],
    whatIsTitle: 'Why use a direct TikTok SMM Panel?',
    whatIsBody:
      'Consistent early views, saves, and likes help video launches gain immediate social credibility and reach LIVE streaming thresholds faster.',
    features: [
      { title: 'Ultra-Cheap FYP Views', body: 'Wholesale pricing starting from just ₹0.35 per 1,000 video views.' },
      { title: 'LIVE Threshold Followers', body: 'Stable followers backed by a 30-day refill guarantee.' },
      { title: 'Instant Video Likes', body: 'Balanced engagement ratios delivered within minutes.' },
    ],
    faqs: [
      { q: 'Can I place orders from international regions?', a: 'Yes, TikTok services support public URLs worldwide.' },
    ],
  },
  '/twitter-trending-services': {
    slug: '/twitter-trending-services',
    platform: 'Twitter / X',
    kicker: 'Wholesale Twitter / X Impressions & Growth',
    titlePrefix: 'Real-Time',
    titleHighlight: 'Twitter / X SMM Panel',
    titleSuffix: 'for Trending Reach',
    description:
      'Amplify tweet impressions, followers, and campaign reach with rapid API dispatch built for brands, creators, and PR agencies.',
    accentText: 'text-slate-800',
    accentBg: 'bg-slate-900 hover:bg-slate-800',
    accentSoft: 'bg-slate-100 text-slate-700',
    accentBorder: 'border-slate-300',
    terminalTitle: 'X Discovery Console',
    terminalSubtitle: 'Impressions, Followers & Hashtag Velocity',
    terminalTag: 'High Velocity',
    stats: [
      { label: 'Impressions', value: '₹2.10', sub: 'Per 1K Views' },
      { label: 'Speed', value: '250K', sub: 'Daily Max' },
      { label: 'Refill', value: '30 Days', sub: 'Followers' },
    ],
    metrics: [
      { label: 'Impressions', badge: 'Ad Rev', value: '5.4M', note: 'Instant' },
      { label: 'Followers', badge: 'Global', value: '29.6K', note: 'R30 Safe' },
      { label: 'Retweets', badge: 'Amplify', value: '8.1K', note: 'Organic Pace' },
    ],
    speedSpecs: [
      { label: 'Impression Speed', value: '250K / day' },
      { label: 'Follower Speed', value: '5K / day' },
      { label: 'Start Window', value: 'Instant – 30m' },
    ],
    liveStream: [
      { label: '100K Impressions', status: 'Delivered' },
      { label: '1K Profile Followers', status: 'Fulfilling' },
    ],
    whatIsTitle: 'How do X / Twitter SMM services support creators?',
    whatIsBody:
      'Strong impression volume supports creator monetization requirements while steady follower velocity builds authority for founders, PR campaigns, and web3 announcements.',
    features: [
      { title: 'Creator Ad-Rev Impressions', body: 'Low-cost tweet views delivered rapidly across public threads.' },
      { title: 'Realistic Profile Followers', body: 'Avatars, bios, and 30-day refill warranty.' },
      { title: 'API Automation', body: 'Batch-submit PR tweet boosts straight from your dashboard or REST API.' },
    ],
    faqs: [
      { q: 'Must my X profile remain unlocked?', a: 'Yes, protected/private tweets cannot receive impressions or likes.' },
    ],
  },
  '/linkedin-smm-panel': {
    slug: '/linkedin-smm-panel',
    platform: 'LinkedIn',
    kicker: 'Wholesale LinkedIn B2B Authority',
    titlePrefix: 'Executive',
    titleHighlight: 'LinkedIn SMM Panel',
    titleSuffix: 'for B2B Growth',
    description:
      'Scale SaaS company pages, executive thought-leadership posts, and corporate profile credibility safely with drip-feed B2B delivery.',
    accentText: 'text-blue-700',
    accentBg: 'bg-blue-700 hover:bg-blue-800',
    accentSoft: 'bg-blue-50 text-blue-700',
    accentBorder: 'border-blue-200',
    terminalTitle: 'LinkedIn B2B Console',
    terminalSubtitle: 'Company Followers & Executive Post Reach',
    terminalTag: 'Enterprise Safe',
    stats: [
      { label: 'Refill Window', value: '60 Days', sub: 'Company Page' },
      { label: 'Pacing', value: 'Drip', sub: 'Natural Growth' },
      { label: 'Safety', value: '100%', sub: 'No Login' },
    ],
    metrics: [
      { label: 'Page Followers', badge: 'B2B Mix', value: '19.4K', note: '60d Refill' },
      { label: 'Post Likes', badge: 'Executive', value: '4.2K', note: 'Safe Drip' },
      { label: 'Impressions', badge: 'Feed Boost', value: '210K', note: 'Gradual' },
    ],
    speedSpecs: [
      { label: 'Company Speed', value: '1K / day' },
      { label: 'Post Likes Speed', value: '2K / day' },
      { label: 'Start Time', value: '0 – 2 Hours' },
    ],
    liveStream: [
      { label: '500 Company Followers', status: 'Fulfilling' },
      { label: '300 Post Likes', status: 'Completed' },
    ],
    whatIsTitle: 'Why B2B brands invest in LinkedIn social proof',
    whatIsBody:
      'Prospects check company page size before booking enterprise demos. Safe, paced LinkedIn followers and post engagement make outbound campaigns convert more consistently.',
    features: [
      { title: 'Company Page Authority', body: 'Professional-looking followers with 60-day refill coverage.' },
      { title: 'Thought-Leadership Likes', body: 'Support founder announcements, hiring posts, and product launches.' },
      { title: 'Strict Privacy', body: 'Public URLs only—never requests LinkedIn credentials or cookies.' },
    ],
    faqs: [
      { q: 'Are personal profiles and company pages both supported?', a: 'Yes, select the matching service category inside the Services Catalog.' },
    ],
  },
  '/spotify-smm-panel': {
    slug: '/spotify-smm-panel',
    platform: 'Spotify',
    kicker: 'Wholesale Spotify Promotion for Artists',
    titlePrefix: 'Artist-First',
    titleHighlight: 'Spotify SMM Panel',
    titleSuffix: 'for Streams & Listeners',
    description:
      'Boost track streams and monthly listeners for independent artists, podcasts, and labels using organic-paced Tier-1 geographic playlists.',
    accentText: 'text-emerald-600',
    accentBg: 'bg-emerald-600 hover:bg-emerald-700',
    accentSoft: 'bg-emerald-50 text-emerald-700',
    accentBorder: 'border-emerald-200',
    terminalTitle: 'Spotify Artist Console',
    terminalSubtitle: 'Royalty-Eligible Streams & Monthly Listeners',
    terminalTag: 'Tier-1 Geo',
    stats: [
      { label: 'Streams Rate', value: '₹26.00', sub: 'Per 1K Plays' },
      { label: 'Retention', value: 'Lifetime', sub: 'Non-Drop' },
      { label: 'Pacing', value: 'Organic', sub: 'Drip-Feed' },
    ],
    metrics: [
      { label: 'Track Streams', badge: 'Tier-1', value: '680K', note: 'Royalty Safe' },
      { label: 'Listeners', badge: 'Monthly', value: '94.2K', note: 'Steady Curve' },
      { label: 'Saves', badge: 'Playlist', value: '12.6K', note: 'High Signal' },
    ],
    speedSpecs: [
      { label: 'Streams Speed', value: '10K – 30K / day' },
      { label: 'Listeners Speed', value: '5K / day' },
      { label: 'Start Window', value: '1 – 6 Hours' },
    ],
    liveStream: [
      { label: '25K Track Streams', status: 'Fulfilling' },
      { label: '5K Monthly Listeners', status: 'Delivered' },
    ],
    whatIsTitle: 'Safe Spotify promotion for independent musicians',
    whatIsBody:
      'We pace streams evenly across USA, UK, European, and Indian listener pools to maintain natural Spotify for Artists reporting curves.',
    features: [
      { title: 'Royalty-Eligible Plays', body: 'Structured playlist delivery designed for long-term release catalogs.' },
      { title: 'Monthly Listener Growth', body: 'Lift artist profile authority ahead of press pitches and tours.' },
      { title: 'Zero Account Risk', body: 'Public track or artist links only—no distributor login required.' },
    ],
    faqs: [
      { q: 'When do Spotify streams update inside Spotify for Artists?', a: 'Spotify for Artists refreshes stream stats once every 24 hours.' },
    ],
  },
};

export const SLA_MATRIX = [
  { platform: 'Instagram Growth', start: '0 – 15 Minutes', capacity: '10K – 100K / Day', warranty: '30 – 365 Days', cancel: 'Via Support Ticket', refund: 'Manual review only' },
  { platform: 'YouTube Views & Subs', start: '0 – 1 Hour', capacity: '5K – 50K / Day', warranty: 'Lifetime Guaranteed', cancel: 'Via Support Ticket', refund: 'Manual review only' },
  { platform: 'Telegram Members/Views', start: '0 – 2 Minutes', capacity: '50K – 500K / Day', warranty: '30 – 60 Days', cancel: 'Via Support Ticket', refund: 'Manual review only' },
  { platform: 'Facebook Page Likes', start: '10 – 30 Minutes', capacity: '2K – 20K / Day', warranty: '30 – 90 Days', cancel: 'Via Support Ticket', refund: 'Manual review only' },
  { platform: 'Wholesale REST API', start: '< 250ms API ping', capacity: 'Unlimited Threads', warranty: 'Per Endpoint Tag', cancel: 'Disabled (Ticket)', refund: 'Manual review only' },
];

export const VIDEO_TUTORIALS = [
  { title: 'How to Create an Account & Add Funds via UPI QR', duration: '03:18', category: 'Getting Started', summary: 'Walk through instant registration, scanning the dynamic Paytm/PhonePe QR code, and verifying automatic wallet credits.' },
  { title: 'Placing Your First Instagram Followers & Reel Views Order', duration: '04:42', category: 'Orders', summary: 'Learn how to choose between Indian non-drop followers and viral Reel views while configuring safe quantities.' },
  { title: 'Using Drip-Feed & Mass Order for Agency Campaigns', duration: '06:05', category: 'Resellers', summary: 'Split bulk campaigns across staggered intervals and submit 50+ client URLs in one click using the ID | Link | Qty format.' },
  { title: 'Connecting PulseSMM REST API v2 to Your Child Panel', duration: '07:20', category: 'API', summary: 'Generate your API key, call action=services, sync pricing automatically, and enable webhook status polling.' },
  { title: 'Reaching 4,000 YouTube Watch Hours Safely', duration: '05:54', category: 'YouTube', summary: 'Video length requirements, pacing best practices, and how to track verified watch time inside YouTube Studio.' },
  { title: 'Tracking Order Status & Opening Support Tickets', duration: '02:51', category: 'Support', summary: 'Check order progress timelines, request eligible refills, and submit a Support Ticket for failed or partial order reviews.' },
];
