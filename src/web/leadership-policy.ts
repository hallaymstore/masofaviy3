export const LEADERSHIP_PANELS = {
  rektor: { title: 'Rektorat: universitet ko‘rsatkichlari', focus: 'Fakultetlar kesimida umumiy holat va dars ijrosini solishtiring.', emphasis: 'coverage' },
  prorektor: { title: 'Prorektorat: darslar ijrosi', focus: 'Rejalashtirilgan, o‘tilgan va yakunlanmagan darslarni guruhlar kesimida kuzating.', emphasis: 'review' },
  dekan: { title: 'Dekanat: fakultet boshqaruvi', focus: 'O‘z fakultetingizdagi guruhlar va fanlar qamrovi bo‘yicha hisobot.', emphasis: 'coverage' },
  dekan_orinbosari: { title: 'Dekan o‘rinbosari: dars nazorati', focus: 'O‘z fakultetingizdagi guruhlar va fanlar bo‘yicha e’tibor talab qiladigan darslar.', emphasis: 'review' },
  kafedra_mudiri: { title: 'Kafedra mudiri: kafedra ishlari', focus: 'Kafedradagi fanlar va o‘qituvchilar nazorati.', emphasis: 'department' }
} as const;

export type LeadershipRole = keyof typeof LEADERSHIP_PANELS;
type LeadershipActor = { primaryRole: string; facultyId?: number | null };
export type LeadershipScope = { kind: 'university' } | { kind: 'faculty'; id: number } | { kind: 'unassigned' };

export function leadershipRole(code: string): LeadershipRole | undefined {
  return Object.hasOwn(LEADERSHIP_PANELS, code) ? code as LeadershipRole : undefined;
}

export function leadershipId(value: unknown): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  if (!/^[1-9][0-9]*$/.test(String(value))) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) ? id : null;
}

export function leadershipScope(user: LeadershipActor): LeadershipScope {
  if (user.primaryRole === 'rektor' || user.primaryRole === 'prorektor') return { kind: 'university' };
  if (user.primaryRole === 'dekan' || user.primaryRole === 'dekan_orinbosari') {
    const id = leadershipId(user.facultyId);
    if (id !== null) return { kind: 'faculty', id };
  }
  // There is no validated department assignment on AuthUser. Never expand it to a faculty or university.
  return { kind: 'unassigned' };
}

export function resolveLeadershipFaculty(scope: LeadershipScope, requested: unknown): { allowed: true; id: number | null } | { allowed: false } {
  if (scope.kind === 'unassigned') return { allowed: false };
  if (requested === undefined) return { allowed: true, id: scope.kind === 'faculty' ? scope.id : null };
  const id = leadershipId(requested);
  if (id === null || (scope.kind === 'faculty' && id !== scope.id)) return { allowed: false };
  return { allowed: true, id };
}

/** Legacy whole-university endpoints cannot serve faculty- or department-limited roles. */
export function isScopeLimitedLeadership(role: string): boolean {
  return role === 'dekan' || role === 'dekan_orinbosari' || role === 'kafedra_mudiri';
}
