import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { requireAuth, verifyCsrf } from '../auth/session.js';
import { config } from '../config.js';
import { query } from '../db/pool.js';
import { esc, execStatusBadge, fmtDate, lessonTypeBadge, renderAppShell, WEEKDAYS } from './ui-renderer.js';

export async function registerClassroomRoutes(app: FastifyInstance): Promise<void> {
  const bp = config.basePath;

  app.get<{ Params: { scheduleId: string } }>('/classroom/:scheduleId', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const scheduleId = Number(req.params.scheduleId);
    const qObj = (req.query || {}) as { ok?: string; err?: string; qr?: string };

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
       LEFT JOIN schedule_substitutions ssub ON ssub.schedule_id = sc.id AND ssub.sub_date = CURRENT_DATE
       LEFT JOIN teachers tsub ON tsub.id = ssub.substitute_teacher_id
       LEFT JOIN users usub ON usub.id = tsub.user_id
       LEFT JOIN lessons l ON l.schedule_id = sc.id AND l.lesson_date = CURRENT_DATE
       LEFT JOIN live_rooms lr ON lr.schedule_id = sc.id AND lr.status = 'active'
       WHERE sc.id = $1 LIMIT 1`,
      [scheduleId]
    );
    const sc = schedRes.rows[0];
    if (!sc) return reply.code(404).send('Auditoriya darsi topilmadi');

    const isHost = user.id === sc.teacher_user_id || user.permissions.has('attendance.manage') || user.permissions.has('live.host');

    const [polls, votes, myVotes, questions, fbStats, myFb, activeQr] = await Promise.all([
      query<{ id: number; question: string; options_json: string[]; is_open: boolean; created_at: Date }>(
        `SELECT id, question, options_json, is_open, created_at FROM classroom_polls
         WHERE schedule_id = $1 AND poll_date = CURRENT_DATE ORDER BY id DESC LIMIT 10`,
        [scheduleId]
      ),
      query<{ poll_id: number; option_index: number; cnt: string }>(
        `SELECT v.poll_id, v.option_index, COUNT(*)::text AS cnt
         FROM classroom_poll_votes v
         JOIN classroom_polls p ON p.id = v.poll_id
         WHERE p.schedule_id = $1 AND p.poll_date = CURRENT_DATE
         GROUP BY v.poll_id, v.option_index`,
        [scheduleId]
      ),
      query<{ poll_id: number; option_index: number }>(
        `SELECT v.poll_id, v.option_index
         FROM classroom_poll_votes v JOIN classroom_polls p ON p.id = v.poll_id
         WHERE p.schedule_id = $1 AND p.poll_date = CURRENT_DATE AND v.user_id = $2`,
        [scheduleId, user.id]
      ),
      query<{ id: number; question_text: string; is_anonymous: boolean; is_answered: boolean; author_name: string | null; created_at: Date }>(
        `SELECT q.id, q.question_text, q.is_anonymous, q.is_answered, u.full_name AS author_name, q.created_at
         FROM classroom_questions q LEFT JOIN users u ON u.id = q.author_user_id
         WHERE q.schedule_id = $1 AND q.lesson_date = CURRENT_DATE
         ORDER BY q.is_answered ASC, q.id DESC LIMIT 40`,
        [scheduleId]
      ),
      query<{ cnt: string; avg_rating: string }>(
        `SELECT COUNT(*)::text AS cnt, COALESCE(ROUND(AVG(rating), 1), 0)::text AS avg_rating
         FROM classroom_feedback WHERE schedule_id = $1 AND lesson_date = CURRENT_DATE`,
        [scheduleId]
      ),
      query<{ rating: number; comment: string }>(
        `SELECT rating, comment FROM classroom_feedback WHERE schedule_id = $1 AND lesson_date = CURRENT_DATE AND user_id = $2 LIMIT 1`,
        [scheduleId, user.id]
      ),
      isHost
        ? query<{ token: string; expires_at: Date }>(
            `SELECT token, expires_at FROM qr_attendance_tokens WHERE schedule_id = $1 AND expires_at > NOW() ORDER BY id DESC LIMIT 1`,
            [scheduleId]
          )
        : Promise.resolve({ rows: [] })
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

    const bodyHtml = `
      <div class="hero-banner">
        <div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:5px">
            <span class="badge badge-blue">${esc(WEEKDAYS[sc.weekday])} · ${esc(sc.start_time)}–${esc(sc.end_time)}</span>
            ${lessonTypeBadge(sc.lesson_type)}
            <span class="badge badge-teal">${esc(sc.group_name)}</span>
            ${sc.room ? `<span class="badge">Xona: ${esc(sc.room)}</span>` : ''}
            ${execStatusBadge(sc.exec_mode, sc.teacher_active_seconds)}
          </div>
          <h2 style="margin:0;font-size:18px">🏫 ${esc(sc.subject_name)} — Auditoriya Interaktiv Xabari</h2>
          <p class="section-sub">O‘qituvchi: <b>${esc(sc.sub_teacher_name || sc.teacher_name)}</b>${sc.sub_teacher_name ? ' <span class="badge badge-warn">Almashtirilgan</span>' : ''} · Offlayn va gibrid mashg‘ulotlar uchun tezkor viktorina, savol devori va QR/PIN davomat</p>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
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
          <div class="section-head"><h3>📝 Bugungi dars konspekti va vazifasi</h3><span class="badge badge-blue">Dars pasporti</span></div>
          ${sc.notes_summary ? `<p style="margin:0 0 8px;white-space:pre-line">${esc(sc.notes_summary)}</p>` : '<p style="margin:0 0 8px;color:var(--muted);font-size:13px">O‘qituvchi bugungi mashg‘ulot konspekti yoki mustaqil ish izohini shu yerga qo‘shishi mumkin.</p>'}
          ${isHost ? `<form method="post" action="${bp}/classroom/${scheduleId}/notes-form" style="display:grid;gap:6px">
            <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
            <textarea name="notesSummary" rows="2" placeholder="Bugungi mavzu, asosiy formulalar va uyga vazifa...">${esc(sc.notes_summary || '')}</textarea>
            <div><button type="submit" class="btn btn-sm btn-primary">Konspektni saqlash</button></div>
          </form>` : ''}
        </div>
      </div>

      <div class="grid grid-2">
        <div class="card">
          <div class="section-head">
            <div><h3>⚡ Auditoriya So‘rovnomasi / Mini-Viktorina</h3><p class="section-sub">Telefonlardan 1 bosishda ovoz berish va natijani ko‘rish</p></div>
            <a class="btn btn-sm" href="${bp}/classroom/${scheduleId}">↻ Yangilash</a>
          </div>
          ${isHost ? `<form method="post" action="${bp}/classroom/${scheduleId}/poll-form" class="item-card accent-violet" style="margin-bottom:12px">
            <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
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
                        ${p.is_open ? `<form method="post" action="${bp}/classroom/${scheduleId}/vote-form" style="margin:0"><input type="hidden" name="_csrf" value="${esc(user.csrfToken)}"><input type="hidden" name="pollId" value="${p.id}"><input type="hidden" name="optionIndex" value="${idx}"><button type="submit" class="btn btn-sm ${picked ? 'btn-teal' : ''}">${picked ? 'Tanlandi' : 'Tanlash'}</button></form>` : ''}
                      </div>
                    </div>`;
                  }).join('')}
                </div>`;
              }).join('')
            : '<p style="color:var(--muted);margin:0">Bugungi dars uchun hali so‘rovnoma ochilmagan.</p>'}
        </div>

        <div>
          <div class="card">
            <div class="section-head"><h3>💬 Auditoriya Savol Devori (${questions.rows.length})</h3></div>
            <form method="post" action="${bp}/classroom/${scheduleId}/question-form" style="margin-bottom:12px;display:grid;gap:6px">
              <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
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
                  ${isHost && !qItem.is_answered ? `<form method="post" action="${bp}/classroom/${scheduleId}/answer-question/${qItem.id}" style="margin:0"><input type="hidden" name="_csrf" value="${esc(user.csrfToken)}"><button type="submit" class="btn btn-sm btn-teal">Javob berildi ✓</button></form>` : ''}
                </div>`).join('')
              : '<p style="color:var(--muted);margin:0">Hali auditoriyadan savol kelib tushmagan.</p>'}
          </div>

          <div class="card">
            <div class="section-head">
              <h3>⭐ Dars sifati bahosi</h3>
              <span class="badge badge-ok">★ ${esc(fb.avg_rating)} / 5.0 (${esc(fb.cnt)} ta fikr)</span>
            </div>
            <form method="post" action="${bp}/classroom/${scheduleId}/feedback-form" style="display:grid;gap:8px">
              <input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">
              <div class="field" style="margin:0"><label>Bugungi mashg‘ulot bahosi (1–5)</label>
                <select name="rating">
                  ${[5, 4, 3, 2, 1].map((n) => `<option value="${n}" ${(myFb.rows[0]?.rating || 5) === n ? 'selected' : ''}>${'★'.repeat(n)} (${n} ball)</option>`).join('')}
                </select>
              </div>
              <input type="text" name="comment" value="${esc(myFb.rows[0]?.comment || '')}" placeholder="Taklif yoki fikringiz (ixtiyoriy)...">
              <div><button type="submit" class="btn btn-sm btn-teal">Bahoni yuborish</button></div>
            </form>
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
    if (!user.permissions.has('attendance.manage') && !user.permissions.has('live.host')) return reply.code(403).send('Ruxsat yo‘q');
    const scheduleId = Number(req.params.scheduleId);
    const token = crypto.randomBytes(3).toString('hex').toUpperCase();
    await query(
      `INSERT INTO qr_attendance_tokens (token, schedule_id, teacher_user_id, expires_at) VALUES ($1, $2, $3, NOW() + INTERVAL '2 minutes')`,
      [token, scheduleId, user.id]
    );
    return reply.redirect(`${bp}/classroom/${scheduleId}?qr=${encodeURIComponent(token)}&ok=${encodeURIComponent(`Auditoriya PIN kodi yaratildi: ${token}`)}`);
  });

  app.post<{ Params: { scheduleId: string } }>('/classroom/:scheduleId/notes-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    const scheduleId = Number(req.params.scheduleId);
    const b = (req.body || {}) as { notesSummary?: string };
    await query(
      `UPDATE lessons SET notes_summary = $1 WHERE schedule_id = $2 AND lesson_date = CURRENT_DATE`,
      [String(b.notesSummary || '').slice(0, 3000), scheduleId]
    );
    return reply.redirect(`${bp}/classroom/${scheduleId}?ok=${encodeURIComponent('Dars konspekti saqlandi')}`);
  });

  app.post<{ Params: { scheduleId: string } }>('/classroom/:scheduleId/poll-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    const scheduleId = Number(req.params.scheduleId);
    const b = (req.body || {}) as Record<string, string>;
    const opts = [b.opt0, b.opt1, b.opt2, b.opt3].map((x) => String(x || '').trim()).filter(Boolean);
    if (b.question && opts.length >= 2) {
      await query(
        `INSERT INTO classroom_polls (schedule_id, created_by, question, options_json) VALUES ($1, $2, $3, $4::jsonb)`,
        [scheduleId, user.id, String(b.question).trim().slice(0, 300), JSON.stringify(opts)]
      );
    }
    return reply.redirect(`${bp}/classroom/${scheduleId}?ok=${encodeURIComponent('So‘rovnoma e’lon qilindi')}`);
  });

  app.post<{ Params: { scheduleId: string } }>('/classroom/:scheduleId/vote-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    const b = (req.body || {}) as { pollId?: string; optionIndex?: string };
    await query(
      `INSERT INTO classroom_poll_votes (poll_id, user_id, option_index) VALUES ($1, $2, $3)
       ON CONFLICT (poll_id, user_id) DO UPDATE SET option_index = EXCLUDED.option_index`,
      [Number(b.pollId), user.id, Number(b.optionIndex || 0)]
    );
    return reply.redirect(`${bp}/classroom/${req.params.scheduleId}?ok=${encodeURIComponent('Ovozingiz qabul qilindi')}`);
  });

  app.post<{ Params: { scheduleId: string } }>('/classroom/:scheduleId/question-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    const b = (req.body || {}) as { questionText?: string; isAnonymous?: string };
    const txt = String(b.questionText || '').trim().slice(0, 600);
    if (txt) {
      await query(
        `INSERT INTO classroom_questions (schedule_id, author_user_id, is_anonymous, question_text) VALUES ($1, $2, $3, $4)`,
        [Number(req.params.scheduleId), user.id, b.isAnonymous === '1', txt]
      );
    }
    return reply.redirect(`${bp}/classroom/${req.params.scheduleId}?ok=${encodeURIComponent('Savol auditoriya devoriga yuborildi')}`);
  });

  app.post<{ Params: { scheduleId: string; qid: string } }>('/classroom/:scheduleId/answer-question/:qid', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    await query('UPDATE classroom_questions SET is_answered = TRUE WHERE id = $1', [Number(req.params.qid)]);
    return reply.redirect(`${bp}/classroom/${req.params.scheduleId}`);
  });

  app.post<{ Params: { scheduleId: string } }>('/classroom/:scheduleId/feedback-form', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send('CSRF xato');
    const b = (req.body || {}) as { rating?: string; comment?: string };
    const rating = Math.max(1, Math.min(5, Number(b.rating || 5)));
    await query(
      `INSERT INTO classroom_feedback (schedule_id, user_id, rating, comment) VALUES ($1, $2, $3, $4)
       ON CONFLICT (schedule_id, lesson_date, user_id) DO UPDATE SET rating = EXCLUDED.rating, comment = EXCLUDED.comment`,
      [Number(req.params.scheduleId), user.id, rating, String(b.comment || '').slice(0, 500)]
    );
    return reply.redirect(`${bp}/classroom/${req.params.scheduleId}?ok=${encodeURIComponent('Dars haqidagi fikringiz uchun rahmat!')}`);
  });
}
