-- 013: camera registry for scheduled offline classrooms
CREATE TABLE IF NOT EXISTS classroom_cameras (
  id BIGSERIAL PRIMARY KEY,
  camera_code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  building TEXT NOT NULL DEFAULT '',
  room TEXT NOT NULL DEFAULT '',
  stream_type TEXT NOT NULL CHECK (stream_type IN ('hls', 'webrtc_embed')),
  stream_url_enc TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  notes TEXT NOT NULL DEFAULT '',
  created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_classroom_cameras_active
  ON classroom_cameras(is_active, building, room);

CREATE TABLE IF NOT EXISTS classroom_camera_schedules (
  camera_id BIGINT NOT NULL REFERENCES classroom_cameras(id) ON DELETE CASCADE,
  schedule_id BIGINT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (camera_id, schedule_id)
);

CREATE INDEX IF NOT EXISTS idx_classroom_camera_schedules_schedule
  ON classroom_camera_schedules(schedule_id, camera_id);
