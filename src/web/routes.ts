import { liveScope, livePhase, maySeeLiveRoom, mayJoinLiveRoom, isLiveRoomHost, type LiveRoomAccess } from '../media/room-window.js';
import { loadLiveRoom } from '../media/room-access.js';
import { panelScheduleScope, panelScheduleSql } from '../academic/panel-scope.js';
import { renderRoomLabTools } from './live-lab-renderer.js';
import { renderLectureWhiteboard } from './lecture-whiteboard-renderer.js';
import { sandboxLabHeaders } from './lab-routes.js';
import { assessmentStaff, assessmentStudent, studentAssessmentSql, academicScope, canUseAcademicTarget, mayReviewAcademicRequests, recordScopeSql, requestScopeSql, scopeId } from '../academic/record-scope.js';
import { LAB_CATEGORIES, LAB_ENTRIES, labSearchMatches, mayOpenLab } from './lab-catalog.js';
import { isScopeLimitedLeadership } from './leadership-policy.js';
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
import { mayPreviewRole } from '../auth/role-preview.js';
import { PANEL_DEMOS, demoTab, panelDemo, renderPanelDemonstration, runDemoExample } from './panel-demonstration.js';
import { config } from '../config.js';
import { query, withTransaction } from '../db/pool.js';
import {
  authenticateWithHemis,
  getHemisPublicStats,
  syncHemisStudentEducationData,
  upsertHemisStudent
} from '../hemis/hemis-client.js';
import { finalizeLiveRoom } from '../media/routes.js';
import { resourceEngine } from '../monitoring/resource-engine.js';
import { ensureUserTelegramLinkToken } from '../notifications/telegram-bot.js';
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
import { sendPortalNotification } from './portal-extras.js';
import { registerLeadershipOverview, renderLeadershipHome } from './leadership-dashboard.js';
import {
  attendanceMethodLabel,
  attendanceStatusBadge,
  controlTypeLabel,
  esc,
  execStatusBadge,
  fmtDate,
  gradeSourceLabel,
  lessonTypeBadge,
  localNowHHMM,
  localTodayWeekday,
  renderAppShell,
  renderLoginPage,
  renderSvgBarChart,
  roleLabel,
  WEEKDAYS
} from './ui-renderer.js';

export async function registerWebRoutes(app: FastifyInstance): Promise<void> {
  const bp = config.basePath;
  registerLeadershipOverview(app);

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
        reply.setCookie(PROFILE_COOKIE, mode, { path: '/', httpOnly: false, secure: config.isProd && config.publicBaseUrl.startsWith('https://'), sameSite: 'lax', maxAge: 30 * 86400 });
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
    reply.setCookie(PROFILE_COOKIE, mode, { path: '/', httpOnly: false, secure: config.isProd && config.publicBaseUrl.startsWith('https://'), sameSite: 'lax', maxAge: 30 * 86400 });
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

  // Compatibility with old clients. Never turn an administrator session into a learner session.
  app.post('/auth/switch-view-role', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user) || !mayPreviewRole(user.actualRole, user.permissions.has('panel.switch'))) {
      return reply.code(403).send('Namuna kabinetiga ruxsat yo‘q.');
    }
    reply.clearCookie(VIEW_ROLE_COOKIE, { path: '/' });
    const target = (req.body as { viewRole?: unknown } | undefined)?.viewRole;
    return reply.redirect(panelDemo(target) ? `${bp}/panel-demo/${encodeURIComponent(String(target))}` : `${bp}/`, 303);
  });

  app.route<{ Params: { role: string }; Querystring: { tab?: string }; Body: { value?: unknown } }>({
    method: ['GET', 'POST'],
    url: '/panel-demo/:role',
    handler: async (req, reply) => {
      const user = await requireAuth(req, reply);
      if (!user) return;
      if (!mayPreviewRole(user.actualRole, user.permissions.has('panel.switch'))) {
        return reply.code(403).send('Namuna kabinetiga ruxsat yo‘q.');
      }
      const { role } = req.params;
      const page = demoTab(req.query.tab);
      if (!panelDemo(role) || page === null) return reply.code(404).send('Namuna kabineti topilmadi.');
      let exampleResult: string | undefined;
      if (req.method === 'POST') {
        if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
        const result = runDemoExample(role, page, req.body?.value);
        if (result === null) return reply.code(400).send('Namuna qiymati noto‘g‘ri.');
        exampleResult = result;
      }
      return reply.type('text/html; charset=utf-8').send(renderPanelDemonstration({
        role, page, basePath: bp, csrfToken: user.csrfToken, exampleResult
      }));
    }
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
      const auditActionLabel = (act: string) => {
        if (act.includes('LOGIN')) return 'Tizimga kirish';
        if (act.includes('ROLE_VIEW')) return 'Panel ko‘rish';
        if (act.includes('GRADE')) return 'Baholash';
        if (act.includes('ROOM') || act.includes('LIVE')) return 'Jonli dars';
        if (act.includes('FAILED') || act.includes('ERROR')) return 'Xatolik / Ogohlantirish';
        return act;
      };
      const bodyHtml = `
        <div class="hero-banner">
          <div>
            <h2 style="margin:0;font-size:18px">Superadmin / Admin Boshqaruv Markazi</h2>
            <p class="section-sub">QarDTU Masofaviy 3 platformasi holati, rollar boshqaruvi, HEMIS integratsiyasi va server nazorati</p>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <a class="btn btn-sm btn-primary" href="${bp}/manage">⚙ Tuzilma &amp; Excel</a>
            <a class="btn btn-sm btn-teal" href="${bp}/rector">⚖ Rektorat nazorati</a>
            <a class="btn btn-sm" href="${bp}/monitoring">⚡ Server &amp; Buglar</a>
          </div>
        </div>

        <div class="grid grid-4" style="margin-bottom:14px">
          <div class="kpi blue"><div class="kpi-val">${a.students.totalRegistered}</div><div class="kpi-lbl">Platforma talabalari (HEMIS jami: ${hemis?.totals?.students ?? '—'})</div></div>
          <div class="kpi teal"><div class="kpi-val">${ec.teachers} / ${ec.staff}</div><div class="kpi-lbl">O‘qituvchilar / Boshqa xodimlar</div></div>
          <div class="kpi ok"><div class="kpi-val">${a.activity.onlineNow} / ${a.activity.activeLiveRooms}</div><div class="kpi-lbl">Hozir online / Faol jonli xonalar</div></div>
          <div class="kpi warn"><div class="kpi-val">${sys.cpuPercent}% · ${sys.ramPercent}%</div><div class="kpi-lbl">CPU · RAM (${sys.diskFreeGb} GB bo‘sh · Kvota ${quota.usedPercent}%)</div></div>
        </div>

        <div class="card">
          <div class="section-head">
            <div><h3>Asosiy boshqaruv bo‘limlari</h3><p class="section-sub">Barcha universitet modullariga tezkor o‘tish</p></div>
          </div>
          <div class="item-grid">
            <a class="item-card accent-blue" href="${bp}/admin" style="text-decoration:none;color:inherit">
              <div class="item-top"><span class="badge badge-blue">Statistika</span><span class="badge">HEMIS + LMS</span></div>
              <div class="item-title">Admin statistika va hisobotlar</div>
              <div class="item-meta">Fakultetlar, guruhlar, davomat va o‘rtacha ballar diagrammalari</div>
            </a>
            <a class="item-card accent-teal" href="${bp}/rector" style="text-decoration:none;color:inherit">
              <div class="item-top"><span class="badge badge-teal">80 daqiqalik audit</span><span class="badge badge-ok">Faol</span></div>
              <div class="item-title">Rektorat va dars nazorati</div>
              <div class="item-meta">Onlayn (≥5 daq) vs Offline darslar, jadval to‘qnashuvlari</div>
            </a>
            <a class="item-card accent-violet" href="${bp}/directory" style="text-decoration:none;color:inherit">
              <div class="item-top"><span class="badge badge-violet">Kadrlar</span><span class="badge">${ec.teachers} + ${ec.staff}</span></div>
              <div class="item-title">Xodimlar va o‘qituvchilar</div>
              <div class="item-meta">Barcha xodimlar ro‘yxati, online holati va dars yuklamasi</div>
            </a>
            <a class="item-card accent-ok" href="${bp}/manage" style="text-decoration:none;color:inherit">
              <div class="item-top"><span class="badge badge-ok">Import</span><span class="badge">.xlsx / HEMIS</span></div>
              <div class="item-title">Tuzilma, Excel import &amp; Jadval</div>
              <div class="item-meta">Fakultet, guruh, foydalanuvchi yaratish va jadval qo‘shish</div>
            </a>
            <a class="item-card accent-warn" href="${bp}/tasks" style="text-decoration:none;color:inherit">
              <div class="item-top"><span class="badge badge-warn">${esc(ec.tasks_open)} ochiq</span><span class="badge">Ijro</span></div>
              <div class="item-title">Xizmat topshiriqlari</div>
              <div class="item-meta">Rektorat va dekanat xodimlari uchun topshiriqlar nazorati</div>
            </a>
            <a class="item-card accent-err" href="${bp}/monitoring" style="text-decoration:none;color:inherit">
              <div class="item-top"><span class="badge badge-err">SFU &amp; Server</span><span class="badge">${sys.dbOk ? `${sys.dbLatencyMs}ms` : 'Xato'}</span></div>
              <div class="item-title">Texnik nazorat va xatolar</div>
              <div class="item-meta">CPU, RAM, Mediasoup SFU, Disk kvota va audit xatolari</div>
            </a>
          </div>
        </div>

        ${mayPreviewRole(user.actualRole, user.permissions.has('panel.switch')) ? `
        <div class="card">
          <div class="section-head"><div><h3>Namuna kabinetlariga tashrif</h3><p class="section-sub">Administrator sessiyasi o‘zgarmaydi; boshqa kabinetlar faqat sun’iy misollar bilan ochiladi.</p></div></div>
          <div class="filter-pills">${Object.entries(PANEL_DEMOS).map(([code, demo]) =>
            `<a class="pill" href="${bp}/panel-demo/${code}">${esc(demo.name)}</a>`).join('')}</div>
        </div>` : ''}

        <div class="grid grid-2">
          ${renderSvgBarChart('Fakultetlar bo‘yicha talabalar', a.byFaculty.map((f) => ({ label: f.name, value: f.students })))}
          <div class="card">
            <div class="section-head"><h3>So‘nggi tizim harakatlari (Audit)</h3><a class="btn btn-sm" href="${bp}/monitoring">To‘liq jurnal →</a></div>
            ${errRows.rows.length
              ? `<div class="table-wrap"><table>
                  <thead><tr><th>Hodisa</th><th>Bo‘lim</th><th>Vaqt</th></tr></thead>
                  <tbody>${errRows.rows.map((e) => `<tr><td><span class="badge ${e.action.includes('FAILED') || e.action.includes('ERROR') ? 'badge-err' : 'badge-blue'}">${esc(auditActionLabel(e.action))}</span></td><td>${esc(e.entity_type || 'tizim')}</td><td>${esc(fmtDate(e.created_at, true))}</td></tr>`).join('')}</tbody>
                </table></div>`
              : '<p style="color:var(--muted);margin:0">Hali qaydlar yo‘q.</p>'}
          </div>
        </div>
      `;
      reply.type('text/html; charset=utf-8');
      return renderAppShell({ user, activeKey: 'home', title: 'Superadmin / Admin Boshqaruvi', bodyHtml });
    }

    // Leadership dashboards use scoped, aggregate reports instead of shared personal-data cards.
    const leadershipHome = renderLeadershipHome(user);
    if (leadershipHome !== null) {
      reply.type('text/html; charset=utf-8');
      return leadershipHome;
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
    const todayWd = localTodayWeekday();
    const roomScope = liveScope(user);
    const [todayRooms, nextSchedules, announcements, hp, gpa, recentGrades, openTasks] = await Promise.all([
      query<{ id: string; title: string; room_code: string; status: string; host_name: string }>(
        `SELECT lr.id, lr.title, lr.room_code, lr.status, u.full_name AS host_name
         FROM live_rooms lr JOIN users u ON u.id = lr.host_user_id
         LEFT JOIN lessons l ON l.id=lr.lesson_id
         WHERE lr.status = 'active' AND ($1::boolean OR lr.host_user_id=$2 OR lr.group_id=$3)
           AND (lr.schedule_id IS NULL OR (l.scheduled_start_at<=NOW() AND l.scheduled_end_at>NOW()))
         ORDER BY lr.started_at DESC LIMIT 6`, [roomScope.all, roomScope.userId, roomScope.group]
      ),
      query<{
        id: number; weekday: number; start_time: string; end_time: string; subject_name: string;
        room: string; group_name: string; lesson_type: string; active_room_id: string | null; exec_mode: string | null;
      }>(
        `SELECT s.id, s.weekday, to_char(s.start_time,'HH24:MI') AS start_time, to_char(s.end_time,'HH24:MI') AS end_time,
                sub.name AS subject_name, s.room, g.name AS group_name, s.lesson_type,
                CASE WHEN l_today.scheduled_start_at<=NOW() AND l_today.scheduled_end_at>NOW() THEN lr_act.id END AS active_room_id,
                l_today.execution_mode AS exec_mode
         FROM schedules s
         JOIN subjects sub ON sub.id = s.subject_id
         JOIN groups g ON g.id = s.group_id
         LEFT JOIN live_rooms lr_act ON lr_act.schedule_id = s.id AND lr_act.status = 'active'
         LEFT JOIN lessons l_today ON l_today.schedule_id = s.id AND l_today.lesson_date = CURRENT_DATE
         WHERE s.is_active = TRUE
           AND ($1::bigint IS NULL OR s.group_id = $1)
           AND ($2::bigint IS NULL OR s.teacher_id = $2)
         ORDER BY (s.weekday = $3) DESC, s.weekday, s.start_time LIMIT 14`,
        [role === 'talaba' ? user.groupId ?? 0 : null, role === 'oqituvchi' ? user.teacherId ?? 0 : null, todayWd]
      ),
      query<{ title: string; body: string; created_at: Date }>(
        'SELECT title, body, created_at FROM announcements WHERE NOT is_task ORDER BY is_pinned DESC, created_at DESC LIMIT 4'
      ),
      role === 'talaba'
        ? query<{ student_id_number: string; faculty_name: string; specialty_name: string; group_name: string; course_label: string; education_form: string; academic_status: string }>(
            'SELECT student_id_number, faculty_name, specialty_name, group_name, course_label, education_form, academic_status FROM hemis_profiles WHERE user_id = $1 LIMIT 1',
            [user.id]
          )
        : Promise.resolve({ rows: [] }),
      role === 'talaba' && user.studentId
        ? computeStudentGpaSummary(user.studentId).catch(() => null)
        : Promise.resolve(null),
      role === 'talaba' && user.studentId
        ? query<{ subject_name: string; score: string; max_score: string; control_type: string; graded_at: Date | null }>(
            `SELECT sub.name AS subject_name, gr.score::text, gr.max_score::text, gr.control_type, gr.graded_at
             FROM grades gr JOIN subjects sub ON sub.id = gr.subject_id
             WHERE gr.student_id = $1
             ORDER BY COALESCE(gr.graded_at, gr.created_at) DESC, gr.id DESC LIMIT 6`,
            [user.studentId]
          )
        : Promise.resolve({ rows: [] }),
      role === 'talaba'
        ? query<{ id: number; title: string; subject_name: string; due_at: Date | null; source: string }>(
            `SELECT a.id, a.title, sub.name AS subject_name, a.due_at, a.source
             FROM assignments a JOIN subjects sub ON sub.id = a.subject_id
             WHERE a.is_published = TRUE AND ($1::bigint IS NULL OR a.group_id IS NULL OR a.group_id = $1)
             ORDER BY a.due_at ASC NULLS LAST, a.id DESC LIMIT 5`,
            [user.groupId ?? null]
          )
        : Promise.resolve({ rows: [] })
    ]);

    const p = hp.rows[0];
    const todayOnlySchedules = nextSchedules.rows.filter((s) => s.weekday === todayWd);

    const toMins = (hhmm: string) => {
      const [h, m] = hhmm.split(':').map(Number);
      return (h || 0) * 60 + (m || 0);
    };
    const nowM = toMins(localNowHHMM());
    const runningLesson = todayOnlySchedules.find((s) => nowM >= toMins(s.start_time) && nowM <= toMins(s.end_time));
    const upcomingLesson = todayOnlySchedules.find((s) => toMins(s.start_time) > nowM);
    const countdownBanner = runningLesson
      ? `<div class="alert alert-ok" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px">
          <span><span class="live-dot"></span><b>Hozir dars vaqti:</b> ${esc(runningLesson.subject_name)} (${esc(runningLesson.start_time)}–${esc(runningLesson.end_time)} · Xona: ${esc(runningLesson.room || 'Onlayn')})</span>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <a class="btn btn-sm" href="${bp}/classroom/${runningLesson.id}">🏫 Auditoriya</a>
            ${runningLesson.active_room_id ? `<a class="btn btn-sm btn-teal" href="${bp}/room/${esc(runningLesson.active_room_id)}">Jonli xonaga kirish →</a>` : ''}
          </div>
        </div>`
      : upcomingLesson
      ? `<div class="card" style="background:linear-gradient(90deg,var(--warn-soft),var(--surface));border-left:4px solid var(--warn);display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;padding:12px 16px">
          <span>⏱ <b>Keyingi dars ${toMins(upcomingLesson.start_time) - nowM} daqiqadan so‘ng:</b> ${esc(upcomingLesson.subject_name)} (${esc(upcomingLesson.start_time)}–${esc(upcomingLesson.end_time)} · Xona: ${esc(upcomingLesson.room || 'Onlayn')})</span>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <a class="btn btn-sm" href="${bp}/classroom/${upcomingLesson.id}">🏫 Auditoriya</a>
            ${upcomingLesson.active_room_id ? `<a class="btn btn-sm btn-teal" href="${bp}/room/${esc(upcomingLesson.active_room_id)}">Dars xonasi →</a>` : ''}
          </div>
        </div>`
      : '';

    const bodyHtml = `
      <div class="hero-banner">
        <div>
          <b style="font-size:16px">${esc(user.fullName)}</b>
          <div style="color:var(--muted);font-size:13px;margin-top:2px">
            ${p ? `${esc(p.faculty_name || 'QDTU')} · <b>${esc(p.group_name)}</b> · ${esc(p.course_label || '')} (${esc(p.education_form || '')})` : esc(roleLabel(role))}
          </div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <a class="btn btn-sm btn-primary" href="${bp}/subjects">▤ Mening fanlarim</a>
          <a class="btn btn-sm btn-teal" href="${bp}/live">◉ Jonli darslar</a>
          <a class="btn btn-sm" href="${bp}/schedule">▦ Dars jadvali</a>
          <a class="btn btn-sm" href="${bp}/grades">★ Baholar</a>
        </div>
      </div>
      ${countdownBanner}

      <div class="grid grid-4" style="margin-bottom:14px">
        <div class="kpi blue"><div class="kpi-val">${todayRooms.rows.length}</div><div class="kpi-lbl">Hozirgi faol jonli darslar</div></div>
        <div class="kpi teal"><div class="kpi-val">${todayOnlySchedules.length} / ${nextSchedules.rows.length}</div><div class="kpi-lbl">Bugungi darslar / Yaqin darslar</div></div>
        <div class="kpi violet"><div class="kpi-val">${esc(p?.group_name || roleLabel(role))}</div><div class="kpi-lbl">${p ? `Talaba ID: ${esc(p.student_id_number)}` : 'Platforma roli'}</div></div>
        ${gpa ? `<div class="kpi ok"><div class="kpi-val">${gpa.gpa5.toFixed(2)} / 5.0</div><div class="kpi-lbl">Joriy GPA · O‘zlashtirish ${gpa.avgPercent}% (${gpa.totalGrades} baho)</div></div>` : ''}
      </div>

      ${role === 'oqituvchi' ? `<div class="card" style="display:flex;gap:8px;flex-wrap:wrap">
        <a class="btn btn-primary" href="${bp}/live">Jonli dars boshlash</a>
        <a class="btn btn-teal" href="${bp}/courses">Topshiriq yaratish va baholash</a>
        <a class="btn" href="${bp}/exams">Test yaratish</a>
        <a class="btn" href="${bp}/grades">Elektron jurnalda baho qo‘yish</a>
        <a class="btn" href="${bp}/attendance">Davomat belgilash</a>
      </div>` : ''}

      <div class="grid grid-2">
        <div class="card">
          <div class="section-head">
            <h3>Bugungi darslar (${esc(WEEKDAYS[todayWd] || 'Bugun')})</h3>
            <a class="btn btn-sm" href="${bp}/schedule">To‘liq jadval →</a>
          </div>
          ${todayOnlySchedules.length
            ? todayOnlySchedules.map((s) => `<div class="lesson-slot" style="padding:10px 4px">
                <div style="display:flex;gap:10px;align-items:center">
                  <div class="lesson-time">${esc(s.start_time)}–${esc(s.end_time)}</div>
                  <div>
                    <b>${esc(s.subject_name)}</b> ${lessonTypeBadge(s.lesson_type)}
                    <div class="item-meta"><span>Xona: ${esc(s.room || 'Onlayn')}</span> · <span>Guruh: ${esc(s.group_name)}</span></div>
                  </div>
                </div>
                <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
                  <a class="btn btn-sm" href="${bp}/classroom/${s.id}">🏫 Auditoriya</a>
                  ${s.active_room_id ? `<a class="btn btn-sm btn-teal" href="${bp}/room/${esc(s.active_room_id)}">Kirish</a>` : execStatusBadge(s.exec_mode)}
                </div>
              </div>`).join('')
            : '<p style="color:var(--muted);margin:0">Bugun jadval bo‘yicha dars qo‘yilmagan.</p>'}
        </div>

        <div class="card">
          <div class="section-head">
            <h3>Faol jonli xonalar</h3>
            <a class="btn btn-sm" href="${bp}/live">Barchasi →</a>
          </div>
          ${todayRooms.rows.length
            ? todayRooms.rows.map((r) => `<div class="lesson-slot" style="padding:10px 4px">
                <div><b>${esc(r.title)}</b><div class="item-meta"><span>${esc(r.host_name)}</span> · <code>${esc(r.room_code)}</code></div></div>
                <a class="btn btn-sm btn-teal" href="${bp}/room/${esc(r.id)}">Darsga kirish</a>
              </div>`).join('')
            : '<p style="color:var(--muted);margin:0">Hozircha faol jonli dars yo‘q. Rejalashtirilgan darslar “Jonli darslar” bo‘limida turadi.</p>'}
        </div>
      </div>

      ${role === 'talaba' ? `<div class="grid grid-2">
        <div class="card">
          <div class="section-head"><h3>So‘nggi baholar</h3><a class="btn btn-sm" href="${bp}/grades">Batafsil →</a></div>
          ${recentGrades.rows.length
            ? `<div class="grade-chips">${recentGrades.rows.map((g) => {
                const sc = Number(g.score); const mx = Math.max(1, Number(g.max_score));
                const pct = Math.round((sc / mx) * 100);
                const cls = pct >= 85 ? 'g5' : pct >= 70 ? 'g4' : pct >= 55 ? 'g3' : 'g2';
                return `<div class="grade-chip ${cls}"><b>${esc(g.score)}/${esc(g.max_score)}</b> · <small>${esc(g.subject_name.slice(0, 22))}</small><br><small style="color:var(--muted)">${esc(controlTypeLabel(g.control_type))} · ${g.graded_at ? esc(fmtDate(g.graded_at)) : 'HEMIS'}</small></div>`;
              }).join('')}</div>`
            : '<p style="color:var(--muted);margin:0">Hozircha baholar sinxronlanmagan.</p>'}
        </div>
        <div class="card">
          <div class="section-head"><h3>Faol topshiriqlar</h3><a class="btn btn-sm" href="${bp}/courses">Topshirish →</a></div>
          ${openTasks.rows.length
            ? openTasks.rows.map((t) => `<div class="lesson-slot" style="padding:8px 2px">
                <div><b>${esc(t.subject_name)}</b> — ${esc(t.title)}<div class="item-meta">${t.source === 'hemis' ? '<span class="badge badge-teal">HEMIS</span>' : ''} ${t.due_at ? `Muddat: ${esc(fmtDate(t.due_at))}` : ''}</div></div>
                <a class="btn btn-sm" href="${bp}/courses">Ochish</a>
              </div>`).join('')
            : '<p style="color:var(--muted);margin:0">Hozircha faol topshiriqlar topilmadi.</p>'}
        </div>
      </div>` : ''}

      ${announcements.rows.length ? `<div class="card">
        <div class="section-head"><h3>So‘nggi e’lonlar</h3><a class="btn btn-sm" href="${bp}/communications">Barchasi →</a></div>
        ${announcements.rows.map((a) => `<div class="lesson-slot" style="padding:8px 2px"><div><b>${esc(a.title)}</b><p style="margin:3px 0 0;color:var(--muted)">${esc(a.body)}</p></div></div>`).join('')}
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
    const scope = panelScheduleScope(user);
    if (!scope) return reply.code(403).send('Jadvalni ko‘rishga ruxsat yo‘q.');
    await syncAutoLessonsAndLifecycle().catch(() => {});
    const scheduleParams: unknown[] = [];
    const schedulePredicate = panelScheduleSql(scope, false, scheduleParams);
    const qObj = (req.query || {}) as { day?: string };
    const todayWd = localTodayWeekday();
    const dayFilter = String(qObj.day || 'all').toLowerCase();

    const rows = await query<{
      schedule_id: number; weekday: number; start_time: string; end_time: string; subject_name: string;
      group_name: string; teacher_name: string; sub_teacher_name: string | null; room: string; lesson_type: string; delivery_mode: string;
      active_room_id: string | null; exec_mode: string | null; teacher_secs: number;
    }>(
      `SELECT s.id AS schedule_id, s.weekday, to_char(s.start_time,'HH24:MI') AS start_time, to_char(s.end_time,'HH24:MI') AS end_time,
              sub.name AS subject_name, g.name AS group_name, u.full_name AS teacher_name,
              usub.full_name AS sub_teacher_name,
              s.room, s.lesson_type, s.delivery_mode,
              CASE WHEN l_today.scheduled_start_at<=NOW() AND l_today.scheduled_end_at>NOW() THEN lr_act.id END AS active_room_id,
              l_today.execution_mode AS exec_mode,
              COALESCE(l_today.teacher_active_seconds, 0) AS teacher_secs
       FROM schedules s
       JOIN subjects sub ON sub.id = s.subject_id
       JOIN groups g ON g.id = s.group_id
       JOIN teachers t ON t.id = s.teacher_id
       JOIN users u ON u.id = t.user_id
       LEFT JOIN schedule_substitutions ssub ON ssub.schedule_id = s.id AND ssub.sub_date = CURRENT_DATE
       LEFT JOIN teachers tsub ON tsub.id = ssub.substitute_teacher_id
       LEFT JOIN users usub ON usub.id = tsub.user_id
       LEFT JOIN live_rooms lr_act ON lr_act.schedule_id = s.id AND lr_act.status = 'active'
       LEFT JOIN lessons l_today ON l_today.schedule_id = s.id AND l_today.lesson_date = CURRENT_DATE
       WHERE s.is_active = TRUE
         AND ${schedulePredicate}
       ORDER BY s.weekday, s.start_time LIMIT 250`,
      scheduleParams
    );

    const byDay = new Map<number, typeof rows.rows>();
    for (const r of rows.rows) {
      const list = byDay.get(r.weekday) || [];
      list.push(r);
      byDay.set(r.weekday, list);
    }

    const filterDayNum = dayFilter === 'today' ? todayWd : Number(dayFilter);
    const visibleDays = [1, 2, 3, 4, 5, 6, 7].filter((wd) => {
      if (!byDay.has(wd)) return false;
      if (dayFilter === 'all' || !dayFilter) return true;
      return wd === filterDayNum;
    });

    const todayLessons = byDay.get(todayWd) || [];
    const pillsHtml = `<div class="filter-pills">
      <a class="pill ${dayFilter === 'all' ? 'is-active' : ''}" href="${bp}/schedule?day=all">Haftalik (${rows.rows.length})</a>
      <a class="pill ${dayFilter === 'today' ? 'is-active' : ''}" href="${bp}/schedule?day=today">Bugun · ${esc(WEEKDAYS[todayWd] || 'Bugun')} (${todayLessons.length})</a>
      ${[1, 2, 3, 4, 5, 6].filter((wd) => byDay.has(wd)).map((wd) => `<a class="pill ${filterDayNum === wd && dayFilter !== 'today' && dayFilter !== 'history' ? 'is-active' : ''}" href="${bp}/schedule?day=${wd}">${esc(WEEKDAYS[wd])} (${byDay.get(wd)!.length})</a>`).join('')}
      <a class="pill ${dayFilter === 'history' ? 'is-active' : ''}" href="${bp}/schedule?day=history">📜 O‘tgan darslar tarixi</a>
    </div>`;

    let historyHtml = '';
    if (dayFilter === 'history') {
      const historyParams: unknown[] = [user.primaryRole === 'talaba' ? scopeId(user.studentId) ?? 0 : 0];
      const historyPredicate = panelScheduleSql(scope, true, historyParams);
      const histRes = await query<{
        lesson_date: Date; schedule_id: number | null; topic: string; execution_mode: string;
        teacher_active_seconds: number; subject_name: string; group_name: string; teacher_name: string;
        start_hhmm: string | null; my_att_status: string | null;
      }>(
        `SELECT l.lesson_date, l.schedule_id, l.topic, l.execution_mode, l.teacher_active_seconds,
                sub.name AS subject_name, g.name AS group_name, u.full_name AS teacher_name,
                to_char(sc.start_time, 'HH24:MI') AS start_hhmm,
                (SELECT a.status FROM attendance a
                 WHERE a.student_id = $1 AND a.attendance_date = l.lesson_date
                   AND (a.lesson_id = l.id OR a.schedule_id = l.schedule_id OR a.subject_id = l.subject_id)
                 LIMIT 1) AS my_att_status
         FROM lessons l
         JOIN subjects sub ON sub.id = l.subject_id
         JOIN groups g ON g.id = l.group_id
         JOIN teachers t ON t.id = l.teacher_id
         JOIN users u ON u.id = t.user_id
         LEFT JOIN schedules sc ON sc.id = l.schedule_id
         WHERE l.lesson_date < CURRENT_DATE
           AND ${historyPredicate}
         ORDER BY l.lesson_date DESC, sc.start_time ASC NULLS LAST
         LIMIT 180`,
        historyParams
      );
      historyHtml = `<div class="card">
        <div class="section-head">
          <div><h3>Semestr davomidagi barcha o‘tilgan darslar tarixi (${histRes.rows.length})</h3><p class="section-sub">Platformadan avvalgi sanalar ham HEMIS jadvali va davomati asosida tiklangan</p></div>
        </div>
        <div class="table-wrap"><table>
          <thead><tr><th>Sana</th><th>Vaqt</th><th>Fan</th><th>O‘qituvchi</th><th>Holati (80 daq)</th>${user.studentId ? '<th>Davomatim</th>' : ''}<th>Auditoriya</th></tr></thead>
          <tbody>${histRes.rows.map((h) => {
            const dStr = fmtDate(h.lesson_date);
            return `<tr>
              <td><b>${esc(dStr)}</b></td>
              <td>${esc(h.start_hhmm || '—')}</td>
              <td><b>${esc(h.subject_name)}</b>${h.topic && h.topic !== h.subject_name ? `<br><small style="color:var(--muted)">${esc(h.topic)}</small>` : ''}</td>
              <td>${esc(h.teacher_name)}</td>
              <td>${execStatusBadge(h.execution_mode, h.teacher_active_seconds)}</td>
              ${user.studentId ? `<td>${h.my_att_status ? attendanceStatusBadge(h.my_att_status) : '<span class="badge badge-ok">Qatnashgan (NB yo‘q)</span>'}</td>` : ''}
              <td>${h.schedule_id ? `<a class="btn btn-sm" href="${bp}/classroom/${h.schedule_id}?date=${esc(dStr)}">🏫 Ochish</a>` : '—'}</td>
            </tr>`;
          }).join('') || '<tr><td colspan="7">Tarixiy darslar topilmadi.</td></tr>'}</tbody>
        </table></div>
      </div>`;
    }

    const renderLessonSlot = (r: (typeof rows.rows)[number], isToday: boolean) => `<div class="lesson-slot">
      <div style="display:flex;gap:10px;align-items:flex-start;min-width:0">
        <div class="lesson-time">${esc(r.start_time)}–${esc(r.end_time)}</div>
        <div style="min-width:0">
          <div style="font-weight:700;font-size:14px">${esc(r.subject_name)}</div>
          <div class="item-meta" style="margin-top:3px">
            ${lessonTypeBadge(r.lesson_type)}
            <span class="badge">${esc(r.group_name)}</span>
            ${r.room ? `<span class="badge">Xona: ${esc(r.room)}</span>` : ''}
          </div>
          <div style="font-size:12px;color:var(--muted);margin-top:3px">O‘qituvchi: ${r.sub_teacher_name && isToday ? `<b>${esc(r.sub_teacher_name)}</b> <span class="badge badge-warn">Almashtirilgan</span>` : esc(r.teacher_name)}</div>
        </div>
      </div>
      <div style="display:flex;flex-direction:column;align-items:flex-end;gap:5px;flex-shrink:0">
        <div style="display:flex;gap:5px;flex-wrap:wrap">
          <a class="btn btn-sm" href="${bp}/classroom/${r.schedule_id}" title="Offlayn auditoriya viktorina, savol devori va PIN davomat">🏫 Auditoriya</a>
          ${r.active_room_id ? `<a class="btn btn-sm btn-teal" href="${bp}/room/${esc(r.active_room_id)}">Dars xonasi</a>` : ''}
        </div>
        ${isToday ? execStatusBadge(r.exec_mode, r.teacher_secs) : ''}
      </div>
    </div>`;

    const daysHtml = visibleDays.length
      ? `<div class="day-grid">
          ${visibleDays.map((wd) => {
            const list = byDay.get(wd) || [];
            const isToday = wd === todayWd;
            return `<div class="day-card ${isToday ? 'is-today' : ''}">
              <div class="day-card-head">
                <span>${isToday ? '◉ ' : ''}${esc(WEEKDAYS[wd] || `Kun ${wd}`)}${isToday ? ' (Bugun)' : ''}</span>
                <span class="badge ${isToday ? 'badge-teal' : ''}">${list.length} ta para</span>
              </div>
              ${list.map((r) => renderLessonSlot(r, isToday)).join('')}
            </div>`;
          }).join('')}
        </div>`
      : '<div class="card"><p style="color:var(--muted);margin:0">Tanlangan kun uchun dars jadvali topilmadi.</p></div>';

    const bodyHtml = `
      <div class="hero-banner">
        <div>
          <h2 style="margin:0;font-size:17px">Haftalik dars jadvali va 80 daqiqalik jonli xonalar</h2>
          <p class="section-sub">Bugungi darslar avtomatik ravishda 80 daqiqalik jonli xona sifatida ochiladi; o‘qituvchi 5+ daqiqa kirsa “Onlayn o‘tildi”, aks holda “Offline o‘tilgan” deb qayd etiladi.</p>
        </div>
        <a class="btn btn-sm btn-primary" href="${bp}/live">Bugungi jonli darslar →</a>
      </div>
      ${pillsHtml}
      ${dayFilter === 'history' ? historyHtml : daysHtml}`;

    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'schedule', title: 'Dars jadvali', bodyHtml });
  });

  // ---- Live Rooms List & Create ----
  app.get('/live', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const scope = liveScope(user);
    const now = Date.now();
    const qObj = (req.query || {}) as { status?: string };
    const statusFilter = String(qObj.status || 'all').toLowerCase();

    const [rooms, subjects, groups] = await Promise.all([
      query<LiveRoomAccess & {
        id: string; title: string; room_code: string; mode: string; status: string;
        host_name: string; active_cnt: string; exec_mode: string | null; teacher_secs: number; start_hhmm: string | null;
      }>(
        `SELECT lr.id, lr.title, lr.room_code, lr.mode, lr.status, lr.host_user_id, lr.group_id, lr.schedule_id, u.full_name AS host_name,
                l.scheduled_start_at, l.scheduled_end_at,
                (SELECT COUNT(*)::text FROM live_room_sessions lrs WHERE lrs.room_id = lr.id AND lrs.left_at IS NULL) AS active_cnt,
                l.execution_mode AS exec_mode,
                COALESCE(lr.teacher_active_seconds, 0) AS teacher_secs,
                to_char(sc.start_time, 'HH24:MI') AS start_hhmm
         FROM live_rooms lr
         JOIN users u ON u.id = lr.host_user_id
         LEFT JOIN lessons l ON l.id = lr.lesson_id
         LEFT JOIN schedules sc ON sc.id = lr.schedule_id
         WHERE ($1::boolean OR lr.host_user_id = $2 OR lr.group_id = $3)
           AND ((lr.schedule_id IS NULL AND (lr.status='active' OR lr.created_at >= NOW()-INTERVAL '12 hours'))
                OR l.lesson_date = (NOW() AT TIME ZONE 'Asia/Tashkent')::date)
         ORDER BY (lr.status = 'active') DESC, l.scheduled_start_at ASC NULLS LAST, lr.created_at DESC
         LIMIT 160`, [scope.all, scope.userId, scope.group]
      ),
      user.permissions.has('live.host') ? query<{ id: number; name: string }>('SELECT id, name FROM subjects WHERE is_active = TRUE ORDER BY name') : Promise.resolve({ rows: [] }),
      user.permissions.has('live.host') ? query<{ id: number; name: string }>('SELECT id, name FROM groups WHERE is_active = TRUE ORDER BY name') : Promise.resolve({ rows: [] })
    ]);

    const visible = rooms.rows.filter((r) => maySeeLiveRoom(user, r));
    const phase = (r: LiveRoomAccess) => livePhase(r, now);
    const filtered = visible.filter((r) => {
      if (statusFilter === 'active') return ['active','ready'].includes(phase(r));
      if (statusFilter === 'waiting') return phase(r) === 'waiting';
      if (statusFilter === 'ended') return phase(r) === 'ended';
      return true;
    });

    const accentFor = (r: { status: string; exec_mode: string | null }) => {
      if (r.status === 'active' || r.exec_mode === 'online_held') return 'accent-ok';
      if (r.exec_mode === 'test_short') return 'accent-warn';
      if (r.status === 'waiting') return 'accent-teal';
      return 'accent-blue';
    };

    const createForm = user.permissions.has('live.host')
      ? `<div class="card">
          <div class="section-head"><h3>Qo‘shimcha jonli dars xonasini ochish</h3></div>
          <form method="post" action="${bp}/live/create-form" class="grid grid-4">
            <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
            <div><label>Dars mavzusi</label><input type="text" name="title" required placeholder="Masalan: 1-ma’ruza · Algoritmlar"></div>
            <div><label>Fan</label><select name="subjectId"><option value="">— Ixtiyoriy —</option>${subjects.rows.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></div>
            <div><label>Guruh</label><select name="groupId"><option value="">— Barcha —</option>${groups.rows.map((g) => `<option value="${g.id}">${esc(g.name)}</option>`).join('')}</select></div>
            <div style="display:flex;align-items:flex-end"><button type="submit" class="btn btn-primary btn-block">Xonani boshlash</button></div>
          </form>
        </div>`
      : '';

    const activeCnt = visible.filter((r) => ['active','ready'].includes(phase(r))).length;
    const waitCnt = visible.filter((r) => phase(r) === 'waiting').length;
    const endCnt = visible.filter((r) => phase(r) === 'ended').length;

    const transitions = visible.flatMap((room) => [room.scheduled_start_at, room.scheduled_end_at])
      .map((value) => value ? new Date(value).getTime() : NaN)
      .filter((ms) => Number.isFinite(ms) && ms > now);
    const teacherWaiting = visible.some((r) => phase(r) === 'ready' && !isLiveRoomHost(user, r));
    const refreshAfter = Math.max(1000, Math.min(teacherWaiting ? 25_000 : 1_800_000, ...transitions.map((ms) => ms - now)));
    const bodyHtml = `${createForm}
      <div id="liveHub" data-refresh-after="${refreshAfter}" class="hero-banner">
        <div>
          <h2 style="margin:0;font-size:17px">Bugungi jonli darslar</h2>
          <p class="section-sub">Xona jadval vaqti kelganda ochiladi. Talabalar o‘qituvchi kirganidan keyin qo‘shiladi. Uchrashuv ochilmaguncha video va mikrofon ulanmaydi.</p>
        </div>
      </div>
      <div class="filter-pills">
        <a class="pill ${statusFilter === 'all' ? 'is-active' : ''}" href="${bp}/live?status=all">Barchasi (${visible.length})</a>
        <a class="pill ${statusFilter === 'active' ? 'is-active' : ''}" href="${bp}/live?status=active">Dars vaqti (${activeCnt})</a>
        <a class="pill ${statusFilter === 'waiting' ? 'is-active' : ''}" href="${bp}/live?status=waiting">Rejada (${waitCnt})</a>
        <a class="pill ${statusFilter === 'ended' ? 'is-active' : ''}" href="${bp}/live?status=ended">Yakunlangan (${endCnt})</a>
      </div>
      ${filtered.length
        ? `<div class="item-grid">
            ${filtered.map((r) => `<div class="item-card ${accentFor(r)}">
              <div class="item-top">
                <div class="item-title">${esc(r.title)}</div>
                ${execStatusBadge(r.exec_mode || (r.status === 'active' ? 'live_active' : null), r.teacher_secs)}
              </div>
              <div class="item-meta">
                ${r.start_hhmm ? `<span class="badge badge-blue">${esc(r.start_hhmm)} · 80 daq</span>` : '<span class="badge">80 daq</span>'}
                <code>${esc(r.room_code)}</code>
              </div>
              <div style="font-size:13px;color:var(--muted)">O‘qituvchi: <b>${esc(r.host_name)}</b></div>
              <div class="item-foot">
                <span class="badge">Qatnashchilar: ${esc(r.active_cnt)}</span>
                ${mayJoinLiveRoom(user, r, now)
                  ? `<a class="btn btn-sm btn-primary" href="${bp}/room/${esc(r.id)}">${phase(r) === 'ready' ? 'Darsni boshlash' : 'Darsga kirish'} →</a>`
                  : `<span class="badge">${phase(r) === 'ready' ? 'O‘qituvchi kutilmoqda' : phase(r) === 'waiting' ? 'Jadvaldagi vaqtni kuting' : phase(r) === 'ended' ? 'Yakunlangan' : 'Hozircha yopiq'}</span>`}
              </div>
            </div>`).join('')}
          </div>`
        : '<div class="card"><p style="color:var(--muted);margin:0">Ushbu filtr bo‘yicha jonli xonalar topilmadi.</p></div>'}`;

    const refreshScript = `<script src="${bp}/public/js/live-hub.js" defer></script>`;
    reply.header('Cache-Control', 'private, no-store');
    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'live', title: 'Jonli darslar', bodyHtml: bodyHtml + refreshScript });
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

  app.get<{ Params: { id: string } }>('/room/:id/board-live', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(req.params.id)) return reply.code(404).send('Dars topilmadi.');
    const board = await query("SELECT 1 FROM live_rooms WHERE id = $1 AND host_user_id = $2 AND status IN ('waiting','active') LIMIT 1", [req.params.id,user.id]);
    if (!board.rows.length) return reply.code(403).send('Doskani faqat shu darsning o‘qituvchisi ochishi mumkin.');
    sandboxLabHeaders(reply);
    reply.type('text/html; charset=utf-8');
    return `<!doctype html><html lang="uz"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <title>Jonli dars doskasi</title><link rel="stylesheet" href="${esc(bp)}/public/css/app.css">
      <style>body{margin:0;padding:.45rem;background:#fff;color:#172554;min-height:0}.lecture-whiteboard{margin:0;font-size:14px}.lecture-whiteboard [data-board-surface]{max-height:calc(100vh - 8rem)}.lecture-board-controls{row-gap:.2rem!important}</style>
      </head><body>${renderLectureWhiteboard(bp)}</body></html>`;
  });

  // ---- Live Classroom View (WebRTC SFU + Legacy Broadcast Fallback) ----
  app.get<{ Params: { id: string } }>('/room/:id', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;

    const room = await loadLiveRoom(req.params.id);
    if (!room || !maySeeLiveRoom(user, room)) return reply.code(404).send('Jonli dars xonasi topilmadi');
    if (!mayJoinLiveRoom(user, room)) return reply.redirect(`${bp}/live`);
    const isHost = isLiveRoomHost(user, room);
    const mayShareTools = isHost;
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
      <div id="webrtcRoomRoot" class="room-shell"
           data-room-id="${esc(room.id)}"
           data-ws-url="${esc(wsUrl)}"
           data-base-path="${esc(bp)}"
           data-csrf="${esc(user.csrfToken)}"
           data-is-host="${isHost ? '1' : '0'}"
           data-user-id="${user.id}"
           data-user-name="${esc(user.fullName)}">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:8px">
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
            <div id="stageSlideBox" class="stage-slide-box hidden">
              <img id="stageSlideImg" alt="O‘qituvchi slaydi yoki doska" src="">
            </div>
            <div class="audio-only-notice">🎧 <b>Faqat audio rejim yoqilgan</b> — video o‘chirilgan, internet trafigi minimal darajada sarflanmoqda.</div>
            <div id="stageVideos" class="stage-videos"></div>
            <div id="stageRosterGrid" class="stage-roster-grid"></div>
            ${isHost ? `<div id="slideBoardBar" class="slide-board-bar hidden">
              <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;margin-bottom:8px">
                <b style="font-size:13px">Yengil Slayd va Doska (2G/3G uchun mos)</b>
                <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
                  <input type="file" id="slideUploadInput" accept="image/*" style="width:auto;font-size:12px;background:#0f172a;color:#fff;border-color:#334155">
                  <button type="button" id="btnWbClear" class="btn btn-sm">Tozalash</button>
                  <button type="button" id="btnWbSend" class="btn btn-sm btn-teal">Doskani yuborish →</button>
                  <button type="button" id="btnSlideClearRemote" class="btn btn-sm btn-danger">Slaydni yopish</button>
                </div>
              </div>
              <canvas id="slideCanvas" width="760" height="320"></canvas>
            </div>` : ''}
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
              ${mayShareTools ? '<button type="button" id="btnRoomLab" class="ico-btn">⚗ LAB</button><button type="button" id="btnRoomBoard" class="ico-btn">✎ Jonli doska</button>' : ''}
              ${isHost ? '<button type="button" id="btnScreen" class="ico-btn" title="Ekran ulashish (PiP bilan)">🖥 Ekran</button><button type="button" id="btnSlideMode" class="ico-btn" title="Slayd / Doska ulashish (kam trafik)">📑 Slayd / Doska</button>' : ''}
              ${isHost ? '<button type="button" id="btnMuteAll" class="ico-btn" title="Talabalar mikrofonini o‘chirish">🔇 Hammani o‘chir</button>' : '<button type="button" id="btnHand" class="ico-btn" title="Qo‘l ko‘tarish">✋ Qo‘l</button>'}
              <button type="button" id="btnAudioOnly" class="ico-btn" title="Videoni yashirib faqat audio rejimiga o‘tish">🎧 Audio rejim</button>
              <button type="button" id="btnMuteSpeaker" class="ico-btn" title="Yaqin qurilma rejimi: chiyillashni oldini olish uchun dinamikni o‘chirish">🔊 Ovoz</button>
              <button type="button" id="btnToggleOverlayChat" class="ico-btn" title="Chat oynasini ochish/yopish">💬 Chat</button>
              ${isHost ? '<button type="button" id="btnRecStart" class="ico-btn" title="Darsni yozib olish">⏺ Yozish</button><button type="button" id="btnRecStop" class="ico-btn" title="Yozuvni to‘xtatish">⏹ To‘xtat</button>' : ''}
              <button type="button" id="btnFullscreen" class="ico-btn" title="To‘liq ekran (Fullscreen)">⛶ To‘liq</button>
            </div>
          </div>

          <div class="room-side">
            <div class="card">
              <div class="section-head"><h3>Qatnashchilar</h3><span id="participantsRaisedBadge" class="badge badge-teal">0</span></div>
              <div id="participantsList" style="max-height:150px;overflow-y:auto"><small style="color:var(--muted)">Yuklanmoqda...</small></div>
            </div>
            <div class="card">
              <div class="section-head"><h3>Jonli davomat (Avto)</h3><a class="btn btn-sm" href="${bp}/attendance">Jurnal</a></div>
              <div id="roomAttendanceBox" style="max-height:96px;overflow-y:auto"><small style="color:var(--muted)">Yuklanmoqda...</small></div>
            </div>
            <div class="card card-chat">
              <div class="section-head"><h3>Chat va Savol-javob</h3></div>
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
      </div>${mayShareTools ? renderRoomLabTools(bp, room.id) : ''}`;

    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'live', title: room.title, bodyHtml });
  });

  app.post<{ Params: { id: string } }>('/room/:id/qa-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const room = await loadLiveRoom(req.params.id);
    if (!room || !mayJoinLiveRoom(user, room)) return reply.code(404).send('Xona topilmadi yoki hozir yopiq.');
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
    const room = await loadLiveRoom(req.params.id);
    if (!room || !isLiveRoomHost(user, room)) return reply.code(404).send('Xona topilmadi yoki hozir yopiq.');
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    await finalizeLiveRoom(req.params.id);
    return reply.redirect(`${bp}/live`);
  });

  // ---- Courses / Assignments ----
  app.get('/courses', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const learner = assessmentStudent(user, 'grades.view');
    const staff = assessmentStaff(user, 'grades.manage');
    if (!learner && !staff) return reply.code(403).send('Topshiriqlarni ko‘rishga ruxsat yo‘q.');
    const qObj = (req.query || {}) as { filter?: string; ok?: string; err?: string };
    const filter = String(qObj.filter || 'all').toLowerCase();

    const [assignments, subjects, groups, pendingSubs] = await Promise.all([
      query<{
        id: number; title: string; description: string; max_score: string; due_at: Date | null;
        source: string; subject_name: string; my_score: string | null; my_status: string | null; my_file_id: string | null;
      }>(
        `SELECT a.id, a.title, a.description, a.max_score::text, a.due_at, a.source, sub.name AS subject_name,
                s.score::text AS my_score, s.status AS my_status, s.file_id AS my_file_id
         FROM assignments a
         JOIN subjects sub ON sub.id = a.subject_id
         LEFT JOIN submissions s ON s.assignment_id = a.id AND s.student_id = $1
         WHERE (${studentAssessmentSql('a', '$2', '$1')})
           OR ($3::boolean AND ($4::boolean OR a.teacher_user_id = $2))
         ORDER BY a.due_at ASC NULLS LAST, a.created_at DESC LIMIT 80`,
        [learner, user.id, Boolean(staff), staff?.all ?? false]
      ),
      user.permissions.has('grades.manage') ? query<{ id: number; name: string }>('SELECT id, name FROM subjects ORDER BY name') : Promise.resolve({ rows: [] }),
      user.permissions.has('grades.manage') ? query<{ id: number; name: string }>('SELECT id, name FROM groups ORDER BY name') : Promise.resolve({ rows: [] }),
      staff
        ? query<{
            id: number; assignment_title: string; subject_name: string; student_name: string;
            content_text: string; file_id: string | null; status: string; score: string | null; max_score: string; submitted_at: Date;
          }>(
            `SELECT s.id, a.title AS assignment_title, sub.name AS subject_name, u.full_name AS student_name,
                    s.content_text, s.file_id, s.status, s.score::text, a.max_score::text, s.submitted_at
             FROM submissions s
             JOIN assignments a ON a.id = s.assignment_id
             JOIN subjects sub ON sub.id = a.subject_id
             JOIN students st ON st.id = s.student_id
             JOIN users u ON u.id = st.user_id
             WHERE $1::boolean OR a.teacher_user_id = $2
             ORDER BY (s.status = 'submitted') DESC, s.submitted_at DESC LIMIT 40`,
            [staff.all, staff.owner]
          )
        : Promise.resolve({ rows: [] })
    ]);

    const filtered = assignments.rows.filter((a) => {
      if (filter === 'pending') return !a.my_status;
      if (filter === 'submitted') return Boolean(a.my_status);
      if (filter === 'hemis') return a.source === 'hemis';
      return true;
    });

    const submittedCnt = assignments.rows.filter((a) => Boolean(a.my_status)).length;
    const pendingCnt = assignments.rows.length - submittedCnt;
    const hemisCnt = assignments.rows.filter((a) => a.source === 'hemis').length;

    const statusLabel = (s: string | null) => s === 'graded' ? 'Baholangan' : s === 'submitted' ? 'Topshirilgan' : 'Kutilmoqda';

    const bodyHtml = `${user.permissions.has('grades.manage') ? `<div class="card">
      <div class="section-head"><h3>Yangi topshiriq yaratish</h3></div>
      <form method="post" action="${bp}/courses/assignment-form" class="grid grid-3">
        <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
        <div><label>Fan</label><select name="subjectId" required>${subjects.rows.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></div>
        <div><label>Guruh</label><select name="groupId"><option value="">Barcha guruhlar</option>${groups.rows.map((g) => `<option value="${g.id}">${esc(g.name)}</option>`).join('')}</select></div>
        <div><label>Sarlavha</label><input type="text" name="title" required placeholder="Masalan: 1-amaliy ish"></div>
        <div style="grid-column:1/-1"><label>Tavsif va talablar</label><textarea name="description" rows="2"></textarea></div>
        <div><button type="submit" class="btn btn-primary">Topshiriqni saqlash</button></div>
      </form>
    </div>` : ''}

    <div class="grid grid-3" style="margin-bottom:14px">
      <div class="kpi blue"><div class="kpi-val">${assignments.rows.length}</div><div class="kpi-lbl">Jami faol topshiriqlar</div></div>
      <div class="kpi ok"><div class="kpi-val">${submittedCnt}</div><div class="kpi-lbl">Topshirilgan / Baholangan</div></div>
      <div class="kpi warn"><div class="kpi-val">${pendingCnt} · ${hemisCnt}</div><div class="kpi-lbl">Kutilayotgan · HEMIS dan kelgan</div></div>
    </div>

    <div class="filter-pills">
      <a class="pill ${filter === 'all' ? 'is-active' : ''}" href="${bp}/courses?filter=all">Barchasi (${assignments.rows.length})</a>
      <a class="pill ${filter === 'pending' ? 'is-active' : ''}" href="${bp}/courses?filter=pending">Topshirilmagan (${pendingCnt})</a>
      <a class="pill ${filter === 'submitted' ? 'is-active' : ''}" href="${bp}/courses?filter=submitted">Topshirilgan (${submittedCnt})</a>
      <a class="pill ${filter === 'hemis' ? 'is-active' : ''}" href="${bp}/courses?filter=hemis">HEMIS (${hemisCnt})</a>
    </div>

    ${filtered.length
      ? `<div class="item-grid" style="margin-bottom:14px">
          ${filtered.map((a) => {
            const accent = a.my_status === 'graded' ? 'accent-ok' : a.my_status === 'submitted' ? 'accent-blue' : a.source === 'hemis' ? 'accent-teal' : 'accent-warn';
            return `<div class="item-card ${accent}">
              <div class="item-top">
                <div>
                  <span class="badge badge-blue">${esc(a.subject_name)}</span>
                  ${a.source === 'hemis' ? '<span class="badge badge-teal">HEMIS</span>' : ''}
                </div>
                <span class="badge ${a.my_status === 'graded' ? 'badge-ok' : a.my_status === 'submitted' ? 'badge-blue' : 'badge-warn'}">${esc(statusLabel(a.my_status))}${a.my_score ? ` · ${esc(a.my_score)}` : ''}</span>
              </div>
              <div class="item-title">${esc(a.title)}</div>
              <p style="margin:0;color:var(--muted);font-size:13px">${esc(a.description || 'Tavsif kiritilmagan.')}</p>
              <div class="item-meta">
                <span>Maksimal ball: <b>${esc(a.max_score)}</b></span>
                ${a.due_at ? `<span>· Muddat: <b>${esc(fmtDate(a.due_at))}</b></span>` : ''}
              </div>
              ${a.my_file_id ? `<div style="display:flex;gap:6px;flex-wrap:wrap"><a class="btn btn-sm btn-teal" href="${bp}/files/${esc(a.my_file_id)}/view">👁 Faylni ochish</a><a class="btn btn-sm" href="${bp}/api/files/${esc(a.my_file_id)}?download=1">⬇ Yuklab olish</a></div>` : ''}
              ${user.studentId ? `<form method="post" action="${bp}/courses/submit-form/${a.id}" enctype="multipart/form-data" class="item-foot" style="display:grid;gap:6px">
                <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
                <input type="text" name="contentText" placeholder="Javob matni yoki izoh...">
                <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
                  <input type="file" name="file" style="flex:1;min-width:140px;font-size:12px">
                  <button type="submit" class="btn btn-sm btn-teal">Topshirish</button>
                </div>
              </form>` : ''}
            </div>`;
          }).join('')}
        </div>`
      : '<div class="card"><p style="color:var(--muted);margin:0">Topshiriqlar hozircha mavjud emas. Yangi HEMIS topshiriqlari sinxronlashganda shu yerda ko‘rinadi.</p></div>'}

    ${user.permissions.has('grades.manage') ? `<div class="card">
      <div class="section-head"><h3>Talabalar yuborgan javoblar va baholash (${pendingSubs.rows.length})</h3></div>
      ${pendingSubs.rows.length
        ? `<div class="table-wrap"><table>
            <thead><tr><th>Talaba</th><th>Fan / Topshiriq</th><th>Javob / Fayl</th><th>Sana</th><th>Baho qo‘yish</th></tr></thead>
            <tbody>${pendingSubs.rows.map((s) => `<tr>
              <td><b>${esc(s.student_name)}</b></td>
              <td>${esc(s.subject_name)}<br><small style="color:var(--muted)">${esc(s.assignment_title)}</small></td>
              <td>${esc(s.content_text || '—')} ${s.file_id ? `<br><a class="btn btn-sm btn-teal" href="${bp}/files/${esc(s.file_id)}/view">👁 Ochish</a> <a class="btn btn-sm" href="${bp}/api/files/${esc(s.file_id)}?download=1">⬇</a>` : ''}</td>
              <td>${esc(fmtDate(s.submitted_at, true))}</td>
              <td>
                <form method="post" action="${bp}/courses/grade-submission/${s.id}" style="display:flex;gap:5px;align-items:center;margin:0">
                  <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
                  <input type="number" name="score" step="0.5" min="0" max="${esc(s.max_score)}" value="${esc(s.score || '')}" placeholder="0-${esc(s.max_score)}" style="width:82px;padding:5px">
                  <button type="submit" class="btn btn-sm btn-primary">Saqlash</button>
                </form>
              </td>
            </tr>`).join('')}</tbody>
          </table></div>`
        : '<p style="color:var(--muted);margin:0">Hali topshirilgan ishlar yo‘q.</p>'}
    </div>` : ''}`;

    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'courses', title: 'Topshiriqlar', bodyHtml, flash: { ok: qObj.ok, err: qObj.err } });
  });

  app.post<{ Params: { subId: string } }>('/courses/grade-submission/:subId', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    const staff = assessmentStaff(user, 'grades.manage');
    if (!staff) return reply.code(403).send('Ruxsat yo‘q');
    const b = (req.body || {}) as { score?: string };
    const subId = Number(req.params.subId);
    const subRes = await query<{ id: number; assignment_id: number; student_id: number; subject_id: number; max_score: string }>(
      `SELECT s.id, s.assignment_id, s.student_id, a.subject_id, a.max_score::text
       FROM submissions s JOIN assignments a ON a.id = s.assignment_id
       WHERE s.id = $1 AND ($2::boolean OR a.teacher_user_id = $3)`,
      [subId, staff.all, staff.owner]
    );
    const sub = subRes.rows[0];
    if (!sub) return reply.redirect(`${bp}/courses?err=${encodeURIComponent('Topshiriq javobi topilmadi')}`);
    const score = Math.max(0, Math.min(Number(sub.max_score), Number(b.score || 0)));
    await withTransaction(async (client) => {
      const updated = await client.query(`UPDATE submissions s SET score = $1, status = 'graded', graded_by = $2, graded_at = NOW()
        FROM assignments a WHERE s.id = $3 AND a.id = s.assignment_id AND ($4::boolean OR a.teacher_user_id = $2)`,
        [score, user.id, subId, staff.all]);
      if (!updated.rowCount) throw Object.assign(new Error('Topshiriq javobi topilmadi'), { statusCode: 404 });
      await client.query(
        `INSERT INTO grades (subject_id, student_id, control_type, source_type, source_id, score, max_score, comment, graded_by, graded_at)
         VALUES ($1, $2, 'current', 'assignment', $3, $4, $5, 'Topshiriq bahosi', $6, NOW())`,
        [sub.subject_id, sub.student_id, subId, score, Number(sub.max_score), user.id]
      );
    });
    const stUser = await query<{ user_id: number }>('SELECT user_id FROM students WHERE id = $1', [sub.student_id]);
    if (stUser.rows[0]) {
      await sendPortalNotification({
        userId: stUser.rows[0].user_id,
        kind: 'grade',
        title: 'Topshiriq baholandi',
        body: `Topshirig‘ingiz ${score} / ${sub.max_score} ballga baholandi.`,
        linkUrl: '/courses'
      });
    }
    return reply.redirect(`${bp}/courses?ok=${encodeURIComponent('Topshiriq baholandi')}`);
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
    const studentId = assessmentStudent(user, 'grades.view');
    if (!studentId) return reply.code(403).send('Faqat talaba');
    const assignmentId = scopeId(req.params.id);
    if (!assignmentId) return reply.code(404).send('Topshiriq topilmadi.');
    const allowed = await query(`SELECT a.id FROM assignments a WHERE a.id = $1 AND ${studentAssessmentSql('a')}`, [assignmentId, user.id, studentId]);
    if (!allowed.rows[0]) return reply.code(404).send('Topshiriq topilmadi.');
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
      const saved = await query(
        `INSERT INTO submissions (assignment_id, student_id, content_text, file_id, status)
         SELECT a.id, $3::bigint, $4, $5, 'submitted' FROM assignments a
         WHERE a.id = $1 AND ${studentAssessmentSql('a')}
         ON CONFLICT (assignment_id, student_id) DO UPDATE SET
           content_text = CASE WHEN EXCLUDED.content_text <> '' THEN EXCLUDED.content_text ELSE submissions.content_text END,
           file_id = COALESCE(EXCLUDED.file_id, submissions.file_id),
           submitted_at = NOW()`,
        [assignmentId, user.id, studentId, contentText, fileId]
      );
      if (!saved.rowCount) return reply.code(404).send('Topshiriq topilmadi.');
    }
    return reply.redirect(`${bp}/courses`);
  });

  // ---- Attendance, Grades, Exams, Recordings, Library, Communications, Admin, Monitoring, Manage, Profile, Search ----
  app.get('/attendance', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const scope = academicScope(user, 'attendance');
    if (scope.kind === 'none') return reply.code(403).send('Ruxsat yo‘q');
    const writeScope = academicScope(user, 'attendance', true);
    const q = (req.query || {}) as {
      ok?: string; err?: string; qr?: string; excuseId?: string;
      mode?: string; groupId?: string; scheduleId?: string; date?: string; markMode?: string;
    };
    const modeFilter = q.mode === 'online' || q.mode === 'offline' ? q.mode : 'all';
    const isStaffAtt = writeScope.kind !== 'none';
    const recordsParams: unknown[] = [], groupParams: unknown[] = [], scheduleParams: unknown[] = [];
    const recordsScope = recordScopeSql(scope, 'attendance', recordsParams);
    const groupScope = recordScopeSql(writeScope, 'groups', groupParams);
    const scheduleScope = recordScopeSql(writeScope, 'schedules', scheduleParams);
    const todayIso = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Tashkent' });
    const targetDate = /^\d{4}-\d{2}-\d{2}$/.test(String(q.date || '')) ? String(q.date) : todayIso;
    const markMode = q.markMode === 'online' ? 'online' : 'offline';

    const [rows, groups, schedules, semLessons] = await Promise.all([
      query<{
        id: number; attendance_date: Date; status: string; absent_hours: number; total_seconds: number;
        late_minutes: number; method: string; lesson_mode: string; note: string; student_name: string;
        group_name: string | null; subject_name: string; subject_id: number | null; schedule_id: number | null;
      }>(
        `SELECT a.id, a.attendance_date, a.status, COALESCE(a.absent_hours, 0) AS absent_hours,
                a.total_seconds, a.late_minutes, a.method,
                COALESCE(a.lesson_mode, CASE WHEN a.method = 'live_auto' OR a.room_id IS NOT NULL THEN 'online' ELSE 'offline' END) AS lesson_mode,
                a.note, u.full_name AS student_name, g.name AS group_name,
                COALESCE(sub2.name, sub.name, 'Dars') AS subject_name,
                COALESCE(a.subject_id, sc.subject_id) AS subject_id,
                a.schedule_id
         FROM attendance a
         JOIN students st ON st.id = a.student_id
         JOIN users u ON u.id = st.user_id
         LEFT JOIN groups g ON g.id = st.group_id
         LEFT JOIN subjects sub2 ON sub2.id = a.subject_id
         LEFT JOIN schedules sc ON sc.id = a.schedule_id
         LEFT JOIN subjects sub ON sub.id = sc.subject_id
         WHERE ${recordsScope}
         ORDER BY a.attendance_date DESC, a.id DESC LIMIT 350`,
        recordsParams
      ),
      isStaffAtt
        ? query<{ id: number; name: string; edu_form: string }>(
            `SELECT DISTINCT g.id, g.name, g.education_form AS edu_form
             FROM groups g
             WHERE g.is_active = TRUE AND ${groupScope}
             ORDER BY g.name LIMIT 150`,
            groupParams
          )
        : Promise.resolve({ rows: [] }),
      isStaffAtt
        ? query<{ id: number; subject_id: number; group_id: number; subject_name: string; group_name: string; delivery_mode: string }>(
            `SELECT sc.id, sc.subject_id, sc.group_id, sub.name AS subject_name, g.name AS group_name, sc.delivery_mode
             FROM schedules sc JOIN subjects sub ON sub.id = sc.subject_id JOIN groups g ON g.id = sc.group_id
             WHERE sc.is_active = TRUE AND ${scheduleScope}
             ORDER BY sc.weekday, sc.start_time LIMIT 150`,
            scheduleParams
          )
        : Promise.resolve({ rows: [] }),
      user.studentId && user.groupId
        ? query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM lessons WHERE group_id = $1 AND lesson_date <= CURRENT_DATE', [user.groupId])
        : Promise.resolve({ rows: [{ cnt: '0' }] })
    ]);

    const requestedGroup = scopeId(q.groupId);
    const requestedSchedule = scopeId(q.scheduleId);
    const selGroupId = isStaffAtt
      ? requestedGroup ?? Number(schedules.rows.find((s) => Number(s.id) === requestedSchedule)?.group_id || groups.rows[0]?.id || 0)
      : 0;
    const selScheduleId = requestedSchedule ?? (writeScope.kind === 'teacher' ? scopeId(schedules.rows.find((s) => Number(s.group_id) === selGroupId)?.id) : null);
    const rosterAllowed = isStaffAtt && selGroupId > 0 && (writeScope.kind !== 'teacher' || selScheduleId !== null)
      && await canUseAcademicTarget(writeScope, { groupId: selGroupId, scheduleId: selScheduleId });
    if (isStaffAtt && (q.groupId || q.scheduleId) && (!rosterAllowed || (q.groupId && requestedGroup === null) || (q.scheduleId && requestedSchedule === null))) {
      return reply.code(403).send('Bu guruh yoki jadval sizga biriktirilmagan.');
    }
    const groupRoster = rosterAllowed
      ? await query<{ student_id: number; full_name: string; student_id_number: string; cur_status: string | null; cur_note: string | null }>(
          `SELECT st.id AS student_id, u.full_name, st.student_id_number, att.status AS cur_status, att.note AS cur_note
           FROM students st
           JOIN users u ON u.id = st.user_id
           LEFT JOIN LATERAL (
             SELECT a.status, a.note FROM attendance a
             WHERE a.student_id = st.id AND a.attendance_date = $2::date
               AND COALESCE(a.lesson_mode, CASE WHEN a.method = 'live_auto' OR a.room_id IS NOT NULL THEN 'online' ELSE 'offline' END) = $3
               AND a.schedule_id IS NOT DISTINCT FROM $4::bigint
             ORDER BY (a.schedule_id = $4) DESC NULLS LAST, a.id DESC LIMIT 1
           ) att ON TRUE
           WHERE st.group_id = $1 AND u.is_active = TRUE
           ORDER BY u.full_name ASC`,
          [selGroupId, targetDate, markMode, selScheduleId]
        )
      : { rows: [] };

    const groupMatrixHtml = isStaffAtt
      ? `<div class="card">
          <div class="section-head">
            <div>
              <h3>📋 Guruh talabalari davomat jadvali (${markMode === 'online' ? '💻 Onlayn dars' : '🏫 Offlayn dars'})</h3>
              <p class="section-sub">Onlayn va offlayn dars davomatini alohida ajratgan holda butun guruh uchun bir zumda belgilang</p>
            </div>
            <a class="btn btn-sm btn-teal" href="${bp}/grades${selGroupId ? `?groupId=${selGroupId}` : ''}">★ Guruhni baholash jadvaliga →</a>
          </div>
          <form method="get" action="${bp}/attendance" class="grid grid-4" style="margin-bottom:12px;align-items:end">
            <input type="hidden" name="mode" value="${esc(modeFilter)}">
            <div class="field" style="margin:0"><label>Guruh</label>
              <select name="groupId">${groups.rows.map((g) => `<option value="${g.id}" ${g.id === selGroupId ? 'selected' : ''}>${esc(g.name)} (${esc(g.edu_form)})</option>`).join('') || '<option value="">Guruh yo‘q</option>'}</select>
            </div>
            <div class="field" style="margin:0"><label>Dars / Fan</label>
              <select name="scheduleId"><option value="">— Umumiy kunlik —</option>${schedules.rows.map((sc) => `<option value="${sc.id}" ${sc.id === selScheduleId ? 'selected' : ''}>${esc(sc.group_name)} · ${esc(sc.subject_name)}</option>`).join('')}</select>
            </div>
            <div class="field" style="margin:0"><label>Sana</label><input type="date" name="date" value="${esc(targetDate)}"></div>
            <div class="field" style="margin:0"><label>Dars shakli</label>
              <select name="markMode">
                <option value="offline" ${markMode === 'offline' ? 'selected' : ''}>🏫 Offlayn (Auditoriya)</option>
                <option value="online" ${markMode === 'online' ? 'selected' : ''}>💻 Onlayn (Masofaviy)</option>
              </select>
            </div>
            <div><button type="submit" class="btn btn-primary">Jadvalni ochish</button></div>
          </form>

          ${groupRoster.rows.length ? `
            <form method="post" action="${bp}/attendance/group-save-form">
              <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
              <input type="hidden" name="groupId" value="${selGroupId}">
              <input type="hidden" name="scheduleId" value="${selScheduleId || ''}">
              <input type="hidden" name="date" value="${esc(targetDate)}">
              <input type="hidden" name="lessonMode" value="${esc(markMode)}">
              <input type="hidden" name="filterMode" value="${esc(modeFilter)}">
              <div class="table-wrap"><table>
                <thead><tr><th>#</th><th>Talaba F.I.O / ID</th><th>Joriy holat</th><th>Belgilash</th><th>Izoh</th></tr></thead>
                <tbody>
                  ${groupRoster.rows.map((st, idx) => {
                    const defSt = st.cur_status || 'present';
                    return `<tr>
                      <td>${idx + 1}</td>
                      <td><b>${esc(st.full_name)}</b><br><small style="color:var(--muted)">${esc(st.student_id_number)}</small><input type="hidden" name="studentIds" value="${st.student_id}"></td>
                      <td>${st.cur_status ? attendanceStatusBadge(st.cur_status) : '<span class="badge">Kiritilmagan</span>'}</td>
                      <td>
                        <select name="status_${st.student_id}" style="min-width:140px">
                          <option value="present" ${defSt === 'present' ? 'selected' : ''}>✅ Qatnashdi</option>
                          <option value="late" ${defSt === 'late' ? 'selected' : ''}>⏱ Kechikdi</option>
                          <option value="absent" ${defSt === 'absent' ? 'selected' : ''}>❌ Qatnashmadi (NB)</option>
                          <option value="excused" ${defSt === 'excused' ? 'selected' : ''}>🔵 Sababli</option>
                        </select>
                      </td>
                      <td><input type="text" name="note_${st.student_id}" value="${esc(st.cur_note || '')}" placeholder="Ixtiyoriy izoh..."></td>
                    </tr>`;
                  }).join('')}
                </tbody>
              </table></div>
              <div style="margin-top:10px;display:flex;justify-content:flex-end;gap:8px">
                <button type="submit" class="btn btn-teal">✓ Guruh davomatini saqlash (${groupRoster.rows.length} talaba · ${markMode === 'online' ? 'Onlayn' : 'Offlayn'})</button>
              </div>
            </form>
          ` : '<p class="muted" style="margin:0">Ushbu guruhda faol talabalar topilmadi.</p>'}
        </div>`
      : '';

    const onlineRows = rows.rows.filter((r) => r.lesson_mode === 'online');
    const offlineRows = rows.rows.filter((r) => r.lesson_mode !== 'online');
    const filteredRows = modeFilter === 'online' ? onlineRows : modeFilter === 'offline' ? offlineRows : rows.rows;

    const onPresent = onlineRows.filter((r) => r.status === 'present' || r.status === 'late').length;
    const onAbsent = onlineRows.filter((r) => r.status === 'absent').length;
    const offPresent = offlineRows.filter((r) => r.status === 'present' || r.status === 'late').length;
    const offAbsentRows = offlineRows.filter((r) => r.status === 'absent');
    const absentRows = rows.rows.filter((r) => r.status === 'absent');
    const excusedCnt = rows.rows.filter((r) => r.status === 'excused').length;
    const lateCnt = rows.rows.filter((r) => r.status === 'late').length;
    const totalNbHours = absentRows.reduce((acc, r) => acc + (r.absent_hours || 2), 0);
    const totalSemPairs = Number(semLessons.rows[0]?.cnt || 0);
    const attRate = totalSemPairs > 0
      ? Math.max(0, Math.round(((totalSemPairs - absentRows.length) / totalSemPairs) * 100))
      : rows.rows.length
      ? Math.round(((rows.rows.filter((r) => r.status !== 'absent').length) / rows.rows.length) * 100)
      : 100;

    // NB Hours per subject watchdog (Kredit-modul tizimida fan bo'yicha NB soat nazorati)
    const nbBySubj = new Map<string, { subjectName: string; pairs: number; hours: number; excused: number }>();
    for (const r of rows.rows) {
      if (r.status !== 'absent' && r.status !== 'excused') continue;
      const key = r.subject_name;
      const cur = nbBySubj.get(key) || { subjectName: r.subject_name, pairs: 0, hours: 0, excused: 0 };
      if (r.status === 'absent') {
        cur.pairs++;
        cur.hours += r.absent_hours || 2;
      } else {
        cur.excused++;
      }
      nbBySubj.set(key, cur);
    }

    const nbWatchHtml = nbBySubj.size
      ? `<div class="card">
          <div class="section-head">
            <div><h3>Fanlar kesimida NB (qoldirilgan soatlar) nazorati</h3><p class="section-sub">Kredit-modul tizimida sababsiz NB soatlari me’yordan oshsa yakuniy nazoratga xavf tug‘diradi</p></div>
          </div>
          <div class="item-grid">
            ${Array.from(nbBySubj.values()).sort((a, b) => b.hours - a.hours).map((s) => {
              const accent = s.hours >= 12 ? 'accent-err' : s.hours >= 6 ? 'accent-warn' : 'accent-ok';
              const badge = s.hours >= 12 ? 'badge-err' : s.hours >= 6 ? 'badge-warn' : 'badge-ok';
              const stateText = s.hours >= 12 ? 'Kritik (NB ko‘p)' : s.hours >= 6 ? 'Ogohlantirish' : 'Me’yorda';
              return `<div class="item-card ${accent}">
                <div class="item-top"><b>${esc(s.subjectName)}</b><span class="badge ${badge}">${stateText}</span></div>
                <div class="item-meta"><span>Sababsiz: <b>${s.pairs} para (${s.hours} soat)</b></span> · <span>Sababli: <b>${s.excused} para</b></span></div>
              </div>`;
            }).join('')}
          </div>
        </div>`
      : '';

    const excuseRow = q.excuseId ? rows.rows.find((r) => String(r.id) === String(q.excuseId)) : null;
    const excuseBoxHtml = user.studentId && (excuseRow || absentRows.length)
      ? `<div class="card" id="excuseBox">
          <div class="section-head"><div><h3>Sababli hujjat biriktirish (Tibbiy ma’lumotnoma / Dekanatga ariza)</h3><p class="section-sub">Tasdiqlanganda tanlangan NB qaydi avtomatik “Sababli” holatiga o‘tadi</p></div></div>
          <form method="post" action="${bp}/attendance/excuse-form" enctype="multipart/form-data" class="grid grid-3">
            <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
            <div class="field"><label>Qoldirilgan dars</label><select name="attendanceId" required>
              ${absentRows.map((ar) => `<option value="${ar.id}" ${excuseRow?.id === ar.id ? 'selected' : ''}>${esc(fmtDate(ar.attendance_date))} · ${esc(ar.subject_name)} (${ar.absent_hours || 2} soat)</option>`).join('')}
            </select></div>
            <div class="field"><label>Sabab izohi</label><input type="text" name="reason" required placeholder="Masalan: Shifokor ma’lumotnomasi #124"></div>
            <div class="field"><label>Tasdiqlovchi hujjat (PDF/JPG)</label><input type="file" name="file"></div>
            <div><button type="submit" class="btn btn-teal">Dekanatga yuborish →</button></div>
          </form>
        </div>`
      : '';

    const qrBoxHtml = `
      <div class="grid grid-2" style="margin-bottom:14px">
        ${user.permissions.has('attendance.manage') ? `<div class="item-card accent-teal">
          <div class="section-head"><h3>Auditoriya QR / PIN davomati (Kunduzgi)</h3><span class="badge badge-teal">2 daqiqa amal qiladi</span></div>
          ${q.qr ? `<div class="alert alert-ok" style="font-size:15px">Faol kod: <b style="font-size:20px;letter-spacing:2px">${esc(q.qr)}</b><br><small>Tezkor havola: <code>${esc(config.publicBaseUrl)}/attendance/qr/${esc(q.qr)}</code></small></div>` : ''}
          <form method="post" action="${bp}/attendance/qr-generate-form" style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end">
            <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
            <div style="flex:1;min-width:180px"><label>Darsni tanlang</label><select name="scheduleId"><option value="">— Umumiy dars —</option>${schedules.rows.map((sc) => `<option value="${sc.id}">${esc(sc.group_name)} · ${esc(sc.subject_name)}</option>`).join('')}</select></div>
            <button type="submit" class="btn btn-teal">Kod yaratish</button>
          </form>
        </div>` : ''}
        ${user.studentId ? `<div class="item-card accent-blue">
          <div class="section-head"><h3>Dars kodi (QR/PIN) bilan davomat belgilash</h3></div>
          <p style="margin:0 0 8px;color:var(--muted);font-size:13px">O‘qituvchi auditoriyada e’lon qilgan 6 belgili kodni kiriting:</p>
          <form method="post" action="${bp}/attendance/qr-checkin-form" style="display:flex;gap:8px;align-items:center">
            <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
            <input type="text" name="token" required maxlength="12" placeholder="Masalan: A4K91B" style="text-transform:uppercase;letter-spacing:2px;font-weight:700">
            <button type="submit" class="btn btn-primary">Tasdiqlash ✓</button>
          </form>
        </div>` : ''}
      </div>`;

    const bodyHtml = `${qrBoxHtml}${groupMatrixHtml}
      <div class="grid grid-4" style="margin-bottom:14px">
        <div class="kpi blue"><div class="kpi-val">${onPresent} / ${onAbsent}</div><div class="kpi-lbl">💻 Onlayn dars (Qatnashdi / NB)</div></div>
        <div class="kpi warn"><div class="kpi-val">${offPresent} / ${offAbsentRows.length} (${totalNbHours} soat)</div><div class="kpi-lbl">🏫 Offlayn &amp; HEMIS (Qatnashdi / NB)</div></div>
        <div class="kpi ok"><div class="kpi-val">${excusedCnt} / ${lateCnt}</div><div class="kpi-lbl">Sababli / Kechikdi</div></div>
        <div class="kpi teal"><div class="kpi-val">${attRate}%</div><div class="kpi-lbl">${totalSemPairs > 0 ? `Semestr davomati (${totalSemPairs} darsdan)` : 'Umumiy davomat ko‘rsatkichi'}</div></div>
      </div>
      ${nbWatchHtml}
      ${excuseBoxHtml}
      <div class="card">
        <div class="section-head">
          <div><h2>Davomat jurnali (${filteredRows.length})</h2><p class="section-sub">Onlayn jonli darslar hamda offlayn/HEMIS mashg‘ulotlari alohida ajratilgan</p></div>
          <a class="btn btn-sm" href="${bp}/schedule?day=history">📜 O‘tilgan darslar tarixi →</a>
        </div>
        <div class="filter-pills">
          <a class="pill ${modeFilter === 'all' ? 'is-active' : ''}" href="${bp}/attendance?mode=all${selGroupId ? `&groupId=${selGroupId}` : ''}">Barchasi (${rows.rows.length})</a>
          <a class="pill ${modeFilter === 'online' ? 'is-active' : ''}" href="${bp}/attendance?mode=online${selGroupId ? `&groupId=${selGroupId}` : ''}">💻 Onlayn darslar (${onlineRows.length})</a>
          <a class="pill ${modeFilter === 'offline' ? 'is-active' : ''}" href="${bp}/attendance?mode=offline${selGroupId ? `&groupId=${selGroupId}` : ''}">🏫 Offlayn / Auditoriya / HEMIS (${offlineRows.length})</a>
        </div>
        <div class="table-wrap"><table>
          <thead><tr><th>Sana</th><th>Talaba</th><th>Fan va izoh</th><th>Shakli</th><th>Holat</th><th>Soat / Daq</th><th>Usul</th><th>Amal</th></tr></thead>
          <tbody>${filteredRows.map((r) => `<tr>
            <td><b>${esc(fmtDate(r.attendance_date))}</b></td>
            <td>${esc(r.student_name)}${r.group_name ? `<br><small style="color:var(--muted)">${esc(r.group_name)}</small>` : ''}</td>
            <td><b>${esc(r.subject_name)}</b>${r.note ? `<br><small style="color:var(--muted)">${esc(r.note)}</small>` : ''}</td>
            <td>${r.lesson_mode === 'online' ? '<span class="badge badge-blue">💻 Onlayn</span>' : '<span class="badge badge-teal">🏫 Offlayn</span>'}</td>
            <td>${attendanceStatusBadge(r.status)}</td>
            <td>${r.status === 'absent' || r.status === 'excused' ? `${r.absent_hours || 2} soat` : `${Math.round(r.total_seconds / 60)} daq`}</td>
            <td><span class="badge">${esc(attendanceMethodLabel(r.method))}</span></td>
            <td>${r.status === 'absent' && user.studentId ? `<a class="btn btn-sm" href="${bp}/attendance?excuseId=${r.id}#excuseBox">Sababli ariza</a>` : r.schedule_id ? `<a class="btn btn-sm" href="${bp}/classroom/${r.schedule_id}?date=${esc(fmtDate(r.attendance_date))}">🏫 Dars</a>` : '—'}</td>
          </tr>`).join('') || '<tr><td colspan="8">Ushbu bo‘limda davomat qaydlari yo‘q.</td></tr>'}</tbody>
        </table></div>
      </div>`;
    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'attendance', title: 'Davomat', bodyHtml, flash: { ok: q.ok, err: q.err } });
  });

  app.post('/attendance/excuse-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!user.studentId) return reply.code(403).send('Faqat talabalar uchun');

    let attendanceId = 0;
    let reason = '';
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
        else if (part.fieldname === 'attendanceId') attendanceId = Number(part.value || 0);
        else if (part.fieldname === 'reason') reason = String(part.value || '').trim();
      }
      if (csrfVal !== user.csrfToken) return reply.code(403).send('CSRF xato');
    } else {
      if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
      const b = (req.body || {}) as { attendanceId?: string; reason?: string };
      attendanceId = Number(b.attendanceId || 0);
      reason = String(b.reason || '').trim();
    }

    const attRes = await query<{ attendance_date: Date; subj: string }>(
      `SELECT a.attendance_date, COALESCE(sub.name, 'Dars') AS subj
       FROM attendance a LEFT JOIN subjects sub ON sub.id = a.subject_id
       WHERE a.id = $1 AND a.student_id = $2`,
      [attendanceId, user.studentId]
    );
    const att = attRes.rows[0];
    if (!att) return reply.redirect(`${bp}/attendance?err=${encodeURIComponent('Davomat qaydi topilmadi')}`);

    await query(
      `INSERT INTO student_requests (user_id, category, subject_text, body, file_id, attendance_id)
       VALUES ($1, 'attendance_excuse', $2, $3, $4, $5)`,
      [user.id, `Sababli ariza (${fmtDate(att.attendance_date)} · ${att.subj})`, reason.slice(0, 1500), fileId, attendanceId]
    );
    if (fileId) {
      await query('UPDATE attendance SET excuse_file_id = $1 WHERE id = $2', [fileId, attendanceId]).catch(() => {});
    }
    return reply.redirect(`${bp}/attendance?ok=${encodeURIComponent('Sababli ariza dekanatga yuborildi ✓')}`);
  });

  app.post('/attendance/group-save-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    if (!user.permissions.has('attendance.manage')) return reply.code(403).send('Ruxsat yo‘q');
    const b = (req.body || {}) as Record<string, string | string[]>;
    const groupId = Number(b.groupId || 0);
    const scheduleId = b.scheduleId ? Number(b.scheduleId) : null;
    const dateStr = /^\d{4}-\d{2}-\d{2}$/.test(String(b.date || ''))
      ? String(b.date)
      : new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Tashkent' });
    const lessonMode = b.lessonMode === 'online' ? 'online' : 'offline';
    const filterMode = b.filterMode === 'online' || b.filterMode === 'offline' ? b.filterMode : 'all';

    let subjectId: number | null = null;
    if (scheduleId) {
      const scRes = await query<{ subject_id: number }>('SELECT subject_id FROM schedules WHERE id = $1 LIMIT 1', [scheduleId]);
      subjectId = scRes.rows[0]?.subject_id || null;
    }

    const rawIds = b.studentIds;
    const studentIds = (Array.isArray(rawIds) ? rawIds : rawIds ? [rawIds] : [])
      .map((x) => Number(x))
      .filter((n) => Number.isFinite(n) && n > 0);

    const writeScope = academicScope(user, 'attendance', true);
    if ((writeScope.kind === 'teacher' && !scheduleId) || !await canUseAcademicTarget(writeScope, { groupId, scheduleId, studentIds })) {
      return reply.code(403).send('Guruh, jadval yoki talabalar sizga biriktirilmagan.');
    }
    let savedCnt = 0;
    for (const sid of studentIds) {
      const stVal = String(b[`status_${sid}`] || 'present');
      const status = ['present', 'late', 'absent', 'excused'].includes(stVal) ? stVal : 'present';
      const note = String(b[`note_${sid}`] || '').trim().slice(0, 300);
      const absentHours = status === 'absent' ? 2 : 0;

      const existing = await query<{ id: number }>(
        `SELECT id FROM attendance
         WHERE student_id = $1 AND attendance_date = $2::date
           AND schedule_id IS NOT DISTINCT FROM $3::bigint
           AND lesson_mode = $4
         ORDER BY (schedule_id = $3) DESC NULLS LAST, id DESC LIMIT 1`,
        [sid, dateStr, scheduleId, lessonMode]
      );
      if (existing.rows[0]) {
        await query(
          `UPDATE attendance SET status = $1, absent_hours = $2, note = $3, schedule_id = COALESCE(schedule_id, $4),
                  subject_id = COALESCE(subject_id, $5), method = 'manual', lesson_mode = $6, updated_by = $7, updated_at = NOW()
           WHERE id = $8`,
          [status, absentHours, note, scheduleId, subjectId, lessonMode, user.id, existing.rows[0].id]
        );
      } else {
        await query(
          `INSERT INTO attendance (lesson_id, schedule_id, subject_id, student_id, attendance_date, status, absent_hours, method, lesson_mode, note, updated_by)
           VALUES (NULL, $1, $2, $3, $4::date, $5, $6, 'manual', $7, $8, $9)
           ON CONFLICT (COALESCE(lesson_id, 0), COALESCE(schedule_id, 0), student_id, attendance_date)
           DO UPDATE SET status = EXCLUDED.status, absent_hours = EXCLUDED.absent_hours, lesson_mode = EXCLUDED.lesson_mode, note = EXCLUDED.note, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
          [scheduleId, subjectId, sid, dateStr, status, absentHours, lessonMode, note, user.id]
        );
      }
      savedCnt++;
    }

    const qs = new URLSearchParams({
      mode: filterMode,
      groupId: String(groupId),
      ...(scheduleId ? { scheduleId: String(scheduleId) } : {}),
      date: dateStr,
      markMode: lessonMode,
      ok: `${savedCnt} ta talaba (${lessonMode === 'online' ? 'Onlayn' : 'Offlayn'}) davomati saqlandi ✓`
    });
    return reply.redirect(`${bp}/attendance?${qs.toString()}`);
  });

  app.post('/attendance/mark-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    if (!user.permissions.has('attendance.manage')) return reply.code(403).send('Ruxsat yo‘q');
    const b = (req.body || {}) as Record<string, string>;
    const writeScope = academicScope(user, 'attendance', true);
    const targetSchedule = b.scheduleId ? scopeId(b.scheduleId) : null;
    const targetStudent = scopeId(b.studentId);
    if (!targetStudent || (b.scheduleId && targetSchedule === null) || (writeScope.kind === 'teacher' && !targetSchedule)
      || !await canUseAcademicTarget(writeScope, { studentIds: [targetStudent], scheduleId: targetSchedule })) {
      return reply.code(403).send('Bu talaba va dars sizga biriktirilmagan.');
    }
    const lessonMode = b.lessonMode === 'online' ? 'online' : 'offline';
    await query(
      `INSERT INTO attendance (lesson_id, schedule_id, student_id, attendance_date, status, method, lesson_mode, updated_by)
       VALUES (NULL, $1, $2, $3::date, $4, 'manual', $5, $6)
       ON CONFLICT (COALESCE(lesson_id, 0), COALESCE(schedule_id, 0), student_id, attendance_date)
       DO UPDATE SET status = EXCLUDED.status, method = 'manual', lesson_mode = EXCLUDED.lesson_mode, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
      [b.scheduleId ? Number(b.scheduleId) : null, Number(b.studentId), b.date || new Date().toISOString().slice(0, 10), b.status || 'present', lessonMode, user.id]
    );
    return reply.redirect(`${bp}/attendance?ok=${encodeURIComponent('Davomat saqlandi')}`);
  });

  app.get('/grades', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const scope = academicScope(user, 'grades');
    if (scope.kind === 'none') return reply.code(403).send('Ruxsat yo‘q');
    const writeScope = academicScope(user, 'grades', true);
    const q = (req.query || {}) as {
      ok?: string; err?: string; subjectId?: string; control?: string;
      groupId?: string; maxScore?: string; date?: string;
    };
    const subjFilter = Number(q.subjectId || 0) || null;
    const ctrlFilter = String(q.control || '').trim();
    const isGrader = writeScope.kind !== 'none';
    const recordsParams: unknown[] = [subjFilter, ctrlFilter, scopeId(q.groupId)];
    const groupParams: unknown[] = [], subjectParams: unknown[] = [];
    const recordsScope = recordScopeSql(scope, 'grades', recordsParams);
    const groupScope = recordScopeSql(writeScope, 'groups', groupParams);
    const termSubjectScope = recordScopeSql(writeScope, 'schedules', subjectParams);
    const todayIso = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Tashkent' });
    const targetDate = /^\d{4}-\d{2}-\d{2}$/.test(String(q.date || '')) ? String(q.date) : todayIso;
    const gradeScale = q.maxScore === '5' ? 5 : 100;

    const [rows, subjects, groups, gpa] = await Promise.all([
      query<{
        subject_id: number; subject_name: string; student_name: string; control_type: string;
        source_type: string; score: string; max_score: string; graded_at: Date | null;
        created_at: Date; semester_name: string; teacher_name: string; lesson_topic: string;
      }>(
        `SELECT gr.subject_id, sub.name AS subject_name, u.full_name AS student_name, gr.control_type, gr.source_type,
                gr.score::text, gr.max_score::text, gr.graded_at, gr.created_at,
                gr.semester_name, gr.teacher_name, gr.lesson_topic
         FROM grades gr
         JOIN subjects sub ON sub.id = gr.subject_id
         JOIN students st ON st.id = gr.student_id
         JOIN users u ON u.id = st.user_id
         WHERE ${recordsScope}
           AND ($1::bigint IS NULL OR gr.subject_id = $1)
           AND ($2 = '' OR gr.control_type = $2)
           AND ($3::bigint IS NULL OR st.group_id = $3)
         ORDER BY COALESCE(gr.graded_at, gr.created_at) DESC, sub.name ASC, gr.id DESC LIMIT 300`,
        recordsParams
      ),
      isGrader
        ? query<{ id: number; name: string }>(
            `SELECT DISTINCT sub.id, sub.name
             FROM subjects sub
             LEFT JOIN schedules sc ON sc.subject_id = sub.id AND sc.is_active = TRUE
             WHERE sub.is_active = TRUE AND ${termSubjectScope}
             ORDER BY sub.name LIMIT 150`,
            subjectParams
          )
        : Promise.resolve({ rows: [] }),
      isGrader
        ? query<{ id: number; name: string; edu_form: string }>(
            `SELECT DISTINCT g.id, g.name, g.education_form AS edu_form
             FROM groups g
             WHERE g.is_active = TRUE AND ${groupScope}
             ORDER BY g.name LIMIT 150`,
            groupParams
          )
        : Promise.resolve({ rows: [] }),
      user.primaryRole === 'talaba' && user.studentId ? computeStudentGpaSummary(user.studentId).catch(() => null) : Promise.resolve(null)
    ]);

    const selGroupId = isGrader ? Number(q.groupId || groups.rows[0]?.id || 0) : 0;
    const selSubjId = isGrader ? Number(q.subjectId || subjects.rows[0]?.id || 0) : 0;
    const selControl = ['current', 'midterm', 'final'].includes(ctrlFilter) ? ctrlFilter : 'current';
    const rosterAllowed = isGrader && selGroupId > 0 && selSubjId > 0
      && await canUseAcademicTarget(writeScope, { groupId: selGroupId, subjectId: selSubjId });
    if (isGrader && (q.groupId || q.subjectId) && !rosterAllowed) {
      return reply.code(403).send('Bu guruh va fan sizga biriktirilmagan.');
    }
    const groupGradeRoster = rosterAllowed
      ? await query<{
          student_id: number; full_name: string; student_id_number: string;
          avg_pct: string | null; grade_cnt: string; last_score: string | null; last_max: string | null;
        }>(
          `SELECT st.id AS student_id, u.full_name, st.student_id_number,
                  ROUND(AVG(100.0 * gr.score / NULLIF(gr.max_score, 0)))::text AS avg_pct,
                  COUNT(gr.id)::text AS grade_cnt,
                  (SELECT g2.score::text FROM grades g2 WHERE g2.student_id = st.id AND g2.subject_id = $2 ORDER BY COALESCE(g2.graded_at, g2.created_at) DESC, g2.id DESC LIMIT 1) AS last_score,
                  (SELECT g2.max_score::text FROM grades g2 WHERE g2.student_id = st.id AND g2.subject_id = $2 ORDER BY COALESCE(g2.graded_at, g2.created_at) DESC, g2.id DESC LIMIT 1) AS last_max
           FROM students st
           JOIN users u ON u.id = st.user_id
           LEFT JOIN grades gr ON gr.student_id = st.id AND gr.subject_id = $2
           WHERE st.group_id = $1 AND u.is_active = TRUE
           GROUP BY st.id, u.full_name, st.student_id_number
           ORDER BY u.full_name ASC`,
          [selGroupId, selSubjId]
        )
      : { rows: [] };

    const formatGradeDate = (r: { graded_at: Date | null; created_at: Date; source_type: string }) => {
      if (r.graded_at) return fmtDate(r.graded_at);
      if (r.source_type === 'hemis_sync') return `Sinxron: ${fmtDate(r.created_at)}`;
      return fmtDate(r.created_at);
    };

    const gradeChipClass = (score: number, maxScore: number) => {
      const pct = maxScore > 0 ? (score / maxScore) * 100 : 0;
      if (pct >= 85) return 'g5';
      if (pct >= 70) return 'g4';
      if (pct >= 55) return 'g3';
      return 'g2';
    };

    // Group individual grades by subject for crystal-clear card visualization
    const groupedBySubj = new Map<number, { subjectName: string; items: typeof rows.rows; sumPct: number }>();
    for (const r of rows.rows) {
      const entry = groupedBySubj.get(r.subject_id) || { subjectName: r.subject_name, items: [], sumPct: 0 };
      entry.items.push(r);
      const sc = Number(r.score);
      const mx = Math.max(1, Number(r.max_score));
      entry.sumPct += (sc / mx) * 100;
      groupedBySubj.set(r.subject_id, entry);
    }

    const gpaHtml = gpa
      ? `<div class="grid grid-4" style="margin-bottom:14px">
           <div class="kpi ok"><div class="kpi-val">${gpa.gpa5.toFixed(2)} / 5.0</div><div class="kpi-lbl">Umumiy GPA (4.0 shkala: ${gpa.gpa4.toFixed(2)})</div></div>
           <div class="kpi teal"><div class="kpi-val">${gpa.avgPercent}%</div><div class="kpi-lbl">O‘rtacha o‘zlashtirish (${gpa.totalGrades} ta baho)</div></div>
           <div class="kpi blue"><div class="kpi-val">${gpa.byControl.todayCount} (${gpa.byControl.todayAvg}%)</div><div class="kpi-lbl">Bugungi kunlik baholar</div></div>
           <div class="kpi warn"><div class="kpi-val">${gpa.byControl.currentAvg}% · ${gpa.byControl.midtermAvg}% · ${gpa.byControl.finalAvg}%</div><div class="kpi-lbl">Joriy · Oraliq · Yakuniy o‘rtacha</div></div>
         </div>`
      : '';

    const subjectCardsHtml = groupedBySubj.size
      ? Array.from(groupedBySubj.entries()).map(([sid, grp]) => {
          const avgPct = Math.round(grp.sumPct / Math.max(1, grp.items.length));
          const gpaSubj = gpa?.bySubject.find((s) => s.subjectId === sid);
          const barColor = avgPct >= 85 ? '#059669' : avgPct >= 70 ? '#0b4fd8' : avgPct >= 55 ? '#d97706' : '#dc2626';
          return `<div class="subject-grade-card" style="border-left-color:${barColor}">
            <div class="subject-grade-head">
              <div>
                <b style="font-size:15px">${esc(grp.subjectName)}</b>
                <div class="item-meta">${grp.items.length} ta baho${gpaSubj ? ` · ${gpaSubj.credits} kredit` : ''}</div>
              </div>
              <div style="display:flex;gap:6px;align-items:center">
                <span class="badge ${avgPct >= 85 ? 'badge-ok' : avgPct >= 70 ? 'badge-blue' : avgPct >= 55 ? 'badge-warn' : 'badge-err'}">${avgPct}%</span>
                ${gpaSubj ? `<span class="badge badge-teal">Baho: ${gpaSubj.gradePoint5.toFixed(1)} / 5.0</span>` : ''}
              </div>
            </div>
            <div class="progress-track"><div class="progress-fill" style="width:${Math.min(100, avgPct)}%;background:${barColor}"></div></div>
            <div class="grade-chips">
              ${grp.items.map((r) => {
                const sc = Number(r.score);
                const mx = Number(r.max_score);
                return `<div class="grade-chip ${gradeChipClass(sc, mx)}">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
                    <b style="font-size:15px">${esc(r.score)} <small style="font-weight:500">/ ${esc(r.max_score)}</small></b>
                    <span class="badge">${esc(controlTypeLabel(r.control_type))}</span>
                  </div>
                  <div style="font-size:11.5px;color:var(--muted);margin-top:4px">${esc(formatGradeDate(r))} · ${esc(gradeSourceLabel(r.source_type))}</div>
                  ${r.lesson_topic ? `<div style="font-size:11px;color:var(--muted)">${esc(r.lesson_topic)}</div>` : ''}
                </div>`;
              }).join('')}
            </div>
          </div>`;
        }).join('')
      : '<div class="card"><p style="color:var(--muted);margin:0">Hozircha baholar kiritilmagan.</p></div>';

    const gradeForm = isGrader
      ? `<div class="card">
          <div class="section-head">
            <div>
              <h3>📋 Guruh talabalari baholash jadvali</h3>
              <p class="section-sub">Guruh, fan va baholash shkalasini (5 ballik yoki 100 ballik) tanlab barcha talabalarni bitta sahifada baholang</p>
            </div>
            <a class="btn btn-sm" href="${bp}/attendance${selGroupId ? `?groupId=${selGroupId}` : ''}">✓ Guruh davomat jadvaliga →</a>
          </div>
          <form method="get" action="${bp}/grades" class="grid grid-4" style="margin-bottom:12px;align-items:end">
            <div class="field" style="margin:0"><label>Guruh</label>
              <select name="groupId">${groups.rows.map((g) => `<option value="${g.id}" ${g.id === selGroupId ? 'selected' : ''}>${esc(g.name)} (${esc(g.edu_form)})</option>`).join('') || '<option value="">Guruh yo‘q</option>'}</select>
            </div>
            <div class="field" style="margin:0"><label>Fan</label>
              <select name="subjectId">${subjects.rows.map((s) => `<option value="${s.id}" ${s.id === selSubjId ? 'selected' : ''}>${esc(s.name)}</option>`).join('') || '<option value="">Fan yo‘q</option>'}</select>
            </div>
            <div class="field" style="margin:0"><label>Nazorat turi</label>
              <select name="control">
                <option value="current" ${selControl === 'current' ? 'selected' : ''}>Joriy nazorat</option>
                <option value="midterm" ${selControl === 'midterm' ? 'selected' : ''}>Oraliq nazorat</option>
                <option value="final" ${selControl === 'final' ? 'selected' : ''}>Yakuniy nazorat</option>
              </select>
            </div>
            <div class="field" style="margin:0"><label>Shkala / Sana</label>
              <div style="display:flex;gap:6px">
                <select name="maxScore"><option value="5" ${gradeScale === 5 ? 'selected' : ''}>5 ballik</option><option value="100" ${gradeScale === 100 ? 'selected' : ''}>100 ballik</option></select>
                <input type="date" name="date" value="${esc(targetDate)}">
              </div>
            </div>
            <div><button type="submit" class="btn btn-primary">Baholash jadvalini ochish</button></div>
          </form>

          ${groupGradeRoster.rows.length ? `
            <form method="post" action="${bp}/grades/batch-form">
              <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
              <input type="hidden" name="groupId" value="${selGroupId}">
              <input type="hidden" name="subjectId" value="${selSubjId}">
              <input type="hidden" name="controlType" value="${esc(selControl)}">
              <input type="hidden" name="maxScore" value="${gradeScale}">
              <input type="hidden" name="date" value="${esc(targetDate)}">
              <div class="field" style="max-width:420px"><label>Dars mavzusi / Baho izohi (ixtiyoriy)</label><input type="text" name="lessonTopic" placeholder="Masalan: 5-amaliy mashg‘ulot / Oraliq #1"></div>
              <div class="table-wrap"><table>
                <thead><tr><th>#</th><th>Talaba</th><th>Joriy o‘rtacha</th><th>Oxirgi baho</th><th>Yangi ball (0–${gradeScale})</th></tr></thead>
                <tbody>
                  ${groupGradeRoster.rows.map((st, idx) => `
                    <tr>
                      <td>${idx + 1}</td>
                      <td><b>${esc(st.full_name)}</b><br><small style="color:var(--muted)">${esc(st.student_id_number)}</small><input type="hidden" name="studentIds" value="${st.student_id}"></td>
                      <td>${st.avg_pct ? `<span class="badge badge-blue">${esc(st.avg_pct)}% (${esc(st.grade_cnt)} ta)</span>` : '<span class="muted">—</span>'}</td>
                      <td>${st.last_score ? `<b>${esc(st.last_score)} / ${esc(st.last_max || '100')}</b>` : '<span class="muted">—</span>'}</td>
                      <td><input type="number" name="score_${st.student_id}" min="0" max="${gradeScale}" step="0.5" placeholder="0–${gradeScale}" style="max-width:120px"></td>
                    </tr>
                  `).join('')}
                </tbody>
              </table></div>
              <div style="margin-top:10px;display:flex;justify-content:flex-end">
                <button type="submit" class="btn btn-teal">✓ Kiritilgan baholarni saqlash (${esc(controlTypeLabel(selControl))})</button>
              </div>
            </form>
          ` : '<p class="muted" style="margin:0">Ushbu guruhda baholash uchun faol talabalar topilmadi.</p>'}
        </div>`
      : '';

    const filterBar = `<div class="filter-pills">
      <a class="pill ${!ctrlFilter ? 'is-active' : ''}" href="${bp}/grades${subjFilter ? `?subjectId=${subjFilter}` : ''}">Barchasi</a>
      <a class="pill ${ctrlFilter === 'current' ? 'is-active' : ''}" href="${bp}/grades?control=current${subjFilter ? `&subjectId=${subjFilter}` : ''}">Joriy baholar</a>
      <a class="pill ${ctrlFilter === 'midterm' ? 'is-active' : ''}" href="${bp}/grades?control=midterm${subjFilter ? `&subjectId=${subjFilter}` : ''}">Oraliq nazorat</a>
      <a class="pill ${ctrlFilter === 'final' ? 'is-active' : ''}" href="${bp}/grades?control=final${subjFilter ? `&subjectId=${subjFilter}` : ''}">Yakuniy nazorat</a>
      ${user.permissions.has('reports.export') ? `<a class="pill" href="${bp}/api/reports/grades.xlsx">⬇ Excel (.xlsx)</a><a class="pill" href="${bp}/api/reports/summary.pdf">⬇ PDF</a>` : ''}
    </div>`;

    const bodyHtml = `${gpaHtml}${gradeForm}${filterBar}
      ${subjectCardsHtml}
      <div class="card">
        <div class="section-head">
          <div><h3>Barcha baholar jurnali (${rows.rows.length})</h3><p class="section-sub">Fanlar, nazorat turi va aniq sana bo‘yicha xronologik ro‘yxat</p></div>
        </div>
        <div class="table-wrap"><table>
          <thead><tr><th>Talaba</th><th>Fan</th><th>Nazorat</th><th>Manba</th><th>Ball</th><th>Sana</th></tr></thead>
          <tbody>${rows.rows.map((r) => `<tr>
            <td>${esc(r.student_name)}</td>
            <td><b>${esc(r.subject_name)}</b></td>
            <td><span class="badge badge-blue">${esc(controlTypeLabel(r.control_type))}</span></td>
            <td><span class="badge">${esc(gradeSourceLabel(r.source_type))}</span></td>
            <td><b>${esc(r.score)} / ${esc(r.max_score)}</b></td>
            <td>${esc(formatGradeDate(r))}</td>
          </tr>`).join('') || '<tr><td colspan="6">Baholar kiritilmagan.</td></tr>'}</tbody>
        </table></div>
      </div>`;
    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'grades', title: 'Elektron jurnal', bodyHtml, flash: { ok: q.ok, err: q.err } });
  });

  app.post('/grades/batch-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    if (!user.permissions.has('grades.manage')) return reply.code(403).send('Ruxsat yo‘q');
    const b = (req.body || {}) as Record<string, string | string[]>;
    const groupId = Number(b.groupId || 0);
    const subjectId = Number(b.subjectId || 0);
    const controlType = ['current', 'midterm', 'final'].includes(String(b.controlType || '')) ? String(b.controlType) : 'current';
    const maxScore = String(b.maxScore) === '5' ? 5 : 100;
    const dateStr = /^\d{4}-\d{2}-\d{2}$/.test(String(b.date || ''))
      ? String(b.date)
      : new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Tashkent' });
    const topic = String(b.lessonTopic || '').trim().slice(0, 200);

    const subjRes = await query<{ name: string }>('SELECT name FROM subjects WHERE id = $1 LIMIT 1', [subjectId]);
    const subjName = subjRes.rows[0]?.name || 'Fan';

    const rawIds = b.studentIds;
    const studentIds = (Array.isArray(rawIds) ? rawIds : rawIds ? [rawIds] : [])
      .map((x) => Number(x))
      .filter((n) => Number.isFinite(n) && n > 0);

    const writeScope = academicScope(user, 'grades', true);
    if (!await canUseAcademicTarget(writeScope, { groupId, subjectId, studentIds })) {
      return reply.code(403).send('Guruh, fan yoki talabalar sizga biriktirilmagan.');
    }
    let gradedCnt = 0;
    for (const sid of studentIds) {
      const rawScore = String(b[`score_${sid}`] ?? '').trim();
      if (!rawScore) continue;
      const numScore = Math.max(0, Math.min(maxScore, Number(rawScore)));
      if (!Number.isFinite(numScore)) continue;

      await query(
        `INSERT INTO grades (subject_id, student_id, control_type, source_type, score, max_score, comment, lesson_topic, teacher_name, graded_by, graded_at)
         VALUES ($1, $2, $3, 'manual', $4, $5, $6, $7, $8, $9, ($10::date + TIME '12:00')::timestamptz)`,
        [subjectId, sid, controlType, numScore, maxScore, topic || 'Guruh baholash jadvali', topic, user.fullName, user.id, dateStr]
      );
      const stUser = await query<{ user_id: number }>('SELECT user_id FROM students WHERE id = $1 LIMIT 1', [sid]);
      if (stUser.rows[0]) {
        await sendPortalNotification({
          userId: stUser.rows[0].user_id,
          kind: 'grade',
          title: `Yangi baho: ${subjName}`,
          body: `${dateStr} · ${controlTypeLabel(controlType)}: ${numScore}/${maxScore} ball qo‘yildi.`,
          linkUrl: '/grades'
        });
      }
      gradedCnt++;
    }

    await writeAuditLog({ actorUserId: user.id, action: 'GRADES_BATCH_CREATE', entityType: 'grades', details: { groupId, subjectId, gradedCnt } });
    const qs = new URLSearchParams({
      groupId: String(groupId),
      subjectId: String(subjectId),
      control: controlType,
      maxScore: String(maxScore),
      date: dateStr,
      ok: gradedCnt ? `${gradedCnt} ta talabaga baho saqlandi ✓` : 'Baho kiritilmadi (ball kataklari bo‘sh)'
    });
    return reply.redirect(`${bp}/grades?${qs.toString()}`);
  });

  app.post('/grades/create-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    if (!user.permissions.has('grades.manage')) return reply.code(403).send('Ruxsat yo‘q');
    const b = (req.body || {}) as Record<string, string>;
    const subjectId = scopeId(b.subjectId);
    const studentId = scopeId(b.studentId);
    if (!subjectId || !studentId || !await canUseAcademicTarget(academicScope(user, 'grades', true), { subjectId, studentIds: [studentId] })) {
      return reply.code(403).send('Bu talaba va fan sizga biriktirilmagan.');
    }
    const rawScore = Number(b.score || 0);
    const maxScore = b.maxScore === '5' ? 5 : 100;
    await query(
      `INSERT INTO grades (subject_id, student_id, control_type, source_type, score, max_score, comment, graded_by, graded_at)
       VALUES ($1, $2, $3, 'manual', $4, $5, 'Qo‘lda kiritilgan', $6, NOW())`,
      [Number(b.subjectId), Number(b.studentId), ['current', 'midterm', 'final'].includes(b.controlType) ? b.controlType : 'current', Math.min(maxScore, Math.max(0, rawScore)), maxScore, user.id]
    );
    await writeAuditLog({ actorUserId: user.id, action: 'GRADE_FORM_CREATE', entityType: 'grades' });
    const stUser = await query<{ user_id: number }>('SELECT user_id FROM students WHERE id = $1', [Number(b.studentId)]);
    if (stUser.rows[0]) {
      await sendPortalNotification({
        userId: stUser.rows[0].user_id,
        kind: 'grade',
        title: 'Yangi baho qo‘yildi',
        body: `Elektron jurnalda ${b.score || 0}/${maxScore} ball qayd etildi (${controlTypeLabel(b.controlType || 'current')}).`,
        linkUrl: '/grades'
      });
    }
    return reply.redirect(`${bp}/grades?ok=${encodeURIComponent('Baho qo‘yildi')}`);
  });

  app.get('/exams', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const learner = assessmentStudent(user, 'exams.take');
    const staff = assessmentStaff(user, 'exams.manage');
    if (!learner && !staff) return reply.code(403).send('Testlarni ko‘rishga ruxsat yo‘q.');
    const q = (req.query || {}) as { ok?: string; err?: string };
    const [exams, subjects, groups] = await Promise.all([
      query<{ id: number; title: string; exam_type: string; duration_minutes: number; subject_name: string; q_cnt: string }>(
        `SELECT e.id, e.title, e.exam_type, e.duration_minutes, sub.name AS subject_name,
                (SELECT COUNT(*)::text FROM questions q WHERE q.exam_id = e.id) AS q_cnt
         FROM exams e JOIN subjects sub ON sub.id = e.subject_id
         WHERE (${studentAssessmentSql('e', '$2', '$1')})
           OR ($3::boolean AND ($4::boolean OR e.created_by = $2))
         ORDER BY e.created_at DESC LIMIT 50`,
        [learner, user.id, Boolean(staff), staff?.all ?? false]
      ),
      user.permissions.has('exams.manage') ? query<{ id: number; name: string }>('SELECT id, name FROM subjects ORDER BY name') : Promise.resolve({ rows: [] }),
      user.permissions.has('exams.manage') ? query<{ id: number; name: string }>('SELECT id, name FROM groups ORDER BY name') : Promise.resolve({ rows: [] })
    ]);
    const createExamHtml = user.permissions.has('exams.manage') && subjects.rows.length
      ? `<div class="grid grid-2" style="margin-bottom:14px">
          <div class="card">
            <div class="section-head"><h3>Yangi nazorat testi va 1-savol</h3></div>
            <form method="post" action="${bp}/exams/create-form" class="grid grid-2">
              <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
              <div class="field"><label>Test nomi</label><input type="text" name="title" required placeholder="Oraliq nazorat #1"></div>
              <div class="field"><label>Fan</label><select name="subjectId" required>${subjects.rows.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></div>
              <div class="field"><label>Guruh</label><select name="groupId"><option value="">Barcha</option>${groups.rows.map((g) => `<option value="${g.id}">${esc(g.name)}</option>`).join('')}</select></div>
              <div class="field"><label>Turi</label><select name="examType"><option value="quiz">Joriy test</option><option value="midterm">Oraliq nazorat</option><option value="final">Yakuniy nazorat</option></select></div>
              <div class="field"><label>Vaqt (daq)</label><input type="number" name="durationMinutes" value="20" min="1" max="240"></div>
              <div class="field"><label>1-savol matni</label><input type="text" name="qText" required placeholder="Savolni kiriting"></div>
              <div class="field"><label>A (to‘g‘ri javob)</label><input type="text" name="opt0" required></div>
              <div class="field"><label>B variant</label><input type="text" name="opt1" required></div>
              <div class="field"><label>C variant</label><input type="text" name="opt2" required></div>
              <div style="display:flex;align-items:flex-end;padding-bottom:12px"><button type="submit" class="btn btn-primary btn-block">Testni yaratish</button></div>
            </form>
          </div>
          <div class="card">
            <div class="section-head"><h3>Excel (.xlsx) dan ommaviy test yuklash</h3><span class="badge badge-teal">50–200 savol</span></div>
            <p style="margin:0 0 10px;color:var(--muted);font-size:12.5px">Ustunlar (2-qatordan): 1-Savol, 2-To‘g‘ri javob (A), 3-Variant B, 4-Variant C, 5-Variant D, 6-Ball.</p>
            <form method="post" action="${bp}/exams/import-excel" enctype="multipart/form-data" class="grid grid-2">
              <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
              <div class="field"><label>Test nomi</label><input type="text" name="title" required placeholder="Yakuniy nazorat (Excel)"></div>
              <div class="field"><label>Fan</label><select name="subjectId" required>${subjects.rows.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></div>
              <div class="field"><label>Guruh</label><select name="groupId"><option value="">Barcha</option>${groups.rows.map((g) => `<option value="${g.id}">${esc(g.name)}</option>`).join('')}</select></div>
              <div class="field"><label>Turi</label><select name="examType"><option value="midterm">Oraliq nazorat</option><option value="final">Yakuniy nazorat</option><option value="quiz">Joriy test</option></select></div>
              <div class="field"><label>Vaqt (daq)</label><input type="number" name="durationMinutes" value="30" min="5" max="240"></div>
              <div class="field"><label>Excel fayl (.xlsx)</label><input type="file" name="file" accept=".xlsx" required></div>
              <div style="grid-column:1/-1"><button type="submit" class="btn btn-teal">Excel dan testni yuklash</button></div>
            </form>
          </div>
        </div>`
      : '';
    const examTypeLabel = (t: string) => t === 'final' ? 'Yakuniy nazorat' : t === 'midterm' ? 'Oraliq nazorat' : 'Joriy test';
    const examAccent = (t: string) => t === 'final' ? 'accent-violet' : t === 'midterm' ? 'accent-blue' : 'accent-teal';
    const bodyHtml = `${createExamHtml}
      <div class="hero-banner">
        <div>
          <h2 style="margin:0;font-size:17px">Oraliq va yakuniy nazorat testlari</h2>
          <p class="section-sub">Har bir testda avtomatik vaqt nazorati, random savollar tartibi va natijani elektron jurnalga yozish ishlaydi.</p>
        </div>
      </div>
      ${exams.rows.length
        ? `<div class="item-grid">
            ${exams.rows.map((e) => `<div class="item-card ${examAccent(e.exam_type)}">
              <div class="item-top">
                <span class="badge badge-blue">${esc(e.subject_name)}</span>
                <span class="badge badge-violet">${esc(examTypeLabel(e.exam_type))}</span>
              </div>
              <div class="item-title">${esc(e.title)}</div>
              <div class="item-meta">
                <span>⏱ ${e.duration_minutes} daqiqa</span> · <span>Savollar: <b>${esc(e.q_cnt)} ta</b></span>
              </div>
              <div class="item-foot">
                <span class="badge">Onlayn test</span>
                ${user.studentId ? `<form method="post" action="${bp}/exams/take/${e.id}" style="margin:0"><input type="hidden" name="_csrf" value="${esc(user.csrfToken)}"><button type="submit" class="btn btn-sm btn-primary">Testni boshlash →</button></form>` : '<span class="badge">Ko‘rish rejimi</span>'}
              </div>
            </div>`).join('')}
          </div>`
        : '<div class="card"><p style="color:var(--muted);margin:0">Hozircha faol testlar mavjud emas.</p></div>'}`;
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
    const studentId = assessmentStudent(user, 'exams.take');
    if (!studentId) return reply.code(403).send('Faqat talaba');
    const examId = scopeId(req.params.id);
    if (!examId) return reply.code(404).send('Test topilmadi');

    const ex = await query<{ id: number; title: string; duration_minutes: number; max_attempts: number }>(`SELECT e.id, e.title, e.duration_minutes, e.max_attempts FROM exams e
        WHERE e.id = $1 AND ${studentAssessmentSql('e')}
          AND (e.starts_at IS NULL OR e.starts_at <= NOW()) AND (e.ends_at IS NULL OR e.ends_at > NOW())`, [examId, user.id, studentId]);
    if (!ex.rows[0]) return reply.code(404).send('Test topilmadi');
    const cnt = await query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM exam_attempts WHERE exam_id = $1 AND student_id = $2', [examId, studentId]);
    const attemptNum = Number(cnt.rows[0]?.cnt || 0) + 1;
    if (attemptNum > ex.rows[0].max_attempts) return reply.code(400).send('Urinishlar limiti tugagan');

    const qs = await query<{ id: number; question_text: string; options_json: string[] }>('SELECT id, question_text, options_json FROM questions WHERE exam_id = $1 ORDER BY random()', [examId]);
    const att = await query<{ id: number }>(
      `INSERT INTO exam_attempts (exam_id, student_id, attempt_number, status, question_order, expires_at)
       SELECT e.id, $3::bigint, $4::int, 'in_progress', $5::jsonb, LEAST(e.ends_at, NOW() + (e.duration_minutes || ' minutes')::interval)
       FROM exams e WHERE e.id = $1 AND ${studentAssessmentSql('e')}
         AND (e.starts_at IS NULL OR e.starts_at <= NOW()) AND (e.ends_at IS NULL OR e.ends_at > NOW()) RETURNING id`,
      [examId, user.id, studentId, attemptNum, JSON.stringify(qs.rows.map((q) => q.id))]
    );

    if (!att.rows[0]) return reply.code(404).send('Test topilmadi');
    const bodyHtml = `<div class="card">
      <div class="section-head">
        <div><h2>${esc(ex.rows[0].title)} · ${ex.rows[0].duration_minutes} daqiqa</h2><p class="section-sub">Belgilangan javoblar avtomatik saqlab boriladi</p></div>
      </div>
      <form id="examAttemptForm" data-attempt-id="${att.rows[0].id}" data-draft-url="${bp}/api/exam-attempts/${att.rows[0].id}/draft" data-csrf="${esc(user.csrfToken)}" method="post" action="${bp}/exams/submit-form/${att.rows[0].id}">
        <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
        ${qs.rows.map((q, idx) => `<div class="item-card" style="margin-bottom:10px">
          <div><b>${idx + 1}. ${esc(q.question_text)}</b></div>
          ${(q.options_json || []).map((opt, oi) => `<label style="display:block;font-weight:400;margin:4px 0;cursor:pointer"><input type="radio" name="q_${q.id}" value="${oi}" style="width:auto;margin-right:8px"> ${esc(opt)}</label>`).join('')}
        </div>`).join('')}
        <button type="submit" class="btn btn-primary">Testni yakunlash ✓</button>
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
      `INSERT INTO grades (subject_id, student_id, control_type, source_type, source_id, score, max_score, comment, graded_at)
       VALUES ($1, $2, 'midterm', 'exam', $3, $4, $5, 'Test natijasi', NOW())`,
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
    const recStatusBadge = (st: string) => st === 'ready'
      ? '<span class="badge badge-ok">Tayyor</span>'
      : st === 'failed'
      ? '<span class="badge badge-err">Xatolik</span>'
      : '<span class="badge badge-warn">Qayta ishlanmoqda</span>';

    const bodyHtml = `
      <div class="hero-banner">
        <div>
          <h2 style="margin:0;font-size:17px">Dars videoyozuvlari (Guruh va fan kesimida)</h2>
          <p class="section-sub">Sizning guruhingiz yoki faningiz doirasida yozib olingan darslar arxividan istalgan vaqtda qayta ko‘rishingiz mumkin.</p>
        </div>
      </div>
      ${rows.rows.length
        ? `<div class="item-grid">
            ${rows.rows.map((r) => `<div class="item-card accent-teal">
              <div class="item-top">
                <div class="item-meta">
                  ${r.group_name ? `<span class="badge badge-teal">${esc(r.group_name)}</span>` : ''}
                  ${r.subject_name ? `<span class="badge badge-blue">${esc(r.subject_name)}</span>` : ''}
                </div>
                ${recStatusBadge(r.status)}
              </div>
              <div class="item-title">${esc(r.title)}</div>
              <div class="item-meta">
                <span>O‘qituvchi: <b>${esc(r.teacher_name || '—')}</b></span> ·
                <span>Davomiylik: ${Math.max(1, Math.round(r.duration_seconds / 60))} daq</span> ·
                <span>${esc(fmtDate(r.created_at))}</span>
              </div>
              ${r.file_id && r.status === 'ready' && user.deviceProfile !== 'lite' ? `<video controls preload="metadata" style="width:100%;max-height:240px;border-radius:6px;background:#000" src="${bp}/api/files/${esc(r.file_id)}"></video>` : ''}
              <div class="item-foot">
                <span class="badge">Video arxiv</span>
                ${r.file_id && r.status === 'ready' ? `<a class="btn btn-sm btn-teal" href="${bp}/api/files/${esc(r.file_id)}" target="_blank">Yuklab olish ↓</a>` : '<span class="badge">Fayl kutilmoqda</span>'}
              </div>
            </div>`).join('')}
          </div>`
        : '<div class="card"><p style="color:var(--muted);margin:0">Sizning guruhingiz yoki faningiz uchun hali videoyozuvlar mavjud emas.</p></div>'}`;
    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'recordings', title: 'Videoyozuvlar', bodyHtml });
  });

  app.get('/library', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const qObj = (req.query || {}) as { q?: string; type?: string; subjectId?: string; ok?: string; err?: string };
    const q = String(qObj.q || '').trim();
    const typeFilter = String(qObj.type || '').trim();
    const subjFilter = Number(qObj.subjectId || 0) || null;
    const [rows, subjects] = await Promise.all([
      query<{ id: number; title: string; author: string; resource_type: string; file_id: string | null; external_url: string; subject_name: string | null; created_at: Date }>(
        `SELECT l.id, l.title, l.author, l.resource_type, l.file_id, l.external_url, sub.name AS subject_name, l.created_at
         FROM library_resources l
         LEFT JOIN subjects sub ON sub.id = l.subject_id
         WHERE ($1 = '' OR l.title ILIKE '%' || $1 || '%' OR l.author ILIKE '%' || $1 || '%')
           AND ($2 = '' OR l.resource_type = $2)
           AND ($3::bigint IS NULL OR l.subject_id = $3)
         ORDER BY l.created_at DESC LIMIT 100`,
        [q, typeFilter, subjFilter]
      ),
      user.permissions.has('library.manage')
        ? query<{ id: number; name: string }>('SELECT id, name FROM subjects ORDER BY name LIMIT 150')
        : Promise.resolve({ rows: [] })
    ]);
    const libTypeLabel = (t: string) =>
      t === 'book' ? 'Kitob' : t === 'lecture_notes' ? 'Ma’ruza matni' : t === 'slides' ? 'Slayd' : t === 'video' ? 'Video' : 'Qo‘llanma';
    const libAccent = (t: string) =>
      t === 'book' ? 'accent-blue' : t === 'lecture_notes' ? 'accent-teal' : t === 'slides' ? 'accent-violet' : 'accent-warn';

    const uploadHtml = user.permissions.has('library.manage')
      ? `<div class="card">
          <div class="section-head"><h3>Kutubxonaga yoki fanga yangi resurs qo‘shish</h3></div>
          <form method="post" action="${bp}/library/create-form" enctype="multipart/form-data" class="grid grid-3">
            <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
            <div><label>Nomi</label><input type="text" name="title" required></div>
            <div><label>Muallif / O‘qituvchi</label><input type="text" name="author" value="${esc(user.fullName)}"></div>
            <div><label>Fan (ixtiyoriy — darslarda chiqishi uchun)</label><select name="subjectId"><option value="">— Umumiy kutubxona —</option>${subjects.rows.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></div>
            <div><label>Turi</label><select name="resourceType"><option value="slides">Slayd / Taqdimot</option><option value="lecture_notes">Ma’ruza matni</option><option value="book">Kitob</option><option value="manual">Qo‘llanma</option></select></div>
            <div><label>Fayl (PDF/WORD/PPT/EXCEL)</label><input type="file" name="file"></div>
            <div><label>Yoki tashqi havola</label><input type="text" name="externalUrl" placeholder="https://..."></div>
            <div style="display:flex;align-items:flex-end"><button type="submit" class="btn btn-primary btn-block">Qo‘shish</button></div>
          </form>
        </div>`
      : '';
    const bodyHtml = `${uploadHtml}
      <div class="card">
        <div class="section-head">
          <div><h2>Elektron kutubxona va fan resurslari (${rows.rows.length})</h2><p class="section-sub">Darsliklar, ma’ruza matnlari, slaydlar va qo‘llanmalarni to‘g‘ridan-to‘g‘ri Elektron Doskada ochish mumkin</p></div>
        </div>
        <form method="get" action="${bp}/library" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">
          <input type="hidden" name="type" value="${esc(typeFilter)}">
          <input type="text" name="q" value="${esc(q)}" placeholder="Kitob, qo‘llanma yoki muallif nomi..." style="flex:1;min-width:200px">
          <button type="submit" class="btn btn-primary">Qidirish</button>
        </form>
        <div class="filter-pills" style="margin-bottom:0">
          <a class="pill ${!typeFilter ? 'is-active' : ''}" href="${bp}/library${q ? `?q=${encodeURIComponent(q)}` : ''}">Barchasi</a>
          <a class="pill ${typeFilter === 'book' ? 'is-active' : ''}" href="${bp}/library?type=book${q ? `&q=${encodeURIComponent(q)}` : ''}">Kitoblar</a>
          <a class="pill ${typeFilter === 'lecture_notes' ? 'is-active' : ''}" href="${bp}/library?type=lecture_notes${q ? `&q=${encodeURIComponent(q)}` : ''}">Ma’ruza matnlari</a>
          <a class="pill ${typeFilter === 'slides' ? 'is-active' : ''}" href="${bp}/library?type=slides${q ? `&q=${encodeURIComponent(q)}` : ''}">Slaydlar</a>
          <a class="pill ${typeFilter === 'manual' ? 'is-active' : ''}" href="${bp}/library?type=manual${q ? `&q=${encodeURIComponent(q)}` : ''}">Qo‘llanmalar</a>
        </div>
      </div>
      ${rows.rows.length
        ? `<div class="item-grid">
            ${rows.rows.map((r) => `<div class="item-card ${libAccent(r.resource_type)}">
              <div class="item-top">
                <span class="badge badge-blue">${esc(libTypeLabel(r.resource_type))}</span>
                <small style="color:var(--muted)">${esc(fmtDate(r.created_at))}</small>
              </div>
              <div class="item-title">${esc(r.title)}</div>
              <div class="item-meta">Muallif: <b>${esc(r.author || 'Ko‘rsatilmagan')}</b>${r.subject_name ? ` · <span class="badge badge-teal">${esc(r.subject_name)}</span>` : ''}</div>
              <div class="item-foot">
                ${r.file_id ? `<div style="display:flex;gap:6px;flex-wrap:wrap"><a class="btn btn-sm btn-teal" href="${bp}/files/${esc(r.file_id)}/view?board=1">🖥️ Doskada ochish</a><a class="btn btn-sm" href="${bp}/files/${esc(r.file_id)}/view">👁 O‘qish</a><a class="btn btn-sm" href="${bp}/api/files/${esc(r.file_id)}?download=1">⬇</a></div>` : r.external_url ? `<a class="btn btn-sm btn-primary" href="${esc(r.external_url)}" target="_blank" rel="noopener">Ochish →</a>` : '—'}
              </div>
            </div>`).join('')}
          </div>`
        : '<div class="card"><p style="color:var(--muted);margin:0">Qidiruv bo‘yicha resurslar topilmadi.</p></div>'}`;
    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'library', title: 'Elektron kutubxona', bodyHtml, flash: { ok: qObj.ok, err: qObj.err } });
  });

  app.post('/library/create-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!user.permissions.has('library.manage')) return reply.code(403).send('Ruxsat yo‘q');
    let title = '';
    let author = '';
    let subjectId: number | null = null;
    let resourceType = 'book';
    let externalUrl = '';
    let redirectTo = '';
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
        else if (part.fieldname === 'subjectId') subjectId = Number(part.value || 0) || null;
        else if (part.fieldname === 'resourceType') resourceType = String(part.value || 'book');
        else if (part.fieldname === 'externalUrl') externalUrl = String(part.value || '').trim();
        else if (part.fieldname === 'redirectTo') redirectTo = String(part.value || '').trim();
      }
      if (csrfVal !== user.csrfToken) return reply.code(403).send('CSRF xato');
    } else {
      if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
      const b = (req.body || {}) as Record<string, string>;
      title = String(b.title || '').trim();
      author = String(b.author || '').trim();
      subjectId = Number(b.subjectId || 0) || null;
      resourceType = String(b.resourceType || 'book');
      externalUrl = String(b.externalUrl || '').trim();
      redirectTo = String(b.redirectTo || '').trim();
    }
    if (title) {
      await query(
        `INSERT INTO library_resources (subject_id, uploaded_by, title, author, resource_type, file_id, external_url) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [subjectId, user.id, title.slice(0, 220), author.slice(0, 160), ['book', 'lecture_notes', 'slides', 'video', 'manual'].includes(resourceType) ? resourceType : 'book', fileId, externalUrl.slice(0, 500)]
      );
    }
    const safeBack = redirectTo.startsWith('/') && !redirectTo.startsWith('//') ? redirectTo : `${bp}/library`;
    const sep = safeBack.includes('?') ? '&' : '?';
    return reply.redirect(`${safeBack}${sep}ok=${encodeURIComponent('Resurs muvaffaqiyatli yuklandi')}`);
  });

  app.get('/communications', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const qObj = (req.query || {}) as { ok?: string; err?: string };
    if (user.isPreviewRole || user.actualRole !== user.primaryRole) return reply.code(403).send('Oldindan ko‘rish rejimida arizalar ochilmaydi.');
    const isStaff = mayReviewAcademicRequests(user);
    const requestParams: unknown[] = [];
    const requestsScope = requestScopeSql(user, requestParams);
    const [anns, reqs] = await Promise.all([
      query<{ title: string; body: string; created_at: Date }>('SELECT title, body, created_at FROM announcements WHERE NOT is_task ORDER BY is_pinned DESC, created_at DESC LIMIT 20'),
      query<{ id: number; subject_text: string; body: string; status: string; resolution_note: string; author_name: string; file_id: string | null; created_at: Date }>(
        `SELECT r.id, r.subject_text, r.body, r.status, r.resolution_note, u.full_name AS author_name, r.file_id, r.created_at
         FROM student_requests r JOIN users u ON u.id = r.user_id
         WHERE ${requestsScope}
         ORDER BY r.created_at DESC LIMIT 30`,
        requestParams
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
    const reqStatusBadge = (s: string) => s === 'approved'
      ? '<span class="badge badge-ok">Tasdiqlangan</span>'
      : s === 'rejected'
      ? '<span class="badge badge-err">Rad etilgan</span>'
      : '<span class="badge badge-warn">Ko‘rib chiqilmoqda</span>';

    const bodyHtml = `<div class="grid grid-2">
      <div class="card">
        <div class="section-head"><h3>Yangi ariza yuborish</h3></div>
        <form method="post" action="${bp}/requests-form">
          <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
          <div class="field"><label>Mavzu</label><input type="text" name="subject" required placeholder="Masalan: Akademik ma’lumotnoma yoki dars jadvali bo‘yicha"></div>
          <div class="field"><label>Mazmuni</label><textarea name="body" rows="3" required></textarea></div>
          <button type="submit" class="btn btn-primary">Arizani yuborish</button>
        </form>
      </div>
      <div class="card">
        <div class="section-head"><h3>Arizalar holati (${reqs.rows.length})</h3></div>
        ${reqs.rows.length
          ? `<div style="display:grid;gap:10px">${reqs.rows.map((r) => `<div class="item-card ${r.status === 'approved' ? 'accent-ok' : r.status === 'rejected' ? 'accent-err' : 'accent-warn'}" style="padding:11px 13px">
              <div class="item-top">
                <b>${esc(r.subject_text)}</b>
                ${reqStatusBadge(r.status)}
              </div>
              <div style="font-size:13px;color:var(--muted)">${esc(r.author_name)} · ${esc(fmtDate(r.created_at, true))}</div>
              <p style="margin:0;font-size:13px">${esc(r.body)}</p>
              ${r.file_id ? `<div style="display:flex;gap:6px"><a class="btn btn-sm btn-teal" href="${bp}/files/${esc(r.file_id)}/view">📎 Hujjatni ochish</a><a class="btn btn-sm" href="${bp}/api/files/${esc(r.file_id)}?download=1">⬇ Yuklab olish</a></div>` : ''}
              ${isStaff && r.status === 'pending' ? `<form method="post" action="${bp}/requests-review/${r.id}" style="display:flex;gap:6px;margin-top:4px">
                <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
                <button type="submit" name="status" value="approved" class="btn btn-sm btn-teal">Tasdiqlash</button>
                <button type="submit" name="status" value="rejected" class="btn btn-sm btn-danger">Rad etish</button>
              </form>` : ''}
            </div>`).join('')}</div>`
          : '<p style="color:var(--muted);margin:0">Hozircha arizalar yo‘q.</p>'}
      </div>
    </div>
    ${annForm}
    <div class="card">
      <div class="section-head"><h3>Universitet e’lonlari (${anns.rows.length})</h3></div>
      ${anns.rows.length
        ? `<div class="item-grid">${anns.rows.map((a) => `<div class="item-card accent-blue">
            <div class="item-top"><span class="badge badge-blue">E’lon</span><small style="color:var(--muted)">${esc(fmtDate(a.created_at))}</small></div>
            <div class="item-title">${esc(a.title)}</div>
            <p style="margin:0;color:var(--muted);font-size:13px">${esc(a.body)}</p>
          </div>`).join('')}</div>`
        : '<p style="color:var(--muted);margin:0">Hozircha e’lonlar yo‘q.</p>'}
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
    if (!mayReviewAcademicRequests(user)) return reply.code(403).send('Ruxsat yo‘q');
    const b = (req.body || {}) as { status?: string };
    const status = b.status === 'approved' ? 'approved' : 'rejected';
    const requestId = scopeId(req.params.id);
    if (!requestId) return reply.code(400).send('Ariza raqami noto‘g‘ri.');
    const params: unknown[] = [status, user.id, requestId];
    const allowed = requestScopeSql(user, params, true);
    const upd = await query<{ user_id: number; attendance_id: number | null; subject_text: string }>(
      `UPDATE student_requests r SET status = $1, reviewed_by = $2, updated_at = NOW() WHERE r.id = $3 AND ${allowed}
       RETURNING user_id, attendance_id, subject_text`,
      params
    );
    const reqRow = upd.rows[0];
    if (!reqRow) return reply.code(404).send('Ariza topilmadi.');
    {
      if (status === 'approved' && reqRow.attendance_id) {
        await query(`UPDATE attendance SET status = 'excused', updated_by = $1, updated_at = NOW() WHERE id = $2`, [user.id, reqRow.attendance_id]).catch(() => {});
      }
      await sendPortalNotification({
        userId: reqRow.user_id,
        kind: 'request',
        title: `Arizangiz ${status === 'approved' ? 'tasdiqlandi ✓' : 'rad etildi'}`,
        body: reqRow.subject_text,
        linkUrl: reqRow.attendance_id ? '/attendance' : '/communications'
      });
    }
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
    const q = String((req.query as { q?: string })?.q || '').trim().slice(0, 100);
    const labs = q.length >= 2 && mayOpenLab(user) ? LAB_ENTRIES.filter(e => labSearchMatches(e, 'all', q)) : [];
    const subjects = q.length >= 2
      ? (await query<{ code: string; name: string }>(`SELECT code, name FROM subjects WHERE name ILIKE '%' || $1 || '%' LIMIT 20`, [q])).rows
      : [];
    const library = q.length >= 2
      ? (await query<{ title: string; author: string }>(`SELECT title, author FROM library_resources WHERE title ILIKE '%' || $1 || '%' LIMIT 20`, [q])).rows
      : [];
    const bodyHtml = `<div class="card">
      <div class="section-head">
        <div><h2>Umumiy qidiruv</h2><p class="section-sub">Fanlar, virtual laboratoriya tajribalari va elektron kutubxona resurslari bo‘yicha qidiruv</p></div>
      </div>
      <form method="get" action="${bp}/search" style="display:flex;gap:8px;margin-bottom:14px">
        <input type="text" name="q" value="${esc(q)}" placeholder="Fan, kitob yoki tajriba nomini yozing (kamida 2 belgi)...">
        <button type="submit" class="btn btn-primary">Qidirish</button>
      </form>
      ${q ? `<div class="grid grid-2">
        <div class="item-card accent-blue">
          <div class="item-top"><b>Fanlar natijalari</b><span class="badge badge-blue">${subjects.length} ta</span></div>
          ${subjects.length ? subjects.map((s) => `<div class="lesson-slot" style="padding:7px 2px"><span>${esc(s.name)}</span><code>${esc(s.code)}</code></div>`).join('') : '<p style="color:var(--muted);margin:0">Mos fan topilmadi.</p>'}
        </div>
        <div class="item-card accent-teal">
          <div class="item-top"><b>Kutubxona resurslari</b><span class="badge badge-teal">${library.length} ta</span></div>
          ${library.length ? library.map((l) => `<div class="lesson-slot" style="padding:7px 2px"><span><b>${esc(l.title)}</b></span><small style="color:var(--muted)">${esc(l.author || '—')}</small></div>`).join('') : '<p style="color:var(--muted);margin:0">Mos resurs topilmadi.</p>'}
        </div>
      </div>` : '<p style="color:var(--muted);margin:0">Qidirish uchun yuqoridagi maydonga so‘rov kiriting.</p>'}
      ${q && mayOpenLab(user) ? `<section style="margin-top:12px">
        <div class="item-top"><b>Virtual laboratoriya</b><span class="badge badge-teal">${labs.length} ta</span></div>
        ${labs.length ? `<ul style="max-height:18rem;overflow:auto;padding-inline-start:1.35rem">${labs.map(lab => `<li style="margin:.35rem 0"><a href="${bp}/lab?experiment=${lab.id}#lab-workspace">${esc(lab.title)}</a> <small>${esc(LAB_CATEGORIES[lab.subject])}</small></li>`).join('')}</ul>`
        : '<p style="color:var(--muted);margin:0">Mos tajriba topilmadi.</p>'}
      </section>` : ''}
    </div>`;
    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'search', title: 'Umumiy qidiruv', bodyHtml });
  });

  app.get('/admin', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (isScopeLimitedLeadership(user.primaryRole)) return reply.redirect(`${bp}/academic-overview`);
    if (!user.permissions.has('admin.dashboard')) return reply.code(403).send('Ruxsat yo‘q');

    const [a, sys, quota] = await Promise.all([
      getAdminAnalytics(false),
      Promise.resolve(resourceEngine.getSnapshot()),
      getStorageQuotaStatus()
    ]);

    const bodyHtml = `
      <div class="hero-banner">
        <div>
          <h2 style="margin:0;font-size:17px">Admin statistika va akademik analitika</h2>
          <p class="section-sub">${esc(a.students.note)}</p>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <a class="btn btn-sm btn-teal" href="${bp}/api/reports/grades.xlsx">⬇ Baholar (.xlsx)</a>
          <a class="btn btn-sm" href="${bp}/api/reports/summary.pdf">⬇ PDF hisobot</a>
        </div>
      </div>
      <div class="grid grid-4" style="margin-bottom:14px">
        <div class="kpi blue"><div class="kpi-val">${a.students.totalRegistered}</div><div class="kpi-lbl">Ro‘yxatdagi talabalar (HEMIS: ${a.students.hemisSignedIn} · Excel: ${a.students.excelImported})</div></div>
        <div class="kpi teal"><div class="kpi-val">${a.activity.onlineNow} / ${a.activity.loggedInToday}</div><div class="kpi-lbl">Hozir online / Bugun kirganlar</div></div>
        <div class="kpi ok"><div class="kpi-val">${a.activity.activeLiveRooms} (${a.activity.liveParticipantsNow} kishi)</div><div class="kpi-lbl">Faol jonli dars xonalari</div></div>
        <div class="kpi warn"><div class="kpi-val">${a.academics.attendanceRatePercent}% · ${a.academics.avgGradePercent}%</div><div class="kpi-lbl">Davomat · O‘rtacha o‘zlashtirish</div></div>
      </div>
      <div class="grid grid-2">
        ${renderSvgBarChart('Fakultetlar bo‘yicha talabalar', a.byFaculty.map((f) => ({ label: f.name, value: f.students })))}
        ${renderSvgBarChart('Guruhlar kesimi (Top 10)', a.byGroup.slice(0, 10).map((g) => ({ label: g.name, value: g.students })))}
      </div>
      <div class="item-grid">
        <div class="item-card accent-blue">
          <div class="item-top"><b>Server resurslari</b><span class="badge badge-blue">${esc(sys.pressure)}</span></div>
          <div class="item-meta">CPU: <b>${sys.cpuPercent}%</b> (${sys.cpuCores} vCPU)</div>
          <div class="item-meta">RAM: <b>${sys.ramUsedMb}/${sys.ramTotalMb} MB (${sys.ramPercent}%)</b></div>
        </div>
        <div class="item-card accent-teal">
          <div class="item-top"><b>Mediasoup SFU</b><span class="badge badge-teal">Jonli dars</span></div>
          <div class="item-meta">Workers: <b>${sys.sfu.workers}</b> · Routers: <b>${sys.sfu.routers}</b> · Transports: <b>${sys.sfu.transports}</b></div>
        </div>
        <div class="item-card accent-ok">
          <div class="item-top"><b>Disk va PostgreSQL</b><span class="badge ${sys.dbOk ? 'badge-ok' : 'badge-err'}">${sys.dbOk ? `OK (${sys.dbLatencyMs} ms)` : 'XATO'}</span></div>
          <div class="item-meta">Bo‘sh disk: <b>${sys.diskFreeGb} GB</b> · Storage kvota: <b>${quota.usedPercent}%</b></div>
        </div>
      </div>`;
    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'admin', title: 'Admin statistika', bodyHtml });
  });

  app.get('/monitoring', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!user.permissions.has('monitoring.view') && !user.permissions.has('tech.bugs')) return reply.code(403).send('Ruxsat yo‘q');
    const [sys, quota, hemis, errLogs, openBugs] = await Promise.all([
      Promise.resolve(resourceEngine.getSnapshot()),
      getStorageQuotaStatus(),
      getHemisPublicStats(false).catch(() => null),
      query<{ id: number; action: string; entity_type: string; ip_address: string; details: unknown; created_at: Date }>(
        `SELECT id, action, entity_type, ip_address, details, created_at FROM audit_logs
         WHERE action LIKE '%FAILED%' OR action LIKE '%ERROR%' ORDER BY created_at DESC LIMIT 30`
      ),
      query<{ id: number; title: string; description: string; page_url: string; status: string; reporter_name: string | null; created_at: Date }>(
        `SELECT b.id, b.title, b.description, b.page_url, b.status, u.full_name AS reporter_name, b.created_at
         FROM bug_reports b LEFT JOIN users u ON u.id = b.reporter_user_id
         WHERE b.status IN ('open', 'in_progress') ORDER BY b.created_at DESC LIMIT 20`
      )
    ]);
    const bodyHtml = `
      <div class="hero-banner">
        <div>
          <h2 style="margin:0;font-size:17px">Texnik Nazorat, Server &amp; SFU Monitoring</h2>
          <p class="section-sub">Real vaqtdagi server yuklamasi, Mediasoup WebRTC SFU va xavfsizlik hodisalari</p>
        </div>
        <span class="badge ${sys.dbOk ? 'badge-ok' : 'badge-err'}">${sys.dbOk ? 'Barcha tizimlar barqaror' : 'DB uzilishi'}</span>
      </div>
      <div class="grid grid-4" style="margin-bottom:14px">
        <div class="kpi blue"><div class="kpi-val">${sys.cpuPercent}%</div><div class="kpi-lbl">CPU (${sys.cpuCores} yadro · Load: ${sys.loadAvg.join(', ')})</div></div>
        <div class="kpi teal"><div class="kpi-val">${sys.ramPercent}%</div><div class="kpi-lbl">RAM ${sys.ramUsedMb}/${sys.ramTotalMb} MB · Swap ${sys.swapUsedMb} MB</div></div>
        <div class="kpi ok"><div class="kpi-val">${sys.eventLoopLagMs} ms</div><div class="kpi-lbl">Event Loop Lag · WS ulanishlar: ${sys.activeWsConnections}</div></div>
        <div class="kpi warn"><div class="kpi-val">${esc(sys.pressure)}</div><div class="kpi-lbl">Tavsiya profil: ${esc(sys.recommendedVideoProfile)}</div></div>
      </div>
      <div class="item-grid" style="margin-bottom:14px">
        <div class="item-card accent-teal">
          <div class="item-top"><b>Mediasoup SFU holati</b><span class="badge badge-teal">${sys.sfu.workers} worker</span></div>
          <div class="item-meta">Routers: <b>${sys.sfu.routers}</b> · Transports: <b>${sys.sfu.transports}</b></div>
          <div class="item-meta">Producers: <b>${sys.sfu.producers}</b> · Consumers: <b>${sys.sfu.consumers}</b></div>
        </div>
        <div class="item-card accent-blue">
          <div class="item-top"><b>Disk va Fayl xotirasi</b><span class="badge badge-blue">${quota.usedPercent}% kvota</span></div>
          <div class="item-meta">Jami: <b>${sys.diskTotalGb} GB</b> · Bo‘sh: <b>${sys.diskFreeGb} GB</b> (${sys.diskPercent}% band)</div>
        </div>
        <div class="item-card accent-ok">
          <div class="item-top"><b>PostgreSQL &amp; HEMIS API</b><span class="badge ${hemis?.ok ? 'badge-ok' : 'badge-warn'}">${hemis?.ok ? 'Ulangan' : 'Tekshirilmoqda'}</span></div>
          <div class="item-meta">DB javob vaqti: <b>${sys.dbOk ? `${sys.dbLatencyMs} ms` : 'Ulanmagan'}</b> · HEMIS: <b>student.kstu.uz</b></div>
        </div>
      </div>
      <div class="card">
        <div class="section-head">
          <h3>Foydalanuvchilar yuborgan xatolar (${openBugs.rows.length})</h3>
          <a class="btn btn-sm btn-teal" href="${bp}/bugs">Barcha murojaatlar →</a>
        </div>
        ${openBugs.rows.length
          ? `<div class="item-grid">${openBugs.rows.map((b) => `<div class="item-card accent-err">
              <div class="item-top"><span class="badge badge-err">${esc(b.status)}</span><small>${esc(fmtDate(b.created_at, true))}</small></div>
              <div class="item-title">${esc(b.title)}</div>
              <div class="item-meta">${esc(b.reporter_name || 'Foydalanuvchi')}${b.page_url ? ` · <code>${esc(b.page_url)}</code>` : ''}</div>
              <p style="margin:0;font-size:12.5px;color:var(--muted)">${esc(b.description)}</p>
            </div>`).join('')}</div>`
          : '<p style="color:var(--muted);margin:0">Hozircha ochiq bug reportlar yo‘q.</p>'}
      </div>
      <div class="card">
        <div class="section-head"><h3>Xatolik va shubhali urinishlar jurnali (${errLogs.rows.length})</h3></div>
        <div class="table-wrap"><table>
          <thead><tr><th>Vaqt</th><th>Hodisa</th><th>Ob’ekt</th><th>IP</th><th>Tafsilot</th></tr></thead>
          <tbody>${errLogs.rows.map((e) => `<tr>
            <td>${esc(fmtDate(e.created_at, true))}</td>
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
        <div class="filter-pills">
          <a class="pill ${!roleFilter ? 'is-active' : ''}" href="${bp}/directory">Barchasi</a>
          ${roleCounts.rows.map((rc) => `<a class="pill ${roleFilter === rc.primary_role ? 'is-active' : ''}" href="${bp}/directory?role=${esc(rc.primary_role)}">${esc(roleLabel(rc.primary_role))}: <b>${esc(rc.cnt)}</b></a>`).join('')}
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
        <div class="section-head"><h2>Xodimlar va O‘qituvchilar Ro‘yxati (${rows.rows.length})</h2></div>
        <div class="table-wrap"><table>
          <thead><tr><th>F.I.Sh.</th><th>Login</th><th>Rol</th><th>Fakultet</th><th>Darslar</th><th>Holat / Oxirgi kirish</th><th>Manba</th></tr></thead>
          <tbody>${rows.rows.map((r) => `<tr>
            <td><b>${esc(r.full_name)}</b></td>
            <td><code>${esc(r.login)}</code></td>
            <td><span class="badge badge-teal">${esc(roleLabel(r.primary_role))}</span></td>
            <td>${esc(r.faculty_name || '—')}</td>
            <td>${esc(r.lessons_cnt)}</td>
            <td>${r.is_online ? '<span class="badge badge-ok"><span class="live-dot"></span>Online</span>' : (r.last_login_at ? esc(fmtDate(r.last_login_at, true)) : 'Hali kirmagan')}</td>
            <td><span class="badge">${r.auth_source === 'hemis' ? 'HEMIS' : 'Mahalliy'}</span></td>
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
    if (isScopeLimitedLeadership(user.primaryRole)) return reply.redirect(`${bp}/academic-overview`);
    if (!user.permissions.has('rector.audit')) return reply.code(403).send('Ruxsat yo‘q');
    await syncAutoLessonsAndLifecycle().catch(() => {});
    const facScope = (user.primaryRole === 'dekan' || user.primaryRole === 'dekan_orinbosari') ? user.facultyId ?? null : null;

    const [lessonsHistory, teacherActivity, conflicts, execBreakdown, facDiscipline] = await Promise.all([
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
      ),
      query<{ faculty_name: string; online_pct: string; total_lessons: string }>(
        `SELECT COALESCE(f.name, 'Umumiy') AS faculty_name,
                ROUND(100.0 * COUNT(*) FILTER (WHERE l.execution_mode = 'online_held') / GREATEST(1, COUNT(*)), 1)::text AS online_pct,
                COUNT(*)::text AS total_lessons
         FROM lessons l JOIN groups g ON g.id = l.group_id LEFT JOIN faculties f ON f.id = g.faculty_id
         WHERE ($1::bigint IS NULL OR g.faculty_id = $1)
         GROUP BY COALESCE(f.name, 'Umumiy') ORDER BY COUNT(*) DESC LIMIT 10`,
        [facScope]
      )
    ]);

    const countByMode = new Map(execBreakdown.rows.map((r) => [r.execution_mode, Number(r.cnt)]));
    const onlineCnt = countByMode.get('online_held') || 0;
    const offlineCnt = countByMode.get('offline_held') || 0;
    const liveCnt = countByMode.get('live_active') || 0;
    const plannedCnt = countByMode.get('planned') || 0;
    const shortTestCnt = countByMode.get('test_short') || 0;

    const bodyHtml = `
      <div class="hero-banner">
        <div>
          <h2 style="margin:0;font-size:17px">Rektorat va Dekanat Dars Intizomi Nazorati</h2>
          <p class="section-sub">80 daqiqalik jonli darslar, o‘qituvchi faolligi (≥5 daq onlayn mezoni) va fakultetlar kesimi</p>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <a class="btn btn-sm btn-teal" href="${bp}/api/reports/rector-discipline.xlsx">⬇ Excel hisobot (.xlsx)</a>
          <a class="btn btn-sm btn-primary" href="${bp}/api/reports/rector-discipline.pdf">⬇ PDF hisobot</a>
        </div>
      </div>
      <div class="grid grid-4" style="margin-bottom:14px">
        <div class="kpi ok"><div class="kpi-val">${onlineCnt}</div><div class="kpi-lbl">Onlayn o‘tilgan (≥5 daq)</div></div>
        <div class="kpi teal"><div class="kpi-val">${offlineCnt}</div><div class="kpi-lbl">Offline o‘tilgan deb belgilangan</div></div>
        <div class="kpi blue"><div class="kpi-val">${liveCnt} / ${plannedCnt}</div><div class="kpi-lbl">Hozir jonli / Rejada</div></div>
        <div class="kpi warn"><div class="kpi-val">${shortTestCnt} · ${conflicts.rows.length}</div><div class="kpi-lbl">Qisqa test (&lt;5 daq) · To‘qnashuvlar</div></div>
      </div>

      <div class="grid grid-2">
        ${renderSvgBarChart('80 daqiqalik darslar holati (shaffof statistika)', [
          { label: 'Onlayn o‘tildi (≥5 daq)', value: onlineCnt, color: '#059669' },
          { label: 'Offline o‘tilgan', value: offlineCnt, color: '#64748b' },
          { label: 'Hozir jonli', value: liveCnt, color: '#0b4fd8' },
          { label: 'Rejalashtirilgan', value: plannedCnt, color: '#0d9488' },
          { label: 'Qisqa test (<5 daq)', value: shortTestCnt, color: '#d97706' }
        ])}
        ${renderSvgBarChart('O‘qituvchilar faolligi (Top 8 jadval yuklamasi)', teacherActivity.rows.slice(0, 8).map((t) => ({
          label: t.full_name,
          value: Number(t.scheduled_cnt)
        })))}
      </div>

      ${facDiscipline.rows.length ? renderSvgBarChart('Fakultetlar bo‘yicha darslar (Onlayn o‘tilish % va Jami)', facDiscipline.rows.map((f) => ({
        label: `${f.faculty_name} (${f.total_lessons} dars)`,
        value: Number(f.online_pct),
        suffix: '%'
      }))) : ''}

      ${conflicts.rows.length ? `<div class="card"><h3>Jadval to‘qnashuvlari</h3>
        ${conflicts.rows.map((c) => `<div class="alert alert-err">Kun ${c.weekday}: ${esc(c.group_name)} / ${esc(c.teacher_name)} (#${c.s1_id} vs #${c.s2_id})</div>`).join('')}
      </div>` : ''}

      <div class="card">
        <div class="section-head"><h3>O‘qituvchilar ishtiroki va faolligi</h3></div>
        <div class="table-wrap"><table>
          <thead><tr><th>O‘qituvchi</th><th>Rejadagi darslar</th><th>Onlayn o‘tilgan</th><th>Offline belgilangan</th><th>Oxirgi kirish</th></tr></thead>
          <tbody>${teacherActivity.rows.map((t) => `<tr>
            <td><b>${esc(t.full_name)}</b></td><td>${esc(t.scheduled_cnt)}</td><td><span class="badge badge-ok">${esc(t.online_held_cnt)}</span></td><td><span class="badge">${esc(t.offline_held_cnt)}</span></td>
            <td>${t.last_login_at ? esc(fmtDate(t.last_login_at, true)) : 'Kirmagan'}</td>
          </tr>`).join('') || '<tr><td colspan="5">O‘qituvchilar topilmadi.</td></tr>'}</tbody>
        </table></div>
      </div>

      <div class="card">
        <div class="section-head"><h3>80 daqiqalik kunlik darslar tarixi (${lessonsHistory.rows.length})</h3></div>
        <div class="table-wrap"><table>
          <thead><tr><th>Sana</th><th>Fan</th><th>Guruh</th><th>O‘qituvchi</th><th>Davomiylik</th><th>Holat</th></tr></thead>
          <tbody>${lessonsHistory.rows.map((l) => `<tr>
            <td><b>${esc(fmtDate(l.lesson_date))}</b></td>
            <td><b>${esc(l.subject_name)}</b></td><td>${esc(l.group_name)}</td><td>${esc(l.teacher_name)}</td>
            <td><span class="badge badge-blue">${l.duration_minutes} daq</span></td>
            <td>${execStatusBadge(l.execution_mode, l.teacher_active_seconds)}</td>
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
    const qObj = (req.query || {}) as { ok?: string; err?: string; filter?: string };
    const filter = String(qObj.filter || 'all').toLowerCase();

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

    const activeTasksCnt = tasks.rows.filter((t) => t.status !== 'done').length;
    const doneTasksCnt = tasks.rows.filter((t) => t.status === 'done').length;
    const urgentTasksCnt = tasks.rows.filter((t) => t.priority === 'urgent' || t.priority === 'high').length;
    const filteredTasks = tasks.rows.filter((t) => {
      if (filter === 'active') return t.status !== 'done';
      if (filter === 'done') return t.status === 'done';
      if (filter === 'urgent') return t.priority === 'urgent' || t.priority === 'high';
      return true;
    });

    const assignForm = user.permissions.has('tasks.assign')
      ? `<div class="card">
          <div class="section-head"><div><h3>Yangi xizmat topshirig‘i berish</h3><p class="section-sub">Xodim yoki bo‘lim roliga topshiriq va ijro muddatini biriktiring</p></div></div>
          <form method="post" action="${bp}/tasks/create-form" class="grid grid-3">
            <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
            <div class="field"><label>Sarlavha</label><input type="text" name="title" required placeholder="Masalan: Jadvalni tasdiqlash"></div>
            <div class="field"><label>Kimga (xodim)</label><select name="assignedTo"><option value="">— Rol bo‘yicha —</option>${staffList.rows.map((u) => `<option value="${u.id}">${esc(u.full_name)} (${esc(roleLabel(u.primary_role))})</option>`).join('')}</select></div>
            <div class="field"><label>Yoki Rol</label><select name="targetRole"><option value="">— Tanlang —</option>${ALL_ROLES.filter((r) => r.code !== 'talaba').map((r) => `<option value="${esc(r.code)}">${esc(r.label)}</option>`).join('')}</select></div>
            <div class="field"><label>Muhimlik</label><select name="priority"><option value="normal">Oddiy</option><option value="high">Yuqori</option><option value="urgent">Shoshilinch</option></select></div>
            <div class="field"><label>Muddat</label><input type="date" name="dueDate"></div>
            <div class="field" style="grid-column:1/-1"><label>Tavsif</label><textarea name="description" rows="2" placeholder="Topshiriq mazmuni..."></textarea></div>
            <div><button type="submit" class="btn btn-primary">Topshiriq berish</button></div>
          </form>
        </div>`
      : '';

    const priLabel = (p: string) => p === 'urgent' ? 'Shoshilinch' : p === 'high' ? 'Yuqori' : p === 'low' ? 'Past' : 'Oddiy';
    const taskStatusLabel = (s: string) => s === 'done' ? 'Bajarildi' : s === 'in_progress' ? 'Jarayonda' : 'Yangi';
    const bodyHtml = `
      <div class="grid grid-3" style="margin-bottom:14px">
        <div class="kpi blue"><div class="kpi-val">${tasks.rows.length}</div><div class="kpi-lbl">Jami xizmat topshiriqlari</div></div>
        <div class="kpi warn"><div class="kpi-val">${activeTasksCnt} (${urgentTasksCnt} muhim)</div><div class="kpi-lbl">Jarayondagi / Kutilayotgan</div></div>
        <div class="kpi ok"><div class="kpi-val">${doneTasksCnt}</div><div class="kpi-lbl">Bajarilgan topshiriqlar</div></div>
      </div>
      ${assignForm}
      <div class="filter-pills">
        <a class="pill ${filter === 'all' ? 'is-active' : ''}" href="${bp}/tasks?filter=all">Barchasi (${tasks.rows.length})</a>
        <a class="pill ${filter === 'active' ? 'is-active' : ''}" href="${bp}/tasks?filter=active">Faol (${activeTasksCnt})</a>
        <a class="pill ${filter === 'done' ? 'is-active' : ''}" href="${bp}/tasks?filter=done">Bajarilgan (${doneTasksCnt})</a>
        <a class="pill ${filter === 'urgent' ? 'is-active' : ''}" href="${bp}/tasks?filter=urgent">Muhim / Shoshilinch (${urgentTasksCnt})</a>
      </div>
      <div class="card">
        <div class="section-head"><div><h2>Xizmat topshiriqlari (${filteredTasks.length})</h2><p class="section-sub">Rektorat, dekanat va bo‘limlar o‘rtasidagi ijro nazorati</p></div></div>
        ${filteredTasks.length
          ? `<div class="item-grid">${filteredTasks.map((t) => `<div class="item-card ${t.status === 'done' ? 'accent-ok' : t.priority === 'urgent' ? 'accent-err' : t.priority === 'high' ? 'accent-warn' : 'accent-blue'}">
              <div class="item-top">
                <span class="badge ${t.priority === 'urgent' ? 'badge-err' : t.priority === 'high' ? 'badge-warn' : 'badge-blue'}">${esc(priLabel(t.priority))}</span>
                <span class="badge ${t.status === 'done' ? 'badge-ok' : 'badge-warn'}">${esc(taskStatusLabel(t.status))}</span>
              </div>
              <div class="item-title">${esc(t.title)}</div>
              <div class="item-meta">Beruvchi: <b>${esc(t.assigner_name)}</b> → Mas’ul: <b>${esc(t.assignee_name || roleLabel(t.target_role) || 'Umumiy')}</b>${t.due_date ? ` · Muddat: ${esc(fmtDate(t.due_date))}` : ''}</div>
              <p style="margin:0;font-size:13px;color:var(--muted)">${esc(t.description || '')}</p>
              ${t.status !== 'done' ? `<form method="post" action="${bp}/tasks/update-form/${t.id}" class="item-foot" style="display:grid;gap:6px">
                <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
                <input type="text" name="note" placeholder="Ijro izohi...">
                <div style="display:flex;gap:6px">
                  <button type="submit" name="status" value="in_progress" class="btn btn-sm">Jarayonda</button>
                  <button type="submit" name="status" value="done" class="btn btn-sm btn-teal">Bajarildi ✓</button>
                </div>
              </form>` : (t.completion_note ? `<div class="item-foot"><small>Ijro izohi: ${esc(t.completion_note)}</small></div>` : '')}
            </div>`).join('')}</div>`
          : '<p style="color:var(--muted);margin:0">Ushbu bo‘limda hozircha topshiriqlar yo‘q.</p>'}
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
    if (b.assignedTo) {
      await sendPortalNotification({
        userId: Number(b.assignedTo),
        kind: 'task',
        title: 'Yangi xizmat topshirig‘i',
        body: `${String(b.title || '').trim()} (Mas’ul sifatida biriktirildingiz)`,
        linkUrl: '/tasks'
      });
    }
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
    const [faculties, groups, subjects, teachers, usersList, schedsList] = await Promise.all([
      query<{ id: number; name: string }>('SELECT id, name FROM faculties WHERE is_active = TRUE ORDER BY name'),
      query<{ id: number; name: string; education_form: string }>('SELECT id, name, education_form FROM groups WHERE is_active = TRUE ORDER BY name'),
      query<{ id: number; name: string; code: string }>('SELECT id, name, code FROM subjects WHERE is_active = TRUE ORDER BY name'),
      query<{ id: number; full_name: string }>('SELECT t.id, u.full_name FROM teachers t JOIN users u ON u.id = t.user_id ORDER BY u.full_name'),
      query<{ id: number; login: string; full_name: string; primary_role: string; auth_source: string }>('SELECT id, login, full_name, primary_role, auth_source FROM users ORDER BY id DESC LIMIT 50'),
      query<{ id: number; weekday: number; start_time: string; subject_name: string; group_name: string }>(
        `SELECT sc.id, sc.weekday, to_char(sc.start_time,'HH24:MI') AS start_time, sub.name AS subject_name, g.name AS group_name
         FROM schedules sc JOIN subjects sub ON sub.id = sc.subject_id JOIN groups g ON g.id = sc.group_id
         WHERE sc.is_active = TRUE ORDER BY sc.weekday, sc.start_time LIMIT 120`
      )
    ]);

    const bodyHtml = `
      <div class="hero-banner">
        <div>
          <h2 style="margin:0;font-size:17px">Tuzilma, Excel import, Jadval va Almashtirish (Zamen)</h2>
          <p class="section-sub">HEMIS public sinxronlash, .xlsx talabalar importi, foydalanuvchi yaratish va jadval boshqaruvi</p>
        </div>
      </div>
      <div class="grid grid-4" style="margin-bottom:14px">
        <div class="kpi blue"><div class="kpi-val">${faculties.rows.length}</div><div class="kpi-lbl">Faol fakultetlar</div></div>
        <div class="kpi teal"><div class="kpi-val">${groups.rows.length}</div><div class="kpi-lbl">Akademik guruhlar</div></div>
        <div class="kpi ok"><div class="kpi-val">${subjects.rows.length}</div><div class="kpi-lbl">O‘quv fanlari</div></div>
        <div class="kpi violet"><div class="kpi-val">${teachers.rows.length} · ${usersList.rows.length}</div><div class="kpi-lbl">O‘qituvchilar · Oxirgi foydalanuvchilar</div></div>
      </div>

      <div class="grid grid-2">
        <div class="item-card accent-teal">
          <div class="section-head"><h3>HEMIS ommaviy tuzilmani sinxronlash</h3><span class="badge badge-teal">student.kstu.uz</span></div>
          <p style="margin:0 0 10px;color:var(--muted);font-size:13px">Public API orqali fakultetlar va yo‘nalishlarni PostgreSQL bazasiga tortish (parol/token shart emas).</p>
          <form method="post" action="${bp}/manage/sync-hemis-form">
            <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
            <button type="submit" class="btn btn-teal">HEMIS fakultetlarini sinxronlash</button>
          </form>
        </div>
        <div class="item-card accent-blue">
          <div class="section-head"><h3>Excel orqali talabalar importi (.xlsx)</h3><span class="badge badge-blue">Bulk import</span></div>
          <p style="margin:0 0 10px;color:var(--muted);font-size:13px">Ustunlar: 1-Talaba ID, 2-F.I.Sh., 3-Fakultet, 4-Guruh, 5-Kurs, 6-Ta’lim shakli.</p>
          <form method="post" action="${bp}/api/students/import-excel" enctype="multipart/form-data">
            <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
            <div class="field"><input type="file" name="file" accept=".xlsx" required></div>
            <button type="submit" class="btn btn-primary">Import qilish</button>
          </form>
        </div>
      </div>

      <div class="grid grid-3" style="margin-top:14px">
        <div class="card">
          <div class="section-head"><h3>Fakultet qo‘shish</h3></div>
          <form method="post" action="${bp}/manage/faculty-form">
            <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
            <div class="field"><label>Nomi</label><input type="text" name="name" required></div>
            <button type="submit" class="btn btn-primary btn-sm">Qo‘shish</button>
          </form>
        </div>
        <div class="card">
          <div class="section-head"><h3>Guruh qo‘shish</h3></div>
          <form method="post" action="${bp}/manage/group-form">
            <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
            <div class="field"><label>Guruh nomi</label><input type="text" name="name" required placeholder="SI-101-26"></div>
            <div class="field"><label>Fakultet</label><select name="facultyId"><option value="">—</option>${faculties.rows.map((f) => `<option value="${f.id}">${esc(f.name)}</option>`).join('')}</select></div>
            <div class="field"><label>Ta’lim shakli</label><select name="educationForm"><option value="kunduzgi">Kunduzgi</option><option value="masofaviy">Masofaviy</option><option value="sirtqi">Sirtqi</option><option value="kechki">Kechki</option></select></div>
            <button type="submit" class="btn btn-primary btn-sm">Qo‘shish</button>
          </form>
        </div>
        <div class="card">
          <div class="section-head"><h3>Fan qo‘shish</h3></div>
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
          <div class="section-head"><h3>Foydalanuvchi / Xodim / O‘qituvchi yaratish</h3></div>
          <form method="post" action="${bp}/manage/user-form" class="grid grid-2">
            <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
            <div class="field"><label>Login</label><input type="text" name="login" required></div>
            <div class="field"><label>Parol (kamida 8 belgi)</label><input type="password" name="password" required minlength="8"></div>
            <div class="field"><label>F.I.Sh.</label><input type="text" name="fullName" required></div>
            <div class="field"><label>Rol</label><select name="role">
              <option value="oqituvchi">O‘qituvchi</option>
              <option value="talaba">Talaba</option>
              <option value="dekan">Dekan</option>
              <option value="dekan_orinbosari">Dekan o‘rinbosari</option>
              <option value="kafedra_mudiri">Kafedra mudiri</option>
              <option value="kutubxonachi">Kutubxonachi</option>
              <option value="tyutor">Tyutor</option>
              <option value="texnik_xodim">Texnik xodim</option>
              <option value="prorektor">Prorektor</option>
              <option value="rektor">Rektor</option>
              <option value="admin">Admin</option>
            </select></div>
            <div class="field"><label>Guruh (talaba bo‘lsa)</label><select name="groupId"><option value="">—</option>${groups.rows.map((g) => `<option value="${g.id}">${esc(g.name)}</option>`).join('')}</select></div>
            <div style="display:flex;align-items:flex-end;padding-bottom:12px"><button type="submit" class="btn btn-teal btn-block">Yaratish</button></div>
          </form>
        </div>

        <div class="card">
          <div class="section-head"><h3>Dars jadvaliga dars qo‘shish (to‘qnashuv nazorati bilan)</h3></div>
          <form method="post" action="${bp}/manage/schedule-form" class="grid grid-2">
            <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
            <div class="field"><label>Fan</label><select name="subjectId" required>${subjects.rows.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></div>
            <div class="field"><label>Guruh</label><select name="groupId" required>${groups.rows.map((g) => `<option value="${g.id}">${esc(g.name)}</option>`).join('')}</select></div>
            <div class="field"><label>O‘qituvchi</label><select name="teacherId" required>${teachers.rows.map((t) => `<option value="${t.id}">${esc(t.full_name)}</option>`).join('')}</select></div>
            <div class="field"><label>Hafta kuni</label><select name="weekday"><option value="1">Dushanba</option><option value="2">Seshanba</option><option value="3">Chorshanba</option><option value="4">Payshanba</option><option value="5">Juma</option><option value="6">Shanba</option></select></div>
            <div class="field"><label>Boshlanish</label><input type="time" name="startTime" value="08:30" required></div>
            <div class="field"><label>Tugash</label><input type="time" name="endTime" value="09:50" required></div>
            <div style="grid-column:1/-1"><button type="submit" class="btn btn-primary">Jadvalga qo‘shish</button></div>
          </form>
        </div>
      </div>

      <div class="card">
        <div class="section-head"><div><h3>Darsga vaqtinchalik o‘rinbosar biriktirish (Zamen)</h3><p class="section-sub">Asosiy dars jadvalini buzmasdan faqat ma’lum bir kun uchun boshqa o‘qituvchi tayinlash</p></div></div>
        <form method="post" action="${bp}/manage/substitution-form" class="grid grid-4">
          <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
          <div class="field"><label>Jadvaldagi dars</label><select name="scheduleId" required>${schedsList.rows.map((sc) => `<option value="${sc.id}">${esc(WEEKDAYS[sc.weekday])} ${esc(sc.start_time)} · ${esc(sc.group_name)} · ${esc(sc.subject_name)}</option>`).join('')}</select></div>
          <div class="field"><label>O‘rinbosar o‘qituvchi</label><select name="substituteTeacherId" required>${teachers.rows.map((t) => `<option value="${t.id}">${esc(t.full_name)}</option>`).join('')}</select></div>
          <div class="field"><label>Sana</label><input type="date" name="subDate" value="${new Date().toISOString().slice(0, 10)}" required></div>
          <div class="field"><label>Sabab</label><input type="text" name="reason" placeholder="Safar / Sababli"></div>
          <div><button type="submit" class="btn btn-teal">Almashtirishni saqlash</button></div>
        </form>
      </div>

      <div class="card">
        <div class="section-head"><h3>Oxirgi foydalanuvchilar (${usersList.rows.length})</h3></div>
        <div class="table-wrap"><table>
          <thead><tr><th>Login</th><th>F.I.Sh.</th><th>Rol</th><th>Manba</th></tr></thead>
          <tbody>${usersList.rows.map((u) => `<tr><td><code>${esc(u.login)}</code></td><td><b>${esc(u.full_name)}</b></td><td><span class="badge badge-teal">${esc(roleLabel(u.primary_role))}</span></td><td><span class="badge">${u.auth_source === 'hemis' ? 'HEMIS' : 'Mahalliy'}</span></td></tr>`).join('')}</tbody>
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
    return reply.redirect(`${bp}/manage?ok=${encodeURIComponent(`Qo‘shildi: ${j.facultiesSynced} fakultet, ${j.programsSynced} yo‘nalish. Mavjud: ${j.alreadyPresent ?? 0}. O‘tkazildi: ${(j.skippedSource ?? 0) + (j.skippedExisting ?? 0)}.`)}`);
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
    const [uMeta, notifs, tgLink] = await Promise.all([
      query<{ telegram_chat_id: string }>('SELECT telegram_chat_id FROM users WHERE id = $1', [user.id]),
      query<{ title: string; body: string; link_url: string; created_at: Date }>(
        'SELECT title, body, link_url, created_at FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 8',
        [user.id]
      ),
      ensureUserTelegramLinkToken(user.id).catch(() => ({ token: '', deepLink: `https://t.me/${config.telegramBotUsername}` }))
    ]);
    const tgId = uMeta.rows[0]?.telegram_chat_id || '';
    const bodyHtml = `<div class="grid grid-2">
      <div class="card">
        <div class="section-head"><div><h2>Shaxsiy profil va xavfsizlik</h2><p class="section-sub">Hisob ma’lumotlari va interfeys sozlamalari</p></div></div>
        <div class="item-card accent-teal" style="margin-bottom:10px">
          <div><small style="color:var(--muted)">F.I.Sh.</small><br><b style="font-size:15px">${esc(user.fullName)}</b></div>
          <div class="item-meta">
            <span>Login: <code>${esc(user.login)}</code></span> ·
            <span class="badge badge-teal">${esc(roleLabel(user.primaryRole))}</span> ·
            <span class="badge">${user.authSource === 'hemis' ? 'HEMIS' : 'Mahalliy hisob'}</span>
          </div>
          <div>
            <b>2FA (MFA):</b> ${user.mfaEnabled ? '<span class="badge badge-ok">Yoqilgan</span>' : '<span class="badge badge-warn">Yoqilmagan</span>'}
            &nbsp;·&nbsp;
            <b>Ko‘rinish:</b> <span class="badge badge-blue">${user.deviceProfile === 'lite' ? 'Lite (yengil)' : 'Standard'}</span>
            (<a href="${bp}/profile?mode=lite">Lite</a> / <a href="${bp}/profile?mode=standard">Standard</a>)
          </div>
        </div>
        <div class="item-card accent-blue">
          <div class="section-head"><h3>@${esc(config.telegramBotUsername)} bildirishnomalar</h3><span class="badge ${tgId ? 'badge-ok' : ''}">${tgId ? `Ulangan (${esc(tgId)})` : 'Ulanmagan'}</span></div>
          <p style="margin:0 0 8px;color:var(--muted);font-size:12.5px">Yangi baholar, dars jadvali, topshiriqlar va bildirishnomalarni Telegramda olish uchun 1 klikda ulang:</p>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px">
            <a class="btn btn-sm btn-primary" href="${esc(tgLink.deepLink)}" target="_blank" rel="noopener">✈ @${esc(config.telegramBotUsername)} orqali 1-klik ulash ↗</a>
          </div>
          <form method="post" action="${bp}/profile/telegram-form" style="display:flex;gap:8px;align-items:center">
            <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
            <input type="text" name="telegramChatId" value="${esc(tgId)}" placeholder="Yoki Chat ID kiriting (masalan: 123456789)">
            <button type="submit" class="btn btn-sm btn-teal">Saqlash</button>
          </form>
        </div>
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
    </div>
    ${notifs.rows.length ? `<div class="card">
      <div class="section-head"><h3>So‘nggi shaxsiy bildirishnomalar</h3></div>
      ${notifs.rows.map((n) => `<div class="lesson-slot" style="padding:8px 2px"><div><b>${esc(n.title)}</b><div class="item-meta">${esc(n.body)} · ${esc(fmtDate(n.created_at, true))}</div></div>${n.link_url ? `<a class="btn btn-sm" href="${bp}${esc(n.link_url)}">Ochish</a>` : ''}</div>`).join('')}
    </div>` : ''}`;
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
