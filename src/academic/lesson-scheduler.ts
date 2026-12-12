import { sfuEngine } from '../media/sfu-engine.js';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { query, withTransaction } from '../db/pool.js';

function localNowParts() {
  const localMs = Date.now() + config.utcOffsetMinutes * 60_000;
  const d = new Date(localMs);
  const dateStr = d.toISOString().slice(0, 10); // YYYY-MM-DD in university local time (+05:00)
  const jsDay = d.getUTCDay(); // 0=Sun..6=Sat
  const weekday = jsDay === 0 ? 7 : jsDay; // 1=Mon..7=Sun
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  const timeStr = `${hh}:${mm}`;
  return { dateStr, weekday, timeStr, offsetMinutes: config.utcOffsetMinutes };
}

function makeTzTimestamp(dateStr: string, timeHHMM: string, offsetMinutes: number): Date {
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  const oh = String(Math.floor(abs / 60)).padStart(2, '0');
  const om = String(abs % 60).padStart(2, '0');
  return new Date(`${dateStr}T${timeHHMM}:00${sign}${oh}:${om}`);
}

/**
 * Automatically ensures an 80-minute lesson & live_room slot exists for every active
 * schedule today (including kunduzgi/offline), and transitions finished windows:
 *  - teacher_active_seconds >= 300 (5 min) -> 'online_held'
 *  - teacher_active_seconds > 0 && < 300 & ended/expired -> 'offline_held' (or 'test_short' if closed early)
 *  - elapsed 80-min window with no 5-min teacher online presence -> 'offline_held'
 */
export async function syncAutoLessonsAndLifecycle(): Promise<{ created: number; finalized: number }> {
  const { dateStr, weekday, offsetMinutes } = localNowParts();
  let created = 0;
  let finalized = 0;

  // 1. Ensure today's scheduled classes (all education forms: kunduzgi, masofaviy, etc.) have an 80-minute lesson + waiting live room
  const schedRes = await query<{
    schedule_id: number;
    subject_id: number;
    subject_name: string;
    group_id: number;
    group_name: string;
    teacher_id: number;
    teacher_user_id: number;
    start_hhmm: string;
    delivery_mode: string;
  }>(
    `SELECT sc.id AS schedule_id, sc.subject_id, sub.name AS subject_name,
            sc.group_id, g.name AS group_name,
            COALESCE(ssub.substitute_teacher_id, sc.teacher_id) AS teacher_id,
            t.user_id AS teacher_user_id,
            to_char(sc.start_time, 'HH24:MI') AS start_hhmm, sc.delivery_mode
     FROM schedules sc
     JOIN subjects sub ON sub.id = sc.subject_id
     JOIN groups g ON g.id = sc.group_id
     LEFT JOIN schedule_substitutions ssub ON ssub.schedule_id = sc.id AND ssub.sub_date = $1::date
     JOIN teachers t ON t.id = COALESCE(ssub.substitute_teacher_id, sc.teacher_id)
     WHERE sc.is_active = TRUE
       AND (sc.lesson_date = $1::date OR (sc.lesson_date IS NULL AND sc.weekday = $2))`,
    [dateStr, weekday]
  );

  for (const s of schedRes.rows) {
    const startAt = makeTzTimestamp(dateStr, s.start_hhmm, offsetMinutes);
    const endAt = new Date(startAt.getTime() + 80 * 60_000); // Fixed 80-minute academic pair

    const existingLesson = await query<{ id: number; live_room_id: string | null }>(
      `SELECT id, live_room_id FROM lessons WHERE schedule_id = $1 AND lesson_date = $2::date LIMIT 1`,
      [s.schedule_id, dateStr]
    );

    if (!existingLesson.rows[0]) {
      await withTransaction(async (client) => {
        const lRes = await client.query<{ id: number }>(
          `INSERT INTO lessons (
             schedule_id, subject_id, group_id, teacher_id, lesson_date, topic,
             status, execution_mode, duration_minutes, scheduled_start_at, scheduled_end_at
           ) VALUES ($1, $2, $3, $4, $5::date, $6, 'planned', 'planned', 80, $7, $8)
           ON CONFLICT (schedule_id, lesson_date) DO NOTHING
           RETURNING id`,
          [s.schedule_id, s.subject_id, s.group_id, s.teacher_id, dateStr, `${s.subject_name} (${s.group_name})`, startAt, endAt]
        );
        const lessonId = lRes.rows[0]?.id;
        if (!lessonId) return;

        const roomId = crypto.randomUUID();
        const roomCode = `D-${s.schedule_id}-${dateStr.replace(/-/g, '')}`;
        await client.query(
          `INSERT INTO live_rooms (
             id, lesson_id, schedule_id, subject_id, group_id, host_user_id,
             title, room_code, mode, status, duration_minutes
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'lecture', 'waiting', 80)
           ON CONFLICT (room_code) DO NOTHING`,
          [
            roomId,
            lessonId,
            s.schedule_id,
            s.subject_id,
            s.group_id,
            s.teacher_user_id,
            `${s.subject_name} · ${s.group_name}`,
            roomCode
          ]
        );
        await client.query('UPDATE lessons SET live_room_id = $1 WHERE id = $2', [roomId, lessonId]);
        created++;
      });
    }
  }

  // 2. Promote any lesson where teacher held >= 300 seconds (5 minutes) -> online_held (while live or after)
  const promoted = await query(
    `UPDATE lessons l
     SET teacher_active_seconds = GREATEST(l.teacher_active_seconds, COALESCE(lr.teacher_active_seconds, 0)),
         execution_mode = CASE
           WHEN GREATEST(l.teacher_active_seconds, COALESCE(lr.teacher_active_seconds, 0)) >= 300 THEN 'online_held'
           WHEN lr.status = 'active' THEN 'live_active'
           ELSE l.execution_mode
         END,
         status = CASE
           WHEN GREATEST(l.teacher_active_seconds, COALESCE(lr.teacher_active_seconds, 0)) >= 300 AND lr.status = 'ended' THEN 'completed'
           WHEN lr.status = 'active' THEN 'live'
           ELSE l.status
         END
     FROM live_rooms lr
     WHERE l.live_room_id = lr.id
       AND l.execution_mode IN ('planned', 'live_active', 'test_short')
       AND (lr.status = 'active' OR GREATEST(l.teacher_active_seconds, COALESCE(lr.teacher_active_seconds, 0)) >= 300)`
  );
  finalized += promoted.rowCount || 0;

  // 3. For elapsed 80-minute windows (or rooms ended with < 5 min teacher time): mark offline_held (or test_short if ended early before window)
  const expired = await query(
    `UPDATE lessons l
     SET teacher_active_seconds = GREATEST(l.teacher_active_seconds, COALESCE(lr.teacher_active_seconds, 0)),
         execution_mode = CASE
           WHEN GREATEST(l.teacher_active_seconds, COALESCE(lr.teacher_active_seconds, 0)) >= 300 THEN 'online_held'
           ELSE 'offline_held'
         END,
         status = 'completed',
         ended_at = COALESCE(l.ended_at, l.scheduled_end_at, NOW())
     FROM live_rooms lr
     WHERE l.live_room_id = lr.id
       AND l.execution_mode IN ('planned', 'live_active')
       AND l.scheduled_end_at IS NOT NULL
       AND l.scheduled_end_at < NOW()`
  );
  finalized += expired.rowCount || 0;

  // Close waiting/abandoned rooms whose 80-minute window expired + 10 min grace
  const roomsEnded = await query<{ id: string }>(
    `UPDATE live_rooms lr
     SET status = 'ended', ended_at = COALESCE(lr.ended_at, NOW())
     FROM lessons l
     WHERE l.live_room_id = lr.id
       AND lr.status IN ('waiting', 'active')
       AND l.scheduled_end_at IS NOT NULL
       AND l.scheduled_end_at < NOW() - INTERVAL '10 minutes'
     RETURNING lr.id`
  );
  await Promise.allSettled(roomsEnded.rows.map((room) => sfuEngine.closeRoom(room.id, 'schedule_finished')));

  // If teacher manually ended a room in < 5 minutes before scheduled end, mark as test_short (still becomes offline_held after 80m window)
  await query(
    `UPDATE lessons l
     SET execution_mode = 'test_short'
     FROM live_rooms lr
     WHERE l.live_room_id = lr.id
       AND lr.status = 'ended'
       AND l.execution_mode IN ('planned', 'live_active')
       AND GREATEST(l.teacher_active_seconds, COALESCE(lr.teacher_active_seconds, 0)) BETWEEN 1 AND 299
       AND (l.scheduled_end_at IS NULL OR l.scheduled_end_at >= NOW())`
  );

  return { created, finalized };
}

/**
 * Backfills historical 80-minute lesson records ('offline_held') from semester start / earliest
 * attendance record up to yesterday so historical schedules & missed classes appear in history.
 */
export async function backfillHistoricalLessons(maxDaysBack = 120): Promise<number> {
  const { dateStr } = localNowParts();
  const minRes = await query<{ min_date: string | null }>(
    `SELECT LEAST(
       COALESCE(MIN(attendance_date)::text, '2026-09-02'),
       '2026-09-02'
     ) AS min_date FROM attendance`
  ).catch(() => ({ rows: [{ min_date: '2026-09-02' }] }));

  const minRaw = minRes.rows[0]?.min_date || '2026-09-02';
  const earliestAllowed = new Date(Date.now() - maxDaysBack * 86400_000).toISOString().slice(0, 10);
  const startDate = minRaw > earliestAllowed ? minRaw : earliestAllowed;
  if (startDate >= dateStr) return 0;

  const res = await query(
    `INSERT INTO lessons (
       schedule_id, subject_id, group_id, teacher_id, lesson_date, topic,
       status, execution_mode, duration_minutes, scheduled_start_at, scheduled_end_at, ended_at
     )
     SELECT sc.id, sc.subject_id, sc.group_id,
            COALESCE(ssub.substitute_teacher_id, sc.teacher_id),
            gs::date,
            sub.name || ' (' || g.name || ')',
            'completed', 'offline_held', 80,
            (gs::date + sc.start_time) AT TIME ZONE 'Asia/Tashkent',
            ((gs::date + sc.start_time) AT TIME ZONE 'Asia/Tashkent') + INTERVAL '80 minutes',
            ((gs::date + sc.start_time) AT TIME ZONE 'Asia/Tashkent') + INTERVAL '80 minutes'
     FROM generate_series($1::date, ($2::date - INTERVAL '1 day')::date, INTERVAL '1 day') AS gs
     JOIN schedules sc ON sc.is_active = TRUE
       AND ((sc.lesson_date IS NULL AND sc.weekday = EXTRACT(ISODOW FROM gs)::int) OR sc.lesson_date = gs::date)
     JOIN subjects sub ON sub.id = sc.subject_id
     JOIN groups g ON g.id = sc.group_id
     LEFT JOIN schedule_substitutions ssub ON ssub.schedule_id = sc.id AND ssub.sub_date = gs::date
     ON CONFLICT (schedule_id, lesson_date) DO NOTHING`,
    [startDate, dateStr]
  );
  return res.rowCount || 0;
}

let schedulerTimer: NodeJS.Timeout | null = null;

export function startLessonLifecycleScheduler(): void {
  if (schedulerTimer) return;
  void backfillHistoricalLessons()
    .then(() => syncAutoLessonsAndLifecycle())
    .catch((e) => console.error('[scheduler]', e));
  schedulerTimer = setInterval(() => {
    void syncAutoLessonsAndLifecycle().catch((e) => console.error('[scheduler]', e));
  }, 60_000);
  schedulerTimer.unref();
}

export function stopLessonLifecycleScheduler(): void {
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
}
