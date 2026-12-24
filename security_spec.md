# PulseSMM Firestore Security Specification (Phase A — Starter Tier)

## Core Data Invariants
1. **Default-deny everywhere**: Every path not explicitly allowed is denied for both read and write.
2. **Verified owner-only profiles**: `/users/{userId}` can only be read (`get`) or created/updated by a Firebase-authenticated user with `email_verified == true` where `request.auth.uid == userId` and `data.email == request.auth.token.email`.
3. **No collection enumeration**: `allow list: if false` on `/users/{userId}` and all reserved collections.
4. **No client deletion**: `allow delete: if false` on `/users/{userId}` and all reserved collections.
5. **Financial & privilege immutability**: Clients cannot set non-zero `balanceInr`, `spentMonthInr`, `totalOrders`, or elevated `tier` on create, and cannot alter any of those fields on update.
6. **Strict schema & temporal integrity**: Only allowlisted keys are accepted; `photoURL` must be empty or `https://`; `apiKey` must match `^[a-zA-Z0-9_\-]+$`; `createdAt` and `updatedAt` must equal `request.time`.
7. **Server-only financial, payment, admin, and audit collections**: `/wallet_ledger`, `/payments`, `/orders`, `/idempotency_keys`, `/admins`, and `/audit_logs` deny all client reads and writes. (Writing to these collections requires upgrading from Starter Tier to a Blaze/user-owned project with IAM-backed Admin SDK.)

## The "Dirty Dozen" Adversarial Test Payloads
1. **Unauthenticated profile read**: `GET /users/alice` with `auth = null` -> `PERMISSION_DENIED`.
2. **Cross-user profile read (PII leak)**: `GET /users/alice` signed in as `bob` (`email_verified: true`) -> `PERMISSION_DENIED`.
3. **Unverified email spoofing**: `CREATE /users/alice` with `email: "alice@example.com"`, `email_verified: false` -> `PERMISSION_DENIED`.
4. **User list enumeration**: `LIST /users` signed in as `alice` -> `PERMISSION_DENIED`.
5. **Self-assigned starting balance**: `CREATE /users/alice` with `balanceInr: 10000` -> `PERMISSION_DENIED`.
6. **Balance tampering on update**: `UPDATE /users/alice` changing `balanceInr` from `0` to `500` -> `PERMISSION_DENIED`.
7. **Tier privilege escalation**: `UPDATE /users/alice` changing `tier` from `'Reseller'` to `'Agency VIP'` -> `PERMISSION_DENIED`.
8. **Shadow / ghost field injection**: `UPDATE /users/alice` adding `isAdmin: true` -> `PERMISSION_DENIED`.
9. **Unsafe `photoURL` scheme**: `UPDATE /users/alice` setting `photoURL: "javascript:alert(1)"` -> `PERMISSION_DENIED`.
10. **Forged client timestamp**: `UPDATE /users/alice` setting `updatedAt` to a static past timestamp instead of `serverTimestamp()` -> `PERMISSION_DENIED`.
11. **Direct payment / ledger forgery**: `CREATE /payments/pay_1` or `CREATE /wallet_ledger/l_1` signed in as `alice` -> `PERMISSION_DENIED`.
12. **Admin collection escalation / read**: `READ` or `WRITE /admins/alice` or `/audit_logs/log_1` signed in as `alice` -> `PERMISSION_DENIED`.
