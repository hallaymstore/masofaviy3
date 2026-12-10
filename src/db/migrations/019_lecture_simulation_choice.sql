ALTER TABLE teacher_lecture_drafts ADD COLUMN IF NOT EXISTS simulation_key TEXT;
ALTER TABLE teacher_lecture_drafts ADD CONSTRAINT teacher_lecture_drafts_simulation_key_check
  CHECK (simulation_key IS NULL OR simulation_key IN ('interference', 'market-equilibrium', 'keynesian-cross', 'sampling-mean'));
