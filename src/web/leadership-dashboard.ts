import type { FastifyInstance } from 'fastify';
import { requireAuth, type AuthUser } from '../auth/session.js';
import { config } from '../config.js';
import { query } from '../db/pool.js';
import { leadershipId, leadershipRole, leadershipScope, LEADERSHIP_PANELS, resolveLeadershipFaculty } from './leadership-policy.js';
import { esc, renderAppShell } from './ui-renderer.js';

const REPORT_PATH = '/academic-overview';
const DAYS = 28;

export function renderLeadershipHome(user: AuthUser): string | null {
  const role = leadershipRole(user.primaryRole);
  if (!role) return null;
  const panel = LEADERSHIP_PANELS[role];
  const scope = leadershipScope(user);
  const ready = scope.kind !== 'unassigned' && user.permissions.has('rector.audit');
  const bp = config.basePath;
  const cards: { heading: string; text: string; href?: string }[] = [];
  if (ready) {
    const emphasis = panel.emphasis;
    cards.push({
      heading: emphasis === 'review' ? 'Dars ijrosini tekshirish' : 'O‘quv qamrovini tahlil qilish',
      text: scope.kind === 'university' ? 'Fakultet → guruh → fan → dars holati' : 'Guruh → fan → dars holati',
      href: REPORT_PATH
    });
    if (scope.kind === 'university') {
      cards.push({ heading: emphasis === 'review' ? 'Jadval va dars intizomi' : 'Ijro bo‘yicha batafsil hisobot',
        text: 'Universitet bo‘yicha jadval, darslar tarixi va o‘qituvchi faolligi.', href: '/rector' });
    }
  } else {
    cards.push({ heading: 'Hisobot hali ochilmagan', text: panel.emphasis === 'department'
      ? 'Kafedra hisobotini ochish uchun tizimda tasdiqlangan kafedra biriktiruvi kerak. Fakultet doirasi kafedra o‘rniga ishlatilmaydi.'
      : scope.kind === 'unassigned' ? 'Avval tizim administratori profilingizga fakultetni biriktirishi kerak.'
      : 'O‘quv hisobotiga ruxsat berilmagan.' });
  }
  if (scope.kind === 'university' && (user.permissions.has('tasks.view') || user.permissions.has('tasks.assign'))) {
    cards.push({ heading: 'Xizmat topshiriqlari', text: 'Topshiriqlar va ijro muddatlari.', href: '/tasks' });
  }
  if (scope.kind === 'university' && user.permissions.has('employees.view')) {
    cards.push({ heading: 'Xodimlar', text: 'Universitet xodimlari va o‘qituvchilari.', href: '/directory' });
  }
  return renderAppShell({ user, activeKey: 'home', title: panel.title, bodyHtml: `
    <div class="card"><h2>${esc(panel.title)}</h2><p>${esc(panel.focus)}</p></div>
    <div class="grid grid-2">${cards.map((card) => `<div class="card"><h3>${esc(card.heading)}</h3><p>${esc(card.text)}</p>
        ${card.href ? `<a class="btn btn-sm btn-primary" href="${bp}${card.href}">Ochish →</a>` : ''}</div>`).join('')}</div>`
  });
}

type RollupRow = { id: string; name: string; groups: string; subjects: string; total: string; held: string; review: string };
type HistoryRow = { id: string; day: string; status: string };
type ScopeRow = { id: string; name: string };

function path(faculty?: number, group?: number, subject?: number): string {
  const args = new URLSearchParams();
  if (faculty) args.set('faculty', String(faculty));
  if (group) args.set('group', String(group));
  if (subject) args.set('subject', String(subject));
  return `${config.basePath}${REPORT_PATH}${args.size ? '?' + args.toString() : ''}`;
}

const lessonCounts = `
  COUNT(l.id)::text AS total,
  COUNT(l.id) FILTER (WHERE l.execution_mode IN ('online_held','offline_held'))::text AS held,
  COUNT(l.id) FILTER (WHERE l.execution_mode = 'test_short'
    OR (l.execution_mode = 'planned' AND l.lesson_date < CURRENT_DATE))::text AS review
`;

export function registerLeadershipOverview(app: FastifyInstance): void {
  app.get(REPORT_PATH, async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const role = leadershipRole(user.primaryRole);
    if (!role || !user.permissions.has('rector.audit')) return reply.code(403).send('Ruxsat yo‘q');
    const filters = req.query as { faculty?: unknown; group?: unknown; subject?: unknown };
    const chosen = resolveLeadershipFaculty(leadershipScope(user), filters.faculty);
    if (!chosen.allowed) return reply.code(403).send('Ruxsat yo‘q');
    const facultyId = chosen.id ?? undefined;
    const groupId = leadershipId(filters.group) ?? undefined;
    const subjectId = leadershipId(filters.subject) ?? undefined;
    if ((filters.group !== undefined && (!groupId || !facultyId)) || (filters.subject !== undefined && (!subjectId || !groupId))) {
      return reply.code(400).send('Fakultet, guruh va fanni ketma-ket tanlang.');
    }

    const faculty = facultyId ? (await query<ScopeRow>('SELECT id, name FROM faculties WHERE id = $1 AND is_active', [facultyId])).rows[0] : undefined;
    if (facultyId && !faculty) return reply.code(404).send('Fakultet topilmadi.');
    const group = groupId
      ? (await query<ScopeRow>('SELECT id, name FROM groups WHERE id = $1 AND faculty_id = $2 AND is_active', [groupId, facultyId])).rows[0]
      : undefined;
    if (groupId && !group) return reply.code(404).send('Guruh topilmadi.');

    const period = "l.lesson_date BETWEEN CURRENT_DATE - ($1::int - 1) AND CURRENT_DATE";
    let rows: RollupRow[] = [];
    let history: HistoryRow[] = [];
    let subject: ScopeRow | undefined;
    const emphasis = LEADERSHIP_PANELS[role].emphasis;
    if (subjectId) {
      subject = (await query<ScopeRow>(`SELECT sub.id, sub.name FROM subjects sub
        WHERE sub.id = $1 AND EXISTS (SELECT 1 FROM schedules sc WHERE sc.group_id = $2 AND sc.subject_id = sub.id AND sc.is_active
          UNION ALL SELECT 1 FROM lessons l WHERE l.group_id = $2 AND l.subject_id = sub.id)
      `, [subjectId, groupId])).rows[0];
      if (!subject) return reply.code(404).send('Fan topilmadi.');
      history = (await query<HistoryRow>(`SELECT l.id::text, l.lesson_date::text AS day, l.execution_mode AS status
        FROM lessons l WHERE l.group_id = $2 AND l.subject_id = $3 AND ${period}
        ORDER BY l.lesson_date DESC, l.id DESC LIMIT 150`, [DAYS, groupId, subjectId])).rows;
    } else if (groupId) {
      rows = (await query<RollupRow>(`SELECT sub.id::text, sub.name, '1' AS groups, '1' AS subjects, ${lessonCounts}
        FROM subjects sub JOIN (
          SELECT sc.subject_id FROM schedules sc WHERE sc.group_id = $2 AND sc.is_active
          UNION SELECT l.subject_id FROM lessons l WHERE l.group_id = $2 AND ${period}
        ) offerings ON offerings.subject_id = sub.id
        LEFT JOIN lessons l ON l.subject_id = sub.id AND l.group_id = $2 AND ${period}
        GROUP BY sub.id, sub.name`, [DAYS, groupId])).rows;
    } else if (facultyId) {
      rows = (await query<RollupRow>(`SELECT g.id::text, g.name, '1' AS groups, COUNT(DISTINCT l.subject_id)::text AS subjects, ${lessonCounts}
        FROM groups g LEFT JOIN lessons l ON l.group_id = g.id AND ${period}
        WHERE g.faculty_id = $2 AND g.is_active GROUP BY g.id, g.name`, [DAYS, facultyId])).rows;
    } else {
      rows = (await query<RollupRow>(`SELECT f.id::text, f.name, COUNT(DISTINCT g.id)::text AS groups,
        COUNT(DISTINCT l.subject_id)::text AS subjects, ${lessonCounts}
        FROM faculties f LEFT JOIN groups g ON g.faculty_id = f.id AND g.is_active
        LEFT JOIN lessons l ON l.group_id = g.id AND ${period}
        WHERE f.is_active GROUP BY f.id, f.name`, [DAYS])).rows;
    }
    rows.sort((a, b) => (emphasis === 'review' ? Number(b.review) - Number(a.review) : Number(b.held) - Number(a.held)) || a.name.localeCompare(b.name));
    const captions: Record<string,string> = { planned: 'Rejada', live_active: 'Jonli', online_held: 'Onlayn o‘tilgan', offline_held: 'Oflayn o‘tilgan', test_short: 'Qisqa sinov' };
    const bodyHtml = `
      <div class="card">
        <p><a href="${config.basePath}/">Panel</a> › <a href="${path()}">O‘quv jarayoni hisoboti</a>
          ${faculty ? ` › <a href="${path(facultyId)}">${esc(faculty.name)}</a>` : ''}
          ${group ? ` › <a href="${path(facultyId, groupId)}">${esc(group.name)}</a>` : ''}
          ${subject ? ` › ${esc(subject.name)}` : ''}
        </p>
        <h2>${esc(subject?.name ?? group?.name ?? faculty?.name ?? 'Fakultetlar bo‘yicha hisobot')}</h2>
        <p class="section-sub">Oxirgi ${DAYS} kun. E’tibor: qisqa sinovlar va sanasi o‘tgan, lekin holati hali “Rejada” bo‘lgan darslar.</p>
      </div>
      <div class="card" style="overflow:auto">
        ${subject
          ? (history.length ? `<table><thead><tr><th>Sana</th><th>Holat</th></tr></thead><tbody>
            ${history.map(h => `<tr><td>${esc(h.day)}</td><td>${esc(Object.hasOwn(captions,h.status) ? captions[h.status] : h.status)}</td></tr>`).join('')}</tbody></table>` : '<p>Bu davrda dars qaydi topilmadi.</p>')
          : (rows.length ? `<table><thead><tr><th>${groupId ? 'Fan' : facultyId ? 'Guruh' : 'Fakultet'}</th>${facultyId ? '' : '<th>Faol guruhlar</th>'}<th>Qaydlar</th><th>O‘tilgan</th><th>E’tibor</th></tr></thead><tbody>
            ${rows.map(row => { const id = leadershipId(row.id); if (!id) return ''; return `<tr><td><a href="${groupId ? path(facultyId,groupId,id) : facultyId ? path(facultyId,id) : path(id)}">${esc(row.name)}</a></td>${facultyId ? '' : `<td>${esc(row.groups)}</td>`}<td>${esc(row.total)}</td><td>${esc(row.held)}</td><td>${esc(row.review)}</td></tr>`; }).join('')}</tbody></table>` : '<p>Ma’lumot topilmadi.</p>')}
      </div>
    `;
    reply.type('text/html; charset=utf-8');
    return renderAppShell({ user, activeKey: 'home', title: 'O‘quv jarayoni hisoboti', bodyHtml });
  });
}
