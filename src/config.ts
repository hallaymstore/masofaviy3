import 'dotenv/config';

const num = (v: string | undefined, fallback: number, min = 0, max = Number.MAX_SAFE_INTEGER): number => {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
};

const isProd = process.env.NODE_ENV === 'production';

function requireSecret(names: string | string[], devFallback: string): string {
  const list = Array.isArray(names) ? names : [names];
  for (const name of list) {
    const val = String(process.env[name] || '').trim();
    if (val.length >= 32) return val;
  }
  if (isProd) {
    throw new Error(`[config] ${list[0]} must be set and at least 32 characters in production`);
  }
  return devFallback;
}

export const config = {
  nodeEnv: process.env.NODE_ENV || 'development',
  isProd,
  appName: process.env.APP_NAME || 'HALLAYM EDU — MASOFAVIY 3',
  institutionName: process.env.INSTITUTION_NAME || 'Qarshi davlat texnika universiteti',
  institutionShort: process.env.INSTITUTION_SHORT || 'QarDTU',

  host: process.env.HOST || '127.0.0.1',
  port: num(process.env.PORT, 3200, 1024, 65535),
  basePath: (() => {
    const raw = String(process.env.BASE_PATH || '').trim().replace(/\/+$/, '');
    if (!raw || raw === '/') return '';
    return raw.startsWith('/') ? raw : `/${raw}`;
  })(),
  publicBaseUrl: String(process.env.PUBLIC_BASE_URL || process.env.PUBLIC_URL || 'http://127.0.0.1:3200').replace(/\/+$/, ''),
  allowedOrigins: String(process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),

  databaseUrl: String(
    process.env.DATABASE_URL || 'postgresql://masofaviy3:masofaviy3_dev@127.0.0.1:5432/masofaviy3'
  ),
  dbSchema: (() => {
    const s = String(process.env.DB_SCHEMA || '').trim();
    return /^[a-z_][a-z0-9_]*$/i.test(s) ? s : '';
  })(),
  pgPoolMax: num(process.env.PG_POOL_MAX, 12, 2, 40),
  pgIdleTimeoutMs: num(process.env.PG_IDLE_TIMEOUT_MS, 30000, 1000, 300000),
  pgStatementTimeoutMs: num(process.env.PG_STATEMENT_TIMEOUT_MS, 10000, 1000, 120000),

  sessionSecret: requireSecret('SESSION_SECRET', 'dev-session-secret-not-for-production-use-0001'),
  csrfSecret: requireSecret(['CSRF_SECRET', 'SESSION_SECRET'], 'dev-csrf-secret-not-for-production-use-0002'),
  totpEncryptionKey: requireSecret(['TOTP_ENCRYPTION_KEY', 'DATA_ENCRYPTION_KEY'], 'dev-totp-secret-not-for-production-use-0003'),
  sessionTtlSeconds: num(process.env.SESSION_TTL_SECONDS, 43200, 300, 604800),
  adminMfaRequired: process.env.ADMIN_MFA_REQUIRED !== 'false',
  loginMaxAttempts: num(process.env.LOGIN_MAX_ATTEMPTS, 7, 3, 50),
  loginWindowSeconds: num(process.env.LOGIN_WINDOW_SECONDS, 900, 60, 86400),

  bootstrapAdminLogin: String(process.env.BOOTSTRAP_ADMIN_LOGIN || process.env.ADMIN_USERNAME || '').trim(),
  bootstrapAdminPassword: String(process.env.BOOTSTRAP_ADMIN_PASSWORD || process.env.ADMIN_PASSWORD || '').trim(),

  hemisEnabled: process.env.HEMIS_ENABLED !== 'false',
  hemisApiUrl: String(process.env.HEMIS_API_URL || 'https://student.kstu.uz/rest/v1').replace(/\/+$/, ''),
  hemisPortalUrl: String(process.env.HEMIS_PORTAL_URL || 'https://student.kstu.uz').replace(/\/+$/, ''),
  hemisAdminToken: String(process.env.HEMIS_ADMIN_TOKEN || '').trim(),
  hemisTimeoutMs: num(process.env.HEMIS_TIMEOUT_MS, 12000, 2000, 30000),

  sfuEnabled: process.env.SFU_ENABLED !== 'false',
  sfuWorkers: num(process.env.SFU_WORKERS, 1, 1, 8),
  sfuRtcListenIp: process.env.SFU_RTC_LISTEN_IP || '0.0.0.0',
  sfuAnnouncedIp: String(process.env.SFU_ANNOUNCED_IP || '').trim(),
  sfuRtcMinPort: num(process.env.SFU_RTC_MIN_PORT, 52000, 10000, 65000),
  sfuRtcMaxPort: num(process.env.SFU_RTC_MAX_PORT, 52099, 10000, 65535),
  sfuEnableTcp: process.env.SFU_ENABLE_TCP !== 'false',
  sfuMaxPeersPerRoom: num(process.env.SFU_MAX_PEERS_PER_ROOM, 100, 2, 500),
  sfuMaxActiveRooms: num(process.env.SFU_MAX_ACTIVE_ROOMS, 30, 1, 200),
  sfuMaxTotalPeers: num(process.env.SFU_MAX_TOTAL_PEERS, 1000, 10, 5000),
  sfuEgressBudgetMbps: num(process.env.SFU_EGRESS_BUDGET_MBPS, 450, 20, 10000),

  stunUrls: String(process.env.STUN_URLS || 'stun:213.230.97.12:3478')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  turnUrls: String(process.env.TURN_URLS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  turnSharedSecret: String(process.env.TURN_SHARED_SECRET || '').trim(),
  turnCredentialTtl: num(process.env.TURN_CREDENTIAL_TTL, 3600, 60, 86400),

  storageRoot: process.env.STORAGE_ROOT || '/tmp/masofaviy3-storage',
  logDir: process.env.LOG_DIR || '/tmp/masofaviy3-logs',
  backupDir: process.env.BACKUP_DIR || '/tmp/masofaviy3-backups',
  maxUploadMb: num(process.env.MAX_UPLOAD_MB, 100, 1, 1024),
  diskQuotaGb: num(process.env.DISK_QUOTA_GB, 20, 1, 500),
  diskWarnPercent: num(process.env.DISK_WARN_PERCENT, 80, 50, 95),
  diskCriticalPercent: num(process.env.DISK_CRITICAL_PERCENT, 92, 60, 99),
  recordingRetentionDays: num(process.env.RECORDING_RETENTION_DAYS, 90, 7, 3650),
  ffmpegPath: process.env.FFMPEG_PATH || '/usr/bin/ffmpeg',
  ffmpegMaxConcurrent: num(process.env.FFMPEG_MAX_CONCURRENT, 1, 1, 4),

  utcOffsetMinutes: num(process.env.APP_UTC_OFFSET_MINUTES, 300, -720, 840),
  lateAfterMinutes: num(process.env.LATE_AFTER_MINUTES, 10, 0, 120),
  attendanceMinPercent: num(process.env.ATTENDANCE_MIN_PERCENT, 70, 1, 100),
  attendancePingSeconds: num(process.env.ATTENDANCE_PING_SECONDS, 30, 10, 300),

  telegramPollingEnabled: process.env.TELEGRAM_POLLING_ENABLED !== 'false',
  telegramBotToken: String(process.env.TELEGRAM_BOT_TOKEN || '').trim(),
  telegramBotUsername: String(process.env.TELEGRAM_BOT_USERNAME || 'hallaymedubot').replace(/^@/, '').trim(),

  // Gemini key must remain server-side; never expose it to browser assets.
  geminiApiKey: String(process.env.GEMINI_API_KEY || '').trim(),
  geminiModel: String(process.env.GEMINI_MODEL || 'gemini-3.8-flash').trim(),
  geminiTimeoutMs: num(process.env.GEMINI_TIMEOUT_MS, 90000, 5000, 180000)
};
