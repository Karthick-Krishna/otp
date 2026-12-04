# OTP Mail Cloud — Firebase + Self-Hosted Email Delivery Infrastructure

A production-ready **Email OTP** delivery platform built on **Firebase Authentication (Google Sign-In)**, **Cloud Firestore**, **Next.js (Vercel)**, **Redis + BullMQ persistent workers**, and **KumoMTA / Postfix / SMTP** — with **zero** reliance on Resend, Firebase Auth OTP, or any third-party OTP SaaS.

## Repository Structure

- [firebase/firebase.json](file:///Users/karthickkrishna/otp%20mail/firebase/firebase.json) — Firebase Auth, Firestore, and Emulator configuration
- [firebase/firestore.rules](file:///Users/karthickkrishna/otp%20mail/firebase/firestore.rules) — Multi-tenant Firestore security rules denying unauthenticated and client access to OTP hashes, API key hashes, and DKIM/SMTP secrets
- [firebase/firestore.indexes.json](file:///Users/karthickkrishna/otp%20mail/firebase/firestore.indexes.json) — Composite indexes and Firestore TTL cleanup policies
- [packages/shared/](file:///Users/karthickkrishna/otp%20mail/packages/shared/package.json) — Firebase Admin SDK singleton, cryptographic OTP/API-key/AES-256-GCM/HMAC utilities, and atomic Firestore transaction engine
- [apps/web/](file:///Users/karthickkrishna/otp%20mail/apps/web/package.json) — Next.js App Router dashboard and public Email OTP API (`/api/v1/otp/send`, `/api/v1/otp/verify`) for Vercel
- [services/workers/](file:///Users/karthickkrishna/otp%20mail/services/workers/package.json) — Persistent Node.js BullMQ delivery workers with Redis queue, lease-based deduplication, retries, DLQ, and `adminRecords` alerting
- [services/email-mta-api/](file:///Users/karthickkrishna/otp%20mail/services/email-mta-api/package.json) — HMAC-authenticated Email MTA bridge API, live DNS SPF/DKIM/DMARC/PTR verifier, suppression list, and bounce/FBL webhook processor
- [infra/](file:///Users/karthickkrishna/otp%20mail/infra/email-mta/docker-compose.yml) — Dockerfiles, Docker Compose stacks, KumoMTA Lua policy, Postfix/OpenDKIM configs, and Caddy HTTPS reverse proxies
- [deploy/](file:///Users/karthickkrishna/otp%20mail/deploy/firebase/deploy.sh) — Deployment scripts for Firebase, Vercel, Email VPS, and Workers VPS
- [docs/](file:///Users/karthickkrishna/otp%20mail/docs/ARCHITECTURE.md) — Architecture, email reputation, and deployment runbooks

## Quick Start

```bash
npm install
npm run typecheck
npm run build
npm run test
```
