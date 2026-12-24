/**
 * Firestore Security Rules Emulator Suite Tests (Phase A — PulseSMM)
 *
 * REQUIRES Java 21+ to execute locally or in CI (Java is not installed in the
 * AI Studio preview container, so these tests are NOT executed automatically here).
 *
 * To run locally or in GitHub Actions (with Java 21+ installed):
 *   npm install --save-dev @firebase/rules-unit-testing
 *   firebase emulators:exec --only firestore "npx tsx --test firestore.rules.test.ts"
 */
import test, { after, before, beforeEach } from 'node:test';
import fs from 'node:fs';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';

const PROJECT_ID = 'gen-lang-client-0631815015';
let testEnv: RulesTestEnvironment;

function validUserProfile(uid: string, email: string) {
  return {
    uid,
    username: 'creator_alice',
    email,
    firstName: 'Alice',
    lastName: 'Creator',
    whatsapp: '+919876543210',
    photoURL: 'https://lh3.googleusercontent.com/a/example-photo',
    apiKey: 'psm_live_0123456789abcdef0123456789abcdef',
    authProvider: 'google',
    tier: 'Reseller',
    balanceInr: 0,
    spentMonthInr: 0,
    totalOrders: 0,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
}

before(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: fs.readFileSync('firestore.rules', 'utf8'),
    },
  });
});

beforeEach(async () => {
  await testEnv.clearFirestore();
});

after(async () => {
  await testEnv.cleanup();
});

test('1. Verified owner can create and read own profile with zeroed financial fields', async () => {
  const aliceDb = testEnv.authenticatedContext('alice_uid', {
    email: 'alice@example.com',
    email_verified: true,
  }).firestore();
  await assertSucceeds(
    setDoc(doc(aliceDb, 'users', 'alice_uid'), validUserProfile('alice_uid', 'alice@example.com'))
  );
  await assertSucceeds(getDoc(doc(aliceDb, 'users', 'alice_uid')));
});

test('2. Unauthenticated read is denied', async () => {
  const anonDb = testEnv.unauthenticatedContext().firestore();
  await assertFails(getDoc(doc(anonDb, 'users', 'alice_uid')));
});

test('3. Cross-user profile read (PII leak) is denied', async () => {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'users', 'alice_uid'), validUserProfile('alice_uid', 'alice@example.com'));
  });
  const bobDb = testEnv.authenticatedContext('bob_uid', {
    email: 'bob@example.com',
    email_verified: true,
  }).firestore();
  await assertFails(getDoc(doc(bobDb, 'users', 'alice_uid')));
});

test('4. Unverified email spoofing is denied', async () => {
  const spoofDb = testEnv.authenticatedContext('alice_uid', {
    email: 'alice@example.com',
    email_verified: false,
  }).firestore();
  await assertFails(
    setDoc(doc(spoofDb, 'users', 'alice_uid'), validUserProfile('alice_uid', 'alice@example.com'))
  );
});

test('5. Collection list enumeration on /users is denied', async () => {
  const aliceDb = testEnv.authenticatedContext('alice_uid', {
    email: 'alice@example.com',
    email_verified: true,
  }).firestore();
  await assertFails(getDocs(collection(aliceDb, 'users')));
});

test('6. Self-assigned starting balance > 0 on create is denied', async () => {
  const aliceDb = testEnv.authenticatedContext('alice_uid', {
    email: 'alice@example.com',
    email_verified: true,
  }).firestore();
  await assertFails(
    setDoc(doc(aliceDb, 'users', 'alice_uid'), {
      ...validUserProfile('alice_uid', 'alice@example.com'),
      balanceInr: 10000,
    })
  );
});

test('7. Client balance tampering on update is denied', async () => {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'users', 'alice_uid'), validUserProfile('alice_uid', 'alice@example.com'));
  });
  const aliceDb = testEnv.authenticatedContext('alice_uid', {
    email: 'alice@example.com',
    email_verified: true,
  }).firestore();
  await assertFails(
    updateDoc(doc(aliceDb, 'users', 'alice_uid'), {
      balanceInr: 500,
      updatedAt: serverTimestamp(),
    })
  );
});

test('8. Tier privilege escalation and shadow field injection are denied', async () => {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'users', 'alice_uid'), validUserProfile('alice_uid', 'alice@example.com'));
  });
  const aliceDb = testEnv.authenticatedContext('alice_uid', {
    email: 'alice@example.com',
    email_verified: true,
  }).firestore();
  await assertFails(
    updateDoc(doc(aliceDb, 'users', 'alice_uid'), {
      tier: 'Agency VIP',
      updatedAt: serverTimestamp(),
    })
  );
  await assertFails(
    updateDoc(doc(aliceDb, 'users', 'alice_uid'), {
      isAdmin: true,
      updatedAt: serverTimestamp(),
    })
  );
});

test('9. Unsafe photoURL scheme and forged client timestamp are denied', async () => {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'users', 'alice_uid'), validUserProfile('alice_uid', 'alice@example.com'));
  });
  const aliceDb = testEnv.authenticatedContext('alice_uid', {
    email: 'alice@example.com',
    email_verified: true,
  }).firestore();
  await assertFails(
    updateDoc(doc(aliceDb, 'users', 'alice_uid'), {
      photoURL: 'javascript:alert(1)',
      updatedAt: serverTimestamp(),
    })
  );
  await assertFails(
    updateDoc(doc(aliceDb, 'users', 'alice_uid'), {
      username: 'new_handle',
      updatedAt: new Date('2020-01-01T00:00:00Z'),
    })
  );
});

test('10. Delete user profile and access to reserved server-only collections are denied', async () => {
  const aliceDb = testEnv.authenticatedContext('alice_uid', {
    email: 'alice@example.com',
    email_verified: true,
  }).firestore();
  await assertFails(deleteDoc(doc(aliceDb, 'users', 'alice_uid')));
  await assertFails(
    setDoc(doc(aliceDb, 'wallet_ledger', 'entry_1'), { uid: 'alice_uid', amountInr: 100 })
  );
  await assertFails(
    setDoc(doc(aliceDb, 'payments', 'pay_1'), { uid: 'alice_uid', status: 'paid' })
  );
  await assertFails(
    setDoc(doc(aliceDb, 'orders', 'ord_1'), { uid: 'alice_uid', status: 'paid' })
  );
  await assertFails(getDoc(doc(aliceDb, 'admins', 'alice_uid')));
  await assertFails(setDoc(doc(aliceDb, 'admins', 'alice_uid'), { role: 'super_admin' }));
  await assertFails(getDoc(doc(aliceDb, 'audit_logs', 'log_1')));
  await assertFails(getDoc(doc(aliceDb, 'idempotency_keys', 'key_1')));
});

test('11. Owner can legitimately update profile display fields and rotate apiKey', async () => {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'users', 'alice_uid'), validUserProfile('alice_uid', 'alice@example.com'));
  });
  const aliceDb = testEnv.authenticatedContext('alice_uid', {
    email: 'alice@example.com',
    email_verified: true,
  }).firestore();
  await assertSucceeds(
    updateDoc(doc(aliceDb, 'users', 'alice_uid'), {
      username: 'alice_updated',
      updatedAt: serverTimestamp(),
    })
  );
  await assertSucceeds(
    updateDoc(doc(aliceDb, 'users', 'alice_uid'), {
      apiKey: 'psm_live_fedcba9876543210fedcba9876543210',
      updatedAt: serverTimestamp(),
    })
  );
});
