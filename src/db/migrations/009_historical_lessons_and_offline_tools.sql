-- 009: Attendance subject/hours/QR method/external_id, excuse workflow, and classroom exit tickets

ALTER TABLE attendance
  ADD COLUMN IF NOT EXISTS subject_id BIGINT REFERENCES subjects(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS absent_hours INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS external_id TEXT,
  ADD COLUMN IF NOT EXISTS excuse_file_id UUID;

ALTER TABLE attendance DROP CONSTRAINT IF EXISTS attendance_method_check;
ALTER TABLE attendance
  ADD CONSTRAINT attendance_method_check
  CHECK (method IN ('live_auto', 'legacy_sync', 'manual', 'hemis_sync', 'qr_pin'));

CREATE UNIQUE INDEX IF NOT EXISTS uq_attendance_external_id
  ON attendance(external_id)
  WHERE external_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_attendance_student_subject
  ON attendance(student_id, subject_id, attendance_date DESC);

ALTER TABLE classroom_feedback
  ADD COLUMN IF NOT EXISTS exit_learned TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS exit_unclear TEXT NOT NULL DEFAULT '';

ALTER TABLE student_requests
  ADD COLUMN IF NOT EXISTS file_id UUID,
  ADD COLUMN IF NOT EXISTS attendance_id BIGINT REFERENCES attendance(id) ON DELETE SET NULL;
