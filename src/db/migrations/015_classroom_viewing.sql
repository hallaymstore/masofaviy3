-- One clock per student and scheduled session, even across cameras/tabs.
CREATE TABLE IF NOT EXISTS classroom_viewing (
  schedule_id bigint NOT NULL REFERENCES schedules ON DELETE CASCADE,
  student_id bigint NOT NULL REFERENCES students ON DELETE CASCADE,
  lesson_date date NOT NULL,
  joined_at timestamptz NOT NULL DEFAULT now(),
  last_seen timestamptz NOT NULL DEFAULT now(),
  played_seconds numeric(12,3) NOT NULL DEFAULT 0,
  embed_open_seconds numeric(12,3) NOT NULL DEFAULT 0,
  last_kind text NOT NULL CHECK(last_kind IN ('hls','webrtc_embed','stopped')),
  PRIMARY KEY (schedule_id, student_id, lesson_date)
);
CREATE INDEX IF NOT EXISTS classroom_viewing_recent ON classroom_viewing(last_seen DESC);
