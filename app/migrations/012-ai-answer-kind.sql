-- AI answer checks (issue #4, 2026-12-21): step 3 frame cards gain
-- 「声で答える」; the spoken answer's transcript is AI-checked with
-- kind='answer'. SQLite cannot alter a CHECK constraint in place, so
-- rebuild ai_corrections: new table -> copy every row -> drop old ->
-- rename -> recreate the index. Run manually on remote D1 BEFORE
-- pushing/merging the code (CI does not run migrations).
CREATE TABLE ai_corrections_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  episode_id INTEGER NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
  user_email TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL CHECK (kind IN ('retell', 'frame', 'apply', 'review', 'answer')),
  original_text TEXT NOT NULL,
  error_type TEXT NOT NULL,
  error_original TEXT NOT NULL DEFAULT '',
  corrected_text TEXT NOT NULL DEFAULT '',
  explanation TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT INTO ai_corrections_new (id, episode_id, user_email, kind,
  original_text, error_type, error_original, corrected_text,
  explanation, created_at)
  SELECT id, episode_id, user_email, kind,
    original_text, error_type, error_original, corrected_text,
    explanation, created_at
  FROM ai_corrections;
DROP TABLE ai_corrections;
ALTER TABLE ai_corrections_new RENAME TO ai_corrections;
CREATE INDEX idx_corrections_user ON ai_corrections(user_email, created_at);
