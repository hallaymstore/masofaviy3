-- 008: Telegram bot deep-link pairing & Offline Auditorium Interactive Classroom (polls, Q&A, feedback)

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS telegram_link_token TEXT NOT NULL DEFAULT '';

ALTER TABLE lessons
  ADD COLUMN IF NOT EXISTS notes_summary TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS classroom_polls (
  id BIGSERIAL PRIMARY KEY,
  schedule_id BIGINT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
  poll_date DATE NOT NULL DEFAULT CURRENT_DATE,
  created_by BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  question TEXT NOT NULL,
  options_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_open BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_cls_polls_sched_date ON classroom_polls(schedule_id, poll_date DESC);

CREATE TABLE IF NOT EXISTS classroom_poll_votes (
  id BIGSERIAL PRIMARY KEY,
  poll_id BIGINT NOT NULL REFERENCES classroom_polls(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  option_index INT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (poll_id, user_id)
);

CREATE TABLE IF NOT EXISTS classroom_questions (
  id BIGSERIAL PRIMARY KEY,
  schedule_id BIGINT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
  lesson_date DATE NOT NULL DEFAULT CURRENT_DATE,
  author_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  is_anonymous BOOLEAN NOT NULL DEFAULT FALSE,
  question_text TEXT NOT NULL,
  is_answered BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_cls_q_sched_date ON classroom_questions(schedule_id, lesson_date DESC);

CREATE TABLE IF NOT EXISTS classroom_feedback (
  id BIGSERIAL PRIMARY KEY,
  schedule_id BIGINT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
  lesson_date DATE NOT NULL DEFAULT CURRENT_DATE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rating INT NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (schedule_id, lesson_date, user_id)
);
