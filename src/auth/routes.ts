import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import { query } from '../db/pool.js';
import { authenticateWithHemis, getHemisPublicStats, syncHemisStudentEducationData, upsertHemisStudent } from '../hemis/hemis-client.js';
import { writeAuditLog } from '../security/audit.js';
import { decryptMfaSecret, encryptMfaSecret, generateTotpSecret, safeEqual, verifyPassword, verifyTotpCode } from '../security/crypto.js';
import { MFA_REQUIRED_ROLES } from '../security/rbac.js';
import {
  createUserSession,
  detectDeviceProfile,
  PROFILE_COOKIE,
  requireAuth,
  revokeCurrentSession,
  verifyCsrf
} from './session.js';

const loginSchema = z.object({
  login: z.string().min(1).max(120),
  password: z.string().min(1).max(200),
  otp: z.string().max(16).optional(),
  mode: z.enum(['lite', 'standard']).optional()
});

// In-memory sliding window per IP+login to complement DB account lockout
const ipAttempts = new Map<string, { count: number; resetAt: number }>();

function checkIpRate(key: string): boolean {
  const now = Date.now();
  const entry = ipAttempts.get(key);
  if (!entry || entry.resetAt <= now) {
    ipAttempts.set(key, { count: 1, resetAt: now + config.loginWindowSeconds * 1000 });
    return true;
  }
  entry.count++;
  return entry.count <= config.loginMaxAttempts * 3;
}

export async function registerAuthRoutes(app: FastifyInstance): Promise<void> {
  // Only validate the open page's account/role. This response contains no profile data.
  app.get('/api/auth/session-context', async (req, reply) => {
    reply.header('Cache-Control', 'no-store, private');
    const user = await requireAuth(req, reply);
    if (!user) return;
    const key = req.headers['x-v3-page-context'];
    const expected = user.csrfToken + ':' + user.primaryRole + ':' + user.actualRole;
    if (typeof key !== 'string' || !safeEqual(key, expected)) return reply.code(409).send();
    return reply.code(204).send();
  });

  app.get('/api/hemis/status', async () => {
    const stats = await getHemisPublicStats(false).catch(() => null);
    return {
      ok: Boolean(stats?.ok),
      enabled: config.hemisEnabled,
      portalUrl: config.hemisPortalUrl,
      university: stats?.profile ?? null,
      totals: stats?.totals ?? null
    };
  });

  app.post('/api/auth/hemis-login', async (req, reply) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ ok: false, message: 'Talaba ID va parolni to‘liq kiriting' });
    }
    const { login, password, mode } = parsed.data;
    if (!checkIpRate(`hemis:${req.ip}:${login.toLowerCase()}`)) {
      return reply.code(429).send({ ok: false, message: 'Juda ko‘p urinish. Keyinroq qayta urinib ko‘ring.' });
    }

    try {
      const { token, profile } = await authenticateWithHemis(login, password);
      const { userId, studentId, groupId } = await upsertHemisStudent(
        profile,
        req.ip,
        String(req.headers['user-agent'] || '')
      );

      const deviceProfile = mode ?? detectDeviceProfile(req);
      const { csrfToken } = await createUserSession(reply, req, {
        userId,
        mfaVerified: true,
        deviceProfile
      });

      // Sync subjects, timetable, and attendance immediately (non-blocking failure)
      const syncStats = await syncHemisStudentEducationData(token, userId, studentId, groupId).catch(() => ({
        subjectsSynced: 0,
        schedulesSynced: 0,
        attendanceSynced: 0
      }));

      await writeAuditLog({
        actorUserId: userId,
        action: 'HEMIS_LOGIN_SUCCESS',
        entityType: 'users',
        entityId: userId,
        ipAddress: req.ip,
        userAgent: String(req.headers['user-agent'] || ''),
        details: { studentIdNumber: profile.studentIdNumber, ...syncStats }
      });

      return {
        ok: true,
        csrfToken,
        deviceProfile,
        user: {
          id: userId,
          login: profile.studentIdNumber.toLowerCase(),
          fullName: profile.fullName,
          role: 'talaba',
          groupName: profile.groupName,
          facultyName: profile.facultyName
        },
        syncStats
      };
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode || 401;
      await writeAuditLog({
        action: 'HEMIS_LOGIN_FAILED',
        entityType: 'users',
        entityId: login,
        ipAddress: req.ip,
        userAgent: String(req.headers['user-agent'] || ''),
        details: { reason: err instanceof Error ? err.message : 'failed' }
      });
      return reply.code(status).send({
        ok: false,
        message: err instanceof Error ? err.message : 'HEMIS autentifikatsiyasida xatolik'
      });
    }
  });

  app.post('/api/auth/login', async (req, reply) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ ok: false, message: 'Login va parolni kiriting' });
    }
    const { login, password, otp, mode } = parsed.data;
    const cleanLogin = login.trim().toLowerCase();

    if (!checkIpRate(`local:${req.ip}:${cleanLogin}`)) {
      return reply.code(429).send({ ok: false, message: 'Juda ko‘p muvaffaqiyatsiz urinish.' });
    }

    const res = await query<{
      id: number;
      login: string;
      password_hash: string | null;
      full_name: string;
      primary_role: string;
      is_active: boolean;
      mfa_enabled: boolean;
      mfa_secret_enc: string | null;
      failed_login_count: number;
      locked_until: Date | null;
    }>(
      `SELECT id, login, password_hash, full_name, primary_role, is_active, mfa_enabled, mfa_secret_enc, failed_login_count, locked_until
       FROM users WHERE login = $1 LIMIT 1`,
      [cleanLogin]
    );

    const user = res.rows[0];
    if (!user || !user.is_active) {
      return reply.code(401).send({ ok: false, message: 'Login yoki parol noto‘g‘ri' });
    }

    if (user.locked_until && user.locked_until.getTime() > Date.now()) {
      return reply.code(423).send({ ok: false, message: 'Hisob vaqtincha bloklangan. Keyinroq urinib ko‘ring.' });
    }

    const okPw = await verifyPassword(user.password_hash, password);
    if (!okPw) {
      const nextCount = user.failed_login_count + 1;
      if (nextCount >= config.loginMaxAttempts) {
        await query(
          `UPDATE users SET failed_login_count = $1, locked_until = NOW() + ($2::int * INTERVAL '1 second') WHERE id = $3`,
          [nextCount, config.loginWindowSeconds, user.id]
        );
      } else {
        await query(
          `UPDATE users SET failed_login_count = $1, locked_until = NULL WHERE id = $2`,
          [nextCount, user.id]
        );
      }
      await writeAuditLog({
        actorUserId: user.id,
        action: 'LOCAL_LOGIN_FAILED',
        entityType: 'users',
        entityId: user.id,
        ipAddress: req.ip
      });
      return reply.code(401).send({ ok: false, message: 'Login yoki parol noto‘g‘ri' });
    }

    let mfaVerified = !user.mfa_enabled;
    if (user.mfa_enabled) {
      if (!otp) {
        return reply.code(403).send({ ok: false, mfaRequired: true, message: '2FA tasdiqlash kodi talab qilinadi' });
      }
      const secret = decryptMfaSecret(user.mfa_secret_enc || '');
      if (!verifyTotpCode(secret, otp)) {
        return reply.code(401).send({ ok: false, mfaRequired: true, message: '2FA kod noto‘g‘ri' });
      }
      mfaVerified = true;
    }

    await query(
      `UPDATE users SET failed_login_count = 0, locked_until = NULL, last_login_at = NOW(), updated_at = NOW() WHERE id = $1`,
      [user.id]
    );

    const deviceProfile = mode ?? detectDeviceProfile(req);
    const { csrfToken } = await createUserSession(reply, req, {
      userId: user.id,
      mfaVerified,
      deviceProfile
    });

    await writeAuditLog({
      actorUserId: user.id,
      action: 'LOCAL_LOGIN_SUCCESS',
      entityType: 'users',
      entityId: user.id,
      ipAddress: req.ip
    });

    return {
      ok: true,
      csrfToken,
      deviceProfile,
      mfaSetupRecommended: config.adminMfaRequired && MFA_REQUIRED_ROLES.has(user.primary_role) && !user.mfa_enabled,
      user: {
        id: user.id,
        login: user.login,
        fullName: user.full_name,
        role: user.primary_role
      }
    };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) {
      return reply.code(403).send({ ok: false, message: 'CSRF tekshiruvi muvaffaqiyatsiz' });
    }
    await revokeCurrentSession(req, reply);
    await writeAuditLog({ actorUserId: user.id, action: 'LOGOUT', entityType: 'users', entityId: user.id, ipAddress: req.ip });
    return { ok: true };
  });

  app.get('/api/auth/me', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const hp = await query(
      `SELECT student_id_number, faculty_name, specialty_name, group_name, course_label, education_form, academic_status, avatar_url, last_synced_at
       FROM hemis_profiles WHERE user_id = $1 LIMIT 1`,
      [user.id]
    );
    return {
      ok: true,
      user: {
        id: user.id,
        login: user.login,
        fullName: user.fullName,
        role: user.primaryRole,
        authSource: user.authSource,
        mfaEnabled: user.mfaEnabled,
        deviceProfile: user.deviceProfile,
        studentId: user.studentId,
        teacherId: user.teacherId,
        groupId: user.groupId,
        facultyId: user.facultyId,
        permissions: [...user.permissions],
        hemisProfile: hp.rows[0] ?? null
      },
      csrfToken: user.csrfToken
    };
  });

  app.post('/api/auth/mode', async (req, reply) => {
    const body = z.object({ mode: z.enum(['lite', 'standard']) }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ ok: false, message: 'Noto‘g‘ri rejim' });
    const secure = config.isProd && config.publicBaseUrl.startsWith('https://');
    reply.setCookie(PROFILE_COOKIE, body.data.mode, {
      path: '/',
      httpOnly: false,
      secure,
      sameSite: 'lax',
      maxAge: 30 * 86400
    });
    return { ok: true, mode: body.data.mode };
  });

  app.post('/api/auth/mfa/setup', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send({ ok: false, message: 'CSRF xato' });

    const secret = generateTotpSecret();
    const enc = encryptMfaSecret(secret);
    await query('UPDATE users SET mfa_secret_enc = $1, updated_at = NOW() WHERE id = $2', [enc, user.id]);
    const otpauthUrl = `otpauth://totp/${encodeURIComponent('Masofaviy3:' + user.login)}?secret=${encodeURIComponent(secret)}&issuer=Masofaviy3&digits=6&period=30`;
    return { ok: true, secret, otpauthUrl };
  });

  app.post('/api/auth/mfa/enable', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    if (!verifyCsrf(req, user)) return reply.code(403).send({ ok: false, message: 'CSRF xato' });
    const parsed = z.object({ code: z.string().regex(/^\d{6}$/) }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, message: '6 xonali kod kiriting' });

    const r = await query<{ mfa_secret_enc: string | null }>('SELECT mfa_secret_enc FROM users WHERE id = $1', [user.id]);
    const enc = r.rows[0]?.mfa_secret_enc;
    if (!enc) return reply.code(400).send({ ok: false, message: 'Avval MFA kalitini yarating' });
    const secret = decryptMfaSecret(enc);
    if (!verifyTotpCode(secret, parsed.data.code)) {
      return reply.code(400).send({ ok: false, message: 'Tasdiqlash kodi noto‘g‘ri' });
    }
    await query('UPDATE users SET mfa_enabled = TRUE, updated_at = NOW() WHERE id = $1', [user.id]);
    await query('UPDATE user_sessions SET mfa_verified = TRUE WHERE id = $1', [user.sessionId]);
    await writeAuditLog({ actorUserId: user.id, action: 'MFA_ENABLED', entityType: 'users', entityId: user.id, ipAddress: req.ip });
    return { ok: true };
  });
}
