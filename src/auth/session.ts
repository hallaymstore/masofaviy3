import crypto from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config.js';
import { query, withTransaction } from '../db/pool.js';
import { computeCsrfToken, randomToken, safeEqual, sha256Hex } from '../security/crypto.js';
import { ALL_ROLES, getRolePermissions, getUserPermissions } from '../security/rbac.js';
import { mayPreviewRole, readRolePreview } from './role-preview.js';

export const SESSION_COOKIE = 'm3_session';
export const CSRF_COOKIE = 'm3_csrf';
export const PROFILE_COOKIE = 'm3_profile';
export const VIEW_ROLE_COOKIE = 'm3_view_role';
const PREVIEW_ROLES = new Set<string>(ALL_ROLES.map(({ code }) => code));

function disableAuthCaching(reply: FastifyReply): void {
  reply.header('Cache-Control', 'no-store, private');
  reply.header('Pragma', 'no-cache');
}

export interface AuthUser {
  id: number;
  login: string;
  fullName: string;
  primaryRole: string;
  actualRole: string;
  isPreviewRole: boolean;
  authSource: string;
  mfaEnabled: boolean;
  mfaVerified: boolean;
  sessionId: string;
  csrfSecret: string;
  csrfToken: string;
  deviceProfile: 'lite' | 'standard';
  studentId?: number | null;
  teacherId?: number | null;
  groupId?: number | null;
  facultyId?: number | null;
  permissions: Set<string>;
}

declare module 'fastify' {
  interface FastifyRequest {
    authUser?: AuthUser;
  }
}

export function detectDeviceProfile(req: FastifyRequest): 'lite' | 'standard' {
  const qMode = String((req.query as Record<string, unknown>)?.mode || '').toLowerCase();
  if (qMode === 'lite' || qMode === 'standard') return qMode;

  const bMode = String((req.body as Record<string, unknown> | undefined)?.mode || '').toLowerCase();
  if (bMode === 'lite' || bMode === 'standard') return bMode;

  const cookieProfile = req.cookies?.[PROFILE_COOKIE];
  if (cookieProfile === 'lite' || cookieProfile === 'standard') return cookieProfile;

  const ua = String(req.headers['user-agent'] || '').toLowerCase();
  // Android 4.x / 5.x / Opera Mini / UC Browser / older mobile or low-end indicators -> lite
  if (
    /android\s*[1-6]\.|opera mini|ucbrowser|blackberry|windows phone|symbian|series40|midp|msie\s*[6-9]|trident\/[45]/i.test(ua)
  ) {
    return 'lite';
  }
  const saveData = String(req.headers['save-data'] || '').toLowerCase() === 'on';
  const deviceMem = Number(req.headers['device-memory'] || 0);
  if (saveData || (deviceMem > 0 && deviceMem <= 1)) {
    return 'lite';
  }
  return 'standard';
}

export async function createUserSession(
  reply: FastifyReply,
  req: FastifyRequest,
  params: { userId: number; mfaVerified: boolean; deviceProfile?: 'lite' | 'standard' }
): Promise<{ sessionId: string; csrfToken: string }> {
  const sessionId = crypto.randomUUID();
  const rawToken = randomToken(32);
  const tokenHash = sha256Hex(rawToken);
  const csrfSecret = randomToken(24);
  const csrfToken = computeCsrfToken(rawToken, csrfSecret);
  const profile = params.deviceProfile ?? detectDeviceProfile(req);

  const previousToken = req.cookies?.[SESSION_COOKIE];
  await withTransaction(async (client) => {
    if (previousToken) {
      await client.query('UPDATE user_sessions SET revoked_at = NOW() WHERE token_hash = $1 AND revoked_at IS NULL', [sha256Hex(previousToken)]);
    }
    await client.query(
      `INSERT INTO user_sessions (id, user_id, token_hash, csrf_secret, ip_address, user_agent, device_profile, mfa_verified, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW() + ($9 || ' seconds')::interval)`,
      [
        sessionId,
        params.userId,
        tokenHash,
        csrfSecret,
        (req.ip || '').slice(0, 64),
        String(req.headers['user-agent'] || '').slice(0, 256),
        profile,
        params.mfaVerified,
        config.sessionTtlSeconds
      ]
    );
  });
  disableAuthCaching(reply);
  reply.clearCookie(VIEW_ROLE_COOKIE, { path: '/' });

  const secure = config.isProd && config.publicBaseUrl.startsWith('https://');
  reply.setCookie(SESSION_COOKIE, rawToken, {
    path: '/',
    httpOnly: true,
    secure,
    sameSite: 'lax',
    maxAge: config.sessionTtlSeconds
  });
  reply.setCookie(CSRF_COOKIE, csrfToken, {
    path: '/',
    httpOnly: false,
    secure,
    sameSite: 'lax',
    maxAge: config.sessionTtlSeconds
  });

  return { sessionId, csrfToken };
}

export async function revokeCurrentSession(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const rawToken = req.cookies?.[SESSION_COOKIE];
  if (rawToken) {
    await query('UPDATE user_sessions SET revoked_at = NOW() WHERE token_hash = $1 AND revoked_at IS NULL', [sha256Hex(rawToken)]);
  }
  reply.clearCookie(SESSION_COOKIE, { path: '/' });
  reply.clearCookie(CSRF_COOKIE, { path: '/' });
  reply.clearCookie(VIEW_ROLE_COOKIE, { path: '/' });
}

export async function loadAuthUser(req: FastifyRequest): Promise<AuthUser | null> {
  const rawToken = req.cookies?.[SESSION_COOKIE];
  if (!rawToken) return null;

  const res = await query<{
    session_id: string;
    csrf_secret: string;
    mfa_verified: boolean;
    device_profile: 'lite' | 'standard';
    user_id: number;
    login: string;
    full_name: string;
    primary_role: string;
    auth_source: string;
    mfa_enabled: boolean;
    is_active: boolean;
    scope_faculty_id: number | null;
    student_id: number | null;
    group_id: number | null;
    student_faculty_id: number | null;
    teacher_id: number | null;
    teacher_faculty_id: number | null;
  }>(
    `SELECT
       s.id AS session_id, s.csrf_secret, s.mfa_verified, s.device_profile,
       u.id AS user_id, u.login, u.full_name, u.primary_role, u.auth_source, u.mfa_enabled, u.is_active, u.scope_faculty_id,
       st.id AS student_id, st.group_id, st.faculty_id AS student_faculty_id,
       tc.id AS teacher_id, tc.faculty_id AS teacher_faculty_id
     FROM user_sessions s
     JOIN users u ON u.id = s.user_id
     LEFT JOIN students st ON st.user_id = u.id
     LEFT JOIN teachers tc ON tc.user_id = u.id
     WHERE s.token_hash = $1
       AND s.revoked_at IS NULL
       AND s.expires_at > NOW()
     LIMIT 1`,
    [sha256Hex(rawToken)]
  );

  const row = res.rows[0];
  if (!row || !row.is_active) return null;

  // Update heartbeat asynchronously (throttled in SQL by > 30s)
  query(
    `UPDATE user_sessions SET last_seen_at = NOW() WHERE id = $1 AND last_seen_at < NOW() - INTERVAL '30 seconds'`,
    [row.session_id]
  ).catch(() => {});

  const realPermissions = await getUserPermissions(row.user_id, row.primary_role);
  const csrfToken = computeCsrfToken(rawToken, row.csrf_secret);

  const requestedViewRole = mayPreviewRole(row.primary_role, realPermissions.has('panel.switch'))
    ? readRolePreview(String(req.cookies?.[VIEW_ROLE_COOKIE] || ''), row.session_id, row.csrf_secret, PREVIEW_ROLES)
    : null;
  const effectiveRole = requestedViewRole === 'superadmin' && row.primary_role !== 'superadmin' ? row.primary_role : requestedViewRole ?? row.primary_role;
  const canSwitch = effectiveRole !== row.primary_role;
  const permissions = canSwitch ? await getRolePermissions(effectiveRole) : realPermissions;

  const qMode = String((req.query as Record<string, unknown>)?.mode || '').toLowerCase();
  const cookieProfile = req.cookies?.[PROFILE_COOKIE];
  const requestedProfile: 'lite' | 'standard' | null =
    qMode === 'lite' || qMode === 'standard'
      ? qMode
      : cookieProfile === 'lite' || cookieProfile === 'standard'
      ? cookieProfile
      : null;
  const effectiveDeviceProfile: 'lite' | 'standard' = requestedProfile ?? row.device_profile;
  if (requestedProfile && requestedProfile !== row.device_profile) {
    query(`UPDATE user_sessions SET device_profile = $1 WHERE id = $2`, [requestedProfile, row.session_id]).catch(() => {});
  }

  return {
    id: row.user_id,
    login: row.login,
    fullName: row.full_name,
    primaryRole: effectiveRole,
    actualRole: row.primary_role,
    isPreviewRole: Boolean(canSwitch),
    authSource: row.auth_source,
    mfaEnabled: row.mfa_enabled,
    mfaVerified: row.mfa_verified,
    sessionId: row.session_id,
    csrfSecret: row.csrf_secret,
    csrfToken,
    deviceProfile: effectiveDeviceProfile,
    studentId: !canSwitch && effectiveRole === 'talaba' ? row.student_id : null,
    teacherId: !canSwitch && effectiveRole === 'oqituvchi' ? row.teacher_id : null,
    groupId: !canSwitch && effectiveRole === 'talaba' ? row.group_id : null,
    facultyId: canSwitch ? null : row.scope_faculty_id ?? (effectiveRole === 'talaba' ? row.student_faculty_id : effectiveRole === 'oqituvchi' ? row.teacher_faculty_id : null),
    permissions
  };
}

export function verifyCsrf(req: FastifyRequest, user: AuthUser): boolean {
  const bodyToken = (req.body as Record<string, unknown> | undefined)?._csrf;
  const headerToken = req.headers['x-csrf-token'];
  const supplied = String(headerToken || bodyToken || '').trim();
  if (!supplied) return false;
  return safeEqual(supplied, user.csrfToken);
}

export async function requireAuth(req: FastifyRequest, reply: FastifyReply): Promise<AuthUser | undefined> {
  disableAuthCaching(reply);
  const user = await loadAuthUser(req);
  if (!user) {
    if (String(req.headers.accept || '').includes('application/json') || req.url.startsWith('/api/')) {
      reply.code(401).send({ ok: false, message: 'Avtorizatsiya talab qilinadi' });
    } else {
      reply.redirect(`${config.basePath}/login`);
    }
    return undefined;
  }
  // Preview is a UI inspection context, never a delegated write identity.
  const route = req.url.split('?')[0];
  const previewExit = route === config.basePath + '/auth/switch-view-role'
    || route === config.basePath + '/auth/logout-form'
    || route === config.basePath + '/api/auth/logout';
  if (user.isPreviewRole && !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !previewExit) {
    reply.code(403).send({ ok: false, message: 'Sinov kabinetida ma’lumotlarni o‘zgartirish taqiqlangan.' });
    return undefined;
  }
  req.authUser = user;
  return user;
}

export function requirePermission(perm: string) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    const user = req.authUser ?? (await requireAuth(req, reply));
    if (!user) return reply;
    if (!user.permissions.has(perm)) {
      return reply.code(403).send({ ok: false, message: 'Ushbu amal uchun ruxsat yo‘q' });
    }
  };
}
