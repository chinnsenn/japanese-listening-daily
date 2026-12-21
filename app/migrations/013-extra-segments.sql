-- Extra segments (issue #5, 2026-12-21): an episode may carry 1-2
-- adjacent extra segments from the same video
-- [{startSec,endSec,label,retellCheckpoints?,focusCards?}]; progress
-- stores per-email extra practice [{i,blindDone,chunkRetells,doneAt}].
-- Extra practice never feeds deriveStatus or the day score.
ALTER TABLE episodes ADD COLUMN extra_segments_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE progress ADD COLUMN extra_progress_json TEXT NOT NULL DEFAULT '[]';
