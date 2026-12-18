CREATE TABLE IF NOT EXISTS org_task_evidence (
 id bigserial PRIMARY KEY,
 task_id bigint NOT NULL REFERENCES org_work_tasks(id) ON DELETE CASCADE,
 uploader_id bigint NOT NULL REFERENCES users(id),
 mime_type text NOT NULL CHECK(mime_type IN ('image/jpeg','image/png','image/webp')),
 image_data bytea NOT NULL CHECK(octet_length(image_data) BETWEEN 1 AND 2097152),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS org_task_evidence_task_idx ON org_task_evidence(task_id,id);
