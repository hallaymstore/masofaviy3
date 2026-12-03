-- 005: 80-minute auto-scheduled lessons, 5-minute online teacher threshold,
-- HEMIS performance/assignments sync, and GPA support.

ALTER TABLE lessons ADD COLUMN IF NOT EXISTS duration_minutes INT NOT NULL DEFAULT 80;
ALTER TABLE lessons ADD COLUMN IF NOT EXISTS execution_mode TEXT NOT NULL DEFAULT 'planned'
  CHECK (execution_mode IN ('planned', 'live_active', 'online_held', 'offline_held', 'test_short', 'cancelled'));
ALTER TABLE lessons ADD COLUMN IF NOT EXISTS teacher_active_seconds INT NOT NULL DEFAULT 0;
ALTER TABLE lessons ADD COLUMN IF NOT EXISTS live_room_id UUID REFERENCES live_rooms(id) ON DELETE SET NULL;
ALTER TABLE lessons ADD COLUMN IF NOT EXISTS scheduled_start_at TIMESTAMPTZ;
ALTER TABLE lessons ADD COLUMN IF NOT EXISTS scheduled_end_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_lessons_exec_mode ON lessons(lesson_date DESC, execution_mode);

ALTER TABLE live_rooms ADD COLUMN IF NOT EXISTS teacher_active_seconds INT NOT NULL DEFAULT 0;
ALTER TABLE live_rooms ADD COLUMN IF NOT EXISTS teacher_last_heartbeat_at TIMESTAMPTZ;
ALTER TABLE live_rooms ADD COLUMN IF NOT EXISTS duration_minutes INT NOT NULL DEFAULT 80;

ALTER TABLE assignments ADD COLUMN IF NOT EXISTS external_id TEXT UNIQUE;
ALTER TABLE assignments ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'local';

ALTER TABLE grades DROP CONSTRAINT IF EXISTS grades_source_type_check;
ALTER TABLE grades ADD CONSTRAINT grades_source_type_check
  CHECK (source_type IN ('manual', 'assignment', 'exam', 'attendance_auto', 'hemis_sync'));
ALTER TABLE grades ADD COLUMN IF NOT EXISTS external_id TEXT UNIQUE;
