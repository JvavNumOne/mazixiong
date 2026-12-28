-- Immutable, publicly sourced originals. No private book, workspace or model data.
-- An adaptation uses a separate workspace copy with its own chapters and edits.
CREATE TABLE cinema_classics (
  id text PRIMARY KEY,
  title text NOT NULL,
  author text NOT NULL,
  edition text NOT NULL,
  source text NOT NULL,
  manuscript_id text NOT NULL UNIQUE,
  chapter_count integer NOT NULL CHECK (chapter_count > 0),
  characters integer NOT NULL CHECK (characters > 0),
  original jsonb NOT NULL,
  CHECK (jsonb_typeof(original->'chapters') = 'array' AND jsonb_array_length(original->'chapters') = chapter_count),
  CHECK (original->>'title' = title AND original->>'source' = source)
);
