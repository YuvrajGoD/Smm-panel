export type AdminPermission =
  | 'overview'
  | 'manage_expenses'
  | 'view_orders'
  | 'manage_orders'
  | 'view_customers'
  | 'add_funds'
  | 'view_payments'
  | 'verify_payments'
  | 'tickets'
  | 'catalog'
  | 'view_staff';

export type AdminPermissionGroup =
  | 'Analytics'
  | 'Orders'
  | 'Customers & Funds'
  | 'Payments'
  | 'Support'
  | 'Catalog & Team';

export interface AdminPermissionMeta {
  key: AdminPermission;
  label: string;
  shortLabel: string;
  description: string;
  group: AdminPermissionGroup;
}

export const ADMIN_PERMISSION_LIST: AdminPermissionMeta[] = [
  {
    key: 'overview',
    label: 'View Overview & KPIs',
    shortLabel: 'Overview',
    description: 'Read revenue, order stats, provider balance, and expense summaries.',
    group: 'Analytics',
  },
  {
    key: 'manage_expenses',
    label: 'Add Business Expenses',
    shortLabel: 'Expenses',
    description: 'Record gateway fees, provider top-ups, and operating expenses.',
    group: 'Analytics',
  },
  {
    key: 'view_orders',
    label: 'View Orders & Graphs',
    shortLabel: 'View Orders',
    description: 'Inspect customer orders, status history, and delivery batch graphs.',
    group: 'Orders',
  },
  {
    key: 'manage_orders',
    label: 'Manage & Dispatch Orders',
    shortLabel: 'Manage Orders',
    description: 'Sync with provider, retry dispatch, push batches, and change order status.',
    group: 'Orders',
  },
  {
    key: 'view_customers',
    label: 'View Customers & History',
    shortLabel: 'Customers',
    description: 'View customer accounts, wallet balances, and adjustment history.',
    group: 'Customers & Funds',
  },
  {
    key: 'add_funds',
    label: 'Add Customer Funds (up to ₹100)',
    shortLabel: 'Add Funds (≤₹100)',
    description: 'Add up to ₹100 per transaction with OTP. Only the owner can add >₹100 or deduct funds.',
    group: 'Customers & Funds',
  },
  {
    key: 'view_payments',
    label: 'View Payments & Ledger',
    shortLabel: 'View Payments',
    description: 'View UPI QR sessions, payment telemetry, gateway health, and ledger.',
    group: 'Payments',
  },
  {
    key: 'verify_payments',
    label: 'Verify Payments & Cancel QR',
    shortLabel: 'Verify Payments',
    description: 'Recheck/verify unpaid payments with OTP and cancel stuck QR sessions.',
    group: 'Payments',
  },
  {
    key: 'tickets',
    label: 'Tickets & Contact Inquiries',
    shortLabel: 'Tickets',
    description: 'Reply, update, close, delete tickets, and manage contact inquiries.',
    group: 'Support',
  },
  {
    key: 'catalog',
    label: 'Manage Services & Provider',
    shortLabel: 'Catalog',
    description: 'Edit services, markups, active toggles, and run provider service tests.',
    group: 'Catalog & Team',
  },
  {
    key: 'view_staff',
    label: 'View Staff & Audit Logs',
    shortLabel: 'Staff Logs',
    description: 'Read-only view of staff allowlist and audit logs (only owner can edit staff).',
    group: 'Catalog & Team',
  },
];

export const ALL_STAFF_PERMISSIONS: AdminPermission[] = ADMIN_PERMISSION_LIST.map((p) => p.key);

const VALID_ADMIN_PERMISSION_SET = new Set<AdminPermission>(ALL_STAFF_PERMISSIONS);

export const ADMIN_PERMISSION_GROUPS: AdminPermissionGroup[] = [
  'Support',
  'Customers & Funds',
  'Payments',
  'Orders',
  'Analytics',
  'Catalog & Team',
];

export interface AdminRolePreset {
  id: string;
  label: string;
  permissions: AdminPermission[];
}

export const ADMIN_ROLE_PRESETS: AdminRolePreset[] = [
  {
    id: 'tickets_only',
    label: 'Tickets Only',
    permissions: ['tickets'],
  },
  {
    id: 'add_funds_only',
    label: 'Add Funds (≤₹100)',
    permissions: ['view_customers', 'add_funds'],
  },
  {
    id: 'verify_payments',
    label: 'Payment Verification',
    permissions: ['view_payments', 'verify_payments'],
  },
  {
    id: 'orders_operator',
    label: 'Orders + Tickets',
    permissions: ['view_orders', 'manage_orders', 'tickets'],
  },
  {
    id: 'operations_no_finance',
    label: 'Operations (No Funds/Deposits)',
    permissions: [
      'view_orders',
      'manage_orders',
      'view_customers',
      'tickets',
      'catalog',
      'view_staff',
    ],
  },
  {
    id: 'full_staff',
    label: 'Full Staff Access',
    permissions: [...ALL_STAFF_PERMISSIONS],
  },
];

export interface DefaultAdminStaffSeed {
  email: string;
  role: 'staff';
  active: boolean;
  permissions: AdminPermission[];
  addedBy: string;
}

export const DEFAULT_ADMIN_STAFF: DefaultAdminStaffSeed[] = [
  {
    email: 'manish.help.offcial@gmail.com',
    role: 'staff',
    active: true,
    permissions: [
      'view_orders',
      'manage_orders',
      'view_customers',
      'tickets',
      'catalog',
      'view_staff',
    ],
    addedBy: 'yuvrajfack@gmail.com',
  },
];

export function sanitizeAdminPermissions(raw: unknown): AdminPermission[] {
  if (!Array.isArray(raw)) return [];
  const chosen = new Set<AdminPermission>();
  for (const item of raw) {
    if (typeof item === 'string') {
      const trimmed = item.trim() as AdminPermission;
      if (VALID_ADMIN_PERMISSION_SET.has(trimmed)) {
        chosen.add(trimmed);
      }
    }
  }
  return ALL_STAFF_PERMISSIONS.filter((p) => chosen.has(p));
}

export function resolveEffectivePermissions(
  role: 'owner' | 'staff',
  stored: AdminPermission[] | null | undefined
): AdminPermission[] {
  if (role === 'owner') return [...ALL_STAFF_PERMISSIONS];
  if (stored === null || stored === undefined) {
    return [...ALL_STAFF_PERMISSIONS];
  }
  return sanitizeAdminPermissions(stored);
}

export function hasAdminPermission(
  admin: { role: 'owner' | 'staff'; permissions?: AdminPermission[] | null },
  permission: AdminPermission
): boolean {
  if (admin.role === 'owner') return true;
  const effective = resolveEffectivePermissions(admin.role, admin.permissions);
  return effective.includes(permission);
}

export function hasAnyAdminPermission(
  admin: { role: 'owner' | 'staff'; permissions?: AdminPermission[] | null },
  permissions: AdminPermission[]
): boolean {
  if (admin.role === 'owner') return true;
  const effective = resolveEffectivePermissions(admin.role, admin.permissions);
  return permissions.some((p) => effective.includes(p));
}

export type AdminTabKey =
  | 'overview'
  | 'orders'
  | 'catalog'
  | 'payments'
  | 'tickets'
  | 'customers'
  | 'staff';

const TAB_PERMISSION_REQUIREMENTS: Record<AdminTabKey, AdminPermission[]> = {
  overview: ['overview', 'manage_expenses'],
  orders: ['view_orders', 'manage_orders'],
  catalog: ['catalog'],
  payments: ['view_payments', 'verify_payments'],
  tickets: ['tickets'],
  customers: ['view_customers', 'add_funds'],
  staff: ['view_staff'],
};

export function canAccessAdminTab(
  admin: { role: 'owner' | 'staff'; permissions?: AdminPermission[] | null },
  tab: AdminTabKey
): boolean {
  return hasAnyAdminPermission(admin, TAB_PERMISSION_REQUIREMENTS[tab]);
}

export function getAllowedTabsForAdmin(admin: {
  role: 'owner' | 'staff';
  permissions?: AdminPermission[] | null;
}): AdminTabKey[] {
  const ordered: AdminTabKey[] = [
    'overview',
    'orders',
    'catalog',
    'payments',
    'tickets',
    'customers',
    'staff',
  ];
  return ordered.filter((t) => canAccessAdminTab(admin, t));
}

export function getPermissionShortLabel(permission: AdminPermission): string {
  return ADMIN_PERMISSION_LIST.find((p) => p.key === permission)?.shortLabel ?? permission;
}
