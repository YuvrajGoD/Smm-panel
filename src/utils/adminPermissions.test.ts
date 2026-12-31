import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ADMIN_ROLE_PRESETS,
  ALL_STAFF_PERMISSIONS,
  canAccessAdminTab,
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
