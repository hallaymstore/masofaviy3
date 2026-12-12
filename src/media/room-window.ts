import type { AuthUser } from '../auth/session.js';
export type LiveActor = Pick<AuthUser, 'id' | 'primaryRole' | 'actualRole' | 'groupId' | 'isPreviewRole' | 'permissions'>;
type Id = number | string;
export interface LiveRoomAccess {
  host_user_id: Id;
  group_id: Id | null;
  schedule_id: Id | null;
  status: string;
  scheduled_start_at?: Date | string | null;
  scheduled_end_at?: Date | string | null;
}
export function liveScope(user: LiveActor) {
  if (user.isPreviewRole || user.primaryRole !== user.actualRole) return { group: null, all: false, userId: null };
  const group = user.primaryRole === 'talaba' && Number.isSafeInteger(user.groupId) && Number(user.groupId) > 0 ? user.groupId ?? null : null;
  return { group, all: ['admin','superadmin'].includes(user.actualRole) && user.permissions.has('admin.dashboard'), userId: user.id };
}
export function isLiveRoomHost(user: LiveActor, room: Pick<LiveRoomAccess, 'host_user_id'>): boolean {
  const id = liveScope(user).userId;
  return id !== null && String(id) === String(room.host_user_id);
}
export function maySeeLiveRoom(user: LiveActor, room: LiveRoomAccess): boolean {
  const scope = liveScope(user);
  return scope.all || isLiveRoomHost(user,room) ||
    (scope.group !== null && room.group_id !== null && String(scope.group) === String(room.group_id));
}
export type LivePhase = 'waiting' | 'ready' | 'active' | 'ended' | 'unavailable';
export function livePhase(room: LiveRoomAccess, now = Date.now()): LivePhase {
  if (room.status === 'ended') return 'ended';
  if (!['active','waiting'].includes(room.status)) return 'unavailable';
  if (room.schedule_id === null) return room.status === 'active' ? 'active' : 'waiting';
  const start = room.scheduled_start_at ? new Date(room.scheduled_start_at).getTime() : NaN;
  const end = room.scheduled_end_at ? new Date(room.scheduled_end_at).getTime() : NaN;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return 'unavailable';
  if (now < start) return 'waiting';
  if (now >= end) return 'ended';
  return room.status === 'active' ? 'active' : 'ready';
}
export function mayJoinLiveRoom(user: LiveActor, room: LiveRoomAccess, now = Date.now()): boolean {
  if (!maySeeLiveRoom(user, room)) return false;
  const phase = livePhase(room, now);
  return phase === 'active' || (phase === 'ready' && isLiveRoomHost(user, room));
}
