-- Per-episode content-built prompts for every step (2026-12-20): retelling
-- angles (no spoilers), apply task, per-frame tasks, shadowing lines.
ALTER TABLE episodes ADD COLUMN step_prompts_json TEXT NOT NULL DEFAULT '{}';
