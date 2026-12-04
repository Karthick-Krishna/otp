# System Architecture

## High-Level Topology

```
Customer App Backend
  │  POST /api/v1/otp/send (Bearer otp_live_..., Idempotency-Key)
  │  POST /api/v1/otp/verify
  ▼
Next.js API & Control Plane (Vercel)
  ├── Firebase Auth (Customer Dashboard Sessions -> __Host-session HttpOnly Cookie)
  ├── Cloud Firestore (Atomic Transactions: otpChallenges, rateLimits, idempotencyKeys, deliveryRecords)
  └── HTTPS + HMAC-SHA256 -> Workers VPS (/internal/queues/enqueue)
                                  │
                                  ▼
                            Redis + BullMQ (VPS)
                            ├── otp-email-delivery ──(HTTPS + HMAC-SHA256)──► Email VPS (Email MTA API -> KumoMTA / Postfix)
                            ├── otp-sms-delivery   ──(HTTPS + HMAC-SHA256)──► SMS VPS (SMPP v3.4 Gateway -> Authorized SMSC)
                            └── delivery-dlq       ──► Firestore adminRecords alerts
```

## Responsibilities & Security Boundaries

1. **Cloud Firestore (Primary Business Database, NOT a High-Volume Queue)**:
   - Stores `users`, `organizations`, `projects`, `apiKeys` (hashes only), `emailDomains`, `emailDomainSecrets` (encrypted DKIM private keys), `smsSenders`, `smppConnections` (encrypted SMSC credentials), `otpChallenges` (HMAC-hashed OTPs), `deliveryRecords`, `usageAnalytics`, `customerSettings`, `rateLimits`, `idempotencyKeys`, and `adminRecords`.
   - Never polled as a delivery queue; Redis + BullMQ handles high-throughput queueing, retries, and backoff on the Workers VPS.
   - Server-side `db.runTransaction` enforces idempotency, hourly per-recipient rate limits, atomic attempt increments, and lockout on `maxAttempts`.
   - Frontend clients only receive `NEXT_PUBLIC_FIREBASE_*` credentials and cannot read `apiKeys`, `otpChallenges`, `emailDomainSecrets`, `smppConnections`, or `adminRecords`.

2. **Authenticated & Encrypted Service-to-Service Communication**:
   - Every internal call between Vercel, Workers VPS, Email MTA VPS, and SMS Gateway VPS is served over HTTPS (Caddy TLS 1.2/1.3, optional mTLS) and signed with **HMAC-SHA256** over `timestamp + "\n" + nonce + "\n" + method + "\n" + path + "\n" + sha256(body)`.
   - Services enforce a 5-minute timestamp skew window and reject duplicate nonces to block replay attacks.

3. **Duplicate Delivery Prevention**:
   - BullMQ deduplicates jobs via `jobId = deliveryId`.
   - Workers additionally acquire an atomic Firestore lease (`status: 'processing'`, `processingLockId`) inside `db.runTransaction` before invoking the Email MTA or SMS Gateway, skipping any record already marked `sent` or `delivered`.
