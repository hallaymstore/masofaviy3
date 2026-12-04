-- 011: Separate Online vs Offline lesson attendance mode explicitly

ALTER TABLE attendance
  ADD COLUMN IF NOT EXISTS lesson_mode TEXT NOT NULL DEFAULT 'offline'
  CHECK (lesson_mode IN ('online', 'offline'));

UPDATE attendance
SET lesson_mode = CASE
  WHEN method = 'live_auto' OR room_id IS NOT NULL THEN 'online'
  ELSE 'offline'
END;

CREATE INDEX IF NOT EXISTS idx_attendance_mode_date
  ON attendance(lesson_mode, attendance_date DESC, id DESC);
