-- One analysis per manuscript. Store the input only while a job needs it.
-- A checkpoint replaces individual records, never a multi-megabyte archive.
CREATE TABLE cinema_projects (
  workspace_id uuid NOT NULL,
  book_id text NOT NULL,
  revision integer NOT NULL DEFAULT 0,
  state json NOT NULL DEFAULT '{}',
  edits json NOT NULL DEFAULT '{}',
  job json,
  snapshot json,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id,book_id),
  FOREIGN KEY(workspace_id,book_id) REFERENCES books(workspace_id,id) ON DELETE CASCADE
);
CREATE TABLE cinema_records (
  workspace_id uuid NOT NULL,
  book_id text NOT NULL,
  section text NOT NULL CHECK(section IN ('chapters','reductions')),
  name text NOT NULL,
  record json NOT NULL,
  PRIMARY KEY(workspace_id,book_id,section,name),
  FOREIGN KEY(workspace_id,book_id) REFERENCES cinema_projects ON DELETE CASCADE
);
ALTER TABLE cinema_projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE cinema_projects FORCE ROW LEVEL SECURITY;
CREATE POLICY workspace_isolation ON cinema_projects
  USING (workspace_id::text = current_setting('leafdraft.workspace',true))
  WITH CHECK (workspace_id::text = current_setting('leafdraft.workspace',true));
ALTER TABLE cinema_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE cinema_records FORCE ROW LEVEL SECURITY;
CREATE POLICY workspace_isolation ON cinema_records
  USING (workspace_id::text = current_setting('leafdraft.workspace',true))
  WITH CHECK (workspace_id::text = current_setting('leafdraft.workspace',true));

-- The dispatcher sees only opaque identifiers before acquiring a workspace.
CREATE TABLE cinema_dispatch (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  due timestamptz NOT NULL DEFAULT now(),
  token uuid
);
CREATE INDEX cinema_delivery ON cinema_dispatch (due);
CREATE UNIQUE INDEX cinema_task ON cinema_projects(workspace_id,(job->>'id')) WHERE job IS NOT NULL;
