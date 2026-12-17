-- Private transcript text for the episode segment.
-- Visible only to the owner email via GET /api/episodes/:date; never in
-- list/calendar summaries. SQLite has no ADD COLUMN IF NOT EXISTS, so check
-- PRAGMA table_info(episodes) first and run this only if the column is absent.
ALTER TABLE episodes ADD COLUMN transcript_text TEXT NOT NULL DEFAULT '';
