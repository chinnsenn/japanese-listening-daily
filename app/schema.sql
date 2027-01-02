PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS episodes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL UNIQUE,
  issue_no INTEGER NOT NULL,
  channel TEXT NOT NULL,
  title TEXT NOT NULL,
  youtube_url TEXT NOT NULL,
  video_id TEXT NOT NULL,
  segment_start_sec INTEGER NOT NULL,
  segment_end_sec INTEGER NOT NULL,
  segment_label TEXT NOT NULL,
  transcript_url TEXT,
  transcript_locator TEXT,
  transcript_text TEXT NOT NULL DEFAULT '',
  questions_json TEXT NOT NULL DEFAULT '[]',
  expressions_json TEXT NOT NULL DEFAULT '[]',
  retell_text TEXT NOT NULL DEFAULT '',
  apply_text TEXT NOT NULL DEFAULT '',
  why_text TEXT NOT NULL DEFAULT '',
  study_notes_json TEXT NOT NULL DEFAULT '{"patterns":[],"expressions":[],"vocab":[]}',
  focus_cards_json TEXT NOT NULL DEFAULT '[]',
  step_prompts_json TEXT NOT NULL DEFAULT '{}',
  retell_checkpoints_json TEXT NOT NULL DEFAULT '[]',
  extra_segments_json TEXT NOT NULL DEFAULT '[]',
  sentence_parse_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS progress (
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
  first_listen_pct INTEGER,
  retell_score INTEGER,
  retell_transcript TEXT NOT NULL DEFAULT '',
  retell_done INTEGER NOT NULL DEFAULT 0,
  retell_skipped INTEGER NOT NULL DEFAULT 0,
  chunk_retells_json TEXT NOT NULL DEFAULT '[]',
  extra_progress_json TEXT NOT NULL DEFAULT '[]',
  retell_mode TEXT NOT NULL DEFAULT 'voice'
    CHECK (retell_mode IN ('voice','type')),
  dictations_json TEXT NOT NULL DEFAULT '[]',
  listen_score INTEGER,
  output_score INTEGER,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (episode_id, user_email)
);

CREATE TABLE IF NOT EXISTS uncertain_words (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  episode_id INTEGER NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
  user_email TEXT NOT NULL DEFAULT '', 
  heard_text TEXT NOT NULL,
  context TEXT NOT NULL DEFAULT '',
  at_sec INTEGER,
  status TEXT NOT NULL DEFAULT '待讲解'
    CHECK (status IN ('待讲解', '已讲解')),
  reading TEXT NOT NULL DEFAULT '',
  meaning TEXT NOT NULL DEFAULT '',
  difference TEXT NOT NULL DEFAULT '',
  example TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_episodes_date ON episodes(date DESC);
CREATE INDEX IF NOT EXISTS idx_uncertain_episode ON uncertain_words(episode_id, created_at);
CREATE INDEX IF NOT EXISTS idx_uncertain_status ON uncertain_words(status, created_at);
CREATE INDEX IF NOT EXISTS idx_progress_user ON progress(user_email, episode_id);
CREATE INDEX IF NOT EXISTS idx_uncertain_user ON uncertain_words(user_email, created_at);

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

-- AI corrections of free production (retelling transcript, frame/apply/review
-- sentences, spoken frame answers). One row per error; per-email only.
CREATE TABLE IF NOT EXISTS ai_corrections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  episode_id INTEGER NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
  user_email TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL CHECK (kind IN ('retell', 'frame', 'apply', 'review', 'answer')),
  original_text TEXT NOT NULL,
  error_type TEXT NOT NULL,
  error_original TEXT NOT NULL DEFAULT '',
  corrected_text TEXT NOT NULL DEFAULT '',
  explanation TEXT NOT NULL DEFAULT '',
  input_mode TEXT NOT NULL DEFAULT 'voice'
    CHECK (input_mode IN ('voice','type')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_corrections_user ON ai_corrections(user_email, created_at);

-- Free practice of past episodes (issue #6): counted separately per
-- email; never feeds progress, day score, reviews, or the streak.
CREATE TABLE IF NOT EXISTS free_sessions (
  id INTEGER PRIMARY KEY,
  episode_id INTEGER NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
  user_email TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL CHECK (mode IN ('listen', 'retell', 'shadow')),
  duration_sec INTEGER NOT NULL DEFAULT 0,
  input_mode TEXT NOT NULL DEFAULT 'voice'
    CHECK (input_mode IN ('voice','type')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_free_sessions_user
  ON free_sessions(user_email, created_at);

-- 欄ごとの下書きと記録。触った時刻（at_ms）が新しい方が残り、食い違った古い文は other_json に置く。
CREATE TABLE IF NOT EXISTS day_fields (
  episode_id INTEGER NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
  user_email TEXT NOT NULL,
  name TEXT NOT NULL,
  value_json TEXT NOT NULL,
  at_ms INTEGER NOT NULL,
  dev TEXT NOT NULL DEFAULT '',
  other_json TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (episode_id, user_email, name)
);

-- 「明日もう一度」のカード。2回続けて分かったら done_at が入る。
CREATE TABLE IF NOT EXISTS cards (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  episode_id INTEGER NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
  user_email TEXT NOT NULL,
  source TEXT NOT NULL,
  card_json TEXT NOT NULL,
  streak INTEGER NOT NULL DEFAULT 0,
  due_date TEXT NOT NULL,
  last_on TEXT NOT NULL DEFAULT '',
  done_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (episode_id, user_email, source)
);
CREATE INDEX IF NOT EXISTS idx_cards_due ON cards(user_email, done_at, due_date);

-- 練習した日。前は progress.updated_at だけで数えていたので、古い回を直すと日が動いた。
CREATE TABLE IF NOT EXISTS active_days (
  user_email TEXT NOT NULL,
  day TEXT NOT NULL,
  PRIMARY KEY (user_email, day)
);
