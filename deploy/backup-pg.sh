#!/usr/bin/env bash
set -euo pipefail

APP_DIR="${APP_DIR:-/home/hallaym/masofaviy3}"
BACKUP_DIR="${BACKUP_DIR:-/var/lib/masofaviy3/backups}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
mkdir -p "$BACKUP_DIR"

if [[ -f "$APP_DIR/.env" ]]; then
  DATABASE_URL="$(grep -E '^DATABASE_URL=' "$APP_DIR/.env" | head -n 1 | cut -d= -f2- | tr -d '\r\"'\''')"
fi

STAMP="$(date +%Y%m%d_%H%M%S)"
OUT="$BACKUP_DIR/masofaviy3_${STAMP}.sql.gz"
pg_dump "${DATABASE_URL}" --no-owner --no-acl | gzip -9 > "$OUT"
chmod 600 "$OUT"

find "$BACKUP_DIR" -name 'masofaviy3_*.sql.gz' -type f -mtime +"$RETENTION_DAYS" -delete
echo "Backup created: $OUT ($(du -h "$OUT" | cut -f1))"
