CREATE TABLE users (
  id uuid PRIMARY KEY,
  identity text NOT NULL UNIQUE,
  email text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE workspaces (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  preferences jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_expiry ON sessions(expires_at);

CREATE TABLE books (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  id text NOT NULL,
  position int NOT NULL,
  revision int NOT NULL DEFAULT 1,
  data jsonb NOT NULL,
  PRIMARY KEY (workspace_id, id)
);
CREATE TABLE chapters (
  workspace_id uuid NOT NULL,
  book_id text NOT NULL,
  id text NOT NULL,
  position int NOT NULL,
  revision int NOT NULL DEFAULT 1,
  body text NOT NULL,
  data jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, book_id, id),
  FOREIGN KEY (workspace_id, book_id) REFERENCES books(workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX chapters_order ON chapters(workspace_id, book_id, position);
CREATE TABLE chapter_revisions (
  workspace_id uuid NOT NULL,
  book_id text NOT NULL,
  chapter_id text NOT NULL,
  revision int NOT NULL,
  body text NOT NULL,
  data jsonb NOT NULL,
  source text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, book_id, chapter_id, revision),
  FOREIGN KEY (workspace_id, book_id, chapter_id) REFERENCES chapters(workspace_id, book_id, id) ON DELETE CASCADE
);
CREATE TABLE requests (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  id text NOT NULL,
  kind text NOT NULL,
  digest text NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, kind, id)
);

CREATE TABLE knowledge_sources (
  workspace_id uuid NOT NULL,
  book_id text NOT NULL,
  id text NOT NULL,
  title text NOT NULL,
  object_key text,
  text_body text,
  digest text,
  enabled boolean NOT NULL DEFAULT true,
  state text NOT NULL DEFAULT 'uploading',
  error text,
  revision int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, book_id, id),
  UNIQUE (workspace_id, book_id, digest),
  FOREIGN KEY (workspace_id, book_id) REFERENCES books(workspace_id, id) ON DELETE CASCADE
);
CREATE TABLE knowledge_chunks (
  workspace_id uuid NOT NULL,
  book_id text NOT NULL,
  source_id text NOT NULL,
  ordinal int NOT NULL,
  start_offset int NOT NULL,
  end_offset int NOT NULL,
  text_body text NOT NULL,
  words tsvector NOT NULL,
  tags text[] NOT NULL DEFAULT '{}',
  PRIMARY KEY (workspace_id, book_id, source_id, ordinal),
  FOREIGN KEY (workspace_id, book_id, source_id) REFERENCES knowledge_sources(workspace_id, book_id, id) ON DELETE CASCADE
);
CREATE INDEX knowledge_words ON knowledge_chunks USING gin(words);
CREATE TABLE catalog_chunks (
  source_id text NOT NULL,
  ordinal int NOT NULL,
  title text NOT NULL,
  text_body text NOT NULL,
  tags text[] NOT NULL,
  words tsvector NOT NULL,
  PRIMARY KEY(source_id, ordinal)
);
CREATE INDEX catalog_words ON catalog_chunks USING gin(words);

CREATE TABLE writing_runs (
  workspace_id uuid NOT NULL,
  id uuid NOT NULL,
  book_id text NOT NULL,
  chapter_id text NOT NULL,
  state text NOT NULL DEFAULT 'queued',
  kind text NOT NULL,
  input jsonb NOT NULL,
  base_revision int NOT NULL,
  book_revision int NOT NULL,
  draft text NOT NULL DEFAULT '',
  sequence int NOT NULL DEFAULT 0,
  checkpoint jsonb NOT NULL DEFAULT '{}',
  error text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, book_id, chapter_id) REFERENCES chapters(workspace_id, book_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX writing_one_live_book ON writing_runs(workspace_id, book_id)
  WHERE state IN ('queued', 'running', 'awaiting_commit');
CREATE TABLE writing_events (
  workspace_id uuid NOT NULL,
  run_id uuid NOT NULL,
  sequence int NOT NULL,
  packet jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, run_id, sequence),
  FOREIGN KEY (workspace_id, run_id) REFERENCES writing_runs(workspace_id, id) ON DELETE CASCADE
);
CREATE TABLE retrieval_runs (
  workspace_id uuid NOT NULL,
  run_id uuid NOT NULL,
  step int NOT NULL,
  evidence jsonb NOT NULL,
  PRIMARY KEY (workspace_id, run_id, step),
  FOREIGN KEY (workspace_id, run_id) REFERENCES writing_runs(workspace_id, id) ON DELETE CASCADE
);
CREATE TABLE usage_events (
  workspace_id uuid NOT NULL,
  run_id uuid,
  sequence int GENERATED ALWAYS AS IDENTITY,
  model text NOT NULL,
  action text NOT NULL,
  units jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, sequence),
  FOREIGN KEY (workspace_id, run_id) REFERENCES writing_runs(workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX usage_workspace_date ON usage_events(workspace_id, created_at);

DO $$
DECLARE item text;
BEGIN
  FOREACH item IN ARRAY ARRAY['books','chapters','chapter_revisions','requests','knowledge_sources',
    'knowledge_chunks','writing_runs','writing_events','retrieval_runs','usage_events']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', item);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', item);
    EXECUTE format('CREATE POLICY workspace_isolation ON %I USING (workspace_id::text = current_setting(''leafdraft.workspace'', true)) WITH CHECK (workspace_id::text = current_setting(''leafdraft.workspace'', true))', item);
  END LOOP;
END $$;
