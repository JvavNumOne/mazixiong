-- Independent of the manuscript tables. Reset is a versioned tombstone, so
-- stale open tabs cannot recreate a cleared project or overwrite a newer one.
CREATE TABLE drama_projects (
  workspace_id uuid NOT NULL,
  book_id text NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  project json,
  snapshot json,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id,book_id)
);
ALTER TABLE drama_projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE drama_projects FORCE ROW LEVEL SECURITY;
CREATE POLICY workspace_isolation ON drama_projects
  USING (workspace_id::text = current_setting('leafdraft.workspace',true))
  WITH CHECK (workspace_id::text = current_setting('leafdraft.workspace',true));
