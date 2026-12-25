-- stage_runs comes in 002; settings stay in settings.json.
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  mode TEXT NOT NULL, topic_id TEXT NOT NULL, retry_of TEXT, attempt INTEGER NOT NULL DEFAULT 1,
  research_secs INTEGER, speech_secs INTEGER NOT NULL, duration_ms INTEGER,
  notes TEXT,
  status TEXT NOT NULL,
  wpm REAL, fillers_per_min REAL, long_pauses INTEGER, pitch_sd_st REAL, eye_contact_pct REAL,
  next_focus TEXT, scores_json TEXT
);
CREATE INDEX sessions_created ON sessions(created_at DESC);
