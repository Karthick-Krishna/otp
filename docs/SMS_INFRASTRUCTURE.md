# SMS Infrastructure Guide (SMPP v3.4 + Indian DLT)

## Components (Dedicated SMS VPS)

- **SMS Gateway (`services/sms-gateway/`)**: Real SMPP v3.4 ESME client connecting to authorized operator SMSCs over TCP or TLS (`ssmpp://` or `stunnel`).
- **Fail-Closed Policy**: The gateway **never simulates carrier delivery**. If no authorized operator SMSC bind is in the `bound` state, `/internal/sms/send` returns `503 Service Unavailable` (`SMSC_NOT_BOUND`) and logs a critical `adminRecords` alert.

## Authorized Operator Connectivity (`smppConnections` Collection)

Operator SMSC credentials are stored strictly server-side in Firestore `smppConnections/{id}` (read/write denied to all clients in `firestore.rules`):
- `host`, `port`, `useTls` (or local `stunnel` profile in `infra/sms-gateway/docker-compose.yml`)
- `systemId`, `passwordEncrypted` (AES-256-GCM encrypted using `ENCRYPTION_MASTER_KEY`)
- `bindMode`: `'transceiver'` or `'transmitter'`
- `maxTps`: Enforced by `TpsRateLimiter` token bucket per SMSC session
- `countryPrefixes` & `priority`: Deterministic prefix routing and failover
- `dltTlvTags`: Operator-specific SMPP optional TLV tags (`peIdTag`, `templateIdTag`, `telemarketerIdTag`)

## Indian DLT Compliance

For `+91` / `IN` traffic, the platform validates both at API issuance (`createOtpChallengeTransaction`) and at SMS Gateway dispatch (`validateAndBuildDltPayload`):
1. **Principal Entity ID (`dltPrincipalEntityId`)**: Registered 15–22 digit DLT entity ID.
2. **Header / Sender ID (`dltHeaderId`)**: Registered 3–11 character alphanumeric header (e.g., `OTPMAL`).
3. **Approved Template (`dltTemplateId`)**: Approved DLT template ID and content pattern matching `{#var#}` placeholders.
4. **TLV Injection**: Attaches PE ID, Template ID, and Telemarketer ID TLVs onto `submit_sm` PDUs.

## Delivery Receipts (DLR) & Retries

- Incoming `deliver_sm` PDUs are acknowledged with `deliver_sm_resp` and parsed by `parseSmppDlrPayload`.
- Matching `deliveryRecords` (indexed by `providerMessageId` + `channel`) are updated to `delivered` (`DELIVRD`) or `failed` (`UNDELIV`, `EXPIRED`, `REJECTD`), and `usageAnalytics` counters are incremented.
- Transient SMPP errors (`ESME_RTHROTTLED`, `ESME_RSYSERR`, `ESME_RMSGQFUL`) are retried by BullMQ workers with exponential backoff.
