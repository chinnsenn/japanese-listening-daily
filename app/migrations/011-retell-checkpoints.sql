-- Chunk retelling during pass 2 (issue #2, 2026-12-21): episodes carry
-- 2-4 retell checkpoints [{t,jp,zh}] at meaning boundaries; progress
-- stores the user's chunk retells [{i,durationSec,transcript,at}]
-- (transcript + duration only, no audio in v1). Chunk transcripts are
-- per-email private, like the step-2 retelling transcript.
ALTER TABLE episodes ADD COLUMN retell_checkpoints_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE progress ADD COLUMN chunk_retells_json TEXT NOT NULL DEFAULT '[]';
