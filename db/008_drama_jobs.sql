-- Exactly one current job per adaptation. Its inputs reference the frozen
-- drama project; no access to live manuscripts is needed by the runner.
CREATE TABLE drama_jobs (
  workspace_id uuid NOT NULL,
  book_id text NOT NULL,
  id uuid NOT NULL UNIQUE,
  status text NOT NULL CHECK (status IN ('queued','running','pausing','paused','failed','completed','cancelled')),
  spec json NOT NULL,
  progress json NOT NULL,
  error text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id,book_id),
  FOREIGN KEY (workspace_id,book_id) REFERENCES drama_projects(workspace_id,book_id) ON DELETE CASCADE
);
ALTER TABLE drama_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE drama_jobs FORCE ROW LEVEL SECURITY;
CREATE POLICY workspace_isolation ON drama_jobs
  USING (workspace_id::text = current_setting('leafdraft.workspace',true))
  WITH CHECK (workspace_id::text = current_setting('leafdraft.workspace',true));

-- A dispatcher can discover work before entering a workspace. Only opaque IDs
-- and lease data live outside RLS. A new token fences a former worker out.
CREATE TABLE drama_dispatch (
  id uuid PRIMARY KEY REFERENCES drama_jobs(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  due timestamptz NOT NULL DEFAULT now(),
  token uuid
);
CREATE INDEX drama_delivery ON drama_dispatch (due);
