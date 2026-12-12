import { liveScope, mayJoinLiveRoom, isLiveRoomHost } from './room-window.js';
import { loadLiveRoom } from './room-access.js';
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { WebSocketServer, type WebSocket } from 'ws';
import { z } from 'zod';
import { loadAuthUser, requireAuth, verifyCsrf } from '../auth/session.js';
import { config } from '../config.js';
import { query } from '../db/pool.js';
import { resourceEngine } from '../monitoring/resource-engine.js';
import { writeAuditLog } from '../security/audit.js';
import { generateTurnCredentials } from '../security/crypto.js';
import { MEDIA_PROFILES, sfuEngine, type MediaProfile, type PeerState } from './sfu-engine.js';

let activeWsCount = 0;

export function getActiveWsCount(): number {
  return activeWsCount;
}

async function markTeacherLiveActivity(roomId: string, isInitialJoin = false): Promise<void> {
  if (isInitialJoin) {
    await query(
      `UPDATE live_rooms
       SET status = 'active',
           started_at = COALESCE(started_at, NOW()),
           teacher_last_heartbeat_at = NOW()
       WHERE id = $1`,
      [roomId]
    ).catch(() => {});
    await query(
      `UPDATE lessons
       SET status = 'live',
           started_at = COALESCE(started_at, NOW()),
           execution_mode = CASE WHEN execution_mode = 'online_held' THEN 'online_held' ELSE 'live_active' END
       WHERE live_room_id = $1`,
      [roomId]
    ).catch(() => {});
    return;
  }

  const upd = await query<{ teacher_active_seconds: number }>(
    `UPDATE live_rooms
     SET teacher_active_seconds = teacher_active_seconds + LEAST(45, GREATEST(5, EXTRACT(EPOCH FROM (NOW() - COALESCE(teacher_last_heartbeat_at, NOW())))::int)),
         teacher_last_heartbeat_at = NOW()
     WHERE id = $1 AND status = 'active'
     RETURNING teacher_active_seconds`,
    [roomId]
  ).catch(() => ({ rows: [] as Array<{ teacher_active_seconds: number }> }));

  const secs = upd.rows[0]?.teacher_active_seconds ?? 0;
  if (secs > 0) {
    await query(
      `UPDATE lessons
       SET teacher_active_seconds = GREATEST(teacher_active_seconds, $2),
           execution_mode = CASE WHEN GREATEST(teacher_active_seconds, $2) >= 300 THEN 'online_held' ELSE execution_mode END
       WHERE live_room_id = $1`,
      [roomId, secs]
    ).catch(() => {});
  }
}

async function recordLiveAttendanceJoin(roomId: string, userId: number, studentId: number | null, transportMode: 'webrtc' | 'legacy_poll'): Promise<void> {
  await query(
    `INSERT INTO live_room_sessions (room_id, user_id, role, transport_mode)
     VALUES ($1, $2, (SELECT primary_role FROM users WHERE id = $2), $3)`,
    [roomId, userId, transportMode]
  ).catch(() => {});

  if (!studentId) return;

  const roomRes = await query<{ schedule_id: number | null; started_at: Date | null }>(
    'SELECT schedule_id, started_at FROM live_rooms WHERE id = $1',
    [roomId]
  );
  const rm = roomRes.rows[0];
  const startedAt = rm?.started_at ? rm.started_at.getTime() : Date.now();
  const lateMinutes = Math.max(0, Math.floor((Date.now() - startedAt) / 60000));
  const status = lateMinutes > config.lateAfterMinutes ? 'late' : 'present';

  const attRes = await query<{ id: number }>(
    `INSERT INTO attendance (lesson_id, schedule_id, room_id, student_id, attendance_date, status, first_joined_at, late_minutes, method, lesson_mode)
     VALUES (NULL, $1, $2, $3, CURRENT_DATE, $4, NOW(), $5, $6, 'online')
     ON CONFLICT (COALESCE(lesson_id, 0), COALESCE(schedule_id, 0), student_id, attendance_date)
     DO UPDATE SET
       room_id = EXCLUDED.room_id,
       reconnect_count = attendance.reconnect_count + 1,
       lesson_mode = 'online',
       status = CASE WHEN attendance.status = 'absent' THEN EXCLUDED.status ELSE attendance.status END,
       updated_at = NOW()
     RETURNING id`,
    [rm?.schedule_id ?? null, roomId, studentId, status, lateMinutes, transportMode === 'webrtc' ? 'live_auto' : 'legacy_sync']
  );

  if (attRes.rows[0]) {
    await query(
      `INSERT INTO attendance_events (attendance_id, room_id, user_id, event_type) VALUES ($1, $2, $3, 'join')`,
      [attRes.rows[0].id, roomId, userId]
    ).catch(() => {});
  }
}

async function recordLiveAttendanceHeartbeat(roomId: string, userId: number, studentId: number | null, secondsDelta = 30, activityAck = false): Promise<void> {
  await query(
    `UPDATE live_room_sessions SET last_heartbeat_at = NOW()
     WHERE room_id = $1 AND user_id = $2 AND left_at IS NULL`,
    [roomId, userId]
  ).catch(() => {});

  if (!studentId) return;
  await query(
    `UPDATE attendance
     SET total_seconds = total_seconds + $1,
         media_connected_seconds = media_connected_seconds + $1,
         activity_checks_passed = activity_checks_passed + $2,
         last_left_at = NOW(),
         updated_at = NOW()
     WHERE room_id = $3 AND student_id = $4 AND attendance_date = CURRENT_DATE`,
    [secondsDelta, activityAck ? 1 : 0, roomId, studentId]
  ).catch(() => {});
}

async function recordLiveAttendanceLeave(roomId: string, userId: number, studentId: number | null): Promise<void> {
  await query(
    `UPDATE live_room_sessions SET left_at = NOW()
     WHERE room_id = $1 AND user_id = $2 AND left_at IS NULL`,
    [roomId, userId]
  ).catch(() => {});
  if (studentId) {
    await query(
      `UPDATE attendance SET last_left_at = NOW(), updated_at = NOW()
       WHERE room_id = $1 AND student_id = $2 AND attendance_date = CURRENT_DATE`,
      [roomId, studentId]
    ).catch(() => {});
  }
}

export async function finalizeLiveRoom(roomId: string): Promise<void> {
  await sfuEngine.closeRoom(roomId, 'ended_by_host').catch(() => {});
  await query(`UPDATE live_rooms SET status = 'ended', ended_at = NOW() WHERE id = $1`, [roomId]);
  await query(`UPDATE live_room_sessions SET left_at = NOW() WHERE room_id = $1 AND left_at IS NULL`, [roomId]);
  await query(
    `UPDATE lessons l
     SET teacher_active_seconds = GREATEST(l.teacher_active_seconds, lr.teacher_active_seconds),
         execution_mode = CASE WHEN GREATEST(l.teacher_active_seconds, lr.teacher_active_seconds) >= 300 THEN 'online_held' ELSE 'test_short' END,
         status = 'completed',
         ended_at = NOW()
     FROM live_rooms lr
     WHERE l.live_room_id = lr.id AND lr.id = $1`,
    [roomId]
  ).catch(() => {});
  // Auto-finalize live attendance based on duration (present if >= 25 min or stayed most of lesson, absent if < 2 min)
  await query(
    `UPDATE attendance
     SET status = CASE
       WHEN total_seconds >= 1500 THEN 'present'
       WHEN total_seconds < 120 THEN 'absent'
       ELSE status
     END,
     updated_at = NOW()
     WHERE room_id = $1 AND attendance_date = CURRENT_DATE AND method IN ('live_auto', 'legacy_sync')`,
    [roomId]
  ).catch(() => {});
}

export async function registerMediaRoutes(app: FastifyInstance): Promise<void> {
  resourceEngine.bindProviders({
    wsCount: getActiveWsCount,
    sfuStats: () => sfuEngine.getStats()
  });

  // List active & recent live rooms
  app.get('/api/rooms', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;

    const scope = liveScope(user);
    const res = await query(
      `SELECT lr.id, lr.title, lr.room_code, lr.mode, lr.status, lr.recording_enabled, lr.started_at,
              sub.name AS subject_name, g.name AS group_name, u.full_name AS host_name,
              (SELECT COUNT(*)::int FROM live_room_sessions lrs WHERE lrs.room_id = lr.id AND lrs.left_at IS NULL) AS active_count
       FROM live_rooms lr
       LEFT JOIN subjects sub ON sub.id = lr.subject_id
       LEFT JOIN groups g ON g.id = lr.group_id
       JOIN users u ON u.id = lr.host_user_id
       WHERE ($1::boolean OR lr.host_user_id=$2 OR lr.group_id=$3)
         AND (lr.status IN ('waiting', 'active') OR lr.created_at >= NOW() - INTERVAL '24 hours')
       ORDER BY (lr.status = 'active') DESC, lr.created_at DESC
       LIMIT 50`, [scope.all,scope.userId,scope.group]
    );
    return { ok: true, rooms: res.rows };
  });

  app.post('/api/rooms', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send({ ok: false, message: 'CSRF xato' });
    if (!user.permissions.has('live.host')) {
      return reply.code(403).send({ ok: false, message: 'Jonli dars ochish uchun ruxsat yo‘q' });
    }

    const parsed = z.object({
      title: z.string().min(2).max(180),
      scheduleId: z.coerce.number().int().positive().nullable().optional(),
      subjectId: z.coerce.number().int().positive().nullable().optional(),
      groupId: z.coerce.number().int().positive().nullable().optional(),
      mode: z.enum(['lecture', 'seminar', 'legacy_broadcast']).default('lecture')
    }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, message: 'Xona ma’lumotlari noto‘g‘ri' });
    const d = parsed.data;

    if (!resourceEngine.getSnapshot().admissionAllowed) {
      return reply.code(503).send({ ok: false, message: 'Server yuklamasi yuqori — yangi xona ochish vaqtincha cheklangan' });
    }

    const roomId = crypto.randomUUID();
    const roomCode = 'KSTU-' + crypto.randomBytes(3).toString('hex').toUpperCase();
    await query(
      `INSERT INTO live_rooms (id, schedule_id, subject_id, group_id, host_user_id, title, room_code, mode, status, started_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'active', NOW())`,
      [roomId, d.scheduleId ?? null, d.subjectId ?? null, d.groupId ?? null, user.id, d.title.trim(), roomCode, d.mode]
    );
    await writeAuditLog({ actorUserId: user.id, action: 'LIVE_ROOM_CREATED', entityType: 'live_rooms', entityId: roomId });
    return { ok: true, roomId, roomCode };
  });

  app.post<{ Params: { id: string } }>('/api/rooms/:id/end', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send({ ok: false, message: 'CSRF xato' });

    const rm = await query<{ host_user_id: number }>('SELECT host_user_id FROM live_rooms WHERE id = $1', [req.params.id]);
    if (!rm.rows[0]) return reply.code(404).send({ ok: false, message: 'Xona topilmadi' });
    if (rm.rows[0].host_user_id !== user.id && !user.permissions.has('admin.dashboard')) {
      return reply.code(403).send({ ok: false, message: 'Faqat dars egasi yakunlashi mumkin' });
    }

    await finalizeLiveRoom(req.params.id);
    return { ok: true };
  });

  // Recording control
  app.post<{ Params: { id: string } }>('/api/rooms/:id/recording/start', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const record = await loadLiveRoom(req.params.id);
    if (!record || !isLiveRoomHost(user, record) || !mayJoinLiveRoom(user, record)) return reply.code(404).send({ok:false, message:'Xona topilmadi yoki hozir yopiq.'});
    if (!verifyCsrf(req, user)) return reply.code(403).send({ ok: false, message: 'CSRF xato' });
    if (!user.permissions.has('live.host')) return reply.code(403).send({ ok: false, message: 'Ruxsat yo‘q' });

    const rm = await query<{ title: string }>('SELECT title FROM live_rooms WHERE id = $1', [req.params.id]);
    if (!rm.rows[0]) return reply.code(404).send({ ok: false, message: 'Xona topilmadi' });
    try {
      const rec = await sfuEngine.startRecording(req.params.id, user.id, rm.rows[0].title);
      await query('UPDATE live_rooms SET recording_enabled = TRUE WHERE id = $1', [req.params.id]);
      return { ok: true, ...rec };
    } catch (err) {
      return reply.code(400).send({ ok: false, message: err instanceof Error ? err.message : 'Yozib olish boshlanmadi' });
    }
  });

  app.post<{ Params: { id: string } }>('/api/rooms/:id/recording/stop', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const record = await loadLiveRoom(req.params.id);
    if (!record || !isLiveRoomHost(user, record)) return reply.code(404).send({ok:false, message:'Xona topilmadi yoki hozir yopiq.'});
    if (!verifyCsrf(req, user)) return reply.code(403).send({ ok: false, message: 'CSRF xato' });
    if (!user.permissions.has('live.host')) return reply.code(403).send({ ok: false, message: 'Ruxsat yo‘q' });
    await sfuEngine.stopRecording(req.params.id);
    return { ok: true };
  });

  app.get('/api/recordings', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const res = await query(
      `SELECT r.id, r.title, r.duration_seconds, r.status, r.file_id, r.created_at,
              sub.name AS subject_name, g.name AS group_name
       FROM recordings r
       LEFT JOIN subjects sub ON sub.id = r.subject_id
       LEFT JOIN groups g ON g.id = r.group_id
       ORDER BY r.created_at DESC LIMIT 80`
    );
    return { ok: true, recordings: res.rows };
  });

  // ---- Legacy Broadcast Mode (for Android 4.1 / low-RAM / no WebRTC) ----
  app.post<{ Params: { id: string } }>('/api/rooms/:id/snapshot', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const record = await loadLiveRoom(req.params.id);
    if (!record || !isLiveRoomHost(user, record) || !mayJoinLiveRoom(user, record)) return reply.code(404).send({ok:false, message:'Xona topilmadi yoki hozir yopiq.'});
    if (!verifyCsrf(req, user)) return reply.code(403).send({ ok: false, message: 'CSRF xato' });
    if (!user.permissions.has('live.host')) return reply.code(403).send({ ok: false, message: 'Ruxsat yo‘q' });

    const room = await sfuEngine.getOrCreateRoom(req.params.id).catch(() => null);
    if (!room) return reply.code(404).send({ ok: false, message: 'Xona faol emas' });

    const body = (req.body || {}) as { imageBase64?: string; legacyFallback?: boolean };
    const b64 = String(body.imageBase64 || '').replace(/^data:image\/(jpeg|jpg|png|webp);base64,/, '');
    if (!b64 || b64.length > 400_000) return reply.code(400).send({ ok: false, message: 'Rasm hajmi katta yoki bo‘sh' });

    const isFallback = Boolean(body.legacyFallback);
    if (isFallback && room.latestSnapshot && !room.latestSnapshot.isFallback) {
      return { ok: true, skippedOverExplicitSlide: true };
    }
    room.latestSnapshot = {
      data: Buffer.from(b64, 'base64'),
      mime: 'image/jpeg',
      updatedAt: new Date().toISOString(),
      isFallback
    };
    sfuEngine.broadcastRoom(room, {
      type: isFallback ? 'legacySnapshotUpdated' : 'slideUpdated',
      updatedAt: room.latestSnapshot.updatedAt
    });
    return { ok: true, updatedAt: room.latestSnapshot.updatedAt };
  });

  app.delete<{ Params: { id: string } }>('/api/rooms/:id/snapshot', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const record = await loadLiveRoom(req.params.id);
    if (!record || !isLiveRoomHost(user, record)) return reply.code(404).send({ok:false, message:'Xona topilmadi.'});
    if (!verifyCsrf(req, user)) return reply.code(403).send({ ok: false, message: 'CSRF xato' });
    if (!user.permissions.has('live.host')) return reply.code(403).send({ ok: false, message: 'Ruxsat yo‘q' });
    const room = sfuEngine.getRoom(req.params.id);
    if (room) {
      room.latestSnapshot = undefined;
      sfuEngine.broadcastRoom(room, { type: 'slideCleared' });
    }
    return { ok: true };
  });

  app.get<{ Params: { id: string } }>('/api/rooms/:id/attendance-summary', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const record = await loadLiveRoom(req.params.id);
    if (!record || (!isLiveRoomHost(user, record) && !liveScope(user).all)) return reply.code(404).send({ok:false, message:'Xona topilmadi yoki hozir yopiq.'});
    const rows = await query<{ full_name: string; student_id_number: string; status: string; total_seconds: number; late_minutes: number }>(
      `SELECT u.full_name, st.student_id_number, a.status, a.total_seconds, a.late_minutes
       FROM attendance a
       JOIN students st ON st.id = a.student_id
       JOIN users u ON u.id = st.user_id
       WHERE a.room_id = $1 AND a.attendance_date = CURRENT_DATE
       ORDER BY a.total_seconds DESC, u.full_name ASC`,
      [req.params.id]
    );
    return { ok: true, attendees: rows.rows };
  });

  app.get<{ Params: { id: string } }>('/api/rooms/:id/snapshot.jpg', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const record = await loadLiveRoom(req.params.id);
    if (!record || !mayJoinLiveRoom(user, record)) return reply.code(404).send({ok:false, message:'Xona topilmadi yoki hozir yopiq.'});
    const room = sfuEngine.getRoom(req.params.id);
    if (!room?.latestSnapshot) return reply.code(404).send({ ok: false, message: 'Hali slayd yuklanmagan' });
    reply.header('Content-Type', room.latestSnapshot.mime);
    reply.header('Cache-Control', 'no-store');
    return reply.send(room.latestSnapshot.data);
  });

  app.get<{ Params: { id: string } }>('/api/rooms/:id/legacy-state', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const record = await loadLiveRoom(req.params.id);
    if (!record || !mayJoinLiveRoom(user, record)) return reply.code(404).send({ok:false, message:'Xona topilmadi yoki hozir yopiq.'});

    await recordLiveAttendanceJoin(req.params.id, user.id, user.studentId ?? null, 'legacy_poll');
    await recordLiveAttendanceHeartbeat(req.params.id, user.id, user.studentId ?? null, 15, true);

    const [rm, msgs] = await Promise.all([
      query('SELECT id, title, status, mode FROM live_rooms WHERE id = $1', [req.params.id]),
      query(
        `SELECT m.id, m.channel_type, m.body, m.created_at, u.full_name AS sender_name
         FROM messages m JOIN users u ON u.id = m.sender_user_id
         WHERE m.room_id = $1 ORDER BY m.created_at DESC LIMIT 30`,
        [req.params.id]
      )
    ]);
    const room = sfuEngine.getRoom(req.params.id);
    return {
      ok: true,
      room: rm.rows[0] ?? null,
      hasSnapshot: Boolean(room?.latestSnapshot),
      snapshotAt: room?.latestSnapshot?.updatedAt ?? null,
      messages: msgs.rows.reverse(),
      note: 'Legacy rejim: audio/slayd yangilanishida 2–8 soniya kechikish bo‘lishi mumkin'
    };
  });

  app.post<{ Params: { id: string } }>('/api/rooms/:id/qa', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const record = await loadLiveRoom(req.params.id);
    if (!record || !mayJoinLiveRoom(user, record)) return reply.code(404).send({ok:false, message:'Xona topilmadi yoki hozir yopiq.'});
    if (!verifyCsrf(req, user)) return reply.code(403).send({ ok: false, message: 'CSRF xato' });
    const parsed = z.object({ body: z.string().min(1).max(1000), channel: z.enum(['room_chat', 'room_qa']).default('room_chat') }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, message: 'Xabar matni bo‘sh' });

    const ins = await query<{ id: number; created_at: Date }>(
      `INSERT INTO messages (room_id, sender_user_id, channel_type, body) VALUES ($1, $2, $3, $4) RETURNING id, created_at`,
      [req.params.id, user.id, parsed.data.channel, parsed.data.body.trim()]
    );
    const room = sfuEngine.getRoom(req.params.id);
    if (room) {
      sfuEngine.broadcastRoom(room, {
        type: 'chatMessage',
        id: ins.rows[0].id,
        channel: parsed.data.channel,
        senderName: user.fullName,
        body: parsed.data.body.trim(),
        createdAt: ins.rows[0].created_at.toISOString()
      });
    }
    return { ok: true, id: ins.rows[0].id };
  });

  // ---- Native WebSocket Signaling & SFU RPC ----
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });

  app.server.on('upgrade', async (req, socket, head) => {
    const basePrefix = config.basePath;
    const rawUrl = String(req.url || '/');
    const cleanPath = basePrefix && rawUrl.startsWith(basePrefix) ? rawUrl.slice(basePrefix.length) || '/' : rawUrl;
    if (!cleanPath.startsWith('/ws')) {
      socket.destroy();
      return;
    }

    // Parse cookies manually for WS upgrade auth
    const cookieHeader = String(req.headers.cookie || '');
    const cookies: Record<string, string> = {};
    for (const part of cookieHeader.split(';')) {
      const idx = part.indexOf('=');
      if (idx > 0) cookies[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    }
    const authUser = await loadAuthUser({ cookies, headers: req.headers } as never);
    if (!authUser) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req, authUser);
    });
  });

  wss.on('connection', (ws: WebSocket, _req: unknown, authUser: Awaited<ReturnType<typeof loadAuthUser>>) => {
    if (!authUser) {
      ws.close();
      return;
    }
    activeWsCount++;
    let joinedPeer: PeerState | null = null;
    const hbTimer = setInterval(() => {
      if (ws.readyState === 1) ws.ping();
    }, 20000);
    hbTimer.unref();

    ws.on('message', async (raw) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }

      const reqId = msg.reqId;
      const action = String(msg.action || '');
      const replyErr = (err: string) => sfuEngine.send(ws, { reqId, ok: false, error: err });
      const replyOk = (data: unknown = {}) => sfuEngine.send(ws, { reqId, ok: true, data });

      try {
        if (action === 'joinRoom') {
          const roomId = String(msg.roomId || '');
          const rMeta = await loadLiveRoom(roomId);
          if (!rMeta || !mayJoinLiveRoom(authUser, rMeta)) return replyErr('Xona topilmadi yoki hozir yopiq.');
          if (joinedPeer) return replyErr('Avval joriy xonadan chiqing.');
          const [avRes, rosterRes] = await Promise.all([
            query<{ av: string }>(
              `SELECT COALESCE(NULLIF(hp.avatar_url,''), NULLIF(u.avatar_path,''), '') AS av
               FROM users u LEFT JOIN hemis_profiles hp ON hp.user_id = u.id
               WHERE u.id = $1 LIMIT 1`,
              [authUser.id]
            ),
            query<{
              user_id: number; full_name: string; student_id_number: string | null;
              group_name: string | null; role: string; avatar_url: string;
            }>(
              `SELECT DISTINCT ON (u.id) u.id AS user_id, u.full_name, st.student_id_number, g.name AS group_name,
                      u.primary_role AS role,
                      COALESCE(NULLIF(hp.avatar_url,''), NULLIF(u.avatar_path,''), '') AS avatar_url
               FROM users u
               LEFT JOIN students st ON st.user_id = u.id
               LEFT JOIN groups g ON g.id = st.group_id
               LEFT JOIN hemis_profiles hp ON hp.user_id = u.id
               WHERE u.is_active = TRUE
                 AND (
                   u.id = $1
                   OR ($2::bigint IS NOT NULL AND st.group_id = $2)
                   OR ($2::bigint IS NULL AND $3::bigint IS NOT NULL AND st.group_id IN (
                     SELECT DISTINCT group_id FROM schedules WHERE subject_id = $3 AND is_active = TRUE
                   ))
                 )
               ORDER BY u.id, u.full_name ASC
               LIMIT 120`,
              [rMeta.host_user_id, rMeta.group_id, rMeta.subject_id]
            )
          ]);

          const room = await sfuEngine.getOrCreateRoom(roomId);
          const isHost = isLiveRoomHost(authUser, rMeta);
          const peerId = crypto.randomUUID();
          const requestedProfile = (String(msg.profile || 'standard') as MediaProfile);
          const profile: MediaProfile = MEDIA_PROFILES[requestedProfile] ? requestedProfile : 'standard';

          joinedPeer = {
            peerId,
            userId: authUser.id,
            fullName: authUser.fullName,
            avatarUrl: avRes.rows[0]?.av || '',
            role: authUser.primaryRole,
            isHost,
            roomId,
            ws,
            profile,
            micPermitted: true,
            cameraPermitted: isHost,
            handRaised: false,
            producers: new Map(),
            consumers: new Map()
          };
          room.peers.set(peerId, joinedPeer);
          if (isHost) {
            await markTeacherLiveActivity(roomId, true);
          }
          await recordLiveAttendanceJoin(roomId, authUser.id, authUser.studentId ?? null, 'webrtc');

          const iceServers = generateTurnCredentials(authUser.id);
          sfuEngine.broadcastRoom(room, { type: 'peerJoined', peerId, participants: sfuEngine.serializeParticipants(room) }, peerId);

          return replyOk({
            peerId,
            selfUserId: authUser.id,
            isHost,
            routerRtpCapabilities: room.router.rtpCapabilities,
            iceServers,
            hasSlide: Boolean(room.latestSnapshot && !room.latestSnapshot.isFallback),
            groupRoster: rosterRes.rows.map((r) => ({
              userId: Number(r.user_id),
              fullName: r.full_name,
              studentCode: r.student_id_number || '',
              groupName: r.group_name || '',
              role: r.role,
              isHost: Number(r.user_id) === rMeta.host_user_id,
              avatarUrl: r.avatar_url || ''
            })),
            participants: sfuEngine.serializeParticipants(room),
            stagePeerId: room.stage.peerId,
            existingProducers: sfuEngine.listRoomProducers(room, peerId),
            recommendedProfile: resourceEngine.getSnapshot().recommendedVideoProfile
          });
        }

        if (!joinedPeer) return replyErr('Avval xonaga kiring');
        const room = sfuEngine.getRoom(joinedPeer.roomId);
        if (!room) return replyErr('Xona faol emas');

        if (action === 'setRtpCapabilities') {
          joinedPeer.rtpCapabilities = msg.rtpCapabilities as PeerState['rtpCapabilities'];
          return replyOk();
        }

        if (action === 'createTransport') {
          const dir = msg.direction === 'send' ? 'send' : 'recv';
          const params = await sfuEngine.createWebRtcTransport(room, joinedPeer, dir);
          return replyOk(params);
        }

        if (action === 'connectTransport') {
          const t = msg.direction === 'send' ? joinedPeer.sendTransport : joinedPeer.recvTransport;
          if (!t) return replyErr('Transport topilmadi');
          await t.connect({ dtlsParameters: msg.dtlsParameters as never });
          return replyOk();
        }

        if (action === 'restartIce') {
          const t = msg.direction === 'send' ? joinedPeer.sendTransport : joinedPeer.recvTransport;
          if (!t) return replyErr('Transport topilmadi');
          const iceParameters = await t.restartIce();
          return replyOk({ iceParameters, iceServers: generateTurnCredentials(authUser.id) });
        }

        if (action === 'produce') {
          const mediaTag = String(msg.mediaTag || msg.kind || 'mic');
          if (!joinedPeer.isHost) {
            if (mediaTag === 'screen' || mediaTag === 'screen-audio') {
              return replyErr('Talaba ekran ulasha olmaydi');
            }
            if (msg.kind === 'audio' && !joinedPeer.micPermitted) return replyErr('Mikrofon ruxsati berilmagan');
            if (msg.kind === 'video' && !joinedPeer.cameraPermitted) return replyErr('Kamera ruxsati berilmagan');
          }
          if (!joinedPeer.sendTransport) return replyErr('Send transport ochilmagan');
          const producer = await joinedPeer.sendTransport.produce({
            kind: msg.kind as 'audio' | 'video',
            rtpParameters: msg.rtpParameters as never,
            appData: { mediaTag, peerId: joinedPeer.peerId, userId: joinedPeer.userId }
          });
          joinedPeer.producers.set(producer.id, producer);
          if (producer.kind === 'audio' && mediaTag === 'mic') {
            room.activeAudioProducers.set(producer.id, Date.now());
            await room.activeSpeakerObserver.addProducer({ producerId: producer.id }).catch(() => {});
            await room.audioLevelObserver.addProducer({ producerId: producer.id }).catch(() => {});
          }
          producer.on('transportclose', () => {
            room.activeAudioProducers.delete(producer.id);
            joinedPeer?.producers.delete(producer.id);
          });

          sfuEngine.broadcastRoom(
            room,
            {
              type: 'newProducer',
              ownerIsHost: joinedPeer.isHost,
              producerId: producer.id,
              peerId: joinedPeer.peerId,
              userId: joinedPeer.userId,
              fullName: joinedPeer.fullName,
              kind: producer.kind,
              mediaTag
            },
            joinedPeer.peerId
          );
          sfuEngine.broadcastRoom(room, { type: 'participantsUpdated', participants: sfuEngine.serializeParticipants(room) });
          return replyOk({ producerId: producer.id });
        }

        if (action === 'closeProducer') {
          const pid = String(msg.producerId || '');
          const pr = joinedPeer.producers.get(pid);
          if (pr) {
            room.activeAudioProducers.delete(pid);
            pr.close();
            joinedPeer.producers.delete(pid);
            sfuEngine.broadcastRoom(room, { type: 'producerClosed', producerId: pid }, joinedPeer.peerId);
            sfuEngine.broadcastRoom(room, { type: 'participantsUpdated', participants: sfuEngine.serializeParticipants(room) });
          }
          return replyOk();
        }

        if (action === 'releaseVideo') {
          const c = joinedPeer.consumers.get(String(msg.consumerId || ''));
          if (c?.kind === 'video') {
            joinedPeer.consumers.delete(c.id);
            c.close();
          }
          return replyOk();
        }

        if (action === 'consume') {
          const payload = await sfuEngine.consumeProducer(room, joinedPeer, String(msg.producerId || ''));
          if (!payload) return replyErr('Iste’mol qilib bo‘lmadi');
          return replyOk(payload);
        }

        if (action === 'resumeConsumer') {
          const c = joinedPeer.consumers.get(String(msg.consumerId || ''));
          if (c) {
            const shouldGateSilent =
              c.kind === 'audio' &&
              room.peers.size >= 2 &&
              !c.appData?.ownerIsHost &&
              !room.activeAudioProducers.has(c.producerId);
            if (!shouldGateSilent) {
              await c.resume();
              if (c.kind === 'video') {
                await c.requestKeyFrame().catch(() => {});
                setTimeout(() => { if (!c.closed) void c.requestKeyFrame().catch(() => {}); }, 350).unref();
              }
            }
          }
          return replyOk();
        }

        if (action === 'setProfile') {
          const p = String(msg.profile || 'standard') as MediaProfile;
          if (MEDIA_PROFILES[p]) {
            joinedPeer.profile = p;
            const cfg = MEDIA_PROFILES[p];
            if (joinedPeer.recvTransport) {
              await joinedPeer.recvTransport.setMaxOutgoingBitrate(cfg.maxBitrateBps).catch(() => {});
            }
            for (const c of joinedPeer.consumers.values()) {
              if (c.kind === 'video') {
                if (cfg.audioOnly) await c.pause().catch(() => {});
                else {
                  if (c.paused) await c.resume().catch(() => {});
                  if (c.type === 'simulcast') {
                    await c.setPreferredLayers({ spatialLayer: cfg.spatialLayer, temporalLayer: cfg.temporalLayer }).catch(() => {});
                  }
                  await c.requestKeyFrame().catch(() => {});
                }
              }
            }
          }
          return replyOk({ profile: joinedPeer.profile });
        }

        if (action === 'raiseHand') {
          joinedPeer.handRaised = Boolean(msg.raised);
          sfuEngine.broadcastRoom(room, { type: 'participantsUpdated', participants: sfuEngine.serializeParticipants(room) });
          return replyOk();
        }

        if (action === 'grantPermission' && joinedPeer.isHost) {
          const target = room.peers.get(String(msg.targetPeerId || ''));
          if (!target) return replyErr('Qatnashchi topilmadi');
          if (typeof msg.mic === 'boolean') target.micPermitted = msg.mic;
          if (typeof msg.camera === 'boolean') target.cameraPermitted = msg.camera;
          if (!target.micPermitted) {
            for (const pr of target.producers.values()) {
              if (pr.kind === 'audio') {
                pr.close();
                target.producers.delete(pr.id);
                sfuEngine.broadcastRoom(room, { type: 'producerClosed', producerId: pr.id });
              }
            }
          }
          if (!target.cameraPermitted) {
            for (const pr of target.producers.values()) {
              if (pr.kind === 'video') {
                pr.close();
                target.producers.delete(pr.id);
                sfuEngine.broadcastRoom(room, { type: 'producerClosed', producerId: pr.id });
              }
            }
          }
          sfuEngine.send(target.ws, {
            type: 'permissionChanged',
            micPermitted: target.micPermitted,
            cameraPermitted: target.cameraPermitted
          });
          sfuEngine.broadcastRoom(room, { type: 'participantsUpdated', participants: sfuEngine.serializeParticipants(room) });
          return replyOk();
        }

        if (action === 'muteAll' && joinedPeer.isHost) {
          for (const p of room.peers.values()) {
            if (p.isHost) continue;
            p.micPermitted = false;
            for (const pr of p.producers.values()) {
              if (pr.kind === 'audio') {
                pr.close();
                p.producers.delete(pr.id);
                sfuEngine.broadcastRoom(room, { type: 'producerClosed', producerId: pr.id });
              }
            }
            sfuEngine.send(p.ws, { type: 'permissionChanged', micPermitted: false, cameraPermitted: p.cameraPermitted });
          }
          sfuEngine.broadcastRoom(room, { type: 'participantsUpdated', participants: sfuEngine.serializeParticipants(room) });
          return replyOk();
        }

        if (action === 'chat') {
          const text = String(msg.body || '').trim().slice(0, 1000);
          const channel = msg.channel === 'room_qa' ? 'room_qa' : 'room_chat';
          if (text) {
            const ins = await query<{ id: number; created_at: Date }>(
              `INSERT INTO messages (room_id, sender_user_id, channel_type, body) VALUES ($1, $2, $3, $4) RETURNING id, created_at`,
              [joinedPeer.roomId, joinedPeer.userId, channel, text]
            );
            sfuEngine.broadcastRoom(room, {
              type: 'chatMessage',
              id: ins.rows[0].id,
              channel,
              senderName: joinedPeer.fullName,
              body: text,
              createdAt: ins.rows[0].created_at.toISOString()
            });
          }
          return replyOk();
        }

        if (action === 'heartbeat') {
          if (joinedPeer.isHost) {
            await markTeacherLiveActivity(joinedPeer.roomId, false);
          }
          await recordLiveAttendanceHeartbeat(joinedPeer.roomId, joinedPeer.userId, authUser.studentId ?? null, 30, Boolean(msg.activityAck));
          return replyOk({ pressure: resourceEngine.getSnapshot().pressure });
        }

        return replyErr(`Noma'lum buyruq: ${action}`);
      } catch (err) {
        return replyErr(err instanceof Error ? err.message : 'Signaling xatosi');
      }
    });

    ws.on('close', () => {
      activeWsCount = Math.max(0, activeWsCount - 1);
      clearInterval(hbTimer);
      if (joinedPeer) {
        sfuEngine.removePeer(joinedPeer.roomId, joinedPeer.peerId);
        void recordLiveAttendanceLeave(joinedPeer.roomId, joinedPeer.userId, authUser.studentId ?? null);
      }
    });
  });
}
