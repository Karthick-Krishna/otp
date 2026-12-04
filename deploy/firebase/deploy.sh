#!/usr/bin/env bash
set -euo pipefail

PROJECT_ID="${1:-${FIREBASE_PROJECT_ID:?Set FIREBASE_PROJECT_ID or pass as first arg}}"
ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"

cd "${ROOT_DIR}/firebase"
echo "Deploying Firestore Rules, Indexes, and Auth configuration to ${PROJECT_ID}..."
npx -y firebase-tools@latest deploy \
  --project "${PROJECT_ID}" \
  --only firestore:rules,firestore:indexes,auth \
  --non-interactive
