import { query } from '../db/pool.js';

export type RoleCode =
  | 'superadmin'
  | 'admin'
  | 'rektor'
  | 'prorektor'
  | 'dekan'
  | 'dekan_orinbosari'
  | 'kafedra_mudiri'
  | 'tyutor'
  | 'texnik_xodim'
  | 'kutubxonachi'
  | 'oqituvchi'
  | 'talaba';

export const ALL_ROLES: Array<{ code: RoleCode; label: string }> = [
  { code: 'superadmin', label: 'Superadmin' },
  { code: 'admin', label: 'Admin' },
  { code: 'rektor', label: 'Rektor' },
  { code: 'prorektor', label: 'Prorektor' },
  { code: 'dekan', label: 'Dekan' },
  { code: 'dekan_orinbosari', label: 'Dekan o‘rinbosari' },
  { code: 'kafedra_mudiri', label: 'Kafedra mudiri' },
  { code: 'tyutor', label: 'Tyutor' },
  { code: 'texnik_xodim', label: 'Texnik xodim' },
  { code: 'kutubxonachi', label: 'Kutubxonachi' },
  { code: 'oqituvchi', label: 'O‘qituvchi' },
  { code: 'talaba', label: 'Talaba' }
];

export const ADMIN_ROLES = new Set<string>([
  'superadmin',
  'admin',
  'rektor',
  'prorektor',
  'dekan',
  'dekan_orinbosari',
  'kafedra_mudiri',
  'tyutor',
  'texnik_xodim',
  'kutubxonachi'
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

export async function getRolePermissions(roleCode: string): Promise<Set<string>> {
  const res = await query<{ code: string }>(
    `SELECT p.code
     FROM permissions p
     JOIN role_permissions rp ON rp.permission_id = p.id
     JOIN roles r ON r.id = rp.role_id
     WHERE r.code = $1`,
    [roleCode]
  );
  return new Set(res.rows.map((r) => r.code));
}

export function hasPermission(perms: Set<string>, code: string): boolean {
  return perms.has(code);
}
