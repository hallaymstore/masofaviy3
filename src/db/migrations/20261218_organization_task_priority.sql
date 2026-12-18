ALTER TABLE org_work_tasks ADD COLUMN IF NOT EXISTS priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal','important','urgent'));
CREATE INDEX IF NOT EXISTS org_work_tasks_active_priority_idx ON org_work_tasks(assignee_id,priority,due_at) WHERE status NOT IN ('approved','cancelled');
