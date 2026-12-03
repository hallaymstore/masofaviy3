import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { getAdminAnalytics } from '../academic/admin-analytics.js';
import {
  createUserSession,
  detectDeviceProfile,
  PROFILE_COOKIE,
  requireAuth,
  revokeCurrentSession,
  verifyCsrf
} from '../auth/session.js';
import { config } from '../config.js';
import { query, withTransaction } from '../db/pool.js';
import {
  authenticateWithHemis,
  getHemisPublicStats,
  syncHemisStudentEducationData,
  upsertHemisStudent
} from '../hemis/hemis-client.js';
import { resourceEngine } from '../monitoring/resource-engine.js';
import { writeAuditLog } from '../security/audit.js';
import {
  decryptMfaSecret,
  encryptMfaSecret,
  generateTotpSecret,
  hashPassword,
  verifyPassword,
  verifyTotpCode
} from '../security/crypto.js';
import { getStorageQuotaStatus, saveUploadedStream } from '../storage/file-store.js';
import { esc, renderAppShell, renderLoginPage, renderSvgBarChart } from './ui-renderer.js';

const WEEKDAYS = ['', 'Dushanba', 'Seshanba', 'Chorshanba', 'Payshanba', 'Juma', 'Shanba', 'Yakshanba'];

export async function registerWebRoutes(app: FastifyInstance): Promise<void> {
  const bp = config.basePath;

  // Mode switcher helper for GET links
  app.addHook('onRequest', async (req, reply) => {
    const qMode = String((req.query as Record<string, unknown>)?.mode || '').toLowerCase();
    if (qMode === 'lite' || qMode === 'standard') {
      const secure = config.isProd && config.publicBaseUrl.startsWith('https://');
      reply.setCookie(PROFILE_COOKIE, qMode, { path: '/', httpOnly: false, secure, sameSite: 'lax', maxAge: 30 * 86400 });
    }
  });

  app.get('/lite', async (_req, reply) => {
    return reply.redirect(`${bp}/?mode=lite`);
  });

  app.get('/login', async (req, reply) => {
    const mode = detectDeviceProfile(req);
    const err = String((req.query as { err?: string })?.err || '');
    const stats = await getHemisPublicStats(false).catch(() => null);
    reply.type('text/html; charset=utf-8');
    return renderLoginPage({
      mode,
      error: err || undefined,
      hemisReachable: Boolean(stats?.ok),
      hemisStudentsCount: stats?.totals?.students || 0
    });
  });

  // Zero-JS compatible HTML form login handler
  app.post('/auth/login-form', async (req, reply) => {
    const b = (req.body || {}) as Record<string, string>;
    const authType = b.authType === 'local' ? 'local' : 'hemis';
    const login = String(b.login || '').trim();
    const password = String(b.password || '');
    const otp = String(b.otp || '').trim();
    const mode = b.mode === 'lite' ? 'lite' : detectDeviceProfile(req);

    const failRedirect = (msg: string) => reply.redirect(`${bp}/login?mode=${mode}&err=${encodeURIComponent(msg)}`);

    if (!login || !password) return failRedirect('Login va parolni kiriting');

    if (authType === 'hemis') {
      try {
        const { token, profile } = await authenticateWithHemis(login, password);
        const { userId, studentId, groupId } = await upsertHemisStudent(
          profile,
          req.ip,
          String(req.headers['user-agent'] || '')
        );
        await createUserSession(reply, req, { userId, mfaVerified: true, deviceProfile: mode });
        await syncHemisStudentEducationData(token, userId, studentId, groupId).catch(() => {});
        return reply.redirect(`${bp}/`);
      } catch (err) {
        return failRedirect(err instanceof Error ? err.message : 'HEMIS kirishda xatolik');
      }
    }

    const res = await query<{
      id: number;
      password_hash: string | null;
      is_active: boolean;
      mfa_enabled: boolean;
      mfa_secret_enc: string | null;
      locked_until: Date | null;
    }>(
      'SELECT id, password_hash, is_active, mfa_enabled, mfa_secret_enc, locked_until FROM users WHERE login = $1 LIMIT 1',
      [login.toLowerCase()]
    );
    const u = res.rows[0];
    if (!u || !u.is_active) return failRedirect('Login yoki parol noto‘g‘ri');
    if (u.locked_until && u.locked_until.getTime() > Date.now()) return failRedirect('Hisob vaqtincha bloklangan');

    const okPw = await verifyPassword(u.password_hash, password);
    if (!okPw) return failRedirect('Login yoki parol noto‘g‘ri');

    if (u.mfa_enabled) {
      if (!otp || !verifyTotpCode(decryptMfaSecret(u.mfa_secret_enc || ''), otp)) {
        return failRedirect('2FA tasdiqlash kodi noto‘g‘ri yoki kiritilmadi');
      }
    }

    await query('UPDATE users SET failed_login_count = 0, locked_until = NULL, last_login_at = NOW() WHERE id = $1', [u.id]);
    await createUserSession(reply, req, { userId: u.id, mfaVerified: true, deviceProfile: mode });
    await writeAuditLog({ actorUserId: u.id, action: 'FORM_LOGIN_SUCCESS', entityType: 'users', entityId: u.id, ipAddress: req.ip });
    return reply.redirect(`${bp}/`);
  });

  app.post('/auth/logout-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    await revokeCurrentSession(req, reply);
    return reply.redirect(`${bp}/login`);
  });

  // ---- Dashboard ----
  app.get('/', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;

    const [todayRooms, nextSchedules, announcements, hp] = await Promise.all([
      query<{ id: string; title: string; room_code: string; status: string; host_name: string }>(
        `SELECT lr.id, lr.title, lr.room_code, lr.status, u.full_name AS host_name
         FROM live_rooms lr JOIN users u ON u.id = lr.host_user_id
         WHERE lr.status = 'active' ORDER BY lr.started_at DESC LIMIT 6`
      ),
      query<{ id: number; weekday: number; start_time: string; end_time: string; subject_name: string; room: string }>(
        `SELECT s.id, s.weekday, to_char(s.start_time,'HH24:MI') AS start_time, to_char(s.end_time,'HH24:MI') AS end_time,
                sub.name AS subject_name, s.room
         FROM schedules s JOIN subjects sub ON sub.id = s.subject_id
         WHERE s.is_active = TRUE
           AND ($1::bigint IS NULL OR s.group_id = $1)
           AND ($2::bigint IS NULL OR s.teacher_id = $2)
         ORDER BY s.weekday, s.start_time LIMIT 8`,
        [user.primaryRole === 'talaba' ? user.groupId ?? null : null, user.primaryRole === 'oqituvchi' ? user.teacherId ?? null : null]
      ),
      query<{ title: string; body: string; created_at: Date }>(
        'SELECT title, body, created_at FROM announcements ORDER BY is_pinned DESC, created_at DESC LIMIT 4'
      ),
      query<{ student_id_number: string; faculty_name: string; specialty_name: string; group_name: string; course_label: string; education_form: string; academic_status: string }>(
        'SELECT student_id_number, faculty_name, specialty_name, group_name, course_label, education_form, academic_status FROM hemis_profiles WHERE user_id = $1 LIMIT 1',
        [user.id]
      )
    ]);

    const p = hp.rows[0];
    const bodyHtml = `
      <div class="grid grid-3">
        <div class="kpi"><div class="kpi-val">${todayRooms.rows.length}</div><div class="kpi-lbl">Hozirgi faol jonli darslar</div></div>
        <div class="kpi teal"><div class="kpi-val">${nextSchedules.rows.length}</div><div class="kpi-lbl">Sizga biriktirilgan darslar</div></div>
        <div class="kpi"><div class="kpi-val">${esc(p?.group_name || user.primaryRole)}</div><div class="kpi-lbl">${p ? 'HEMIS guruh' : 'Platforma roli'}</div></div>
      </div>

      ${p ? `<div class="card">
        <h3>HEMIS Akademik Profili</h3>
        <div class="grid grid-3">
          <div><small style="color:var(--muted)">Talaba ID</small><br><b>${esc(p.student_id_number)}</b></div>
          <div><small style="color:var(--muted)">Fakultet</small><br><b>${esc(p.faculty_name || '—')}</b></div>
          <div><small style="color:var(--muted)">Yo‘nalish</small><br><b>${esc(p.specialty_name || '—')}</b></div>
          <div><small style="color:var(--muted)">Kurs / Ta’lim shakli</small><br><b>${esc(p.course_label || '—')} · ${esc(p.education_form || '—')}</b></div>
          <div><small style="color:var(--muted)">Akademik holat</small><br><b>${esc(p.academic_status || 'Faol')}</b></div>
        </div>
      </div>` : ''}

      <div class="grid grid-2">
        <div class="card">
          <h3>Faol jonli darslar</h3>
          ${todayRooms.rows.length
            ? todayRooms.rows.map((r) => `<div style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid var(--border)">
                <div><b>${esc(r.title)}</b><br><small style="color:var(--muted)">${esc(r.host_name)} · ${esc(r.room_code)}</small></div>
                <a class="btn btn-sm btn-teal" href="${bp}/room/${esc(r.id)}">Darsga kirish</a>
              </div>`).join('')
            : '<p style="color:var(--muted)">Hozircha faol jonli dars yo‘q.</p>'}
        </div>

        <div class="card">
          <h3>Dars jadvalidan yaqin darslar</h3>
          ${nextSchedules.rows.length
            ? `<div class="table-wrap"><table><thead><tr><th>Kun</th><th>Vaqt</th><th>Fan</th><th>Xona</th></tr></thead><tbody>
                ${nextSchedules.rows.map((s) => `<tr><td>${esc(WEEKDAYS[s.weekday] || s.weekday)}</td><td>${esc(s.start_time)}–${esc(s.end_time)}</td><td>${esc(s.subject_name)}</td><td>${esc(s.room || 'Onlayn')}</td></tr>`).join('')}
              </tbody></table></div>`
            : '<p style="color:var(--muted)">Jadval kiritilmagan.</p>'}
        </div>
      </div>

      ${announcements.rows.length ? `<div class="card">
        <h3>So‘nggi e’lonlar</h3>
        ${announcements.rows.map((a) => `<div style="padding:8px 0;border-bottom:1px solid var(--border)"><b>${esc(a.title)}</b><p style="margin:3px 0 0">${esc(a.body)}</p></div>`).join('')}
      </div>` : ''}
    `;

    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'home', title: 'Boshqaruv paneli', bodyHtml });
  });

  // ---- Schedule ----
  app.get('/schedule', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const rows = await query<{
      weekday: number; start_time: string; end_time: string; subject_name: string;
      group_name: string; teacher_name: string; room: string; lesson_type: string; delivery_mode: string; active_room_id: string | null;
    }>(
      `SELECT s.weekday, to_char(s.start_time,'HH24:MI') AS start_time, to_char(s.end_time,'HH24:MI') AS end_time,
              sub.name AS subject_name, g.name AS group_name, u.full_name AS teacher_name,
              s.room, s.lesson_type, s.delivery_mode, lr.id AS active_room_id
       FROM schedules s
       JOIN subjects sub ON sub.id = s.subject_id
       JOIN groups g ON g.id = s.group_id
       JOIN teachers t ON t.id = s.teacher_id
       JOIN users u ON u.id = t.user_id
       LEFT JOIN live_rooms lr ON lr.schedule_id = s.id AND lr.status = 'active'
       WHERE s.is_active = TRUE
         AND ($1::bigint IS NULL OR s.group_id = $1)
         AND ($2::bigint IS NULL OR s.teacher_id = $2)
       ORDER BY s.weekday, s.start_time LIMIT 200`,
      [user.primaryRole === 'talaba' ? user.groupId ?? null : null, user.primaryRole === 'oqituvchi' ? user.teacherId ?? null : null]
    );

    const bodyHtml = `<div class="card">
      <h2>Haftalik dars jadvali</h2>
      <div class="table-wrap"><table>
        <thead><tr><th>Kun</th><th>Vaqt</th><th>Fan</th><th>Guruh</th><th>O‘qituvchi</th><th>Turi / Rejim</th><th>Jonli</th></tr></thead>
        <tbody>
          ${rows.rows.length
            ? rows.rows.map((r) => `<tr>
                <td>${esc(WEEKDAYS[r.weekday] || r.weekday)}</td>
                <td>${esc(r.start_time)}–${esc(r.end_time)}</td>
                <td><b>${esc(r.subject_name)}</b></td>
                <td>${esc(r.group_name)}</td>
                <td>${esc(r.teacher_name)}</td>
                <td>${esc(r.lesson_type)} · ${esc(r.delivery_mode)}</td>
                <td>${r.active_room_id ? `<a class="btn btn-sm btn-teal" href="${bp}/room/${esc(r.active_room_id)}">Kirish</a>` : esc(r.room || '—')}</td>
              </tr>`).join('')
            : '<tr><td colspan="7">Dars jadvali bo‘sh.</td></tr>'}
        </tbody>
      </table></div>
    </div>`;

    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'schedule', title: 'Dars jadvali', bodyHtml });
  });

  // ---- Live Rooms List & Create ----
  app.get('/live', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;

    const [rooms, subjects, groups] = await Promise.all([
      query<{ id: string; title: string; room_code: string; mode: string; status: string; host_name: string; active_cnt: string }>(
        `SELECT lr.id, lr.title, lr.room_code, lr.mode, lr.status, u.full_name AS host_name,
                (SELECT COUNT(*)::text FROM live_room_sessions lrs WHERE lrs.room_id = lr.id AND lrs.left_at IS NULL) AS active_cnt
         FROM live_rooms lr JOIN users u ON u.id = lr.host_user_id
         WHERE lr.status IN ('active','waiting') ORDER BY lr.started_at DESC LIMIT 40`
      ),
      user.permissions.has('live.host') ? query<{ id: number; name: string }>('SELECT id, name FROM subjects WHERE is_active = TRUE ORDER BY name') : Promise.resolve({ rows: [] }),
      user.permissions.has('live.host') ? query<{ id: number; name: string }>('SELECT id, name FROM groups WHERE is_active = TRUE ORDER BY name') : Promise.resolve({ rows: [] })
    ]);

    const createForm = user.permissions.has('live.host')
      ? `<div class="card">
          <h3>Yangi jonli dars xonasini ochish</h3>
          <form method="post" action="${bp}/live/create-form" class="grid grid-4">
            <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
            <div><label>Dars mavzusi</label><input type="text" name="title" required placeholder="Masalan: 1-ma’ruza · Algoritmlar"></div>
            <div><label>Fan</label><select name="subjectId"><option value="">— Ixtiyoriy —</option>${subjects.rows.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></div>
            <div><label>Guruh</label><select name="groupId"><option value="">— Barcha —</option>${groups.rows.map((g) => `<option value="${g.id}">${esc(g.name)}</option>`).join('')}</select></div>
            <div style="display:flex;align-items:flex-end"><button type="submit" class="btn btn-primary btn-block">Xonani boshlash</button></div>
          </form>
        </div>`
      : '';

    const bodyHtml = `${createForm}<div class="card">
      <h2>Faol jonli dars xonalari</h2>
      <div class="table-wrap"><table>
        <thead><tr><th>Mavzu</th><th>Kod</th><th>O‘qituvchi</th><th>Rejim</th><th>Qatnashchilar</th><th>Amal</th></tr></thead>
        <tbody>
          ${rooms.rows.length
            ? rooms.rows.map((r) => `<tr>
                <td><b>${esc(r.title)}</b></td>
                <td><code>${esc(r.room_code)}</code></td>
                <td>${esc(r.host_name)}</td>
                <td>${esc(r.mode)}</td>
                <td>${esc(r.active_cnt)}</td>
                <td><a class="btn btn-sm btn-teal" href="${bp}/room/${esc(r.id)}">Darsga kirish</a></td>
              </tr>`).join('')
            : '<tr><td colspan="6">Hozirda faol jonli xona yo‘q.</td></tr>'}
        </tbody>
      </table></div>
    </div>`;

    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'live', title: 'Jonli darslar', bodyHtml });
  });

  app.post('/live/create-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    if (!user.permissions.has('live.host')) return reply.code(403).send('Ruxsat yo‘q');

    const b = (req.body || {}) as Record<string, string>;
    const title = String(b.title || '').trim();
    if (!title) return reply.redirect(`${bp}/live`);

    const roomId = crypto.randomUUID();
    const roomCode = 'KSTU-' + Math.random().toString(16).slice(2, 8).toUpperCase();
    await query(
      `INSERT INTO live_rooms (id, subject_id, group_id, host_user_id, title, room_code, mode, status, started_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'lecture', 'active', NOW())`,
      [roomId, b.subjectId ? Number(b.subjectId) : null, b.groupId ? Number(b.groupId) : null, user.id, title.slice(0, 180), roomCode]
    );
    return reply.redirect(`${bp}/room/${roomId}`);
  });

  // ---- Live Classroom View (WebRTC SFU + Legacy Broadcast Fallback) ----
  app.get<{ Params: { id: string } }>('/room/:id', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;

    const rmRes = await query<{ id: string; title: string; room_code: string; host_user_id: number; status: string; host_name: string }>(
      `SELECT lr.id, lr.title, lr.room_code, lr.host_user_id, lr.status, u.full_name AS host_name
       FROM live_rooms lr JOIN users u ON u.id = lr.host_user_id WHERE lr.id = $1 LIMIT 1`,
      [req.params.id]
    );
    const room = rmRes.rows[0];
    if (!room) return reply.code(404).send('Jonli dars xonasi topilmadi');

    const isHost = room.host_user_id === user.id || user.permissions.has('live.host');
    const wsProto = config.publicBaseUrl.startsWith('https://') ? 'wss' : 'ws';
    const hostPart = config.publicBaseUrl.replace(/^https?:\/\//, '');
    const wsUrl = `${wsProto}://${hostPart}/ws`;

    if (user.deviceProfile === 'lite') {
      const msgs = await query<{ sender_name: string; body: string; created_at: Date }>(
        `SELECT u.full_name AS sender_name, m.body, m.created_at
         FROM messages m JOIN users u ON u.id = m.sender_user_id
         WHERE m.room_id = $1 ORDER BY m.created_at DESC LIMIT 20`,
        [room.id]
      );
      const bodyHtml = `<div id="legacyRoomRoot" data-poll-url="${bp}/api/rooms/${esc(room.id)}/legacy-state" class="card">
        <h2>${esc(room.title)} <small>(Legacy rejim)</small></h2>
        <p><small>O‘qituvchi: ${esc(room.host_name)} · Kod: ${esc(room.room_code)}. Bu rejimda slayd va chat 2–8 soniya kechikish bilan yangilanadi.</small></p>
        <div style="margin:8px 0">
          <img id="legacySnapshotImg" data-src="${bp}/api/rooms/${esc(room.id)}/snapshot.jpg" src="${bp}/api/rooms/${esc(room.id)}/snapshot.jpg" alt="Dars slaydi / ekrani" style="max-width:100%;border:1px solid #cbd5e1;background:#0f172a;min-height:140px">
        </div>
        <button id="legacyRefreshBtn" type="button" class="btn-sm btn-teal">Slayd va chatni yangilash</button>
      </div>
      <div class="card">
        <h3>Savol-javob va Chat</h3>
        <div id="legacyChatLog" style="max-height:220px;overflow-y:auto;margin-bottom:8px">
          ${msgs.rows.reverse().map((m) => `<div><b>${esc(m.sender_name)}:</b> ${esc(m.body)}</div>`).join('') || '<small>Hozircha xabarlar yo‘q.</small>'}
        </div>
        <form method="post" action="${bp}/room/${esc(room.id)}/qa-form">
          <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
          <input type="text" name="body" required placeholder="Savol yoki xabar yozing..." style="width:72%">
          <button type="submit">Yuborish</button>
        </form>
      </div>`;
      reply.type('text/html; charset=utf-8');
      return renderAppShell({ user, activeKey: 'live', title: room.title, bodyHtml });
    }

    const bodyHtml = `
      <div id="webrtcRoomRoot"
           data-room-id="${esc(room.id)}"
           data-ws-url="${esc(wsUrl)}"
           data-base-path="${esc(bp)}"
           data-csrf="${esc(user.csrfToken)}"
           data-is-host="${isHost ? '1' : '0'}"
           data-user-name="${esc(user.fullName)}">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px">
          <div>
            <b>${esc(room.title)}</b> · <span class="badge">${esc(room.room_code)}</span>
            <span id="rtcStatusBadge" class="badge badge-warn">Tayyorlanmoqda...</span>
          </div>
          <div style="display:flex;gap:8px;align-items:center">
            <label for="mediaProfileSelect" style="font-size:12.5px;color:var(--muted)">Sifat:</label>
            <select id="mediaProfileSelect" style="width:auto;padding:5px 8px">
              <option value="ultra_lite">Ultra Lite (Faqat audio)</option>
              <option value="low">Low (144p–240p)</option>
              <option value="standard" selected>Standard (360p)</option>
              <option value="high">High (480p)</option>
              <option value="hd">HD (720p)</option>
            </select>
            ${isHost ? `<form method="post" action="${bp}/room/${esc(room.id)}/end-form" style="margin:0"><input type="hidden" name="_csrf" value="${esc(user.csrfToken)}"><button type="submit" class="btn btn-sm btn-danger">Darsni yakunlash</button></form>` : ''}
          </div>
        </div>

        <div class="room-layout">
          <div class="stage-box">
            <div id="stageVideos" class="stage-videos"></div>
            <div class="stage-controls">
              <button type="button" id="btnMic" class="btn btn-sm">${isHost ? 'Mikrofon' : 'Mikrofon (ruxsat bilan)'}</button>
              <button type="button" id="btnCam" class="btn btn-sm">${isHost ? 'Kamera' : 'Kamera (ruxsat bilan)'}</button>
              ${isHost ? '<button type="button" id="btnScreen" class="btn btn-sm btn-teal">Ekran ulashish</button>' : ''}
              ${isHost ? '<button type="button" id="btnMuteAll" class="btn btn-sm">Hammani o‘chirish</button>' : '<button type="button" id="btnHand" class="btn btn-sm">Qo‘l ko‘tarish</button>'}
              ${isHost ? '<button type="button" id="btnRecStart" class="btn btn-sm">Yozib olish</button><button type="button" id="btnRecStop" class="btn btn-sm">Yozuvni to‘xtatish</button>' : ''}
            </div>
          </div>

          <div>
            <div class="card">
              <h3>Qatnashchilar</h3>
              <div id="participantsList" style="max-height:180px;overflow-y:auto"><small style="color:var(--muted)">Yuklanmoqda...</small></div>
            </div>
            <div class="card">
              <h3>Chat va Savol-javob</h3>
              <div id="roomChatLog" class="chat-log"></div>
              <form id="roomChatForm" style="display:flex;gap:6px;flex-direction:column">
                <div style="display:flex;gap:6px">
                  <select id="roomChatChannel" style="width:110px">
                    <option value="room_chat">Chat</option>
                    <option value="room_qa">Savol</option>
                  </select>
                  <input id="roomChatInput" type="text" placeholder="Xabar yozing...">
                </div>
                <button type="submit" class="btn btn-sm btn-primary">Yuborish</button>
              </form>
            </div>
          </div>
        </div>
      </div>`;

    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'live', title: room.title, bodyHtml });
  });

  app.post<{ Params: { id: string } }>('/room/:id/qa-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    const b = (req.body || {}) as { body?: string };
    const text = String(b.body || '').trim().slice(0, 1000);
    if (text) {
      await query(
        `INSERT INTO messages (room_id, sender_user_id, channel_type, body) VALUES ($1, $2, 'room_chat', $3)`,
        [req.params.id, user.id, text]
      );
    }
    return reply.redirect(`${bp}/room/${req.params.id}`);
  });

  app.post<{ Params: { id: string } }>('/room/:id/end-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    await query(`UPDATE live_rooms SET status = 'ended', ended_at = NOW() WHERE id = $1`, [req.params.id]);
    return reply.redirect(`${bp}/live`);
  });

  // ---- Courses / Assignments ----
  app.get('/courses', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;

    const [assignments, subjects, groups] = await Promise.all([
      query<{ id: number; title: string; description: string; max_score: string; subject_name: string; my_score: string | null; my_status: string | null }>(
        `SELECT a.id, a.title, a.description, a.max_score::text, sub.name AS subject_name,
                s.score::text AS my_score, s.status AS my_status
         FROM assignments a
         JOIN subjects sub ON sub.id = a.subject_id
         LEFT JOIN submissions s ON s.assignment_id = a.id AND s.student_id = $1
         ORDER BY a.created_at DESC LIMIT 60`,
        [user.studentId ?? 0]
      ),
      user.permissions.has('grades.manage') ? query<{ id: number; name: string }>('SELECT id, name FROM subjects ORDER BY name') : Promise.resolve({ rows: [] }),
      user.permissions.has('grades.manage') ? query<{ id: number; name: string }>('SELECT id, name FROM groups ORDER BY name') : Promise.resolve({ rows: [] })
    ]);

    const bodyHtml = `${user.permissions.has('grades.manage') ? `<div class="card">
      <h3>Yangi topshiriq yaratish</h3>
      <form method="post" action="${bp}/courses/assignment-form" class="grid grid-3">
        <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
        <div><label>Fan</label><select name="subjectId" required>${subjects.rows.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></div>
        <div><label>Guruh</label><select name="groupId"><option value="">Barcha</option>${groups.rows.map((g) => `<option value="${g.id}">${esc(g.name)}</option>`).join('')}</select></div>
        <div><label>Sarlavha</label><input type="text" name="title" required></div>
        <div style="grid-column:1/-1"><label>Tavsif</label><textarea name="description" rows="2"></textarea></div>
        <div><button type="submit" class="btn btn-primary">Saqlash</button></div>
      </form>
    </div>` : ''}
    <div class="card">
      <h2>Topshiriqlar</h2>
      ${assignments.rows.map((a) => `<div style="padding:10px 0;border-bottom:1px solid var(--border)">
        <b>${esc(a.subject_name)}</b> — ${esc(a.title)} <span class="badge">Maks: ${esc(a.max_score)}</span>
        ${a.my_status ? `<span class="badge badge-ok">${esc(a.my_status)} ${a.my_score ? `(${esc(a.my_score)})` : ''}</span>` : ''}
        <p style="margin:4px 0">${esc(a.description)}</p>
        ${user.studentId ? `<form method="post" action="${bp}/courses/submit-form/${a.id}" style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px">
          <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
          <input type="text" name="contentText" placeholder="Javob matni yoki izoh..." required style="flex:1;min-width:200px">
          <button type="submit" class="btn btn-sm btn-teal">Topshirish</button>
        </form>` : ''}
      </div>`).join('') || '<p>Topshiriqlar yo‘q.</p>'}
    </div>`;

    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'courses', title: 'Topshiriqlar', bodyHtml });
  });

  app.post('/courses/assignment-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    if (!user.permissions.has('grades.manage')) return reply.code(403).send('Ruxsat yo‘q');
    const b = (req.body || {}) as Record<string, string>;
    await query(
      `INSERT INTO assignments (subject_id, group_id, teacher_user_id, title, description) VALUES ($1, $2, $3, $4, $5)`,
      [Number(b.subjectId), b.groupId ? Number(b.groupId) : null, user.id, String(b.title || '').trim(), String(b.description || '')]
    );
    return reply.redirect(`${bp}/courses`);
  });

  app.post<{ Params: { id: string } }>('/courses/submit-form/:id', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    if (!user.studentId) return reply.code(403).send('Faqat talaba');
    const b = (req.body || {}) as { contentText?: string };
    await query(
      `INSERT INTO submissions (assignment_id, student_id, content_text, status)
       VALUES ($1, $2, $3, 'submitted')
       ON CONFLICT (assignment_id, student_id) DO UPDATE SET content_text = EXCLUDED.content_text, submitted_at = NOW()`,
      [Number(req.params.id), user.studentId, String(b.contentText || '').slice(0, 8000)]
    );
    return reply.redirect(`${bp}/courses`);
  });

  // ---- Attendance, Grades, Exams, Recordings, Library, Communications, Admin, Monitoring, Manage, Profile, Search ----
  app.get('/attendance', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const q = (req.query || {}) as { ok?: string; err?: string };
    const [rows, students, schedules] = await Promise.all([
      query<{ attendance_date: Date; status: string; total_seconds: number; late_minutes: number; method: string; student_name: string; subject_name: string }>(
        `SELECT a.attendance_date, a.status, a.total_seconds, a.late_minutes, a.method, u.full_name AS student_name,
                COALESCE(sub.name, 'Dars') AS subject_name
         FROM attendance a
         JOIN students st ON st.id = a.student_id
         JOIN users u ON u.id = st.user_id
         LEFT JOIN schedules sc ON sc.id = a.schedule_id
         LEFT JOIN subjects sub ON sub.id = sc.subject_id
         WHERE ($1::bigint IS NULL OR a.student_id = $1)
         ORDER BY a.attendance_date DESC LIMIT 150`,
        [user.primaryRole === 'talaba' ? user.studentId ?? 0 : null]
      ),
      user.permissions.has('attendance.manage')
        ? query<{ id: number; full_name: string; student_id_number: string }>(
            `SELECT st.id, u.full_name, st.student_id_number FROM students st JOIN users u ON u.id = st.user_id ORDER BY u.full_name LIMIT 200`
          )
        : Promise.resolve({ rows: [] }),
      user.permissions.has('attendance.manage')
        ? query<{ id: number; subject_name: string; group_name: string }>(
            `SELECT sc.id, sub.name AS subject_name, g.name AS group_name FROM schedules sc JOIN subjects sub ON sub.id = sc.subject_id JOIN groups g ON g.id = sc.group_id WHERE sc.is_active = TRUE ORDER BY sc.weekday, sc.start_time LIMIT 100`
          )
        : Promise.resolve({ rows: [] })
    ]);

    const markForm = user.permissions.has('attendance.manage') && students.rows.length
      ? `<div class="card">
          <h3>Qo‘lda davomat belgilash</h3>
          <form method="post" action="${bp}/attendance/mark-form" class="grid grid-4">
            <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
            <div><label>Talaba</label><select name="studentId" required>${students.rows.map((s) => `<option value="${s.id}">${esc(s.full_name)} (${esc(s.student_id_number)})</option>`).join('')}</select></div>
            <div><label>Dars</label><select name="scheduleId"><option value="">— Umumiy —</option>${schedules.rows.map((sc) => `<option value="${sc.id}">${esc(sc.group_name)} · ${esc(sc.subject_name)}</option>`).join('')}</select></div>
            <div><label>Sana</label><input type="date" name="date" value="${new Date().toISOString().slice(0, 10)}" required></div>
            <div><label>Holat</label><select name="status"><option value="present">Qatnashdi</option><option value="late">Kechikdi</option><option value="absent">Qatnashmadi</option><option value="excused">Sababli</option></select></div>
            <div><button type="submit" class="btn btn-primary">Saqlash</button></div>
          </form>
        </div>`
      : '';

    const bodyHtml = `${markForm}<div class="card">
      <h2>Davomat jurnali</h2>
      <div class="table-wrap"><table>
        <thead><tr><th>Sana</th><th>Talaba</th><th>Fan</th><th>Holat</th><th>Davomiylik</th><th>Kechikish</th><th>Usul</th></tr></thead>
        <tbody>${rows.rows.map((r) => `<tr>
          <td>${esc(r.attendance_date.toISOString().slice(0, 10))}</td>
          <td>${esc(r.student_name)}</td>
          <td>${esc(r.subject_name)}</td>
          <td><span class="badge ${r.status === 'present' ? 'badge-ok' : r.status === 'late' ? 'badge-warn' : 'badge-err'}">${esc(r.status)}</span></td>
          <td>${Math.round(r.total_seconds / 60)} daq</td>
          <td>${r.late_minutes} daq</td>
          <td>${esc(r.method)}</td>
        </tr>`).join('') || '<tr><td colspan="7">Davomat qaydlari yo‘q.</td></tr>'}</tbody>
      </table></div>
    </div>`;
    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'attendance', title: 'Davomat', bodyHtml, flash: { ok: q.ok, err: q.err } });
  });

  app.post('/attendance/mark-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    if (!user.permissions.has('attendance.manage')) return reply.code(403).send('Ruxsat yo‘q');
    const b = (req.body || {}) as Record<string, string>;
    await query(
      `INSERT INTO attendance (lesson_id, schedule_id, student_id, attendance_date, status, method, updated_by)
       VALUES (NULL, $1, $2, $3::date, $4, 'manual', $5)
       ON CONFLICT (COALESCE(lesson_id, 0), COALESCE(schedule_id, 0), student_id, attendance_date)
       DO UPDATE SET status = EXCLUDED.status, method = 'manual', updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
      [b.scheduleId ? Number(b.scheduleId) : null, Number(b.studentId), b.date || new Date().toISOString().slice(0, 10), b.status || 'present', user.id]
    );
    return reply.redirect(`${bp}/attendance?ok=${encodeURIComponent('Davomat saqlandi')}`);
  });

  app.get('/grades', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const q = (req.query || {}) as { ok?: string; err?: string };
    const [rows, subjects, students] = await Promise.all([
      query<{ subject_name: string; student_name: string; control_type: string; source_type: string; score: string; max_score: string; created_at: Date }>(
        `SELECT sub.name AS subject_name, u.full_name AS student_name, gr.control_type, gr.source_type,
                gr.score::text, gr.max_score::text, gr.created_at
         FROM grades gr
         JOIN subjects sub ON sub.id = gr.subject_id
         JOIN students st ON st.id = gr.student_id
         JOIN users u ON u.id = st.user_id
         WHERE ($1::bigint IS NULL OR gr.student_id = $1)
         ORDER BY gr.created_at DESC LIMIT 200`,
        [user.primaryRole === 'talaba' ? user.studentId ?? 0 : null]
      ),
      user.permissions.has('grades.manage') ? query<{ id: number; name: string }>('SELECT id, name FROM subjects ORDER BY name') : Promise.resolve({ rows: [] }),
      user.permissions.has('grades.manage') ? query<{ id: number; full_name: string; student_id_number: string }>('SELECT st.id, u.full_name, st.student_id_number FROM students st JOIN users u ON u.id = st.user_id ORDER BY u.full_name LIMIT 200') : Promise.resolve({ rows: [] })
    ]);

    const gradeForm = user.permissions.has('grades.manage') && subjects.rows.length && students.rows.length
      ? `<div class="card">
          <h3>Yangi baho qo‘yish</h3>
          <form method="post" action="${bp}/grades/create-form" class="grid grid-4">
            <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
            <div><label>Talaba</label><select name="studentId" required>${students.rows.map((s) => `<option value="${s.id}">${esc(s.full_name)} (${esc(s.student_id_number)})</option>`).join('')}</select></div>
            <div><label>Fan</label><select name="subjectId" required>${subjects.rows.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></div>
            <div><label>Nazorat turi</label><select name="controlType"><option value="current">Joriy</option><option value="midterm">Oraliq</option><option value="final">Yakuniy</option></select></div>
            <div><label>Ball (0–100)</label><input type="number" name="score" min="0" max="100" step="0.5" required></div>
            <div><button type="submit" class="btn btn-primary">Baho qo‘yish</button></div>
          </form>
        </div>`
      : '';

    const exportsBar = user.permissions.has('reports.export')
      ? `<div style="display:flex;gap:8px;margin-bottom:10px">
           <a class="btn btn-sm btn-teal" href="${bp}/api/reports/grades.xlsx">Excel eksport (.xlsx)</a>
           <a class="btn btn-sm" href="${bp}/api/reports/summary.pdf">PDF hisobot</a>
         </div>`
      : '';

    const bodyHtml = `${gradeForm}<div class="card">
      <h2>Elektron jurnal va baholar</h2>
      ${exportsBar}
      <div class="table-wrap"><table>
        <thead><tr><th>Talaba</th><th>Fan</th><th>Nazorat</th><th>Manba</th><th>Ball</th><th>Sana</th></tr></thead>
        <tbody>${rows.rows.map((r) => `<tr>
          <td>${esc(r.student_name)}</td><td>${esc(r.subject_name)}</td><td>${esc(r.control_type)}</td>
          <td>${esc(r.source_type)}</td><td><b>${esc(r.score)} / ${esc(r.max_score)}</b></td><td>${esc(r.created_at.toISOString().slice(0, 10))}</td>
        </tr>`).join('') || '<tr><td colspan="6">Baholar kiritilmagan.</td></tr>'}</tbody>
      </table></div>
    </div>`;
    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'grades', title: 'Elektron jurnal', bodyHtml, flash: { ok: q.ok, err: q.err } });
  });

  app.post('/grades/create-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    if (!user.permissions.has('grades.manage')) return reply.code(403).send('Ruxsat yo‘q');
    const b = (req.body || {}) as Record<string, string>;
    await query(
      `INSERT INTO grades (subject_id, student_id, control_type, source_type, score, max_score, comment, graded_by)
       VALUES ($1, $2, $3, 'manual', $4, 100, 'Qo‘lda kiritilgan', $5)`,
      [Number(b.subjectId), Number(b.studentId), ['current', 'midterm', 'final'].includes(b.controlType) ? b.controlType : 'current', Number(b.score || 0), user.id]
    );
    await writeAuditLog({ actorUserId: user.id, action: 'GRADE_FORM_CREATE', entityType: 'grades' });
    return reply.redirect(`${bp}/grades?ok=${encodeURIComponent('Baho qo‘yildi')}`);
  });

  app.get('/exams', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const q = (req.query || {}) as { ok?: string; err?: string };
    const [exams, subjects, groups] = await Promise.all([
      query<{ id: number; title: string; exam_type: string; duration_minutes: number; subject_name: string; q_cnt: string }>(
        `SELECT e.id, e.title, e.exam_type, e.duration_minutes, sub.name AS subject_name,
                (SELECT COUNT(*)::text FROM questions q WHERE q.exam_id = e.id) AS q_cnt
         FROM exams e JOIN subjects sub ON sub.id = e.subject_id
         WHERE ($1 = FALSE OR e.is_published = TRUE)
         ORDER BY e.created_at DESC LIMIT 50`,
        [user.primaryRole === 'talaba']
      ),
      user.permissions.has('exams.manage') ? query<{ id: number; name: string }>('SELECT id, name FROM subjects ORDER BY name') : Promise.resolve({ rows: [] }),
      user.permissions.has('exams.manage') ? query<{ id: number; name: string }>('SELECT id, name FROM groups ORDER BY name') : Promise.resolve({ rows: [] })
    ]);
    const createExamHtml = user.permissions.has('exams.manage') && subjects.rows.length
      ? `<div class="card">
          <h3>Yangi nazorat testi va savol qo‘shish</h3>
          <form method="post" action="${bp}/exams/create-form" class="grid grid-3">
            <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
            <div><label>Test nomi</label><input type="text" name="title" required placeholder="Oraliq nazorat #1"></div>
            <div><label>Fan</label><select name="subjectId" required>${subjects.rows.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></div>
            <div><label>Guruh</label><select name="groupId"><option value="">Barcha</option>${groups.rows.map((g) => `<option value="${g.id}">${esc(g.name)}</option>`).join('')}</select></div>
            <div><label>Turi</label><select name="examType"><option value="quiz">Joriy test</option><option value="midterm">Oraliq nazorat</option><option value="final">Yakuniy nazorat</option></select></div>
            <div><label>Vaqt (daq)</label><input type="number" name="durationMinutes" value="20" min="1" max="240"></div>
            <div><label>1-savol matni</label><input type="text" name="qText" required placeholder="Savolni kiriting"></div>
            <div><label>A (to‘g‘ri javob)</label><input type="text" name="opt0" required></div>
            <div><label>B variant</label><input type="text" name="opt1" required></div>
            <div><label>C variant</label><input type="text" name="opt2" required></div>
            <div><button type="submit" class="btn btn-primary">Testni yaratish</button></div>
          </form>
        </div>`
      : '';
    const bodyHtml = `${createExamHtml}<div class="card">
      <h2>Oraliq va yakuniy nazorat testlari</h2>
      <div class="table-wrap"><table>
        <thead><tr><th>Nomi</th><th>Fan</th><th>Turi</th><th>Vaqt</th><th>Savollar</th><th>Amal</th></tr></thead>
        <tbody>${exams.rows.map((e) => `<tr>
          <td><b>${esc(e.title)}</b></td><td>${esc(e.subject_name)}</td><td>${esc(e.exam_type)}</td>
          <td>${e.duration_minutes} daq</td><td>${esc(e.q_cnt)}</td>
          <td>${user.studentId ? `<form method="post" action="${bp}/exams/take/${e.id}" style="margin:0"><input type="hidden" name="_csrf" value="${esc(user.csrfToken)}"><button type="submit" class="btn btn-sm btn-primary">Boshlash</button></form>` : '—'}</td>
        </tr>`).join('') || '<tr><td colspan="6">Testlar mavjud emas.</td></tr>'}</tbody>
      </table></div>
    </div>`;
    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'exams', title: 'Testlar', bodyHtml, flash: { ok: q.ok, err: q.err } });
  });

  app.post('/exams/create-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    if (!user.permissions.has('exams.manage')) return reply.code(403).send('Ruxsat yo‘q');
    const b = (req.body || {}) as Record<string, string>;
    await withTransaction(async (client) => {
      const eRes = await client.query<{ id: number }>(
        `INSERT INTO exams (subject_id, group_id, created_by, title, exam_type, duration_minutes, is_published)
         VALUES ($1, $2, $3, $4, $5, $6, TRUE) RETURNING id`,
        [Number(b.subjectId), b.groupId ? Number(b.groupId) : null, user.id, String(b.title || '').trim(), ['quiz', 'midterm', 'final'].includes(b.examType) ? b.examType : 'midterm', Math.max(1, Number(b.durationMinutes || 20))]
      );
      await client.query(
        `INSERT INTO questions (exam_id, subject_id, created_by, question_text, question_type, options_json, correct_answer_json, points)
         VALUES ($1, $2, $3, $4, 'single_choice', $5::jsonb, '0'::jsonb, 1)`,
        [eRes.rows[0].id, Number(b.subjectId), user.id, String(b.qText || '').trim(), JSON.stringify([b.opt0 || 'A', b.opt1 || 'B', b.opt2 || 'C'])]
      );
    });
    return reply.redirect(`${bp}/exams?ok=${encodeURIComponent('Test va savol qo‘shildi')}`);
  });

  app.post<{ Params: { id: string } }>('/exams/take/:id', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    if (!user.studentId) return reply.code(403).send('Faqat talaba');
    const examId = Number(req.params.id);

    const ex = await query<{ id: number; title: string; duration_minutes: number; max_attempts: number }>('SELECT id, title, duration_minutes, max_attempts FROM exams WHERE id = $1 AND is_published = TRUE', [examId]);
    if (!ex.rows[0]) return reply.code(404).send('Test topilmadi');
    const cnt = await query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM exam_attempts WHERE exam_id = $1 AND student_id = $2', [examId, user.studentId]);
    const attemptNum = Number(cnt.rows[0]?.cnt || 0) + 1;
    if (attemptNum > ex.rows[0].max_attempts) return reply.code(400).send('Urinishlar limiti tugagan');

    const qs = await query<{ id: number; question_text: string; options_json: string[] }>('SELECT id, question_text, options_json FROM questions WHERE exam_id = $1 ORDER BY random()', [examId]);
    const att = await query<{ id: number }>(
      `INSERT INTO exam_attempts (exam_id, student_id, attempt_number, status, question_order, expires_at)
       VALUES ($1, $2, $3, 'in_progress', $4::jsonb, NOW() + ($5 || ' minutes')::interval) RETURNING id`,
      [examId, user.studentId, attemptNum, JSON.stringify(qs.rows.map((q) => q.id)), ex.rows[0].duration_minutes]
    );

    const bodyHtml = `<div class="card">
      <h2>${esc(ex.rows[0].title)} · ${ex.rows[0].duration_minutes} daqiqa</h2>
      <form method="post" action="${bp}/exams/submit-form/${att.rows[0].id}">
        <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
        ${qs.rows.map((q, idx) => `<div style="margin:12px 0;padding-bottom:10px;border-bottom:1px solid var(--border)">
          <p><b>${idx + 1}. ${esc(q.question_text)}</b></p>
          ${(q.options_json || []).map((opt, oi) => `<label style="display:block;font-weight:400;margin:4px 0"><input type="radio" name="q_${q.id}" value="${oi}" style="width:auto;margin-right:6px"> ${esc(opt)}</label>`).join('')}
        </div>`).join('')}
        <button type="submit" class="btn btn-primary">Testni yakunlash</button>
      </form>
    </div>`;
    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'exams', title: ex.rows[0].title, bodyHtml });
  });

  app.post<{ Params: { attemptId: string } }>('/exams/submit-form/:attemptId', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    const b = (req.body || {}) as Record<string, string>;
    const attemptId = Number(req.params.attemptId);
    const att = await query<{ id: number; exam_id: number; student_id: number; subject_id: number; max_score: string }>(
      `SELECT a.id, a.exam_id, a.student_id, e.subject_id, e.max_score
       FROM exam_attempts a JOIN exams e ON e.id = a.exam_id
       WHERE a.id = $1 AND a.student_id = $2 AND a.status = 'in_progress'`,
      [attemptId, user.studentId]
    );
    if (!att.rows[0]) return reply.redirect(`${bp}/exams`);
    const qs = await query<{ id: number; correct_answer_json: unknown; points: string }>('SELECT id, correct_answer_json, points FROM questions WHERE exam_id = $1', [att.rows[0].exam_id]);
    let raw = 0;
    let maxP = 0;
    for (const q of qs.rows) {
      const pts = Number(q.points);
      maxP += pts;
      const sel = b[`q_${q.id}`];
      const ok = sel !== undefined && Number(sel) === Number(q.correct_answer_json);
      if (ok) raw += pts;
    }
    const pct = maxP > 0 ? Number(((raw / maxP) * 100).toFixed(2)) : 0;
    await query(`UPDATE exam_attempts SET status = 'graded', submitted_at = NOW(), raw_score = $1, max_possible_score = $2, percentage = $3 WHERE id = $4`, [raw, maxP, pct, attemptId]);
    await query(
      `INSERT INTO grades (subject_id, student_id, control_type, source_type, source_id, score, max_score, comment)
       VALUES ($1, $2, 'midterm', 'exam', $3, $4, $5, 'Test natijasi')`,
      [att.rows[0].subject_id, att.rows[0].student_id, attemptId, Number(((pct / 100) * Number(att.rows[0].max_score)).toFixed(2)), att.rows[0].max_score]
    );
    return reply.redirect(`${bp}/grades`);
  });

  app.get('/recordings', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const rows = await query<{ id: string; title: string; duration_seconds: number; status: string; file_id: string | null; created_at: Date }>(
      'SELECT id, title, duration_seconds, status, file_id, created_at FROM recordings ORDER BY created_at DESC LIMIT 50'
    );
    const bodyHtml = `<div class="card">
      <h2>Dars videoyozuvlari</h2>
      <div class="table-wrap"><table>
        <thead><tr><th>Mavzu</th><th>Davomiylik</th><th>Holat</th><th>Sana</th><th>Ko‘rish</th></tr></thead>
        <tbody>${rows.rows.map((r) => `<tr>
          <td><b>${esc(r.title)}</b></td><td>${Math.round(r.duration_seconds / 60)} daq</td>
          <td>${esc(r.status)}</td><td>${esc(r.created_at.toISOString().slice(0, 10))}</td>
          <td>${r.file_id && r.status === 'ready' ? `<a class="btn btn-sm btn-teal" href="${bp}/api/files/${esc(r.file_id)}">Ochish</a>` : '—'}</td>
        </tr>`).join('') || '<tr><td colspan="5">Hozircha yozuvlar yo‘q.</td></tr>'}</tbody>
      </table></div>
    </div>`;
    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'recordings', title: 'Videoyozuvlar', bodyHtml });
  });

  app.get('/library', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const qObj = (req.query || {}) as { q?: string; ok?: string; err?: string };
    const q = String(qObj.q || '').trim();
    const rows = await query<{ id: number; title: string; author: string; resource_type: string; file_id: string | null; external_url: string }>(
      `SELECT id, title, author, resource_type, file_id, external_url FROM library_resources
       WHERE ($1 = '' OR title ILIKE '%' || $1 || '%' OR author ILIKE '%' || $1 || '%')
       ORDER BY created_at DESC LIMIT 100`,
      [q]
    );
    const uploadHtml = user.permissions.has('library.manage')
      ? `<div class="card">
          <h3>Kutubxonaga yangi resurs qo‘shish</h3>
          <form method="post" action="${bp}/library/create-form" enctype="multipart/form-data" class="grid grid-3">
            <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
            <div><label>Nomi</label><input type="text" name="title" required></div>
            <div><label>Muallif</label><input type="text" name="author"></div>
            <div><label>Turi</label><select name="resourceType"><option value="book">Kitob</option><option value="lecture_notes">Ma’ruza matni</option><option value="slides">Slayd</option><option value="manual">Qo‘llanma</option></select></div>
            <div><label>Fayl (PDF/DOCX/PPTX)</label><input type="file" name="file"></div>
            <div><label>Yoki tashqi havola</label><input type="text" name="externalUrl" placeholder="https://..."></div>
            <div style="display:flex;align-items:flex-end"><button type="submit" class="btn btn-primary btn-block">Qo‘shish</button></div>
          </form>
        </div>`
      : '';
    const bodyHtml = `${uploadHtml}<div class="card">
      <h2>Elektron kutubxona</h2>
      <form method="get" action="${bp}/library" style="display:flex;gap:8px;margin-bottom:12px">
        <input type="text" name="q" value="${esc(q)}" placeholder="Kitob yoki muallif nomi...">
        <button type="submit" class="btn btn-primary">Qidirish</button>
      </form>
      <div class="table-wrap"><table>
        <thead><tr><th>Nomi</th><th>Muallif</th><th>Turi</th><th>Yuklab olish</th></tr></thead>
        <tbody>${rows.rows.map((r) => `<tr>
          <td><b>${esc(r.title)}</b></td><td>${esc(r.author || '—')}</td><td>${esc(r.resource_type)}</td>
          <td>${r.file_id ? `<a class="btn btn-sm btn-teal" href="${bp}/api/files/${esc(r.file_id)}">Fayl</a>` : r.external_url ? `<a class="btn btn-sm" href="${esc(r.external_url)}" target="_blank" rel="noopener">Havola</a>` : '—'}</td>
        </tr>`).join('') || '<tr><td colspan="4">Resurslar topilmadi.</td></tr>'}</tbody>
      </table></div>
    </div>`;
    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'library', title: 'Elektron kutubxona', bodyHtml, flash: { ok: qObj.ok, err: qObj.err } });
  });

  app.post('/library/create-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!user.permissions.has('library.manage')) return reply.code(403).send('Ruxsat yo‘q');
    let title = '';
    let author = '';
    let resourceType = 'book';
    let externalUrl = '';
    let fileId: string | null = null;
    let csrfVal = '';
    if (req.isMultipart()) {
      for await (const part of req.parts()) {
        if (part.type === 'file' && part.filename) {
          const saved = await saveUploadedStream({
            stream: part.file,
            originalName: part.filename,
            mimeType: part.mimetype,
            category: 'library',
            uploaderUserId: user.id
          });
          fileId = saved.fileId;
        } else if (part.type === 'file') {
          await part.toBuffer();
        } else if (part.fieldname === '_csrf') csrfVal = String(part.value || '');
        else if (part.fieldname === 'title') title = String(part.value || '').trim();
        else if (part.fieldname === 'author') author = String(part.value || '').trim();
        else if (part.fieldname === 'resourceType') resourceType = String(part.value || 'book');
        else if (part.fieldname === 'externalUrl') externalUrl = String(part.value || '').trim();
      }
      if (csrfVal !== user.csrfToken) return reply.code(403).send('CSRF xato');
    } else {
      if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
      const b = (req.body || {}) as Record<string, string>;
      title = String(b.title || '').trim();
      author = String(b.author || '').trim();
      resourceType = String(b.resourceType || 'book');
      externalUrl = String(b.externalUrl || '').trim();
    }
    if (title) {
      await query(
        `INSERT INTO library_resources (uploaded_by, title, author, resource_type, file_id, external_url) VALUES ($1, $2, $3, $4, $5, $6)`,
        [user.id, title.slice(0, 220), author.slice(0, 160), ['book', 'lecture_notes', 'slides', 'video', 'manual'].includes(resourceType) ? resourceType : 'book', fileId, externalUrl.slice(0, 500)]
      );
    }
    return reply.redirect(`${bp}/library?ok=${encodeURIComponent('Resurs kutubxonaga qo‘shildi')}`);
  });

  app.get('/communications', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const qObj = (req.query || {}) as { ok?: string; err?: string };
    const isStaff = user.primaryRole !== 'talaba';
    const [anns, reqs] = await Promise.all([
      query<{ title: string; body: string; created_at: Date }>('SELECT title, body, created_at FROM announcements ORDER BY is_pinned DESC, created_at DESC LIMIT 20'),
      query<{ id: number; subject_text: string; body: string; status: string; resolution_note: string; author_name: string; created_at: Date }>(
        `SELECT r.id, r.subject_text, r.body, r.status, r.resolution_note, u.full_name AS author_name, r.created_at
         FROM student_requests r JOIN users u ON u.id = r.user_id
         WHERE r.user_id = $1 OR $2 = TRUE
         ORDER BY r.created_at DESC LIMIT 30`,
        [user.id, isStaff]
      )
    ]);
    const annForm = isStaff
      ? `<div class="card">
          <h3>Yangi e’lon chop etish</h3>
          <form method="post" action="${bp}/announcements-form">
            <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
            <div class="field"><label>Sarlavha</label><input type="text" name="title" required></div>
            <div class="field"><label>E’lon matni</label><textarea name="body" rows="2" required></textarea></div>
            <button type="submit" class="btn btn-teal">E’lon qilish</button>
          </form>
        </div>`
      : '';
    const bodyHtml = `<div class="grid grid-2">
      <div class="card">
        <h3>Yangi ariza yuborish</h3>
        <form method="post" action="${bp}/requests-form">
          <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
          <div class="field"><label>Mavzu</label><input type="text" name="subject" required></div>
          <div class="field"><label>Mazmuni</label><textarea name="body" rows="3" required></textarea></div>
          <button type="submit" class="btn btn-primary">Yuborish</button>
        </form>
      </div>
      <div class="card">
        <h3>Arizalar holati</h3>
        ${reqs.rows.map((r) => `<div style="padding:8px 0;border-bottom:1px solid var(--border)">
          <b>${esc(r.subject_text)}</b> <span class="badge">${esc(r.status)}</span>
          <br><small style="color:var(--muted)">${esc(r.author_name)}: ${esc(r.body)}</small>
          ${isStaff && r.status === 'pending' ? `<form method="post" action="${bp}/requests-review/${r.id}" style="display:flex;gap:6px;margin-top:6px">
            <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
            <button type="submit" name="status" value="approved" class="btn btn-sm btn-teal">Tasdiqlash</button>
            <button type="submit" name="status" value="rejected" class="btn btn-sm btn-danger">Rad etish</button>
          </form>` : ''}
        </div>`).join('') || '<p>Arizalar yo‘q.</p>'}
      </div>
    </div>
    ${annForm}
    <div class="card">
      <h3>E’lonlar</h3>
      ${anns.rows.map((a) => `<div style="padding:6px 0;border-bottom:1px solid var(--border)"><b>${esc(a.title)}</b><p style="margin:3px 0">${esc(a.body)}</p></div>`).join('') || '<p>E’lonlar yo‘q.</p>'}
    </div>`;
    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'comm', title: 'Bildirishnoma va arizalar', bodyHtml, flash: { ok: qObj.ok, err: qObj.err } });
  });

  app.post('/announcements-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    if (user.primaryRole === 'talaba') return reply.code(403).send('Ruxsat yo‘q');
    const b = (req.body || {}) as Record<string, string>;
    if (b.title && b.body) {
      await query('INSERT INTO announcements (author_user_id, title, body) VALUES ($1, $2, $3)', [user.id, b.title.slice(0, 200), b.body.slice(0, 3000)]);
    }
    return reply.redirect(`${bp}/communications?ok=${encodeURIComponent('E’lon joylandi')}`);
  });

  app.post<{ Params: { id: string } }>('/requests-review/:id', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    if (user.primaryRole === 'talaba') return reply.code(403).send('Ruxsat yo‘q');
    const b = (req.body || {}) as { status?: string };
    const status = b.status === 'approved' ? 'approved' : 'rejected';
    await query('UPDATE student_requests SET status = $1, reviewed_by = $2, updated_at = NOW() WHERE id = $3', [status, user.id, Number(req.params.id)]);
    return reply.redirect(`${bp}/communications?ok=${encodeURIComponent('Ariza holati yangilandi')}`);
  });

  app.post('/requests-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    const b = (req.body || {}) as Record<string, string>;
    if (b.subject && b.body) {
      await query('INSERT INTO student_requests (user_id, subject_text, body) VALUES ($1, $2, $3)', [user.id, b.subject.slice(0, 200), b.body.slice(0, 3000)]);
    }
    return reply.redirect(`${bp}/communications`);
  });

  app.get('/search', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const q = String((req.query as { q?: string })?.q || '').trim();
    const subjects = q.length >= 2
      ? (await query<{ code: string; name: string }>(`SELECT code, name FROM subjects WHERE name ILIKE '%' || $1 || '%' LIMIT 20`, [q])).rows
      : [];
    const library = q.length >= 2
      ? (await query<{ title: string; author: string }>(`SELECT title, author FROM library_resources WHERE title ILIKE '%' || $1 || '%' LIMIT 20`, [q])).rows
      : [];
    const bodyHtml = `<div class="card">
      <h2>Global qidiruv</h2>
      <form method="get" action="${bp}/search" style="display:flex;gap:8px;margin-bottom:12px">
        <input type="text" name="q" value="${esc(q)}" placeholder="Fan, kitob yoki mavzu...">
        <button type="submit" class="btn btn-primary">Qidirish</button>
      </form>
      ${q ? `<p><b>Fanlar (${subjects.length}):</b> ${subjects.map((s) => esc(s.name)).join(', ') || 'topilmadi'}</p>
             <p><b>Kutubxona (${library.length}):</b> ${library.map((l) => esc(l.title)).join(', ') || 'topilmadi'}</p>` : ''}
    </div>`;
    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'search', title: 'Umumiy qidiruv', bodyHtml });
  });

  app.get('/admin', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!user.permissions.has('admin.dashboard')) return reply.code(403).send('Ruxsat yo‘q');

    const [a, sys, quota] = await Promise.all([
      getAdminAnalytics(false),
      Promise.resolve(resourceEngine.getSnapshot()),
      getStorageQuotaStatus()
    ]);

    const bodyHtml = `
      <div class="alert alert-ok">${esc(a.students.note)}</div>
      <div class="grid grid-4">
        <div class="kpi"><div class="kpi-val">${a.students.totalRegistered}</div><div class="kpi-lbl">Ro‘yxatdagi talabalar (HEMIS: ${a.students.hemisSignedIn} · Excel: ${a.students.excelImported})</div></div>
        <div class="kpi teal"><div class="kpi-val">${a.activity.onlineNow} / ${a.activity.loggedInToday}</div><div class="kpi-lbl">Hozir online / Bugun kirganlar</div></div>
        <div class="kpi"><div class="kpi-val">${a.activity.activeLiveRooms} (${a.activity.liveParticipantsNow} kishi)</div><div class="kpi-lbl">Faol jonli dars xonalari</div></div>
        <div class="kpi warn"><div class="kpi-val">${a.academics.attendanceRatePercent}% · ${a.academics.avgGradePercent}%</div><div class="kpi-lbl">Davomat · O‘rtacha o‘zlashtirish</div></div>
      </div>
      <div class="grid grid-2">
        ${renderSvgBarChart('Fakultetlar bo‘yicha talabalar', a.byFaculty.map((f) => ({ label: f.name, value: f.students })))}
        ${renderSvgBarChart('Guruhlar kesimi (Top 10)', a.byGroup.slice(0, 10).map((g) => ({ label: g.name, value: g.students })))}
      </div>
      <div class="card">
        <h3>Server va tizim holati</h3>
        <p>CPU: <b>${sys.cpuPercent}%</b> (${sys.cpuCores} vCPU) · RAM: <b>${sys.ramUsedMb}/${sys.ramTotalMb} MB (${sys.ramPercent}%)</b> · Disk: <b>${sys.diskFreeGb} GB bo‘sh</b> · Storage kvota: <b>${quota.usedPercent}%</b> · DB: <b>${sys.dbOk ? `OK (${sys.dbLatencyMs} ms)` : 'XATO'}</b></p>
        <p>SFU workers: <b>${sys.sfu.workers}</b> · Routers: <b>${sys.sfu.routers}</b> · Transports: <b>${sys.sfu.transports}</b> · Rejim: <b>${esc(sys.pressure)}</b></p>
      </div>`;
    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'admin', title: 'Admin statistika', bodyHtml });
  });

  app.get('/monitoring', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!user.permissions.has('monitoring.view')) return reply.code(403).send('Ruxsat yo‘q');
    const sys = resourceEngine.getSnapshot();
    const quota = await getStorageQuotaStatus();
    const bodyHtml = `<div class="card">
      <h2>Real-vaqt Server &amp; SFU Monitoring</h2>
      <div class="grid grid-4">
        <div class="kpi"><div class="kpi-val">${sys.cpuPercent}%</div><div class="kpi-lbl">CPU (${sys.cpuCores} yadro · Load: ${sys.loadAvg.join(', ')})</div></div>
        <div class="kpi teal"><div class="kpi-val">${sys.ramPercent}%</div><div class="kpi-lbl">RAM ${sys.ramUsedMb}/${sys.ramTotalMb} MB · Swap ${sys.swapUsedMb} MB</div></div>
        <div class="kpi"><div class="kpi-val">${sys.eventLoopLagMs} ms</div><div class="kpi-lbl">Event Loop Lag · WS: ${sys.activeWsConnections}</div></div>
        <div class="kpi warn"><div class="kpi-val">${esc(sys.pressure)}</div><div class="kpi-lbl">Tavsiya profil: ${esc(sys.recommendedVideoProfile)}</div></div>
      </div>
      <p><b>SFU:</b> Workers=${sys.sfu.workers}, Routers=${sys.sfu.routers}, Transports=${sys.sfu.transports}, Producers=${sys.sfu.producers}, Consumers=${sys.sfu.consumers}</p>
      <p><b>Disk:</b> Jami ${sys.diskTotalGb} GB, Bo‘sh ${sys.diskFreeGb} GB (${sys.diskPercent}% band) · Kvota sarfi: ${quota.usedPercent}%</p>
      <p><b>PostgreSQL:</b> ${sys.dbOk ? `Faol (${sys.dbLatencyMs} ms)` : 'Ulanmagan'}</p>
    </div>`;
    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'monitoring', title: 'Server monitoring', bodyHtml });
  });

  app.get('/manage', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!user.permissions.has('structure.manage') && !user.permissions.has('users.manage') && !user.permissions.has('schedule.manage')) {
      return reply.code(403).send('Ruxsat yo‘q');
    }
    const qObj = (req.query || {}) as { ok?: string; err?: string };
    const [faculties, groups, subjects, teachers, usersList] = await Promise.all([
      query<{ id: number; name: string }>('SELECT id, name FROM faculties WHERE is_active = TRUE ORDER BY name'),
      query<{ id: number; name: string; education_form: string }>('SELECT id, name, education_form FROM groups WHERE is_active = TRUE ORDER BY name'),
      query<{ id: number; name: string; code: string }>('SELECT id, name, code FROM subjects WHERE is_active = TRUE ORDER BY name'),
      query<{ id: number; full_name: string }>('SELECT t.id, u.full_name FROM teachers t JOIN users u ON u.id = t.user_id ORDER BY u.full_name'),
      query<{ id: number; login: string; full_name: string; primary_role: string; auth_source: string }>('SELECT id, login, full_name, primary_role, auth_source FROM users ORDER BY id DESC LIMIT 50')
    ]);

    const bodyHtml = `<div class="grid grid-2">
      <div class="card">
        <h3>HEMIS ommaviy tuzilmani sinxronlash</h3>
        <p>student.kstu.uz public API orqali fakultetlar va yo‘nalishlarni PostgreSQL bazasiga tortish (parol/token shart emas).</p>
        <form method="post" action="${bp}/manage/sync-hemis-form">
          <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
          <button type="submit" class="btn btn-teal">HEMIS fakultetlarini sinxronlash</button>
        </form>
      </div>
      <div class="card">
        <h3>Excel orqali talabalar importi (.xlsx)</h3>
        <p>Ustunlar: 1-Talaba ID, 2-F.I.Sh., 3-Fakultet, 4-Guruh, 5-Kurs, 6-Ta’lim shakli.</p>
        <form method="post" action="${bp}/api/students/import-excel" enctype="multipart/form-data">
          <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
          <input type="file" name="file" accept=".xlsx" required style="margin-bottom:8px">
          <button type="submit" class="btn btn-primary">Import qilish</button>
        </form>
      </div>
    </div>

    <div class="grid grid-3">
      <div class="card">
        <h3>Fakultet qo‘shish</h3>
        <form method="post" action="${bp}/manage/faculty-form">
          <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
          <div class="field"><label>Nomi</label><input type="text" name="name" required></div>
          <button type="submit" class="btn btn-primary btn-sm">Qo‘shish</button>
        </form>
      </div>
      <div class="card">
        <h3>Guruh qo‘shish</h3>
        <form method="post" action="${bp}/manage/group-form">
          <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
          <div class="field"><label>Guruh nomi</label><input type="text" name="name" required placeholder="SI-101-26"></div>
          <div class="field"><label>Fakultet</label><select name="facultyId"><option value="">—</option>${faculties.rows.map((f) => `<option value="${f.id}">${esc(f.name)}</option>`).join('')}</select></div>
          <div class="field"><label>Ta’lim shakli</label><select name="educationForm"><option value="kunduzgi">Kunduzgi</option><option value="masofaviy">Masofaviy</option><option value="sirtqi">Sirtqi</option><option value="kechki">Kechki</option></select></div>
          <button type="submit" class="btn btn-primary btn-sm">Qo‘shish</button>
        </form>
      </div>
      <div class="card">
        <h3>Fan qo‘shish</h3>
        <form method="post" action="${bp}/manage/subject-form">
          <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
          <div class="field"><label>Fan nomi</label><input type="text" name="name" required></div>
          <div class="field"><label>Kod</label><input type="text" name="code" placeholder="CS-101"></div>
          <button type="submit" class="btn btn-primary btn-sm">Qo‘shish</button>
        </form>
      </div>
    </div>

    <div class="grid grid-2">
      <div class="card">
        <h3>Foydalanuvchi / Xodim / O‘qituvchi yaratish</h3>
        <form method="post" action="${bp}/manage/user-form" class="grid grid-2">
          <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
          <div><label>Login</label><input type="text" name="login" required></div>
          <div><label>Parol (kamida 8 belgi)</label><input type="password" name="password" required minlength="8"></div>
          <div><label>F.I.Sh.</label><input type="text" name="fullName" required></div>
          <div><label>Rol</label><select name="role">
            <option value="oqituvchi">O‘qituvchi</option>
            <option value="talaba">Talaba</option>
            <option value="dekan">Dekan</option>
            <option value="kafedra_mudiri">Kafedra mudiri</option>
            <option value="tyutor">Tyutor</option>
            <option value="texnik_xodim">Texnik xodim</option>
            <option value="prorektor">Prorektor</option>
            <option value="rektor">Rektor</option>
            <option value="admin">Admin</option>
          </select></div>
          <div><label>Guruh (talaba bo‘lsa)</label><select name="groupId"><option value="">—</option>${groups.rows.map((g) => `<option value="${g.id}">${esc(g.name)}</option>`).join('')}</select></div>
          <div style="display:flex;align-items:flex-end"><button type="submit" class="btn btn-teal btn-block">Yaratish</button></div>
        </form>
      </div>

      <div class="card">
        <h3>Dars jadvaliga dars qo‘shish (to‘qnashuv nazorati bilan)</h3>
        <form method="post" action="${bp}/manage/schedule-form" class="grid grid-2">
          <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
          <div><label>Fan</label><select name="subjectId" required>${subjects.rows.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></div>
          <div><label>Guruh</label><select name="groupId" required>${groups.rows.map((g) => `<option value="${g.id}">${esc(g.name)}</option>`).join('')}</select></div>
          <div><label>O‘qituvchi</label><select name="teacherId" required>${teachers.rows.map((t) => `<option value="${t.id}">${esc(t.full_name)}</option>`).join('')}</select></div>
          <div><label>Hafta kuni</label><select name="weekday"><option value="1">Dushanba</option><option value="2">Seshanba</option><option value="3">Chorshanba</option><option value="4">Payshanba</option><option value="5">Juma</option><option value="6">Shanba</option></select></div>
          <div><label>Boshlanish</label><input type="time" name="startTime" value="08:30" required></div>
          <div><label>Tugash</label><input type="time" name="endTime" value="09:50" required></div>
          <div style="grid-column:1/-1"><button type="submit" class="btn btn-primary">Jadvalga qo‘shish</button></div>
        </form>
      </div>
    </div>

    <div class="card">
      <h3>Oxirgi foydalanuvchilar (${usersList.rows.length})</h3>
      <div class="table-wrap"><table>
        <thead><tr><th>Login</th><th>F.I.Sh.</th><th>Rol</th><th>Manba</th></tr></thead>
        <tbody>${usersList.rows.map((u) => `<tr><td><code>${esc(u.login)}</code></td><td>${esc(u.full_name)}</td><td><span class="badge">${esc(u.primary_role)}</span></td><td>${esc(u.auth_source)}</td></tr>`).join('')}</tbody>
      </table></div>
    </div>`;
    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'manage', title: 'Tuzilma va import', bodyHtml, flash: { ok: qObj.ok, err: qObj.err } });
  });

  app.post('/manage/sync-hemis-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    const res = await app.inject({
      method: 'POST',
      url: '/api/academic/sync-hemis-public',
      headers: { cookie: req.headers.cookie || '', 'x-csrf-token': user.csrfToken }
    });
    const j = res.json();
    if (res.statusCode >= 400) {
      return reply.redirect(`${bp}/manage?err=${encodeURIComponent(j?.message || 'HEMIS sinxronlash xatosi')}`);
    }
    return reply.redirect(`${bp}/manage?ok=${encodeURIComponent(`Sinxronlandi: ${j.facultiesSynced} fakultet, ${j.programsSynced} yo‘nalish`)}`);
  });

  app.post('/manage/faculty-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    const b = (req.body || {}) as { name?: string };
    const r = await app.inject({ method: 'POST', url: '/api/academic/faculties', headers: { cookie: req.headers.cookie || '', 'x-csrf-token': user.csrfToken }, payload: { name: b.name } });
    const j = r.json();
    return reply.redirect(`${bp}/manage?${r.statusCode < 400 ? 'ok=' + encodeURIComponent('Fakultet qo‘shildi') : 'err=' + encodeURIComponent(j?.message || 'Xato')}`);
  });

  app.post('/manage/group-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    const b = (req.body || {}) as { name?: string; facultyId?: string; educationForm?: string };
    const r = await app.inject({
      method: 'POST',
      url: '/api/academic/groups',
      headers: { cookie: req.headers.cookie || '', 'x-csrf-token': user.csrfToken },
      payload: { name: b.name, facultyId: b.facultyId ? Number(b.facultyId) : undefined, educationForm: b.educationForm || 'kunduzgi' }
    });
    const j = r.json();
    return reply.redirect(`${bp}/manage?${r.statusCode < 400 ? 'ok=' + encodeURIComponent('Guruh qo‘shildi') : 'err=' + encodeURIComponent(j?.message || 'Xato')}`);
  });

  app.post('/manage/subject-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    const b = (req.body || {}) as { name?: string; code?: string };
    const r = await app.inject({ method: 'POST', url: '/api/academic/subjects', headers: { cookie: req.headers.cookie || '', 'x-csrf-token': user.csrfToken }, payload: { name: b.name, code: b.code || undefined } });
    const j = r.json();
    return reply.redirect(`${bp}/manage?${r.statusCode < 400 ? 'ok=' + encodeURIComponent('Fan qo‘shildi') : 'err=' + encodeURIComponent(j?.message || 'Xato')}`);
  });

  app.post('/manage/user-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    const b = (req.body || {}) as { login?: string; password?: string; fullName?: string; role?: string; groupId?: string };
    const r = await app.inject({
      method: 'POST',
      url: '/api/users',
      headers: { cookie: req.headers.cookie || '', 'x-csrf-token': user.csrfToken },
      payload: { login: b.login, password: b.password, fullName: b.fullName, role: b.role, groupId: b.groupId ? Number(b.groupId) : undefined }
    });
    const j = r.json();
    return reply.redirect(`${bp}/manage?${r.statusCode < 400 ? 'ok=' + encodeURIComponent('Foydalanuvchi yaratildi') : 'err=' + encodeURIComponent(j?.message || 'Xato')}`);
  });

  app.post('/manage/schedule-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    const b = (req.body || {}) as Record<string, string>;
    const r = await app.inject({
      method: 'POST',
      url: '/api/schedules',
      headers: { cookie: req.headers.cookie || '', 'x-csrf-token': user.csrfToken },
      payload: {
        subjectId: Number(b.subjectId),
        groupId: Number(b.groupId),
        teacherId: Number(b.teacherId),
        weekday: Number(b.weekday),
        startTime: b.startTime,
        endTime: b.endTime
      }
    });
    const j = r.json();
    return reply.redirect(`${bp}/manage?${r.statusCode < 400 ? 'ok=' + encodeURIComponent('Dars jadvalga qo‘shildi') : 'err=' + encodeURIComponent(j?.message || 'Xato')}`);
  });

  app.get('/profile', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const qObj = (req.query || {}) as { ok?: string; err?: string; mfaSecret?: string };
    const bodyHtml = `<div class="grid grid-2">
      <div class="card">
        <h2>Shaxsiy profil va xavfsizlik</h2>
        <p><b>F.I.Sh.:</b> ${esc(user.fullName)}</p>
        <p><b>Login:</b> <code>${esc(user.login)}</code></p>
        <p><b>Rol:</b> <span class="badge badge-teal">${esc(user.primaryRole)}</span></p>
        <p><b>Manba:</b> ${esc(user.authSource)} · <b>2FA (MFA):</b> ${user.mfaEnabled ? '<span class="badge badge-ok">Yoqilgan</span>' : '<span class="badge badge-warn">Yoqilmagan</span>'}</p>
        <p><b>Interfeys rejimi:</b> ${esc(user.deviceProfile)} (<a href="${bp}/profile?mode=lite">Lite</a> / <a href="${bp}/profile?mode=standard">Standard</a>)</p>
      </div>
      <div class="card">
        <h3>2-bosqichli himoya (TOTP 2FA)</h3>
        ${qObj.mfaSecret ? `<div class="alert alert-ok">Authenticator ilovangizga kalitni kiriting: <code>${esc(qObj.mfaSecret)}</code></div>
          <form method="post" action="${bp}/profile/mfa-enable-form">
            <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
            <div class="field"><label>6 xonali kodni tasdiqlang</label><input type="text" name="code" required pattern="\\d{6}"></div>
            <button type="submit" class="btn btn-teal">2FA ni faollashtirish</button>
          </form>`
        : `<form method="post" action="${bp}/profile/mfa-setup-form">
            <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
            <button type="submit" class="btn btn-primary">${user.mfaEnabled ? '2FA kalitini yangilash' : '2FA kaliti yaratish'}</button>
          </form>`}
        ${user.authSource === 'local' ? `<hr style="margin:14px 0;border:0;border-top:1px solid var(--border)">
          <h3>Parolni o‘zgartirish</h3>
          <form method="post" action="${bp}/profile/password-form">
            <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
            <div class="field"><label>Yangi parol (kamida 8 belgi)</label><input type="password" name="newPassword" required minlength="8"></div>
            <button type="submit" class="btn btn-sm">Parolni yangilash</button>
          </form>` : ''}
      </div>
    </div>`;
    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'profile', title: 'Profil va xavfsizlik', bodyHtml, flash: { ok: qObj.ok, err: qObj.err } });
  });

  app.post('/profile/mfa-setup-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    const secret = generateTotpSecret();
    await query('UPDATE users SET mfa_secret_enc = $1, updated_at = NOW() WHERE id = $2', [encryptMfaSecret(secret), user.id]);
    return reply.redirect(`${bp}/profile?mfaSecret=${encodeURIComponent(secret)}`);
  });

  app.post('/profile/mfa-enable-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    const b = (req.body || {}) as { code?: string };
    const r = await query<{ mfa_secret_enc: string | null }>('SELECT mfa_secret_enc FROM users WHERE id = $1', [user.id]);
    const secret = decryptMfaSecret(r.rows[0]?.mfa_secret_enc || '');
    if (!verifyTotpCode(secret, String(b.code || ''))) {
      return reply.redirect(`${bp}/profile?err=${encodeURIComponent('2FA kod noto‘g‘ri')}`);
    }
    await query('UPDATE users SET mfa_enabled = TRUE, updated_at = NOW() WHERE id = $1', [user.id]);
    return reply.redirect(`${bp}/profile?ok=${encodeURIComponent('2FA muvaffaqiyatli yoqildi')}`);
  });

  app.post('/profile/password-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    const b = (req.body || {}) as { newPassword?: string };
    const pw = String(b.newPassword || '');
    if (pw.length < 8) return reply.redirect(`${bp}/profile?err=${encodeURIComponent('Parol kamida 8 belgi bo‘lsin')}`);
    const hash = await hashPassword(pw);
    await query('UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2', [hash, user.id]);
    await writeAuditLog({ actorUserId: user.id, action: 'PASSWORD_CHANGED', entityType: 'users', entityId: user.id });
    return reply.redirect(`${bp}/profile?ok=${encodeURIComponent('Parol yangilandi')}`);
  });
}
