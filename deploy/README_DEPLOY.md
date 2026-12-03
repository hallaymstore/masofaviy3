# MASOFAVIY 3 — Server Deployment & Operations Guide

## 1. Izolyatsiya (Masofaviy2 ga ta’sir qilmaslik)
- Katalog: `/home/hallaym/masofaviy3`
- Systemd service: `masofaviy3.service`
- PostgreSQL database: `masofaviy3` (`127.0.0.1:5432`)
- HTTP lokal port: `127.0.0.1:3200`
- Mediasoup SFU portlari: `50090–50095` (UDP + TCP fallback, NAT orqali `213.230.97.12` ga e’lon qilingan)
- Storage va loglar: `/var/lib/masofaviy3/storage`, `/var/lib/masofaviy3/backups`, `/var/log/masofaviy3`

## 2. Xavfsizlik va zaxira nusxa
- Barcha parollar `Argon2id` bilan xeshlanadi.
- Admin/Superadmin hisoblari uchun TOTP 2FA qo‘llab-quvvatlanadi.
- Zaxira nusxa olish: `bash /home/hallaym/masofaviy3/deploy/backup-pg.sh`
- Tiklash: `bash /home/hallaym/masofaviy3/deploy/restore-pg.sh /var/lib/masofaviy3/backups/FILE.sql.gz`
- Rollback: `bash /home/hallaym/masofaviy3/deploy/rollback.sh`
