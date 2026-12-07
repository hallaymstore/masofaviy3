import { backfillHistoricalLessons } from '../academic/lesson-scheduler.js';
import { config } from '../config.js';
import { query, withTransaction } from '../db/pool.js';
import { writeAuditLog } from '../security/audit.js';

export interface HemisUniversityStats {
  ok: boolean;
  cachedAt: string;
  profile: {
    name: string;
    code: string;
    tin: string;
    logo: string;
    contact: string;
    address: string;
  } | null;
  totals: {
    students: number;
    bachelor: number;
    master: number;
    employees: number;
    groups: number;
    faculties: number;
    departments: number;
    auditoriums: number;
    specialties: number;
  };
  specialties: Array<{
    id: number | string;
    code: string;
    name: string;
    degree: string;
    facultyId: number | string | null;
    facultyCode: string;
    facultyName: string;
  }>;
  educationForms: Record<string, number>;
}

export interface MappedHemisStudent {
  hemisStudentId: string;
  studentIdNumber: string;
  fullName: string;
  firstName: string;
  lastName: string;
  middleName: string;
  facultyCode: string;
  facultyName: string;
  specialtyName: string;
  groupCode: string;
  groupName: string;
  courseYear: number;
  courseLabel: string;
  educationForm: string;
  academicStatus: string;
  email: string;
  phone: string;
  avatarUrl: string;
  raw: Record<string, unknown>;
}

export function mapHemisEduForm(raw: unknown): string {
  const s = String((raw as { name?: string; code?: string })?.name || (raw as { code?: string })?.code || raw || '').toLowerCase();
  if (s.includes('maxsus')) return 'maxsus_sirtqi';
  if (s.includes('ikkinchi')) return 'ikkinchi_oliy';
  if (s.includes('qo') && s.includes('shma')) return 'qoshma';
  if (s.includes('kechki')) return 'kechki';
  if (s.includes('sirtqi')) return 'sirtqi';
  if (s.includes('masofaviy')) return 'masofaviy';
  return 'kunduzgi';
}

export async function fetchHemisJson<T = Record<string, unknown>>(
  path: string,
  opts: { method?: 'GET' | 'POST'; token?: string; body?: unknown; timeoutMs?: number } = {}
): Promise<{ ok: boolean; status: number; data: T; raw: Record<string, unknown> }> {
  const url = `${config.hemisApiUrl}${path.startsWith('/') ? path : `/${path}`}`;
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(url, {
    method: opts.method ?? 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    signal: AbortSignal.timeout(opts.timeoutMs ?? config.hemisTimeoutMs)
  });

  const raw = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  const data = ((raw.data ?? raw) as T) || ({} as T);
  return {
    ok: res.ok && raw.success !== false,
    status: res.status,
    data,
    raw
  };
}

let statsCache: { at: number; payload: HemisUniversityStats | null } = { at: 0, payload: null };

export async function getHemisPublicStats(force = false): Promise<HemisUniversityStats> {
  if (!config.hemisEnabled) {
    return {
      ok: false,
      cachedAt: new Date().toISOString(),
      profile: null,
      totals: { students: 0, bachelor: 0, master: 0, employees: 0, groups: 0, faculties: 0, departments: 0, auditoriums: 0, specialties: 0 },
      specialties: [],
      educationForms: {}
    };
  }
  if (!force && statsCache.payload && Date.now() - statsCache.at < 5 * 60 * 1000) {
    return statsCache.payload;
  }

  const [profRes, stuRes, strRes, empRes] = await Promise.all([
    fetchHemisJson<Record<string, unknown>>('/public/university-profile').catch(() => null),
    fetchHemisJson<Record<string, unknown>>('/public/stat-student').catch(() => null),
    fetchHemisJson<Record<string, unknown>>('/public/stat-structure').catch(() => null),
    fetchHemisJson<Record<string, unknown>>('/public/stat-employee').catch(() => null)
  ]);

  const edu = (stuRes?.data?.education_type || {}) as Record<string, Record<string, number>>;
  const bachelor = (Number(edu?.Bakalavr?.Erkak) || 0) + (Number(edu?.Bakalavr?.Ayol) || 0);
  const master = (Number(edu?.Magistr?.Erkak) || 0) + (Number(edu?.Magistr?.Ayol) || 0);
  const totalStudents = ((Number(edu?.Jami?.Erkak) || 0) + (Number(edu?.Jami?.Ayol) || 0)) || (bachelor + master);

  const empGender = (empRes?.data?.gender || {}) as Record<string, number>;
  const empPos = (empRes?.data?.position || {}) as Record<string, number>;
  const totalEmployees = Number(empGender?.Jami) || Object.values(empPos).reduce((s, v) => s + (Number(v) || 0), 0);

  const groupObj = (strRes?.data?.groups || {}) as Record<string, Record<string, number>>;
  const totalGroups = Object.values(groupObj).reduce(
    (acc, byCourse) => acc + Object.values(byCourse || {}).reduce((s, v) => s + (Number(v) || 0), 0),
    0
  );
  const auditoriumsArr = Array.isArray(strRes?.data?.auditoriums) ? (strRes.data.auditoriums as Array<{ count?: number }>) : [];
  const totalAuditoriums = auditoriumsArr.reduce((s, a) => s + (Number(a?.count) || 0), 0);
  const deptRows = Array.isArray(strRes?.data?.departments) ? (strRes.data.departments as Array<{ name?: string; count?: number }>) : [];
  const totalFaculties = Number(deptRows.find((d) => String(d?.name || '').toLowerCase() === 'fakultet')?.count) || 0;
  const totalDepartments = Number(deptRows.find((d) => String(d?.name || '').toLowerCase() === 'kafedra')?.count) || 0;

  const rawSpecialties = Array.isArray(profRes?.data?.specialties) ? (profRes.data.specialties as Array<Record<string, unknown>>) : [];
  const specialties = rawSpecialties
    .filter((s) => s?.active !== false)
    .map((s) => {
      const edType = (s.educationType || {}) as { name?: string };
      const dept = (s.department || {}) as { id?: number | string; code?: string; name?: string };
      return {
        id: (s.id as number | string) || '',
        code: String(s.code || ''),
        name: String(s.name || ''),
        degree: String(edType.name || ''),
        facultyId: dept.id ?? null,
        facultyCode: String(dept.code || ''),
        facultyName: String(dept.name || '')
      };
    });

  const educationForms: Record<string, number> = {
    kunduzgi: 0,
    sirtqi: 0,
    kechki: 0,
    masofaviy: 0,
    maxsus_sirtqi: 0,
    ikkinchi_oliy: 0,
    qoshma: 0
  };
  const ef = (stuRes?.data?.education_form || {}) as Record<string, Record<string, Record<string, number>>>;
  for (const degreeBucket of Object.values(ef)) {
    if (!degreeBucket || typeof degreeBucket !== 'object') continue;
    for (const [label, counts] of Object.entries(degreeBucket)) {
      const val = Number(counts?.Jami) > 0
        ? Number(counts.Jami)
        : (Number(counts?.Erkak) || 0) + (Number(counts?.Ayol) || 0);
      if (!val) continue;
      const key = mapHemisEduForm(label);
      if (educationForms[key] !== undefined) educationForms[key] += val;
    }
  }

  const payload: HemisUniversityStats = {
    ok: Boolean(profRes?.ok || stuRes?.ok || strRes?.ok || empRes?.ok),
    cachedAt: new Date().toISOString(),
    profile: profRes?.data
      ? {
          name: String(profRes.data.name || ''),
          code: String(profRes.data.code || ''),
          tin: String(profRes.data.tin || ''),
          logo: String(profRes.data.logo || ''),
          contact: String(profRes.data.contact || ''),
          address: String(profRes.data.address || '')
        }
      : null,
    totals: {
      students: totalStudents,
      bachelor,
      master,
      employees: totalEmployees,
      groups: totalGroups,
      faculties: totalFaculties,
      departments: totalDepartments,
      auditoriums: totalAuditoriums,
      specialties: specialties.length
    },
    specialties,
    educationForms
  };

  if (payload.ok) statsCache = { at: Date.now(), payload };
  return payload;
}

export function mapHemisProfile(d: Record<string, unknown>): MappedHemisStudent {
  const studentIdNumber = String(d.student_id_number || d.studentId || d.id || '').trim();
  const hemisStudentId = String(d.id || studentIdNumber).trim();
  const firstName = String(d.first_name || '').trim();
  const lastName = String(d.second_name || d.last_name || '').trim();
  const middleName = String(d.third_name || d.middle_name || '').trim();
  const fullName = String(d.full_name || `${lastName} ${firstName} ${middleName}`.trim() || d.short_name || studentIdNumber).trim();

  const fac = (d.faculty || d.department || {}) as { id?: string | number; code?: string; name?: string };
  const grp = (d.group || {}) as { id?: string | number; code?: string; name?: string };
  const spec = (d.specialty || {}) as { name?: string };
  const lvl = (d.level || {}) as { name?: string };
  const edForm = (d.educationForm || d.education_form || {}) as { name?: string; code?: string };
  const statusObj = (d.studentStatus || d.status || {}) as { name?: string };

  const courseLabel = String(lvl.name || d.course || '').trim();
  const courseMatch = courseLabel.match(/(\d+)/);
  const courseYear = courseMatch ? Math.max(1, Math.min(7, Number(courseMatch[1]))) : 1;

  return {
    hemisStudentId,
    studentIdNumber,
    fullName,
    firstName,
    lastName,
    middleName,
    facultyCode: String(fac.code || fac.id || fac.name || '').trim(),
    facultyName: String(fac.name || '').trim(),
    specialtyName: String(spec.name || d.direction || '').trim(),
    groupCode: String(grp.code || grp.id || grp.name || '').trim(),
    groupName: String(grp.name || d.group_name || '').trim(),
    courseYear,
    courseLabel,
    educationForm: mapHemisEduForm(edForm),
    academicStatus: String(statusObj.name || 'Faol').trim(),
    email: String(d.email || '').trim(),
    phone: String(d.phone || '').trim(),
    avatarUrl: String(d.image || d.picture || d.photo || d.avatar || '').trim(),
    raw: d
  };
}

export async function authenticateWithHemis(login: string, password: string): Promise<{
  token: string;
  profile: MappedHemisStudent;
}> {
  if (!config.hemisEnabled) {
    throw Object.assign(new Error('HEMIS integratsiyasi o‘chirilgan'), { statusCode: 503 });
  }
  const cleanLogin = login.trim();
  if (!cleanLogin || !password) {
    throw Object.assign(new Error('Talaba ID va parol kiritilishi shart'), { statusCode: 400 });
  }

  // Credentials are passed directly to official HEMIS REST API and NEVER logged or stored
  const authRes = await fetchHemisJson<Record<string, unknown>>('/auth/login', {
    method: 'POST',
    body: { login: cleanLogin, password }
  });

  const token = String(
    authRes.data?.token ||
    (authRes.raw.data as Record<string, unknown> | undefined)?.token ||
    authRes.raw?.token ||
    (typeof authRes.data === 'string' ? authRes.data : '') ||
    ''
  ).trim();

  if (!authRes.ok || !token) {
    const msg = String(authRes.raw?.error || 'HEMIS login yoki parol noto‘g‘ri');
    throw Object.assign(new Error(msg), { statusCode: 401 });
  }

  const meRes = await fetchHemisJson<Record<string, unknown>>('/account/me', { token });
  if (!meRes.ok || !meRes.data) {
    throw Object.assign(new Error('HEMIS profil ma’lumotlarini olib bo‘lmadi'), { statusCode: 502 });
  }

  const profile = mapHemisProfile(meRes.data);
  if (!profile.studentIdNumber) {
    throw Object.assign(new Error('HEMIS student_id_number aniqlanmadi'), { statusCode: 422 });
  }

  return { token, profile };
}

export async function upsertHemisStudent(
  profile: MappedHemisStudent,
  ipAddress = '',
  userAgent = ''
): Promise<{ userId: number; studentId: number; groupId: number | null; facultyId: number | null }> {
  const result = await withTransaction(async (client) => {
    let facultyId: number | null = null;
    if (profile.facultyName) {
      const fCode = profile.facultyCode || profile.facultyName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      const facRes = await client.query<{ id: number }>(
        `INSERT INTO faculties (code, hemis_id, name, is_active, updated_at)
         VALUES ($1, $2, $3, TRUE, NOW())
         ON CONFLICT (hemis_id) DO UPDATE SET name = EXCLUDED.name, is_active = TRUE, updated_at = NOW()
         RETURNING id`,
        [`hemis-fac-${fCode}`, `hemis-fac-${fCode}`, profile.facultyName]
      );
      facultyId = facRes.rows[0].id;
    }

    let programId: number | null = null;
    if (profile.specialtyName) {
      const pCode = profile.specialtyName.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 48);
      const progRes = await client.query<{ id: number }>(
        `INSERT INTO academic_programs (faculty_id, code, hemis_id, name, degree_type, is_active)
         VALUES ($1, $2, $3, $4, 'bachelor', TRUE)
         ON CONFLICT (hemis_id) DO UPDATE SET name = EXCLUDED.name, faculty_id = COALESCE(EXCLUDED.faculty_id, academic_programs.faculty_id)
         RETURNING id`,
        [facultyId, `H-${pCode}`, `hemis-prog-${pCode}`, profile.specialtyName]
      );
      programId = progRes.rows[0].id;
    }

    let groupId: number | null = null;
    if (profile.groupName) {
      const gKey = profile.groupCode || profile.groupName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      const grpRes = await client.query<{ id: number }>(
        `INSERT INTO groups (faculty_id, program_id, code, hemis_id, name, course_year, education_form, is_active, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE, NOW())
         ON CONFLICT (hemis_id) DO UPDATE SET
           name = EXCLUDED.name,
           faculty_id = COALESCE(EXCLUDED.faculty_id, groups.faculty_id),
           program_id = COALESCE(EXCLUDED.program_id, groups.program_id),
           course_year = EXCLUDED.course_year,
           education_form = EXCLUDED.education_form,
           is_active = TRUE,
           updated_at = NOW()
         RETURNING id`,
        [
          facultyId,
          programId,
          profile.groupName,
          `hemis-grp-${gKey}`,
          profile.groupName,
          profile.courseYear,
          profile.educationForm
        ]
      );
      groupId = grpRes.rows[0].id;
    }

    const userLogin = profile.studentIdNumber.toLowerCase();
    const externalId = `hemis-${profile.studentIdNumber}`;
    const userRes = await client.query<{ id: number }>(
      `INSERT INTO users (
         login, full_name, first_name, last_name, middle_name,
         email, phone, avatar_path, external_id, auth_source, primary_role,
         is_active, last_login_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'hemis', 'talaba', TRUE, NOW(), NOW())
       ON CONFLICT (login) DO UPDATE SET
         full_name = EXCLUDED.full_name,
         first_name = EXCLUDED.first_name,
         last_name = EXCLUDED.last_name,
         middle_name = EXCLUDED.middle_name,
         email = CASE WHEN EXCLUDED.email <> '' THEN EXCLUDED.email ELSE users.email END,
         phone = CASE WHEN EXCLUDED.phone <> '' THEN EXCLUDED.phone ELSE users.phone END,
         avatar_path = CASE WHEN EXCLUDED.avatar_path <> '' THEN EXCLUDED.avatar_path ELSE users.avatar_path END,
         external_id = COALESCE(users.external_id, EXCLUDED.external_id),
         auth_source = 'hemis',
         is_active = TRUE,
         last_login_at = NOW(),
         updated_at = NOW()
       RETURNING id`,
      [
        userLogin,
        profile.fullName,
        profile.firstName,
        profile.lastName,
        profile.middleName,
        profile.email,
        profile.phone,
        profile.avatarUrl,
        externalId
      ]
    );
    const userId = userRes.rows[0].id;

    await client.query(
      `INSERT INTO user_roles (user_id, role_id)
       SELECT $1, id FROM roles WHERE code = 'talaba'
       ON CONFLICT DO NOTHING`,
      [userId]
    );

    const studentRes = await client.query<{ id: number }>(
      `INSERT INTO students (user_id, student_id_number, faculty_id, program_id, group_id, course_year, education_form, academic_status, source, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'hemis', NOW())
       ON CONFLICT (student_id_number) DO UPDATE SET
         user_id = EXCLUDED.user_id,
         faculty_id = COALESCE(EXCLUDED.faculty_id, students.faculty_id),
         program_id = COALESCE(EXCLUDED.program_id, students.program_id),
         group_id = COALESCE(EXCLUDED.group_id, students.group_id),
         course_year = EXCLUDED.course_year,
         education_form = EXCLUDED.education_form,
         academic_status = EXCLUDED.academic_status,
         source = 'hemis',
         updated_at = NOW()
       RETURNING id`,
      [
        userId,
        profile.studentIdNumber,
        facultyId,
        programId,
        groupId,
        profile.courseYear,
        profile.educationForm,
        profile.academicStatus
      ]
    );
    const studentId = studentRes.rows[0].id;

    await client.query(
      `INSERT INTO hemis_profiles (
         user_id, hemis_student_id, student_id_number, faculty_name, specialty_name,
         group_name, course_label, education_form, academic_status, avatar_url, raw_snapshot, last_synced_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, NOW(), NOW())
       ON CONFLICT (hemis_student_id) DO UPDATE SET
         user_id = EXCLUDED.user_id,
         faculty_name = EXCLUDED.faculty_name,
         specialty_name = EXCLUDED.specialty_name,
         group_name = EXCLUDED.group_name,
         course_label = EXCLUDED.course_label,
         education_form = EXCLUDED.education_form,
         academic_status = EXCLUDED.academic_status,
         avatar_url = EXCLUDED.avatar_url,
         raw_snapshot = EXCLUDED.raw_snapshot,
         last_synced_at = NOW(),
         updated_at = NOW()`,
      [
        userId,
        profile.hemisStudentId,
        profile.studentIdNumber,
        profile.facultyName,
        profile.specialtyName,
        profile.groupName,
        profile.courseLabel,
        profile.educationForm,
        profile.academicStatus,
        profile.avatarUrl,
        JSON.stringify(profile.raw)
      ]
    );

    return { userId, studentId, groupId, facultyId };
  });

  await writeAuditLog({
    actorUserId: result.userId,
    action: 'HEMIS_USER_UPSERT',
    entityType: 'students',
    entityId: result.studentId,
    ipAddress,
    userAgent,
    details: { studentIdNumber: profile.studentIdNumber, group: profile.groupName, faculty: profile.facultyName }
  });

  return result;
}

export function extractHemisList(payload: unknown): Array<Record<string, unknown>> {
  if (!payload) return [];
  if (Array.isArray(payload)) return payload as Array<Record<string, unknown>>;
  if (typeof payload === 'object') {
    const obj = payload as Record<string, unknown>;
    if ('data' in obj && obj.data && obj.data !== payload) {
      const inner = extractHemisList(obj.data);
      if (inner.length) return inner;
    }
    for (const k of ['items', 'list', 'rows', 'results']) {
      if (Array.isArray(obj[k])) return obj[k] as Array<Record<string, unknown>>;
    }
  }
  return [];
}

export function parseHemisTimestamp(raw: unknown): Date | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number' || (typeof raw === 'string' && /^\d+(\.\d+)?$/.test(raw.trim()))) {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return null;
    const ms = n > 1e12 ? n : n * 1000;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(String(raw));
  return Number.isNaN(d.getTime()) ? null : d;
}

export async function syncHemisStudentEducationData(
  token: string,
  userId: number,
  studentId: number,
  groupId: number | null
): Promise<{ subjectsSynced: number; schedulesSynced: number; attendanceSynced: number; gradesSynced: number; tasksSynced: number }> {
  const [schedRes, subjRes, attRes, perfRes, taskRes, taskAltRes] = await Promise.all([
    fetchHemisJson<unknown>('/education/schedule', { token }).catch(() => null),
    fetchHemisJson<unknown>('/education/subject-list', { token }).catch(() => null),
    fetchHemisJson<unknown>('/education/attendance', { token }).catch(() => null),
    fetchHemisJson<unknown>('/education/performance', { token }).catch(() => null),
    fetchHemisJson<unknown>('/education/task-list', { token }).catch(() => null),
    fetchHemisJson<unknown>('/education/tasks', { token }).catch(() => null)
  ]);

  const schedList = extractHemisList(schedRes);
  const subjList = extractHemisList(subjRes);
  const attList = extractHemisList(attRes);
  const perfList = extractHemisList(perfRes);
  const taskPrimary = extractHemisList(taskRes);
  const taskList = taskPrimary.length ? taskPrimary : extractHemisList(taskAltRes);

  let subjectsSynced = 0;
  let schedulesSynced = 0;
  let attendanceSynced = 0;
  let gradesSynced = 0;
  let tasksSynced = 0;

  await withTransaction(async (client) => {
    const subjectByName = new Map<string, number>();
    const teacherBySubjectId = new Map<number, number>();

    async function ensureTeacher(rawName: unknown): Promise<{ teacherId: number; teacherUserId: number }> {
      const fullName = String(rawName || 'HEMIS O‘qituvchi').trim();
      const slug = 'hemis.' + fullName.toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.+|\.+$/g, '').slice(0, 32);
      const uRes = await client.query<{ id: number }>(
        `INSERT INTO users (login, full_name, external_id, auth_source, primary_role, is_active)
         VALUES ($1, $2, $3, 'hemis', 'oqituvchi', TRUE)
         ON CONFLICT (login) DO UPDATE SET full_name = EXCLUDED.full_name
         RETURNING id`,
        [slug || 'hemis.teacher', fullName, `hemis-tch-${slug || 'teacher'}`]
      );
      const tUserId = uRes.rows[0].id;
      const tRes = await client.query<{ id: number }>(
        `INSERT INTO teachers (user_id, source)
         VALUES ($1, 'hemis')
         ON CONFLICT (user_id) DO UPDATE SET source = 'hemis'
         RETURNING id`,
        [tUserId]
      );
      return { teacherId: tRes.rows[0].id, teacherUserId: tUserId };
    }

    for (const s of subjList) {
      const subj = (s.subject || {}) as { id?: string | number; code?: string; name?: string };
      const title = String(subj.name || s.name || '').trim();
      if (!title) continue;
      const hSubjId = `hemis-subj-${subj.id || subj.code || title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32)}`;
      const code = String(subj.code || `H-${title.toUpperCase().replace(/[^A-Z0-9]+/g, '').slice(0, 8)}`).trim();
      const sRes = await client.query<{ id: number }>(
        `INSERT INTO subjects (code, hemis_subject_id, name, language)
         VALUES ($1, $2, $3, 'uz')
         ON CONFLICT (hemis_subject_id) DO UPDATE SET name = EXCLUDED.name
         RETURNING id`,
        [code, hSubjId, title]
      );
      const subjectId = sRes.rows[0].id;
      subjectByName.set(title.toLowerCase(), subjectId);
      subjectsSynced++;

      const emp = (s.employee || {}) as { name?: string };
      const { teacherId, teacherUserId } = await ensureTeacher(emp.name);
      teacherBySubjectId.set(subjectId, teacherUserId);
      if (groupId) {
        await client.query(
          `INSERT INTO enrollments (subject_id, group_id, teacher_id, student_id, source)
           VALUES ($1, $2, $3, $4, 'hemis')
           ON CONFLICT DO NOTHING`,
          [subjectId, groupId, teacherId, studentId]
        );
      }
    }

    if (groupId) {
      for (const item of schedList) {
        const subj = (item.subject || {}) as { id?: string | number; name?: string };
        const title = String(subj.name || item.name || '').trim();
        if (!title) continue;

        let subjectId = subjectByName.get(title.toLowerCase());
        if (!subjectId) {
          const hSubjId = `hemis-subj-${subj.id || title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32)}`;
          const code = `H-${title.toUpperCase().replace(/[^A-Z0-9]+/g, '').slice(0, 10)}`;
          const sRes = await client.query<{ id: number }>(
            `INSERT INTO subjects (code, hemis_subject_id, name, language)
             VALUES ($1, $2, $3, 'uz')
             ON CONFLICT (hemis_subject_id) DO UPDATE SET name = EXCLUDED.name
             RETURNING id`,
            [code, hSubjId, title]
          );
          subjectId = sRes.rows[0].id;
          subjectByName.set(title.toLowerCase(), subjectId);
        }

        const emp = (item.employee || {}) as { name?: string };
        const { teacherId, teacherUserId } = await ensureTeacher(emp.name);
        if (!teacherBySubjectId.has(subjectId)) teacherBySubjectId.set(subjectId, teacherUserId);
        const pair = (item.lessonPair || {}) as { start_time?: string; end_time?: string };
        const startTime = String(pair.start_time || item.start_time || '08:30').slice(0, 5);
        const endTime = String(pair.end_time || item.end_time || '09:50').slice(0, 5);
        const aud = (item.auditorium || {}) as { name?: string };
        const room = String(aud.name || item.room || '').trim();

        const rawDate = item.lesson_date ? new Date(Number(item.lesson_date) * 1000) : null;
        const weekdayRaw = Number(
          item.weekday || item.day || (rawDate && !Number.isNaN(rawDate.getTime()) ? ((rawDate.getUTCDay() + 6) % 7) + 1 : 1)
        );
        const weekday = Math.max(1, Math.min(7, weekdayRaw || 1));

        const trType = (item.trainingType || {}) as { name?: string };
        const kindRaw = String(trType.name || '').toLowerCase();
        const lessonType = kindRaw.includes('amaliy')
          ? 'practice'
          : kindRaw.includes('seminar')
          ? 'seminar'
          : kindRaw.includes('lab')
          ? 'lab'
          : 'lecture';

        const extId = `hemis-sch-${groupId}-${weekday}-${startTime}-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 24)}`;
        const schRes = await client.query<{ id: number }>(
          `INSERT INTO schedules (subject_id, group_id, teacher_id, external_id, weekday, start_time, end_time, room, lesson_type, delivery_mode, source)
           VALUES ($1, $2, $3, $4, $5, $6::time, $7::time, $8, $9, 'online', 'hemis')
           ON CONFLICT (external_id) DO UPDATE SET
             teacher_id = EXCLUDED.teacher_id,
             end_time = EXCLUDED.end_time,
             room = EXCLUDED.room,
             lesson_type = EXCLUDED.lesson_type,
             updated_at = NOW()
           RETURNING id`,
          [subjectId, groupId, teacherId, extId, weekday, startTime, endTime, room, lessonType]
        );
        if (rawDate && !Number.isNaN(rawDate.getTime()) && schRes.rows[0]?.id) {
          const dStr = rawDate.toISOString().slice(0, 10);
          const todayStr = new Date(Date.now() + config.utcOffsetMinutes * 60_000).toISOString().slice(0, 10);
          if (dStr < todayStr) {
            await client.query(
              `INSERT INTO lessons (schedule_id, subject_id, group_id, teacher_id, lesson_date, topic, status, execution_mode, duration_minutes)
               VALUES ($1, $2, $3, $4, $5::date, $6, 'completed', 'offline_held', 80)
               ON CONFLICT (schedule_id, lesson_date) DO NOTHING`,
              [schRes.rows[0].id, subjectId, groupId, teacherId, dStr, `${title}`]
            ).catch(() => {});
          }
        }
        schedulesSynced++;
      }
    }

    // Upgrade old subjectless HEMIS attendance rows into structured subject/schedule-linked history
    await client.query(
      `DELETE FROM attendance WHERE student_id = $1 AND method = 'hemis_sync' AND external_id IS NULL`,
      [studentId]
    ).catch(() => {});

    for (const a of attList.slice(0, 300)) {
      const dt = parseHemisTimestamp(a.lesson_date || a.date);
      if (!dt) continue;
      const dateKey = dt.toISOString().slice(0, 10);
      const wd = ((dt.getUTCDay() + 6) % 7) + 1;

      const subjObj = (a.subject || {}) as { id?: string | number; name?: string };
      const subjName = String(subjObj.name || a.subject_name || '').trim();
      let subjectId: number | null = null;
      if (subjName) {
        subjectId = subjectByName.get(subjName.toLowerCase()) ?? null;
        if (!subjectId) {
          const hSubjId = `hemis-subj-${subjObj.id || subjName.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32)}`;
          const sRes = await client.query<{ id: number }>(
            `INSERT INTO subjects (code, hemis_subject_id, name, language)
             VALUES ($1, $2, $3, 'uz')
             ON CONFLICT (hemis_subject_id) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
            [`H-${subjName.toUpperCase().replace(/[^A-Z0-9]+/g, '').slice(0, 8)}`, hSubjId, subjName]
          );
          subjectId = sRes.rows[0].id;
          subjectByName.set(subjName.toLowerCase(), subjectId);
        }
      }

      const pairObj = (a.lessonPair || {}) as { start_time?: string; name?: string };
      const pairStart = String(pairObj.start_time || a.start_time || '').slice(0, 5);
      const trName = String((a.trainingType as { name?: string })?.name || '').trim();
      const empName = String((a.employee as { name?: string })?.name || '').trim();

      let scheduleId: number | null = null;
      let lessonId: number | null = null;
      if (subjectId) {
        const schMatch = await client.query<{ id: number; teacher_id: number }>(
          `SELECT id, teacher_id FROM schedules
           WHERE subject_id = $1 AND ($2::bigint IS NULL OR group_id = $2)
           ORDER BY (weekday = $3) DESC, (to_char(start_time,'HH24:MI') = $4) DESC, id ASC LIMIT 1`,
          [subjectId, groupId, wd, pairStart]
        );
        if (schMatch.rows[0]) {
          scheduleId = schMatch.rows[0].id;
          const lRes = await client.query<{ id: number }>(
            `INSERT INTO lessons (schedule_id, subject_id, group_id, teacher_id, lesson_date, topic, status, execution_mode, duration_minutes)
             VALUES ($1, $2, $3, $4, $5::date, $6, 'completed', 'offline_held', 80)
             ON CONFLICT (schedule_id, lesson_date) DO UPDATE SET topic = CASE WHEN lessons.topic = '' THEN EXCLUDED.topic ELSE lessons.topic END
             RETURNING id`,
            [scheduleId, subjectId, groupId, schMatch.rows[0].teacher_id, dateKey, `${subjName}${trName ? ` (${trName})` : ''}`]
          ).catch(() => ({ rows: [] as Array<{ id: number }> }));
          lessonId = lRes.rows[0]?.id ?? null;
        }
      }

      const status = a.explicable
        ? 'excused'
        : Number(a.absent_off || 0) > 0 || Number(a.absent_on || 0) > 0
        ? 'absent'
        : 'present';
      const absentHours = status === 'present' ? 0 : Math.max(2, Number(a.absent_off || 0) + Number(a.absent_on || 0) || 2);
      const extAttId = `hemis-att-${studentId}-${dateKey}-${subjectId || 0}-${a.id || pairStart || attendanceSynced}`;
      const noteText = [trName, pairStart, empName].filter(Boolean).join(' · ') || 'HEMIS davomat sinxronizatsiyasi';

      await client.query(
        `INSERT INTO attendance (
           lesson_id, schedule_id, subject_id, student_id, attendance_date,
           status, absent_hours, external_id, method, note, updated_by
         )
         VALUES ($1, $2, $3, $4, $5::date, $6, $7, $8, 'hemis_sync', $9, $10)
         ON CONFLICT (external_id)
         DO UPDATE SET
           status = EXCLUDED.status,
           subject_id = COALESCE(EXCLUDED.subject_id, attendance.subject_id),
           schedule_id = COALESCE(EXCLUDED.schedule_id, attendance.schedule_id),
           lesson_id = COALESCE(EXCLUDED.lesson_id, attendance.lesson_id),
           absent_hours = EXCLUDED.absent_hours,
           note = EXCLUDED.note,
           updated_at = NOW()`,
        [lessonId, scheduleId, subjectId, studentId, dateKey, status, absentHours, extAttId, noteText, userId]
      );
      attendanceSynced++;
    }

    // Detect whether HEMIS /education/performance grades without max_ball use 5-point scale
    const parsedPerfScores = perfList.map((p) => {
      const ov = (p.overallScore && typeof p.overallScore === 'object' ? p.overallScore : {}) as { grade?: number };
      return Number(typeof p.grade === 'object' ? (p.grade as { grade?: number })?.grade : (p.grade ?? ov.grade ?? p.score ?? p.ball ?? 0));
    }).filter((n) => Number.isFinite(n) && n > 0);
    const likelyFiveScale = parsedPerfScores.length > 0 && parsedPerfScores.every((s) => s <= 5);

    // Sync HEMIS /education/performance into grades
    for (const p of perfList.slice(0, 300)) {
      const subj = (p.subject || {}) as { id?: string | number; name?: string };
      const subjName = String(subj.name || p.subject_name || '').trim();
      if (!subjName) continue;
      let subjectId = subjectByName.get(subjName.toLowerCase());
      if (!subjectId) {
        const hSubjId = `hemis-subj-${subj.id || subjName.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32)}`;
        const sRes = await client.query<{ id: number }>(
          `INSERT INTO subjects (code, hemis_subject_id, name, language)
           VALUES ($1, $2, $3, 'uz')
           ON CONFLICT (hemis_subject_id) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
          [`H-${subjName.toUpperCase().replace(/[^A-Z0-9]+/g, '').slice(0, 8)}`, hSubjId, subjName]
        );
        subjectId = sRes.rows[0].id;
        subjectByName.set(subjName.toLowerCase(), subjectId);
      }

      const overall = (p.overallScore && typeof p.overallScore === 'object' ? p.overallScore : {}) as { grade?: number; max_ball?: number; percent?: number };
      const gradeObj = (p.grade && typeof p.grade === 'object' ? p.grade : {}) as { grade?: number; max_ball?: number; name?: string };
      const rawScore = Number(
        typeof p.grade === 'number' || typeof p.grade === 'string'
          ? p.grade
          : (gradeObj.grade ?? overall.grade ?? p.score ?? p.ball ?? 0)
      );
      if (!Number.isFinite(rawScore)) continue;

      const explicitMax = Number(p.max_ball ?? overall.max_ball ?? gradeObj.max_ball ?? 0);
      const maxScore = explicitMax > 0
        ? explicitMax
        : (likelyFiveScale || (rawScore > 0 && rawScore <= 5) ? 5 : 100);

      const exTypeRaw = String((p.examType as { name?: string })?.name || (p.trainingType as { name?: string })?.name || p.exam_type || '').toLowerCase();
      const controlType = exTypeRaw.includes('yakun') ? 'final' : exTypeRaw.includes('oraliq') ? 'midterm' : exTypeRaw.includes('umum') ? 'total' : 'current';
      const gradedAt =
        parseHemisTimestamp(p.lesson_date) ||
        parseHemisTimestamp(p.exam_date) ||
        parseHemisTimestamp(p.examDate) ||
        parseHemisTimestamp(p.grade_date) ||
        parseHemisTimestamp(p.date) ||
        parseHemisTimestamp(p.updated_at) ||
        parseHemisTimestamp(p.created_at) ||
        parseHemisTimestamp((p.lesson as { lesson_date?: unknown })?.lesson_date);
      const semObj = (p.semester || {}) as { name?: string; code?: string };
      const semesterName = String(semObj.name || semObj.code || p.semester_name || '').trim().slice(0, 60);
      const empObj = (p.employee || {}) as { name?: string };
      const teacherName = String(empObj.name || p.teacher_name || '').trim().slice(0, 120);
      const lessonTopic = String((p.trainingType as { name?: string })?.name || p.topic || p.theme || p.comment || '').trim().slice(0, 200);
      const extGradeId = `hemis-perf-${studentId}-${subjectId}-${controlType}-${p.id || ''}`;

      await client.query(
        `INSERT INTO grades (
           subject_id, student_id, control_type, source_type, external_id,
           score, max_score, comment, graded_at, semester_name, teacher_name, lesson_topic
         )
         VALUES ($1, $2, $3, 'hemis_sync', $4, $5, $6, 'HEMIS baho sinxronizatsiyasi', $7, $8, $9, $10)
         ON CONFLICT (external_id) DO UPDATE SET
           score = EXCLUDED.score,
           max_score = EXCLUDED.max_score,
           graded_at = COALESCE(EXCLUDED.graded_at, grades.graded_at),
           semester_name = CASE WHEN EXCLUDED.semester_name <> '' THEN EXCLUDED.semester_name ELSE grades.semester_name END,
           teacher_name = CASE WHEN EXCLUDED.teacher_name <> '' THEN EXCLUDED.teacher_name ELSE grades.teacher_name END,
           lesson_topic = CASE WHEN EXCLUDED.lesson_topic <> '' THEN EXCLUDED.lesson_topic ELSE grades.lesson_topic END,
           updated_at = NOW()`,
        [subjectId, studentId, controlType, extGradeId, rawScore, maxScore, gradedAt, semesterName, teacherName, lessonTopic]
      );
      gradesSynced++;
    }

    // Sync HEMIS /education/task-list into assignments
    for (const t of taskList.slice(0, 150)) {
      const subj = (t.subject || {}) as { id?: string | number; name?: string };
      const subjName = String(subj.name || t.subject_name || '').trim();
      const title = String(t.name || t.title || '').trim();
      if (!title) continue;
      let subjectId = subjName ? subjectByName.get(subjName.toLowerCase()) : undefined;
      if (!subjectId) {
        const fallbackName = subjName || 'HEMIS Fani';
        const hSubjId = `hemis-subj-${subj.id || fallbackName.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32)}`;
        const sRes = await client.query<{ id: number }>(
          `INSERT INTO subjects (code, hemis_subject_id, name, language)
           VALUES ($1, $2, $3, 'uz')
           ON CONFLICT (hemis_subject_id) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
          [`H-${fallbackName.toUpperCase().replace(/[^A-Z0-9]+/g, '').slice(0, 8)}`, hSubjId, fallbackName]
        );
        subjectId = sRes.rows[0].id;
        subjectByName.set(fallbackName.toLowerCase(), subjectId);
      }

      const teacherUserId = teacherBySubjectId.get(subjectId) ?? userId;
      const extTaskId = `hemis-task-${t.id || title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32)}`;
      const deadline = parseHemisTimestamp(t.deadline || t.due_date);
      const dueAt = deadline ? deadline.toISOString() : null;
      const maxBall = Math.max(1, Number(t.max_ball || 100));

      await client.query(
        `INSERT INTO assignments (subject_id, group_id, teacher_user_id, title, description, max_score, due_at, external_id, source, is_published)
         VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8, 'hemis', TRUE)
         ON CONFLICT (external_id) DO UPDATE SET
           title = EXCLUDED.title,
           description = EXCLUDED.description,
           max_score = EXCLUDED.max_score,
           due_at = COALESCE(EXCLUDED.due_at, assignments.due_at),
           updated_at = NOW()`,
        [subjectId, groupId, teacherUserId, title.slice(0, 200), String(t.comment || t.description || '').slice(0, 3000), maxBall, dueAt, extTaskId]
      );
      tasksSynced++;
    }
  });

  await backfillHistoricalLessons().catch(() => 0);

  return { subjectsSynced, schedulesSynced, attendanceSynced, gradesSynced, tasksSynced };
}
