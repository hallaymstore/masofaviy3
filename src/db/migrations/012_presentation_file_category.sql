-- 012: allow classroom presentation attachments in the shared file store
ALTER TABLE files
  DROP CONSTRAINT IF EXISTS files_category_check;

ALTER TABLE files
  ADD CONSTRAINT files_category_check
  CHECK (category IN ('assignment', 'submission', 'library', 'recording', 'avatar', 'import', 'presentation', 'other'));
