CREATE TABLE IF NOT EXISTS org_contest_photos (
 id bigserial PRIMARY KEY,
 contest_id bigint NOT NULL REFERENCES org_contests(id) ON DELETE CASCADE,
 uploader_id bigint NOT NULL REFERENCES users(id),
 mime_type text NOT NULL CHECK(mime_type IN ('image/jpeg','image/png','image/webp')),
 image_data bytea NOT NULL CHECK(octet_length(image_data) BETWEEN 1 AND 2097152),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS org_contest_photos_contest_idx ON org_contest_photos(contest_id,id);
