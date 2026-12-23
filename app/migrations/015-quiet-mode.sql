-- Quiet mode (issue #25, 2026-12-23): typing instead of speaking.
-- progress.retell_mode / dictations_json: how the whole retell was
-- produced and the dictation self-ratings (own progress only).
-- free_sessions.input_mode / ai_corrections.input_mode: voice|type.
-- Run against remote D1 by hand before merging (CI does not migrate).
ALTER TABLE progress ADD COLUMN retell_mode TEXT NOT NULL DEFAULT 'voice'
  CHECK (retell_mode IN ('voice','type'));
ALTER TABLE progress ADD COLUMN dictations_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE free_sessions ADD COLUMN input_mode TEXT NOT NULL DEFAULT 'voice'
  CHECK (input_mode IN ('voice','type'));
ALTER TABLE ai_corrections ADD COLUMN input_mode TEXT NOT NULL DEFAULT 'voice'
  CHECK (input_mode IN ('voice','type'));
