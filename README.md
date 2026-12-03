# HALLAYM EDU — MASOFAVIY 3

Qarshi davlat texnika universiteti (QDTU) uchun noldan ishlab chiqilgan, ultra yengil, server-first, thin-client arxitekturali masofaviy ta’lim va raqamli boshqaruv platformasi.

## Arxitektura

- **Backend**: Node.js 22, Fastify 5, TypeScript (kompilyatsiya `dist/` ga), Native WebSocket (`ws`), PostgreSQL (`pg`), Mediasoup v3 SFU, Coturn STUN/TURN.
- **Frontend**: Server-Side Rendered (SSR) HTML + minimal CSS + Vanilla JS (`Standard` va `Ultra Lite` rejimlari, Android 4.1+ ES5 va JS-siz formalar qo‘llab-quvvatlanadi). WebRTC moduli (`esbuild` bundle) faqat jonli dars sahifasida lazy-load qilinadi.
- **HEMIS Integratsiyasi**: `https://student.kstu.uz/rest/v1` orqali rasmiy autentifikatsiya, birinchi kirishda PostgreSQL UPSERT, jadval/fan/davomat sinxronizatsiyasi, Excel import bilan unique ID birlashtirish. HEMIS parollari bazada va loglarda saqlanmaydi.
- **Xavfsizlik**: Argon2id parol xeshlash, HttpOnly session cookie, HMAC CSRF himoyasi, AES-256-GCM shifrlangan TOTP MFA, Helmet CSP, brute-force lockout, parameterized SQL, RBAC va audit loglar.

## Ishga tushirish (Lokal / Production)

```bash
cp .env.example .env
npm ci
npm run build
npm run migrate
npm run seed:roles
npm start
```

## Muhim skriptlar

- `npm run build` — Server TypeScript build (`dist/`) + WebRTC client bundle (`public/js/webrtc-room.bundle.js`).
- `npm test` — Avtomatlashtirilgan unit va qabul testlari.
- `npm run backup` / `npm run restore` — PostgreSQL zaxira nusxa olish va tiklash (`deploy/backup-pg.sh`, `deploy/restore-pg.sh`).
- `node scripts/load-test.mjs` — Bosqichma-bosqich HTTP yuklama testi (`25 -> 50 -> 100 -> 200 -> 500 -> 990`).
- `node scripts/sfu-rtp-benchmark.mjs` — Haqiqiy Mediasoup SFU + RTP trafik sig‘im testi.
