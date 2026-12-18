CREATE TABLE IF NOT EXISTS org_reporting_lines (
 staff_id bigint PRIMARY KEY REFERENCES users(id),
 manager_id bigint NOT NULL REFERENCES users(id),
 CHECK(staff_id <> manager_id)
);
CREATE TABLE IF NOT EXISTS org_appeals (
 id bigserial PRIMARY KEY,
 applicant_id bigint NOT NULL REFERENCES users(id),
 handler_id bigint REFERENCES users(id),
 category text NOT NULL CHECK(category IN ('application','complaint','suggestion','other')),
 title text NOT NULL,
 body text NOT NULL,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','in_review','resolved','reopened')),
 confidential boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS org_appeal_events (
 id bigserial PRIMARY KEY,
 appeal_id bigint NOT NULL REFERENCES org_appeals(id),
 actor_id bigint NOT NULL REFERENCES users(id),
 from_handler_id bigint REFERENCES users(id),
 to_handler_id bigint REFERENCES users(id),
 action text NOT NULL CHECK(action IN ('created','accepted','escalated','resolved','reopened')),
 note text NOT NULL DEFAULT '',
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS org_appeals_handler_idx ON org_appeals(handler_id,status,created_at);
CREATE INDEX IF NOT EXISTS org_appeals_applicant_idx ON org_appeals(applicant_id,created_at);
CREATE INDEX IF NOT EXISTS org_appeal_events_history_idx ON org_appeal_events(appeal_id,id);
