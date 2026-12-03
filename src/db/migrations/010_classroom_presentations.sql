-- 010: Student offline presentations for interactive board & expanded file categories

ALTER TABLE files DROP CONSTRAINT IF EXISTS files_category_check;
ALTER TABLE files
  ADD CONSTRAINT files_category_check
  CHECK (category IN ('assignment', 'submission', 'library', 'recording', 'avatar', 'import', 'presentation', 'other'));

CREATE TABLE IF NOT EXISTS classroom_presentations (
  id BIGSERIAL PRIMARY KEY,
  schedule_id BIGINT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
  lesson_date DATE NOT NULL DEFAULT CURRENT_DATE,
  uploader_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  file_id UUID NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'presenting', 'presented')),
  teacher_note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cls_pres_sched_date
  ON classroom_presentations(schedule_id, lesson_date DESC, id DESC);
