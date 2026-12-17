-- Multi-user: records keyed by login email. Existing rows belong to the owner.
-- Run once against a pre-multi-user database. D1/SQLite: progress is rebuilt
-- to change its primary key to (episode_id, user_email).

ALTER TABLE uncertain_words ADD COLUMN user_email TEXT NOT NULL DEFAULT '';
UPDATE uncertain_words SET user_email = 'iamchinnsenn@gmail.com' WHERE user_email = '';

CREATE TABLE progress_new (
  episode_id INTEGER NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
  user_email TEXT NOT NULL DEFAULT '',
  answers_json TEXT NOT NULL DEFAULT '[]',
  score INTEGER,
  blind_done INTEGER NOT NULL DEFAULT 0,
  shadowing_json TEXT NOT NULL DEFAULT '[false,false,false]',
  missed_words_text TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'not_started'
    CHECK (status IN ('not_started', 'in_progress', 'done')),
  notes TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (episode_id, user_email)
);

INSERT INTO progress_new (episode_id, user_email, answers_json, score, blind_done,
  shadowing_json, missed_words_text, status, notes, updated_at)
SELECT episode_id, 'iamchinnsenn@gmail.com', answers_json, score, blind_done,
  shadowing_json, missed_words_text, status, notes, updated_at
FROM progress;

DROP TABLE progress;
ALTER TABLE progress_new RENAME TO progress;

CREATE INDEX IF NOT EXISTS idx_progress_user ON progress(user_email, episode_id);
CREATE INDEX IF NOT EXISTS idx_uncertain_user ON uncertain_words(user_email, created_at);
