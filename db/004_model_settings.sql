-- Model credentials never travel with manuscript exports, sync or queued jobs.
CREATE TABLE model_settings (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  revision uuid NOT NULL,
  enabled boolean NOT NULL,
  protocol text NOT NULL CHECK (protocol IN ('openai','responses','anthropic','gemini')),
  base_url text NOT NULL,
  model text NOT NULL,
  encrypted_key bytea NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE model_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE model_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY workspace_isolation ON model_settings
  USING (workspace_id::text = current_setting('leafdraft.workspace',true))
  WITH CHECK (workspace_id::text = current_setting('leafdraft.workspace',true));
