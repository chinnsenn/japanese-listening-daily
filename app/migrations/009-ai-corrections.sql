-- AI corrections of free production (2026-12-20): retelling transcript and
-- frame/apply/review sentences checked by AI; one row per error, per-email.
CREATE TABLE IF NOT EXISTS ai_corrections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  episode_id INTEGER NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
  user_email TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL CHECK (kind IN ('retell', 'frame', 'apply', 'review')),
  original_text TEXT NOT NULL,
  error_type TEXT NOT NULL,
  error_original TEXT NOT NULL DEFAULT '',
  corrected_text TEXT NOT NULL DEFAULT '',
  explanation TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_corrections_user ON ai_corrections(user_email, created_at);
