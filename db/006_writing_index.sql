-- Worker metadata sits on the same row as the chapter, under its existing RLS.
-- Existing books are indexed by the migration runner using the same tokenizer
-- and character count as new drafts, independently of the database locale.
ALTER TABLE chapters
  ADD COLUMN writing_title text,
  ADD COLUMN writing_count integer,
  ADD COLUMN writing_has_text boolean,
  ADD COLUMN writing_terms tsvector;
CREATE INDEX chapter_writing_terms ON chapters USING gin(writing_terms);
