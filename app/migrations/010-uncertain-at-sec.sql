-- Quick capture while listening (2026-12-20): uncertain words recorded
-- during playback carry the playback position (seconds in the original
-- video) so step 5 can jump back and replay that spot. Old rows stay NULL.
ALTER TABLE uncertain_words ADD COLUMN at_sec INTEGER;
