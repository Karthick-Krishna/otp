# Email Infrastructure Guide (KumoMTA / Postfix)

## Components (Email VPS)

- **KumoMTA** (`infra/email-mta/kumomta/init.lua`): Primary high-throughput transactional MTA using RocksDB spools, dedicated egress IP pools (`otp-transactional`), per-domain RSA-SHA256 DKIM signing, and delivery/bounce/ARF feedback logging.
- **Postfix + OpenDKIM** (`infra/email-mta/postfix/`): Drop-in alternative MTA configuration when `MTA_MODE=postfix`.
- **Email MTA Bridge API** (`services/email-mta-api/`): HMAC-authenticated internal HTTP API (`/internal/email/send`, `/internal/email/domains/verify-dns`, `/internal/email/webhooks/kumo`).

## DNS, Authentication & Reverse DNS Checklist

Generate a 2048-bit RSA DKIM keypair on the Email VPS:

```bash
./infra/email-mta/scripts/setup-dkim-dns.sh auth.yourdomain.com s1 203.0.113.10 mail1.auth.yourdomain.com
```

Publish the printed records:
1. **SPF (`TXT` on `auth.yourdomain.com`)**: `v=spf1 ip4:<DEDICATED_IP> -all`
2. **DKIM (`TXT` on `s1._domainkey.auth.yourdomain.com`)**: `v=DKIM1; k=rsa; p=<PUBLIC_KEY>`
3. **DMARC (`TXT` on `_dmarc.auth.yourdomain.com`)**: `v=DMARC1; p=quarantine; rua=mailto:dmarc@yourdomain.com; pct=100; adkim=s; aspf=s`
4. **Return-Path / Bounce Domain (`bounce.auth.yourdomain.com`)**: `A` record to `<DEDICATED_IP>` and `MX 10 mail1.auth.yourdomain.com.`
5. **Reverse DNS (PTR)**: Configure your VPS provider to map `<DEDICATED_IP>` -> `mail1.auth.yourdomain.com`, matching forward `A` record and EHLO hostname.

## Bounce, Complaint & Reputation Management

- Hard bounces and ARF Feedback Loop (FBL) spam complaints received by KumoMTA are forwarded to `POST /internal/email/webhooks/kumo`.
- Hard-bounced and complained recipients are written to `emailSuppressions` in Firestore and blocked before any future MTA injection.
- Per-domain `reputation.reputationScore` in `emailDomains` is recalculated transactionally; degraded MTA reachability triggers `adminRecords` alerts.
- Dedicated IP warmup: begin with low daily OTP volumes and gradually ramp `max_message_rate` in `infra/email-mta/kumomta/init.lua`.
