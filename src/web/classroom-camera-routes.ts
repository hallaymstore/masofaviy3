import type { FastifyInstance } from 'fastify';
import { requireAuth, verifyCsrf } from '../auth/session.js';
import { config } from '../config.js';
import { query, withTransaction } from '../db/pool.js';
import { decryptMfaSecret, encryptMfaSecret } from '../security/crypto.js';
import { writeAuditLog } from '../security/audit.js';
import { esc, renderAppShell, WEEKDAYS } from './ui-renderer.js';
import { z } from 'zod';

const cameraSchema = z.object({
  code: z.string().trim().min(2).max(40).regex(/^[a-zA-Z0-9_-]+$/),
  name: z.string().trim().min(2).max(140),
  building: z.string().trim().max(100).default(''),
  room: z.string().trim().max(64).default(''),
  streamType: z.enum(['hls', 'webrtc_embed']),
  streamUrl: z.string().trim().url().max(2048),
  scheduleIds: z.array(z.number().int().positive()).min(1).max(100),
  notes: z.string().max(500).default('')
});

function authorizedManager(user: { primaryRole: string; permissions: Set<string> }): boolean {
  return user.permissions.has('schedule.manage') ||
    ['admin', 'superadmin', 'rektor', 'prorektor'].includes(user.primaryRole);
}

function validateStreamUrl(raw: string): string {
  const u = new URL(raw);
  if (u.protocol !== 'https:' || u.username || u.password) {
    throw Object.assign(new Error('Kamera manzili HTTPS bo‘lishi va URL ichida login/parol bo‘lmasligi kerak.'), { statusCode: 400 });
  }
  if (u.hostname === 'localhost' || u.hostname.endsWith('.local') || u.hostname.endsWith('.internal')) {
    throw Object.assign(new Error('Kamera uchun ommaviy yoki universitet tashqi HTTPS domenidan foydalaning.'), { statusCode: 400 });
  }
  return u.toString();
}

export async function registerClassroomCameraRoutes(app: FastifyInstance): Promise<void> {
  const bp = config.basePath;

  app.get('/classroom-streams', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const clauses = ['c.is_active = TRUE', 'sc.is_active = TRUE'];
    const params: unknown[] = [];
    if (user.primaryRole === 'talaba') {
      if (!user.groupId) return reply.code(403).send('Talaba guruhiga bog‘lanmagan');
      params.push(user.groupId);
      clauses.push('sc.group_id = $' + params.length);
    } else if (user.primaryRole === 'oqituvchi') {
      if (!user.teacherId) return reply.code(403).send('O‘qituvchi profili topilmadi');
      params.push(user.teacherId);
      clauses.push('sc.teacher_id = $' + params.length);
    } else if (!authorizedManager(user) && !user.permissions.has('attendance.view')) {
      return reply.code(403).send('Auditoriya kameralarini ko‘rish uchun ruxsat yo‘q');
    }

    const res = await query<{
      id: number; camera_code: string; name: string; building: string; room: string;
      stream_type: 'hls' | 'webrtc_embed'; stream_url_enc: string;
      schedule_id: number; weekday: number; start_time: string; end_time: string;
      subject_name: string; group_name: string; teacher_name: string;
    }>(
      \`SELECT c.id, c.camera_code, c.name, c.building, c.room, c.stream_type, c.stream_url_enc,
              sc.id AS schedule_id, sc.weekday,
              to_char(sc.start_time, 'HH24:MI') AS start_time,
              to_char(sc.end_time, 'HH24:MI') AS end_time,
              sub.name AS subject_name, g.name AS group_name, u.full_name AS teacher_name
       FROM classroom_cameras c
       JOIN classroom_camera_schedules ccs ON ccs.camera_id = c.id
       JOIN schedules sc ON sc.id = ccs.schedule_id
       JOIN subjects sub ON sub.id = sc.subject_id
       JOIN groups g ON g.id = sc.group_id
       JOIN teachers t ON t.id = sc.teacher_id
       JOIN users u ON u.id = t.user_id
       WHERE \${clauses.join(' AND ')}
       ORDER BY c.building, c.room, sc.weekday, sc.start_time\`,
      params
    );

    const grouped = new Map<number, {
      id: number; code: string; name: string; building: string; room: string;
      streamType: 'hls' | 'webrtc_embed'; streamUrl: string;
      schedules: Array<{ id: number; weekday: number; start: string; end: string; subject: string; group: string; teacher: string }>;
    }>();
    for (const row of res.rows) {
      let item = grouped.get(row.id);
      if (!item) {
        let streamUrl = '';
        try { streamUrl = decryptMfaSecret(row.stream_url_enc); }
        catch { req.log.error({ cameraId: row.id }, 'Classroom camera URL could not be decrypted'); }
        item = {
          id: row.id, code: row.camera_code, name: row.name, building: row.building, room: row.room,
          streamType: row.stream_type, streamUrl, schedules: []
        };
        grouped.set(row.id, item);
      }
      item.schedules.push({
        id: row.schedule_id, weekday: row.weekday, start: row.start_time, end: row.end_time,
        subject: row.subject_name, group: row.group_name, teacher: row.teacher_name
      });
    }

    const cameraOrigins = Array.from(new Set(Array.from(grouped.values())
      .map((camera) => camera.streamUrl ? new URL(camera.streamUrl).origin : '')
      .filter(Boolean)));
    const sourceOrigins = cameraOrigins.join(' ');
    reply.header(
      'Content-Security-Policy',
      "default-src 'self'; base-uri 'self'; object-src 'none'; form-action 'self'; frame-ancestors 'self'; " +
      "script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://hemis.kstu.uz https://student.kstu.uz; " +
      "media-src 'self' blob: " + sourceOrigins + "; frame-src 'self' " + sourceOrigins + "; " +
      "connect-src 'self' ws: wss: " + sourceOrigins + "; font-src 'self' data:"
    );

    const cards = Array.from(grouped.values()).map((camera) => {
      const schedules = camera.schedules.map((s) =>
        '<li>' + esc(WEEKDAYS[s.weekday]) + ' · ' + esc(s.start) + '–' + esc(s.end) +
        ' · ' + esc(s.subject) + ' · ' + esc(s.group) + ' · ' + esc(s.teacher) + '</li>'
      ).join('');
      const player = !camera.streamUrl
        ? '<div class="card camera-unavailable">Kamera manzili ochilmadi. Administrator bilan bog‘laning.</div>'
        : camera.streamType === 'hls'
        ? '<video class="camera-video" controls playsinline preload="none" src="' + esc(camera.streamUrl) + '" aria-label="' + esc(camera.name) + '"></video><p class="section-sub">HLS oqimi. Ayrim brauzerlarda HLS uchun alohida playback yoki WebRTC manbasi kerak bo‘lishi mumkin.</p>'
        : '<iframe class="camera-embed" src="' + esc(camera.streamUrl) + '" title="' + esc(camera.name) + '" allow="autoplay; fullscreen; picture-in-picture" allowfullscreen loading="lazy" referrerpolicy="no-referrer"></iframe>';
      return '<article class="card camera-card"><div class="camera-card-head"><div><span class="badge badge-teal">' + esc(camera.code) + '</span><h3>' + esc(camera.name) + '</h3><p class="section-sub">' + esc(camera.building || 'Bino ko‘rsatilmagan') + ' · ' + esc(camera.room || 'Xona ko‘rsatilmagan') + '</p></div><span class="badge">' + (camera.streamType === 'hls' ? 'HLS' : 'WebRTC embed') + '</span></div>' + player + '<details><summary>Biriktirilgan fanlar va darslar</summary><ul>' + schedules + '</ul></details></article>';
    }).join('');

    const bodyHtml = '<div class="hero-banner"><div><h2>Auditoriya kameralariga ulanish</h2><p class="section-sub">Sizga biriktirilgan jadvaldagi kunduzgi va kechki auditoriya darslari.</p></div>' +
      (authorizedManager(user) ? '<a class="btn btn-sm btn-teal" href="' + bp + '/manage-classroom-cameras">Kameralarni boshqarish</a>' : '') +
      '</div><div class="camera-grid">' + (cards || '<div class="card"><b>Hozircha sizga biriktirilgan faol auditoriya kamerasi yo‘q.</b><p class="section-sub">Kamera dars jadvaliga bog‘langandan so‘ng shu yerda ko‘rinadi.</p></div>') + '</div>' +
      '<p class="section-sub">Kamera oqimlari faqat avtorizatsiyadan o‘tgan va tegishli fan/guruh jadvaliga ruxsatli foydalanuvchilarga ko‘rsatiladi. Tomosha qilish va yozib olish universitetning ichki qoidalariga muvofiq amalga oshiriladi.</p>';
    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'classroom-streams', title: 'Auditoriya kameralari', bodyHtml });
  });

  app.get('/manage-classroom-cameras', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!authorizedManager(user)) return reply.code(403).send('Kamera sozlamalarini boshqarish uchun schedule.manage ruxsati kerak.');

    const [scheduleRows, cameraRows] = await Promise.all([
      query<{ id: number; weekday: number; start_time: string; end_time: string; subject_name: string; group_name: string; teacher_name: string }>(
        \`SELECT sc.id, sc.weekday, to_char(sc.start_time,'HH24:MI') AS start_time,
                to_char(sc.end_time,'HH24:MI') AS end_time, sub.name AS subject_name,
                g.name AS group_name, u.full_name AS teacher_name
         FROM schedules sc JOIN subjects sub ON sub.id = sc.subject_id
         JOIN groups g ON g.id = sc.group_id JOIN teachers t ON t.id = sc.teacher_id
         JOIN users u ON u.id = t.user_id
         WHERE sc.is_active = TRUE ORDER BY g.name, sc.weekday, sc.start_time LIMIT 1500\`
      ),
      query<{ id: number; camera_code: string; name: string; building: string; room: string; stream_type: string; is_active: boolean; schedule_count: number }>(
        \`SELECT c.id, c.camera_code, c.name, c.building, c.room, c.stream_type, c.is_active,
                COUNT(ccs.schedule_id)::int AS schedule_count
         FROM classroom_cameras c LEFT JOIN classroom_camera_schedules ccs ON ccs.camera_id = c.id
         GROUP BY c.id ORDER BY c.is_active DESC, c.building, c.room\`
      )
    ]);

    const options = scheduleRows.rows.map((s) =>
      '<option value="' + s.id + '">' + esc(WEEKDAYS[s.weekday]) + ' ' + esc(s.start_time) + '–' + esc(s.end_time) +
      ' · ' + esc(s.group_name) + ' · ' + esc(s.subject_name) + ' · ' + esc(s.teacher_name) + '</option>'
    ).join('');
    const cameras = cameraRows.rows.map((c) =>
      '<div class="camera-manage-row"><div><b>' + esc(c.name) + '</b><small>' + esc(c.camera_code) + ' · ' +
      esc(c.building) + ' · ' + esc(c.room) + ' · ' + c.schedule_count + ' ta jadval · ' + esc(c.stream_type) + '</small></div>' +
      '<span class="badge ' + (c.is_active ? 'badge-ok' : 'badge-warn') + '">' + (c.is_active ? 'Faol' : 'O‘chirilgan') + '</span>' +
      (c.is_active ? '<button type="button" class="btn btn-sm btn-danger" data-camera-disable="' + c.id + '">O‘chirish</button>' : '') + '</div>'
    ).join('');

    const bodyHtml = '<div class="hero-banner"><div><h2>Auditoriya kameralarini boshqarish</h2><p class="section-sub">Kamerani bir yoki bir nechta fan/jadvalga ulang. Stream manzili bazada shifrlangan holda saqlanadi.</p></div><a class="btn btn-sm" href="' + bp + '/classroom-streams">Tomosha sahifasi</a></div>' +
      '<form id="camera-create-form" class="card camera-form" data-endpoint="' + bp + '/api/classroom-cameras" data-csrf="' + esc(user.csrfToken) + '">' +
      '<div class="camera-form-grid">' +
      '<label>Kamera kodi<input name="code" required maxlength="40" pattern="[A-Za-z0-9_-]+" placeholder="BINO1-204"></label>' +
      '<label>Kamera nomi<input name="name" required maxlength="140" placeholder="204-xona — 1-kamera"></label>' +
      '<label>Bino<input name="building" maxlength="100" placeholder="1-o‘quv binosi"></label>' +
      '<label>Xona<input name="room" maxlength="64" placeholder="204"></label>' +
      '<label>Oqim turi<select name="streamType"><option value="hls">HLS (.m3u8)</option><option value="webrtc_embed">WebRTC / HTTPS player embed</option></select></label>' +
      '<label class="camera-url-field">HTTPS oqim manzili<input name="streamUrl" required type="url" placeholder="https://camera.example.edu/live/playlist.m3u8"></label>' +
      '<label class="camera-schedule-field">Biriktiriladigan darslar<select name="scheduleIds" multiple required size="7">' + options + '</select><small>Bir nechta jadvalni tanlash uchun Ctrl (Windows) yoki Cmd (Mac) tugmasidan foydalaning.</small></label>' +
      '<label class="camera-notes-field">Izoh<textarea name="notes" rows="2" maxlength="500" placeholder="Kamera yo‘nalishi yoki qo‘shimcha izoh"></textarea></label>' +
      '</div><button type="submit" class="btn btn-primary" id="camera-create-submit">Kamerani saqlash</button><p id="camera-create-status" class="section-sub" aria-live="polite"></p></form>' +
      '<section class="card"><h3>Mavjud kameralar</h3><div class="camera-manage-list">' + (cameras || '<p class="section-sub">Kameralar hali kiritilmagan.</p>') + '</div></section>' +
      '<p class="section-sub">Faqat universitet ruxsat bergan va ulanish huquqi sizda mavjud bo‘lgan HTTPS HLS yoki WebRTC player manzillaridan foydalaning. RTSP kameralar brauzerda to‘g‘ridan-to‘g‘ri ishlamaydi; ularni alohida server ingest/WebRTC gateway orqali chiqarish talab etiladi.</p>' +
      '<script src="' + bp + '/public/js/classroom-cameras.js?v=20261209a" defer></script>';
    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'manage-classroom-cameras', title: 'Kamera boshqaruvi', bodyHtml });
  });

  app.post('/api/classroom-cameras', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send({ ok: false, message: 'CSRF xato' });
    if (!authorizedManager(user)) return reply.code(403).send({ ok: false, message: 'Ruxsat yo‘q' });
    const parsed = cameraSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, message: 'Kamera ma’lumotlari noto‘g‘ri.' });
    let streamUrl = '';
    try { streamUrl = validateStreamUrl(parsed.data.streamUrl); }
    catch (error) {
      return reply.code(Number((error as { statusCode?: number }).statusCode || 400))
        .send({ ok: false, message: error instanceof Error ? error.message : 'HTTPS manzil noto‘g‘ri.' });
    }

    try {
      const cameraId = await withTransaction(async (client) => {
        const schedules = await client.query<{ id: number }>(
          'SELECT id FROM schedules WHERE is_active = TRUE AND id = ANY($1::bigint[])',
          [parsed.data.scheduleIds]
        );
        if (schedules.rows.length !== new Set(parsed.data.scheduleIds).size) {
          throw Object.assign(new Error('Tanlangan dars jadvalidan ayrimlari topilmadi yoki faol emas.'), { statusCode: 400 });
        }
        const ins = await client.query<{ id: number }>(
          \`INSERT INTO classroom_cameras
             (camera_code, name, building, room, stream_type, stream_url_enc, notes, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id\`,
          [parsed.data.code, parsed.data.name, parsed.data.building, parsed.data.room,
            parsed.data.streamType, encryptMfaSecret(streamUrl), parsed.data.notes, user.id]
        );
        for (const scheduleId of parsed.data.scheduleIds) {
          await client.query(
            'INSERT INTO classroom_camera_schedules (camera_id, schedule_id) VALUES ($1,$2)',
            [ins.rows[0].id, scheduleId]
          );
        }
        return ins.rows[0].id;
      });
      await writeAuditLog({ actorUserId: user.id, action: 'CLASSROOM_CAMERA_CREATED', entityType: 'classroom_cameras', entityId: cameraId, details: { code: parsed.data.code, schedules: parsed.data.scheduleIds.length } });
      return { ok: true, id: cameraId, message: 'Kamera jadval(lar)ga biriktirildi.' };
    } catch (error) {
      const statusCode = Number((error as { statusCode?: number })?.statusCode || 500);
      if (statusCode < 500) return reply.code(statusCode).send({ ok: false, message: error instanceof Error ? error.message : 'Kamera saqlanmadi.' });
      req.log.error({ error }, 'Failed to create classroom camera');
      return reply.code(500).send({ ok: false, message: 'Kamerani saqlashda server xatosi.' });
    }
  });

  app.post<{ Params: { id: string } }>('/api/classroom-cameras/:id/disable', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send({ ok: false, message: 'CSRF xato' });
    if (!authorizedManager(user)) return reply.code(403).send({ ok: false, message: 'Ruxsat yo‘q' });
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) return reply.code(400).send({ ok: false, message: 'Kamera ID noto‘g‘ri' });
    const result = await query(
      'UPDATE classroom_cameras SET is_active = FALSE, updated_at = NOW() WHERE id = $1 AND is_active = TRUE RETURNING id',
      [id]
    );
    if (!result.rowCount) return reply.code(404).send({ ok: false, message: 'Faol kamera topilmadi' });
    await writeAuditLog({ actorUserId: user.id, action: 'CLASSROOM_CAMERA_DISABLED', entityType: 'classroom_cameras', entityId: id });
    return { ok: true };
  });
}
