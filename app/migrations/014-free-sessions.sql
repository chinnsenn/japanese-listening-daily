-- Free practice (issue #6, 2026-12-21): re-practising a past episode
-- (listen / retell / shadow) is recorded separately, per email. A free
-- session never touches progress, the day score, the +3/+7 review queue,
-- or the streak (streak reads progress activity dates only).
CREATE TABLE IF NOT EXISTS free_sessions (
  id INTEGER PRIMARY KEY,
  episode_id INTEGER NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
  user_email TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL CHECK (mode IN ('listen', 'retell', 'shadow')),
  duration_sec INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_free_sessions_user
  ON free_sessions(user_email, created_at);
