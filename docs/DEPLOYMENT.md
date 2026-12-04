# Deployment Runbook

## 1. Google Firebase Setup

1. Create a Firebase project and enable **Authentication** (Email/Password + Google) and **Cloud Firestore** (Standard Edition).
2. Update `firebase/.firebaserc` and `firebase/firebase.json` with your Firebase Project ID and Vercel domain.
3. Deploy rules, indexes, and auth configuration:
   ```bash
   ./deploy/firebase/deploy.sh <YOUR_FIREBASE_PROJECT_ID>
   ```
4. Generate a Firebase Service Account JSON key (for server-side `FIREBASE_SERVICE_ACCOUNT_JSON` on Vercel and the three VPS hosts). Never expose it with `NEXT_PUBLIC_`.

## 2. Generate Shared Cryptographic Secrets

Generate 32-byte random hex secrets (via `openssl rand -hex 32`):
- `OTP_HASH_PEPPER` (Web API)
- `API_KEY_HASH_PEPPER` (Web API)
- `ENCRYPTION_MASTER_KEY` (Web API, Email MTA API, SMS Gateway)
- `INTERNAL_API_HMAC_SECRET` (Web API, Workers, Email MTA API, SMS Gateway)

## 3. Deploy Email MTA VPS

1. Provision a Linux VPS with clean dedicated IPv4, port 25 outbound permitted, and PTR (rDNS) configured.
2. Copy `services/email-mta-api/.env.example` to `services/email-mta-api/.env` and fill secrets + `EMAIL_MTA_API_DOMAIN`.
3. Run `./infra/email-mta/scripts/setup-dkim-dns.sh <domain> s1 <dedicated-ip> <rdns-host>` and publish DNS records.
4. Deploy:
   ```bash
   ./deploy/vps-email/deploy.sh
   ```

## 4. Deploy Separate SMS Gateway VPS

1. Provision a separate Linux VPS with static IP allowlisted by your telecom SMSC operator(s).
2. Copy `services/sms-gateway/.env.example` to `services/sms-gateway/.env` and fill secrets + `SMS_GATEWAY_API_DOMAIN`.
3. Add your authorized operator record(s) to Firestore `smppConnections/{id}` (with `passwordEncrypted` encrypted using `ENCRYPTION_MASTER_KEY`).
4. Deploy:
   ```bash
   ./deploy/vps-sms/deploy.sh
   ```

## 5. Deploy Persistent Workers + Redis/BullMQ VPS

1. Copy `services/workers/.env.example` to `services/workers/.env` and set `REDIS_PASSWORD`, `WORKERS_API_DOMAIN`, `EMAIL_MTA_API_URL`, `SMS_GATEWAY_API_URL`, and `INTERNAL_API_HMAC_SECRET`.
2. Deploy:
   ```bash
   ./deploy/vps-workers/deploy.sh
   ```

## 6. Deploy Next.js Dashboard & Public API on Vercel

1. Set all variables from `apps/web/.env.example` in Vercel Project Environment Variables.
2. Deploy:
   ```bash
   ./deploy/vercel/deploy.sh
   ```
3. Add your Vercel domain to Firebase Authentication **Authorized Domains**.
