import { scopeId } from './record-scope.js';

type Actor = {
  id: number; primaryRole: string; actualRole: string; isPreviewRole: boolean;
  groupId?: unknown; facultyId?: unknown; teacherId?: unknown;
  permissions: ReadonlySet<string>;
};
type ScheduleScope = { kind: 'university' } | { kind: 'group' | 'teacher' | 'faculty' | 'tutor'; id: number };
export function panelScheduleScope(a: Actor): ScheduleScope | null {
  if (a.isPreviewRole || a.actualRole !== a.primaryRole || !a.permissions.has('schedule.view')) return null;
  switch (a.primaryRole) {
    case 'admin': case 'superadmin': case 'rektor': case 'prorektor': return { kind: 'university' };
    case 'talaba': { const id = scopeId(a.groupId); return id ? { kind: 'group', id } : null; }
    case 'oqituvchi': { const id = scopeId(a.teacherId); return id ? { kind: 'teacher', id } : null; }
    case 'dekan': case 'dekan_orinbosari': { const id = scopeId(a.facultyId); return id ? { kind: 'faculty', id } : null; }
    case 'tyutor': { const id = scopeId(a.id); return id ? { kind: 'tutor', id } : null; }
    default: return null;
  }
}
export function panelScheduleSql(scope: ScheduleScope, history: boolean, params: unknown[]): string {
  if (scope.kind === 'university') return 'TRUE';
  const ref = '$' + params.push(scope.id);
  switch (scope.kind) {
    case 'group': return (history ? 'l' : 's') + '.group_id = ' + ref;
    case 'faculty': return 'g.faculty_id = ' + ref;
    case 'tutor': return 'g.tutor_user_id = ' + ref;
    case 'teacher': return history ? 'l.teacher_id = ' + ref : '(s.teacher_id = ' + ref + ' OR ssub.substitute_teacher_id = ' + ref + ')';
  }
}
