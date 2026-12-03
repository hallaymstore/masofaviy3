import { query } from '../db/pool.js';

const SENSITIVE_KEYS = /password|secret|token|cookie|authorization|otp|mfa|credential|hash/i;

export function sanitizeAuditDetails(obj: unknown): Record<string, unknown> {
  if (!obj || typeof obj !== 'object') return {};
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (SENSITIVE_KEYS.test(k)) {
      clean[k] = '[REDACTED]';
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      clean[k] = sanitizeAuditDetails(v);
    } else {
      clean[k] = v;
    }
  }
  return clean;
}

export async function writeAuditLog(params: {
  actorUserId?: number | null;
  action: string;
  entityType?: string;
  entityId?: string | number;
  ipAddress?: string;
  userAgent?: string;
  details?: Record<string, unknown>;
}): Promise<void> {
  try {
    await query(
      `INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, ip_address, user_agent, details)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
      [
        params.actorUserId ?? null,
        params.action,
        params.entityType ?? '',
        params.entityId !== undefined ? String(params.entityId) : '',
        (params.ipAddress ?? '').slice(0, 64),
        (params.userAgent ?? '').slice(0, 256),
        JSON.stringify(sanitizeAuditDetails(params.details))
      ]
    );
  } catch (err) {
    console.error('[audit] failed to write audit log:', err instanceof Error ? err.message : err);
  }
}
