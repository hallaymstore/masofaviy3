import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { requireAuth, verifyCsrf, type AuthUser } from '../auth/session.js';
import { config } from '../config.js';
import { query } from '../db/pool.js';
import { saveUploadedStream } from '../storage/file-store.js';
import { sendPortalNotification } from './portal-extras.js';
import { esc, execStatusBadge, fmtDate, lessonTypeBadge, renderAppShell, WEEKDAYS } from './ui-renderer.js';

function todayTashkent(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Tashkent' });
}

function resolveDateStr(raw?: string): string {
  const s = String(raw || '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : todayTashkent();
}

function classroomRedirect(
  reply: FastifyReply,
  bp: string,
  scheduleId: number,
  dateStr: string,
  params: Record<string, string> = {}
) {
  const qs = new URLSearchParams({ date: dateStr, ...params });
  return reply.redirect(`${bp}/classroom/${scheduleId}?${qs.toString()}`);
}

async function isScheduleHost(user: AuthUser, scheduleId: number): Promise<boolean> {
  if (user.permissions.has('attendance.manage') || user.permissions.has('live.host')) return true;
  const res = await query<{ ok: number }>(
    `SELECT 1 AS ok FROM schedules sc JOIN teachers t ON t.id = sc.teacher_id
     WHERE sc.id = $1 AND t.user_id = $2 LIMIT 1`,
    [scheduleId, user.id]
  );
  return (res.rowCount || 0) > 0;
}

export async function registerClassroomRoutes(app: FastifyInstance): Promise<void> {
  const bp = config.basePath;

  app.get<{ Params: { scheduleId: string } }>('/classroom/:scheduleId', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const scheduleId = Number(req.params.scheduleId);
    const qObj = (req.query || {}) as { ok?: string; err?: string; qr?: string; date?: string; pick?: string };
    const todayStr = todayTashkent();
    const targetDate = resolveDateStr(qObj.date);
    const isToday = targetDate === todayStr;

    const schedRes = await query<{
      id: number; weekday: number; start_time: string; end_time: string; room: string;
      lesson_type: string; subject_id: number; subject_name: string; group_id: number; group_name: string;
      teacher_name: string; sub_teacher_name: string | null; teacher_user_id: number;
      lesson_id: number | null; live_room_id: string | null; exec_mode: string | null;
      notes_summary: string | null; teacher_active_seconds: number;
    }>(
      `SELECT sc.id, sc.weekday, to_char(sc.start_time,'HH24:MI') AS start_time, to_char(sc.end_time,'HH24:MI') AS end_time,
              sc.room, sc.lesson_type, sc.subject_id, sub.name AS subject_name, sc.group_id, g.name AS group_name,
              u.full_name AS teacher_name, usub.full_name AS sub_teacher_name, t.user_id AS teacher_user_id,
              l.id AS lesson_id, COALESCE(lr.id, l.live_room_id) AS live_room_id, l.execution_mode AS exec_mode,
              l.notes_summary, COALESCE(l.teacher_active_seconds, 0) AS teacher_active_seconds
       FROM schedules sc
       JOIN subjects sub ON sub.id = sc.subject_id
       JOIN groups g ON g.id = sc.group_id
       JOIN teachers t ON t.id = sc.teacher_id
       JOIN users u ON u.id = t.user_id
       LEFT JOIN schedule_substitutions ssub ON ssub.schedule_id = sc.id AND ssub.sub_date = $2::date
       LEFT JOIN teachers tsub ON tsub.id = ssub.substitute_teacher_id
       LEFT JOIN users usub ON usub.id = tsub.user_id
       LEFT JOIN lessons l ON l.schedule_id = sc.id AND l.lesson_date = $2::date
       LEFT JOIN live_rooms lr ON lr.schedule_id = sc.id AND lr.status = 'active'
       WHERE sc.id = $1 LIMIT 1`,
      [scheduleId, targetDate]
    );
    const sc = schedRes.rows[0];
    if (!sc) return reply.code(404).send('Auditoriya darsi topilmadi');

    const isHost = user.id === sc.teacher_user_id || user.permissions.has('attendance.manage') || user.permissions.has('live.host');

    const [polls, votes, myVotes, questions, fbStats, myFb, fbDetails, recentDates, activeQr, roster, presentations, subjectResources] = await Promise.all([
      query<{ id: number; question: string; options_json: string[]; is_open: boolean; created_at: Date }>(
        `SELECT id, question, options_json, is_open, created_at FROM classroom_polls
         WHERE schedule_id = $1 AND poll_date = $2::date ORDER BY id DESC LIMIT 10`,
        [scheduleId, targetDate]
      ),
      query<{ poll_id: number; option_index: number; cnt: string }>(
        `SELECT v.poll_id, v.option_index, COUNT(*)::text AS cnt
         FROM classroom_poll_votes v
         JOIN classroom_polls p ON p.id = v.poll_id
         WHERE p.schedule_id = $1 AND p.poll_date = $2::date
         GROUP BY v.poll_id, v.option_index`,
        [scheduleId, targetDate]
      ),
      query<{ poll_id: number; option_index: number }>(
        `SELECT v.poll_id, v.option_index
         FROM classroom_poll_votes v JOIN classroom_polls p ON p.id = v.poll_id
         WHERE p.schedule_id = $1 AND p.poll_date = $2::date AND v.user_id = $3`,
        [scheduleId, targetDate, user.id]
      ),
      query<{ id: number; question_text: string; is_anonymous: boolean; is_answered: boolean; author_name: string | null; created_at: Date }>(
        `SELECT q.id, q.question_text, q.is_anonymous, q.is_answered, u.full_name AS author_name, q.created_at
         FROM classroom_questions q LEFT JOIN users u ON u.id = q.author_user_id
         WHERE q.schedule_id = $1 AND q.lesson_date = $2::date
         ORDER BY q.is_answered ASC, q.id DESC LIMIT 40`,
        [scheduleId, targetDate]
      ),
      query<{ cnt: string; avg_rating: string }>(
        `SELECT COUNT(*)::text AS cnt, COALESCE(ROUND(AVG(rating), 1), 0)::text AS avg_rating
         FROM classroom_feedback WHERE schedule_id = $1 AND lesson_date = $2::date`,
        [scheduleId, targetDate]
      ),
      query<{ rating: number; comment: string; exit_learned: string; exit_unclear: string }>(
        `SELECT rating, comment, COALESCE(exit_learned, '') AS exit_learned, COALESCE(exit_unclear, '') AS exit_unclear
         FROM classroom_feedback WHERE schedule_id = $1 AND lesson_date = $2::date AND user_id = $3 LIMIT 1`,
        [scheduleId, targetDate, user.id]
      ),
      isHost
        ? query<{ rating: number; comment: string; exit_learned: string; exit_unclear: string; full_name: string }>(
            `SELECT f.rating, f.comment, COALESCE(f.exit_learned, '') AS exit_learned,
                    COALESCE(f.exit_unclear, '') AS exit_unclear, u.full_name
             FROM classroom_feedback f JOIN users u ON u.id = f.user_id
             WHERE f.schedule_id = $1 AND f.lesson_date = $2::date
             ORDER BY f.id DESC LIMIT 25`,
            [scheduleId, targetDate]
          )
        : Promise.resolve({ rows: [] }),
      query<{ d: string; execution_mode: string | null }>(
        `SELECT to_char(lesson_date, 'YYYY-MM-DD') AS d, execution_mode
         FROM lessons WHERE schedule_id = $1 ORDER BY lesson_date DESC LIMIT 24`,
        [scheduleId]
      ),
      isHost && isToday
        ? query<{ token: string; expires_at: Date }>(
            `SELECT token, expires_at FROM qr_attendance_tokens WHERE schedule_id = $1 AND expires_at > NOW() ORDER BY id DESC LIMIT 1`,
            [scheduleId]
          )
        : Promise.resolve({ rows: [] }),
      isHost
        ? query<{
            student_id: number; user_id: number; full_name: string; student_id_number: string;
            att_status: string | null; grade_score: string | null;
          }>(
            `SELECT s.id AS student_id, u.id AS user_id, u.full_name, s.student_id_number,
                    att.status AS att_status, gr.score::text AS grade_score
             FROM students s
             JOIN users u ON u.id = s.user_id
             LEFT JOIN LATERAL (
               SELECT a.status FROM attendance a
               WHERE a.student_id = s.id AND a.attendance_date = $2::date
                 AND (a.schedule_id = $1 OR a.subject_id = $3)
               ORDER BY (a.schedule_id = $1) DESC, a.id DESC LIMIT 1
             ) att ON TRUE
             LEFT JOIN LATERAL (
               SELECT g.score FROM grades g
               WHERE g.student_id = s.id AND g.subject_id = $3
                 AND g.control_type = 'current' AND g.max_score = 5
                 AND COALESCE(g.graded_at, g.created_at)::date = $2::date
               ORDER BY g.id DESC LIMIT 1
             ) gr ON TRUE
             WHERE s.group_id = $4 AND u.is_active = TRUE
             ORDER BY u.full_name ASC`,
            [scheduleId, targetDate, sc.subject_id, sc.group_id]
          )
        : Promise.resolve({ rows: [] }),
      query<{
        id: number; title: string; file_id: string; original_name: string; size_bytes: string;
        status: string; author_name: string; student_id: number | null; created_at: Date;
      }>(
        `SELECT p.id, p.title, p.file_id, f.original_name, f.size_bytes::text, p.status,
                u.full_name AS author_name, st.id AS student_id, p.created_at
         FROM classroom_presentations p
         JOIN files f ON f.id = p.file_id
         JOIN users u ON u.id = p.uploader_user_id
         LEFT JOIN students st ON st.user_id = u.id
         WHERE p.schedule_id = $1 AND p.lesson_date = $2::date
         ORDER BY p.id DESC LIMIT 50`,
        [scheduleId, targetDate]
      ),
      query<{ id: number; title: string; author: string; resource_type: string; file_id: string | null; external_url: string; created_at: Date }>(
        `SELECT id, title, author, resource_type, file_id, external_url, created_at
         FROM library_resources
         WHERE subject_id = $1 OR (subject_id IS NULL AND uploaded_by = $2)
         ORDER BY (subject_id = $1) DESC, id DESC LIMIT 30`,
        [sc.subject_id, sc.teacher_user_id]
      )
    ]);

    const voteCounts = new Map<string, number>();
    const pollTotals = new Map<number, number>();
    for (const v of votes.rows) {
      const n = Number(v.cnt);
      voteCounts.set(`${v.poll_id}:${v.option_index}`, n);
      pollTotals.set(v.poll_id, (pollTotals.get(v.poll_id) || 0) + n);
    }
    const myVoteMap = new Map(myVotes.rows.map((mv) => [mv.poll_id, mv.option_index]));
    const pinCode = qObj.qr || activeQr.rows[0]?.token || '';
    const fb = fbStats.rows[0];

    let pickedStudent: (typeof roster.rows)[number] | null = null;
    if (isHost && roster.rows.length > 0 && qObj.pick) {
      if (qObj.pick === 'random') {
        const activePool = roster.rows.filter((r) => r.att_status !== 'absent');
        const pool = activePool.length > 0 ? activePool : roster.rows;
        pickedStudent = pool[crypto.randomInt(pool.length)] || null;
      } else {
        pickedStudent = roster.rows.find((r) => String(r.student_id) === qObj.pick) || null;
      }
    }

    const attBadge = (st: string | null) => {
      if (st === 'present') return '<span class="badge badge-ok">Qatnashdi</span>';
      if (st === 'late') return '<span class="badge badge-warn">Kechikdi</span>';
      if (st === 'absent') return '<span class="badge badge-danger">Qatnashmadi (NB)</span>';
      if (st === 'excused') return '<span class="badge badge-blue">Sababli</span>';
      return '<span class="badge">Belgilanmagan</span>';
    };

    const dateOptions = new Set<string>([todayStr, targetDate]);
    for (const rd of recentDates.rows) dateOptions.add(rd.d);
    const sortedDates = Array.from(dateOptions).sort((a, b) => (a < b ? 1 : -1));

    const bodyHtml = `
      <div class="hero-banner">
        <div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:5px">
            <span class="badge badge-blue">${esc(WEEKDAYS[sc.weekday])} · ${esc(sc.start_time)}–${esc(sc.end_time)}</span>
            <span class="badge ${isToday ? 'badge-ok' : 'badge-warn'}">${esc(targetDate)}${isToday ? ' (Bugun)' : ' (Tarix)'}</span>
            ${lessonTypeBadge(sc.lesson_type)}
            <span class="badge badge-teal">${esc(sc.group_name)}</span>
            ${sc.room ? `<span class="badge">Xona: ${esc(sc.room)}</span>` : ''}
            ${execStatusBadge(sc.exec_mode, sc.teacher_active_seconds)}
          </div>
          <h2 style="margin:0;font-size:18px">🏫 ${esc(sc.subject_name)} — Auditoriya Interaktiv Xabari</h2>
          <p class="section-sub">O‘qituvchi: <b>${esc(sc.sub_teacher_name || sc.teacher_name)}</b>${sc.sub_teacher_name ? ' <span class="badge badge-warn">Almashtirilgan</span>' : ''} · Offlayn va gibrid mashg‘ulotlar uchun tezkor jurnal, savol devori va chiqish chiptasi</p>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
          <form method="get" action="${bp}/classroom/${scheduleId}" style="display:flex;gap:6px;align-items:center;margin:0">
            <select name="date" style="min-width:132px">
              ${sortedDates.map((d) => `<option value="${esc(d)}" ${d === targetDate ? 'selected' : ''}>${esc(d)}${d === todayStr ? ' · Bugun' : ''}</option>`).join('')}
            </select>
            <button type="submit" class="btn btn-sm">Sanani ochish</button>
          </form>
          <a class="btn btn-sm" href="${bp}/subjects/${sc.subject_id}">▤ Fan xabi</a>
          ${sc.live_room_id ? `<a class="btn btn-sm btn-teal" href="${bp}/room/${esc(sc.live_room_id)}">◉ Jonli video xona →</a>` : ''}
        </div>
      </div>

      <div class="grid grid-2" style="margin-bottom:14px">
        <div class="item-card accent-teal">
          <div class="section-head"><h3>📱 Auditoriya PIN Davomati</h3><span class="badge badge-teal">2 daqiqalik kod</span></div>
          ${isHost ? `
            ${pinCode ? `<div class="alert alert-ok">Talabalarga ayting / doskaga chiqaring: <b style="font-size:22px;letter-spacing:3px">${esc(pinCode)}</b><br><small>Havola: <code>${esc(config.publicBaseUrl)}/attendance/qr/${esc(pinCode)}</code></small></div>` : '<p style="margin:0 0 8px;color:var(--muted);font-size:13px">Auditoriyadagi talabalarni 10 soniyada davomatdan o‘tkazish uchun kod yarating.</p>'}
            <form method="post" action="${bp}/classroom/${scheduleId}/pin-form" style="margin:0">
              <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
              <input type="hidden" name="date" value="${esc(targetDate)}">
              <button type="submit" class="btn btn-teal">${pinCode ? 'Yangi PIN kod chiqarish ↻' : 'PIN kod yaratish'}</button>
            </form>
          ` : `
            <p style="margin:0 0 8px;color:var(--muted);font-size:13px">O‘qituvchi auditoriyada bergan 6 belgili kodni kiriting:</p>
            <form method="post" action="${bp}/attendance/qr-checkin-form" style="display:flex;gap:8px;align-items:center">
              <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
              <input type="text" name="token" required maxlength="12" placeholder="KOD (masalan: A4K91B)" style="text-transform:uppercase;letter-spacing:2px;font-weight:700">
              <button type="submit" class="btn btn-primary">Tasdiqlash ✓</button>
            </form>
          `}
        </div>

        <div class="item-card accent-blue">
          <div class="section-head"><h3>📝 Dars konspekti va uyga vazifa (${esc(targetDate)})</h3><span class="badge badge-blue">Dars pasporti</span></div>
          ${sc.notes_summary ? `<p style="margin:0 0 8px;white-space:pre-line">${esc(sc.notes_summary)}</p>` : '<p style="margin:0 0 8px;color:var(--muted);font-size:13px">O‘qituvchi bu mashg‘ulot konspekti yoki mustaqil ish izohini shu yerga qo‘shishi mumkin.</p>'}
          ${isHost ? `<form method="post" action="${bp}/classroom/${scheduleId}/notes-form" style="display:grid;gap:6px">
            <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
            <input type="hidden" name="date" value="${esc(targetDate)}">
            <textarea name="notesSummary" rows="2" placeholder="Mavzu, asosiy formulalar va uyga vazifa...">${esc(sc.notes_summary || '')}</textarea>
            <div><button type="submit" class="btn btn-sm btn-primary">Konspektni saqlash</button></div>
          </form>` : ''}
        </div>
      </div>

      <div class="card" style="margin-bottom:14px">
        <div class="section-head">
          <div>
            <h3>📚 Oldin yuklangan fan resurslari & Elektron Doska taqdimoti (${subjectResources.rows.length})</h3>
            <p class="section-sub">O‘qituvchi oldin yuklagan slaydlar, ma’ruza matnlari va qo‘llanmalarni qayta yuklamasdan 1 bosishda Elektron Doskada Full Screen ochib tushuntiring</p>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            ${isHost ? `<a class="btn btn-sm" href="${bp}/attendance?groupId=${sc.group_id}&scheduleId=${scheduleId}&date=${esc(targetDate)}">✓ Guruh davomat jadvali</a>` : ''}
            ${isHost ? `<a class="btn btn-sm" href="${bp}/grades?groupId=${sc.group_id}&subjectId=${sc.subject_id}">★ Guruhni baholash</a>` : ''}
          </div>
        </div>
        ${subjectResources.rows.length ? `
          <div class="item-grid" style="margin-bottom:12px">
            ${subjectResources.rows.map((r) => `<div class="item-card accent-violet">
              <div class="item-top"><span class="badge badge-blue">${esc(r.resource_type)}</span><small style="color:var(--muted)">${esc(fmtDate(r.created_at))}</small></div>
              <div class="item-title">${esc(r.title)}</div>
              <div class="item-meta">${esc(r.author || sc.teacher_name)}</div>
              <div class="item-foot" style="gap:6px;flex-wrap:wrap">
                ${r.file_id ? `<a class="btn btn-sm btn-teal" href="${bp}/files/${esc(r.file_id)}/view?board=1&scheduleId=${scheduleId}&date=${esc(targetDate)}">🖥️ Elektron doskada taqdimot</a><a class="btn btn-sm" href="${bp}/api/files/${esc(r.file_id)}?download=1">⬇</a>` : r.external_url ? `<a class="btn btn-sm btn-primary" href="${esc(r.external_url)}" target="_blank" rel="noopener">Ochish →</a>` : '—'}
              </div>
            </div>`).join('')}
          </div>
        ` : '<p class="muted" style="margin:0 0 10px">Bu fan uchun hali umumiy kutubxona/fan resursi yuklanmagan.</p>'}
        ${isHost ? `
          <form method="post" action="${bp}/library/create-form" enctype="multipart/form-data" class="item-card accent-blue">
            <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
            <input type="hidden" name="subjectId" value="${sc.subject_id}">
            <input type="hidden" name="author" value="${esc(user.fullName)}">
            <input type="hidden" name="redirectTo" value="${bp}/classroom/${scheduleId}?date=${esc(targetDate)}">
            <div class="grid grid-4" style="align-items:end">
              <div class="field" style="margin:0"><label>Yangi fan resursi nomi (barcha darslar uchun saqlanadi)</label><input type="text" name="title" required placeholder="Masalan: 1-mavzu — Asosiy tushunchalar"></div>
              <div class="field" style="margin:0"><label>Turi</label><select name="resourceType"><option value="slides">Slayd</option><option value="lecture_notes">Ma’ruza matni</option><option value="manual">Qo‘llanma</option><option value="book">Kitob</option></select></div>
              <div class="field" style="margin:0"><label>Fayl (PPTX/PDF/DOCX/XLSX)</label><input type="file" name="file" required></div>
              <div><button type="submit" class="btn btn-primary btn-block">📚 Resursni saqlash</button></div>
            </div>
          </form>
        ` : ''}
      </div>

      <div class="card" style="margin-bottom:14px">
        <div class="section-head">
          <div>
            <h3>🖥️ Amaliy dars taqdimotlari & Elektron Doska (${presentations.rows.length})</h3>
            <p class="section-sub">Talabalar tayyorlagan PPT/PPTX, PDF, Word, Excel yoki rasmlarni yuklab, auditoriya elektron doskasida Full Screen ochib tushuntirishlari mumkin</p>
          </div>
          <span class="badge badge-teal">PPT · PDF · DOCX · XLSX</span>
        </div>
        <form method="post" action="${bp}/classroom/${scheduleId}/presentations-form" enctype="multipart/form-data" class="item-card accent-teal" style="margin-bottom:12px">
          <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
          <input type="hidden" name="date" value="${esc(targetDate)}">
          <div class="grid grid-3" style="align-items:end">
            <div class="field" style="margin:0">
              <label>Taqdimot / Mavzu nomi</label>
              <input type="text" name="title" required placeholder="Masalan: 3-amaliy ish — Moliyaviy tahlil">
            </div>
            <div class="field" style="margin:0">
              <label>Fayl (PPTX, PDF, DOCX, XLSX, Rasm, Video)</label>
              <input type="file" name="file" required accept=".ppt,.pptx,.odp,.pdf,.doc,.docx,.odt,.xls,.xlsx,.xlsm,.ods,.csv,.txt,.png,.jpg,.jpeg,.webp,.mp4">
            </div>
            <div>
              <button type="submit" class="btn btn-teal btn-block">📤 Taqdimotni joylash</button>
            </div>
          </div>
        </form>
        ${presentations.rows.length ? `
          <div class="item-grid">
            ${presentations.rows.map((p) => {
              const extLabel = (p.original_name.split('.').pop() || 'FAYL').toUpperCase();
              const kb = Math.max(1, Math.round(Number(p.size_bytes || 0) / 1024));
              const statusBadge = p.status === 'presented'
                ? '<span class="badge badge-ok">Himoya qilindi ✓</span>'
                : '<span class="badge badge-blue">Doskaga tayyor</span>';
              return `<div class="item-card ${p.status === 'presented' ? 'accent-ok' : 'accent-blue'}">
                <div class="item-top">
                  <span class="badge badge-blue">${esc(extLabel)} · ${kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${kb} KB`}</span>
                  ${statusBadge}
                </div>
                <div class="item-title">${esc(p.title)}</div>
                <div class="item-meta">Tayyorladi: <b>${esc(p.author_name)}</b> · ${esc(fmtDate(p.created_at, true))}</div>
                <div style="font-size:12px;color:var(--muted);margin-bottom:8px">${esc(p.original_name)}</div>
                <div class="item-foot" style="gap:6px;flex-wrap:wrap">
                  <a class="btn btn-sm btn-teal" href="${bp}/files/${esc(p.file_id)}/view?board=1&presId=${p.id}&scheduleId=${scheduleId}&date=${esc(targetDate)}">🖥️ Elektron doskada ochish (Full Screen)</a>
                  <a class="btn btn-sm" href="${bp}/api/files/${esc(p.file_id)}?download=1">⬇ Yuklab olish</a>
                </div>
                ${isHost && p.student_id ? `
                  <div style="display:flex;gap:5px;flex-wrap:wrap;margin-top:8px;padding-top:8px;border-top:1px solid var(--border);align-items:center">
                    <span style="font-size:12px;color:var(--muted)">Baholash:</span>
                    ${[5, 4, 3, 2].map((gVal) => `
                      <form method="post" action="${bp}/classroom/${scheduleId}/presentation-grade/${p.id}" style="margin:0">
                        <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
                        <input type="hidden" name="date" value="${esc(targetDate)}">
                        <input type="hidden" name="gradeScore" value="${gVal}">
                        <button type="submit" class="btn btn-sm ${gVal >= 4 ? 'btn-primary' : ''}">${gVal}</button>
                      </form>
                    `).join('')}
                  </div>
                ` : ''}
              </div>`;
            }).join('')}
          </div>
        ` : '<p class="muted" style="margin:0">Ushbu dars sanasi uchun hali talabalar taqdimoti yuklanmagan.</p>'}
      </div>

      ${isHost ? `
        <div class="card" style="margin-bottom:14px">
          <div class="section-head">
            <div>
              <h3>🎲 Tasodifiy talaba & ⚡ Tezkor auditoriya jurnali (${esc(sc.group_name)} · ${esc(targetDate)})</h3>
              <p class="section-sub">Doskaga talabani tasodifiy chaqiring hamda 1 bosishda davomat va seminar bahosini (2–5 ball) qo‘ying</p>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <a class="btn btn-sm btn-teal" href="${bp}/classroom/${scheduleId}?date=${esc(targetDate)}&pick=random">🎲 Tasodifiy chaqirish</a>
            </div>
          </div>

          ${pickedStudent ? `
            <div class="item-card accent-violet" style="margin-bottom:12px">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
                <div>
                  <span class="badge badge-blue">🎲 Tanlangan talaba</span>
                  <div style="font-size:18px;font-weight:700;margin-top:4px">${esc(pickedStudent.full_name)} <small style="color:var(--muted)">(${esc(pickedStudent.student_id_number || '')})</small></div>
                  <div class="item-meta">Joriy holat: ${attBadge(pickedStudent.att_status)} ${pickedStudent.grade_score ? `· Bugungi baho: <b>${esc(pickedStudent.grade_score)} / 5</b>` : ''}</div>
                </div>
                <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
                  ${[5, 4, 3, 2].map((scVal) => `
                    <form method="post" action="${bp}/classroom/${scheduleId}/quick-mark-form" style="margin:0">
                      <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
                      <input type="hidden" name="date" value="${esc(targetDate)}">
                      <input type="hidden" name="studentId" value="${pickedStudent!.student_id}">
                      <input type="hidden" name="attStatus" value="present">
                      <input type="hidden" name="gradeScore" value="${scVal}">
                      <button type="submit" class="btn btn-sm ${scVal >= 4 ? 'btn-teal' : scVal === 3 ? 'btn-primary' : ''}">Qatnashdi + ${scVal} ball</button>
                    </form>
                  `).join('')}
                  <form method="post" action="${bp}/classroom/${scheduleId}/quick-mark-form" style="margin:0">
                    <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
                    <input type="hidden" name="date" value="${esc(targetDate)}">
                    <input type="hidden" name="studentId" value="${pickedStudent.student_id}">
                    <input type="hidden" name="attStatus" value="absent">
                    <button type="submit" class="btn btn-sm">NB (Yo‘q)</button>
                  </form>
                </div>
              </div>
            </div>
          ` : ''}

          ${roster.rows.length ? `
            <div style="overflow:auto">
              <table>
                <thead><tr><th>Talaba</th><th>Davomat (${esc(targetDate)})</th><th>Seminar bahosi (5 ball)</th><th>Tezkor belgilash</th></tr></thead>
                <tbody>
                  ${roster.rows.map((st) => `
                    <tr>
                      <td><b>${esc(st.full_name)}</b><br><small style="color:var(--muted)">${esc(st.student_id_number || '')}</small></td>
                      <td>${attBadge(st.att_status)}</td>
                      <td>${st.grade_score ? `<span class="badge badge-ok">${esc(st.grade_score)} / 5</span>` : '<span class="muted">—</span>'}</td>
                      <td>
                        <form method="post" action="${bp}/classroom/${scheduleId}/quick-mark-form" style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin:0">
                          <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
                          <input type="hidden" name="date" value="${esc(targetDate)}">
                          <input type="hidden" name="studentId" value="${st.student_id}">
                          <select name="attStatus" style="min-width:118px">
                            <option value="present" ${st.att_status === 'present' ? 'selected' : ''}>Qatnashdi</option>
                            <option value="late" ${st.att_status === 'late' ? 'selected' : ''}>Kechikdi</option>
                            <option value="absent" ${st.att_status === 'absent' ? 'selected' : ''}>NB (Yo‘q)</option>
                          </select>
                          <select name="gradeScore" style="min-width:96px">
                            <option value="">Baho (—)</option>
                            ${[5, 4, 3, 2].map((gVal) => `<option value="${gVal}" ${st.grade_score && Number(st.grade_score) === gVal ? 'selected' : ''}>${gVal} ball</option>`).join('')}
                          </select>
                          <button type="submit" class="btn btn-sm btn-primary">Saqlash</button>
                        </form>
                      </td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          ` : '<p class="muted" style="margin:0">Bu guruhda faol talabalar ro‘yxati topilmadi.</p>'}
        </div>
      ` : ''}

      <div class="grid grid-2">
        <div class="card">
          <div class="section-head">
            <div><h3>⚡ Auditoriya So‘rovnomasi / Mini-Viktorina</h3><p class="section-sub">Telefonlardan 1 bosishda ovoz berish va natijani ko‘rish</p></div>
            <a class="btn btn-sm" href="${bp}/classroom/${scheduleId}?date=${esc(targetDate)}">↻ Yangilash</a>
          </div>
          ${isHost ? `<form method="post" action="${bp}/classroom/${scheduleId}/poll-form" class="item-card accent-violet" style="margin-bottom:12px">
            <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
            <input type="hidden" name="date" value="${esc(targetDate)}">
            <div class="field"><label>Savol matni</label><input type="text" name="question" required placeholder="Masalan: Mavzu tushunarli bo‘ldimi?"></div>
            <div class="grid grid-2">
              <div class="field"><label>A variant</label><input type="text" name="opt0" required value="Ha, to‘liq tushunarli"></div>
              <div class="field"><label>B variant</label><input type="text" name="opt1" required value="Qisman savollar bor"></div>
              <div class="field"><label>C variant (ixtiyoriy)</label><input type="text" name="opt2" placeholder="Yana misol kerak"></div>
              <div class="field"><label>D variant (ixtiyoriy)</label><input type="text" name="opt3" placeholder=""></div>
            </div>
            <button type="submit" class="btn btn-sm btn-primary">So‘rovnomani boshlash</button>
          </form>` : ''}
          ${polls.rows.length
            ? polls.rows.map((p) => {
                const tot = pollTotals.get(p.id) || 0;
                const myOpt = myVoteMap.get(p.id);
                return `<div class="item-card" style="margin-bottom:10px">
                  <div class="item-top"><b>${esc(p.question)}</b><span class="badge ${p.is_open ? 'badge-ok' : ''}">${tot} ovoz</span></div>
                  ${(p.options_json || []).map((opt, idx) => {
                    const cnt = voteCounts.get(`${p.id}:${idx}`) || 0;
                    const pct = tot > 0 ? Math.round((cnt / tot) * 100) : 0;
                    const picked = myOpt === idx;
                    return `<div style="margin:4px 0">
                      <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:3px">
                        <span style="font-size:13px">${picked ? '✓ ' : ''}<b>${esc(opt)}</b></span>
                        <span style="font-size:12px;color:var(--muted)">${cnt} (${pct}%)</span>
                      </div>
                      <div style="display:flex;gap:8px;align-items:center">
                        <div class="progress-track" style="flex:1"><div class="progress-fill" style="width:${pct}%"></div></div>
                        ${p.is_open ? `<form method="post" action="${bp}/classroom/${scheduleId}/vote-form" style="margin:0"><input type="hidden" name="_csrf" value="${esc(user.csrfToken)}"><input type="hidden" name="date" value="${esc(targetDate)}"><input type="hidden" name="pollId" value="${p.id}"><input type="hidden" name="optionIndex" value="${idx}"><button type="submit" class="btn btn-sm ${picked ? 'btn-teal' : ''}">${picked ? 'Tanlandi' : 'Tanlash'}</button></form>` : ''}
                      </div>
                    </div>`;
                  }).join('')}
                </div>`;
              }).join('')
            : '<p style="color:var(--muted);margin:0">Ushbu sana uchun so‘rovnoma ochilmagan.</p>'}
        </div>

        <div>
          <div class="card">
            <div class="section-head"><h3>💬 Auditoriya Savol Devori (${questions.rows.length})</h3></div>
            <form method="post" action="${bp}/classroom/${scheduleId}/question-form" style="margin-bottom:12px;display:grid;gap:6px">
              <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
              <input type="hidden" name="date" value="${esc(targetDate)}">
              <input type="text" name="questionText" required placeholder="O‘qituvchiga savolingizni yozing...">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
                <label style="display:flex;align-items:center;gap:6px;font-weight:400;margin:0;cursor:pointer"><input type="checkbox" name="isAnonymous" value="1" style="width:auto;margin:0"> Anonim yuborish</label>
                <button type="submit" class="btn btn-sm btn-primary">Savol yuborish</button>
              </div>
            </form>
            ${questions.rows.length
              ? questions.rows.map((qItem) => `<div class="lesson-slot" style="padding:8px 2px">
                  <div>
                    <div style="font-size:13.5px">${qItem.is_answered ? '✅ ' : '❓ '}<b>${esc(qItem.question_text)}</b></div>
                    <div class="item-meta">${qItem.is_anonymous ? 'Anonim talaba' : esc(qItem.author_name || 'Talaba')} · ${esc(fmtDate(qItem.created_at, true))}</div>
                  </div>
                  ${isHost && !qItem.is_answered ? `<form method="post" action="${bp}/classroom/${scheduleId}/answer-question/${qItem.id}" style="margin:0"><input type="hidden" name="_csrf" value="${esc(user.csrfToken)}"><input type="hidden" name="date" value="${esc(targetDate)}"><button type="submit" class="btn btn-sm btn-teal">Javob berildi ✓</button></form>` : ''}
                </div>`).join('')
              : '<p style="color:var(--muted);margin:0">Hali auditoriyadan savol kelib tushmagan.</p>'}
          </div>

          <div class="card">
            <div class="section-head">
              <h3>⭐ Dars sifati & 🎟 Chiqish chiptasi (Exit Ticket)</h3>
              <span class="badge badge-ok">★ ${esc(fb.avg_rating)} / 5.0 (${esc(fb.cnt)} ta fikr)</span>
            </div>
            <form method="post" action="${bp}/classroom/${scheduleId}/feedback-form" style="display:grid;gap:8px">
              <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
              <input type="hidden" name="date" value="${esc(targetDate)}">
              <div class="field" style="margin:0"><label>Mashg‘ulot bahosi (1–5)</label>
                <select name="rating">
                  ${[5, 4, 3, 2, 1].map((n) => `<option value="${n}" ${(myFb.rows[0]?.rating || 5) === n ? 'selected' : ''}>${'★'.repeat(n)} (${n} ball)</option>`).join('')}
                </select>
              </div>
              <div class="field" style="margin:0"><label>✅ Bugun nimani eng yaxshi tushundingiz?</label>
                <input type="text" name="exitLearned" value="${esc(myFb.rows[0]?.exit_learned || '')}" placeholder="Masalan: Balans tenglamasi va likvidlik koeffitsienti...">
              </div>
              <div class="field" style="margin:0"><label>❓ Qaysi qism hali savolli / tushunarsiz qoldi?</label>
                <input type="text" name="exitUnclear" value="${esc(myFb.rows[0]?.exit_unclear || '')}" placeholder="Masalan: Amaliy masalaning 3-bosqichi...">
              </div>
              <input type="text" name="comment" value="${esc(myFb.rows[0]?.comment || '')}" placeholder="Qo‘shimcha taklif yoki fikringiz (ixtiyoriy)...">
              <div><button type="submit" class="btn btn-sm btn-teal">Chiqish chiptasini yuborish</button></div>
            </form>
            ${isHost && fbDetails.rows.length ? `
              <div style="margin-top:12px;border-top:1px solid var(--border);padding-top:10px">
                <div style="font-weight:700;font-size:13px;margin-bottom:6px">📋 Talabalardan tushgan chiqish chiptalari:</div>
                ${fbDetails.rows.map((item) => `
                  <div class="item-card" style="margin-bottom:8px;padding:8px 10px">
                    <div class="item-top"><b>${esc(item.full_name)}</b><span class="badge badge-ok">★ ${item.rating}/5</span></div>
                    ${item.exit_learned ? `<div style="font-size:12.5px">✅ <b>Tushundi:</b> ${esc(item.exit_learned)}</div>` : ''}
                    ${item.exit_unclear ? `<div style="font-size:12.5px;color:var(--warn)">❓ <b>Savolli:</b> ${esc(item.exit_unclear)}</div>` : ''}
                    ${item.comment ? `<div class="item-meta">${esc(item.comment)}</div>` : ''}
                  </div>
                `).join('')}
              </div>
            ` : ''}
          </div>
        </div>
      </div>`;

    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'schedule', title: `${sc.subject_name} · Auditoriya`, bodyHtml, flash: { ok: qObj.ok, err: qObj.err } });
  });

  app.post<{ Params: { scheduleId: string } }>('/classroom/:scheduleId/pin-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    const scheduleId = Number(req.params.scheduleId);
    if (!(await isScheduleHost(user, scheduleId))) return reply.code(403).send('Ruxsat yo‘q');
    const b = (req.body || {}) as { date?: string };
    const dateStr = resolveDateStr(b.date);
    const token = crypto.randomBytes(3).toString('hex').toUpperCase();
    await query(
      `INSERT INTO qr_attendance_tokens (token, schedule_id, teacher_user_id, expires_at) VALUES ($1, $2, $3, NOW() + INTERVAL '2 minutes')`,
      [token, scheduleId, user.id]
    );
    return classroomRedirect(reply, bp, scheduleId, dateStr, { qr: token, ok: `Auditoriya PIN kodi yaratildi: ${token}` });
  });

  app.post<{ Params: { scheduleId: string } }>('/classroom/:scheduleId/notes-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    const scheduleId = Number(req.params.scheduleId);
    if (!(await isScheduleHost(user, scheduleId))) return reply.code(403).send('Ruxsat yo‘q');
    const b = (req.body || {}) as { notesSummary?: string; date?: string };
    const dateStr = resolveDateStr(b.date);
    const notes = String(b.notesSummary || '').slice(0, 3000);
    await query(
      `INSERT INTO lessons (schedule_id, subject_id, group_id, teacher_id, lesson_date, status, execution_mode, notes_summary)
       SELECT sc.id, sc.subject_id, sc.group_id, sc.teacher_id, $2::date,
              CASE WHEN $2::date < CURRENT_DATE THEN 'completed' ELSE 'planned' END,
              CASE WHEN $2::date < CURRENT_DATE THEN 'offline_held' ELSE 'planned' END,
              $3
       FROM schedules sc WHERE sc.id = $1
       ON CONFLICT (schedule_id, lesson_date) DO UPDATE SET notes_summary = EXCLUDED.notes_summary`,
      [scheduleId, dateStr, notes]
    );
    return classroomRedirect(reply, bp, scheduleId, dateStr, { ok: 'Dars konspekti saqlandi' });
  });

  app.post<{ Params: { scheduleId: string } }>('/classroom/:scheduleId/quick-mark-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    const scheduleId = Number(req.params.scheduleId);
    if (!(await isScheduleHost(user, scheduleId))) return reply.code(403).send('Ruxsat yo‘q');
    const b = (req.body || {}) as { date?: string; studentId?: string; attStatus?: string; gradeScore?: string };
    const dateStr = resolveDateStr(b.date);
    const studentId = Number(b.studentId);
    if (!Number.isFinite(studentId) || studentId <= 0) {
      return classroomRedirect(reply, bp, scheduleId, dateStr, { err: 'Talaba topilmadi' });
    }

    const scRes = await query<{ subject_id: number; subject_name: string; group_id: number; teacher_id: number }>(
      `SELECT sc.subject_id, sub.name AS subject_name, sc.group_id, sc.teacher_id
       FROM schedules sc JOIN subjects sub ON sub.id = sc.subject_id WHERE sc.id = $1 LIMIT 1`,
      [scheduleId]
    );
    const sc = scRes.rows[0];
    if (!sc) return reply.code(404).send('Dars topilmadi');

    const stuRes = await query<{ id: number; user_id: number; full_name: string }>(
      `SELECT s.id, u.id AS user_id, u.full_name FROM students s JOIN users u ON u.id = s.user_id
       WHERE s.id = $1 AND s.group_id = $2 LIMIT 1`,
      [studentId, sc.group_id]
    );
    const stu = stuRes.rows[0];
    if (!stu) return classroomRedirect(reply, bp, scheduleId, dateStr, { err: 'Talaba ushbu guruhda topilmadi' });

    const lessonRes = await query<{ id: number }>(
      `INSERT INTO lessons (schedule_id, subject_id, group_id, teacher_id, lesson_date, status, execution_mode)
       VALUES ($1, $2, $3, $4, $5::date,
               CASE WHEN $5::date < CURRENT_DATE THEN 'completed' ELSE 'planned' END,
               CASE WHEN $5::date < CURRENT_DATE THEN 'offline_held' ELSE 'planned' END)
       ON CONFLICT (schedule_id, lesson_date) DO UPDATE SET lesson_date = EXCLUDED.lesson_date
       RETURNING id`,
      [scheduleId, sc.subject_id, sc.group_id, sc.teacher_id, dateStr]
    );
    const lessonId = lessonRes.rows[0]?.id || null;

    const msgs: string[] = [];
    const attStatus = String(b.attStatus || '').trim();
    if (attStatus === 'present' || attStatus === 'late' || attStatus === 'absent') {
      const existingAtt = await query<{ id: number }>(
        `SELECT id FROM attendance WHERE student_id = $1 AND schedule_id = $2 AND attendance_date = $3::date LIMIT 1`,
        [studentId, scheduleId, dateStr]
      );
      const absentHours = attStatus === 'absent' ? 2 : 0;
      if (existingAtt.rows[0]) {
        await query(
          `UPDATE attendance SET status = $1, absent_hours = $2, subject_id = COALESCE(subject_id, $3),
                  lesson_id = COALESCE(lesson_id, $4), method = 'manual', updated_by = $5, updated_at = NOW()
           WHERE id = $6`,
          [attStatus, absentHours, sc.subject_id, lessonId, user.id, existingAtt.rows[0].id]
        );
      } else {
        await query(
          `INSERT INTO attendance (lesson_id, schedule_id, subject_id, student_id, attendance_date, status, absent_hours, method, note, updated_by)
           VALUES ($1, $2, $3, $4, $5::date, $6, $7, 'manual', 'Auditoriya jurnali', $8)
           ON CONFLICT (COALESCE(lesson_id, 0), COALESCE(schedule_id, 0), student_id, attendance_date)
           DO UPDATE SET status = EXCLUDED.status, absent_hours = EXCLUDED.absent_hours, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
          [lessonId, scheduleId, sc.subject_id, studentId, dateStr, attStatus, absentHours, user.id]
        );
      }
      msgs.push(`davomat: ${attStatus === 'present' ? 'Qatnashdi' : attStatus === 'late' ? 'Kechikdi' : 'NB'}`);
    }

    const gradeNum = Number(b.gradeScore || '');
    if (Number.isInteger(gradeNum) && gradeNum >= 2 && gradeNum <= 5) {
      const existingGrade = await query<{ id: number }>(
        `SELECT id FROM grades
         WHERE student_id = $1 AND subject_id = $2 AND control_type = 'current'
           AND source_type = 'manual' AND max_score = 5
           AND COALESCE(graded_at, created_at)::date = $3::date
         ORDER BY id DESC LIMIT 1`,
        [studentId, sc.subject_id, dateStr]
      );
      if (existingGrade.rows[0]) {
        await query(
          `UPDATE grades SET score = $1, comment = $2, graded_by = $3, updated_at = NOW() WHERE id = $4`,
          [gradeNum, `Auditoriya seminar bahosi (${dateStr})`, user.id, existingGrade.rows[0].id]
        );
      } else {
        await query(
          `INSERT INTO grades (subject_id, student_id, control_type, source_type, score, max_score, comment, graded_by, graded_at)
           VALUES ($1, $2, 'current', 'manual', $3, 5, $4, $5, ($6::date + TIME '12:00')::timestamptz)`,
          [sc.subject_id, studentId, gradeNum, `Auditoriya seminar bahosi (${dateStr})`, user.id, dateStr]
        );
      }
      await sendPortalNotification({
        userId: stu.user_id,
        kind: 'grade',
        title: `Seminar bahosi: ${sc.subject_name}`,
        body: `${dateStr} kungi mashg‘ulotdan ${gradeNum}/5 ball qo‘yildi.`,
        linkUrl: `${bp}/grades`
      });
      msgs.push(`baho: ${gradeNum}/5`);
    }

    return classroomRedirect(reply, bp, scheduleId, dateStr, {
      ok: `${stu.full_name} — ${msgs.join(', ') || 'yangilandi'}`
    });
  });

  app.post<{ Params: { scheduleId: string } }>('/classroom/:scheduleId/presentations-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const scheduleId = Number(req.params.scheduleId);
    let dateStr = todayTashkent();
    let title = '';
    let csrfVal = '';
    let savedFileId: string | null = null;
    let savedName = '';

    if (req.isMultipart()) {
      for await (const part of req.parts()) {
        if (part.type === 'file' && part.filename) {
          const saved = await saveUploadedStream({
            stream: part.file,
            originalName: part.filename,
            mimeType: part.mimetype,
            category: 'presentation',
            uploaderUserId: user.id
          });
          savedFileId = saved.fileId;
          savedName = part.filename;
        } else if (part.type === 'file') {
          await part.toBuffer();
        } else if (part.fieldname === '_csrf') {
          csrfVal = String(part.value || '');
        } else if (part.fieldname === 'date') {
          dateStr = resolveDateStr(String(part.value || ''));
        } else if (part.fieldname === 'title') {
          title = String(part.value || '').trim();
        }
      }
      if (csrfVal !== user.csrfToken) return reply.code(403).send('CSRF xato');
    } else {
      return reply.code(400).send('Multipart shakl talab etiladi');
    }

    if (!savedFileId) {
      return classroomRedirect(reply, bp, scheduleId, dateStr, { err: 'Iltimos, taqdimot faylini tanlang' });
    }
    const cleanTitle = (title || savedName || 'Talaba taqdimoti').slice(0, 200);
    await query(
      `INSERT INTO classroom_presentations (schedule_id, lesson_date, uploader_user_id, title, file_id)
       VALUES ($1, $2::date, $3, $4, $5)`,
      [scheduleId, dateStr, user.id, cleanTitle, savedFileId]
    );
    return classroomRedirect(reply, bp, scheduleId, dateStr, { ok: `Taqdimot joylandi: ${cleanTitle}` });
  });

  app.post<{ Params: { scheduleId: string; presId: string } }>('/classroom/:scheduleId/presentation-grade/:presId', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    const scheduleId = Number(req.params.scheduleId);
    const presId = Number(req.params.presId);
    if (!(await isScheduleHost(user, scheduleId))) return reply.code(403).send('Ruxsat yo‘q');

    const b = (req.body || {}) as { date?: string; gradeScore?: string; returnView?: string };
    const dateStr = resolveDateStr(b.date);
    const score = Math.max(2, Math.min(5, Math.round(Number(b.gradeScore || 5))));

    const pRes = await query<{
      id: number; title: string; file_id: string; uploader_user_id: number;
      student_id: number | null; full_name: string; subject_id: number; subject_name: string;
    }>(
      `SELECT p.id, p.title, p.file_id, p.uploader_user_id, st.id AS student_id, u.full_name,
              sc.subject_id, sub.name AS subject_name
       FROM classroom_presentations p
       JOIN users u ON u.id = p.uploader_user_id
       LEFT JOIN students st ON st.user_id = u.id
       JOIN schedules sc ON sc.id = p.schedule_id
       JOIN subjects sub ON sub.id = sc.subject_id
       WHERE p.id = $1 AND p.schedule_id = $2 LIMIT 1`,
      [presId, scheduleId]
    );
    const pres = pRes.rows[0];
    if (!pres) return classroomRedirect(reply, bp, scheduleId, dateStr, { err: 'Taqdimot topilmadi' });

    await query(`UPDATE classroom_presentations SET status = 'presented' WHERE id = $1`, [presId]);
    if (pres.student_id) {
      await query(
        `INSERT INTO grades (subject_id, student_id, control_type, source_type, score, max_score, comment, graded_by, graded_at)
         VALUES ($1, $2, 'current', 'manual', $3, 5, $4, $5, ($6::date + TIME '12:00')::timestamptz)`,
        [pres.subject_id, pres.student_id, score, `Taqdimot himoyasi: ${pres.title}`, user.id, dateStr]
      );
      await sendPortalNotification({
        userId: pres.uploader_user_id,
        kind: 'grade',
        title: `Taqdimot baholandi: ${pres.subject_name}`,
        body: `"${pres.title}" taqdimotingiz uchun ${score}/5 ball qo‘yildi.`,
        linkUrl: `${bp}/grades`
      });
    }

    const okMsg = `${pres.full_name} taqdimoti ${score}/5 bilan baholandi ✓`;
    if (b.returnView === '1') {
      return reply.redirect(`${bp}/files/${encodeURIComponent(pres.file_id)}/view?board=1&presId=${presId}&scheduleId=${scheduleId}&date=${encodeURIComponent(dateStr)}&ok=${encodeURIComponent(okMsg)}`);
    }
    return classroomRedirect(reply, bp, scheduleId, dateStr, { ok: okMsg });
  });

  app.post<{ Params: { scheduleId: string } }>('/classroom/:scheduleId/poll-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    const scheduleId = Number(req.params.scheduleId);
    if (!(await isScheduleHost(user, scheduleId))) return reply.code(403).send('Ruxsat yo‘q');
    const b = (req.body || {}) as Record<string, string>;
    const dateStr = resolveDateStr(b.date);
    const opts = [b.opt0, b.opt1, b.opt2, b.opt3].map((x) => String(x || '').trim()).filter(Boolean);
    if (b.question && opts.length >= 2) {
      await query(
        `INSERT INTO classroom_polls (schedule_id, poll_date, created_by, question, options_json) VALUES ($1, $2::date, $3, $4, $5::jsonb)`,
        [scheduleId, dateStr, user.id, String(b.question).trim().slice(0, 300), JSON.stringify(opts)]
      );
    }
    return classroomRedirect(reply, bp, scheduleId, dateStr, { ok: 'So‘rovnoma e’lon qilindi' });
  });

  app.post<{ Params: { scheduleId: string } }>('/classroom/:scheduleId/vote-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    const b = (req.body || {}) as { pollId?: string; optionIndex?: string; date?: string };
    const dateStr = resolveDateStr(b.date);
    await query(
      `INSERT INTO classroom_poll_votes (poll_id, user_id, option_index) VALUES ($1, $2, $3)
       ON CONFLICT (poll_id, user_id) DO UPDATE SET option_index = EXCLUDED.option_index`,
      [Number(b.pollId), user.id, Number(b.optionIndex || 0)]
    );
    return classroomRedirect(reply, bp, Number(req.params.scheduleId), dateStr, { ok: 'Ovozingiz qabul qilindi' });
  });

  app.post<{ Params: { scheduleId: string } }>('/classroom/:scheduleId/question-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    const b = (req.body || {}) as { questionText?: string; isAnonymous?: string; date?: string };
    const dateStr = resolveDateStr(b.date);
    const txt = String(b.questionText || '').trim().slice(0, 600);
    if (txt) {
      await query(
        `INSERT INTO classroom_questions (schedule_id, lesson_date, author_user_id, is_anonymous, question_text) VALUES ($1, $2::date, $3, $4, $5)`,
        [Number(req.params.scheduleId), dateStr, user.id, b.isAnonymous === '1', txt]
      );
    }
    return classroomRedirect(reply, bp, Number(req.params.scheduleId), dateStr, { ok: 'Savol auditoriya devoriga yuborildi' });
  });

  app.post<{ Params: { scheduleId: string; qid: string } }>('/classroom/:scheduleId/answer-question/:qid', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    const scheduleId = Number(req.params.scheduleId);
    if (!(await isScheduleHost(user, scheduleId))) return reply.code(403).send('Ruxsat yo‘q');
    const b = (req.body || {}) as { date?: string };
    const dateStr = resolveDateStr(b.date);
    await query('UPDATE classroom_questions SET is_answered = TRUE WHERE id = $1', [Number(req.params.qid)]);
    return classroomRedirect(reply, bp, scheduleId, dateStr);
  });

  app.post<{ Params: { scheduleId: string } }>('/classroom/:scheduleId/feedback-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    const b = (req.body || {}) as { rating?: string; comment?: string; exitLearned?: string; exitUnclear?: string; date?: string };
    const dateStr = resolveDateStr(b.date);
    const rating = Math.max(1, Math.min(5, Number(b.rating || 5)));
    await query(
      `INSERT INTO classroom_feedback (schedule_id, lesson_date, user_id, rating, comment, exit_learned, exit_unclear)
       VALUES ($1, $2::date, $3, $4, $5, $6, $7)
       ON CONFLICT (schedule_id, lesson_date, user_id) DO UPDATE
       SET rating = EXCLUDED.rating, comment = EXCLUDED.comment,
           exit_learned = EXCLUDED.exit_learned, exit_unclear = EXCLUDED.exit_unclear`,
      [
        Number(req.params.scheduleId),
        dateStr,
        user.id,
        rating,
        String(b.comment || '').slice(0, 500),
        String(b.exitLearned || '').slice(0, 500),
        String(b.exitUnclear || '').slice(0, 500)
      ]
    );
    return classroomRedirect(reply, bp, Number(req.params.scheduleId), dateStr, { ok: 'Dars haqidagi chiqish chiptangiz qabul qilindi!' });
  });
}
