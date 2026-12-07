#!/usr/bin/env bash
set -euo pipefail

# Run ONLY when explicitly switching https://hallaym.kstu.uz/ from masofaviy2 to masofaviy3.
if [[ "${EUID}" -ne 0 ]]; then
  echo "Run with sudo/root" >&2
  exit 1
fi

APP_DIR="/home/hallaym/masofaviy3"
CONF="/etc/nginx/sites-available/hallaym-kstu"
cp "$CONF" "${CONF}.bak-$(date +%Y%m%d%H%M%S)"

sed -i 's|^BASE_PATH=.*|BASE_PATH=|' "${APP_DIR}/.env"
sed -i 's|^PUBLIC_BASE_URL=.*|PUBLIC_BASE_URL=https://hallaym.kstu.uz|' "${APP_DIR}/.env"

cat > "$CONF" <<'NGINX'
server {
    listen 80;
    listen [::]:80;
    server_name hallaym.kstu.uz;
    absolute_redirect off;
    client_max_body_size 200m;

    location = /v3 {
        return 301 /;
    }

    location ^~ /v3/ {
        rewrite ^/v3/?(.*)$ /$1 permanent;
    }

    location /ws {
        proxy_pass http://127.0.0.1:3200/ws;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }

    location / {
        proxy_pass http://127.0.0.1:3200/;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_request_buffering off;
        proxy_buffering off;
        proxy_read_timeout 300s;
        proxy_send_timeout 300s;
    }
}

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    server_name hallaym.kstu.uz;
    ssl_certificate /etc/letsencrypt/live/hallaym.kstu.uz/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/hallaym.kstu.uz/privkey.pem;
    include /etc/letsencrypt/options-ssl-nginx.conf;
    ssl_dhparam /etc/letsencrypt/ssl-dhparams.pem;
    client_max_body_size 200m;

    location = /v3 {
        return 301 /;
    }

    location ^~ /v3/ {
        rewrite ^/v3/?(.*)$ /$1 permanent;
    }

    location /ws {
        proxy_pass http://127.0.0.1:3200/ws;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }

    location / {
        proxy_pass http://127.0.0.1:3200/;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_request_buffering off;
        proxy_buffering off;
        proxy_read_timeout 300s;
        proxy_send_timeout 300s;
    }
}
NGINX

nginx -t
systemctl restart masofaviy3.service
systemctl reload nginx
echo "https://hallaym.kstu.uz/ switched to masofaviy3 cleanly."
