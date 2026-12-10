import type { FastifyInstance } from 'fastify';
import { requireAuth, verifyCsrf } from '../auth/session.js';
import { config } from '../config.js';
import { query, withTransaction } from '../db/pool.js';
import { writeAuditLog } from '../security/audit.js';
import { esc, renderAppShell } from './ui-renderer.js';
import { z } from 'zod';
import { publicAssistantBody, publicAssistantPayload, publicAssistantTopics, isPublicAssistantStaff } from './public-assistant-policy.js';


const scheduleProposalRowSchema = z.object({
  subjectId: z.number().int().positive(),
  subjectName: z.string().min(1).max(180),
  groupId: z.number().int().positive(),
  groupName: z.string().min(1).max(180),
  teacherId: z.number().int().positive(),
  teacherName: z.string().min(1).max(180),
  weekday: z.number().int().min(1).max(7),
  startTime: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
  endTime: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
  room: z.string().trim().max(64).default(''),
  lessonType: z.enum(['lecture', 'practice', 'seminar', 'lab']).default('lecture'),
  deliveryMode: z.enum(['online', 'hybrid', 'offline']).default('offline')
}).refine((row) => row.endTime > row.startTime, { message: 'Tugash vaqti boshlanish vaqtidan keyin bo‘lishi kerak' });

const scheduleImportSchema = z.object({
  rows: z.array(scheduleProposalRowSchema).min(1).max(500)
});

const reminderRoleOptions = ['talaba', 'oqituvchi', 'tyutor', 'dekan', 'dekan_orinbosari', 'kafedra_mudiri', 'rektor', 'prorektor'] as const;
const reminderProposalSchema = z.object({
  title: z.string().min(2).max(180),
  body: z.string().min(2).max(3000),
  dueAt: z.string().max(64).default(''),
  priority: z.enum(['normal', 'important', 'urgent']),
  groupIds: z.array(z.number().int().positive()).max(500),
  groupNames: z.array(z.string().min(1).max(180)).max(500),
  roles: z.array(z.enum(reminderRoleOptions)).max(20),
  issues: z.array(z.string().max(500)).max(50).default([])
}).refine((item) => item.groupIds.length === item.groupNames.length, {
  message: 'Guruh IDlari va nomlari soni mos emas.'
});


export async function registerAiAssistantRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/ai/assistant/topics', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    reply.header('Cache-Control', 'no-store, private');
    if (!isPublicAssistantStaff(user.actualRole, user.primaryRole)) {
      return reply.code(403).send({ ok: false, message: 'Bu vosita faqat universitet xodimlari uchun.' });
    }
    return { ok: true, topics: publicAssistantTopics };
  });

  app.post('/api/ai/assistant', {
    bodyLimit: 1024,
    config: { rateLimit: { max: 16, timeWindow: '1 minute' } }
  }, async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    reply.header('Cache-Control', 'no-store, private');
    if (!verifyCsrf(req, user)) return reply.code(403).send({ ok: false, message: 'CSRF tekshiruvi muvaffaqiyatsiz.' });
    if (!isPublicAssistantStaff(user.actualRole, user.primaryRole)) {
      return reply.code(403).send({ ok: false, message: 'Bu vosita faqat universitet xodimlari uchun.' });
    }
    const type = String(req.headers['content-type'] || '').split(';')[0]?.trim().toLowerCase();
    if (type !== 'application/json') {
      return reply.code(415).send({ ok: false, message: 'Fayl, erkin matn va suhbat tarixi qabul qilinmaydi.' });
    }
    const parsed = publicAssistantBody.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ ok: false, message: 'Faqat tayyor ochiq mavzuni tanlang va tasdiqlang.' });
    }
    if (!config.geminiApiKey) return reply.code(503).send({ ok: false, message: 'AI yordamchi sozlanmagan.' });

    try {
      // The provider body is composed exclusively from audited, source-controlled constants.
      // Do not pass the request, account, catalog, history or files to this function.
      const apiResponse = await fetch(
        'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(config.geminiModel) + ':generateContent',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': config.geminiApiKey },
          body: JSON.stringify(publicAssistantPayload(parsed.data.topic)),
          redirect: 'error',
          signal: AbortSignal.timeout(config.geminiTimeoutMs)
        }
      );
      if (!apiResponse.ok) {
        req.log.error({ status: apiResponse.status }, 'Public Gemini template request failed');
        return reply.code(502).send({ ok: false, message: 'Gemini javob bermadi. Keyinroq qayta urinib ko‘ring.' });
      }
      const result = await apiResponse.json() as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
      };
      const answer = (result.candidates?.[0]?.content?.parts || [])
        .filter((part) => !part.thought && typeof part.text === 'string').map((part) => part.text)
        .join('\n').trim().slice(0, 16000);
      if (!answer) return reply.code(502).send({ ok: false, message: 'AI javobi bo‘sh qaytdi.' });
      return { ok: true, answer, model: config.geminiModel };
    } catch (error) {
      req.log.error({ kind: error instanceof Error ? error.name : 'unknown' }, 'Public AI template request failed');
      return reply.code(502).send({ ok: false, message: 'AI javobi olinmadi. Keyinroq qayta urinib ko‘ring.' });
    }
  });

  app.post('/api/ai/assistant/apply-schedule', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send({ ok: false, message: 'CSRF tekshiruvi muvaffaqiyatsiz' });
    if (!user.permissions.has('schedule.manage')) {
      return reply.code(403).send({ ok: false, message: 'Dars jadvalini joylashtirish uchun schedule.manage ruxsati kerak.' });
    }
    const parsed = scheduleImportSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, message: 'Tasdiqlangan jadval qatorlari formati noto‘g‘ri.' });

    try {
      const insertedIds = await withTransaction(async (client) => {
        await client.query('LOCK TABLE schedules IN SHARE ROW EXCLUSIVE MODE');
        const ids: number[] = [];
        for (const row of parsed.data.rows) {
          const catalog = await client.query<{
            subject_ok: boolean; group_ok: boolean; teacher_ok: boolean;
            subject_name: string | null; group_name: string | null; teacher_name: string | null;
          }>(
            `SELECT
               EXISTS(SELECT 1 FROM subjects WHERE id = $1 AND is_active) AS subject_ok,
               EXISTS(SELECT 1 FROM groups WHERE id = $2 AND is_active = TRUE) AS group_ok,
               EXISTS(SELECT 1 FROM teachers t JOIN users u ON u.id = t.user_id WHERE t.id = $3 AND u.is_active = TRUE) AS teacher_ok,
               (SELECT name FROM subjects WHERE id = $1) AS subject_name,
               (SELECT name FROM groups WHERE id = $2) AS group_name,
               (SELECT u.full_name FROM teachers t JOIN users u ON u.id = t.user_id WHERE t.id = $3) AS teacher_name`,
            [row.subjectId, row.groupId, row.teacherId]
          );
          const c = catalog.rows[0];
          if (!c || !c.subject_ok || !c.group_ok || !c.teacher_ok) {
            throw Object.assign(new Error('Jadvaldagi fan, guruh yoki o‘qituvchi IDsi amaldagi katalogda topilmadi.'), { statusCode: 400 });
          }
          const norm = (value: string) => value.trim().toLocaleLowerCase('uz-UZ');
          if (norm(c.subject_name || '') !== norm(row.subjectName) ||
              norm(c.group_name || '') !== norm(row.groupName) ||
              norm(c.teacher_name || '') !== norm(row.teacherName)) {
            throw Object.assign(new Error('Jadvaldagi nom va katalog IDsi mos kelmadi. Taklifni qayta tahlil qiling.'), { statusCode: 400 });
          }

          const conflict = await client.query<{ id: number; group_name: string; teacher_name: string; room: string; start_time: string; end_time: string }>(
            `SELECT s.id, g.name AS group_name, u.full_name AS teacher_name, s.room,
                    to_char(s.start_time, 'HH24:MI') AS start_time,
                    to_char(s.end_time, 'HH24:MI') AS end_time
             FROM schedules s
             JOIN groups g ON g.id = s.group_id
             JOIN teachers t ON t.id = s.teacher_id
             JOIN users u ON u.id = t.user_id
             WHERE s.is_active = TRUE
               AND s.weekday = $1
               AND (s.group_id = $2 OR s.teacher_id = $3 OR ($4 <> '' AND lower(trim(s.room)) = lower(trim($4))))
               AND s.start_time < $6::time
               AND s.end_time > $5::time
             LIMIT 1`,
            [row.weekday, row.groupId, row.teacherId, row.room, row.startTime, row.endTime]
          );
          if (conflict.rows[0]) {
            const x = conflict.rows[0];
            throw Object.assign(
              new Error('Jadval to‘qnashuvi: ' + x.group_name + ' / ' + x.teacher_name + ' / ' + (x.room || 'xona belgilanmagan') + ' (' + x.start_time + '–' + x.end_time + '). Hech bir qator saqlanmadi.'),
              { statusCode: 409 }
            );
          }

          const inserted = await client.query<{ id: number }>(
            `INSERT INTO schedules
               (subject_id, group_id, teacher_id, weekday, start_time, end_time, room, lesson_type, delivery_mode, source)
             VALUES ($1, $2, $3, $4, $5::time, $6::time, $7, $8, $9, 'ai_approved')
             RETURNING id`,
            [row.subjectId, row.groupId, row.teacherId, row.weekday, row.startTime, row.endTime, row.room, row.lessonType, row.deliveryMode]
          );
          ids.push(inserted.rows[0].id);
        }
        return ids;
      });

      await writeAuditLog({
        actorUserId: user.id,
        action: 'AI_SCHEDULE_IMPORT_APPROVED',
        entityType: 'schedules',
        details: { imported: insertedIds.length, scheduleIds: insertedIds.slice(0, 100) }
      });
      return { ok: true, imported: insertedIds.length, message: insertedIds.length + ' ta dars jadvali qatori tasdiqlanib joylashtirildi.' };
    } catch (error) {
      const statusCode = Number((error as { statusCode?: number })?.statusCode || 500);
      if (statusCode < 500) return reply.code(statusCode).send({ ok: false, message: error instanceof Error ? error.message : 'Jadvalni joylashtirish rad etildi.' });
      req.log.error({ error }, 'AI timetable approval failed');
      return reply.code(500).send({ ok: false, message: 'Jadval joylashtirilmadi. Ma’lumotlar bazasi xatosi.' });
    }
  });


  app.post('/api/ai/assistant/apply-reminder', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send({ ok: false, message: 'CSRF tekshiruvi muvaffaqiyatsiz' });
    if (!user.permissions.has('schedule.manage') && !user.permissions.has('users.manage') && !user.permissions.has('grades.manage')) {
      return reply.code(403).send({ ok: false, message: 'Vazifa/eslatmani tarqatish uchun boshqaruv ruxsati kerak.' });
    }
    const parsed = reminderProposalSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, message: 'Vazifa/eslatma ma’lumotlari noto‘g‘ri.' });
    const proposal = parsed.data;
    if (proposal.groupIds.length === 0 && proposal.roles.length === 0) {
      return reply.code(400).send({ ok: false, message: 'Qabul qiluvchi guruh yoki rolni aniq tanlang.' });
    }
    const dueAt = proposal.dueAt.trim() ? new Date(proposal.dueAt) : null;
    if (proposal.dueAt.trim() && (!dueAt || !Number.isFinite(dueAt.getTime()))) {
      return reply.code(400).send({ ok: false, message: 'Vazifa muddati noto‘g‘ri sana/vaqt formatida.' });
    }
    try {
      const result = await withTransaction(async (client) => {
        const groups = await client.query<{ id: number; name: string }>(
          'SELECT id, name FROM groups WHERE is_active = TRUE AND id = ANY($1::bigint[])',
          [proposal.groupIds]
        );
        if (groups.rows.length !== new Set(proposal.groupIds).size) {
          throw Object.assign(new Error('Tanlangan guruhlardan ayrimlari faol katalogda topilmadi.'), { statusCode: 400 });
        }
        const actualGroupMap = new Map(groups.rows.map((g) => [Number(g.id), g.name.trim().toLocaleLowerCase('uz-UZ')]));
        for (let i = 0; i < proposal.groupIds.length; i++) {
          if (actualGroupMap.get(proposal.groupIds[i]) !== proposal.groupNames[i].trim().toLocaleLowerCase('uz-UZ')) {
            throw Object.assign(new Error('Guruh nomi va IDsi mos kelmadi. AI taklifini qayta tekshiring.'), { statusCode: 400 });
          }
        }

        const recipients = await client.query<{ id: number }>(
          `SELECT DISTINCT u.id
           FROM users u
           WHERE u.is_active = TRUE
             AND (
               (cardinality($1::bigint[]) > 0 AND EXISTS (
                 SELECT 1 FROM students st
                 WHERE st.user_id = u.id AND st.group_id = ANY($1::bigint[])
               ))
               OR (
                 cardinality($2::text[]) > 0
                 AND u.primary_role = ANY($2::text[])
                 AND (
                   u.primary_role <> 'talaba'
                   OR cardinality($1::bigint[]) = 0
                   OR EXISTS (
                     SELECT 1 FROM students st
                     WHERE st.user_id = u.id AND st.group_id = ANY($1::bigint[])
                   )
                 )
               )
             )
           ORDER BY u.id
           LIMIT 5001`,
          [proposal.groupIds, proposal.roles]
        );
        if (recipients.rows.length === 0) {
          throw Object.assign(new Error('Tanlangan guruh yoki rollar bo‘yicha faol qabul qiluvchilar topilmadi.'), { statusCode: 400 });
        }
        if (recipients.rows.length > 5000) {
          throw Object.assign(new Error('Qabul qiluvchilar soni 5000 dan oshdi. Tarqatish auditoriyasini kichraytiring.'), { statusCode: 413 });
        }

        const inserted = await client.query<{ id: number }>(
          `INSERT INTO announcements
             (author_user_id, title, body, priority, is_task, due_at, target_group_ids, target_roles)
           VALUES ($1, $2, $3, $4, TRUE, $5::timestamptz, $6::bigint[], $7::text[])
           RETURNING id`,
          [user.id, proposal.title, proposal.body, proposal.priority, dueAt, proposal.groupIds, proposal.roles]
        );
        const announcementId = inserted.rows[0].id;
        const recipientIds = recipients.rows.map((r) => Number(r.id));
        await client.query(
          `INSERT INTO announcement_reminder_recipients (announcement_id, user_id)
           SELECT $1, unnest($2::bigint[])
           ON CONFLICT (announcement_id, user_id) DO NOTHING`,
          [announcementId, recipientIds]
        );
        await client.query(
          `INSERT INTO notifications (user_id, kind, title, body, link_url)
           SELECT rr.user_id, 'task', $1, $2, $3
           FROM announcement_reminder_recipients rr
           WHERE rr.announcement_id = $4`,
          [proposal.title, proposal.body.slice(0, 1000), config.basePath + '/reminders', announcementId]
        );
        return { announcementId, recipients: recipientIds.length };
      });

      await writeAuditLog({
        actorUserId: user.id,
        action: 'AI_REMINDER_APPROVED',
        entityType: 'announcements',
        entityId: result.announcementId,
        details: { recipients: result.recipients, groups: proposal.groupIds, roles: proposal.roles, dueAt: dueAt?.toISOString() || null }
      });
      return {
        ok: true,
        announcementId: result.announcementId,
        recipients: result.recipients,
        message: 'Vazifa/eslatma ' + result.recipients + ' nafar foydalanuvchining kabinetiga yuborildi.'
      };
    } catch (error) {
      const statusCode = Number((error as { statusCode?: number })?.statusCode || 500);
      if (statusCode < 500) return reply.code(statusCode).send({ ok: false, message: error instanceof Error ? error.message : 'Vazifa tarqatilmadi.' });
      req.log.error({ error }, 'AI reminder approval failed');
      return reply.code(500).send({ ok: false, message: 'Vazifa tarqatilmadi. Ma’lumotlar bazasi xatosi.' });
    }
  });

  app.get('/reminders', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const rows = await query<{
      id: number; title: string; body: string; priority: string; due_at: Date | null;
      created_at: Date; author_name: string; is_completed: boolean; is_recipient: boolean;
      group_names: string[]; target_roles: string[];
    }>(
      `SELECT a.id, a.title, a.body, a.priority, a.due_at, a.created_at,
              u.full_name AS author_name,
              COALESCE(rr.is_completed, FALSE) AS is_completed,
              (rr.user_id IS NOT NULL) AS is_recipient,
              ARRAY(SELECT g.name FROM groups g WHERE g.id = ANY(a.target_group_ids) ORDER BY g.name) AS group_names,
              a.target_roles
       FROM announcements a
       JOIN users u ON u.id = a.author_user_id
       LEFT JOIN announcement_reminder_recipients rr
         ON rr.announcement_id = a.id AND rr.user_id = $1
       WHERE a.is_task = TRUE
         AND (rr.user_id IS NOT NULL OR a.author_user_id = $1)
       ORDER BY rr.is_completed ASC, a.due_at ASC NULLS LAST, a.created_at DESC
       LIMIT 100`,
      [user.id]
    );
    const cards = rows.rows.map((item) => {
      const due = item.due_at ? new Date(item.due_at).toLocaleString('uz-UZ', { timeZone: 'Asia/Tashkent' }) : 'Muddat belgilanmagan';
      const audience = [...(item.group_names || []), ...(item.target_roles || [])].join(', ');
      return '<article class="card reminder-card' + (item.is_completed ? ' is-complete' : '') + '">' +
        '<div class="reminder-card-top"><b>' + esc(item.title) + '</b><span class="badge ' +
        (item.priority === 'urgent' ? 'badge-danger' : item.priority === 'important' ? 'badge-warn' : 'badge-blue') +
        '">' + esc(item.priority) + '</span></div><p>' + esc(item.body) + '</p>' +
        '<small class="section-sub">Muddat: ' + esc(due) + ' · Muallif: ' + esc(item.author_name) + '</small>' +
        (audience ? '<small class="section-sub">Auditoriya: ' + esc(audience) + '</small>' : '') +
        (item.is_completed
          ? '<span class="badge badge-ok">Bajarilgan</span>'
          : item.is_recipient
            ? '<button type="button" class="btn btn-sm btn-teal" data-reminder-complete="' + item.id + '">✓ Bajarildi</button>'
            : '<span class="badge badge-blue">Tarqatilgan vazifa</span>') +
        '</article>';
    }).join('');
    const bodyHtml = '<div class="hero-banner"><div><h2>Vazifalar va eslatmalar</h2><p class="section-sub">Sizga biriktirilgan yoki siz yaratgan vazifalar.</p></div></div>' +
      '<div class="reminder-list">' + (cards || '<div class="card">Hozircha vazifalar yo‘q.</div>') + '</div>' +
      '<script src="' + config.basePath + '/public/js/reminders.js?v=20261209a" data-endpoint="' + config.basePath + '/api/reminders" data-csrf="' + esc(user.csrfToken) + '" defer></script>';
    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'reminders', title: 'Vazifalar va eslatmalar', bodyHtml });
  });

  app.post<{ Params: { id: string } }>('/api/reminders/:id/complete', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send({ ok: false, message: 'CSRF tekshiruvi muvaffaqiyatsiz' });
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) return reply.code(400).send({ ok: false, message: 'Vazifa IDsi noto‘g‘ri' });
    const updated = await query(
      `UPDATE announcement_reminder_recipients
       SET is_completed = TRUE, completed_at = NOW()
       WHERE announcement_id = $1 AND user_id = $2 AND is_completed = FALSE
       RETURNING announcement_id`,
      [id, user.id]
    );
    if (!updated.rowCount) return reply.code(404).send({ ok: false, message: 'Sizga biriktirilgan bajarilmagan vazifa topilmadi.' });
    return { ok: true };
  });

}
