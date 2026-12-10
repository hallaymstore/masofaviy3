import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import path from 'node:path';
import { Transform } from 'node:stream';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance } from 'fastify';
import { requireAuth } from '../auth/session.js';
import { config } from '../config.js';
import { query } from '../db/pool.js';

const FILE_CATEGORIES = ['assignment', 'submission', 'library', 'recording', 'avatar', 'import', 'presentation', 'other'] as const;
type FileCategory = typeof FILE_CATEGORIES[number];

type StoredFile = {
  id: string;
  uploader_user_id: number | null;
  category: FileCategory;
  original_name: string;
  stored_name: string;
  storage_path: string;
  mime_type: string;
  size_bytes: string;
  sha256: string;
  access_scope: 'public' | 'authenticated' | 'course' | 'private';
};

function safeOriginalName(value: string): string {
  const name = String(value || 'fayl').replace(/[\u0000-\u001f\u007f]/g, '').replace(/[\\/]/g, '_').trim();
  return (name || 'fayl').slice(0, 240);
}

function normalizedMimeType(value: string): string {
  const raw = String(value || '').split(';')[0].trim().toLowerCase();
  const allowed = new Set([
    'application/pdf', 'application/zip', 'application/octet-stream',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/msword', 'application/vnd.ms-excel', 'application/vnd.ms-powerpoint',
    'text/plain', 'text/csv', 'image/jpeg', 'image/png', 'image/gif', 'image/webp',
    'audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/webm',
    'video/mp4', 'video/webm', 'video/ogg'
  ]);
  return allowed.has(raw) ? raw : 'application/octet-stream';
}

function httpError(message: string, statusCode: number): Error & { statusCode: number } {
  return Object.assign(new Error(message), { statusCode });
}

export async function saveUploadedStream(params: {
  stream: Readable;
  originalName: string;
  mimeType: string;
  category: FileCategory;
  uploaderUserId: number;
}): Promise<{ fileId: string; originalName: string; storedName: string; sizeBytes: number; mimeType: string }> {
  if (!FILE_CATEGORIES.includes(params.category)) throw httpError('Fayl kategoriyasi noto‘g‘ri', 400);

  const originalName = safeOriginalName(params.originalName);
  const mimeType = normalizedMimeType(params.mimeType);
  const fileId = crypto.randomUUID();
  const ext = path.extname(originalName).toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 12);
  const storedName = fileId + ext;
  const month = new Date().toISOString().slice(0, 7);
  const relativePath = path.posix.join(params.category, month, storedName);
  const absolutePath = path.resolve(config.storageRoot, ...relativePath.split('/'));
  const root = path.resolve(config.storageRoot) + path.sep;
  if (!absolutePath.startsWith(root)) throw httpError('Saqlash yo‘li noto‘g‘ri', 400);

  const quota = await getStorageQuotaStatus();
  const maxUploadBytes = config.maxUploadMb * 1024 * 1024;
  const remainingQuotaBytes = Math.max(0, quota.freeBytes);
  const allowedBytes = Math.min(maxUploadBytes, remainingQuotaBytes);
  if (allowedBytes <= 0) throw httpError('Fayl xotirasi kvotasi to‘lgan', 507);

  await fs.mkdir(path.dirname(absolutePath), { recursive: true });
  const hash = crypto.createHash('sha256');
  let sizeBytes = 0;
  const meter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      sizeBytes += chunk.length;
      if (sizeBytes > allowedBytes) {
        const message = remainingQuotaBytes < maxUploadBytes
          ? 'Fayl kvotasi yetarli emas'
          : 'Fayl hajmi ' + config.maxUploadMb + ' MB limitdan oshdi';
        callback(httpError(message, 413));
        return;
      }
      hash.update(chunk);
      callback(null, chunk);
    }
  });

  try {
    await pipeline(params.stream, meter, createWriteStream(absolutePath, { flags: 'wx', mode: 0o600 }));
    const sha256 = hash.digest('hex');
    await query(
      'INSERT INTO files (id, uploader_user_id, category, original_name, stored_name, storage_path, mime_type, size_bytes, sha256, access_scope) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, \'authenticated\')',
      [fileId, params.uploaderUserId, params.category, originalName, storedName, relativePath, mimeType, sizeBytes, sha256]
    );
    return { fileId, originalName, storedName, sizeBytes, mimeType };
  } catch (error) {
    await fs.unlink(absolutePath).catch(() => {});
    throw error;
  }
}

export async function getStorageQuotaStatus(): Promise<{
  quotaGb: number;
  usedBytes: number;
  freeBytes: number;
  usedGb: number;
  freeGb: number;
  usedPercent: number;
  warning: boolean;
  critical: boolean;
}> {
  const res = await query<{ used_bytes: string }>(
    'SELECT COALESCE(SUM(size_bytes), 0)::text AS used_bytes FROM files'
  );
  const quotaBytes = Math.max(1, config.diskQuotaGb) * 1024 * 1024 * 1024;
  const usedBytes = Math.max(0, Number(res.rows[0]?.used_bytes || 0));
  const freeBytes = Math.max(0, quotaBytes - usedBytes);
  const usedPercent = Math.min(100, Math.round((usedBytes / quotaBytes) * 100));
  return {
    quotaGb: config.diskQuotaGb,
    usedBytes,
    freeBytes,
    usedGb: Number((usedBytes / (1024 ** 3)).toFixed(2)),
    freeGb: Number((freeBytes / (1024 ** 3)).toFixed(2)),
    usedPercent,
    warning: usedPercent >= config.diskWarnPercent,
    critical: usedPercent >= config.diskCriticalPercent
  };
}

export async function getStoredFile(fileId: string): Promise<StoredFile | null> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(fileId)) return null;
  const res = await query<StoredFile>(
    'SELECT id, uploader_user_id, category, original_name, stored_name, storage_path, mime_type, size_bytes::text, sha256, access_scope FROM files WHERE id = $1 LIMIT 1',
    [fileId]
  );
  return res.rows[0] || null;
}

type FileActor = {
  id: number; primaryRole: string; actualRole: string; isPreviewRole: boolean;
  groupId?: number | null; facultyId?: number | null;
  permissions: ReadonlySet<string>;
};

export async function canAccessStoredFile(user: FileActor, file: StoredFile): Promise<boolean> {
  if (user.isPreviewRole || user.actualRole !== user.primaryRole) return false;
  const role = user.primaryRole;
  if (Number(file.uploader_user_id) === Number(user.id) && Number(user.id) > 0) return true;
  if (['admin', 'superadmin'].includes(role) && user.permissions.has('users.manage')) return true;
  if (file.access_scope === 'private') return false;

  const related = async (sql: string, args: unknown[]) => {
    const res = await query<{ allowed: boolean }>('SELECT EXISTS (' + sql + ') AS allowed', args);
    return res.rows[0]?.allowed === true;
  };

  if (file.category === 'submission') {
    if (role === 'oqituvchi' && user.permissions.has('grades.manage')) {
      return related(`SELECT 1 FROM submissions s JOIN assignments a ON a.id = s.assignment_id
        WHERE s.file_id = $1 AND a.teacher_user_id = $2`, [file.id, user.id]);
    }
    if (['dekan', 'dekan_orinbosari'].includes(role) && user.facultyId && user.permissions.has('attendance.manage')) {
      return related(`SELECT 1 FROM student_requests r JOIN students st ON st.user_id = r.user_id
        JOIN groups g ON g.id = st.group_id WHERE r.file_id = $1 AND g.faculty_id = $2`, [file.id, user.facultyId]);
    }
    return false;
  }
  if (file.category === 'assignment') {
    if (role === 'oqituvchi' && user.permissions.has('grades.manage')) {
      return related('SELECT 1 FROM assignments WHERE attachment_file_id = $1 AND teacher_user_id = $2', [file.id, user.id]);
    }
    if (role === 'talaba' && user.groupId && user.permissions.has('grades.view')) {
      return related(`SELECT 1 FROM assignments WHERE attachment_file_id = $1 AND is_published = TRUE
        AND (group_id IS NULL OR group_id = $2)`, [file.id, user.groupId]);
    }
    return false;
  }
  if (file.category === 'recording') {
    if (role === 'oqituvchi' && user.permissions.has('live.host')) {
      return related('SELECT 1 FROM recordings WHERE file_id = $1 AND teacher_user_id = $2 AND status = \'ready\'', [file.id, user.id]);
    }
    if (role === 'talaba' && user.groupId && user.permissions.has('live.join')) {
      return related('SELECT 1 FROM recordings WHERE file_id = $1 AND group_id = $2 AND status = \'ready\'', [file.id, user.groupId]);
    }
    return false;
  }
  if (file.category === 'presentation') {
    if (role === 'talaba' && user.groupId && user.permissions.has('attendance.view')) {
      return related(`SELECT 1 FROM classroom_presentations p JOIN schedules sc ON sc.id = p.schedule_id
        WHERE p.file_id = $1 AND p.status = 'presented' AND sc.group_id = $2`, [file.id, user.groupId]);
    }
    return false;
  }
  if (file.category === 'library') {
    return file.access_scope === 'public' || user.permissions.has('library.view') || user.permissions.has('library.manage');
  }
  // Any unresolved, unclassified or administrative upload remains owner-only.
  return false;
}

function safeDispositionName(name: string): string {
  return name.replace(/[\r\n"]/g, '_').replace(/[^\x20-\x7e]/g, '_').slice(0, 150) || 'file';
}

export async function registerFileRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Params: { id: string } }>('/api/files/:id', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;

    const file = await getStoredFile(req.params.id);
    if (!file) return reply.code(404).send({ ok: false, message: 'Fayl topilmadi' });
    if (!await canAccessStoredFile(user, file)) return reply.code(403).send({ ok: false, message: 'Bu faylni ko‘rish uchun ruxsat yo‘q' });

    const absolutePath = path.resolve(config.storageRoot, ...file.storage_path.split(/[\\/]/));
    const root = path.resolve(config.storageRoot) + path.sep;
    if (!absolutePath.startsWith(root)) return reply.code(400).send({ ok: false, message: 'Fayl manzili noto‘g‘ri' });

    let stat;
    try {
      stat = await fs.stat(absolutePath);
    } catch {
      return reply.code(404).send({ ok: false, message: 'Fayl saqlash joyida topilmadi' });
    }
    if (!stat.isFile()) return reply.code(404).send({ ok: false, message: 'Fayl topilmadi' });

    const download = String((req.query as { download?: string })?.download || '') === '1';
    const inlineSafe = file.mime_type === 'application/pdf'
      || file.mime_type.startsWith('image/')
      || file.mime_type.startsWith('audio/')
      || file.mime_type.startsWith('video/');
    const disposition = download || !inlineSafe ? 'attachment' : 'inline';
    reply.header('Content-Type', file.mime_type);
    reply.header('Content-Disposition', disposition + '; filename="' + safeDispositionName(file.original_name) + '"; filename*=UTF-8\'\'' + encodeURIComponent(file.original_name));
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Cache-Control', 'private, no-store');
    reply.header('Accept-Ranges', 'bytes');

    const range = String(req.headers.range || '');
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!match) return reply.code(416).header('Content-Range', 'bytes */' + stat.size).send();
      let start = match[1] ? Number(match[1]) : Math.max(0, stat.size - Number(match[2] || 0));
      let end = match[2] && match[1] ? Number(match[2]) : stat.size - 1;
      if (!match[1] && match[2]) end = stat.size - 1;
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || start >= stat.size) {
        return reply.code(416).header('Content-Range', 'bytes */' + stat.size).send();
      }
      end = Math.min(end, stat.size - 1);
      reply.code(206);
      reply.header('Content-Range', 'bytes ' + start + '-' + end + '/' + stat.size);
      reply.header('Content-Length', String(end - start + 1));
      return reply.send(createReadStream(absolutePath, { start, end }));
    }

    reply.header('Content-Length', String(stat.size));
    return reply.send(createReadStream(absolutePath));
  });
}
