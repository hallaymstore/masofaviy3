import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { getAdminAnalytics } from '../academic/admin-analytics.js';
import { computeStudentGpaSummary } from '../academic/gpa.js';
import { syncAutoLessonsAndLifecycle } from '../academic/lesson-scheduler.js';
import {
  createUserSession,
  detectDeviceProfile,
  PROFILE_COOKIE,
  requireAuth,
  revokeCurrentSession,
  verifyCsrf,
  VIEW_ROLE_COOKIE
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
import { ALL_ROLES } from '../security/rbac.js';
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
    reply.clearCookie(VIEW_ROLE_COOKIE, { path: '/' });
    await revokeCurrentSession(req, reply);
    return reply.redirect(`${bp}/login`);
  });

  app.post('/auth/switch-view-role', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    if (user.actualRole !== 'superadmin' && user.actualRole !== 'admin') {
      return reply.code(403).send('Rol ko‘rinishini almashtirish ruxsati yo‘q');
    }
    const b = (req.body || {}) as { viewRole?: string };
    const target = String(b.viewRole || '').trim();
    const valid = ALL_ROLES.some((r) => r.code === target);
    if (!valid || target === user.actualRole) {
      reply.clearCookie(VIEW_ROLE_COOKIE, { path: '/' });
    } else {
      const secure = config.isProd && config.publicBaseUrl.startsWith('https://');
      reply.setCookie(VIEW_ROLE_COOKIE, target, { path: '/', httpOnly: true, secure, sameSite: 'lax', maxAge: 14400 });
    }
    await writeAuditLog({ actorUserId: user.id, action: 'ROLE_VIEW_SWITCH', details: { toRole: target } });
    return reply.redirect(`${bp}/`);
  });

  // ---- Role-Specific Dashboards ----
  app.get('/', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;

    const role = user.primaryRole;

    // 1. SUPERADMIN / ADMIN DASHBOARD
    if (role === 'superadmin' || role === 'admin') {
      const [a, sys, quota, hemis, empCnt, errRows] = await Promise.all([
        getAdminAnalytics(false),
        Promise.resolve(resourceEngine.getSnapshot()),
        getStorageQuotaStatus(),
        getHemisPublicStats(false).catch(() => null),
        query<{ teachers: string; staff: string; tasks_open: string }>(
          `SELECT
             (SELECT COUNT(*) FROM users WHERE primary_role = 'oqituvchi' AND is_active = TRUE)::text AS teachers,
             (SELECT COUNT(*) FROM users WHERE primary_role NOT IN ('talaba','oqituvchi') AND is_active = TRUE)::text AS staff,
             (SELECT COUNT(*) FROM staff_tasks WHERE status IN ('todo','in_progress'))::text AS tasks_open`
        ),
        query<{ action: string; entity_type: string; created_at: Date }>(
          `SELECT action, entity_type, created_at FROM audit_logs ORDER BY created_at DESC LIMIT 6`
        )
      ]);
      const ec = empCnt.rows[0];
      const bodyHtml = `
        <div class="grid grid-4">
          <div class="kpi"><div class="kpi-val">${a.students.totalRegistered}</div><div class="kpi-lbl">Platformadagi talabalar (HEMIS public jami: ${hemis?.totals?.students ?? '—'})</div></div>
          <div class="kpi teal"><div class="kpi-val">${ec.teachers} / ${ec.staff}</div><div class="kpi-lbl">O‘qituvchilar / Boshqa xodimlar</div></div>
          <div class="kpi"><div class="kpi-val">${a.activity.onlineNow} / ${a.activity.activeLiveRooms}</div><div class="kpi-lbl">Hozir online / Faol jonli xonalar</div></div>
          <div class="kpi warn"><div class="kpi-val">${sys.cpuPercent}% · ${sys.ramPercent}%</div><div class="kpi-lbl">CPU · RAM (${sys.diskFreeGb} GB bo‘sh · Kvota ${quota.usedPercent}%)</div></div>
        </div>

        <div class="card">
          <h3>Barcha universitet panellariga tezkor kirish</h3>
          <p style="margin:0 0 10px;color:var(--muted)">Superadmin/Admin sifatida istalgan rol panelini tekshirishingiz yoki boshqaruv bo‘limlariga o‘tishingiz mumkin:</p>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px">
            <a class="btn btn-sm btn-primary" href="${bp}/admin">Admin statistika</a>
            <a class="btn btn-sm btn-teal" href="${bp}/rector">Rektorat dars nazorati</a>
            <a class="btn btn-sm" href="${bp}/directory">Xodimlar va o‘qituvchilar</a>
            <a class="btn btn-sm" href="${bp}/manage">Tuzilma, Excel import &amp; Jadval</a>
            <a class="btn btn-sm" href="${bp}/tasks">Topshiriqlar (${esc(ec.tasks_open)} ochiq)</a>
            <a class="btn btn-sm" href="${bp}/monitoring">Texnik nazorat va xatolar</a>
          </div>
          <form method="post" action="${bp}/auth/switch-view-role" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
            <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
            ${ALL_ROLES.filter((r) => r.code !== user.actualRole).map((r) => `<button type="submit" name="viewRole" value="${esc(r.code)}" class="btn btn-sm">${esc(r.label)} paneli</button>`).join('')}
          </form>
        </div>

        <div class="grid grid-2">
          ${renderSvgBarChart('Fakultetlar bo‘yicha talabalar', a.byFaculty.map((f) => ({ label: f.name, value: f.students })))}
          <div class="card">
            <h3>So‘nggi tizim harakatlari (Audit)</h3>
            ${errRows.rows.map((e) => `<div style="padding:6px 0;border-bottom:1px solid var(--border);font-size:13px"><b>${esc(e.action)}</b> · ${esc(e.entity_type || 'system')} <small style="color:var(--muted)">(${esc(e.created_at.toISOString().slice(11, 19))})</small></div>`).join('') || '<p>Hali qaydlar yo‘q.</p>'}
          </div>
        </div>
      `;
      reply.type('text/html; charset=utf-8');
      return renderAppShell({ user, activeKey: 'home', title: 'Superadmin / Admin Boshqaruvi', bodyHtml });
    }

    // 2. REKTOR / PROREKTOR / DEKAN / DEKAN O'RINBOSARI / KAFEDRA MUDIRI DASHBOARD
    if (['rektor', 'prorektor', 'dekan', 'dekan_orinbosari', 'kafedra_mudiri'].includes(role)) {
      const facScope = (role === 'dekan' || role === 'dekan_orinbosari') ? user.facultyId ?? null : null;
      const [stats, reqs, tasks, rooms] = await Promise.all([
        query<{ students: string; groups: string; teachers: string; schedules: string; live_now: string; lessons_done: string; conflicts: string }>(
          `SELECT
             (SELECT COUNT(*) FROM students WHERE ($1::bigint IS NULL OR faculty_id = $1))::text AS students,
             (SELECT COUNT(*) FROM groups WHERE is_active = TRUE AND ($1::bigint IS NULL OR faculty_id = $1))::text AS groups,
             (SELECT COUNT(*) FROM teachers WHERE ($1::bigint IS NULL OR faculty_id = $1))::text AS teachers,
             (SELECT COUNT(*) FROM schedules sc JOIN groups g ON g.id = sc.group_id WHERE sc.is_active = TRUE AND ($1::bigint IS NULL OR g.faculty_id = $1))::text AS schedules,
             (SELECT COUNT(*) FROM live_rooms WHERE status = 'active')::text AS live_now,
             (SELECT COUNT(*) FROM live_rooms WHERE status = 'ended' AND created_at >= CURRENT_DATE - INTERVAL '7 days')::text AS lessons_done,
             (SELECT COUNT(*) FROM schedules s1 JOIN schedules s2 ON s1.id < s2.id AND s1.weekday = s2.weekday AND (s1.group_id = s2.group_id OR s1.teacher_id = s2.teacher_id) AND s1.start_time < s2.end_time AND s1.end_time > s2.start_time WHERE s1.is_active AND s2.is_active)::text AS conflicts`,
          [facScope]
        ),
        query<{ id: number; subject_text: string; status: string; author_name: string }>(
          `SELECT r.id, r.subject_text, r.status, u.full_name AS author_name FROM student_requests r JOIN users u ON u.id = r.user_id WHERE r.status = 'pending' ORDER BY r.created_at DESC LIMIT 6`
        ),
        query<{ id: number; title: string; priority: string; status: string; assignee_name: string }>(
          `SELECT t.id, t.title, t.priority, t.status, COALESCE(u.full_name, t.target_role) AS assignee_name FROM staff_tasks t LEFT JOIN users u ON u.id = t.assigned_to WHERE t.status IN ('todo','in_progress') ORDER BY t.created_at DESC LIMIT 6`
        ),
        query<{ id: string; title: string; host_name: string }>(
          `SELECT lr.id, lr.title, u.full_name AS host_name FROM live_rooms lr JOIN users u ON u.id = lr.host_user_id WHERE lr.status = 'active' ORDER BY lr.started_at DESC LIMIT 5`
        )
      ]);
      const st = stats.rows[0];
      const titleMap: Record<string, string> = {
        rektor: 'Rektorat Boshqaruv Paneli',
        prorektor: 'Prorektorat Nazorat Paneli',
        dekan: 'Dekanat Boshqaruv Paneli',
        dekan_orinbosari: 'Dekan O‘rinbosari Paneli',
        kafedra_mudiri: 'Kafedra Mudiri Paneli'
      };
      const bodyHtml = `
        <div class="grid grid-4">
          <div class="kpi"><div class="kpi-val">${st.students} / ${st.groups}</div><div class="kpi-lbl">Talabalar / Guruhlar</div></div>
          <div class="kpi teal"><div class="kpi-val">${st.teachers} / ${st.schedules}</div><div class="kpi-lbl">O‘qituvchilar / Rejadagi darslar</div></div>
          <div class="kpi"><div class="kpi-val">${st.live_now} / ${st.lessons_done}</div><div class="kpi-lbl">Hozir jonli / 7 kunda o‘tilgan</div></div>
          <div class="kpi warn"><div class="kpi-val">${st.conflicts}</div><div class="kpi-lbl">Jadval to‘qnashuvlari</div></div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px">
          <a class="btn btn-sm btn-primary" href="${bp}/rector">Darslar va o‘qituvchilar nazorati</a>
          <a class="btn btn-sm btn-teal" href="${bp}/tasks">Topshiriq berish / nazorat</a>
          <a class="btn btn-sm" href="${bp}/directory">Xodimlar va o‘qituvchilar</a>
          <a class="btn btn-sm" href="${bp}/attendance">Davomat hisoboti</a>
          <a class="btn btn-sm" href="${bp}/grades">Baholar</a>
        </div>
        <div class="grid grid-2">
          <div class="card">
            <h3>Ochiq xizmat topshiriqlari</h3>
            ${tasks.rows.map((t) => `<div style="padding:6px 0;border-bottom:1px solid var(--border)"><b>${esc(t.title)}</b> <span class="badge">${esc(t.priority)}</span> · <small>${esc(t.assignee_name)}</small></div>`).join('') || '<p style="color:var(--muted)">Ochiq topshiriqlar yo‘q.</p>'}
          </div>
          <div class="card">
            <h3>Kutilayotgan talaba arizalari va jonli darslar</h3>
            ${reqs.rows.map((r) => `<div style="padding:6px 0;border-bottom:1px solid var(--border)"><b>${esc(r.subject_text)}</b> · <small>${esc(r.author_name)}</small></div>`).join('') || '<p style="color:var(--muted)">Yangi arizalar yo‘q.</p>'}
            ${rooms.rows.length ? `<hr style="margin:10px 0;border:0;border-top:1px solid var(--border)"><b>Hozir o‘tilayotgan jonli darslar:</b>` + rooms.rows.map((rm) => `<div><a href="${bp}/room/${esc(rm.id)}">${esc(rm.title)}</a> (${esc(rm.host_name)})</div>`).join('') : ''}
          </div>
        </div>
      `;
      reply.type('text/html; charset=utf-8');
      return renderAppShell({ user, activeKey: 'home', title: titleMap[role] || 'Rahbariyat Paneli', bodyHtml });
    }

    // 3. KUTUBXONACHI DASHBOARD
    if (role === 'kutubxonachi') {
      const [counts, recent] = await Promise.all([
        query<{ total: string; books: string; notes: string; slides: string }>(
          `SELECT COUNT(*)::text AS total,
                  COUNT(*) FILTER (WHERE resource_type='book')::text AS books,
                  COUNT(*) FILTER (WHERE resource_type='lecture_notes')::text AS notes,
                  COUNT(*) FILTER (WHERE resource_type='slides')::text AS slides
           FROM library_resources`
        ),
        query<{ title: string; author: string; resource_type: string; created_at: Date }>(
          'SELECT title, author, resource_type, created_at FROM library_resources ORDER BY created_at DESC LIMIT 8'
        )
      ]);
      const c = counts.rows[0];
      const bodyHtml = `
        <div class="grid grid-4">
          <div class="kpi"><div class="kpi-val">${c.total}</div><div class="kpi-lbl">Jami elektron resurslar</div></div>
          <div class="kpi teal"><div class="kpi-val">${c.books}</div><div class="kpi-lbl">Kitoblar</div></div>
          <div class="kpi"><div class="kpi-val">${c.notes}</div><div class="kpi-lbl">Ma’ruza matnlari</div></div>
          <div class="kpi warn"><div class="kpi-val">${c.slides}</div><div class="kpi-lbl">Slaydlar</div></div>
        </div>
        <div class="card">
          <h3>Kutubxonachi boshqaruvi</h3>
          <a class="btn btn-primary" href="${bp}/library">Yangi kitob / resurs yuklash</a>
          <a class="btn" href="${bp}/tasks">Xizmat topshiriqlarim</a>
        </div>
        <div class="card">
          <h3>So‘nggi yuklangan materiallar</h3>
          ${recent.rows.map((r) => `<div style="padding:6px 0;border-bottom:1px solid var(--border)"><b>${esc(r.title)}</b> (${esc(r.author || '—')}) <span class="badge">${esc(r.resource_type)}</span></div>`).join('') || '<p>Resurslar yo‘q.</p>'}
        </div>
      `;
      reply.type('text/html; charset=utf-8');
      return renderAppShell({ user, activeKey: 'home', title: 'Kutubxonachi Paneli', bodyHtml });
    }

    // 4. TEXNIK XODIM DASHBOARD
    if (role === 'texnik_xodim') {
      const sys = resourceEngine.getSnapshot();
      const quota = await getStorageQuotaStatus();
      const errs = await query<{ action: string; ip_address: string; details: unknown; created_at: Date }>(
        `SELECT action, ip_address, details, created_at FROM audit_logs WHERE action LIKE '%FAILED%' OR action LIKE '%ERROR%' ORDER BY created_at DESC LIMIT 10`
      );
      const bodyHtml = `
        <div class="grid grid-4">
          <div class="kpi"><div class="kpi-val">${sys.cpuPercent}%</div><div class="kpi-lbl">CPU (${sys.cpuCores} vCPU)</div></div>
          <div class="kpi teal"><div class="kpi-val">${sys.ramPercent}%</div><div class="kpi-lbl">RAM ${sys.ramUsedMb}/${sys.ramTotalMb} MB</div></div>
          <div class="kpi"><div class="kpi-val">${sys.dbOk ? `${sys.dbLatencyMs} ms` : 'XATO'}</div><div class="kpi-lbl">PostgreSQL holati</div></div>
          <div class="kpi warn"><div class="kpi-val">${quota.usedPercent}% · ${sys.sfu.workers} SFU</div><div class="kpi-lbl">Storage kvota · SFU worker</div></div>
        </div>
        <div style="display:flex;gap:8px;margin-bottom:14px">
          <a class="btn btn-primary" href="${bp}/monitoring">To‘liq texnik monitoring va buglar</a>
          <a class="btn" href="${bp}/tasks">Texnik topshiriqlar</a>
        </div>
        <div class="card">
          <h3>So‘nggi xatolik va ogohlantirish loglari</h3>
          ${errs.rows.map((e) => `<div style="padding:6px 0;border-bottom:1px solid var(--border);font-size:13px"><span class="badge badge-err">${esc(e.action)}</span> IP: ${esc(e.ip_address)} · ${esc(e.created_at.toISOString().slice(0, 19))}</div>`).join('') || '<p style="color:var(--muted)">So‘nggi xatoliklar aniqlanmadi.</p>'}
        </div>
      `;
      reply.type('text/html; charset=utf-8');
      return renderAppShell({ user, activeKey: 'home', title: 'Texnik Nazorat Paneli', bodyHtml });
    }

    // 5. O'QITUVCHI / TYUTOR & TALABA CABINETS
    const [todayRooms, nextSchedules, announcements, hp, gpa] = await Promise.all([
      query<{ id: string; title: string; room_code: string; status: string; host_name: string }>(
        `SELECT lr.id, lr.title, lr.room_code, lr.status, u.full_name AS host_name
         FROM live_rooms lr JOIN users u ON u.id = lr.host_user_id
         WHERE lr.status = 'active' ORDER BY lr.started_at DESC LIMIT 6`
      ),
      query<{ id: number; weekday: number; start_time: string; end_time: string; subject_name: string; room: string; group_name: string }>(
        `SELECT s.id, s.weekday, to_char(s.start_time,'HH24:MI') AS start_time, to_char(s.end_time,'HH24:MI') AS end_time,
                sub.name AS subject_name, s.room, g.name AS group_name
         FROM schedules s JOIN subjects sub ON sub.id = s.subject_id JOIN groups g ON g.id = s.group_id
         WHERE s.is_active = TRUE
           AND ($1::bigint IS NULL OR s.group_id = $1)
           AND ($2::bigint IS NULL OR s.teacher_id = $2)
         ORDER BY s.weekday, s.start_time LIMIT 10`,
        [role === 'talaba' ? user.groupId ?? 0 : null, role === 'oqituvchi' ? user.teacherId ?? 0 : null]
      ),
      query<{ title: string; body: string; created_at: Date }>(
        'SELECT title, body, created_at FROM announcements ORDER BY is_pinned DESC, created_at DESC LIMIT 4'
      ),
      role === 'talaba'
        ? query<{ student_id_number: string; faculty_name: string; specialty_name: string; group_name: string; course_label: string; education_form: string; academic_status: string }>(
            'SELECT student_id_number, faculty_name, specialty_name, group_name, course_label, education_form, academic_status FROM hemis_profiles WHERE user_id = $1 LIMIT 1',
            [user.id]
          )
        : Promise.resolve({ rows: [] }),
      role === 'talaba' && user.studentId
        ? computeStudentGpaSummary(user.studentId).catch(() => null)
        : Promise.resolve(null)
    ]);

    const p = hp.rows[0];
    const bodyHtml = `
      <div class="grid grid-4">
        <div class="kpi"><div class="kpi-val">${todayRooms.rows.length}</div><div class="kpi-lbl">Hozirgi faol jonli darslar</div></div>
        <div class="kpi teal"><div class="kpi-val">${nextSchedules.rows.length}</div><div class="kpi-lbl">${role === 'oqituvchi' ? 'Siz o‘tadigan darslar' : 'Sizga biriktirilgan darslar'}</div></div>
        <div class="kpi"><div class="kpi-val">${esc(p?.group_name || role)}</div><div class="kpi-lbl">${p ? 'HEMIS guruh' : 'Rol'}</div></div>
        ${gpa ? `<div class="kpi warn"><div class="kpi-val">${gpa.gpa5.toFixed(2)} / 5.0</div><div class="kpi-lbl">Joriy GPA (${gpa.avgPercent}% · Bugungi baho: ${gpa.byControl.todayCount})</div></div>` : ''}
      </div>

      ${role === 'oqituvchi' ? `<div class="card" style="display:flex;gap:8px;flex-wrap:wrap">
        <a class="btn btn-primary" href="${bp}/live">Jonli dars boshlash</a>
        <a class="btn btn-teal" href="${bp}/courses">Topshiriq yaratish</a>
        <a class="btn" href="${bp}/exams">Test yaratish</a>
        <a class="btn" href="${bp}/grades">Elektron jurnalda baho qo‘yish</a>
        <a class="btn" href="${bp}/attendance">Davomat belgilash</a>
      </div>` : ''}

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
          <h3>${role === 'oqituvchi' ? 'Mening dars jadvalim' : 'Dars jadvalidan yaqin darslar'}</h3>
          ${nextSchedules.rows.length
            ? `<div class="table-wrap"><table><thead><tr><th>Kun</th><th>Vaqt</th><th>Fan</th><th>Guruh</th><th>Xona</th></tr></thead><tbody>
                ${nextSchedules.rows.map((s) => `<tr><td>${esc(WEEKDAYS[s.weekday] || s.weekday)}</td><td>${esc(s.start_time)}–${esc(s.end_time)}</td><td>${esc(s.subject_name)}</td><td>${esc(s.group_name)}</td><td>${esc(s.room || 'Onlayn')}</td></tr>`).join('')}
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
    return renderAppShell({
      user,
      activeKey: 'home',
      title: role === 'oqituvchi' ? 'O‘qituvchi Paneli' : role === 'tyutor' ? 'Tyutor Paneli' : 'Talaba Kabineti',
      bodyHtml
    });
  });

  // ---- Schedule ----
  app.get('/schedule', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    await syncAutoLessonsAndLifecycle().catch(() => {});
    const rows = await query<{
      weekday: number; start_time: string; end_time: string; subject_name: string;
      group_name: string; teacher_name: string; room: string; lesson_type: string; delivery_mode: string;
      active_room_id: string | null; exec_mode: string | null;
    }>(
      `SELECT s.weekday, to_char(s.start_time,'HH24:MI') AS start_time, to_char(s.end_time,'HH24:MI') AS end_time,
              sub.name AS subject_name, g.name AS group_name, u.full_name AS teacher_name,
              s.room, s.lesson_type, s.delivery_mode,
              COALESCE(lr_act.id, l_today.live_room_id) AS active_room_id,
              l_today.execution_mode AS exec_mode
       FROM schedules s
       JOIN subjects sub ON sub.id = s.subject_id
       JOIN groups g ON g.id = s.group_id
       JOIN teachers t ON t.id = s.teacher_id
       JOIN users u ON u.id = t.user_id
       LEFT JOIN live_rooms lr_act ON lr_act.schedule_id = s.id AND lr_act.status = 'active'
       LEFT JOIN lessons l_today ON l_today.schedule_id = s.id AND l_today.lesson_date = CURRENT_DATE
       WHERE s.is_active = TRUE
         AND ($1::bigint IS NULL OR s.group_id = $1)
         AND ($2::bigint IS NULL OR s.teacher_id = $2)
       ORDER BY s.weekday, s.start_time LIMIT 200`,
      [user.primaryRole === 'talaba' ? user.groupId ?? 0 : null, user.primaryRole === 'oqituvchi' ? user.teacherId ?? 0 : null]
    );

    const bodyHtml = `<div class="card">
      <h2>Haftalik dars jadvali (Avtomatik 80 daqiqalik jonli xonalar bilan)</h2>
      <div class="table-wrap"><table>
        <thead><tr><th>Kun</th><th>Vaqt</th><th>Fan</th><th>Guruh</th><th>O‘qituvchi</th><th>Turi / Rejim</th><th>Jonli dars (80 daq)</th></tr></thead>
        <tbody>
          ${rows.rows.length
            ? rows.rows.map((r) => `<tr>
                <td>${esc(WEEKDAYS[r.weekday] || r.weekday)}</td>
                <td>${esc(r.start_time)}–${esc(r.end_time)}</td>
                <td><b>${esc(r.subject_name)}</b></td>
                <td>${esc(r.group_name)}</td>
                <td>${esc(r.teacher_name)}</td>
                <td>${esc(r.lesson_type)} · ${esc(r.delivery_mode)}</td>
                <td>${r.active_room_id ? `<a class="btn btn-sm btn-teal" href="${bp}/room/${esc(r.active_room_id)}">Dars xonasi</a> ${r.exec_mode ? `<small>(${esc(r.exec_mode)})</small>` : ''}` : esc(r.room || '—')}</td>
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
    await syncAutoLessonsAndLifecycle().catch(() => {});

    const [rooms, subjects, groups] = await Promise.all([
      query<{
        id: string; title: string; room_code: string; mode: string; status: string;
        host_name: string; active_cnt: string; exec_mode: string | null; teacher_secs: number; start_hhmm: string | null;
      }>(
        `SELECT lr.id, lr.title, lr.room_code, lr.mode, lr.status, u.full_name AS host_name,
                (SELECT COUNT(*)::text FROM live_room_sessions lrs WHERE lrs.room_id = lr.id AND lrs.left_at IS NULL) AS active_cnt,
                l.execution_mode AS exec_mode,
                COALESCE(lr.teacher_active_seconds, 0) AS teacher_secs,
                to_char(sc.start_time, 'HH24:MI') AS start_hhmm
         FROM live_rooms lr
         JOIN users u ON u.id = lr.host_user_id
         LEFT JOIN lessons l ON l.live_room_id = lr.id
         LEFT JOIN schedules sc ON sc.id = lr.schedule_id
         WHERE lr.status IN ('active', 'waiting')
            OR (l.lesson_date = CURRENT_DATE AND lr.created_at >= CURRENT_DATE)
         ORDER BY (lr.status = 'active') DESC, sc.start_time ASC NULLS LAST, lr.created_at DESC
         LIMIT 60`
      ),
      user.permissions.has('live.host') ? query<{ id: number; name: string }>('SELECT id, name FROM subjects WHERE is_active = TRUE ORDER BY name') : Promise.resolve({ rows: [] }),
      user.permissions.has('live.host') ? query<{ id: number; name: string }>('SELECT id, name FROM groups WHERE is_active = TRUE ORDER BY name') : Promise.resolve({ rows: [] })
    ]);

    const modeBadge = (r: { status: string; exec_mode: string | null; teacher_secs: number }) => {
      if (r.exec_mode === 'online_held') return '<span class="badge badge-ok">Onlayn o‘tildi (≥5 daq)</span>';
      if (r.exec_mode === 'offline_held') return '<span class="badge">Offline o‘tilgan</span>';
      if (r.exec_mode === 'test_short') return '<span class="badge badge-warn">Qisqa test (&lt;5 daq)</span>';
      if (r.status === 'active') return `<span class="badge badge-ok">Jonli (${Math.floor(r.teacher_secs / 60)} daq)</span>`;
      return '<span class="badge badge-teal">Rejalashtirilgan (80 daq)</span>';
    };

    const createForm = user.permissions.has('live.host')
      ? `<div class="card">
          <h3>Qo‘shimcha jonli dars xonasini ochish</h3>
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
      <h2>Bugungi Rejalashtirilgan va Faol Jonli Darslar (80 daq)</h2>
      <p style="margin:0 0 10px;color:var(--muted);font-size:13px">Kunduzgi va masofaviy barcha darslar avtomatik 80 daqiqalik oyna sifatida ochiladi. O‘qituvchi 5+ daqiqa dars o‘tsa “Onlayn o‘tildi”, aks holda vaqt tugagach “Offline o‘tilgan” deb qayd etiladi.</p>
      <div class="table-wrap"><table>
        <thead><tr><th>Mavzu</th><th>Vaqt / Kod</th><th>O‘qituvchi</th><th>Holati</th><th>Qatnashchilar</th><th>Amal</th></tr></thead>
        <tbody>
          ${rooms.rows.length
            ? rooms.rows.map((r) => `<tr>
                <td><b>${esc(r.title)}</b></td>
                <td>${r.start_hhmm ? `<b>${esc(r.start_hhmm)}</b> · ` : ''}<code>${esc(r.room_code)}</code></td>
                <td>${esc(r.host_name)}</td>
                <td>${modeBadge(r)}</td>
                <td>${esc(r.active_cnt)}</td>
                <td><a class="btn btn-sm btn-teal" href="${bp}/room/${esc(r.id)}">Darsga kirish</a></td>
              </tr>`).join('')
            : '<tr><td colspan="6">Bugun rejalashtirilgan jonli xonalar yo‘q.</td></tr>'}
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
          <div id="stageBox" class="stage-box">
            <div id="stageVideos" class="stage-videos"></div>
            <div id="stageChatOverlay" class="stage-chat-overlay hidden">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
                <b style="font-size:12.5px">Jonli Chat</b>
                <small style="color:#94a3b8">Fullscreen bilan ishlaydi</small>
              </div>
              <div id="overlayChatLog" class="chat-log"></div>
              <form id="overlayChatForm" style="display:flex;gap:4px">
                <input id="overlayChatInput" type="text" placeholder="Xabar..." style="padding:6px;font-size:12.5px;background:#0f172a;color:#fff;border-color:#334155">
                <button type="submit" class="btn btn-sm btn-teal">→</button>
              </form>
            </div>
            <div class="stage-controls">
              <button type="button" id="btnMic" class="ico-btn" title="Mikrofon (DSP shovqin filtrli)">🎤 Mic</button>
              <button type="button" id="btnCam" class="ico-btn" title="Kamera">📷 Kamera</button>
              ${isHost ? '<button type="button" id="btnScreen" class="ico-btn" title="Ekran ulashish (PiP bilan)">🖥 Ekran</button>' : ''}
              ${isHost ? '<button type="button" id="btnMuteAll" class="ico-btn" title="Talabalar mikrofonini o‘chirish">🔇 Hammani o‘chir</button>' : '<button type="button" id="btnHand" class="ico-btn" title="Qo‘l ko‘tarish">✋ Qo‘l</button>'}
              <button type="button" id="btnMuteSpeaker" class="ico-btn" title="Yaqin qurilma rejimi: chiyillashni oldini olish uchun dinamikni o‘chirish">🔊 Ovoz</button>
              <button type="button" id="btnToggleOverlayChat" class="ico-btn" title="Chat oynasini ochish/yopish">💬 Chat</button>
              ${isHost ? '<button type="button" id="btnRecStart" class="ico-btn" title="Darsni yozib olish">⏺ Yozish</button><button type="button" id="btnRecStop" class="ico-btn" title="Yozuvni to‘xtatish">⏹ To‘xtat</button>' : ''}
              <button type="button" id="btnFullscreen" class="ico-btn" title="To‘liq ekran (Fullscreen)">⛶ To‘liq</button>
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
      query<{ id: number; title: string; description: string; max_score: string; due_at: Date | null; source: string; subject_name: string; my_score: string | null; my_status: string | null; my_file_id: string | null }>(
        `SELECT a.id, a.title, a.description, a.max_score::text, a.due_at, a.source, sub.name AS subject_name,
                s.score::text AS my_score, s.status AS my_status, s.file_id AS my_file_id
         FROM assignments a
         JOIN subjects sub ON sub.id = a.subject_id
         LEFT JOIN submissions s ON s.assignment_id = a.id AND s.student_id = $1
         WHERE a.is_published = TRUE
           AND ($2::bigint IS NULL OR a.group_id IS NULL OR a.group_id = $2)
         ORDER BY a.created_at DESC LIMIT 80`,
        [user.studentId ?? 0, user.primaryRole === 'talaba' ? user.groupId ?? null : null]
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
      <h2>Topshiriqlar (HEMIS va Platforma)</h2>
      ${assignments.rows.map((a) => `<div style="padding:10px 0;border-bottom:1px solid var(--border)">
        <b>${esc(a.subject_name)}</b> — ${esc(a.title)}
        <span class="badge">Maks: ${esc(a.max_score)}</span>
        ${a.source === 'hemis' ? '<span class="badge badge-teal">HEMIS</span>' : ''}
        ${a.due_at ? `<span class="badge">Muddat: ${esc(a.due_at.toISOString().slice(0, 10))}</span>` : ''}
        ${a.my_status ? `<span class="badge badge-ok">${esc(a.my_status)} ${a.my_score ? `(${esc(a.my_score)})` : ''}</span>` : ''}
        ${a.my_file_id ? `<a class="btn btn-sm" href="${bp}/api/files/${esc(a.my_file_id)}">Yuklangan faylim</a>` : ''}
        <p style="margin:4px 0">${esc(a.description)}</p>
        ${user.studentId ? `<form method="post" action="${bp}/courses/submit-form/${a.id}" enctype="multipart/form-data" style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;align-items:center">
          <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
          <input type="text" name="contentText" placeholder="Javob matni yoki izoh..." style="flex:1;min-width:180px">
          <input type="file" name="file" style="width:auto;max-width:220px">
          <button type="submit" class="btn btn-sm btn-teal">Topshirish / Yuklash</button>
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
    if (!user.studentId) return reply.code(403).send('Faqat talaba');
    let contentText = '';
    let fileId: string | null = null;
    let csrfVal = '';
    if (req.isMultipart()) {
      for await (const part of req.parts()) {
        if (part.type === 'file' && part.filename) {
          const saved = await saveUploadedStream({
            stream: part.file,
            originalName: part.filename,
            mimeType: part.mimetype,
            category: 'submission',
            uploaderUserId: user.id
          });
          fileId = saved.fileId;
        } else if (part.type === 'file') {
          await part.toBuffer();
        } else if (part.fieldname === '_csrf') csrfVal = String(part.value || '');
        else if (part.fieldname === 'contentText') contentText = String(part.value || '').slice(0, 8000);
      }
      if (csrfVal !== user.csrfToken) return reply.code(403).send('CSRF xato');
    } else {
      if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
      const b = (req.body || {}) as { contentText?: string };
      contentText = String(b.contentText || '').slice(0, 8000);
    }
    if (contentText || fileId) {
      await query(
        `INSERT INTO submissions (assignment_id, student_id, content_text, file_id, status)
         VALUES ($1, $2, $3, $4, 'submitted')
         ON CONFLICT (assignment_id, student_id) DO UPDATE SET
           content_text = CASE WHEN EXCLUDED.content_text <> '' THEN EXCLUDED.content_text ELSE submissions.content_text END,
           file_id = COALESCE(EXCLUDED.file_id, submissions.file_id),
           submitted_at = NOW()`,
        [Number(req.params.id), user.studentId, contentText, fileId]
      );
    }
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
    const [rows, subjects, students, gpa] = await Promise.all([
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
      user.permissions.has('grades.manage') ? query<{ id: number; full_name: string; student_id_number: string }>('SELECT st.id, u.full_name, st.student_id_number FROM students st JOIN users u ON u.id = st.user_id ORDER BY u.full_name LIMIT 200') : Promise.resolve({ rows: [] }),
      user.primaryRole === 'talaba' && user.studentId ? computeStudentGpaSummary(user.studentId).catch(() => null) : Promise.resolve(null)
    ]);

    const gpaHtml = gpa
      ? `<div class="grid grid-4">
           <div class="kpi"><div class="kpi-val">${gpa.gpa5.toFixed(2)} / 5.0</div><div class="kpi-lbl">Umumiy GPA (5 ballik · 4.0 shkala: ${gpa.gpa4.toFixed(2)})</div></div>
           <div class="kpi teal"><div class="kpi-val">${gpa.avgPercent}%</div><div class="kpi-lbl">O‘rtacha o‘zlashtirish (${gpa.totalGrades} ta baho)</div></div>
           <div class="kpi"><div class="kpi-val">${gpa.byControl.todayCount} (${gpa.byControl.todayAvg}%)</div><div class="kpi-lbl">Bugungi kunlik baholar</div></div>
           <div class="kpi warn"><div class="kpi-val">${gpa.byControl.currentAvg}% · ${gpa.byControl.midtermAvg}% · ${gpa.byControl.finalAvg}%</div><div class="kpi-lbl">Joriy · Oraliq · Yakuniy o‘rtacha</div></div>
         </div>
         ${gpa.bySubject.length ? `<div class="card"><h3>Fanlar kesimida GPA</h3><div class="table-wrap"><table>
           <thead><tr><th>Fan</th><th>Kredit</th><th>O‘rtacha %</th><th>Baho (5.0)</th><th>Qaydlar</th></tr></thead>
           <tbody>${gpa.bySubject.map((s) => `<tr><td><b>${esc(s.subjectName)}</b></td><td>${s.credits}</td><td>${s.avgPercent}%</td><td><b>${s.gradePoint5.toFixed(1)}</b></td><td>${s.entries}</td></tr>`).join('')}</tbody>
         </table></div></div>` : ''}`
      : '';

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

    const bodyHtml = `${gpaHtml}${gradeForm}<div class="card">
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
    const isStudent = user.primaryRole === 'talaba';
    const isTeacher = user.primaryRole === 'oqituvchi';
    const rows = await query<{
      id: string; title: string; duration_seconds: number; status: string; file_id: string | null;
      created_at: Date; group_name: string | null; subject_name: string | null; teacher_name: string | null;
    }>(
      `SELECT r.id, r.title, r.duration_seconds, r.status, r.file_id, r.created_at,
              g.name AS group_name, sub.name AS subject_name, u.full_name AS teacher_name
       FROM recordings r
       LEFT JOIN groups g ON g.id = r.group_id
       LEFT JOIN subjects sub ON sub.id = r.subject_id
       LEFT JOIN users u ON u.id = r.teacher_user_id
       WHERE ($1 = FALSE OR r.group_id IS NULL OR r.group_id = $2)
         AND ($3 = FALSE OR r.teacher_user_id = $4 OR EXISTS(
           SELECT 1 FROM schedules sc JOIN teachers t ON t.id = sc.teacher_id
           WHERE t.user_id = $4 AND sc.subject_id = r.subject_id
         ))
       ORDER BY r.created_at DESC LIMIT 60`,
      [isStudent, user.groupId ?? 0, isTeacher, user.id]
    );
    const bodyHtml = `<div class="card">
      <h2>Dars videoyozuvlari (Guruh va fan kesimida)</h2>
      <p style="margin:0 0 12px;color:var(--muted);font-size:13px">Sizning guruhingiz yoki faningiz doirasida yozib olingan darslar arxividan istalgan vaqtda qayta ko‘rishingiz mumkin.</p>
      ${rows.rows.length
        ? rows.rows.map((r) => `<div style="padding:12px 0;border-bottom:1px solid var(--border)">
            <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px">
              <div>
                <b>${esc(r.title)}</b>
                ${r.group_name ? `<span class="badge badge-teal">${esc(r.group_name)}</span>` : ''}
                ${r.subject_name ? `<span class="badge">${esc(r.subject_name)}</span>` : ''}
                <span class="badge">${Math.round(r.duration_seconds / 60)} daq · ${esc(r.status)}</span>
                <br><small style="color:var(--muted)">O‘qituvchi: ${esc(r.teacher_name || '—')} · Sana: ${esc(r.created_at.toISOString().slice(0, 10))}</small>
              </div>
              ${r.file_id && r.status === 'ready' ? `<a class="btn btn-sm" href="${bp}/api/files/${esc(r.file_id)}" target="_blank">Yuklab olish</a>` : ''}
            </div>
            ${r.file_id && r.status === 'ready' && user.deviceProfile !== 'lite' ? `<video controls preload="metadata" style="width:100%;max-width:680px;max-height:360px;margin-top:8px;border-radius:6px;background:#000" src="${bp}/api/files/${esc(r.file_id)}"></video>` : ''}
          </div>`).join('')
        : '<p style="color:var(--muted)">Sizning guruhingiz yoki faningiz uchun hali videoyozuvlar mavjud emas.</p>'}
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
    if (!user.permissions.has('monitoring.view') && !user.permissions.has('tech.bugs')) return reply.code(403).send('Ruxsat yo‘q');
    const [sys, quota, hemis, errLogs] = await Promise.all([
      Promise.resolve(resourceEngine.getSnapshot()),
      getStorageQuotaStatus(),
      getHemisPublicStats(false).catch(() => null),
      query<{ id: number; action: string; entity_type: string; ip_address: string; details: unknown; created_at: Date }>(
        `SELECT id, action, entity_type, ip_address, details, created_at FROM audit_logs
         WHERE action LIKE '%FAILED%' OR action LIKE '%ERROR%' ORDER BY created_at DESC LIMIT 30`
      )
    ]);
    const bodyHtml = `<div class="card">
      <h2>Texnik Nazorat, Server &amp; SFU Monitoring</h2>
      <div class="grid grid-4">
        <div class="kpi"><div class="kpi-val">${sys.cpuPercent}%</div><div class="kpi-lbl">CPU (${sys.cpuCores} yadro · Load: ${sys.loadAvg.join(', ')})</div></div>
        <div class="kpi teal"><div class="kpi-val">${sys.ramPercent}%</div><div class="kpi-lbl">RAM ${sys.ramUsedMb}/${sys.ramTotalMb} MB · Swap ${sys.swapUsedMb} MB</div></div>
        <div class="kpi"><div class="kpi-val">${sys.eventLoopLagMs} ms</div><div class="kpi-lbl">Event Loop Lag · WS: ${sys.activeWsConnections}</div></div>
        <div class="kpi warn"><div class="kpi-val">${esc(sys.pressure)}</div><div class="kpi-lbl">Tavsiya profil: ${esc(sys.recommendedVideoProfile)}</div></div>
      </div>
      <p><b>SFU:</b> Workers=${sys.sfu.workers}, Routers=${sys.sfu.routers}, Transports=${sys.sfu.transports}, Producers=${sys.sfu.producers}, Consumers=${sys.sfu.consumers}</p>
      <p><b>Disk:</b> Jami ${sys.diskTotalGb} GB, Bo‘sh ${sys.diskFreeGb} GB (${sys.diskPercent}% band) · Kvota sarfi: ${quota.usedPercent}%</p>
      <p><b>PostgreSQL:</b> ${sys.dbOk ? `Faol (${sys.dbLatencyMs} ms)` : 'Ulanmagan'} · <b>HEMIS API:</b> ${hemis?.ok ? 'Ulangan (student.kstu.uz)' : 'Aloqa yo‘q'}</p>
    </div>
    <div class="card">
      <h3>Xatolik va shubhali urinishlar jurnali (${errLogs.rows.length})</h3>
      <div class="table-wrap"><table>
        <thead><tr><th>Vaqt</th><th>Hodisa</th><th>Ob’ekt</th><th>IP</th><th>Tafsilot</th></tr></thead>
        <tbody>${errLogs.rows.map((e) => `<tr>
          <td>${esc(e.created_at.toISOString().slice(0, 19).replace('T', ' '))}</td>
          <td><span class="badge badge-err">${esc(e.action)}</span></td>
          <td>${esc(e.entity_type || '—')}</td>
          <td><code>${esc(e.ip_address || '—')}</code></td>
          <td><small>${esc(JSON.stringify(e.details || {}))}</small></td>
        </tr>`).join('') || '<tr><td colspan="5">Xatoliklar qayd etilmagan.</td></tr>'}</tbody>
      </table></div>
    </div>`;
    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'monitoring', title: 'Texnik nazorat va xatolar', bodyHtml });
  });

  // ---- Employees & Teachers Directory ----
  app.get('/directory', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!user.permissions.has('employees.view')) return reply.code(403).send('Ruxsat yo‘q');
    const qObj = (req.query || {}) as { role?: string; q?: string; ok?: string; err?: string };
    const roleFilter = String(qObj.role || '').trim();
    const search = String(qObj.q || '').trim();
    const facScope = (user.primaryRole === 'dekan' || user.primaryRole === 'dekan_orinbosari') ? user.facultyId ?? null : null;

    const [rows, hemis, roleCounts] = await Promise.all([
      query<{
        id: number; login: string; full_name: string; primary_role: string; auth_source: string;
        faculty_name: string | null; last_login_at: Date | null; is_online: boolean; lessons_cnt: string;
      }>(
        `SELECT u.id, u.login, u.full_name, u.primary_role, u.auth_source,
                COALESCE(f1.name, f2.name) AS faculty_name, u.last_login_at,
                EXISTS(SELECT 1 FROM user_sessions s WHERE s.user_id = u.id AND s.revoked_at IS NULL AND s.expires_at > NOW() AND s.last_seen_at >= NOW() - INTERVAL '5 minutes') AS is_online,
                COALESCE((SELECT COUNT(*)::text FROM schedules sc JOIN teachers t2 ON t2.id = sc.teacher_id WHERE t2.user_id = u.id AND sc.is_active = TRUE), '0') AS lessons_cnt
         FROM users u
         LEFT JOIN teachers tc ON tc.user_id = u.id
         LEFT JOIN faculties f1 ON f1.id = u.scope_faculty_id
         LEFT JOIN faculties f2 ON f2.id = tc.faculty_id
         WHERE u.primary_role <> 'talaba'
           AND ($1 = '' OR u.primary_role = $1)
           AND ($2 = '' OR u.full_name ILIKE '%' || $2 || '%' OR u.login ILIKE '%' || $2 || '%')
           AND ($3::bigint IS NULL OR u.scope_faculty_id = $3 OR tc.faculty_id = $3)
         ORDER BY u.primary_role, u.full_name LIMIT 300`,
        [roleFilter, search, facScope]
      ),
      getHemisPublicStats(false).catch(() => null),
      query<{ primary_role: string; cnt: string }>(
        `SELECT primary_role, COUNT(*)::text AS cnt FROM users WHERE primary_role <> 'talaba' AND is_active = TRUE GROUP BY primary_role ORDER BY COUNT(*) DESC`
      )
    ]);

    const bodyHtml = `
      <div class="alert alert-ok">
        HEMIS public statistikasida jami <b>${hemis?.totals?.employees ?? '—'}</b> xodim mavjud. Talabalar HEMIS orqali kirganida ularning o‘qituvchilari avtomatik aniqlanadi; shuningdek, xodim/o‘qituvchilarni qo‘lda yoki Excel orqali ham yuklashingiz mumkin.
      </div>
      <div class="card">
        <h3>Rol bo‘yicha xodimlar</h3>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px">
          ${roleCounts.rows.map((rc) => `<a class="badge" href="${bp}/directory?role=${esc(rc.primary_role)}">${esc(rc.primary_role)}: <b>${esc(rc.cnt)}</b></a>`).join('')}
        </div>
        <form method="get" action="${bp}/directory" style="display:flex;gap:8px;flex-wrap:wrap">
          <select name="role" style="width:200px">
            <option value="">Barcha xodimlar va o‘qituvchilar</option>
            ${ALL_ROLES.filter((r) => r.code !== 'talaba').map((r) => `<option value="${esc(r.code)}" ${roleFilter === r.code ? 'selected' : ''}>${esc(r.label)}</option>`).join('')}
          </select>
          <input type="text" name="q" value="${esc(search)}" placeholder="F.I.Sh. yoki login..." style="flex:1;min-width:180px">
          <button type="submit" class="btn btn-primary btn-sm">Qidirish</button>
        </form>
      </div>

      <div class="card">
        <h2>Xodimlar va O‘qituvchilar Ro‘yxati (${rows.rows.length})</h2>
        <div class="table-wrap"><table>
          <thead><tr><th>F.I.Sh.</th><th>Login</th><th>Rol</th><th>Fakultet</th><th>Darslar</th><th>Holat / Oxirgi kirish</th><th>Manba</th></tr></thead>
          <tbody>${rows.rows.map((r) => `<tr>
            <td><b>${esc(r.full_name)}</b></td>
            <td><code>${esc(r.login)}</code></td>
            <td><span class="badge badge-teal">${esc(r.primary_role)}</span></td>
            <td>${esc(r.faculty_name || '—')}</td>
            <td>${esc(r.lessons_cnt)}</td>
            <td>${r.is_online ? '<span class="badge badge-ok">Online</span>' : (r.last_login_at ? esc(r.last_login_at.toISOString().slice(0, 16).replace('T', ' ')) : 'Hali kirmagan')}</td>
            <td>${esc(r.auth_source)}</td>
          </tr>`).join('') || '<tr><td colspan="7">Xodimlar topilmadi.</td></tr>'}</tbody>
        </table></div>
      </div>`;
    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'directory', title: 'Xodimlar va o‘qituvchilar', bodyHtml, flash: { ok: qObj.ok, err: qObj.err } });
  });

  // ---- Rector / Prorektor / Dekan Lesson & Schedule Audit ----
  app.get('/rector', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!user.permissions.has('rector.audit')) return reply.code(403).send('Ruxsat yo‘q');
    await syncAutoLessonsAndLifecycle().catch(() => {});
    const facScope = (user.primaryRole === 'dekan' || user.primaryRole === 'dekan_orinbosari') ? user.facultyId ?? null : null;

    const [lessonsHistory, teacherActivity, conflicts, execBreakdown] = await Promise.all([
      query<{
        id: number; lesson_date: Date; topic: string; execution_mode: string;
        teacher_active_seconds: number; duration_minutes: number;
        subject_name: string; group_name: string; teacher_name: string; delivery_mode: string;
      }>(
        `SELECT l.id, l.lesson_date, l.topic, l.execution_mode, l.teacher_active_seconds, l.duration_minutes,
                sub.name AS subject_name, g.name AS group_name, u.full_name AS teacher_name,
                COALESCE(sc.delivery_mode, 'online') AS delivery_mode
         FROM lessons l
         JOIN subjects sub ON sub.id = l.subject_id
         JOIN groups g ON g.id = l.group_id
         JOIN teachers t ON t.id = l.teacher_id
         JOIN users u ON u.id = t.user_id
         LEFT JOIN schedules sc ON sc.id = l.schedule_id
         WHERE ($1::bigint IS NULL OR g.faculty_id = $1)
         ORDER BY l.lesson_date DESC, l.scheduled_start_at DESC NULLS LAST, l.id DESC
         LIMIT 150`,
        [facScope]
      ),
      query<{ full_name: string; scheduled_cnt: string; online_held_cnt: string; offline_held_cnt: string; last_login_at: Date | null }>(
        `SELECT u.full_name,
                COUNT(DISTINCT s.id)::text AS scheduled_cnt,
                (SELECT COUNT(*)::text FROM lessons l2 WHERE l2.teacher_id = t.id AND l2.execution_mode = 'online_held') AS online_held_cnt,
                (SELECT COUNT(*)::text FROM lessons l2 WHERE l2.teacher_id = t.id AND l2.execution_mode = 'offline_held') AS offline_held_cnt,
                u.last_login_at
         FROM teachers t
         JOIN users u ON u.id = t.user_id
         LEFT JOIN schedules s ON s.teacher_id = t.id AND s.is_active = TRUE
         WHERE ($1::bigint IS NULL OR t.faculty_id = $1)
         GROUP BY t.id, u.id, u.full_name, u.last_login_at
         ORDER BY COUNT(DISTINCT s.id) DESC LIMIT 100`,
        [facScope]
      ),
      query<{ s1_id: number; s2_id: number; weekday: number; group_name: string; teacher_name: string }>(
        `SELECT s1.id AS s1_id, s2.id AS s2_id, s1.weekday, g.name AS group_name, u.full_name AS teacher_name
         FROM schedules s1
         JOIN schedules s2 ON s1.id < s2.id AND s1.weekday = s2.weekday AND (s1.group_id = s2.group_id OR s1.teacher_id = s2.teacher_id)
           AND s1.start_time < s2.end_time AND s1.end_time > s2.start_time
         JOIN groups g ON g.id = s1.group_id
         JOIN teachers t ON t.id = s1.teacher_id
         JOIN users u ON u.id = t.user_id
         WHERE s1.is_active = TRUE AND s2.is_active = TRUE LIMIT 30`
      ),
      query<{ execution_mode: string; cnt: string }>(
        `SELECT l.execution_mode, COUNT(*)::text AS cnt
         FROM lessons l JOIN groups g ON g.id = l.group_id
         WHERE ($1::bigint IS NULL OR g.faculty_id = $1)
         GROUP BY l.execution_mode`,
        [facScope]
      )
    ]);

    const countByMode = new Map(execBreakdown.rows.map((r) => [r.execution_mode, Number(r.cnt)]));
    const onlineCnt = countByMode.get('online_held') || 0;
    const offlineCnt = countByMode.get('offline_held') || 0;
    const liveCnt = countByMode.get('live_active') || 0;
    const plannedCnt = countByMode.get('planned') || 0;
    const shortTestCnt = countByMode.get('test_short') || 0;

    const modeBadge = (m: string, secs: number) => {
      if (m === 'online_held') return `<span class="badge badge-ok">Onlayn o‘tildi (${Math.round(secs / 60)} daq)</span>`;
      if (m === 'offline_held') return `<span class="badge">Offline o‘tilgan</span>`;
      if (m === 'live_active') return `<span class="badge badge-teal">Hozir jonli (${Math.round(secs / 60)} daq)</span>`;
      if (m === 'test_short') return `<span class="badge badge-warn">Qisqa test (${secs} s)</span>`;
      return '<span class="badge">Rejada (80 daq)</span>';
    };

    const bodyHtml = `
      <div class="grid grid-4">
        <div class="kpi"><div class="kpi-val">${onlineCnt}</div><div class="kpi-lbl">Onlayn o‘tilgan (≥5 daq)</div></div>
        <div class="kpi teal"><div class="kpi-val">${offlineCnt}</div><div class="kpi-lbl">Offline o‘tilgan deb belgilangan</div></div>
        <div class="kpi"><div class="kpi-val">${liveCnt} / ${plannedCnt}</div><div class="kpi-lbl">Hozir jonli / Rejada</div></div>
        <div class="kpi warn"><div class="kpi-val">${shortTestCnt} · ${conflicts.rows.length}</div><div class="kpi-lbl">Qisqa test (&lt;5 daq) · To‘qnashuvlar</div></div>
      </div>

      <div class="grid grid-2">
        ${renderSvgBarChart('80 daqiqalik darslar holati (shaffof statistika)', [
          { label: 'Onlayn o‘tildi (≥5 daq)', value: onlineCnt },
          { label: 'Offline o‘tilgan', value: offlineCnt },
          { label: 'Hozir jonli', value: liveCnt },
          { label: 'Rejalashtirilgan', value: plannedCnt },
          { label: 'Qisqa test (<5 daq)', value: shortTestCnt }
        ])}
        ${renderSvgBarChart('O‘qituvchilar faolligi (Top 8 jadval yuklamasi)', teacherActivity.rows.slice(0, 8).map((t) => ({
          label: t.full_name,
          value: Number(t.scheduled_cnt)
        })))}
      </div>

      ${conflicts.rows.length ? `<div class="card"><h3>Jadval to‘qnashuvlari</h3>
        ${conflicts.rows.map((c) => `<div class="alert alert-err">Kun ${c.weekday}: ${esc(c.group_name)} / ${esc(c.teacher_name)} (#${c.s1_id} vs #${c.s2_id})</div>`).join('')}
      </div>` : ''}

      <div class="card">
        <h3>O‘qituvchilar ishtiroki va faolligi</h3>
        <div class="table-wrap"><table>
          <thead><tr><th>O‘qituvchi</th><th>Rejadagi darslar</th><th>Onlayn o‘tilgan</th><th>Offline belgilangan</th><th>Oxirgi kirish</th></tr></thead>
          <tbody>${teacherActivity.rows.map((t) => `<tr>
            <td><b>${esc(t.full_name)}</b></td><td>${esc(t.scheduled_cnt)}</td><td>${esc(t.online_held_cnt)}</td><td>${esc(t.offline_held_cnt)}</td>
            <td>${t.last_login_at ? esc(t.last_login_at.toISOString().slice(0, 16).replace('T', ' ')) : 'Kirmagan'}</td>
          </tr>`).join('') || '<tr><td colspan="5">O‘qituvchilar topilmadi.</td></tr>'}</tbody>
        </table></div>
      </div>

      <div class="card">
        <h3>80 daqiqalik kunlik darslar tarixi (${lessonsHistory.rows.length})</h3>
        <div class="table-wrap"><table>
          <thead><tr><th>Sana</th><th>Fan</th><th>Guruh</th><th>O‘qituvchi</th><th>Shakl</th><th>Holat</th></tr></thead>
          <tbody>${lessonsHistory.rows.map((l) => `<tr>
            <td>${esc(l.lesson_date.toISOString().slice(0, 10))}</td>
            <td><b>${esc(l.subject_name)}</b></td><td>${esc(l.group_name)}</td><td>${esc(l.teacher_name)}</td>
            <td>${esc(l.delivery_mode)} (${l.duration_minutes} daq)</td>
            <td>${modeBadge(l.execution_mode, l.teacher_active_seconds)}</td>
          </tr>`).join('') || '<tr><td colspan="6">Hali kunlik dars tarixi shakllanmagan.</td></tr>'}</tbody>
        </table></div>
      </div>`;
    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'rector', title: 'Darslar va jadval nazorati', bodyHtml });
  });

  // ---- Staff Tasks Delegation ----
  app.get('/tasks', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!user.permissions.has('tasks.view') && !user.permissions.has('tasks.assign')) return reply.code(403).send('Ruxsat yo‘q');
    const qObj = (req.query || {}) as { ok?: string; err?: string };

    const [tasks, staffList] = await Promise.all([
      query<{ id: number; title: string; description: string; target_role: string; priority: string; status: string; due_date: Date | null; completion_note: string; assigner_name: string; assignee_name: string | null }>(
        `SELECT t.id, t.title, t.description, t.target_role, t.priority, t.status, t.due_date, t.completion_note,
                ab.full_name AS assigner_name, at.full_name AS assignee_name
         FROM staff_tasks t
         JOIN users ab ON ab.id = t.assigned_by
         LEFT JOIN users at ON at.id = t.assigned_to
         WHERE ($1 = TRUE OR t.assigned_to = $2 OR t.target_role = $3 OR t.assigned_by = $2)
         ORDER BY (t.status IN ('todo','in_progress')) DESC, t.created_at DESC LIMIT 100`,
        [user.permissions.has('tasks.assign'), user.id, user.primaryRole]
      ),
      user.permissions.has('tasks.assign')
        ? query<{ id: number; full_name: string; primary_role: string }>(`SELECT id, full_name, primary_role FROM users WHERE primary_role <> 'talaba' AND is_active = TRUE ORDER BY full_name`)
        : Promise.resolve({ rows: [] })
    ]);

    const assignForm = user.permissions.has('tasks.assign')
      ? `<div class="card">
          <h3>Yangi xizmat topshirig‘i berish</h3>
          <form method="post" action="${bp}/tasks/create-form" class="grid grid-3">
            <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
            <div><label>Sarlavha</label><input type="text" name="title" required></div>
            <div><label>Kimga (xodim)</label><select name="assignedTo"><option value="">— Rol bo‘yicha —</option>${staffList.rows.map((u) => `<option value="${u.id}">${esc(u.full_name)} (${esc(u.primary_role)})</option>`).join('')}</select></div>
            <div><label>Yoki Rol</label><select name="targetRole"><option value="">— Tanlang —</option>${ALL_ROLES.filter((r) => r.code !== 'talaba').map((r) => `<option value="${esc(r.code)}">${esc(r.label)}</option>`).join('')}</select></div>
            <div><label>Muhimlik</label><select name="priority"><option value="normal">Oddiy</option><option value="high">Yuqori</option><option value="urgent">Shoshilinch</option></select></div>
            <div><label>Muddat</label><input type="date" name="dueDate"></div>
            <div style="grid-column:1/-1"><label>Tavsif</label><textarea name="description" rows="2"></textarea></div>
            <div><button type="submit" class="btn btn-primary">Topshiriq berish</button></div>
          </form>
        </div>`
      : '';

    const bodyHtml = `${assignForm}<div class="card">
      <h2>Xizmat topshiriqlari (${tasks.rows.length})</h2>
      ${tasks.rows.map((t) => `<div style="padding:10px 0;border-bottom:1px solid var(--border)">
        <b>${esc(t.title)}</b> <span class="badge">${esc(t.priority)}</span> <span class="badge ${t.status === 'done' ? 'badge-ok' : 'badge-warn'}">${esc(t.status)}</span>
        <br><small style="color:var(--muted)">Beruvchi: ${esc(t.assigner_name)} → Mas’ul: ${esc(t.assignee_name || t.target_role || 'Umumiy')}${t.due_date ? ` · Muddat: ${esc(t.due_date.toISOString().slice(0, 10))}` : ''}</small>
        <p style="margin:4px 0">${esc(t.description)}</p>
        ${t.status !== 'done' ? `<form method="post" action="${bp}/tasks/update-form/${t.id}" style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px">
          <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
          <input type="text" name="note" placeholder="Ijro izohi..." style="flex:1;min-width:180px">
          <button type="submit" name="status" value="in_progress" class="btn btn-sm">Jarayonda</button>
          <button type="submit" name="status" value="done" class="btn btn-sm btn-teal">Bajarildi</button>
        </form>` : (t.completion_note ? `<small>Ijro izohi: ${esc(t.completion_note)}</small>` : '')}
      </div>`).join('') || '<p>Topshiriqlar yo‘q.</p>'}
    </div>`;
    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'tasks', title: 'Xizmat topshiriqlari', bodyHtml, flash: { ok: qObj.ok, err: qObj.err } });
  });

  app.post('/tasks/create-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    if (!user.permissions.has('tasks.assign')) return reply.code(403).send('Ruxsat yo‘q');
    const b = (req.body || {}) as Record<string, string>;
    await query(
      `INSERT INTO staff_tasks (title, description, assigned_by, assigned_to, target_role, priority, due_date)
       VALUES ($1, $2, $3, $4, $5, $6, $7::date)`,
      [
        String(b.title || '').trim().slice(0, 200),
        String(b.description || '').slice(0, 2000),
        user.id,
        b.assignedTo ? Number(b.assignedTo) : null,
        String(b.targetRole || ''),
        ['low', 'normal', 'high', 'urgent'].includes(b.priority) ? b.priority : 'normal',
        b.dueDate || null
      ]
    );
    return reply.redirect(`${bp}/tasks?ok=${encodeURIComponent('Topshiriq yuborildi')}`);
  });

  app.post<{ Params: { id: string } }>('/tasks/update-form/:id', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    const b = (req.body || {}) as { status?: string; note?: string };
    const status = b.status === 'done' ? 'done' : 'in_progress';
    await query(
      `UPDATE staff_tasks SET status = $1, completion_note = COALESCE(NULLIF($2, ''), completion_note), updated_at = NOW() WHERE id = $3`,
      [status, String(b.note || '').slice(0, 500), Number(req.params.id)]
    );
    return reply.redirect(`${bp}/tasks?ok=${encodeURIComponent('Topshiriq holati yangilandi')}`);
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
