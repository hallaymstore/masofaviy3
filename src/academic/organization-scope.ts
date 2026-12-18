import type { AuthUser } from '../auth/session.js';

export interface OrganizationMember {
  id: number;
  role: string;
  facultyId: number | null;
  departmentId: number | null;
  active: boolean;
}

export interface OrganizationScope {
  departmentId?: number | null;
  delegatedUserIds?: ReadonlySet<number>;
}

/** Delegations must be resolved from trusted server-side records, never request input. */
export function canViewStaff(actor: AuthUser, target: OrganizationMember, scope: OrganizationScope = {}): boolean {
  if (actor.isPreviewRole || actor.actualRole !== actor.primaryRole || !target.active || target.role === 'talaba') return false;
  if (String(actor.id) === String(target.id)) return actor.primaryRole !== 'talaba';
  if (actor.primaryRole === 'rektor') return true;
  if (actor.primaryRole === 'admin' && actor.permissions.has('users.manage')) return true;
  if (['admin', 'rektor', 'prorektor'].includes(target.role)) return false;
  if (['dekan', 'dekan_orinbosari'].includes(actor.primaryRole)) {
    if (actor.primaryRole === 'dekan_orinbosari' && target.role === 'dekan') return false;
    return actor.facultyId != null && target.facultyId != null && String(actor.facultyId) === String(target.facultyId);
  }
  if (actor.primaryRole === 'kafedra_mudiri') {
    return target.role === 'oqituvchi' && scope.departmentId != null && target.departmentId != null && String(scope.departmentId) === String(target.departmentId);
  }
  return actor.primaryRole === 'prorektor' && scope.delegatedUserIds?.has(target.id) === true;
}

export function canViewTutorGroup(actor: AuthUser, groupId: number, assignedGroupIds: ReadonlySet<number>): boolean {
  return !actor.isPreviewRole && actor.actualRole === 'tyutor' && actor.primaryRole === 'tyutor' && assignedGroupIds.has(groupId);
}

/** Assignment is stricter than visibility; callers must also enforce staff scope. */
export function canAssignStaff(actor: AuthUser, target: OrganizationMember): boolean {
  if(actor.isPreviewRole || actor.actualRole!==actor.primaryRole || !target.active || String(actor.id)===String(target.id))return false;
  if(target.role==='talaba'||target.role==='rektor'||target.role==='admin')return false;
  if(actor.primaryRole==='rektor')return true;
  if(actor.primaryRole==='admin')return actor.permissions.has('users.manage');
  if(actor.primaryRole==='prorektor')return target.role!=='prorektor';
  if(actor.primaryRole==='dekan')return !['prorektor','dekan'].includes(target.role);
  if(actor.primaryRole==='dekan_orinbosari')return !['prorektor','dekan','dekan_orinbosari'].includes(target.role);
  if(actor.primaryRole==='kafedra_mudiri')return target.role==='oqituvchi';
  return false;
}
