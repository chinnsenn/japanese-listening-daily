ALTER TABLE episodes ADD COLUMN study_notes_json TEXT NOT NULL DEFAULT '{"patterns":[],"expressions":[],"vocab":[]}';
