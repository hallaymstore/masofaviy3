-- Seed 10 university roles, granular permissions, and default system settings

INSERT INTO roles (code, name_uz, description, hierarchy_level) VALUES
  ('superadmin', 'Superadmin', 'Tizimning barcha modullari va xavfsizlik sozlamalariga to‘liq ruxsat', 1),
  ('admin', 'Admin', 'Universitet platformasi ma’muri', 2),
  ('rektor', 'Rektor', 'Universitet rahbariyati boshqaruvi va tahlillar', 3),
  ('prorektor', 'Prorektor', 'O‘quv va ilmiy ishlar bo‘yicha nazorat', 4),
  ('dekan', 'Dekan', 'Fakultet bo‘yicha jadval, davomat va o‘zlashtirish nazorati', 5),
  ('kafedra_mudiri', 'Kafedra mudiri', 'Kafedra fanlari, o‘qituvchilar va nazoratlar boshqaruvi', 6),
  ('tyutor', 'Tyutor', 'Biriktirilgan guruhlar davomati va talabalar bilan ishlash', 7),
  ('texnik_xodim', 'Texnik xodim', 'Server, SFU, TURN va media monitoring nazorati', 8),
  ('oqituvchi', 'O‘qituvchi', 'Jonli darslar, topshiriqlar, testlar va elektron jurnal', 9),
  ('talaba', 'Talaba', 'Dars jadvali, jonli darslar, topshiriqlar, testlar va kutubxona', 10)
ON CONFLICT (code) DO UPDATE SET
  name_uz = EXCLUDED.name_uz,
  description = EXCLUDED.description,
  hierarchy_level = EXCLUDED.hierarchy_level;

INSERT INTO permissions (code, module, description) VALUES
  ('admin.dashboard', 'admin', 'Admin panel va real statistika ko‘rish'),
  ('users.manage', 'users', 'Foydalanuvchilar va rollarni boshqarish'),
  ('users.import_excel', 'users', 'Excel orqali talabalar importi'),
  ('structure.manage', 'structure', 'Fakultet, kafedra, yo‘nalish va guruhlarni boshqarish'),
  ('schedule.manage', 'schedule', 'Dars jadvallari yaratish va tahrirlash'),
  ('schedule.view', 'schedule', 'Dars jadvalini ko‘rish'),
  ('live.host', 'live', 'Jonli dars xonasini ochish va boshqarish'),
  ('live.join', 'live', 'Jonli darsga kirish'),
  ('attendance.manage', 'attendance', 'Davomat qoidalari va qo‘lda tahrirlash'),
  ('attendance.view', 'attendance', 'Davomat jurnali va hisobotini ko‘rish'),
  ('grades.manage', 'grades', 'Elektron jurnalda baho qo‘yish'),
  ('grades.view', 'grades', 'Baholarni ko‘rish'),
  ('exams.manage', 'exams', 'Testlar banki va nazoratlar yaratish'),
  ('exams.take', 'exams', 'Imtihon va test topshirish'),
  ('library.manage', 'library', 'Elektron kutubxonaga resurs yuklash'),
  ('library.view', 'library', 'Elektron kutubxonadan foydalanish'),
  ('monitoring.view', 'monitoring', 'Server CPU/RAM/Disk, SFU va TURN monitoring'),
  ('settings.manage', 'settings', 'Tizim sozlamalari va zaxira nusxalarni boshqarish'),
  ('reports.export', 'reports', 'Excel va PDF hisobotlarni eksport qilish'),
  ('hemis.sync', 'hemis', 'HEMIS sinxronizatsiyasi')
ON CONFLICT (code) DO NOTHING;

-- Assign permissions to roles cleanly
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p WHERE r.code = 'superadmin'
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.code = 'admin' AND p.code <> 'settings.manage'
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.code IN ('rektor', 'prorektor') AND p.code IN ('admin.dashboard','schedule.view','attendance.view','grades.view','library.view','monitoring.view','reports.export')
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.code = 'dekan' AND p.code IN ('admin.dashboard','structure.manage','schedule.manage','schedule.view','attendance.view','attendance.manage','grades.view','library.view','reports.export','users.import_excel')
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.code = 'kafedra_mudiri' AND p.code IN ('admin.dashboard','schedule.manage','schedule.view','attendance.view','grades.view','exams.manage','library.manage','library.view','reports.export')
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.code = 'tyutor' AND p.code IN ('schedule.view','attendance.view','attendance.manage','grades.view','library.view','reports.export')
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.code = 'texnik_xodim' AND p.code IN ('monitoring.view','hemis.sync','schedule.view','live.join')
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.code = 'oqituvchi' AND p.code IN ('schedule.view','live.host','live.join','attendance.view','attendance.manage','grades.manage','grades.view','exams.manage','library.manage','library.view','reports.export')
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r, permissions p
WHERE r.code = 'talaba' AND p.code IN ('schedule.view','live.join','attendance.view','grades.view','exams.take','library.view')
ON CONFLICT DO NOTHING;

INSERT INTO system_settings (key, value_json) VALUES
  ('attendance_policy', '{"lateAfterMinutes": 10, "minAttendancePercent": 70, "activityPingSeconds": 30, "requireMediaOrPing": true}'::jsonb),
  ('media_profiles', '{"ultra_lite":{"audioKbps":20,"video":false},"low":{"width":320,"height":180,"kbps":180,"fps":12},"standard":{"width":640,"height":360,"kbps":380,"fps":15},"high":{"width":854,"height":480,"kbps":650,"fps":24},"hd":{"width":1280,"height":720,"kbps":1200,"fps":24}}'::jsonb),
  ('disk_policy', '{"quotaGb": 20, "warnPercent": 80, "criticalPercent": 92, "retentionDays": 90}'::jsonb)
ON CONFLICT (key) DO NOTHING;
