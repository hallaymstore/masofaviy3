import { assessmentStaff, assessmentStudent, studentAssessmentSql, academicScope, canUseAcademicTarget, maySearchAccounts, recordScopeSql, requestScopeSql, scopeId } from './record-scope.js';
import ExcelJS from 'exceljs';
import type { FastifyInstance } from 'fastify';
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import { requireAuth, verifyCsrf } from '../auth/session.js';
import { config } from '../config.js';
import { query, withTransaction } from '../db/pool.js';
import { writeAuditLog } from '../security/audit.js';
import { saveUploadedStream } from '../storage/file-store.js';

export async function registerLearningRoutes(app: FastifyInstance): Promise<void> {
  // ---- Attendance ----
  app.get('/api/attendance', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const scope = academicScope(user, 'attendance');
    if (scope.kind === 'none') return reply.code(403).send({ ok: false, message: 'Ruxsat yo‘q' });

    if (scope.kind === 'student') {
      const res = await query(
        `SELECT a.id, a.attendance_date, a.status, a.total_seconds, a.late_minutes, a.reconnect_count, a.activity_checks_passed, a.method, a.note,
                COALESCE(sub.name, 'Umumiy dars') AS subject_name
         FROM attendance a
         LEFT JOIN schedules sc ON sc.id = a.schedule_id
         LEFT JOIN subjects sub ON sub.id = sc.subject_id
         WHERE a.student_id = $1
         ORDER BY a.attendance_date DESC, a.id DESC
         LIMIT 100`,
        [scope.id]
      );
      return { ok: true, rows: res.rows };
    }

    if (!user.permissions.has('attendance.view')) {
      return reply.code(403).send({ ok: false, message: 'Ruxsat yo‘q' });
    }
    const q = req.query as { groupId?: string; date?: string };
    const params: unknown[] = [];
    const clauses = [recordScopeSql(scope, 'attendance', params)];
    if (q.groupId) {
      const groupId = scopeId(q.groupId);
      if (groupId === null) return reply.code(400).send({ ok: false, message: 'Guruh noto‘g‘ri' });
      params.push(groupId);
      clauses.push(`st.group_id = $${params.length}`);
    }
    if (q.date) {
      params.push(q.date);
      clauses.push(`a.attendance_date = $${params.length}::date`);
    }

    const res = await query(
      `SELECT a.id, a.attendance_date, a.status, a.total_seconds, a.late_minutes, a.reconnect_count, a.activity_checks_passed, a.method, a.note,
              u.full_name AS student_name, st.student_id_number, g.name AS group_name,
              COALESCE(sub.name, 'Dars') AS subject_name
       FROM attendance a
       JOIN students st ON st.id = a.student_id
       JOIN users u ON u.id = st.user_id
       LEFT JOIN groups g ON g.id = st.group_id
       LEFT JOIN schedules sc ON sc.id = a.schedule_id
       LEFT JOIN subjects sub ON sub.id = sc.subject_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY a.attendance_date DESC, u.full_name ASC
       LIMIT 250`,
      params
    );
    return { ok: true, rows: res.rows };
  });

  app.post('/api/attendance/mark', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send({ ok: false, message: 'CSRF xato' });
    if (!user.permissions.has('attendance.manage')) return reply.code(403).send({ ok: false, message: 'Ruxsat yo‘q' });

    const parsed = z.object({
      studentId: z.coerce.number().int().positive(),
      scheduleId: z.coerce.number().int().positive().nullable().optional(),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      status: z.enum(['present', 'late', 'absent', 'excused']),
      note: z.string().max(240).optional().default('')
    }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, message: 'Davomat maydonlari noto‘g‘ri' });
    const d = parsed.data;
    const scope = academicScope(user, 'attendance', true);
    if ((scope.kind === 'teacher' && !d.scheduleId) || !await canUseAcademicTarget(scope, {
      studentIds: [d.studentId], scheduleId: d.scheduleId ?? null
    })) return reply.code(403).send({ ok: false, message: 'Bu talaba va dars sizga biriktirilmagan.' });

    const up = await query<{ id: number }>(
      `INSERT INTO attendance (lesson_id, schedule_id, student_id, attendance_date, status, method, note, updated_by)
       VALUES (NULL, $1, $2, $3::date, $4, 'manual', $5, $6)
       ON CONFLICT (COALESCE(lesson_id, 0), COALESCE(schedule_id, 0), student_id, attendance_date)
       DO UPDATE SET status = EXCLUDED.status, method = 'manual', note = EXCLUDED.note, updated_by = EXCLUDED.updated_by, updated_at = NOW()
       RETURNING id`,
      [d.scheduleId ?? null, d.studentId, d.date, d.status, d.note, user.id]
    );

    await query(
      `INSERT INTO attendance_events (attendance_id, user_id, event_type, payload)
       VALUES ($1, $2, 'manual_override', $3::jsonb)`,
      [up.rows[0].id, user.id, JSON.stringify({ status: d.status, note: d.note })]
    );
    await writeAuditLog({ actorUserId: user.id, action: 'ATTENDANCE_MANUAL_MARK', entityType: 'attendance', entityId: up.rows[0].id });
    return { ok: true, id: up.rows[0].id };
  });

  // ---- Assignments & Submissions ----
  app.get('/api/assignments', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;

    const studentId = assessmentStudent(user, 'grades.view');
    const staff = assessmentStaff(user, 'grades.manage');
    if (!studentId && !staff) return reply.code(403).send({ ok: false, message: 'Topshiriqlarni ko‘rishga ruxsat yo‘q.' });
    const res = await query(
      `SELECT a.id, a.title, a.description, a.max_score, a.control_type, a.due_at, a.attachment_file_id,
              sub.name AS subject_name, g.name AS group_name, u.full_name AS teacher_name,
              s.id AS my_submission_id, s.status AS my_status, s.score AS my_score, s.feedback AS my_feedback
       FROM assignments a
       JOIN subjects sub ON sub.id = a.subject_id
       LEFT JOIN groups g ON g.id = a.group_id
       JOIN users u ON u.id = a.teacher_user_id
       LEFT JOIN submissions s ON s.assignment_id = a.id AND s.student_id = $1
       WHERE (${studentAssessmentSql('a', '$2', '$1')})
          OR ($3::boolean AND ($4::boolean OR a.teacher_user_id = $2))
       ORDER BY a.created_at DESC
       LIMIT 100`,
      [studentId, user.id, Boolean(staff), staff?.all ?? false]
    );
    return { ok: true, assignments: res.rows };
  });

  app.post('/api/assignments', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send({ ok: false, message: 'CSRF xato' });
    if (!user.permissions.has('grades.manage')) return reply.code(403).send({ ok: false, message: 'Ruxsat yo‘q' });

    const parsed = z.object({
      subjectId: z.coerce.number().int().positive(),
      groupId: z.coerce.number().int().positive().nullable().optional(),
      title: z.string().min(2).max(200),
      description: z.string().max(4000).optional().default(''),
      maxScore: z.coerce.number().min(1).max(100).default(100),
      controlType: z.enum(['current', 'midterm', 'final']).default('current'),
      dueAt: z.string().optional().nullable()
    }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, message: 'Topshiriq ma’lumotlari noto‘g‘ri' });
    const d = parsed.data;

    const ins = await query<{ id: number }>(
      `INSERT INTO assignments (subject_id, group_id, teacher_user_id, title, description, max_score, control_type, due_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz)
       RETURNING id`,
      [d.subjectId, d.groupId ?? null, user.id, d.title.trim(), d.description, d.maxScore, d.controlType, d.dueAt || null]
    );
    return { ok: true, id: ins.rows[0].id };
  });

  app.post<{ Params: { id: string } }>('/api/assignments/:id/submit', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send({ ok: false, message: 'CSRF xato' });
    const studentId = assessmentStudent(user, 'grades.view');
    if (!studentId) return reply.code(403).send({ ok: false, message: 'Faqat talabalar topshiriq yuboradi' });
    const assignmentId = scopeId(req.params.id);
    if (!assignmentId) return reply.code(404).send({ ok: false, message: 'Topshiriq topilmadi.' });
    const allowed = await query(`SELECT a.id FROM assignments a WHERE a.id = $1 AND ${studentAssessmentSql('a')}`, [assignmentId, user.id, studentId]);
    if (!allowed.rows[0]) return reply.code(404).send({ ok: false, message: 'Topshiriq topilmadi.' });
    let contentText = '';
    let fileId: string | null = null;

    if (req.isMultipart()) {
      const parts = req.parts();
      for await (const part of parts) {
        if (part.type === 'file') {
          const saved = await saveUploadedStream({
            stream: part.file,
            originalName: part.filename,
            mimeType: part.mimetype,
            category: 'submission',
            uploaderUserId: user.id
          });
          fileId = saved.fileId;
        } else if (part.fieldname === 'contentText') {
          contentText = String(part.value || '').slice(0, 8000);
        }
      }
    } else {
      const body = (req.body || {}) as { contentText?: string };
      contentText = String(body.contentText || '').slice(0, 8000);
    }

    if (!contentText && !fileId) {
      return reply.code(400).send({ ok: false, message: 'Matn yoki fayl yuboring' });
    }

    const res = await query<{ id: number }>(
      `INSERT INTO submissions (assignment_id, student_id, content_text, file_id, status, submitted_at)
       SELECT a.id, $3::bigint, $4, $5, 'submitted', NOW()
       FROM assignments a WHERE a.id = $1 AND ${studentAssessmentSql('a')}
       ON CONFLICT (assignment_id, student_id) DO UPDATE SET
         content_text = CASE WHEN EXCLUDED.content_text <> '' THEN EXCLUDED.content_text ELSE submissions.content_text END,
         file_id = COALESCE(EXCLUDED.file_id, submissions.file_id),
         status = 'submitted',
         submitted_at = NOW()
       RETURNING id`,
      [assignmentId, user.id, studentId, contentText, fileId]
    );
    if (!res.rows[0]) return reply.code(404).send({ ok: false, message: 'Topshiriq topilmadi.' });
    return { ok: true, submissionId: res.rows[0].id, fileId };
  });

  app.post<{ Params: { id: string } }>('/api/submissions/:id/grade', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send({ ok: false, message: 'CSRF xato' });
    const staff = assessmentStaff(user, 'grades.manage');
    if (!staff) return reply.code(403).send({ ok: false, message: 'Ruxsat yo‘q' });

    const parsed = z.object({
      score: z.coerce.number().min(0).max(100),
      feedback: z.string().max(1000).optional().default('')
    }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, message: 'Baho noto‘g‘ri' });

    const subId = Number(req.params.id);
    await withTransaction(async (client) => {
      const subRes = await client.query<{ student_id: number; subject_id: number; max_score: string; control_type: string }>(
        `UPDATE submissions s
         SET score = $1, feedback = $2, status = 'graded', graded_by = $3, graded_at = NOW()
         FROM assignments a
         WHERE s.id = $4 AND a.id = s.assignment_id AND ($5::boolean OR a.teacher_user_id = $3)
         RETURNING s.student_id, a.subject_id, a.max_score, a.control_type`,
        [parsed.data.score, parsed.data.feedback, user.id, subId, staff.all]
      );
      const row = subRes.rows[0];
      if (!row) throw Object.assign(new Error('Topshiriq javobi topilmadi'), { statusCode: 404 });

      await client.query(
        `INSERT INTO grades (subject_id, student_id, control_type, source_type, source_id, score, max_score, comment, graded_by)
         VALUES ($1, $2, $3, 'assignment', $4, $5, $6, $7, $8)`,
        [row.subject_id, row.student_id, row.control_type, subId, parsed.data.score, row.max_score, parsed.data.feedback, user.id]
      );
    });
    await writeAuditLog({ actorUserId: user.id, action: 'SUBMISSION_GRADED', entityType: 'submissions', entityId: subId, details: parsed.data });
    return { ok: true };
  });

  // ---- Exams & Question Bank ----
  app.get('/api/exams', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const studentId = assessmentStudent(user, 'exams.take');
    const staff = assessmentStaff(user, 'exams.manage');
    if (!studentId && !staff) return reply.code(403).send({ ok: false, message: 'Testlarni ko‘rishga ruxsat yo‘q.' });
    const res = await query(
      `SELECT e.id, e.title, e.exam_type, e.duration_minutes, e.max_attempts, e.passing_score, e.max_score, e.is_published,
              sub.name AS subject_name, g.name AS group_name,
              (SELECT COUNT(*)::int FROM questions q WHERE q.exam_id = e.id) AS question_count
       FROM exams e
       JOIN subjects sub ON sub.id = e.subject_id
       LEFT JOIN groups g ON g.id = e.group_id
       WHERE (${studentAssessmentSql('e', '$2', '$1')})
         OR ($3::boolean AND ($4::boolean OR e.created_by = $2))
       ORDER BY e.created_at DESC LIMIT 100`,
      [studentId, user.id, Boolean(staff), staff?.all ?? false]
    );
    return { ok: true, exams: res.rows };
  });

  app.post('/api/exams', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send({ ok: false, message: 'CSRF xato' });
    if (!user.permissions.has('exams.manage')) return reply.code(403).send({ ok: false, message: 'Ruxsat yo‘q' });

    const parsed = z.object({
      subjectId: z.coerce.number().int().positive(),
      groupId: z.coerce.number().int().positive().nullable().optional(),
      title: z.string().min(2).max(200),
      examType: z.enum(['quiz', 'midterm', 'final']).default('midterm'),
      durationMinutes: z.coerce.number().int().min(1).max(240).default(30),
      maxAttempts: z.coerce.number().int().min(1).max(10).default(1),
      isPublished: z.boolean().default(true),
      questions: z.array(z.object({
        text: z.string().min(2),
        options: z.array(z.string().min(1)).min(2).max(6),
        correctIndex: z.coerce.number().int().min(0).max(5),
        points: z.coerce.number().positive().default(1)
      })).optional().default([])
    }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, message: 'Imtihon ma’lumotlari noto‘g‘ri' });
    const d = parsed.data;

    const examId = await withTransaction(async (client) => {
      const eRes = await client.query<{ id: number }>(
        `INSERT INTO exams (subject_id, group_id, created_by, title, exam_type, duration_minutes, max_attempts, is_published)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [d.subjectId, d.groupId ?? null, user.id, d.title.trim(), d.examType, d.durationMinutes, d.maxAttempts, d.isPublished]
      );
      const eid = eRes.rows[0].id;
      for (const q of d.questions) {
        await client.query(
          `INSERT INTO questions (exam_id, subject_id, created_by, question_text, question_type, options_json, correct_answer_json, points)
           VALUES ($1, $2, $3, $4, 'single_choice', $5::jsonb, $6::jsonb, $7)`,
          [eid, d.subjectId, user.id, q.text, JSON.stringify(q.options), JSON.stringify(q.correctIndex), q.points]
        );
      }
      return eid;
    });
    return { ok: true, id: examId };
  });

  app.post<{ Params: { id: string } }>('/api/exams/:id/start', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send({ ok: false, message: 'CSRF xato' });
    const studentId = assessmentStudent(user, 'exams.take');
    if (!studentId) return reply.code(403).send({ ok: false, message: 'Faqat talabalar test topshiradi' });
    const examId = scopeId(req.params.id);
    if (!examId) return reply.code(404).send({ ok: false, message: 'Test topilmadi yoki yopiq' });
    const exRes = await query<{ id: number; duration_minutes: number; max_attempts: number; is_published: boolean; shuffle_questions: boolean }>(
      `SELECT e.id, e.duration_minutes, e.max_attempts, e.is_published, e.shuffle_questions FROM exams e
       WHERE e.id = $1 AND ${studentAssessmentSql('e')}
         AND (e.starts_at IS NULL OR e.starts_at <= NOW()) AND (e.ends_at IS NULL OR e.ends_at > NOW()) LIMIT 1`,
      [examId, user.id, studentId]
    );
    const exam = exRes.rows[0];
    if (!exam || !exam.is_published) return reply.code(404).send({ ok: false, message: 'Test topilmadi yoki yopiq' });

    const attCountRes = await query<{ cnt: string }>(
      'SELECT COUNT(*)::text AS cnt FROM exam_attempts WHERE exam_id = $1 AND student_id = $2',
      [examId, studentId]
    );
    const attemptNumber = Number(attCountRes.rows[0]?.cnt || 0) + 1;
    if (attemptNumber > exam.max_attempts) {
      return reply.code(400).send({ ok: false, message: 'Urinishlar soni tugagan' });
    }

    const qRes = await query<{ id: number; question_text: string; options_json: string[]; points: string }>(
      'SELECT id, question_text, options_json, points FROM questions WHERE exam_id = $1 ORDER BY id',
      [examId]
    );
    const questions = [...qRes.rows];
    if (exam.shuffle_questions) {
      for (let i = questions.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [questions[i], questions[j]] = [questions[j], questions[i]];
      }
    }

    const order = questions.map((q) => q.id);
    const attRes = await query<{ id: number; expires_at: Date }>(
      `INSERT INTO exam_attempts (exam_id, student_id, attempt_number, status, question_order, expires_at)
       SELECT e.id, $3::bigint, $4::int, 'in_progress', $5::jsonb, LEAST(e.ends_at, NOW() + (e.duration_minutes || ' minutes')::interval)
       FROM exams e WHERE e.id = $1 AND ${studentAssessmentSql('e')}
         AND (e.starts_at IS NULL OR e.starts_at <= NOW()) AND (e.ends_at IS NULL OR e.ends_at > NOW())
       RETURNING id, expires_at`,
      [examId, user.id, studentId, attemptNumber, JSON.stringify(order)]
    );

    if (!attRes.rows[0]) return reply.code(404).send({ ok: false, message: 'Test topilmadi yoki yopiq' });
    return {
      ok: true,
      attemptId: attRes.rows[0].id,
      expiresAt: attRes.rows[0].expires_at,
      questions: questions.map((q) => ({ id: q.id, text: q.question_text, options: q.options_json, points: Number(q.points) }))
    };
  });

  app.post<{ Params: { attemptId: string } }>('/api/exam-attempts/:attemptId/submit', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send({ ok: false, message: 'CSRF xato' });
    if (!user.studentId) return reply.code(403).send({ ok: false, message: 'Ruxsat yo‘q' });

    const attemptId = Number(req.params.attemptId);
    const parsed = z.object({
      answers: z.record(z.string(), z.union([z.number(), z.string()]))
    }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, message: 'Javoblar formati noto‘g‘ri' });

    const result = await withTransaction(async (client) => {
      const attRes = await client.query<{
        id: number; exam_id: number; student_id: number; status: string; subject_id: number; exam_type: string; max_score: string;
      }>(
        `SELECT a.id, a.exam_id, a.student_id, a.status, e.subject_id, e.exam_type, e.max_score
         FROM exam_attempts a
         JOIN exams e ON e.id = a.exam_id
         WHERE a.id = $1 AND a.student_id = $2
         FOR UPDATE`,
        [attemptId, user.studentId]
      );
      const att = attRes.rows[0];
      if (!att) throw Object.assign(new Error('Urinish topilmadi'), { statusCode: 404 });
      if (att.status !== 'in_progress') throw Object.assign(new Error('Urinish allaqachon yakunlangan'), { statusCode: 400 });

      const qRes = await client.query<{ id: number; correct_answer_json: unknown; points: string }>(
        'SELECT id, correct_answer_json, points FROM questions WHERE exam_id = $1',
        [att.exam_id]
      );

      let rawScore = 0;
      let maxPossible = 0;
      for (const q of qRes.rows) {
        const pts = Number(q.points);
        maxPossible += pts;
        const selected = parsed.data.answers[String(q.id)];
        const isCorrect = selected !== undefined && Number(selected) === Number(q.correct_answer_json);
        const awarded = isCorrect ? pts : 0;
        rawScore += awarded;

        if (selected !== undefined) {
          await client.query(
            `INSERT INTO answers (attempt_id, question_id, selected_json, is_correct, points_awarded)
             VALUES ($1, $2, $3::jsonb, $4, $5)
             ON CONFLICT (attempt_id, question_id) DO UPDATE SET selected_json = EXCLUDED.selected_json, is_correct = EXCLUDED.is_correct, points_awarded = EXCLUDED.points_awarded`,
            [attemptId, q.id, JSON.stringify(selected), isCorrect, awarded]
          );
        }
      }

      const percentage = maxPossible > 0 ? Number(((rawScore / maxPossible) * 100).toFixed(2)) : 0;
      await client.query(
        `UPDATE exam_attempts
         SET status = 'graded', submitted_at = NOW(), raw_score = $1, max_possible_score = $2, percentage = $3
         WHERE id = $4`,
        [rawScore, maxPossible, percentage, attemptId]
      );

      const scaledScore = Number(((percentage / 100) * Number(att.max_score)).toFixed(2));
      const ctrlType = att.exam_type === 'final' ? 'final' : att.exam_type === 'midterm' ? 'midterm' : 'current';
      await client.query(
        `INSERT INTO grades (subject_id, student_id, control_type, source_type, source_id, score, max_score, comment, graded_by)
         VALUES ($1, $2, $3, 'exam', $4, $5, $6, 'Avtomatik test natijasi', $7)`,
        [att.subject_id, att.student_id, ctrlType, attemptId, scaledScore, att.max_score, user.id]
      );

      return { rawScore, maxPossible, percentage, scaledScore };
    });

    await writeAuditLog({ actorUserId: user.id, action: 'EXAM_SUBMITTED', entityType: 'exam_attempts', entityId: attemptId, details: result });
    return { ok: true, ...result };
  });

  // ---- Electronic Journal & Exports (Excel / PDF) ----
  app.get('/api/grades', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const scope = academicScope(user, 'grades');
    if (scope.kind === 'none') return reply.code(403).send({ ok: false, message: 'Ruxsat yo‘q' });

    if (scope.kind === 'student') {
      const res = await query(
        `SELECT gr.id, gr.control_type, gr.source_type, gr.score, gr.max_score, gr.comment, gr.created_at,
                sub.name AS subject_name
         FROM grades gr
         JOIN subjects sub ON sub.id = gr.subject_id
         WHERE gr.student_id = $1
         ORDER BY gr.created_at DESC LIMIT 150`,
        [scope.id]
      );
      return { ok: true, grades: res.rows };
    }

    const params: unknown[] = [];
    const allowed = recordScopeSql(scope, 'grades', params);
    const res = await query(
      `SELECT gr.id, gr.control_type, gr.source_type, gr.score, gr.max_score, gr.comment, gr.created_at,
              sub.name AS subject_name, u.full_name AS student_name, st.student_id_number, g.name AS group_name
       FROM grades gr
       JOIN subjects sub ON sub.id = gr.subject_id
       JOIN students st ON st.id = gr.student_id
       JOIN users u ON u.id = st.user_id
       LEFT JOIN groups g ON g.id = st.group_id
       WHERE ${allowed}
       ORDER BY gr.created_at DESC LIMIT 300`,
      params
    );
    return { ok: true, grades: res.rows };
  });

  app.post('/api/grades', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send({ ok: false, message: 'CSRF xato' });
    if (!user.permissions.has('grades.manage')) return reply.code(403).send({ ok: false, message: 'Ruxsat yo‘q' });

    const parsed = z.object({
      subjectId: z.coerce.number().int().positive(),
      studentId: z.coerce.number().int().positive(),
      controlType: z.enum(['current', 'midterm', 'final', 'total']).default('current'),
      score: z.coerce.number().min(0).max(100),
      maxScore: z.coerce.number().min(1).max(100).default(100),
      comment: z.string().max(400).optional().default('')
    }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, message: 'Baho maydonlari noto‘g‘ri' });
    const d = parsed.data;
    const scope = academicScope(user, 'grades', true);
    if (!await canUseAcademicTarget(scope, { studentIds: [d.studentId], subjectId: d.subjectId })) {
      return reply.code(403).send({ ok: false, message: 'Bu talaba va fan sizga biriktirilmagan.' });
    }

    const ins = await query<{ id: number }>(
      `INSERT INTO grades (subject_id, student_id, control_type, source_type, score, max_score, comment, graded_by)
       VALUES ($1, $2, $3, 'manual', $4, $5, $6, $7) RETURNING id`,
      [d.subjectId, d.studentId, d.controlType, d.score, d.maxScore, d.comment, user.id]
    );
    await writeAuditLog({ actorUserId: user.id, action: 'GRADE_MANUAL_CREATE', entityType: 'grades', entityId: ins.rows[0].id, details: d });
    return { ok: true, id: ins.rows[0].id };
  });

  app.get('/api/reports/grades.xlsx', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (academicScope(user, 'grades').kind !== 'university') return reply.code(403).send({ ok: false, message: 'Bu hisobot faqat universitet miqyosidagi vakolat bilan ochiladi.' });
    if (!user.permissions.has('reports.export')) return reply.code(403).send({ ok: false, message: 'Ruxsat yo‘q' });

    const res = await query<{ student_id_number: string; student_name: string; group_name: string | null; subject_name: string; control_type: string; score: string; max_score: string; created_at: Date }>(
      `SELECT st.student_id_number, u.full_name AS student_name, g.name AS group_name, sub.name AS subject_name,
              gr.control_type, gr.score::text, gr.max_score::text, gr.created_at
       FROM grades gr
       JOIN students st ON st.id = gr.student_id
       JOIN users u ON u.id = st.user_id
       LEFT JOIN groups g ON g.id = st.group_id
       JOIN subjects sub ON sub.id = gr.subject_id
       ORDER BY gr.created_at DESC LIMIT 2000`
    );

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Elektron Jurnal');
    ws.addRow(['Talaba ID', 'F.I.Sh.', 'Guruh', 'Fan', 'Nazorat turi', 'Ball', 'Maksimal ball', 'Sana']);
    for (const r of res.rows) {
      ws.addRow([r.student_id_number, r.student_name, r.group_name || '-', r.subject_name, r.control_type, Number(r.score), Number(r.max_score), r.created_at.toISOString().slice(0, 10)]);
    }
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    reply.header('Content-Disposition', 'attachment; filename="masofaviy3-elektron-jurnal.xlsx"');
    return reply.send(buf);
  });

  app.get('/api/reports/summary.pdf', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (academicScope(user, 'grades').kind !== 'university') return reply.code(403).send({ ok: false, message: 'Bu hisobot faqat universitet miqyosidagi vakolat bilan ochiladi.' });
    if (!user.permissions.has('reports.export')) return reply.code(403).send({ ok: false, message: 'Ruxsat yo‘q' });

    const stats = await query<{ students: string; att_total: string; att_present: string; grades_cnt: string }>(
      `SELECT
         (SELECT COUNT(*) FROM students)::text AS students,
         (SELECT COUNT(*) FROM attendance)::text AS att_total,
         (SELECT COUNT(*) FROM attendance WHERE status IN ('present','late'))::text AS att_present,
         (SELECT COUNT(*) FROM grades)::text AS grades_cnt`
    );
    const s = stats.rows[0];
    const doc = new PDFDocument({ margin: 40, size: 'A4' });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));

    const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
    doc.fontSize(16).text(`${config.institutionName}`, { align: 'center' });
    doc.fontSize(12).text('HALLAYM EDU — MASOFAVIY 3 · Akademik Hisobot', { align: 'center' });
    doc.moveDown();
    doc.fontSize(10).text(`Sana: ${new Date().toISOString().slice(0, 19).replace('T', ' ')}`);
    doc.text(`Hisobotni yuklagan: ${user.fullName} (${user.primaryRole})`);
    doc.moveDown();
    doc.text(`Ro'yxatdagi talabalar soni: ${s.students}`);
    doc.text(`Jami davomat qaydlari: ${s.att_total} (Qatnashgan: ${s.att_present})`);
    doc.text(`Jami baholar soni: ${s.grades_cnt}`);
    doc.end();

    const pdfBuf = await done;
    reply.header('Content-Type', 'application/pdf');
    reply.header('Content-Disposition', 'attachment; filename="masofaviy3-hisobot.pdf"');
    return reply.send(pdfBuf);
  });

  // ---- Library, Announcements, Requests, Notifications, Messages, Global Search ----
  app.get('/api/library', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const q = String((req.query as { q?: string })?.q || '').trim();
    const res = await query(
      `SELECT l.id, l.title, l.author, l.resource_type, l.language, l.file_id, l.external_url, sub.name AS subject_name
       FROM library_resources l
       LEFT JOIN subjects sub ON sub.id = l.subject_id
       WHERE ($1 = '' OR l.title ILIKE '%' || $1 || '%' OR l.author ILIKE '%' || $1 || '%')
       ORDER BY l.created_at DESC LIMIT 100`,
      [q]
    );
    return { ok: true, resources: res.rows };
  });

  app.post('/api/library', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send({ ok: false, message: 'CSRF xato' });
    if (!user.permissions.has('library.manage')) return reply.code(403).send({ ok: false, message: 'Ruxsat yo‘q' });

    let title = '';
    let author = '';
    let resourceType = 'book';
    let externalUrl = '';
    let fileId: string | null = null;

    if (req.isMultipart()) {
      for await (const part of req.parts()) {
        if (part.type === 'file') {
          const saved = await saveUploadedStream({
            stream: part.file,
            originalName: part.filename,
            mimeType: part.mimetype,
            category: 'library',
            uploaderUserId: user.id
          });
          fileId = saved.fileId;
        } else if (part.fieldname === 'title') title = String(part.value || '').trim();
        else if (part.fieldname === 'author') author = String(part.value || '').trim();
        else if (part.fieldname === 'resourceType') resourceType = String(part.value || 'book').trim();
        else if (part.fieldname === 'externalUrl') externalUrl = String(part.value || '').trim();
      }
    } else {
      const b = (req.body || {}) as Record<string, string>;
      title = String(b.title || '').trim();
      author = String(b.author || '').trim();
      resourceType = String(b.resourceType || 'book');
      externalUrl = String(b.externalUrl || '').trim();
    }
    if (!title) return reply.code(400).send({ ok: false, message: 'Resurs nomini kiriting' });

    const ins = await query<{ id: number }>(
      `INSERT INTO library_resources (uploaded_by, title, author, resource_type, file_id, external_url)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [user.id, title.slice(0, 220), author.slice(0, 160), ['book', 'lecture_notes', 'slides', 'video', 'manual'].includes(resourceType) ? resourceType : 'book', fileId, externalUrl.slice(0, 500)]
    );
    return { ok: true, id: ins.rows[0].id, fileId };
  });

  app.get('/api/communications', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (user.isPreviewRole || user.actualRole !== user.primaryRole) return reply.code(403).send({ ok: false, message: 'Oldindan ko‘rish rejimida arizalar ochilmaydi.' });
    const requestParams: unknown[] = [];
    const requestsScope = requestScopeSql(user, requestParams);
    const [announcements, requests, notifications, messages] = await Promise.all([
      query(
        `SELECT a.id, a.title, a.body, a.priority, a.created_at, u.full_name AS author_name
         FROM announcements a JOIN users u ON u.id = a.author_user_id
         WHERE NOT a.is_task
         ORDER BY a.is_pinned DESC, a.created_at DESC LIMIT 30`
      ),
      query(
        `SELECT r.id, r.category, r.subject_text, r.body, r.status, r.resolution_note, r.created_at, u.full_name AS author_name
         FROM student_requests r JOIN users u ON u.id = r.user_id
         WHERE ${requestsScope}
         ORDER BY r.created_at DESC LIMIT 50`,
        requestParams
      ),
      query('SELECT id, kind, title, body, link_url, is_read, created_at FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 30', [user.id]),
      query(
        `SELECT m.id, m.body, m.created_at, s.full_name AS sender_name, r.full_name AS recipient_name
         FROM messages m
         JOIN users s ON s.id = m.sender_user_id
         LEFT JOIN users r ON r.id = m.recipient_user_id
         WHERE m.channel_type = 'direct' AND (m.sender_user_id = $1 OR m.recipient_user_id = $1)
         ORDER BY m.created_at DESC LIMIT 50`,
        [user.id]
      )
    ]);
    return {
      ok: true,
      announcements: announcements.rows,
      requests: requests.rows,
      notifications: notifications.rows,
      messages: messages.rows
    };
  });

  app.post('/api/requests', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send({ ok: false, message: 'CSRF xato' });
    const parsed = z.object({
      category: z.string().max(50).default('academic'),
      subject: z.string().min(3).max(200),
      body: z.string().min(5).max(3000)
    }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, message: 'Ariza matnini to‘liq kiriting' });

    const ins = await query<{ id: number }>(
      `INSERT INTO student_requests (user_id, category, subject_text, body) VALUES ($1, $2, $3, $4) RETURNING id`,
      [user.id, parsed.data.category, parsed.data.subject, parsed.data.body]
    );
    return { ok: true, id: ins.rows[0].id };
  });

  app.get('/api/search', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const q = String((req.query as { q?: string })?.q || '').trim();
    if (!q || q.length < 2) return { ok: true, subjects: [], library: [], users: [] };

    const [subjects, library, users] = await Promise.all([
      query(`SELECT id, code, name FROM subjects WHERE name ILIKE '%' || $1 || '%' OR code ILIKE '%' || $1 || '%' LIMIT 15`, [q]),
      query(`SELECT id, title, author, resource_type FROM library_resources WHERE title ILIKE '%' || $1 || '%' OR author ILIKE '%' || $1 || '%' LIMIT 15`, [q]),
      maySearchAccounts(user)
        ? query(`SELECT id, full_name, primary_role FROM users WHERE is_active = TRUE AND full_name ILIKE '%' || $1 || '%' LIMIT 15`, [q])
        : Promise.resolve({ rows: [] })
    ]);
    return { ok: true, subjects: subjects.rows, library: library.rows, users: users.rows };
  });
}
