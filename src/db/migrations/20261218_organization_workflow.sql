CREATE TABLE IF NOT EXISTS org_staff_delegations (
 manager_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 staff_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 PRIMARY KEY(manager_id, staff_id), CHECK(manager_id <> staff_id)
);
CREATE TABLE IF NOT EXISTS org_tutor_groups (
 tutor_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 group_id BIGINT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
 PRIMARY KEY(tutor_id, group_id)
);
CREATE TABLE IF NOT EXISTS org_work_tasks (
 id BIGSERIAL PRIMARY KEY,
 parent_id BIGINT REFERENCES org_work_tasks(id),
 creator_id BIGINT NOT NULL REFERENCES users(id),
 assignee_id BIGINT NOT NULL REFERENCES users(id),
 title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 200),
 description TEXT NOT NULL DEFAULT '',
 category TEXT NOT NULL DEFAULT 'general',
 due_at TIMESTAMPTZ,
 status TEXT NOT NULL DEFAULT 'assigned' CHECK(status IN ('assigned','in_progress','submitted','approved','returned','cancelled')),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS org_tasks_assignee_idx ON org_work_tasks(assignee_id,status,due_at);
CREATE INDEX IF NOT EXISTS org_tasks_creator_idx ON org_work_tasks(creator_id,created_at);
CREATE TABLE IF NOT EXISTS org_task_events (
 id BIGSERIAL PRIMARY KEY,
 task_id BIGINT NOT NULL REFERENCES org_work_tasks(id) ON DELETE CASCADE,
 actor_id BIGINT NOT NULL REFERENCES users(id),
 action TEXT NOT NULL,
 note TEXT NOT NULL DEFAULT '',
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS org_task_events_task_idx ON org_task_events(task_id,created_at);
CREATE TABLE IF NOT EXISTS org_work_zones (
 id BIGSERIAL PRIMARY KEY,
 faculty_id BIGINT REFERENCES faculties(id),
 name TEXT NOT NULL,
 latitude DOUBLE PRECISION NOT NULL CHECK(latitude BETWEEN -90 AND 90),
 longitude DOUBLE PRECISION NOT NULL CHECK(longitude BETWEEN -180 AND 180),
 radius_m INTEGER NOT NULL CHECK(radius_m BETWEEN 20 AND 5000),
 active BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE TABLE IF NOT EXISTS org_work_checkins (
 id BIGSERIAL PRIMARY KEY,
 user_id BIGINT NOT NULL REFERENCES users(id),
 zone_id BIGINT REFERENCES org_work_zones(id),
 status TEXT NOT NULL CHECK(status IN ('inside','outside','unknown')),
 accuracy_m DOUBLE PRECISION CHECK(accuracy_m >= 0),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS org_checkins_user_idx ON org_work_checkins(user_id,created_at DESC);
CREATE TABLE IF NOT EXISTS org_absence_requests (
 id BIGSERIAL PRIMARY KEY,
 user_id BIGINT NOT NULL REFERENCES users(id),
 starts_at TIMESTAMPTZ NOT NULL,
 ends_at TIMESTAMPTZ NOT NULL CHECK(ends_at > starts_at),
 reason TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
 reviewer_id BIGINT REFERENCES users(id),
 review_note TEXT,
 reviewed_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS org_contests (
 id BIGSERIAL PRIMARY KEY,
 creator_id BIGINT NOT NULL REFERENCES users(id),
 title TEXT NOT NULL,
 description TEXT NOT NULL DEFAULT '',
 registration_until TIMESTAMPTZ NOT NULL,
 starts_at TIMESTAMPTZ NOT NULL,
 ends_at TIMESTAMPTZ NOT NULL CHECK(ends_at >= starts_at),
 published BOOLEAN NOT NULL DEFAULT FALSE,
 results TEXT,
 CHECK(registration_until <= ends_at)
);
CREATE TABLE IF NOT EXISTS org_contest_entries (
 contest_id BIGINT NOT NULL REFERENCES org_contests(id) ON DELETE CASCADE,
 user_id BIGINT NOT NULL REFERENCES users(id),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY(contest_id,user_id)
);
