import { isPersonalPanel } from '../auth/panel-context.js';
import { scopeId } from '../academic/record-scope.js';
import { isScopeLimitedLeadership } from './leadership-policy.js';
import crypto from 'node:crypto';
import ExcelJS from 'exceljs';
import type { FastifyInstance } from 'fastify';
import PDFDocument from 'pdfkit';
import { computeStudentGpaSummary } from '../academic/gpa.js';
import { requireAuth, verifyCsrf } from '../auth/session.js';
import { config } from '../config.js';
import { query, withTransaction } from '../db/pool.js';
import { sendTelegramMessage } from '../notifications/telegram-bot.js';
import { writeAuditLog } from '../security/audit.js';
import {
  controlTypeLabel,
  esc,
  fmtDate,
  gradeSourceLabel,
  lessonTypeBadge,
  renderAppShell,
  WEEKDAYS
} from './ui-renderer.js';

export async function sendPortalNotification(params: {
  userId: number;
  kind?: string;
  title: string;
  body: string;
  linkUrl?: string;
}): Promise<void> {
  await query(
    `INSERT INTO notifications (user_id, kind, title, body, link_url) VALUES ($1, $2, $3, $4, $5)`,
    [params.userId, params.kind || 'info', params.title.slice(0, 180), params.body.slice(0, 1000), params.linkUrl || '']
  ).catch(() => {});

  if (!config.telegramBotToken) return;
  const uRes = await query<{ telegram_chat_id: string }>('SELECT telegram_chat_id FROM users WHERE id = $1', [params.userId]).catch(() => ({ rows: [] }));
  const chatId = String(uRes.rows[0]?.telegram_chat_id || '').trim();
  if (!chatId) return;

  const text = `🎓 ${params.title}\n${params.body}${params.linkUrl ? `\n🔗 ${config.publicBaseUrl}${params.linkUrl}` : ''}`;
  await sendTelegramMessage(chatId, text);
}

export async function registerPortalExtraRoutes(app: FastifyInstance): Promise<void> {
  const bp = config.basePath;

  // ---- 1. "Mening fanlarim" (Unified Subject Cards + Full Subject Study Hub) ----
  app.get('/subjects', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!isPersonalPanel(user)) return reply.code(403).send('Shaxsiy fanlar faqat talaba va o‘qituvchi kabinetida ochiladi.');
    const isStudent = user.primaryRole === 'talaba';
    const isTeacher = user.primaryRole === 'oqituvchi';

    const [subjectsRes, gpa] = await Promise.all([
      query<{
        id: number; code: string; name: string; credits: number;
        teachers: string | null; tasks_cnt: string; rec_cnt: string; lib_cnt: string; sched_cnt: string;
      }>(
        `SELECT sub.id, sub.code, sub.name, sub.credits,
                (SELECT string_agg(DISTINCT u.full_name, ', ')
                 FROM schedules sc JOIN teachers t ON t.id = sc.teacher_id JOIN users u ON u.id = t.user_id
                 WHERE sc.subject_id = sub.id AND sc.is_active = TRUE
                   AND ($1::bigint IS NULL OR sc.group_id = $1) AND ($2::bigint IS NULL OR sc.teacher_id = $2)) AS teachers,
                (SELECT COUNT(*)::text FROM assignments a WHERE a.subject_id = sub.id AND a.is_published = TRUE AND ($1::bigint IS NULL OR a.group_id IS NULL OR a.group_id = $1) AND ($2::bigint IS NULL OR a.teacher_user_id = $4)) AS tasks_cnt,
                (SELECT COUNT(*)::text FROM recordings r WHERE r.subject_id = sub.id AND r.status = 'ready' AND ($1::bigint IS NULL OR r.group_id IS NULL OR r.group_id = $1) AND ($2::bigint IS NULL OR r.teacher_user_id = $4)) AS rec_cnt,
                (SELECT COUNT(*)::text FROM library_resources lr WHERE lr.subject_id = sub.id) AS lib_cnt,
                (SELECT COUNT(*)::text FROM schedules sc2 WHERE sc2.subject_id = sub.id AND sc2.is_active = TRUE AND ($1::bigint IS NULL OR sc2.group_id = $1) AND ($2::bigint IS NULL OR sc2.teacher_id = $2)) AS sched_cnt
         FROM subjects sub
         WHERE sub.is_active = TRUE
           AND (
             EXISTS(SELECT 1 FROM schedules sc3 WHERE sc3.subject_id = sub.id AND sc3.is_active = TRUE AND ($1::bigint IS NULL OR sc3.group_id = $1) AND ($2::bigint IS NULL OR sc3.teacher_id = $2))
             OR EXISTS(SELECT 1 FROM grades gr WHERE gr.subject_id = sub.id AND gr.student_id = $3)
             OR EXISTS(SELECT 1 FROM enrollments en WHERE en.subject_id = sub.id AND en.student_id = $3)
             OR ($2::bigint > 0 AND EXISTS(SELECT 1 FROM assignments own_assignment WHERE own_assignment.subject_id = sub.id AND own_assignment.teacher_user_id = $4))
           )
         ORDER BY sub.name LIMIT 100`,
        [isStudent ? scopeId(user.groupId) ?? 0 : null, isTeacher ? scopeId(user.teacherId) ?? 0 : null, user.studentId ?? 0, user.id]
      ),
      isStudent && user.studentId ? computeStudentGpaSummary(user.studentId).catch(() => null) : Promise.resolve(null)
    ]);

    const bodyHtml = `
      <div class="hero-banner">
        <div>
          <h2 style="margin:0;font-size:17px">Mening fanlarim (${subjectsRes.rows.length})</h2>
          <p class="section-sub">Har bir fan bo‘yicha dars jadvali, o‘qituvchi, baholar, topshiriqlar, video yozuvlar va kutubxona materiallari bitta joyda</p>
        </div>
        <a class="btn btn-sm btn-teal" href="${bp}/grades">Umumiy GPA &amp; Baholar →</a>
      </div>
      ${subjectsRes.rows.length
        ? `<div class="item-grid">
            ${subjectsRes.rows.map((s) => {
              const sg = gpa?.bySubject.find((x) => x.subjectId === s.id);
              const accent = sg ? (sg.avgPercent >= 85 ? 'accent-ok' : sg.avgPercent >= 70 ? 'accent-blue' : 'accent-warn') : 'accent-teal';
              return `<div class="item-card ${accent}">
                <div class="item-top">
                  <span class="badge badge-blue">${esc(s.code)} · ${s.credits} kredit</span>
                  ${sg ? `<span class="badge badge-ok">${sg.avgPercent}% (${sg.gradePoint5.toFixed(1)})</span>` : `<span class="badge">${esc(s.sched_cnt)} para/hafta</span>`}
                </div>
                <div class="item-title">${esc(s.name)}</div>
                <div class="item-meta">O‘qituvchi: <b>${esc(s.teachers || 'Biriktirilmagan')}</b></div>
                ${sg ? `<div class="progress-track"><div class="progress-fill" style="width:${Math.min(100, sg.avgPercent)}%"></div></div>` : ''}
                <div class="item-meta">
                  <span class="badge">Topshiriq: ${esc(s.tasks_cnt)}</span>
                  <span class="badge">Yozuvlar: ${esc(s.rec_cnt)}</span>
                  <span class="badge">Kitoblar: ${esc(s.lib_cnt)}</span>
                </div>
                <div class="item-foot">
                  <span class="badge badge-teal">Yagona fan xabari</span>
                  <a class="btn btn-sm btn-primary" href="${bp}/subjects/${s.id}">Fan sahifasiga →</a>
                </div>
              </div>`;
            }).join('')}
          </div>`
        : '<div class="card"><p style="color:var(--muted);margin:0">Sizga hozircha faol fanlar biriktirilmagan.</p></div>'}`;

    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'subjects', title: 'Mening fanlarim', bodyHtml });
  });

  app.get<{ Params: { id: string } }>('/subjects/:id', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!isPersonalPanel(user)) return reply.code(403).send('Shaxsiy fanlar faqat talaba va o‘qituvchi kabinetida ochiladi.');
    const subjectId = scopeId(req.params.id);
    if (!subjectId) return reply.code(404).send('Fan topilmadi');
    const isStudent = user.primaryRole === 'talaba';
    const groupId = isStudent ? scopeId(user.groupId) ?? 0 : null;
    const teacherId = !isStudent ? scopeId(user.teacherId) ?? 0 : null;
    const ownerId = isStudent ? null : user.id;
    const subjectParams = [subjectId, groupId, teacherId, user.studentId ?? 0, ownerId];
    const subjRes = await query<{ id: number; code: string; name: string; credits: number }>(
      `SELECT sub.id, sub.code, sub.name, sub.credits FROM subjects sub
       WHERE sub.id = $1 AND sub.is_active = TRUE AND (
         EXISTS (SELECT 1 FROM schedules scoped WHERE scoped.subject_id = sub.id AND scoped.is_active = TRUE
           AND ($2::bigint IS NULL OR scoped.group_id = $2) AND ($3::bigint IS NULL OR scoped.teacher_id = $3))
         OR EXISTS (SELECT 1 FROM grades scoped_grade WHERE scoped_grade.subject_id = sub.id AND scoped_grade.student_id = $4)
         OR EXISTS (SELECT 1 FROM enrollments scoped_enrollment WHERE scoped_enrollment.subject_id = sub.id AND scoped_enrollment.student_id = $4)
         OR ($3::bigint > 0 AND EXISTS (SELECT 1 FROM assignments own_assignment WHERE own_assignment.subject_id = sub.id AND own_assignment.teacher_user_id = $5))
       )`, subjectParams);
    const subj = subjRes.rows[0];
    if (!subj) return reply.code(404).send('Fan topilmadi');

    const [scheds, grades, tasks, recs, libs] = await Promise.all([
      query<{ weekday: number; start_time: string; end_time: string; room: string; lesson_type: string; teacher_name: string; group_name: string }>(
        `SELECT s.weekday, to_char(s.start_time,'HH24:MI') AS start_time, to_char(s.end_time,'HH24:MI') AS end_time,
                s.room, s.lesson_type, u.full_name AS teacher_name, g.name AS group_name
         FROM schedules s JOIN teachers t ON t.id = s.teacher_id JOIN users u ON u.id = t.user_id JOIN groups g ON g.id = s.group_id
         WHERE s.subject_id = $1 AND s.is_active = TRUE
           AND ($2::bigint IS NULL OR s.group_id = $2) AND ($3::bigint IS NULL OR s.teacher_id = $3)
         ORDER BY s.weekday, s.start_time`,
        [subjectId, groupId, teacherId]
      ),
      user.studentId
        ? query<{ score: string; max_score: string; control_type: string; source_type: string; graded_at: Date | null; created_at: Date }>(
            `SELECT score::text, max_score::text, control_type, source_type, graded_at, created_at
             FROM grades WHERE student_id = $1 AND subject_id = $2
             ORDER BY COALESCE(graded_at, created_at) DESC LIMIT 40`,
            [user.studentId, subjectId]
          )
        : Promise.resolve({ rows: [] }),
      query<{ id: number; title: string; description: string; max_score: string; due_at: Date | null; source: string }>(
        `SELECT id, title, description, max_score::text, due_at, source
         FROM assignments WHERE subject_id = $1 AND is_published = TRUE
           AND ($2::bigint IS NULL OR group_id IS NULL OR group_id = $2)
           AND ($3::bigint IS NULL OR teacher_user_id = $3)
         ORDER BY due_at ASC NULLS LAST, id DESC LIMIT 30`,
        [subjectId, groupId, ownerId]
      ),
      query<{ id: string; title: string; file_id: string | null; duration_seconds: number; created_at: Date }>(
        `SELECT id, title, file_id, duration_seconds, created_at FROM recordings
         WHERE subject_id = $1 AND status = 'ready'
           AND ($2::bigint IS NULL OR group_id IS NULL OR group_id = $2)
           AND ($3::bigint IS NULL OR teacher_user_id = $3)
         ORDER BY created_at DESC LIMIT 20`,
        [subjectId, groupId, ownerId]
      ),
      query<{ title: string; author: string; resource_type: string; file_id: string | null; external_url: string }>(
        `SELECT title, author, resource_type, file_id, external_url FROM library_resources WHERE subject_id = $1 ORDER BY created_at DESC LIMIT 20`,
        [subjectId]
      )
    ]);

    const bodyHtml = `
      <div class="hero-banner">
        <div>
          <span class="badge badge-blue">${esc(subj.code)} · ${subj.credits} kredit</span>
          <h2 style="margin:6px 0 2px;font-size:18px">${esc(subj.name)}</h2>
          <p class="section-sub">Fan bo‘yicha barcha darslar, baholar, topshiriqlar, videolar va adabiyotlar</p>
        </div>
        <a class="btn btn-sm" href="${bp}/subjects">← Barcha fanlar</a>
      </div>

      <div class="grid grid-2">
        <div class="card">
          <div class="section-head"><h3>Dars jadvali va o‘qituvchilar</h3></div>
          ${scheds.rows.length
            ? scheds.rows.map((s) => `<div class="lesson-slot" style="padding:8px 2px">
                <div><b>${esc(WEEKDAYS[s.weekday])} · ${esc(s.start_time)}–${esc(s.end_time)}</b> ${lessonTypeBadge(s.lesson_type)}<div class="item-meta">${esc(s.teacher_name)} · ${esc(s.group_name)} · Xona: ${esc(s.room || 'Onlayn')}</div></div>
              </div>`).join('')
            : '<p style="color:var(--muted);margin:0">Jadval yozuvi yo‘q.</p>'}
        </div>

        <div class="card">
          <div class="section-head"><h3>Baholarim (${grades.rows.length})</h3><a class="btn btn-sm" href="${bp}/grades">Batafsil</a></div>
          ${grades.rows.length
            ? `<div class="grade-chips">${grades.rows.map((g) => {
                const pct = Math.round((Number(g.score) / Math.max(1, Number(g.max_score))) * 100);
                const cls = pct >= 85 ? 'g5' : pct >= 70 ? 'g4' : pct >= 55 ? 'g3' : 'g2';
                return `<div class="grade-chip ${cls}"><b>${esc(g.score)}/${esc(g.max_score)}</b><br><small>${esc(controlTypeLabel(g.control_type))}<br>${g.graded_at ? esc(fmtDate(g.graded_at)) : esc(gradeSourceLabel(g.source_type))}</small></div>`;
              }).join('')}</div>`
            : '<p style="color:var(--muted);margin:0">Bu fan bo‘yicha hali baho yo‘q.</p>'}
        </div>
      </div>

      <div class="grid grid-2">
        <div class="card">
          <div class="section-head"><h3>Topshiriqlar (${tasks.rows.length})</h3><a class="btn btn-sm" href="${bp}/courses">Topshirish →</a></div>
          ${tasks.rows.map((t) => `<div class="lesson-slot" style="padding:8px 2px"><div><b>${esc(t.title)}</b> ${t.source === 'hemis' ? '<span class="badge badge-teal">HEMIS</span>' : ''}<div class="item-meta">Maks: ${esc(t.max_score)}${t.due_at ? ` · Muddat: ${esc(fmtDate(t.due_at))}` : ''}</div><small style="color:var(--muted)">${esc(t.description)}</small></div></div>`).join('') || '<p style="color:var(--muted);margin:0">Topshiriqlar yo‘q.</p>'}
        </div>

        <div class="card">
          <div class="section-head"><h3>Dars yozuvlari va adabiyotlar</h3></div>
          ${recs.rows.map((r) => `<div class="lesson-slot" style="padding:8px 2px"><div><b>▶ ${esc(r.title)}</b><div class="item-meta">${Math.max(1, Math.round(r.duration_seconds / 60))} daq · ${esc(fmtDate(r.created_at))}</div></div>${r.file_id ? `<a class="btn btn-sm btn-teal" href="${bp}/api/files/${esc(r.file_id)}" target="_blank">Ko‘rish</a>` : ''}</div>`).join('')}
          ${libs.rows.map((l) => `<div class="lesson-slot" style="padding:8px 2px"><div><b>▤ ${esc(l.title)}</b><div class="item-meta">${esc(l.author || 'Muallif')}</div></div>${l.file_id ? `<div style="display:flex;gap:4px;flex-wrap:wrap"><a class="btn btn-sm btn-teal" href="${bp}/files/${esc(l.file_id)}/view?board=1">🖥️ Doskada</a><a class="btn btn-sm" href="${bp}/files/${esc(l.file_id)}/view">👁 Ochish</a><a class="btn btn-sm" href="${bp}/api/files/${esc(l.file_id)}?download=1">⬇</a></div>` : l.external_url ? `<a class="btn btn-sm" href="${esc(l.external_url)}" target="_blank">Havola</a>` : ''}</div>`).join('')}
          ${user.permissions.has('library.manage') ? `<form method="post" action="${bp}/library/create-form" enctype="multipart/form-data" style="margin-top:10px;padding-top:10px;border-top:1px solid var(--border);display:grid;gap:6px">
            <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
            <input type="hidden" name="subjectId" value="${subj.id}">
            <input type="hidden" name="redirectTo" value="${bp}/subjects/${subj.id}">
            <input type="hidden" name="author" value="${esc(user.fullName)}">
            <div style="font-weight:700;font-size:13px">➕ Fanga yangi material yuklash</div>
            <div style="display:flex;gap:6px;flex-wrap:wrap">
              <input type="text" name="title" required placeholder="Material nomi (Ma’ruza / Slayd)..." style="flex:1;min-width:160px">
              <select name="resourceType"><option value="slides">Slayd</option><option value="lecture_notes">Ma’ruza matni</option><option value="manual">Qo‘llanma</option><option value="book">Kitob</option></select>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
              <input type="file" name="file" required style="flex:1;min-width:160px">
              <button type="submit" class="btn btn-sm btn-primary">Yuklash</button>
            </div>
          </form>` : ''}
          ${!recs.rows.length && !libs.rows.length ? '<p style="color:var(--muted);margin:0">Yozuvlar va adabiyotlar hozircha qo‘shilmagan.</p>' : ''}
        </div>
      </div>`;

    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'subjects', title: subj.name, bodyHtml });
  });

  // ---- 2. Classroom QR / 6-Char PIN Attendance ----
  app.post('/attendance/qr-generate-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    if (!user.permissions.has('attendance.manage')) return reply.code(403).send('Ruxsat yo‘q');

    const b = (req.body || {}) as { scheduleId?: string };
    const scheduleId = b.scheduleId ? Number(b.scheduleId) : null;
    const token = crypto.randomBytes(3).toString('hex').toUpperCase();
    await query(
      `INSERT INTO qr_attendance_tokens (token, schedule_id, teacher_user_id, expires_at)
       VALUES ($1, $2, $3, NOW() + INTERVAL '2 minutes')`,
      [token, scheduleId, user.id]
    );
    return reply.redirect(`${bp}/attendance?qr=${encodeURIComponent(token)}&ok=${encodeURIComponent(`Davomat kodi yaratildi (2 daqiqa amal qiladi): ${token}`)}`);
  });

  async function processQrAttendanceCheckin(studentId: number, tokenRaw: string, userId: number): Promise<string> {
    const token = tokenRaw.trim().toUpperCase();
    if (!token) throw new Error('Davomat kodini kiriting');
    const tkRes = await query<{ id: number; schedule_id: number | null; expires_at: Date }>(
      `SELECT id, schedule_id, expires_at FROM qr_attendance_tokens WHERE token = $1 ORDER BY id DESC LIMIT 1`,
      [token]
    );
    const tk = tkRes.rows[0];
    if (!tk || tk.expires_at.getTime() < Date.now()) {
      throw new Error('Kod noto‘g‘ri yoki muddati (2 daqiqa) tugagan');
    }
    await query(
      `INSERT INTO attendance (lesson_id, schedule_id, student_id, attendance_date, status, method, note, updated_by)
       VALUES (NULL, $1, $2, CURRENT_DATE, 'present', 'qr_pin', $3, $4)
       ON CONFLICT (COALESCE(lesson_id, 0), COALESCE(schedule_id, 0), student_id, attendance_date)
       DO UPDATE SET status = 'present', method = 'qr_pin', updated_at = NOW()`,
      [tk.schedule_id ?? null, studentId, `QR/PIN davomat (${token})`, userId]
    );
    return token;
  }

  app.post('/attendance/qr-checkin-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    if (!user.studentId) return reply.redirect(`${bp}/attendance?err=${encodeURIComponent('Faqat talabalar belgilay oladi')}`);
    const b = (req.body || {}) as { token?: string };
    try {
      await processQrAttendanceCheckin(user.studentId, String(b.token || ''), user.id);
      return reply.redirect(`${bp}/attendance?ok=${encodeURIComponent('Auditoriya davomatingiz tasdiqlandi ✓')}`);
    } catch (err) {
      return reply.redirect(`${bp}/attendance?err=${encodeURIComponent(err instanceof Error ? err.message : 'Xatolik')}`);
    }
  });

  app.get<{ Params: { token: string } }>('/attendance/qr/:token', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!user.studentId) return reply.redirect(`${bp}/attendance?err=${encodeURIComponent('Faqat talaba hisobidan belgilanadi')}`);
    try {
      await processQrAttendanceCheckin(user.studentId, req.params.token, user.id);
      return reply.redirect(`${bp}/attendance?ok=${encodeURIComponent('QR davomat tasdiqlandi ✓')}`);
    } catch (err) {
      return reply.redirect(`${bp}/attendance?err=${encodeURIComponent(err instanceof Error ? err.message : 'Kod muddati tugagan')}`);
    }
  });

  // ---- 3. Bulk Excel Exam Import & Exam Auto-Save Draft ----
  app.post('/exams/import-excel', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!user.permissions.has('exams.manage')) return reply.code(403).send('Ruxsat yo‘q');

    let title = '';
    let subjectId = 0;
    let groupId: number | null = null;
    let examType = 'midterm';
    let durationMinutes = 30;
    let csrfVal = '';
    let fileBuf: Buffer | null = null;

    if (req.isMultipart()) {
      for await (const part of req.parts()) {
        if (part.type === 'file') {
          fileBuf = await part.toBuffer();
        } else if (part.fieldname === '_csrf') csrfVal = String(part.value || '');
        else if (part.fieldname === 'title') title = String(part.value || '').trim();
        else if (part.fieldname === 'subjectId') subjectId = Number(part.value || 0);
        else if (part.fieldname === 'groupId') groupId = part.value ? Number(part.value) : null;
        else if (part.fieldname === 'examType') examType = String(part.value || 'midterm');
        else if (part.fieldname === 'durationMinutes') durationMinutes = Math.max(5, Number(part.value || 30));
      }
    }
    if (csrfVal !== user.csrfToken) return reply.code(403).send('CSRF xato');
    if (!fileBuf || !title || !subjectId) {
      return reply.redirect(`${bp}/exams?err=${encodeURIComponent('Test nomi, fan va .xlsx faylni kiriting')}`);
    }

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(fileBuf as never);
    const ws = wb.worksheets[0];
    if (!ws) return reply.redirect(`${bp}/exams?err=${encodeURIComponent('Excel varaqasi topilmadi')}`);

    const questions: Array<{ qText: string; opts: string[]; pts: number }> = [];
    ws.eachRow((row, rowNum) => {
      if (rowNum === 1) return; // skip header row
      const qText = String(row.getCell(1).text || '').trim();
      const optA = String(row.getCell(2).text || '').trim();
      const optB = String(row.getCell(3).text || '').trim();
      const optC = String(row.getCell(4).text || '').trim();
      const optD = String(row.getCell(5).text || '').trim();
      const pts = Math.max(0.5, Number(row.getCell(6).value || 1) || 1);
      if (qText && optA && optB) {
        questions.push({ qText, opts: [optA, optB, optC, optD].filter(Boolean), pts });
      }
    });

    if (!questions.length) {
      return reply.redirect(`${bp}/exams?err=${encodeURIComponent('Excel faylda yaroqli savollar topilmadi (2-qatordan boshlab kiriting)')}`);
    }

    await withTransaction(async (client) => {
      const eRes = await client.query<{ id: number }>(
        `INSERT INTO exams (subject_id, group_id, created_by, title, exam_type, duration_minutes, is_published)
         VALUES ($1, $2, $3, $4, $5, $6, TRUE) RETURNING id`,
        [subjectId, groupId, user.id, title.slice(0, 200), ['quiz', 'midterm', 'final'].includes(examType) ? examType : 'midterm', durationMinutes]
      );
      const examId = eRes.rows[0].id;
      for (const q of questions) {
        await client.query(
          `INSERT INTO questions (exam_id, subject_id, created_by, question_text, question_type, options_json, correct_answer_json, points)
           VALUES ($1, $2, $3, $4, 'single_choice', $5::jsonb, '0'::jsonb, $6)`,
          [examId, subjectId, user.id, q.qText, JSON.stringify(q.opts), q.pts]
        );
      }
    });

    return reply.redirect(`${bp}/exams?ok=${encodeURIComponent(`Excel orqali ${questions.length} ta savolli test yaratildi`)}`);
  });

  app.post<{ Params: { attemptId: string } }>('/api/exam-attempts/:attemptId/draft', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send({ ok: false });
    if (!user.studentId) return reply.code(403).send({ ok: false });
    const attemptId = Number(req.params.attemptId);
    const body = (req.body || {}) as { answers?: Record<string, unknown> };
    await query(
      `UPDATE exam_attempts SET answers_draft = $1::jsonb
       WHERE id = $2 AND student_id = $3 AND status = 'in_progress'`,
      [JSON.stringify(body.answers || {}), attemptId, user.studentId]
    );
    return { ok: true };
  });

  // ---- 4. Dean / Prorektor Temporary Schedule Substitution (Zamen) ----
  app.post('/manage/substitution-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    if (!user.permissions.has('schedule.manage') && !user.permissions.has('rector.audit')) {
      return reply.code(403).send('Ruxsat yo‘q');
    }
    const b = (req.body || {}) as { scheduleId?: string; substituteTeacherId?: string; subDate?: string; reason?: string };
    const scheduleId = Number(b.scheduleId || 0);
    const subTeacherId = Number(b.substituteTeacherId || 0);
    const subDate = String(b.subDate || new Date().toISOString().slice(0, 10));
    if (!scheduleId || !subTeacherId) {
      return reply.redirect(`${bp}/manage?err=${encodeURIComponent('Dars va o‘rinbosar o‘qituvchini tanlang')}`);
    }

    await query(
      `INSERT INTO schedule_substitutions (schedule_id, sub_date, substitute_teacher_id, reason, created_by)
       VALUES ($1, $2::date, $3, $4, $5)
       ON CONFLICT (schedule_id, sub_date) DO UPDATE SET substitute_teacher_id = EXCLUDED.substitute_teacher_id, reason = EXCLUDED.reason`,
      [scheduleId, subDate, subTeacherId, String(b.reason || 'Vaqtinchalik almashtirish').slice(0, 200), user.id]
    );
    await query(
      `UPDATE lessons SET teacher_id = $1 WHERE schedule_id = $2 AND lesson_date = $3::date`,
      [subTeacherId, scheduleId, subDate]
    ).catch(() => {});

    const tUserRes = await query<{ user_id: number }>('SELECT user_id FROM teachers WHERE id = $1', [subTeacherId]);
    if (tUserRes.rows[0]) {
      await sendPortalNotification({
        userId: tUserRes.rows[0].user_id,
        kind: 'schedule',
        title: 'Vaqtinchalik dars biriktirildi (Zamen)',
        body: `${subDate} sanasidagi #${scheduleId} darsga o‘rinbosar etib biriktirildingiz.`,
        linkUrl: '/schedule'
      });
    }
    return reply.redirect(`${bp}/manage?ok=${encodeURIComponent('O‘qituvchi almashtirish (Zamen) saqlandi')}`);
  });

  // ---- 5. Rectorat Discipline Excel & PDF Exports ----
  app.get('/api/reports/rector-discipline.xlsx', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (isScopeLimitedLeadership(user.primaryRole)) return reply.code(403).send('Faqat o‘z doirangizdagi hisobotni ko‘ring');
    if (!user.permissions.has('rector.audit') && !user.permissions.has('reports.export')) {
      return reply.code(403).send('Ruxsat yo‘q');
    }
    const rows = await query<{
      lesson_date: Date; subject_name: string; group_name: string; teacher_name: string;
      faculty_name: string | null; execution_mode: string; teacher_active_seconds: number; duration_minutes: number;
    }>(
      `SELECT l.lesson_date, sub.name AS subject_name, g.name AS group_name, u.full_name AS teacher_name,
              f.name AS faculty_name, l.execution_mode, l.teacher_active_seconds, l.duration_minutes
       FROM lessons l
       JOIN subjects sub ON sub.id = l.subject_id
       JOIN groups g ON g.id = l.group_id
       LEFT JOIN faculties f ON f.id = g.faculty_id
       JOIN teachers t ON t.id = l.teacher_id
       JOIN users u ON u.id = t.user_id
       ORDER BY l.lesson_date DESC, l.id DESC LIMIT 2000`
    );

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('80-daq Dars Intizomi');
    ws.addRow(['Sana', 'Fakultet', 'Guruh', 'Fan', 'O‘qituvchi', 'Davomiylik (daq)', 'Onlayn faollik (soniya)', 'Holat']);
    for (const r of rows.rows) {
      ws.addRow([
        fmtDate(r.lesson_date),
        r.faculty_name || '-',
        r.group_name,
        r.subject_name,
        r.teacher_name,
        r.duration_minutes,
        r.teacher_active_seconds,
        r.execution_mode
      ]);
    }
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    reply.header('Content-Disposition', 'attachment; filename="rektorat-dars-intizomi.xlsx"');
    return reply.send(buf);
  });

  app.get('/api/reports/rector-discipline.pdf', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (isScopeLimitedLeadership(user.primaryRole)) return reply.code(403).send('Faqat o‘z doirangizdagi hisobotni ko‘ring');
    if (!user.permissions.has('rector.audit') && !user.permissions.has('reports.export')) {
      return reply.code(403).send('Ruxsat yo‘q');
    }
    const facRows = await query<{ faculty_name: string; total: string; online_cnt: string; offline_cnt: string; short_cnt: string }>(
      `SELECT COALESCE(f.name, 'Umumiy') AS faculty_name,
              COUNT(l.id)::text AS total,
              COUNT(*) FILTER (WHERE l.execution_mode = 'online_held')::text AS online_cnt,
              COUNT(*) FILTER (WHERE l.execution_mode = 'offline_held')::text AS offline_cnt,
              COUNT(*) FILTER (WHERE l.execution_mode = 'test_short')::text AS short_cnt
       FROM lessons l
       JOIN groups g ON g.id = l.group_id
       LEFT JOIN faculties f ON f.id = g.faculty_id
       GROUP BY COALESCE(f.name, 'Umumiy') ORDER BY COUNT(l.id) DESC`
    );

    const doc = new PDFDocument({ margin: 40, size: 'A4' });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));

    doc.fontSize(15).text(config.institutionName, { align: 'center' });
    doc.fontSize(12).text('Rektorat · 80 daqiqalik darslar shaffof nazorat hisoboti', { align: 'center' });
    doc.moveDown();
    doc.fontSize(10).text(`Tayyorlandi: ${fmtDate(new Date(), true)} · Mas'ul: ${user.fullName}`);
    doc.moveDown();
    for (const f of facRows.rows) {
      doc.text(`${f.faculty_name}: Jami ${f.total} | Onlayn (>=5 daq): ${f.online_cnt} | Offline: ${f.offline_cnt} | Qisqa test (<5 daq): ${f.short_cnt}`);
    }
    doc.end();
    const pdfBuf = await done;
    reply.header('Content-Type', 'application/pdf');
    reply.header('Content-Disposition', 'attachment; filename="rektorat-intizom.pdf"');
    return reply.send(pdfBuf);
  });

  // ---- 6. 1-Click User Issue / Bug Reporting -> Texnik xodim ----
  app.get('/bugs', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const qObj = (req.query || {}) as { ok?: string; err?: string; from?: string };
    const isTech = user.permissions.has('monitoring.view') || user.permissions.has('tech.bugs');

    const rows = await query<{
      id: number; title: string; description: string; page_url: string;
      device_profile: string; status: string; tech_note: string; reporter_name: string | null; created_at: Date;
    }>(
      `SELECT b.id, b.title, b.description, b.page_url, b.device_profile, b.status, b.tech_note,
              u.full_name AS reporter_name, b.created_at
       FROM bug_reports b
       LEFT JOIN users u ON u.id = b.reporter_user_id
       WHERE ($1 = TRUE OR b.reporter_user_id = $2)
       ORDER BY (b.status = 'open') DESC, b.created_at DESC LIMIT 80`,
      [isTech, user.id]
    );

    const statusBadge = (s: string) => s === 'resolved'
      ? '<span class="badge badge-ok">Hal qilindi</span>'
      : s === 'in_progress'
      ? '<span class="badge badge-blue">Tekshirilmoqda</span>'
      : s === 'dismissed'
      ? '<span class="badge">Rad etildi</span>'
      : '<span class="badge badge-err">Ochiq</span>';

    const bodyHtml = `
      <div class="hero-banner">
        <div>
          <h2 style="margin:0;font-size:17px">Texnik yordam va xato xabari</h2>
          <p class="section-sub">Platformada biror xatolik yoki noqulaylik sezsangiz yuboring — xabar darhol texnik xodimlarga boradi</p>
        </div>
      </div>

      <div class="card">
        <div class="section-head"><h3>Yangi xabar yuborish</h3></div>
        <form method="post" action="${bp}/bugs/create-form" class="grid grid-2">
          <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
          <div class="field"><label>Qisqacha sarlavha</label><input type="text" name="title" required placeholder="Masalan: Jadvalda dars ko‘rinmadi yoki ovoz eshitilmadi"></div>
          <div class="field"><label>Qaysi sahifada?</label><input type="text" name="pageUrl" value="${esc(qObj.from || '')}" placeholder="Masalan: /v3/room/... yoki /v3/grades"></div>
          <div class="field" style="grid-column:1/-1"><label>Batafsil tavsif</label><textarea name="description" rows="2" required placeholder="Nima bo‘lganini yozing..."></textarea></div>
          <div><button type="submit" class="btn btn-primary">Texnik xodimga yuborish</button></div>
        </form>
      </div>

      <div class="card">
        <div class="section-head"><h3>Yuborilgan murojaatlar (${rows.rows.length})</h3></div>
        ${rows.rows.length
          ? `<div class="item-grid">${rows.rows.map((r) => `<div class="item-card ${r.status === 'resolved' ? 'accent-ok' : r.status === 'open' ? 'accent-err' : 'accent-blue'}">
              <div class="item-top">${statusBadge(r.status)}<span class="badge">${esc(r.device_profile)}</span></div>
              <div class="item-title">${esc(r.title)}</div>
              <div class="item-meta">${esc(r.reporter_name || 'Foydalanuvchi')} · ${esc(fmtDate(r.created_at, true))}${r.page_url ? ` · <code>${esc(r.page_url)}</code>` : ''}</div>
              <p style="margin:0;font-size:13px;color:var(--muted)">${esc(r.description)}</p>
              ${r.tech_note ? `<div class="alert alert-ok" style="margin:4px 0 0;padding:6px 8px;font-size:12px">Texnik izoh: ${esc(r.tech_note)}</div>` : ''}
              ${isTech && r.status !== 'resolved' ? `<form method="post" action="${bp}/bugs/resolve-form/${r.id}" class="item-foot" style="display:grid;gap:6px">
                <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
                <input type="text" name="techNote" placeholder="Texnik yechim izohi...">
                <div style="display:flex;gap:6px">
                  <button type="submit" name="status" value="in_progress" class="btn btn-sm">Jarayonda</button>
                  <button type="submit" name="status" value="resolved" class="btn btn-sm btn-teal">Hal qilindi ✓</button>
                </div>
              </form>` : ''}
            </div>`).join('')}</div>`
          : '<p style="color:var(--muted);margin:0">Hozircha muammo xabarlari yo‘q.</p>'}
      </div>`;

    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'bugs', title: 'Muammo xabar qilish', bodyHtml, flash: { ok: qObj.ok, err: qObj.err } });
  });

  app.post('/bugs/create-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    const b = (req.body || {}) as { title?: string; pageUrl?: string; description?: string };
    await query(
      `INSERT INTO bug_reports (reporter_user_id, page_url, title, description, device_profile, user_agent)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        user.id,
        String(b.pageUrl || '').slice(0, 300),
        String(b.title || '').trim().slice(0, 200),
        String(b.description || '').trim().slice(0, 2000),
        user.deviceProfile,
        String(req.headers['user-agent'] || '').slice(0, 240)
      ]
    );
    await writeAuditLog({ actorUserId: user.id, action: 'BUG_REPORT_CREATED', entityType: 'bug_reports' });
    return reply.redirect(`${bp}/bugs?ok=${encodeURIComponent('Xabaringiz texnik xodimlarga yuborildi ✓')}`);
  });

  app.post<{ Params: { id: string } }>('/bugs/resolve-form/:id', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    if (!user.permissions.has('monitoring.view') && !user.permissions.has('tech.bugs')) {
      return reply.code(403).send('Ruxsat yo‘q');
    }
    const b = (req.body || {}) as { status?: string; techNote?: string };
    const status = b.status === 'resolved' ? 'resolved' : b.status === 'dismissed' ? 'dismissed' : 'in_progress';
    const upd = await query<{ reporter_user_id: number | null; title: string }>(
      `UPDATE bug_reports SET status = $1, tech_note = COALESCE(NULLIF($2, ''), tech_note), resolved_by = $3, updated_at = NOW()
       WHERE id = $4 RETURNING reporter_user_id, title`,
      [status, String(b.techNote || '').slice(0, 500), user.id, Number(req.params.id)]
    );
    if (upd.rows[0]?.reporter_user_id) {
      await sendPortalNotification({
        userId: upd.rows[0].reporter_user_id,
        kind: 'bug',
        title: `Texnik murojaat yangilandi (${status === 'resolved' ? 'Hal qilindi' : 'Jarayonda'})`,
        body: upd.rows[0].title,
        linkUrl: '/bugs'
      });
    }
    return reply.redirect(`${bp}/bugs?ok=${encodeURIComponent('Murojaat holati yangilandi')}`);
  });

  // ---- 7. Link Telegram Chat ID on Profile ----
  app.post('/profile/telegram-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    const b = (req.body || {}) as { telegramChatId?: string };
    const chatId = String(b.telegramChatId || '').trim().slice(0, 64);
    await query('UPDATE users SET telegram_chat_id = $1, updated_at = NOW() WHERE id = $2', [chatId, user.id]);
    return reply.redirect(`${bp}/profile?ok=${encodeURIComponent(chatId ? 'Telegram ID saqlandi ✓' : 'Telegram ulanishi o‘chirildi')}`);
  });
}
