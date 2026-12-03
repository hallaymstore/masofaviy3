-- Expanded university roles (kutubxonachi, dekan_orinbosari), granular permissions,
-- faculty/department scope on users, and staff task delegation table.

ALTER TABLE users ADD COLUMN IF NOT EXISTS scope_faculty_id BIGINT REFERENCES faculties(id) ON DELETE SET NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS scope_department_id BIGINT REFERENCES departments(id) ON DELETE SET NULL;

INSERT INTO roles (code, name_uz, description, hierarchy_level) VALUES
  ('dekan_orinbosari', 'Dekan o‘rinbosari', 'Fakultet guruhlari, davomat, jadval va talaba arizalarini nazorat qilish', 6),
  ('kutubxonachi', 'Kutubxonachi', 'Elektron kutubxona fondini boshqarish va resurslarni yuklash', 8)
ON CONFLICT (code) DO UPDATE SET
  name_uz = EXCLUDED.name_uz,
  description = EXCLUDED.description,
  hierarchy_level = EXCLUDED.hierarchy_level;

-- Adjust hierarchy levels cleanly
UPDATE roles SET hierarchy_level = 7 WHERE code = 'kafedra_mudiri';
UPDATE roles SET hierarchy_level = 8 WHERE code = 'tyutor';
UPDATE roles SET hierarchy_level = 9 WHERE code = 'texnik_xodim';
UPDATE roles SET hierarchy_level = 9 WHERE code = 'kutubxonachi';
UPDATE roles SET hierarchy_level = 10 WHERE code = 'oqituvchi';
UPDATE roles SET hierarchy_level = 11 WHERE code = 'talaba';

INSERT INTO permissions (code, module, description) VALUES
  ('panel.switch', 'admin', 'Boshqa rollar panellarini ko‘rish rejimida ochish'),
  ('employees.view', 'users', 'Barcha xodimlar va o‘qituvchilar ro‘yxatini ko‘rish'),
  ('employees.manage', 'users', 'Xodimlar, o‘qituvchilar va rahbariyat hisoblarini boshqarish'),
  ('tasks.assign', 'tasks', 'Xodimlarga topshiriq berish va ijrosini nazorat qilish'),
  ('tasks.view', 'tasks', 'Biriktirilgan topshiriqlarni ko‘rish'),
  ('rector.audit', 'rector', 'Darslar o‘tilishi, o‘qituvchi ishtiroki va jadval to‘g‘riligi nazorati'),
  ('tech.bugs', 'monitoring', 'Tizim xatoliklari, buglar va loglarni kuzatish'),
  ('library.stats', 'library', 'Kutubxona statistikasi va fond nazorati')
ON CONFLICT (code) DO NOTHING;

-- Superadmin gets everything
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p WHERE r.code = 'superadmin'
ON CONFLICT DO NOTHING;

-- Admin gets all management + directory + tasks + rector audit (except optional super-level if needed, full operational control)
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.code = 'admin' AND p.code IN (
  'admin.dashboard','users.manage','users.import_excel','structure.manage','schedule.manage','schedule.view',
  'live.host','live.join','attendance.manage','attendance.view','grades.manage','grades.view',
  'exams.manage','library.manage','library.view','library.stats','monitoring.view','tech.bugs',
  'reports.export','hemis.sync','employees.view','employees.manage','tasks.assign','tasks.view','rector.audit','panel.switch'
)
ON CONFLICT DO NOTHING;

-- Rektor: full university oversight, audit of lessons/teachers/schedules, tasks, staff directory, reports
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.code = 'rektor' AND p.code IN (
  'admin.dashboard','schedule.view','attendance.view','grades.view','library.view','library.stats',
  'monitoring.view','reports.export','employees.view','tasks.assign','tasks.view','rector.audit'
)
ON CONFLICT DO NOTHING;

-- Prorektor: academic/scientific process supervision, schedules, exams, tasks, teachers/staff monitoring
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.code = 'prorektor' AND p.code IN (
  'admin.dashboard','schedule.view','schedule.manage','attendance.view','grades.view','exams.manage',
  'library.view','monitoring.view','reports.export','employees.view','tasks.assign','tasks.view','rector.audit'
)
ON CONFLICT DO NOTHING;

-- Dekan: faculty-scoped students, groups, programs, teachers, schedules, attendance, grades, tasks
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.code = 'dekan' AND p.code IN (
  'admin.dashboard','structure.manage','schedule.manage','schedule.view','attendance.view','attendance.manage',
  'grades.view','library.view','reports.export','users.import_excel','employees.view','tasks.assign','tasks.view','rector.audit'
)
ON CONFLICT DO NOTHING;

-- Dekan o'rinbosari: faculty-scoped attendance, schedules, student requests, group monitoring
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.code = 'dekan_orinbosari' AND p.code IN (
  'admin.dashboard','schedule.view','schedule.manage','attendance.view','attendance.manage',
  'grades.view','library.view','reports.export','employees.view','tasks.view','rector.audit'
)
ON CONFLICT DO NOTHING;

-- Kafedra mudiri: department subjects, teachers, exams, schedules, tasks
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.code = 'kafedra_mudiri' AND p.code IN (
  'admin.dashboard','schedule.manage','schedule.view','attendance.view','grades.view','exams.manage',
  'library.manage','library.view','reports.export','employees.view','tasks.assign','tasks.view','rector.audit'
)
ON CONFLICT DO NOTHING;

-- Kutubxonachi: library management + stats + tasks
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.code = 'kutubxonachi' AND p.code IN (
  'library.manage','library.view','library.stats','tasks.view','schedule.view'
)
ON CONFLICT DO NOTHING;

-- Texnik xodim: monitoring, bugs/errors, HEMIS sync, tasks
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.code = 'texnik_xodim' AND p.code IN (
  'monitoring.view','tech.bugs','hemis.sync','schedule.view','live.join','tasks.view'
)
ON CONFLICT DO NOTHING;

-- O'qituvchi & Tyutor
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.code = 'oqituvchi' AND p.code IN (
  'schedule.view','live.host','live.join','attendance.view','attendance.manage','grades.manage','grades.view',
  'exams.manage','library.manage','library.view','reports.export','tasks.view'
)
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.code = 'tyutor' AND p.code IN (
  'schedule.view','attendance.view','attendance.manage','grades.view','library.view','reports.export','tasks.view'
)
ON CONFLICT DO NOTHING;

-- Staff task delegation table
CREATE TABLE IF NOT EXISTS staff_tasks (
  id BIGSERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  assigned_by BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  assigned_to BIGINT REFERENCES users(id) ON DELETE SET NULL,
  target_role TEXT NOT NULL DEFAULT '',
  faculty_id BIGINT REFERENCES faculties(id) ON DELETE SET NULL,
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'in_progress', 'done', 'cancelled')),
  due_date DATE,
  completion_note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_staff_tasks_assignee ON staff_tasks(assigned_to, status);
CREATE INDEX IF NOT EXISTS idx_staff_tasks_role ON staff_tasks(target_role, status);
