-- Retain the existing academic_terms and schedules.term_id as the source of truth.
ALTER TABLE academic_terms
  ADD COLUMN IF NOT EXISTS exam_start_date DATE,
  ADD COLUMN IF NOT EXISTS exam_end_date DATE;

ALTER TABLE academic_terms
  ADD CONSTRAINT academic_terms_exam_window_bounds CHECK (
    (exam_start_date IS NULL AND exam_end_date IS NULL)
    OR (exam_start_date IS NOT NULL AND exam_end_date IS NOT NULL
        AND exam_start_date >= start_date
        AND exam_end_date <= end_date
        AND exam_start_date <= exam_end_date)
  );

CREATE INDEX IF NOT EXISTS idx_schedules_term_subject ON schedules (term_id, subject_id, group_id);
