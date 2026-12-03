#!/usr/bin/env bash
set -euo pipefail

if [[ "${EUID}" -ne 0 ]]; then
  echo "Run as root/sudo" >&2
  exit 1
fi

DB_PASS="${1:-}"
if [[ -z "$DB_PASS" ]]; then
  echo "Usage: $0 <db_password>" >&2
  exit 1
fi

# Install PostgreSQL and FFmpeg if not present
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq postgresql postgresql-contrib ffmpeg

# Tune PostgreSQL for shared 3.8 GiB RAM / 2 vCPU server
PG_VER="$(ls /etc/postgresql | sort -V | tail -n 1)"
CONF_D="/etc/postgresql/${PG_VER}/main/conf.d"
mkdir -p "$CONF_D"
cat > "${CONF_D}/masofaviy3-tuning.conf" <<EOF
listen_addresses = '127.0.0.1'
max_connections = 40
shared_buffers = 256MB
effective_cache_size = 768MB
work_mem = 4MB
maintenance_work_mem = 64MB
wal_buffers = 8MB
checkpoint_completion_target = 0.9
random_page_cost = 1.1
EOF

systemctl enable --now postgresql
systemctl restart postgresql

sudo -u postgres psql -v ON_ERROR_STOP=1 <<SQL
DO \$\$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'masofaviy3') THEN
    CREATE ROLE masofaviy3 LOGIN PASSWORD '${DB_PASS}';
  ELSE
    ALTER ROLE masofaviy3 WITH PASSWORD '${DB_PASS}';
  END IF;
END
\$\$;
SQL

if ! sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='masofaviy3'" | grep -q 1; then
  sudo -u postgres createdb -O masofaviy3 masofaviy3
fi

mkdir -p /var/lib/masofaviy3/storage /var/lib/masofaviy3/backups /var/log/masofaviy3
chown -R hallaym:hallaym /var/lib/masofaviy3 /var/log/masofaviy3

echo "PostgreSQL + FFmpeg + storage directories ready."
