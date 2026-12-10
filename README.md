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


## New learning modules (feature/university-learning-ecosystem)

- **Authenticated interactive lessons**: `/interactive-lessons` — physics chapter 25, Young double-slit and diffraction-grating Canvas simulators, L6 CD/DVD wavelength calculator, worked problems and quick quiz.
- **Gemini assistant**: floating portal assistant with PDF/image (inline Gemini request), XLSX, DOCX, CSV and TXT analysis. Timetable mode compares parsed entries with active subject/group/teacher catalogs and produces a structured proposal. Only a user with `schedule.manage` may approve it; the server revalidates IDs and checks group, teacher and room overlaps in a single transaction before saving.
- **AI tasks and reminders**: the assistant can draft a task or reminder for selected active groups and/or roles. The audience, text and due date are previewed before explicit approval; only then does the server write an announcement and individual portal notifications. Recipients can mark their assigned task complete in `/reminders`.
- **Offline classroom cameras**: `/manage-classroom-cameras` allows an authorized schedule manager to register an HTTPS HLS or WebRTC player and associate it with one or more schedules. Students see only cameras connected to their group schedules; teachers see their own scheduled classes. Stream URLs are encrypted at rest. RTSP cameras require a separate RTSP-to-WebRTC/HLS ingest gateway; RTSP URLs are not played directly by browsers.
- **Live room focus**: teacher camera is the default stage, a sustained active speaker can take the stage after 3.5 seconds of SFU audio activity, and a per-user participant pin is persisted locally. Camera thumbnails remain compact under the main stage.

### Gemini environment

Set these on the server/Render environment only (never in browser JavaScript or committed files):

```env
GEMINI_API_KEY=your_rotated_google_ai_studio_key
GEMINI_MODEL=gemini-3.8-flash
GEMINI_TIMEOUT_MS=90000
```

The previously exposed key must be revoked and replaced before enabling the assistant. Gemini is optional; without a key, the portal and all non-AI modules continue to work and the assistant endpoint returns a configuration message.

### Camera source requirements

Use university-authorized HTTPS HLS playlist URLs or a university-approved WebRTC player URL. HLS playback support varies by browser; for Android/desktop classrooms, prefer a WebRTC player or configure a dedicated RTSP ingest gateway. Camera URLs must be HTTPS. Use signed links or gateway authentication to prevent URL reuse.

### Auditoriya modullarini ishga tushirish

Node.js 22+ va PostgreSQL kerak. Mavjud serverning maxfiy sozlamalarini saqlang.
Yangi o‘rnatish uchun `.env.example` asosida `.env` yarating. Ochiq chatdagi kalitni almashtiring.
`npm ci && npm run build && npm test && npm start` server va brauzer kodini yig‘adi,
KaTeX shriftlari va HLS pleyerini mahalliy joylashtiradi. Server ishga tushganda
015 migratsiyagacha avtomatik qo‘llaydi. Tekshiruv uchun `/health` va `/ready` ni oching.

- Interaktiv dars uchun kabinetdan **Interaktiv ma’ruzalar** bo‘limini tanlang.
- Dekanat kunduzgi yoki kechki guruhning offline yoki hybrid jadvalini **Kamera sozlamalari** orqali bog‘laydi.
  Talaba dars vaqtida **Auditoriya kameralari** bo‘limidan kiradi. Vaqt standart sozlamada UTC+5.
  HLS manbasi va segmentlar bitta HTTPS domenida bo‘lsin. Pleyer domeniga CORS orqali ruxsat bering.
  Tashqi WebRTC pleyeri iframe ichida ochilishga ruxsat berishi kerak.
  Demo mahalliy ovozsiz HLS namunasidan iborat. Ko‘rish jurnali rasmiy baho va davomatga ta’sir qilmaydi.
- **AI yordamchi** uchun yangi GEMINI_API_KEY faqat serverga kiritiladi.
  Fayl tahlilida ma’lumotlar Google Gemini xizmatiga yuboriladi. Faqat ulashishga ruxsat berilgan fayllarni tanlang.
  Tasdiqlashdan oldin haftalik jadval qatorlari va eslatma oluvchilarini tekshiring.
- Jonli darsni ishga chiqarishdan avval ikki qurilmada mikrofon, pin, ekran ulashish va TURN ulanishini tekshiring.
