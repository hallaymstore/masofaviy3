import { query } from '../db/pool.js';
import type { LiveRoomAccess } from './room-window.js';
export interface LiveRoomRecord extends LiveRoomAccess {
  id: string;
  title: string;
  room_code: string;
  subject_id: number | null;
  host_name: string;
}
export async function loadLiveRoom(id: string): Promise<LiveRoomRecord | undefined> {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) return;
  const result = await query<LiveRoomRecord>(
    `SELECT lr.id, lr.title, lr.room_code, lr.status, lr.host_user_id, lr.group_id, lr.schedule_id,
            lr.subject_id, u.full_name AS host_name, l.scheduled_start_at, l.scheduled_end_at
       FROM live_rooms lr JOIN users u ON u.id=lr.host_user_id
       LEFT JOIN lessons l ON l.id=lr.lesson_id
       WHERE lr.id=$1 LIMIT 1`, [id]
  );
  return result.rows[0];
}
