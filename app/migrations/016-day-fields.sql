-- 作り直し（2026-12-30）：1日の記録を欄ごとに持つ。足すだけで、前の表は変えない。
-- 実行してからデプロイする：
--   npx wrangler d1 execute japanese-listening-daily --remote --file migrations/016-day-fields.sql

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
INSERT OR IGNORE INTO active_days (user_email, day)
  SELECT user_email, date(datetime(updated_at, '+9 hours')) FROM progress
  WHERE status <> 'not_started' OR blind_done > 0 OR score IS NOT NULL OR first_listen_pct IS NOT NULL
     OR (extra_progress_json IS NOT NULL AND extra_progress_json <> '[]');

-- 保存した時の点数。NULL の古い行は、今までの式で計算する。
ALTER TABLE progress ADD COLUMN listen_score INTEGER;
ALTER TABLE progress ADD COLUMN output_score INTEGER;
