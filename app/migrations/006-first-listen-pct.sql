-- First-listen self-rating (0-100), nullable; old rows stay NULL.
ALTER TABLE progress ADD COLUMN first_listen_pct INTEGER;
