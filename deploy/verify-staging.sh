#!/usr/bin/env bash
set -euo pipefail

LOCAL_URL="${1:-http://127.0.0.1:3200}"
PUBLIC_URL="${2:-https://hallaym.kstu.uz/v3}"

echo "=== 1. Local Health & Readiness ==="
curl -fsS "${LOCAL_URL}/health"
echo ""
curl -fsS "${LOCAL_URL}/ready"
echo ""

echo "=== 2. Public Staging HTTPS Check ==="
curl -fsSI "${PUBLIC_URL}/login?mode=lite" | head -n 10
LITE_BYTES="$(curl -fsS "${PUBLIC_URL}/login?mode=lite" | wc -c)"
STD_BYTES="$(curl -fsS "${PUBLIC_URL}/login?mode=standard" | wc -c)"
echo "Lite login HTML size: ${LITE_BYTES} bytes"
echo "Standard login HTML size: ${STD_BYTES} bytes"

echo "=== 3. Masofaviy2 Production Non-Interference Check ==="
curl -fsSI "https://hallaym.kstu.uz/" | head -n 5
systemctl is-active masofaviy2.service masofaviy2-media.service masofaviy3.service postgresql coturn nginx
