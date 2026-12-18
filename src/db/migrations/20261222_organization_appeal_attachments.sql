CREATE TABLE IF NOT EXISTS org_appeal_attachments (
 id bigserial PRIMARY KEY,
 appeal_id bigint NOT NULL REFERENCES org_appeals(id),
 uploader_id bigint NOT NULL REFERENCES users(id),
 mime_type text NOT NULL CHECK(mime_type IN ('image/jpeg','image/png','image/webp')),
 image_data bytea NOT NULL CHECK(octet_length(image_data) BETWEEN 1 AND 2097152),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS org_appeal_attachments_appeal_idx ON org_appeal_attachments(appeal_id,id);
