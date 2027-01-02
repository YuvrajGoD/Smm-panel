import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ADMIN_ROLE_PRESETS,
  ALL_STAFF_PERMISSIONS,
  canAccessAdminTab,
  DEFAULT_ADMIN_STAFF,
  getAllowedTabsForAdmin,
  hasAdminPermission,
  resolveEffectivePermissions,
  sanitizeAdminPermissions,
} from './adminPermissions.ts';

test('sanitizeAdminPermissions filters unknown keys, deduplicates, and preserves canonical order', () => {
  const cleaned = sanitizeAdminPermissions([
    'tickets',
    'hack_everything',
    'add_funds',
    'tickets',
    123,
    null,
    ' verify_payments ',
  ]);
  assert.deepEqual(cleaned, ['add_funds', 'verify_payments', 'tickets']);
});

test('resolveEffectivePermissions grants owner all, keeps legacy null staff full, and respects explicit arrays including empty', () => {
  assert.deepEqual(resolveEffectivePermissions('owner', []), ALL_STAFF_PERMISSIONS);
  assert.deepEqual(resolveEffectivePermissions('staff', null), ALL_STAFF_PERMISSIONS);
  assert.deepEqual(resolveEffectivePermissions('staff', undefined), ALL_STAFF_PERMISSIONS);
  assert.deepEqual(resolveEffectivePermissions('staff', []), []);
  assert.deepEqual(resolveEffectivePermissions('staff', ['tickets']), ['tickets']);
});

test('tab & permission helpers restrict tickets-only and add-funds-only admins accurately', () => {
  const ticketsAdmin = { role: 'staff' as const, permissions: ['tickets' as const] };
  assert.equal(hasAdminPermission(ticketsAdmin, 'tickets'), true);
  assert.equal(hasAdminPermission(ticketsAdmin, 'add_funds'), false);
  assert.equal(canAccessAdminTab(ticketsAdmin, 'tickets'), true);
  assert.equal(canAccessAdminTab(ticketsAdmin, 'customers'), false);
  assert.deepEqual(getAllowedTabsForAdmin(ticketsAdmin), ['tickets']);

  const fundsAdmin = {
    role: 'staff' as const,
    permissions: ['view_customers' as const, 'add_funds' as const],
  };
  assert.deepEqual(getAllowedTabsForAdmin(fundsAdmin), ['customers']);
  assert.equal(hasAdminPermission(fundsAdmin, 'verify_payments'), false);

  const ticketsPreset = ADMIN_ROLE_PRESETS.find((p) => p.id === 'tickets_only');
  assert.deepEqual(ticketsPreset?.permissions, ['tickets']);
});

test('DEFAULT_ADMIN_STAFF grants manish.help.offcial@gmail.com operations access without funds, sales, or deposits', () => {
  const manish = DEFAULT_ADMIN_STAFF.find((s) => s.email === 'manish.help.offcial@gmail.com');
  assert.ok(manish);
  assert.equal(manish.role, 'staff');
  assert.equal(manish.active, true);
  assert.equal(hasAdminPermission(manish, 'view_orders'), true);
  assert.equal(hasAdminPermission(manish, 'manage_orders'), true);
  assert.equal(hasAdminPermission(manish, 'view_customers'), true);
  assert.equal(hasAdminPermission(manish, 'tickets'), true);
  assert.equal(hasAdminPermission(manish, 'catalog'), true);
  assert.equal(hasAdminPermission(manish, 'view_staff'), true);
  assert.equal(hasAdminPermission(manish, 'add_funds'), false);
  assert.equal(hasAdminPermission(manish, 'overview'), false);
  assert.equal(hasAdminPermission(manish, 'manage_expenses'), false);
  assert.equal(hasAdminPermission(manish, 'view_payments'), false);
  assert.equal(hasAdminPermission(manish, 'verify_payments'), false);
  assert.deepEqual(getAllowedTabsForAdmin(manish), [
    'orders',
    'catalog',
    'tickets',
    'customers',
    'staff',
  ]);
});
