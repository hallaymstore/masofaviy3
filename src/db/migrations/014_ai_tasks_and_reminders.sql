-- 014: AI-assisted tasks and reminders based on existing announcements
ALTER TABLE announcements
  ADD COLUMN IF NOT EXISTS is_task BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS due_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS target_group_ids BIGINT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS target_roles TEXT[] NOT NULL DEFAULT '{}';

CREATE INDEX IF NOT EXISTS idx_announcements_tasks_due
  ON announcements(is_task, due_at, created_at DESC)
  WHERE is_task = TRUE;

CREATE TABLE IF NOT EXISTS announcement_reminder_recipients (
  announcement_id BIGINT NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  is_completed BOOLEAN NOT NULL DEFAULT FALSE,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (announcement_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_announcement_reminder_recipients_user
  ON announcement_reminder_recipients(user_id, is_completed, created_at DESC);
