CREATE TABLE IF NOT EXISTS org_appeal_deadline_policy (
 category text PRIMARY KEY CHECK(category IN ('application','complaint','suggestion','other')),
 duration_hours integer NOT NULL CHECK(duration_hours BETWEEN 1 AND 8760)
);
INSERT INTO org_appeal_deadline_policy(category,duration_hours) VALUES
 ('application',120),('complaint',72),('suggestion',168),('other',120)
 ON CONFLICT(category) DO NOTHING;
ALTER TABLE org_appeals ADD COLUMN IF NOT EXISTS due_at timestamptz;
CREATE INDEX IF NOT EXISTS org_appeals_overdue_idx ON org_appeals(handler_id,due_at) WHERE status <> 'resolved';
