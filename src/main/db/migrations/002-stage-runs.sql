-- One row per session and pipeline stage, rewritten on every status change.
CREATE TABLE stage_runs (
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  stage TEXT NOT NULL, status TEXT NOT NULL, cache_key TEXT, error TEXT,
  started_at INTEGER, finished_at INTEGER,
  PRIMARY KEY (session_id, stage)
);
