#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
cd "${ROOT_DIR}/apps/web"

echo "Deploying Next.js control plane & OTP API to Vercel..."
npx -y vercel@latest deploy --prod
