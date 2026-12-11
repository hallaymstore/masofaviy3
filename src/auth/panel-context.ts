type ProfileRow = {
  primary_role: string;
  student_id: number | null;
  teacher_id: number | null;
  group_id: number | null;
  scope_faculty_id: number | null;
  student_faculty_id: number | null;
  teacher_faculty_id: number | null;
};

/** The authenticated role alone owns the identity and the profile context. A visual demonstration
 *  must not create an effective principal or inherit any foreign profile columns. */
export function accountPanelContext(row: ProfileRow) {
  const student = row.primary_role === 'talaba';
  const teacher = row.primary_role === 'oqituvchi';
  return {
    primaryRole: row.primary_role,
    actualRole: row.primary_role,
    isPreviewRole: false,
    studentId: student ? row.student_id : null,
    groupId: student ? row.group_id : null,
    teacherId: teacher ? row.teacher_id : null,
    facultyId: student ? row.student_faculty_id : teacher ? row.teacher_faculty_id : row.scope_faculty_id
  };
}

export function isPersonalPanel(user: { primaryRole: string; actualRole: string; isPreviewRole: boolean }): boolean {
  return !user.isPreviewRole && user.primaryRole === user.actualRole
    && (user.primaryRole === 'talaba' || user.primaryRole === 'oqituvchi');
}
