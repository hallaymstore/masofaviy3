#!/usr/bin/env bash
set -euo pipefail

APP_DIR="${APP_DIR:-/home/hallaym/masofaviy3}"
TARGET_REF="${1:-HEAD~1}"
cd "$APP_DIR"

git checkout "$TARGET_REF"
npm ci --omit=dev
npm run build
sudo systemctl restart masofaviy3.service
curl -fsS http://127.0.0.1:3200/ready
echo "Rollback to $TARGET_REF complete."
