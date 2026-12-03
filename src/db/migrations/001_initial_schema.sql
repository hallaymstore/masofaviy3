-- HALLAYM EDU — MASOFAVIY 3 Initial PostgreSQL Schema
-- Covers all 36 core academic, auth, HEMIS, SFU live classroom, attendance, exam, storage, and audit tables.

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 1. Core Identity & RBAC
CREATE TABLE IF NOT EXISTS roles (
  id SERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name_uz TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  hierarchy_level INT NOT NULL DEFAULT 100,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS permissions (
  id SERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  module TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS role_permissions (
  role_id INT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_id INT NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE IF NOT EXISTS users (
  id BIGSERIAL PRIMARY KEY,
  login TEXT NOT NULL UNIQUE,
  password_hash TEXT,
  full_name TEXT NOT NULL,
  first_name TEXT NOT NULL DEFAULT '',
  last_name TEXT NOT NULL DEFAULT '',
  middle_name TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  avatar_path TEXT NOT NULL DEFAULT '',
  external_id TEXT UNIQUE,
  auth_source TEXT NOT NULL DEFAULT 'local' CHECK (auth_source IN ('local', 'hemis', 'excel_import', 'oneid')),
  primary_role TEXT NOT NULL DEFAULT 'student',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  must_change_password BOOLEAN NOT NULL DEFAULT FALSE,
  mfa_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  mfa_secret_enc TEXT,
  mfa_recovery_hashes JSONB NOT NULL DEFAULT '[]'::jsonb,
  failed_login_count INT NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  last_login_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_users_role_active ON users(primary_role, is_active);
CREATE INDEX IF NOT EXISTS idx_users_auth_source ON users(auth_source);
CREATE INDEX IF NOT EXISTS idx_users_full_name ON users USING gin (to_tsvector('simple', full_name));

CREATE TABLE IF NOT EXISTS user_roles (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id INT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  scope_faculty_id BIGINT,
  scope_department_id BIGINT,
  assigned_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, role_id)
);

CREATE TABLE IF NOT EXISTS user_sessions (
  id UUID PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  csrf_secret TEXT NOT NULL,
  ip_address TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  device_profile TEXT NOT NULL DEFAULT 'standard' CHECK (device_profile IN ('lite', 'standard')),
  mfa_verified BOOLEAN NOT NULL DEFAULT FALSE,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_sessions_user_active ON user_sessions(user_id, expires_at) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_user_sessions_last_seen ON user_sessions(last_seen_at DESC) WHERE revoked_at IS NULL;

-- 2. University Structure & HEMIS Profiles
CREATE TABLE IF NOT EXISTS faculties (
  id BIGSERIAL PRIMARY KEY,
  code TEXT UNIQUE,
  hemis_id TEXT UNIQUE,
  name TEXT NOT NULL,
  short_name TEXT NOT NULL DEFAULT '',
  dean_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS departments (
  id BIGSERIAL PRIMARY KEY,
  faculty_id BIGINT REFERENCES faculties(id) ON DELETE SET NULL,
  code TEXT UNIQUE,
  hemis_id TEXT UNIQUE,
  name TEXT NOT NULL,
  head_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_departments_faculty ON departments(faculty_id);

CREATE TABLE IF NOT EXISTS academic_programs (
  id BIGSERIAL PRIMARY KEY,
  faculty_id BIGINT REFERENCES faculties(id) ON DELETE SET NULL,
  department_id BIGINT REFERENCES departments(id) ON DELETE SET NULL,
  code TEXT NOT NULL,
  hemis_id TEXT UNIQUE,
  name TEXT NOT NULL,
  degree_type TEXT NOT NULL DEFAULT 'bachelor' CHECK (degree_type IN ('bachelor', 'master', 'doctorate', 'other')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (code, degree_type)
);

CREATE TABLE IF NOT EXISTS academic_terms (
  id BIGSERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  academic_year TEXT NOT NULL,
  semester_number INT NOT NULL DEFAULT 1,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  is_current BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS groups (
  id BIGSERIAL PRIMARY KEY,
  faculty_id BIGINT REFERENCES faculties(id) ON DELETE SET NULL,
  department_id BIGINT REFERENCES departments(id) ON DELETE SET NULL,
  program_id BIGINT REFERENCES academic_programs(id) ON DELETE SET NULL,
  tutor_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  code TEXT UNIQUE,
  hemis_id TEXT UNIQUE,
  name TEXT NOT NULL,
  course_year SMALLINT NOT NULL DEFAULT 1 CHECK (course_year BETWEEN 1 AND 7),
  education_form TEXT NOT NULL DEFAULT 'kunduzgi' CHECK (education_form IN ('kunduzgi', 'sirtqi', 'kechki', 'masofaviy', 'maxsus_sirtqi', 'ikkinchi_oliy', 'qoshma')),
  language TEXT NOT NULL DEFAULT 'uz',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_groups_faculty_form ON groups(faculty_id, education_form) WHERE is_active = TRUE;

CREATE TABLE IF NOT EXISTS students (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  student_id_number TEXT NOT NULL UNIQUE,
  faculty_id BIGINT REFERENCES faculties(id) ON DELETE SET NULL,
  program_id BIGINT REFERENCES academic_programs(id) ON DELETE SET NULL,
  group_id BIGINT REFERENCES groups(id) ON DELETE SET NULL,
  course_year SMALLINT NOT NULL DEFAULT 1,
  education_form TEXT NOT NULL DEFAULT 'kunduzgi',
  academic_status TEXT NOT NULL DEFAULT 'active',
  source TEXT NOT NULL DEFAULT 'local' CHECK (source IN ('hemis', 'excel_import', 'local')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_students_group ON students(group_id);
CREATE INDEX IF NOT EXISTS idx_students_faculty ON students(faculty_id);
CREATE INDEX IF NOT EXISTS idx_students_source ON students(source);

CREATE TABLE IF NOT EXISTS teachers (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  employee_id_number TEXT UNIQUE,
  faculty_id BIGINT REFERENCES faculties(id) ON DELETE SET NULL,
  department_id BIGINT REFERENCES departments(id) ON DELETE SET NULL,
  academic_title TEXT NOT NULL DEFAULT '',
  position TEXT NOT NULL DEFAULT 'O‘qituvchi',
  source TEXT NOT NULL DEFAULT 'local',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS hemis_profiles (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  hemis_student_id TEXT NOT NULL UNIQUE,
  student_id_number TEXT NOT NULL,
  faculty_name TEXT NOT NULL DEFAULT '',
  specialty_name TEXT NOT NULL DEFAULT '',
  group_name TEXT NOT NULL DEFAULT '',
  course_label TEXT NOT NULL DEFAULT '',
  education_form TEXT NOT NULL DEFAULT '',
  academic_status TEXT NOT NULL DEFAULT '',
  avatar_url TEXT NOT NULL DEFAULT '',
  raw_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Subjects, Enrollments & Timetable
CREATE TABLE IF NOT EXISTS subjects (
  id BIGSERIAL PRIMARY KEY,
  code TEXT NOT NULL,
  hemis_subject_id TEXT UNIQUE,
  department_id BIGINT REFERENCES departments(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  credits NUMERIC(4,1) NOT NULL DEFAULT 4.0,
  hours_total INT NOT NULL DEFAULT 120,
  language TEXT NOT NULL DEFAULT 'uz',
  description TEXT NOT NULL DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (code, language)
);

CREATE TABLE IF NOT EXISTS enrollments (
  id BIGSERIAL PRIMARY KEY,
  term_id BIGINT REFERENCES academic_terms(id) ON DELETE SET NULL,
  subject_id BIGINT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  group_id BIGINT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  teacher_id BIGINT REFERENCES teachers(id) ON DELETE SET NULL,
  student_id BIGINT REFERENCES students(id) ON DELETE CASCADE,
  source TEXT NOT NULL DEFAULT 'local',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_enrollments_group_subj_stu ON enrollments(subject_id, group_id, COALESCE(student_id, 0), COALESCE(term_id, 0));

CREATE TABLE IF NOT EXISTS schedules (
  id BIGSERIAL PRIMARY KEY,
  term_id BIGINT REFERENCES academic_terms(id) ON DELETE SET NULL,
  subject_id BIGINT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  group_id BIGINT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  teacher_id BIGINT NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
  external_id TEXT UNIQUE,
  weekday SMALLINT NOT NULL CHECK (weekday BETWEEN 1 AND 7),
  lesson_date DATE,
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  room TEXT NOT NULL DEFAULT '',
  lesson_type TEXT NOT NULL DEFAULT 'lecture' CHECK (lesson_type IN ('lecture', 'practice', 'seminar', 'lab')),
  delivery_mode TEXT NOT NULL DEFAULT 'online' CHECK (delivery_mode IN ('online', 'hybrid', 'offline')),
  is_recurring BOOLEAN NOT NULL DEFAULT TRUE,
  source TEXT NOT NULL DEFAULT 'local',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (end_time > start_time)
);

CREATE INDEX IF NOT EXISTS idx_schedules_group_day ON schedules(group_id, weekday, start_time) WHERE is_active = TRUE;
CREATE INDEX IF NOT EXISTS idx_schedules_teacher_day ON schedules(teacher_id, weekday, start_time) WHERE is_active = TRUE;

CREATE TABLE IF NOT EXISTS lessons (
  id BIGSERIAL PRIMARY KEY,
  schedule_id BIGINT REFERENCES schedules(id) ON DELETE SET NULL,
  subject_id BIGINT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  group_id BIGINT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  teacher_id BIGINT NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
  lesson_date DATE NOT NULL,
  topic TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'live', 'completed', 'cancelled')),
  started_at TIMESTAMPTZ,
  ended_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (schedule_id, lesson_date)
);

CREATE INDEX IF NOT EXISTS idx_lessons_date_status ON lessons(lesson_date DESC, status);

-- 4. Live Classrooms (Mediasoup SFU + Legacy Fallback) & Attendance
CREATE TABLE IF NOT EXISTS live_rooms (
  id UUID PRIMARY KEY,
  lesson_id BIGINT REFERENCES lessons(id) ON DELETE SET NULL,
  schedule_id BIGINT REFERENCES schedules(id) ON DELETE SET NULL,
  subject_id BIGINT REFERENCES subjects(id) ON DELETE SET NULL,
  group_id BIGINT REFERENCES groups(id) ON DELETE SET NULL,
  host_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  room_code TEXT NOT NULL UNIQUE,
  mode TEXT NOT NULL DEFAULT 'lecture' CHECK (mode IN ('lecture', 'seminar', 'legacy_broadcast')),
  status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'active', 'ended')),
  sfu_worker_index INT NOT NULL DEFAULT 0,
  recording_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  max_participants INT NOT NULL DEFAULT 60,
  started_at TIMESTAMPTZ,
  ended_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_live_rooms_status ON live_rooms(status, created_at DESC);

CREATE TABLE IF NOT EXISTS live_room_sessions (
  id BIGSERIAL PRIMARY KEY,
  room_id UUID NOT NULL REFERENCES live_rooms(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  transport_mode TEXT NOT NULL DEFAULT 'webrtc' CHECK (transport_mode IN ('webrtc', 'legacy_audio', 'legacy_poll')),
  media_profile TEXT NOT NULL DEFAULT 'standard',
  mic_permitted BOOLEAN NOT NULL DEFAULT FALSE,
  camera_permitted BOOLEAN NOT NULL DEFAULT FALSE,
  hand_raised BOOLEAN NOT NULL DEFAULT FALSE,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  left_at TIMESTAMPTZ,
  reconnect_count INT NOT NULL DEFAULT 0,
  last_heartbeat_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_live_room_sessions_active ON live_room_sessions(room_id, user_id) WHERE left_at IS NULL;

CREATE TABLE IF NOT EXISTS attendance (
  id BIGSERIAL PRIMARY KEY,
  lesson_id BIGINT REFERENCES lessons(id) ON DELETE CASCADE,
  schedule_id BIGINT REFERENCES schedules(id) ON DELETE SET NULL,
  room_id UUID REFERENCES live_rooms(id) ON DELETE SET NULL,
  student_id BIGINT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  attendance_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'absent' CHECK (status IN ('present', 'late', 'absent', 'excused')),
  first_joined_at TIMESTAMPTZ,
  last_left_at TIMESTAMPTZ,
  total_seconds INT NOT NULL DEFAULT 0,
  reconnect_count INT NOT NULL DEFAULT 0,
  late_minutes INT NOT NULL DEFAULT 0,
  activity_checks_passed INT NOT NULL DEFAULT 0,
  media_connected_seconds INT NOT NULL DEFAULT 0,
  method TEXT NOT NULL DEFAULT 'live_auto' CHECK (method IN ('live_auto', 'legacy_sync', 'manual', 'hemis_sync')),
  note TEXT NOT NULL DEFAULT '',
  updated_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_attendance_lesson_student_date ON attendance(COALESCE(lesson_id, 0), COALESCE(schedule_id, 0), student_id, attendance_date);
CREATE INDEX IF NOT EXISTS idx_attendance_date_status ON attendance(attendance_date DESC, status);
CREATE INDEX IF NOT EXISTS idx_attendance_student_date ON attendance(student_id, attendance_date DESC);

CREATE TABLE IF NOT EXISTS attendance_events (
  id BIGSERIAL PRIMARY KEY,
  attendance_id BIGINT NOT NULL REFERENCES attendance(id) ON DELETE CASCADE,
  room_id UUID REFERENCES live_rooms(id) ON DELETE SET NULL,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL CHECK (event_type IN ('join', 'leave', 'reconnect', 'media_up', 'media_down', 'activity_ack', 'manual_override')),
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_attendance_events_att ON attendance_events(attendance_id, created_at);

-- 5. Storage Metadata (Files & Recordings stored on disk, never binary in SQL)
CREATE TABLE IF NOT EXISTS files (
  id UUID PRIMARY KEY,
  uploader_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  category TEXT NOT NULL CHECK (category IN ('assignment', 'submission', 'library', 'recording', 'avatar', 'import', 'other')),
  original_name TEXT NOT NULL,
  stored_name TEXT NOT NULL,
  storage_path TEXT NOT NULL UNIQUE,
  mime_type TEXT NOT NULL,
  size_bytes BIGINT NOT NULL CHECK (size_bytes >= 0),
  sha256 TEXT NOT NULL,
  access_scope TEXT NOT NULL DEFAULT 'authenticated' CHECK (access_scope IN ('public', 'authenticated', 'course', 'private')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_files_category ON files(category, created_at DESC);

CREATE TABLE IF NOT EXISTS recordings (
  id UUID PRIMARY KEY,
  room_id UUID REFERENCES live_rooms(id) ON DELETE SET NULL,
  lesson_id BIGINT REFERENCES lessons(id) ON DELETE SET NULL,
  subject_id BIGINT REFERENCES subjects(id) ON DELETE SET NULL,
  group_id BIGINT REFERENCES groups(id) ON DELETE SET NULL,
  teacher_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  file_id UUID REFERENCES files(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  duration_seconds INT NOT NULL DEFAULT 0,
  codec TEXT NOT NULL DEFAULT 'vp8+opus',
  status TEXT NOT NULL DEFAULT 'recording' CHECK (status IN ('recording', 'processing', 'ready', 'failed', 'archived')),
  retention_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_recordings_subject_group ON recordings(subject_id, group_id, created_at DESC);

-- 6. Assignments, Exams, Questions, Attempts, Answers, Grades
CREATE TABLE IF NOT EXISTS assignments (
  id BIGSERIAL PRIMARY KEY,
  subject_id BIGINT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  group_id BIGINT REFERENCES groups(id) ON DELETE CASCADE,
  teacher_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  attachment_file_id UUID REFERENCES files(id) ON DELETE SET NULL,
  max_score NUMERIC(6,2) NOT NULL DEFAULT 100.00,
  control_type TEXT NOT NULL DEFAULT 'current' CHECK (control_type IN ('current', 'midterm', 'final')),
  due_at TIMESTAMPTZ,
  is_published BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS submissions (
  id BIGSERIAL PRIMARY KEY,
  assignment_id BIGINT NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
  student_id BIGINT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  content_text TEXT NOT NULL DEFAULT '',
  file_id UUID REFERENCES files(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'graded', 'returned')),
  score NUMERIC(6,2),
  feedback TEXT NOT NULL DEFAULT '',
  graded_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  graded_at TIMESTAMPTZ,
  UNIQUE (assignment_id, student_id)
);

CREATE TABLE IF NOT EXISTS exams (
  id BIGSERIAL PRIMARY KEY,
  subject_id BIGINT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  group_id BIGINT REFERENCES groups(id) ON DELETE CASCADE,
  created_by BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  exam_type TEXT NOT NULL DEFAULT 'midterm' CHECK (exam_type IN ('quiz', 'midterm', 'final')),
  duration_minutes INT NOT NULL DEFAULT 30 CHECK (duration_minutes BETWEEN 1 AND 300),
  max_attempts INT NOT NULL DEFAULT 1 CHECK (max_attempts BETWEEN 1 AND 10),
  passing_score NUMERIC(6,2) NOT NULL DEFAULT 60.00,
  max_score NUMERIC(6,2) NOT NULL DEFAULT 100.00,
  starts_at TIMESTAMPTZ,
  ends_at TIMESTAMPTZ,
  is_published BOOLEAN NOT NULL DEFAULT FALSE,
  shuffle_questions BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS questions (
  id BIGSERIAL PRIMARY KEY,
  exam_id BIGINT REFERENCES exams(id) ON DELETE CASCADE,
  subject_id BIGINT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  question_text TEXT NOT NULL,
  question_type TEXT NOT NULL DEFAULT 'single_choice' CHECK (question_type IN ('single_choice', 'multi_choice', 'short_text')),
  options_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  correct_answer_json JSONB NOT NULL,
  points NUMERIC(6,2) NOT NULL DEFAULT 1.00,
  difficulty SMALLINT NOT NULL DEFAULT 1 CHECK (difficulty BETWEEN 1 AND 5),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_questions_exam ON questions(exam_id);
CREATE INDEX IF NOT EXISTS idx_questions_subject ON questions(subject_id);

CREATE TABLE IF NOT EXISTS exam_attempts (
  id BIGSERIAL PRIMARY KEY,
  exam_id BIGINT NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  student_id BIGINT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  attempt_number INT NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'submitted', 'expired', 'graded')),
  question_order JSONB NOT NULL DEFAULT '[]'::jsonb,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  submitted_at TIMESTAMPTZ,
  raw_score NUMERIC(6,2) NOT NULL DEFAULT 0,
  max_possible_score NUMERIC(6,2) NOT NULL DEFAULT 0,
  percentage NUMERIC(5,2) NOT NULL DEFAULT 0,
  UNIQUE (exam_id, student_id, attempt_number)
);

CREATE TABLE IF NOT EXISTS answers (
  id BIGSERIAL PRIMARY KEY,
  attempt_id BIGINT NOT NULL REFERENCES exam_attempts(id) ON DELETE CASCADE,
  question_id BIGINT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  selected_json JSONB NOT NULL,
  is_correct BOOLEAN NOT NULL DEFAULT FALSE,
  points_awarded NUMERIC(6,2) NOT NULL DEFAULT 0,
  answered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (attempt_id, question_id)
);

CREATE TABLE IF NOT EXISTS grades (
  id BIGSERIAL PRIMARY KEY,
  term_id BIGINT REFERENCES academic_terms(id) ON DELETE SET NULL,
  subject_id BIGINT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  student_id BIGINT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  control_type TEXT NOT NULL CHECK (control_type IN ('current', 'midterm', 'final', 'total', 'attendance')),
  source_type TEXT NOT NULL CHECK (source_type IN ('manual', 'assignment', 'exam', 'attendance_auto')),
  source_id BIGINT,
  score NUMERIC(6,2) NOT NULL,
  max_score NUMERIC(6,2) NOT NULL DEFAULT 100.00,
  comment TEXT NOT NULL DEFAULT '',
  graded_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_grades_student_subj ON grades(student_id, subject_id);

-- 7. Library, Communications, Announcements, Audit & System
CREATE TABLE IF NOT EXISTS library_resources (
  id BIGSERIAL PRIMARY KEY,
  subject_id BIGINT REFERENCES subjects(id) ON DELETE SET NULL,
  uploaded_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  author TEXT NOT NULL DEFAULT '',
  resource_type TEXT NOT NULL DEFAULT 'book' CHECK (resource_type IN ('book', 'lecture_notes', 'slides', 'video', 'manual')),
  language TEXT NOT NULL DEFAULT 'uz',
  file_id UUID REFERENCES files(id) ON DELETE SET NULL,
  external_url TEXT NOT NULL DEFAULT '',
  is_public BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS notifications (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'info',
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  link_url TEXT NOT NULL DEFAULT '',
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notifications_user_unread ON notifications(user_id, is_read, created_at DESC);

CREATE TABLE IF NOT EXISTS messages (
  id BIGSERIAL PRIMARY KEY,
  room_id UUID REFERENCES live_rooms(id) ON DELETE CASCADE,
  sender_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient_user_id BIGINT REFERENCES users(id) ON DELETE CASCADE,
  channel_type TEXT NOT NULL DEFAULT 'direct' CHECK (channel_type IN ('direct', 'room_chat', 'room_qa', 'announcement')),
  body TEXT NOT NULL,
  is_answered BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_messages_room ON messages(room_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_messages_direct ON messages(sender_user_id, recipient_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS announcements (
  id BIGSERIAL PRIMARY KEY,
  author_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  faculty_id BIGINT REFERENCES faculties(id) ON DELETE SET NULL,
  group_id BIGINT REFERENCES groups(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal', 'important', 'urgent')),
  is_pinned BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS student_requests (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category TEXT NOT NULL DEFAULT 'general',
  subject_text TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_review', 'approved', 'rejected')),
  reviewed_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  resolution_note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGSERIAL PRIMARY KEY,
  actor_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL DEFAULT '',
  entity_id TEXT NOT NULL DEFAULT '',
  ip_address TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON audit_logs(action, created_at DESC);

CREATE TABLE IF NOT EXISTS system_settings (
  key TEXT PRIMARY KEY,
  value_json JSONB NOT NULL,
  updated_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sync_jobs (
  id BIGSERIAL PRIMARY KEY,
  job_type TEXT NOT NULL CHECK (job_type IN ('hemis_public_sync', 'hemis_user_sync', 'excel_import', 'backup', 'recording_cleanup')),
  triggered_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'failed')),
  stats_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_message TEXT NOT NULL DEFAULT '',
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ
);
