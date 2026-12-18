CREATE TABLE IF NOT EXISTS personal_whiteboards (
  id UUID PRIMARY KEY,
  owner_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
  content JSONB NOT NULL DEFAULT '{"background":"grid","items":[]}'::jsonb,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS personal_whiteboards_owner_idx ON personal_whiteboards(owner_user_id, updated_at DESC);
