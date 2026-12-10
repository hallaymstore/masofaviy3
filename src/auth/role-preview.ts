import { createHmac, timingSafeEqual } from 'node:crypto';

export function mayPreviewRole(actualRole: string, hasSwitchPermission: boolean): boolean {
  return hasSwitchPermission && (actualRole === 'admin' || actualRole === 'superadmin');
}

export function encodeRolePreview(role: string, sessionId: string, csrfSecret: string): string {
  const signature = createHmac('sha256', csrfSecret).update(JSON.stringify(['role-preview-v1', sessionId, role])).digest('hex');
  return `${role}.${signature}`;
}

export function readRolePreview(value: string, sessionId: string, csrfSecret: string, allowedRoles: ReadonlySet<string>): string | null {
  const [role, signature, extra] = value.split('.');
  if (extra !== undefined || !role || !allowedRoles.has(role) || !signature || !/^[a-f0-9]{64}$/.test(signature)) return null;
  const expected = encodeRolePreview(role, sessionId, csrfSecret);
  return timingSafeEqual(Buffer.from(value, 'ascii'), Buffer.from(expected, 'ascii')) ? role : null;
}
