import { query } from '../db/pool.js';

type RecordActor = {
  id: number;
  primaryRole: string;
  actualRole: string;
  isPreviewRole: boolean;
  studentId?: unknown;
  facultyId?: unknown;
  teacherId?: unknown;
  permissions: ReadonlySet<string>;
};
export type RecordScope =
  | { kind: 'none' }
  | { kind: 'university' }
  | { kind: 'student' | 'faculty' | 'teacher' | 'tutor'; id: number };
type Records = 'grades' | 'attendance';
type Context = 'grades' | 'attendance' | 'groups' | 'schedules';

export function scopeId(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (!/^[1-9][0-9]*$/.test(String(value))) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) ? id : null;
}

export function academicScope(user: RecordActor, area: Records, write = false): RecordScope {
  if (user.isPreviewRole || user.actualRole !== user.primaryRole || !user.permissions.has(area + (write ? '.manage' : '.view'))) {
    return { kind: 'none' };
  }
  if (['admin', 'superadmin'].includes(user.primaryRole)
    || (!write && ['rektor', 'prorektor'].includes(user.primaryRole))) return { kind: 'university' };
  const [kind, id] = user.primaryRole === 'talaba' && !write ? ['student', scopeId(user.studentId)] as const
    : user.primaryRole === 'oqituvchi' ? ['teacher', scopeId(user.teacherId)] as const
    : ['dekan', 'dekan_orinbosari'].includes(user.primaryRole) ? ['faculty', scopeId(user.facultyId)] as const
    : user.primaryRole === 'tyutor' ? ['tutor', scopeId(user.id)] as const
    : ['none', null] as const;
  return id === null ? { kind: 'none' } : { kind, id };
}

/** Internal, fixed aliases. Request-specific values are always SQL parameters. */
export function recordScopeSql(scope: RecordScope, context: Context, params: unknown[]): string {
  if (scope.kind === 'university') return 'TRUE';
  if (scope.kind === 'none') return 'FALSE';
  if (scope.kind === 'student' && (context === 'groups' || context === 'schedules')) return 'FALSE';
  const p = '$' + params.push(scope.id);
  if (scope.kind === 'student') return (context === 'grades' ? 'gr' : 'a') + '.student_id = ' + p;
  const group = context === 'schedules' ? 'sc.group_id' : context === 'groups' ? 'g.id' : 'st.group_id';
  if (scope.kind === 'faculty') {
    return 'EXISTS (SELECT 1 FROM groups permitted_group WHERE permitted_group.id = ' + group + ' AND permitted_group.faculty_id = ' + p + ')';
  }
  if (scope.kind === 'tutor') {
    return 'EXISTS (SELECT 1 FROM groups permitted_group WHERE permitted_group.id = ' + group + ' AND permitted_group.tutor_user_id = ' + p + ')';
  }
  if (context === 'schedules') return 'sc.teacher_id = ' + p;
  const schedule = context === 'grades' ? ' AND permitted_schedule.subject_id = gr.subject_id'
    : context === 'attendance' ? ' AND permitted_schedule.id = COALESCE(a.schedule_id, (SELECT current_lesson.schedule_id FROM lessons current_lesson WHERE current_lesson.id = a.lesson_id))'
    : '';
  return 'EXISTS (SELECT 1 FROM schedules permitted_schedule WHERE permitted_schedule.is_active = TRUE AND permitted_schedule.teacher_id = ' + p
    + ' AND permitted_schedule.group_id = ' + group + schedule + ')';
}

type Target = { groupId?: number | null; subjectId?: number | null; scheduleId?: number | null; studentIds?: number[] };
/** Checks both the roster and its teaching assignment before a form can read or change any individual rows. */
export async function canUseAcademicTarget(scope: RecordScope, target: Target): Promise<boolean> {
  if (scope.kind === 'none' || scope.kind === 'student') return false;
  const { groupId = null, subjectId = null, scheduleId = null } = target;
  const studentIds = [...new Set(target.studentIds ?? [])];
  if ((groupId !== null && scopeId(groupId) === null) || (subjectId !== null && scopeId(subjectId) === null)
    || (scheduleId !== null && scopeId(scheduleId) === null) || studentIds.length > 250
    || studentIds.some((id) => scopeId(id) === null)) return false;
  if (groupId === null && studentIds.length === 0) return false;

  const check = async (forStudent: boolean) => {
    const values: unknown[] = [groupId, subjectId, scheduleId, studentIds];
    const groupCondition = recordScopeSql(scope, 'groups', values);
    const needsSchedule = scheduleId !== null || (scope.kind === 'teacher' && subjectId !== null);
    const scheduledScope = needsSchedule ? recordScopeSql(scope, 'schedules', values) : 'TRUE';
    const scheduled = needsSchedule ? `AND EXISTS (
      SELECT 1 FROM schedules sc WHERE sc.group_id = g.id AND sc.is_active = TRUE
        AND ($2::bigint IS NULL OR sc.subject_id = $2)
        AND ($3::bigint IS NULL OR sc.id = $3) AND ${scheduledScope})` : '';
    const result = await query<{ id: string | number }>(`SELECT ${forStudent ? 'st.id' : 'g.id'} AS id
      FROM groups g ${forStudent ? 'JOIN students st ON st.group_id = g.id JOIN users target_user ON target_user.id = st.user_id AND target_user.is_active = TRUE' : ''}
      WHERE ($1::bigint IS NULL OR g.id = $1)
        AND ($2::bigint IS NULL OR EXISTS(SELECT 1 FROM subjects target_subject WHERE target_subject.id = $2 AND target_subject.is_active = TRUE))
        AND ($3::bigint IS NULL OR EXISTS(SELECT 1 FROM schedules target_schedule WHERE target_schedule.id = $3))
        AND (${groupCondition}) ${scheduled}
        AND ${forStudent ? 'st.id = ANY($4::bigint[])' : 'cardinality($4::bigint[]) = 0'}`,
      values);
    return forStudent ? new Set(result.rows.map((r) => Number(r.id))).size === studentIds.length : result.rows.length === 1;
  };
  return check(studentIds.length > 0);
}

export function maySearchAccounts(user: RecordActor): boolean {
  return !user.isPreviewRole && user.actualRole === user.primaryRole
    && ['admin', 'superadmin'].includes(user.primaryRole) && user.permissions.has('users.manage');
}

export function mayReviewAcademicRequests(user: RecordActor): boolean {
  if (user.isPreviewRole || user.actualRole !== user.primaryRole) return false;
  if (['admin', 'superadmin'].includes(user.primaryRole)) return user.permissions.has('users.manage');
  if (['dekan', 'dekan_orinbosari'].includes(user.primaryRole)) {
    return scopeId(user.facultyId) !== null && user.permissions.has('attendance.manage');
  }
  return user.primaryRole === 'tyutor' && scopeId(user.id) !== null && user.permissions.has('attendance.manage');
}

export function requestScopeSql(user: RecordActor, params: unknown[], reviewOnly = false): string {
  if (user.isPreviewRole || user.actualRole !== user.primaryRole) return 'FALSE';
  const own = !reviewOnly ? 'r.user_id = $' + params.push(user.id) : 'FALSE';
  if (!mayReviewAcademicRequests(user)) return own;
  if (['admin', 'superadmin'].includes(user.primaryRole)) {
    if (!reviewOnly) params.pop();
    return 'TRUE';
  }
  const tutor = user.primaryRole === 'tyutor';
  const p = '$' + params.push(tutor ? user.id : scopeId(user.facultyId));
  return '(' + own + ' OR EXISTS (SELECT 1 FROM students request_student JOIN groups request_group ON request_group.id = request_student.group_id'
    + ' WHERE request_student.user_id = r.user_id AND request_group.' + (tutor ? 'tutor_user_id' : 'faculty_id') + ' = ' + p + '))';
}

/** Only the signed-in learner can submit academic work. Staff previews are read-only. */
export function assessmentStudent(user: RecordActor, permission: 'grades.view' | 'exams.take'): number | null {
  return user.actualRole === 'talaba' && user.primaryRole === 'talaba' && !user.isPreviewRole
    && user.permissions.has(permission) ? scopeId(user.studentId) : null;
}

/** The placeholder and item alias are source-fixed; group membership is re-read from the database. */
export function studentAssessmentSql(alias: 'a' | 'e', userRef = '$2', studentRef = '$3'): string {
  return `${alias}.is_published = TRUE AND EXISTS (
      SELECT 1 FROM students eligible_student
      WHERE eligible_student.user_id = ${userRef} AND eligible_student.id = ${studentRef}
        AND (${alias}.group_id IS NULL OR eligible_student.group_id = ${alias}.group_id)
    )`;
}

export function assessmentStaff(user: RecordActor, permission: 'grades.manage' | 'exams.manage'): { all: boolean; owner: number } | null {
  if (user.isPreviewRole || user.actualRole !== user.primaryRole || !user.permissions.has(permission)) return null;
  if (['admin', 'superadmin'].includes(user.primaryRole)) return { all: true, owner: user.id };
  if (user.primaryRole !== 'talaba') return { all: false, owner: user.id };
  return null;
}
