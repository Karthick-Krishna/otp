#!/usr/bin/env bash
set -euo pipefail

DOMAIN="${1:?Usage: $0 <sending-domain> [selector] [dedicated-ip] [rdns-host]}"
SELECTOR="${2:-s1}"
DEDICATED_IP="${3:-203.0.113.10}"
RDNS_HOST="${4:-mail1.${DOMAIN}}"

OUT_DIR="$(cd "$(dirname "$0")/.." && pwd)/dkim-keys/${DOMAIN}"
mkdir -p "${OUT_DIR}"

PRIVATE_KEY="${OUT_DIR}/${SELECTOR}.key"
PUBLIC_KEY="${OUT_DIR}/${SELECTOR}.pub"

if [ ! -f "${PRIVATE_KEY}" ]; then
  openssl genrsa -out "${PRIVATE_KEY}" 2048
  chmod 600 "${PRIVATE_KEY}"
fi

openssl rsa -in "${PRIVATE_KEY}" -pubout -out "${PUBLIC_KEY}" 2>/dev/null
PUB_B64=$(grep -v '^-----' "${PUBLIC_KEY}" | tr -d '\n')

echo "=== DKIM Keys Generated ==="
echo "Private key: ${PRIVATE_KEY}"
echo ""
echo "=== Required DNS Records for ${DOMAIN} ==="
echo "1. SPF (TXT @ ${DOMAIN}):"
echo "   v=spf1 ip4:${DEDICATED_IP} -all"
echo ""
echo "2. DKIM (TXT @ ${SELECTOR}._domainkey.${DOMAIN}):"
echo "   v=DKIM1; k=rsa; p=${PUB_B64}"
echo ""
echo "3. DMARC (TXT @ _dmarc.${DOMAIN}):"
echo "   v=DMARC1; p=quarantine; rua=mailto:dmarc@${DOMAIN}; pct=100; adkim=s; aspf=s"
echo ""
echo "4. Return-Path / Bounce Domain (A/MX @ bounce.${DOMAIN}):"
echo "   bounce.${DOMAIN}  A   ${DEDICATED_IP}"
echo "   bounce.${DOMAIN}  MX  10 ${RDNS_HOST}."
echo ""
echo "5. Reverse DNS (PTR at VPS provider for ${DEDICATED_IP}):"
echo "   ${DEDICATED_IP} -> ${RDNS_HOST}"
echo "   ${RDNS_HOST} A ${DEDICATED_IP}"
