CREATE TABLE IF NOT EXISTS teacher_lecture_drafts (
  id BIGSERIAL PRIMARY KEY,
  owner_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 160),
  sections JSONB NOT NULL CHECK (
    CASE WHEN jsonb_typeof(sections) = 'array' THEN jsonb_array_length(sections) BETWEEN 1 AND 12 ELSE FALSE END
  ),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_teacher_lecture_drafts_owner_recent
  ON teacher_lecture_drafts (owner_user_id, updated_at DESC, id DESC);
