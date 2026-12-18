-- Review queue: one row per user per episode per round (3 days / 7 days).
-- done_at NULL = draft sentences saved, not yet completed.
CREATE TABLE IF NOT EXISTS reviews (
  episode_id INTEGER NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
  user_email TEXT NOT NULL DEFAULT '',
  offset_days INTEGER NOT NULL CHECK (offset_days IN (3, 7)),
  due_date TEXT NOT NULL,
  sentences_json TEXT NOT NULL DEFAULT '[]',
  done_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (episode_id, user_email, offset_days)
);
CREATE INDEX IF NOT EXISTS idx_reviews_user ON reviews(user_email, due_date);
