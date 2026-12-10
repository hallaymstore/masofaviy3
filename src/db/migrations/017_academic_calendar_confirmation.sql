-- Seed and imported dates are not a verified university calendar.
ALTER TABLE academic_terms
  ADD COLUMN IF NOT EXISTS calendar_confirmed BOOLEAN NOT NULL DEFAULT FALSE;
