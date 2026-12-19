-- Step-01 listening focus cards: 3 per episode, generated from the segment's
-- real structure without spoiling content or answers. [{title,hint,zh}]
ALTER TABLE episodes ADD COLUMN focus_cards_json TEXT NOT NULL DEFAULT '[]';
