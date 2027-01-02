-- 文ごとの構造解析（issue #31）：原文の文をそのまま含むので、逐字稿と同じく站長メールだけに見せる。
-- デプロイの前に遠隔 D1 で実行する：
--   npx wrangler d1 execute japanese-listening-daily --remote --file migrations/017-sentence-parse.sql
ALTER TABLE episodes ADD COLUMN sentence_parse_json TEXT NOT NULL DEFAULT '[]';
