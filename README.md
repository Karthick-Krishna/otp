# OTP Mail & SMS Cloud — Firebase + Self-Hosted Delivery Infrastructure

A production-ready OTP delivery platform built on **Firebase Authentication**, **Cloud Firestore**, **Next.js (Vercel)**, **Redis + BullMQ persistent workers**, **KumoMTA / Postfix Email MTA**, and an **SMPP v3.4 SMS Gateway with Indian DLT compliance** — with **zero** reliance on Resend, Twilio Verify, Firebase Auth OTP, or any third-party OTP SaaS.

## Repository Structure

- [firebase/firebase.json](file:///Users/karthickkrishna/otp%20mail/firebase/firebase.json) — Firebase Auth, Firestore, and Emulator configuration
- [firebase/firestore.rules](file:///Users/karthickkrishna/otp%20mail/firebase/firestore.rules) — Multi-tenant Firestore security rules denying unauthenticated and client access to OTP hashes, API key hashes, DKIM private keys, and SMPP credentials
- [firebase/firestore.indexes.json](file:///Users/karthickkrishna/otp%20mail/firebase/firestore.indexes.json) — Composite indexes and Firestore TTL cleanup policies
- [packages/shared/](file:///Users/karthickkrishna/otp%20mail/packages/shared/package.json) — Firebase Admin SDK singleton, cryptographic OTP/API-key/AES-256-GCM/HMAC utilities, and atomic Firestore transaction engine
- [apps/web/](file:///Users/karthickkrishna/otp%20mail/apps/web/package.json) — Next.js App Router dashboard and public OTP API (`/api/v1/otp/send`, `/api/v1/otp/verify`) for Vercel
- [services/workers/](file:///Users/karthickkrishna/otp%20mail/services/workers/package.json) — Persistent Node.js BullMQ delivery workers with Redis queue, lease-based deduplication, retries, DLQ, and `adminRecords` alerting
- [services/email-mta-api/](file:///Users/karthickkrishna/otp%20mail/services/email-mta-api/package.json) — HMAC-authenticated Email MTA bridge API, live DNS SPF/DKIM/DMARC/PTR verifier, suppression list, and bounce/FBL webhook processor
- [services/sms-gateway/](file:///Users/karthickkrishna/otp%20mail/services/sms-gateway/package.json) — Real SMPP v3.4 SMS gateway with authorized operator SMSC bind manager, TPS rate limiter, DLR handler, and Indian DLT TLV injector (fails closed if no SMSC is bound)
- [infra/](file:///Users/karthickkrishna/otp%20mail/infra/email-mta/docker-compose.yml) — Dockerfiles, Docker Compose stacks, KumoMTA Lua policy, Postfix/OpenDKIM configs, stunnel TLS config, and Caddy HTTPS reverse proxies
- [deploy/](file:///Users/karthickkrishna/otp%20mail/deploy/firebase/deploy.sh) — Deployment scripts for Firebase, Vercel, Email VPS, SMS VPS, and Workers VPS
- [docs/](file:///Users/karthickkrishna/otp%20mail/docs/ARCHITECTURE.md) — Deep-dive architecture, email reputation, SMS/DLT compliance, and deployment runbooks

## Quick Start (Local Development & Testing)

1. Install workspace dependencies:
   ```bash
   npm install
   ```
2. Typecheck, build, and run all unit tests:
   ```bash
   npm run typecheck
   npm run build
   npm run test
   ```
3. Review environment templates in:
   - `apps/web/.env.example`
   - `services/workers/.env.example`
   - `services/email-mta-api/.env.example`
   - `services/sms-gateway/.env.example`

## Documentation Index

- [Architecture Overview](file:///Users/karthickkrishna/otp%20mail/docs/ARCHITECTURE.md)
- [Email Infrastructure (KumoMTA / Postfix, SPF, DKIM, DMARC, rDNS)](file:///Users/karthickkrishna/otp%20mail/docs/EMAIL_INFRASTRUCTURE.md)
- [SMS Infrastructure (SMPP v3.4, Routes, DLR, Indian DLT)](file:///Users/karthickkrishna/otp%20mail/docs/SMS_INFRASTRUCTURE.md)
- [Deployment Runbook (Vercel, Firebase, Dedicated VPS)](file:///Users/karthickkrishna/otp%20mail/docs/DEPLOYMENT.md)
