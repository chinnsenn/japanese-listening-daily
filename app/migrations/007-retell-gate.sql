-- Speaking gate + retelling score (2026-12-20). Transcript is the user's
-- own speech, stored only in their per-email progress row.
ALTER TABLE progress ADD COLUMN retell_score INTEGER;
ALTER TABLE progress ADD COLUMN retell_transcript TEXT NOT NULL DEFAULT '';
ALTER TABLE progress ADD COLUMN retell_done INTEGER NOT NULL DEFAULT 0;
ALTER TABLE progress ADD COLUMN retell_skipped INTEGER NOT NULL DEFAULT 0;
