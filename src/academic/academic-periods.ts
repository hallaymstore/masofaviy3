export type AcademicPeriod = {
  start_date: string;
  end_date: string;
  exam_start_date: string | null;
  exam_end_date: string | null;
};

export function academicPhase(period: AcademicPeriod, today: string): 'upcoming' | 'active' | 'exams' | 'ended' {
  if (today < period.start_date) return 'upcoming';
  if (today > period.end_date) return 'ended';
  if (period.exam_start_date && period.exam_end_date && today >= period.exam_start_date && today <= period.exam_end_date) return 'exams';
  return 'active';
}

export function validCalendarDates(period: AcademicPeriod): boolean {
  const valid = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !s.startsWith('0000') &&
    new Date(s + 'T00:00:00Z').toJSON()?.slice(0, 10) === s;
  if (!valid(period.start_date) || !valid(period.end_date) || period.start_date > period.end_date) return false;
  const a = period.exam_start_date;
  const b = period.exam_end_date;
  return (a === null && b === null) || (a !== null && b !== null && valid(a) && valid(b) &&
    a >= period.start_date && a <= b && b <= period.end_date);
}

type Viewer = { primaryRole: string; actualRole: string; isPreviewRole: boolean; permissions: Set<string>; groupId?: number | null; teacherId?: number | null; facultyId?: number | null; id: number };

export type AcademicScope = { group: number | null; teacher: number | null; faculty: number | null; tutor: number | null; manage: boolean };

export function academicScope(viewer: Viewer): AcademicScope | null {
  const scope: AcademicScope = { group: null, teacher: null, faculty: null, tutor: null, manage: false };
  switch (viewer.primaryRole) {
    case 'talaba': return viewer.groupId ? { ...scope, group: viewer.groupId } : null;
    case 'oqituvchi': return viewer.teacherId ? { ...scope, teacher: viewer.teacherId } : null;
    case 'tyutor': return { ...scope, tutor: viewer.id };
    case 'dekan':
    case 'dekan_orinbosari': return viewer.facultyId ? { ...scope, faculty: viewer.facultyId } : null;
    case 'rektor':
    case 'prorektor': return viewer.permissions.has('rector.audit') ? scope : null;
    case 'admin':
    case 'superadmin':
      if (viewer.isPreviewRole || viewer.actualRole !== viewer.primaryRole || !viewer.permissions.has('schedule.manage')) return null;
      return { ...scope, manage: true };
    default: return null;
  }
}
