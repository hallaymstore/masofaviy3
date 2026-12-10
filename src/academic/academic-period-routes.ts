import type { FastifyInstance } from 'fastify';
import { requireAuth, verifyCsrf } from '../auth/session.js';
import { config } from '../config.js';
import { query } from '../db/pool.js';
import { writeAuditLog } from '../security/audit.js';
import { esc, renderAppShell } from '../web/ui-renderer.js';
import { academicPhase, academicScope, validCalendarDates, type AcademicPeriod } from './academic-periods.js';

type Term = AcademicPeriod & { id: string; code: string; name: string; academic_year: string; semester_number: number; calendar_confirmed: boolean; today: string };
const phases = { upcoming: 'Rejalashtirilgan', active: 'Semestr davom etmoqda', exams: 'Imtihon sessiyasi davom etmoqda', ended: 'Yakunlangan' };
const statuses: Record<string, string> = { planned: 'Rejalashtirilgan', live: 'Jonli', completed: 'Yakunlangan', cancelled: 'Bekor qilingan' };
const scopeSql = `($1::bigint IS NULL OR s.group_id = $1)
  AND ($2::bigint IS NULL OR s.teacher_id = $2)
  AND ($3::bigint IS NULL OR g.faculty_id = $3)
  AND ($4::bigint IS NULL OR g.tutor_user_id = $4)`;

function identifier(value: unknown): string | null {
  const val = typeof value === 'string' ? value : '';
  return /^[1-9][0-9]{0,17}$/.test(val) ? val : null;
}

function field(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export async function registerAcademicPeriodRoutes(app: FastifyInstance): Promise<void> {
  const url = `${config.basePath}/academic-periods`;
  app.get('/academic-periods', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const scope = academicScope(user);
    if (!scope) return reply.code(403).send('O‘quv taqvimi uchun ruxsat yoki hisob doirasi belgilanmagan.');
    const q = (req.query ?? {}) as { term?: string; subject?: string; ok?: string };
    const termId = identifier(q.term);
    const subjectId = identifier(q.subject);
    const terms = (await query<Term>(
      `SELECT id::text, code, name, academic_year, semester_number, start_date::text, end_date::text,
              exam_start_date::text, exam_end_date::text, calendar_confirmed, (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Tashkent')::date::text AS today
       FROM academic_terms
       ORDER BY start_date DESC, id DESC`
    )).rows;
    const selected = termId ? terms.find(t => t.id === termId) : undefined;
    if ((q.term && q.term !== 'unassigned' && !selected) || (q.subject && (!subjectId || !q.term))) {
      return reply.code(404).send('Tanlangan davr yoki fan topilmadi.');
    }
    const unassigned = q.term === 'unassigned';
    const active = terms.filter(t => t.calendar_confirmed && ['active', 'exams'].includes(academicPhase(t, t.today)));
    const coords: unknown[] = [scope.group, scope.teacher, scope.faculty, scope.tutor];
    const csrf = `<input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">`;
    const countText = active.length > 1 ? 'Bir nechta o‘quv davri bir-biriga to‘g‘ri kelmoqda.' :
      active.length === 0 ? 'Bugungi faol o‘quv davri tasdiqlanmagan.' : 'Taqvim bo‘yicha bugungi faol davr:';
    let html = `<section class="card"><h2>O‘quv taqvimi</h2><p>${countText}</p>
      <ul>${active.map(t => `<li><a href="${url}?term=${t.id}">${esc(t.name)}</a> · ${phases[academicPhase(t, t.today)]}</li>`).join('')}</ul>
      <p>Semestr va imtihon sessiyasi taqvimga asoslanadi. Darsning jonli holati bundan alohida.</p>
      </section>
      <section class="card"><h3>Davrni tanlang</h3>
      <ul>${terms.map(t => `<li><a href="${url}?term=${t.id}">${esc(t.academic_year)} · ${esc(t.name)}</a>
      · ${esc(t.start_date)} – ${esc(t.end_date)} · ${t.calendar_confirmed ? phases[academicPhase(t, t.today)] : 'Taqvim tasdiqlanmagan'}
      <br>Imtihon sessiyasi: ${t.exam_start_date && t.exam_end_date ? esc(t.exam_start_date + ' – ' + t.exam_end_date) : 'sanalar kiritilmagan'}</li>`).join('')}
      <li><a href="${url}?term=unassigned">Davri belgilanmagan fanlar</a></li></ul></section>`;

    if (selected || unassigned) {
      const subjects = (await query<{ id: string; name: string; slots: string; groups: string }>(
        `SELECT sub.id::text, sub.name, COUNT(*)::text AS slots, COUNT(DISTINCT s.group_id)::text AS groups
         FROM schedules s JOIN subjects sub ON sub.id = s.subject_id JOIN groups g ON g.id = s.group_id
         WHERE ${scopeSql} AND s.term_id IS NOT DISTINCT FROM $5::bigint
         GROUP BY sub.id, sub.name ORDER BY sub.name, sub.id`,
        [...coords, selected?.id ?? null]
      )).rows;
      const termQuery = selected?.id ?? 'unassigned';
      const label = selected?.name ?? 'Davri belgilanmagan';
      html += `<section class="card"><h3>${esc(label)} · Fanlar</h3>
        ${subjects.length ? `<ul>${subjects.map(s => `<li><a href="${url}?term=${termQuery}&amp;subject=${s.id}">${esc(s.name)}</a> · ${s.groups} guruh, ${s.slots} jadval yozuvi</li>`).join('')}</ul>` : '<p>Hisobingiz doirasida jadval fanlari topilmadi.</p>'}</section>`;
      if (subjectId) {
        const sub = subjects.find(s => s.id === subjectId);
        if (!sub) return reply.code(404).send('Tanlangan fan topilmadi.');
        const [schedule, occurrences] = await Promise.all([
          query<{ name: string; weekday: number; starts: string; ends: string; lesson_type: string; room: string; is_active: boolean }>(
            `SELECT g.name, s.weekday, to_char(s.start_time, 'HH24:MI') AS starts, to_char(s.end_time, 'HH24:MI') AS ends,
                    s.lesson_type, s.room, s.is_active
             FROM schedules s JOIN groups g ON g.id = s.group_id WHERE ${scopeSql}
             AND s.term_id IS NOT DISTINCT FROM $5::bigint AND s.subject_id = $6::bigint
             ORDER BY g.name, s.weekday, s.start_time LIMIT 250`,
            [...coords, selected?.id ?? null, subjectId]
          ),
          query<{ name: string; day: string; topic: string; status: string; room_active: boolean }>(
            `SELECT g.name, l.lesson_date::text AS day, l.topic, l.status,
                    EXISTS (SELECT 1 FROM live_rooms lr WHERE lr.lesson_id = l.id AND lr.status = 'active') AS room_active
             FROM schedules s JOIN groups g ON g.id = s.group_id JOIN lessons l ON l.schedule_id = s.id AND l.subject_id = s.subject_id AND l.group_id = s.group_id
             WHERE ${scopeSql} AND s.term_id IS NOT DISTINCT FROM $5::bigint AND s.subject_id = $6::bigint
             AND ($7::date IS NULL OR l.lesson_date BETWEEN $7::date AND $8::date)
             ORDER BY l.lesson_date DESC, l.id DESC LIMIT 100`,
            [...coords, selected?.id ?? null, subjectId, selected?.start_date ?? null, selected?.end_date ?? null]
          )
        ]);
        const week = ['', 'Dushanba', 'Seshanba', 'Chorshanba', 'Payshanba', 'Juma', 'Shanba', 'Yakshanba'];
        const types: Record<string, string> = { lecture: 'Ma’ruza', practice: 'Amaliy', seminar: 'Seminar', lab: 'Laboratoriya' };
        html += `<section class="card"><h3>${esc(label)} / ${esc(sub.name)}</h3><h4>Jadval (250 tagacha)</h4>
          <ul>${schedule.rows.map(s => `<li>${esc(s.name)} · ${esc(week[s.weekday] || '')} ${esc(s.starts)}–${esc(s.ends)} · ${esc(types[s.lesson_type] || s.lesson_type)} ${s.room ? '· ' + esc(s.room) : ''}${s.is_active ? '' : ' · Faol emas'}</li>`).join('')}</ul>
          <h4>Qayd etilgan darslar (oxirgi 100 ta)</h4>${occurrences.rows.length ? `<ul>${occurrences.rows.map(l => `<li>${esc(l.day)} · ${esc(l.name)} · ${esc(l.topic || sub.name)} · ${l.room_active ? 'Jonli xona ochiq' : esc(l.status === 'live' ? 'Jonli xona ochiq emas' : (statuses[l.status] || l.status))}</li>`).join('')}</ul>` : '<p>Bu doirada qayd etilgan dars yo‘q.</p>'}</section>`;
      }
    }

    if (scope.manage) {
      const dateInput = (name: string, label: string, value: string | null = null, required = false) =>
        `<label>${label}<input type="date" name="${name}" value="${esc(value ?? '')}" ${required ? 'required' : ''}></label>`;
      html += `<section class="card"><h3>${selected ? 'Tanlangan davr sanalarini tahrirlash' : 'Yangi akademik davr'}</h3>
      <form method="post" action="${url}/calendar">${csrf}
        ${selected ? `<input type="hidden" name="termId" value="${selected.id}">` : `<label>O‘quv yili (masalan, 2026-2027)<input name="year" required></label>
          <label>Semestr raqami<input type="number" min="1" max="20" name="semester" required></label>
          <label>Nomi<input name="name" maxlength="120" required></label>`}
        ${dateInput('start', 'Boshlanishi', selected?.start_date, true)}
        ${dateInput('end', 'Yakunlanishi', selected?.end_date, true)}
        ${dateInput('examStart', 'Imtihon sessiyasi boshlanishi', selected?.exam_start_date)}
        ${dateInput('examEnd', 'Imtihon sessiyasi yakunlanishi', selected?.exam_end_date)}
        <button type="submit" class="btn">Saqlash</button>
      </form></section>`;
      if (selected) {
        const pending = (await query<{ id: string; label: string }>(
          `SELECT s.id::text, sub.name || ' / ' || g.name || ' / #' || s.id AS label
           FROM schedules s JOIN groups g ON g.id = s.group_id JOIN subjects sub ON sub.id = s.subject_id
           WHERE s.term_id IS NULL AND (s.lesson_date IS NULL OR s.lesson_date BETWEEN $1::date AND $2::date)
           ORDER BY sub.name, g.name, s.id LIMIT 100`,
          [selected.start_date, selected.end_date]
        )).rows;
        html += `<section class="card"><h3>Jadval yozuvini shu davrga biriktirish</h3>
        ${pending.length ? `<form method="post" action="${url}/assign">${csrf}<input type="hidden" name="termId" value="${selected.id}">
          <label>Biriktirilmagan jadval (birinchi 100 ta)<select name="scheduleId" required><option value="">Tanlang</option>${pending.map(s => `<option value="${s.id}">${esc(s.label)}</option>`).join('')}</select></label>
          <button type="submit" class="btn">Biriktirish</button></form>` : '<p>Mos biriktirilmagan jadval yozuvi yo‘q.</p>'}
        </section>`;
      }
    }
    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'academic-periods', title: 'Semestrlar va sessiyalar', bodyHtml: html, flash: q.ok === 'saved' ? { ok: 'Saqlandi' } : undefined });
  });

  app.post('/academic-periods/calendar', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!academicScope(user)?.manage || !verifyCsrf(req, user)) return reply.code(403).send('Ruxsat yo‘q');
    const body = (req.body ?? {}) as Record<string, unknown>;
    const data = {
      start_date: field(body.start), end_date: field(body.end),
      exam_start_date: field(body.examStart) || null, exam_end_date: field(body.examEnd) || null,
    };
    const termId = identifier(body.termId);
    if (!validCalendarDates(data) || (body.termId && !termId)) return reply.code(400).send('Davr va imtihon sanalarini tekshiring.');
    const dates = [data.start_date, data.end_date, data.exam_start_date, data.exam_end_date];
    let id = termId;
    if (termId) {
      const result = await query<{ id: string }>(
        `UPDATE academic_terms SET start_date=$1, end_date=$2, exam_start_date=$3, exam_end_date=$4, calendar_confirmed=TRUE
          WHERE id=$5
          AND NOT EXISTS (
            SELECT 1 FROM schedules s WHERE s.term_id = academic_terms.id AND s.lesson_date IS NOT NULL
            AND s.lesson_date NOT BETWEEN $1::date AND $2::date
          )
          AND NOT EXISTS (
            SELECT 1 FROM schedules s JOIN lessons l ON l.schedule_id=s.id
            WHERE s.term_id=academic_terms.id AND l.lesson_date BETWEEN academic_terms.start_date AND academic_terms.end_date
            AND l.lesson_date NOT BETWEEN $1::date AND $2::date
          )
          RETURNING id::text`,
        [...dates, termId]
      );
      if (!result.rows.length) return reply.code(409).send('Davr topilmadi yoki tanlangan sanalar biriktirilgan darslarni davrdan chiqarib yuboradi.');
    } else {
      const year = field(body.year);
      const semester = field(body.semester);
      const name = field(body.name);
      if (!/^\d{4}-\d{4}$/.test(year) || Number(year.slice(5)) !== Number(year.slice(0, 4)) + 1 ||
        !/^(?:[1-9]|1[0-9]|20)$/.test(semester) || !name || name.length > 120) {
        return reply.code(400).send('O‘quv yili, semestr va davr nomini tekshiring.');
      }
      const result = await query<{ id: string }>(
        `INSERT INTO academic_terms (start_date,end_date,exam_start_date,exam_end_date,code,name,academic_year,semester_number,calendar_confirmed)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,TRUE) ON CONFLICT (code) DO NOTHING RETURNING id::text`,
        [...dates, year + '-' + semester, name, year, Number(semester)]
      );
      id = result.rows[0]?.id ?? null;
      if (!id) return reply.code(409).send('Bu o‘quv yili va semestr allaqachon mavjud.');
    }
    await writeAuditLog({ actorUserId: user.id, action: termId ? 'ACADEMIC_PERIOD_UPDATE' : 'ACADEMIC_PERIOD_CREATE', entityType: 'academic_term', entityId: id ?? undefined });
    return reply.redirect(`${url}?term=${id}&ok=saved`);
  });

  app.post('/academic-periods/assign', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!academicScope(user)?.manage || !verifyCsrf(req, user)) return reply.code(403).send('Ruxsat yo‘q');
    const body = (req.body ?? {}) as Record<string, unknown>;
    const period = identifier(body.termId);
    const schedule = identifier(body.scheduleId);
    if (!period || !schedule) return reply.code(400).send('Davr va jadvalni tanlang.');
    const res = await query<{ id: string }>(
      `UPDATE schedules s SET term_id=t.id, updated_at=NOW() FROM academic_terms t
       WHERE t.id=$1 AND s.id=$2 AND s.term_id IS NULL
       AND (s.lesson_date IS NULL OR s.lesson_date BETWEEN t.start_date AND t.end_date)
       RETURNING s.id::text`, [period, schedule]
    );
    if (!res.rows.length) return reply.code(409).send('Jadval boshqa davrga biriktirilgan, mavjud emas yoki sanasi bu davrga mos kelmaydi.');
    await writeAuditLog({ actorUserId: user.id, action: 'ACADEMIC_PERIOD_ASSIGN_SCHEDULE', entityType: 'schedule', entityId: schedule, details: { termId: period } });
    return reply.redirect(`${url}?term=${period}&ok=saved`);
  });
}
