import { query } from '../db/pool.js';

export type RoleCode =
  | 'superadmin'
  | 'admin'
  | 'rektor'
  | 'prorektor'
  | 'dekan'
  | 'kafedra_mudiri'
  | 'tyutor'
  | 'texnik_xodim'
  | 'oqituvchi'
  | 'talaba';

export const ADMIN_ROLES = new Set<string>([
  'superadmin',
  'admin',
  'rektor',
  'prorektor',
  'dekan',
  'kafedra_mudiri',
  'tyutor',
  'texnik_xodim'
]);

export const MFA_REQUIRED_ROLES = new Set<string>(['superadmin', 'admin']);

export async function getUserPermissions(userId: number, primaryRole: string): Promise<Set<string>> {
  const res = await query<{ code: string }>(
    `SELECT DISTINCT p.code
     FROM permissions p
     JOIN role_permissions rp ON rp.permission_id = p.id
     JOIN roles r ON r.id = rp.role_id
     LEFT JOIN user_roles ur ON ur.role_id = r.id AND ur.user_id = $1
     WHERE r.code = $2 OR ur.user_id = $1`,
    [userId, primaryRole]
  );
  return new Set(res.rows.map((r) => r.code));
}

export function hasPermission(perms: Set<string>, code: string): boolean {
  return perms.has(code);
}
