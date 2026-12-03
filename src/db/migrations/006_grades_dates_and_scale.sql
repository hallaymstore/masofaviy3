-- 006: Grade date tracking, semester/teacher/topic metadata, and HEMIS 5-point scale fix

ALTER TABLE grades
  ADD COLUMN IF NOT EXISTS graded_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS semester_name TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS teacher_name TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS lesson_topic TEXT NOT NULL DEFAULT '';

-- Normalize previously synced HEMIS 5-point grades that were mistakenly stored with max_score = 100
UPDATE grades
SET max_score = 5.00
WHERE source_type = 'hemis_sync'
  AND max_score = 100.00
  AND score > 0
  AND score <= 5.00;

CREATE INDEX IF NOT EXISTS idx_grades_student_graded_at
  ON grades(student_id, graded_at DESC NULLS LAST, created_at DESC);
