import crypto from 'node:crypto';
import { computeStudentGpaSummary } from '../academic/gpa.js';
import { config } from '../config.js';
import { query } from '../db/pool.js';
import { fmtDate, localTodayWeekday, WEEKDAYS } from '../web/ui-renderer.js';

let running = false;
let abortCtrl: AbortController | null = null;
let offset = 0;

export async function sendTelegramMessage(chatId: string, text: string): Promise<boolean> {
  if (!config.telegramBotToken || !chatId) return false;
  try {
    const res = await fetch(`https://api.telegram.org/bot${config.telegramBotToken}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true })
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function ensureUserTelegramLinkToken(userId: number): Promise<{ token: string; deepLink: string }> {
  const existing = await query<{ telegram_link_token: string }>('SELECT telegram_link_token FROM users WHERE id = $1', [userId]);
  let token = String(existing.rows[0]?.telegram_link_token || '').trim();
  if (!token) {
    token = 'TG' + crypto.randomBytes(6).toString('hex').toUpperCase();
    await query('UPDATE users SET telegram_link_token = $1 WHERE id = $2', [token, userId]);
  }
  return {
    token,
    deepLink: `https://t.me/${config.telegramBotUsername}?start=${token}`
  };
}

async function handleTelegramUpdate(upd: Record<string, unknown>): Promise<void> {
  const msg = (upd.message || {}) as {
    text?: string;
    chat?: { id?: number | string; username?: string; first_name?: string };
  };
  const chatId = msg.chat?.id ? String(msg.chat.id) : '';
  const text = String(msg.text || '').trim();
  if (!chatId || !text) return;

  if (text.startsWith('/start')) {
    const param = text.split(/\s+/)[1]?.trim() || '';
    if (param && param.startsWith('TG')) {
      const uRes = await query<{ id: number; full_name: string; primary_role: string }>(
        `UPDATE users
         SET telegram_chat_id = $1, telegram_link_token = '', updated_at = NOW()
         WHERE telegram_link_token = $2
         RETURNING id, full_name, primary_role`,
        [chatId, param]
      );
      if (uRes.rows[0]) {
        const u = uRes.rows[0];
        await sendTelegramMessage(
          chatId,
          `✅ Tabriklaymiz, ${u.full_name}!\nHisobingiz @${config.telegramBotUsername} (HALLAYM EDU — MASOFAVIY 3) bilan muvaffaqiyatli bog‘landi.\n\nBuyruqlar:\n/jadval — Bugungi dars jadvali\n/baholar — GPA va oxirgi baholar\n/topshiriqlar — Ochiq topshiriqlar\n/holat — Profil holati`
        );
        return;
      }
    }
    await sendTelegramMessage(
      chatId,
      `🎓 HALLAYM EDU — MASOFAVIY 3 (@${config.telegramBotUsername})\n\nSizning Chat ID raqamingiz: ${chatId}\n\nHisobni ulash uchun platformadagi "Profil va xavfsizlik" sahifasida "@${config.telegramBotUsername} orqali 1-klik ulash" tugmasini bosing yoki Chat ID raqamingizni saqlang:\n${config.publicBaseUrl}/profile`
    );
    return;
  }

  const userRes = await query<{
    id: number; full_name: string; primary_role: string;
    student_id: number | null; group_id: number | null; teacher_id: number | null;
  }>(
    `SELECT u.id, u.full_name, u.primary_role, st.id AS student_id, st.group_id, tc.id AS teacher_id
     FROM users u
     LEFT JOIN students st ON st.user_id = u.id
     LEFT JOIN teachers tc ON tc.user_id = u.id
     WHERE u.telegram_chat_id = $1 AND u.is_active = TRUE LIMIT 1`,
    [chatId]
  );
  const user = userRes.rows[0];
  if (!user) {
    await sendTelegramMessage(chatId, `Hisobingiz hali ulanmagan. Chat ID: ${chatId}\nUlanish uchun: ${config.publicBaseUrl}/profile`);
    return;
  }

  if (text.startsWith('/jadval')) {
    const wd = localTodayWeekday();
    const rows = await query<{ start_time: string; end_time: string; subject_name: string; room: string; teacher_name: string }>(
      `SELECT to_char(sc.start_time,'HH24:MI') AS start_time, to_char(sc.end_time,'HH24:MI') AS end_time,
              sub.name AS subject_name, sc.room, u.full_name AS teacher_name
       FROM schedules sc
       JOIN subjects sub ON sub.id = sc.subject_id
       LEFT JOIN schedule_substitutions ssub ON ssub.schedule_id = sc.id AND ssub.sub_date = CURRENT_DATE
       JOIN teachers t ON t.id = COALESCE(ssub.substitute_teacher_id, sc.teacher_id)
       JOIN users u ON u.id = t.user_id
       WHERE sc.is_active = TRUE AND sc.weekday = $1
         AND ($2::bigint IS NULL OR sc.group_id = $2)
         AND ($3::bigint IS NULL OR sc.teacher_id = $3 OR ssub.substitute_teacher_id = $3)
       ORDER BY sc.start_time LIMIT 12`,
      [wd, user.primary_role === 'talaba' ? user.group_id ?? 0 : null, user.primary_role === 'oqituvchi' ? user.teacher_id ?? 0 : null]
    );
    if (!rows.rows.length) {
      await sendTelegramMessage(chatId, `📅 Bugun (${WEEKDAYS[wd] || 'Bugun'}) jadval bo‘yicha dars qo‘yilmagan.`);
      return;
    }
    const listText = rows.rows
      .map((r, i) => `${i + 1}. ⏰ ${r.start_time}–${r.end_time} · ${r.subject_name}\n   Xona: ${r.room || 'Onlayn'} · ${r.teacher_name}`)
      .join('\n');
    await sendTelegramMessage(chatId, `📅 Bugungi dars jadvali (${WEEKDAYS[wd]}):\n\n${listText}\n\n🔗 ${config.publicBaseUrl}/schedule?day=today`);
    return;
  }

  if (text.startsWith('/baholar')) {
    if (!user.student_id) {
      await sendTelegramMessage(chatId, `📊 Baholar buyrug‘i talaba hisobi uchun mo‘ljallangan.\n🔗 ${config.publicBaseUrl}/grades`);
      return;
    }
    const gpa = await computeStudentGpaSummary(user.student_id).catch(() => null);
    if (!gpa || !gpa.totalGrades) {
      await sendTelegramMessage(chatId, `📊 Hozircha elektron jurnalda baholar kiritilmagan.`);
      return;
    }
    const subLines = gpa.bySubject.slice(0, 8).map((s) => `• ${s.subjectName}: ${s.avgPercent}% (${s.gradePoint5.toFixed(1)})`).join('\n');
    await sendTelegramMessage(
      chatId,
      `📊 GPA: ${gpa.gpa5.toFixed(2)} / 5.0 (4.0 shkala: ${gpa.gpa4.toFixed(2)})\nO‘rtacha o‘zlashtirish: ${gpa.avgPercent}% (${gpa.totalGrades} baho)\n\n${subLines}\n\n🔗 ${config.publicBaseUrl}/grades`
    );
    return;
  }

  if (text.startsWith('/topshiriqlar')) {
    const tasks = await query<{ title: string; subject_name: string; due_at: Date | null }>(
      `SELECT a.title, sub.name AS subject_name, a.due_at
       FROM assignments a JOIN subjects sub ON sub.id = a.subject_id
       WHERE a.is_published = TRUE AND ($1::bigint IS NULL OR a.group_id IS NULL OR a.group_id = $1)
       ORDER BY a.due_at ASC NULLS LAST, a.id DESC LIMIT 8`,
      [user.primary_role === 'talaba' ? user.group_id ?? null : null]
    );
    if (!tasks.rows.length) {
      await sendTelegramMessage(chatId, `📝 Hozircha faol topshiriqlar mavjud emas.`);
      return;
    }
    const lines = tasks.rows.map((t, i) => `${i + 1}. ${t.subject_name}: ${t.title}${t.due_at ? ` (Muddat: ${fmtDate(t.due_at)})` : ''}`).join('\n');
    await sendTelegramMessage(chatId, `📝 Faol topshiriqlar:\n\n${lines}\n\n🔗 ${config.publicBaseUrl}/courses`);
    return;
  }

  await sendTelegramMessage(
    chatId,
    `👤 ${user.full_name} (${user.primary_role})\nBuyruqlar:\n/jadval — Bugungi darslar\n/baholar — GPA va fanlar\n/topshiriqlar — Faol topshiriqlar\n🔗 ${config.publicBaseUrl}/`
  );
}

async function pollLoop(): Promise<void> {
  // Register bot commands once on startup
  await fetch(`https://api.telegram.org/bot${config.telegramBotToken}/setMyCommands`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      commands: [
        { command: 'jadval', description: 'Bugungi dars jadvali' },
        { command: 'baholar', description: 'GPA va fan baholari' },
        { command: 'topshiriqlar', description: 'Faol topshiriqlar' },
        { command: 'holat', description: 'Profil holati' }
      ]
    })
  }).catch(() => {});

  while (running) {
    try {
      abortCtrl = new AbortController();
      const res = await fetch(
        `https://api.telegram.org/bot${config.telegramBotToken}/getUpdates?timeout=25&offset=${offset}`,
        { signal: abortCtrl.signal }
      );
      const data = (await res.json()) as { ok?: boolean; result?: Array<Record<string, unknown>> };
      if (data.ok && Array.isArray(data.result)) {
        for (const upd of data.result) {
          const uid = Number(upd.update_id || 0);
          if (uid >= offset) offset = uid + 1;
          await handleTelegramUpdate(upd).catch(() => {});
        }
      }
    } catch {
      if (!running) break;
      await new Promise((r) => setTimeout(r, 4000));
    }
  }
}

export function startTelegramBotPoller(): void {
  if (!config.telegramPollingEnabled || !config.telegramBotToken || running) return;
  running = true;
  void pollLoop();
}

export function stopTelegramBotPoller(): void {
  running = false;
  abortCtrl?.abort();
  abortCtrl = null;
}
