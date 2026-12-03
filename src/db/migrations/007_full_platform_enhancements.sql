-- 007: Bug reports, teacher substitutions, QR classroom attendance, exam drafts, and Telegram notification linking

CREATE TABLE IF NOT EXISTS bug_reports (
  id BIGSERIAL PRIMARY KEY,
  reporter_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  page_url TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  device_profile TEXT NOT NULL DEFAULT 'standard',
  user_agent TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'resolved', 'dismissed')),
  tech_note TEXT NOT NULL DEFAULT '',
  resolved_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_bug_reports_status ON bug_reports(status, created_at DESC);

CREATE TABLE IF NOT EXISTS schedule_substitutions (
  id BIGSERIAL PRIMARY KEY,
  schedule_id BIGINT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
  sub_date DATE NOT NULL,
  substitute_teacher_id BIGINT NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
  reason TEXT NOT NULL DEFAULT '',
  created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (schedule_id, sub_date)
);
CREATE INDEX IF NOT EXISTS idx_sched_sub_date ON schedule_substitutions(sub_date, schedule_id);

CREATE TABLE IF NOT EXISTS qr_attendance_tokens (
  id BIGSERIAL PRIMARY KEY,
  token TEXT NOT NULL UNIQUE,
  schedule_id BIGINT REFERENCES schedules(id) ON DELETE CASCADE,
  teacher_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_qr_att_token_exp ON qr_attendance_tokens(token, expires_at);

ALTER TABLE exam_attempts
  ADD COLUMN IF NOT EXISTS answers_draft JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS telegram_chat_id TEXT NOT NULL DEFAULT '';
