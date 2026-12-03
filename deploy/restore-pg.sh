#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 1 ]]; then
  echo "Usage: $0 <backup.sql.gz>" >&2
  exit 1
fi

BACKUP_FILE="$1"
APP_DIR="${APP_DIR:-/home/hallaym/masofaviy3}"
if [[ -f "$APP_DIR/.env" ]]; then
  set -a
  source "$APP_DIR/.env"
  set +a
fi

gunzip -c "$BACKUP_FILE" | psql "${DATABASE_URL}" -v ON_ERROR_STOP=1
echo "Database restored cleanly from $BACKUP_FILE"
