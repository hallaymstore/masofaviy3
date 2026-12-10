import { isScopeLimitedLeadership } from '../web/leadership-policy.js';
import type { FastifyInstance } from 'fastify';
import { requireAuth } from '../auth/session.js';
import { query } from '../db/pool.js';
import { resourceEngine } from '../monitoring/resource-engine.js';
import { getStorageQuotaStatus } from '../storage/file-store.js';

interface AdminStatsPayload {
  cachedAt: string;
  students: {
    totalRegistered: number;
    hemisSignedIn: number;
    excelImported: number;
    localAdded: number;
    note: string;
  };
  activity: {
    loggedInToday: number;
    onlineNow: number;
    activeLiveRooms: number;
    liveParticipantsNow: number;
    avgLiveDurationMinutes: number;
  };
  academics: {
    attendanceRatePercent: number;
    avgGradePercent: number;
    examAttemptsCount: number;
    avgExamPercent: number;
  };
  byFaculty: Array<{ name: string; students: number; attendanceRate: number }>;
  byGroup: Array<{ name: string; students: number; educationForm: string }>;
  errorsLast24h: number;
  lastBackup: { status: string; finishedAt: string | null } | null;
}

let statsCache: { at: number; data: AdminStatsPayload | null } = { at: 0, data: null };

export async function getAdminAnalytics(force = false): Promise<AdminStatsPayload> {
  if (!force && statsCache.data && Date.now() - statsCache.at < 15000) {
    return statsCache.data;
  }

  const [
    stuCounts,
    todayUsers,
    onlineNow,
    liveStats,
    attStats,
    gradeStats,
    examStats,
    byFaculty,
    byGroup,
    errStats,
    lastBackup
  ] = await Promise.all([
    query<{ total: string; hemis: string; excel: string; local: string }>(
      `SELECT
         COUNT(*)::text AS total,
         COUNT(*) FILTER (WHERE source = 'hemis')::text AS hemis,
         COUNT(*) FILTER (WHERE source = 'excel_import')::text AS excel,
         COUNT(*) FILTER (WHERE source = 'local')::text AS local
       FROM students`
    ),
    query<{ cnt: string }>(
      `SELECT COUNT(DISTINCT user_id)::text AS cnt FROM user_sessions WHERE created_at >= CURRENT_DATE`
    ),
    query<{ cnt: string }>(
      `SELECT COUNT(DISTINCT user_id)::text AS cnt FROM user_sessions WHERE revoked_at IS NULL AND expires_at > NOW() AND last_seen_at >= NOW() - INTERVAL '5 minutes'`
    ),
    query<{ rooms: string; participants: string; avg_min: string }>(
      `SELECT
         (SELECT COUNT(*) FROM live_rooms WHERE status = 'active')::text AS rooms,
         (SELECT COUNT(*) FROM live_room_sessions WHERE left_at IS NULL)::text AS participants,
         COALESCE((SELECT ROUND(AVG(EXTRACT(EPOCH FROM (COALESCE(ended_at, NOW()) - started_at)) / 60.0), 1) FROM live_rooms WHERE started_at IS NOT NULL AND created_at >= NOW() - INTERVAL '7 days'), 0)::text AS avg_min`
    ),
    query<{ rate: string }>(
      `SELECT COALESCE(ROUND(100.0 * COUNT(*) FILTER (WHERE status IN ('present', 'late')) / NULLIF(COUNT(*), 0), 1), 0)::text AS rate
       FROM attendance WHERE attendance_date >= CURRENT_DATE - INTERVAL '30 days'`
    ),
    query<{ avg_pct: string }>(
      `SELECT COALESCE(ROUND(AVG(100.0 * score / NULLIF(max_score, 0)), 1), 0)::text AS avg_pct FROM grades`
    ),
    query<{ cnt: string; avg_pct: string }>(
      `SELECT COUNT(*)::text AS cnt, COALESCE(ROUND(AVG(percentage), 1), 0)::text AS avg_pct
       FROM exam_attempts WHERE status IN ('submitted', 'graded')`
    ),
    query<{ name: string; students: string; att_rate: string }>(
      `SELECT f.name,
              COUNT(DISTINCT st.id)::text AS students,
              COALESCE(ROUND(100.0 * COUNT(a.id) FILTER (WHERE a.status IN ('present', 'late')) / NULLIF(COUNT(a.id), 0), 1), 0)::text AS att_rate
       FROM faculties f
       LEFT JOIN students st ON st.faculty_id = f.id
       LEFT JOIN attendance a ON a.student_id = st.id AND a.attendance_date >= CURRENT_DATE - INTERVAL '30 days'
       WHERE f.is_active = TRUE
       GROUP BY f.id, f.name
       ORDER BY COUNT(DISTINCT st.id) DESC, f.name ASC
       LIMIT 15`
    ),
    query<{ name: string; students: string; education_form: string }>(
      `SELECT g.name, g.education_form, COUNT(st.id)::text AS students
       FROM groups g
       LEFT JOIN students st ON st.group_id = g.id
       WHERE g.is_active = TRUE
       GROUP BY g.id, g.name, g.education_form
       ORDER BY COUNT(st.id) DESC, g.name ASC
       LIMIT 20`
    ),
    query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM audit_logs WHERE action LIKE '%FAILED%' AND created_at >= NOW() - INTERVAL '24 hours'`
    ),
    query<{ status: string; finished_at: Date | null }>(
      `SELECT status, finished_at FROM sync_jobs WHERE job_type = 'backup' ORDER BY started_at DESC LIMIT 1`
    )
  ]);

  const sc = stuCounts.rows[0];
  const data: AdminStatsPayload = {
    cachedAt: new Date().toISOString(),
    students: {
      totalRegistered: Number(sc?.total || 0),
      hemisSignedIn: Number(sc?.hemis || 0),
      excelImported: Number(sc?.excel || 0),
      localAdded: Number(sc?.local || 0),
      note: 'Faqat platformada ro‘yxatga olingan talabalar hisobi (demo/soxta raqamlar yo‘q)'
    },
    activity: {
      loggedInToday: Number(todayUsers.rows[0]?.cnt || 0),
      onlineNow: Number(onlineNow.rows[0]?.cnt || 0),
      activeLiveRooms: Number(liveStats.rows[0]?.rooms || 0),
      liveParticipantsNow: Number(liveStats.rows[0]?.participants || 0),
      avgLiveDurationMinutes: Number(liveStats.rows[0]?.avg_min || 0)
    },
    academics: {
      attendanceRatePercent: Number(attStats.rows[0]?.rate || 0),
      avgGradePercent: Number(gradeStats.rows[0]?.avg_pct || 0),
      examAttemptsCount: Number(examStats.rows[0]?.cnt || 0),
      avgExamPercent: Number(examStats.rows[0]?.avg_pct || 0)
    },
    byFaculty: byFaculty.rows.map((r) => ({
      name: r.name,
      students: Number(r.students),
      attendanceRate: Number(r.att_rate)
    })),
    byGroup: byGroup.rows.map((r) => ({
      name: r.name,
      students: Number(r.students),
      educationForm: r.education_form
    })),
    errorsLast24h: Number(errStats.rows[0]?.cnt || 0),
    lastBackup: lastBackup.rows[0]
      ? {
          status: lastBackup.rows[0].status,
          finishedAt: lastBackup.rows[0].finished_at ? lastBackup.rows[0].finished_at.toISOString() : null
        }
      : null
  };

  statsCache = { at: Date.now(), data };
  return data;
}

export async function registerAdminAnalyticsRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/admin/analytics', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (isScopeLimitedLeadership(user.primaryRole)) return reply.code(403).send({ ok: false, message: 'Faqat o‘z doirangizdagi hisobotni ko‘ring' });
    if (!user.permissions.has('admin.dashboard') && !user.permissions.has('monitoring.view')) {
      return reply.code(403).send({ ok: false, message: 'Admin statistikasiga ruxsat yo‘q' });
    }
    const force = (req.query as { refresh?: string })?.refresh === '1';
    const [analytics, system, quota] = await Promise.all([
      getAdminAnalytics(force),
      Promise.resolve(resourceEngine.getSnapshot()),
      getStorageQuotaStatus()
    ]);
    return { ok: true, analytics, system, quota };
  });

  app.get('/api/monitoring/system', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!user.permissions.has('monitoring.view')) {
      return reply.code(403).send({ ok: false, message: 'Monitoring ruxsati yo‘q' });
    }
    return { ok: true, system: resourceEngine.getSnapshot(), quota: await getStorageQuotaStatus() };
  });
}
