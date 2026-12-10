import { scopeId } from './record-scope.js';
import ExcelJS from 'exceljs';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAuth, verifyCsrf } from '../auth/session.js';
import { query, withTransaction } from '../db/pool.js';
import { getHemisPublicStats, mapHemisEduForm } from '../hemis/hemis-client.js';
import { writeAuditLog } from '../security/audit.js';
import { hashPassword } from '../security/crypto.js';

const scheduleCreateSchema = z.object({
  subjectId: z.coerce.number().int().positive(),
  groupId: z.coerce.number().int().positive(),
  teacherId: z.coerce.number().int().positive(),
  weekday: z.coerce.number().int().min(1).max(7),
  startTime: z.string().regex(/^\d{2}:\d{2}$/),
  endTime: z.string().regex(/^\d{2}:\d{2}$/),
  room: z.string().max(64).optional().default(''),
  lessonType: z.enum(['lecture', 'practice', 'seminar', 'lab']).optional().default('lecture'),
  deliveryMode: z.enum(['online', 'hybrid', 'offline']).optional().default('online')
});

export async function registerStructureRoutes(app: FastifyInstance): Promise<void> {
  // Faculties, Departments, Groups, Subjects, Teachers list
  app.get('/api/academic/structure', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (user.isPreviewRole || user.actualRole !== user.primaryRole ||
      !(['admin', 'superadmin'].includes(user.primaryRole) && user.permissions.has('structure.manage') ||
        ['rektor', 'prorektor'].includes(user.primaryRole) && user.permissions.has('rector.audit'))) {
      return reply.code(403).send({ ok: false, message: 'Universitet katalogiga ruxsat yo‘q.' });
    }
    const [faculties, departments, groups, subjects, teachers] = await Promise.all([
      query('SELECT id, code, name, short_name FROM faculties WHERE is_active = TRUE ORDER BY name'),
      query('SELECT id, faculty_id, code, name FROM departments WHERE is_active = TRUE ORDER BY name'),
      query(
        `SELECT g.id, g.faculty_id, g.department_id, g.code, g.name, g.course_year, g.education_form, g.language,
                f.name AS faculty_name, COUNT(s.id)::int AS student_count
         FROM groups g
         LEFT JOIN faculties f ON f.id = g.faculty_id
         LEFT JOIN students s ON s.group_id = g.id
         WHERE g.is_active = TRUE
         GROUP BY g.id, f.name
         ORDER BY g.name`
      ),
      query('SELECT id, code, name, credits, language FROM subjects WHERE is_active = TRUE ORDER BY name'),
      query(
        `SELECT t.id, u.full_name, t.position, d.name AS department_name
         FROM teachers t
         JOIN users u ON u.id = t.user_id
         LEFT JOIN departments d ON d.id = t.department_id
         WHERE u.is_active = TRUE
         ORDER BY u.full_name`
      )
    ]);

    return {
      ok: true,
      faculties: faculties.rows,
      departments: departments.rows,
      groups: groups.rows,
      subjects: subjects.rows,
      teachers: teachers.rows
    };
  });

  app.post('/api/academic/faculties', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send({ ok: false, message: 'CSRF xato' });
    if (!user.permissions.has('structure.manage')) return reply.code(403).send({ ok: false, message: 'Ruxsat yo‘q' });

    const parsed = z.object({ name: z.string().min(2).max(160), code: z.string().max(40).optional() }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, message: 'Fakultet nomi noto‘g‘ri' });

    const code = (parsed.data.code || parsed.data.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 30)).trim();
    const res = await query(
      `INSERT INTO faculties (code, name) VALUES ($1, $2)
       ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, is_active = TRUE, updated_at = NOW()
       RETURNING id, code, name`,
      [code, parsed.data.name.trim()]
    );
    await writeAuditLog({ actorUserId: user.id, action: 'FACULTY_UPSERT', entityType: 'faculties', entityId: res.rows[0].id });
    return { ok: true, faculty: res.rows[0] };
  });

  app.post('/api/academic/groups', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send({ ok: false, message: 'CSRF xato' });
    if (!user.permissions.has('structure.manage')) return reply.code(403).send({ ok: false, message: 'Ruxsat yo‘q' });

    const parsed = z.object({
      name: z.string().min(2).max(100),
      facultyId: z.coerce.number().int().positive().optional(),
      courseYear: z.coerce.number().int().min(1).max(7).default(1),
      educationForm: z.enum(['kunduzgi', 'sirtqi', 'kechki', 'masofaviy', 'maxsus_sirtqi', 'ikkinchi_oliy', 'qoshma']).default('kunduzgi')
    }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, message: 'Guruh ma’lumotlari noto‘g‘ri' });

    const res = await query(
      `INSERT INTO groups (faculty_id, code, name, course_year, education_form)
       VALUES ($1, $2, $2, $3, $4)
       ON CONFLICT (code) DO UPDATE SET faculty_id = COALESCE(EXCLUDED.faculty_id, groups.faculty_id), course_year = EXCLUDED.course_year, education_form = EXCLUDED.education_form, updated_at = NOW()
       RETURNING id, name, course_year, education_form`,
      [parsed.data.facultyId ?? null, parsed.data.name.trim(), parsed.data.courseYear, parsed.data.educationForm]
    );
    return { ok: true, group: res.rows[0] };
  });

  app.post('/api/academic/subjects', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send({ ok: false, message: 'CSRF xato' });
    if (!user.permissions.has('structure.manage') && !user.permissions.has('schedule.manage')) {
      return reply.code(403).send({ ok: false, message: 'Ruxsat yo‘q' });
    }
    const parsed = z.object({
      name: z.string().min(2).max(180),
      code: z.string().min(2).max(40).optional(),
      credits: z.coerce.number().min(1).max(30).default(4)
    }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, message: 'Fan ma’lumotlari noto‘g‘ri' });
    const code = (parsed.data.code || `SUB-${parsed.data.name.replace(/[^A-Za-z0-9]+/g, '').slice(0, 8).toUpperCase() || '01'}`).trim();
    const res = await query(
      `INSERT INTO subjects (code, name, credits, language) VALUES ($1, $2, $3, 'uz')
       ON CONFLICT (code, language) DO UPDATE SET name = EXCLUDED.name, credits = EXCLUDED.credits
       RETURNING id, code, name, credits`,
      [code, parsed.data.name.trim(), parsed.data.credits]
    );
    return { ok: true, subject: res.rows[0] };
  });

  // Sync official public faculties from HEMIS (zero token needed)
  app.post('/api/academic/sync-hemis-public', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send({ ok: false, message: 'CSRF xato' });
    if (!user.permissions.has('hemis.sync') && !user.permissions.has('structure.manage')) {
      return reply.code(403).send({ ok: false, message: 'Ruxsat yo‘q' });
    }
    const stats = await getHemisPublicStats(true);
    let facultiesSynced = 0;
    let programsSynced = 0;
    await withTransaction(async (client) => {
      const seenFac = new Map<string, number>();
      for (const sp of stats.specialties) {
        let facId: number | null = null;
        if (sp.facultyId && sp.facultyName) {
          const fKey = `hemis-fac-${sp.facultyId}`;
          if (seenFac.has(fKey)) {
            facId = seenFac.get(fKey)!;
          } else {
            const fRes = await client.query<{ id: number }>(
              `INSERT INTO faculties (code, hemis_id, name, is_active, updated_at)
               VALUES ($1, $2, $3, TRUE, NOW())
               ON CONFLICT (hemis_id) DO UPDATE SET name = EXCLUDED.name, updated_at = NOW()
               RETURNING id`,
              [fKey, fKey, sp.facultyName]
            );
            facId = fRes.rows[0].id;
            seenFac.set(fKey, facId);
            facultiesSynced++;
          }
        }
        if (sp.name) {
          const pKey = `hemis-prog-${sp.id || sp.code}`;
          const deg = sp.degree.toLowerCase().includes('magistr') ? 'master' : 'bachelor';
          await client.query(
            `INSERT INTO academic_programs (faculty_id, code, hemis_id, name, degree_type)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (hemis_id) DO UPDATE SET name = EXCLUDED.name, faculty_id = COALESCE(EXCLUDED.faculty_id, academic_programs.faculty_id)`,
            [facId, sp.code || pKey, pKey, sp.name, deg]
          );
          programsSynced++;
        }
      }
    });
    await writeAuditLog({ actorUserId: user.id, action: 'HEMIS_PUBLIC_SYNC', details: { facultiesSynced, programsSynced } });
    return { ok: true, facultiesSynced, programsSynced, hemisTotals: stats.totals };
  });

  // Schedules with teacher + group + time conflict detection
  app.get('/api/schedules', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;

    const q = req.query as { weekday?: string; groupId?: string };
    const params: unknown[] = [];
    const clauses = ['s.is_active = TRUE'];

    const refuse = () => reply.code(403).send({ ok: false, message: 'Jadvalni ko‘rishga ruxsat yo‘q.' });
    if (user.isPreviewRole || user.actualRole !== user.primaryRole || !user.permissions.has('schedule.view')) return refuse();
    const bind = (value: number) => '$' + params.push(value);
    switch (user.primaryRole) {
      case 'talaba': {
        const id = scopeId(user.groupId);
        if (!id) return refuse();
        clauses.push('s.group_id = ' + bind(id));
        break;
      }
      case 'oqituvchi': {
        const id = scopeId(user.teacherId);
        if (!id) return refuse();
        clauses.push('s.teacher_id = ' + bind(id));
        break;
      }
      case 'dekan':
      case 'dekan_orinbosari': {
        const id = scopeId(user.facultyId);
        if (!id) return refuse();
        clauses.push('g.faculty_id = ' + bind(id));
        break;
      }
      case 'tyutor':
        clauses.push('g.tutor_user_id = ' + bind(user.id));
        break;
      case 'admin':
      case 'superadmin':
      case 'rektor':
      case 'prorektor':
        break;
      default:
        return refuse();
    }
    if (q.groupId !== undefined) {
      const groupId = scopeId(q.groupId);
      if (!groupId) return reply.code(400).send({ ok: false, message: 'Guruh noto‘g‘ri.' });
      clauses.push('s.group_id = ' + bind(groupId));
    }

    if (q.weekday) {
      const weekday = scopeId(q.weekday);
      if (!weekday || weekday > 7) return reply.code(400).send({ ok: false, message: 'Hafta kuni noto‘g‘ri.' });
      params.push(weekday);
      clauses.push(`s.weekday = $${params.length}`);
    }

    const res = await query(
      `SELECT s.id, s.weekday, to_char(s.start_time, 'HH24:MI') AS start_time,
              to_char(s.end_time, 'HH24:MI') AS end_time, s.room, s.lesson_type, s.delivery_mode,
              sub.id AS subject_id, sub.name AS subject_name, sub.code AS subject_code,
              g.id AS group_id, g.name AS group_name,
              t.id AS teacher_id, u.full_name AS teacher_name,
              lr.id AS active_room_id
       FROM schedules s
       JOIN subjects sub ON sub.id = s.subject_id
       JOIN groups g ON g.id = s.group_id
       JOIN teachers t ON t.id = s.teacher_id
       JOIN users u ON u.id = t.user_id
       LEFT JOIN live_rooms lr ON lr.schedule_id = s.id AND lr.status = 'active'
       WHERE ${clauses.join(' AND ')}
       ORDER BY s.weekday ASC, s.start_time ASC`,
      params
    );

    return { ok: true, schedules: res.rows };
  });

  app.post('/api/schedules', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send({ ok: false, message: 'CSRF xato' });
    if (!user.permissions.has('schedule.manage')) return reply.code(403).send({ ok: false, message: 'Ruxsat yo‘q' });

    const parsed = scheduleCreateSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, message: 'Dars jadvali maydonlari noto‘g‘ri' });
    const d = parsed.data;
    if (d.endTime <= d.startTime) {
      return reply.code(400).send({ ok: false, message: 'Tugash vaqti boshlanish vaqtidan katta bo‘lishi kerak' });
    }

    // Conflict detection: same group OR same teacher on the same weekday with overlapping time intervals
    const conflict = await query<{ id: number; group_name: string; teacher_name: string; start_time: string; end_time: string }>(
      `SELECT s.id, g.name AS group_name, u.full_name AS teacher_name,
              to_char(s.start_time, 'HH24:MI') AS start_time, to_char(s.end_time, 'HH24:MI') AS end_time
       FROM schedules s
       JOIN groups g ON g.id = s.group_id
       JOIN teachers t ON t.id = s.teacher_id
       JOIN users u ON u.id = t.user_id
       WHERE s.is_active = TRUE
         AND s.weekday = $1
         AND (s.group_id = $2 OR s.teacher_id = $3)
         AND s.start_time < $5::time
         AND s.end_time > $4::time
       LIMIT 1`,
      [d.weekday, d.groupId, d.teacherId, d.startTime, d.endTime]
    );

    if (conflict.rows[0]) {
      const c = conflict.rows[0];
      return reply.code(409).send({
        ok: false,
        message: `Jadval to‘qnashuvi: ${c.group_name} / ${c.teacher_name} (${c.start_time}–${c.end_time}) vaqti band!`
      });
    }

    const ins = await query<{ id: number }>(
      `INSERT INTO schedules (subject_id, group_id, teacher_id, weekday, start_time, end_time, room, lesson_type, delivery_mode, source)
       VALUES ($1, $2, $3, $4, $5::time, $6::time, $7, $8, $9, 'local')
       RETURNING id`,
      [d.subjectId, d.groupId, d.teacherId, d.weekday, d.startTime, d.endTime, d.room, d.lessonType, d.deliveryMode]
    );
    await writeAuditLog({ actorUserId: user.id, action: 'SCHEDULE_CREATED', entityType: 'schedules', entityId: ins.rows[0].id });
    return { ok: true, id: ins.rows[0].id };
  });

  // Create user / teacher / staff locally (Superadmin/Admin)
  app.post('/api/users', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send({ ok: false, message: 'CSRF xato' });
    if (!user.permissions.has('users.manage')) return reply.code(403).send({ ok: false, message: 'Ruxsat yo‘q' });

    const parsed = z.object({
      login: z.string().min(3).max(80),
      password: z.string().min(8).max(128),
      fullName: z.string().min(3).max(160),
      role: z.enum([
        'admin',
        'rektor',
        'prorektor',
        'dekan',
        'dekan_orinbosari',
        'kafedra_mudiri',
        'tyutor',
        'texnik_xodim',
        'kutubxonachi',
        'oqituvchi',
        'talaba'
      ]),
      groupId: z.coerce.number().int().positive().optional(),
      facultyId: z.coerce.number().int().positive().optional()
    }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, message: 'Foydalanuvchi ma’lumotlari noto‘g‘ri (parol kamida 8 belgi)' });

    const d = parsed.data;
    const pwHash = await hashPassword(d.password);
    const createdId = await withTransaction(async (client) => {
      const uRes = await client.query<{ id: number }>(
        `INSERT INTO users (login, password_hash, full_name, auth_source, primary_role, scope_faculty_id, is_active)
         VALUES ($1, $2, $3, 'local', $4, $5, TRUE)
         RETURNING id`,
        [d.login.trim().toLowerCase(), pwHash, d.fullName.trim(), d.role, d.facultyId ?? null]
      );
      const uid = uRes.rows[0].id;
      await client.query(
        `INSERT INTO user_roles (user_id, role_id, assigned_by)
         SELECT $1, id, $2 FROM roles WHERE code = $3 ON CONFLICT DO NOTHING`,
        [uid, user.id, d.role]
      );
      if (d.role === 'oqituvchi') {
        await client.query(
          `INSERT INTO teachers (user_id, faculty_id, source) VALUES ($1, $2, 'local') ON CONFLICT DO NOTHING`,
          [uid, d.facultyId ?? null]
        );
      } else if (d.role === 'talaba') {
        await client.query(
          `INSERT INTO students (user_id, student_id_number, faculty_id, group_id, source)
           VALUES ($1, $2, $3, $4, 'local') ON CONFLICT DO NOTHING`,
          [uid, d.login.trim().toLowerCase(), d.facultyId ?? null, d.groupId ?? null]
        );
      }
      return uid;
    });
    await writeAuditLog({ actorUserId: user.id, action: 'USER_CREATED', entityType: 'users', entityId: createdId, details: { role: d.role } });
    return { ok: true, id: createdId };
  });

  // Excel import of students (merges cleanly with HEMIS records by unique student_id_number)
  app.post('/api/students/import-excel', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send({ ok: false, message: 'CSRF xato' });
    if (!user.permissions.has('users.import_excel') && !user.permissions.has('users.manage')) {
      return reply.code(403).send({ ok: false, message: 'Excel import uchun ruxsat yo‘q' });
    }

    const file = await req.file({ limits: { fileSize: 15 * 1024 * 1024 } });
    if (!file) return reply.code(400).send({ ok: false, message: 'Excel (.xlsx) fayl yuklang' });
    const buf = await file.toBuffer();

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
    const sheet = wb.worksheets[0];
    if (!sheet) return reply.code(400).send({ ok: false, message: 'Excel varag‘i topilmadi' });

    const rows: Array<{ studentIdNumber: string; fullName: string; faculty: string; group: string; courseYear: number; eduForm: string }> = [];
    sheet.eachRow((row, idx) => {
      if (idx === 1) return; // header
      const studentIdNumber = String(row.getCell(1).value ?? '').trim();
      const fullName = String(row.getCell(2).value ?? '').trim();
      const faculty = String(row.getCell(3).value ?? '').trim();
      const group = String(row.getCell(4).value ?? '').trim();
      const courseYear = Math.max(1, Math.min(7, Number(row.getCell(5).value ?? 1) || 1));
      const eduForm = mapHemisEduForm(String(row.getCell(6).value ?? 'kunduzgi'));
      if (studentIdNumber && fullName) {
        rows.push({ studentIdNumber, fullName, faculty, group, courseYear, eduForm });
      }
    });

    let imported = 0;
    let merged = 0;
    await withTransaction(async (client) => {
      for (const r of rows.slice(0, 5000)) {
        let facultyId: number | null = null;
        if (r.faculty) {
          const fCode = r.faculty.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40);
          const fRes = await client.query<{ id: number }>(
            `INSERT INTO faculties (code, name) VALUES ($1, $2)
             ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
            [fCode, r.faculty]
          );
          facultyId = fRes.rows[0].id;
        }
        let groupId: number | null = null;
        if (r.group) {
          const gRes = await client.query<{ id: number }>(
            `INSERT INTO groups (faculty_id, code, name, course_year, education_form)
             VALUES ($1, $2, $2, $3, $4)
             ON CONFLICT (code) DO UPDATE SET faculty_id = COALESCE(EXCLUDED.faculty_id, groups.faculty_id), course_year = EXCLUDED.course_year
             RETURNING id`,
            [facultyId, r.group, r.courseYear, r.eduForm]
          );
          groupId = gRes.rows[0].id;
        }

        const login = r.studentIdNumber.toLowerCase();
        const existingUser = await client.query<{ id: number; auth_source: string }>(
          'SELECT id, auth_source FROM users WHERE login = $1 OR external_id = $2 LIMIT 1',
          [login, `hemis-${r.studentIdNumber}`]
        );

        let uid: number;
        if (existingUser.rows[0]) {
          uid = existingUser.rows[0].id;
          // Preserve auth_source='hemis' if already synced from HEMIS, only enrich missing fields
          await client.query(
            `UPDATE users SET full_name = COALESCE(NULLIF(full_name, ''), $1), updated_at = NOW() WHERE id = $2`,
            [r.fullName, uid]
          );
          merged++;
        } else {
          const uRes = await client.query<{ id: number }>(
            `INSERT INTO users (login, full_name, auth_source, primary_role, is_active)
             VALUES ($1, $2, 'excel_import', 'talaba', TRUE) RETURNING id`,
            [login, r.fullName]
          );
          uid = uRes.rows[0].id;
          await client.query(
            `INSERT INTO user_roles (user_id, role_id) SELECT $1, id FROM roles WHERE code = 'talaba' ON CONFLICT DO NOTHING`,
            [uid]
          );
          imported++;
        }

        await client.query(
          `INSERT INTO students (user_id, student_id_number, faculty_id, group_id, course_year, education_form, source)
           VALUES ($1, $2, $3, $4, $5, $6, 'excel_import')
           ON CONFLICT (student_id_number) DO UPDATE SET
             faculty_id = COALESCE(EXCLUDED.faculty_id, students.faculty_id),
             group_id = COALESCE(EXCLUDED.group_id, students.group_id),
             course_year = EXCLUDED.course_year,
             education_form = EXCLUDED.education_form,
             updated_at = NOW()`,
          [uid, r.studentIdNumber, facultyId, groupId, r.courseYear, r.eduForm]
        );
      }
    });

    await writeAuditLog({
      actorUserId: user.id,
      action: 'EXCEL_STUDENT_IMPORT',
      details: { totalParsed: rows.length, imported, merged }
    });
    return { ok: true, totalParsed: rows.length, imported, merged };
  });
}
